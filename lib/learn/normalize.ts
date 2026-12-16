import type { Raw } from './client.ts'
import { apiBase, decodeEntities, html, learnUrl, text } from './html.ts'

type Id = number | string | null | undefined

const num = (value: unknown) =>
  value === null || value === undefined || value === '' ? null : Number(value)
const date = (value: unknown) => (typeof value === 'string' && value ? value : null)
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  )
const richText = (value: Raw | null | undefined) =>
  html(value?.Html) ?? (value?.Text ? html(escapeHtml(value.Text).replace(/\n/g, '<br>')) : null)
const courseApi = (ou: Id) => `${apiBase}/courses/${ou}`
export const richTextOf = richText

export function user(u: Raw) {
  return {
    id: num(u.Identifier),
    firstName: u.FirstName ?? null,
    lastName: u.LastName ?? null,
    username: u.UniqueName ?? null,
    pronouns: u.Pronouns ?? null,
    profileId: u.ProfileIdentifier ?? null,
  }
}

const unit = (value: Raw | null | undefined) =>
  value
    ? { id: num(value.Identifier), name: value.Name as string, code: value.Code as string }
    : null

export function course(enrollment: Raw | null, info: Raw | null) {
  const org = enrollment?.OrgUnit ?? {}
  const id = num(org.Id ?? info?.Identifier)
  return {
    id,
    code: (org.Code ?? info?.Code ?? null) as string | null,
    name: (org.Name ?? info?.Name ?? null) as string | null,
    semester: unit(info?.Semester),
    department: unit(info?.Department),
    startDate: date(info?.StartDate),
    endDate: date(info?.EndDate),
    active: ((enrollment?.Access?.IsActive ?? true) && (info?.IsActive ?? true)) as boolean,
    canAccess: (enrollment?.Access?.CanAccess ?? true) as boolean,
    role: (enrollment?.Access?.ClasslistRoleName ?? null) as string | null,
    lastAccessed: date(enrollment?.Access?.LastAccessed),
    pinned: !!enrollment?.PinDate,
    imageUrl: id ? `${courseApi(id)}/image` : null,
    learnUrl: learnUrl(`/d2l/home/${id}`),
    apiUrl: courseApi(id),
  }
}
export type Course = ReturnType<typeof course>

export function isCurrent(c: Course, now = Date.now()) {
  return (
    c.active &&
    c.canAccess &&
    (!c.endDate || Date.parse(c.endDate) >= now) &&
    (!c.startDate || Date.parse(c.startDate) <= now + 30 * 86400000)
  )
}

function attachment(file: Raw, url: string) {
  return { id: num(file.FileId), name: file.FileName as string, size: num(file.Size), url }
}

export function announcement(ou: Id, item: Raw) {
  return {
    id: num(item.Id),
    courseId: num(ou),
    title: item.Title as string,
    html: richText(item.Body),
    text: (item.Body?.Text?.trim() || text(item.Body?.Html)) as string,
    date: date(item.StartDate || item.CreatedDate),
    createdAt: date(item.CreatedDate),
    updatedAt: date(item.LastModifiedDate),
    endDate: date(item.EndDate),
    pinned: !!(item.IsPinned || item.PinnedDate),
    attachments: ((item.Attachments ?? []) as Raw[]).map((file) =>
      attachment(file, `${courseApi(ou)}/announcements/${item.Id}/attachments/${file.FileId}`),
    ),
    learnUrl: learnUrl(`/d2l/le/news/${ou}/${item.Id}/view`),
  }
}
export type Announcement = ReturnType<typeof announcement>

export function sortAnnouncements(items: Announcement[]) {
  return items.sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || String(b.date).localeCompare(String(a.date)),
  )
}

function fileName(url: string) {
  try {
    return decodeURIComponent(new URL(url, 'https://x').pathname.split('/').pop() ?? '') || null
  } catch {
    return null
  }
}

