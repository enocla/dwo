import {
  CircleNotchIcon,
  CornersInIcon,
  CornersOutIcon,
  HouseIcon,
  type Kind,
  KindIcon,
  LinkSimpleIcon,
  SidebarSimpleIcon,
} from './icons'
import { useRouter } from '@tanstack/react-router'
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { prefetch, type Selection, type Topic, save, stored } from './data'

// A real link, so Cmd/Ctrl-click, middle-click and "Copy link" work. A plain click navigates
// in place and pushes one history entry. Every link loads what it points to once the pointer
// rests on it (a quick sweep across the tree loads nothing), on keyboard focus, and on press.
export function To({
  search,
  after,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  ...rest
}: Omit<ComponentProps<'a'>, 'href'> & { search: Selection; after?: () => void }) {
  const router = useRouter()
  const href = router.buildLocation({ to: '/', search }).href
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <a
      {...rest}
      href={href}
      onPointerEnter={(e) => {
        onPointerEnter?.(e)
        clearTimeout(timer.current)
        // A touch also fires pointerdown, which prefetches. Work started from a touch's
        // pointerenter can make iOS Safari treat the tap as a hover and wait for a second one.
        if (e.pointerType === 'mouse') timer.current = setTimeout(() => prefetch(search), 65)
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e)
        clearTimeout(timer.current)
      }}
      onPointerDown={(e) => {
        onPointerDown?.(e)
        prefetch(search)
      }}
      onFocus={(e) => {
        onFocus?.(e)
        prefetch(search)
      }}
      onClick={(e) => {
        onClick?.(e)
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey
        )
          return
        e.preventDefault()
        after?.()
        if (router.state.location.href !== href) void router.navigate({ to: '/', search })
      }}
    />
  )
}

// Where the open file puts its own controls (the PDF toolbar) inside the bar.
export const ToolSlot = createContext<HTMLElement | null>(null)

export type Chrome = {
  hidden: boolean
  show: () => void
  focus: boolean
  toggleFocus: () => void
}

