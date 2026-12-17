import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import binary from '@sparticuz/chromium'
import { type BrowserContext, chromium, type Page } from 'playwright-core'
import { Bridge } from './bridge.ts'
import { browserEnv, type Credentials, openCrowdmark, signIn } from './browser.ts'
import { isApproved, ownerView, pendingMethod } from './interaction.ts'
import { type OutlineLogin, outlineCookies, outlineLogin, outlineSignIn } from './outline.ts'
import { readPage } from './read.ts'
import { homes } from './targets.ts'

// This file runs inside the sandbox VM with Node 24, which strips the types itself.
let status = 'sign_in_required'
let context: BrowserContext | undefined
let loginPage: Page | undefined
let inProgress = false
let nextAttempt = 0
const bridge = process.env.DWO_ENABLE_BRIDGE === '1' ? new Bridge() : null
const started = Date.now()
const socket = '/tmp/dwo.sock'
// This file permits one password submission on resume. It is never a login proof.
const reconnect = 'profile/.dwo-reconnect'

async function launch(credentials: Credentials) {
  if (credentials.EMAIL) await rm(reconnect, { force: true })
  if (!context) {
    status = 'launching'
    // Only one worker holds the VM lock. A restored profile has no live browser.
    for (const file of ['SingletonCookie', 'SingletonSocket', 'SingletonLock']) {
      await rm(`profile/${file}`, { force: true })
    }
    const launched = await chromium.launchPersistentContext('profile', {
      executablePath: await binary.executablePath(),
      args: ['--no-sandbox', '--no-zygote', '--disable-gpu', '--disable-dev-shm-usage'],
      env: browserEnv(),
    })
    context = launched
    launched.once('close', () => {
      context = undefined
      loginPage = undefined
      status = 'sign_in_required'
    })
  }
  loginPage = context.pages()[0] ?? (await context.newPage())
  status = 'signing_in'
  const result = await signIn(loginPage, credentials, 145000, true)
  if (result) {
    status = result === 'duo_approval_required' ? 'sign_in_required' : result
    return
  }
  await writeFile(reconnect, 'resume', { mode: 0o600 })
  nextAttempt = 0
  // Duo SSO's session is freshest right after a sign-in, so try course outlines now. The
  // cookie stays in the profile for the API's later /outline requests.
  await outlineSignIn(context).catch(() => {})
  status = 'opening_crowdmark'
  status = await openCrowdmark(context).catch(() => 'crowdmark_sign_in_required')
}

function begin(credentials: Credentials = {}) {
  if (inProgress || status === 'ready' || status === 'crowdmark_sign_in_required') return
  if (Date.now() < nextAttempt) return
  status = 'launching'
  if (credentials.EMAIL) nextAttempt = Date.now() + 150000
  inProgress = true
  launch(credentials)
    .catch(() => {
      status = status === 'launching' ? 'launch_failed' : 'sign_in_failed'
    })
    .finally(() => {
      inProgress = false
    })
}

async function state() {
  const approved =
    ['opening_crowdmark', 'ready', 'crowdmark_sign_in_required'].includes(status) &&
    (await isApproved(loginPage))
  if (!approved && !inProgress && ['ready', 'crowdmark_sign_in_required'].includes(status)) {
    status = 'sign_in_required'
  }
  const method = status === 'signing_in' ? await pendingMethod(loginPage) : null
  const local = !approved && !inProgress && bridge?.connected
  const current = method ? 'duo_approval_required' : status
  return {
    status: local ? 'ready' : current,
    approved,
    source: local ? 'local' : 'vercel',
    interaction: method,
    started,
    homes,
    canReconnect: status === 'sign_in_required' && !inProgress && existsSync(reconnect),
    ...(!inProgress &&
      !approved &&
      Date.now() < nextAttempt && { retryAfter: new Date(nextAttempt).toISOString() }),
  }
}

// The API calls LEARN directly with these two cookies. Only hand them over after the
// browser itself reached the signed-in LEARN home, and never any other site's cookies.
async function sessionCookies() {
  if (!(await state()).approved || !context) return { error: 'sign_in_required' }
  const cookies = await context.cookies('https://learn.uwaterloo.ca')
  return {
    cookies: cookies
      .filter((c) => ['d2lSessionVal', 'd2lSecureSessionVal'].includes(c.name))
      .map(({ name, value }) => ({ name, value })),
  }
}

// Course outline cookies, after a guarded sign-in that never opens a Duo prompt (outline.ts).
async function outlineSession() {
  if (!(await state()).approved || !context) return { error: 'sign_in_required' }
  const result = await outlineSignIn(context)
  if (result.status !== 'ready') return { error: result.status, steps: result.steps }
  return { cookies: await outlineCookies(context), steps: result.steps }
}

// The owner's interactive outline sign-in. It starts only on an explicit request with
// credentials, and only while the LEARN browser is signed in.
let outlineLoginState: OutlineLogin = { status: 'idle', code: null, steps: [] }
async function startOutlineLogin(input: Credentials & { start?: boolean }) {
  const busy = ['signing_in', 'duo_code', 'duo'].includes(outlineLoginState.status)
  if (input.start && !busy) {
    if (!(await state()).approved || !context)
      return { ...outlineLoginState, error: 'sign_in_required' }
    outlineLoginState = { status: 'signing_in', code: null, steps: [] }
    outlineLogin(context, input, (next) => {
      outlineLoginState = { ...next }
    }).catch(() => {
      outlineLoginState = { ...outlineLoginState, status: 'failed', code: null }
    })
  }
  return outlineLoginState
}

async function handle(req: IncomingMessage) {
  if (req.url === '/status') return state()
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const input = JSON.parse(Buffer.concat(chunks).toString())
  if (req.url === '/login') {
    begin(input)
    return state()
  }
  if (req.url === '/bridge' && bridge) return bridge.poll(input)
  if (req.url === '/cookies') return sessionCookies()
  if (req.url === '/outline') return outlineSession()
  if (req.url === '/outline-login') return startOutlineLogin(input)
  if (req.url !== '/page') return { error: 'unknown_request' }
  const current = await state()
  if (current.source === 'local' && bridge) return bridge.read(input)
  if (
    !context ||
    !current.approved ||
    !['ready', 'crowdmark_sign_in_required'].includes(current.status)
  ) {
    return current
  }
  const result = await readPage(context, input)
  if (result.error === 'sign_in_required') status = 'sign_in_required'
  return result
}

// No public sandbox ports. Only the function has access to the agent socket.
await rm(socket, { force: true })
createServer(async (req, res) => {
  try {
    res.end(JSON.stringify(await handle(req)))
  } catch {
    res.end(JSON.stringify({ error: 'page_unavailable' }))
  }
}).listen(socket)

// Separate VM-only viewer with no HTTP route in the deployed agent API.
const ownerSocket = '/tmp/dwo-owner.sock'
await rm(ownerSocket, { force: true })
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    if (req.method === 'GET' && req.url === '/' && status === 'signing_in') {
      const frame = await ownerView(loginPage)
      if (frame) {
        res.writeHead(200, { 'Content-Type': 'image/png' })
        res.end(frame)
        return
      }
    }
  } catch {
    // A navigation can end the interaction while the owner is connecting.
  }
  res.writeHead(204).end()
}).listen(ownerSocket)

if (existsSync('profile') && !existsSync(reconnect)) begin()
