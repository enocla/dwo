// Every /api/v1 route, with no handler code, so the dev server can share the workspace scope.
// `workspace` routes may be used with the browser cookie (lib/browser-auth.ts) or through the
// local dev proxy (dev-access.ts). They read course data, except the few that save the owner's
// course-grade settings. All other routes need the API key.

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'
type Spec = [method: Method, pattern: string, name: string, workspace?: 'workspace']

const specs = [
  ['GET', '/session', 'sessionStatus'],
  ['POST', '/session/refresh', 'sessionRefresh'],
  ['DELETE', '/session', 'sessionForget'],
  ['GET', '/me', 'me'],
  ['GET', '/courses', 'courses', 'workspace'],
  ['GET', '/courses/:ou', 'course', 'workspace'],
  ['GET', '/courses/:ou/image', 'courseImage', 'workspace'],
  ['GET', '/courses/:ou/announcements', 'announcements', 'workspace'],
  ['GET', '/courses/:ou/announcements/:item', 'announcement', 'workspace'],
  [
    'GET',
    '/courses/:ou/announcements/:item/attachments/:file',
    'announcementAttachment',
    'workspace',
  ],
  ['GET', '/courses/:ou/content', 'content', 'workspace'],
  ['GET', '/courses/:ou/content/archive', 'archive'],
  ['GET', '/courses/:ou/content/topics/:item', 'topic', 'workspace'],
  ['GET', '/courses/:ou/content/topics/:item/file', 'topicFile', 'workspace'],
  ['GET', '/courses/:ou/grades', 'grades', 'workspace'],
  ['PUT', '/courses/:ou/grades/links', 'gradesLink', 'workspace'],
  ['GET', '/courses/:ou/assignments', 'assignments', 'workspace'],
  ['GET', '/courses/:ou/assignments/:item', 'assignment', 'workspace'],
  ['GET', '/courses/:ou/assignments/:item/attachments/:file', 'assignmentAttachment', 'workspace'],
  [
    'GET',
    '/courses/:ou/assignments/:item/submissions/:submission/files/:file',
    'submissionFile',
    'workspace',
  ],
  [
    'GET',
    '/courses/:ou/assignments/:item/feedback/:entityType/:entity/attachments/:file',
    'feedbackFile',
    'workspace',
  ],
  ['GET', '/courses/:ou/quizzes', 'quizzes', 'workspace'],
  ['GET', '/courses/:ou/calendar', 'courseCalendar', 'workspace'],
  ['GET', '/courses/:ou/discussions', 'discussions', 'workspace'],
  ['GET', '/courses/:ou/discussions/:forum/topics/:item/posts', 'posts', 'workspace'],
  ['GET', '/courses/:ou/people', 'people', 'workspace'],
  ['GET', '/courses/:ou/crowdmark', 'courseCrowdmark', 'workspace'],
  ['PUT', '/courses/:ou/crowdmark', 'courseCrowdmarkLink', 'workspace'],
  ['GET', '/courses/:ou/links', 'resolveLink', 'workspace'],
  ['GET', '/courses/:ou/outline', 'outline', 'workspace'],
  ['PUT', '/courses/:ou/outline', 'outlineSet', 'workspace'],
  ['DELETE', '/courses/:ou/outline', 'outlineForgetCourse', 'workspace'],
  ['GET', '/courses/:ou/course-grade', 'courseGrade', 'workspace'],
  ['POST', '/courses/:ou/course-grade/refresh', 'courseGradeRefresh', 'workspace'],
  ['PUT', '/courses/:ou/course-grade/overrides', 'courseGradeOverrides', 'workspace'],
  ['GET', '/outline/session', 'outlineStatus'],
  ['DELETE', '/outline/session', 'outlineForget'],
  ['GET', '/notifications', 'notifications'],
  ['GET', '/announcements', 'allAnnouncements', 'workspace'],
  ['GET', '/calendar', 'allCalendar', 'workspace'],
  ['GET', '/upcoming', 'upcoming', 'workspace'],
  ['GET', '/files', 'files', 'workspace'],
  ['GET', '/crowdmark/session', 'crowdmarkStatus'],
  ['DELETE', '/crowdmark/session', 'crowdmarkForget'],
  ['GET', '/crowdmark/courses', 'crowdmarkCourses', 'workspace'],
  ['GET', '/crowdmark/courses/:slug', 'crowdmarkCourse', 'workspace'],
  ['GET', '/crowdmark/results/:uuid', 'crowdmarkResult', 'workspace'],
] as const satisfies Spec[]

export type RouteName = (typeof specs)[number][2] | 'raw'

const id = /^\d{1,12}$/
const formats: Record<string, RegExp> = {
  entityType: /^[a-z]{1,20}$/,
  slug: /^[a-z0-9][a-z0-9-]{0,119}$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
}

const table = specs.map(([method, pattern, name, workspace]: Spec) => ({
  method,
  parts: pattern.split('/').slice(1),
  name: name as RouteName,
  workspace: workspace === 'workspace',
}))

export type Match =
  | { name: RouteName; params: Record<string, string>; raw?: string; workspace: boolean }
  | { allow: string[] }

// Collapse repeated slashes and drop a trailing one. Valence routes can require a trailing
// slash, so /raw paths keep theirs.
export function normalizePath(path: string) {
  let clean = path.replace(/\/{2,}/g, '/')
  if (clean.length > 1 && !clean.startsWith('/raw/')) clean = clean.replace(/\/$/, '')
  return clean
}

export function find(method: string, path: string): Match | null {
  if (path === '/raw' || path.startsWith('/raw/')) {
    return method === 'GET'
      ? { name: 'raw', params: {}, raw: path.slice(4), workspace: false }
      : { allow: ['GET'] }
  }
  const parts = path.replace(/\/+$/, '').split('/').slice(1)
  const allow: string[] = []
  for (const route of table) {
    if (route.parts.length !== parts.length) continue
    const params: Record<string, string> = {}
    const ok = route.parts.every((part, i) => {
      if (!part.startsWith(':')) return part === parts[i]
      const key = part.slice(1)
      if (!(formats[key] ?? id).test(parts[i])) return false
      params[key] = parts[i]
      return true
    })
    if (!ok) continue
    if (route.method === method) return { name: route.name, params, workspace: route.workspace }
    allow.push(route.method)
  }
  return allow.length ? { allow } : null
}

// Whether a browser (rather than the API key holder) may make this request. The file proxy is
// limited to course files, not the LEARN API paths it also serves. Writes are safe from other
// sites because the cookie is SameSite=Strict and the custom X-DWO-Client header needs a CORS
// preflight that this API never grants.
export function workspaceRead(method: string, path: string, query: URLSearchParams) {
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return false
  const found = find(method, normalizePath(path))
  if (!found || 'allow' in found || !found.workspace) return false
  if (found.name === 'files') return /^\/(content|shared)\//.test(query.get('url') ?? '')
  return true
}
