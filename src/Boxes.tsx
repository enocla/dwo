import { boxX, defineChart, dot, tickX } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { useMemo } from 'react'

// One row of a box plot: every score in the class, its mean, and yours.
export type BoxRow = {
  key: string
  label: string
  scores: number[]
  mean: number
  mine: number | null
}
type Mark = { row: string; value: number; id: string; what: 'Mean' | 'You' }

const round = (value: number) => String(Math.round(value * 10) / 10)

// Class results as horizontal box plots of the raw scores (quartiles, whiskers to the furthest
// score within 1.5 IQR, and the scores beyond them as dots), with the mean as a tick and you
// as a dot. `compact` draws a bare plot for tables; otherwise there is an axis and a tooltip.
export function Boxes({
  rows,
  max,
  unit = '',
  compact = false,
  label,
}: {
  rows: BoxRow[]
  max: number
  unit?: string
  compact?: boolean
  label: string
}) {
  const definition = useMemo(() => {
    const scores = rows.flatMap((r) =>
      r.scores.map((value, i) => ({ row: r.label, value, id: `${r.key}:${i}` })),
    )
    const means: Mark[] = rows.map((r) => ({
      row: r.label,
      value: r.mean,
      id: `${r.key}:mean`,
      what: 'Mean',
    }))
    const yours: Mark[] = rows.flatMap((r) =>
      r.mine === null ? [] : [{ row: r.label, value: r.mine, id: `${r.key}:you`, what: 'You' }],
    )
    const top = Math.max(max, ...scores.map((s) => s.value), ...yours.map((y) => y.value))
    const show = (value: number) => `${round(value)}${unit}`
    return defineChart({
      marks: [
        boxX(scores, {
          x: 'value',
          y: 'row',
          key: 'id',
          fill: 'var(--box-fill)',
          stroke: 'var(--box-stroke)',
          r: compact ? 1.25 : 2,
        }),
        tickX(means, {
          x: 'value',
          y: 'row',
          key: 'id',
          stroke: 'var(--box-mean)',
          strokeWidth: 2,
        }),
        dot(yours, {
          x: 'value',
          y: 'row',
          key: 'id',
          r: compact ? 3.5 : 5.5,
          fill: 'var(--positive)',
          stroke: 'var(--box-halo)',
          strokeWidth: 2,
        }),
      ],
      scales: {
        x: {
          // An instance, not a factory, so the scale runs from zero to full marks.
          scale: scaleLinear().domain([0, top]),
          grid: !compact,
          axis: compact ? false : { ticks: { count: 5, format: (v: number) => show(v) } },
        },
        y: {
          scale: () => scaleBand<string>().padding(compact ? 0.1 : 0.32),
          axis: rows.length > 1 ? { line: false, ticks: { size: 0, padding: 12 } } : false,
        },
      },
      ...(compact
        ? { guides: false, keyboard: false, margin: { top: 0, bottom: 0, left: 6, right: 6 } }
        : {}),
      ...(compact
        ? {}
        : {
            tooltip: {
              use: tooltip,
              format: (point: { datum: unknown }) => {
                const d = point.datum as
                  | Mark
                  | { kind: 'outlier'; category: string; value: number }
                  | {
                      kind: 'summary'
                      category: string
                      q1: number
                      median: number
                      q3: number
                      whiskerLow: number
                      whiskerHigh: number
                      count: number
                    }
                if ('what' in d)
                  return `${rows.length > 1 ? `${d.row}\n` : ''}${d.what === 'You' ? 'Your score' : 'Class mean'} ${show(d.value)}`
                const head = rows.length > 1 ? `${d.category}\n` : ''
                if (d.kind === 'outlier') return `${head}A student scored ${show(d.value)}`
                return `${head}Median ${show(d.median)}\nMiddle half ${show(d.q1)} to ${show(d.q3)}\nMost scored ${show(d.whiskerLow)} to ${show(d.whiskerHigh)}\n${d.count} students`
              },
            },
          }),
    })
  }, [rows, max, unit, compact])
  return (
    <Chart
      definition={definition}
      ariaLabel={label}
      className={compact ? 'boxes compact' : 'boxes'}
      height={compact ? 22 : rows.length * 34 + 34}
      width={compact ? 140 : undefined}
    />
  )
}

// What the marks mean, for the larger plots.
export function BoxKey() {
  return (
    <div className="boxKey">
      <span>
        <i className="you" /> You
      </span>
      <span>
        <i className="mean" /> Class mean
      </span>
      <span>
        <i className="box" /> Middle half of the class, split at the median
      </span>
    </div>
  )
}
