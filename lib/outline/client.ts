import { type OutlineRecord, OutlineError, origin } from './session.ts'

export interface OutlineSessionSource {
  get(): Promise<OutlineRecord | null>
  refresh(options?: { stale?: OutlineRecord | null }): Promise<OutlineRecord>
}

// outline.uwaterloo.ca/viewer/view/<code>, the link courses post on LEARN.
const viewPath = /^\/viewer\/view\/([a-z0-9]{3,16})\/?$/
export function outlineCode(url: string | null | undefined) {
  if (!url) return null
  try {
    const parsed = new URL(url, origin)
    if (parsed.origin !== origin) return null
    return parsed.pathname.match(viewPath)?.[1] ?? null
  } catch {
    return null
  }
}
export const viewUrl = (code: string) => `${origin}/viewer/view/${code}`

// Any redirect to outline's OIDC login means the session has ended.
const expired = (response: Response) =>
  response.status === 401 ||
  (response.status >= 300 &&
    response.status < 400 &&
    /\/oidc\/|duosecurity\.com/.test(response.headers.get('location') ?? ''))

export function createOutline({
  session,
  fetch = globalThis.fetch,
}: {
  session: OutlineSessionSource
  fetch?: typeof globalThis.fetch
}) {
  // An outline page's HTML. Redirects within outline (such as /viewer/view/<code> to its
  // canonical page) are followed by hand, so the cookie never goes anywhere else.
  async function page(path: string): Promise<{ url: string; html: string }> {
    if (!path.startsWith('/viewer/')) throw new OutlineError('invalid_path', 400)
    let current = (await session.get()) ?? (await session.refresh())
    let url = origin + path
    for (let hop = 0, renewed = false; hop < 6; hop++) {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
        headers: { cookie: current.cookie, accept: 'text/html' },
      })
      if (expired(response)) {
        await response.body?.cancel().catch(() => {})
        if (renewed)
          throw new OutlineError(
            'outline_session_rejected',
            502,
            'outline.uwaterloo.ca rejected a fresh session.',
          )
        current = await session.refresh({ stale: current })
        renewed = true
        url = origin + path
        continue
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {})
        const next = new URL(response.headers.get('location') ?? '/', url)
        if (next.origin !== origin)
          throw new OutlineError('outline_error', 502, 'The outline redirected off its site.')
        url = next.href
        continue
      }
      if (response.status === 404)
        throw new OutlineError('not_found', 404, 'No outline at this address.')
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new OutlineError(
          'outline_error',
          502,
          `outline.uwaterloo.ca responded with ${response.status}.`,
        )
      }
      return { url, html: await response.text() }
    }
    throw new OutlineError('outline_error', 502, 'The outline redirected too many times.')
  }

  // The outline viewer's search, for courses that don't link their outline on LEARN.
  async function search(query: string) {
    const { html } = await page(`/viewer/?q=${encodeURIComponent(query)}`)
    return searchResults(html)
  }

  return { page, search }
}

export type Outline = ReturnType<typeof createOutline>

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  bull: '•',
  middot: '·',
  times: '×',
  le: '≤',
  ge: '≥',
}
export function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    return entities[name.toLowerCase()] ?? whole
  })
}

// Outline HTML as plain text a model can read: headings marked, table rows on one line with
// cells split by " | ", lists as bullets. Scripts, styles and site chrome are dropped.
export function outlineText(html: string) {
  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, '')
  const main = body.match(/<main\b[^>]*>([\s\S]*)<\/main>/i)
  if (main) body = main[1]
  body = body
    .replace(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${'#'.repeat(Number(level))} `)
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<tr\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>\s*/gi, ' | ')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|table|ul|ol|dl|dd|dt|blockquote|tbody|thead)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decode(body)
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/(\s*\|\s*)+$/, '')
        .trim(),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const titleOf = (html: string) => {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  return title ? decode(title).replace(/\s+/g, ' ').trim() || null : null
}

// Result links in the viewer's search page, with their visible text.
export function searchResults(html: string) {
  const results: { code: string; label: string }[] = []
  for (const match of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const code = outlineCode(decode(match[1]))
    if (!code || results.some((r) => r.code === code)) continue
    // The row around a link usually names the term, so keep some of it as the label.
    const label = decode(match[2].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
    results.push({ code, label })
  }
  return results
}
