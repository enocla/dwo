import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CaretDownIcon,
  ClipboardTextIcon,
  SparkleIcon,
} from '@phosphor-icons/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'
import { CrowdmarkIcon } from './CrowdmarkIcon'
import {
  type Breakdown,
  type ComponentResult,
  type CountedItem,
  courseGrade,
  type CourseGrade as Data,
  type ItemOverride,
  type Overrides,
  sendCourseGrade,
} from './data'
import { fmt, Meter, stamp } from './sheet'

type Ready = Extract<Data, { result: Breakdown }>
type Waiting = Exclude<Data, Ready>
const isReady = (d: Data): d is Ready => 'result' in d

// The final grade as the course outline defines it: weights read from the outline once by a
// model, gradebook items matched to them, and your own corrections on top.
export function CourseGrade({ course }: { course: number }) {
  const query = useQuery(courseGrade(course))
  const send = useMutation({
    mutationFn: (
      args: Parameters<typeof sendCourseGrade> extends [number, ...infer R] ? R : never,
    ) => sendCourseGrade(course, ...args),
  })
  const data = query.data
  return (
    <section className="group courseGrade rise" aria-busy={query.isFetching || send.isPending}>
      <header>
        <h2>Course grade</h2>
        <span className="muted">from the course outline</span>
        {data && isReady(data) && <Sources data={data} />}
      </header>
      {!data ? (
        query.error ? (
          <Notice message={query.error.message} retry={() => query.refetch()} />
        ) : (
          <div className="skeleton" role="status" aria-label="Reading the course outline">
            <i />
            <i />
          </div>
        )
      ) : isReady(data) ? (
        <Grade
          data={data}
          busy={send.isPending}
          save={(overrides) => send.mutate(['PUT', '/course-grade/overrides', overrides])}
        />
      ) : (
        <Missing
          data={data}
          busy={send.isPending || query.isFetching}
          retry={() => send.mutate(['POST', '/course-grade/refresh'])}
          paste={(text) => send.mutate(['PUT', '/outline', { text }])}
        />
      )}
      {send.error && <p className="error small">{send.error.message}</p>}
      {data && isReady(data) && (
        <footer className="gradeFooter">
          <button
            type="button"
            className="btn ghost small"
            disabled={send.isPending}
            onClick={() => send.mutate(['POST', '/course-grade/refresh'])}
            title="Ask the model to read the outline again"
          >
            <ArrowClockwiseIcon size={13} />
            Read again
          </button>
          <button
            type="button"
            className="btn ghost small"
            disabled={send.isPending}
            onClick={() => {
              if (window.confirm('Forget this outline? Your excused items and other changes stay.'))
                send.mutate(['DELETE', '/outline'])
            }}
          >
            Use a different outline
          </button>
        </footer>
      )}
    </section>
  )
}

function Sources({ data }: { data: Ready }) {
  const { outline } = data
  const read = `Read by ${data.parsedBy} ${stamp(data.parsedAt)}`
  return (
    <span className="sources muted small" title={read}>
      {outline.url ? (
        <a href={outline.url} target="_blank" rel="noreferrer">
          {outline.title || 'Outline'}
          <ArrowSquareOutIcon size={11} />
        </a>
      ) : (
        <span>Pasted outline</span>
      )}
      <SparkleIcon size={11} />
      {data.parsedBy}
    </span>
  )
}

