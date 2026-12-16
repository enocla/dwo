import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { createHandler } from '../api/v1.ts'
import { clearCache } from '../lib/context.ts'
import { authFailure, createLearn, LearnError } from '../lib/learn/client.ts'
import { html, proxyPath, rewriteUrl, text } from '../lib/learn/html.ts'
import type { Services } from '../lib/learn/index.ts'
import * as n from '../lib/learn/normalize.ts'
import { sandboxRefresher } from '../lib/learn/refresh.ts'
import {
  cookieHeader,
  keys,
  LearnSession,
  type Refresher,
  SessionError,
} from '../lib/learn/session.ts'
import { archivePaths, ZipWriter } from '../lib/learn/zip.ts'
import { match } from '../lib/routes.ts'
import { open, seal } from '../lib/seal.ts'
import { memoryStore } from '../lib/store.ts'
import { json, request, response } from './helpers.ts'

const secret = 's'.repeat(40)
const aad = 'dwo-learn-session-v1'
const cookies = (value: string) => [
  { name: 'd2lSessionVal', value: `${value}aaaaaaaa` },
  { name: 'd2lSecureSessionVal', value: `${value}bbbbbbbb` },
]
const sleep = () => new Promise((resolve) => setImmediate(resolve))
const never: Refresher = { refresh: () => assert.fail('must not sign in') }

function session({
  store = memoryStore(),
  refresher = never,
}: {
  store?: ReturnType<typeof memoryStore>
  refresher?: Refresher
} = {}) {
  return new LearnSession({ store, secret, sleep, pollMs: 0, budgetMs: 1000, refresher })
}

// ---------- session ----------

test('sealed sessions round-trip and reject tampering, the wrong key or the wrong kind', () => {
  const sealed = seal({ cookie: 'a=b' }, secret, aad)
  assert.deepEqual(open(sealed, secret, aad), { cookie: 'a=b' })
  assert.equal(open(sealed, 't'.repeat(40), aad), null)
  assert.equal(open(sealed, secret, 'dwo-crowdmark-session-v1'), null)
  const parsed = JSON.parse(sealed)
  parsed.data = Buffer.from(
    `x${Buffer.from(parsed.data, 'base64').toString('latin1').slice(1)}`,
    'latin1',
  ).toString('base64')
  assert.equal(open(JSON.stringify(parsed), secret, aad), null)
  assert.throws(() => seal({}, 'short', aad), /store_not_configured|not configured/)
})

test('only the two LEARN session cookies with plain values are accepted', () => {
  assert.equal(cookieHeader(cookies('x')), 'd2lSessionVal=xaaaaaaaa; d2lSecureSessionVal=xbbbbbbbb')
  assert.equal(cookieHeader([cookies('x')[0]]), null)
  assert.equal(
    cookieHeader([{ name: 'd2lSessionVal', value: 'a;b=c12345' }, cookies('x')[1]]),
    null,
  )
})

test('concurrent refreshes in one instance share a single sign-in', async () => {
  let calls = 0
  const s = session({
    refresher: {
      refresh: async () => {
        calls++
        await sleep()
        return { cookies: cookies('one') }
      },
    },
  })
  const [a, b] = await Promise.all([s.refresh(), s.refresh()])
  assert.equal(calls, 1)
  assert.equal(a.cookie, b.cookie)
  assert.equal((await s.get())?.cookie, a.cookie)
})

test('another instance holding the lock is waited on, not duplicated', async () => {
  const store = memoryStore()
  const s = session({ store })
  await store.setNX(keys.lock, 'other', 60000)
  const waiting = s.refresh()
  await sleep()
  await session({ store }).save(cookies('fresh'))
  assert.match((await waiting).cookie, /freshaaaa/)
})

