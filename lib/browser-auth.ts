import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { authorize } from './auth.ts'
import { header, type Req, type Res, sendJson } from './http.ts'
import { workspaceRead } from './route-table.ts'

const name = '__Host-dwo'
const lifetime = 400 * 86400
const signature = (value: string) =>
  createHmac('sha256', process.env.DWO_API_KEY ?? '')
    .update(`dwo-workspace-v1:${value}`)
    .digest('hex')

function setCookie(res: Res, remember: boolean) {
  const value = `${Math.floor(Date.now() / 1000) + lifetime}.${randomBytes(16).toString('hex')}`
  const token = remember ? `${value}.${signature(value)}` : ''
  res.setHeader(
    'Set-Cookie',
    `${name}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${remember ? lifetime : 0}`,
  )
}

function remembered(req: Req) {
  if (!((process.env.DWO_API_KEY?.length ?? 0) >= 32)) return false
  const cookie = req.headers.cookie?.split(/;\s*/).find((item) => item.startsWith(`${name}=`))
  const token = cookie?.slice(name.length + 1)
  if (!token || !/^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token)) return false
  const [expiry, nonce, mac] = token.split('.')
  return (
    Number(expiry) > Date.now() / 1000 &&
    timingSafeEqual(Buffer.from(mac), Buffer.from(signature(`${expiry}.${nonce}`)))
  )
}

const fromWorkspace = (req: Req) => header(req, 'x-dwo-client') === 'workspace'

// Browser cookies grant only workspace reads. Agent endpoints still require the API key.
export function handleBrowserSession(req: Req, res: Res, path: string) {
  if (!fromWorkspace(req)) return false
  res.setHeader('Cache-Control', 'private, no-store')
  if (path !== '/browser') return false
  if (req.method === 'POST') {
    if (!authorize(req, res, ['POST'])) return true
  } else if (req.method !== 'DELETE' && !(req.method === 'GET' && remembered(req))) {
    sendJson(res, 401, { error: 'unauthorized' })
    return true
  }
  setCookie(res, req.method !== 'DELETE')
  res.statusCode = 204
  res.end()
  return true
}

export function browserRead(req: Req, path: string, query: URLSearchParams) {
  return fromWorkspace(req) && workspaceRead(req.method ?? '', path, query) && remembered(req)
}
