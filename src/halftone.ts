import { lightness } from './tint'

// Redraw a banner image as a three-tone Atkinson dither on a grid of `cell` CSS pixels.
// LEARN banners are often small, so drawing them at about their own resolution, in
// deliberate pixels, reads as a style instead of a blurry upscale. The tones are the
// banner's --tone-low, --tone-mid and --tone-high colors, so they follow the theme.
// The bottom `fade` cells settle into the middle tone, where the banner's own dither
// mask takes over.
export function halftone(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  box: HTMLElement,
  cell: number,
  fade: number,
) {
  const cols = Math.ceil(box.clientWidth / cell)
  const rows = Math.ceil(box.clientHeight / cell)
  if (!cols || !rows) return
  canvas.width = cols
  canvas.height = rows
  canvas.style.width = `${cols * cell}px`
  canvas.style.height = `${rows * cell}px`
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return
  const tones = ['--tone-low', '--tone-mid', '--tone-high'].map((name) => {
    canvas.style.color = `var(${name})`
    context.fillStyle = getComputedStyle(canvas).color
    context.fillRect(0, 0, 1, 1)
    return context.getImageData(0, 0, 1, 1).data.slice(0, 3)
  })

  // Cover the grid, like object-fit: cover.
  const scale = Math.max(cols / bitmap.width, rows / bitmap.height)
  const width = bitmap.width * scale
  const height = bitmap.height * scale
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, (cols - width) / 2, (rows - height) / 2, width, height)
  const pixels = context.getImageData(0, 0, cols, rows)
  const data = pixels.data
  const value = new Float32Array(cols * rows)
  for (let i = 0; i < value.length; i++)
    value[i] = lightness(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])

  // Stretch contrast so every image uses all three tones.
  const sorted = Float32Array.from(value).sort()
  const low = sorted[Math.floor(sorted.length * 0.03)]
  const span = Math.max(sorted[Math.floor(sorted.length * 0.97)] - low, 0.05)
  const start = rows - fade
  for (let y = 0; y < rows; y++) {
    const settle = Math.min(Math.max((y - start) / (fade * 0.45), 0), 1)
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x
      const v = Math.min(Math.max((value[i] - low) / span, 0), 1)
      value[i] = v + (0.5 - v) * settle
    }
  }

  // Atkinson diffusion passes on 6/8 of the error, which keeps flat areas clean.
  const spread = [
    [1, 0],
    [2, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
    [0, 2],
  ]
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x
      const v = value[i]
      const level = v < 0.25 ? 0 : v < 0.75 ? 1 : 2
      const error = (v - level / 2) / 8
      for (const [dx, dy] of spread) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && nx < cols && ny < rows) value[ny * cols + nx] += error
      }
      data.set(tones[level], i * 4)
      data[i * 4 + 3] = 255
    }
  context.putImageData(pixels, 0, 0)
}
