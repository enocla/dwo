import { QueryClient, queryOptions } from '@tanstack/react-query'
import { createStore, get, set, delMany, keys, clear } from 'idb-keyval'

export type Selection = { course?: number; file?: number; home?: true }
// The canonical place a course opens: its last file, or its home page.
export function target(course: number): Selection {
  const file = stored(`selected-${course}`, 0)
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
async function request(path: string) {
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
// Load whatever a link would show: its file, or the course home's announcements and banner.
export function prefetch({ course, file, home }: Selection) {
  if (!course) return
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
