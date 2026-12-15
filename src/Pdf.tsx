import {
  ArrowsHorizontalIcon,
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
  ListBulletsIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from '@phosphor-icons/react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { save, stored } from './data'
import { ToolSlot } from './ui'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
pdfjs.GlobalWorkerOptions.workerSrc = worker

const gap = 16
const min = 50
const max = 400
const steps = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400]
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const narrow = () => matchMedia('(max-width: 760px)').matches

type Section = { key: string; title: string; page?: number; url?: string; items: Section[] }
type OutlineNode = { title: string; dest: unknown; url: string | null; items: OutlineNode[] }

// Every page's height / width, read in the background after the first page renders.
async function pageRatios(doc: PDFDocumentProxy) {
  const ratios: number[] = []
  let next = 1
  await Promise.all(
    Array.from({ length: Math.min(6, doc.numPages) }, async () => {
      while (next <= doc.numPages) {
        const number = next++
        const viewport = (await doc.getPage(number)).getViewport({ scale: 1 })
        ratios[number - 1] = viewport.height / viewport.width
      }
    }),
  )
  return ratios
}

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
  jump,
}: {
  items: Section[]
  current: number
  jump: (page: number) => void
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
                    <CaretRightIcon size={12} weight="bold" />
                  </button>
                ) : (
                  <i className="caret" />
                )}
                <button
                  type="button"
                  ref={isActive ? activeRow : undefined}
                  aria-current={isActive ? 'location' : undefined}
                  title={section.title}
                  onClick={() => {
                    if (section.page) jump(section.page)
                    else if (section.url) window.open(section.url, '_blank', 'noopener,noreferrer')
                  }}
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
  const size = Math.round(width * ratio) + 40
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
            <Page
              suspense={false}
              pdf={doc}
              pageNumber={item.index + 1}
              width={width}
              renderTextLayer={false}
              renderAnnotationLayer={false}
              loading={<div style={{ width, height: Math.round(width * ratio) }} />}
            />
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
  close,
}: {
  doc: PDFDocumentProxy
  outline: Section[]
  ratio: number
  current: number
  jump: (page: number) => void
  close: () => void
}) {
  const [mode, setMode] = useState<'outline' | 'pages'>('outline')
  const showOutline = mode === 'outline' && outline.length > 0
  function go(page: number) {
    jump(page)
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
          <XIcon size={16} />
        </button>
      </div>
      {showOutline ? (
        <Outline items={outline} current={current} jump={go} />
      ) : (
        <Thumbs doc={doc} ratio={ratio} current={current} jump={go} />
      )}
    </nav>
  )
}

