import assert from 'node:assert/strict'
import { test } from 'node:test'
import Anthropic from '@anthropic-ai/sdk'
import { type Ctx, clearCache } from '../lib/context.ts'
import { memoryDocuments } from '../lib/documents.ts'
import { ApiError } from '../lib/errors.ts'
import { calculate, cleanOverrides, emptyOverrides, pieceOf } from '../lib/grading/calculate.ts'
import { mergeGradebook, sameAssessment } from '../lib/grading/gradebook.ts'
import { type GradeEntry, keywordMatch } from '../lib/grading/match.ts'
import { claudeModel, type Model, openCodeModel, parseJson } from '../lib/grading/model.ts'
import { handlers } from '../lib/grading/routes.ts'
import { cleanScheme, type Scheme } from '../lib/grading/scheme.ts'
import { outlineCode, outlineText, searchResults } from '../lib/outline/client.ts'
import { keys, OutlineSession } from '../lib/outline/session.ts'
import { workspaceRead } from '../lib/route-table.ts'
import { memoryStore } from '../lib/store.ts'
import { outlineSignIn, scriptRedirect } from '../worker/outline.ts'
import { json, request, response } from './helpers.ts'

const component = (fields: Partial<Scheme['components'][number]> & { id: string }) => ({
  name: fields.id,
  kind: 'other' as const,
  weight: 0,
  count: null,
  dropLowest: 0,
  weighting: 'equal' as const,
  exemptTo: null,
  keywords: [],
  quote: '',
  ...fields,
})
const scheme = (fields: Partial<Scheme>): Scheme => ({
  course: null,
  term: null,
  components: [],
  alternatives: [],
  requirements: [],
  notes: [],
  ...fields,
})
const entry = (id: string, name: string, percent: number | null, extra = {}): GradeEntry => ({
  id: `learn:${id}`,
  name,
  category: null,
  points: percent,
  max: 100,
  percent,
  bonus: false,
  excluded: false,
  ...extra,
})

test('a model reading is cleaned into a scheme the calculator can trust', () => {
  const cleaned = cleanScheme({
    course: 'MATH 999',
    components: [
      { id: 'Quizzes!', name: 'Quizzes', kind: 'quiz', weight: 10, count: 3, dropLowest: 5 },
      {
        id: 'quizzes',
        name: 'Quizzes again',
        kind: 'nonsense',
        weight: '20',
        keywords: ['Q', 'q'],
      },
      { id: 'midterm', weight: 30, exemptTo: 'final' },
      { id: 'final', weight: 40, exemptTo: 'final' },
      { id: 'broken', weight: -5 },
    ],
    alternatives: [
      {
        name: 'Exam heavy',
        weights: [
          { component: 'final', weight: 70 },
          { component: 'nope', weight: 3 },
        ],
      },
    ],
    requirements: [
      {
        description: 'Pass exams',
        components: ['midterm', 'final', 'ghost'],
        minimum: 50,
        capTo: 46,
      },
    ],
    notes: ['  Late work is  not accepted. ', 7],
  })
  assert.ok(cleaned)
  assert.deepEqual(
    cleaned.components.map((c) => [c.id, c.kind, c.weight, c.count, c.dropLowest, c.exemptTo]),
    [
      ['quizzes', 'quiz', 10, 3, 2, null],
      ['quizzes-2', 'other', 20, null, 0, null],
      ['midterm', 'other', 30, null, 0, 'final'],
      ['final', 'other', 40, null, 0, null],
    ],
  )
  assert.deepEqual(cleaned.components[1].keywords, ['q'])
  assert.deepEqual(cleaned.alternatives, [
    { name: 'Exam heavy', weights: [{ component: 'final', weight: 70 }] },
  ])
  assert.deepEqual(cleaned.requirements[0].components, ['midterm', 'final'])
  assert.deepEqual(cleaned.notes, ['Late work is not accepted.'])
  assert.equal(cleanScheme({ components: [] }), null)
  assert.equal(cleanScheme('nonsense'), null)
})

test('the lowest scores drop among graded work, keeping at least one', () => {
  const s = scheme({
    components: [
      component({ id: 'quizzes', weight: 20, count: 5, dropLowest: 2 }),
      component({ id: 'final', weight: 80 }),
    ],
  })
  const quizzes = {
    'learn:1': 'quizzes',
    'learn:2': 'quizzes',
    'learn:3': 'quizzes',
    'learn:9': 'final',
  }
  const one = calculate(s, [entry('1', 'Q1', 40)], quizzes)
  assert.equal(one.items[0].dropped, false)
  assert.equal(one.current, 40)
  const three = calculate(
    s,
    [entry('1', 'Q1', 40), entry('2', 'Q2', 90), entry('3', 'Q3', 60)],
    quizzes,
  )
  assert.deepEqual(
    three.items.filter((i) => i.dropped).map((i) => i.name),
    ['Q1', 'Q3'],
  )
  const quiz = three.components.find((c) => c.id === 'quizzes')
  assert.equal(quiz?.average, 90)
  // Five slots, two dropped: three count, so one graded quiz is a third of the 20%.
  assert.equal(quiz?.counted, 6.67)
  assert.equal(three.current, 90)
  assert.equal(three.remaining, 93.33)
  assert.equal(three.final, null)
})