export function topic(ou: Id, t: Raw) {
  const id = num(t.TopicId ?? t.Id ?? t.Identifier)
  const type = String(
    t.TypeIdentifier ?? (t.TopicType === 1 ? 'File' : t.TopicType === 3 ? 'Link' : 'Unknown'),
  ).toLowerCase()
  const isFile = type === 'file'
  const url = (t.Url ?? null) as string | null
  return {
    id,
    title: t.Title as string,
    type,
    fileName: isFile && url ? fileName(url) : null,
    url: url ? (isFile ? learnUrl(url) : new URL(url, 'https://learn.uwaterloo.ca').href) : null,
    fileUrl: isFile ? `${courseApi(ou)}/content/topics/${id}/file` : null,
    description: richText(t.Description),
    unread: (t.Unread ?? null) as boolean | null,
    hidden: !!t.IsHidden,
    locked: !!t.IsLocked,
    broken: !!t.IsBroken,
    startDate: date(t.StartDateTime ?? t.StartDate),
    endDate: date(t.EndDateTime ?? t.EndDate),
    dueDate: date(t.DueDate),
    updatedAt: date(t.LastModifiedDate),
    tool: t.ToolId ? { id: num(t.ToolId), itemId: num(t.ToolItemId) } : null,
    gradeItemId: num(t.GradeItemId),
    learnUrl: learnUrl(`/d2l/le/content/${ou}/viewContent/${id}/View`),
  }
}
export type Topic = ReturnType<typeof topic>

export interface Module {
  id: number | null
  title: string
  description: string | null
  hidden: boolean
  locked: boolean
  startDate: string | null
  endDate: string | null
  updatedAt: string | null
  modules: Module[]
  topics: Topic[]
  learnUrl: string | null
}

export function contentModule(ou: Id, m: Raw): Module {
  return {
    id: num(m.ModuleId ?? m.Id),
    title: m.Title,
    description: richText(m.Description),
    hidden: !!m.IsHidden,
    locked: !!m.IsLocked,
    startDate: date(m.StartDateTime),
    endDate: date(m.EndDateTime),
    updatedAt: date(m.LastModifiedDate),
    modules: ((m.Modules ?? []) as Raw[]).map((child) => contentModule(ou, child)),
    topics: ((m.Topics ?? []) as Raw[]).map((t) => topic(ou, t)),
    learnUrl: learnUrl(
      `/d2l/le/content/${ou}/Home?itemIdentifier=D2L.LE.Content.ContentObject.ModuleCO-${m.ModuleId ?? m.Id}`,
    ),
  }
}

export function walkTopics(
  modules: Module[],
  visit: (topic: Topic, folders: string[]) => void,
  path: string[] = [],
) {
  for (const m of modules) {
    for (const t of m.topics) visit(t, [...path, m.title])
    walkTopics(m.modules, visit, [...path, m.title])
  }
}

export function findModule(modules: Module[], id: number): Module | null {
  for (const m of modules) {
    if (m.id === id) return m
    const found = findModule(m.modules, id)
    if (found) return found
  }
  return null
}

function gradeValue(value: Raw | null | undefined) {
  if (!value) return null
  const points = num(value.PointsNumerator)
  const max = num(value.PointsDenominator)
  return {
    points,
    max,
    percent: points !== null && max ? Math.round((points / max) * 10000) / 100 : null,
    weighted: num(value.WeightedNumerator),
    weightedMax: num(value.WeightedDenominator),
    displayed: (value.DisplayedGrade || null) as string | null,
    comments: richText(value.Comments),
    updatedAt: date(value.LastModified),
    releasedAt: date(value.ReleasedDate),
  }
}

