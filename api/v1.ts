import { authorize } from '../lib/auth.ts'
import { browserRead, handleBrowserSession } from '../lib/browser-auth.ts'
import { clearCache } from '../lib/context.ts'
import { ApiError } from '../lib/errors.ts'
import { type Req, type Res, sendJson } from '../lib/http.ts'
import { type Services, services } from '../lib/learn/index.ts'
import { normalizePath } from '../lib/route-table.ts'
import { match } from '../lib/routes.ts'

const failure = (code: string, message: string, extra = {}) => ({
  error: { code, message, ...extra },
})

export { clearCache }

export function createHandler(make: () => Services = () => services()) {
  return async function v1(req: Req, res: Res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    // vercel.json rewrites /api/v1/* to this function and passes the rest as __path.
    let path = url.pathname.startsWith('/api/v1/') ? url.pathname.slice('/api/v1'.length) : ''
    const forwarded = url.searchParams.get('__path')
    if (!path) path = `/${forwarded ?? ''}`
    url.searchParams.delete('__path')
    // Vercel also adds the rewrite's named segment as `path`. Drop that copy only.
    if (forwarded !== null) url.searchParams.delete('path', forwarded)
    path = normalizePath(path)

    if (handleBrowserSession(req, res, path)) return
    if (
      !browserRead(req, path, url.searchParams) &&
      !authorize(req, res, ['GET', 'POST', 'PUT', 'DELETE'])
    )
      return
    const found = match(req.method ?? 'GET', path)
    if (!found) return sendJson(res, 404, failure('not_found', 'Unknown API route.'))
    if ('allow' in found) {
      res.setHeader('Allow', found.allow.join(', '))
      return sendJson(res, 405, failure('method_not_allowed', 'Method not allowed.'))
    }
    const search = url.searchParams.toString()
    const ctx = {
      ...make(),
      req,
      res,
      params: found.params,
      query: url.searchParams,
      rawPath: found.raw ?? '',
      rawSearch: search ? `?${search}` : '',
      now: Date.now,
    }
    try {
      const result = await found.handler(ctx)
      if (result !== undefined && !res.headersSent) sendJson(res, 200, result)
    } catch (error) {
      if (res.headersSent) return res.destroy()
      if (error instanceof ApiError) {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter))
        return sendJson(
          res,
          error.status,
          failure(
            error.code,
            error.message,
            error.retryAfter ? { retryAfter: error.retryAfter } : {},
          ),
        )
      }
      const { name, message } = error as Error
      console.error('v1 request failed', name, message === 'store_unavailable' ? 'store' : '')
      sendJson(res, 500, failure('internal_error', 'Unexpected error.'))
    }
  }
}

export default createHandler()