export default function Pdf({ blob, storageKey }: { blob: Blob; storageKey: string }) {
  const slot = useContext(ToolSlot)
  const frame = useRef<HTMLDivElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const [outline, setOutline] = useState<Section[]>([])
  const [ratio, setRatio] = useState(1.294)
  const [zoom, setZoom] = useState(100)
  const [space, setSpace] = useState(0)
  const [input, setInput] = useState<string>()
  const [panel, setPanel] = useState(() => stored<boolean | null>('contents', null))
  const [ratios, setRatios] = useState<number[]>([])
  const count = doc?.numPages ?? 0
  const width = Math.floor((Math.min(space, 816) * zoom) / 100)
  const contentsOpen = !!doc && (panel ?? (outline.length > 0 && innerWidth >= 1200))
  // Page sizes come from the PDF, never from the DOM, so every position is a pure function of
  // the zoom. Measuring rendered pages made the virtualizer "correct" the scroll position
  // with a stale offset after each zoom.
  const size = useCallback(
    (index: number) => Math.round(width * (ratios[index] ?? ratio)) + gap,
    [width, ratios, ratio],
  )
  // A new key function makes the virtualizer recompute positions in this same render.
  const getItemKey = useCallback((index: number) => index, [size])
  const pages = useVirtualizer({
    count,
    getScrollElement: () => container.current,
    estimateSize: size,
    getItemKey,
    overscan: 2,
  })
  const starts = useMemo(() => {
    const out = [0]
    for (let i = 0; i < count; i++) out.push(out[i] + size(i))
    return out
  }, [size, count])
  const current = (pages.range?.startIndex ?? 0) + 1
  function jump(page: number) {
    pages.scrollToIndex(Math.min(count, Math.max(1, page)) - 1, { align: 'start' })
  }
  function toggleContents(open: boolean) {
    setPanel(open)
    save('contents', open)
  }

  // Zooming keeps one point of the document fixed: the pointer for a pinch, the top centre
  // otherwise. The point is stored as a page and a fraction of that page.
  type Anchor = { ax: number; ay: number; page: number; fy: number; fx: number }
  const anchor = useRef<Anchor | null>(null)
  const committed = useRef({ width, size, starts })
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  // ax, ay are relative to the scroll viewport. Uses the geometry currently on screen.
  function locate(ax: number, ay: number): (Anchor & { x: number; y: number }) | null {
    const el = container.current
    const s = sheet.current
    const { width: w, size: sizeOf, starts: at } = committed.current
    if (!el || !s || !w || at.length < 2) return null
    const x = el.scrollLeft + ax - s.offsetLeft
    const y = el.scrollTop + ay - s.offsetTop
    let page = 0
    while (page < at.length - 2 && y >= at[page + 1]) page++
    return { ax, ay, page, fy: (y - at[page]) / (sizeOf(page) - gap), fx: x / w, x, y }
  }
  function capture(clientX?: number, clientY?: number) {
    const el = container.current
    if (!el) return null
    const box = el.getBoundingClientRect()
    const found = locate(
      clientX === undefined ? el.clientWidth / 2 : clientX - box.left,
      clientY === undefined ? 0 : clientY - box.top,
    )
    anchor.current = found
    return found
  }
  const captureRef = useRef(capture)
  captureRef.current = capture
  function zoomTo(next: number) {
    const value = clamp(next, min, max)
    if (Math.abs(value - zoom) < 0.5) return
    capture()
    setZoom(value)
  }
  useLayoutEffect(() => {
    const prev = committed.current
    const el = container.current
    const s = sheet.current
    if (s) s.style.transform = ''
    if (prev.size === size) return
    // Without a pinch or button anchor (a resize, or page sizes arriving), keep the top edge.
    const explicit = anchor.current
    const target = explicit ?? locate(0, 0)
    anchor.current = null
    committed.current = { width, size, starts }
    if (!el || !s || !target || target.page >= count || !prev.width) return
    const y = starts[target.page] + target.fy * (size(target.page) - gap)
    el.scrollTop = s.offsetTop + y - target.ay
    if (explicit) el.scrollLeft = s.offsetLeft + target.fx * width - target.ax
  }, [size, width, starts, count])
  // Trackpad pinches arrive as ctrl+wheel (Chrome, Firefox) or gesture events (Safari).
  // Scale the rendered pages while the fingers move, then re-render once they settle.
  useEffect(() => {
    const target = frame.current
    if (!target) return
    let gesture: { base: number; scale: number; timer?: number; safari?: boolean } | null = null
    function begin(x: number, y: number) {
      if (gesture) return gesture
      const origin = captureRef.current(x, y)
      if (sheet.current && origin)
        sheet.current.style.transformOrigin = `${origin.x}px ${origin.y}px`
      gesture = { base: zoomRef.current, scale: 1 }
      return gesture
    }
    function update(g: NonNullable<typeof gesture>, scale: number) {
      g.scale = clamp(g.base * scale, min, max) / g.base
      if (sheet.current) sheet.current.style.transform = `scale(${g.scale})`
    }
    function finish() {
      const g = gesture
      if (!g) return
      gesture = null
      clearTimeout(g.timer)
      const next = g.base * g.scale
      if (Math.abs(next - g.base) < 0.5) {
        anchor.current = null
        if (sheet.current) sheet.current.style.transform = ''
      } else setZoom(next)
    }
    function wheel(e: WheelEvent) {
      if (!e.ctrlKey) return
      e.preventDefault()
      if (gesture?.safari) return
      const g = begin(e.clientX, e.clientY)
      const delta = clamp(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, -40, 40)
      update(g, g.scale * Math.exp(-delta / 100))
      clearTimeout(g.timer)
      g.timer = window.setTimeout(finish, 160)
    }
    type GestureEvent = Event & { scale: number; clientX: number; clientY: number }
    function start(e: Event) {
      e.preventDefault()
      const { clientX, clientY } = e as GestureEvent
      begin(clientX, clientY).safari = true
    }
    function change(e: Event) {
      e.preventDefault()
      if (gesture) update(gesture, (e as GestureEvent).scale)
    }
    function end(e: Event) {
      e.preventDefault()
      finish()
    }
    target.addEventListener('wheel', wheel, { passive: false })
    target.addEventListener('gesturestart', start)
    target.addEventListener('gesturechange', change)
    target.addEventListener('gestureend', end)
    return () => {
      if (gesture) clearTimeout(gesture.timer)
      target.removeEventListener('wheel', wheel)
      target.removeEventListener('gesturestart', start)
      target.removeEventListener('gesturechange', change)
      target.removeEventListener('gestureend', end)
    }
  }, [])

  const restored = useRef(false)
  useEffect(() => {
    if (!count || !width || restored.current) return
    restored.current = true
    const page = stored(storageKey, 1)
    if (page > 1)
      requestAnimationFrame(() =>
        pages.scrollToIndex(Math.min(page, count) - 1, { align: 'start' }),
      )
  }, [count, width, storageKey, pages])
  useEffect(() => {
    if (!count || !width) return
    const timeout = setTimeout(() => save(storageKey, current), 150)
    return () => clearTimeout(timeout)
  }, [count, width, current, storageKey])
  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      setSpace(Math.max(0, element.clientWidth - (element.clientWidth < 600 ? 20 : 64))),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const up = steps.find((s) => s > zoom + 0.5) ?? max
  const down = steps.findLast((s) => s < zoom - 0.5) ?? min
  const fit = (100 * space) / Math.min(space, 816)
  return (
    <div ref={frame} className="pdf">
      {doc && contentsOpen && (
        <Contents
          doc={doc}
          outline={outline}
          ratio={ratio}
          current={current}
          jump={jump}
          close={() => toggleContents(false)}
        />
      )}
      <div className="stage">
        <div ref={container} className="scroll">
          <Document
            suspense={false}
            file={blob}
            loading=""
            externalLinkTarget="_blank"
            onItemClick={({ pageNumber }) => jump(pageNumber)}
            onLoadSuccess={async (loaded) => {
              const page = await loaded.getPage(1)
              const viewport = page.getViewport({ scale: 1 })
              setRatio(viewport.height / viewport.width)
              setDoc(loaded)
              void pageRatios(loaded).then(setRatios)
              setOutline(await resolveOutline(loaded))
            }}
          >
            {width > 0 && (
              <div
                ref={sheet}
                className="sheet"
                style={{ height: starts[count], width, position: 'relative' }}
              >
                {pages.getVirtualItems().map((item) => (
                  <div
                    key={item.key}
                    data-index={item.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      transform: `translateY(${item.start}px)`,
                      height: item.size,
                      width,
                    }}
                  >
                    <Page
                      suspense={false}
                      width={width}
                      pageNumber={item.index + 1}
                      devicePixelRatio={Math.min(
                        Math.max(1.5, window.devicePixelRatio),
                        4096 / width,
                      )}
                      loading={<div style={{ height: item.size - gap }} />}
                    />
                  </div>
                ))}
              </div>
            )}
          </Document>
        </div>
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
                <ListBulletsIcon size={18} />
              </button>
              <i />
              <button
                type="button"
                title="Previous page"
                disabled={current === 1}
                onClick={() => jump(current - 1)}
              >
                <CaretUpIcon size={16} />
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
                <CaretDownIcon size={16} />
              </button>
              <i className="zoomPart" />
              <button
                type="button"
                className="zoomPart"
                title="Zoom out"
                disabled={zoom <= min}
                onClick={() => zoomTo(down)}
              >
                <MinusIcon size={16} />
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
                disabled={zoom >= max}
                onClick={() => zoomTo(up)}
              >
                <PlusIcon size={16} />
              </button>
              <i className="zoomPart" />
              <button
                type="button"
                className="zoomPart"
                title="Fit to width"
                onClick={() => zoomTo(fit)}
              >
                <ArrowsHorizontalIcon size={18} />
              </button>
            </div>,
            slot,
          )}
      </div>
    </div>
  )
}
