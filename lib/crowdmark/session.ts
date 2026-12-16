import { ApiError } from '../errors.ts'
import { origin as learnOrigin } from '../learn/client.ts'
import { open, seal } from '../seal.ts'
import type { Store } from '../store.ts'

export const origin = 'https://app.crowdmark.com'
export const keys = { session: 'dwo:crowdmark:session' }
const aad = 'dwo-crowdmark-session-v1'
const cookieNames = ['cm_session_id', 'cm_uuid']

export class CrowdmarkError extends ApiError {}

export interface CrowdmarkRecord {
  cookie: string
  obtainedAt: string
}

// The part of the LEARN client the sign-in needs: one request with the stored LEARN cookies,
// which signs in to LEARN again when they have expired.
export interface LearnRequester {
  request(path: string): Promise<Response>
}

// Only Crowdmark's two session cookies are kept, with plain values.
class Jar {
  cookies = new Map<string, string>()

  absorb(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair.indexOf('=')
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1).trim()
      if (cookieNames.includes(name) && /^[\w%.~+/=-]{1,4096}$/.test(value))
        this.cookies.set(name, value)
    }
  }

  get header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

const changed = (step: string) =>
  new CrowdmarkError(
    'crowdmark_sign_in_failed',
    502,
    `Crowdmark's sign-in with LEARN changed (${step}).`,
  )

// Crowdmark accounts at Waterloo sign in with LEARN through Brightspace's app-token redirect:
// Crowdmark /auth/<token> → LEARN /d2l/auth/api/token → Crowdmark /connect. LEARN answers the
// middle step from its session cookie alone, so no browser, password or Duo prompt is needed.
export class CrowdmarkSession {
  store: Store | null
  secret: string | undefined
  learn: LearnRequester
  fetch: typeof globalThis.fetch
  now: () => number
  inflight: Promise<CrowdmarkRecord> | null = null

  constructor({
    store,
    secret,
    learn,
    fetch = globalThis.fetch,
    now = Date.now,
  }: {
    store: Store | null
    secret: string | undefined
    learn: LearnRequester
    fetch?: typeof globalThis.fetch
    now?: () => number
  }) {
    this.store = store
    this.secret = secret
    this.learn = learn
    this.fetch = fetch
    this.now = now
  }

  #store() {
    if (!this.store)
      throw new ApiError('store_not_configured', 503, 'Session store is not configured.')
    return this.store
  }

  async get() {
    const sealed = await this.#store().get(keys.session)
    return sealed ? open<CrowdmarkRecord>(sealed, this.secret, aad) : null
  }

  async clear() {
    await this.#store().del(keys.session)
  }

  // Concurrent callers in this instance share one sign-in. Signing in takes about a second, so
  // other instances simply sign in too; the last cookie stored wins and all of them stay valid.
  refresh({ stale = null }: { stale?: CrowdmarkRecord | null } = {}) {
    this.inflight ??= this.#refresh(stale).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  async #refresh(stale: CrowdmarkRecord | null) {
    const current = await this.get()
    if (current && stale && current.cookie !== stale.cookie) return current
    const record = await this.signIn()
    await this.#store().set(keys.session, seal(record, this.secret, aad))
    return record
  }

  async #step(url: string, jar: Jar) {
    const response = await this.fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: jar.header ? { cookie: jar.header } : {},
    })
    jar.absorb(response)
    return response
  }

  async signIn(): Promise<CrowdmarkRecord> {
    const jar = new Jar()
    const page = await this.#step(`${origin}/sign-in/waterloo`, jar)
    if (!page.ok) {
      await page.body?.cancel().catch(() => {})
      throw new CrowdmarkError(
        'crowdmark_unavailable',
        502,
        `Crowdmark responded with ${page.status}.`,
      )
    }
    const href = (await page.text()).match(/href="(\/auth\/[\w=%+-]{8,400})"/)?.[1]
    if (!href) throw changed('no LEARN sign-in link')

    const auth = await this.#step(origin + href, jar)
    await auth.body?.cancel().catch(() => {})
    const grant = new URL(auth.headers.get('location') ?? '/', origin)
    if (grant.origin !== learnOrigin || grant.pathname !== '/d2l/auth/api/token')
      throw changed('token request')

    const granted = await this.learn.request(grant.pathname + grant.search)
    await granted.body?.cancel().catch(() => {})
    if (granted.status === 200) {
      throw new CrowdmarkError(
        'crowdmark_consent_required',
        409,
        'LEARN is asking to allow Crowdmark. Sign in to Crowdmark with LEARN once in a browser.',
      )
    }
    const connect = new URL(granted.headers.get('location') ?? '/', learnOrigin)
    if (
      granted.status < 300 ||
      granted.status >= 400 ||
      connect.origin !== origin ||
      connect.pathname !== '/connect'
    ) {
      throw changed('token grant')
    }

    const done = await this.#step(connect.href, jar)
    await done.body?.cancel().catch(() => {})
    if (!jar.cookies.has('cm_session_id')) throw changed('no session cookie')

    const check = await this.fetch(`${origin}/api/v2/session`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { cookie: jar.header, accept: 'application/vnd.api+json' },
    })
    const data = await check.json().catch(() => null)
    if (data?.data?.attributes?.['is-authenticated'] !== true) {
      throw new CrowdmarkError(
        'crowdmark_sign_in_failed',
        502,
        'Crowdmark did not accept the LEARN sign-in.',
      )
    }
    return { cookie: jar.header, obtainedAt: new Date(this.now()).toISOString() }
  }
}
