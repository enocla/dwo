// Pure statistics, shared by the API and the web app (which recomputes them without zeros).

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places

// Summary statistics for a list of class scores, and where `mine` falls among them.
export function stats(scores: number[], mine: number | null) {
  const sorted = scores.filter((s) => Number.isFinite(s)).sort((a, b) => a - b)
  const n = sorted.length
  if (!n) return null
  const mean = sorted.reduce((sum, s) => sum + s, 0) / n
  const middle = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  const variance = sorted.reduce((sum, s) => sum + (s - mean) ** 2, 0) / n
  const below = mine === null ? 0 : sorted.filter((s) => s < mine).length
  const equal = mine === null ? 0 : sorted.filter((s) => s === mine).length
  return {
    count: n,
    mean: round(mean),
    median: round(middle),
    stdev: round(Math.sqrt(variance)),
    min: sorted[0],
    max: sorted[n - 1],
    // The share of the class below you, counting ties as half.
    percentile: mine === null ? null : round(((below + equal / 2) / n) * 100, 1),
  }
}
