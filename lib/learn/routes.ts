import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import {
  type Ctx,
  cached,
  clearCache,
  day,
  flag,
  type Handler,
  intParam,
  isoParam,
  mapLimit,
} from '../context.ts'
import { badRequest } from '../errors.ts'
import { LE, LearnError, LP, origin, type Raw, unavailable } from './client.ts'
import { learnUrl, proxyPath } from './html.ts'
import * as n from './normalize.ts'
import { SessionError } from './session.ts'
import { archivePaths, ZipWriter } from './zip.ts'

const id = /^\d{1,12}$/

// A course tool can be disabled per course. Report that instead of failing.
async function tool<T extends object, E extends object>(load: () => Promise<T>, empty: E) {
  try {
    return { available: true, ...(await load()) }
  } catch (error) {
    if (unavailable(error)) return { available: false, ...empty }
    throw error
  }
}

const unsafeInline =
  /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/javascript)/i

export function filenameFrom(disposition: string | null) {
  if (!disposition) return null
  const star = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {}
  }
  return disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? null
}

const nodeStream = (body: globalThis.ReadableStream<Uint8Array>) =>
  Readable.fromWeb(body as ReadableStream<Uint8Array>)

// Stream a LEARN file to the client with range support. Course files are untrusted, so
// anything a browser could execute on this origin is always sent as a download.
async function sendLearnFile(
  ctx: Ctx,
  path: string,
  {
    download = flag(ctx.query, 'download'),
    name,
    follow = false,
  }: { download?: boolean; name?: string; follow?: boolean } = {},
) {
  const headers: Record<string, string> = ctx.req.headers.range
    ? { range: ctx.req.headers.range }
    : {}
  let response = await ctx.learn.request(path, { headers })
  for (
    let hops = 0;
    follow && hops < 3 && response.status >= 300 && response.status < 400;
    hops++
  ) {
    const next = proxyPath(
      new URL(response.headers.get('location') || '', learnUrl(path) ?? undefined).href,
    )
    await response.body?.cancel().catch(() => {})
    if (!next) {
      throw new LearnError(
        'unsupported_redirect',
        502,
        'LEARN redirected outside the file proxy. Open learnUrl instead.',
      )
    }
    response = await ctx.learn.request(next, { headers })
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {})
    throw new LearnError('unsupported_redirect', 502, 'LEARN redirected this file.')
  }
  await ctx.learn.check(response)
  const res = ctx.res
  const type = response.headers.get('content-type') || 'application/octet-stream'
  const filename =
    name ||
    filenameFrom(response.headers.get('content-disposition')) ||
    decodeURIComponent(path.split('?')[0].split('/').pop() || 'file')
  res.statusCode = response.status
  for (const header of [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'last-modified',
    'etag',
  ]) {
    const value = response.headers.get(header)
    if (value) res.setHeader(header, value)
  }
  const mode = download || unsafeInline.test(type) ? 'attachment' : 'inline'
  res.setHeader('Content-Disposition', `${mode}; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // Defense in depth for anything opened directly. Chrome's PDF viewer is left alone.
  if (!/^application\/pdf/i.test(type)) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    )
  }
  if (!response.body) return res.end()
  await pipeline(nodeStream(response.body), res)
}

export async function courses(ctx: Ctx) {
  return cached('courses', 60000, async () => {
    const enrollments = await ctx.learn.paged(
      `${LP}/enrollments/myenrollments/?orgUnitTypeId=3&sortBy=-StartDate`,
    )
    const infos = await mapLimit(enrollments, 6, (e) =>
      ctx.learn.optional(`${LP}/courses/${e.OrgUnit.Id}`),
    )
    return enrollments.map((e, i) => n.course(e, infos[i]))
  })
}

async function currentCourses(ctx: Ctx) {
  const list = await courses(ctx)
  const only = ctx.query.get('courses')
  if (only) {
    const ids = only
      .split(',')
      .filter((x) => id.test(x))
      .map(Number)
    return list.filter((c) => c.id !== null && ids.includes(c.id))
  }
  return list.filter((c) => n.isCurrent(c, ctx.now()))
}

async function rootOrgUnit(ctx: Ctx) {
  return cached('root', 3600000, async () =>
    Number((await ctx.learn.json(`${LP}/organization/info`)).Identifier),
  )
}

async function calendarFor(ctx: Ctx, ou: number | string, from: string, to: string) {
  const query = `startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}`
  return (await ctx.learn.objects(`${LE}/${ou}/calendar/events/myEvents/?${query}`)).map(n.event)
}

async function newsFor(ctx: Ctx, ou: number | string) {
  return (await ctx.learn.json<Raw[]>(`${LE}/${ou}/news/`)).map((item) => n.announcement(ou, item))
}

type CourseRef = { id: number | null; code: string | null; name: string | null }

async function fanOut<T extends object>(ctx: Ctx, load: (ou: number) => Promise<T[]>) {
  const list = await currentCourses(ctx)
  const results = await mapLimit(list, 6, async (c) => {
    try {
      return { course: c, items: await load(c.id as number) }
    } catch (error) {
      if (unavailable(error)) return { course: c, items: [] as T[] }
      throw error
    }
  })
  const ref = (c: n.Course): CourseRef => ({ id: c.id, code: c.code, name: c.name })
  return results.flatMap((r) =>
    r.items.map((item) => {
      const own = (item as { course?: CourseRef }).course
      return { ...item, course: own?.name ? own : ref(r.course) }
    }),
  )
}

const whoami = (ctx: Ctx, refresh = true) => ctx.learn.json(`${LP}/users/whoami`, { refresh })

export const handlers = {
  async sessionStatus(ctx) {
    const state = await ctx.session.status()
    let status =
      state.blocked || (state.refreshing ? 'refreshing' : state.stored ? 'unknown' : 'missing')
    let user = null
    if (state.stored) {
      try {
        user = n.user(await whoami(ctx, false))
        status = 'active'
      } catch (error) {
        if (!(error instanceof SessionError)) throw error
        status = state.blocked || 'expired'
      }
    }
    return { status, user, obtainedAt: state.obtainedAt, refreshing: state.refreshing }
  },

  async sessionRefresh(ctx) {
    const record = await ctx.session.refresh({ force: true })
    clearCache()
    const user = n.user(await whoami(ctx))
    return { status: 'active', user, obtainedAt: record.obtainedAt }
  },

  async sessionForget(ctx) {
    await ctx.session.clear()
    clearCache()
    return { status: 'missing' }
  },

  async me(ctx) {
    return n.user(await whoami(ctx))
  },

  async courses(ctx) {
    const list = await courses(ctx)
    const current = flag(ctx.query, 'current') || flag(ctx.query, 'active')
    return { items: current ? list.filter((c) => n.isCurrent(c, ctx.now())) : list }
  },

  async course(ctx) {
    const { ou } = ctx.params
    const [info, list, updates, progress] = await Promise.all([
      ctx.learn.json(`${LP}/courses/${ou}`),
      courses(ctx),
      ctx.learn.optional(`${LE}/${ou}/updates/myUpdates`),
      ctx.learn.optional(`${LE}/${ou}/content/completions/mycount/?level=1`),
    ])
    const enrollment = list.find((c) => c.id === Number(ou))
    const count = progress?.Objects?.[0]
    return {
      ...n.course(null, info),
      ...(enrollment && {
        role: enrollment.role,
        lastAccessed: enrollment.lastAccessed,
        pinned: enrollment.pinned,
        active: enrollment.active,
      }),
      description: n.richTextOf(info.Description),
      unread: updates
        ? {
            discussions: updates.UnreadDiscussions ?? 0,
            assignmentFeedback: updates.UnreadAssignmentFeedback ?? 0,
            unattemptedQuizzes: updates.UnattemptedQuizzes ?? 0,
          }
        : null,
      progress: count ? { required: count.RequiredItems, completed: count.CompletedItems } : null,
      links: Object.fromEntries(
        [
          'announcements',
          'content',
          'grades',
          'assignments',
          'quizzes',
          'calendar',
          'discussions',
          'people',
          'crowdmark',
        ].map((name) => [name, `/api/v1/courses/${ou}/${name}`]),
      ),
    }
  },

  // Without a size LEARN sends a small thumbnail. It never upscales past the original.
  async courseImage(ctx) {
    const { ou } = ctx.params
    return sendLearnFile(ctx, `${LP}/courses/${ou}/image?width=2000&height=800`, {
      name: `${ou}.jpg`,
    })
  },

  async announcements(ctx) {
    const { ou } = ctx.params
    return tool(async () => ({ items: n.sortAnnouncements(await newsFor(ctx, ou)) }), { items: [] })
  },

  async announcement(ctx) {
    const { ou, item } = ctx.params
    return n.announcement(ou, await ctx.learn.json(`${LE}/${ou}/news/${item}`))
  },

  async announcementAttachment(ctx) {
    const { ou, item, file } = ctx.params
    return sendLearnFile(ctx, `${LE}/${ou}/news/${item}/attachments/${file}`)
  },

  async content(ctx) {
    const { ou } = ctx.params
    return tool(
      async () => {
        const toc = await ctx.learn.json(`${LE}/${ou}/content/toc`)
        return {
          courseId: Number(ou),
          modules: ((toc.Modules ?? []) as Raw[]).map((m) => n.contentModule(ou, m)),
        }
      },
      { courseId: Number(ou), modules: [] },
    )
  },

  async topic(ctx) {
    const { ou, item } = ctx.params
    return n.topic(ou, await ctx.learn.json(`${LE}/${ou}/content/topics/${item}`))
  },

  async topicFile(ctx) {
    const { ou, item } = ctx.params
    return sendLearnFile(ctx, `${LE}/${ou}/content/topics/${item}/file`)
  },

  async archive(ctx) {
    const { ou } = ctx.params
    const [toc, info] = await Promise.all([
      ctx.learn.json(`${LE}/${ou}/content/toc`),
      ctx.learn.optional(`${LP}/courses/${ou}`),
    ])
    let modules = ((toc.Modules ?? []) as Raw[]).map((m) => n.contentModule(ou, m))
    const only = ctx.query.get('module')
    if (only) {
      if (!id.test(only)) throw badRequest('module must be a module id.')
      const found = n.findModule(modules, Number(only))
      if (!found) throw new LearnError('not_found', 404, 'Module not found.')
      modules = [found]
    }
    const files: { t: n.Topic; folders: string[] }[] = []
    n.walkTopics(modules, (t, folders) => {
      if (t.fileUrl) files.push({ t, folders })
    })
    const pathFor = archivePaths()
    const res = ctx.res
    const label = (info?.Code || `course-${ou}`) + (only ? `-module-${only}` : '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(`${label}.zip`)}`,
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const zip = new ZipWriter(
      (chunk) =>
        new Promise<void>((resolve, reject) => {
          if (res.destroyed) return reject(new Error('client_closed'))
          if (res.write(chunk)) resolve()
          else res.once('drain', resolve)
        }),
    )
    const skipped: string[] = []
    try {
      for (const { t, folders } of files) {
        const response = await ctx.learn.request(`${LE}/${ou}/content/topics/${t.id}/file`)
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {})
          skipped.push(`${[...folders, t.title].join(' / ')} (HTTP ${response.status})`)
          continue
        }
        const name =
          t.fileName || filenameFrom(response.headers.get('content-disposition')) || t.title
        await zip.add(pathFor(folders, name), nodeStream(response.body), { date: t.updatedAt })
      }
      if (skipped.length) await zip.add('SKIPPED.txt', [Buffer.from(`${skipped.join('\n')}\n`)])
      await zip.finish()
      res.end()
    } catch (error) {
      res.destroy(error as Error)
    }
  },

  // LEARN's own gradebook. The grades route merges Crowdmark in (lib/grading/gradebook.ts).
  async learnGrades(ctx) {
    const { ou } = ctx.params
    const [items, values, categories, final] = await Promise.all([
      ctx.learn.optional<Raw[]>(`${LE}/${ou}/grades/`, []),
      ctx.learn.optional<Raw[]>(`${LE}/${ou}/grades/values/myGradeValues/`),
      ctx.learn.optional<Raw[]>(`${LE}/${ou}/grades/categories/`, []),
      ctx.learn.optional(`${LE}/${ou}/grades/final/values/myGradeValue`),
    ])
    if (!values) return { available: false, ...n.grades(ou, {}) }
    return { available: true, ...n.grades(ou, { items, values, categories, final }) }
  },

  async assignments(ctx) {
    const { ou } = ctx.params
    return tool(
      async () => ({
        items: (await ctx.learn.json<Raw[]>(`${LE}/${ou}/dropbox/folders/`)).map((f) =>
          n.assignment(ou, f),
        ),
      }),
      { items: [] },
    )
  },

  async assignment(ctx) {
    const { ou, item } = ctx.params
    const [folder, entries] = await Promise.all([
      ctx.learn.json(`${LE}/${ou}/dropbox/folders/${item}`),
      ctx.learn.optional<Raw[]>(
        `${LE}/${ou}/dropbox/folders/${item}/submissions/mysubmissions/`,
        [],
      ),
    ])
    return { ...n.assignment(ou, folder), submissions: n.submissions(ou, item, entries) }
  },

  async assignmentAttachment(ctx) {
    const { ou, item, file } = ctx.params
    return sendLearnFile(ctx, `${LE}/${ou}/dropbox/folders/${item}/attachments/${file}`)
  },

  async submissionFile(ctx) {
    const { ou, item, submission, file } = ctx.params
    return sendLearnFile(
      ctx,
      `${LE}/${ou}/dropbox/folders/${item}/submissions/${submission}/files/${file}`,
    )
  },

  async feedbackFile(ctx) {
    const { ou, item, entityType, entity, file } = ctx.params
    if (!['user', 'group'].includes(entityType))
      throw new LearnError('not_found', 404, 'Not found.')
    return sendLearnFile(
      ctx,
      `${LE}/${ou}/dropbox/folders/${item}/feedback/${entityType}/${entity}/attachments/${file}`,
    )
  },

  async quizzes(ctx) {
    const { ou } = ctx.params
    return tool(
      async () => ({
        items: (await ctx.learn.objects(`${LE}/${ou}/quizzes/`)).map((q) => n.quiz(ou, q)),
      }),
      { items: [] },
    )
  },

  async courseCalendar(ctx) {
    const { ou } = ctx.params
    const from = isoParam(ctx.query, 'from', ctx.now() - 7 * day)
    const to = isoParam(ctx.query, 'to', ctx.now() + 60 * day)
    return tool(
      async () => ({ from, to, items: n.sortEvents(await calendarFor(ctx, ou, from, to)) }),
      {
        from,
        to,
        items: [],
      },
    )
  },

  async discussions(ctx) {
    const { ou } = ctx.params
    return tool(
      async () => {
        const forums = await ctx.learn.json<Raw[]>(`${LE}/${ou}/discussions/forums/`)
        const topics = await mapLimit(forums, 4, (f) =>
          ctx.learn.optional<Raw[]>(`${LE}/${ou}/discussions/forums/${f.ForumId}/topics/`, []),
        )
        return { items: forums.map((f, i) => n.forum(ou, f, topics[i])) }
      },
      { items: [] },
    )
  },

  async posts(ctx) {
    const { ou, forum, item } = ctx.params
    const posts = await ctx.learn.json(
      `${LE}/${ou}/discussions/forums/${forum}/topics/${item}/posts/`,
    )
    const list: Raw[] = Array.isArray(posts) ? posts : (posts.Objects ?? posts.Items ?? [])
    return { items: list.map(n.post) }
  },

  async people(ctx) {
    const { ou } = ctx.params
    const role = ctx.query.get('role')?.toLowerCase()
    return tool(
      async () => {
        const people = (await ctx.learn.json<Raw[]>(`${LE}/${ou}/classlist/`)).map(n.person)
        return { items: role ? people.filter((p) => p.role?.toLowerCase() === role) : people }
      },
      { items: [] },
    )
  },

  async notifications(ctx) {
    const wanted = (ctx.query.get('category') || 'updates,alerts,messages').split(',')
    if (wanted.some((c) => !(c in n.alertCategories)))
      throw badRequest('category must be updates, alerts or messages.')
    const root = await rootOrgUnit(ctx)
    const lists = await Promise.all(
      wanted.map(async (category) => {
        const payload = await ctx.learn.json(
          `/d2l/NavigationArea/${root}/ActivityFeed/GetAlertsDaylight?Category=${n.alertCategories[category]}&isXhr=true&requestId=1`,
        )
        return n.alertItems(payload).map((item) => ({ category, ...item }))
      }),
    )
    return { items: lists.flat().sort((a, b) => String(b.date).localeCompare(String(a.date))) }
  },

  async allAnnouncements(ctx) {
    const since = ctx.query.get('since') ? isoParam(ctx.query, 'since') : null
    const limit = intParam(ctx.query, 'limit', 50, 500)
    const items = (await fanOut(ctx, (ou) => newsFor(ctx, ou)))
      .filter((a) => !since || String(a.date) >= since)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    return { items: items.slice(0, limit), total: items.length }
  },

  async allCalendar(ctx) {
    const from = isoParam(ctx.query, 'from', ctx.now() - 7 * day)
    const to = isoParam(ctx.query, 'to', ctx.now() + 60 * day)
    return {
      from,
      to,
      items: n.sortEvents(await fanOut(ctx, (ou) => calendarFor(ctx, ou, from, to))),
    }
  },

  async upcoming(ctx) {
    const days = intParam(ctx.query, 'days', 14, 180)
    const now = new Date(ctx.now()).toISOString()
    const to = new Date(ctx.now() + days * day).toISOString()
    const items = await fanOut(ctx, (ou) => calendarFor(ctx, ou, now, to))
    return {
      from: now,
      to,
      items: n.sortEvents(items.filter((e) => String(e.end || e.start) >= now)),
    }
  },

  // Where a course quickLink (the links LEARN puts in announcements) leads. LEARN answers one
  // with a redirect to the page it names; the frontend opens that page in DWO when it can.
  async resolveLink(ctx) {
    const { ou } = ctx.params
    let url: URL
    try {
      url = new URL(ctx.query.get('url') ?? '', origin)
    } catch {
      throw badRequest('url must be a quickLink in this course.')
    }
    if (
      url.origin !== origin ||
      url.pathname !== '/d2l/common/dialogs/quickLink/quickLink.d2l' ||
      url.searchParams.get('ou') !== ou ||
      url.href.length > 1024
    )
      throw badRequest('url must be a quickLink in this course.')
    const path = url.pathname + url.search
    return cached(`link:${path}`, day, async () => {
      const response = await ctx.learn.request(path)
      await response.body?.cancel().catch(() => {})
      const location =
        response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
      const target = location ? new URL(location, origin) : null
      return { url: target?.origin === origin ? target.href : null }
    })
  },

  async files(ctx) {
    const path = proxyPath(ctx.query.get('url'))
    if (!path) throw badRequest('url must be a LEARN file or API path.')
    return sendLearnFile(ctx, path, { follow: true })
  },

  async raw(ctx) {
    const path = proxyPath(ctx.rawPath + ctx.rawSearch)
    if (!path?.startsWith('/d2l/api/')) throw badRequest('raw only reads /d2l/api/le|lp/... paths.')
    const response = await ctx.learn.request(path)
    const res = ctx.res
    res.statusCode = response.status >= 300 && response.status < 400 ? 502 : response.status
    res.setHeader(
      'Content-Type',
      response.headers.get('content-type') || 'application/octet-stream',
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const disposition = response.headers.get('content-disposition')
    if (disposition) {
      res.setHeader(
        'Content-Disposition',
        `attachment; ${disposition.replace(/^\s*(inline|attachment)\s*;?\s*/i, '')}`,
      )
    }
    if (!response.body) return res.end()
    await pipeline(nodeStream(response.body), res)
  },
} satisfies Record<string, Handler>
