import type { Ctx } from '../context.ts'
import type * as cm from '../crowdmark/normalize.ts'
import { courseAssessments } from '../crowdmark/routes.ts'
import type * as n from '../learn/normalize.ts'
import { handlers as learnHandlers } from '../learn/routes.ts'

// One gradebook per course. LEARN and Crowdmark often list the same assessment; each appears
// once, with LEARN's weight and feedback and Crowdmark's marked paper side by side.
type LearnGrades = ReturnType<typeof n.grades> & { available: boolean }
type LearnItem = LearnGrades['items'][number]
type Assessment = ReturnType<typeof cm.assessments>[number]

export type Paper = Pick<
  Assessment,
  'id' | 'slug' | 'kind' | 'status' | 'percent' | 'due' | 'submittedAt' | 'gradedAt' | 'resultId'
> & { url: string | null }

export type GradebookItem = Omit<LearnItem, 'id'> & {
  // `learn:<id>` or `crowdmark:<id>`; stable across requests, used for course-grade overrides.
  key: string
  // LEARN's grade item id, or null for an assessment only Crowdmark lists.
  id: number | null
  paper: Paper | null
}

// Pairings you set by hand, by Crowdmark assessment id: the LEARN grade item it is, or null for
// none. Assessments without one are paired by name.
export type Links = Record<string, number | null>

export type Gradebook = Omit<LearnGrades, 'items'> & {
  items: GradebookItem[]
  links: Links
  crowdmark: {
    available: boolean
    course: { id: string; name: string; crowdmarkUrl: string | null } | null
    chosen: boolean
    error: string | null
  }
}

// Words that don't tell two assessments apart: the term, the course code, and fillers.
const filler = new Set(['exam', 'examination', 'the', 'of', 'and', 'a', 'an'])
const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(fall|winter|spring|summer)\s+\d{4}\b/g, ' ')
    .replace(/\b[a-z]{2,6}\s?\d{3}[a-z]?\b/g, ' ')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !filler.has(t))
// The same assessment under two names ("Midterm Exam" and "Fall 2026 CS 245 Midterm").
export function sameAssessment(a: string, b: string) {
  const x = new Set(tokens(a))
  const y = new Set(tokens(b))
  const [small, large] = x.size <= y.size ? [x, y] : [y, x]
  if (!small.size) return false
  if (![...small].every((t) => large.has(t))) return false
  return small.size === large.size || small.size >= 2
}

// Crowdmark titles often repeat the term and course ("Fall 2026 STAT 231 Quiz 3").
export const shortTitle = (title: string) =>
  title.replace(/^(fall|winter|spring|summer)\s+\d{4}\s+[a-z]{2,6}\s*\d{3}[a-z]?\s+/i, '') || title

const paperOf = (a: Assessment): Paper => ({
  id: a.id,
  slug: a.slug,
  kind: a.kind,
  status: a.status,
  percent: a.percent,
  due: a.due,
  submittedAt: a.submittedAt,
  gradedAt: a.gradedAt,
  resultId: a.resultId,
  url: a.crowdmarkUrl,
})

// A score from Crowdmark alone: its percent, until LEARN has the mark too.
const crowdmarkScore = (a: Assessment) =>
  a.percent === null
    ? null
    : {
        points: null,
        max: null,
        percent: a.percent,
        weighted: null,
        weightedMax: null,
        displayed: null,
        comments: null,
        updatedAt: a.gradedAt,
        releasedAt: a.gradedAt,
      }

export function mergeGradebook(
  learn: LearnGrades,
  assessments: Assessment[],
  links: Links = {},
): Pick<Gradebook, 'items' | 'available'> {
  const items: GradebookItem[] = learn.items.map((i) => ({
    ...i,
    key: `learn:${i.id}`,
    paper: null,
  }))
  const linked = new Set(Object.values(links))
  // Pairings by hand first, so a name match can't take an item you paired elsewhere.
  const ordered = [
    ...assessments.filter((a) => a.id in links),
    ...assessments.filter((a) => !(a.id in links)),
  ]
  for (const a of ordered) {
    const twin =
      a.id in links
        ? items.find((i) => i.id !== null && i.id === links[a.id] && !i.paper)
        : items.find(
            (i) =>
              i.id !== null && !i.paper && !linked.has(i.id) && sameAssessment(i.name, a.title),
          )
    if (twin) {
      twin.paper = paperOf(a)
      if (!twin.score) twin.score = crowdmarkScore(a)
      else if (twin.score.points === null && twin.score.percent === null)
        twin.score = { ...twin.score, percent: a.percent }
      continue
    }
    items.push({
      key: `crowdmark:${String(a.id).slice(0, 80)}`,
      id: null,
      name: shortTitle(a.title),
      categoryId: null,
      type: null,
      maxPoints: null,
      weight: null,
      bonus: false,
      excluded: false,
      description: null,
      score: crowdmarkScore(a),
      paper: paperOf(a),
    })
  }
  return { items, available: learn.available || assessments.length > 0 }
}

export const linksKey = (ou: string) => `grading/${ou}/links.json`

export async function gradebook(ctx: Ctx): Promise<Gradebook> {
  const { ou } = ctx.params
  const [learn, crowdmark, links] = await Promise.all([
    learnHandlers.learnGrades(ctx) as Promise<LearnGrades>,
    courseAssessments(ctx, ou).catch((error: { code?: string }) => ({
      available: false,
      course: null,
      chosen: false,
      items: [] as Assessment[],
      error: error?.code ?? 'crowdmark_unavailable',
    })),
    ctx.documents
      ? ctx.documents.read<Links>(linksKey(ou)).catch(() => null)
      : Promise.resolve(null),
  ])
  const merged = mergeGradebook(learn, crowdmark.items, links ?? {})
  const course = crowdmark.course as { id: string; name: string; crowdmarkUrl?: string } | null
  return {
    ...learn,
    ...merged,
    links: links ?? {},
    crowdmark: {
      available: crowdmark.available,
      course: course && {
        id: course.id,
        name: course.name,
        crowdmarkUrl: course.crowdmarkUrl ?? null,
      },
      chosen: crowdmark.chosen,
      error: 'error' in crowdmark ? crowdmark.error : null,
    },
  }
}
