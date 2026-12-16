export const homes = {
  learn: 'https://learn.uwaterloo.ca/d2l/home',
  crowdmark: 'https://app.crowdmark.com/student/courses',
}

export function allowed(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 2048) return false
  try {
    const url = new URL(input)
    if (url.username || url.password || /%2f|%5c|%25|logout|sign[-_]?out/i.test(input)) return false
    if (url.origin === 'https://learn.uwaterloo.ca') {
      return /^\/d2l\/(home|le|lms)($|\/)/.test(url.pathname)
    }
    return url.origin === 'https://app.crowdmark.com' && url.pathname.startsWith('/student/')
  } catch {
    return false
  }
}
