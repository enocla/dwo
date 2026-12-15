import {
  ArrowSquareOutIcon,
  CaretRightIcon,
  CornersInIcon,
  CornersOutIcon,
  DownloadSimpleIcon,
} from '@phosphor-icons/react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { loadPdf, pdf, resource, type Entry, type Folder, type Topic } from './data'
import { cleanHtml } from './html'
import { Bar, Failure, Loading } from './ui'

const Pdf = lazy(loadPdf)
const loading = <Loading label="Loading document…" />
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
// Course pages are authored for a white page, so they stay light in dark mode, like PDFs.
const pageStyle =
  '<style>body{font:16px/1.65 "Inter Variable",system-ui,sans-serif;color:#0b2833;background:#fff;padding:3% 6%;overflow-wrap:anywhere}h1,h2,h3{font-family:"Newsreader Variable",Georgia,serif;font-weight:500}table{border-collapse:collapse}th,td{border:1px solid #d7dbdd;padding:8px}img{max-width:100%;height:auto}a{color:#016a71}</style>'
function Html({ blob, topic }: { blob: Blob; topic: Topic }) {
  const [html, setHtml] = useState('')
  useEffect(() => {
    let disposed = false
    const urls: string[] = []
    void blob
      .text()
      .then((source) => cleanHtml(source, topic.url ?? topic.learnUrl, (url) => urls.push(url)))
      .then((body) => {
        if (!disposed) setHtml(`<!doctype html><meta charset="utf-8">${pageStyle}${body}`)
      })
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
      <a className="btn primary" href={url} download={topic.fileName ?? topic.title}>
        <DownloadSimpleIcon size={16} />
        Download file
      </a>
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
      <Bar
        hidden={hidden}
        show={show}
        actions={
          <>
            {topic && url && file.data && (
              <a
                className="icon"
                title="Download"
                download={topic.fileName ?? topic.title}
                href={url}
              >
                <DownloadSimpleIcon size={18} />
              </a>
            )}
            {topic && (
              <a
                className="icon"
                title="Open in LEARN"
                href={topic.learnUrl}
                target="_blank"
                rel="noreferrer"
              >
                <ArrowSquareOutIcon size={18} />
              </a>
            )}
            {document.fullscreenEnabled && (
              <button
                type="button"
                className="icon"
                title={full ? 'Exit fullscreen' : 'Fullscreen'}
                onClick={() =>
                  full ? document.exitFullscreen() : panel.current?.requestFullscreen()
                }
              >
                {full ? <CornersInIcon size={18} /> : <CornersOutIcon size={18} />}
              </button>
            )}
          </>
        }
      >
        {entry?.path.map((f) => (
          <span key={f.id}>
            {f.title}
            <CaretRightIcon size={12} />
          </span>
        ))}
        <strong>{topic?.title}</strong>
      </Bar>
      <div className="canvas" key={topic?.id}>
        {tree.isPending ? (
          loading
        ) : tree.error && !tree.data ? (
          <Failure error={tree.error} retry={tree.refetch} />
        ) : !topic ? (
          <div className="center muted">No files available</div>
        ) : !topic.fileUrl || topic.locked ? (
          <div className="center">
            <h3 className="serif">{topic.title}</h3>
            <a className="btn primary" href={external} target="_blank" rel="noreferrer">
              Open resource
              <ArrowSquareOutIcon size={16} />
            </a>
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
