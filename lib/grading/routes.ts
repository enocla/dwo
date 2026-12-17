import { createHash } from 'node:crypto'
import type { Ctx, Handler } from '../context.ts'
import { handlers as crowdmarkHandlers } from '../crowdmark/routes.ts'
import type { Documents } from '../documents.ts'
import { ApiError, badRequest } from '../errors.ts'
import { readJson } from '../http.ts'
import { LE, type Raw } from '../learn/client.ts'
import * as n from '../learn/normalize.ts'
import { courses, handlers as learnHandlers } from '../learn/routes.ts'
import { outlineCode, outlineText, titleOf, viewUrl } from '../outline/client.ts'
import { calculate, cleanOverrides, emptyOverrides, type Overrides } from './calculate.ts'
import { type GradeEntry, type Matches, modelMatch } from './match.ts'
import { cleanScheme, type Scheme, schemePrompt, schemeSchema } from './scheme.ts'

// Stored per course in lib/documents.ts.
export interface OutlineDoc {
  code: string | null
  url: string | null
  title: string | null
  text: string
  hash: string
  // How DWO found it: a LEARN content link, the outline viewer's search, or pasted by you.
  source: 'link' | 'search' | 'pasted'
  fetchedAt: string
}
interface SchemeDoc {
  outlineHash: string
  scheme: Scheme
  model: string
  parsedAt: string
}
interface MatchDoc {
  schemeHash: string
  matches: Matches
  model: string | null
  updatedAt: string
}

const docKeys = (ou: string) => ({
  outline: `outlines/${ou}.json`,
  scheme: `grading/${ou}/scheme.json`,
  matches: `grading/${ou}/matches.json`,
  overrides: `grading/${ou}/overrides.json`,
})
const cooldownKey = 'dwo:grading:model-cooldown'
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
const minText = 200
const maxText = 120000

function documents(ctx: Ctx): Documents {
  if (!ctx.documents)
    throw new ApiError('documents_not_configured', 503, 'Document storage is not configured.')
  return ctx.documents
}

// ---- Gradebook ----

const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
// A Crowdmark assessment that is also a LEARN grade item ("Midterm 1" and "Midterm 1 (STAT 231)").
export function sameAssessment(a: string, b: string) {
  const x = new Set(tokens(a))
  const y = new Set(tokens(b))
  const [small, large] = x.size <= y.size ? [x, y] : [y, x]
  if (!small.size) return false
  if (![...small].every((t) => large.has(t))) return false
  return small.size === large.size || small.size >= 2
}

// LEARN grade items, plus Crowdmark assessments LEARN doesn't list. When both have one, the
// LEARN item counts, with Crowdmark's score while LEARN has none.
export async function gradebook(ctx: Ctx): Promise<GradeEntry[]> {
  const [grades, crowdmark] = await Promise.all([
    learnHandlers.grades(ctx) as Promise<ReturnType<typeof n.grades> & { available: boolean }>,
    (crowdmarkHandlers.courseCrowdmark(ctx) as Promise<{ items: Raw[] }>).catch(() => ({
      items: [] as Raw[],
    })),
  ])
  const categories = new Map(grades.categories.map((c) => [c.id, c.name]))
  const entries: GradeEntry[] = grades.items
    .filter((i) => i.id !== null && i.name)
    .map((i) => ({
      id: `learn:${i.id}`,
      name: i.name,
      source: 'learn' as const,
      category: (i.categoryId !== null && categories.get(i.categoryId)) || null,
      points: i.score?.points ?? null,
      max: i.score?.max ?? i.maxPoints ?? null,
      percent:
        i.score?.points !== null && i.score?.points !== undefined && (i.score.max ?? i.maxPoints)
          ? (i.score.points / ((i.score.max ?? i.maxPoints) as number)) * 100
          : null,
      bonus: !!i.bonus,
      excluded: !!i.excluded,
    }))
  for (const a of crowdmark.items) {
    if (!a?.id || !a.title) continue
    const twin = entries.find((e) => e.source === 'learn' && sameAssessment(e.name, a.title))
    if (twin) {
      if (twin.percent === null && typeof a.percent === 'number') twin.percent = a.percent
      continue
    }
    entries.push({
      id: `crowdmark:${String(a.id).slice(0, 80)}`,
      name: a.title,
      source: 'crowdmark',
      category: null,
      points: null,
      max: null,
      percent: typeof a.percent === 'number' ? a.percent : null,
      bonus: false,
      excluded: false,
    })
  }
  return entries
}

