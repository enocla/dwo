import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  ChatCircleTextIcon,
  ClipboardTextIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { useMutation, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { calculate } from '../lib/grading/calculate.ts'
import {
  Chooser,
  classStats,
  inUnits,
  ordinal,
  PaperPage,
  SectionBoxes,
  statusNames,
  useClassView,
} from './Crowdmark'
import { CrowdmarkIcon } from './CrowdmarkIcon'
import {
  type Breakdown,
  type ComponentResult,
  type CountedItem,
  type Course,
  courseGrade,
  crowdmarkChoice,
  type GradeCategory,
  type CourseGrade as GradeData,
  type GradeItem,
  type Grades as Gradebook,
  grades,
  type ItemOverride,
  itemKey,
  linkCrowdmark,
  linkGrades,
  type Overrides,
  type Result,
  result as resultQuery,
  type Score,
  sendCourseGrade,
} from './data'
import { Prose } from './Prose'
import { delay, fmt, InBar, Loaded, Meter, Sheet, stamp } from './sheet'
import { type Chrome, To } from './ui'

// A course's grades in one place: LEARN's gradebook and Crowdmark's assessments as one list
// (merged on the server), grouped by the course outline's components once the outline has
// been read, with each marked paper one click from its grade.
type Ready = Extract<GradeData, { result: Breakdown }>
type Waiting = Exclude<GradeData, Ready>
const isReady = (d: GradeData): d is Ready => 'result' in d
type SendArgs = Parameters<typeof sendCourseGrade> extends [number, ...infer R] ? R : never
type ResultQuery = UseQueryResult<Result>

export default function Grades({
  course,
  chrome,
  item,
}: {
  course: Course
  chrome: Chrome
  item?: string | number
}) {
  const book = useQuery(grades(course.id))
  // A Crowdmark course picked on this device before picks were kept on the server.
  useEffect(() => {
    if (crowdmarkChoice(course.id))
      void linkCrowdmark(course.id, crowdmarkChoice(course.id)).catch(() => {})
  }, [course.id])
  if (item !== undefined && item !== '')
    return <Paper course={course} chrome={chrome} slug={String(item)} book={book} />
  return (
    <Sheet course={course} chrome={chrome} view="grades" learnUrl={book.data?.learnUrl}>
      <Loaded query={book}>{(data) => <Book data={data} course={course} />}</Loaded>
    </Sheet>
  )
}

// A marked paper, opened from its grade.
function Paper({
  course,
  chrome,
  slug,
  book,
}: {
  course: Course
  chrome: Chrome
  slug: string
  book: UseQueryResult<Gradebook>
}) {
  const found = book.data?.items.find((i) => i.paper?.slug === slug)
  const paper = found?.paper
  if (found && paper?.resultId)
    return (
      <PaperPage
        course={course}
        chrome={chrome}
        title={found.name}
        url={paper.url}
        gradedAt={paper.gradedAt}
        id={paper.resultId}
      />
    )
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="grades"
      title={found?.name ?? 'Assessment'}
      learnUrl={paper?.url ?? undefined}
      learnLabel="Open in Crowdmark"
    >
      <Loaded query={book}>
        {() => (
          <p className="muted empty">
            {paper
              ? `${statusNames[paper.status]}. The marked paper shows here once marks are sent.`
              : 'This assessment is not in your gradebook.'}
          </p>
        )}
      </Loaded>
    </Sheet>
  )
}

type Group = {
  key: string
  title: string
  items: GradeItem[]
  component?: ComponentResult
  // How many of the component's scores are simulated.
  simulated?: number
  category?: GradeCategory
  note?: string
}

// By the outline's components, then whatever the outline doesn't count.
// An item the outline expects that no gradebook lists yet, shown so it can take a simulated score.
const placeholder = (item: CountedItem): GradeItem => ({
  key: item.id,
  id: null,
  name: item.name,
  categoryId: null,
  type: null,
  maxPoints: null,
  weight: null,
  bonus: false,
  excluded: false,
  description: null,
  score: null,
  paper: null,
})

function byComponent(ready: Ready, data: Gradebook): Group[] {
  const byKey = new Map(data.items.map((i) => [itemKey(i), i]))
  for (const i of ready.result.items) if (i.future) byKey.set(i.id, placeholder(i))
  const used = new Set<string>()
  const whatIf = new Set(ready.result.items.filter((i) => i.whatIf).map((i) => i.id))
  const groups: Group[] = ready.result.components.map((c) => ({
    key: c.id,
    title: c.name,
    component: c,
    simulated: c.items.filter((id) => whatIf.has(id)).length,
    items: c.items.flatMap((key) => {
      const item = byKey.get(key)
      if (item) used.add(key)
      return item ? [item] : []
    }),
  }))
  const rest = data.items.filter((i) => !used.has(itemKey(i)))
  if (rest.length)
    groups.push({
      key: 'uncounted',
      title: 'Not counted',
      items: rest,
      note: 'Not part of the final grade under the outline',
    })
  return groups
}

