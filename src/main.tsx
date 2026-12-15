import { Button, Checkbox, Search, TextInput, InlineLoading } from '@carbon/react'
import {
  Add,
  ChevronDown,
  ChevronRight,
  CollapseAll,
  Document,
  DocumentPdf,
  Folder as FolderIcon,
  FolderOpen,
  Home,
  Launch,
  Link,
  Search as SearchIcon,
  SidePanelClose,
  Close,
  Code,
} from '@carbon/icons-react'
import { QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query'
import { createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { useState, useEffect, useRef, useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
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
  type Topic,
} from './data'
import Viewer, { Failure } from './Viewer'
import '@carbon/styles/css/styles.min.css'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import './style.css'

type Selection = { course?: number; file?: number }
const root = createRootRoute({
  validateSearch: (params): Selection => ({
    course: Number(params.course) || undefined,
    file: Number(params.file) || undefined,
  }),
  component: App,
})
const router = createRouter({ routeTree: root })
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
function openCourse(course: number, file?: number) {
  void router.navigate({ to: '/', search: { course, file } })
}
function SignIn() {
  const [message, setMessage] = useState('')
  return (
    <main className="center">
      <form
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
        <img width="36" src="/mark.svg" alt="" />
        <h2>DWO</h2>
        <TextInput
          id="key"
          name="key"
          labelText="API key"
          type="password"
          required
          invalid={!!message}
          invalidText={message}
        />
        <Button type="submit">Open workspace</Button>
      </form>
    </main>
  )
}
function App() {
  const session = useQuery({ queryKey: ['browser'], queryFn: restoreSession, staleTime: 86400000 })
  const list = useQuery({ ...courses(), enabled: session.data === true })
  if (session.isPending)
    return (
      <div className="center">
        <InlineLoading description="Opening workspace…" />
      </div>
    )
  if (session.error) return <Failure error={session.error} retry={session.refetch} />
  if (!session.data) return <SignIn />
  if (!list.data)
    return list.error ? (
      <Failure error={list.error} retry={list.refetch} />
    ) : (
      <div className="center">
        <InlineLoading description="Loading courses…" />
      </div>
    )
  return <Workspace available={list.data.items} />
}
function FileIcon({ topic }: { topic: Topic }) {
  const Icon = !topic.fileUrl
    ? Link
    : pdf(topic)
      ? DocumentPdf
      : /\.html?$/i.test(topic.fileName ?? '')
        ? Code
        : Document
  return <Icon size={18} className={pdf(topic) ? 'pdfIcon' : 'fileIcon'} />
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
        const Arrow = open ? ChevronDown : ChevronRight
        const Icon = open ? FolderOpen : FolderIcon
        return (
          <li key={folder.id}>
            <button
              type="button"
              className="row folder"
              aria-expanded={open}
              onClick={() => toggle(folder.id)}
            >
              <Arrow />
              <Icon size={18} />
              <span>{folder.title}</span>
            </button>
            {open && (
              <>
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
              </>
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
      <Search
        size="lg"
        labelText="Search all courses"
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
      <div className="matches">
        {results.map(({ topic, course, path }, i) => (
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
        {!results.length && <p>{pending ? 'Loading files…' : 'No matching files'}</p>}
      </div>
      <footer>↑ ↓ Navigate　 ↵ Open　 Esc Close</footer>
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
  const [hidden, setHidden] = useState(() => matchMedia('(max-width: 760px)').matches)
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
  const id = params.file ?? stored(`selected-${current?.id}`, 0)
  const selected =
    entries.find((e) => e.topic.id === id) ??
    entries.find((e) => pdf(e.topic) && !e.topic.locked) ??
    entries[0]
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
    if (!selected) return
    if (pdf(selected.topic)) void loadPdf()
    save('last', selected.course.id)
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
  if (!current) return <div className="center">No current courses</div>
  function choose(entry: Entry) {
    setModal(null)
    if (matchMedia('(max-width: 760px)').matches) setHidden(true)
    openCourse(entry.course.id, entry.topic.id)
  }
  const visible = tabs.includes(current.id) ? shown : [...shown, current]
  return (
    <>
      <header>
        <div className="brand">
          <img src="/mark.svg" width="29" alt="" />
          DWO
        </div>
        <nav>
          {visible.map((c) => (
            <button
              type="button"
              key={c.id}
              ref={c === current ? activeTab : undefined}
              aria-current={c === current ? 'page' : undefined}
              onPointerEnter={() => {
                const data = client.getQueryData(content(c.id).queryKey)
                if (data) {
                  const files = flatten(c, data.modules)
                  warm(
                    (
                      files.find((f) => f.topic.id === stored(`selected-${c.id}`, 0)) ??
                      files.find((f) => pdf(f.topic))
                    )?.topic,
                  )
                }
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
          className="custom"
          onClick={() => setModal('tabs')}
        >
          <Add size={20} />
        </button>
        <button
          type="button"
          className="search"
          aria-label="Search all courses"
          onClick={() => setModal('search')}
        >
          <SearchIcon size={18} />
          <span>Search</span>
          <kbd>⌘ K</kbd>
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
            <aside>
              <div className="bar">
                <strong>Course files</strong>
                <div className="actions">
                  <button type="button" title="Collapse all" onClick={() => setOpen([])}>
                    <CollapseAll size={18} />
                  </button>
                  <button type="button" title="Hide sidebar" onClick={() => setHidden(true)}>
                    <SidePanelClose size={18} />
                  </button>
                </div>
              </div>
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
              <a className="home" href={current.learnUrl} target="_blank" rel="noreferrer">
                <Home size={19} />
                Course home
                <Launch size={16} />
              </a>
            </aside>
          </>
        )}
        <Viewer entry={selected} tree={tree} hidden={hidden} show={() => setHidden(false)} />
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
        <Dialog title="Customize courses" close={() => setModal(null)}>
          <div className="settings">
            <div className="bar">
              <h3>Customize courses</h3>
              <button type="button" title="Close" onClick={() => setModal(null)}>
                <Close size={20} />
              </button>
            </div>
            {available.map((c) => (
              <Checkbox
                key={c.id}
                id={`course${c.id}`}
                labelText={c.name}
                checked={tabs.includes(c.id)}
                disabled={shown.length === 1 && shown.includes(c)}
                onChange={(_, state) => {
                  const next = state.checked ? [...tabs, c.id] : tabs.filter((id) => id !== c.id)
                  if (!state.checked && current === c)
                    openCourse(next.find((id) => available.some((a) => a.id === id)) as number)
                  save('tabs', next)
                  setTabs(next)
                }}
              />
            ))}
            <div className="bar">
              <Button kind="ghost" onClick={logout}>
                {local ? 'Clear cache and preferences' : 'Sign out and clear cache'}
              </Button>
              <Button onClick={() => setModal(null)}>Done</Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
