import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { LE, LP, LearnError } from './client.js'
import { SessionError } from './session.js'
import { proxyPath, learnUrl } from './html.js'
import * as n from './normalize.js'
import { ZipWriter, archivePaths } from './zip.js'

const id = /^\d{1,12}$/
const day = 86400000

// ---------- helpers ----------

const memo = new Map()
export function clearCache() { memo.clear() }
async function cached(key, ttlMs, load) {
  const hit = memo.get(key)
  if (hit && hit.expires > Date.now()) return hit.value
  const value = await load()
  memo.set(key, { value, expires: Date.now() + ttlMs })
  return value
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  }))
  return results
}

function bad(message) {
  return new LearnError('invalid_request', 400, message)
}

function isoParam(query, name, fallback) {
  const value = query.get(name)
  if (!value) return new Date(fallback).toISOString()
  const time = Date.parse(value)
  if (!Number.isFinite(time)) throw bad(`${name} must be an ISO date.`)
  return new Date(time).toISOString()
}

function intParam(query, name, fallback, max) {
  const value = query.get(name)
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) throw bad(`${name} must be 1-${max}.`)
  return Number(value)
}

const flag = (query, name) => ['1', 'true', 'yes'].includes(query.get(name))

// A course tool can be disabled per course. Report that instead of failing.
async function tool(load, empty) {
  try {
    return { available: true, ...(await load()) }
  } catch (error) {
    if (error instanceof LearnError && ['forbidden', 'not_found'].includes(error.code)) return { available: false, ...empty }
    throw error
  }
}

const unsafeInline = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/javascript)/i

function filenameFrom(disposition) {
  if (!disposition) return null
  const star = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) { try { return decodeURIComponent(star[1]) } catch {} }
  return disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? null
}

