import { allowed, homes } from './targets.js'

export async function readPage(context, { url, format }) {
  if (!allowed(url)) return { error: 'invalid_target' }
  let page
  let redirectedToLogin = false
  try {
    page = await context.newPage()
    // Never follow user-supplied links to another origin or back through sign-in.
    await page.route('**/*', route => {
      const request = route.request()
      if (request.isNavigationRequest() && request.frame() === page.mainFrame() &&
          (request.method() !== 'GET' || !allowed(request.url()))) {
        const target = new URL(request.url())
        redirectedToLogin = target.pathname.startsWith('/d2l/login') ||
          target.pathname.startsWith('/sign-in') || target.hostname.endsWith('.duosecurity.com') ||
          target.hostname === 'adfs.uwaterloo.ca'
        return route.abort()
      }
      return route.continue()
    })
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 18000 })
    if (!response?.ok()) return { error: 'page_unavailable', httpStatus: response?.status() }
    if (url === homes.learn) {
      await page.locator('a[href*="/d2l/home/"]').first().waitFor({ timeout: 6000 }).catch(() => {})
    }
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
    if (redirectedToLogin || !allowed(page.url())) return { error: 'sign_in_required' }
    const body = page.locator('body')
    const text = format === 'aria' ? await body.ariaSnapshot() : await body.innerText()
    const links = await page.getByRole('link').evaluateAll(links => links.map(link => ({
      name: (link.getAttribute('aria-label') || link.innerText || '').trim().slice(0, 250),
      url: link.href
    })))
    return {
      url: page.url(), title: await page.title(), content: text.slice(0, 150000),
      truncated: text.length > 150000, links: links.filter(link => allowed(link.url)).slice(0, 300)
    }
  } catch {
    return { error: redirectedToLogin ? 'sign_in_required' : 'page_unavailable' }
  } finally {
    await page?.close()
  }
}

