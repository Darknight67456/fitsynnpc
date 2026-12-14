import type { SizeChartRow } from '../../types'

type Measure = 'chest' | 'waist' | 'hips'

function bandOf(row: SizeChartRow, measure: Measure): [number, number] {
  if (measure === 'chest') return [row.chest_min, row.chest_max]
  if (measure === 'waist') return [row.waist_min, row.waist_max]
  return [row.hips_min, row.hips_max]
}

const LABEL: Record<Measure, string> = { chest: 'Chest', waist: 'Waist', hips: 'Hips' }

/**
 * A bar split into the sizes of the chart, with a marker where the person's number lands.
 * The size they point to is shaded. The words around it carry the meaning, so colour is never the only signal.
 */
export default function FitGauge({
  rows,
  measure,
  value,
  pointsTo,
}: {
  rows: SizeChartRow[]
  measure: Measure
  value: number
  pointsTo: string
}) {
  if (rows.length === 0) return null

  const sorted = [...rows].sort((a, b) => a.chest_min - b.chest_min)
  const lo = bandOf(sorted[0], measure)[0]
  // Each size ends at its upper edge, so a number between two bands belongs to the larger size, like the recommendation does.
  const edges = [lo, ...sorted.map(r => bandOf(r, measure)[1])]
  const hi = edges[edges.length - 1]
  const total = hi - lo
  if (total <= 0) return null

  const clamped = Math.min(Math.max(value, lo), hi)
  const pct = ((clamped - lo) / total) * 100
  const outside = value < lo ? 'below the chart' : value > hi ? 'above the chart' : null
  const widths = sorted.map((_, i) => ((edges[i + 1] - edges[i]) / total) * 100)

  return (
    <div
      role='img'
      aria-label={`${LABEL[measure]} ${value} cm on the size scale${outside ? `, ${outside}` : `, in size ${pointsTo}`}`}
      className='mt-1'
    >
      <div className='relative'>
        <div className='flex h-3 overflow-hidden rounded border'>
          {sorted.map((r, i) => (
            <div
              key={r.size}
              style={{ width: `${widths[i]}%` }}
              className={`border-r last:border-r-0 ${r.size === pointsTo ? 'bg-black/20' : ''}`}
            />
          ))}
        </div>
        <div className='absolute -top-1 h-4 w-0.5 bg-current' style={{ left: `calc(${pct}% - 1px)` }} />
      </div>
      <div className='flex text-[10px] text-muted' aria-hidden='true'>
        {sorted.map((r, i) => (
          <span key={r.size} style={{ width: `${widths[i]}%` }} className='text-center'>
            {r.size}
          </span>
        ))}
      </div>
      {outside && <p className='text-xs text-muted'>This measurement is {outside}.</p>}
    </div>
  )
}