// Before the outline is read: by LEARN's categories, and assessments only Crowdmark lists by kind.
function byCategory(data: Gradebook): Group[] {
  const loose = data.items.filter((i) => !data.categories.some((c) => c.id === i.categoryId))
  const kinds = [
    ['test', 'Tests'],
    ['assignment', 'Assignments'],
  ] as const
  return [
    ...data.categories.map((c) => ({
      key: `category-${c.id}`,
      title: c.name,
      category: c,
      items: data.items.filter((i) => i.categoryId === c.id),
    })),
    ...kinds.map(([kind, title]) => ({
      key: kind,
      title,
      items: loose.filter((i) => i.paper?.kind === kind),
    })),
    {
      key: 'other',
      title: data.categories.length ? 'Other' : 'Items',
      items: loose.filter((i) => i.paper?.kind !== 'test' && i.paper?.kind !== 'assignment'),
    },
  ].filter((g) => g.items.length)
}

function Book({ data, course }: { data: Gradebook; course: Course }) {
  const query = useQuery(courseGrade(course.id))
  const send = useMutation({ mutationFn: (args: SendArgs) => sendCourseGrade(course.id, ...args) })
  const link = useMutation({ mutationFn: (slug: string | null) => linkCrowdmark(course.id, slug) })
  const [adjust, setAdjust] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const papers = data.items.flatMap((i) => (i.paper?.resultId ? [i.paper] : []))
  const results = useQueries({
    queries: papers.map((p) => resultQuery(p.resultId as string)),
  }) as ResultQuery[]
  const byPaper = new Map(papers.map((p, k) => [p.id, results[k]]))
  const { units, noZeros, controls } = useClassView()
  const grade = query.data
  const saved = grade && isReady(grade) ? grade : null
  // Changes show at once, recalculated here with the server's own calculator, and are saved
  // a moment after you stop (so dragging a slider saves once).
  const [draft, setDraft] = useState<Overrides | null>(null)
  const latest = useRef<Overrides | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const ready = useMemo((): Ready | null => {
    if (!saved || !draft || !saved.entries || !saved.matches) return saved
    const result = calculate(saved.scheme, saved.entries, saved.matches, draft) as Breakdown
    return { ...saved, overrides: draft, result }
  }, [saved, draft])
  const counted = new Map(ready?.result.items.map((i) => [i.id, i]))
  const options = ready?.scheme.components.map((c) => ({ id: c.id, name: c.name })) ?? []
  const names = Object.fromEntries(options.map((o) => [o.id, o.name]))
  const save = (overrides: Overrides, wait = 0) => {
    clearTimeout(timer.current)
    const store = () =>
      send.mutate(['PUT', '/course-grade/overrides', overrides], {
        onSettled: () => {
          if (latest.current === overrides) setDraft(null)
        },
      })
    if (!saved?.entries) return store()
    latest.current = overrides
    setDraft(overrides)
    timer.current = setTimeout(store, wait)
  }
  const change = (id: string, patch: ItemOverride, wait = 0) => {
    if (!ready) return
    const { overrides } = ready
    const next = { ...overrides.items[id], ...patch }
    for (const key of Object.keys(next) as (keyof ItemOverride)[])
      if (next[key] === undefined) delete next[key]
    const items = { ...overrides.items, [id]: next }
    if (!Object.keys(next).length) delete items[id]
    save({ ...overrides, items }, wait)
  }
  const simulated = ready?.result.items.filter((i) => i.whatIf) ?? []
  const clearSimulated = () => {
    if (!ready) return
    const items = { ...ready.overrides.items }
    for (const i of simulated) {
      const { score: _, ...rest } = items[i.id] ?? {}
      if (Object.keys(rest).length) items[i.id] = rest
      else delete items[i.id]
    }
    save({ ...ready.overrides, items })
  }
  const groups = ready ? byComponent(ready, data) : byCategory(data)
  const pairing = useMutation({
    mutationFn: ([crowdmark, learn]: [string, number | null | undefined]) =>
      linkGrades(course.id, crowdmark, learn),
  })
  const busy = send.isPending || link.isPending || pairing.isPending
  const listed = ready?.result.items.filter((i) => !i.future && !i.partOf) ?? []
  const tools: Tools = {
    options,
    busy,
    change,
    links: data.links ?? {},
    pair: (crowdmark, learn) => pairing.mutate([crowdmark, learn]),
    siblings: (item) =>
      listed
        .filter((i) => i.id !== item.id && i.component === item.component && !item.parts?.length)
        .map((i) => ({ id: i.id, name: i.name })),
    learnItems: data.items.flatMap((i) =>
      i.id !== null && !i.paper ? [{ id: i.id, name: i.name }] : [],
    ),
    targets: (item) =>
      (ready?.result.items ?? [])
        .filter(
          (i) => i.id !== item.id && !i.partOf && i.component !== null && !i.exempt && !i.movedTo,
        )
        .map((i) => ({ id: i.id, name: i.name })),
    received: (id) => {
      const moves = ready?.result.moves?.filter((m) => m.to === id) ?? []
      return {
        weight: moves.reduce((sum, m) => sum + m.weight, 0),
        from: moves.map((m) => counted.get(m.from)?.name ?? m.from),
      }
    },
    nameOf: (id) => counted.get(id)?.name ?? id,
    rule: (component) => {
      const c = ready?.result.components.find((r) => r.id === component)
      return c?.exemptTo ? (names[c.exemptTo] ?? null) : null
    },
  }
  const configure = (id: string, patch: Overrides['components'][string] | null) => {
    if (!ready) return
    const components = { ...ready.overrides.components }
    if (patch === null) delete components[id]
    else {
      const next = { ...components[id], ...patch }
      for (const key of Object.keys(next) as (keyof typeof next)[])
        if (next[key] === undefined) delete next[key]
      if (Object.keys(next).length) components[id] = next
      else delete components[id]
    }
    save({ ...ready.overrides, components })
  }
  return (
    <div className="gradesPage" aria-busy={query.isFetching || busy}>
      {ready ? <OutlineStats data={ready} busy={busy} save={save} /> : <BookStats data={data} />}
      {!grade ? (
        query.error ? (
          <Notice message={query.error.message} retry={() => query.refetch()} />
        ) : (
          <p className="reading muted small" role="status">
            <SparkleIcon size={12} />
            Reading the course outline…
          </p>
        )
      ) : (
        !ready && (
          <Missing
            data={grade as Waiting}
            busy={busy || query.isFetching}
            retry={() => send.mutate(['POST', '/course-grade/refresh'])}
            paste={(text) => send.mutate(['PUT', '/outline', { text }])}
          />
        )
      )}
      {(send.error || pairing.error) && (
        <p className="error small">{(send.error ?? pairing.error)?.message}</p>
      )}
      {!data.items.length && <p className="muted empty">No grades yet.</p>}
      {data.items.length > 0 && (
        <div className="gradeTools">
          <div className="toolGroup">
            <div className="segmented units">
              <label title="Change the outline's weights, combine split items, move weight, pair LEARN and Crowdmark items">
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={adjust}
                  checked={adjust}
                  onChange={(e) => setAdjust(e.target.checked)}
                />
                <SlidersHorizontalIcon size={13} />
                Adjust
              </label>
            </div>
            {simulated.length > 0 && (
              <span className="simChip">
                {simulated.length} simulated
                <button
                  type="button"
                  aria-label="Clear simulated grades"
                  title="Clear simulated grades"
                  disabled={busy}
                  onClick={clearSimulated}
                >
                  <XIcon size={12} />
                </button>
              </span>
            )}
          </div>
          {papers.length > 0 && controls}
        </div>
      )}
      {groups.map((g, i) => (
        <section key={g.key} className="group rise" style={delay(i + 1)}>
          <GroupHeader
            group={g}
            names={names}
            edit={
              adjust && ready && g.component
                ? {
                    outline: ready.scheme.components.find((c) => c.id === g.component?.id),
                    override: ready.overrides.components[g.component.id],
                    busy,
                    set: (patch) => configure(g.component?.id as string, patch),
                  }
                : undefined
            }
          />
          <SectionBoxes
            list={g.items.flatMap((item) =>
              item.paper?.resultId ? [{ id: item.paper.id, title: item.name }] : [],
            )}
            byId={byPaper}
            noZeros={noZeros}
          />
          <ul className="grades">
            {g.items.map((item) => (
              <Row
                key={itemKey(item)}
                item={item}
                course={course.id}
                counted={counted.get(itemKey(item))}
                ready={!!ready}
                hint={g.component?.average ?? null}
                adjust={adjust}
                tools={tools}
                result={item.paper ? byPaper.get(item.paper.id)?.data : undefined}
                units={units}
                noZeros={noZeros}
              />
            ))}
          </ul>
        </section>
      ))}
      {ready && <Rules data={ready} />}
      <footer className="gradeFooter">
        {ready && (
          <>
            <Sources data={ready} />
            {simulated.length > 0 && (
              <button type="button" className="btn ghost small" onClick={clearSimulated}>
                <XIcon size={13} />
                Clear simulated grades
              </button>
            )}
            <button
              type="button"
              className="btn ghost small"
              disabled={busy}
              onClick={() => send.mutate(['POST', '/course-grade/refresh'])}
              title="Ask the model to read the outline again"
            >
              <ArrowClockwiseIcon size={13} />
              Read again
            </button>
            <button
              type="button"
              className="btn ghost small"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm('Forget this outline? Your excused items and other changes stay.')
                )
                  send.mutate(['DELETE', '/outline'])
              }}
            >
              Use a different outline
            </button>
          </>
        )}
        <span className="crowdmarkLink muted small">
          <CrowdmarkIcon size={12} />
          {data.crowdmark?.course ? data.crowdmark.course.name : 'No Crowdmark course'}
          <button type="button" className="link" onClick={() => setChoosing(!choosing)}>
            {choosing ? 'Cancel' : 'Change'}
          </button>
        </span>
      </footer>
      {link.error && <p className="error small">{link.error.message}</p>}
      {choosing && (
        <Chooser
          course={course}
          chosen={data.crowdmark?.chosen ? (data.crowdmark.course?.id ?? null) : null}
          choose={(slug) => {
            setChoosing(false)
            link.mutate(slug)
          }}
        />
      )}
    </div>
  )
}

