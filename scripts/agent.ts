import { setTimeout as delay } from 'node:timers/promises'
import { allowed } from '../worker/targets.ts'
import { request } from './client.ts'

async function run() {
  const [, , target = 'status', format = 'text'] = process.argv
  if (target === 'status') return request('GET')
  if (target === 'login') return request('POST', { login: true })
  if (target === 'close') return request('DELETE')
  if (target === 'get') {
    // JSON routes of the API, for example: get /courses?current=true or get /crowdmark/courses
    const path = process.argv[3] || ''
    if (!path.startsWith('/') || path.startsWith('//')) {
      process.exitCode = 1
      return { usage: 'pnpm --silent agent get /courses|/upcoming|/crowdmark/courses|...' }
    }
    return request('GET', undefined, `v1${path}`)
  }
  const home = target === 'learn' || target === 'crowdmark'
  if ((!home && !allowed(target)) || !['text', 'aria'].includes(format)) {
    process.exitCode = 1
    return {
      usage: 'pnpm --silent agent status|login|close|learn|crowdmark|URL [text|aria] or get /path',
    }
  }
  let session = await request('POST')
  const deadline = Date.now() + 60000
  while (
    (['launching', 'starting', 'signing_in', 'opening_crowdmark'].includes(session.status) ||
      session.interaction === 'duo') &&
    Date.now() < deadline
  ) {
    await delay(2500)
    session = await request('GET')
  }
  if (
    session.status !== 'ready' &&
    !(session.status === 'crowdmark_sign_in_required' && target === 'learn')
  ) {
    process.exitCode = 1
    return session
  }
  return request('POST', home ? { site: target, format } : { url: target, format }, 'page')
}

run()
  .then((result) => console.log(JSON.stringify(result)))
  .catch(() => {
    console.error('Request failed. Check DWO_URL, DWO_API_KEY and deployment availability.')
    process.exitCode = 1
  })