// The icon for each kind of file LEARN serves. Course pages (HTML), documents and slides all
// read as text pages; spreadsheets use the table.
const kinds: [RegExp, Kind][] = [
  [/\.pdf$/, 'pdf'],
  [/\.(html?|docx?|odt|rtf|txt|pptx?|odp|key|pages)$/, 'text'],
  [/\.(md|markdown)$/, 'markdown'],
  [/\.(csv|tsv|xlsx?|ods|numbers)$/, 'csv'],
  [/\.svg$/, 'svg'],
  [/\.(png|jpe?g|gif|webp|bmp|heic|tiff?)$/, 'image'],
  [/\.(mp4|mov|m4v|webm|mkv|avi|wmv)$/, 'video'],
  [/\.(mp3|wav|m4a|aac|ogg|flac)$/, 'audio'],
  [/\.(zip|rar|7z|tar|gz|tgz)$/, 'zip'],
  [/\.(py|ipynb)$/, 'python'],
  [/\.java$/, 'java'],
  [/\.c$/, 'c'],
  [/\.(cpp|cc|cxx)$/, 'cpp'],
  [/\.(h|hpp)$/, 'c_header'],
  [/\.(js|mjs|cjs)$/, 'javascript'],
  [/\.ts$/, 'typescript'],
  [/\.json$/, 'json'],
  [/\.xml$/, 'xml'],
  [/\.(tex|bib|sty|cls)$/, 'latex'],
]
export function FileIcon({ topic }: { topic: Topic }) {
  if (!topic.fileUrl) return <LinkSimpleIcon size={15} className="linkIcon" />
  const name = (topic.fileName ?? '').toLowerCase()
  return <KindIcon name={kinds.find(([pattern]) => pattern.test(name))?.[1] ?? 'file'} />
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
export function when(value: string | null) {
  if (!value) return ''
  const date = new Date(value)
  const days = Math.round((date.getTime() - Date.now()) / 86400000)
  if (Math.abs(days) < 7) {
    const hours = Math.round((date.getTime() - Date.now()) / 3600000)
    return Math.abs(hours) < 24 ? relative.format(hours, 'hour') : relative.format(days, 'day')
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="center" role="status">
      <span className="loading">
        <CircleNotchIcon size={16} className="spin" />
        {label}
      </span>
    </div>
  )
}

export function Failure({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div className="center">
      <p className="muted">{error.message}</p>
      <button type="button" className="btn" onClick={retry}>
        Retry
      </button>
    </div>
  )
}

// The bar above the main panel: sidebar toggle, course home, title, file controls, actions.
export function Bar({
  chrome,
  course,
  home = false,
  children,
  tools,
  actions,
}: {
  chrome: Chrome
  course: number
  home?: boolean
  children: ReactNode
  tools?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="bar">
      {chrome.hidden && !chrome.focus && (
        <button type="button" className="icon" title="Show sidebar" onClick={chrome.show}>
          <SidebarSimpleIcon size={16} />
        </button>
      )}
      <To
        search={{ course, home: true }}
        className="icon"
        title="Course home"
        aria-label="Course home"
        aria-current={home ? 'page' : undefined}
      >
        <HouseIcon size={16} />
      </To>
      <div className="crumbs">{children}</div>
      {tools}
      <div className="actions">
        {actions}
        <button
          type="button"
          className="icon"
          title={chrome.focus ? 'Exit focus mode (Esc)' : 'Focus mode'}
          aria-pressed={chrome.focus}
          onClick={chrome.toggleFocus}
        >
          {chrome.focus ? <CornersInIcon size={16} /> : <CornersOutIcon size={16} />}
        </button>
      </div>
    </div>
  )
}

// A drag handle on a panel's right edge. The width goes in the --<name> CSS variable on the page
// (which the panel's CSS reads, falling back to its default) and is saved for this browser.
// Arrow keys nudge it, and a double-click goes back to the default width.
export function Resizer({
  name,
  label,
  min,
  max,
}: {
  name: string
  label: string
  min: number
  max: number
}) {
  const handle = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(0)
  const key = `width-${name}`
  const panel = () => handle.current?.parentElement
  const set = (width: number | null) => {
    const style = document.documentElement.style
    if (width === null) style.removeProperty(`--${name}`)
    else style.setProperty(`--${name}`, `${Math.round(width)}px`)
    setNow(Math.round(panel()?.getBoundingClientRect().width ?? 0))
  }
  // Applied before paint, so a saved width never flashes the default first.
  useLayoutEffect(() => {
    const width = stored<number | null>(key, null)
    set(width === null ? null : Math.min(max, Math.max(min, width)))
  }, [key])
  const resize = (width: number) => {
    const next = Math.min(max, Math.max(min, width))
    set(next)
    save(key, Math.round(next))
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't be focused or dragged; this is the ARIA window splitter pattern.
    <div
      ref={handle}
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={now}
      tabIndex={0}
      onPointerDown={(e) => {
        const box = panel()
        if (!box || e.button !== 0) return
        e.preventDefault()
        const target = e.currentTarget
        target.setPointerCapture(e.pointerId)
        target.classList.add('dragging')
        document.documentElement.classList.add('resizing')
        const start = e.clientX
        const width = box.getBoundingClientRect().width
        const move = (event: PointerEvent) => resize(width + event.clientX - start)
        const end = () => {
          target.classList.remove('dragging')
          document.documentElement.classList.remove('resizing')
          target.removeEventListener('pointermove', move)
          target.removeEventListener('pointerup', end)
          target.removeEventListener('pointercancel', end)
        }
        target.addEventListener('pointermove', move)
        target.addEventListener('pointerup', end)
        target.addEventListener('pointercancel', end)
      }}
      onDoubleClick={() => {
        set(null)
        save(key, null)
      }}
      onKeyDown={(e) => {
        const box = panel()
        if (!box || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        resize(box.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? -16 : 16))
      }}
    />
  )
}
