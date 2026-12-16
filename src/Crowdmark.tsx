import { ArrowSquareOutIcon, CheckCircleIcon, LinkSimpleIcon } from '@phosphor-icons/react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BoxKey, type BoxRow, Boxes } from './Boxes'
import {
  type Annotation,
  type Assessment,
  type Course,
  crowdmark,
  crowdmarkChoice,
  crowdmarkCourses,
  label,
  type Result,
  result as resultQuery,
  save,
  type Stats,
  stored,
} from './data'
import { stats as summarize } from '../lib/crowdmark/stats.ts'
import { Markdown } from './Markdown'
import { delay, fmt, Loaded, Meter, Sheet, stamp } from './sheet'
import { type Chrome, To, when } from './ui'

const statusNames: Record<Assessment['status'], string> = {
  graded: 'Graded',
  submitted: 'Submitted',
  missing: 'Missing',
  open: 'Open',
  pending: 'Not graded yet',
}

// Pick the Crowdmark course for a LEARN course by hand, when code and term do not match.
function Chooser({
  course,
  chosen,
  choose,
}: {
  course: Course
  chosen: string | null
  choose: (slug: string | null) => void
}) {
  const query = useQuery(crowdmarkCourses())
  return (
    <Loaded query={query}>
      {(data) => {
        const list = [...data.items].sort(
          (a, b) =>
            Number(a.archived) - Number(b.archived) ||
            Number(a.learnCourseId !== null) - Number(b.learnCourseId !== null) ||
            a.name.localeCompare(b.name),
        )
        return (
          <section className="group rise">
            <header>
              <h2>Which Crowdmark course is {label(course)}?</h2>
            </header>
            <p className="muted small">
              DWO matches courses by code and term. Pick one to link it to this course on this
              device.
            </p>
            <ul className="list choose">
              {list.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="entry row-entry"
                    aria-pressed={chosen === c.id}
                    onClick={() => choose(c.id)}
                  >
                    <strong>{c.name}</strong>
                    <span className="meta">
                      {c.archived && <span className="badge muted">Archived</span>}
                      {c.learnCourseId !== null && c.learnCourseId !== course.id && (
                        <span>Matched elsewhere</span>
                      )}
                      <span>
                        {c.assessmentCount} assessment{c.assessmentCount === 1 ? '' : 's'}
                      </span>
                      {chosen === c.id && <CheckCircleIcon size={14} weight="fill" />}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {chosen && (
              <button type="button" className="btn ghost" onClick={() => choose(null)}>
                Go back to automatic matching
              </button>
            )}
          </section>
        )
      }}
    </Loaded>
  )
}

export default function Crowdmark({
  course,
  chrome,
  item,
}: {
  course: Course
  chrome: Chrome
  item?: string | number
}) {
  const [chosen, setChosen] = useState(() => crowdmarkChoice(course.id))
  const [choosing, setChoosing] = useState(false)
  const query = useQuery(crowdmark(course.id))
  function choose(slug: string | null) {
    save(`crowdmark-${course.id}`, slug)
    setChosen(slug)
    setChoosing(false)
  }
  if (item) {
    const found = query.data?.items.find((a) => a.slug === String(item))
    if (found?.resultId)
      return <ResultPage course={course} chrome={chrome} assessment={found} id={found.resultId} />
    return (
      <Sheet
        course={course}
        chrome={chrome}
        view="crowdmark"
        title={found?.title ?? 'Assessment'}
        learnUrl={found?.crowdmarkUrl}
        learnLabel="Open in Crowdmark"
      >
        <Loaded query={query}>
          {() => (
            <p className="muted empty">
              {found
                ? `${statusNames[found.status]}. Results show here once marks are sent.`
                : 'This assessment is not in your Crowdmark course.'}
            </p>
          )}
        </Loaded>
      </Sheet>
    )
  }
  const data = query.data
  const linked = data?.course
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="crowdmark"
      learnUrl={linked?.crowdmarkUrl}
      learnLabel="Open in Crowdmark"
      sub={
        linked && (
          <>
            <span className="muted">{linked.name}</span>
            <button type="button" className="link" onClick={() => setChoosing(!choosing)}>
              {choosing ? 'Cancel' : 'Not this course?'}
            </button>
          </>
        )
      }
    >
      <Loaded query={query} label="Loading Crowdmark">
        {(data) =>
          choosing || !data.course ? (
            <>
              {!data.course && !chosen && (
                <p className="muted empty">No Crowdmark course matched {label(course)}.</p>
              )}
              <Chooser course={course} chosen={chosen} choose={choose} />
            </>
          ) : (
            <Overview course={course} items={data.items} />
          )
        }
      </Loaded>
    </Sheet>
  )
}

