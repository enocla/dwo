import { apiBase, decodeEntities, fileUrl, html, learnUrl, text } from './html.js'
import { LP } from './client.js'

const num = value => value === null || value === undefined || value === '' ? null : Number(value)
const date = value => value || null
const richText = value => html(value?.Html) ?? (value?.Text ? html(escape(value.Text).replace(/\n/g, '<br>')) : null)
const escape = value => value.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const courseApi = ou => `${apiBase}/courses/${ou}`
export const richTextOf = richText

export function user(u) {
  return {
    id: num(u.Identifier),
    firstName: u.FirstName ?? null,
    lastName: u.LastName ?? null,
    username: u.UniqueName ?? null,
    pronouns: u.Pronouns ?? null,
    profileId: u.ProfileIdentifier ?? null
  }
}

export function course(enrollment, info) {
  const unit = enrollment?.OrgUnit ?? {}
  const id = num(unit.Id ?? info?.Identifier)
  return {
    id,
    code: unit.Code ?? info?.Code ?? null,
    name: unit.Name ?? info?.Name ?? null,
    semester: info?.Semester ? { id: num(info.Semester.Identifier), name: info.Semester.Name, code: info.Semester.Code } : null,
    department: info?.Department ? { id: num(info.Department.Identifier), name: info.Department.Name, code: info.Department.Code } : null,
    startDate: date(info?.StartDate),
    endDate: date(info?.EndDate),
    active: (enrollment?.Access?.IsActive ?? true) && (info?.IsActive ?? true),
    canAccess: enrollment?.Access?.CanAccess ?? true,
    role: enrollment?.Access?.ClasslistRoleName ?? null,
    lastAccessed: date(enrollment?.Access?.LastAccessed),
    pinned: !!enrollment?.PinDate,
    imageUrl: id ? fileUrl(`${LP}/courses/${id}/image`) : null,
    learnUrl: learnUrl(`/d2l/home/${id}`),
    apiUrl: courseApi(id)
  }
}

export function isCurrent(c, now = Date.now()) {
  return c.active && c.canAccess && (!c.endDate || Date.parse(c.endDate) >= now) &&
    (!c.startDate || Date.parse(c.startDate) <= now + 30 * 86400000)
}

function attachment(file, url) {
  return { id: num(file.FileId), name: file.FileName, size: num(file.Size), url }
}

export function announcement(ou, item) {
  return {
    id: num(item.Id),
    courseId: num(ou),
    title: item.Title,
    html: richText(item.Body),
    text: item.Body?.Text?.trim() || text(item.Body?.Html),
    date: date(item.StartDate || item.CreatedDate),
    createdAt: date(item.CreatedDate),
    updatedAt: date(item.LastModifiedDate),
    endDate: date(item.EndDate),
    pinned: !!(item.IsPinned || item.PinnedDate),
    attachments: (item.Attachments ?? []).map(file =>
      attachment(file, `${courseApi(ou)}/announcements/${item.Id}/attachments/${file.FileId}`)),
    learnUrl: learnUrl(`/d2l/le/news/${ou}/${item.Id}/view`)
  }
}

export function sortAnnouncements(items) {
  return items.sort((a, b) => (b.pinned - a.pinned) || String(b.date).localeCompare(String(a.date)))
}

function fileName(url) {
  try {
    return decodeURIComponent(new URL(url, 'https://x').pathname.split('/').pop()) || null
  } catch {
    return null
  }
}

export function topic(ou, t) {
  const id = num(t.TopicId ?? t.Id ?? t.Identifier)
  const type = String(t.TypeIdentifier ?? (t.TopicType === 1 ? 'File' : t.TopicType === 3 ? 'Link' : 'Unknown')).toLowerCase()
  const isFile = type === 'file'
  const url = t.Url ?? null
  return {
    id,
    title: t.Title,
    type,
    fileName: isFile && url ? fileName(url) : null,
    url: url ? (isFile ? learnUrl(url) : new URL(url, 'https://learn.uwaterloo.ca').href) : null,
    fileUrl: isFile ? `${courseApi(ou)}/content/topics/${id}/file` : null,
    description: richText(t.Description),
    unread: t.Unread ?? null,
    hidden: !!t.IsHidden,
    locked: !!t.IsLocked,
    broken: !!t.IsBroken,
    startDate: date(t.StartDateTime ?? t.StartDate),
    endDate: date(t.EndDateTime ?? t.EndDate),
    dueDate: date(t.DueDate),
    updatedAt: date(t.LastModifiedDate),
    tool: t.ToolId ? { id: num(t.ToolId), itemId: num(t.ToolItemId) } : null,
    gradeItemId: num(t.GradeItemId),
    learnUrl: learnUrl(`/d2l/le/content/${ou}/viewContent/${id}/View`)
  }
}