// ---- Outline ----

// outline.uwaterloo.ca links in the course's content, in content order.
async function linkedOutlines(ctx: Ctx, ou: string) {
  const toc = await ctx.learn.optional(`${LE}/${ou}/content/toc`)
  const modules = ((toc?.Modules ?? []) as Raw[]).map((m) => n.contentModule(ou, m))
  const codes: string[] = []
  n.walkTopics(modules, (t) => {
    const code = outlineCode(t.url)
    if (code && !codes.includes(code)) codes.push(code)
  })
  return codes
}

// "STAT 231 - Fall 2026" → course "STAT 231", term "Fall 2026".
function courseLabel(name: string | null | undefined) {
  const [course, term] = (name ?? '').split(' - ')
  return { course: course?.trim() || null, term: term?.trim() || null }
}

async function searchOutline(ctx: Ctx, ou: string) {
  const course = (await courses(ctx)).find((c) => c.id === Number(ou))
  const { course: code, term } = courseLabel(course?.name)
  if (!code) return null
  const results = await ctx.outline.search(code)
  const wanted = term?.toLowerCase()
  const exact = results.find(
    (r) => wanted && r.label.toLowerCase().includes(wanted) && sameAssessment(r.label, code),
  )
  return exact?.code ?? null
}

async function fetchOutline(ctx: Ctx, code: string, source: OutlineDoc['source']) {
  const { html } = await ctx.outline.page(`/viewer/view/${code}`)
  const text = outlineText(html).slice(0, maxText)
  if (text.length < minText)
    throw new ApiError('outline_empty', 502, 'The outline page had no readable text.')
  return {
    code,
    url: viewUrl(code),
    title: titleOf(html),
    text,
    hash: hash(text),
    source,
    fetchedAt: new Date(ctx.now()).toISOString(),
  } satisfies OutlineDoc
}

async function discoverOutline(ctx: Ctx, ou: string): Promise<OutlineDoc> {
  const linked = await linkedOutlines(ctx, ou)
  if (linked.length) return fetchOutline(ctx, linked[0], 'link')
  const found = await searchOutline(ctx, ou)
  if (found) return fetchOutline(ctx, found, 'search')
  throw new ApiError(
    'outline_not_found',
    404,
    "This course doesn't link an outline on LEARN and the outline search found none for this term. Paste the outline's address or text.",
  )
}

async function loadOutline(ctx: Ctx, ou: string, refetch = false) {
  const docs = documents(ctx)
  const key = docKeys(ou).outline
  const stored = await docs.read<OutlineDoc>(key)
  if (stored && !(refetch && stored.source !== 'pasted')) return stored
  const fresh = stored?.code
    ? await fetchOutline(ctx, stored.code, stored.source)
    : await discoverOutline(ctx, ou)
  await docs.write(key, fresh)
  return fresh
}

// ---- Scheme and matches ----

async function cooling(ctx: Ctx) {
  return !!(await ctx.store?.get(cooldownKey).catch(() => null))
}
async function coolDown(ctx: Ctx, error: unknown) {
  if (error instanceof ApiError && error.code === 'model_unavailable')
    await ctx.store?.set(cooldownKey, '1', (error.retryAfter ?? 1800) * 1000).catch(() => {})
}

