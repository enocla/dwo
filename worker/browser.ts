import type { BrowserContext, Page } from 'playwright-core'
import { isApproved, rememberDevice } from './interaction.ts'

const learn = 'https://learn.uwaterloo.ca'
const adfs = 'https://adfs.uwaterloo.ca'

export type Credentials = { EMAIL?: string; PASSWORD?: string }

export function browserEnv() {
  // Don't pass the API keys or password to browser processes.
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        /^(PATH|HOME|LANG|LC_.*|DISPLAY|WAYLAND_DISPLAY|XDG_.*|DBUS_SESSION_BUS_ADDRESS|LD_LIBRARY_PATH|FONTCONFIG_PATH|TMPDIR|SystemRoot|USERPROFILE|LOCALAPPDATA|TEMP|TMP)$/.test(
          entry[0],
        ),
    ),
  )
}

export type AdfsProgress = { emailSent: boolean; passwordSent: boolean }

// Fill Waterloo's own ADFS POST form: the email once, then the password once.
export async function fillAdfs(
  page: Page,
  { EMAIL, PASSWORD }: Credentials,
  progress: AdfsProgress,
): Promise<'unexpected_login_page' | null> {
  if (new URL(page.url()).origin !== adfs || !EMAIL || !PASSWORD) return null
  const form = page.locator('form').filter({ has: page.locator('input:visible') })
  const password = form.locator('input[type="password"]:visible')
  const account = form.locator('input[name="UserName"]:visible')
  const submitPassword =
    progress.emailSent && !progress.passwordSent && (await password.isVisible())
  const submitEmail = !progress.emailSent && (await account.isVisible())
  if (!submitEmail && !submitPassword) return null
  const field = submitEmail ? account : password
  const valid = await field.evaluate(
    (el: HTMLInputElement) =>
      location.origin === 'https://adfs.uwaterloo.ca' &&
      el.form?.method === 'post' &&
      new URL(el.form.action).origin === location.origin,
  )
  if (!valid) return 'unexpected_login_page'
  await field.fill(submitEmail ? EMAIL : PASSWORD, { timeout: 5000 })
  if (submitEmail) progress.emailSent = true
  else progress.passwordSent = true
  await page
    .getByRole('button', { name: submitEmail ? 'Next' : 'Sign in', exact: true })
    .click({ timeout: 10000 })
  return null
}

export async function signIn(
  page: Page,
  { EMAIL, PASSWORD }: Credentials,
  timeout = 90000,
  remember = false,
) {
  const deadline = Date.now() + timeout
  await page.goto(`${learn}/d2l/home`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const progress = { emailSent: false, passwordSent: false }
  let sawDuo = false
  while (Date.now() < deadline) {
    const { origin, pathname, hostname } = new URL(page.url())
    if (await isApproved(page)) return null
    if (origin === adfs && !EMAIL) return 'sign_in_required'

    if (hostname.endsWith('.duosecurity.com') && !hostname.startsWith('sso-')) sawDuo = true
    if (remember && sawDuo) await rememberDevice(page)
    if (origin === adfs && pathname.startsWith('/adfs/ls/')) {
      const filled = await fillAdfs(page, { EMAIL, PASSWORD }, progress)
      if (filled) return filled
    }
    await page.waitForTimeout(350)
  }
  return sawDuo ? 'duo_approval_required' : 'sign_in_required'
}

const crowdmark = 'https://app.crowdmark.com'

export async function openCrowdmark(context: BrowserContext, timeout = 20000) {
  let page = context.pages().find((p) => new URL(p.url()).origin === crowdmark)
  if (!page) {
    page = await context.newPage()
    await page.goto(`${crowdmark}/sign-in/waterloo`, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    })
  }
  const deadline = Date.now() + timeout
  let clicked = false
  while (Date.now() < deadline) {
    const { origin, pathname } = new URL(page.url())
    if (
      origin === crowdmark &&
      pathname.startsWith('/student/') &&
      (await page.getByRole('heading', { name: 'Courses', exact: true }).first().isVisible())
    ) {
      return 'ready'
    }
    if (origin === crowdmark && pathname === '/sign-in/waterloo' && !clicked) {
      const link = page.getByRole('link', { name: 'Sign in with LEARN', exact: true })
      if (await link.isVisible()) {
        clicked = true
        await link.click({ timeout: 10000 })
      }
    }
    await page.waitForTimeout(350)
  }
  return 'crowdmark_sign_in_required'
}

export async function prepare(
  context: BrowserContext,
  { credentials = {}, timeout }: { credentials?: Credentials; timeout: number },
) {
  const page = context.pages()[0] ?? (await context.newPage())
  const pending = await signIn(page, credentials, timeout)
  if (pending) return pending
  return openCrowdmark(context, Math.min(timeout, 20000))
}
