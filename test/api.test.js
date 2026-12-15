import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authorize } from '../lib/auth.js'
import { allowed, homes } from '../worker/targets.js'
import page from '../api/page.js'

const key = 'k'.repeat(64)
process.env.DWO_API_KEY = key

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.code = code; return this },
    json(data) { this.body = data }
  }
}

test('accepts headers, refuses query string keys and blocks caching', () => {
  for (const headers of [{ 'x-api-key': key }, { authorization: 'Bearer ' + key }]) {
    const res = response()
    assert.ok(authorize({ method: 'GET', headers }, res, ['GET']))
    assert.match(res.headers['Cache-Control'], /no-store/)
  }
  for (const headers of [{}, { 'x-api-key': 'a'.repeat(64) }, { authorization: 'Bearer ' }]) {
    const res = response()
    assert.equal(authorize({ headers, query: { key } }, res, ['GET']), false)
    assert.equal(res.code, 401)
  }
})

test('only the expected methods are accepted', () => {
  const res = response()
  assert.equal(authorize({ headers: { 'x-api-key': key }, method: 'PUT' }, res, ['POST']), false)
  assert.equal(res.code, 405)
})

test('allows LEARN course and Crowdmark student pages', () => {
  for (const url of [...Object.values(homes), homes.learn + '/123',
    'https://learn.uwaterloo.ca/d2l/lms/grades/my_grades/main.d2l?ou=123',
    'https://app.crowdmark.com/student/courses/example']) assert.ok(allowed(url))
})

test('blocks arbitrary targets and account pages before consulting the sandbox', async () => {
  for (const url of ['https://app.crowdmark.com.evil.example/student/',
    'https://app.crowdmark.com/student/../auth', 'https://learn.uwaterloo.ca/d2l/login',
    'https://user@learn.uwaterloo.ca/d2l/home', 'http://127.0.0.1',
    'https://learn.uwaterloo.ca/d2l/lms/logout', 'file:///etc/passwd', 'bad']) {
    const res = response()
    await page({ method: 'POST', headers: { 'x-api-key': key }, body: { url } }, res)
    assert.equal(res.code, 400)
  }
})

test('the bridge and agent keys are separate', async () => {
  const { default: bridge } = await import('../api/bridge.js')
  const res = response()
  process.env.DWO_BRIDGE_KEY = 'b'.repeat(64)
  await bridge({ method: 'POST', headers: { 'x-api-key': key } }, res)
  assert.equal(res.code, 401)
})

test('bridge holds one read at a time and matches the response ID', async () => {
  const { Bridge } = await import('../worker/bridge.js')
  const bridge = new Bridge()
  const waiting = bridge.poll({})
  const page = bridge.read({ url: homes.learn })
  const job = await waiting
  assert.equal(job.input.url, homes.learn)
  assert.equal(bridge.read({ url: homes.crowdmark }).error, 'busy')
  assert.equal(bridge.poll({ id: 'wrong', result: {} }).id, job.id)
  const next = bridge.poll({ id: job.id, result: { content: 'example' } })
  assert.deepEqual(await page, { content: 'example' })
  bridge.waiting({})
  await next
})

test('snapshot expiry does not indicate a running sandbox', async () => {
  const { running } = await import('../lib/sandbox.js')
  assert.equal(running({ status: 'stopped', expiresAt: new Date(Date.now() + 86400000) }), false)
  assert.equal(running({ get status() { throw new Error('No active session.') } }), false)
  assert.equal(running({ status: 'running' }), true)
})

test('approval is read-only and a supplied approval cannot start a login', async () => {
  const { default: session } = await import('../api/session.js')
  for (const body of [{ approved: true }, { login: true, approved: false }, { login: 'true' }]) {
    const res = response()
    await session({ method: 'POST', headers: { 'x-api-key': key }, body }, res)
    assert.equal(res.code, 400)
  }
})

test('approval requires the authenticated LEARN home, independent of browser trust', async () => {
  const { isApproved } = await import('../lib/interaction.js')
  const page = (url, visible) => ({
    url: () => url, isClosed: () => false,
    getByRole(role, { name }) {
      assert.equal(role, 'button')
      assert.equal(name, 'Select a course...')
      return { isVisible: async () => visible }
    }
  })
  assert.equal(await isApproved(undefined), false)
  assert.equal(await isApproved(page('https://api-4ccc589b.duosecurity.com/', true)), false)
  assert.equal(await isApproved(page(homes.learn, false)), false)
  assert.equal(await isApproved(page(homes.learn, true)), true)
})

test('remember only the exact Waterloo Duo device preference', async () => {
  const { rememberDevice } = await import('../lib/interaction.js')
  let clicks = 0
  const page = url => ({
    url: () => url,
    getByRole(role, options) {
      assert.equal(role, 'button')
      assert.deepEqual(options, { name: 'Yes, this is my device', exact: true })
      return { isVisible: async () => true, click: async () => { clicks++ } }
    }
  })
  await rememberDevice(page('https://api-4ccc589b.duosecurity.com.example.org/'))
  assert.equal(clicks, 0)
  await rememberDevice(page('https://api-4ccc589b.duosecurity.com/'))
  assert.equal(clicks, 1)
})

test('private viewer rejects unrelated origins and forms with visible input', async () => {
  const { ownerView } = await import('../lib/interaction.js')
  const page = {
    isClosed: () => false, url: () => homes.learn,
    getByRole: () => ({ filter: () => ({ first: () => ({ isVisible: async () => true }) }) }),
    locator: () => ({ count: async () => 1 }),
    screenshot: () => assert.fail('no screenshot allowed')
  }
  assert.equal(await ownerView(page), null)
  page.url = () => 'https://api-4ccc589b.duosecurity.com/'
  assert.equal(await ownerView(page), null)
})