type ComponentEdit = {
  outline: Ready['scheme']['components'][number] | undefined
  override: Overrides['components'][string] | undefined
  busy: boolean
  set: (patch: Overrides['components'][string] | null) => void
}

// A number field that saves when you leave it or press Enter.
function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  commit,
}: {
  label: string
  value: number | null
  min: number
  max: number
  step?: number
  disabled: boolean
  commit: (value: number | undefined) => void
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  useEffect(() => setText(value === null ? '' : String(value)), [value])
  const done = () => {
    const n = text.trim() === '' ? undefined : Number(text)
    if (n !== undefined && !(Number.isFinite(n) && n >= min && n <= max)) {
      setText(value === null ? '' : String(value))
      return
    }
    if (n !== (value ?? undefined)) commit(n)
  }
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => e.key === 'Enter' && done()}
      />
    </label>
  )
}

// The outline's numbers for a component, changeable: its weight, how many items it has, and
// how many of the lowest are dropped.
function ComponentFields({ c, edit }: { c: ComponentResult; edit: ComponentEdit }) {
  const { outline, override, busy, set } = edit
  return (
    <div className="configure">
      <NumberField
        label="Weight %"
        value={override?.weight ?? outline?.weight ?? c.weight}
        min={0}
        max={100}
        step={0.5}
        disabled={busy}
        commit={(weight) => set({ weight })}
      />
      <NumberField
        label="Items"
        value={override?.count ?? outline?.count ?? null}
        min={1}
        max={200}
        disabled={busy}
        commit={(count) => set({ count })}
      />
      <NumberField
        label="Drop lowest"
        value={override?.dropLowest ?? outline?.dropLowest ?? 0}
        min={0}
        max={100}
        disabled={busy}
        commit={(dropLowest) => set({ dropLowest })}
      />
      {override && (
        <button type="button" className="link small" disabled={busy} onClick={() => set(null)}>
          Use the outline's numbers
        </button>
      )}
      {outline?.quote && <q className="muted small">{outline.quote}</q>}
    </div>
  )
}

