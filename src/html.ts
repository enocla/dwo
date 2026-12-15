import DOMPurify from 'dompurify'
import { client, resource } from './data'

const learn = 'https://learn.uwaterloo.ca'

// Course HTML is untrusted. Sanitize it, send links to a new tab, and load LEARN images
// through the API. The API already rewrites some LEARN links to /api/v1/files.
export async function cleanHtml(source: string, base: string, track: (url: string) => void) {
  const body = DOMPurify.sanitize(source, {
    RETURN_DOM: true,
    FORBID_TAGS: ['style', 'form', 'svg', 'math'],
    FORBID_ATTR: ['style', 'srcset', 'poster', 'color', 'bgcolor', 'face'],
  })
  if (!body) return ''
  await Promise.all(
    [...body.querySelectorAll('a[href],img[src]')].map(async (el) => {
      const attr = el.tagName === 'A' ? 'href' : 'src'
      const value = el.getAttribute(attr)
      if (!value || value.startsWith('#')) return
      el.removeAttribute(attr)
      try {
        const proxied = value.startsWith('/api/v1/files?')
          ? new URLSearchParams(value.slice(value.indexOf('?'))).get('url')
          : null
        const target = proxied ? new URL(proxied, learn) : new URL(value, base)
        if (!['https:', 'http:', 'mailto:'].includes(target.protocol)) return
        if (attr === 'href') {
          el.setAttribute('target', '_blank')
          el.setAttribute('rel', 'noopener noreferrer')
          el.setAttribute(attr, target.href)
        } else if (target.origin === learn) {
          const image = await client.fetchQuery(
            resource(`/api/v1/files?url=${encodeURIComponent(target.pathname + target.search)}`),
          )
          if (!image.type.startsWith('image/')) return
          const url = URL.createObjectURL(image)
          track(url)
          el.setAttribute(attr, url)
        }
      } catch {
        /* Leave unavailable images with their alt text. */
      }
    }),
  )
  return body.innerHTML
}
