import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

async function listPages() {
  const endpoint = process.env.DWO_CDP_URL || await readFile('.dwo/endpoint', 'utf8')
  const browser = await chromium.connectOverCDP(endpoint.trim(), { timeout: 10000 })
  try {
    for (const page of browser.contexts()[0].pages()) {
      const { origin, pathname } = new URL(page.url())
      if (['https://learn.uwaterloo.ca', 'https://app.crowdmark.com'].includes(origin)) {
        console.log(origin + pathname, await page.title())
      }
    }
  } finally {
    await browser.close()
  }
}
listPages().catch(() => {
  console.error('Cannot attach. Start npm run browser or supply a current DWO_CDP_URL.')
  process.exitCode = 1
})
