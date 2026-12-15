import { timingSafeEqual } from 'node:crypto'

export function authorize(req, res, methods, key = process.env.DWO_API_KEY) {
  res.setHeader('Cache-Control', 'private, no-store')
  const supplied = req.headers['x-api-key'] || req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (!key || key.length < 32 || typeof supplied !== 'string' ||
      Buffer.byteLength(key) !== Buffer.byteLength(supplied) ||
      !timingSafeEqual(Buffer.from(key), Buffer.from(supplied))) {
    res.status(401).json({ error: 'unauthorized' })
    return false
  }
  if (!methods.includes(req.method)) {
    res.setHeader('Allow', methods.join(', '))
    res.status(405).json({ error: 'method_not_allowed' })
    return false
  }
  return true
}