export function grades(
  ou: Id,
  {
    items = [],
    values = [],
    categories = [],
    final = null,
  }: { items?: Raw[] | null; values?: Raw[] | null; categories?: Raw[] | null; final?: Raw | null },
) {
  const byId = new Map((values ?? []).map((v) => [String(v.GradeObjectIdentifier), v]))
  const used = new Set<string>()
  const take = (id: unknown) => {
    used.add(String(id))
    return gradeValue(byId.get(String(id)))
  }
  const list = (items ?? []).map((item) => ({
    id: num(item.Id),
    name: item.Name as string,
    categoryId: num(item.CategoryId) || null,
    type: (item.GradeType ?? null) as string | null,
    maxPoints: num(item.MaxPoints),
    weight: num(item.Weight),
    bonus: !!item.IsBonus,
    excluded: !!item.ExcludeFromFinalGradeCalculation,
    description: richText(item.Description),
    score: take(item.Id),
  }))
  const cats = (categories ?? []).map((c) => ({
    id: num(c.Id),
    name: c.Name as string,
    weight: num(c.Weight),
    maxPoints: num(c.MaxPoints),
    dropHighest: num(c.NumberOfHighestToDrop) || 0,
    dropLowest: num(c.NumberOfLowestToDrop) || 0,
    score: take(c.Id),
  }))
  // Values for objects not listed (for example categories without item access).
  for (const v of values ?? []) {
    if (used.has(String(v.GradeObjectIdentifier))) continue
    const entry = {
      id: num(v.GradeObjectIdentifier),
      name: v.GradeObjectName as string,
      score: gradeValue(v),
    }
    if (v.GradeObjectType === 9) {
      cats.push({ ...entry, weight: null, maxPoints: null, dropHighest: 0, dropLowest: 0 })
    } else {
      list.push({
        ...entry,
        categoryId: null,
        type: v.GradeObjectTypeName ?? null,
        maxPoints: null,
        weight: null,
        bonus: false,
        excluded: false,
        description: null,
      })
    }
  }
  return {
    courseId: num(ou),
    final: gradeValue(final),
    categories: cats,
    items: list,
    learnUrl: learnUrl(`/d2l/lms/grades/my_grades/main.d2l?ou=${ou}`),
  }
}

export function assignment(ou: Id, f: Raw) {
  const base = `${courseApi(ou)}/assignments/${f.Id}`
  return {
    id: num(f.Id),
    name: f.Name as string,
    instructions: richText(f.CustomInstructions),
    dueDate: date(f.DueDate),
    startDate: date(f.Availability?.StartDate),
    endDate: date(f.Availability?.EndDate),
    hidden: !!f.IsHidden,
    categoryId: num(f.CategoryId),
    gradeItemId: num(f.GradeItemId),
    maxScore: num(f.Assessment?.ScoreDenominator),
    group: f.GroupTypeId !== null && f.GroupTypeId !== undefined,
    attachments: ((f.Attachments ?? []) as Raw[]).map((file) =>
      attachment(file, `${base}/attachments/${file.FileId}`),
    ),
    links: ((f.LinkAttachments ?? []) as Raw[]).map((l) => ({
      id: num(l.LinkId),
      name: l.LinkName as string,
      url: l.Href as string,
    })),
    learnUrl: learnUrl(`/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${ou}&db=${f.Id}`),
    apiUrl: base,
  }
}

export function submissions(ou: Id, folderId: Id, entries: Raw[] | null) {
  const base = `${courseApi(ou)}/assignments/${folderId}`
  return (entries ?? []).map((entry) => {
    const entity = entry.Entity ?? {}
    const feedback = entry.Feedback
    const type = String(entity.EntityType ?? 'user').toLowerCase()
    return {
      entity: {
        id: num(entity.EntityId),
        type,
        name: (entity.DisplayName ?? null) as string | null,
      },
      status: (entry.Status ?? null) as number | null,
      completedAt: date(entry.CompletionDate),
      feedback: feedback
        ? {
            score: num(feedback.Score),
            graded: (feedback.IsGraded ?? null) as boolean | null,
            symbol: (feedback.GradedSymbol ?? null) as string | null,
            html: richText(feedback.Feedback),
            files: ((feedback.Files ?? []) as Raw[]).map((file) =>
              attachment(
                file,
                `${base}/feedback/${type}/${entity.EntityId}/attachments/${file.FileId}`,
              ),
            ),
          }
        : null,
      submissions: ((entry.Submissions ?? []) as Raw[]).map((s) => ({
        id: num(s.Id),
        submittedAt: date(s.SubmissionDate),
        submittedBy: (s.SubmittedBy?.DisplayName ?? null) as string | null,
        comment: richText(s.Comment),
        late: (s.IsLate ?? null) as boolean | null,
        files: ((s.Files ?? []) as Raw[]).map((file) =>
          attachment(file, `${base}/submissions/${s.Id}/files/${file.FileId}`),
        ),
      })),
    }
  })
}