export function contentModule(ou, m) {
  return {
    id: num(m.ModuleId ?? m.Id),
    title: m.Title,
    description: richText(m.Description),
    hidden: !!m.IsHidden,
    locked: !!m.IsLocked,
    startDate: date(m.StartDateTime),
    endDate: date(m.EndDateTime),
    updatedAt: date(m.LastModifiedDate),
    modules: (m.Modules ?? []).map(child => contentModule(ou, child)),
    topics: (m.Topics ?? []).map(t => topic(ou, t)),
    learnUrl: learnUrl(`/d2l/le/content/${ou}/Home?itemIdentifier=D2L.LE.Content.ContentObject.ModuleCO-${m.ModuleId ?? m.Id}`)
  }
}

export function walkTopics(modules, visit, path = []) {
  for (const m of modules) {
    for (const t of m.topics) visit(t, [...path, m.title])
    walkTopics(m.modules, visit, [...path, m.title])
  }
}

export function findModule(modules, id) {
  for (const m of modules) {
    if (m.id === id) return m
    const found = findModule(m.modules, id)
    if (found) return found
  }
  return null
}

function gradeValue(value) {
  if (!value) return null
  const points = num(value.PointsNumerator)
  const max = num(value.PointsDenominator)
  return {
    points,
    max,
    percent: points !== null && max ? Math.round(points / max * 10000) / 100 : null,
    weighted: num(value.WeightedNumerator),
    weightedMax: num(value.WeightedDenominator),
    displayed: value.DisplayedGrade || null,
    comments: richText(value.Comments),
    updatedAt: date(value.LastModified),
    releasedAt: date(value.ReleasedDate)
  }
}

export function grades(ou, { items = [], values = [], categories = [], final = null }) {
  const byId = new Map(values.map(v => [String(v.GradeObjectIdentifier), v]))
  const used = new Set()
  const take = id => {
    used.add(String(id))
    return gradeValue(byId.get(String(id)))
  }
  const list = items.map(item => ({
    id: num(item.Id),
    name: item.Name,
    categoryId: num(item.CategoryId) || null,
    type: item.GradeType ?? null,
    maxPoints: num(item.MaxPoints),
    weight: num(item.Weight),
    bonus: !!item.IsBonus,
    excluded: !!item.ExcludeFromFinalGradeCalculation,
    description: richText(item.Description),
    score: take(item.Id)
  }))
  const cats = categories.map(c => ({
    id: num(c.Id),
    name: c.Name,
    weight: num(c.Weight),
    maxPoints: num(c.MaxPoints),
    dropHighest: num(c.NumberOfHighestToDrop) || 0,
    dropLowest: num(c.NumberOfLowestToDrop) || 0,
    score: take(c.Id)
  }))
  // Values for objects not listed (for example categories without item access).
  for (const v of values) {
    if (used.has(String(v.GradeObjectIdentifier))) continue
    const entry = { id: num(v.GradeObjectIdentifier), name: v.GradeObjectName, score: gradeValue(v) }
    if (v.GradeObjectType === 9) cats.push({ ...entry, weight: null, maxPoints: null, dropHighest: 0, dropLowest: 0 })
    else list.push({ ...entry, categoryId: null, type: v.GradeObjectTypeName ?? null, maxPoints: null, weight: null, bonus: false, excluded: false, description: null })
  }
  return {
    courseId: num(ou),
    final: gradeValue(final),
    categories: cats,
    items: list,
    learnUrl: learnUrl(`/d2l/lms/grades/my_grades/main.d2l?ou=${ou}`)
  }
}

export function assignment(ou, f) {
  const base = `${courseApi(ou)}/assignments/${f.Id}`
  return {
    id: num(f.Id),
    name: f.Name,
    instructions: richText(f.CustomInstructions),
    dueDate: date(f.DueDate),
    startDate: date(f.Availability?.StartDate),
    endDate: date(f.Availability?.EndDate),
    hidden: !!f.IsHidden,
    categoryId: num(f.CategoryId),
    gradeItemId: num(f.GradeItemId),
    maxScore: num(f.Assessment?.ScoreDenominator),
    group: f.GroupTypeId !== null && f.GroupTypeId !== undefined,
    attachments: (f.Attachments ?? []).map(file => attachment(file, `${base}/attachments/${file.FileId}`)),
    links: (f.LinkAttachments ?? []).map(l => ({ id: num(l.LinkId), name: l.LinkName, url: l.Href })),
    learnUrl: learnUrl(`/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${ou}&db=${f.Id}`),
    apiUrl: base
  }
}