const parsing = new Map<string, Promise<SchemeDoc>>()
async function loadScheme(ctx: Ctx, ou: string, outline: OutlineDoc, force = false) {
  const docs = documents(ctx)
  const key = docKeys(ou).scheme
  const stored = force ? null : await docs.read<SchemeDoc>(key)
  if (stored && stored.outlineHash === outline.hash) return stored
  if (!force && (await cooling(ctx)))
    throw new ApiError(
      'model_unavailable',
      503,
      'The model is unavailable right now. Retry later.',
      600,
    )
  const run =
    parsing.get(ou) ??
    (async () => {
      try {
        const { value, model } = await ctx.model.json({
          name: 'grading_scheme',
          system: schemePrompt,
          user: `Course outline${outline.title ? ` (${outline.title})` : ''}:\n\n${outline.text}`,
          schema: schemeSchema,
        })
        const scheme = cleanScheme(value)
        if (!scheme)
          throw new ApiError(
            'scheme_not_found',
            422,
            "The model found no grade weights in this outline. Check it's the right outline, or paste the grading section.",
          )
        const doc: SchemeDoc = {
          outlineHash: outline.hash,
          scheme,
          model,
          parsedAt: new Date(ctx.now()).toISOString(),
        }
        await docs.write(key, doc)
        return doc
      } catch (error) {
        await coolDown(ctx, error)
        throw error
      } finally {
        parsing.delete(ou)
      }
    })()
  parsing.set(ou, run)
  return run
}

// The model matches only items it hasn't seen. Without a model, calculate() falls back to
// keywords for those and the next request tries again.
async function loadMatches(ctx: Ctx, ou: string, scheme: SchemeDoc, entries: GradeEntry[]) {
  const docs = documents(ctx)
  const key = docKeys(ou).matches
  const schemeHash = hash(scheme.scheme)
  const stored = await docs.read<MatchDoc>(key)
  const doc: MatchDoc =
    stored?.schemeHash === schemeHash
      ? stored
      : { schemeHash, matches: {}, model: null, updatedAt: new Date(ctx.now()).toISOString() }
  const unknown = entries.filter((e) => !(e.id in doc.matches))
  let pending = false
  if (unknown.length && !(await cooling(ctx))) {
    try {
      const { matches, model } = await modelMatch(ctx.model, scheme.scheme, unknown, doc.matches)
      // Items the model skipped are left out of the record and asked about next time.
      Object.assign(doc.matches, matches)
      doc.model = model
      doc.updatedAt = new Date(ctx.now()).toISOString()
      await docs.write(key, doc)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      await coolDown(ctx, error)
      pending = true
    }
  } else if (unknown.length) {
    pending = true
  }
  return { doc, pending: pending ? unknown.filter((e) => !(e.id in doc.matches)).length : 0 }
}

async function loadOverrides(ctx: Ctx, ou: string) {
  const stored = await documents(ctx).read<Overrides>(docKeys(ou).overrides)
  return stored ? { ...emptyOverrides(), ...stored } : emptyOverrides()
}

