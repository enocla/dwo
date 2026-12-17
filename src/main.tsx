import {
  ArrowDownIcon,
  ArrowsInLineVerticalIcon,
  ArrowUpIcon,
  ChartBarIcon,
  DotsSixVerticalIcon,
  GearIcon,
  HouseIcon,
  MagnifyingGlassIcon,
  SidebarSimpleIcon,
  XIcon,
} from './icons'
import { QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query'
import { createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { lazy, Suspense, useState, useEffect, useRef, useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  applyTheme,
  cleanKey,
  client,
  content,
  courses,
  grades,
  itemKey,
  prefetch,
  flatten,
  label,
  loadPdf,
  local,
  logout,
  pdf,
  save,
  savePlace,
  remember,
  restoreSession,
  notifyTabs,
  stored,
  warm,
  type Course,
  type GradeItem,
  type Entry,
  type Selection,
  type SignInResult,
  target,
  type Theme,
  views,
  loadPages,
} from './data'
import Home from './Home'
import { connect } from './links'
import { pages } from './nav'
import { type Pin, Tree } from './Tree'
import { HitsSkeleton, ShellSkeleton, TreeSkeleton, ViewSkeleton } from './skeletons'
import { type Chrome, Failure, FileIcon, Resizer, To } from './ui'
import Viewer from './Viewer'
import '@fontsource-variable/inter/opsz.css'
import './style.css'

applyTheme()
// Course pages load on first use, and ahead of it when a link to one is pointed at.
const Page = lazy(loadPages)
const root = createRootRoute({
  validateSearch: (params): Selection => {
    const view = views.find((v) => v === params.view)
    const item =
      typeof params.item === 'number' && Number.isSafeInteger(params.item)
        ? params.item
        : typeof params.item === 'string' && /^[a-z0-9][a-z0-9-]{0,119}$/.test(params.item)
          ? params.item
          : undefined
    return {
      course: Number(params.course) || undefined,
      file: view ? undefined : Number(params.file) || undefined,
      home: !view && params.home ? true : undefined,
      view,
      item: view ? item : undefined,
    }
  },
  component: App,
})
const router = createRouter({ routeTree: root })
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
function go(search: Selection, replace = false) {
  void router.navigate({ to: '/', search, replace })
}
connect(
  (search) => router.buildLocation({ to: '/', search }).href,
  (search) => go(search),
)
const narrow = () => matchMedia('(max-width: 760px)').matches
function SignIn() {
  const [message, setMessage] = useState('')
  return (
    <main className="center signin">
      <form
        className="card rise"
        onSubmit={async (e) => {
          e.preventDefault()
          const key = cleanKey(String(new FormData(e.currentTarget).get('key')))
          let result: SignInResult
          try {
            result = await remember(key)
          } catch {
            setMessage('Could not reach DWO. Check your connection and try again.')
            return
          }
          if (result === 'signed-in') {
            notifyTabs()
            location.reload()
            return
          }
          setMessage(
            result === 'rejected'
              ? `Key not accepted. Paste the whole key again${key ? ` (this one is ${key.length} characters)` : ''}.`
              : result === 'unsaved'
                ? 'Your key was accepted, but this browser did not keep the sign-in cookie. Allow cookies for this site and try again.'
                : 'DWO could not sign you in right now. Try again in a moment.',
          )
        }}
      >
        <h1>DWO</h1>
        <p className="muted">Your Waterloo course files, in one place.</p>
        <label className="field">
          <span>API key</span>
          <input
            id="key"
            name="key"
            type="password"
            required
            // A saved password or a correction would change the key, so keep both away.
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            aria-invalid={!!message}
            aria-describedby={message ? 'key-error' : undefined}
          />
          {message && (
            <small id="key-error" className="error">
              {message}
            </small>
          )}
        </label>
        <button type="submit" className="btn primary large">
          Open workspace
        </button>
      </form>
    </main>
  )
}
function App() {
  const session = useQuery({ queryKey: ['browser'], queryFn: restoreSession, staleTime: 86400000 })
  const list = useQuery({ ...courses(), enabled: session.data === true })
  if (session.isPending) return <ShellSkeleton />
  if (session.error) return <Failure error={session.error} retry={session.refetch} />
  if (!session.data) return <SignIn />
  if (!list.data)
    return list.error ? <Failure error={list.error} retry={list.refetch} /> : <ShellSkeleton />
  return <Workspace available={list.data.items} />
}
function Dialog({
  children,
  close,
  title,
}: {
  children: ReactNode
  close: () => void
  title: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.querySelector('input')?.focus()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section>{children}</section>
    </dialog>
  )
}
// Checked courses, in the order the user arranged them.
const ordered = (available: Course[], tabs: number[]) =>
  tabs.flatMap((id) => available.find((c) => c.id === id) ?? [])
const link = (entry: Entry): Selection => ({ course: entry.course.id, file: entry.topic.id })
// One search result: a course home or page, a graded assessment, or a file.
type Hit = {
  key: string
  kind: 0 | 1 | 2
  title: string
  where: string
  // Words match anywhere in `text`, but only at the start of a `tag`, so the 7 in MATH 237
  // does not match "quiz 7".
  text: string
  tags: string[]
  search: Selection
  icon: ReactNode
  entry?: Entry
}
const tagsOf = (course: Course, ...more: string[]) => {
  const name = label(course).toLowerCase()
  return [...name.split(/\s+/), name.replaceAll(' ', ''), ...more]
}
function courseHits(course: Course): Hit[] {
  const name = label(course)
  const hit = (key: string, title: string, search: Selection, icon: ReactNode): Hit => ({
    key: `${course.id}-${key}`,
    kind: 0,
    title,
    where: name,
    text: title.toLowerCase(),
    tags: tagsOf(course),
    search,
    icon,
  })
  return [
    hit('home', 'Course home', { course: course.id, home: true }, <HouseIcon size={15} />),
    ...pages.map(([view, title, Icon]) =>
      hit(view, title, { course: course.id, view }, <Icon size={15} />),
    ),
  ]
}
// Every graded assessment, from LEARN or Crowdmark; one with a marked paper opens the paper.
function gradeHits(course: Course, items: GradeItem[]): Hit[] {
  const name = label(course)
  return items.map((item) => {
    const percent = item.score?.percent ?? null
    const slug = item.paper?.resultId ? item.paper.slug : null
    return {
      key: `${course.id}-grade-${itemKey(item)}`,
      kind: 1 as const,
      title: item.name,
      where: `${name} / Grades${percent === null ? '' : ` · ${Math.round(percent * 10) / 10}%`}`,
      text: item.name.toLowerCase(),
      tags: tagsOf(course, 'grades', 'grade'),
      search: slug
        ? { course: course.id, view: 'grades', item: slug }
        : { course: course.id, view: 'grades' },
      icon: <ChartBarIcon size={15} />,
    }
  })
}
function fileHit(entry: Entry): Hit {
  const { course, topic, path } = entry
  const name = label(course)
  return {
    key: `${course.id}-${topic.id}`,
    kind: 2,
    title: topic.title,
    where: `${name} / ${path.map((f) => f.title).join(' / ')}`,
    text: [topic.title, topic.fileName, ...path.map((f) => f.title)].join(' ').toLowerCase(),
    tags: tagsOf(course),
    search: link(entry),
    icon: <FileIcon topic={topic} />,
    entry,
  }
}
// A stable combine, so TanStack Query hands back the same lists until one changes.
const itemsOf = (all: { data?: { items: GradeItem[] }; isPending: boolean }[]) => ({
  items: all.map((q) => q.data?.items ?? []),
  pending: all.some((q) => q.isPending),
})
// Load what a result opens: a file's document, or a page's data.
const ready = (hit: Hit | undefined) =>
  hit && (hit.entry ? warm(hit.entry.topic) : prefetch(hit.search))
function SearchDialog({
  entries,
  courses: list,
  current,
  choose,
  close,
  pending,
}: {
  entries: Entry[]
  courses: Course[]
  current: Course
  choose: (search: Selection) => void
  close: () => void
  pending: boolean
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const scroll = useRef(true)
  // Each course's gradebook, from the same cache the Grades page uses.
  const marked = useQueries({
    queries: list.map((c) => grades(c.id)),
    combine: itemsOf,
  })
  const hits = useMemo(
    () => [
      ...list.flatMap(courseHits),
      ...list.flatMap((c, i) => gradeHits(c, marked.items[i] ?? [])),
      ...entries.map(fileHit),
    ],
    [list, marked.items, entries],
  )
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  // With no query, show where you can go in this course, then every file. Otherwise rank
  // results whose own name matches more of the words first, then pages, grades and files.
  const results = words.length
    ? hits
        .filter((h) =>
          words.every((w) => h.text.includes(w) || h.tags.some((t) => t.startsWith(w))),
        )
        .map((h) => ({ h, score: words.filter((w) => h.title.toLowerCase().includes(w)).length }))
        .sort((a, b) => b.score - a.score || a.h.kind - b.h.kind)
        .map(({ h }) => h)
    : hits.filter((h) => h.kind === 2 || h.search.course === current.id)
  const active = results[index]
  const next = results[index + 1]
  // Load the highlighted result once it settles, then the next file, so arrowing down a list
  // or pausing while typing finds them ready.
  useEffect(() => {
    const now = setTimeout(() => ready(active), 120)
    const soon = setTimeout(() => next?.entry && ready(next), 450)
    if (scroll.current)
      document.getElementById(`match-${index}`)?.scrollIntoView({ block: 'nearest' })
    return () => {
      clearTimeout(now)
      clearTimeout(soon)
    }
  }, [index, active, next])
  const loading = pending || marked.pending
  return (
    <Dialog title="Search your courses" close={close}>
      <div className="query">
        <MagnifyingGlassIcon size={16} />
        <input
          type="search"
          aria-label="Search your courses"
          placeholder="Search pages, grades and files"
          value={query}
          onChange={(e) => {
            scroll.current = true
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && active) {
              if (e.metaKey || e.ctrlKey)
                window.open(router.buildLocation({ to: '/', search: active.search }).href, '_blank')
              else choose(active.search)
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              scroll.current = true
              setIndex(
                Math.max(0, Math.min(results.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))),
              )
            }
          }}
        />
      </div>
      <div className="matches">
        {results.slice(0, 200).map((hit, i) => (
          <To
            key={hit.key}
            search={hit.search}
            after={close}
            id={`match-${i}`}
            className={i === index ? 'highlight' : ''}
            onPointerMove={() => {
              if (i === index) return
              scroll.current = false
              setIndex(i)
            }}
          >
            {hit.icon}
            <span>
              {hit.title}
              <small>{hit.where}</small>
            </span>
          </To>
        ))}
        {!results.length && (loading ? <HitsSkeleton /> : <p className="muted">Nothing matches</p>)}
      </div>
      <footer>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Navigate
        </span>
        <span>
          <kbd>↵</kbd> Open
        </span>
        <span>
          <kbd>Esc</kbd> Close
        </span>
      </footer>
    </Dialog>
  )
}
function Settings({
  available,
  tabs,
  current,
  setTabs,
  close,
}: {
  available: Course[]
  tabs: number[]
  current: Course
  setTabs: (tabs: number[]) => void
  close: () => void
}) {
  const [theme, setTheme] = useState(() => stored<Theme>('theme', 'system'))
  const [dragging, setDragging] = useState<number | null>(null)
  const shown = ordered(available, tabs)
  const rest = available.filter((c) => !tabs.includes(c.id))
  function update(next: number[]) {
    save('tabs', next)
    setTabs(next)
  }
  // Move a checked course to a new place among the checked ones. Ids of courses from past
  // terms stay in the saved list, after the current ones, so they come back in order.
  function move(id: number, to: number) {
    const ids = shown.map((c) => c.id).filter((x) => x !== id)
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id)
    update([...ids, ...tabs.filter((x) => !available.some((c) => c.id === x))])
  }
  return (
    <Dialog title="Settings" close={close}>
      <div className="settings">
        <div className="head">
          <h2>Settings</h2>
          <button type="button" className="icon" title="Close" onClick={close}>
            <XIcon size={16} />
          </button>
        </div>
        <h3>Courses</h3>
        <div className="checks">
          {[...shown, ...rest].map((c) => {
            const at = shown.indexOf(c)
            const on = at >= 0
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a shortcut for the move buttons.
              <div
                key={c.id}
                className={`check${dragging === c.id ? ' dragging' : ''}`}
                draggable={on}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', label(c))
                  setDragging(c.id)
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => {
                  if (dragging === null || !on) return
                  e.preventDefault()
                  if (dragging !== c.id) move(dragging, at)
                }}
                onDrop={(e) => e.preventDefault()}
              >
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={shown.length === 1 && on}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...tabs, c.id]
                        : tabs.filter((id) => id !== c.id)
                      if (!e.target.checked && current === c)
                        go(target(ordered(available, next)[0].id))
                      update(next)
                    }}
                  />
                  <span>
                    {label(c)}
                    <small>{c.name.split(' - ').slice(1).join(' - ')}</small>
                  </span>
                </label>
                {on && shown.length > 1 && (
                  <div className="order">
                    <button
                      type="button"
                      className="icon"
                      title={`Move ${label(c)} up`}
                      disabled={at === 0}
                      onClick={() => move(c.id, at - 1)}
                    >
                      <ArrowUpIcon size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      title={`Move ${label(c)} down`}
                      disabled={at === shown.length - 1}
                      onClick={() => move(c.id, at + 1)}
                    >
                      <ArrowDownIcon size={14} />
                    </button>
                    <DotsSixVerticalIcon size={14} className="grip" aria-hidden />
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <h3>Appearance</h3>
        <div className="segmented wide" role="radiogroup" aria-label="Theme">
          {(['system', 'light', 'dark'] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="theme"
                value={value}
                checked={theme === value}
                onChange={() => {
                  setTheme(value)
                  save('theme', value)
                  applyTheme(value)
                }}
              />
              {value[0].toUpperCase() + value.slice(1)}
            </label>
          ))}
        </div>
        <div className="foot">
          <button type="button" className="btn ghost" onClick={logout}>
            {local ? 'Clear cache and preferences' : 'Sign out and clear cache'}
          </button>
          <button type="button" className="btn primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
function Workspace({ available }: { available: Course[] }) {
  const params = root.useSearch()
  const [tabs, setTabs] = useState(() =>
    stored<number[]>(
      'tabs',
      available.filter((c) => c.pinned).map((c) => c.id),
    ),
  )
  const [modal, setModal] = useState<'tabs' | 'search' | null>(null)
  const [hidden, setHidden] = useState(narrow)
  const [focus, setFocus] = useState(false)
  const shown = ordered(available, tabs)
  const current =
    available.find((c) => c.id === params.course) ??
    shown.find((c) => c.id === stored('last', 0)) ??
    shown.find((c) => label(c) === 'MATH 235') ??
    shown[0] ??
    available[0]
  // An unchecked course stays in the bar while it is open, and only then.
  const visible = !current || shown.includes(current) ? shown : [...shown, current]
  const ids = visible.map((c) => c.id).join()
  const queries = useMemo(() => visible.map((c) => content(c.id)), [ids])
  const trees = useQueries({ queries })
  const activeTab = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (current) activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current])
  const tree = trees[visible.indexOf(current)]
  const modules = tree?.data?.modules
  const entries = useMemo(
    () => (current && modules ? flatten(current, modules) : []),
    [current, modules],
  )
  // A course opens on its last file, or on its home page when there is none.
  const view = params.view
  const id = params.home || view ? 0 : (params.file ?? stored(`selected-${current?.id}`, 0))
  const selected = id ? entries.find((e) => e.topic.id === id) : undefined
  const home = !view && !selected && (!id || !!modules)
  // Every view has a full URL, so back, forward and new tabs show exactly the same thing.
  useEffect(() => {
    if (current && (params.course !== current.id || (!params.file && !params.home && !params.view)))
      go(target(current.id), true)
  }, [current, params])
  const [open, setOpen] = useState<number[]>([])
  const [allPins, setAllPins] = useState(() => stored<Record<number, Pin[]>>('pins', {}))
  const pins = (current && allPins[current.id]) || []
  function setPins(next: Pin[]) {
    if (!current) return
    const all = { ...allPins, [current.id]: next }
    save('pins', all)
    setAllPins(all)
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setModal((m) => (m === 'search' ? null : 'search'))
      }
      if (
        e.key === 'Escape' &&
        !document.querySelector('dialog[open]') &&
        !(e.target instanceof HTMLInputElement)
      )
        setFocus(false)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  // Remember where you are in this course, for when you switch back to it.
  useEffect(() => {
    if (!current || params.course !== current.id) return
    const item = params.item
    if (view) savePlace(current.id, item === undefined || item === '' ? { view } : { view, item })
    else if (selected) savePlace(current.id, { file: selected.topic.id })
    else if (home) savePlace(current.id, { home: true })
  }, [current, params.course, params.item, view, selected, home])
  useEffect(() => {
    if (!current) return
    save('last', current.id)
    if (home) {
      save(`selected-${current.id}`, 0)
      document.title = `${label(current)} · DWO`
    }
  }, [current, home])
  useEffect(() => {
    if (!selected) return
    if (pdf(selected.topic)) void loadPdf()
    save(`selected-${selected.course.id}`, selected.topic.id)
    document.title = `${selected.topic.title} · ${label(selected.course)} · DWO`
    setOpen((prev) => Array.from(new Set([...prev, ...selected.path.map((f) => f.id)])))
    const i = entries.indexOf(selected)
    const timer = setTimeout(() => {
      warm(entries[i + 1]?.topic)
      warm(entries[i - 1]?.topic)
    }, 700)
    return () => clearTimeout(timer)
  }, [selected, entries])
  if (!current) return <div className="center muted">No current courses</div>
  function after() {
    setModal(null)
    if (narrow()) setHidden(true)
  }
  function choose(search: Selection) {
    after()
    go(search)
  }
  const chrome: Chrome = {
    hidden,
    show: () => setHidden(false),
    focus,
    toggleFocus: () => setFocus(!focus),
  }
  return (
    <>
      {!focus && (
        <header className="top">
          <button
            type="button"
            className="search"
            aria-label="Search your courses"
            onClick={() => setModal('search')}
          >
            <MagnifyingGlassIcon size={14} />
            <span>Search</span>
            <kbd>⌘K</kbd>
          </button>
          <nav aria-label="Courses">
            {visible.map((c) => (
              <To
                key={c.id}
                search={target(c.id)}
                ref={c === current ? activeTab : undefined}
                aria-current={c === current ? 'page' : undefined}
              >
                {label(c)}
              </To>
            ))}
          </nav>
          <button
            type="button"
            title="Options"
            aria-label="Options: course tabs, theme and sign out"
            className="options"
            onClick={() => setModal('tabs')}
          >
            <GearIcon size={16} />
          </button>
        </header>
      )}
      <main className={focus ? 'workspace focus' : 'workspace'}>
        {!focus && (
          <>
            {/* Both stay mounted while hidden so the phone drawer can slide out as well as in. */}
            <button
              aria-label="Dismiss sidebar"
              type="button"
              className={hidden ? 'shade closed' : 'shade'}
              inert={hidden}
              onClick={() => setHidden(true)}
            />
            <aside className={hidden ? 'rail closed' : 'rail'} inert={hidden}>
              <div className="railHead">
                <div className="bar">
                  <strong>{label(current)}</strong>
                  <div className="actions">
                    <button
                      type="button"
                      className="icon"
                      title="Collapse all"
                      onClick={() => setOpen([])}
                    >
                      <ArrowsInLineVerticalIcon size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      title="Hide sidebar"
                      onClick={() => setHidden(true)}
                    >
                      <SidebarSimpleIcon size={15} />
                    </button>
                  </div>
                </div>
                <To
                  search={{ course: current.id, home: true }}
                  after={after}
                  className="row"
                  aria-current={home ? 'page' : undefined}
                >
                  <HouseIcon size={15} />
                  <span>Course home</span>
                </To>
                <To
                  search={{ course: current.id, view: 'grades' }}
                  after={after}
                  className="row"
                  aria-current={view === 'grades' ? 'page' : undefined}
                >
                  <ChartBarIcon size={15} />
                  <span>Grades</span>
                </To>
              </div>
              <div className="tree">
                {!modules && tree?.isPending ? (
                  <TreeSkeleton />
                ) : (
                  <Tree
                    folders={modules ?? []}
                    expanded={open}
                    toggle={(id) =>
                      setOpen((prev) =>
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                      )
                    }
                    selected={selected?.topic.id}
                    course={current.id}
                    after={after}
                    pins={pins}
                    setPins={setPins}
                    togglePin={(pin) =>
                      setPins(pins.includes(pin) ? pins.filter((p) => p !== pin) : [...pins, pin])
                    }
                  />
                )}
              </div>
              <Resizer name="rail" label="Resize sidebar" min={220} max={560} />
            </aside>
          </>
        )}
        {view ? (
          <Suspense fallback={<ViewSkeleton />}>
            <Page
              key={`${current.id}-${view}`}
              course={current}
              view={view}
              item={params.item}
              chrome={chrome}
            />
          </Suspense>
        ) : home ? (
          <Home key={current.id} course={current} entries={entries} chrome={chrome} after={after} />
        ) : (
          <Viewer course={current.id} entry={selected} tree={tree} chrome={chrome} />
        )}
      </main>
      {modal === 'search' && (
        <SearchDialog
          entries={visible.flatMap((c, i) => flatten(c, trees[i]?.data?.modules ?? []))}
          courses={visible}
          current={current}
          pending={trees.some((q) => q.isPending)}
          choose={choose}
          close={() => setModal(null)}
        />
      )}
      {modal === 'tabs' && (
        <Settings
          available={available}
          tabs={tabs}
          current={current}
          setTabs={setTabs}
          close={() => setModal(null)}
        />
      )}
    </>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
