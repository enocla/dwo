import type { MouseEvent } from 'react'
import { client, content, type Folder, request, type Selection } from './data'

const learn = 'https://learn.uwaterloo.ca'
const crowdmark = 'https://app.crowdmark.com'

// The router lives in main.tsx, which imports the pages that use these, so it registers here.
let build: (search: Selection) => string = () => '/'
let go: (search: Selection) => void = () => {}
export function connect(href: typeof build, navigate: typeof go) {
  build = href
  go = navigate
}
export const hrefFor = (search: Selection) => build(search)
export const navigate = (search: Selection) => go(search)

const id = (value: string | null | undefined) =>
  value && /^\d{1,12}$/.test(value) ? Number(value) : undefined

function topicByPath(folders: Folder[], path: string): number | undefined {
  for (const folder of folders) {
    for (const topic of folder.topics)
      if (topic.fileUrl && topic.url && samePath(topic.url, path)) return topic.id
    const found = topicByPath(folder.modules, path)
    if (found) return found
  }
}
function topicById(folders: Folder[], topic: number): boolean {
  return folders.some((f) => f.topics.some((t) => t.id === topic) || topicById(f.modules, topic))
}
function samePath(url: string, path: string) {
  try {
    return decodeURIComponent(new URL(url, learn).pathname) === decodeURIComponent(path)
  } catch {
    return false
  }
}

// The DWO page for a LEARN or Crowdmark link, if there is one. `course` is the course the link
// appears in, for links that do not name one (Crowdmark's).
export function internal(href: string, course?: number): Selection | null {
  let url: URL
  try {
    url = new URL(href, learn)
  } catch {
    return null
  }
  const path = url.pathname.replace(/\/+$/, '')
  const q = (name: string) => url.searchParams.get(name)
  if (url.origin === crowdmark) {
    if (!course) return null
    const assessment = path.match(/^\/student\/assessments\/([a-z0-9][a-z0-9-]{0,119})$/)
    if (assessment) return { course, view: 'crowdmark', item: assessment[1] }
    if (/^\/student(\/courses\/[a-z0-9-]+)?$/.test(path)) return { course, view: 'crowdmark' }
    return null
  }
  if (url.origin !== learn) return null
  const ou = id(q('ou'))
  const rules: [RegExp, (m: RegExpMatchArray) => Selection | null][] = [
    [/^\/d2l\/home\/(\d+)$/, (m) => ({ course: Number(m[1]), home: true })],
    [
      /^\/d2l\/le\/news\/(\d+)\/(\d+)\/view$/i,
      (m) => ({ course: Number(m[1]), view: 'announcements', item: Number(m[2]) }),
    ],
    [/^\/d2l\/lms\/news\/main\.d2l$/i, () => (ou ? { course: ou, view: 'announcements' } : null)],
    [
      /^\/d2l\/le\/content\/(\d+)\/viewContent\/(\d+)\/view$/i,
      (m) => ({ course: Number(m[1]), file: Number(m[2]) }),
    ],
    [/^\/d2l\/le\/content\/(\d+)\/home$/i, (m) => ({ course: Number(m[1]), home: true })],
    // Where content quickLinks lead. The id is usually a topic; it can also be a module, which
    // DWO has no page for, so it is checked against the course tree once that is loaded.
    [
      /^\/d2l\/le\/content\/(\d+)\/quicklink\/(\d+)\/GetContentView$/i,
      (m) => {
        const course = Number(m[1])
        const tree = client.getQueryData(content(course).queryKey)
        return !tree || topicById(tree.modules, Number(m[2]))
          ? { course, file: Number(m[2]) }
          : null
      },
    ],
    [
      /^\/d2l\/lms\/grades\/my_grades\/main\.d2l$/i,
      () => (ou ? { course: ou, view: 'grades' } : null),
    ],
    [
      /^\/d2l\/lms\/dropbox\/user\/folders?_[a-z_]+\.d2l$/i,
      () =>
        ou
          ? { course: ou, view: 'assignments', ...(id(q('db')) ? { item: id(q('db')) } : {}) }
          : null,
    ],
    [
      /^\/d2l\/lms\/quizzing\/user\/[a-z_]+\.d2l$/i,
      () =>
        ou ? { course: ou, view: 'quizzes', ...(id(q('qi')) ? { item: id(q('qi')) } : {}) } : null,
    ],
    [
      /^\/d2l\/le\/(\d+)\/discussions\/topics\/(\d+)(\/view)?$/i,
      (m) => ({ course: Number(m[1]), view: 'discussions', item: Number(m[2]) }),
    ],
    [
      /^\/d2l\/le\/(\d+)\/discussions(\/list)?$/i,
      (m) => ({ course: Number(m[1]), view: 'discussions' }),
    ],
    [/^\/d2l\/le\/calendar\/(\d+)(\/.*)?$/i, (m) => ({ course: Number(m[1]), view: 'calendar' })],
    [
      /^\/d2l\/lms\/classlist\/classlist\.d2l$/i,
      () => (ou ? { course: ou, view: 'people' } : null),
    ],
    // A course file opens as its topic, when the course tree is already loaded and lists it.
    [
      /^\/content\/enforced\/(\d+)-[^/]+\/.+/,
      (m) => {
        const course = Number(m[1])
        const tree = client.getQueryData(content(course).queryKey)
        const file = tree && topicByPath(tree.modules, path)
        return file ? { course, file } : null
      },
    ],
  ]
  for (const [pattern, to] of rules) {
    const m = path.match(pattern)
    if (m) return to(m)
  }
  return null
}

// Like internal(), and also follows LEARN quickLinks, which name their target only by an
// opaque code. The API asks LEARN where one leads; the answer is kept for the session.
export async function resolve(href: string, course?: number): Promise<Selection | null> {
  const direct = internal(href, course)
  if (direct) return direct
  let url: URL
  try {
    url = new URL(href, learn)
  } catch {
    return null
  }
  const ou = id(url.searchParams.get('ou'))
  if (
    url.origin !== learn ||
    !/^\/d2l\/common\/dialogs\/quickLink\/quickLink\.d2l$/i.test(url.pathname) ||
    !ou ||
    url.searchParams.get('type') === 'coursefile'
  )
    return null
  try {
    const target = await client.fetchQuery({
      queryKey: ['link', url.href],
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
      queryFn: async (): Promise<{ url: string | null }> =>
        (
          await request(
            `/api/v1/courses/${ou}/links?url=${encodeURIComponent(url.pathname + url.search)}`,
          )
        ).json(),
    })
    return target.url ? internal(target.url, course) : null
  } catch {
    return null
  }
}

// Clicks on links that DWO rewrote stay in the app, unless a modifier asks for a new tab.
export function followInternal(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return
  const link = (e.target as Element).closest?.('a[data-dwo]')
  if (!link) return
  try {
    const search = JSON.parse(link.getAttribute('data-dwo') ?? '') as Selection
    e.preventDefault()
    navigate(search)
  } catch {
    /* Let the browser follow it. */
  }
}
