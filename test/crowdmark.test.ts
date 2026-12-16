import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCrowdmark } from '../lib/crowdmark/client.ts'
import { codesOf, matchCourse, termFromCode } from '../lib/crowdmark/match.ts'
import * as n from '../lib/crowdmark/normalize.ts'
import { type CrowdmarkError, CrowdmarkSession, keys } from '../lib/crowdmark/session.ts'
import { memoryStore } from '../lib/store.ts'

const secret = 's'.repeat(40)
const cm = 'https://app.crowdmark.com'
const learnToken =
  'https://learn.uwaterloo.ca/d2l/auth/api/token?x_a=a&x_b=b&x_target=https%3A%2F%2Fapp.crowdmark.com%2Fconnect'

const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({ location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status: 302, headers })
}

// The four hops seen on 2026-12-16, with the cookies Crowdmark sets along the way.
function crowdmarkSite({ authenticated = true, back = `${cm}/connect?x_a=1&x_b=2&x_c=3` } = {}) {
  const seen: { url: string; cookie: string | null }[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const cookie = (init?.headers as Record<string, string> | undefined)?.cookie ?? null
    seen.push({ url, cookie })
    if (url === `${cm}/sign-in/waterloo`) {
      return new Response('<a class="btn" href="/auth/ZjU5NjI4OTllYmRj">Sign in with LEARN</a>', {
        headers: { 'set-cookie': 'cm_session_id=anon; path=/; HttpOnly; secure' },
      })
    }
    if (url.startsWith(`${cm}/auth/`)) return redirect(learnToken, ['cm_session_id=state; path=/'])
    if (url.startsWith(`${cm}/connect`)) {
      return redirect(`${cm}/`, [
        'cm_uuid=u123; path=/',
        'cm_session_id=signed%2Bin; path=/',
        'other=x',
      ])
    }
    if (url === `${cm}/api/v2/session`) {
      return Response.json({
        data: { attributes: { 'is-authenticated': authenticated && cookie?.includes('signed') } },
      })
    }
    return new Response('unexpected', { status: 500 })
  }
  const learned: string[] = []
  const learn = {
    request: async (path: string) => {
      learned.push(path)
      return redirect(back)
    },
  }
  return { fetch: fetch as typeof globalThis.fetch, learn, seen, learned }
}

test('signs in to Crowdmark through LEARN and keeps only its session cookies', async () => {
  const site = crowdmarkSite()
  const store = memoryStore()
  const session = new CrowdmarkSession({ store, secret, learn: site.learn, fetch: site.fetch })
  const record = await session.refresh()
  assert.equal(record.cookie, 'cm_session_id=signed%2Bin; cm_uuid=u123')
  assert.deepEqual(site.learned, [new URL(learnToken).pathname + new URL(learnToken).search])
  // The LEARN cookies never go to Crowdmark: LEARN is only reached through the LEARN client.
  assert.ok(site.seen.every((s) => s.url.startsWith(cm)))
  assert.equal(
    site.seen.find((s) => s.url.startsWith(`${cm}/connect`))?.cookie,
    'cm_session_id=state',
  )
  assert.ok(await store.get(keys.session))
  assert.deepEqual(await session.get(), record)
})

test('refuses a Crowdmark sign-in that leaves the expected hosts or is not accepted', async () => {
  for (const [options, code] of [
    [{ back: 'https://evil.example/connect' }, 'crowdmark_sign_in_failed'],
    [{ back: `${cm}/elsewhere` }, 'crowdmark_sign_in_failed'],
    [{ authenticated: false }, 'crowdmark_sign_in_failed'],
  ] as const) {
    const site = crowdmarkSite(options)
    const session = new CrowdmarkSession({
      store: memoryStore(),
      secret,
      learn: site.learn,
      fetch: site.fetch,
    })
    await assert.rejects(session.refresh(), (e: CrowdmarkError) => e.code === code)
  }
  const consent = crowdmarkSite()
  consent.learn.request = async () => new Response('<form>Allow Crowdmark?</form>')
  const session = new CrowdmarkSession({
    store: memoryStore(),
    secret,
    learn: consent.learn,
    fetch: consent.fetch,
  })
  await assert.rejects(
    session.refresh(),
    (e: CrowdmarkError) => e.code === 'crowdmark_consent_required' && e.status === 409,
  )
})

