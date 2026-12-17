import {
  ArrowsHorizontalIcon,
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
  ListBulletsIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from './icons'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { save, stored } from './data'
// Must come before the viewer components, which read the library from a global.
import { holdPdf, openPdf, pdfjsLib } from './pdfjs'
import { EventBus, LinkTarget, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import { DocumentSkeleton } from './skeletons'
import { Resizer, ToolSlot } from './ui'

type PDFDocumentProxy = pdfjsLib.PDFDocumentProxy
const { AnnotationMode, PixelsPerInch, TouchManager } = pdfjsLib

// Zoom is relative to the page's resting width: at most 816 CSS px (a Letter page at 96 dpi),
// or the available width when that is narrower. Pinches may go further than the buttons.
const steps = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 600, 800]
const min = 25
const max = 1000
// Pages re-render this long after the fingers stop; until then the current pixels stretch.
const settle = 250
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const narrow = () => matchMedia('(max-width: 760px)').matches

type Section = {
  key: string
  title: string
  page?: number
  dest?: unknown
  url?: string
  items: Section[]
}
type OutlineNode = { title: string; dest: unknown; url: string | null; items: OutlineNode[] }
type Place = { page: number; top?: number; left?: number }

async function resolveOutline(doc: PDFDocumentProxy): Promise<Section[]> {
  const outline = (await doc.getOutline().catch(() => null)) as OutlineNode[] | null
  async function page(dest: unknown) {
    try {
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
      if (!Array.isArray(explicit)) return undefined
      const [ref] = explicit
      if (typeof ref === 'number') return ref + 1
      return ref ? (await doc.getPageIndex(ref)) + 1 : undefined
    } catch {
      return undefined
    }
  }
  async function walk(items: OutlineNode[], prefix: string): Promise<Section[]> {
    return Promise.all(
      items.map(async (item, i) => ({
        key: prefix + i,
        title: item.title?.trim() || 'Untitled',
        page: await page(item.dest),
        dest: item.dest ?? undefined,
        url: item.url ?? undefined,
        items: await walk(item.items ?? [], `${prefix}${i}.`),
      })),
    )
  }
  return outline?.length ? walk(outline, '') : []
}

function Outline({
  items,
  current,
  go,
}: {
  items: Section[]
  current: number
  go: (section: Section) => void
}) {
  const flat = useMemo(() => {
    const out: { section: Section; parents: string[] }[] = []
    const walk = (list: Section[], parents: string[]) => {
      for (const section of list) {
        out.push({ section, parents })
        walk(section.items, [...parents, section.key])
      }
    }
    walk(items, [])
    return out
  }, [items])
  const active = useMemo(() => {
    let found: (typeof flat)[number] | undefined
    for (const entry of flat) {
      const page = entry.section.page
      if (page !== undefined && page <= current && page >= (found?.section.page ?? 0)) found = entry
    }
    return found
  }, [flat, current])
  const [open, setOpen] = useState(
    () => new Set(flat.length <= 80 ? items.filter((i) => i.items.length).map((i) => i.key) : []),
  )
  useEffect(() => {
    if (!active) return
    setOpen((prev) =>
      active.parents.every((key) => prev.has(key)) ? prev : new Set([...prev, ...active.parents]),
    )
  }, [active])
  const activeRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) activeRow.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  function render(list: Section[], depth: number) {
    return (
      <ul>
        {list.map((section) => {
          const expanded = open.has(section.key)
          const isActive = active?.section === section
          return (
            <li key={section.key}>
              <div className="section" style={{ paddingLeft: 6 + depth * 14 }}>
                {section.items.length ? (
                  <button
                    type="button"
                    className="caret"
                    aria-label={expanded ? 'Collapse' : 'Expand'}
                    aria-expanded={expanded}
                    onClick={() =>
                      setOpen((prev) => {
                        const next = new Set(prev)
                        if (!next.delete(section.key)) next.add(section.key)
                        return next
                      })
                    }
                  >
                    <CaretRightIcon size={11} weight="bold" />
                  </button>
                ) : (
                  <i className="caret" />
                )}
                <button
                  type="button"
                  ref={isActive ? activeRow : undefined}
                  aria-current={isActive ? 'location' : undefined}
                  title={section.title}
                  onClick={() => go(section)}
                >
                  <span>{section.title}</span>
                  {section.page && <small>{section.page}</small>}
                </button>
              </div>
              {expanded && section.items.length > 0 && render(section.items, depth + 1)}
            </li>
          )
        })}
      </ul>
    )
  }
  return <div className="outline">{render(items, 0)}</div>
}