test('a Duo prompt blocks VM restarts until approval or a forced refresh', async () => {
  const store = memoryStore()
  const seen: (boolean | undefined)[] = []
  let result: Awaited<ReturnType<Refresher['refresh']>> = { code: 'approval_required' }
  const s = session({
    store,
    refresher: {
      refresh: async (options) => {
        seen.push(options.allowStart)
        return result
      },
    },
  })
  await assert.rejects(
    s.refresh(),
    (e: SessionError) => e.code === 'approval_required' && e.status === 409,
  )
  assert.equal(await store.get(keys.blocked), 'approval_required')
  await assert.rejects(s.refresh(), (e: SessionError) => e.code === 'approval_required')
  result = { cookies: cookies('ok') }
  await s.refresh({ force: true })
  assert.deepEqual(seen, [true, false, true])
  assert.equal(await store.get(keys.blocked), null)
  assert.equal(await store.get(keys.lock), null)
})

test('the session key is derived from the API key unless one is set', async () => {
  const { secretFromEnv } = await import('../lib/learn/index.ts')
  const api = 'a'.repeat(64)
  const derived = secretFromEnv({ DWO_API_KEY: api })
  assert.ok(derived && derived.length >= 32 && derived !== api)
  assert.equal(secretFromEnv({ DWO_API_KEY: api }), derived)
  assert.notEqual(secretFromEnv({ DWO_API_KEY: 'b'.repeat(64) }), derived)
  assert.equal(secretFromEnv({ DWO_API_KEY: api, DWO_SESSION_KEY: 'x'.repeat(40) }), 'x'.repeat(40))
  assert.equal(secretFromEnv({}), undefined)
})

test('without a store the API reports it is not configured', async () => {
  const s = new LearnSession({ store: null, secret, refresher: never })
  await assert.rejects(s.get(), (e: SessionError) => e.code === 'store_not_configured')
})

// ---------- client ----------

const reply = (status: number, body: string | null = '', headers: Record<string, string> = {}) =>
  new Response(status === 204 || status === 302 ? null : body, { status, headers })

test('distinguishes an expired session from a disabled course tool', async () => {
  assert.equal(await authFailure(reply(403, 'Authentication required')), true)
  assert.equal(
    await authFailure(
      reply(302, '', { location: 'https://learn.uwaterloo.ca/d2l/login?target=x' }),
    ),
    true,
  )
  assert.equal(await authFailure(reply(401)), true)
  assert.equal(await authFailure(reply(403, '{"Errors":[{"Message":"Not Authorized"}]}')), false)
  assert.equal(
    await authFailure(reply(302, '', { location: '/content/enforced/1-X/file.pdf' })),
    false,
  )
})

const headerOf = (init?: RequestInit) =>
  (init?.headers as Record<string, string> | undefined)?.cookie ?? ''

test('an expired cookie is refreshed once and the request retried', async () => {
  const store = memoryStore()
  const s = session({ store, refresher: { refresh: async () => ({ cookies: cookies('new') }) } })
  await s.save(cookies('old'))
  const sent: string[] = []
  const learn = createLearn({
    session: s,
    fetch: async (_url, init) => {
      sent.push(headerOf(init))
      return headerOf(init).includes('old')
        ? reply(403, 'Authentication required')
        : reply(200, '{"ok":true}')
    },
  })
  assert.deepEqual(await learn.json('/d2l/api/lp/1.64/users/whoami'), { ok: true })
  assert.equal(sent.length, 2)
  assert.match(sent[1], /newaaaa/)
})

test('a session LEARN rejects twice is reported rather than looped', async () => {
  const s = session({ refresher: { refresh: async () => ({ cookies: cookies('new') }) } })
  await s.save(cookies('old'))
  const learn = createLearn({
    session: s,
    fetch: async () => reply(403, 'Authentication required'),
  })
  await assert.rejects(
    learn.json('/d2l/api/lp/1.64/users/whoami'),
    (e: SessionError) => e.code === 'session_rejected',
  )
})

