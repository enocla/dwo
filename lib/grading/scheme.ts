// How a course outline says the final grade is made: the assessment components and their
// weights, read once from the outline by a model and then applied to grades by plain code
// (calculate.ts). Every field is checked here, so a confused model can only produce a scheme
// that the calculator can use, never one it trusts blindly.

export const kinds = [
  'assignment',
  'quiz',
  'test',
  'midterm',
  'exam',
  'lab',
  'project',
  'participation',
  'tutorial',
  'bonus',
  'other',
] as const
export type Kind = (typeof kinds)[number]

export interface Component {
  id: string
  name: string
  kind: Kind
  // Percent of the final grade in the main scheme.
  weight: number
  // How many items the outline says there will be, when it says.
  count: number | null
  // Lowest scores that don't count ("best 8 of 10" is count 10, dropLowest 2).
  dropLowest: number
  // Items count equally, or by their points.
  weighting: 'equal' | 'points'
  // Where an excused item's weight goes: another component (often the final exam), or null to
  // spread it over the component's other items.
  exemptTo: string | null
  // Words that pick this component's items out of a gradebook.
  keywords: string[]
  // The outline's own words for this component, to check the reading against.
  quote: string
}

export interface Alternative {
  name: string
  weights: { component: string; weight: number }[]
}

export interface Requirement {
  description: string
  components: string[]
  // Weighted average (percent) the listed components must reach.
  minimum: number
  // The final grade when the requirement is missed, if the outline gives one.
  capTo: number | null
}

export interface Scheme {
  course: string | null
  term: string | null
  components: Component[]
  // Other weightings the outline allows. The best one for you counts.
  alternatives: Alternative[]
  requirements: Requirement[]
  notes: string[]
}

const string = { type: 'string' }
const nullableString = { type: ['string', 'null'] }
const number = { type: 'number' }
const object = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

// Strict JSON schema: every property required, optional values nullable.
export const schemeSchema = object({
  course: nullableString,
  term: nullableString,
  components: {
    type: 'array',
    items: object({
      id: string,
      name: string,
      kind: { type: 'string', enum: kinds },
      weight: number,
      count: { type: ['integer', 'null'] },
      dropLowest: { type: 'integer' },
      weighting: { type: 'string', enum: ['equal', 'points'] },
      exemptTo: nullableString,
      keywords: { type: 'array', items: string },
      quote: string,
    }),
  },
  alternatives: {
    type: 'array',
    items: object({
      name: string,
      weights: { type: 'array', items: object({ component: string, weight: number }) },
    }),
  },
  requirements: {
    type: 'array',
    items: object({
      description: string,
      components: { type: 'array', items: string },
      minimum: number,
      capTo: { type: ['number', 'null'] },
    }),
  },
  notes: { type: 'array', items: string },
})

export const schemePrompt = `You read university course outlines and extract exactly how the final course grade is calculated. Answer with JSON only, matching the schema.

Rules:
- components: one per assessment component in the grading table (for example Assignments 20%, Quizzes 10%, Midterm 30%, Final exam 40%). weight is the percent of the final grade. If items of one kind have different weights (Assignment 1 is 5%, Assignment 2 is 10%), make each its own component with count 1.
- id: a short lowercase slug (letters, digits, hyphens) unique within the scheme, such as "assignments" or "final-exam".
- count: the number of items if the outline says (10 quizzes), else null.
- dropLowest: how many of the lowest scores are dropped. "Best 8 of 10" is count 10, dropLowest 2. "Lowest quiz dropped" is dropLowest 1. Otherwise 0.
- weighting: "equal" when items count equally (the usual case), "points" only if the outline says items are weighted by their marks.
- exemptTo: if the outline says the weight of a missed or excused item of this component moves to another component (for example "a missed midterm with a VIF is shifted to the final exam"), the id of that component. Otherwise null, which spreads it over the component's other items.
- keywords: short words likely to appear in gradebook item names for this component, such as ["assignment", "a"] or ["quiz", "q"] or ["midterm", "mt"]. Include the outline's own name for it.
- kind: the closest kind. Bonus marks on top of 100% are kind "bonus".
- quote: the outline's words that state this component's weight, at most 200 characters.
- alternatives: only if the outline gives other weightings that apply when better for the student ("the higher of scheme A and scheme B", "the final exam may count for the midterm's weight if higher"). Give each alternative's full set of weights by component id. Otherwise [].
- requirements: conditions to pass, such as "you must earn at least 50% on the weighted exam average to pass; otherwise your grade is the exam average or 46, whichever is lower". components lists the component ids averaged, minimum is the percent, capTo is the grade given when it's missed if a number is stated (46), else null.
- notes: other rules that change the grade but don't fit above (late penalties, participation by clicker, grade rounding), each one short sentence.
- course and term as written in the outline, or null.
Use only what the outline says. Don't invent components or weights.`

