import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { readPage } from '../worker/read.ts'

process.loadEnvFile('bridge.env.local')
const endpoint = new URL('/api/bridge', process.env.DWO_URL || 'https://dwo-sand.vercel.app')
if (endpoint.protocol !== 'https:') throw new Error('Use an HTTPS endpoint')

async function run() {
  const address = await readFile('.dwo/endpoint', 'utf8')
  const browser = await chromium.connectOverCDP(address.trim())
  const context = browser.contexts()[0]
  let reply = {}
  let connected = false
  try {
    while (browser.isConnected()) {
      try {
        const response = await fetch(endpoint, {
          redirect: 'error',
          method: 'POST',
          signal: AbortSignal.timeout(45000),
          headers: {
            'X-API-Key': process.env.DWO_BRIDGE_KEY ?? '',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(reply),
        })
        if (response.status === 401) throw new Error('unauthorized')
        if (!response.ok) throw new Error('unavailable')
        const { id, input, status } = await response.json()
        if (!connected) console.log('Bridge connected. Ctrl+C disconnects it.')
        connected = true
        reply = {}
        if (status === 'closed' || status === 'starting') {
          await delay(10000)
        } else if (id && input) {
          reply = { id, result: await readPage(context, input) }
        }
      } catch (error) {
        if ((error as Error).message === 'unauthorized') throw error
        await delay(5000)
      }
    }
  } finally {
    await browser.close()
  }
}

run().catch(() => {
  console.error('Cannot attach. Check bridge.env.local and run pnpm browser first.')
  process.exitCode = 1
})
