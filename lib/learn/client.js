import { SessionError } from './session.js'

export const origin = 'https://learn.uwaterloo.ca'
export const LE = '/d2l/api/le/1.100'
export const LP = '/d2l/api/lp/1.64'

export class LearnError extends Error {
  constructor(code, status, message) {
    super(message || code)
    this.code = code
    this.status = status
  }
}

// LEARN signals an expired session in three ways depending on the route. A 403 from a
// disabled course tool ("Not Authorized") is a permission answer, not a sign-in failure.
export async function authFailure(response) {
  if (response.status === 401) return true
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') || ''
    return /\/d2l\/login|adfs\.uwaterloo\.ca|duosecurity\.com/i.test(location)
  }
  if (response.status === 403) {
    const text = await response.clone().text().catch(() => '')
    return /^\s*Authentication required/i.test(text)
  }
  return false
}

export function createLearn({ session, fetch = globalThis.fetch }) {
  async function request(path, { headers = {}, refresh = true, signal } = {}) {
    if (!path.startsWith('/')) throw new LearnError('invalid_path', 400)
    let current = await session.get()
    if (!current) {
      if (!refresh) throw new SessionError('session_missing', { status: 503, message: 'No LEARN session is stored.' })
      current = await session.refresh()
    }
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(origin + path, {
        redirect: 'manual', signal: signal ?? AbortSignal.timeout(30000),
        headers: { ...headers, cookie: current.cookie }
      })
      if (!await authFailure(response)) return response
      await response.body?.cancel().catch(() => {})
      if (!refresh) throw new SessionError('session_expired', { status: 503, message: 'The stored LEARN session has expired.' })
      if (attempt) throw new SessionError('session_rejected', { status: 502, message: 'LEARN rejected a fresh session.' })
      current = await session.refresh({ stale: current })
    }
  }

  async function check(response) {
    if (response.ok) return response
    await response.body?.cancel().catch(() => {})
    if (response.status === 404) throw new LearnError('not_found', 404, 'Not found on LEARN.')
    if (response.status === 403) throw new LearnError('forbidden', 403, 'LEARN does not allow this for your account or course.')
    throw new LearnError('learn_error', 502, `LEARN responded with ${response.status}.`)
  }

  async function json(path, options) {
    const response = await check(await request(path, options))
    const text = await response.text()
    try {
      return JSON.parse(text.replace(/^while\(1\);/, ''))
    } catch {
      throw new LearnError('learn_error', 502, 'LEARN returned an unexpected response.')
    }
  }

  // Resolve to `fallback` when a course has the tool turned off or the item is missing.
  async function optional(path, fallback = null) {
    try {
      return await json(path)
    } catch (error) {
      if (error instanceof LearnError && ['forbidden', 'not_found'].includes(error.code)) return fallback
      throw error
    }
  }

  // ObjectListPage: { Objects, Next } where Next is an absolute LEARN URL.
  async function objects(path, { limit = 100 } = {}) {
    const items = []
    let next = path
    for (let page = 0; next && page < limit; page++) {
      const data = await json(next)
      items.push(...(data.Objects ?? []))
      next = data.Next ? relative(data.Next) : null
    }
    return items
  }

  // PagedResultSet: { PagingInfo: { Bookmark, HasMoreItems }, Items }.
  async function paged(path, { limit = 100 } = {}) {
    const items = []
    let bookmark = null
    for (let page = 0; page < limit; page++) {
      const url = bookmark ? path + (path.includes('?') ? '&' : '?') + 'bookmark=' + encodeURIComponent(bookmark) : path
      const data = await json(url)
      items.push(...(data.Items ?? []))
      if (!data.PagingInfo?.HasMoreItems) break
      bookmark = data.PagingInfo.Bookmark
    }
    return items
  }

  return { request, check, json, optional, objects, paged }
}

export function relative(url) {
  const parsed = new URL(url, origin)
  if (parsed.origin !== origin) throw new LearnError('learn_error', 502, 'LEARN returned an unexpected link.')
  return parsed.pathname + parsed.search
}
