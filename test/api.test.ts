import assert from 'node:assert/strict'
import { test } from 'node:test'
import page from '../api/page.ts'
import { authorize } from '../lib/auth.ts'
import { allowed, homes } from '../worker/targets.ts'
import { json, request, response } from './helpers.ts'

const key = 'k'.repeat(64)
process.env.DWO_API_KEY = key

test('accepts headers, refuses query string keys and blocks caching', () => {
  for (const headers of [{ 'x-api-key': key }, { authorization: `Bearer ${key}` }] as Record<
    string,
    string
  >[]) {
    const res = response()
    assert.ok(authorize(request({ headers }), res, ['GET']))
    assert.match(String(res.headers['cache-control']), /no-store/)
  }
  for (const headers of [
    {},
    { 'x-api-key': 'a'.repeat(64) },
    { authorization: 'Bearer ' },
  ] as Record<string, string>[]) {
    const res = response()
    assert.equal(authorize(request({ headers, url: `/?key=${key}` }), res, ['GET']), false)
    assert.equal(res.statusCode, 401)
  }
})

test('only the expected methods are accepted', () => {
  const res = response()
  assert.equal(
    authorize(request({ headers: { 'x-api-key': key }, method: 'PUT' }), res, ['POST']),
    false,
  )
  assert.equal(res.statusCode, 405)
})

test('allows LEARN course and Crowdmark student pages', () => {
  for (const url of [
    ...Object.values(homes),
    `${homes.learn}/123`,
    'https://learn.uwaterloo.ca/d2l/lms/grades/my_grades/main.d2l?ou=123',
    'https://app.crowdmark.com/student/courses/example',
  ])
    assert.ok(allowed(url))
})

test('blocks arbitrary targets and account pages before consulting the sandbox', async () => {
  for (const url of [
    'https://app.crowdmark.com.evil.example/student/',
    'https://app.crowdmark.com/student/../auth',
    'https://learn.uwaterloo.ca/d2l/login',
    'https://user@learn.uwaterloo.ca/d2l/home',
    'http://127.0.0.1',
    'https://learn.uwaterloo.ca/d2l/lms/logout',
    'file:///etc/passwd',
    'bad',
  ]) {
    const res = response()
    await page(request({ method: 'POST', headers: { 'x-api-key': key }, body: { url } }), res)
    assert.equal(res.statusCode, 400)
  }
})

test('the bridge and agent keys are separate', async () => {
  const { default: bridge } = await import('../api/bridge.ts')
  const res = response()
  process.env.DWO_BRIDGE_KEY = 'b'.repeat(64)
  await bridge(request({ method: 'POST', headers: { 'x-api-key': key } }), res)
  assert.equal(res.statusCode, 401)
})

test('bridge holds one read at a time and matches the response ID', async () => {
  const { Bridge } = await import('../worker/bridge.ts')
  const bridge = new Bridge()
  const waiting = bridge.poll({})
  const read = bridge.read({ url: homes.learn })
  const job = (await waiting) as { id: string; input: { url: string } }
  assert.equal(job.input.url, homes.learn)
  assert.equal((bridge.read({ url: homes.crowdmark }) as { error: string }).error, 'busy')
  assert.equal((bridge.poll({ id: 'wrong', result: {} }) as { id: string }).id, job.id)
  const next = bridge.poll({ id: job.id, result: { content: 'example' } })
  assert.deepEqual(await read, { content: 'example' })
  bridge.waiting?.({})
  await next
})

test('snapshot expiry does not indicate a running sandbox', async () => {
  const { running } = await import('../lib/sandbox.ts')
  type Box = Parameters<typeof running>[0]
  assert.equal(
    running({ status: 'stopped', expiresAt: new Date(Date.now() + 86400000) } as unknown as Box),
    false,
  )
  assert.equal(
    running({
      get status() {
        throw new Error('No active session.')
      },
    } as unknown as Box),
    false,
  )
  assert.equal(running({ status: 'running' } as unknown as Box), true)
})

test('approval is read-only and a supplied approval cannot start a login', async () => {
  const { default: session } = await import('../api/session.ts')
  for (const body of [{ approved: true }, { login: true, approved: false }, { login: 'true' }]) {
    const res = response()
    await session(request({ method: 'POST', headers: { 'x-api-key': key }, body }), res)
    assert.equal(res.statusCode, 400)
    assert.equal(json(res).error, 'invalid_session_request')
  }
})

type FakePage = Parameters<typeof import('../worker/interaction.ts').isApproved>[0]

test('approval requires the authenticated LEARN home, independent of browser trust', async () => {
  const { isApproved } = await import('../worker/interaction.ts')
  const page = (url: string, visible: boolean) =>
    ({
      url: () => url,
      isClosed: () => false,
      getByRole(role: string, { name }: { name: string }) {
        assert.equal(role, 'button')
        assert.equal(name, 'Select a course...')
        return { isVisible: async () => visible }
      },
    }) as unknown as FakePage
  assert.equal(await isApproved(undefined), false)
  assert.equal(await isApproved(page('https://api-4ccc589b.duosecurity.com/', true)), false)
  assert.equal(await isApproved(page(homes.learn, false)), false)
  assert.equal(await isApproved(page(homes.learn, true)), true)
})

test('remember only the exact Waterloo Duo device preference', async () => {
  const { rememberDevice } = await import('../worker/interaction.ts')
  let clicks = 0
  const page = (url: string) =>
    ({
      url: () => url,
      getByRole(role: string, options: unknown) {
        assert.equal(role, 'button')
        assert.deepEqual(options, { name: 'Yes, this is my device', exact: true })
        return {
          isVisible: async () => true,
          click: async () => {
            clicks++
          },
        }
      },
    }) as unknown as NonNullable<FakePage>
  await rememberDevice(page('https://api-4ccc589b.duosecurity.com.example.org/'))
  assert.equal(clicks, 0)
  await rememberDevice(page('https://api-4ccc589b.duosecurity.com/'))
  assert.equal(clicks, 1)
})

test('private viewer rejects unrelated origins and forms with visible input', async () => {
  const { ownerView } = await import('../worker/interaction.ts')
  const page = {
    isClosed: () => false,
    url: () => homes.learn,
    getByRole: () => ({ filter: () => ({ first: () => ({ isVisible: async () => true }) }) }),
    locator: () => ({ count: async () => 1 }),
    screenshot: () => assert.fail('no screenshot allowed'),
  }
  assert.equal(await ownerView(page as unknown as FakePage), null)
  page.url = () => 'https://api-4ccc589b.duosecurity.com/'
  assert.equal(await ownerView(page as unknown as FakePage), null)
})