function Notice({
  message,
  retry,
  children,
}: {
  message: string
  retry?: () => void
  children?: ReactNode
}) {
  return (
    <div className="notice">
      <p>{message}</p>
      {children}
      {retry && (
        <button type="button" className="btn small" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  )
}

const needsText = [
  'outline_sign_in_required',
  'outline_not_found',
  'outline_empty',
  'scheme_not_found',
]

// No grade yet: the outline couldn't be read, or the model couldn't read it yet.
function Missing({
  data,
  busy,
  retry,
  paste,
}: {
  data: Waiting
  busy: boolean
  retry: () => void
  paste: (text: string) => void
}) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(needsText.includes(data.status))
  const when = data.error.retryAfter ? new Date(Date.now() + data.error.retryAfter * 1000) : null
  return (
    <Notice message={data.error.message}>
      {data.status === 'model_unavailable' && when && (
        <p className="muted small">
          Your outline is saved. Retry after{' '}
          {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.
        </p>
      )}
      <div className="noticeActions">
        {data.outlineUrl && (
          <a className="btn small" href={data.outlineUrl} target="_blank" rel="noreferrer">
            Open the outline
            <ArrowSquareOutIcon size={13} />
          </a>
        )}
        {!needsText.includes(data.status) && (
          <button type="button" className="btn small" disabled={busy} onClick={retry}>
            <ArrowClockwiseIcon size={13} />
            Try now
          </button>
        )}
        {!open && (
          <button type="button" className="btn ghost small" onClick={() => setOpen(true)}>
            <ClipboardTextIcon size={13} />
            Paste the outline
          </button>
        )}
      </div>
      {open && (
        <form
          className="paste"
          onSubmit={(e) => {
            e.preventDefault()
            paste(text)
          }}
        >
          <label htmlFor="outline-text" className="muted small">
            On the outline page, select all (Ctrl/Cmd+A), copy, and paste it here. Only the grading
            section matters.
          </label>
          <textarea
            id="outline-text"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Assignments 20%, Quizzes (best 8 of 10) 10%, Midterm 30%, Final exam 40%…"
          />
          <button
            type="submit"
            className="btn primary small"
            disabled={busy || text.trim().length < 200}
          >
            {busy ? 'Reading…' : 'Read the outline'}
          </button>
        </form>
      )}
    </Notice>
  )
}

function Grade({ data, busy, save }: { data: Ready; busy: boolean; save: (o: Overrides) => void }) {
  const { result, overrides, scheme } = data
  const [target, setTarget] = useState(80)
  const [open, setOpen] = useState<string | null>(null)
  const items = new Map(result.items.map((i) => [i.id, i]))
  const change = (id: string, patch: ItemOverride) => {
    const next = { ...overrides.items[id], ...patch }
    for (const key of Object.keys(next) as (keyof ItemOverride)[])
      if (next[key] === undefined) delete next[key]
    const items = { ...overrides.items, [id]: next }
    if (!Object.keys(next).length) delete items[id]
    save({ ...overrides, items })
  }
  const needed = result.remaining > 0 ? ((target - result.secured) / result.remaining) * 100 : null
  const notCounted = result.items.filter((i) => i.component === null)
  const options = scheme.components.map((c) => ({ id: c.id, name: c.name }))
  return (
    <>
      <div className="stats">
        {result.final !== null ? (
          <div className="stat lead">
            <small>Final grade</small>
            <strong>{fmt(result.final, 1)}%</strong>
            <span>everything is graded</span>
          </div>
        ) : (
          <div className="stat lead">
            <small>On graded work</small>
            <strong>{result.current === null ? '–' : `${fmt(result.current, 1)}%`}</strong>
            <span>{fmt(100 - result.remaining, 1)}% of the course graded</span>
          </div>
        )}
        <div className="stat">
          <small>Secured</small>
          <strong>{fmt(result.secured, 1)}%</strong>
          <span>even with zeros from here</span>
        </div>
        <div className="stat">
          <small>Best possible</small>
          <strong>{fmt(Math.min(result.max, 100), 1)}%</strong>
          <span>with full marks from here</span>
        </div>
      </div>
      {result.remaining > 0 && (
        <p className="target">
          To finish with{' '}
          <input
            type="number"
            min={0}
            max={100}
            value={target}
            aria-label="Target grade"
            onChange={(e) => setTarget(Number(e.target.value))}
          />
          % you need{' '}
          <strong className={needed !== null && needed > 100 ? 'out' : ''}>
            {needed === null ? '–' : needed <= 0 ? 'nothing more' : `${fmt(needed, 1)}%`}
          </strong>{' '}
          on the remaining {fmt(result.remaining, 1)}%.
        </p>
      )}
      {result.alternatives.length > 1 && (
        <div className="schemes">
          <span className="muted small">Weighting</span>
          <div className="segmented" role="tablist">
            {[
              { name: null, label: 'Best for you' },
              ...result.alternatives.map((a) => ({
                name: a.name,
                label: a.name === 'main' ? 'Standard' : a.name,
              })),
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                role="tab"
                aria-selected={overrides.scheme === option.name}
                disabled={busy}
                onClick={() => save({ ...overrides, scheme: option.name })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="muted small">
            Using {result.scheme === 'main' ? 'the standard weighting' : result.scheme}
          </span>
        </div>
      )}
      <ul className="grades components">
        {result.components.map((c) => (
          <ComponentRow
            key={c.id}
            c={c}
            names={Object.fromEntries(options.map((o) => [o.id, o.name]))}
            quote={scheme.components.find((s) => s.id === c.id)?.quote}
            open={open === c.id}
            toggle={() => setOpen(open === c.id ? null : c.id)}
          >
            {c.items.map((id) => {
              const item = items.get(id)
              return item ? (
                <ItemRow key={id} item={item} options={options} busy={busy} change={change} />
              ) : null
            })}
          </ComponentRow>
        ))}
      </ul>
      {notCounted.length > 0 && (
        <details className="uncounted">
          <summary className="muted small">
            {notCounted.length} gradebook {notCounted.length === 1 ? 'item' : 'items'} not counted
            <CaretDownIcon size={11} />
          </summary>
          <ul className="grades">
            {notCounted.map((item) => (
              <ItemRow key={item.id} item={item} options={options} busy={busy} change={change} />
            ))}
          </ul>
        </details>
      )}
      {(result.requirements.length > 0 || scheme.notes.length > 0 || data.pendingMatches > 0) && (
        <ul className="rules small">
          {result.requirements.map((q) => (
            <li key={q.description}>
              <span className={`badge ${q.met === false ? 'warn' : q.met ? '' : 'muted'}`}>
                {q.met === null ? 'Not yet' : q.met ? 'On track' : 'Below'} · {fmt(q.average, 1)}%
              </span>
              {q.description}
            </li>
          ))}
          {scheme.notes.map((note) => (
            <li key={note} className="muted">
              {note}
            </li>
          ))}
          {data.pendingMatches > 0 && (
            <li className="muted">
              {data.pendingMatches} new {data.pendingMatches === 1 ? 'item was' : 'items were'}{' '}
              placed by keywords until the model is available.
            </li>
          )}
        </ul>
      )}
    </>
  )
}

function ComponentRow({
  c,
  names,
  quote,
  open,
  toggle,
  children,
}: {
  c: ComponentResult
  names: Record<string, string>
  quote?: string
  open: boolean
  toggle: () => void
  children: ReactNode
}) {
  const expected = Math.max(c.slots, c.items.length)
  return (
    <li className={`grade${c.average === null ? ' ungraded' : ''}`}>
      <div className="gradeLine">
        <span className="name">
          <button
            type="button"
            className="toggle"
            aria-expanded={open}
            onClick={toggle}
            title={quote}
          >
            {c.name}
            <CaretDownIcon size={11} className={open ? 'flip' : ''} />
          </button>
          {c.kind === 'bonus' && <span className="badge">Bonus</span>}
          {c.dropLowest > 0 && <span className="badge muted">Drops lowest {c.dropLowest}</span>}
          {c.exemptTo && (
            <span className="badge muted">Excused → {names[c.exemptTo] ?? c.exemptTo}</span>
          )}
          <span className="muted small">
            {c.graded} of {expected} graded
          </span>
        </span>
        <Meter percent={c.average} />
        <span className="score">
          <strong>{c.average === null ? '–' : `${fmt(c.average, 1)}%`}</strong>
        </span>
        <span className="weight" title="Earned of the weight graded so far, then the full weight">
          {fmt(c.earned, 1)} / {fmt(c.counted, 1)} of {fmt(c.weight, 1)}%
        </span>
      </div>
      {open && <ul className="items">{children}</ul>}
    </li>
  )
}

function ItemRow({
  item,
  options,
  busy,
  change,
}: {
  item: CountedItem
  options: { id: string; name: string }[]
  busy: boolean
  change: (id: string, patch: ItemOverride) => void
}) {
  const [whatIf, setWhatIf] = useState(item.whatIf ? String(item.percent) : '')
  useEffect(() => setWhatIf(item.whatIf ? String(item.percent) : ''), [item.whatIf, item.percent])
  const graded = item.percent !== null && !item.whatIf
  const commit = () => {
    const value = whatIf.trim() === '' ? null : Number(whatIf)
    if (value !== null && !(value >= 0 && value <= 200)) return
    if (value === (item.whatIf ? item.percent : null)) return
    change(item.id, { score: value ?? undefined })
  }
  return (
    <li className={`gradeItem${item.dropped ? ' dropped' : ''}${item.exempt ? ' exempt' : ''}`}>
      <span className="name">
        {item.source === 'crowdmark' && <CrowdmarkIcon size={12} />}
        {item.name}
        {item.dropped && <span className="badge muted">Dropped</span>}
        {item.matchedBy === 'keywords' && (
          <span className="badge muted" title="Placed by its name until the model is available">
            Guessed
          </span>
        )}
      </span>
      <span className="score">
        {graded ? (
          <strong>{fmt(item.percent, 1)}%</strong>
        ) : (
          <input
            type="number"
            min={0}
            max={200}
            placeholder="What if"
            aria-label={`What-if score for ${item.name}`}
            className={item.whatIf ? 'set' : ''}
            value={whatIf}
            disabled={busy || item.exempt}
            onChange={(e) => setWhatIf(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />
        )}
      </span>
      <label className="excuse" title="Excused: this item's weight goes where the outline says">
        <input
          type="checkbox"
          checked={item.exempt}
          disabled={busy}
          onChange={(e) => change(item.id, { exempt: e.target.checked || undefined })}
        />
        Excused
      </label>
      <select
        aria-label={`Component for ${item.name}`}
        value={item.component ?? ''}
        disabled={busy}
        onChange={(e) => change(item.id, { component: e.target.value || null })}
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
        <option value="">Not counted</option>
      </select>
    </li>
  )
}