test('excused items move their weight where the outline says', () => {
  const s = scheme({
    components: [
      component({ id: 'assignments', weight: 20, count: 4 }),
      component({ id: 'midterm', weight: 30, count: 1, exemptTo: 'final' }),
      component({ id: 'final', weight: 50, count: 1 }),
    ],
  })
  const entries = [
    entry('1', 'A1', 80),
    entry('2', 'A2', 100),
    entry('3', 'Midterm', null),
    entry('4', 'Final', 70),
  ]
  const matches = {
    'learn:1': 'assignments',
    'learn:2': 'assignments',
    'learn:3': 'midterm',
    'learn:4': 'final',
  }
  const overrides = cleanOverrides({
    items: { 'learn:3': { exempt: true }, 'learn:2': { exempt: true } },
  })
  const r = calculate(s, entries, matches, overrides)
  const byId = Object.fromEntries(r.components.map((c) => [c.id, c]))
  assert.equal(byId.midterm.weight, 0)
  assert.equal(byId.final.weight, 80)
  // A2 is excused within assignments, so its share spreads over the other three.
  assert.equal(byId.assignments.slots, 3)
  assert.equal(byId.assignments.counted, 6.67)
  assert.equal(r.current, Math.round(((0.8 * (20 / 3) + 0.7 * 80) / (80 + 20 / 3)) * 10000) / 100)
})

test('the best alternative weighting counts, and a missed requirement caps the grade', () => {
  const s = scheme({
    components: [
      component({ id: 'work', weight: 50, count: 1 }),
      component({ id: 'midterm', weight: 20, count: 1 }),
      component({ id: 'final', weight: 30, count: 1 }),
    ],
    alternatives: [
      {
        name: 'Final replaces midterm',
        weights: [
          { component: 'midterm', weight: 0 },
          { component: 'final', weight: 50 },
        ],
      },
    ],
    requirements: [
      { description: 'Pass exams', components: ['midterm', 'final'], minimum: 50, capTo: 46 },
    ],
  })
  const matches = { 'learn:1': 'work', 'learn:2': 'midterm', 'learn:3': 'final' }
  const good = calculate(
    s,
    [entry('1', 'Work', 100), entry('2', 'MT', 20), entry('3', 'Final', 90)],
    matches,
  )
  assert.equal(good.scheme, 'Final replaces midterm')
  assert.equal(good.final, 95)
  assert.deepEqual(
    good.alternatives.map((a) => a.final),
    [81, 95],
  )
  const forced = calculate(
    s,
    [entry('1', 'Work', 100), entry('2', 'MT', 20), entry('3', 'Final', 90)],
    matches,
    { ...emptyOverrides(), scheme: 'main' },
  )
  assert.equal(forced.scheme, 'main')
  const failed = calculate(
    s,
    [entry('1', 'Work', 100), entry('2', 'MT', 30), entry('3', 'Final', 30)],
    matches,
  )
  assert.equal(failed.requirements[0].met, false)
  assert.equal(failed.final, 46)
})

test('overrides reassign items, add what-if scores and change component settings', () => {
  const s = scheme({
    components: [
      component({ id: 'labs', weight: 40, count: 2 }),
      component({ id: 'exam', weight: 60, count: 1 }),
    ],
  })
  const entries = [entry('1', 'Lab 1', 50), entry('2', 'Survey', 100), entry('3', 'Exam', null)]
  const matches = { 'learn:1': 'labs', 'learn:2': 'labs', 'learn:3': 'exam' }
  const overrides = cleanOverrides({
    items: {
      'learn:2': { component: null },
      'learn:3': { score: 80 },
      'bogus id': { exempt: true },
      'learn:4': { component: 'Not A Slug!' },
    },
    components: { labs: { weight: 20, dropLowest: '1' }, exam: { weight: 900 } },
    scheme: 'main',
  })
  assert.deepEqual(Object.keys(overrides.items), ['learn:2', 'learn:3'])
  assert.deepEqual(overrides.components, { labs: { weight: 20, dropLowest: 1 } })
  const r = calculate(s, entries, matches, overrides)
  const survey = r.items.find((i) => i.id === 'learn:2')
  assert.equal(survey?.component, null)
  assert.equal(survey?.matchedBy, 'you')
  assert.equal(r.items.find((i) => i.id === 'learn:3')?.whatIf, true)
  assert.deepEqual(r.unmatched, [])
  // Labs now 20 of 80: one lab graded of one kept slot (two slots, one dropped).
  const labs = r.components.find((c) => c.id === 'labs')
  assert.equal(labs?.weight, 25)
  assert.equal(labs?.counted, 25)
  // Lab 2 is still to come, so there is no final grade yet.
  assert.equal(r.secured, 72.5)
  assert.equal(r.current, 72.5)
  assert.equal(r.final, null)
})

