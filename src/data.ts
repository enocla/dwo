import { QueryClient, queryOptions } from '@tanstack/react-query'
import { createStore, get, set, delMany, keys, clear } from 'idb-keyval'

export interface Course {
  id: number
  name: string
  pinned: boolean
  learnUrl: string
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
const key = sessionStorage.getItem('dwo-key')
export const signedIn = local || Boolean(key)
const files = createStore('dwo-files', 'blobs')
const day = 86400000
let clearing = false
export async function logout() {
  clearing = true
  sessionStorage.removeItem('dwo-key')
  for (const k of Object.keys(localStorage)) if (k.startsWith('dwo:')) localStorage.removeItem(k)
  client.clear()
  await clear(files).catch(() => {})
  location.replace('/')
}
async function request(path: string) {
  if (!path.startsWith('/api/v1/')) throw Error('Invalid file path')
  const res = await fetch(path, {
    headers: local ? { 'X-DWO-Client': 'workspace' } : { 'X-API-Key': key ?? '' },
    redirect: 'error',
  })
  if (!res.ok) {
    if (res.status === 401 && !local) sessionStorage.removeItem('dwo-key')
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
  let budget = 192 * 1024 * 1024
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
  if (pdf(topic)) void loadPdf()
  void client.prefetchQuery(resource(topic.fileUrl, topic.updatedAt))
}