export function submissions(ou, folderId, entries) {
  const base = `${courseApi(ou)}/assignments/${folderId}`
  return (entries ?? []).map(entry => {
    const entity = entry.Entity ?? {}
    const feedback = entry.Feedback
    const type = String(entity.EntityType ?? 'user').toLowerCase()
    return {
      entity: { id: num(entity.EntityId), type, name: entity.DisplayName ?? null },
      status: entry.Status ?? null,
      completedAt: date(entry.CompletionDate),
      feedback: feedback ? {
        score: num(feedback.Score),
        graded: feedback.IsGraded ?? null,
        symbol: feedback.GradedSymbol ?? null,
        html: richText(feedback.Feedback),
        files: (feedback.Files ?? []).map(file =>
          attachment(file, `${base}/feedback/${type}/${entity.EntityId}/attachments/${file.FileId}`))
      } : null,
      submissions: (entry.Submissions ?? []).map(s => ({
        id: num(s.Id),
        submittedAt: date(s.SubmissionDate),
        submittedBy: s.SubmittedBy?.DisplayName ?? null,
        comment: richText(s.Comment),
        late: s.IsLate ?? null,
        files: (s.Files ?? []).map(file => attachment(file, `${base}/submissions/${s.Id}/files/${file.FileId}`))
      }))
    }
  })
}

export function quiz(ou, q) {
  const limit = q.SubmissionTimeLimit
  return {
    id: num(q.QuizId),
    name: q.Name,
    description: q.Description?.IsDisplayed === false ? null : richText(q.Description?.Text),
    instructions: q.Instructions?.IsDisplayed === false ? null : richText(q.Instructions?.Text),
    active: !!q.IsActive,
    startDate: date(q.StartDate),
    endDate: date(q.EndDate),
    dueDate: date(q.DueDate),
    timeLimitMinutes: limit?.IsEnforced ? num(limit.TimeLimitValue) : null,
    attemptsAllowed: q.AttemptsAllowed?.IsUnlimited ? null : num(q.AttemptsAllowed?.NumberOfAttemptsAllowed),
    gradeItemId: num(q.GradeItemId),
    learnUrl: learnUrl(`/d2l/lms/quizzing/user/quiz_summary.d2l?ou=${ou}&qi=${q.QuizId}`)
  }
}

const entityTypes = {
  'D2L.LE.Quizzing.Quiz': 'quiz',
  'D2L.LE.Dropbox.Dropbox': 'assignment',
  'D2L.LE.Content.ContentObject.TopicCO': 'content',
  'D2L.LE.Content.ContentObject.ModuleCO': 'content',
  'D2L.LE.Discussions.Topic': 'discussion',
  'D2L.LE.Discussions.Forum': 'discussion',
  'D2L.LE.Checklist.ChecklistItem': 'checklist',
  'D2L.LE.Survey.Survey': 'survey'
}

export function event(e) {
  const entity = e.AssociatedEntity
  return {
    id: num(e.CalendarEventId),
    courseId: num(e.OrgUnitId),
    course: { id: num(e.OrgUnitId), name: e.OrgUnitName ?? null, code: e.OrgUnitCode ?? null },
    title: e.Title,
    description: e.Description ? html(e.Description) : null,
    start: date(e.StartDateTime),
    end: date(e.EndDateTime),
    allDay: !!e.IsAllDayEvent,
    location: e.LocationName || null,
    kind: entity ? entityTypes[entity.AssociatedEntityType] ?? 'other' : 'event',
    entity: entity ? { type: entity.AssociatedEntityType, id: num(entity.AssociatedEntityId), learnUrl: entity.Link || null } : null,
    learnUrl: e.CalendarEventViewUrl || null
  }
}

export function sortEvents(items) {
  return items.sort((a, b) => String(a.end || a.start).localeCompare(String(b.end || b.start)))
}

