import { decodeEntities } from '../learn/html.ts'
import type { Raw } from '../learn/client.ts'
import { origin } from './session.ts'

// Crowdmark's student API is JSON:API: `data` plus an `included` list, linked by type and id.

type Ref = { type: string; id: string }
type Resource = Ref & { attributes?: Raw; relationships?: Raw }

const num = (value: unknown) => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
const date = (value: unknown) => (typeof value === 'string' && value ? value : null)
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places

// Crowdmark is not consistent about singular and plural relationship types
// ("multiple-choice-grading" vs "evaluation"), so ids resolve within a type family.
function index(doc: Raw) {
  const byKey = new Map<string, Resource>()
  const resources = [
    ...(Array.isArray(doc.data) ? doc.data : [doc.data]),
    ...(doc.included ?? []),
  ] as Resource[]
  for (const r of resources) {
    if (!r?.type || r.id === undefined) continue
    byKey.set(`${r.type.replace(/s$/, '')}:${r.id}`, r)
  }
  const get = (ref: Ref | null | undefined) =>
    ref ? byKey.get(`${ref.type.replace(/s$/, '')}:${ref.id}`) : undefined
  const all = (type: string) => resources.filter((r) => r?.type === type)
  return { get, all }
}

const rel = (r: Resource | undefined, name: string) =>
  r?.relationships?.[name]?.data as Ref | null | undefined
// Ids arrive as numbers in some relationships and strings in others.
const idOf = (ref: Ref | null | undefined) => (ref ? String(ref.id) : null)
const rels = (r: Resource | undefined, name: string) =>
  (r?.relationships?.[name]?.data ?? []) as Ref[]

export const courseUrl = (slug: string) => `${origin}/student/courses/${slug}`
export const assessmentUrl = (slug: string) => `${origin}/student/assessments/${slug}`

export function courses(doc: Raw, archived: boolean) {
  return ((doc.data ?? []) as Resource[]).map((c) => ({
    id: c.id,
    name: (c.attributes?.name ?? c.id) as string,
    assessmentCount: num(c.attributes?.['exam-master-count']) ?? 0,
    archived,
    crowdmarkUrl: courseUrl(c.id),
  }))
}
export type CrowdmarkCourse = ReturnType<typeof courses>[number]

const kinds: Record<string, string> = {
  'ExamMaster::Proctored': 'test',
  'ExamMaster::AtHome': 'assignment',
  'ExamMaster::Assigned': 'assignment',
}

export function assessments(doc: Raw, now = Date.now()) {
  const { get } = index(doc)
  return ((doc.data ?? []) as Resource[])
    .map((a) => {
      const attrs = a.attributes ?? {}
      const master = get(rel(a, 'exam-master'))
      const kind = kinds[master?.attributes?.type] ?? 'other'
      const gradedAt = date(attrs['marks-sent-at'])
      const submittedAt = date(attrs['submitted-at'])
      const due = date(attrs.due)
      const status = gradedAt
        ? 'graded'
        : submittedAt
          ? 'submitted'
          : kind === 'assignment' && due
            ? Date.parse(due) < now
              ? 'missing'
              : 'open'
            : 'pending'
      const normalized = num(attrs['normalized-points'])
      return {
        id: a.id,
        slug: master?.id ?? null,
        title: (master?.attributes?.title ?? 'Untitled') as string,
        kind,
        status,
        percent: gradedAt && normalized !== null ? round(normalized * 100) : null,
        due,
        submittedAt,
        gradedAt,
        locked: !!attrs['is-locked'],
        // Results open only once marks are sent. Before that Crowdmark answers 404.
        resultId: gradedAt ? ((attrs['score-uuid'] ?? null) as string | null) : null,
        crowdmarkUrl: master ? assessmentUrl(master.id) : null,
      }
    })
    .sort((a, b) =>
      String(b.gradedAt ?? b.due ?? b.submittedAt ?? '').localeCompare(
        String(a.gradedAt ?? a.due ?? a.submittedAt ?? ''),
      ),
    )
}
export type Assessment = ReturnType<typeof assessments>[number]

