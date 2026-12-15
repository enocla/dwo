import {
  ArrowSquareOutIcon,
  BookOpenIcon,
  CalendarBlankIcon,
  CaretDownIcon,
  ChartBarIcon,
  ChatsCircleIcon,
  ClipboardTextIcon,
  ExamIcon,
  LinkSimpleIcon,
  MegaphoneIcon,
  PaperclipIcon,
  PushPinIcon,
  UsersThreeIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import {
  type Announcement,
  announcements,
  banner,
  type Course,
  download,
  type Entry,
  label,
} from './data'
import { cleanHtml } from './html'
import { halftone } from './halftone'
import { tint } from './tint'
import { Bar, type Chrome, Failure, FileIcon, To, when } from './ui'

const learn = 'https://learn.uwaterloo.ca'
const tools = [
  ['Content', BookOpenIcon, (ou: number) => `/d2l/le/content/${ou}/Home`],
  ['Grades', ChartBarIcon, (ou: number) => `/d2l/lms/grades/my_grades/main.d2l?ou=${ou}`],
  [
    'Assignments',
    ClipboardTextIcon,
    (ou: number) => `/d2l/lms/dropbox/user/folders_list.d2l?ou=${ou}&isprv=0`,
  ],
  ['Quizzes', ExamIcon, (ou: number) => `/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${ou}`],
  ['Discussions', ChatsCircleIcon, (ou: number) => `/d2l/le/${ou}/discussions/List`],
  ['Calendar', CalendarBlankIcon, (ou: number) => `/d2l/le/calendar/${ou}`],
  ['Classlist', UsersThreeIcon, (ou: number) => `/d2l/lms/classlist/classlist.d2l?ou=${ou}`],
  ['Announcements', MegaphoneIcon, (ou: number) => `/d2l/lms/news/main.d2l?ou=${ou}`],
] as const

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
const delay = (i: number) => ({ '--i': Math.min(i, 8) }) as CSSProperties

function Story({ item, index }: { item: Announcement; index: number }) {
  const [html, setHtml] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState<string>()
  useEffect(() => {
    if (!item.html) return
    let disposed = false
    const urls: string[] = []
    void cleanHtml(item.html, item.learnUrl ?? learn, (url) => urls.push(url)).then((body) => {
      if (!disposed) setHtml(body)
    })
    return () => {
      disposed = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [item])
  const long = (item.text?.length ?? 0) > 700 || (item.html?.length ?? 0) > 4000
  return (
    <article className="story rise" style={delay(index)}>
      <div className="meta">
        {item.pinned && (
          <span className="badge">
            <PushPinIcon size={10} weight="fill" />
            Pinned
          </span>
        )}
        <time dateTime={item.date ?? undefined} title={item.date ?? undefined}>
          {when(item.date)}
        </time>
      </div>
      <h3>{item.title}</h3>
      {html !== undefined ? (
        <div
          className={`prose${long && !expanded ? ' clamp' : ''}`}
          dangerouslySetInnerHTML={{ __html: html /* Sanitized by cleanHtml. */ }}
        />
      ) : (
        item.text && (
          <p className={`prose plain${long && !expanded ? ' clamp' : ''}`}>{item.text}</p>
        )
      )}
      {long && (
        <button
          type="button"
          className="more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
          <CaretDownIcon size={11} weight="bold" />
        </button>
      )}
      {item.attachments.length > 0 && (
        <div className="chips">
          {item.attachments.map((file) => (
            <button
              type="button"
              key={file.id}
              className="chip"
              title={`Download ${file.name}`}
              onClick={() => {
                setFailed(undefined)
                download(file.url, file.name).catch(() => setFailed(file.name))
              }}
            >
              <PaperclipIcon size={13} />
              {file.name}
            </button>
          ))}
          {failed && <span className="muted small">Could not download {failed}.</span>}
        </div>
      )}
    </article>
  )
}

// A top-to-bottom fade as an ordered (Bayer 8×8) dither, one SVG unit per cell. It tiles
// sideways as the banner's mask, so the image breaks into pixels as it meets the page.
const rows = 64
const cell = 2
const dither = (() => {
  let cells = ''
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < 8; x++) {
      let rank = 0
      for (let bit = 0; bit < 3; bit++)
        rank = (rank << 2) | ((((x ^ y) >> bit) & 1) << 1) | ((y >> bit) & 1)
      if (rank < (1 - (y + 0.5) / rows) * 64) cells += `M${x} ${y}h1v1h-1z`
    }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 ${rows}" shape-rendering="crispEdges"><path d="${cells}"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
})()

// The course image from LEARN, redrawn as a dither in its own theme color. Its space is
// held while it loads, and it is dropped if it cannot be read.
function Banner({ url }: { url: string }) {
  const image = useQuery(banner(url))
  const color = useQuery({
    queryKey: ['tint', url],
    queryFn: () => tint(image.data as Blob),
    enabled: !!image.data,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const target = canvas.current
    const box = target?.parentElement
    if (!image.data || !color.data || !target || !box) return
    let bitmap: ImageBitmap | undefined
    let frame = 0
    let disposed = false
    // Redraw when the banner resizes or the theme changes the tones.
    const draw = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!bitmap) return
        halftone(target, bitmap, box, cell, rows)
        setReady(true)
      })
    }
    const resize = new ResizeObserver(draw)
    const theme = new MutationObserver(draw)
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    createImageBitmap(image.data).then(
      (decoded) => {
        if (disposed) return decoded.close()
        bitmap = decoded
        resize.observe(box)
        theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
        scheme.addEventListener('change', draw)
      },
      () => setFailed(true),
    )
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      resize.disconnect()
      theme.disconnect()
      scheme.removeEventListener('change', draw)
      bitmap?.close()
    }
  }, [image.data, color.data])
  if (image.isError || color.isError || failed) return null
  return (
    <div
      aria-hidden="true"
      className={`banner${color.data ? ' tinted' : ''}${ready ? ' ready' : ''}`}
      style={
        {
          '--dither': dither,
          '--rows': rows,
          '--cell': `${cell}px`,
          '--hue': color.data?.hue,
          '--chroma': color.data?.chroma,
        } as CSSProperties
      }
    >
      <canvas ref={canvas} />
    </div>
  )
}