test('keywords match gradebook names when no model has', () => {
  const components = [
    component({ id: 'assignments', name: 'Assignments', keywords: ['assignment', 'a'] }),
    component({ id: 'quizzes', name: 'Quizzes', keywords: ['quiz', 'q'] }),
    component({ id: 'midterm', name: 'Midterm', keywords: ['midterm', 'mt'] }),
    component({ id: 'final', name: 'Final exam', kind: 'exam', keywords: [] }),
  ]
  const match = (name: string, category: string | null = null) =>
    keywordMatch(entry('1', name, null, { category }), components)
  assert.equal(match('A3'), 'assignments')
  assert.equal(match('Assignment 10 - Graphs'), 'assignments')
  assert.equal(match('Quiz 4 (Online)'), 'quizzes')
  assert.equal(match('Week 2', 'Quizzes'), 'quizzes')
  assert.equal(match('MT1'), 'midterm')
  assert.equal(match('Final Exam'), 'final')
  assert.equal(match('Attendance'), null)
  assert.equal(match('a'), null)
})

test('Crowdmark assessments that LEARN also lists are recognized', () => {
  assert.ok(sameAssessment('Midterm 1', 'Fall 2026 STAT 231 Midterm 1'))
  assert.ok(sameAssessment('Assignment 2', 'assignment 2'))
  assert.ok(!sameAssessment('Assignment 1', 'Assignment 10'))
  assert.ok(!sameAssessment('Quiz', 'Quiz 3'))
  assert.ok(sameAssessment('Midterm Exam', 'Fall 2026 CS 245 Midterm'))
  assert.ok(sameAssessment('Final Exam', 'Final'))
  assert.ok(!sameAssessment('Final Exam', 'Final Project'))
  assert.ok(!sameAssessment('Test 1', 'Fall 2026 MATH 235 Test 2'))
  assert.ok(!sameAssessment('Midterm Exam', 'Midterm 2'))
})

