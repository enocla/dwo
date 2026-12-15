import {
  ArrowsInLineVerticalIcon,
  CaretRightIcon,
  FolderIcon,
  FolderOpenIcon,
  HouseIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SidebarSimpleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query'
import { createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { useState, useEffect, useRef, useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  applyTheme,
  client,
  content,
  courses,
  flatten,
  label,
  loadPdf,
  local,
  logout,
  pdf,
  save,
  remember,
  restoreSession,
  notifyTabs,
  stored,
  warm,
  type Course,
  type Entry,
  type Folder,
  type Theme,
  type Topic,
} from './data'
import Home from './Home'
import { Failure, FileIcon, Loading } from './ui'
import Viewer from './Viewer'
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/newsreader/opsz.css'
import './style.css'

applyTheme()
type Selection = { course?: number; file?: number; home?: true }
const root = createRootRoute({
  validateSearch: (params): Selection => ({
    course: Number(params.course) || undefined,
    file: Number(params.file) || undefined,
    home: params.home ? true : undefined,
  }),
  component: App,
})
const router = createRouter({ routeTree: root })
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
function openCourse(course: number, file?: number, home?: true) {
  void router.navigate({ to: '/', search: { course, file, home } })
}
const narrow = () => matchMedia('(max-width: 760px)').matches
function SignIn() {
  const [message, setMessage] = useState('')
  return (
    <main className="center signin">
      <form
        className="card rise"
        onSubmit={async (e) => {
          e.preventDefault()
          const key = String(new FormData(e.currentTarget).get('key')).trim()
          try {
            if (!(await remember(key))) throw Error()
            notifyTabs()
            location.reload()
          } catch {
            setMessage('Could not connect. Check your key and try again.')
          }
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
  if (session.isPending) return <Loading label="Opening workspace…" />
  if (session.error) return <Failure error={session.error} retry={session.refetch} />
  if (!session.data) return <SignIn />
  if (!list.data)
    return list.error ? (
      <Failure error={list.error} retry={list.refetch} />
    ) : (
      <Loading label="Loading courses…" />
    )
  return <Workspace available={list.data.items} />
}
function Tree({
  folders,
  expanded,
  toggle,
  selected,
  choose,
}: {
  folders: Folder[]
  expanded: number[]
  toggle: (id: number) => void
  selected?: number
  choose: (t: Topic) => void
}) {
  return (
    <ul>
      {folders.map((folder) => {
        const open = expanded.includes(folder.id)
        const Icon = open ? FolderOpenIcon : FolderIcon
        return (
          <li key={folder.id}>
            <button
              type="button"
              className="row folder"
              aria-expanded={open}
              onClick={() => toggle(folder.id)}
            >
              <CaretRightIcon size={12} weight="bold" className="caret" />
              <Icon size={17} />
              <span>{folder.title}</span>
            </button>
            {open && (
              <div className="branch">
                <ul>
                  {folder.topics.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        className="row leaf"
                        title={t.title}
                        aria-current={selected === t.id ? 'page' : undefined}
                        onPointerEnter={() => warm(t)}
                        onFocus={() => warm(t)}
                        onClick={() => choose(t)}
                      >
                        <FileIcon topic={t} />
                        <span>{t.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Tree
                  folders={folder.modules}
                  expanded={expanded}
                  toggle={toggle}
                  selected={selected}
                  choose={choose}
                />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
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
function SearchDialog({
  entries,
  choose,
  close,
  pending,
}: {
  entries: Entry[]
  choose: (entry: Entry) => void
  close: () => void
  pending: boolean
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const words = query.toLowerCase().trim().split(/\s+/)
  const results = entries.filter(({ course, topic, path }) => {
    const full = [
      label(course),
      label(course).replaceAll(' ', ''),
      topic.title,
      topic.fileName,
      ...path.map((f) => f.title),
    ]
      .join(' ')
      .toLowerCase()
    return words.every((w) => full.includes(w))
  })
  const active = results[index]
  useEffect(() => {
    const timer = setTimeout(() => warm(active?.topic), 180)
    document.getElementById(`match-${index}`)?.scrollIntoView({ block: 'nearest' })
    return () => clearTimeout(timer)
  }, [index, active])
  return (
    <Dialog title="Search all courses" close={close}>
      <div className="query">
        <MagnifyingGlassIcon size={18} />
        <input
          type="search"
          aria-label="Search all courses"
          placeholder="Search files across all courses"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && active) choose(active)
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex(
                Math.max(0, Math.min(results.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))),
              )
            }
          }}
        />
      </div>
      <div className="matches">
        {results.slice(0, 200).map(({ topic, course, path }, i) => (
          <button
            type="button"
            key={`${course.id}-${topic.id}`}
            id={`match-${i}`}
            className={i === index ? 'highlight' : ''}
            onPointerEnter={() => warm(topic)}
            onClick={() => choose(results[i])}
          >
            <FileIcon topic={topic} />
            <span>
              {topic.title}
              <small>
                {label(course)} / {path.map((f) => f.title).join(' / ')}
              </small>
            </span>
          </button>
        ))}
        {!results.length && (
          <p className="muted">{pending ? 'Loading files…' : 'No matching files'}</p>
        )}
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
  const shown = available.filter((c) => tabs.includes(c.id))
  return (
    <Dialog title="Settings" close={close}>
      <div className="settings">
        <div className="head">
          <h2>Settings</h2>
          <button type="button" className="icon" title="Close" onClick={close}>
            <XIcon size={18} />
          </button>
        </div>
        <h3>Courses</h3>
        <div className="checks">
          {available.map((c) => (
            <label key={c.id} className="check">
              <input
                type="checkbox"
                checked={tabs.includes(c.id)}
                disabled={shown.length === 1 && shown.includes(c)}
                onChange={(e) => {
                  const next = e.target.checked ? [...tabs, c.id] : tabs.filter((id) => id !== c.id)
                  if (!e.target.checked && current === c)
                    openCourse(next.find((id) => available.some((a) => a.id === id)) as number)
                  save('tabs', next)
                  setTabs(next)
                }}
              />
              <span>
                {label(c)}
                <small>{c.name.split(' - ').slice(1).join(' - ')}</small>
              </span>
            </label>
          ))}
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
  const shown = available.filter((c) => tabs.includes(c.id))
  const current =
    available.find((c) => c.id === params.course) ??
    shown.find((c) => c.id === stored('last', 0)) ??
    shown.find((c) => label(c) === 'MATH 235') ??
    shown[0] ??
    available[0]
  const queries = useMemo(() => available.map((c) => content(c.id)), [available])
  const trees = useQueries({ queries })
  const activeTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (current) activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current])
  const tree = trees[available.indexOf(current)]
  const modules = tree?.data?.modules
  const entries = useMemo(
    () => (current && modules ? flatten(current, modules) : []),
    [current, modules],
  )
  // A course opens on its last file, or on its home page when there is none.
  const id = params.home ? 0 : (params.file ?? stored(`selected-${current?.id}`, 0))
  const selected = id ? entries.find((e) => e.topic.id === id) : undefined
  const home = !selected && (!id || !!modules)
  const [open, setOpen] = useState<number[]>([])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setModal((m) => (m === 'search' ? null : 'search'))
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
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
  function choose(entry: Entry) {
    setModal(null)
    if (narrow()) setHidden(true)
    openCourse(entry.course.id, entry.topic.id)
  }
  const visible = tabs.includes(current.id) ? shown : [...shown, current]
  return (
    <>
      <header className="top">
        <nav aria-label="Courses">
          {visible.map((c) => (
            <button
              type="button"
              key={c.id}
              ref={c === current ? activeTab : undefined}
              aria-current={c === current ? 'page' : undefined}
              onPointerEnter={() => {
                const data = client.getQueryData(content(c.id).queryKey)
                const last = stored(`selected-${c.id}`, 0)
                if (data && last)
                  warm(flatten(c, data.modules).find((f) => f.topic.id === last)?.topic)
              }}
              onClick={() => openCourse(c.id)}
            >
              {label(c)}
            </button>
          ))}
        </nav>
        <button
          type="button"
          title="Customize courses"
          aria-label="Customize courses"
          className="icon round"
          onClick={() => setModal('tabs')}
        >
          <PlusIcon size={16} />
        </button>
        <button
          type="button"
          className="search"
          aria-label="Search all courses"
          onClick={() => setModal('search')}
        >
          <MagnifyingGlassIcon size={16} />
          <span>Search</span>
          <kbd>⌘K</kbd>
        </button>
      </header>
      <main className="workspace">
        {!hidden && (
          <>
            <button
              aria-label="Dismiss sidebar"
              type="button"
              className="shade"
              onClick={() => setHidden(true)}
            />
            <aside className="rail">
              <div className="bar">
                <strong>{label(current)}</strong>
                <div className="actions">
                  <button
                    type="button"
                    className="icon"
                    title="Collapse all"
                    onClick={() => setOpen([])}
                  >
                    <ArrowsInLineVerticalIcon size={17} />
                  </button>
                  <button
                    type="button"
                    className="icon"
                    title="Hide sidebar"
                    onClick={() => setHidden(true)}
                  >
                    <SidebarSimpleIcon size={17} />
                  </button>
                </div>
              </div>
              <button
                type="button"
                className="row homeLink"
                aria-current={home ? 'page' : undefined}
                onClick={() => {
                  if (narrow()) setHidden(true)
                  openCourse(current.id, undefined, true)
                }}
              >
                <HouseIcon size={17} />
                <span>Course home</span>
              </button>
              <div className="tree">
                <Tree
                  folders={modules ?? []}
                  expanded={open}
                  toggle={(id) =>
                    setOpen((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                    )
                  }
                  selected={selected?.topic.id}
                  choose={(topic) => choose(entries.find((e) => e.topic === topic) as Entry)}
                />
              </div>
            </aside>
          </>
        )}
        {home ? (
          <Home
            key={current.id}
            course={current}
            entries={entries}
            hidden={hidden}
            show={() => setHidden(false)}
            choose={choose}
          />
        ) : (
          <Viewer entry={selected} tree={tree} hidden={hidden} show={() => setHidden(false)} />
        )}
      </main>
      {modal === 'search' && (
        <SearchDialog
          entries={available.flatMap((c, i) => flatten(c, trees[i].data?.modules ?? []))}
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
