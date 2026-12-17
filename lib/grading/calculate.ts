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
  // Another item's id: this one is part of it ("Assignment 5 (Question 5)" of "Assignment 5
  // (Questions 1-4)"), so the two count as one item, by points when both have them. null keeps
  // it its own item when its name makes it look like a part.
  with?: string | null
  // Another item's id: this one stops counting and its share of the weight is added to that
  // item's (a missed quiz's weight onto the final, say), whatever the outline says.
  moveTo?: string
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
// Gradebook items, and `future:<component>:<n>` for items the outline expects but no
// gradebook lists yet (so they can be given simulated scores).
const itemId = /^(?:(?:learn|crowdmark):[\w-]{1,80}|future:[a-z0-9][a-z0-9-]{0,60}:\d{1,3})$/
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
    if (typeof o.moveTo === 'string' && o.moveTo !== id && itemId.test(o.moveTo))
      item.moveTo = o.moveTo
    if (o.with === null) item.with = null
    else if (typeof o.with === 'string' && o.with !== id && itemId.test(o.with)) item.with = o.with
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
  category: string | null
  points: number | null
  max: number | null
  percent: number | null
  whatIf: boolean
  component: string | null
  matchedBy: 'you' | 'model' | 'keywords' | null
  exempt: boolean
  dropped: boolean
  // A placeholder for an item the outline expects that no gradebook lists yet.
  future?: boolean
  // Set on a part combined into another item, and on that item, its parts.
  partOf?: string
  parts?: string[]
  // The part was found by its name, not set by you.
  partByName?: boolean
  // Its weight goes to this item instead (and it's excused).
  movedTo?: string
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
  // Weight moved from one item onto another, counted as the target's: percent of the final
  // grade, and how much of it is graded and earned.
  moves: { from: string; to: string; weight: number; counted: number; earned: number }[]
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
  return combine(match(scheme, entries, matches, overrides), overrides)
}

// A name that says it's one piece of an assessment: "Assignment 5 (Question 5)", "Assignment 5
// (Questions 1-4)", "Lab 3 (Part 2)", "Project - Part B". Returns the assessment's name.
const piece =
  /\s*(?:\((?:(?:questions?|parts?|problems?|pts?)\b|q(?=\d|\b))\.?\s*[\w\s,&+.-]*\)|[-–:,]\s*(?:part|question|problem)\s+[\w-]+)\s*$/i
export function pieceOf(name: string) {
  const base = name.replace(piece, '').trim()
  return base && base !== name.trim() ? base.toLowerCase() : null
}

// Which item each part belongs to: yours first, then pieces found by name. Pieces of one
// assessment go with the one named for the whole assessment, else the one worth the most points.
function partsOf(items: ItemResult[], overrides: Overrides) {
  const out = new Map<string, { whole: string; byName: boolean }>()
  const byId = new Map(items.map((i) => [i.id, i]))
  for (const i of items) {
    const target = overrides.items[i.id]?.with
    const whole = target ? byId.get(target) : undefined
    // Only one level: a part's own parts, and parts of a part, stay separate.
    if (whole && !overrides.items[whole.id]?.with) out.set(i.id, { whole: whole.id, byName: false })
  }
  const groups = new Map<string, ItemResult[]>()
  for (const i of items) {
    if (i.future) continue
    const base = pieceOf(i.name) ?? i.name.trim().toLowerCase()
    groups.set(base, [...(groups.get(base) ?? []), i])
  }
  for (const [base, group] of groups) {
    if (group.length < 2 || !group.some((i) => pieceOf(i.name))) continue
    const free = group.filter(
      (i) => overrides.items[i.id]?.with === undefined && !out.has(i.id) && i.component !== null,
    )
    const named = free.find((i) => i.name.trim().toLowerCase() === base)
    const whole = named ?? [...free].sort((a, b) => (b.max ?? 0) - (a.max ?? 0))[0]
    if (!whole) continue
    for (const i of free)
      if (i !== whole && i.component === whole.component)
        out.set(i.id, { whole: whole.id, byName: true })
  }
  // A whole can't itself be a part.
  for (const [id, p] of out) if (out.has(p.whole)) out.delete(id)
  return out
}

