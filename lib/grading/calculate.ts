import { type GradeEntry, keywordMatch, type Matches } from './match.ts'
import type { Component, Scheme } from './scheme.ts'

// The owner's corrections, kept per course. They always win over the outline and the model.
export interface ItemOverride {
  // A component id, or null to leave the item out of the grade.
  component?: string | null
  // Excused: the item's weight goes where the outline says (Component.exemptTo).
  exempt?: boolean
  // A what-if score (percent) for an ungraded item, or a corrected one.
  score?: number | null
}
export interface ComponentOverride {
  weight?: number
  dropLowest?: number
  count?: number | null
}
export interface Overrides {
  items: Record<string, ItemOverride>
  components: Record<string, ComponentOverride>
  // Which weighting to use: "main", an alternative's name, or null for the best one.
  scheme: string | null
  updatedAt?: string | null
}
export const emptyOverrides = (): Overrides => ({ items: {}, components: {}, scheme: null })

const finite = (value: unknown, min: number, max: number) => {
  const n = Number(value)
  return value !== null && value !== '' && Number.isFinite(n) && n >= min && n <= max
    ? n
    : undefined
}
const itemId = /^(learn|crowdmark):[\w-]{1,80}$/
const componentId = /^[a-z0-9][a-z0-9-]{0,60}$/

// Checks a client's overrides document. Anything malformed is dropped, not stored.
export function cleanOverrides(raw: unknown): Overrides {
  const r = (raw ?? {}) as Record<string, unknown>
  const out = emptyOverrides()
  const items = (r.items ?? {}) as Record<string, Record<string, unknown>>
  for (const [id, o] of Object.entries(items).slice(0, 500)) {
    if (!itemId.test(id) || !o || typeof o !== 'object') continue
    const item: ItemOverride = {}
    if (o.component === null) item.component = null
    else if (typeof o.component === 'string' && componentId.test(o.component))
      item.component = o.component
    if (o.exempt === true) item.exempt = true
    const score = finite(o.score, 0, 200)
    if (score !== undefined) item.score = score
    if (Object.keys(item).length) out.items[id] = item
  }
  const components = (r.components ?? {}) as Record<string, Record<string, unknown>>
  for (const [id, o] of Object.entries(components).slice(0, 60)) {
    if (!componentId.test(id) || !o || typeof o !== 'object') continue
    const c: ComponentOverride = {}
    const weight = finite(o.weight, 0, 100)
    if (weight !== undefined) c.weight = weight
    const drop = finite(o.dropLowest, 0, 100)
    if (drop !== undefined) c.dropLowest = Math.round(drop)
    const count = finite(o.count, 1, 200)
    if (count !== undefined) c.count = Math.round(count)
    if (Object.keys(c).length) out.components[id] = c
  }
  if (typeof r.scheme === 'string' && r.scheme.length <= 80) out.scheme = r.scheme
  return out
}

export interface ItemResult {
  id: string
  name: string
  source: GradeEntry['source']
  category: string | null
  points: number | null
  max: number | null
  percent: number | null
  whatIf: boolean
  component: string | null
  matchedBy: 'you' | 'model' | 'keywords' | null
  exempt: boolean
  dropped: boolean
}

export interface ComponentResult {
  id: string
  name: string
  kind: Component['kind']
  weight: number
  count: number | null
  slots: number
  dropLowest: number
  exemptTo: string | null
  items: string[]
  graded: number
  // 0–100 over the items that count so far.
  average: number | null
  // Percent of the final grade graded so far, and earned of it.
  counted: number
  earned: number
  complete: boolean
}

export interface SchemeResult {
  name: string
  // All in percent of the final grade (scaled so the weights add up to 100).
  current: number | null
  secured: number
  remaining: number
  max: number
  projected: number | null
  final: number | null
  components: ComponentResult[]
  requirements: {
    description: string
    components: string[]
    minimum: number
    capTo: number | null
    average: number | null
    met: boolean | null
    complete: boolean
  }[]
}