// How class results read, remembered and shared by the list and every paper: percentages of
// full marks unless you pick points, and without zeros (mostly students who never wrote)
// unless you ask for them.
type Units = 'percent' | 'points'
function usePreference<T>(name: string, fallback: T) {
  const [value, setValue] = useState(() => stored<T>(name, fallback))
  const choose = (next: T) => {
    save(name, next)
    setValue(next)
  }
  return [value, choose] as const
}
function useClassView() {
  const [units, setUnits] = usePreference<Units>('crowdmark-units', 'percent')
  const [noZeros, setNoZeros] = usePreference('crowdmark-no-zeros', true)
  const controls = (
    <div className="unitBar">
      <div className="segmented units">
        <label>
          <input
            type="checkbox"
            role="switch"
            aria-checked={noZeros}
            checked={noZeros}
            onChange={(e) => setNoZeros(e.target.checked)}
          />
          Exclude zeros
        </label>
      </div>
      <UnitSwitch units={units} choose={setUnits} />
    </div>
  )
  return { units, noZeros, controls }
}

// The class's results, recomputed around your score without the zeros when they're excluded.
type ClassStats = Stats & { excluded: number }
function classStats(d: Stats, mine: number | null, noZeros: boolean): ClassStats {
  const kept = noZeros ? d.scores.filter((s) => s !== 0) : d.scores
  const again = kept.length < d.scores.length ? summarize(kept, mine) : null
  return again
    ? { ...d, ...again, scores: kept, excluded: d.scores.length - kept.length }
    : { ...d, excluded: 0 }
}
const inUnits = (
  units: Units,
  value: number | null | undefined,
  outOf: number | null | undefined,
) =>
  value === null || value === undefined
    ? '–'
    : units === 'percent' && outOf
      ? `${fmt((value / outOf) * 100, 1)}%`
      : fmt(value)

function UnitSwitch({ units, choose }: { units: Units; choose: (next: Units) => void }) {
  return (
    <div className="segmented units" role="radiogroup" aria-label="Show class results as">
      {(
        [
          ['percent', '%'],
          ['points', 'Points'],
        ] as const
      ).map(([value, name]) => (
        <label key={value}>
          <input
            type="radio"
            name="crowdmark-units"
            value={value}
            checked={units === value}
            onChange={() => choose(value)}
          />
          {name}
        </label>
      ))}
    </div>
  )
}

// A section's assessments as box plots on one percent scale, in list order.
function SectionBoxes({
  list,
  byId,
  noZeros,
}: {
  list: Assessment[]
  byId: Map<string, { data?: Result; isPending: boolean; dataUpdatedAt: number } | undefined>
  noZeros: boolean
}) {
  const waiting = list.some((a) => byId.get(a.id)?.isPending)
  // The list and map are rebuilt on every render, so the rows (and the chart) are kept until
  // an assessment or its loaded result actually changes.
  const version = list.map((a) => `${a.id}:${byId.get(a.id)?.dataUpdatedAt ?? 0}`).join()
  const rows = useMemo(
    () =>
      waiting
        ? []
        : list.flatMap((a) => {
            const row = percentRow(a, byId.get(a.id)?.data, noZeros)
            return row ? [row] : []
          }),
    [waiting, version, noZeros],
  )
  // While the papers load, a skeleton the chart's size: a row per assessment, the axis, the key.
  const loading = list.filter((a) => byId.has(a.id)).length
  if (waiting)
    return (
      <div className="boxPanel pending" role="status" aria-label="Loading class results">
        {Array.from({ length: loading }, (_, i) => (
          <div key={list[i]?.id ?? i} className="skelRow">
            <i className="label" />
            <i
              className="bar"
              style={{ marginLeft: `${34 + ((i * 17) % 22)}%`, width: `${16 + ((i * 7) % 12)}%` }}
            />
          </div>
        ))}
        <i className="axis" />
        <i className="key" />
      </div>
    )
  if (!rows.length) return null
  return (
    <div className="boxPanel">
      <Boxes
        rows={rows}
        max={100}
        unit="%"
        label={`Class results for ${rows.map((r) => r.label).join(', ')}, in percent`}
      />
      <BoxKey />
    </div>
  )
}