function GroupHeader({
  group,
  names,
  edit,
}: {
  group: Group
  names: Record<string, string>
  edit?: ComponentEdit
}) {
  const { component: c, category } = group
  if (c)
    return (
      <>
        <header>
          <h2>{group.title}</h2>
          <span
            className="muted"
            title={`${fmt(c.earned, 1)} of ${fmt(c.counted, 1)} graded so far`}
          >
            {fmt(c.weight, 1)}% of final
          </span>
          {c.kind === 'bonus' && <span className="badge">Bonus</span>}
          {c.dropLowest > 0 && <span className="badge muted">Drops lowest {c.dropLowest}</span>}
          {c.exemptTo && (
            <span className="badge muted">
              If excused, counts toward {names[c.exemptTo] ?? c.exemptTo}
            </span>
          )}
          <span className="muted small">
            {c.graded - (group.simulated ?? 0)} of {c.slots} graded
            {group.simulated ? ` · ${group.simulated} simulated` : ''}
          </span>
          {edit?.override && <span className="badge">Changed</span>}
          {c.average !== null && <span className="total">{fmt(c.average, 1)}%</span>}
        </header>
        {edit && <ComponentFields c={c} edit={edit} />}
      </>
    )
  return (
    <header>
      <h2>{group.title}</h2>
      {group.note && <span className="muted small">{group.note}</span>}
      {category?.weight ? <span className="muted">{fmt(category.weight)}% of final</span> : null}
      {category?.dropLowest || category?.dropHighest ? (
        <span className="badge muted">
          Drops {category.dropLowest ? `lowest ${category.dropLowest}` : ''}
          {category.dropLowest && category.dropHighest ? ', ' : ''}
          {category.dropHighest ? `highest ${category.dropHighest}` : ''}
        </span>
      ) : null}
      {category?.score?.percent !== null && category?.score?.percent !== undefined && (
        <span className="total">{fmt(category.score.percent, 1)}%</span>
      )}
    </header>
  )
}

