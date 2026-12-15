import {
  CircleNotchIcon,
  FileHtmlIcon,
  FileIcon as PlainFileIcon,
  FilePdfIcon,
  LinkSimpleIcon,
  SidebarSimpleIcon,
} from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { pdf, type Topic } from './data'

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

// The bar above the main panel: sidebar toggle, title, actions.
export function Bar({
  hidden,
  show,
  children,
  actions,
}: {
  hidden: boolean
  show: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="bar">
      {hidden && (
        <button type="button" className="icon" title="Show sidebar" onClick={show}>
          <SidebarSimpleIcon size={18} />
        </button>
      )}
      <div className="crumbs">{children}</div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  )
}
