import './env.ts'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { sendJson } from '../lib/http.ts'

// Local development server for /api/v1. It signs in with the local .dwo/profile when needed.
if (existsSync('agent.env.local')) process.loadEnvFile('agent.env.local')
const { default: handler } = await import('../api/v1.ts')
const port = Number(process.env.PORT) || 8787

createServer((req, res) => {
  if (!req.url?.startsWith('/api/v1/')) return sendJson(res, 404, { error: { code: 'not_found' } })
  void handler(req, res)
}).listen(port, '127.0.0.1', () =>
  console.log(`DWO API listening on http://127.0.0.1:${port}/api/v1`),
)