export default function Home({
  course,
  entries,
  chrome,
  after,
}: {
  course: Course
  entries: Entry[]
  chrome: Chrome
  after: () => void
}) {
  const news = useQuery(announcements(course.id))
  const [all, setAll] = useState(false)
  const [allLinks, setAllLinks] = useState(false)
  const links = useMemo(() => {
    const seen = new Set<string>()
    return entries.filter(({ topic }) => {
      if (topic.fileUrl || !topic.url?.startsWith('https://')) return false
      if (topic.url.startsWith(learn) || seen.has(topic.url)) return false
      seen.add(topic.url)
      return true
    })
  }, [entries])
  const recent = useMemo(
    () =>
      entries
        .filter((e) => e.topic.fileUrl && e.topic.updatedAt && !e.topic.locked)
        .sort((a, b) => String(b.topic.updatedAt).localeCompare(String(a.topic.updatedAt)))
        .slice(0, 6),
    [entries],
  )
  const items = news.data?.items ?? []
  const term = course.name.split(' - ').slice(1).join(' - ')
  return (
    <section className="viewer">
      <Bar
        chrome={chrome}
        course={course.id}
        home
        actions={
          <a
            className="icon"
            title="Open in LEARN"
            href={course.learnUrl}
            target="_blank"
            rel="noreferrer"
          >
            <ArrowSquareOutIcon size={16} />
          </a>
        }
      >
        <strong>Course home</strong>
      </Bar>
      <div className="canvas page">
        {course.imageUrl && <Banner key={course.imageUrl} url={course.imageUrl} />}
        <div className="home">
          <header className="hero rise">
            {term && <span className="eyebrow">{term}</span>}
            <h1>{label(course)}</h1>
          </header>
          <section className="feed" aria-labelledby="news">
            <h2 id="news">Announcements</h2>
            {news.isPending ? (
              <div className="skeleton" role="status" aria-label="Loading announcements">
                <i />
                <i />
                <i />
              </div>
            ) : news.error && !news.data ? (
              <Failure error={news.error} retry={news.refetch} />
            ) : !news.data?.available ? (
              <p className="muted empty">Announcements are turned off for this course.</p>
            ) : !items.length ? (
              <p className="muted empty">No announcements yet.</p>
            ) : (
              <>
                {(all ? items : items.slice(0, 8)).map((item, i) => (
                  <Story key={item.id} item={item} index={i} />
                ))}
                {!all && items.length > 8 && (
                  <button type="button" className="btn tonal" onClick={() => setAll(true)}>
                    Show {items.length - 8} older
                  </button>
                )}
              </>
            )}
          </section>
          <aside className="widgets">
            <section className="widget rise" style={delay(1)}>
              <h2>Quick links</h2>
              <div className="tiles">
                {tools.map(([name, Icon, path]) => (
                  <a
                    key={name}
                    className="tile"
                    href={learn + path(course.id)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Icon size={16} />
                    <span>{name}</span>
                  </a>
                ))}
              </div>
              {links.length > 0 && (
                <ul className="links">
                  {(allLinks ? links : links.slice(0, 6)).map(({ topic }) => (
                    <li key={topic.id}>
                      <a href={topic.url ?? undefined} target="_blank" rel="noreferrer">
                        <LinkSimpleIcon size={14} />
                        <span>
                          {topic.title}
                          <small>{host(topic.url ?? '')}</small>
                        </span>
                        <ArrowSquareOutIcon size={13} className="trail" />
                      </a>
                    </li>
                  ))}
                  {links.length > 6 && (
                    <li>
                      <button
                        type="button"
                        className="toggle"
                        aria-expanded={allLinks}
                        onClick={() => setAllLinks(!allLinks)}
                      >
                        {allLinks ? 'Show fewer' : `Show all ${links.length} links`}
                        <CaretDownIcon size={11} weight="bold" />
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </section>
            {recent.length > 0 && (
              <section className="widget rise" style={delay(2)}>
                <h2>Recently updated</h2>
                <ul className="links">
                  {recent.map((entry) => (
                    <li key={entry.topic.id}>
                      <To search={{ course: course.id, file: entry.topic.id }} after={after}>
                        <FileIcon topic={entry.topic} />
                        <span>
                          {entry.topic.title}
                          <small>
                            {entry.path.at(-1)?.title} · {when(entry.topic.updatedAt)}
                          </small>
                        </span>
                      </To>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>
      </div>
    </section>
  )
}
