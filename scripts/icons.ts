// Writes src/icons.tsx from the local Hugeicons collection (github.com/hugeicons, MIT).
//   node scripts/icons.ts [path to the hugeicons checkout, default ../hugeicons]
// Shapes use the two-tone Bulk style. Crosses, arrows, chevrons, plus and minus and the
// spinner are plain lines, where a second tone has nothing to fill, so they use Stroke; their
// line width is set on the <svg>, so `weight="bold"` thickens them. File and folder icons are
// Bulk too, each in its kind's color from the --charm-* palette in style.css.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? join(import.meta.dirname, '../../hugeicons'))
const out = join(import.meta.dirname, '../src/icons.tsx')

// Component name (kept from the Phosphor names the app already used) → Hugeicons slug.
const bulk: Record<string, string> = {
  ArrowSquareOutIcon: 'link-square-02',
  BookOpenIcon: 'book-open-text',
  CalendarBlankIcon: 'calendar-03',
  ChartBarIcon: 'analytics-01',
  ChatCircleTextIcon: 'comment-01',
  ChatsCircleIcon: 'message-multiple-01',
  CheckCircleIcon: 'checkmark-circle-02',
  ClipboardTextIcon: 'task-01',
  ClockIcon: 'clock-01',
  DownloadSimpleIcon: 'download-04',
  EnvelopeSimpleIcon: 'mail-01',
  GearIcon: 'settings-02',
  ExamIcon: 'quiz-04',
  HourglassIcon: 'hourglass',
  HouseIcon: 'home-05',
  LinkSimpleIcon: 'link-04',
  ListBulletsIcon: 'left-to-right-list-bullet',
  LockSimpleIcon: 'square-lock-02',
  MagnifyingGlassIcon: 'search-01',
  MegaphoneIcon: 'megaphone-02',
  PaperclipIcon: 'attachment-01',
  PushPinIcon: 'pin',
  PushPinSlashIcon: 'pin-off',
  SidebarSimpleIcon: 'sidebar-left',
  SlidersHorizontalIcon: 'sliders-horizontal',
  SparkleIcon: 'sparkles',
  UsersThreeIcon: 'user-group',
}
const stroke: Record<string, string> = {
  ArrowClockwiseIcon: 'reload',
  ArrowDownIcon: 'arrow-down-02',
  ArrowLeftIcon: 'arrow-left-02',
  ArrowUpIcon: 'arrow-up-02',
  ArrowsHorizontalIcon: 'arrow-horizontal',
  ArrowsInLineVerticalIcon: 'fold-vertical',
  CaretDownIcon: 'arrow-down-01',
  CaretRightIcon: 'arrow-right-01',
  CaretUpIcon: 'arrow-up-01',
  CircleNotchIcon: 'loading-03',
  CornersInIcon: 'collapse',
  CornersOutIcon: 'full-screen',
  DotsSixVerticalIcon: 'drag-drop-vertical',
  MinusIcon: 'minus-sign',
  PlusIcon: 'add-01',
  RepeatIcon: 'repeat',
  XIcon: 'cancel-01',
}
// File kind → [Hugeicons slug, --charm-* color]. File-shaped artwork throughout, so names in
// the tree line up; the color tells the kinds apart.
const kinds: Record<string, [string, string]> = {
  pdf: ['pdf-01', 'red'],
  text: ['file-text', 'gray'],
  markdown: ['file-type', 'teal'],
  csv: ['file-spreadsheet', 'seafoam'],
  image: ['file-image', 'teal'],
  svg: ['svg-01', 'orange'],
  video: ['file-video', 'purple'],
  audio: ['file-audio', 'red'],
  zip: ['file-zip', 'green'],
  python: ['file-code', 'blue'],
  java: ['file-code', 'orange'],
  c: ['file-code', 'blue'],
  cpp: ['file-code', 'blue'],
  c_header: ['file-code', 'purple'],
  javascript: ['file-code', 'yellow'],
  typescript: ['typescript-02', 'blue'],
  json: ['file-braces', 'purple'],
  xml: ['xml-01', 'green'],
  latex: ['file-script', 'white'],
  file: ['file-empty-02', 'gray'],
  folder: ['folder-01', 'grayFolder'],
  folder_open: ['folder-open', 'grayFolder'],
}

const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
// The SVG's children as JSX: attributes in camelCase, the editor-only data-* dropped, and for
// Stroke icons the per-path width removed so the <svg>'s width applies.
function jsx(file: string, lines: boolean) {
  const svg = readFileSync(join(root, 'svg', file), 'utf8')
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  return inner.replace(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g, (_, close, tag, attrs: string, self) => {
    const kept = [...attrs.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)]
      .filter(([, name]) => !name.startsWith('data-') && !(lines && name === 'stroke-width'))
      .map(([, name, value]) => `${camel(name)}="${value}"`)
    return `<${close}${tag}${kept.length ? ` ${kept.join(' ')}` : ''}${self ? ' /' : ''}>`
  })
}

// Elements at the top level of a JSX string: a fragment is only needed around more than one.
function roots(body: string) {
  let depth = 0
  let count = 0
  for (const [, close, , self] of body.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (close) depth--
    else {
      if (depth === 0) count++
      if (!self) depth++
    }
  }
  return count
}
const wrap = (body: string) => (roots(body) > 1 ? `<>${body}</>` : body)

const entries = [
  ...Object.entries(bulk).map(([name, slug]) => [
    name,
    `icon(${wrap(jsx(`bulk/${slug}.svg`, false))})`,
  ]),
  ...Object.entries(stroke).map(([name, slug]) => [
    name,
    `line(${wrap(jsx(`stroke/2/${slug}.svg`, true))})`,
  ]),
].sort(([a], [b]) => a.localeCompare(b))

writeFileSync(
  out,
  `// Icons from Hugeicons (https://hugeicons.com), MIT License, Copyright (c) 2025 Hugeicons.
// Bulk and Stroke artwork from the local collection at ../hugeicons.
// Generated by scripts/icons.ts; edit the mapping there, not the paths.
import type { ReactNode } from 'react'

export type IconProps = { size?: number; className?: string; weight?: 'bold' | 'fill' }

// A two-tone Bulk icon. Its tones are fixed, so weight has no effect.
function icon(body: ReactNode) {
  return function Icon({ size = 16, className }: IconProps) {
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {body}
      </svg>
    )
  }
}
// A Stroke icon, drawn heavier when bold.
function line(body: ReactNode) {
  return function Icon({ size = 16, className, weight }: IconProps) {
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth={weight === 'bold' ? 2.75 : 2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {body}
      </svg>
    )
  }
}

${entries.map(([name, value]) => `export const ${name} = ${value}`).join('\n')}

// File and folder icons by kind, with the --charm-* color each is drawn in.
export const kinds = {
${Object.entries(kinds)
  .map(
    ([kind, [slug, color]]) =>
      `  ${kind}: { color: '${color}', body: ${wrap(jsx(`bulk/${slug}.svg`, false))} },`,
  )
  .join('\n')}
} satisfies Record<string, { color: string; body: ReactNode }>
export type Kind = keyof typeof kinds
export function KindIcon({ name, size = 16 }: { name: Kind; size?: number }) {
  const { color, body } = kinds[name]
  return (
    <svg
      className="kind"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color: \`var(--charm-\${color})\` }}
      aria-hidden="true"
    >
      {body}
    </svg>
  )
}
`,
)
execFileSync('pnpm', ['exec', 'biome', 'format', '--write', out], { stdio: 'inherit' })
