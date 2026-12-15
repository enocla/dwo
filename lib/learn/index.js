import { hkdfSync } from 'node:crypto'
import { createLearn } from './client.js'
import { LearnSession } from './session.js'
import { storeFromEnv } from './store.js'
import { refresherFromEnv } from './refresh.js'

// The stored cookies are encrypted with DWO_SESSION_KEY when set. Otherwise a separate key
// is derived from the existing DWO_API_KEY, so no new secret is needed. Rotating the API
// key only makes the stored session unreadable, and the next request signs in again.
export function secretFromEnv(env) {
  if (env.DWO_SESSION_KEY) return env.DWO_SESSION_KEY
  if (!env.DWO_API_KEY || env.DWO_API_KEY.length < 32) return undefined
  return Buffer.from(hkdfSync('sha256', env.DWO_API_KEY, '', 'dwo-learn-session-v1', 32)).toString('base64')
}

let shared
export function services(env = process.env) {
  if (!shared) {
    const session = new LearnSession({
      store: storeFromEnv(env), refresher: refresherFromEnv(env), secret: secretFromEnv(env),
      budgetMs: Number(env.DWO_REFRESH_BUDGET_MS) || 100000
    })
    shared = { session, learn: createLearn({ session }) }
  }
  return shared
}