// Problems that leave the page usable (no outline yet, model over its limit) are answered in
// the body with `status`, so the client can show them next to the gradebook.
const expected = [
  'outline_not_found',
  'outline_sign_in_required',
  'session_refreshing',
  'worker_outdated',
  'outline_empty',
  'model_unavailable',
  'model_failed',
  'scheme_not_found',
  'approval_required',
]
async function courseGrade(ctx: Ctx, { force = false, refetch = false } = {}) {
  const { ou } = ctx.params
  const [entries, overrides] = await Promise.all([gradebook(ctx), loadOverrides(ctx, ou)])
  let outline: OutlineDoc | null = null
  try {
    outline = await loadOutline(ctx, ou, refetch)
    const scheme = await loadScheme(ctx, ou, outline, force)
    const { doc, pending } = await loadMatches(ctx, ou, scheme, entries)
    return {
      status: 'ready',
      courseId: Number(ou),
      outline: outlineMeta(outline),
      scheme: scheme.scheme,
      parsedBy: scheme.model,
      parsedAt: scheme.parsedAt,
      matchedBy: doc.model,
      pendingMatches: pending,
      overrides,
      result: calculate(scheme.scheme, entries, doc.matches, overrides),
    }
  } catch (error) {
    if (!(error instanceof ApiError) || !expected.includes(error.code)) throw error
    if (error.retryAfter) ctx.res.setHeader('Retry-After', String(error.retryAfter))
    // Where to read the outline yourself, to paste it.
    const code = outline?.code ?? (await linkedOutlines(ctx, ou).catch(() => []))[0]
    return {
      status: error.code,
      courseId: Number(ou),
      error: { code: error.code, message: error.message, retryAfter: error.retryAfter ?? null },
      outline: outline && outlineMeta(outline),
      outlineUrl: code ? viewUrl(code) : null,
      overrides,
      items: entries,
    }
  }
}

const outlineMeta = ({ text, ...meta }: OutlineDoc) => ({ ...meta, length: text.length })

async function body(ctx: Ctx) {
  try {
    return ((await readJson(ctx.req)) ?? {}) as Record<string, unknown>
  } catch {
    throw badRequest('Send a JSON body.')
  }
}

export const handlers = {
  async outline(ctx) {
    const doc = await loadOutline(ctx, ctx.params.ou, ctx.query.get('refresh') === '1')
    return { ...doc, length: doc.text.length }
  },

  // Point a course at an outline by its viewer address, or paste the outline's text.
  async outlineSet(ctx) {
    const { ou } = ctx.params
    const input = await body(ctx)
    let doc: OutlineDoc
    if (typeof input.url === 'string') {
      const code = outlineCode(input.url)
      if (!code) throw badRequest('url must be an outline.uwaterloo.ca/viewer/view/… address.')
      doc = await fetchOutline(ctx, code, 'link')
    } else if (typeof input.text === 'string') {
      const text = input.text.trim().slice(0, maxText)
      if (text.length < minText)
        throw badRequest(`Paste at least ${minText} characters of the outline.`)
      doc = {
        code: null,
        url: null,
        title: typeof input.title === 'string' ? input.title.slice(0, 200) : null,
        text,
        hash: hash(text),
        source: 'pasted',
        fetchedAt: new Date(ctx.now()).toISOString(),
      }
    } else {
      throw badRequest('Send {"url": …} or {"text": …}.')
    }
    await documents(ctx).write(docKeys(ou).outline, doc)
    return courseGrade(ctx)
  },

  // Forget the course's outline and what was read from it. Your overrides stay.
  async outlineForgetCourse(ctx) {
    const keys = docKeys(ctx.params.ou)
    const docs = documents(ctx)
    await Promise.all([
      docs.remove(keys.outline),
      docs.remove(keys.scheme),
      docs.remove(keys.matches),
    ])
    return { removed: true }
  },

  async courseGrade(ctx) {
    return courseGrade(ctx)
  },

  // Read the outline again with the model. ?outline=1 also fetches the outline again.
  async courseGradeRefresh(ctx) {
    await ctx.store?.del(cooldownKey).catch(() => {})
    return courseGrade(ctx, { force: true, refetch: ctx.query.get('outline') === '1' })
  },

  async courseGradeOverrides(ctx) {
    const overrides = cleanOverrides(await body(ctx))
    overrides.updatedAt = new Date(ctx.now()).toISOString()
    await documents(ctx).write(docKeys(ctx.params.ou).overrides, overrides)
    return courseGrade(ctx)
  },

  async outlineStatus(ctx) {
    return ctx.outlineSession.status()
  },

  async outlineForget(ctx) {
    await ctx.outlineSession.clear()
    return { stored: false }
  },
} satisfies Record<string, Handler>
