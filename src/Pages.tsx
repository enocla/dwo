import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  ChatCircleTextIcon,
  ClockIcon,
  EnvelopeSimpleIcon,
  HourglassIcon,
  LinkSimpleIcon,
  LockSimpleIcon,
  PaperclipIcon,
  PushPinIcon,
  RepeatIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import Crowdmark from './Crowdmark'
import { CourseGrade } from './CourseGrade'
import { CrowdmarkIcon } from './CrowdmarkIcon'
import { delay, Files, fmt, future, Loaded, matches, Meter, Search, Sheet, stamp } from './sheet'
import {
  type Announcement,
  announcements,
  type Assignment,
  assignment,
  assignments,
  type CalendarEvent,
  type Course,
  calendar,
  crowdmark,
  discussions,
  type GradeItem,
  type Grades as GradeData,
  grades,
  label,
  type Person,
  type Post,
  people,
  posts,
  type Quiz,
  quizzes,
  type Score,
  type Selection,
  type View,
} from './data'
import { internal } from './links'
import { pageName } from './nav'
import { Prose } from './Prose'
import { type Chrome, To, when } from './ui'

const learn = 'https://learn.uwaterloo.ca'
const learnPages: Record<View, (ou: number) => string> = {
  announcements: (ou) => `/d2l/lms/news/main.d2l?ou=${ou}`,
  grades: (ou) => `/d2l/lms/grades/my_grades/main.d2l?ou=${ou}`,
  assignments: (ou) => `/d2l/lms/dropbox/user/folders_list.d2l?ou=${ou}&isprv=0`,
  quizzes: (ou) => `/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${ou}`,
  discussions: (ou) => `/d2l/le/${ou}/discussions/List`,
  calendar: (ou) => `/d2l/le/calendar/${ou}`,
  people: (ou) => `/d2l/lms/classlist/classlist.d2l?ou=${ou}`,
  crowdmark: () => '',
}
// LEARN's plain text runs paragraphs together, so excerpts come from the HTML, spaced at
// block ends. DOMParser documents never run scripts or load images.
const excerpt = (a: Announcement) =>
  a.html
    ? (new DOMParser()
        .parseFromString(a.html.replace(/<(br|\/p|\/div|\/li|\/h\d|\/td)\b/gi, ' $&'), 'text/html')
        .body.textContent?.replace(/\s+/g, ' ')
        .trim() ?? a.text)
    : a.text

type PageProps = { course: Course; chrome: Chrome; item?: string | number }

function Announcements({ course, chrome, item }: PageProps) {
  const query = useQuery(announcements(course.id))
  const [filter, setFilter] = useState('')
  const open = item ? query.data?.items.find((a) => String(a.id) === String(item)) : undefined
  if (item && open) return <AnnouncementPage course={course} chrome={chrome} item={open} />
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="announcements"
      learnUrl={learn + learnPages.announcements(course.id)}
    >
      <Loaded query={query}>
        {(data) =>
          !data.available ? (
            <p className="muted empty">Announcements are turned off for this course.</p>
          ) : !data.items.length ? (
            <p className="muted empty">No announcements yet.</p>
          ) : (
            <>
              <Search value={filter} set={setFilter} label="Search announcements" />
              <ul className="list">
                {data.items
                  .filter((a) => matches(filter, a.title, a.text))
                  .map((a, i) => (
                    <li key={a.id} className="rise" style={delay(i)}>
                      <To
                        className="entry"
                        search={{ course: course.id, view: 'announcements', item: a.id }}
                      >
                        <div className="meta">
                          {a.pinned && (
                            <span className="badge">
                              <PushPinIcon size={10} weight="fill" />
                              Pinned
                            </span>
                          )}
                          <time dateTime={a.date ?? undefined}>{when(a.date)}</time>
                          {a.attachments.length > 0 && (
                            <span className="count">
                              <PaperclipIcon size={11} />
                              {a.attachments.length}
                            </span>
                          )}
                        </div>
                        <strong>{a.title}</strong>
                        {(a.html || a.text) && <p className="excerpt">{excerpt(a)}</p>}
                      </To>
                    </li>
                  ))}
              </ul>
            </>
          )
        }
      </Loaded>
      {item && query.data && !open && (
        <p className="muted empty">This announcement is no longer posted.</p>
      )}
    </Sheet>
  )
}
function AnnouncementPage({
  course,
  chrome,
  item,
}: {
  course: Course
  chrome: Chrome
  item: Announcement
}) {
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="announcements"
      title={item.title}
      learnUrl={item.learnUrl}
      sub={
        <time dateTime={item.date ?? undefined}>
          {stamp(item.date)} · {when(item.date)}
        </time>
      }
    >
      <article className="article rise">
        <Prose html={item.html} base={item.learnUrl} course={course.id} />
        {!item.html && item.text && <p className="prose plain">{item.text}</p>}
        <Files files={item.attachments} />
      </article>
    </Sheet>
  )
}

