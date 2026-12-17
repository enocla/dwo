import { type Ctx, cached, type Handler } from '../context.ts'
import { ApiError, badRequest } from '../errors.ts'
import { readJson } from '../http.ts'
import { courses as learnCourses } from '../learn/routes.ts'
import { matchCourse } from './match.ts'
import * as n from './normalize.ts'

const fields = 'fields%5Bexam-masters%5D%5B%5D=type&fields%5Bexam-masters%5D%5B%5D=title'

// Current and archived Crowdmark courses, each with the LEARN course it belongs to.
export async function crowdmarkCourses(ctx: Ctx) {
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

export async function assessmentsFor(ctx: Ctx, slug: string) {
  const doc = await ctx.crowdmark.json(
    `/api/v2/student/assignments?${fields}&filter%5Bcourse%5D=${encodeURIComponent(slug)}`,
  )
  return n.assessments(doc, ctx.now())
}

// The Crowdmark course a LEARN course uses: the one you picked, or else the one matched by
// code and term. A pick is stored on the server so every view of the course agrees.
const linkKey = (ou: string | number) => `crowdmark/${ou}.json`
type Link = { course: string | null }

export async function courseLink(ctx: Ctx, ou: string | number) {
  const link = await ctx.documents?.read<Link>(linkKey(ou)).catch(() => null)
  const list = await crowdmarkCourses(ctx)
  const chosen = link?.course ? (list.find((c) => c.id === link.course) ?? null) : null
  const course = chosen ?? list.find((c) => c.learnCourseId === Number(ou)) ?? null
  return { course, chosen: !!chosen }
}

export async function courseAssessments(ctx: Ctx, ou: string | number) {
  const { course, chosen } = await courseLink(ctx, ou)
  if (!course) return { available: false, course: null, chosen, items: [] }
  return { available: true, course, chosen, items: await assessmentsFor(ctx, course.id) }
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

  // The Crowdmark course linked to a LEARN course, with its assessments.
  async courseCrowdmark(ctx) {
    return courseAssessments(ctx, ctx.params.ou)
  },

  // Pick the Crowdmark course for a LEARN course ({"course": slug}), or null to match again.
  async courseCrowdmarkLink(ctx) {
    if (!ctx.documents)
      throw new ApiError('documents_not_configured', 503, 'Document storage is not configured.')
    let input: { course?: unknown }
    try {
      input = ((await readJson(ctx.req)) ?? {}) as { course?: unknown }
    } catch {
      throw badRequest('Send a JSON body.')
    }
    const course = input.course
    if (course !== null && typeof course !== 'string')
      throw badRequest('course must be a Crowdmark course id or null.')
    if (course && !(await crowdmarkCourses(ctx)).some((c) => c.id === course))
      throw badRequest('That Crowdmark course is not in your account.')
    if (course) await ctx.documents.write(linkKey(ctx.params.ou), { course } satisfies Link)
    else await ctx.documents.remove(linkKey(ctx.params.ou))
    return courseAssessments(ctx, ctx.params.ou)
  },
} satisfies Record<string, Handler>