test('outline pages become readable text and their links are recognized', () => {
  const html = `<html><head><title>STAT 231 &ndash; Outline</title><style>x{}</style></head><body>
    <nav>Menu</nav><main><h2>Assessments</h2><table><tr><th>Assessment</th><th>Weight</th></tr>
    <tr><td>Quizzes (best 8 of 10)</td><td>10%</td></tr><tr><td>Final&nbsp;exam</td><td>50%</td></tr></table>
    <ul><li>Late work: &#8722;10%/day</li></ul><script>alert(1)</script></main></body></html>`
  const text = outlineText(html)
  assert.match(text, /^## Assessments$/m)
  assert.match(text, /^Quizzes \(best 8 of 10\) \| 10%$/m)
  assert.match(text, /^Final exam \| 50%$/m)
  assert.match(text, /^• Late work: −10%\/day$/m)
  assert.doesNotMatch(text, /Menu|alert|x\{\}/)
  assert.equal(outlineCode('https://outline.uwaterloo.ca/viewer/view/ngaetm'), 'ngaetm')
  assert.equal(outlineCode('https://outline.uwaterloo.ca/author/'), null)
  assert.equal(outlineCode('https://evil.example/viewer/view/ngaetm'), null)
  assert.deepEqual(
    searchResults(
      '<a href="/viewer/view/abc123">STAT 231 <b>Fall 2026</b></a><a href="/viewer/view/abc123">dup</a>',
    ),
    [{ code: 'abc123', label: 'STAT 231 Fall 2026' }],
  )
})

test('the model client moves past free-limit errors and reads fenced JSON', async () => {
  const asked: string[] = []
  const fetch = (async (_url: string, init: RequestInit) => {
    const { model } = JSON.parse(String(init.body))
    asked.push(model)
    if (model === 'one')
      return Response.json(
        { type: 'error', error: { type: 'FreeUsageLimitError' } },
        { status: 429 },
      )
    return Response.json({
      choices: [{ message: { content: 'Here:\n```json\n{"ok":true}\n```' } }],
    })
  }) as typeof globalThis.fetch
  const model = openCodeModel({ key: 'k', models: ['one', 'two'], fetch })
  assert.deepEqual(await model.json({ name: 'x', system: '', user: '', schema: {} }), {
    value: { ok: true },
    model: 'two',
  })
  assert.deepEqual(asked, ['one', 'two'])

  const limited = openCodeModel({
    key: 'k',
    models: ['one'],
    fetch: (async () =>
      Response.json(
        { error: { type: 'FreeUsageLimitError' } },
        { status: 429 },
      )) as typeof globalThis.fetch,
  })
  await assert.rejects(limited.json({ name: 'x', system: '', user: '', schema: {} }), {
    code: 'model_unavailable',
    retryAfter: 1800,
  })
  await assert.rejects(
    openCodeModel({ key: undefined }).json({ name: 'x', system: '', user: '', schema: {} }),
    {
      code: 'model_not_configured',
    },
  )
  assert.deepEqual(parseJson('{"a":1} trailing'), { a: 1 })
})

// A stand-in for Playwright's APIRequestContext: answers by URL and records every request.
function site(pages: Record<string, { status: number; location?: string; body?: string }>) {
  const requested: string[] = []
  const context = {
    request: {
      async get(url: string) {
        requested.push(url)
        const key = Object.keys(pages)
          .sort((a, b) => b.length - a.length)
          .find((k) => url.startsWith(k))
        const page = key ? pages[key] : { status: 404 }
        return {
          status: () => page.status,
          headers: () => (page.location ? { location: page.location } : {}),
          text: async () => page.body ?? '',
          dispose: async () => {},
        }
      },
    },
  }
  return { context: context as never, requested }
}
const sso = 'https://sso-4ccc589b.sso.duosecurity.com/oidc/CLIENT'
const redirecting = (to: string) =>
  `<title>Redirecting...</title><div data-redirect-url="${to.replace(/&/g, '&amp;')}" data-redirect-method="GET"></div><script src="/static/redirect.js"></script>`

test('the outline sign-in follows only redirects and stops before any login or Duo page', async () => {
  const silent = site({
    'https://outline.uwaterloo.ca/viewer/': { status: 302, location: '/oidc/login/?next=/viewer/' },
    'https://outline.uwaterloo.ca/oidc/login/': {
      status: 302,
      location: `${sso}/authorize?state=s`,
    },
    [`${sso}/authorize`]: { status: 200, body: redirecting(`${sso}/authorize_complete?a=1&b=2`) },
    [`${sso}/authorize_complete`]: {
      status: 302,
      location: 'https://outline.uwaterloo.ca/oidc/duo/callback/?code=c',
    },
    'https://outline.uwaterloo.ca/oidc/duo/callback/': { status: 302, location: '/viewer/done' },
    'https://outline.uwaterloo.ca/viewer/done': { status: 200 },
  })
  assert.equal((await outlineSignIn(silent.context)).status, 'ready')
  assert.ok(silent.requested.includes(`${sso}/authorize_complete?a=1&b=2`))

  const login = site({
    'https://outline.uwaterloo.ca/viewer/': { status: 302, location: `${sso}/authorize` },
    [`${sso}/authorize`]: { status: 200, body: redirecting(`${sso}/authorize_complete`) },
    [`${sso}/authorize_complete`]: {
      status: 302,
      location: 'https://uwaterloo.login.duosecurity.com/email_first?x=1',
    },
  })
  const stopped = await outlineSignIn(login.context)
  assert.equal(stopped.status, 'outline_sign_in_required')
  assert.equal(stopped.steps.at(-1), 'stop uwaterloo.login.duosecurity.com/email_first')
  assert.ok(!login.requested.some((url) => url.includes('login.duosecurity.com')))

  for (const prompt of [
    'https://api-4ccc589b.duosecurity.com/frame/v4/auth/prompt',
    'https://adfs.uwaterloo.ca/adfs/ls/',
  ]) {
    const duo = site({ 'https://outline.uwaterloo.ca/viewer/': { status: 302, location: prompt } })
    assert.equal((await outlineSignIn(duo.context)).status, 'outline_sign_in_required')
    assert.deepEqual(duo.requested, ['https://outline.uwaterloo.ca/viewer/'])
  }
  // A page that would post somewhere is described, not submitted.
  const post = site({
    'https://outline.uwaterloo.ca/viewer/': { status: 302, location: `${sso}/authorize` },
    [`${sso}/authorize`]: {
      status: 200,
      body: '<form method="post" action="/oidc/CLIENT/x"><input type="password" name="p"></form>',
    },
  })
  const described = await outlineSignIn(post.context)
  assert.match(
    described.steps.at(-1) ?? '',
    /forms: post sso-4ccc589b\.sso\.duosecurity\.com\/oidc\/CLIENT\/x \[password:p\]/,
  )
  assert.equal(post.requested.length, 2)
  assert.deepEqual(
    scriptRedirect('<div data-redirect-url="/a?b=1&amp;c=2" data-redirect-method="post">'),
    {
      url: '/a?b=1&c=2',
      method: 'POST',
    },
  )
})

test('an outline sign-in that needs Duo blocks further VM starts until cleared', async () => {
  const store = memoryStore()
  let calls = 0
  const session = new OutlineSession({
    store,
    secret: 's'.repeat(40),
    refresher: {
      async refresh() {
        calls++
        return calls === 1
          ? { code: 'outline_sign_in_required' }
          : { cookies: [{ name: 'sessionid', value: 'abc' }] }
      },
    },
  })
  await assert.rejects(session.refresh(), { code: 'outline_sign_in_required', status: 409 })
  await assert.rejects(session.refresh(), { code: 'outline_sign_in_required' })
  assert.equal(calls, 1)
  assert.ok(await store.get(keys.blocked))
  await session.clear()
  const record = await session.refresh()
  assert.equal(record.cookie, 'sessionid=abc')
  assert.equal(calls, 2)
  assert.equal((await session.get())?.cookie, 'sessionid=abc')
})

// A course with LEARN grades and no Crowdmark, served by fakes.
function course({ model }: { model: Model }) {
  clearCache()
  const documents = memoryDocuments()
  const store = memoryStore()
  const items = [
    { Id: 1, Name: 'Quiz 1', CategoryId: 10, MaxPoints: 10, GradeType: 'Numeric' },
    { Id: 2, Name: 'Quiz 2', CategoryId: 10, MaxPoints: 10, GradeType: 'Numeric' },
    { Id: 3, Name: 'Final Exam', CategoryId: 0, MaxPoints: 100, GradeType: 'Numeric' },
  ]
  const values = [
    {
      GradeObjectIdentifier: '1',
      GradeObjectName: 'Quiz 1',
      PointsNumerator: 6,
      PointsDenominator: 10,
    },
    {
      GradeObjectIdentifier: '2',
      GradeObjectName: 'Quiz 2',
      PointsNumerator: 9,
      PointsDenominator: 10,
    },
  ]
  const learn = {
    optional: async (path: string, fallback = null) => {
      if (path.endsWith('/grades/')) return items
      if (path.endsWith('/myGradeValues/')) return values
      if (path.endsWith('/grades/categories/')) return [{ Id: 10, Name: 'Quizzes', Weight: 20 }]
      if (path.endsWith('/content/toc'))
        return {
          Modules: [
            {
              Title: 'Info',
              Modules: [],
              Topics: [
                {
                  TopicId: 5,
                  Title: 'Outline',
                  TypeIdentifier: 'Link',
                  Url: 'https://outline.uwaterloo.ca/viewer/view/abc123',
                },
              ],
            },
          ],
        }
      return fallback
    },
    paged: async () => {
      throw new Error('no crowdmark here')
    },
  }
  const outline = {
    page: async () => ({
      url: '',
      html: `<title>MATH 999</title><main>${'<p>Quizzes 20%, lowest dropped. Final exam 80%.</p>'.repeat(10)}</main>`,
    }),
    search: async () => [],
  }
  const res = response()
  const ctx = (method = 'GET', body?: unknown, query = '') =>
    ({
      learn,
      crowdmark: { json: async () => ({}) },
      outline,
      documents,
      store,
      model,
      req: request({ method, body }),
      res,
      params: { ou: '42' },
      query: new URLSearchParams(query),
      rawPath: '',
      rawSearch: '',
      now: () => Date.parse('2026-12-16T12:00:00Z'),
    }) as unknown as Ctx
  return { ctx, documents, store }
}

test('the course grade reads the outline once and matches only new items', async () => {
  const requests: string[] = []
  const model: Model = {
    async json<T>({ name, user }: { name: string; user: string }) {
      requests.push(name)
      if (name === 'grading_scheme') {
        assert.match(user, /Quizzes 20%/)
        return {
          model: 'big-pickle',
          value: {
            course: 'MATH 999',
            components: [
              {
                id: 'quizzes',
                name: 'Quizzes',
                kind: 'quiz',
                weight: 20,
                count: null,
                dropLowest: 1,
                weighting: 'equal',
                exemptTo: null,
                keywords: ['quiz'],
                quote: 'Quizzes 20%',
              },
              {
                id: 'final',
                name: 'Final exam',
                kind: 'exam',
                weight: 80,
                count: 1,
                dropLowest: 0,
                weighting: 'equal',
                exemptTo: null,
                keywords: ['final'],
                quote: 'Final exam 80%',
              },
            ],
            alternatives: [],
            requirements: [],
            notes: [],
          } as T,
        }
      }
      const ids = JSON.parse(user).items.map((i: { id: string }) => i.id)
      return {
        model: 'big-pickle',
        value: {
          matches: ids.map((id: string) => ({
            item: id,
            component: id === 'learn:3' ? 'final' : 'quizzes',
          })),
        } as T,
      }
    },
  }
  const { ctx, documents } = course({ model })
  const first = json({ body: await handlers.courseGrade(ctx()) })
  assert.equal(first.status, 'ready')
  assert.equal(first.outline.code, 'abc123')
  assert.equal(first.outline.source, 'link')
  assert.equal(first.parsedBy, 'big-pickle')
  // Two quizzes, the lower one dropped: 90% on 20% of the grade.
  assert.equal(first.result.current, 90)
  assert.equal(first.result.secured, 18)
  assert.deepEqual(requests, ['grading_scheme', 'matches'])
  assert.ok(documents.data.has('grading/42/scheme.json'))

  const again = json({ body: await handlers.courseGrade(ctx()) })
  assert.equal(again.result.current, 90)
  assert.deepEqual(requests, ['grading_scheme', 'matches'])

  const saved = json({
    body: await handlers.courseGradeOverrides(ctx('PUT', { items: { 'learn:3': { score: 50 } } })),
  })
  assert.equal(saved.overrides.items['learn:3'].score, 50)
  assert.equal(saved.result.final, 58)
  assert.deepEqual(requests, ['grading_scheme', 'matches'])
})

test('without a model the course grade still answers, with the gradebook and a reason', async () => {
  const model: Model = {
    async json() {
      throw new ApiError('model_unavailable', 503, 'Limit', 1800)
    },
  }
  const { ctx, store } = course({ model })
  const res = json({ body: await handlers.courseGrade(ctx()) })
  assert.equal(res.status, 'model_unavailable')
  assert.equal(res.error.retryAfter, 1800)
  assert.equal(res.outlineUrl, 'https://outline.uwaterloo.ca/viewer/view/abc123')
  assert.equal(res.items.length, 3)
  assert.ok(await store.get('dwo:grading:model-cooldown'))

  const pasted = (await handlers
    .outlineSet(ctx('PUT', { text: 'short' }))
    .catch((e) => e)) as Error & { code: string }
  assert.equal(pasted.code, 'invalid_request')
})

test('the browser may change course-grade settings but nothing else', () => {
  const query = new URLSearchParams()
  assert.ok(workspaceRead('GET', '/courses/1/course-grade', query))
  assert.ok(workspaceRead('PUT', '/courses/1/course-grade/overrides', query))
  assert.ok(workspaceRead('POST', '/courses/1/course-grade/refresh', query))
  assert.ok(workspaceRead('PUT', '/courses/1/outline', query))
  assert.ok(workspaceRead('DELETE', '/courses/1/outline', query))
  assert.ok(!workspaceRead('DELETE', '/outline/session', query))
  assert.ok(!workspaceRead('GET', '/outline/session', query))
  assert.ok(!workspaceRead('POST', '/session/refresh', query))
  assert.ok(!workspaceRead('DELETE', '/session', query))
  assert.ok(!workspaceRead('PUT', '/courses/1/grades', query))
})

test('JSON bodies are read from Vercel and from a plain Node stream', async () => {
  const { readJson } = await import('../lib/http.ts')
  assert.deepEqual(await readJson(request({ body: { a: 1 } })), { a: 1 })
  const { Readable } = await import('node:stream')
  const stream = Object.assign(Readable.from([Buffer.from('{"b":'), Buffer.from('2}')]), {
    body: undefined,
  })
  assert.deepEqual(await readJson(stream as never), { b: 2 })
  assert.equal(json({ body: 1 }), 1)
})

test('Claude reads JSON with structured outputs and reports failures by kind', async () => {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = []
  const reply = (message: Partial<Anthropic.Message>) => ({
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        sent.push(params)
        return message
      },
    },
  })
  const request = { name: 'x', system: 'sys', user: 'outline', schema: { type: 'object' } }
  const ok = claudeModel({
    key: 'k',
    client: reply({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{"a":1}', citations: null }],
    }) as never,
  })
  assert.deepEqual(await ok.json(request), { value: { a: 1 }, model: 'claude-haiku-5-5' })
  assert.equal(sent[0].model, 'claude-haiku-5-5')
  assert.deepEqual(sent[0].output_config?.format, {
    type: 'json_schema',
    schema: { type: 'object' },
  })

  const cut = claudeModel({
    key: 'k',
    client: reply({ stop_reason: 'max_tokens', content: [] }) as never,
  })
  await assert.rejects(cut.json(request), (e: ApiError) => e.code === 'model_failed')

  const busy = claudeModel({
    key: 'k',
    client: {
      messages: {
        create: async () => {
          throw new Anthropic.RateLimitError(429, undefined, 'busy', new Headers())
        },
      },
    } as never,
  })
  await assert.rejects(
    busy.json(request),
    (e: ApiError) => e.code === 'model_unavailable' && e.status === 503,
  )
  await assert.rejects(
    claudeModel({ key: undefined }).json(request),
    (e: ApiError) => e.code === 'model_not_configured',
  )
})

