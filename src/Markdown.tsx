import 'katex/dist/katex.min.css'
import katex from 'katex'
import { type ReactNode, useMemo } from 'react'
import { internal } from './links'
import { To } from './ui'

// Crowdmark messages and grader comments are Markdown with TeX math, written by instructors
// and TAs. This renders the common subset (paragraphs, line breaks, lists, headings, bold,
// italics, links) as React elements, and math with KaTeX, so no HTML from the text ever
// reaches the page. Links to pages DWO shows open in DWO.

const inline =
  /\[([^\]]+)\]\(\s*(https?:\/\/[^\s)]+)\s*\)|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*]*?)\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g
// $$…$$ and \[…\] are display math; $…$ and \(…\) are inline. A lone $ (as in "$5 and $10")
// is not math: the opening $ must be followed, and the closing one preceded, by a non-space.
const math =
  /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?=\S)([^$\n]*?[^\s\\$])\$(?!\d)/g

function Tex({ tex, display }: { tex: string; display: boolean }) {
  // KaTeX output is safe HTML while `trust` is off: it allows no links, styles or raw HTML
  // from the source. Errors render as the source text in red instead of throwing.
  const html = useMemo(
    () =>
      katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
        maxSize: 20,
        maxExpand: 500,
      }),
    [tex, display],
  )
  return (
    <span
      className={display ? 'tex display' : 'tex'}
      dangerouslySetInnerHTML={{ __html: html /* KaTeX with trust off. */ }}
    />
  )
}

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

// Math first, so its underscores and asterisks are not read as emphasis; then line breaks and
// inline Markdown in the text between.
function rich(text: string, course?: number): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  const prose = (part: string, at: number) => {
    for (const [i, line] of part.split('\n').entries()) {
      if (i) out.push(<br key={`br${at}-${i}`} />)
      out.push(...spans(line, course))
    }
  }
  for (const m of text.matchAll(math)) {
    if (m.index > last) prose(text.slice(last, m.index), last)
    const display = m[1] !== undefined || m[2] !== undefined
    out.push(
      <Tex key={`tex${m.index}`} tex={(m[1] ?? m[2] ?? m[3] ?? m[4]).trim()} display={display} />,
    )
    last = m.index + m[0].length
  }
  if (last < text.length) prose(text.slice(last), last)
  return out
}

export function Markdown({
  text,
  course,
  lead,
}: {
  text: string
  course?: number
  // Shown at the start of the first paragraph, such as a comment's points.
  lead?: ReactNode
}) {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n\s*\n/)
  return (
    <div className="prose md">
      {blocks.map((block, i) => {
        const rows = block.split('\n')
        const first = i === 0 ? lead : null
        if (rows.every((r) => /^\s*[-*+]\s+/.test(r)))
          return (
            <ul key={i}>
              {rows.map((r, j) => (
                <li key={j}>{rich(r.replace(/^\s*[-*+]\s+/, ''), course)}</li>
              ))}
            </ul>
          )
        if (rows.every((r) => /^\s*\d+[.)]\s+/.test(r)))
          return (
            <ol key={i}>
              {rows.map((r, j) => (
                <li key={j}>{rich(r.replace(/^\s*\d+[.)]\s+/, ''), course)}</li>
              ))}
            </ol>
          )
        const heading = block.match(/^#{1,6}\s+(.*)$/)
        if (heading && rows.length === 1)
          return (
            <h4 key={i}>
              {first}
              {rich(heading[1], course)}
            </h4>
          )
        return (
          <p key={i}>
            {first}
            {rich(block, course)}
          </p>
        )
      })}
    </div>
  )
}