// Summary statistics for a list of class scores, and where `mine` falls among them.
export function stats(scores: number[], mine: number | null) {
  const sorted = scores.filter((s) => Number.isFinite(s)).sort((a, b) => a - b)
  const n = sorted.length
  if (!n) return null
  const mean = sorted.reduce((sum, s) => sum + s, 0) / n
  const middle = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  const variance = sorted.reduce((sum, s) => sum + (s - mean) ** 2, 0) / n
  const below = mine === null ? 0 : sorted.filter((s) => s < mine).length
  const equal = mine === null ? 0 : sorted.filter((s) => s === mine).length
  return {
    count: n,
    mean: round(mean),
    median: round(middle),
    stdev: round(Math.sqrt(variance)),
    min: sorted[0],
    max: sorted[n - 1],
    // The share of the class below you, counting ties as half.
    percentile: mine === null ? null : round(((below + equal / 2) / n) * 100, 1),
  }
}

const numbers = (value: unknown) =>
  Array.isArray(value) ? value.map(num).filter((x): x is number => x !== null) : null

function annotation(a: Resource) {
  const attrs = a.attributes ?? {}
  const meta = (attrs.metadata ?? {}) as Raw
  const base = {
    id: String(a.id),
    pageId: idOf(rel(a, 'exam-page')),
    questionId: idOf(rel(a, 'exam-question')),
    colour:
      typeof meta.colour === 'string' && /^[a-z]{1,20}$/i.test(meta.colour) ? meta.colour : 'red',
    points: num(attrs.points),
  }
  switch (attrs.type) {
    // A note pinned at a point given in percent of the page.
    case 'CommentAnnotation':
      return {
        ...base,
        kind: 'comment' as const,
        x: num(meta.x) ?? 0,
        y: num(meta.y) ?? 0,
        text: decodeEntities(String(meta.text ?? '')),
      }
    // Ticks, crosses and other stamps, and freehand ink, as SVG paths in page pixels.
    case 'PreformedAnnotation':
    case 'FreeformAnnotation': {
      const d = String(meta.d ?? '')
      if (!/^[MLHVCSQTAZmlhvcsqtaz\d\s,.eE+-]{1,20000}$/.test(d)) return null
      return {
        ...base,
        kind: attrs.type === 'PreformedAnnotation' ? ('stamp' as const) : ('ink' as const),
        d,
      }
    }
    // A rectangle in page pixels.
    case 'BoxAnnotation':
      return {
        ...base,
        kind: 'box' as const,
        x: num(meta.x) ?? 0,
        y: num(meta.y) ?? 0,
        width: num(meta.width) ?? 0,
        height: num(meta.height) ?? 0,
      }
    default:
      return typeof meta.text === 'string'
        ? {
            ...base,
            kind: 'comment' as const,
            x: num(meta.x) ?? 0,
            y: num(meta.y) ?? 0,
            text: decodeEntities(meta.text),
          }
        : null
  }
}
export type Annotation = NonNullable<ReturnType<typeof annotation>>

// Answers by question index ("0".."99"), each a list of option indexes (0 = A … 4 = E).
function answers(value: unknown) {
  const out = new Map<number, number[]>()
  if (!value || typeof value !== 'object') return out
  for (const [k, v] of Object.entries(value as Raw)) {
    const index = Number(k)
    if (!Number.isInteger(index) || index < 0 || index > 199 || !Array.isArray(v)) continue
    const options = v.filter((o): o is number => Number.isInteger(o) && o >= 0 && o < 10)
    if (options.length) out.set(index, options)
  }
  return out
}

// A multiple-choice question answered on Crowdmark's bubble sheet: the sheet's frame on its page
// (fractions of the page, between the corner marks) and, per question on the sheet, the right
// answer, what you bubbled, and the points it earned.
function bubbles({
  pageId,
  placement,
  key,
  marked,
  grades,
}: {
  pageId: string | null
  placement: unknown
  key: unknown
  marked: unknown
  grades: Raw | undefined
}) {
  const box = (placement ?? {}) as Raw
  const frame = ['left', 'top', 'width', 'height'].map((k) => num(box[k]))
  if (!pageId || frame.some((v) => v === null || v < 0 || v > 100)) return null
  const [left, top, width, height] = frame.map((v) => (v as number) / 100)
  const right = answers(key)
  const mine = answers(marked)
  const indexes = [...new Set([...right.keys(), ...mine.keys()])].sort((a, b) => a - b)
  return {
    pageId,
    frame: { left, top, width, height },
    items: indexes.map((index) => ({
      index,
      key: right.get(index) ?? [],
      marked: mine.get(index) ?? [],
      points: num(grades?.[index]),
    })),
  }
}