test('the gradebook lists each assessment once, with its LEARN grade and Crowdmark paper', () => {
  const learnItem = (id: number, name: string, score: unknown = null) => ({
    id,
    name,
    categoryId: null,
    type: 'Numeric',
    maxPoints: 100,
    weight: 10,
    bonus: false,
    excluded: false,
    description: null,
    score,
  })
  const assessment = (id: string, title: string, percent: number | null) => ({
    id,
    slug: `${id}-slug`,
    title,
    kind: 'test',
    status: percent === null ? 'pending' : 'graded',
    percent,
    due: null,
    submittedAt: null,
    gradedAt: percent === null ? null : '2026-11-01T00:00:00.000Z',
    locked: false,
    resultId: percent === null ? null : `${id}-result`,
    crowdmarkUrl: null,
  })
  const learn = {
    available: true,
    final: null,
    categories: [],
    learnUrl: '',
    items: [learnItem(1, 'Midterm 1'), learnItem(2, 'Assignment 1')],
  }
  const { items, available } = mergeGradebook(
    learn as never,
    [
      assessment('a', 'Fall 2026 STAT 231 Midterm 1', 82.5),
      assessment('b', 'Fall 2026 STAT 231 Bonus Quiz', null),
    ] as never,
  )
  assert.equal(available, true)
  assert.deepEqual(
    items.map((i) => [i.key, i.name, i.score?.percent ?? null, i.paper?.resultId ?? null]),
    [
      ['learn:1', 'Midterm 1', 82.5, 'a-result'],
      ['learn:2', 'Assignment 1', null, null],
      ['crowdmark:b', 'Bonus Quiz', null, null],
    ],
  )
})

