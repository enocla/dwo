import { timingSafeEqual } from 'node:crypto'
import { header, type Req, type Res, sendJson } from './http.ts'

export function authorize(req: Req, res: Res, methods: string[], key = process.env.DWO_API_KEY) {
  res.setHeader('Cache-Control', 'private, no-store')
  const supplied =
    header(req, 'x-api-key') || req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (
    !key ||
    key.length < 32 ||
    typeof supplied !== 'string' ||
    Buffer.byteLength(key) !== Buffer.byteLength(supplied) ||
    !timingSafeEqual(Buffer.from(key), Buffer.from(supplied))
  ) {
    sendJson(res, 401, { error: 'unauthorized' })
    return false
  }
  if (!methods.includes(req.method ?? '')) {
    res.setHeader('Allow', methods.join(', '))
    sendJson(res, 405, { error: 'method_not_allowed' })
    return false
  }
  return true
}
