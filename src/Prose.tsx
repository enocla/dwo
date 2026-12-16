import { useEffect, useState } from 'react'
import { cleanHtml } from './html'
import { followInternal } from './links'

const learn = 'https://learn.uwaterloo.ca'

// Sanitized course HTML, with images loaded through the API and object URLs released after.
export function useClean(html: string | null | undefined, base = learn, course?: number) {
  const [clean, setClean] = useState<string>()
  useEffect(() => {
    if (!html) {
      setClean(undefined)
      return
    }
    let disposed = false
    const urls: string[] = []
    void cleanHtml(html, base, (url) => urls.push(url), { course }).then((body) => {
      if (!disposed) setClean(body)
    })
    return () => {
      disposed = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [html, base, course])
  return clean
}

// Course HTML as page text. Links to pages DWO shows itself open in place.
export function Prose({
  html,
  base,
  course,
  className = '',
}: {
  html: string | null | undefined
  base?: string
  course?: number
  className?: string
}) {
  const clean = useClean(html, base, course)
  if (!clean) return null
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: this only catches clicks on the links inside, which handle keys themselves.
    <div
      className={`prose ${className}`}
      onClick={followInternal}
      dangerouslySetInnerHTML={{ __html: clean /* Sanitized by cleanHtml. */ }}
    />
  )
}