test('every item the outline still expects can take a simulated score', () => {
  const s = scheme({
    components: [
      component({ id: 'quizzes', weight: 40, count: 3 }),
      component({ id: 'final', name: 'Final exam', weight: 60, count: 1 }),
    ],
  })
  const entries = [entry('1', 'Quiz 1', 80)]
  const matches = { 'learn:1': 'quizzes' }
  const plain = calculate(s, entries, matches)
  assert.deepEqual(
    plain.items.filter((i) => i.future).map((i) => [i.id, i.name, i.percent]),
    [
      ['future:quizzes:2', 'quizzes 2', null],
      ['future:quizzes:3', 'quizzes 3', null],
      ['future:final:1', 'Final exam', null],
    ],
  )
  assert.equal(plain.remaining, 86.67)
  const overrides = cleanOverrides({
    items: { 'future:final:1': { score: 70 }, 'future:quizzes:2': { score: 90 }, 'future:x': {} },
  })
  assert.deepEqual(Object.keys(overrides.items), ['future:final:1', 'future:quizzes:2'])
  const simulated = calculate(s, entries, matches, overrides)
  assert.deepEqual(simulated.components.find((c) => c.id === 'final')?.items, ['future:final:1'])
  // Quizzes 85% over two of three, final 70%: 22.67 + 42 of 96.67 graded.
  assert.equal(simulated.secured, 64.67)
  assert.equal(simulated.remaining, 13.33)
})

