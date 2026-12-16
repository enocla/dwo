import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CaretRightIcon,
  MagnifyingGlassIcon,
  PaperclipIcon,
} from '@phosphor-icons/react'
import type { UseQueryResult } from '@tanstack/react-query'
import { type CSSProperties, type ReactNode, useState } from 'react'
import { type Course, download, type File, label, type View } from './data'
import { pageName } from './nav'
import { Bar, type Chrome, Failure, To } from './ui'

export const delay = (i: number) => ({ '--i': Math.min(i, 8) }) as CSSProperties

// A date and time in full, for deadlines.
export function stamp(value: string | null, allDay = false) {
  if (!value) return ''
  const date = new Date(value)
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    ...(allDay ? {} : { hour: 'numeric', minute: '2-digit' }),
  })
}
export const fmt = (n: number | null | undefined, places = 2) =>
  n === null || n === undefined
    ? '–'
    : n.toLocaleString(undefined, { maximumFractionDigits: places })
export const future = (value: string | null) => !!value && Date.parse(value) > Date.now()

export function Loaded<T>({
  query,
  children,
  label: name = 'Loading',
}: {
  query: UseQueryResult<T>
  children: (data: T) => ReactNode
  label?: string
}) {
  if (query.data !== undefined) return children(query.data)
  if (query.error) return <Failure error={query.error} retry={query.refetch} />
  return (
    <div className="skeleton" role="status" aria-label={name}>
      <i />
      <i />
      <i />
    </div>
  )
}

// The frame every course page shares: the bar, a crumb back to the page's list, a title.
export function Sheet({
  course,
  chrome,
  view,
  title,
  sub,
  learnUrl,
  learnLabel = 'Open in LEARN',
  wide = false,
  children,
}: {
  course: Course
  chrome: Chrome
  view: View
  title?: string
  sub?: ReactNode
  learnUrl?: string | null
  learnLabel?: string
  wide?: boolean
  children: ReactNode
}) {
  const name = pageName(view)
  return (
    <section className="viewer">
      <Bar
        chrome={chrome}
        course={course.id}
        actions={
          learnUrl && (
            <a className="icon" title={learnLabel} href={learnUrl} target="_blank" rel="noreferrer">
              <ArrowSquareOutIcon size={16} />
            </a>
          )
        }
      >
        {title ? (
          <>
            <span>
              <To search={{ course: course.id, view }}>{name}</To>
              <CaretRightIcon size={11} />
            </span>
            <strong>{title}</strong>
          </>
        ) : (
          <strong>{name}</strong>
        )}
      </Bar>
      <div className="canvas page">
        <div className={`sheet${wide ? ' wide' : ''}`}>
          <header className="sheetHead rise">
            {title ? (
              <To className="back" search={{ course: course.id, view }}>
                <ArrowLeftIcon size={13} />
                {name}
              </To>
            ) : (
              <span className="eyebrow">{label(course)}</span>
            )}
            <h1>{title ?? name}</h1>
            {sub && <div className="sub">{sub}</div>}
          </header>
          {children}
        </div>
      </div>
    </section>
  )
}

export function Files({ files }: { files: File[] }) {
  const [failed, setFailed] = useState<string>()
  if (!files.length) return null
  return (
    <div className="chips">
      {files.map((file) => (
        <button
          type="button"
          key={`${file.id}-${file.url}`}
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
  )
}

export function Search({
  value,
  set,
  label: name,
}: {
  value: string
  set: (v: string) => void
  label: string
}) {
  return (
    <label className="filter">
      <MagnifyingGlassIcon size={14} />
      <input
        type="search"
        placeholder={name}
        aria-label={name}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
export const matches = (query: string, ...fields: (string | null | undefined)[]) => {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const text = fields.join(' ').toLowerCase()
  return words.every((w) => text.includes(w))
}

export function Meter({ percent }: { percent: number | null }) {
  return (
    <span className="meter" aria-hidden="true">
      <i style={{ width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }} />
    </span>
  )
}
