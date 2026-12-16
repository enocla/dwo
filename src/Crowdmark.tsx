import { ArrowSquareOutIcon, CheckCircleIcon, LinkSimpleIcon } from '@phosphor-icons/react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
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
} from './data'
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

// A section's assessments as box plots on one percent scale, in list order.
function SectionBoxes({
  list,
  byId,
}: {
  list: Assessment[]
  byId: Map<string, { data?: Result; isPending: boolean; dataUpdatedAt: number } | undefined>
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
            const row = percentRow(a, byId.get(a.id)?.data)
            return row ? [row] : []
          }),
    [waiting, version],
  )
  const loading = list.filter((a) => byId.has(a.id)).length
  if (waiting)
    return <div className="boxPanel loading" style={{ height: loading * 34 + 34 + 46 }} />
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
      {groups.map(([kind, list], g) => (
        <section key={kind} className="group rise" style={delay(g + 1)}>
          <header>
            <h2>{kind === 'test' ? 'Tests' : kind === 'assignment' ? 'Assignments' : 'Other'}</h2>
          </header>
          <SectionBoxes list={list} byId={byId} />
          <ul className="list">
            {list.map((a) => {
              const r = byId.get(a.id)?.data
              const d = r?.distribution
              const body = (
                <>
                  <span className="what">
                    <strong>{a.title}</strong>
                    <span className="meta">
                      <span className={`badge ${a.status}`}>{statusNames[a.status]}</span>
                      {r?.score.points != null && (
                        <span className="pts">
                          {fmt(r.score.points)} / {fmt(r.score.max)}
                        </span>
                      )}
                      {d && <span>Mean {fmt(d.mean, 1)}</span>}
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
function percentRow(a: Assessment, r: Result | undefined): BoxRow | null {
  const d = r?.distribution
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
            className="anchor"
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
                  {r.distribution?.percentile !== null &&
                    r.distribution?.percentile !== undefined && (
                      <span className="badge">
                        {ordinal(Math.round(r.distribution.percentile))} percentile
                      </span>
                    )}
                </div>
                {r.distribution ? (
                  <div className="chart">
                    <Boxes
                      rows={[
                        {
                          key: 'class',
                          label: 'Class',
                          scores: r.distribution.scores,
                          mean: r.distribution.mean,
                          mine: r.score.points,
                        },
                      ]}
                      max={r.distribution.outOf ?? r.score.max ?? r.distribution.max}
                      label={`Class scores out of ${fmt(r.distribution.outOf ?? r.score.max)}: mean ${fmt(r.distribution.mean)}, median ${fmt(r.distribution.median)}${r.score.points !== null ? `, yours ${fmt(r.score.points)}` : ''}`}
                    />
                    <BoxKey />
                    <dl className="numbers">
                      {(
                        [
                          ['Mean', r.distribution.mean],
                          ['Median', r.distribution.median],
                          ['Std dev', r.distribution.stdev],
                          ['High', r.distribution.max],
                          ['Low', r.distribution.min],
                          ['Students', r.distribution.count],
                        ] as const
                      ).map(([name, value]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>{fmt(value)}</dd>
                        </div>
                      ))}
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
                        <th scope="col" className="wide-only">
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
                      {r.questions.map((q) => (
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
                            <span
                              className={`pill${q.points !== null && q.max && q.points >= q.max ? ' full' : ''}`}
                            >
                              {fmt(q.points)} / {fmt(q.max)}
                            </span>
                          </td>
                          <td className="wide-only">
                            {q.distribution && (
                              <Boxes
                                compact
                                rows={[
                                  {
                                    key: q.id,
                                    label: q.label,
                                    scores: q.distribution.scores,
                                    mean: q.distribution.mean,
                                    mine: q.points,
                                  },
                                ]}
                                max={q.distribution.outOf ?? q.max ?? q.distribution.max}
                                label={`${q.label} class scores: mean ${fmt(q.distribution.mean)}${q.points !== null ? `, yours ${fmt(q.points)}` : ''}`}
                              />
                            )}
                          </td>
                          <td className="num">{fmt(q.distribution?.mean)}</td>
                          <td className="num">
                            {q.distribution?.percentile !== null &&
                            q.distribution?.percentile !== undefined
                              ? ordinal(Math.round(q.distribution.percentile))
                              : '–'}
                          </td>
                        </tr>
                      ))}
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