test('follows both Valence pagination styles', async () => {
  const s = session()
  await s.save(cookies('x'))
  const pages: Record<string, unknown> = {
    '/a': { Objects: [1, 2], Next: 'https://learn.uwaterloo.ca/a?bookmark=2' },
    '/a?bookmark=2': { Objects: [3], Next: null },
    '/b': { PagingInfo: { Bookmark: 'k', HasMoreItems: true }, Items: ['x'] },
    '/b?bookmark=k': { PagingInfo: { Bookmark: 'z', HasMoreItems: false }, Items: ['y'] },
  }
  const learn = createLearn({
    session: s,
    fetch: async (url) =>
      reply(200, JSON.stringify(pages[String(url).slice('https://learn.uwaterloo.ca'.length)])),
  })
  assert.deepEqual(await learn.objects('/a'), [1, 2, 3])
  assert.deepEqual(await learn.paged('/b'), ['x', 'y'])
  const offsite = createLearn({
    session: s,
    fetch: async () => reply(200, JSON.stringify({ Objects: [], Next: 'https://evil.example/a' })),
  })
  await assert.rejects(offsite.objects('/a'), (e: LearnError) => e.code === 'learn_error')
})

// ---------- sandbox refresher ----------

type State = Record<string, unknown>
function fakeSandbox(states: State[], { running = true } = {}) {
  const calls: string[] = []
  let stopped = false
  const box = {
    stop: async () => {
      stopped = true
    },
  }
  return {
    calls,
    stopped: () => stopped,
    sandbox: {
      existing: async () => box,
      running: () => running,
      start: async () => {
        calls.push('start')
        return box
      },
      query: async (_box: unknown, input?: unknown, action = input ? 'page' : 'status') => {
        calls.push(action)
        if (action === 'cookies') return { status: 'ready', cookies: cookies('vm') }
        return states.shift() ?? { status: 'unknown' }
      },
    } as unknown as NonNullable<Parameters<typeof sandboxRefresher>[0]>['sandbox'],
  }
}

test('the sandbox refresher submits credentials once, only when reconnect is allowed', async () => {
  const env = { EMAIL: 'e', PASSWORD: 'p' }
  const ok = fakeSandbox([
    { status: 'sign_in_required', canReconnect: true },
    { status: 'signing_in' },
    { approved: true, status: 'ready' },
  ])
  const result = await sandboxRefresher({ env, sleep, sandbox: ok.sandbox }).refresh({
    deadline: Date.now() + 5000,
  })
  assert.equal(result.cookies?.length, 2)
  assert.deepEqual(ok.calls, ['status', 'login', 'status', 'cookies'])
  assert.equal(ok.stopped(), false, 'a VM that was already running is left alone')

  const duo = fakeSandbox([{ status: 'sign_in_required', canReconnect: false }])
  assert.deepEqual(
    await sandboxRefresher({ env, sleep, sandbox: duo.sandbox }).refresh({
      deadline: Date.now() + 5000,
    }),
    { code: 'approval_required' },
  )
  assert.ok(!duo.calls.includes('login'))
})

test('the sandbox refresher stops a VM it started and never starts one while blocked', async () => {
  const started = fakeSandbox([{ approved: true, status: 'ready' }], { running: false })
  await sandboxRefresher({ env: {}, sleep, sandbox: started.sandbox }).refresh({
    deadline: Date.now() + 5000,
  })
  assert.equal(started.stopped(), true)
  const blocked = fakeSandbox([], { running: false })
  assert.deepEqual(
    await sandboxRefresher({ env: {}, sleep, sandbox: blocked.sandbox }).refresh({
      deadline: Date.now() + 5000,
      allowStart: false,
    }),
    { code: 'approval_required' },
  )
  assert.deepEqual(blocked.calls, [])
})

// ---------- html and proxy ----------