// Parts count as one item with the one they're part of: by points when every graded part has
// them, else the average of the graded parts' percents.
function combine(items: ItemResult[], overrides: Overrides): ItemResult[] {
  const links = partsOf(items, overrides)
  if (!links.size) return items
  const byId = new Map(items.map((i) => [i.id, i]))
  const parts = new Map<string, ItemResult[]>()
  for (const i of items) {
    const link = links.get(i.id)
    if (link) parts.set(link.whole, [...(parts.get(link.whole) ?? []), i])
  }
  return items.map((i) => {
    const link = links.get(i.id)
    if (link) {
      const whole = byId.get(link.whole) as ItemResult
      return {
        ...i,
        partOf: whole.id,
        component: whole.component,
        dropped: false,
        ...(link.byName ? { partByName: true } : {}),
      }
    }
    const mine = parts.get(i.id)
    if (!mine) return i
    const all = [i, ...mine]
    const graded = all.filter((p) => p.percent !== null)
    const byPoints = graded.length > 0 && graded.every((p) => p.points !== null && p.max)
    const points = byPoints ? graded.reduce((sum, p) => sum + (p.points as number), 0) : null
    const max = byPoints ? graded.reduce((sum, p) => sum + (p.max as number), 0) : null
    const percent = i.whatIf
      ? i.percent
      : !graded.length
        ? null
        : byPoints
          ? ((points as number) / (max as number)) * 100
          : graded.reduce((sum, p) => sum + (p.percent as number), 0) / graded.length
    return {
      ...i,
      points: points ?? i.points,
      max: max ?? i.max,
      percent,
      parts: mine.map((p) => p.id),
    }
  })
}

// Items whose weight you moved onto another item: excused, and pointing at it. The target has
// to count itself, so weight can't go in a circle or onto nothing.
function moves(items: ItemResult[], overrides: Overrides): ItemResult[] {
  const byId = new Map(items.map((i) => [i.id, i]))
  const target = (i: ItemResult) => {
    const to = overrides.items[i.id]?.moveTo
    const t = to ? byId.get(to) : undefined
    if (!t || i.partOf || i.component === null || t.component === null || t.partOf) return
    if (overrides.items[t.id]?.moveTo || overrides.items[t.id]?.exempt) return
    return t.id
  }
  return items.map((i) => {
    const to = target(i)
    return to ? { ...i, exempt: true, movedTo: to } : i
  })
}