export interface Breakdown extends SchemeResult {
  scheme: string
  alternatives: {
    name: string
    current: number | null
    projected: number | null
    final: number | null
  }[]
  items: ItemResult[]
  unmatched: string[]
  totalWeight: number
}

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places

function assign(scheme: Scheme, entries: GradeEntry[], matches: Matches, overrides: Overrides) {
  const ids = new Set(scheme.components.map((c) => c.id))
  return entries.map((e): ItemResult => {
    const o = overrides.items[e.id] ?? {}
    let component: string | null = null
    let matchedBy: ItemResult['matchedBy'] = null
    if (o.component !== undefined && (o.component === null || ids.has(o.component))) {
      component = o.component
      matchedBy = 'you'
    } else if (e.id in matches) {
      component = matches[e.id]
      matchedBy = 'model'
    } else {
      component = keywordMatch(e, scheme.components)
      matchedBy = component ? 'keywords' : null
    }
    const whatIf = typeof o.score === 'number'
    return {
      id: e.id,
      name: e.name,
      source: e.source,
      category: e.category,
      points: e.points,
      max: e.max,
      percent: whatIf ? (o.score as number) : e.percent,
      whatIf,
      component,
      matchedBy,
      exempt: !!o.exempt,
      dropped: false,
    }
  })
}

function evaluate(
  name: string,
  scheme: Scheme,
  baseWeights: Record<string, number>,
  items: ItemResult[],
  overrides: Overrides,
): SchemeResult & { dropped: Set<string> } {
  const weights = { ...baseWeights }
  const dropped = new Set<string>()
  const setup = scheme.components.map((c) => {
    const o = overrides.components[c.id] ?? {}
    const own = items.filter((i) => i.component === c.id)
    const exempt = own.filter((i) => i.exempt)
    const count = o.count ?? c.count
    // A component expects at least one item, even before the gradebook lists it.
    const total = Math.max(count ?? 1, own.length)
    return { c, own, exempt, total, count, dropLowest: o.dropLowest ?? c.dropLowest }
  })
  // Excused items hand their share of the weight to the component the outline names.
  for (const s of setup) {
    if (!s.exempt.length || !s.total || !s.c.exemptTo) continue
    const share = ((weights[s.c.id] ?? 0) * s.exempt.length) / s.total
    weights[s.c.id] = (weights[s.c.id] ?? 0) - share
    weights[s.c.exemptTo] = (weights[s.c.exemptTo] ?? 0) + share
  }
  const components = setup.map(({ c, own, exempt, total, count, dropLowest: drop }) => {
    const weight = weights[c.id] ?? 0
    const slots = total - exempt.length
    const dropLowest = Math.max(0, Math.min(drop, slots - 1))
    const keep = Math.max(1, slots - dropLowest)
    const graded = own
      .filter((i) => !i.exempt && i.percent !== null)
      .sort((a, b) => (a.percent as number) - (b.percent as number))
    // Like most gradebooks, drop the lowest scores among what's graded, keeping at least one.
    const drops = Math.min(dropLowest, Math.max(0, graded.length - 1))
    for (const i of graded.slice(0, drops)) dropped.add(i.id)
    const kept = graded.slice(drops)
    let average: number | null = null
    if (kept.length) {
      if (c.weighting === 'points' && kept.every((i) => i.max)) {
        const max = kept.reduce((sum, i) => sum + (i.max as number), 0)
        const got = kept.reduce(
          (sum, i) => sum + ((i.percent as number) * (i.max as number)) / 100,
          0,
        )
        average = (got / max) * 100
      } else {
        average = kept.reduce((sum, i) => sum + (i.percent as number), 0) / kept.length
      }
    }
    const counted = slots > 0 ? Math.min(weight, (weight / keep) * kept.length) : 0
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      weight,
      count,
      slots,
      dropLowest,
      exemptTo: c.exemptTo,
      items: own.map((i) => i.id),
      graded: graded.length,
      average,
      counted,
      earned: average === null ? 0 : (average / 100) * counted,
      complete: slots === 0 || graded.length >= slots,
    }
  })
  // A component with nothing left to count (all excused, nowhere to send the weight) drops out.
  const counts = (r: ComponentResult) => r.kind !== 'bonus' && r.slots > 0
  const total = components.filter(counts).reduce((sum, r) => sum + r.weight, 0)
  const scale = total > 0 ? 100 / total : 0
  const counted = components.filter(counts).reduce((sum, r) => sum + r.counted, 0)
  const earned = components.filter(counts).reduce((sum, r) => sum + r.earned, 0)
  const bonus = components.filter((r) => r.kind === 'bonus').reduce((sum, r) => sum + r.earned, 0)
  const current = counted > 0 ? (earned / counted) * 100 : null
  const secured = (earned + bonus) * scale
  const remaining = Math.max(0, (total - counted) * scale)
  const complete = components.filter(counts).every((r) => r.complete)
  const requirements = scheme.requirements.map((q) => {
    const parts = components.filter((r) => q.components.includes(r.id))
    const done = parts.reduce((sum, r) => sum + r.counted, 0)
    const got = parts.reduce((sum, r) => sum + r.earned, 0)
    const average = done > 0 ? (got / done) * 100 : null
    return {
      ...q,
      average: average === null ? null : round(average),
      met: average === null ? null : average >= q.minimum,
      complete: parts.every((r) => r.complete),
    }
  })
  let final = complete && total > 0 ? secured : null
  for (const q of requirements)
    if (final !== null && q.complete && q.met === false && q.capTo !== null)
      final = Math.min(final, q.capTo)
  return {
    name,
    current: current === null ? null : round(current),
    secured: round(secured),
    remaining: round(remaining),
    max: round(secured + remaining),
    projected: current === null ? null : round(current + bonus * scale),
    final: final === null ? null : round(final),
    components: components.map((r) => ({
      ...r,
      weight: round(r.weight * (scale || 1)),
      average: r.average === null ? null : round(r.average),
      counted: round(r.counted * scale),
      earned: round(r.earned * scale),
    })),
    requirements,
    dropped,
  }
}