test('an expired Crowdmark session is replaced once, then reported', async () => {
  let refreshes = 0
  const session = {
    get: async () => ({ cookie: 'cm_session_id=old', obtainedAt: '' }),
    refresh: async () => {
      refreshes++
      return { cookie: 'cm_session_id=new', obtainedAt: '' }
    },
  }
  const sent: string[] = []
  const client = createCrowdmark({
    session,
    fetch: (async (_url: string, init: RequestInit) => {
      const cookie = (init.headers as Record<string, string>).cookie
      sent.push(cookie)
      return cookie.includes('old')
        ? new Response('Please sign in before continuing.', { status: 401 })
        : Response.json({ data: [] })
    }) as typeof globalThis.fetch,
  })
  assert.deepEqual(await client.json('/api/v2/student/courses'), { data: [] })
  assert.deepEqual(sent, ['cm_session_id=old', 'cm_session_id=new'])
  assert.equal(refreshes, 1)

  const rejecting = createCrowdmark({
    session,
    fetch: (async () => new Response('', { status: 401 })) as typeof globalThis.fetch,
  })
  await assert.rejects(
    rejecting.json('/api/v2/session'),
    (e: CrowdmarkError) => e.code === 'crowdmark_session_rejected',
  )
  await assert.rejects(
    client.json('https://evil.example/'),
    (e: CrowdmarkError) => e.code === 'invalid_path',
  )
})

test('LEARN courses match their Crowdmark course by code and term', () => {
  const crowdmark = [
    { id: 'cs-246-fall-2026', name: 'CS 246 (Fall 2026)' },
    { id: 'math-237-fall-2026', name: 'MATH 237 - Fall 2026' },
    { id: 'cs-136-winter-2026', name: 'CS 136 (Winter 2026)' },
    { id: 'cs-246-winter-2026', name: 'CS 246 (Winter 2026)' },
    { id: 'stat-231-special', name: 'STAT 231 Section 2' },
  ]
  const learn = (name: string, code: string, term = '1269') => ({
    id: 1,
    name,
    code,
    semester: { code: term, name: `${term} - Term` },
  })
  assert.equal(
    matchCourse(learn('CS 246 - Fall 2026', 'CS246_1269'), crowdmark)?.id,
    'cs-246-fall-2026',
  )
  assert.equal(
    matchCourse(learn('CS 246 - Winter 2026', 'CS246_1261', '1261'), crowdmark)?.id,
    'cs-246-winter-2026',
  )
  assert.equal(
    matchCourse(learn('MATH 237 - Fall 2026', 'MATH237_zcramer_1269'), crowdmark)?.id,
    'math-237-fall-2026',
  )
  assert.equal(
    matchCourse(learn('STAT 231 - Fall 2026', 'STAT231_x_1269'), crowdmark)?.id,
    'stat-231-special',
  )
  assert.equal(matchCourse(learn('MATH 235 - Fall 2026', 'MATH235_1269'), crowdmark), null)
  assert.equal(
    matchCourse(learn('Math Co-op Community', 'Math Co-op Community', 'Ongoing'), crowdmark),
    null,
  )
  assert.deepEqual(codesOf('CS 245/SE 212 - Fall 2026'), ['CS245', 'SE212'])
  assert.equal(termFromCode('1265'), 'spring-2026')
})

