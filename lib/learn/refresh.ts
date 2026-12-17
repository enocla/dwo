import { setTimeout as delay } from 'node:timers/promises'
import type * as SandboxModule from '../sandbox.ts'
import { cookieNames, type RefreshResult, type Refresher } from './session.ts'

const retryable = ['sign_in_required', 'sign_in_failed', 'launch_failed']

type Sandbox = Pick<typeof SandboxModule, 'existing' | 'running' | 'start' | 'query'>

// What the worker hands over once its browser is signed in to LEARN: a cookie list, or an
// error code that ends the refresh.
export type Collect = (
  query: Sandbox['query'],
  box: NonNullable<Awaited<ReturnType<Sandbox['existing']>>>,
) => Promise<RefreshResult | null>

const learnCookies: Collect = async (query, box) => {
  const result = await query(box, {}, 'cookies')
  if (result.cookies?.length === cookieNames.length) return { cookies: result.cookies }
  // A VM started before this deploy runs the previous worker until it stops.
  if (result.error === 'unknown_request') return { code: 'worker_outdated', retryAfter: 120 }
  return null
}

// Production: the hosted browser signs in and hands over the LEARN cookies (or, with another
// `collect`, cookies for a site it signs in to from LEARN's session). This keeps the existing
// reconnect policy: credentials are submitted automatically only when the worker reports
// canReconnect, which it grants once after each successful sign-in.
export function sandboxRefresher({
  env = process.env,
  sleep = delay,
  sandbox,
  collect = learnCookies,
  waitForDuo = false,
}: {
  env?: NodeJS.ProcessEnv
  sleep?: (ms: number) => Promise<unknown>
  sandbox?: Sandbox
  collect?: Collect
  // A remembered device passes Duo's page on its own within seconds. With this set, a Duo page
  // is only reported as needing approval if it is still there at the deadline.
  waitForDuo?: boolean
} = {}): Refresher {
  return {
    async refresh({ deadline, allowStart = true }) {
      const { existing, running, start, query } = sandbox ?? (await import('../sandbox.ts'))
      let box = await existing()
      const started = !running(box)
      if (started) {
        if (!allowStart) return { code: 'approval_required' }
        box = await start(box)
      }
      if (!box) return { code: 'refresh_failed' }
      let state = await query(box)
      if (state.status === 'starting') {
        // A resumed VM can be alive before its browser worker has restarted.
        await start(box)
        state = await query(box)
      }
      let submitted = false
      let sawDuo = false
      while (Date.now() < deadline) {
        if (state.approved) {
          const result = await collect(query, box)
          if (result) {
            // A VM this refresh started is only needed for sign-in. Stopping it saves the
            // profile snapshot and stops compute. The cookie stays valid on LEARN.
            if (started) await box.stop({ signal: AbortSignal.timeout(25000) }).catch(() => {})
            return result
          }
        } else if (state.status === 'duo_approval_required') {
          if (!waitForDuo) return { code: 'approval_required' }
          sawDuo = true
        } else if (retryable.includes(state.status)) {
          if (state.retryAfter || !state.canReconnect || submitted)
            return { code: 'approval_required' }
          if (!env.EMAIL || !env.PASSWORD) return { code: 'login_not_configured' }
          submitted = true
          state = await query(box, { EMAIL: env.EMAIL, PASSWORD: env.PASSWORD }, 'login')
          continue
        }
        await sleep(2000)
        state = await query(box)
      }
      return sawDuo && state.status === 'duo_approval_required'
        ? { code: 'approval_required' }
        : { code: 'session_refreshing', retryAfter: 15 }
    },
  }
}

// Local development: sign in with the dedicated local profile used by `pnpm browser`.
export function localRefresher({
  env = process.env,
  profile = '.dwo/profile',
}: {
  env?: NodeJS.ProcessEnv
  profile?: string
} = {}): Refresher {
  return {
    async refresh({ deadline }) {
      // A variable specifier keeps the local-only browser out of the Vercel function bundle.
      const playwright = 'playwright-core'
      const { chromium } = (await import(playwright)) as typeof import('playwright-core')
      const { browserEnv, signIn } = await import('../../worker/browser.ts')
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: env.CHROME_PATH || undefined,
        headless: true,
        env: browserEnv(),
      })
      try {
        const page = context.pages()[0] ?? (await context.newPage())
        const result = await signIn(
          page,
          { EMAIL: env.EMAIL, PASSWORD: env.PASSWORD },
          Math.max(10000, deadline - Date.now() - 5000),
          true,
        )
        if (result)
          return { code: result === 'duo_approval_required' ? 'approval_required' : result }
        const cookies = await context.cookies('https://learn.uwaterloo.ca')
        return {
          cookies: cookies
            .filter((c) => cookieNames.includes(c.name))
            .map(({ name, value }) => ({ name, value })),
        }
      } finally {
        await context.close()
      }
    },
  }
}

export function refresherFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const kind = env.DWO_REFRESHER || (env.VERCEL ? 'sandbox' : 'local')
  return kind === 'sandbox' ? sandboxRefresher({ env }) : localRefresher({ env })
}

// Course outline cookies, from a guarded Duo SSO sign-in in the hosted browser.
const outlineCookies: Collect = async (query, box) => {
  const result = await query(box, {}, 'outline')
  if (result.cookies?.length) return { cookies: result.cookies }
  if (result.error === 'unknown_request') return { code: 'worker_outdated', retryAfter: 120 }
  if (result.error === 'outline_sign_in_required') {
    // Hosts and paths only, to see where Duo SSO stopped.
    console.info('outline sign-in stopped:', result.steps?.join(' → '))
    return { code: 'outline_sign_in_required' }
  }
  return null
}

function localOutlineRefresher({
  env = process.env,
  profile = '.dwo/profile',
}: {
  env?: NodeJS.ProcessEnv
  profile?: string
} = {}): Refresher {
  return {
    async refresh({ deadline }) {
      const playwright = 'playwright-core'
      const { chromium } = (await import(playwright)) as typeof import('playwright-core')
      const { browserEnv, signIn } = await import('../../worker/browser.ts')
      const outline = await import('../../worker/outline.ts')
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: env.CHROME_PATH || undefined,
        headless: true,
        env: browserEnv(),
      })
      try {
        const page = context.pages()[0] ?? (await context.newPage())
        const result = await signIn(
          page,
          { EMAIL: env.EMAIL, PASSWORD: env.PASSWORD },
          Math.max(10000, deadline - Date.now() - 5000),
          true,
        )
        if (result)
          return { code: result === 'duo_approval_required' ? 'approval_required' : result }
        const walk = await outline.outlineSignIn(context)
        if (walk.status !== 'ready') {
          console.info('outline sign-in stopped:', walk.steps.join(' → '))
          return { code: walk.status }
        }
        return { cookies: await outline.outlineCookies(context) }
      } finally {
        await context.close()
      }
    },
  }
}

export function outlineRefresherFromEnv(env: NodeJS.ProcessEnv = process.env): Refresher {
  const kind = env.DWO_REFRESHER || (env.VERCEL ? 'sandbox' : 'local')
  return kind === 'sandbox'
    ? sandboxRefresher({ env, collect: outlineCookies, waitForDuo: true })
    : localOutlineRefresher({ env })
}
