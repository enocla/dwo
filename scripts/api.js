import './env.js'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'

// Local development server for /api/v1. It signs in with the local .dwo/profile when needed.
if (existsSync('agent.env.local')) process.loadEnvFile('agent.env.local')
const { default: handler } = await import('../api/v1.js')
const port = Number(process.env.PORT) || 8787

createServer((req, res) => {
  // The Vercel response helpers that lib/auth.js uses.
  res.status = code => { res.statusCode = code; return res }
  res.json = data => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(data))
  }
  if (!req.url.startsWith('/api/v1/')) return res.status(404).json({ error: { code: 'not_found' } })
  handler(req, res)
}).listen(port, '127.0.0.1', () => console.log(`LEARN API listening on http://127.0.0.1:${port}/api/v1`))