export function quiz(ou: Id, q: Raw) {
  const limit = q.SubmissionTimeLimit
  return {
    id: num(q.QuizId),
    name: q.Name as string,
    description: q.Description?.IsDisplayed === false ? null : richText(q.Description?.Text),
    instructions: q.Instructions?.IsDisplayed === false ? null : richText(q.Instructions?.Text),
    active: !!q.IsActive,
    startDate: date(q.StartDate),
    endDate: date(q.EndDate),
    dueDate: date(q.DueDate),
    timeLimitMinutes: limit?.IsEnforced ? num(limit.TimeLimitValue) : null,
    attemptsAllowed: q.AttemptsAllowed?.IsUnlimited
      ? null
      : num(q.AttemptsAllowed?.NumberOfAttemptsAllowed),
    gradeItemId: num(q.GradeItemId),
    learnUrl: learnUrl(`/d2l/lms/quizzing/user/quiz_summary.d2l?ou=${ou}&qi=${q.QuizId}`),
  }
}

const entityTypes: Record<string, string> = {
  'D2L.LE.Quizzing.Quiz': 'quiz',
  'D2L.LE.Dropbox.Dropbox': 'assignment',
  'D2L.LE.Content.ContentObject.TopicCO': 'content',
  'D2L.LE.Content.ContentObject.ModuleCO': 'content',
  'D2L.LE.Discussions.Topic': 'discussion',
  'D2L.LE.Discussions.Forum': 'discussion',
  'D2L.LE.Checklist.ChecklistItem': 'checklist',
  'D2L.LE.Survey.Survey': 'survey',
}

export function event(e: Raw) {
  const entity = e.AssociatedEntity
  return {
    id: num(e.CalendarEventId),
    courseId: num(e.OrgUnitId),
    course: {
      id: num(e.OrgUnitId),
      name: (e.OrgUnitName ?? null) as string | null,
      code: (e.OrgUnitCode ?? null) as string | null,
    },
    title: e.Title as string,
    description: e.Description ? html(e.Description) : null,
    start: date(e.StartDateTime),
    end: date(e.EndDateTime),
    allDay: !!e.IsAllDayEvent,
    location: (e.LocationName || null) as string | null,
    kind: entity ? (entityTypes[entity.AssociatedEntityType] ?? 'other') : 'event',
    entity: entity
      ? {
          type: entity.AssociatedEntityType as string,
          id: num(entity.AssociatedEntityId),
          learnUrl: (entity.Link || null) as string | null,
        }
      : null,
    learnUrl: (e.CalendarEventViewUrl || null) as string | null,
  }
}
export type CalendarEvent = ReturnType<typeof event>

export function sortEvents<T extends { start: string | null; end: string | null }>(items: T[]) {
  return items.sort((a, b) => String(a.end || a.start).localeCompare(String(b.end || b.start)))
}

export function forum(ou: Id, f: Raw, topics: Raw[] | null = []) {
  return {
    id: num(f.ForumId),
    name: f.Name as string,
    description: richText(f.Description),
    locked: !!f.IsLocked,
    hidden: !!f.IsHidden,
    topics: (topics ?? []).map((t) => ({
      id: num(t.TopicId),
      name: t.Name as string,
      description: richText(t.Description),
      locked: !!t.IsLocked,
      hidden: !!t.IsHidden,
      startDate: date(t.StartDate),
      endDate: date(t.EndDate),
      unreadPosts: num(t.UnreadPostCount),
      postsUrl: `${courseApi(ou)}/discussions/${f.ForumId}/topics/${t.TopicId}/posts`,
      learnUrl: learnUrl(`/d2l/le/${ou}/discussions/topics/${t.TopicId}/View`),
    })),
  }
}