function Overview({ course, items }: { course: Course; items: Assessment[] }) {
  // Each marked paper carries its class's scores; loading them here also readies the papers.
  const marked = items.filter((a) => a.resultId)
  const results = useQueries({ queries: marked.map((a) => resultQuery(a.resultId as string)) })
  const byId = new Map(marked.map((a, i) => [a.id, results[i]]))
  const { units, noZeros, controls } = useClassView()
  if (!items.length) return <p className="muted empty">No assessments yet.</p>
  const graded = items.filter((a) => a.percent !== null)
  const average = graded.length
    ? graded.reduce((sum, a) => sum + (a.percent ?? 0), 0) / graded.length
    : null
  const groups = (['test', 'assignment', 'other'] as const)
    .map((kind) => [kind, items.filter((a) => a.kind === kind)] as const)
    .filter(([, list]) => list.length)
  return (
    <>
      <div className="stats rise">
        {average !== null && (
          <div className="stat lead">
            <small>Average</small>
            <strong>{fmt(average, 1)}%</strong>
            <span>across graded work</span>
          </div>
        )}
        <div className="stat">
          <small>Graded</small>
          <strong>{graded.length}</strong>
          <span>of {items.length}</span>
        </div>
        {graded[0] && (
          <div className="stat">
            <small>Latest</small>
            <strong>{fmt(graded[0].percent, 1)}%</strong>
            <span>{graded[0].title}</span>
          </div>
        )}
      </div>
      {marked.length > 0 && controls}
      {groups.map(([kind, list], g) => (
        <section key={kind} className="group rise" style={delay(g + 1)}>
          <header>
            <h2>{kind === 'test' ? 'Tests' : kind === 'assignment' ? 'Assignments' : 'Other'}</h2>
          </header>
          <SectionBoxes list={list} byId={byId} noZeros={noZeros} />
          <ul className="list">
            {list.map((a) => {
              const r = byId.get(a.id)?.data
              const d = r?.distribution && classStats(r.distribution, r.score.points, noZeros)
              const body = (
                <>
                  <span className="what">
                    <strong>{a.title}</strong>
                    <span className="meta">
                      <span className={`badge ${a.status}`}>{statusNames[a.status]}</span>
                      {byId.get(a.id)?.isPending && <i className="metaSkel" aria-hidden />}
                      {r?.score.points != null && (
                        <span className="pts">
                          {fmt(r.score.points)} / {fmt(r.score.max)}
                        </span>
                      )}
                      {d && <span>Mean {inUnits(units, d.mean, d.outOf ?? r?.score.max)}</span>}
                      {d?.percentile != null && (
                        <span>{ordinal(Math.round(d.percentile))} percentile</span>
                      )}
                      {d && <span>{d.count} students</span>}
                      {a.gradedAt ? (
                        <time dateTime={a.gradedAt}>Marked {when(a.gradedAt)}</time>
                      ) : (
                        <>
                          {a.submittedAt && (
                            <time dateTime={a.submittedAt}>Submitted {stamp(a.submittedAt)}</time>
                          )}
                          {a.due && <time dateTime={a.due}>Due {stamp(a.due)}</time>}
                        </>
                      )}
                    </span>
                  </span>
                  {a.percent !== null && (
                    <>
                      <Meter percent={a.percent} />
                      <span className="score">
                        <strong>{fmt(a.percent, 1)}%</strong>
                      </span>
                    </>
                  )}
                </>
              )
              return (
                <li key={a.id}>
                  {a.resultId && a.slug ? (
                    <To
                      className="entry assessment"
                      search={{ course: course.id, view: 'crowdmark', item: a.slug }}
                    >
                      {body}
                    </To>
                  ) : (
                    <div className="entry assessment">{body}</div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </>
  )
}

// Crowdmark titles often repeat the term and course ("Fall 2026 CS 245 Midterm").
const short = (title: string) =>
  title.replace(/^(fall|winter|spring|summer)\s+\d{4}\s+[a-z]{2,6}\s*\d{3}[a-z]?\s+/i, '')

// One assessment's class results in percent, for a section's box plots.
function percentRow(a: Assessment, r: Result | undefined, noZeros: boolean): BoxRow | null {
  const d = r?.distribution && classStats(r.distribution, r.score.points, noZeros)
  const outOf = d?.outOf ?? r?.score.max
  if (!d || !outOf || !d.scores.length) return null
  const pct = (v: number) => (v / outOf) * 100
  return {
    key: a.id,
    label: short(a.title),
    scores: d.scores.map(pct),
    mean: pct(d.mean),
    mine: r.score.points === null ? null : pct(r.score.points),
  }
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

// One bar per score: the paper's step (whole, half, quarter or tenth marks) sets the bars, so
// nothing is binned. Only a scale too fine for that (over 200 bars) is grouped evenly.
function bars(stats: Stats) {
  const outOf = Math.max(stats.outOf ?? stats.max, stats.max, 1)
  const fits = (step: number) =>
    stats.scores.every((s) => Math.abs(s / step - Math.round(s / step)) < 1e-6)
  const found = [1, 0.5, 0.25, 0.1].find(fits)
  const exact = found !== undefined && outOf / found <= 200
  const step = exact ? (found as number) : outOf / 100
  const count = Math.round(outOf / step) + 1
  const at = (s: number) => Math.max(0, Math.min(count - 1, Math.round(s / step)))
  const counts = new Array(count).fill(0)
  for (const s of stats.scores) counts[at(s)]++
  return { counts, step, outOf, exact, at }
}

// The class's scores as a histogram, with your bar marked and the mean drawn across.
function Distribution({ stats, mine, units }: { stats: Stats; mine: number | null; units: Units }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const { counts, step, outOf, exact, at } = useMemo(() => bars(stats), [stats])
  const height = 168
  const top = 22
  const bottom = 22
  const plot = height - top - bottom
  const peak = Math.max(...counts, 1)
  const slot = width / counts.length
  const bar = Math.max(1, Math.min(24, slot - 2))
  const mineAt = mine === null ? null : at(mine)
  // Bar i is centred on the score i × step.
  const x = (value: number) => (value / step + 0.5) * slot
  const radius = Math.min(4, bar / 2)
  return (
    <div className="dist" ref={ref}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`Class scores out of ${fmt(outOf)}: mean ${fmt(stats.mean)}, median ${fmt(stats.median)}${mine !== null ? `, yours ${fmt(mine)}` : ''}`}
        >
          {<line className="axis" x1={0} x2={width} y1={top + plot + 0.5} y2={top + plot + 0.5} />}
          {counts.map((n, i) => {
            const h = n ? Math.max(2, (n / peak) * plot) : 0
            const left = i * slot + (slot - bar) / 2
            const y = top + plot - h
            const r = Math.min(radius, h)
            return (
              <g key={i}>
                {h > 0 && (
                  <path
                    className={i === mineAt ? 'bar you' : 'bar'}
                    d={`M${left} ${top + plot}V${y + r}Q${left} ${y} ${left + r} ${y}H${left + bar - r}Q${left + bar} ${y} ${left + bar} ${y + r}V${top + plot}Z`}
                  />
                )}
                {
                  <rect
                    className="hit"
                    x={i * slot}
                    y={0}
                    width={slot}
                    height={height}
                    onPointerEnter={() => setHover(i)}
                    onPointerLeave={() => setHover(null)}
                  />
                }
              </g>
            )
          })}
          {
            <>
              <line
                className="mean"
                x1={x(stats.mean)}
                x2={x(stats.mean)}
                y1={top - 4}
                y2={top + plot}
              />
              <text
                className="label"
                x={x(stats.mean)}
                y={top - 8}
                textAnchor={stats.mean > outOf * 0.8 ? 'end' : 'middle'}
              >
                Mean {inUnits(units, stats.mean, outOf)}
              </text>
              {mineAt !== null && mine !== null && (
                <text
                  className="label you"
                  x={mineAt * slot + slot / 2}
                  y={top + plot - (counts[mineAt] / peak) * plot - 6}
                  textAnchor="middle"
                >
                  You
                </text>
              )}
              <text className="tick" x={slot / 2} y={height - 6} textAnchor="middle">
                {inUnits(units, 0, outOf)}
              </text>
              <text className="tick" x={width - slot / 2} y={height - 6} textAnchor="middle">
                {inUnits(units, outOf, outOf)}
              </text>
            </>
          }
        </svg>
      )}
      {hover !== null && (
        <div
          className="tip"
          style={{ left: Math.min(Math.max(hover * slot + slot / 2, 60), width - 60) }}
        >
          <strong>
            {counts[hover]} {counts[hover] === 1 ? 'student' : 'students'}
          </strong>
          <span>
            scored {exact ? '' : 'about '}
            {units === 'percent'
              ? `${inUnits(units, hover * step, outOf)} (${fmt(hover * step, 2)} / ${fmt(outOf)})`
              : fmt(hover * step, 2)}
            {hover === mineAt ? ', like you' : ''}
          </span>
        </div>
      )}
    </div>
  )
}

// Full marks, partial credit or none, for a question's score pill.
const pillFor = (points: number | null, max: number | null) =>
  points === null || !max ? '' : points >= max ? 'full' : points > 0 ? 'part' : 'none'

const inks: Record<string, string> = {
  red: '#d1435d',
  blue: '#3565e0',
  green: '#22945a',
  black: '#1d1d1f',
}
const ink = (colour: string) => inks[colour.toLowerCase()] ?? colour

// Crowdmark's bubble sheet, measured as fractions of the frame between its corner marks:
// four columns of 25 questions, options A to E, with a gap after every fifth row.
const sheet = { x: 0.0566, y: 0.233, option: 0.03745, column: 0.257, row: 0.02457 }
const bubble = { width: 0.034, height: 0.0145 }

function Bubbles({
  omr,
  width,
  height,
}: {
  omr: NonNullable<Result['questions'][number]['omr']>
  width: number
  height: number
}) {
  const { frame } = omr
  const x = (fx: number) => (frame.left + frame.width * fx) * width
  const y = (fy: number) => (frame.top + frame.height * fy) * height
  const w = bubble.width * frame.width * width
  const h = bubble.height * frame.height * height
  return omr.items.map((item) => {
    const column = Math.floor(item.index / 25)
    const row = item.index % 25
    const cx = (option: number) => x(sheet.x + column * sheet.column + option * sheet.option)
    const cy = y(sheet.y + (row + Math.floor(row / 5)) * sheet.row)
    const same =
      item.key.length === item.marked.length && item.key.every((o) => item.marked.includes(o))
    const right = item.points === null ? same : item.points > 0
    const wrong = item.marked.filter((o) => !item.key.includes(o))
    return (
      <g key={item.index} className="omr">
        {item.key.map((o) => (
          <rect
            key={`k${o}`}
            className="key"
            x={cx(o) - w / 2}
            y={cy - h / 2}
            width={w}
            height={h}
            rx={h / 2}
          />
        ))}
        {wrong.map((o) => (
          <rect
            key={`m${o}`}
            className="wrong"
            x={cx(o) - w / 2}
            y={cy - h / 2}
            width={w}
            height={h}
            rx={h / 2}
          />
        ))}
        <text
          className={right ? 'right' : 'wrong'}
          x={cx(4) + w * 0.95}
          y={cy}
          fontSize={h * 1.5}
          dominantBaseline="central"
        >
          {right ? '✓' : '✗'}
        </text>
      </g>
    )
  })
}

function PageScan({
  page,
  annotations,
  questions,
  reload,
  course,
}: {
  page: Result['pages'][number]
  annotations: Annotation[]
  questions: Result['questions']
  reload: () => void
  course: number
}) {
  const width = page.width ?? 1275
  const height = page.height ?? 1650
  const strokes = annotations.filter((a) => a.kind !== 'comment')
  const comments = annotations.filter((a) => a.kind === 'comment')
  return (
    <figure
      className="scan rise"
      id={`page-${page.id}`}
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {page.url ? (
        <img
          src={page.url}
          alt={`Page ${page.number}`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={reload}
        />
      ) : (
        <div className="center muted">Page {page.number} is not available</div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {strokes.map((a) =>
          a.kind === 'box' ? (
            <rect
              key={a.id}
              x={a.x}
              y={a.y}
              width={a.width}
              height={a.height}
              stroke={ink(a.colour)}
            />
          ) : a.kind === 'stamp' || a.kind === 'ink' ? (
            <path key={a.id} d={a.d} stroke={ink(a.colour)} className={a.kind} />
          ) : null,
        )}
        {questions.map(
          (q) =>
            q.omr?.pageId === page.id && (
              <Bubbles key={q.id} omr={q.omr} width={width} height={height} />
            ),
        )}
      </svg>
      {questions
        .filter((q) => q.anchor?.pageId === page.id)
        .map((q) => (
          <span
            key={q.id}
            id={`question-${q.id}`}
            className={`anchor ${pillFor(q.points, q.max)}`}
            style={{ left: `${(q.anchor?.x ?? 0) * 100}%`, top: `${(q.anchor?.y ?? 0) * 100}%` }}
          >
            {q.label}
            <b>
              {fmt(q.points)}/{fmt(q.max)}
            </b>
          </span>
        ))}
      {comments.map(
        (a) =>
          a.kind === 'comment' && (
            <div
              key={a.id}
              className="note"
              // Crowdmark's x and y are the comment's top-left corner, in percent of the page.
              // Near the right edge the comment is pulled back just enough to stay readable.
              style={
                {
                  left: `${Math.min(a.x, 72)}%`,
                  top: `${a.y}%`,
                  '--room': `${100 - Math.min(a.x, 72) - 1}%`,
                  '--ink': ink(a.colour),
                } as CSSProperties
              }
            >
              <div className="body">
                <Markdown
                  text={a.text}
                  course={course}
                  lead={
                    a.points !== null && (
                      <b>{a.points > 0 ? `+${fmt(a.points)}` : fmt(a.points).replace('-', '−')}</b>
                    )
                  }
                />
              </div>
            </div>
          ),
      )}
      <figcaption>Page {page.number}</figcaption>
    </figure>
  )
}

function ResultPage({
  course,
  chrome,
  assessment,
  id,
}: {
  course: Course
  chrome: Chrome
  assessment: Assessment
  id: string
}) {
  const query = useQuery(resultQuery(id))
  const { units, noZeros, controls } = useClassView()
  // Page links expire after a few hours. A page that fails to load fetches fresh links, once.
  const reloaded = useRef(false)
  const reload = () => {
    if (reloaded.current) return
    reloaded.current = true
    void query.refetch()
  }
  useEffect(() => {
    document.title = `${assessment.title} · ${label(course)} · DWO`
  }, [assessment, course])
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="crowdmark"
      title={assessment.title}
      learnUrl={assessment.crowdmarkUrl}
      learnLabel="Open in Crowdmark"
      wide
      sub={
        assessment.gradedAt && <span className="muted">Marked {stamp(assessment.gradedAt)}</span>
      }
    >
      <Loaded query={query} label="Loading result">
        {(r) => {
          const dist = r.distribution && classStats(r.distribution, r.score.points, noZeros)
          const byPage = new Map<string, Annotation[]>()
          for (const a of r.annotations)
            if (a.pageId) byPage.set(a.pageId, [...(byPage.get(a.pageId) ?? []), a])
          return (
            <div className="result">
              <section className="summary rise">
                <div className="mark">
                  <div className="big">
                    {r.score.percent !== null ? (
                      <>
                        <strong>{fmt(r.score.percent, 1)}%</strong>
                        <span>
                          {fmt(r.score.points)} / {fmt(r.score.max)}
                        </span>
                      </>
                    ) : (
                      <strong>
                        {fmt(r.score.points)}
                        <small> / {fmt(r.score.max)}</small>
                      </strong>
                    )}
                  </div>
                  {r.score.penalty ? (
                    <span className="muted small">
                      After a {fmt(r.score.penalty)} point penalty (from{' '}
                      {fmt(r.score.beforePenalty)})
                    </span>
                  ) : null}
                  {dist?.percentile != null && (
                    <span className="badge">{ordinal(Math.round(dist.percentile))} percentile</span>
                  )}
                </div>
                {dist ? (
                  <div className="chart">
                    <Distribution stats={dist} mine={r.score.points} units={units} />
                    {controls}
                    <dl className="numbers">
                      {(
                        [
                          ['Mean', dist.mean],
                          ['Median', dist.median],
                          ['Std dev', dist.stdev],
                          ['High', dist.max],
                          ['Low', dist.min],
                        ] as const
                      ).map(([name, value]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>{inUnits(units, value, dist.outOf ?? r.score.max)}</dd>
                        </div>
                      ))}
                      <div>
                        <dt>Students</dt>
                        <dd>
                          {fmt(dist.count)}
                          {dist.excluded > 0 && <small> + {fmt(dist.excluded)} at 0</small>}
                        </dd>
                      </div>
                    </dl>
                  </div>
                ) : (
                  <p className="muted small">The instructor did not share class results.</p>
                )}
              </section>
              {r.message && (
                <section className="message rise" style={delay(1)}>
                  <h2>From your instructor</h2>
                  <Markdown text={r.message} course={course.id} />
                </section>
              )}
              {r.questions.length > 0 && (
                <section className="group rise" style={delay(2)}>
                  <header>
                    <h2>Questions</h2>
                  </header>
                  <table className="questions">
                    <thead>
                      <tr>
                        <th scope="col">Question</th>
                        <th scope="col">Score</th>
                        <th scope="col" className="wide-only classCol">
                          Class
                        </th>
                        <th scope="col" className="num">
                          Mean
                        </th>
                        <th scope="col" className="num">
                          Rank
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.questions.map((q) => {
                        const qd = q.distribution && classStats(q.distribution, q.points, noZeros)
                        return (
                          <tr key={q.id}>
                            <th scope="row">
                              {q.anchor ? (
                                <a
                                  href={`#question-${q.id}`}
                                  onClick={(e) => {
                                    e.preventDefault()
                                    document
                                      .getElementById(`question-${q.id}`)
                                      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                                  }}
                                >
                                  {q.label}
                                  <LinkSimpleIcon size={12} />
                                </a>
                              ) : (
                                q.label
                              )}
                            </th>
                            <td>
                              <span className={`pill ${pillFor(q.points, q.max)}`}>
                                {fmt(q.points)} / {fmt(q.max)}
                              </span>
                            </td>
                            <td className="wide-only classCol">
                              {qd && (qd.outOf ?? q.max ?? 0) > 0 && (
                                <Boxes
                                  compact
                                  rows={[
                                    {
                                      key: q.id,
                                      label: q.label,
                                      scores: qd.scores,
                                      mean: qd.mean,
                                      mine: q.points,
                                    },
                                  ]}
                                  max={qd.outOf ?? q.max ?? qd.max}
                                  label={`${q.label} class scores: mean ${fmt(qd.mean)}${q.points !== null ? `, yours ${fmt(q.points)}` : ''}`}
                                />
                              )}
                            </td>
                            <td className="num">{inUnits(units, qd?.mean, qd?.outOf ?? q.max)}</td>
                            <td className="num">
                              {qd?.percentile != null ? ordinal(Math.round(qd.percentile)) : '–'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </section>
              )}
              {r.pages.length > 0 && (
                <section className="group pages">
                  <header>
                    <h2>Your paper</h2>
                    <span className="muted">
                      {r.pages.length} page{r.pages.length === 1 ? '' : 's'}
                    </span>
                    {r.crowdmarkUrl && (
                      <a className="link" href={r.crowdmarkUrl} target="_blank" rel="noreferrer">
                        Crowdmark
                        <ArrowSquareOutIcon size={12} />
                      </a>
                    )}
                  </header>
                  {r.pages.map((p) => (
                    <PageScan
                      key={p.id}
                      page={p}
                      annotations={byPage.get(p.id) ?? []}
                      questions={r.questions}
                      reload={reload}
                      course={course.id}
                    />
                  ))}
                </section>
              )}
            </div>
          )
        }}
      </Loaded>
    </Sheet>
  )
}

function ordinal(n: number) {
  const rules = new Intl.PluralRules('en', { type: 'ordinal' })
  const suffix: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' }
  return `${n}${suffix[rules.select(n)]}`
}
