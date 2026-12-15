import { setTimeout as delay } from 'node:timers/promises'
import { cookieNames } from './session.js'

const retryable = ['sign_in_required', 'sign_in_failed', 'launch_failed']

// Production: the hosted browser signs in and hands over the LEARN cookies. This keeps the
// existing reconnect policy: credentials are submitted automatically only when the worker
// reports canReconnect, which it grants once after each successful sign-in.
export function sandboxRefresher({ env = process.env, sleep = delay, sandbox } = {}) {
  return {
    async refresh({ deadline, allowStart = true }) {
      const { existing, running, start, query } = sandbox ?? await import('../sandbox.js')
      let box = await existing()
      const started = !running(box)
      if (started) {
        if (!allowStart) return { code: 'approval_required' }
        box = await start(box)
      }
      let state = await query(box)
      if (state.status === 'starting') {
        // A resumed VM can be alive before its browser worker has restarted.
        await start(box)
        state = await query(box)
      }
      let submitted = false
      while (Date.now() < deadline) {
        if (state.approved) {
          const result = await query(box, {}, 'cookies')
          if (result.cookies?.length === cookieNames.length) {
            // A VM this refresh started is only needed for sign-in. Stopping it saves the
            // profile snapshot and stops compute. The cookie stays valid on LEARN.
            if (started) await box.stop({ signal: AbortSignal.timeout(25000) }).catch(() => {})
            return { cookies: result.cookies }
          }
          // A VM started before this deploy runs the previous worker until it stops.
          if (result.error === 'unknown_request') return { code: 'worker_outdated', retryAfter: 120 }
        } else if (state.status === 'duo_approval_required') {
          return { code: 'approval_required' }
        } else if (retryable.includes(state.status)) {
          if (state.retryAfter || !state.canReconnect || submitted) return { code: 'approval_required' }
          if (!env.EMAIL || !env.PASSWORD) return { code: 'login_not_configured' }
          submitted = true
          state = await query(box, { EMAIL: env.EMAIL, PASSWORD: env.PASSWORD }, 'login')
          continue
        }
        await sleep(2000)
        state = await query(box)
      }
      return { code: 'session_refreshing', retryAfter: 15 }
    }
  }
}

// Local development: sign in with the dedicated local profile used by `npm run browser`.
export function localRefresher({ env = process.env, profile = '.dwo/profile' } = {}) {
  return {
    async refresh({ deadline }) {
      // A variable specifier keeps the local-only browser out of the Vercel function bundle.
      const playwright = 'playwright-core'
      const { chromium } = await import(playwright)
      const { browserEnv, signIn } = await import('../browser.js')
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: env.CHROME_PATH || undefined, headless: true, env: browserEnv()
      })
      try {
        const page = context.pages()[0] ?? await context.newPage()
        const result = await signIn(page, { EMAIL: env.EMAIL, PASSWORD: env.PASSWORD },
          Math.max(10000, deadline - Date.now() - 5000), true)
        if (result) return { code: result === 'duo_approval_required' ? 'approval_required' : result }
        const cookies = await context.cookies('https://learn.uwaterloo.ca')
        return { cookies: cookies.filter(c => cookieNames.includes(c.name)).map(({ name, value }) => ({ name, value })) }
      } finally {
        await context.close()
      }
    }
  }
}

export function refresherFromEnv(env = process.env) {
  const kind = env.DWO_REFRESHER || (env.VERCEL ? 'sandbox' : 'local')
  return kind === 'sandbox' ? sandboxRefresher({ env }) : localRefresher({ env })
}