// What the graded work adds up to, before the outline is read. LEARN's category totals count
// ungraded items as zero, so this adds up each graded item by its weight in the final grade,
// or by points in a gradebook without weights.
function BookStats({ data }: { data: Gradebook }) {
  // LEARN weighs an item within its category, and the category within the final grade. An item
  // outside a category has its own weight in the final grade.
  const counts = (i: GradeItem) => !i.bonus && !i.excluded && i.id !== null
  const scored = data.items.filter(
    (i) => counts(i) && i.score?.points != null && (i.score.max ?? i.maxPoints),
  )
  const share = (i: GradeItem) => {
    const category = data.categories.find((c) => c.id === i.categoryId)
    if (!category) return i.weight ?? 0
    if (!category.weight) return 0
    const siblings = data.items.filter((s) => counts(s) && s.categoryId === category.id)
    const total = siblings.reduce((sum, s) => sum + (s.weight ?? 0), 0)
    return total > 0
      ? (category.weight * (i.weight ?? 0)) / total
      : category.weight / siblings.length
  }
  const weighted = scored.some((i) => share(i) > 0)
  const fraction = (i: GradeItem) =>
    (i.score?.points ?? 0) / ((i.score?.max ?? i.maxPoints) as number)
  const earned = scored.reduce(
    (sum, i) => sum + (weighted ? share(i) * fraction(i) : (i.score?.points ?? 0)),
    0,
  )
  const total = scored.reduce(
    (sum, i) => sum + (weighted ? share(i) : ((i.score?.max ?? i.maxPoints) as number)),
    0,
  )
  const graded = data.items.filter((i) => isGraded(i.score)).length
  const cards = useRef<HTMLDivElement>(null)
  const final = data.final?.percent ?? null
  const line: [string, string][] =
    final !== null
      ? [['Final grade', data.final?.displayed ?? `${fmt(final, 1)}%`]]
      : total > 0
        ? [
            ['So far', `${fmt((earned / total) * 100, 1)}%`],
            ...(weighted ? [['Counted', `${fmt(total, 1)}%`] as [string, string]] : []),
          ]
        : []
  return (
    <div className="stats rise" ref={cards}>
      <BarSummary watch={cards} stats={line} />
      {data.final?.percent !== null && data.final?.percent !== undefined ? (
        <div className="stat lead">
          <small>Final grade</small>
          <strong>{data.final.displayed ?? `${fmt(data.final.percent, 1)}%`}</strong>
        </div>
      ) : total > 0 ? (
        <div className="stat lead">
          <small>So far</small>
          <strong>{fmt((earned / total) * 100, 1)}%</strong>
          <span>
            {fmt(earned, 1)} of {fmt(total, 1)} {weighted ? 'weighted ' : ''}points graded
          </span>
        </div>
      ) : null}
      {total > 0 && weighted && (
        <div className="stat">
          <small>Counted</small>
          <strong>{fmt(total, 1)}%</strong>
          <span>of the final grade</span>
        </div>
      )}
      <div className="stat">
        <small>Graded</small>
        <strong>{graded}</strong>
        <span>of {data.items.length} items</span>
      </div>
    </div>
  )
}
// The stats in a line, shown in the bar once the cards scroll away, so the grade stays in view
// while you change simulated scores further down.
function BarSummary({
  watch,
  stats,
  projected = false,
}: {
  watch: RefObject<HTMLDivElement | null>
  stats: [string, string][]
  projected?: boolean
}) {
  if (!stats.length) return null
  return (
    <InBar watch={watch}>
      <div className={projected ? 'barSummary projected' : 'barSummary'} aria-live="polite">
        {stats.map(([name, value]) => (
          <div key={name}>
            <small>{name}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
    </InBar>
  )
}

const isGraded = (score: Score | null | undefined) =>
  !!score && (score.points !== null || score.percent !== null)

function OutlineStats({
  data,
  busy,
  save,
}: {
  data: Ready
  busy: boolean
  save: (o: Overrides) => void
}) {
  const { result, overrides } = data
  const simulated = result.items.filter((i) => i.whatIf).length
  const [target, setTarget] = useState(80)
  const needed = result.remaining > 0 ? ((target - result.secured) / result.remaining) * 100 : null
  const cards = useRef<HTMLDivElement>(null)
  const lead = simulated ? 'Projected' : result.final !== null ? 'Final' : 'So far'
  const leadValue = result.final ?? result.current
  return (
    <>
      <div className="stats rise" ref={cards}>
        <BarSummary
          watch={cards}
          projected={simulated > 0}
          stats={[[lead, leadValue === null ? '–' : `${fmt(leadValue, 1)}%`]]}
        />
        {result.final !== null ? (
          <div className="stat lead">
            <small>{simulated ? 'Projected final' : 'Final grade'}</small>
            <strong>{fmt(result.final, 1)}%</strong>
            <span>{simulated ? 'with your simulated grades' : 'everything is graded'}</span>
          </div>
        ) : (
          <div className="stat lead">
            <small>{simulated ? 'With simulated grades' : 'On graded work'}</small>
            <strong>{result.current === null ? '–' : `${fmt(result.current, 1)}%`}</strong>
            <span>{fmt(100 - result.remaining, 1)}% of the course graded</span>
          </div>
        )}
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
    </>
  )
}

function Rules({ data }: { data: Ready }) {
  const { result, scheme, pendingMatches } = data
  if (!result.requirements.length && !scheme.notes.length && !pendingMatches) return null
  return (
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
      {pendingMatches > 0 && (
        <li className="muted">
          {pendingMatches} new {pendingMatches === 1 ? 'item was' : 'items were'} placed by keywords
          until the model is available.
        </li>
      )}
    </ul>
  )
}

function Sources({ data }: { data: Ready }) {
  const { outline } = data
  return (
    <span
      className="sources muted small"
      title={`Read by ${data.parsedBy} ${stamp(data.parsedAt)}`}
    >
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

// No outline grade yet: the outline couldn't be found or read.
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
  const [open, setOpen] = useState(false)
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

function ScoreCell({ score, max }: { score: Score | null; max?: number | null }) {
  if (!score || (score.points === null && score.percent === null && !score.displayed))
    return <span className="score muted">–</span>
  if (score.points === null && !score.displayed)
    return (
      <span className="score">
        <strong>{fmt(score.percent, 1)}%</strong>
      </span>
    )
  return (
    <span className="score">
      <strong>{score.displayed ?? `${fmt(score.points)} / ${fmt(score.max ?? max)}`}</strong>
      {score.percent !== null && <small>{fmt(score.percent, 1)}%</small>}
    </span>
  )
}

const tidy = (n: number) => String(Math.round(n * 10) / 10)

// A simulated score for an ungraded or future item: drag the slider or type a percent.
function Simulate({
  item,
  hint,
  change,
}: {
  item: CountedItem
  hint: number | null
  change: (id: string, patch: ItemOverride, wait?: number) => void
}) {
  const set = item.whatIf && item.percent !== null
  const [text, setText] = useState(set ? tidy(item.percent as number) : '')
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setText(item.whatIf && item.percent !== null ? tidy(item.percent) : '')
  }, [item.whatIf, item.percent])
  const type = (value: string) => {
    setText(value)
    if (value.trim() === '') return change(item.id, { score: undefined }, 600)
    const n = Number(value)
    if (Number.isFinite(n) && n >= 0 && n <= 200) change(item.id, { score: n }, 600)
  }
  return (
    <>
      <input
        type="range"
        className={`simSlider${set ? ' set' : ''}`}
        min={0}
        max={100}
        step={1}
        value={set ? Math.min(100, item.percent as number) : Math.round(hint ?? 75)}
        aria-label={`Simulated score for ${item.name}`}
        disabled={item.exempt}
        onChange={(e) => change(item.id, { score: Number(e.target.value) }, 600)}
      />
      <span className="score sim">
        <input
          type="number"
          inputMode="decimal"
          min={0}
          max={200}
          step="any"
          placeholder="–"
          aria-label={`Simulated percent for ${item.name}`}
          className={set ? 'set' : ''}
          value={text}
          disabled={item.exempt}
          onFocus={() => {
            typing.current = true
          }}
          onBlur={() => {
            typing.current = false
            setText(item.whatIf && item.percent !== null ? tidy(item.percent) : '')
          }}
          onChange={(e) => type(e.target.value)}
        />
        <small>%</small>
        <button
          type="button"
          className="clear"
          title="Clear the simulated score"
          aria-label={`Clear the simulated score for ${item.name}`}
          style={{ visibility: set ? 'visible' : 'hidden' }}
          onClick={() => change(item.id, { score: undefined })}
        >
          <XIcon size={11} />
        </button>
      </span>
    </>
  )
}

function Row({
  item,
  course,
  counted,
  ready,
  hint,
  adjust,
  tools,
  result,
  units,
  noZeros,
}: {
  item: GradeItem
  course: number
  counted: CountedItem | undefined
  ready: boolean
  hint: number | null
  adjust: boolean
  tools: Tools
  result: Result | undefined
  units: 'percent' | 'points'
  noZeros: boolean
}) {
  const [open, setOpen] = useState(false)
  const notes = item.score?.comments || item.description
  const paper = item.paper
  const graded = isGraded(item.score)
  const percent = counted?.percent ?? item.score?.percent ?? null
  const dist = result?.distribution && classStats(result.distribution, result.score.points, noZeros)
  // LEARN's weight for the item, beside the class numbers rather than in a column of its own.
  const weighted = item.score?.weighted
  const worth =
    weighted !== null && weighted !== undefined
      ? `Weighted ${fmt(weighted)} / ${fmt(item.score?.weightedMax)}`
      : item.weight
        ? `Weight ${fmt(item.weight)}%`
        : null
  const state = [
    !graded && 'ungraded',
    counted?.dropped && 'dropped',
    counted?.exempt && 'exempt',
  ].filter(Boolean)
  return (
    <li className={['grade', ...state].join(' ')}>
      <div className="gradeLine">
        <span className="name">
          {notes ? (
            <button
              type="button"
              className="toggle title"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {item.name}
              <ChatCircleTextIcon size={13} />
            </button>
          ) : (
            <span className="title">{item.name}</span>
          )}
          {item.bonus && <span className="badge">Bonus</span>}
          {item.excluded && <span className="badge muted">Not counted on LEARN</span>}
          {counted?.dropped && <span className="badge muted">Dropped</span>}
          {counted?.exempt && !counted.movedTo && <span className="badge muted">Excused</span>}
          {counted?.movedTo && (
            <span className="badge muted" title="It doesn't count; its weight goes to that item">
              Weight moved to {tools.nameOf(counted.movedTo)}
            </span>
          )}
          {counted && tools.received(counted.id).weight > 0 && (
            <span
              className="badge"
              title={`Weight moved here from ${tools.received(counted.id).from.join(', ')}`}
            >
              +{fmt(tools.received(counted.id).weight, 1)}% from{' '}
              {tools.received(counted.id).from.join(', ')}
            </span>
          )}
          {counted?.partOf && (
            <span className="badge muted" title="Counted together with the item it's part of">
              Part of{' '}
              {tools.siblings(counted).find((i) => i.id === counted.partOf)?.name ?? 'another item'}
            </span>
          )}
          {counted?.parts?.length ? (
            <span className="badge muted">{counted.parts.length + 1} parts, counted as one</span>
          ) : null}
          {counted?.future && (
            <span className="badge muted" title="The outline expects it; no gradebook lists it yet">
              Not posted yet
            </span>
          )}
          {counted?.matchedBy === 'keywords' && (
            <span className="badge muted" title="Placed by its name until the model is available">
              Guessed
            </span>
          )}
          {paper && !graded && paper.status !== 'pending' && (
            <span className={`badge ${paper.status}`}>{statusNames[paper.status]}</span>
          )}
          {paper?.resultId && paper.slug && (
            <To
              className="paper"
              title="Marked paper"
              search={{ course, view: 'grades', item: paper.slug }}
            >
              <CrowdmarkIcon size={13} />
              Paper
            </To>
          )}
          {(worth || dist || (paper && !graded && (paper.due || paper.submittedAt))) && (
            <span className="gradeMeta">
              {worth && <span>{worth}</span>}
              {dist && (
                <>
                  <span>
                    Class mean {inUnits(units, dist.mean, dist.outOf ?? result?.score.max)}
                  </span>
                  {dist.percentile != null && (
                    <span>{ordinal(Math.round(dist.percentile))} percentile</span>
                  )}
                  <span>{dist.count} students</span>
                </>
              )}
              {paper && !graded && paper.submittedAt && (
                <time dateTime={paper.submittedAt}>Submitted {stamp(paper.submittedAt)}</time>
              )}
              {paper && !graded && !paper.submittedAt && paper.due && (
                <time dateTime={paper.due}>Due {stamp(paper.due)}</time>
              )}
            </span>
          )}
        </span>
        {ready && counted && (!graded || counted.whatIf) ? (
          <Simulate item={counted} hint={hint} change={tools.change} />
        ) : (
          <>
            <Meter percent={percent} />
            <ScoreCell score={item.score} max={item.maxPoints} />
          </>
        )}
      </div>
      {adjust && <Adjust item={item} counted={counted} tools={tools} />}
      {open && notes && (
        <div className="notes">
          {item.score?.comments && <Prose html={item.score.comments} course={course} />}
          {item.description && <Prose className="muted" html={item.description} course={course} />}
        </div>
      )}
    </li>
  )
}

type Tools = {
  options: { id: string; name: string }[]
  busy: boolean
  change: (id: string, patch: ItemOverride, wait?: number) => void
  links: Record<string, number | null>
  pair: (crowdmark: string, learn: number | null | undefined) => void
  siblings: (item: CountedItem) => { id: string; name: string }[]
  learnItems: { id: number; name: string }[]
  // Items that can take another's weight, and the weight each has been given.
  targets: (item: CountedItem) => { id: string; name: string }[]
  received: (id: string) => { weight: number; from: string[] }
  nameOf: (id: string) => string
  rule: (component: string | null) => string | null
}

// Corrections for one item: how it counts toward the outline's grade, and which LEARN item and
// Crowdmark assessment are the same thing.
function Adjust({
  item,
  counted,
  tools,
}: {
  item: GradeItem
  counted: CountedItem | undefined
  tools: Tools
}) {
  const { busy, change, options } = tools
  const paper = item.paper
  const manual = paper ? paper.id in tools.links : false
  const partOf = counted?.partOf
  const siblings = counted && !counted.future ? tools.siblings(counted) : []
  if (!counted && !paper) return null
  return (
    <div className="adjust">
      {counted && (
        <>
          <select
            aria-label={`Weight of ${item.name}`}
            value={counted.movedTo ? `to:${counted.movedTo}` : counted.exempt ? 'excused' : ''}
            disabled={busy || !!partOf}
            onChange={(e) => {
              const v = e.target.value
              change(counted.id, {
                exempt: v === 'excused' || undefined,
                moveTo: v.startsWith('to:') ? v.slice(3) : undefined,
              })
            }}
          >
            <option value="">Counts</option>
            <option value="excused">
              Excused{' '}
              {tools.rule(counted.component)
                ? `(weight to ${tools.rule(counted.component)})`
                : '(weight spread over the rest)'}
            </option>
            {tools.targets(counted).map((t) => (
              <option key={t.id} value={`to:${t.id}`}>
                Weight moves to {t.name}
              </option>
            ))}
          </select>
          {!counted.future && (
            <select
              aria-label={`Component for ${item.name}`}
              value={counted.component ?? ''}
              disabled={busy || !!partOf}
              onChange={(e) => change(counted.id, { component: e.target.value || null })}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
              <option value="">Not counted</option>
            </select>
          )}
          {(siblings.length > 0 || partOf) && (
            <select
              aria-label={`Combine ${item.name} with another item`}
              value={partOf ?? ''}
              disabled={busy}
              onChange={(e) =>
                change(counted.id, {
                  with: e.target.value || (counted.partByName ? null : undefined),
                })
              }
            >
              <option value="">Its own item</option>
              {siblings.map((s) => (
                <option key={s.id} value={s.id}>
                  Part of {s.name}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      {paper && item.id !== null && (
        <button
          type="button"
          className="link small"
          disabled={busy}
          onClick={() => tools.pair(paper.id, null)}
          title="This LEARN item and this Crowdmark assessment are different things"
        >
          Not the same as the Crowdmark assessment
        </button>
      )}
      {paper && item.id === null && tools.learnItems.length > 0 && (
        <select
          aria-label={`LEARN item for ${item.name}`}
          value=""
          disabled={busy}
          onChange={(e) => e.target.value && tools.pair(paper.id, Number(e.target.value))}
        >
          <option value="">Same as a LEARN item…</option>
          {tools.learnItems.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      {manual && paper && (
        <button
          type="button"
          className="link small"
          disabled={busy}
          onClick={() => tools.pair(paper.id, undefined)}
          title="Pair LEARN and Crowdmark items by name again"
        >
          Pair automatically
        </button>
      )}
    </div>
  )
}