test('the file proxy only reaches read-only LEARN file and API paths', () => {
  for (const ok of [
    '/content/enforced/1-X/a.pdf',
    'https://learn.uwaterloo.ca/d2l/api/lp/1.64/courses/1/image',
    '/d2l/common/viewFile.d2lfile/Database/abc/x.png',
    '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=coursefile&fileId=2',
  ]) {
    assert.ok(proxyPath(ok), ok)
  }
  for (const bad of [
    'https://evil.example/content/x',
    '/d2l/home',
    '/d2l/logout',
    '/d2l/lp/auth/session/extend',
    '/d2l/api/lp/1.64/../../logout',
    '/content/%2e%2e/x',
    'https://user@learn.uwaterloo.ca/content/x',
    '',
    null,
  ]) {
    assert.equal(proxyPath(bad), null, String(bad))
  }
})

test('HTML is sanitized and LEARN links are rewritten', () => {
  const out =
    html(
      '<p onclick="x()">Hi<script>alert(1)</script><img src="/content/enforced/1-X/a.png">' +
        '<a href="javascript:alert(1)">bad</a><a href="/d2l/le/content/1/Home">page</a>' +
        '<a href="/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=content&rcode=x">q</a>' +
        '<iframe src="https://evil.example/"></iframe></p>',
    ) ?? ''
  assert.doesNotMatch(out, /script|onclick|javascript:|evil\.example/)
  assert.match(out, /src="\/api\/v1\/files\?url=%2Fcontent%2Fenforced%2F1-X%2Fa\.png"/)
  assert.match(out, /href="https:\/\/learn\.uwaterloo\.ca\/d2l\/le\/content\/1\/Home"/)
  assert.match(out, /href="https:\/\/learn\.uwaterloo\.ca\/d2l\/common\/dialogs\/quickLink/)
  assert.equal(rewriteUrl('https://example.com/x'), 'https://example.com/x')
  assert.equal(text('A&amp;nbsp;B &quot;c&quot;'), 'A B "c"')
})

// ---------- normalization ----------

test('grades join items, categories, values and the final grade', () => {
  const g = n.grades(5, {
    items: [{ Id: 1, Name: 'Quiz', CategoryId: 9, GradeType: 'Numeric', MaxPoints: 10, Weight: 5 }],
    categories: [{ Id: 9, Name: 'Quizzes', Weight: 20, MaxPoints: 100 }],
    values: [
      {
        GradeObjectIdentifier: '1',
        PointsNumerator: 7,
        PointsDenominator: 10,
        DisplayedGrade: '7 / 10',
      },
      {
        GradeObjectIdentifier: '9',
        GradeObjectType: 9,
        PointsNumerator: 70,
        PointsDenominator: 100,
      },
      {
        GradeObjectIdentifier: '3',
        GradeObjectName: 'Hidden bonus',
        PointsNumerator: 1,
        PointsDenominator: 1,
      },
    ],
    final: { PointsNumerator: 81.5, PointsDenominator: 100 },
  })
  assert.equal(g.items[0].score?.percent, 70)
  assert.equal(g.categories[0].score?.points, 70)
  assert.equal(g.items[1].name, 'Hidden bonus')
  assert.equal(g.final?.percent, 81.5)
})

test('content topics expose download links only for files', () => {
  const m = n.contentModule(5, {
    ModuleId: 1,
    Title: 'Week 1',
    Modules: [],
    Topics: [
      {
        TopicId: 10,
        TypeIdentifier: 'File',
        Title: 'Notes',
        Url: '/content/enforced/5-X/Week%201%20notes.pdf',
      },
      { TopicId: 11, TypeIdentifier: 'Link', Title: 'Piazza', Url: 'https://piazza.com/x' },
    ],
  })
  assert.equal(m.topics[0].fileName, 'Week 1 notes.pdf')
  assert.equal(m.topics[0].fileUrl, '/api/v1/courses/5/content/topics/10/file')
  assert.equal(m.topics[1].fileUrl, null)
  assert.equal(m.topics[1].url, 'https://piazza.com/x')
})

test('navbar alerts are parsed and the Load More control is skipped', () => {
  const li = (label: string, href: string, title: string, ms: number) =>
    `<li class="d2l-datalist-item d2l-datalist-newitem"><div class="d2l-textblock d2l-offscreen">${label}</div>` +
    `<a class="d2l-link" href="${href}">${title}</a><span class="d2l-textblock vui-emphasis">Posted - COURSE</span>` +
    `<abbr class="d2l-fuzzydate" data-date="${ms}">x</abbr></li>`
  const payload = {
    Data: {
      OR: {
        AB: {
          0: JSON.stringify({
            Html:
              li(
                'Announcements alert',
                '/d2l/le/news/5/77/view',
                'New &amp;amp; shiny&amp;nbsp;',
                1797257924563,
              ) +
              li('Grades alert', '/d2l/p/le/grades/5', '&quot;Quiz&quot; updated', 1797257924000) +
              '<li class="d2l-datalist-item"><a href="javascript:void(0);">Load More</a></li>',
          }),
        },
      },
    },
  }
  const items = n.alertItems(payload)
  assert.equal(items.length, 2)
  assert.deepEqual(
    [items[0].type, items[0].title, items[0].courseId, items[0].apiUrl, items[0].unread],
    ['announcement', 'New & shiny', 5, '/api/v1/courses/5/announcements/77', true],
  )
  assert.equal(items[1].apiUrl, '/api/v1/courses/5/grades')
  assert.equal(items[0].date, new Date(1797257924563).toISOString())
})

// ---------- zip ----------

function readZip(buffer: Buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buffer.readUInt16LE(end + 10)
  let at = buffer.readUInt32LE(end + 16)
  const files: Record<string, string> = {}
  for (let i = 0; i < count; i++) {
    const crc = buffer.readUInt32LE(at + 16)
    const size = buffer.readUInt32LE(at + 24)
    const nameLength = buffer.readUInt16LE(at + 28)
    const offset = buffer.readUInt32LE(at + 42)
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString()
    const start = offset + 30 + buffer.readUInt16LE(offset + 26)
    const data = buffer.subarray(start, start + size)
    assert.equal(crc32(data) >>> 0, crc, name)
    files[name] = data.toString()
    at += 46 + nameLength
  }
  return files
}

test('streams a valid ZIP with unique, safe paths', async () => {
  const chunks: Buffer[] = []
  const zip = new ZipWriter(async (chunk) => {
    chunks.push(chunk)
  })
  const path = archivePaths()
  async function* parts() {
    yield Buffer.from('hello ')
    yield Buffer.from('world')
  }
  await zip.add(path(['Week 1'], 'notes.pdf'), parts(), { date: '2026-09-15T04:20:19.397Z' })
  await zip.add(path(['Week 1'], 'notes.pdf'), [Buffer.from('second')])
  await zip.add(path(['../../etc', 'a:b'], 'p?.txt'), [Buffer.from('')])
  await zip.finish()
  const files = readZip(Buffer.concat(chunks))
  assert.deepEqual(files, {
    'Week 1/notes.pdf': 'hello world',
    'Week 1/notes (2).pdf': 'second',
    '_.._etc/a_b/p_.txt': '',
  })
  for (const name of Object.keys(files))
    assert.ok(!name.split('/').includes('..') && !name.startsWith('/'), name)
})

// ---------- routing and handler ----------

test('routes match ids and slugs and report allowed methods', () => {
  const file = match('GET', '/courses/12/content/topics/34/file')
  assert.ok(file && 'params' in file && file.params.item === '34')
  assert.equal(match('GET', '/courses/abc'), null)
  assert.deepEqual(match('POST', '/courses'), { allow: ['GET'] })
  const raw = match('GET', '/raw/d2l/api/lp/1.64/users/whoami')
  assert.ok(raw && 'raw' in raw && raw.raw === '/d2l/api/lp/1.64/users/whoami')
  const feedback = match('GET', '/courses/1/assignments/2/feedback/user/3/attachments/4')
  assert.ok(feedback && 'params' in feedback && feedback.params.entityType === 'user')
  const course = match('GET', '/crowdmark/courses/math-237-fall-2026')
  assert.ok(course && 'params' in course && course.params.slug === 'math-237-fall-2026')
  assert.equal(match('GET', '/crowdmark/results/../../session'), null)
  assert.equal(match('GET', '/crowdmark/courses/Math_237'), null)
})

const key = 'k'.repeat(64)
const services = (fields: Record<string, unknown>) => () => fields as unknown as Services

test('the v1 handler authenticates, routes and maps session errors', async () => {
  process.env.DWO_API_KEY = key
  clearCache()
  const learn = {
    json: async () => {
      throw new SessionError('approval_required', {
        status: 409,
        retryAfter: 30,
        message: 'Approve',
      })
    },
  }
  const handler = createHandler(services({ learn, session: {} }))
  const anonymous = response()
  await handler(request({ url: '/api/v1/me' }), anonymous)
  assert.equal(anonymous.statusCode, 401)

  const missing = response()
  await handler(request({ url: '/api/v1?__path=nope', headers: { 'x-api-key': key } }), missing)
  assert.equal(missing.statusCode, 404)

  const blocked = response()
  await handler(request({ url: '/api/v1?__path=me', headers: { 'x-api-key': key } }), blocked)
  assert.equal(blocked.statusCode, 409)
  assert.equal(blocked.headers['retry-after'], '30')
  assert.equal(json(blocked).error.code, 'approval_required')
  assert.match(String(blocked.headers['cache-control']), /no-store/)
})

test('disabled course tools are reported as unavailable, not as errors', async () => {
  process.env.DWO_API_KEY = key
  const forbidden = async () => {
    throw new LearnError('forbidden', 403)
  }
  const handler = createHandler(
    services({ learn: { json: forbidden, objects: forbidden }, session: {} }),
  )
  for (const route of ['quizzes', 'assignments', 'announcements', 'discussions', 'people']) {
    const res = response()
    await handler(
      request({ url: `/api/v1/courses/5/${route}`, headers: { 'x-api-key': key } }),
      res,
    )
    assert.equal(res.statusCode, 200, route)
    assert.deepEqual(res.body, { available: false, items: [] }, route)
  }
})

test('API functions load as ES modules on their own', async () => {
  const { execFileSync } = await import('node:child_process')
  for (const file of ['api/v1.ts', 'api/session.ts', 'api/page.ts', 'api/bridge.ts']) {
    execFileSync(process.execPath, ['--input-type=module', '-e', `await import('./${file}')`], {
      stdio: 'pipe',
      env: { PATH: process.env.PATH },
    })
  }
})

test('the Vercel rewrite parameters are not forwarded to LEARN', async () => {
  process.env.DWO_API_KEY = key
  const requested: string[] = []
  const learn = {
    request: async (path: string) => {
      requested.push(path)
      throw new Error('stop')
    },
  }
  const handler = createHandler(services({ learn, session: {} }))
  const raw = 'raw/d2l/api/lp/1.64/users/whoami'
  await handler(
    request({
      url: `/api/v1?__path=${encodeURIComponent(raw)}&path=${encodeURIComponent(raw)}&x=1`,
      headers: { 'x-api-key': key },
    }),
    response(),
  )
  assert.deepEqual(requested, ['/d2l/api/lp/1.64/users/whoami?x=1'])
  await handler(
    request({
      url: '/api/v1/raw/d2l/api/lp/1.64/enrollments/myenrollments/',
      headers: { 'x-api-key': key },
    }),
    response(),
  )
  assert.equal(requested[1], '/d2l/api/lp/1.64/enrollments/myenrollments/')
})

test('course quickLinks resolve to the LEARN page they redirect to, and nothing else', async () => {
  process.env.DWO_API_KEY = key
  clearCache()
  const requested: string[] = []
  const learn = {
    request: async (path: string) => {
      requested.push(path)
      const location = path.includes('rcode=away')
        ? 'https://evil.example/d2l/le/news/5/1/view'
        : '/d2l/le/content/5/quicklink/77/GetContentView'
      return new Response(null, { status: 302, headers: { location } })
    },
  }
  const handler = createHandler(services({ learn, session: {} }))
  const resolve = async (url: string, ou = 5) => {
    const res = response()
    const query = encodeURIComponent(url)
    await handler(
      request({ url: `/api/v1/courses/${ou}/links?url=${query}`, headers: { 'x-api-key': key } }),
      res,
    )
    return res
  }
  const quick = '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=5&type=content&rcode=abc'
  assert.deepEqual(json(await resolve(quick)), {
    url: 'https://learn.uwaterloo.ca/d2l/le/content/5/quicklink/77/GetContentView',
  })
  await resolve(quick)
  assert.equal(requested.length, 1, 'answers are cached')
  assert.deepEqual(json(await resolve(quick.replace('abc', 'away'))), { url: null })
  for (const bad of [
    quick.replace('ou=5', 'ou=6'),
    '/d2l/home/5',
    'https://evil.example/d2l/common/dialogs/quickLink/quickLink.d2l?ou=5',
  ])
    assert.equal((await resolve(bad)).statusCode, 400, bad)
  assert.equal(requested.length, 2)
})

test('browser access persists, renews, and stays scoped to workspace reads', async () => {
  process.env.DWO_API_KEY = key
  const handler = createHandler(
    services({
      learn: {
        json: async (path: string) =>
          path.includes('/news/') ? [] : path.includes('/grades/') ? [] : { Modules: [] },
        optional: async () => [],
      },
    }),
  )
  async function send(method: string, headers: Record<string, string>, path = 'browser') {
    const res = response()
    await handler(
      request({
        method,
        url: `/api/v1?__path=${path}`,
        headers: { 'x-dwo-client': 'workspace', ...headers },
      }),
      res,
    )
    return res
  }
  assert.equal((await send('POST', { 'x-api-key': 'invalid' })).statusCode, 401)
  assert.equal((await send('GET', {})).statusCode, 401)
  const login = await send('POST', { 'x-api-key': key })
  assert.equal(login.statusCode, 204)
  const issued = String(login.headers['set-cookie'])
  assert.match(issued, /Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000/)
  assert.ok(!issued.includes(key))
  const cookie = issued.split(';')[0]
  const renewal = await send('GET', { cookie })
  assert.equal(renewal.statusCode, 204)
  assert.notEqual(renewal.headers['set-cookie'], issued)
  assert.equal((await send('GET', { cookie }, 'courses/123/content')).statusCode, 200)
  assert.equal((await send('GET', { cookie }, 'courses/123/announcements')).statusCode, 200)
  assert.equal((await send('GET', { cookie }, 'courses/123/grades')).statusCode, 200)
  assert.equal((await send('GET', { cookie }, 'me')).statusCode, 401)
  assert.equal((await send('GET', { cookie }, 'notifications')).statusCode, 401)
  assert.equal((await send('GET', { cookie }, 'crowdmark/session')).statusCode, 401)
  assert.equal((await send('GET', { cookie }, 'courses/123/content/archive')).statusCode, 401)
  assert.equal((await send('DELETE', { cookie }, 'session')).statusCode, 401)
  assert.equal((await send('GET', { cookie: `${cookie}0` })).statusCode, 401)
  assert.equal((await send('GET', { cookie, 'x-dwo-client': '' })).statusCode, 401)
  assert.match(String((await send('DELETE', { cookie })).headers['set-cookie']), /Max-Age=0/)
  process.env.DWO_API_KEY = 'x'.repeat(64)
  try {
    assert.equal((await send('GET', { cookie })).statusCode, 401)
  } finally {
    process.env.DWO_API_KEY = key
  }
})
