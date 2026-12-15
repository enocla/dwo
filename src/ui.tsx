import {
  CircleNotchIcon,
  CornersInIcon,
  CornersOutIcon,
  FileHtmlIcon,
  FileIcon as PlainFileIcon,
  FilePdfIcon,
  LinkSimpleIcon,
  SidebarSimpleIcon,
} from '@phosphor-icons/react'
import { useRouter } from '@tanstack/react-router'
import { type ComponentProps, createContext, type ReactNode, useEffect, useRef } from 'react'
import { pdf, prefetch, type Selection, type Topic } from './data'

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
        timer.current = setTimeout(() => prefetch(search), e.pointerType === 'mouse' ? 65 : 0)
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

export function FileIcon({ topic }: { topic: Topic }) {
  const isPdf = pdf(topic)
  const Icon = !topic.fileUrl
    ? LinkSimpleIcon
    : isPdf
      ? FilePdfIcon
      : /\.html?$/i.test(topic.fileName ?? '')
        ? FileHtmlIcon
        : PlainFileIcon
  return <Icon size={17} className={isPdf ? 'pdfIcon' : 'fileIcon'} />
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
        <CircleNotchIcon size={18} className="spin" />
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

// The bar above the main panel: sidebar toggle, title, file controls, actions.
export function Bar({
  chrome,
  children,
  tools,
  actions,
}: {
  chrome: Chrome
  children: ReactNode
  tools?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="bar">
      {chrome.hidden && !chrome.focus && (
        <button type="button" className="icon" title="Show sidebar" onClick={chrome.show}>
          <SidebarSimpleIcon size={18} />
        </button>
      )}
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
          {chrome.focus ? <CornersInIcon size={18} /> : <CornersOutIcon size={18} />}
        </button>
      </div>
    </div>
  )
}
