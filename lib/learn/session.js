import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const keys = { session: 'dwo:learn:session', lock: 'dwo:learn:lock', blocked: 'dwo:learn:blocked' }
export const cookieNames = ['d2lSessionVal', 'd2lSecureSessionVal']
const aad = Buffer.from('dwo-learn-session-v1')
const lockMs = 150000
const blockedMs = 10 * 60 * 1000

export class SessionError extends Error {
  constructor(code, { status = 503, retryAfter, message } = {}) {
    super(message || code)
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

const messages = {
  approval_required: 'LEARN needs a new Duo approval. The owner runs `npm run approve`.',
  session_refreshing: 'Signing in to LEARN. Retry shortly.',
  store_not_configured: 'Session store is not configured.',
  worker_outdated: 'The hosted browser is running an older worker. It updates when the VM next starts.'
}
const statuses = { approval_required: 409, session_refreshing: 503, store_not_configured: 503, worker_outdated: 503 }
export function sessionError(code, retryAfter) {
  return new SessionError(code, { status: statuses[code] ?? 502, retryAfter, message: messages[code] })
}

function cipherKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw sessionError('store_not_configured')
  return createHash('sha256').update(secret).digest()
}

export function seal(record, secret) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', cipherKey(secret), iv)
  cipher.setAAD(aad)
  const data = Buffer.concat([cipher.update(JSON.stringify(record)), cipher.final()])
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') })
}

export function open(sealed, secret) {
  try {
    const { v, iv, tag, data } = JSON.parse(sealed)
    if (v !== 1) return null
    const decipher = createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(iv, 'base64'))
    decipher.setAAD(aad)
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString())
  } catch {
    return null
  }
}

export function cookieHeader(cookies) {
  const byName = Object.fromEntries((cookies ?? []).map(c => [c.name, c.value]))
  if (!cookieNames.every(name => typeof byName[name] === 'string' && /^[\w-]{8,200}$/.test(byName[name]))) return null
  return cookieNames.map(name => `${name}=${byName[name]}`).join('; ')
}

export class LearnSession {
  constructor({ store, refresher, secret, now = Date.now, sleep = delay, budgetMs = 100000, pollMs = 2000 }) {
    Object.assign(this, { store, refresher, secret, now, sleep, budgetMs, pollMs })
    this.inflight = null
  }

  async get() {
    if (!this.store) throw sessionError('store_not_configured')
    const sealed = await this.store.get(keys.session)
    return sealed ? open(sealed, this.secret) : null
  }

  async save(cookies) {
    const cookie = cookieHeader(cookies)
    if (!cookie) throw sessionError('refresh_failed')
    const record = { cookie, obtainedAt: new Date(this.now()).toISOString() }
    await this.store.set(keys.session, seal(record, this.secret))
    await this.store.del(keys.blocked)
    return record
  }

  async clear(stale) {
    const current = await this.get()
    if (current && (!stale || current.cookie === stale.cookie)) await this.store.del(keys.session)
  }

  // Replace a session that LEARN rejected. Concurrent callers in this instance share
  // one refresh. Other instances wait on the store lock and then reuse the new cookie.
  refresh({ stale = null, force = false } = {}) {
    this.inflight ??= this.#refresh(stale, force).finally(() => { this.inflight = null })
    return this.inflight
  }

  async #refresh(stale, force) {
    if (!this.store) throw sessionError('store_not_configured')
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
    if (!await this.store.setNX(keys.lock, token, lockMs)) {
      while (this.now() < deadline) {
        await this.sleep(this.pollMs)
        const current = await fresh()
        if (current) return current
        if (!await this.store.get(keys.lock)) break
      }
      const blocked = await this.store.get(keys.blocked)
      throw sessionError(blocked || 'session_refreshing', blocked ? undefined : 10)
    }
    try {
      // After a Duo prompt, only check whether the owner has approved. Never start a VM.
      const blocked = !force && await this.store.get(keys.blocked)
      const result = await this.refresher.refresh({ deadline, allowStart: !blocked })
      if (result.cookies) return await this.save(result.cookies)
      if (result.code === 'approval_required') {
        await this.store.set(keys.blocked, 'approval_required', blockedMs)
      }
      throw sessionError(result.code || 'refresh_failed', result.retryAfter)
    } finally {
      await this.store.delIfEquals(keys.lock, token).catch(() => {})
    }
  }

  async status() {
    const [current, lock, blocked] = await Promise.all([
      this.get(), this.store.get(keys.lock), this.store.get(keys.blocked)
    ])
    return { stored: !!current, obtainedAt: current?.obtainedAt ?? null, refreshing: !!lock, blocked: blocked || null }
  }
}
