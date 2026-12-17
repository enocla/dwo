import { QueryClient, queryOptions } from '@tanstack/react-query'
import { createStore, get, set, delMany, keys, clear } from 'idb-keyval'

// Course pages that DWO draws itself instead of sending you to LEARN.
export const views = [
  'announcements',
  'grades',
  'assignments',
  'quizzes',
  'discussions',
  'calendar',
  'people',
  'crowdmark',
] as const
export type View = (typeof views)[number]
// `item` picks one thing on a page: an announcement, assignment, quiz or discussion topic id,
// or a Crowdmark assessment slug.
export type Selection = {
  course?: number
  file?: number
  home?: true
  view?: View
  item?: string | number
}
// Where you last were in a course: a page (and what was open on it), a file, or its home.
export type Place = Omit<Selection, 'course'>
export function savePlace(course: number, place: Place) {
  save(`place-${course}`, place)
}
// Where a course opens, so switching courses goes back to where you were: the last place,
// else its last file, else its home page.
export function target(course: number): Selection {
  const place = stored<Place | null>(`place-${course}`, null)
  if (place?.view && views.includes(place.view))
    return place.item === undefined
      ? { course, view: place.view }
      : { course, view: place.view, item: place.item }
  if (place?.home) return { course, home: true }
  const file = place?.file ?? stored(`selected-${course}`, 0)
  return file ? { course, file } : { course, home: true }
}
export interface Course {
  id: number
  name: string
  pinned: boolean
  learnUrl: string
  imageUrl: string | null
}
export interface Topic {
  id: number
  title: string
  fileName: string | null
  fileUrl: string | null
  url: string | null
  updatedAt: string | null
  learnUrl: string
  locked: boolean
}
export interface Folder {
  id: number
  title: string
  modules: Folder[]
  topics: Topic[]
}
export interface Entry {
  course: Course
  topic: Topic
  path: Folder[]
}
export function flatten(course: Course, folders: Folder[], parents: Folder[] = []): Entry[] {
  return folders.flatMap((folder) => {
    const path = [...parents, folder]
    return [
      ...folder.topics.map((topic) => ({ course, topic, path })),
      ...flatten(course, folder.modules, path),
    ]
  })
}
export const label = (course: Course) => course.name.split(' - ')[0]
export const pdf = (topic: Topic) => /\.pdf$/i.test(topic.fileName ?? '')
export const client = new QueryClient({
  defaultOptions: { queries: { gcTime: 30 * 60_000, retry: false, staleTime: 5 * 60_000 } },
})
export const local = import.meta.env.LOCAL_API
const headers = { 'X-DWO-Client': 'workspace' }
async function browserSession(method: 'GET' | 'POST' | 'DELETE', key?: string) {
  return fetch('/api/v1/browser', {
    method,
    headers: key ? { ...headers, 'X-API-Key': key } : headers,
    redirect: 'error',
    cache: 'no-store',
  })
}
// Copying a key through notes, chats or email can add spaces, line breaks, zero-width
// characters or quotes. None of these can be part of a key.
export const cleanKey = (key: string) =>
  key
    .replace(/[\s\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, '')
    .replace(/^["'`]+|["'`]+$/g, '')
export type SignInResult = 'signed-in' | 'rejected' | 'unsaved' | 'unavailable'
// Network failures throw, so the form can tell them apart from these answers.
export async function remember(key: string): Promise<SignInResult> {
  if (!key) return 'rejected'
  const response = await browserSession('POST', key)
  if (response.status === 401) return 'rejected'
  if (!response.ok) return 'unavailable'
  return (await browserSession('GET')).ok ? 'signed-in' : 'unsaved'
}
export async function restoreSession() {
  if (local) return true
  const legacyKey = sessionStorage.getItem('dwo-key')
  const response = await browserSession('GET')
  if (!response.ok && response.status !== 401) throw Error('Could not check browser sign-in.')
  const active =
    response.ok || (!!legacyKey && (await remember(cleanKey(legacyKey))) === 'signed-in')
  sessionStorage.removeItem('dwo-key')
  return active
}
if (!local)
  window.addEventListener('storage', (event) => {
    if (event.key === 'dwo:auth-change') {
      sessionStorage.removeItem('dwo-key')
      location.reload()
    }
  })
export function notifyTabs() {
  try {
    localStorage.setItem('dwo:auth-change', String(Date.now()))
  } catch {
    /* Other tabs will recheck on reload. */
  }
}
const files = createStore('dwo-files', 'blobs')
const day = 86400000
let clearing = false
export async function logout() {
  if (!local) {
    const response = await browserSession('DELETE').catch(() => null)
    if (!response?.ok) {
      window.alert('Could not sign out. Check your connection and try again.')
      return
    }
  }
  clearing = true
  sessionStorage.removeItem('dwo-key')
  for (const k of Object.keys(localStorage))
    if (k.startsWith('dwo:') && !['dwo:auth-change', 'dwo:theme'].includes(k))
      localStorage.removeItem(k)
  client.clear()
  await clear(files).catch(() => {})
  if (!local) notifyTabs()
  location.replace('/')
}
export async function request(path: string) {
  if (!path.startsWith('/api/v1/')) throw Error('Invalid file path')
  const res = await fetch(path, {
    headers,
    redirect: 'error',
  })
  if (!res.ok) {
    if (res.status === 401 && !local) client.setQueryData(['browser'], false)
    const data = await res.json().catch(() => null)
    throw Error(
      res.status === 401
        ? 'Invalid API key. Reload to sign in.'
        : data?.error?.code === 'approval_required'
          ? 'Duo approval required. Run pnpm approve and retry.'
          : data?.error?.message || 'Unable to load this resource.',
    )
  }
  return res
}
export function stored<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(`dwo:${name}`) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function save(name: string, value: unknown) {
  if (clearing) return
  try {
    localStorage.setItem(`dwo:${name}`, JSON.stringify(value))
  } catch {
    /* Storage may be disabled or full. */
  }
}
function metadata<T>(path: string) {
  const cached = client.getQueryState([path])
    ? null
    : stored<{ time: number; value: T } | null>(path, null)
  return queryOptions({
    queryKey: [path],
    initialData: cached?.value,
    initialDataUpdatedAt: cached?.time,
    queryFn: async () => {
      const value: T = await (await request(path)).json()
      save(path, { time: Date.now(), value })
      return value
    },
  })
}
export const courses = () => metadata<{ items: Course[] }>('/api/v1/courses?current=true')
export const content = (id: number) =>
  metadata<{ modules: Folder[] }>(`/api/v1/courses/${id}/content`)

// Keep a bounded disk cache. Never read every blob just to measure its size.
type RecordKey = [string, number, number]
async function persist(version: string, blob: Blob) {
  let budget = 1024 * 1024 * 1024 // 1 gb
  if (clearing || blob.size > budget) return
  const now = Date.now()
  await set([version, now, blob.size], blob, files)
  const rows = await keys<RecordKey>(files)
  const expired = rows
    .sort((a, b) => b[1] - a[1])
    .filter(([, time, size]) => {
      if (time < now - 7 * day) return true
      budget -= size
      return budget < 0
    })
  if (expired.length) await delMany(expired, files)
}
export function resource(path: string, updated?: string | null) {
  const version = JSON.stringify([path, updated])
  return queryOptions({
    queryKey: ['file', version],
    staleTime: updated ? day : 10 * 60_000,
    gcTime: 5 * 60_000,
    queryFn: async () => {
      try {
        const row = (await keys<RecordKey>(files))
          .reverse()
          .find(
            ([id, time]) => id === version && Date.now() - time < (updated ? 7 * day : 10 * 60_000),
          )
        if (row) {
          const blob = await get<Blob>(row, files)
          if (blob) return blob
        }
      } catch {
        /* Continue without IndexedDB. */
      }
      const blob = await (await request(path)).blob()
      void persist(version, blob).catch(() => {})
      return blob
    },
  })
}
export const loadPdf = () => import('./Pdf')
export const loadPages = () => import('./Pages')
export function warm(topic?: Topic) {
  if (!topic?.fileUrl || topic.locked) return
  const file = resource(topic.fileUrl, topic.updatedAt)
  if (!pdf(topic)) {
    void client.prefetchQuery(file)
    return
  }
  // A PDF is also parsed ahead, so opening it only has to draw.
  void loadPdf()
  void Promise.all([import('./pdfjs'), client.fetchQuery(file)])
    .then(([{ preopen }, blob]) => preopen(`${topic.id}-${topic.updatedAt}`, blob))
    .catch(() => {})
}
function findTopic(folders: Folder[], id: number): Topic | undefined {
  for (const folder of folders) {
    const found = folder.topics.find((t) => t.id === id) ?? findTopic(folder.modules, id)
    if (found) return found
  }
}
// A course banner rarely changes, so it is cached as one fixed version.
export const banner = (url: string) => resource(url, 'banner')
// Load whatever a link would show: its file, its page, or the course home's announcements
// and banner.
export function prefetch({ course, file, home, view, item }: Selection) {
  if (!course) return
  if (view) {
    void loadPages()
    prefetchPage(course, view)
    if (view === 'assignments' && item) void client.prefetchQuery(assignment(course, Number(item)))
    return
  }
  if (home || !file) {
    void client.prefetchQuery(announcements(course))
    const url = client
      .getQueryData(courses().queryKey)
      ?.items.find((c) => c.id === course)?.imageUrl
    if (url) void client.prefetchQuery(banner(url))
    return
  }
  void client
    .ensureQueryData(content(course))
    .then((data) => warm(findTopic(data.modules, file)))
    .catch(() => {})
}

export interface Announcement {
  id: number
  title: string
  html: string | null
  text: string | null
  date: string | null
  pinned: boolean
  attachments: { id: number; name: string; size: number | null; url: string }[]
  learnUrl: string
}
export const announcements = (id: number) =>
  metadata<{ available: boolean; items: Announcement[] }>(`/api/v1/courses/${id}/announcements`)

// Course pages. Lists are kept on disk like the content tree, so pages open at once and
// refresh behind. The classlist, discussion posts and Crowdmark results are kept in memory
// only: they are large, change often, or carry links that expire.
function live<T>(path: string, staleTime = 5 * 60_000) {
  return queryOptions({
    queryKey: [path],
    staleTime,
    queryFn: async (): Promise<T> => (await request(path)).json(),
  })
}
const api = (id: number) => `/api/v1/courses/${id}`
export type Html = string | null
export interface File {
  id: number
  name: string
  size: number | null
  url: string
}

export interface Score {
  points: number | null
  max: number | null
  percent: number | null
  weighted: number | null
  weightedMax: number | null
  displayed: string | null
  comments: Html
  updatedAt: string | null
  releasedAt: string | null
}
// A Crowdmark assessment, when one goes with a grade item: its marked paper and status.
export interface Paper {
  id: string
  slug: string | null
  kind: 'test' | 'assignment' | 'other'
  status: 'graded' | 'submitted' | 'missing' | 'open' | 'pending'
  percent: number | null
  due: string | null
  submittedAt: string | null
  gradedAt: string | null
  resultId: string | null
  url: string | null
}
// One assessment in the course's gradebook, from LEARN, Crowdmark or both.
export interface GradeItem {
  // `learn:<id>` or `crowdmark:<id>`. Missing only in a gradebook cached before it was added.
  key?: string
  // LEARN's grade item id, or null for an assessment only Crowdmark lists.
  id: number | null
  paper?: Paper | null
  name: string
  categoryId: number | null
  type: string | null
  maxPoints: number | null
  weight: number | null
  bonus: boolean
  excluded: boolean
  description: Html
  score: Score | null
}
export interface GradeCategory {
  id: number
  name: string
  weight: number | null
  maxPoints: number | null
  dropHighest: number
  dropLowest: number
  score: Score | null
}
export interface Grades {
  available: boolean
  final: Score | null
  categories: GradeCategory[]
  items: GradeItem[]
  learnUrl: string
  // Crowdmark assessments paired by hand: the LEARN item id, or null for none.
  links?: Record<string, number | null>
  crowdmark?: {
    available: boolean
    course: { id: string; name: string; crowdmarkUrl: string | null } | null
    chosen: boolean
    error: string | null
  }
}
export const grades = (id: number) => metadata<Grades>(`${api(id)}/grades`)
export const itemKey = (item: GradeItem) => item.key ?? `learn:${item.id}`

// The final grade as the course outline defines it (lib/grading on the server).
export type ComponentKind =
  | 'assignment'
  | 'quiz'
  | 'test'
  | 'midterm'
  | 'exam'
  | 'lab'
  | 'project'
  | 'participation'
  | 'tutorial'
  | 'bonus'
  | 'other'
export interface SchemeComponent {
  id: string
  name: string
  kind: ComponentKind
  weight: number
  count: number | null
  dropLowest: number
  weighting: 'equal' | 'points'
  exemptTo: string | null
  keywords: string[]
  quote: string
}
export interface Scheme {
  course: string | null
  term: string | null
  components: SchemeComponent[]
  alternatives: { name: string; weights: { component: string; weight: number }[] }[]
  requirements: {
    description: string
    components: string[]
    minimum: number
    capTo: number | null
  }[]
  notes: string[]
}
export interface ItemOverride {
  component?: string | null
  exempt?: boolean
  score?: number | null
  // Another item's id: this one is a part of it, and the two count as one. null keeps it its
  // own item when its name makes it look like a part.
  with?: string | null
  // Another item's id: this one stops counting and its share of the weight goes onto that one.
  moveTo?: string
}
export interface Overrides {
  items: Record<string, ItemOverride>
  components: Record<string, { weight?: number; dropLowest?: number; count?: number | null }>
  scheme: string | null
  updatedAt?: string | null
}
export interface GradeEntry {
  id: string
  name: string
  category: string | null
  points: number | null
  max: number | null
  percent: number | null
}
export interface CountedItem extends GradeEntry {
  whatIf: boolean
  component: string | null
  matchedBy: 'you' | 'model' | 'keywords' | null
  exempt: boolean
  dropped: boolean
  // A placeholder for an item the outline expects that no gradebook lists yet.
  future?: boolean
  partOf?: string
  parts?: string[]
  partByName?: boolean
  movedTo?: string
}
export interface ComponentResult {
  id: string
  name: string
  kind: ComponentKind
  weight: number
  count: number | null
  slots: number
  dropLowest: number
  exemptTo: string | null
  items: string[]
  graded: number
  average: number | null
  counted: number
  earned: number
  complete: boolean
}
export interface Breakdown {
  scheme: string
  current: number | null
  secured: number
  remaining: number
  projected: number | null
  final: number | null
  components: ComponentResult[]
  moves: { from: string; to: string; weight: number; counted: number; earned: number }[]
  requirements: (Scheme['requirements'][number] & {
    average: number | null
    met: boolean | null
    complete: boolean
  })[]
  alternatives: {
    name: string
    current: number | null
    projected: number | null
    final: number | null
  }[]
  items: CountedItem[]
  unmatched: string[]
  totalWeight: number
}
export interface OutlineInfo {
  code: string | null
  url: string | null
  title: string | null
  source: 'link' | 'search' | 'pasted'
  fetchedAt: string
  length: number
}
export type CourseGrade =
  | {
      status: 'ready'
      courseId: number
      outline: OutlineInfo
      scheme: Scheme
      parsedBy: string
      parsedAt: string
      matchedBy: string | null
      pendingMatches: number
      overrides: Overrides
      // What the result was calculated from, to recalculate as you try scores. Missing only
      // in a course grade cached before they were sent.
      entries?: (GradeEntry & { bonus: boolean; excluded: boolean })[]
      matches?: Record<string, string | null>
      result: Breakdown
    }
  | {
      status: Exclude<string, 'ready'>
      courseId: number
      error: { code: string; message: string; retryAfter: number | null }
      outline: OutlineInfo | null
      outlineUrl: string | null
      overrides: Overrides
      items: GradeEntry[]
    }
export const courseGrade = (id: number) => metadata<CourseGrade>(`${api(id)}/course-grade`)
// Saves to the server and returns the course grade it now gives.
export async function sendCourseGrade(
  id: number,
  method: 'PUT' | 'POST' | 'DELETE',
  path: '/course-grade/overrides' | '/course-grade/refresh' | '/outline',
  body?: unknown,
) {
  const url = `${api(id)}${path}`
  const res = await fetch(url, {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw Error(data?.error?.message || 'Could not save. Try again.')
  if (method === 'DELETE') return client.fetchQuery({ ...courseGrade(id), staleTime: 0 })
  const key = courseGrade(id).queryKey
  client.setQueryData(key, data as CourseGrade)
  save(key[0], { time: Date.now(), value: data })
  return data as CourseGrade
}

export interface Assignment {
  id: number
  name: string
  instructions: Html
  dueDate: string | null
  startDate: string | null
  endDate: string | null
  hidden: boolean
  maxScore: number | null
  group: boolean
  attachments: File[]
  links: { id: number; name: string; url: string }[]
  learnUrl: string
}
export interface Submission {
  entity: { id: number; type: string; name: string | null }
  status: number | null
  completedAt: string | null
  feedback: {
    score: number | null
    graded: boolean | null
    symbol: string | null
    html: Html
    files: File[]
  } | null
  submissions: {
    id: number
    submittedAt: string | null
    submittedBy: string | null
    comment: Html
    late: boolean | null
    files: File[]
  }[]
}
export const assignments = (id: number) =>
  metadata<{ available: boolean; items: Assignment[] }>(`${api(id)}/assignments`)
export const assignment = (id: number, item: number) =>
  live<Assignment & { submissions: Submission[] }>(`${api(id)}/assignments/${item}`)

export interface Quiz {
  id: number
  name: string
  description: Html
  instructions: Html
  active: boolean
  startDate: string | null
  endDate: string | null
  dueDate: string | null
  timeLimitMinutes: number | null
  attemptsAllowed: number | null
  learnUrl: string
}
export const quizzes = (id: number) =>
  metadata<{ available: boolean; items: Quiz[] }>(`${api(id)}/quizzes`)

export interface CalendarEvent {
  id: number
  title: string
  description: Html
  start: string | null
  end: string | null
  allDay: boolean
  location: string | null
  kind: string
  entity: { type: string; id: number | null; learnUrl: string | null } | null
  learnUrl: string | null
}
export const calendar = (id: number) =>
  metadata<{ available: boolean; items: CalendarEvent[] }>(`${api(id)}/calendar`)

export interface Forum {
  id: number
  name: string
  description: Html
  locked: boolean
  hidden: boolean
  topics: {
    id: number
    name: string
    description: Html
    locked: boolean
    hidden: boolean
    startDate: string | null
    endDate: string | null
    unreadPosts: number | null
    learnUrl: string
  }[]
}
export interface Post {
  id: number
  threadId: number | null
  parentId: number | null
  subject: string | null
  html: Html
  author: string | null
  anonymous: boolean
  deleted: boolean
  postedAt: string | null
  editedAt: string | null
}
export const discussions = (id: number) =>
  metadata<{ available: boolean; items: Forum[] }>(`${api(id)}/discussions`)
export const posts = (id: number, forum: number, topic: number) =>
  live<{ items: Post[] }>(`${api(id)}/discussions/${forum}/topics/${topic}/posts`, 60_000)

export interface Person {
  id: number
  name: string
  firstName: string | null
  lastName: string | null
  email: string | null
  role: string | null
  pronouns: string | null
}
export const people = (id: number) =>
  live<{ available: boolean; items: Person[] }>(`${api(id)}/people`, 30 * 60_000)

export interface CrowdmarkCourse {
  id: string
  name: string
  assessmentCount: number
  archived: boolean
  learnCourseId: number | null
  crowdmarkUrl: string
}
export interface Assessment {
  id: string
  slug: string | null
  title: string
  kind: 'test' | 'assignment' | 'other'
  status: 'graded' | 'submitted' | 'missing' | 'open' | 'pending'
  percent: number | null
  due: string | null
  submittedAt: string | null
  gradedAt: string | null
  locked: boolean
  resultId: string | null
  crowdmarkUrl: string | null
}
export interface Stats {
  scores: number[]
  outOf: number | null
  count: number
  mean: number
  median: number
  stdev: number
  min: number
  max: number
  percentile: number | null
}
export type Annotation = {
  id: string
  pageId: string | null
  questionId: string | null
  colour: string
  points: number | null
} & (
  | { kind: 'comment'; x: number; y: number; text: string }
  | { kind: 'stamp' | 'ink'; d: string }
  | { kind: 'box'; x: number; y: number; width: number; height: number }
)
export interface Result {
  id: string
  slug: string | null
  title: string
  kind: Assessment['kind']
  course: { id: string; name: string } | null
  message: string | null
  score: {
    points: number | null
    max: number | null
    percent: number | null
    penalty: number | null
    beforePenalty: number | null
  }
  gradedAt: string | null
  submittedAt: string | null
  due: string | null
  distribution: Stats | null
  questions: {
    id: string
    label: string
    sequence: number
    points: number | null
    max: number | null
    anchor: { pageId: string; x: number; y: number } | null
    distribution: Stats | null
    // Multiple-choice answers on the bubble sheet. Options count from 0 (A).
    omr: {
      pageId: string
      frame: { left: number; top: number; width: number; height: number }
      items: { index: number; key: number[]; marked: number[]; points: number | null }[]
    } | null
  }[]
  pages: {
    id: string
    number: number
    width: number | null
    height: number | null
    url: string | null
  }[]
  annotations: Annotation[]
  crowdmarkUrl: string | null
}
// A course you linked by hand, for when DWO cannot match it by code and term.
export const crowdmarkChoice = (id: number) => stored<string | null>(`crowdmark-${id}`, null)
export const crowdmarkCourses = () =>
  metadata<{ items: CrowdmarkCourse[] }>('/api/v1/crowdmark/courses')
// A chosen course answers without `available`; a matched one says whether there was a match.
export type CrowdmarkList = {
  available?: boolean
  course: CrowdmarkCourse | null
  items: Assessment[]
}
export const crowdmark = (id: number) => metadata<CrowdmarkList>(`${api(id)}/crowdmark`)

// Pair a Crowdmark assessment with a LEARN grade item by hand (null keeps it apart, undefined
// pairs it by name again). The course grade is recalculated from the new gradebook.
export async function linkGrades(id: number, crowdmark: string, learn: number | null | undefined) {
  const res = await fetch(`${api(id)}/grades/links`, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ crowdmark, learn }),
    redirect: 'error',
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw Error(data?.error?.message || 'Could not save. Try again.')
  const key = grades(id).queryKey
  client.setQueryData(key, data as Grades)
  save(key[0], { time: Date.now(), value: data })
  await client.refetchQueries({ queryKey: courseGrade(id).queryKey })
}

// Pick the Crowdmark course for a LEARN course, or null to match by code and term again. The
// pick is kept on the server, so the gradebook, course grade and papers all use it.
export async function linkCrowdmark(id: number, course: string | null) {
  const res = await fetch(`${api(id)}/crowdmark`, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ course }),
    redirect: 'error',
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw Error(data?.error?.message || 'Could not save. Try again.')
  save(`crowdmark-${id}`, null)
  await Promise.all(
    [grades(id), crowdmark(id), courseGrade(id)].map((q) =>
      client.refetchQueries({ queryKey: q.queryKey }),
    ),
  )
}
// Page images are signed links that expire after a few hours, so results stay in memory.
export const result = (uuid: string) =>
  live<Result>(`/api/v1/crowdmark/results/${encodeURIComponent(uuid)}`, 30 * 60_000)

// Load a course page ahead, so following a link to it shows it at once.
function prefetchPage(id: number, view: View) {
  const queries = {
    announcements,
    grades,
    assignments,
    quizzes,
    calendar,
    discussions,
    people,
    crowdmark: grades,
  } as const
  if (view === 'grades' || view === 'crowdmark') void client.prefetchQuery(courseGrade(id))
  // Each query has its own data type; prefetching needs none of them.
  void client.prefetchQuery(
    queries[view](id) as unknown as Parameters<typeof client.prefetchQuery>[0],
  )
}

export async function download(path: string, name: string) {
  const blob = await client.fetchQuery(resource(path))
  const url = URL.createObjectURL(blob)
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export type Theme = 'system' | 'light' | 'dark'
export function applyTheme(theme: Theme = stored<Theme>('theme', 'system')) {
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
}