export function post(p: Raw) {
  return {
    id: num(p.PostId),
    threadId: num(p.ThreadId),
    parentId: num(p.ParentPostId),
    subject: (p.Subject ?? null) as string | null,
    html: richText(p.Message),
    author: p.IsAnonymous ? null : ((p.PostingUserDisplayName ?? null) as string | null),
    authorId: p.IsAnonymous ? null : num(p.PostingUserId),
    anonymous: !!p.IsAnonymous,
    deleted: !!p.IsDeleted,
    postedAt: date(p.DatePosted),
    editedAt: date(p.LastEditDate),
    replyIds: ((p.ReplyPostIds ?? []) as unknown[]).map(num),
  }
}

export function person(p: Raw) {
  return {
    id: num(p.Identifier),
    name: p.DisplayName as string,
    firstName: (p.FirstName ?? null) as string | null,
    lastName: (p.LastName ?? null) as string | null,
    username: (p.Username ?? null) as string | null,
    email: (p.Email ?? null) as string | null,
    role: (p.ClasslistRoleDisplayName ?? null) as string | null,
    pronouns: (p.Pronouns ?? null) as string | null,
  }
}

// Navbar alerts are only available as server-rendered list items. Parse the stable parts:
// the offscreen type label, the main link, the course line and the data-date timestamp.
export const alertCategories: Record<string, number> = { alerts: 0, updates: 1, messages: 2 }

const alertTypes: Record<string, string> = {
  announcements: 'announcement',
  grades: 'grade',
  content: 'content',
  discussions: 'discussion',
  assignments: 'assignment',
  quizzes: 'quiz',
}

export function alertItems(payload: unknown) {
  const fragments: string[] = []
  const collect = (value: unknown): void => {
    if (typeof value === 'string') {
      // Fragments are sometimes nested in JSON-encoded strings. Decode those first.
      if (/^\s*[{[]/.test(value)) {
        try {
          collect(JSON.parse(value))
          return
        } catch {}
      }
      if (value.includes('<li')) fragments.push(value)
    } else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  collect(payload)
  return (
    fragments
      .join('')
      .split(/(?=<li\b)/)
      .filter((li) => li.startsWith('<li') && li.includes('d2l-datalist-item'))
      // The list ends with a "Load More" control that has no date or destination.
      .filter((li) => /data-date="\d+"/.test(li))
      .map((li) => {
        const label = text(li.match(/class="d2l-textblock d2l-offscreen">([^<]*)</)?.[1] ?? '')
        const link = li.match(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/)
        const href = link ? decodeEntities(link[1]) : null
        const ms = Number(li.match(/data-date="(\d+)"/)?.[1])
        const kind = label
          .replace(/\s*alert$/i, '')
          .trim()
          .toLowerCase()
        return {
          type: alertTypes[kind] ?? (kind || 'other'),
          title: link ? text(link[2]) : text(li),
          summary: text(li.match(/vui-emphasis">([\s\S]*?)<\/span>/)?.[1] ?? '') || null,
          date: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null,
          unread: /d2l-datalist-newitem/.test(li.slice(0, 200)),
          ...alertTarget(href),
        }
      })
  )
}

function alertTarget(href: string | null) {
  if (!href || href.startsWith('javascript:'))
    return { courseId: null, learnUrl: null, apiUrl: null }
  const path = new URL(href, 'https://learn.uwaterloo.ca').pathname
  const target = (ou: string, suffix: string) => ({
    courseId: num(ou),
    learnUrl: learnUrl(href),
    apiUrl: courseApi(ou) + suffix,
  })
  let m = path.match(/^\/d2l\/le\/news\/(\d+)\/(\d+)\//)
  if (m) return target(m[1], `/announcements/${m[2]}`)
  m =
    path.match(/^\/d2l\/p\/le\/grades\/(\d+)/) ?? path.match(/^\/d2l\/lms\/grades\/.*[?&]ou=(\d+)/)
  if (m) return target(m[1], '/grades')
  m = path.match(/^\/d2l\/le\/content\/(\d+)\/viewContent\/(\d+)\//)
  if (m) return target(m[1], `/content/topics/${m[2]}`)
  m = path.match(/^\/d2l\/(?:le|lms|home|p\/le)\/(?:[a-z]+\/)?(\d+)/)
  if (m) return target(m[1], '')
  return { courseId: null, learnUrl: learnUrl(href), apiUrl: null }
}
