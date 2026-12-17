import type { BrowserContext, Page } from 'playwright-core'
import { type Credentials, fillAdfs } from './browser.ts'
import { pendingMethod, rememberDevice } from './interaction.ts'

export const outlineOrigin = 'https://outline.uwaterloo.ca'
// Waterloo's Duo SSO tenant, the same one LEARN signs in through.
const ssoOrigin = 'https://sso-4ccc589b.sso.duosecurity.com'

export type OutlineSignIn = { status: 'ready' | 'outline_sign_in_required'; steps: string[] }

// Course outlines sign in with OpenID Connect through Duo SSO under their own Duo application.
// When the profile's Duo SSO session and remembered device cover it, every hop is a redirect.
// This walks those hops as plain HTTP requests that share the profile's cookies, and stops before
// any page that is not outline's own or a Duo SSO OIDC endpoint: a login form, ADFS, or the Duo
// prompt (api-*.duosecurity.com), whose script is what sends a push. No page script ever runs.
export async function outlineSignIn(context: BrowserContext): Promise<OutlineSignIn> {
  const steps: string[] = []
  let url = `${outlineOrigin}/viewer/`
  for (let hop = 0; hop < 10; hop++) {
    const target = new URL(url)
    const allowed =
      target.origin === outlineOrigin ||
      (target.origin === ssoOrigin && target.pathname.startsWith('/oidc/'))
    if (!allowed) {
      // Report where it stopped without the query, which can carry state.
      steps.push(`stop ${target.host}${target.pathname}`)
      return { status: 'outline_sign_in_required', steps }
    }
    const response = await context.request.get(url, {
      maxRedirects: 0,
      failOnStatusCode: false,
      timeout: 15000,
    })
    const status = response.status()
    steps.push(`${status} ${target.host}${target.pathname}`)
    const location = response.headers().location
    if (status >= 300 && status < 400 && location) {
      await response.dispose()
      url = new URL(location, url).href
      continue
    }
    // Outline's own page answering 200 means its session cookie is set.
    if (target.origin === outlineOrigin && status === 200) {
      await response.dispose()
      return { status: 'ready', steps }
    }
    const html = target.origin === ssoOrigin && status === 200 ? await response.text() : ''
    await response.dispose()
    // Duo SSO answers with a "Redirecting..." page whose script reads the next address from
    // data attributes. Follow a GET the same way; the allowlist above still applies to it.
    const next = scriptRedirect(html)
    if (next?.method === 'GET') {
      url = new URL(next.url, url).href
      continue
    }
    if (html) steps.push(describe(html))
    return { status: 'outline_sign_in_required', steps }
  }
  return { status: 'outline_sign_in_required', steps }
}

// Only outline's own cookies leave the VM, never Duo's or LEARN's.
export async function outlineCookies(context: BrowserContext) {
  return (await context.cookies(outlineOrigin))
    .filter((c) => /^[\w-]{1,64}$/.test(c.name) && /^[\w%.:~+/=-]{1,4096}$/.test(c.value))
    .map(({ name, value }) => ({ name, value }))
}

const entity = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|lt|gt|apos);/gi, (_, name: string) => {
    if (name[0] === '#')
      return String.fromCodePoint(
        name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
      )
    return { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'" }[name.toLowerCase()] ?? ''
  })

export function scriptRedirect(html: string) {
  const url = html.match(/\bdata-redirect-url="([^"]*)"/i)?.[1]
  if (!url) return null
  const method = (html.match(/\bdata-redirect-method="([^"]*)"/i)?.[1] ?? 'GET').toUpperCase()
  return { url: entity(url), method }
}

