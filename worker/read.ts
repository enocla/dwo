import type { BrowserContext, Page } from 'playwright-core'
import { allowed, homes } from './targets.ts'

export async function readPage(
  context: BrowserContext,
  { url, format }: { url: string; format?: string },
) {
  if (!allowed(url)) return { error: 'invalid_target' }
  let page: Page | undefined
  let redirectedToLogin = false
  try {
    const current = await context.newPage()
    page = current
    // Never follow user-supplied links to another origin or back through sign-in.
    await current.route('**/*', (route) => {
      const request = route.request()
      if (
        request.isNavigationRequest() &&
        request.frame() === current.mainFrame() &&
        (request.method() !== 'GET' || !allowed(request.url()))
      ) {
        const target = new URL(request.url())
        redirectedToLogin =
          target.pathname.startsWith('/d2l/login') ||
          target.pathname.startsWith('/sign-in') ||
          target.hostname.endsWith('.duosecurity.com') ||
          target.hostname === 'adfs.uwaterloo.ca'
        return route.abort()
      }
      return route.continue()
    })
    const response = await current.goto(url, { waitUntil: 'domcontentloaded', timeout: 18000 })
    if (!response?.ok()) return { error: 'page_unavailable', httpStatus: response?.status() }
    if (url === homes.learn) {
      await current
        .locator('a[href*="/d2l/home/"]')
        .first()
        .waitFor({ timeout: 6000 })
        .catch(() => {})
    }
    await current.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
    if (redirectedToLogin || !allowed(current.url())) return { error: 'sign_in_required' }
    const body = current.locator('body')
    const text = format === 'aria' ? await body.ariaSnapshot() : await body.innerText()
    const links = await current.getByRole('link').evaluateAll((links) =>
      links.map((link) => ({
        // biome-ignore lint/performance/useDomNodeTextContent: the visible name, without hidden text.
        name: (link.getAttribute('aria-label') || (link as HTMLElement).innerText || '')
          .trim()
          .slice(0, 250),
        url: (link as HTMLAnchorElement).href,
      })),
    )
    return {
      url: current.url(),
      title: await current.title(),
      content: text.slice(0, 150000),
      truncated: text.length > 150000,
      links: links.filter((link) => allowed(link.url)).slice(0, 300),
    }
  } catch {
    return { error: redirectedToLogin ? 'sign_in_required' : 'page_unavailable' }
  } finally {
    await page?.close()
  }
}
