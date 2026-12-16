import './env.ts'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { browserEnv, prepare } from '../worker/browser.ts'

async function run() {
  const profile = resolve('.dwo/profile')
  const endpoint = resolve('.dwo/endpoint')
  await mkdir('.dwo', { recursive: true, mode: 0o700 })
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || undefined,
    headless: false,
    env: browserEnv(),
    args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'],
  })
  const closed = new Promise((resolve) => context.once('close', resolve))
  try {
    await rm(endpoint, { force: true })
    console.log('Opening LEARN. Complete any Duo prompt in the browser.')
    const status = await prepare(context, { credentials: process.env, timeout: 180000 })
    if (status !== 'ready') {
      console.error(status, '— finish signing in in this window before using the agent.')
    } else {
      console.log('LEARN and Crowdmark are ready.')
    }
    const [port] = (await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8')).split('\n')
    if (!/^\d+$/.test(port)) throw new Error('Invalid debugging port')
    await writeFile(endpoint, `http://127.0.0.1:${port}`, { mode: 0o600 })
    console.log('Local connection saved to .dwo/endpoint. Close the browser to end the session.')
    await closed
  } finally {
    await rm(endpoint, { force: true })
    await context.close()
  }
}

run().catch(() => {
  console.error(
    'Browser stopped. Check CHROME_PATH and make sure the dedicated profile is not already open.',
  )
  process.exitCode = 1
})
