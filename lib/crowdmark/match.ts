// LEARN and Crowdmark name the same course differently: LEARN has "STAT 231 - Fall 2026" with
// term code 1269, Crowdmark "STAT 231 - Fall 2026" or "CS 246 (Fall 2026)" with the slug
// stat-231-fall-2026. Both carry subject + catalog number and season + year.

const seasons: Record<string, string> = { '1': 'winter', '5': 'spring', '9': 'fall' }

// "MATH 237", "MATH237_1269", "cs-246-fall-2026" → MATH237, CS246. Cross-listed names give several.
export function codesOf(text: string) {
  const codes = new Set<string>()
  for (const m of text
    .toUpperCase()
    .matchAll(/(?<![A-Z])([A-Z]{2,8})[\s_-]*(\d{3}[A-Z]?)(?![0-9])/g)) {
    codes.add(m[1] + m[2])
  }
  return [...codes]
}

export function termOf(text: string) {
  const m = text.match(/\b(fall|winter|spring)[\s_-]*(\d{4})\b/i)
  return m ? `${m[1].toLowerCase()}-${m[2]}` : null
}

// Waterloo term codes: 1 + two-digit year + starting month (1, 5 or 9).
export function termFromCode(code: string | null | undefined) {
  const m = code?.match(/^1(\d{2})([159])$/)
  return m ? `${seasons[m[2]]}-20${m[1]}` : null
}

export interface LearnCourseLike {
  id: number | null
  code: string | null
  name: string | null
  semester: { code: string; name: string } | null
}
export interface CrowdmarkCourseLike {
  id: string
  name: string
}

export function learnKeys(course: LearnCourseLike) {
  return {
    codes: codesOf(`${course.name ?? ''} ${course.code ?? ''}`),
    term:
      termFromCode(course.semester?.code) ??
      termOf(`${course.semester?.name ?? ''} ${course.name ?? ''} ${course.code ?? ''}`),
  }
}

export function crowdmarkKeys(course: CrowdmarkCourseLike) {
  return {
    codes: codesOf(`${course.name} ${course.id}`),
    term: termOf(`${course.name} ${course.id}`),
  }
}

// The Crowdmark course for a LEARN course: a shared course code in the same term. A Crowdmark
// course without a recognizable term matches only when it is the sole candidate.
export function matchCourse<T extends CrowdmarkCourseLike>(
  course: LearnCourseLike,
  candidates: T[],
): T | null {
  const want = learnKeys(course)
  if (!want.codes.length) return null
  const shared = candidates
    .map((c) => ({ c, keys: crowdmarkKeys(c) }))
    .filter(({ keys }) => keys.codes.some((code) => want.codes.includes(code)))
  const sameTerm = shared.filter(({ keys }) => want.term && keys.term === want.term)
  if (sameTerm.length) return sameTerm[0].c
  const termless = shared.filter(({ keys }) => !keys.term)
  return shared.length === 1 && termless.length === 1 ? termless[0].c : null
}
