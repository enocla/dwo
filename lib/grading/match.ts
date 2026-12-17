import type { Model } from './model.ts'
import type { Component, Scheme } from './scheme.ts'

// A gradebook entry the calculator can count: a LEARN grade item or a Crowdmark assessment.
export interface GradeEntry {
  id: string
  name: string
  source: 'learn' | 'crowdmark'
  category: string | null
  points: number | null
  max: number | null
  // 0–100, or null while ungraded.
  percent: number | null
  bonus: boolean
  excluded: boolean
}

export type Matches = Record<string, string | null>

const words = (s: string | null) =>
  (s ?? '')
    .toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

// Without a model: score each component by its keywords and name against the item's name and
// LEARN category. Short keywords ("a", "q", "mt") only count before a number, as in "A3".
export function keywordMatch(entry: GradeEntry, components: Component[]) {
  const name = words(entry.name)
  const category = words(entry.category)
  let best: { id: string; score: number } | null = null
  let tie = false
  for (const c of components) {
    let score = 0
    const own = words(c.name)
    const stem = (w: string) => w.replace(/(es|s)$/, '')
    if (category.length && own.some((w) => category.map(stem).includes(stem(w)))) score += 3
    for (const keyword of c.keywords) {
      const parts = words(keyword)
      if (!parts.length) continue
      if (parts.length === 1 && parts[0].length <= 2) {
        const at = name.indexOf(parts[0])
        if (at >= 0 && /^\d+$/.test(name[at + 1] ?? '')) score += 2
      } else if (parts.every((p) => name.map(stem).includes(stem(p)))) {
        score += 2
      }
    }
    if (c.kind === 'exam' && name.includes('final') && name.includes('exam')) score += 2
    if (score <= 0) continue
    if (!best || score > best.score) {
      best = { id: c.id, score }
      tie = false
    } else if (score === best.score) {
      tie = true
    }
  }
  return best && !tie ? best.id : null
}

export const matchSchema = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { item: { type: 'string' }, component: { type: ['string', 'null'] } },
        required: ['item', 'component'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
}

const matchPrompt = `You match a student's gradebook items to the assessment components of their course's grading scheme. Answer with JSON only: {"matches":[{"item": item id, "component": component id or null}]}, one entry for every item given.

Use the item's name and its gradebook category. An item belongs to a component when it is one of that component's assessments (for example "A3" or "Assignment 3 - Graphs" belongs to assignments, "Quiz 4 (Online)" to quizzes, "MT1" to the first midterm). Use null for items that are not part of the grade (surveys, practice, attendance checks the scheme doesn't count) and for totals or subtotals. Several items can share a component.`

// Ask the model to place the items it hasn't seen yet. Items already matched are shown as
// examples so naming stays consistent.
export async function modelMatch(
  model: Model,
  scheme: Scheme,
  entries: GradeEntry[],
  known: Matches,
): Promise<{ matches: Matches; model: string }> {
  const ids = new Set(scheme.components.map((c) => c.id))
  const examples = Object.entries(known)
    .slice(0, 40)
    .map(([item, component]) => ({ item, component }))
  const user = JSON.stringify({
    components: scheme.components.map(({ id, name, kind, count, keywords }) => ({
      id,
      name,
      kind,
      count,
      keywords,
    })),
    alreadyMatched: examples,
    items: entries.map((e) => ({
      id: e.id,
      name: e.name,
      category: e.category,
      outOf: e.max,
      bonus: e.bonus || undefined,
      excludedFromFinal: e.excluded || undefined,
    })),
  })
  const { value, model: used } = await model.json<{ matches?: unknown[] }>({
    name: 'matches',
    system: matchPrompt,
    user,
    schema: matchSchema,
  })
  const wanted = new Set(entries.map((e) => e.id))
  const matches: Matches = {}
  for (const m of Array.isArray(value?.matches) ? value.matches : []) {
    const { item, component } = (m ?? {}) as { item?: unknown; component?: unknown }
    if (typeof item !== 'string' || !wanted.has(item)) continue
    matches[item] = typeof component === 'string' && ids.has(component) ? component : null
  }
  return { matches, model: used }
}
