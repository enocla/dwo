import { Add, Subtract, ChevronUp, ChevronDown, FitToWidth } from '@carbon/icons-react'
import { Document, Page, pdfjs } from 'react-pdf'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef, useState } from 'react'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { save, stored } from './data'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
pdfjs.GlobalWorkerOptions.workerSrc = worker

export default function Pdf({ blob, storageKey }: { blob: Blob; storageKey: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [count, setCount] = useState(0)
  const [ratio, setRatio] = useState(1.294)
  const [zoom, setZoom] = useState(100)
  const [space, setSpace] = useState(0)
  const [input, setInput] = useState<string>()
  const width = Math.floor((Math.min(space, 816) * zoom) / 100)
  const height = Math.round(width * ratio) + 18
  const pages = useVirtualizer({
    count,
    getScrollElement: () => container.current,
    estimateSize: () => height,
    overscan: 1,
  })
  const current = (pages.range?.startIndex ?? 0) + 1
  function jump(page: number) {
    pages.scrollToIndex(Math.min(count, Math.max(1, page)) - 1, { align: 'start' })
  }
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
  const previous = useRef(height)
  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      setSpace(Math.max(0, element.clientWidth - (element.clientWidth < 600 ? 20 : 64))),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = container.current
    const fraction = (el?.scrollTop ?? 0) / previous.current
    pages.measure()
    if (el) el.scrollTop = fraction * height
    previous.current = height
  }, [height, pages])
  return (
    <>
      <div ref={container} className="scroll">
        <Document
          file={blob}
          loading="Opening PDF…"
          externalLinkTarget="_blank"
          onItemClick={({ pageNumber }) => jump(pageNumber)}
          onLoadSuccess={async (doc) => {
            const page = await doc.getPage(1)
            const viewport = page.getViewport({ scale: 1 })
            setRatio(viewport.height / viewport.width)
            setCount(doc.numPages)
          }}
        >
          {width > 0 && (
            <div style={{ height: pages.getTotalSize(), width, position: 'relative' }}>
              {pages.getVirtualItems().map((item) => (
                <div
                  key={item.key}
                  ref={pages.measureElement}
                  data-index={item.index}
                  style={{
                    position: 'absolute',
                    top: 0,
                    transform: `translateY(${item.start}px)`,
                    paddingBottom: 18,
                    width,
                  }}
                >
                  <Page
                    width={width}
                    pageNumber={item.index + 1}
                    devicePixelRatio={Math.max(1.5, window.devicePixelRatio)}
                    loading={<div style={{ height: height - 18 }} />}
                  />
                </div>
              ))}
            </div>
          )}
        </Document>
      </div>
      {count > 0 && (
        <div className="tools">
          <button
            type="button"
            title="Previous page"
            disabled={current === 1}
            onClick={() => jump(current - 1)}
          >
            <ChevronUp size={18} />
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
          <span>/　{count}</span>
          <button
            type="button"
            title="Next page"
            disabled={current === count}
            onClick={() => jump(current + 1)}
          >
            <ChevronDown size={18} />
          </button>
          <i />
          <button
            type="button"
            title="Zoom out"
            disabled={zoom <= 50}
            onClick={() => setZoom(zoom - 10)}
          >
            <Subtract size={18} />
          </button>
          <button type="button" title="Reset zoom" onClick={() => setZoom(100)}>
            {zoom}%
          </button>
          <button
            type="button"
            title="Zoom in"
            disabled={zoom >= 250}
            onClick={() => setZoom(zoom + 10)}
          >
            <Add size={18} />
          </button>
          <i />
          <button
            type="button"
            title="Fit to width"
            onClick={() => setZoom(Math.round((100 * space) / Math.min(space, 816)))}
          >
            <FitToWidth size={18} />
          </button>
        </div>
      )}
    </>
  )
}