test('an item split in two parts counts once, by points', () => {
  const s = scheme({ components: [component({ id: 'assignments', weight: 100, count: 2 })] })
  const entries = [
    entry('1', 'Assignment 1', 50),
    { ...entry('2', 'Assignment 2 (Questions 1-4)', 90), points: 54, max: 60 },
    { ...entry('3', 'Assignment 2 (Question 5)', 0), points: 0, max: 40 },
  ]
  const matches = { 'learn:1': 'assignments', 'learn:2': 'assignments', 'learn:3': 'assignments' }
  // Kept apart, three items share two slots' weight.
  const apart = cleanOverrides({ items: { 'learn:3': { with: null } } })
  assert.deepEqual(apart.items, { 'learn:3': { with: null } })
  assert.equal(calculate(s, entries, matches, apart).components[0].slots, 3)
  // The names say they're pieces of Assignment 2, so they count as one without being told.
  const named = calculate(s, entries, matches)
  assert.equal(named.components[0].slots, 2)
  assert.equal(named.items.find((i) => i.id === 'learn:3')?.partByName, true)
  assert.equal(named.final, 52)
  // Combining by hand works for names that don't say so.
  const renamed = entries.map((e) => (e.id === 'learn:3' ? { ...e, name: 'Bonus question' } : e))
  assert.equal(calculate(s, renamed, matches).components[0].slots, 3)
  const overrides = cleanOverrides({
    items: { 'learn:3': { with: 'learn:2' }, 'learn:1': { with: 'learn:1' } },
  })
  assert.deepEqual(overrides.items, { 'learn:3': { with: 'learn:2' } })
  const r = calculate(s, renamed, matches, overrides)
  const [c] = r.components
  assert.equal(c.slots, 2)
  assert.deepEqual(c.items, ['learn:1', 'learn:2', 'learn:3'])
  const whole = r.items.find((i) => i.id === 'learn:2')
  assert.deepEqual(
    [whole?.points, whole?.max, whole?.percent, whole?.parts],
    [54, 100, 54, ['learn:3']],
  )
  assert.equal(r.items.find((i) => i.id === 'learn:3')?.partOf, 'learn:2')
  // (50 + 54) / 2
  assert.equal(r.final, 52)
  assert.equal(r.items.filter((i) => i.future).length, 0)
})