// Crowdmark assessments are usually also LEARN grade items with the same name.
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
function ScoreCell({ score, max }: { score: Score | null; max?: number | null }) {
  if (!score || (score.points === null && !score.displayed)) return <span className="muted">–</span>
  return (
    <span className="score">
      <strong>{score.displayed ?? `${fmt(score.points)} / ${fmt(score.max ?? max)}`}</strong>
      {score.percent !== null && <small>{fmt(score.percent, 1)}%</small>}
    </span>
  )
}
function GradeRow({ item, course, paper }: { item: GradeItem; course: number; paper?: string }) {
  const [open, setOpen] = useState(false)
  const notes = item.score?.comments || item.description
  return (
    <li className={`grade${item.score?.points === null || !item.score ? ' ungraded' : ''}`}>
      <div className="gradeLine">
        <span className="name">
          {notes ? (
            <button
              type="button"
              className="toggle"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {item.name}
              <ChatCircleTextIcon size={13} />
            </button>
          ) : (
            item.name
          )}
          {item.bonus && <span className="badge">Bonus</span>}
          {item.excluded && <span className="badge muted">Not counted</span>}
          {paper && (
            <To
              className="paper"
              title="Marked paper on Crowdmark"
              search={{ course, view: 'crowdmark', item: paper }}
            >
              <CrowdmarkIcon size={13} />
              Paper
            </To>
          )}
        </span>
        <Meter percent={item.score?.percent ?? null} />
        <ScoreCell score={item.score} max={item.maxPoints} />
        <span className="weight">
          {item.score?.weighted !== null && item.score?.weighted !== undefined
            ? `${fmt(item.score.weighted)} / ${fmt(item.score.weightedMax)}`
            : item.weight
              ? `${fmt(item.weight)}%`
              : ''}
        </span>
      </div>
      {open && notes && (
        <div className="notes">
          {item.score?.comments && <Prose html={item.score.comments} course={course} />}
          {item.description && <Prose className="muted" html={item.description} course={course} />}
        </div>
      )}
    </li>
  )
}
function Grades({ course, chrome }: PageProps) {
  const query = useQuery(grades(course.id))
  const papers = useQuery(crowdmark(course.id))
  const paperFor = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of papers.data?.items ?? [])
      if (a.resultId && a.slug) map.set(key(a.title), a.slug)
    return (name: string) => map.get(key(name))
  }, [papers.data])
  return (
    <Sheet course={course} chrome={chrome} view="grades" learnUrl={query.data?.learnUrl}>
      <CourseGrade course={course.id} />
      <Loaded query={query}>
        {(data) => <GradeBook data={data} course={course.id} paperFor={paperFor} />}
      </Loaded>
    </Sheet>
  )
}
function GradeBook({
  data,
  course,
  paperFor,
}: {
  data: GradeData
  course: number
  paperFor: (name: string) => string | undefined
}) {
  if (!data.available)
    return <p className="muted empty">Grades are not available for this course.</p>
  const groups = [
    ...data.categories.map((c) => ({
      category: c,
      items: data.items.filter((i) => i.categoryId === c.id),
    })),
    {
      category: null,
      items: data.items.filter((i) => !data.categories.some((c) => c.id === i.categoryId)),
    },
  ].filter((g) => g.items.length || g.category?.score)
  // What the graded work so far adds up to. LEARN's category totals count ungraded items as
  // zero, so this adds up each graded item by its weight in the final grade instead, or by
  // points in a gradebook without weights.
  const scored = data.items.filter(
    (i) =>
      !i.bonus &&
      !i.excluded &&
      i.score?.points !== null &&
      i.score?.points !== undefined &&
      i.score.max,
  )
  const weighted = scored.some((i) => i.weight)
  const earned = scored.reduce(
    (sum, i) =>
      sum +
      (weighted
        ? ((i.weight ?? 0) * (i.score?.points ?? 0)) / (i.score?.max ?? 1)
        : (i.score?.points ?? 0)),
    0,
  )
  const counted = scored.reduce(
    (sum, i) => sum + (weighted ? (i.weight ?? 0) : (i.score?.max ?? 0)),
    0,
  )
  const graded = data.items.filter((i) => i.score && i.score.points !== null).length
  return (
    <>
      <div className="stats rise">
        {data.final?.percent !== null && data.final?.percent !== undefined ? (
          <div className="stat lead">
            <small>Final grade</small>
            <strong>{data.final.displayed ?? `${fmt(data.final.percent, 1)}%`}</strong>
          </div>
        ) : counted > 0 ? (
          <div className="stat lead">
            <small>So far</small>
            <strong>{fmt((earned / counted) * 100, 1)}%</strong>
            <span>
              {fmt(earned, 1)} of {fmt(counted, 1)} {weighted ? 'weighted ' : ''}points graded
            </span>
          </div>
        ) : null}
        {counted > 0 && weighted && (
          <div className="stat">
            <small>Counted</small>
            <strong>{fmt(counted, 1)}%</strong>
            <span>of the final grade</span>
          </div>
        )}
        <div className="stat">
          <small>Graded</small>
          <strong>{graded}</strong>
          <span>of {data.items.length} items</span>
        </div>
      </div>
      {groups.map(({ category, items }, i) => (
        <section key={category?.id ?? 'other'} className="group rise" style={delay(i + 1)}>
          <header>
            <h2>{category?.name ?? (data.categories.length ? 'Other' : 'Items')}</h2>
            {category?.weight ? (
              <span className="muted">{fmt(category.weight)}% of final</span>
            ) : null}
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
          <ul className="grades">
            {items.map((item) => (
              <GradeRow key={item.id} item={item} course={course} paper={paperFor(item.name)} />
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}

function Due({ date, label: name = 'Due' }: { date: string | null; label?: string }) {
  if (!date) return null
  return (
    <span className={`due${future(date) ? '' : ' past'}`} title={stamp(date)}>
      <ClockIcon size={12} />
      {name} {stamp(date)}
      {future(date) && <em>{when(date)}</em>}
    </span>
  )
}
function Assignments({ course, chrome, item }: PageProps) {
  const query = useQuery(assignments(course.id))
  if (item)
    return (
      <AssignmentPage
        course={course}
        chrome={chrome}
        id={Number(item)}
        summary={query.data?.items}
      />
    )
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="assignments"
      learnUrl={learn + learnPages.assignments(course.id)}
    >
      <Loaded query={query}>
        {(data) => {
          const shown = data.items.filter((a) => !a.hidden)
          if (!data.available || !shown.length)
            return <p className="muted empty">No assignments in this course.</p>
          const upcoming = shown
            .filter((a) => future(a.dueDate ?? a.endDate))
            .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))
          const past = shown
            .filter((a) => !upcoming.includes(a))
            .sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)))
          return [
            ['Upcoming', upcoming],
            ['Past', past],
          ].map(([title, list], g) =>
            (list as Assignment[]).length ? (
              <section key={title as string} className="group">
                <header>
                  <h2>{title as string}</h2>
                </header>
                <ul className="list">
                  {(list as Assignment[]).map((a, i) => (
                    <li key={a.id} className="rise" style={delay(i + g)}>
                      <To
                        className="entry"
                        search={{ course: course.id, view: 'assignments', item: a.id }}
                      >
                        <strong>{a.name}</strong>
                        <div className="meta">
                          <Due date={a.dueDate} />
                          {a.maxScore !== null && <span>Out of {fmt(a.maxScore)}</span>}
                          {a.attachments.length > 0 && (
                            <span className="count">
                              <PaperclipIcon size={11} />
                              {a.attachments.length}
                            </span>
                          )}
                        </div>
                      </To>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null,
          )
        }}
      </Loaded>
    </Sheet>
  )
}
function AssignmentPage({
  course,
  chrome,
  id,
  summary,
}: {
  course: Course
  chrome: Chrome
  id: number
  summary?: Assignment[]
}) {
  const query = useQuery(assignment(course.id, id))
  const data = query.data ?? summary?.find((a) => a.id === id)
  const entries = query.data?.submissions ?? []
  const sent = entries.flatMap((e) => e.submissions)
  const feedback = entries.map((e) => e.feedback).filter((f) => !!f)
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="assignments"
      title={data?.name ?? 'Assignment'}
      learnUrl={data?.learnUrl}
      sub={
        data && (
          <>
            <Due date={data.dueDate} />
            {data.endDate && data.endDate !== data.dueDate && (
              <Due date={data.endDate} label="Closes" />
            )}
            {data.group && <span className="badge">Group</span>}
          </>
        )
      }
    >
      {!data ? (
        <Loaded query={query}>{() => null}</Loaded>
      ) : (
        <div className="split">
          <article className="article rise">
            {data.instructions ? (
              <Prose html={data.instructions} course={course.id} />
            ) : (
              <p className="muted">No instructions.</p>
            )}
            <Files files={data.attachments} />
            {data.links.length > 0 && (
              <ul className="links">
                {data.links.map((l) => (
                  <li key={l.id}>
                    <a href={l.url} target="_blank" rel="noreferrer">
                      <LinkSimpleIcon size={14} />
                      <span>{l.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </article>
          <aside className="widgets">
            {feedback.map((f, i) => (
              <section key={i} className="widget rise">
                <h2>Feedback</h2>
                {(f.score !== null || f.symbol) && (
                  <p className="big">
                    {f.symbol ?? fmt(f.score)}
                    {f.score !== null && data.maxScore !== null && (
                      <small> / {fmt(data.maxScore)}</small>
                    )}
                  </p>
                )}
                <Prose html={f.html} course={course.id} />
                <Files files={f.files} />
              </section>
            ))}
            <section className="widget rise" style={delay(1)}>
              <h2>Your submissions</h2>
              {query.isPending ? (
                <p className="muted small">Loading…</p>
              ) : query.error ? (
                <p className="muted small">{query.error.message}</p>
              ) : !sent.length ? (
                <p className="muted small">Nothing submitted yet.</p>
              ) : (
                <ul className="submissions">
                  {sent.map((s) => (
                    <li key={s.id}>
                      <div className="meta">
                        <time dateTime={s.submittedAt ?? undefined}>{stamp(s.submittedAt)}</time>
                        {s.late && <span className="badge warn">Late</span>}
                      </div>
                      <Prose html={s.comment} course={course.id} />
                      <Files files={s.files} />
                    </li>
                  ))}
                </ul>
              )}
              <a className="btn tonal" href={data.learnUrl} target="_blank" rel="noreferrer">
                {sent.length ? 'Submit again on LEARN' : 'Submit on LEARN'}
                <ArrowSquareOutIcon size={13} />
              </a>
            </section>
          </aside>
        </div>
      )}
    </Sheet>
  )
}

function Quizzes({ course, chrome, item }: PageProps) {
  const query = useQuery(quizzes(course.id))
  useEffect(() => {
    if (item && query.data)
      document.getElementById(`quiz-${item}`)?.scrollIntoView({ block: 'center' })
  }, [item, query.data])
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="quizzes"
      learnUrl={learn + learnPages.quizzes(course.id)}
    >
      <Loaded query={query}>
        {(data) => {
          const shown = data.items.filter((q) => q.active)
          if (!data.available || !shown.length)
            return <p className="muted empty">No quizzes in this course.</p>
          const close = (q: Quiz) => q.dueDate ?? q.endDate
          const groups: [string, Quiz[]][] = [
            [
              'Upcoming',
              shown
                .filter((q) => future(close(q)))
                .sort((a, b) => String(close(a)).localeCompare(String(close(b)))),
            ],
            ['No due date', shown.filter((q) => !close(q))],
            [
              'Past',
              shown
                .filter((q) => close(q) && !future(close(q)))
                .sort((a, b) => String(close(b)).localeCompare(String(close(a)))),
            ],
          ]
          return groups.map(([title, list], g) =>
            list.length ? (
              <section key={title} className="group">
                <header>
                  <h2>{title}</h2>
                </header>
                <ul className="cards">
                  {list.map((q, i) => (
                    <li
                      key={q.id}
                      id={`quiz-${q.id}`}
                      className={`card-item rise${String(q.id) === String(item) ? ' picked' : ''}`}
                      style={delay(i + g)}
                    >
                      <div className="cardHead">
                        <strong>{q.name}</strong>
                        <a
                          className="btn tonal small"
                          href={q.learnUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open on LEARN
                          <ArrowSquareOutIcon size={13} />
                        </a>
                      </div>
                      <div className="meta">
                        {q.startDate && future(q.startDate) && (
                          <Due date={q.startDate} label="Opens" />
                        )}
                        <Due date={q.dueDate ?? q.endDate} label={q.dueDate ? 'Due' : 'Closes'} />
                        {q.timeLimitMinutes && (
                          <span>
                            <HourglassIcon size={12} />
                            {q.timeLimitMinutes} min
                          </span>
                        )}
                        <span>
                          <RepeatIcon size={12} />
                          {q.attemptsAllowed === null
                            ? 'Unlimited attempts'
                            : `${q.attemptsAllowed} attempt${q.attemptsAllowed === 1 ? '' : 's'}`}
                        </span>
                      </div>
                      <Prose
                        className="small"
                        html={q.description ?? q.instructions}
                        course={course.id}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null,
          )
        }}
      </Loaded>
    </Sheet>
  )
}

function Discussions({ course, chrome, item }: PageProps) {
  const query = useQuery(discussions(course.id))
  const forums = query.data?.items ?? []
  const forum = item
    ? forums.find((f) => f.topics.some((t) => String(t.id) === String(item)))
    : undefined
  const topic = forum?.topics.find((t) => String(t.id) === String(item))
  if (forum && topic)
    return (
      <Sheet
        course={course}
        chrome={chrome}
        view="discussions"
        title={topic.name}
        learnUrl={topic.learnUrl}
        sub={<span className="muted">{forum.name}</span>}
      >
        <Thread
          course={course.id}
          forum={forum.id}
          topic={topic.id}
          learnUrl={topic.learnUrl}
          description={topic.description}
        />
      </Sheet>
    )
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="discussions"
      learnUrl={learn + learnPages.discussions(course.id)}
    >
      <Loaded query={query}>
        {(data) =>
          !data.available || !data.items.length ? (
            <p className="muted empty">No discussions in this course.</p>
          ) : (
            data.items
              .filter((f) => !f.hidden)
              .map((f, i) => (
                <section key={f.id} className="group rise" style={delay(i)}>
                  <header>
                    <h2>{f.name}</h2>
                    {f.locked && <LockSimpleIcon size={13} className="muted" />}
                  </header>
                  {!f.topics.length ? (
                    <p className="muted small">No topics.</p>
                  ) : (
                    <ul className="list">
                      {f.topics
                        .filter((t) => !t.hidden)
                        .map((t) => (
                          <li key={t.id}>
                            <To
                              className="entry row-entry"
                              search={{ course: course.id, view: 'discussions', item: t.id }}
                            >
                              <strong>{t.name}</strong>
                              <span className="meta">
                                {t.locked && <LockSimpleIcon size={12} />}
                                {t.unreadPosts ? (
                                  <span className="badge">{t.unreadPosts} unread</span>
                                ) : null}
                              </span>
                            </To>
                          </li>
                        ))}
                    </ul>
                  )}
                </section>
              ))
          )
        }
      </Loaded>
      {item && query.data && !topic && <p className="muted empty">This topic is not available.</p>}
    </Sheet>
  )
}
function Thread({
  course,
  forum,
  topic,
  learnUrl,
  description,
}: {
  course: number
  forum: number
  topic: number
  learnUrl: string
  description: string | null
}) {
  const query = useQuery(posts(course, forum, topic))
  const threads = useMemo(() => {
    const list = query.data?.items ?? []
    const replies = new Map<number, Post[]>()
    for (const p of list)
      if (p.parentId) replies.set(p.parentId, [...(replies.get(p.parentId) ?? []), p])
    for (const r of replies.values())
      r.sort((a, b) => String(a.postedAt).localeCompare(String(b.postedAt)))
    const roots = list
      .filter((p) => !p.parentId || !list.some((q) => q.id === p.parentId))
      .sort((a, b) => String(b.postedAt).localeCompare(String(a.postedAt)))
    return { roots, replies }
  }, [query.data])
  const render = (p: Post, depth: number): ReactNode => (
    <li key={p.id} className="post">
      <div className="meta">
        <strong>{p.anonymous ? 'Anonymous' : (p.author ?? 'Unknown')}</strong>
        <time dateTime={p.postedAt ?? undefined} title={stamp(p.postedAt)}>
          {when(p.postedAt)}
        </time>
        {p.editedAt && p.editedAt !== p.postedAt && <span>edited</span>}
      </div>
      {depth === 0 && p.subject && <h3>{p.subject}</h3>}
      {p.deleted ? <p className="muted">Deleted post</p> : <Prose html={p.html} course={course} />}
      {(threads.replies.get(p.id) ?? []).length > 0 && (
        <ul className="replies">
          {(threads.replies.get(p.id) ?? []).map((r) => render(r, depth + 1))}
        </ul>
      )}
    </li>
  )
  return (
    <>
      {description && <Prose className="lede" html={description} course={course} />}
      <div className="toolbar">
        <a className="btn tonal small" href={learnUrl} target="_blank" rel="noreferrer">
          Post on LEARN
          <ArrowSquareOutIcon size={13} />
        </a>
      </div>
      <Loaded query={query}>
        {() =>
          threads.roots.length ? (
            <ul className="thread">{threads.roots.map((p) => render(p, 0))}</ul>
          ) : (
            <p className="muted empty">No posts yet.</p>
          )
        }
      </Loaded>
    </>
  )
}

// Where a calendar entry opens in DWO: its assignment, quiz, file or discussion.
function eventTarget(e: CalendarEvent, course: number): Selection | null {
  const id = e.entity?.id
  if (id) {
    if (e.kind === 'assignment') return { course, view: 'assignments', item: id }
    if (e.kind === 'quiz') return { course, view: 'quizzes', item: id }
    if (e.entity?.type.endsWith('TopicCO')) return { course, file: id }
    if (e.entity?.type.endsWith('Discussions.Topic'))
      return { course, view: 'discussions', item: id }
  }
  const link = e.entity?.learnUrl ?? e.learnUrl
  return link ? internal(new URL(link, learn).href, course) : null
}
const dayKey = (value: string) => new Date(value).toDateString()
function Calendar({ course, chrome }: PageProps) {
  const query = useQuery(calendar(course.id))
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="calendar"
      learnUrl={learn + learnPages.calendar(course.id)}
    >
      <Loaded query={query}>
        {(data) => {
          const events = data.items.filter((e) => e.start || e.end)
          if (!data.available || !events.length)
            return <p className="muted empty">Nothing on the calendar for the next two months.</p>
          const days = new Map<string, CalendarEvent[]>()
          for (const e of events) {
            const k = dayKey((e.end ?? e.start) as string)
            days.set(k, [...(days.get(k) ?? []), e])
          }
          const today = new Date().toDateString()
          return (
            <ol className="days">
              {[...days].map(([day, list], i) => {
                const date = new Date(day)
                const past = date < new Date(today)
                return (
                  <li
                    key={day}
                    className={`day rise${past ? ' past' : ''}${day === today ? ' today' : ''}`}
                    style={delay(i)}
                  >
                    <div className="date">
                      <small>{date.toLocaleDateString(undefined, { weekday: 'short' })}</small>
                      <strong>{date.getDate()}</strong>
                      <small>{date.toLocaleDateString(undefined, { month: 'short' })}</small>
                    </div>
                    <ul>
                      {list.map((e) => {
                        const to = eventTarget(e, course.id)
                        const body = (
                          <>
                            <span className="time">
                              {e.allDay
                                ? 'All day'
                                : new Date((e.end ?? e.start) as string).toLocaleTimeString(
                                    undefined,
                                    {
                                      hour: 'numeric',
                                      minute: '2-digit',
                                    },
                                  )}
                            </span>
                            <span className="what">
                              <strong>{e.title}</strong>
                              {e.location && <small>{e.location}</small>}
                            </span>
                            {e.kind !== 'event' && e.kind !== 'other' && (
                              <span className="badge">{e.kind}</span>
                            )}
                          </>
                        )
                        return (
                          <li key={e.id}>
                            {to ? (
                              <To className="event" search={to}>
                                {body}
                              </To>
                            ) : (
                              <div className="event">{body}</div>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                )
              })}
            </ol>
          )
        }}
      </Loaded>
    </Sheet>
  )
}

const roleOrder = (role: string | null) => {
  const r = (role ?? '').toLowerCase()
  return r.includes('instructor') ? 0 : r.includes('student') ? 9 : r ? 5 : 10
}
const initials = (p: Person) =>
  ((p.firstName?.[0] ?? '') + (p.lastName?.[0] ?? '')).toUpperCase() || p.name.slice(0, 1)
function People({ course, chrome }: PageProps) {
  const query = useQuery(people(course.id))
  const [filter, setFilter] = useState('')
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})
  return (
    <Sheet
      course={course}
      chrome={chrome}
      view="people"
      learnUrl={learn + learnPages.people(course.id)}
    >
      <Loaded query={query}>
        {(data) => {
          if (!data.available || !data.items.length)
            return <p className="muted empty">The classlist is not available for this course.</p>
          const groups = new Map<string, Person[]>()
          for (const p of data.items
            .filter((p) => matches(filter, p.name, p.firstName, p.lastName, p.email, p.role))
            .sort(
              (a, b) => roleOrder(a.role) - roleOrder(b.role) || a.name.localeCompare(b.name),
            )) {
            const role = p.role ?? 'Other'
            groups.set(role, [...(groups.get(role) ?? []), p])
          }
          return (
            <>
              <Search value={filter} set={setFilter} label={`Search ${data.items.length} people`} />
              {[...groups].map(([role, list]) => {
                const limit = showAll[role] || filter ? list.length : 60
                return (
                  <section key={role} className="group">
                    <header>
                      <h2>{role}</h2>
                      <span className="muted">{list.length}</span>
                    </header>
                    <ul className="people">
                      {list.slice(0, limit).map((p) => (
                        <li key={p.id}>
                          <span className="avatar" aria-hidden="true">
                            {initials(p)}
                          </span>
                          <span className="who">
                            <strong>
                              {p.firstName && p.lastName ? `${p.firstName} ${p.lastName}` : p.name}
                            </strong>
                            {p.pronouns && <small>{p.pronouns}</small>}
                          </span>
                          {p.email && (
                            <a className="icon" href={`mailto:${p.email}`} title={p.email}>
                              <EnvelopeSimpleIcon size={15} />
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                    {list.length > limit && (
                      <button
                        type="button"
                        className="btn tonal"
                        onClick={() => setShowAll({ ...showAll, [role]: true })}
                      >
                        Show all {list.length}
                        <CaretDownIcon size={11} weight="bold" />
                      </button>
                    )}
                  </section>
                )
              })}
              {!groups.size && <p className="muted empty">No one matches.</p>}
            </>
          )
        }}
      </Loaded>
    </Sheet>
  )
}

export default function Page({
  course,
  view,
  item,
  chrome,
}: {
  course: Course
  view: View
  item?: string | number
  chrome: Chrome
}) {
  useEffect(() => {
    document.title = `${pageName(view)} · ${label(course)} · DWO`
  }, [view, course])
  const props = { course, chrome, item }
  switch (view) {
    case 'announcements':
      return <Announcements {...props} />
    case 'grades':
      return <Grades {...props} />
    case 'assignments':
      return <Assignments {...props} />
    case 'quizzes':
      return <Quizzes {...props} />
    case 'discussions':
      return <Discussions {...props} />
    case 'calendar':
      return <Calendar {...props} />
    case 'people':
      return <People {...props} />
    case 'crowdmark':
      return <Crowdmark {...props} />
  }
}
