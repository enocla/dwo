import { existsSync } from 'node:fs'

if (existsSync('agent.env.local')) process.loadEnvFile('agent.env.local')
const { DWO_URL, DWO_API_KEY } = process.env

export async function request(method, body, endpoint = 'session') {
  const url = new URL('/api/' + endpoint, DWO_URL)
  if (url.protocol !== 'https:' || !DWO_API_KEY) throw new Error()
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(125000),
    headers: { 'X-API-Key': DWO_API_KEY, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  })
  const data = await response.json()
  if (!response.ok) process.exitCode = 1
  return data
}