function match(scheme: Scheme, entries: GradeEntry[], matches: Matches, overrides: Overrides) {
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
    const own = items.filter((i) => i.component === c.id && !i.partOf)
    const exempt = own.filter((i) => i.exempt)
    const count = o.count ?? c.count
    // A component expects at least one item, even before the gradebook lists it.
    const total = Math.max(count ?? 1, own.length)
    return { c, own, exempt, total, count, dropLowest: o.dropLowest ?? c.dropLowest }
  })
  // Excused items hand their share of the weight to the item you chose, or else to the
  // component the outline names.
  const moved: { from: string; to: string; weight: number }[] = []
  for (const s of setup) {
    if (!s.exempt.length || !s.total) continue
    const each = (weights[s.c.id] ?? 0) / s.total
    for (const i of s.exempt.filter((e) => e.movedTo))
      moved.push({ from: i.id, to: i.movedTo as string, weight: each })
    const rest = s.exempt.filter((e) => !e.movedTo).length
    const share = each * (s.c.exemptTo ? rest : 0) + each * (s.exempt.length - rest)
    weights[s.c.id] = (weights[s.c.id] ?? 0) - share
    if (s.c.exemptTo && rest) weights[s.c.exemptTo] = (weights[s.c.exemptTo] ?? 0) + each * rest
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
      items: items.filter((i) => i.component === c.id).map((i) => i.id),
      graded: graded.length,
      average,
      counted,
      earned: average === null ? 0 : (average / 100) * counted,
      complete: slots === 0 || graded.length >= slots,
    }
  })
  // Moved weight counts with its target's score (bonus targets stay bonus).
  const byId = new Map(items.map((i) => [i.id, i]))
  const bonusIds = new Set(scheme.components.filter((c) => c.kind === 'bonus').map((c) => c.id))
  const shifted = moved.map((m) => {
    const t = byId.get(m.to) as ItemResult
    const percent = t.percent
    return {
      ...m,
      bonus:
        bonusIds.has(t.component as string) ||
        bonusIds.has(byId.get(m.from)?.component as string),
      counted: percent === null ? 0 : m.weight,
      earned: percent === null ? 0 : (percent / 100) * m.weight,
    }
  })
  const real = shifted.filter((m) => !m.bonus)
  // A component with nothing left to count (all excused, nowhere to send the weight) drops out.
  const counts = (r: ComponentResult) => r.kind !== 'bonus' && r.slots > 0
  const total =
    components.filter(counts).reduce((sum, r) => sum + r.weight, 0) +
    real.reduce((sum, m) => sum + m.weight, 0)
  const scale = total > 0 ? 100 / total : 0
  const counted =
    components.filter(counts).reduce((sum, r) => sum + r.counted, 0) +
    real.reduce((sum, m) => sum + m.counted, 0)
  const earned =
    components.filter(counts).reduce((sum, r) => sum + r.earned, 0) +
    real.reduce((sum, m) => sum + m.earned, 0)
  const bonus =
    components.filter((r) => r.kind === 'bonus').reduce((sum, r) => sum + r.earned, 0) +
    shifted.filter((m) => m.bonus).reduce((sum, m) => sum + m.earned, 0)
  const current = counted > 0 ? (earned / counted) * 100 : null
  const secured = (earned + bonus) * scale
  const remaining = Math.max(0, (total - counted) * scale)
  const complete =
    components.filter(counts).every((r) => r.complete) && real.every((m) => m.counted > 0)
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
    moves: shifted.map(({ from, to, weight, counted, earned }) => ({
      from,
      to,
      weight: round(weight * (scale || 1)),
      counted: round(counted * scale),
      earned: round(earned * scale),
    })),
    requirements,
    dropped,
  }
}

// Placeholders for the items each component still expects ("Final exam", "Quiz 9"), so every
// future item can hold a simulated score.
function placeholders(scheme: Scheme, items: ItemResult[], overrides: Overrides): ItemResult[] {
  return scheme.components.flatMap((c) => {
    const listed = items.filter((i) => i.component === c.id && !i.partOf).length
    const count = overrides.components[c.id]?.count ?? c.count ?? 1
    return Array.from({ length: Math.max(0, count - listed) }, (_, k): ItemResult => {
      const id = `future:${c.id}:${listed + k + 1}`
      const o = overrides.items[id] ?? {}
      const whatIf = typeof o.score === 'number'
      return {
        id,
        name: count === 1 ? c.name : `${c.name} ${listed + k + 1}`,
        category: null,
        points: null,
        max: null,
        percent: whatIf ? (o.score as number) : null,
        whatIf,
        component: c.id,
        matchedBy: null,
        exempt: !!o.exempt,
        dropped: false,
        future: true,
      }
    })
  })
}

export function calculate(
  scheme: Scheme,
  entries: GradeEntry[],
  matches: Matches,
  overrides: Overrides = emptyOverrides(),
): Breakdown {
  const listed = assign(scheme, entries, matches, overrides)
  const items = moves([...listed, ...placeholders(scheme, listed, overrides)], overrides)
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
