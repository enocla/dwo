import { randomUUID } from 'node:crypto'
import { ApiError } from '../errors.ts'
import type { Cookie, Refresher } from '../learn/session.ts'
import { open, seal } from '../seal.ts'
import type { Store } from '../store.ts'

export const origin = 'https://outline.uwaterloo.ca'
export const keys = {
  session: 'dwo:outline:session',
  lock: 'dwo:outline:lock',
  blocked: 'dwo:outline:blocked',
}
const aad = 'dwo-outline-session-v1'
const lockMs = 150000
// On 2026-12-16 Duo SSO answered outline's application with its email-first sign-in page, so
// the LEARN session does not carry over. Outlines are pasted instead, and the VM isn't started
// to try again for a week. DELETE /outline/session clears this to retry at once.
const blockedMs = 7 * 86400 * 1000

export class OutlineError extends ApiError {}

export interface OutlineRecord {
  cookie: string
  obtainedAt: string
}

const messages: Record<string, [number, string]> = {
  outline_sign_in_required: [
    409,
    "outline.uwaterloo.ca needs its own sign-in, which DWO doesn't do because it could send a Duo prompt. Open the outline, copy it and paste it here.",
  ],
  approval_required: [409, 'LEARN needs a new Duo approval. The owner runs `pnpm approve`.'],
  session_refreshing: [503, 'Signing in to course outlines. Retry shortly.'],
  worker_outdated: [
    503,
    'The hosted browser is running an older worker. It updates when the VM next starts.',
  ],
}
export const outlineError = (code: string, retryAfter?: number) => {
  const [status, message] = messages[code] ?? [502, 'Could not sign in to course outlines.']
  return new OutlineError(code, status, message, retryAfter)
}

export function cookieHeader(cookies: Cookie[] | undefined) {
  const valid = (cookies ?? []).filter(
    (c) => /^[\w-]{1,64}$/.test(c.name) && /^[\w%.:~+/=-]{1,4096}$/.test(c.value),
  )
  return valid.length ? valid.map((c) => `${c.name}=${c.value}`).join('; ') : null
}

// outline.uwaterloo.ca's session, signed in by the hosted browser from its Duo SSO session
// (worker/outline.ts) and then used over plain HTTP like the LEARN cookies.
export class OutlineSession {
  store: Store | null
  secret: string | undefined
  refresher: Refresher
  now: () => number
  budgetMs: number
  inflight: Promise<OutlineRecord> | null = null

  constructor({
    store,
    secret,
    refresher,
    now = Date.now,
    budgetMs = 100000,
  }: {
    store: Store | null
    secret: string | undefined
    refresher: Refresher
    now?: () => number
    budgetMs?: number
  }) {
    this.store = store
    this.secret = secret
    this.refresher = refresher
    this.now = now
    this.budgetMs = budgetMs
  }

  #store() {
    if (!this.store)
      throw new ApiError('store_not_configured', 503, 'Session store is not configured.')
    return this.store
  }

  async get() {
    const sealed = await this.#store().get(keys.session)
    return sealed ? open<OutlineRecord>(sealed, this.secret, aad) : null
  }

  // Forget the session and any block, so the next request signs in again.
  async clear() {
    await Promise.all([this.#store().del(keys.session), this.#store().del(keys.blocked)])
  }

  async status() {
    const [current, blocked] = await Promise.all([this.get(), this.#store().get(keys.blocked)])
    return { stored: !!current, obtainedAt: current?.obtainedAt ?? null, blocked }
  }

  refresh({ stale = null, force = false }: { stale?: OutlineRecord | null; force?: boolean } = {}) {
    this.inflight ??= this.#refresh(stale, force).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  async #refresh(stale: OutlineRecord | null, force: boolean): Promise<OutlineRecord> {
    const store = this.#store()
    const current = await this.get()
    if (current && current.cookie !== stale?.cookie && !force) return current
    const blocked = !force && (await store.get(keys.blocked))
    if (blocked) throw outlineError(blocked)
    const token = randomUUID()
    if (!(await store.setNX(keys.lock, token, lockMs))) throw outlineError('session_refreshing', 15)
    try {
      const result = await this.refresher.refresh({ deadline: this.now() + this.budgetMs })
      const cookie = cookieHeader(result.cookies)
      if (cookie) {
        const record = { cookie, obtainedAt: new Date(this.now()).toISOString() }
        await store.set(keys.session, seal(record, this.secret, aad))
        await store.del(keys.blocked)
        return record
      }
      const code = result.code || 'outline_sign_in_required'
      if (code === 'outline_sign_in_required') await store.set(keys.blocked, code, blockedMs)
      throw outlineError(code, result.retryAfter)
    } finally {
      await store.delIfEquals(keys.lock, token).catch(() => {})
    }
  }
}
