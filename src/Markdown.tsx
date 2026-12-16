import type { ReactNode } from 'react'
import { internal } from './links'
import { To } from './ui'

// Crowdmark messages are Markdown written by instructors. This renders the common subset
// (paragraphs, line breaks, lists, headings, bold, italics, links) as React elements, so
// no HTML from the message ever reaches the page. Links to pages DWO shows open in DWO.

const inline =
  /\[([^\]]+)\]\(\s*(https?:\/\/[^\s)]+)\s*\)|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*]*?)\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g

function Link({ url, course, children }: { url: string; course?: number; children: ReactNode }) {
  const to = internal(url, course)
  if (to) return <To search={to}>{children}</To>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

function spans(text: string, course?: number): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(inline)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const key = m.index
    if (m[1] !== undefined)
      out.push(
        <Link key={key} url={m[2]} course={course}>
          {spans(m[1], course)}
        </Link>,
      )
    else if (m[3] !== undefined || m[4] !== undefined)
      out.push(<strong key={key}>{spans(m[3] ?? m[4], course)}</strong>)
    else if (m[5] !== undefined) out.push(<em key={key}>{spans(m[5], course)}</em>)
    else
      out.push(
        <Link key={key} url={m[6]} course={course}>
          {m[6]}
        </Link>,
      )
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function lines(text: string, course?: number) {
  return text
    .split('\n')
    .flatMap((line, i) => [...(i ? [<br key={`br${i}`} />] : []), ...spans(line, course)])
}

export function Markdown({ text, course }: { text: string; course?: number }) {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n\s*\n/)
  return (
    <div className="prose md">
      {blocks.map((block, i) => {
        const rows = block.split('\n')
        if (rows.every((r) => /^\s*[-*+]\s+/.test(r)))
          return (
            <ul key={i}>
              {rows.map((r, j) => (
                <li key={j}>{spans(r.replace(/^\s*[-*+]\s+/, ''), course)}</li>
              ))}
            </ul>
          )
        if (rows.every((r) => /^\s*\d+[.)]\s+/.test(r)))
          return (
            <ol key={i}>
              {rows.map((r, j) => (
                <li key={j}>{spans(r.replace(/^\s*\d+[.)]\s+/, ''), course)}</li>
              ))}
            </ol>
          )
        const heading = block.match(/^#{1,6}\s+(.*)$/)
        if (heading && rows.length === 1) return <h4 key={i}>{spans(heading[1], course)}</h4>
        return <p key={i}>{lines(block, course)}</p>
      })}
    </div>
  )
}