test('assessments report status, and results only once marks are sent', () => {
  const doc = {
    data: [
      {
        id: 'a1',
        type: 'assignments',
        attributes: {
          'marks-sent-at': '2026-12-14T14:21:00Z',
          'normalized-points': 0.8696,
          'score-uuid': 'u1',
        },
        relationships: { 'exam-master': { data: { type: 'exam-masters', id: 'quiz-10' } } },
      },
      {
        id: 'a2',
        type: 'assignments',
        attributes: {
          'submitted-at': '2026-12-07T00:00:00Z',
          due: '2026-12-09T00:00:00Z',
          'score-uuid': 'u2',
          'normalized-points': 0,
        },
        relationships: { 'exam-master': { data: { type: 'exam-masters', id: 'a-2' } } },
      },
      {
        id: 'a3',
        type: 'assignments',
        attributes: { due: '2026-10-28T00:00:00Z', 'score-uuid': 'u3' },
        relationships: { 'exam-master': { data: { type: 'exam-masters', id: 'a-1' } } },
      },
    ],
    included: [
      {
        id: 'quiz-10',
        type: 'exam-masters',
        attributes: { title: 'Quiz 10', type: 'ExamMaster::Proctored' },
      },
      {
        id: 'a-2',
        type: 'exam-masters',
        attributes: { title: 'Assignment 2', type: 'ExamMaster::AtHome' },
      },
      {
        id: 'a-1',
        type: 'exam-masters',
        attributes: { title: 'Assignment 1', type: 'ExamMaster::AtHome' },
      },
    ],
  }
  const items = n.assessments(doc, Date.parse('2026-12-16T00:00:00Z'))
  const byTitle = Object.fromEntries(items.map((a) => [a.title, a]))
  assert.deepEqual(
    [
      byTitle['Quiz 10'].status,
      byTitle['Quiz 10'].percent,
      byTitle['Quiz 10'].resultId,
      byTitle['Quiz 10'].kind,
    ],
    ['graded', 86.96, 'u1', 'test'],
  )
  assert.deepEqual(
    [byTitle['Assignment 2'].status, byTitle['Assignment 2'].resultId],
    ['submitted', null],
  )
  assert.equal(byTitle['Assignment 1'].status, 'missing')
  assert.equal(byTitle['Quiz 10'].crowdmarkUrl, `${cm}/student/assessments/quiz-10`)
})