// The shape of a page the walk stopped at, without any values: its title, where its forms
// post, the types and names of their fields, and which origins its scripts load from.
export function describe(html: string) {
  const title = html.match(/<title[^>]*>([^<]{0,80})/i)?.[1]?.trim() ?? ''
  const forms = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map((m) => {
    const action = m[1].match(/action="([^"]*)"/i)?.[1] ?? ''
    const method = m[1].match(/method="([^"]*)"/i)?.[1] ?? 'get'
    let where = action
    try {
      const url = new URL(action.replace(/&amp;/g, '&'), ssoOrigin)
      where = url.host + url.pathname
    } catch {}
    const fields = [...m[2].matchAll(/<input\b([^>]*)>/gi)]
      .map(
        (i) =>
          `${i[1].match(/type="([^"]*)"/i)?.[1] ?? 'text'}:${i[1].match(/name="([^"]*)"/i)?.[1] ?? ''}`,
      )
      .join(',')
    return `${method} ${where} [${fields}]`
  })
  const scripts = [
    ...new Set(
      [...html.matchAll(/<script\b[^>]*src="([^"]*)"/gi)].map((m) => {
        try {
          return new URL(m[1], ssoOrigin).host
        } catch {
          return '?'
        }
      }),
    ),
  ]
  const refresh = /http-equiv="refresh"/i.test(html) ? ' meta-refresh' : ''
  // Where the page could send the browser: every absolute or root-relative URL, host and path
  // only, and the names of data attributes that might carry one.
  const targets = [
    ...new Set(
      [...html.matchAll(/(?:https?:\/\/[\w.-]+)?\/[\w./-]{2,120}/g)].map((m) => {
        try {
          const url = new URL(m[0], ssoOrigin)
          return url.host + url.pathname
        } catch {
          return '?'
        }
      }),
    ),
  ].slice(0, 15)
  const data = [...new Set([...html.matchAll(/\b(data-[\w-]+)=/g)].map((m) => m[1]))]
  const redirect = scriptRedirect(html)
  if (redirect) {
    try {
      const to = new URL(redirect.url, ssoOrigin)
      data.push(`redirect ${redirect.method} ${to.host}${to.pathname}`)
    } catch {}
  }
  const inline = [...html.matchAll(/<script\b(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => m[1].length,
  )
  return `page "${title}" forms: ${forms.join(' | ') || 'none'} scripts: ${scripts.join(',') || 'none'}${refresh} inline: ${inline.join(',') || 'none'} data: ${data.join(',') || 'none'} urls: ${targets.join(' ')} (${html.length} bytes)`
}

// An interactive outline sign-in the owner asked for and approves in Duo Mobile. It opens
// outline in a real page, fills Waterloo's ADFS form, reports Duo's verified-push code so the
// owner can enter it, and answers "Yes, this is my device" so later visits need no prompt.
export type OutlineLogin = {
  status: 'idle' | 'signing_in' | 'duo_code' | 'duo' | 'ready' | 'failed' | 'timed_out'
  code: string | null
  steps: string[]
}

export async function outlineLogin(
  context: BrowserContext,
  credentials: Credentials,
  report: (state: OutlineLogin) => void,
  timeout = 240000,
) {
  const state: OutlineLogin = { status: 'signing_in', code: null, steps: [] }
  const update = (patch: Partial<OutlineLogin>) => report(Object.assign(state, patch))
  const step = (where: string) => {
    if (state.steps.at(-1) !== where) update({ steps: [...state.steps, where] })
  }
  const page: Page = await context.newPage()
  const progress = { emailSent: false, passwordSent: false }
  try {
    await page.goto(`${outlineOrigin}/viewer/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const { origin, hostname, pathname } = new URL(page.url())
      step(`${hostname}${pathname}`)
      if (origin === outlineOrigin && !pathname.startsWith('/oidc')) {
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
        const check = await outlineSignIn(context)
        update({ status: check.status === 'ready' ? 'ready' : 'failed', code: null })
        if (check.status !== 'ready') update({ steps: [...state.steps, ...check.steps] })
        return
      }
      if (origin === 'https://adfs.uwaterloo.ca') {
        const filled = await fillAdfs(page, credentials, progress)
        if (filled) {
          update({ status: 'failed', steps: [...state.steps, filled] })
          return
        }
      }
      if (hostname.endsWith('.duosecurity.com') && !hostname.startsWith('sso-')) {
        await rememberDevice(page)
        const method = await pendingMethod(page)
        if (method === 'verified_push') {
          // The code is the only digits Duo shows on its own in this prompt.
          const code = await page
            .evaluate(() => {
              for (const el of document.querySelectorAll('body *')) {
                const text = el.children.length ? '' : (el.textContent ?? '').trim()
                if (/^\d{3,6}$/.test(text)) return text
              }
              return null
            })
            .catch(() => null)
          update({ status: 'duo_code', code })
        } else if (method) {
          const headings = await page
            .getByRole('heading')
            .allInnerTexts()
            .catch(() => [])
          update({ status: 'duo', code: null })
          step(`duo: ${headings.slice(0, 3).join(' | ')}`)
        }
      }
      await page.waitForTimeout(500)
    }
    update({ status: 'timed_out', code: null })
  } finally {
    await page.close().catch(() => {})
  }
}