export function forum(ou, f, topics = []) {
  return {
    id: num(f.ForumId),
    name: f.Name,
    description: richText(f.Description),
    locked: !!f.IsLocked,
    hidden: !!f.IsHidden,
    topics: topics.map(t => ({
      id: num(t.TopicId),
      name: t.Name,
      description: richText(t.Description),
      locked: !!t.IsLocked,
      hidden: !!t.IsHidden,
      startDate: date(t.StartDate),
      endDate: date(t.EndDate),
      unreadPosts: num(t.UnreadPostCount),
      postsUrl: `${courseApi(ou)}/discussions/${f.ForumId}/topics/${t.TopicId}/posts`,
      learnUrl: learnUrl(`/d2l/le/${ou}/discussions/topics/${t.TopicId}/View`)
    }))
  }
}

export function post(p) {
  return {
    id: num(p.PostId),
    threadId: num(p.ThreadId),
    parentId: num(p.ParentPostId),
    subject: p.Subject ?? null,
    html: richText(p.Message),
    author: p.IsAnonymous ? null : p.PostingUserDisplayName ?? null,
    authorId: p.IsAnonymous ? null : num(p.PostingUserId),
    anonymous: !!p.IsAnonymous,
    deleted: !!p.IsDeleted,
    postedAt: date(p.DatePosted),
    editedAt: date(p.LastEditDate),
    replyIds: (p.ReplyPostIds ?? []).map(num)
  }
}

export function person(p) {
  return {
    id: num(p.Identifier),
    name: p.DisplayName,
    firstName: p.FirstName ?? null,
    lastName: p.LastName ?? null,
    username: p.Username ?? null,
    email: p.Email ?? null,
    role: p.ClasslistRoleDisplayName ?? null,
    pronouns: p.Pronouns ?? null
  }
}

// Navbar alerts are only available as server-rendered list items. Parse the stable parts:
// the offscreen type label, the main link, the course line and the data-date timestamp.
export const alertCategories = { alerts: 0, updates: 1, messages: 2 }

export function alertItems(payload) {
  const fragments = []
  const collect = value => {
    if (typeof value === 'string') {
      // Fragments are sometimes nested in JSON-encoded strings. Decode those first.
      if (/^\s*[{[]/.test(value)) {
        try { return collect(JSON.parse(value)) } catch {}
      }
      if (value.includes('<li')) fragments.push(value)
    } else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  collect(payload)
  return fragments.join('').split(/(?=<li\b)/).filter(li => li.startsWith('<li') && li.includes('d2l-datalist-item'))
    // The list ends with a "Load More" control that has no date or destination.
    .filter(li => /data-date="\d+"/.test(li)).map(li => {
    const label = text(li.match(/class="d2l-textblock d2l-offscreen">([^<]*)</)?.[1] ?? '')
    const link = li.match(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/)
    const href = link ? decodeEntities(link[1]) : null
    const ms = Number(li.match(/data-date="(\d+)"/)?.[1])
    const kind = label.replace(/\s*alert$/i, '').trim().toLowerCase()
    return {
      type: { announcements: 'announcement', grades: 'grade', content: 'content', discussions: 'discussion', assignments: 'assignment', quizzes: 'quiz' }[kind] ?? (kind || 'other'),
      title: link ? text(link[2]) : text(li),
      summary: text(li.match(/vui-emphasis">([\s\S]*?)<\/span>/)?.[1] ?? '') || null,
      date: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null,
      unread: /d2l-datalist-newitem/.test(li.slice(0, 200)),
      ...alertTarget(href)
    }
  })
}

function alertTarget(href) {
  if (!href || href.startsWith('javascript:')) return { courseId: null, learnUrl: null, apiUrl: null }
  const path = new URL(href, 'https://learn.uwaterloo.ca').pathname
  let m
  if ((m = path.match(/^\/d2l\/le\/news\/(\d+)\/(\d+)\//))) return target(m[1], `/announcements/${m[2]}`)
  if ((m = path.match(/^\/d2l\/p\/le\/grades\/(\d+)/)) || (m = path.match(/^\/d2l\/lms\/grades\/.*[?&]ou=(\d+)/))) return target(m[1], '/grades')
  if ((m = path.match(/^\/d2l\/le\/content\/(\d+)\/viewContent\/(\d+)\//))) return target(m[1], `/content/topics/${m[2]}`)
  if ((m = path.match(/^\/d2l\/(?:le|lms|home|p\/le)\/(?:[a-z]+\/)?(\d+)/))) return target(m[1], '')
  return { courseId: null, learnUrl: learnUrl(href), apiUrl: null }

  function target(ou, suffix) {
    return { courseId: num(ou), learnUrl: learnUrl(href), apiUrl: courseApi(ou) + suffix }
  }
}
