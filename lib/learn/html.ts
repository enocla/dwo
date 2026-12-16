import sanitizeHtml from 'sanitize-html'
import { origin } from './client.ts'

export const apiBase = '/api/v1'

// LEARN paths the /files proxy may fetch on the owner's behalf. Read-only file and API
// routes only. Pages, forms and account routes stay on LEARN.
const proxyable =
  /^\/(content\/|shared\/|d2l\/common\/viewFile\.d2lfile\/|d2l\/common\/dialogs\/quickLink\/quickLink\.d2l$|d2l\/api\/(le|lp)\/[\d.]+\/)/

export function proxyPath(input: unknown) {
  if (typeof input !== 'string' || !input || input.length > 2048) return null
  try {
    const url = new URL(input, origin)
    if (url.origin !== origin || url.username || url.password) return null
    if (/%2f|%5c|%25|\.\.|logout|sign[-_]?out/i.test(url.pathname + url.search)) return null
    return proxyable.test(url.pathname) ? url.pathname + url.search : null
  } catch {
    return null
  }
}

export function fileUrl(path: string) {
  return `${apiBase}/files?url=${encodeURIComponent(path)}`
}

export function learnUrl(path: string | null | undefined) {
  return path ? new URL(path, origin).href : null
}

// LEARN-hosted files go through the API. Other LEARN links become absolute.
export function rewriteUrl(value: string) {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('#') || /^(mailto|tel):/i.test(trimmed)) return trimmed
  let url: URL
  try {
    url = new URL(trimmed, origin)
  } catch {
    return trimmed
  }
  if (url.origin !== origin) return trimmed
  // Only course-file quickLinks resolve to a file. Others open a LEARN viewer page.
  if (url.pathname.endsWith('/quickLink.d2l') && url.searchParams.get('type') !== 'coursefile') {
    return url.href
  }
  const path = proxyPath(url.href)
  return path ? fileUrl(path) : url.href
}

const rewrite = (attribute: string) => (tagName: string, attribs: sanitizeHtml.Attributes) => ({
  tagName,
  attribs:
    attribute in attribs ? { ...attribs, [attribute]: rewriteUrl(attribs[attribute]) } : attribs,
})

const color = [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i, /^[a-z]+$/i]
const options: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    'img',
    'h1',
    'h2',
    'span',
    'u',
    's',
    'sub',
    'sup',
    'del',
    'ins',
    'figure',
    'figcaption',
    'video',
    'audio',
    'source',
    'iframe',
  ],
  allowedAttributes: {
    '*': ['title', 'lang', 'dir', 'style'],
    a: ['href', 'name'],
    img: ['src', 'alt', 'width', 'height'],
    iframe: ['src', 'width', 'height', 'allowfullscreen'],
    video: ['src', 'controls', 'width', 'height', 'poster'],
    audio: ['src', 'controls'],
    source: ['src', 'type'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan', 'scope'],
    ol: ['start', 'type'],
  },
  allowedStyles: {
    '*': {
      color,
      'background-color': color,
      'text-align': [/^(left|right|center|justify)$/],
      'font-weight': [/^(bold|normal|[1-9]00)$/],
      'font-style': [/^(italic|normal)$/],
      'text-decoration': [/^[a-z -]+$/],
    },
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowProtocolRelative: false,
  allowedIframeHostnames: ['www.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com'],
  transformTags: {
    a: rewrite('href'),
    img: rewrite('src'),
    source: rewrite('src'),
    video: rewrite('src'),
    audio: rewrite('src'),
  },
}

export function html(input: unknown) {
  if (typeof input !== 'string' || !input.trim()) return null
  const clean = sanitizeHtml(input, options).trim()
  return clean || null
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}
export function decodeEntities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const point =
        code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : match
    }
    return entities[code.toLowerCase()] ?? match
  })
}

export function text(input: unknown) {
  if (typeof input !== 'string') return ''
  // LEARN sometimes double-escapes entities (for example &amp;nbsp; in alert titles).
  const once = decodeEntities(input.replace(/<[^>]*>/g, ' '))
  return (/&(#x?[\da-f]+|[a-z]+);/i.test(once) ? decodeEntities(once) : once)
    .replace(/\s+/g, ' ')
    .trim()
}
