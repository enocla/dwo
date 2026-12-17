import type { IncomingMessage, ServerResponse } from 'node:http'

// Vercel parses JSON request bodies into `body`. Responses use only the Node API, so the
// same handlers run on Vercel, in scripts/api.ts and in tests.
export type Req = IncomingMessage & { body?: unknown }
export type Res = ServerResponse

export function sendJson(res: Res, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

export const header = (req: Req, name: string) => {
  const value = req.headers[name]
  return typeof value === 'string' ? value : undefined
}

// The JSON request body. Vercel parses it into `body`; the local server leaves the stream.
export async function readJson(req: Req, limit = 256 * 1024): Promise<unknown> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') return JSON.parse(req.body)
    if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString())
    return req.body
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error('body_too_large')
    chunks.push(chunk as Buffer)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
}
