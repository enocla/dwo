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