// Stream a LEARN file to the client with range support. Course files are untrusted, so
// anything a browser could execute on this origin is always sent as a download.
async function sendLearnFile(ctx, path, { download = flag(ctx.query, 'download'), name, follow = false } = {}) {
  const headers = ctx.req.headers.range ? { range: ctx.req.headers.range } : {}
  let response = await ctx.learn.request(path, { headers })
  for (let hops = 0; follow && hops < 3 && response.status >= 300 && response.status < 400; hops++) {
    const next = proxyPath(new URL(response.headers.get('location') || '', learnUrl(path)).href)
    await response.body?.cancel().catch(() => {})
    if (!next) throw new LearnError('unsupported_redirect', 502, 'LEARN redirected outside the file proxy. Open learnUrl instead.')
    response = await ctx.learn.request(next, { headers })
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {})
    throw new LearnError('unsupported_redirect', 502, 'LEARN redirected this file.')
  }
  await ctx.learn.check(response)
  const res = ctx.res
  const type = response.headers.get('content-type') || 'application/octet-stream'
  const filename = name || filenameFrom(response.headers.get('content-disposition')) ||
    decodeURIComponent(path.split('?')[0].split('/').pop() || 'file')
  res.statusCode = response.status
  for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const value = response.headers.get(header)
    if (value) res.setHeader(header, value)
  }
  const mode = download || unsafeInline.test(type) ? 'attachment' : 'inline'
  res.setHeader('Content-Disposition', `${mode}; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // Defense in depth for anything opened directly. Chrome's PDF viewer is left alone.
  if (!/^application\/pdf/i.test(type)) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox")
  }
  if (!response.body) return res.end()
  await pipeline(Readable.fromWeb(response.body), res)
}

async function courses(ctx) {
  return cached('courses', 60000, async () => {
    const enrollments = await ctx.learn.paged(`${LP}/enrollments/myenrollments/?orgUnitTypeId=3&sortBy=-StartDate`)
    const infos = await mapLimit(enrollments, 6, e => ctx.learn.optional(`${LP}/courses/${e.OrgUnit.Id}`))
    return enrollments.map((e, i) => n.course(e, infos[i]))
  })
}

async function currentCourses(ctx) {
  const list = await courses(ctx)
  const only = ctx.query.get('courses')
  if (only) {
    const ids = only.split(',').filter(x => id.test(x)).map(Number)
    return list.filter(c => ids.includes(c.id))
  }
  return list.filter(c => n.isCurrent(c, ctx.now()))
}

async function rootOrgUnit(ctx) {
  return cached('root', 3600000, async () => Number((await ctx.learn.json(`${LP}/organization/info`)).Identifier))
}

async function calendarFor(ctx, ou, from, to) {
  const query = `startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}`
  return (await ctx.learn.objects(`${LE}/${ou}/calendar/events/myEvents/?${query}`)).map(n.event)
}

async function newsFor(ctx, ou) {
  return (await ctx.learn.json(`${LE}/${ou}/news/`)).map(item => n.announcement(ou, item))
}

async function fanOut(ctx, load) {
  const list = await currentCourses(ctx)
  const results = await mapLimit(list, 6, async c => {
    try {
      return { course: c, items: await load(c.id) }
    } catch (error) {
      if (error instanceof LearnError && ['forbidden', 'not_found'].includes(error.code)) return { course: c, items: [] }
      throw error
    }
  })
  const ref = c => ({ id: c.id, code: c.code, name: c.name })
  return results.flatMap(r => r.items.map(item => ({ ...item, course: item.course?.name ? item.course : ref(r.course) })))
}

// ---------- handlers ----------

const handlers = {
  async sessionStatus(ctx) {
    const state = await ctx.session.status()
    let status = state.blocked || (state.refreshing ? 'refreshing' : state.stored ? 'unknown' : 'missing')
    let user = null
    if (state.stored) {
      try {
        user = n.user(await ctx.learn.json(`${LP}/users/whoami`, { refresh: false }))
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
    const user = n.user(await ctx.learn.json(`${LP}/users/whoami`))
    return { status: 'active', user, obtainedAt: record.obtainedAt }
  },

  async sessionForget(ctx) {
    await ctx.session.clear()
    clearCache()
    return { status: 'missing' }
  },

  async me(ctx) {
    return n.user(await ctx.learn.json(`${LP}/users/whoami`))
  },

  async courses(ctx) {
    const list = await courses(ctx)
    const current = flag(ctx.query, 'current') || flag(ctx.query, 'active')
    return { items: current ? list.filter(c => n.isCurrent(c, ctx.now())) : list }
  },

  async course(ctx) {
    const { ou } = ctx.params
    const [info, list, updates, progress] = await Promise.all([
      ctx.learn.json(`${LP}/courses/${ou}`),
      courses(ctx),
      ctx.learn.optional(`${LE}/${ou}/updates/myUpdates`),
      ctx.learn.optional(`${LE}/${ou}/content/completions/mycount/?level=1`)
    ])
    const enrollment = list.find(c => c.id === Number(ou))
    const count = progress?.Objects?.[0]
    return {
      ...n.course(null, info),
      ...(enrollment && { role: enrollment.role, lastAccessed: enrollment.lastAccessed, pinned: enrollment.pinned, active: enrollment.active }),
      description: n.richTextOf(info.Description),
      unread: updates ? {
        discussions: updates.UnreadDiscussions ?? 0,
        assignmentFeedback: updates.UnreadAssignmentFeedback ?? 0,
        unattemptedQuizzes: updates.UnattemptedQuizzes ?? 0
      } : null,
      progress: count ? { required: count.RequiredItems, completed: count.CompletedItems } : null,
      links: Object.fromEntries(['announcements', 'content', 'grades', 'assignments', 'quizzes', 'calendar', 'discussions', 'people']
        .map(name => [name, `/api/v1/courses/${ou}/${name}`]))
    }
  },

  // Without a size LEARN sends a small thumbnail. It never upscales past the original.
  async courseImage(ctx) {
    const { ou } = ctx.params
    return sendLearnFile(ctx, `${LP}/courses/${ou}/image?width=2000&height=800`, { name: `${ou}.jpg` })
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
    return tool(async () => {
      const toc = await ctx.learn.json(`${LE}/${ou}/content/toc`)
      return { courseId: Number(ou), modules: (toc.Modules ?? []).map(m => n.contentModule(ou, m)) }
    }, { courseId: Number(ou), modules: [] })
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
      ctx.learn.optional(`${LP}/courses/${ou}`)
    ])
    let modules = (toc.Modules ?? []).map(m => n.contentModule(ou, m))
    const only = ctx.query.get('module')
    if (only) {
      if (!id.test(only)) throw bad('module must be a module id.')
      const found = n.findModule(modules, Number(only))
      if (!found) throw new LearnError('not_found', 404, 'Module not found.')
      modules = [found]
    }
    const files = []
    n.walkTopics(modules, (t, folders) => { if (t.fileUrl) files.push({ t, folders }) })
    const pathFor = archivePaths()
    const res = ctx.res
    const label = (info?.Code || `course-${ou}`) + (only ? `-module-${only}` : '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(label + '.zip')}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const zip = new ZipWriter(chunk => new Promise((resolve, reject) => {
      if (res.destroyed) return reject(new Error('client_closed'))
      res.write(chunk) ? resolve() : res.once('drain', resolve)
    }))
    const skipped = []
    try {
      for (const { t, folders } of files) {
        const response = await ctx.learn.request(`${LE}/${ou}/content/topics/${t.id}/file`)
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {})
          skipped.push(`${[...folders, t.title].join(' / ')} (HTTP ${response.status})`)
          continue
        }
        const name = t.fileName || filenameFrom(response.headers.get('content-disposition')) || t.title
        await zip.add(pathFor(folders, name), Readable.fromWeb(response.body), { date: t.updatedAt })
      }
      if (skipped.length) await zip.add('SKIPPED.txt', [Buffer.from(skipped.join('\n') + '\n')])
      await zip.finish()
      res.end()
    } catch (error) {
      res.destroy(error)
    }
  },

  async grades(ctx) {
    const { ou } = ctx.params
    const [items, values, categories, final] = await Promise.all([
      ctx.learn.optional(`${LE}/${ou}/grades/`, []),
      ctx.learn.optional(`${LE}/${ou}/grades/values/myGradeValues/`),
      ctx.learn.optional(`${LE}/${ou}/grades/categories/`, []),
      ctx.learn.optional(`${LE}/${ou}/grades/final/values/myGradeValue`)
    ])
    if (!values) return { available: false, ...n.grades(ou, {}) }
    return { available: true, ...n.grades(ou, { items, values, categories, final }) }
  },

  async assignments(ctx) {
    const { ou } = ctx.params
    return tool(async () => ({
      items: (await ctx.learn.json(`${LE}/${ou}/dropbox/folders/`)).map(f => n.assignment(ou, f))
    }), { items: [] })
  },

  async assignment(ctx) {
    const { ou, item } = ctx.params
    const [folder, entries] = await Promise.all([
      ctx.learn.json(`${LE}/${ou}/dropbox/folders/${item}`),
      ctx.learn.optional(`${LE}/${ou}/dropbox/folders/${item}/submissions/mysubmissions/`, [])
    ])
    return { ...n.assignment(ou, folder), submissions: n.submissions(ou, item, entries) }
  },

  async assignmentAttachment(ctx) {
    const { ou, item, file } = ctx.params
    return sendLearnFile(ctx, `${LE}/${ou}/dropbox/folders/${item}/attachments/${file}`)
  },

  async submissionFile(ctx) {
    const { ou, item, submission, file } = ctx.params
    return sendLearnFile(ctx, `${LE}/${ou}/dropbox/folders/${item}/submissions/${submission}/files/${file}`)
  },

  async feedbackFile(ctx) {
    const { ou, item, entityType, entity, file } = ctx.params
    if (!['user', 'group'].includes(entityType)) throw new LearnError('not_found', 404, 'Not found.')
    return sendLearnFile(ctx, `${LE}/${ou}/dropbox/folders/${item}/feedback/${entityType}/${entity}/attachments/${file}`)
  },

  async quizzes(ctx) {
    const { ou } = ctx.params
    return tool(async () => ({
      items: (await ctx.learn.objects(`${LE}/${ou}/quizzes/`)).map(q => n.quiz(ou, q))
    }), { items: [] })
  },

  async courseCalendar(ctx) {
    const { ou } = ctx.params
    const from = isoParam(ctx.query, 'from', ctx.now() - 7 * day)
    const to = isoParam(ctx.query, 'to', ctx.now() + 60 * day)
    return tool(async () => ({ from, to, items: n.sortEvents(await calendarFor(ctx, ou, from, to)) }), { from, to, items: [] })
  },

  async discussions(ctx) {
    const { ou } = ctx.params
    return tool(async () => {
      const forums = await ctx.learn.json(`${LE}/${ou}/discussions/forums/`)
      const topics = await mapLimit(forums, 4, f => ctx.learn.optional(`${LE}/${ou}/discussions/forums/${f.ForumId}/topics/`, []))
      return { items: forums.map((f, i) => n.forum(ou, f, topics[i])) }
    }, { items: [] })
  },

  async posts(ctx) {
    const { ou, forum, item } = ctx.params
    const posts = await ctx.learn.json(`${LE}/${ou}/discussions/forums/${forum}/topics/${item}/posts/`)
    return { items: (Array.isArray(posts) ? posts : posts.Objects ?? posts.Items ?? []).map(n.post) }
  },

  async people(ctx) {
    const { ou } = ctx.params
    const role = ctx.query.get('role')?.toLowerCase()
    return tool(async () => {
      const people = (await ctx.learn.json(`${LE}/${ou}/classlist/`)).map(n.person)
      return { items: role ? people.filter(p => p.role?.toLowerCase() === role) : people }
    }, { items: [] })
  },

  async notifications(ctx) {
    const wanted = (ctx.query.get('category') || 'updates,alerts,messages').split(',')
    if (wanted.some(c => !(c in n.alertCategories))) throw bad('category must be updates, alerts or messages.')
    const root = await rootOrgUnit(ctx)
    const lists = await Promise.all(wanted.map(async category => {
      const payload = await ctx.learn.json(
        `/d2l/NavigationArea/${root}/ActivityFeed/GetAlertsDaylight?Category=${n.alertCategories[category]}&isXhr=true&requestId=1`)
      return n.alertItems(payload).map(item => ({ category, ...item }))
    }))
    return { items: lists.flat().sort((a, b) => String(b.date).localeCompare(String(a.date))) }
  },

  async allAnnouncements(ctx) {
    const since = ctx.query.get('since') ? isoParam(ctx.query, 'since') : null
    const limit = intParam(ctx.query, 'limit', 50, 500)
    const items = (await fanOut(ctx, ou => newsFor(ctx, ou)))
      .filter(a => !since || String(a.date) >= since)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    return { items: items.slice(0, limit), total: items.length }
  },

  async allCalendar(ctx) {
    const from = isoParam(ctx.query, 'from', ctx.now() - 7 * day)
    const to = isoParam(ctx.query, 'to', ctx.now() + 60 * day)
    return { from, to, items: n.sortEvents(await fanOut(ctx, ou => calendarFor(ctx, ou, from, to))) }
  },

  async upcoming(ctx) {
    const days = intParam(ctx.query, 'days', 14, 180)
    const now = new Date(ctx.now()).toISOString()
    const to = new Date(ctx.now() + days * day).toISOString()
    const items = await fanOut(ctx, ou => calendarFor(ctx, ou, now, to))
    return { from: now, to, items: n.sortEvents(items.filter(e => String(e.end || e.start) >= now)) }
  },

  async files(ctx) {
    const path = proxyPath(ctx.query.get('url'))
    if (!path) throw bad('url must be a LEARN file or API path.')
    return sendLearnFile(ctx, path, { follow: true })
  },

  async raw(ctx) {
    const path = proxyPath(ctx.rawPath + ctx.rawSearch)
    if (!path || !path.startsWith('/d2l/api/')) throw bad('raw only reads /d2l/api/le|lp/... paths.')
    const response = await ctx.learn.request(path)
    const res = ctx.res
    res.statusCode = response.status >= 300 && response.status < 400 ? 502 : response.status
    res.setHeader('Content-Type', response.headers.get('content-type') || 'application/octet-stream')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (response.headers.get('content-disposition')) {
      res.setHeader('Content-Disposition', 'attachment; ' + response.headers.get('content-disposition').replace(/^\s*(inline|attachment)\s*;?\s*/i, ''))
    }
    if (!response.body) return res.end()
    await pipeline(Readable.fromWeb(response.body), res)
  }
}

// ---------- routing ----------

const table = [
  ['GET', '/session', 'sessionStatus'],
  ['POST', '/session/refresh', 'sessionRefresh'],
  ['DELETE', '/session', 'sessionForget'],
  ['GET', '/me', 'me'],
  ['GET', '/courses', 'courses'],
  ['GET', '/courses/:ou', 'course'],
  ['GET', '/courses/:ou/image', 'courseImage'],
  ['GET', '/courses/:ou/announcements', 'announcements'],
  ['GET', '/courses/:ou/announcements/:item', 'announcement'],
  ['GET', '/courses/:ou/announcements/:item/attachments/:file', 'announcementAttachment'],
  ['GET', '/courses/:ou/content', 'content'],
  ['GET', '/courses/:ou/content/archive', 'archive'],
  ['GET', '/courses/:ou/content/topics/:item', 'topic'],
  ['GET', '/courses/:ou/content/topics/:item/file', 'topicFile'],
  ['GET', '/courses/:ou/grades', 'grades'],
  ['GET', '/courses/:ou/assignments', 'assignments'],
  ['GET', '/courses/:ou/assignments/:item', 'assignment'],
  ['GET', '/courses/:ou/assignments/:item/attachments/:file', 'assignmentAttachment'],
  ['GET', '/courses/:ou/assignments/:item/submissions/:submission/files/:file', 'submissionFile'],
  ['GET', '/courses/:ou/assignments/:item/feedback/:entityType/:entity/attachments/:file', 'feedbackFile'],
  ['GET', '/courses/:ou/quizzes', 'quizzes'],
  ['GET', '/courses/:ou/calendar', 'courseCalendar'],
  ['GET', '/courses/:ou/discussions', 'discussions'],
  ['GET', '/courses/:ou/discussions/:forum/topics/:item/posts', 'posts'],
  ['GET', '/courses/:ou/people', 'people'],
  ['GET', '/notifications', 'notifications'],
  ['GET', '/announcements', 'allAnnouncements'],
  ['GET', '/calendar', 'allCalendar'],
  ['GET', '/upcoming', 'upcoming'],
  ['GET', '/files', 'files']
].map(([method, pattern, name]) => ({ method, parts: pattern.split('/').slice(1), name }))

export function match(method, path) {
  if (path === '/raw' || path.startsWith('/raw/')) {
    return method === 'GET' ? { handler: handlers.raw, params: {}, raw: path.slice(4) } : { allow: ['GET'] }
  }
  const parts = path.replace(/\/+$/, '').split('/').slice(1)
  const allow = []
  for (const route of table) {
    if (route.parts.length !== parts.length) continue
    const params = {}
    const ok = route.parts.every((part, i) => {
      if (!part.startsWith(':')) return part === parts[i]
      if (part === ':entityType' ? !/^[a-z]+$/.test(parts[i]) : !id.test(parts[i])) return false
      params[part.slice(1)] = parts[i]
      return true
    })
    if (!ok) continue
    if (route.method === method) return { handler: handlers[route.name], params }
    allow.push(route.method)
  }
  return allow.length ? { allow } : null
}