function Thumb({ doc, page, width }: { doc: PDFDocumentProxy; page: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let task: ReturnType<pdfjsLib.PDFPageProxy['render']> | undefined
    let cancelled = false
    void doc.getPage(page).then((p) => {
      const canvas = ref.current
      if (cancelled || !canvas) return
      const scale = (width * Math.min(2, devicePixelRatio)) / p.getViewport({ scale: 1 }).width
      const viewport = p.getViewport({ scale })
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      task = p.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE })
      task.promise.catch(() => {})
    })
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, page, width])
  return <canvas ref={ref} />
}

function Thumbs({
  doc,
  ratio,
  current,
  jump,
}: {
  doc: PDFDocumentProxy
  ratio: number
  current: number
  jump: (page: number) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const width = 128
  const height = Math.round(width * ratio)
  const size = height + 40
  const list = useVirtualizer({
    count: doc.numPages,
    getScrollElement: () => scroller.current,
    estimateSize: () => size,
    overscan: 3,
  })
  useEffect(() => {
    list.scrollToIndex(current - 1, { align: 'auto' })
  }, [current, list])
  return (
    <div ref={scroller} className="thumbs">
      <div style={{ height: list.getTotalSize(), position: 'relative' }}>
        {list.getVirtualItems().map((item) => (
          <button
            type="button"
            key={item.key}
            className="thumb"
            aria-label={`Page ${item.index + 1}`}
            aria-current={item.index + 1 === current ? 'page' : undefined}
            style={{ transform: `translateY(${item.start}px)`, height: size }}
            onClick={() => jump(item.index + 1)}
          >
            <div className="sheetThumb" style={{ width, height }}>
              <Thumb doc={doc} page={item.index + 1} width={width} />
            </div>
            <span>{item.index + 1}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function Contents({
  doc,
  outline,
  ratio,
  current,
  jump,
  go,
  close,
}: {
  doc: PDFDocumentProxy
  outline: Section[]
  ratio: number
  current: number
  jump: (page: number) => void
  go: (section: Section) => void
  close: () => void
}) {
  const [mode, setMode] = useState<'outline' | 'pages'>('outline')
  const showOutline = mode === 'outline' && outline.length > 0
  const done = () => {
    if (narrow()) close()
  }
  return (
    <nav className="contents" aria-label="Table of contents">
      <div className="contentsHead">
        {outline.length ? (
          <div className="segmented" role="tablist">
            {(['outline', 'pages'] as const).map((value) => (
              <button
                type="button"
                role="tab"
                key={value}
                aria-selected={mode === value}
                onClick={() => setMode(value)}
              >
                {value === 'outline' ? 'Contents' : 'Pages'}
              </button>
            ))}
          </div>
        ) : (
          <strong>Pages</strong>
        )}
        <button type="button" className="icon" title="Close" onClick={close}>
          <XIcon size={14} />
        </button>
      </div>
      {showOutline ? (
        <Outline
          items={outline}
          current={current}
          go={(section) => {
            go(section)
            done()
          }}
        />
      ) : (
        <Thumbs
          doc={doc}
          ratio={ratio}
          current={current}
          jump={(page) => {
            jump(page)
            done()
          }}
        />
      )}
      <Resizer name="contents" label="Resize contents" min={220} max={520} />
    </nav>
  )
}

// After a link jump pdf.js focuses the target page's text for screen readers. That focus would
// also scroll the page's top into view, undoing the jump, so it happens without scrolling.
class Bus extends EventBus {
  dispatch(name: string, data: { source?: { textLayer?: { div?: HTMLElement } } }) {
    const div = name === 'textlayerrendered' ? data?.source?.textLayer?.div : undefined
    if (div)
      div.focus = (options?: FocusOptions) =>
        HTMLElement.prototype.focus.call(div, { ...options, preventScroll: true })
    super.dispatch(name, data)
  }
}

// Width of the first page at 100% pdf.js scale, in CSS px.
function naturalWidth(viewer: PDFViewer) {
  const view = viewer.getPageView(0)
  return view?.pdfPage?.getViewport({ scale: PixelsPerInch.PDF_TO_CSS_UNITS }).width ?? 816
}

export default function Pdf({
  blob,
  docKey,
  storageKey,
}: {
  blob: Blob
  docKey: string
  storageKey: string
}) {
  const slot = useContext(ToolSlot)
  const container = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PDFViewer>(null)
  const linkRef = useRef<PDFLinkService>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const [failed, setFailed] = useState(false)
  const [outline, setOutline] = useState<Section[]>([])
  const [ratio, setRatio] = useState(1.294)
  const [current, setCurrent] = useState(1)
  // pdf.js scale, and the scale that counts as 100%.
  const [scale, setScale] = useState(1)
  const [base, setBase] = useState(1)
  const [input, setInput] = useState<string>()
  const [panel, setPanel] = useState(() => stored<boolean | null>('contents', null))
  const count = doc?.numPages ?? 0
  const zoom = (scale / base) * 100
  const contentsOpen = !!doc && (panel ?? (outline.length > 0 && innerWidth >= 1200))

  useEffect(() => {
    let cancelled = false
    const release = holdPdf(docKey)
    setFailed(false)
    openPdf(docKey, blob).then(
      async (loaded) => {
        if (cancelled) return
        const first = await loaded.getPage(1)
        const viewport = first.getViewport({ scale: 1 })
        if (cancelled) return
        setRatio(viewport.height / viewport.width)
        setDoc(loaded)
        const sections = await resolveOutline(loaded)
        if (!cancelled) setOutline(sections)
      },
      () => {
        if (!cancelled) setFailed(true)
      },
    )
    return () => {
      cancelled = true
      release()
    }
  }, [docKey, blob])

  useEffect(() => {
    const scroller = container.current
    const pages = sheet.current
    if (!doc || !scroller || !pages) return
    const el: HTMLDivElement = scroller
    const ac = new AbortController()
    const { signal } = ac
    const eventBus = new Bus()
    const linkService = new PDFLinkService({
      eventBus,
      externalLinkTarget: LinkTarget.BLANK,
      // A link moves to its target without changing the reader's zoom.
      ignoreDestinationZoom: true,
    })
    const viewer = new PDFViewer({
      container: el,
      viewer: pages,
      eventBus,
      linkService,
      annotationMode: AnnotationMode.ENABLE,
      removePageBorders: true,
      // Supported at runtime, missing from the published types: removes the viewer's listeners.
      abortSignal: signal,
    } as ConstructorParameters<typeof PDFViewer>[0])
    linkService.setViewer(viewer)
    viewerRef.current = viewer
    linkRef.current = linkService

    // The scale that counts as 100% for the current width.
    function rest() {
      const space = Math.max(0, el.clientWidth - (el.clientWidth < 600 ? 20 : 64))
      return Math.min(space, 816) / naturalWidth(viewer)
    }
    let relative = 1
    let ready = false
    eventBus.on('pagesinit', () => {
      const b = rest()
      setBase(b)
      viewer.currentScale = b
      const saved = stored<Place | number>(storageKey, 1)
      const place = typeof saved === 'number' ? { page: saved } : saved
      if (place.page > 1 || place.top)
        viewer.scrollPageIntoView({
          pageNumber: clamp(place.page, 1, doc.numPages),
          destArray:
            place.top === undefined
              ? undefined
              : [null, { name: 'XYZ' }, place.left ?? 0, place.top, null],
          allowNegativeOffset: true,
        })
      ready = true
    })
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => setCurrent(pageNumber))
    eventBus.on('scalechanging', ({ scale: next }: { scale: number }) => {
      setScale(next)
      const b = rest()
      if (b > 0) relative = next / b
    })
    let saveTimer = 0
    eventBus.on(
      'updateviewarea',
      ({ location }: { location: { pageNumber: number; top: number; left: number } }) => {
        if (!ready) return
        clearTimeout(saveTimer)
        saveTimer = window.setTimeout(
          () =>
            save(storageKey, {
              page: location.pageNumber,
              top: Math.round(location.top),
              left: Math.round(location.left),
            }),
          200,
        )
      },
    )
    viewer.setDocument(doc)
    linkService.setDocument(doc)

    // Keep the zoom relative to the resting width when the panel or window resizes.
    let width = el.clientWidth
    const resize = new ResizeObserver(() => {
      if (!ready || el.clientWidth === width || !el.clientWidth) return
      width = el.clientWidth
      const b = rest()
      setBase(b)
      viewer.currentScale = b * relative
    })
    resize.observe(el)

    // Pinch and ctrl/cmd-wheel zoom as Firefox's viewer does: the layout scales at once around
    // the fingers, existing pixels stretch, and pages redraw sharply once the gesture settles,
    // keeping the old pixels on screen until the new ones are ready.
    // pdf.js rounds every scale to hundredths, so tiny pinch steps would be lost. Carry the
    // part that was rounded away into the next event, until the direction changes.
    const unused = { wheel: 1, touch: 1, ticks: 0 }
    function factorFor(factor: number, key: 'wheel' | 'touch') {
      if (factor === 1) return 1
      if ((unused[key] > 1 && factor < 1) || (unused[key] < 1 && factor > 1)) unused[key] = 1
      const now = viewer.currentScale
      const b = rest()
      const wanted = clamp(now * factor * unused[key], (b * min) / 100, (b * max) / 100)
      const next = Math.round(wanted * 100) / 100
      unused[key] = next > 0 ? wanted / next : 1
      return next / now
    }
    // The document point first under the fingers stays under them for the whole gesture,
    // measured on the page itself so rounding never accumulates into drift.
    type Anchor = { page: HTMLElement; fx: number; fy: number }
    let anchor: Anchor | null = null
    let anchorTimer = 0
    function pointAt(x: number, y: number): Anchor | null {
      let best: HTMLElement | null = null
      let distance = Infinity
      const { views } = viewer._getVisiblePages() as { views: { view: { div: HTMLElement } }[] }
      for (const view of views) {
        const r = view.view.div.getBoundingClientRect()
        const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
        if (d < distance) {
          distance = d
          best = view.view.div
        }
      }
      if (!best) return null
      const r = best.getBoundingClientRect()
      return { page: best, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height }
    }
    function place(at: Anchor, x: number, y: number) {
      const r = at.page.getBoundingClientRect()
      el.scrollLeft += r.left + at.fx * r.width - x
      el.scrollTop += r.top + at.fy * r.height - y
    }
    function zoomAt(factor: number, x: number, y: number) {
      anchor ??= pointAt(x, y)
      if (factor !== 1)
        viewer.updateScale({ drawingDelay: settle, scaleFactor: factor, origin: [0, 0] })
      if (anchor) place(anchor, x, y)
    }
    // Trackpad pinches arrive as a stream of wheel events with no start or end.
    function wheelGesture() {
      clearTimeout(anchorTimer)
      anchorTimer = window.setTimeout(() => {
        anchor = null
      }, 150)
    }
    let gesture: { last: number } | null = null
    let touching = 0
    let mid: [number, number] | null = null
    el.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        if (gesture) return
        const pinch =
          e.ctrlKey &&
          e.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
          e.deltaX === 0 &&
          e.deltaZ === 0
        wheelGesture()
        if (pinch && Math.abs(e.deltaY) < 60) {
          zoomAt(factorFor(Math.exp(-e.deltaY / 100), 'wheel'), e.clientX, e.clientY)
          return
        }
        // A mouse wheel: whole notches of 10%.
        const delta =
          e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? -e.deltaY / 30 : -Math.sign(e.deltaY)
        unused.ticks += delta
        const ticks = Math.trunc(unused.ticks)
        unused.ticks -= ticks
        if (ticks) zoomAt(factorFor(1.1 ** ticks, 'wheel'), e.clientX, e.clientY)
      },
      { passive: false, signal },
    )
    // Safari reports trackpad pinches as gesture events rather than ctrl-wheel.
    type GestureEvent = Event & { scale: number; clientX: number; clientY: number }
    el.addEventListener(
      'touchstart',
      (e) => {
        touching = e.touches.length
      },
      { passive: true, signal },
    )
    for (const end of ['touchend', 'touchcancel'])
      el.addEventListener(
        end,
        (e) => {
          touching = (e as TouchEvent).touches.length
        },
        { passive: true, signal },
      )
    el.addEventListener(
      'gesturestart',
      (e) => {
        e.preventDefault()
        if (touching) return
        gesture = { last: 1 }
        anchor = null
      },
      { signal },
    )
    el.addEventListener(
      'gesturechange',
      (e) => {
        e.preventDefault()
        const g = e as GestureEvent
        if (!gesture || !g.scale) return
        const factor = g.scale / gesture.last
        gesture.last = g.scale
        zoomAt(factorFor(factor, 'wheel'), g.clientX, g.clientY)
      },
      { signal },
    )
    el.addEventListener(
      'gestureend',
      (e) => {
        e.preventDefault()
        gesture = null
        anchor = null
      },
      { signal },
    )
    // Touch screens: two fingers pinch and pan together, as in a native document view.
    const touch = new TouchManager({
      container: el,
      signal,
      onPinchStart: () => {
        unused.touch = 1
        anchor = null
        mid = null
      },
      onPinching: (
        origin: [number, number],
        before: number,
        after: number,
        dx: number,
        dy: number,
      ) => {
        anchor ??= pointAt(origin[0], origin[1])
        mid = [origin[0] + dx, origin[1] + dy]
        zoomAt(factorFor(after / before, 'touch'), mid[0], mid[1])
      },
      onPanning: (dx: number, dy: number) => {
        if (anchor && mid) {
          mid = [mid[0] + dx, mid[1] + dy]
          place(anchor, mid[0], mid[1])
        } else viewer.panBy(dx, dy)
      },
      onPinchEnd: () => {
        anchor = null
        mid = null
      },
    })
    return () => {
      clearTimeout(saveTimer)
      clearTimeout(anchorTimer)
      resize.disconnect()
      touch.destroy()
      ac.abort()
      viewer.setDocument(null as unknown as PDFDocumentProxy)
      linkService.setDocument(null)
      viewerRef.current = null
      linkRef.current = null
    }
  }, [doc, storageKey])

  function jump(page: number) {
    const viewer = viewerRef.current
    if (!viewer || !count) return
    viewer.scrollPageIntoView({ pageNumber: clamp(Math.round(page), 1, count) })
  }
  function go(section: Section) {
    if (section.dest && linkRef.current) void linkRef.current.goToDestination(section.dest as never)
    else if (section.page) jump(section.page)
    else if (section.url) window.open(section.url, '_blank', 'noopener,noreferrer')
  }
  // Buttons keep the top centre of the view in place.
  function zoomTo(percent: number) {
    const viewer = viewerRef.current
    const el = container.current
    if (!viewer || !el) return
    const target = (base * clamp(percent, min, max)) / 100
    if (Math.abs(target - viewer.currentScale) < 0.005) return
    const center = (el.scrollLeft + el.clientWidth / 2) / Math.max(1, el.scrollWidth)
    viewer.currentScale = target
    el.scrollLeft = center * el.scrollWidth - el.clientWidth / 2
  }
  function toggleContents(open: boolean) {
    setPanel(open)
    save('contents', open)
  }
  const up = steps.find((s) => s > zoom + 0.5) ?? max
  const down = steps.findLast((s) => s < zoom - 0.5) ?? min
  const fit = (() => {
    const el = container.current
    const viewer = viewerRef.current
    if (!el || !viewer || !doc) return 100
    const space = Math.max(0, el.clientWidth - (el.clientWidth < 600 ? 20 : 64))
    return (100 * space) / naturalWidth(viewer) / base
  })()
  return (
    <div className="pdf">
      {doc && contentsOpen && (
        <Contents
          doc={doc}
          outline={outline}
          ratio={ratio}
          current={current}
          jump={jump}
          go={go}
          close={() => toggleContents(false)}
        />
      )}
      <div className="stage">
        <div ref={container} className="scroll">
          <div ref={sheet} className="pdfViewer" />
        </div>
        {!doc && !failed && (
          <div className="overlay paper">
            <DocumentSkeleton />
          </div>
        )}
        {failed && <div className="center muted overlay">Could not open this PDF.</div>}
        {count > 0 &&
          slot &&
          createPortal(
            <div className="tools">
              <button
                type="button"
                title="Table of contents"
                aria-pressed={contentsOpen}
                onClick={() => toggleContents(!contentsOpen)}
              >
                <ListBulletsIcon size={16} />
              </button>
              <i />
              <button
                type="button"
                title="Previous page"
                disabled={current === 1}
                onClick={() => jump(current - 1)}
              >
                <CaretUpIcon size={14} />
              </button>
              <input
                aria-label="Page"
                inputMode="numeric"
                value={input ?? current}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setInput(e.target.value)}
                onBlur={() => {
                  if (input && Number.isInteger(+input)) jump(+input)
                  setInput(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
              <span>/ {count}</span>
              <button
                type="button"
                title="Next page"
                disabled={current === count}
                onClick={() => jump(current + 1)}
              >
                <CaretDownIcon size={14} />
              </button>
              <i className="zoomPart" />
              <button
                type="button"
                className="zoomPart"
                title="Zoom out"
                disabled={zoom <= min + 0.5}
                onClick={() => zoomTo(down)}
              >
                <MinusIcon size={14} />
              </button>
              <button
                type="button"
                className="zoom zoomPart"
                title="Reset zoom"
                onClick={() => zoomTo(100)}
              >
                {Math.round(zoom)}%
              </button>
              <button
                type="button"
                className="zoomPart"
                title="Zoom in"
                disabled={zoom >= max - 0.5}
                onClick={() => zoomTo(up)}
              >
                <PlusIcon size={14} />
              </button>
              <i className="zoomPart" />
              <button
                type="button"
                className="zoomPart"
                title="Fit to width"
                onClick={() => zoomTo(fit)}
              >
                <ArrowsHorizontalIcon size={16} />
              </button>
            </div>,
            slot,
          )}
      </div>
    </div>
  )
}
