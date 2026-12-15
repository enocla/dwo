// Pick a banner's theme color: the hue that covers the most of the image, weighted toward
// its most colorful pixels so a white background does not win. Lightness is left to CSS,
// which uses a pale tone in light mode and a deep one in dark mode.
export interface Tint {
  hue: number
  chroma: number
}

const linear = (c: number) => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}
// sRGB to OKLab. https://bottosson.github.io/posts/oklab/
function oklab(r: number, g: number, b: number) {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720033 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
// Perceptual lightness, 0 to 1.
export const lightness = (r: number, g: number, b: number) => oklab(r, g, b)[0]

const width = 64
const height = 26
const slices = 24

export async function tint(blob: Blob): Promise<Tint> {
  const bitmap = await createImageBitmap(blob)
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('Canvas is unavailable.')
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const { data } = context.getImageData(0, 0, width, height)
  const bins = Array.from({ length: slices }, () => ({ weight: 0, a: 0, b: 0, chroma: 0 }))
  for (let i = 0; i < data.length; i += 4) {
    const [, a, b] = oklab(data[i], data[i + 1], data[i + 2])
    const chroma = Math.hypot(a, b)
    if (chroma < 0.02) continue
    const weight = chroma * chroma
    const turn = Math.atan2(b, a) / (2 * Math.PI)
    const bin = bins[Math.floor((turn + 1) * slices) % slices]
    bin.weight += weight
    bin.a += a * weight
    bin.b += b * weight
    bin.chroma += chroma * weight
  }
  // A grey image keeps a neutral tint.
  const around = (i: number) => [-1, 0, 1].map((d) => bins[(i + d + slices) % slices])
  const score = (i: number) =>
    around(i).reduce((sum, bin, d) => sum + bin.weight * (d === 1 ? 1 : 0.5), 0)
  let best = 0
  for (let i = 1; i < slices; i++) if (score(i) > score(best)) best = i
  const near = around(best)
  const weight = near.reduce((sum, bin) => sum + bin.weight, 0)
  if (weight < 1e-4) return { hue: 0, chroma: 0 }
  const a = near.reduce((sum, bin) => sum + bin.a, 0)
  const b = near.reduce((sum, bin) => sum + bin.b, 0)
  const chroma = near.reduce((sum, bin) => sum + bin.chroma, 0) / weight
  return { hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, chroma: Math.min(chroma, 0.16) }
}
