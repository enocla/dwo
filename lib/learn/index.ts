import { hkdfSync } from 'node:crypto'
import { type Crowdmark, createCrowdmark } from '../crowdmark/client.ts'
import { CrowdmarkSession } from '../crowdmark/session.ts'
import { type Documents, documentsFromEnv } from '../documents.ts'
import { type Model, modelFromEnv } from '../grading/model.ts'
import { createOutline, type Outline } from '../outline/client.ts'
import { OutlineSession } from '../outline/session.ts'
import { type Store, storeFromEnv } from '../store.ts'
import { createLearn, type Learn } from './client.ts'
import { outlineRefresherFromEnv, refresherFromEnv } from './refresh.ts'
import { LearnSession } from './session.ts'

// The stored cookies are encrypted with DWO_SESSION_KEY when set. Otherwise a separate key
// is derived from the existing DWO_API_KEY, so no new secret is needed. Rotating the API
// key only makes the stored sessions unreadable, and the next request signs in again.
export function secretFromEnv(env: NodeJS.ProcessEnv) {
  if (env.DWO_SESSION_KEY) return env.DWO_SESSION_KEY
  if (!env.DWO_API_KEY || env.DWO_API_KEY.length < 32) return undefined
  return Buffer.from(hkdfSync('sha256', env.DWO_API_KEY, '', 'dwo-learn-session-v1', 32)).toString(
    'base64',
  )
}

export interface Services {
  session: LearnSession
  learn: Learn
  crowdmark: Crowdmark
  crowdmarkSession: CrowdmarkSession
  outline: Outline
  outlineSession: OutlineSession
  // Fetched outlines, parsed grading schemes and grade overrides (lib/documents.ts).
  documents: Documents | null
  // Short-lived flags shared across instances, such as a model's cooldown.
  store: Store | null
  model: Model
}

let shared: Services | undefined
export function services(env: NodeJS.ProcessEnv = process.env): Services {
  if (!shared) {
    const store = storeFromEnv(env)
    const secret = secretFromEnv(env)
    const session = new LearnSession({
      store,
      refresher: refresherFromEnv(env),
      secret,
      budgetMs: Number(env.DWO_REFRESH_BUDGET_MS) || 100000,
    })
    const learn = createLearn({ session })
    // Crowdmark signs in through LEARN, so it needs no browser or credentials of its own.
    const crowdmarkSession = new CrowdmarkSession({ store, secret, learn })
    // Course outlines sign in through the hosted browser's Duo SSO session (worker/outline.ts).
    const outlineSession = new OutlineSession({
      store,
      secret,
      refresher: outlineRefresherFromEnv(env),
      budgetMs: Number(env.DWO_REFRESH_BUDGET_MS) || 100000,
    })
    shared = {
      session,
      learn,
      crowdmarkSession,
      crowdmark: createCrowdmark({ session: crowdmarkSession }),
      outlineSession,
      outline: createOutline({ session: outlineSession }),
      documents: documentsFromEnv(env),
      store,
      model: modelFromEnv(env),
    }
  }
  return shared
}
