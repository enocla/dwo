import { handleBrowserSession, browserRead } from '../lib/browser-auth.js'
import { authorize } from '../lib/auth.js'
import { match } from '../lib/learn/routes.js'
import { LearnError } from '../lib/learn/client.js'
import { SessionError } from '../lib/learn/session.js'
import { services } from '../lib/learn/index.js'

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

const failure = (code, message, extra) => ({ error: { code, message, ...extra } })

export function createHandler(make = () => services()) {
  return async function v1(req, res) {
    const url = new URL(req.url, 'http://localhost')
    // vercel.json rewrites /api/v1/* to this function and passes the rest as __path.
    let path = url.pathname.startsWith('/api/v1/') ? url.pathname.slice('/api/v1'.length) : ''
    const forwarded = url.searchParams.get('__path')
    if (!path) path = '/' + (forwarded ?? '')
    url.searchParams.delete('__path')
    // Vercel also adds the rewrite's named segment as `path`. Drop that copy only.
    if (forwarded !== null) url.searchParams.delete('path', forwarded)
    path = path.replace(/\/{2,}/g, '/')
    // Valence routes can require a trailing slash, so /raw paths keep theirs.
    if (path.length > 1 && !path.startsWith('/raw/')) path = path.replace(/\/$/, '')

    if (handleBrowserSession(req, res, path)) return
    if (!browserRead(req, path, url.searchParams) && !authorize(req, res, ['GET', 'POST', 'DELETE'])) return
    const found = match(req.method, path)
    if (!found) return send(res, 404, failure('not_found', 'Unknown API route.'))
    if (found.allow) {
      res.setHeader('Allow', found.allow.join(', '))
      return send(res, 405, failure('method_not_allowed', 'Method not allowed.'))
    }
    const { session, learn } = make()
    const search = url.searchParams.toString()
    const ctx = {
      req, res, learn, session, params: found.params, query: url.searchParams,
      rawPath: found.raw ?? '', rawSearch: search ? '?' + search : '', now: Date.now
    }
    try {
      const result = await found.handler(ctx)
      if (result !== undefined && !res.headersSent) send(res, 200, result)
    } catch (error) {
      if (res.headersSent) return res.destroy()
      if (error instanceof SessionError || error instanceof LearnError) {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter))
        return send(res, error.status, failure(error.code, error.message, error.retryAfter ? { retryAfter: error.retryAfter } : {}))
      }
      console.error('v1 request failed', error?.name, error?.message === 'store_unavailable' ? 'store' : '')
      send(res, 500, failure('internal_error', 'Unexpected error.'))
    }
  }
}

export default createHandler()
