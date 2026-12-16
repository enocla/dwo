import { type Ctx, cached, type Handler } from '../context.ts'
import { courses as learnCourses } from '../learn/routes.ts'
import { matchCourse } from './match.ts'
import * as n from './normalize.ts'

const fields = 'fields%5Bexam-masters%5D%5B%5D=type&fields%5Bexam-masters%5D%5B%5D=title'

// Current and archived Crowdmark courses, each with the LEARN course it belongs to.
async function crowdmarkCourses(ctx: Ctx) {
  return cached('crowdmark:courses', 5 * 60000, async () => {
    const [current, archived, learn] = await Promise.all([
      ctx.crowdmark.json('/api/v2/student/courses?filter%5Bis_archived%5D=false'),
      ctx.crowdmark.json('/api/v2/student/courses?filter%5Bis_archived%5D=true'),
      learnCourses(ctx),
    ])
    const list = [...n.courses(current, false), ...n.courses(archived, true)]
    const owners = new Map<string, number>()
    for (const course of learn) {
      const found = matchCourse(course, list)
      if (found && course.id !== null && !owners.has(found.id)) owners.set(found.id, course.id)
    }
    return list.map((c) => ({ ...c, learnCourseId: owners.get(c.id) ?? null }))
  })
}

async function assessmentsFor(ctx: Ctx, slug: string) {
  const doc = await ctx.crowdmark.json(
    `/api/v2/student/assignments?${fields}&filter%5Bcourse%5D=${encodeURIComponent(slug)}`,
  )
  return n.assessments(doc, ctx.now())
}

export const handlers = {
  async crowdmarkStatus(ctx) {
    const record = await ctx.crowdmarkSession.get()
    if (!record) return { status: 'missing', obtainedAt: null }
    const response = await fetch('https://app.crowdmark.com/api/v2/session', {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { cookie: record.cookie, accept: 'application/vnd.api+json' },
    })
    const data = await response.json().catch(() => null)
    const active = data?.data?.attributes?.['is-authenticated'] === true
    return { status: active ? 'active' : 'expired', obtainedAt: record.obtainedAt }
  },

  async crowdmarkForget(ctx) {
    await ctx.crowdmarkSession.clear()
    return { status: 'missing' }
  },

  async crowdmarkCourses(ctx) {
    return { items: await crowdmarkCourses(ctx) }
  },

  async crowdmarkCourse(ctx) {
    const { slug } = ctx.params
    const [list, items] = await Promise.all([crowdmarkCourses(ctx), assessmentsFor(ctx, slug)])
    return { course: list.find((c) => c.id === slug) ?? null, items }
  },

  async crowdmarkResult(ctx) {
    return n.result(await ctx.crowdmark.json(`/api/v1/student/results/${ctx.params.uuid}`))
  },

  // The Crowdmark course matched to a LEARN course, with its assessments.
  async courseCrowdmark(ctx) {
    const ou = Number(ctx.params.ou)
    const course = (await crowdmarkCourses(ctx)).find((c) => c.learnCourseId === ou) ?? null
    if (!course) return { available: false, course: null, items: [] }
    return { available: true, course, items: await assessmentsFor(ctx, course.id) }
  },
} satisfies Record<string, Handler>
