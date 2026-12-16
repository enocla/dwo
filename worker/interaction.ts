import type { Page } from 'playwright-core'

const duoOrigin = 'https://api-4ccc589b.duosecurity.com'

// Only the browser can establish this outcome. An owner action, an HTTP field,
// or a message from another browser cannot stand in for a successful redirect.
export async function isApproved(page: Page | undefined) {
  if (!page || page.isClosed()) return false
  const { origin, pathname } = new URL(page.url())
  if (origin !== 'https://learn.uwaterloo.ca' || pathname !== '/d2l/home') return false
  return page.getByRole('button', { name: 'Select a course...', exact: true }).isVisible()
}

export async function pendingMethod(page: Page | undefined) {
  if (!page || page.isClosed()) return null
  if (new URL(page.url()).origin !== duoOrigin) return null
  const headings = page.getByRole('heading')
  // Only return fixed labels. Keep Duo's challenge and any account data private.
  if (
    await headings
      .filter({ hasText: /^Enter code in Duo Mobile$/i })
      .first()
      .isVisible()
  ) {
    return 'verified_push'
  }
  if (
    await headings
      .filter({ hasText: /passkey|device verification|security key/i })
      .first()
      .isVisible()
  ) {
    return 'device_verification'
  }
  return 'duo'
}

// The owner can view Duo's original prompt over the authenticated sandbox
// connection. Never render password fields, a passcode form or another origin.
export async function ownerView(page: Page | undefined) {
  if (!page || (await pendingMethod(page)) !== 'verified_push') return null
  if (await page.locator('input:visible').count()) return null
  const frame = await page.screenshot({ type: 'png', timeout: 3000 })
  if ((await pendingMethod(page)) !== 'verified_push') return null
  return frame
}

// Select only Duo's own post-authentication preference for this private profile.
// This action cannot establish approval. Only the subsequent LEARN page can.
export async function rememberDevice(page: Page) {
  if (new URL(page.url()).origin !== duoOrigin) return
  const trust = page.getByRole('button', { name: 'Yes, this is my device', exact: true })
  if (await trust.isVisible()) await trust.click({ timeout: 3000 })
}