export function result(doc: Raw) {
  const { get, all } = index(doc)
  const exam = doc.data as Resource
  const attrs = exam.attributes ?? {}
  const master = get(rel(exam, 'exam-master'))
  const m = master?.attributes ?? {}
  const course = get(rel(master, 'course'))
  const max = num(m['total-points'])
  const points = num(attrs['total-after-penalty']) ?? num(attrs.total)
  const showResults = m['include-results'] !== false
  const totals = showResults ? numbers(m.results) : null

  // Scanned pages, and the template page each one answers, for placing question labels.
  const pages = rels(exam, 'exam-pages')
    .map((ref) => get(ref))
    .filter((p): p is Resource => !!p)
    .map((p) => ({
      id: String(p.id),
      number: num(p.attributes?.number) ?? 0,
      width: num(p.attributes?.width),
      height: num(p.attributes?.height),
      url:
        typeof p.attributes?.url === 'string' && p.attributes.url.startsWith('https://')
          ? p.attributes.url
          : null,
      masterPageId: idOf(rel(p, 'exam-master-page')),
      omr: p.attributes?.['is-omr'] === true,
    }))
    .sort((a, b) => a.number - b.number)
  const pageForMaster = new Map(pages.map((p) => [p.masterPageId, p.id]))

  const evaluations = new Map(
    all('evaluations').map((e) => [String(e.id), num(e.attributes?.points)]),
  )
  // Bubble-sheet answers: what was read from your sheet (on the evaluation) and the points per
  // answer (on its multiple-choice grading), keyed by the question's primary evaluation.
  const marked = new Map(
    all('evaluations').map((e) => [String(e.id), e.attributes?.['omr-results']]),
  )
  const gradings = new Map(
    [...all('multiple-choice-grading'), ...all('multiple-choice-gradings')].map((g) => [
      idOf(rel(g, 'evaluation')) ?? String(g.id),
      (g.attributes?.grades ?? {}) as Raw,
    ]),
  )
  const omrPage = pages.find((p) => p.omr)?.id ?? null
  const questions = rels(exam, 'exam-questions')
    .map((ref) => get(ref))
    .filter((q): q is Resource => !!q)
    .map((q) => {
      const a = q.attributes ?? {}
      const template = get(rel(q, 'exam-master-question'))
      const t = template?.attributes ?? {}
      const earned = evaluations.get(String(a['primary-evaluation-id'])) ?? num(a.points)
      const scores = showResults ? numbers(t.results) : null
      const anchorPage = pageForMaster.get(idOf(rel(template, 'exam-master-page'))) ?? null
      const evaluation = String(a['primary-evaluation-id'])
      return {
        id: String(q.id),
        label: String(a.label ?? t.label ?? ''),
        sequence: num(a.sequence) ?? 0,
        points: earned,
        max: num(t.points),
        anchor:
          anchorPage && num(t['anchor-y']) !== null
            ? { pageId: anchorPage, x: num(t['anchor-x']) ?? 0, y: num(t['anchor-y']) ?? 0 }
            : null,
        distribution: scores?.length
          ? { scores, outOf: num(t.points), ...stats(scores, earned) }
          : null,
        omr: a['attempted-omr']
          ? bubbles({
              pageId: omrPage ?? anchorPage,
              placement: a['omr-placement'] ?? t['omr-placement'],
              key: t['omr-answer-key'] ?? a['omr-answer-key'],
              marked: marked.get(evaluation),
              grades: gradings.get(evaluation),
            })
          : null,
      }
    })
    .sort((a, b) => a.sequence - b.sequence)

  return {
    id: exam.id,
    slug: master?.id ?? null,
    title: (m.title ?? 'Untitled') as string,
    kind: kinds[m.type] ?? 'other',
    course: course
      ? { id: course.id, name: (course.attributes?.name ?? course.id) as string }
      : null,
    message:
      typeof m['post-assessment-msg'] === 'string' ? m['post-assessment-msg'].trim() || null : null,
    score: {
      points,
      max,
      percent: points !== null && max ? round((points / max) * 100) : null,
      penalty: num(attrs.penalty),
      beforePenalty: num(attrs.total),
    },
    gradedAt: date(m['marks-sent-at']),
    submittedAt: date(attrs['submitted-at']),
    due: date(attrs.due),
    distribution: totals?.length ? { scores: totals, outOf: max, ...stats(totals, points) } : null,
    questions,
    pages: pages.map(({ masterPageId: _, omr: __, ...page }) => page),
    annotations: all('annotations')
      .map(annotation)
      .filter((a): a is Annotation => !!a),
    crowdmarkUrl: master ? assessmentUrl(master.id) : null,
  }
}
export type Result = ReturnType<typeof result>
