import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ApiError } from '../errors.ts'
import { open, seal } from '../seal.ts'
import type { Store } from '../store.ts'

export const keys = {
  session: 'dwo:learn:session',
  lock: 'dwo:learn:lock',
  blocked: 'dwo:learn:blocked',
}
export const cookieNames = ['d2lSessionVal', 'd2lSecureSessionVal']
const aad = 'dwo-learn-session-v1'
const lockMs = 150000
const blockedMs = 10 * 60 * 1000

export class SessionError extends ApiError {
  constructor(
    code: string,
    {
      status = 503,
      retryAfter,
      message,
    }: { status?: number; retryAfter?: number; message?: string } = {},
  ) {
    super(code, status, message, retryAfter)
  }
}

const messages: Record<string, string> = {
  approval_required: 'LEARN needs a new Duo approval. The owner runs `pnpm approve`.',
  session_refreshing: 'Signing in to LEARN. Retry shortly.',
  store_not_configured: 'Session store is not configured.',
  worker_outdated:
    'The hosted browser is running an older worker. It updates when the VM next starts.',
}
const statuses: Record<string, number> = {
  approval_required: 409,
  session_refreshing: 503,
  store_not_configured: 503,
  worker_outdated: 503,
}
export function sessionError(code: string, retryAfter?: number) {
  return new SessionError(code, {
    status: statuses[code] ?? 502,
    retryAfter,
    message: messages[code],
  })
}

export type Cookie = { name: string; value: string }
export interface SessionRecord {
  cookie: string
  obtainedAt: string
}

export function cookieHeader(cookies: Cookie[] | undefined) {
  const byName = Object.fromEntries((cookies ?? []).map((c) => [c.name, c.value]))
  if (
    !cookieNames.every(
      (name) => typeof byName[name] === 'string' && /^[\w-]{8,200}$/.test(byName[name]),
    )
  ) {
    return null
  }
  return cookieNames.map((name) => `${name}=${byName[name]}`).join('; ')
}

export interface RefreshResult {
  cookies?: Cookie[]
  code?: string
  retryAfter?: number
}
export interface Refresher {
  refresh(options: { deadline: number; allowStart?: boolean }): Promise<RefreshResult>
}

export class LearnSession {
  store: Store | null
  refresher: Refresher
  secret: string | undefined
  now: () => number
  sleep: (ms: number) => Promise<unknown>
  budgetMs: number
  pollMs: number
  inflight: Promise<SessionRecord> | null = null

  constructor({
    store,
    refresher,
    secret,
    now = Date.now,
    sleep = delay,
    budgetMs = 100000,
    pollMs = 2000,
  }: {
    store: Store | null
    refresher: Refresher
    secret: string | undefined
    now?: () => number
    sleep?: (ms: number) => Promise<unknown>
    budgetMs?: number
    pollMs?: number
  }) {
    this.store = store
    this.refresher = refresher
    this.secret = secret
    this.now = now
    this.sleep = sleep
    this.budgetMs = budgetMs
    this.pollMs = pollMs
  }

  #store() {
    if (!this.store) throw sessionError('store_not_configured')
    return this.store
  }

  async get() {
    const sealed = await this.#store().get(keys.session)
    return sealed ? open<SessionRecord>(sealed, this.secret, aad) : null
  }

  async save(cookies: Cookie[] | undefined) {
    const cookie = cookieHeader(cookies)
    if (!cookie) throw sessionError('refresh_failed')
    const record: SessionRecord = { cookie, obtainedAt: new Date(this.now()).toISOString() }
    await this.#store().set(keys.session, seal(record, this.secret, aad))
    await this.#store().del(keys.blocked)
    return record
  }

  async clear(stale?: SessionRecord) {
    const current = await this.get()
    if (current && (!stale || current.cookie === stale.cookie))
      await this.#store().del(keys.session)
  }

  // Replace a session that LEARN rejected. Concurrent callers in this instance share
  // one refresh. Other instances wait on the store lock and then reuse the new cookie.
  refresh({ stale = null, force = false }: { stale?: SessionRecord | null; force?: boolean } = {}) {
    this.inflight ??= this.#refresh(stale, force).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  async #refresh(stale: SessionRecord | null, force: boolean): Promise<SessionRecord> {
    const store = this.#store()
    const deadline = this.now() + this.budgetMs
    const fresh = async () => {
      const current = await this.get()
      return current && current.cookie !== stale?.cookie ? current : null
    }
    if (!force) {
      const current = await fresh()
      if (current) return current
    }
    const token = randomUUID()
    if (!(await store.setNX(keys.lock, token, lockMs))) {
      while (this.now() < deadline) {
        await this.sleep(this.pollMs)
        const current = await fresh()
        if (current) return current
        if (!(await store.get(keys.lock))) break
      }
      const blocked = await store.get(keys.blocked)
      throw sessionError(blocked || 'session_refreshing', blocked ? undefined : 10)
    }
    try {
      // After a Duo prompt, only check whether the owner has approved. Never start a VM.
      const blocked = !force && (await store.get(keys.blocked))
      const result = await this.refresher.refresh({ deadline, allowStart: !blocked })
      if (result.cookies) return await this.save(result.cookies)
      if (result.code === 'approval_required') {
        await store.set(keys.blocked, 'approval_required', blockedMs)
      }
      throw sessionError(result.code || 'refresh_failed', result.retryAfter)
    } finally {
      await store.delIfEquals(keys.lock, token).catch(() => {})
    }
  }

  async status() {
    const store = this.#store()
    const [current, lock, blocked] = await Promise.all([
      this.get(),
      store.get(keys.lock),
      store.get(keys.blocked),
    ])
    return {
      stored: !!current,
      obtainedAt: current?.obtainedAt ?? null,
      refreshing: !!lock,
      blocked: blocked || null,
    }
  }
}
