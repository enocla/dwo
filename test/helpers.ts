import type { Req, Res } from '../lib/http.ts'

// A minimal stand-in for Node's ServerResponse that records what a handler sent.
export interface FakeResponse {
  statusCode: number
  headers: Record<string, string | number | string[]>
  headersSent: boolean
  body: unknown
  destroyed?: boolean
}

export function response() {
  const res = {
    statusCode: 200,
    headers: {} as FakeResponse['headers'],
    headersSent: false,
    body: undefined as unknown,
    destroyed: false,
    setHeader(name: string, value: string | number | string[]) {
      this.headers[name.toLowerCase()] = value
      return this
    },
    end(data?: string) {
      this.headersSent = true
      if (data) this.body = JSON.parse(data)
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
  }
  return res as typeof res & Res
}

export const request = (fields: {
  method?: string
  url?: string
  headers?: Record<string, string>
  body?: unknown
}) => ({ method: 'GET', url: '/', headers: {}, ...fields }) as unknown as Req

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON bodies.
export const json = (res: { body: unknown }) => res.body as any
