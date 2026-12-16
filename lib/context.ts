import { badRequest } from './errors.ts'
import type { Req, Res } from './http.ts'
import type { Services } from './learn/index.ts'

export interface Ctx extends Services {
  req: Req
  res: Res
  params: Record<string, string>
  query: URLSearchParams
  rawPath: string
  rawSearch: string
  now: () => number
}

// A handler returns a JSON body, or undefined after streaming its own response.
export type Handler = (ctx: Ctx) => Promise<unknown>

export const day = 86400000

// A small per-instance cache. Serverless instances are short-lived, so entries are too.
const memo = new Map<string, { value: unknown; expires: number }>()
export function clearCache() {
  memo.clear()
}
export async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = memo.get(key)
  if (hit && hit.expires > Date.now()) return hit.value as T
  const value = await load()
  memo.set(key, { value, expires: Date.now() + ttlMs })
  return value
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
) {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        results[i] = await fn(items[i], i)
      }
    }),
  )
  return results
}

export function isoParam(query: URLSearchParams, name: string, fallback?: number) {
  const value = query.get(name)
  if (!value) return new Date(fallback ?? Date.now()).toISOString()
  const time = Date.parse(value)
  if (!Number.isFinite(time)) throw badRequest(`${name} must be an ISO date.`)
  return new Date(time).toISOString()
}

export function intParam(query: URLSearchParams, name: string, fallback: number, max: number) {
  const value = query.get(name)
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw badRequest(`${name} must be 1-${max}.`)
  }
  return Number(value)
}

export const flag = (query: URLSearchParams, name: string) =>
  ['1', 'true', 'yes'].includes(query.get(name) ?? '')