const slug = (value: unknown, fallback: string) => {
  const s = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return s || fallback
}
const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
const nonNegative = (value: unknown, max: number) => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : null
}
const list = (value: unknown) => (Array.isArray(value) ? value : [])

// Raw model output to a usable scheme, or null when it has no weights at all.
export function cleanScheme(raw: unknown): Scheme | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const ids = new Set<string>()
  const components: Component[] = []
  for (const [i, c] of list(r.components).slice(0, 40).entries()) {
    const weight = nonNegative(c?.weight, 100)
    if (weight === null) continue
    let id = slug(c?.id ?? c?.name, `component-${i + 1}`)
    while (ids.has(id)) id = `${id}-${i + 1}`
    ids.add(id)
    const count = nonNegative(c?.count, 200)
    components.push({
      id,
      name: text(c?.name, 80) || id,
      kind: kinds.includes(c?.kind) ? c.kind : 'other',
      weight,
      count: count === null || count < 1 ? null : Math.round(count),
      dropLowest: Math.round(nonNegative(c?.dropLowest, 100) ?? 0),
      weighting: c?.weighting === 'points' ? 'points' : 'equal',
      exemptTo: typeof c?.exemptTo === 'string' && c.exemptTo ? slug(c.exemptTo, '') : null,
      keywords: [
        ...new Set(
          list(c?.keywords)
            .map((k) => text(k, 40).toLowerCase())
            .filter(Boolean),
        ),
      ].slice(0, 12),
      quote: text(c?.quote, 300),
    })
  }
  if (!components.length) return null
  for (const c of components) {
    if (c.exemptTo && (!ids.has(c.exemptTo) || c.exemptTo === c.id)) c.exemptTo = null
    if (c.count !== null && c.dropLowest >= c.count) c.dropLowest = Math.max(0, c.count - 1)
  }
  const alternatives: Alternative[] = list(r.alternatives)
    .slice(0, 8)
    .map((a, i) => ({
      name: text(a?.name, 80) || `Scheme ${i + 2}`,
      weights: list(a?.weights)
        .map((w) => ({ component: slug(w?.component, ''), weight: nonNegative(w?.weight, 100) }))
        .filter(
          (w): w is { component: string; weight: number } =>
            ids.has(w.component) && w.weight !== null,
        ),
    }))
    .filter((a) => a.weights.length)
  const requirements: Requirement[] = list(r.requirements)
    .slice(0, 8)
    .map((q) => ({
      description: text(q?.description, 300),
      components: list(q?.components)
        .map((c) => slug(c, ''))
        .filter((c) => ids.has(c)),
      minimum: nonNegative(q?.minimum, 100) ?? 50,
      capTo: nonNegative(q?.capTo, 100),
    }))
    .filter((q) => q.components.length)
  return {
    course: text(r.course, 80) || null,
    term: text(r.term, 80) || null,
    components,
    alternatives,
    requirements,
    notes: list(r.notes)
      .map((n) => text(n, 300))
      .filter(Boolean)
      .slice(0, 12),
  }
}