test('a result joins scores, pages, question anchors, annotations, bubbles and class distributions', () => {
  const doc = {
    data: {
      id: 'u1',
      type: 'exams',
      attributes: { total: 20, 'total-after-penalty': 20, penalty: null },
      relationships: {
        'exam-master': { data: { id: 'quiz-10', type: 'exam-masters' } },
        'exam-questions': {
          data: [
            { id: '2', type: 'exam-questions' },
            { id: '1', type: 'exam-questions' },
          ],
        },
        'exam-pages': {
          data: [
            { id: 'p2', type: 'exam-pages' },
            { id: 'p1', type: 'exam-pages' },
          ],
        },
      },
    },
    included: [
      {
        id: 'quiz-10',
        type: 'exam-masters',
        attributes: {
          title: 'Quiz 10',
          type: 'ExamMaster::Proctored',
          'total-points': 23,
          results: [10, 20, 20, 23],
          'post-assessment-msg': ' Regrades by Friday. ',
        },
        relationships: { course: { data: { id: 'math-237-fall-2026', type: 'courses' } } },
      },
      { id: 'math-237-fall-2026', type: 'courses', attributes: { name: 'MATH 237 - Fall 2026' } },
      {
        id: 'mq1',
        type: 'exam-master-questions',
        attributes: {
          label: 'Q1',
          points: 6,
          results: [0, 5, 6],
          'anchor-x': 0.01,
          'anchor-y': 0.15,
        },
        // Crowdmark sends this id as a number here and as a string on the page.
        relationships: { 'exam-master-page': { data: { type: 'exam-master-pages', id: 5486180 } } },
      },
      {
        id: 'mq2',
        type: 'exam-master-questions',
        attributes: {
          label: 'MC',
          points: 17,
          results: [],
          'omr-answer-key': { '0': [0], '1': [3], '2': ['x', 12] },
        },
      },
      {
        id: '1',
        type: 'exam-questions',
        attributes: { label: 'Q1', sequence: 1, points: 5, 'primary-evaluation-id': 91 },
        relationships: {
          'exam-master-question': { data: { id: 'mq1', type: 'exam-master-questions' } },
        },
      },
      {
        id: '2',
        type: 'exam-questions',
        attributes: {
          label: 'MC',
          sequence: 10001,
          points: 15,
          'primary-evaluation-id': 92,
          'attempted-omr': true,
          'omr-placement': { left: 10, top: 20, width: 80, height: 60 },
        },
        relationships: {
          'exam-master-question': { data: { id: 'mq2', type: 'exam-master-questions' } },
        },
      },
      { id: '91', type: 'evaluations', attributes: { points: 5 } },
      { id: '92', type: 'evaluations', attributes: { 'omr-results': { '0': [1], '1': [3] } } },
      {
        id: 'g1',
        type: 'multiple-choice-grading',
        attributes: { grades: { '0': 0, '1': 2 } },
        relationships: { evaluation: { data: { type: 'evaluations', id: 92 } } },
      },
      {
        id: 'p1',
        type: 'exam-pages',
        attributes: {
          number: 1,
          width: 1200,
          height: 1995,
          url: 'https://assets.crowdmark.com/exam_pages/a?Expires=1',
        },
        relationships: {
          'exam-master-page': { data: { type: 'exam-master-pages', id: '5486180' } },
        },
      },
      {
        id: 'p2',
        type: 'exam-pages',
        attributes: {
          number: 2,
          width: 1200,
          height: 1995,
          url: 'javascript:alert(1)',
          'is-omr': true,
        },
      },
      {
        id: 'n1',
        type: 'annotations',
        attributes: {
          type: 'CommentAnnotation',
          points: '-1.0',
          metadata: {
            x: '34.5',
            y: '90.6',
            text: 'Should return `Student` &amp; more',
            colour: 'blue',
          },
        },
        relationships: {
          'exam-page': { data: { type: 'exam-pages', id: 'p1' } },
          'exam-question': { data: { type: 'exam-questions', id: '1' } },
        },
      },
      {
        id: 'n2',
        type: 'annotations',
        attributes: {
          type: 'PreformedAnnotation',
          metadata: { d: 'M681 1160 L695 1175 L723 1143.5', colour: 'red' },
        },
        relationships: { 'exam-page': { data: { type: 'exam-pages', id: 'p1' } } },
      },
      {
        id: 'n3',
        type: 'annotations',
        attributes: {
          type: 'FreeformAnnotation',
          metadata: { d: 'M0,0"/><script>', colour: 'red' },
        },
      },
      {
        id: 'n4',
        type: 'annotations',
        attributes: {
          type: 'BoxAnnotation',
          metadata: { x: '388', y: '616', width: '63', height: '69', colour: 'url(x)' },
        },
      },
    ],
  }
  const r = n.result(doc)
  assert.equal(r.title, 'Quiz 10')
  assert.deepEqual(r.score, {
    points: 20,
    max: 23,
    percent: 86.96,
    penalty: null,
    beforePenalty: 20,
  })
  assert.equal(r.message, 'Regrades by Friday.')
  assert.equal(r.course?.name, 'MATH 237 - Fall 2026')
  assert.deepEqual(
    r.pages.map((p) => [p.id, p.number, p.url && 'ok']),
    [
      ['p1', 1, 'ok'],
      ['p2', 2, null],
    ],
  )
  assert.deepEqual(
    r.questions.map((q) => [q.label, q.points, q.max]),
    [
      ['Q1', 5, 6],
      ['MC', 15, 17],
    ],
  )
  assert.deepEqual(r.questions[0].anchor, { pageId: 'p1', x: 0.01, y: 0.15 })
  assert.equal(r.questions[1].distribution, null)
  assert.equal(r.questions[0].omr, null)
  assert.deepEqual(r.questions[1].omr, {
    pageId: 'p2',
    frame: { left: 0.1, top: 0.2, width: 0.8, height: 0.6 },
    items: [
      { index: 0, key: [0], marked: [1], points: 0 },
      { index: 1, key: [3], marked: [3], points: 2 },
    ],
  })
  assert.ok(!('omr' in r.pages[0]), 'the sheet flag stays internal')
  assert.equal(r.distribution?.count, 4)
  assert.equal(r.distribution?.outOf, 23)
  assert.equal(r.questions[0].distribution?.outOf, 6)
  assert.equal(r.distribution?.median, 20)
  assert.equal(r.distribution?.percentile, 50)
  const [comment, stamp, box] = r.annotations
  assert.equal(r.annotations.length, 3, 'unsafe paths are dropped')
  assert.deepEqual(
    [comment.kind, comment.points, 'text' in comment && comment.text],
    ['comment', -1, 'Should return `Student` & more'],
  )
  assert.equal(stamp.kind, 'stamp')
  assert.deepEqual([box.kind, box.colour], ['box', 'red'])
})

test('distribution statistics count ties as half', () => {
  assert.deepEqual(n.stats([1, 2, 3, 4], 3), {
    count: 4,
    mean: 2.5,
    median: 2.5,
    stdev: 1.12,
    min: 1,
    max: 4,
    percentile: 62.5,
  })
  assert.equal(n.stats([], 1), null)
})
