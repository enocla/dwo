import { Button, InlineLoading } from '@carbon/react'
import {
  Download,
  Launch,
  Maximize,
  Minimize,
  SidePanelOpen,
  ChevronRight,
} from '@carbon/icons-react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import DOMPurify from 'dompurify'
import { useEffect, useRef, useState, lazy, Suspense } from 'react'
import { client, resource, pdf, loadPdf, type Entry, type Folder, type Topic } from './data'
export function Failure({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div className="center">
      <p>{error.message}</p>
      <Button size="sm" onClick={retry}>
        Retry
      </Button>
    </div>
  )
}

const Pdf = lazy(loadPdf)
const loading = (
  <div className="center">
    <InlineLoading description="Loading document…" />
  </div>
)
function useUrl(blob?: Blob) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!blob) return
    const value = URL.createObjectURL(blob)
    setUrl(value)
    return () => URL.revokeObjectURL(value)
  }, [blob])
  return url
}
function Html({ blob, topic }: { blob: Blob; topic: Topic }) {
  const [html, setHtml] = useState('')
  useEffect(() => {
    let disposed = false
    const urls: string[] = []
    async function prepare() {
      const body = DOMPurify.sanitize(await blob.text(), {
        RETURN_DOM: true,
        FORBID_TAGS: ['style', 'form', 'svg', 'math'],
        FORBID_ATTR: ['style', 'srcset', 'poster'],
      })
      if (!body) return
      await Promise.all(
        [...body.querySelectorAll('a[href],img[src]')].map(async (el) => {
          const attr = el.tagName === 'A' ? 'href' : 'src'
          const value = el.getAttribute(attr)
          if (!value || value.startsWith('#')) return
          el.removeAttribute(attr)
          try {
            const target = new URL(value, topic.url ?? topic.learnUrl)
            if (!['https:', 'http:', 'mailto:'].includes(target.protocol)) return
            if (attr === 'href') {
              el.setAttribute('target', '_blank')
              el.setAttribute('rel', 'noopener noreferrer')
              el.setAttribute(attr, target.href)
            } else if (target.origin === 'https://learn.uwaterloo.ca') {
              const image = await client.fetchQuery(
                resource(
                  `/api/v1/files?url=${encodeURIComponent(target.pathname + target.search)}`,
                ),
              )
              if (disposed || !image.type.startsWith('image/')) return
              const url = URL.createObjectURL(image)
              urls.push(url)
              el.setAttribute(attr, url)
            }
          } catch {
            /* Leave unavailable images with their alt text. */
          }
        }),
      )
      if (!disposed)
        setHtml(
          '<!doctype html><meta charset="utf-8"><style>body{font:16px/1.6 system-ui;color:#161616;padding:3% 6%;overflow-wrap:anywhere}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:8px}img{max-width:100%;height:auto}a{color:#0f62fe}</style>' +
            body.innerHTML,
        )
    }
    void prepare()
    return () => {
      disposed = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [blob, topic])
  return html ? (
    <iframe
      title={topic.title}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      srcDoc={html}
    />
  ) : (
    loading
  )
}
function File({ topic, blob, url }: { topic: Topic; blob: Blob; url: string }) {
  const [text, setText] = useState('')
  const isText = blob.type.startsWith('text/') && !blob.type.includes('html')
  useEffect(() => {
    if (isText) void blob.text().then(setText)
  }, [isText, blob])
  if (pdf(topic) || blob.type.includes('pdf'))
    return (
      <Suspense fallback={loading}>
        <Pdf blob={blob} storageKey={`page-${topic.id}-${topic.updatedAt}`} />
      </Suspense>
    )
  if (blob.type.includes('html') || /\.html?$/i.test(topic.fileName ?? ''))
    return <Html blob={blob} topic={topic} />
  if (isText) return <pre>{text}</pre>
  if (blob.type.startsWith('image/')) return <img className="picture" src={url} alt={topic.title} />
  if (blob.type.startsWith('video/'))
    return (
      <video controls src={url}>
        <track kind="captions" />
      </video>
    )
  // biome-ignore lint/a11y/useMediaCaption: LEARN supplies no caption tracks for standalone audio files.
  if (blob.type.startsWith('audio/')) return <audio controls src={url} />
  return (
    <div className="center">
      <Button as="a" href={url} download={topic.fileName ?? topic.title}>
        Download file
      </Button>
    </div>
  )
}
export default function Viewer({
  entry,
  tree,
  hidden,
  show,
}: {
  entry?: Entry
  tree: UseQueryResult<{ modules: Folder[] }>
  hidden: boolean
  show: () => void
}) {
  const topic = entry?.topic
  const file = useQuery({
    ...resource(topic?.fileUrl ?? '', topic?.updatedAt),
    enabled: Boolean(topic?.fileUrl && !topic.locked),
  })
  const url = useUrl(file.data)
  const panel = useRef<HTMLElement>(null)
  const [full, setFull] = useState(false)
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])
  const external =
    topic?.url?.startsWith('https://') && !topic.fileUrl ? topic.url : topic?.learnUrl
  return (
    <section ref={panel} className="viewer">
      <div className="bar">
        {hidden && (
          <button type="button" title="Show sidebar" onClick={show}>
            <SidePanelOpen size={19} />
          </button>
        )}
        <div className="crumbs">
          {entry?.path.map((f) => (
            <span key={f.id}>
              {f.title}
              <ChevronRight size={14} />
            </span>
          ))}
          <strong>{topic?.title}</strong>
        </div>
        <div className="actions">
          {topic && url && file.data && (
            <a title="Download" download={topic.fileName ?? topic.title} href={url}>
              <Download size={19} />
            </a>
          )}
          {topic && (
            <a title="Open in LEARN" href={topic.learnUrl} target="_blank" rel="noreferrer">
              <Launch size={18} />
            </a>
          )}
          {document.fullscreenEnabled && (
            <button
              type="button"
              title={full ? 'Exit fullscreen' : 'Fullscreen'}
              onClick={() =>
                full ? document.exitFullscreen() : panel.current?.requestFullscreen()
              }
            >
              {full ? <Minimize size={18} /> : <Maximize size={18} />}
            </button>
          )}
        </div>
      </div>
      <div className="canvas" key={topic?.id}>
        {tree.isPending ? (
          loading
        ) : tree.error && !tree.data ? (
          <Failure error={tree.error} retry={tree.refetch} />
        ) : !topic ? (
          <div className="center">No files available</div>
        ) : !topic.fileUrl || topic.locked ? (
          <div className="center">
            <h3>{topic.title}</h3>
            <Button href={external} target="_blank" rel="noreferrer" renderIcon={Launch}>
              Open resource
            </Button>
          </div>
        ) : file.error ? (
          <Failure error={file.error} retry={file.refetch} />
        ) : file.data ? (
          <File topic={topic} blob={file.data} url={url} />
        ) : (
          loading
        )}
      </div>
    </section>
  )
}
