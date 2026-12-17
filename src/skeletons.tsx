// Placeholders shaped like what is loading, built from the real layout classes so nothing moves
// when the content arrives. Each announces itself once as a status; its pieces have no text.
import type { CSSProperties } from 'react'

// One shimmering bar. Width and height default to a line of text.
export function Sk({
  w = '100%',
  h = 12,
  round = false,
  style,
}: {
  w?: number | string
  h?: number
  round?: boolean
  style?: CSSProperties
}) {
  return <i className={round ? 'sk round' : 'sk'} style={{ width: w, height: h, ...style }} />
}

const treeWidths = ['62%', '48%', '70%', '55%', '40%', '66%', '52%', '58%', '44%']

// Rows of the file tree: an icon and a name.
export function TreeSkeleton({ rows = treeWidths.length }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading files">
      {treeWidths.slice(0, rows).map((w) => (
        <div key={w} className="row skRow">
          <Sk w={16} h={16} />
          <Sk w={w} />
        </div>
      ))}
    </div>
  )
}

// A course page: the eyebrow, title and subtitle of its head, then cards.
export function PageSkeleton() {
  return (
    <div className="sheet" role="status" aria-label="Loading page">
      <header className="sheetHead">
        <Sk w={96} h={24} round />
        <Sk w="45%" h={40} style={{ marginTop: 16 }} />
        <Sk w="30%" style={{ marginTop: 14 }} />
      </header>
      <div className="skeleton">
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}

// A course page in its panel, while the page's code loads.
export function ViewSkeleton() {
  return (
    <section className="viewer">
      <div className="bar">
        <Sk w={160} h={14} />
      </div>
      <div className="canvas page">
        <PageSkeleton />
      </div>
    </section>
  )
}

const pageLines = ['38%', '100%', '94%', '97%', '62%', '', '100%', '91%', '96%', '88%', '45%']

// A document: white pages on the paper, lines of text on the first.
export function DocumentSkeleton() {
  return (
    <div className="docSkeleton" role="status" aria-label="Loading document">
      {[0, 1].map((page) => (
        <div key={page} className="pageSk">
          {page === 0 &&
            pageLines.map((w, i) =>
              w ? <Sk key={i} w={w} h={i === 0 ? 20 : 10} /> : <span key={i} className="gap" />,
            )}
        </div>
      ))}
    </div>
  )
}

// Search results: an icon, a title and where it is.
export function HitsSkeleton() {
  return (
    <div role="status" aria-label="Loading results">
      {['52%', '38%', '61%', '45%'].map((w) => (
        <div key={w} className="skHit">
          <Sk w={16} h={16} />
          <span>
            <Sk w={w} />
            <Sk w="28%" h={10} style={{ marginTop: 6 }} />
          </span>
        </div>
      ))}
    </div>
  )
}

// A few lines of text, for small boxes.
export function LinesSkeleton({ label }: { label: string }) {
  return (
    <div className="skLines" role="status" aria-label={label}>
      <Sk w="72%" />
      <Sk w="48%" />
    </div>
  )
}

const tabWidths = [64, 72, 72, 56]

// The whole workspace before the courses arrive: header, sidebar panels and the page.
export function ShellSkeleton() {
  return (
    <div className="shellSkeleton" role="status" aria-label="Loading your courses">
      <header className="top">
        <div className="search">
          <Sk w={14} h={14} round />
          <Sk w={56} />
        </div>
        <nav>
          {tabWidths.map((w, i) => (
            <span key={i} className="tabSk">
              <Sk w={w} />
            </span>
          ))}
        </nav>
      </header>
      <main className="workspace">
        <aside className="rail">
          <div className="railHead">
            <div className="bar">
              <Sk w={80} h={14} />
            </div>
            <div className="row skRow">
              <Sk w={16} h={16} />
              <Sk w="40%" />
            </div>
            <div className="row skRow">
              <Sk w={16} h={16} />
              <Sk w="28%" />
            </div>
          </div>
          <div className="tree">
            <TreeSkeleton />
          </div>
        </aside>
        <ViewSkeleton />
      </main>
    </div>
  )
}