export function calculate(
  scheme: Scheme,
  entries: GradeEntry[],
  matches: Matches,
  overrides: Overrides = emptyOverrides(),
): Breakdown {
  const items = assign(scheme, entries, matches, overrides)
  const main: Record<string, number> = {}
  for (const c of scheme.components) main[c.id] = overrides.components[c.id]?.weight ?? c.weight
  const options = [
    { name: 'main', weights: main },
    ...scheme.alternatives.map((a) => ({
      name: a.name,
      weights: { ...main, ...Object.fromEntries(a.weights.map((w) => [w.component, w.weight])) },
    })),
  ]
  const results = options.map((o) => evaluate(o.name, scheme, o.weights, items, overrides))
  const score = (r: SchemeResult) => r.final ?? r.projected ?? -1
  const chosen =
    results.find((r) => r.name === overrides.scheme) ??
    results.reduce((best, r) => (score(r) > score(best) ? r : best))
  const { dropped, ...result } = chosen
  return {
    ...result,
    scheme: chosen.name,
    alternatives: results.map(({ name, current, projected, final }) => ({
      name,
      current,
      projected,
      final,
    })),
    items: items.map((i) => ({ ...i, dropped: dropped.has(i.id) })),
    unmatched: items.filter((i) => i.component === null && i.matchedBy === null).map((i) => i.id),
    totalWeight: round(
      scheme.components
        .filter((c) => c.kind !== 'bonus')
        .reduce((s, c) => s + (main[c.id] ?? 0), 0),
    ),
  }
}