test('weight moved by hand goes onto the chosen item alone', () => {
  const s = scheme({
    components: [
      component({ id: 'quizzes', weight: 20, count: 4 }),
      component({ id: 'midterm', weight: 30, count: 1 }),
      component({ id: 'final', weight: 50, count: 1 }),
    ],
  })
  const entries = [
    entry('1', 'Quiz 1', 80),
    entry('2', 'Quiz 2', 0),
    entry('3', 'Quiz 3', 90),
    entry('4', 'Quiz 4', 100),
    entry('5', 'Midterm', 70),
  ]
  const matches = {
    'learn:1': 'quizzes',
    'learn:2': 'quizzes',
    'learn:3': 'quizzes',
    'learn:4': 'quizzes',
    'learn:5': 'midterm',
  }
  const overrides = cleanOverrides({
    items: {
      'learn:2': { moveTo: 'future:final:1' },
      'learn:3': { moveTo: 'learn:3' },
    },
  })
  assert.deepEqual(overrides.items, { 'learn:2': { moveTo: 'future:final:1' } })
  const r = calculate(s, entries, matches, overrides)
  const quiz = r.items.find((i) => i.id === 'learn:2')
  assert.deepEqual([quiz?.exempt, quiz?.movedTo], [true, 'future:final:1'])
  assert.deepEqual(r.moves, [
    { from: 'learn:2', to: 'future:final:1', weight: 5, counted: 0, earned: 0 },
  ])
  const quizzes = r.components.find((c) => c.id === 'quizzes')
  assert.deepEqual([quizzes?.weight, quizzes?.slots], [15, 3])
  // Quizzes 90% of 15, midterm 70% of 30, of 45 graded.
  assert.equal(r.current, 76.67)
  assert.equal(r.remaining, 55)
  // The final at 60% counts for 50 + 5.
  const simulated = calculate(s, entries, matches, {
    ...overrides,
    items: { ...overrides.items, 'future:final:1': { score: 60 } },
  })
  assert.equal(simulated.final, 67.5)
  assert.equal(simulated.moves[0].earned, 3)
  // Weight can't move onto an item that moved its own, so neither moves.
  const circle = calculate(s, entries, matches, {
    ...overrides,
    items: { 'learn:1': { moveTo: 'learn:5' }, 'learn:5': { moveTo: 'learn:1' } },
  })
  assert.deepEqual(circle.moves, [])
  assert.equal(circle.items.filter((i) => i.exempt).length, 0)
})

test('only names that say they are a piece of an assessment count as pieces', () => {
  const cases: [string, string | null][] = [
    ['Assignment 5 (Questions 1-4)', 'assignment 5'],
    ['Assignment 5 (Question 5)', 'assignment 5'],
    ['Quiz 3 (Q1)', 'quiz 3'],
    ['Lab 3 (Part 2)', 'lab 3'],
    ['Project - Part B', 'project'],
    ['Assignment 5', null],
    ['Midterm (Section 001)', null],
    ['Assignment 2 (late)', null],
    ['Test 1', null],
  ]
  for (const [name, base] of cases) assert.equal(pieceOf(name), base, name)
})

test('pairings set by hand override pairing by name', () => {
  const item = (id: number, name: string) => ({
    id,
    name,
    categoryId: null,
    type: 'Numeric',
    maxPoints: 100,
    weight: 10,
    bonus: false,
    excluded: false,
    description: null,
    score: null,
  })
  const assessment = (id: string, title: string) => ({
    id,
    slug: id,
    title,
    kind: 'test',
    status: 'pending',
    percent: null,
    due: null,
    submittedAt: null,
    gradedAt: null,
    locked: false,
    resultId: null,
    crowdmarkUrl: null,
  })
  const learn = {
    available: true,
    final: null,
    categories: [],
    learnUrl: '',
    items: [item(1, 'Midterm'), item(2, 'Term Test')],
  }
  const list = [assessment('a', 'Midterm'), assessment('b', 'Written Exam')]
  const pairs = (links = {}) =>
    mergeGradebook(learn as never, list as never, links).items.map((i) => [
      i.key,
      i.paper?.id ?? null,
    ])
  assert.deepEqual(pairs(), [
    ['learn:1', 'a'],
    ['learn:2', null],
    ['crowdmark:b', 'b'],
  ])
  // "Written Exam" is the term test; the midterm is kept apart from its namesake.
  assert.deepEqual(pairs({ b: 2, a: null }), [
    ['learn:1', null],
    ['learn:2', 'b'],
    ['crowdmark:a', 'a'],
  ])
})
