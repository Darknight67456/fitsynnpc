import { useMemo, useState } from 'react'
import { Select } from '../../components/Field'
import type { BodyProfile, SizeChartRow } from '../../types'
import { recommendSize } from './recommendSize'
import type { FitCategory, SizeVote } from './recommendSize'
import { regionSizes } from './regionSizes'
import { SAMPLE_CHART } from './sampleSizeChart'
import FitGauge from './FitGauge'
import WhatIfSlider from './WhatIfSlider'
import RegionSwitch from './RegionSwitch'

type Level = 'high' | 'medium' | 'low'

const LEVEL_TEXT: Record<Level, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
}

const MEASURE_LABEL: Record<SizeVote['measure'], string> = {
  chest: 'Chest',
  waist: 'Waist',
  hips: 'Hips',
}

/** Three small bars. The words beside them carry the meaning, so colour is never the only signal. */
function Meter({ level }: { level: Level }) {
  const filled = level === 'high' ? 3 : level === 'medium' ? 2 : 1
  return (
    <span aria-hidden='true' className='inline-flex gap-1 align-middle'>
      {[1, 2, 3].map(i => (
        <span
          key={i}
          className={`inline-block h-2 w-5 rounded-sm border border-current ${i <= filled ? 'bg-current' : ''}`}
        />
      ))}
    </span>
  )
}

function bandFor(row: SizeChartRow, measure: SizeVote['measure']): [number, number] {
  if (measure === 'chest') return [row.chest_min, row.chest_max]
  if (measure === 'waist') return [row.waist_min, row.waist_max]
  return [row.hips_min, row.hips_max]
}

/** Where a number sits inside a size's range, in plain words. */
function position(value: number, min: number, max: number): string {
  if (value < min) return 'below this size'
  if (value > max) return 'above this size'
  const p = max > min ? (value - min) / (max - min) : 0.5
  if (p < 0.25) return 'near the smaller end'
  if (p > 0.75) return 'near the larger end'
  return 'in the middle'
}

/** Only the body measurements this garment type actually uses. */
function usedRange(row: SizeChartRow, category: FitCategory): string {
  const parts: string[] = []
  if (category !== 'bottom') parts.push(`Chest ${row.chest_min}–${row.chest_max} cm`)
  if (category !== 'top') {
    parts.push(`Waist ${row.waist_min}–${row.waist_max} cm`)
    parts.push(`Hips ${row.hips_min}–${row.hips_max} cm`)
  }
  return parts.join(' · ')
}

export default function SizeRecommendationCard({ profile }: { profile: BodyProfile }) {
  const [category, setCategory] = useState<FitCategory>('dress')

  const needed =
    category === 'top'
      ? [profile.chest]
      : category === 'bottom'
        ? [profile.waist, profile.hips]
        : [profile.chest, profile.waist, profile.hips]
  const valid = needed.every(n => Number.isFinite(n) && n > 0)

  const result = useMemo(
    () => (valid ? recommendSize(profile, SAMPLE_CHART, category) : null),
    [valid, profile, category],
  )
  const row = result ? SAMPLE_CHART.find(r => r.size === result.size) : undefined
  const regions = result ? regionSizes(result.size) : null

  // Sizes from smallest to largest, to find the neighbours of the suggested size.
  const order = useMemo(
    () => [...SAMPLE_CHART].sort((a, b) => a.chest_min - b.chest_min).map(r => r.size),
    [],
  )
  const index = result ? order.indexOf(result.size) : -1
  const sizeUp = index >= 0 ? order[index + 1] : undefined
  const sizeDown = index > 0 ? order[index - 1] : undefined

  // How many size steps apart the votes are.
  const voteIndexes = result ? result.votes.map(v => order.indexOf(v.size)) : []
  const spread = voteIndexes.length > 0 ? Math.max(...voteIndexes) - Math.min(...voteIndexes) : 0

  let fitNote = ''
  if (result && profile.fit_pref === 'loose' && sizeUp) {
    fitNote = `You prefer a loose fit, so ${sizeUp} may feel more comfortable.`
  } else if (result && profile.fit_pref === 'slim' && sizeDown) {
    fitNote = `You prefer a slim fit, so ${sizeDown} may look sharper if it still feels comfortable.`
  }

  return (
    <section className='space-y-3 rounded-xl border border-ink/10 bg-surface p-4' aria-live='polite'>
      <h3 className='font-semibold'>Your size</h3>

      <Select
        label='Garment type'
        value={category}
        onChange={e => setCategory(e.target.value as FitCategory)}
      >
        <option value='top'>Top (uses chest)</option>
        <option value='bottom'>Bottom (uses waist and hips)</option>
        <option value='dress'>Dress (uses chest, waist and hips)</option>
      </Select>

      {!result ? (
        <p className='text-sm text-muted'>Enter your measurements above to see a suggested size.</p>
      ) : (
        <div className='space-y-3'>
          <div className='space-y-1'>
            <p className='text-2xl font-semibold'>{result.size}</p>
            <p className='text-sm'>
              <Meter level={result.level} /> {LEVEL_TEXT[result.level]}
            </p>
            <p className='text-sm text-muted'>{result.reason}</p>
          </div>

          <div>
            <p className='text-sm font-medium'>How each measurement points</p>
            <ul className='space-y-1 text-sm'>
              {result.votes.map(v => {
                const voteRow = SAMPLE_CHART.find(r => r.size === v.size)
                if (!voteRow) return null
                const [min, max] = bandFor(voteRow, v.measure)
                const value = profile[v.measure]
                return (
                  <li key={v.measure} className='pb-2'>
                    {MEASURE_LABEL[v.measure]} {value} cm points to <strong>{v.size}</strong> ({min}–{max} cm,{' '}
                    {position(value, min, max)})
                    <FitGauge rows={SAMPLE_CHART} measure={v.measure} value={value} pointsTo={v.size} />
                  </li>
                )
              })}
            </ul>
          </div>

          {fitNote && <p className='text-sm'>{fitNote}</p>}
          <WhatIfSlider profile={profile} category={category} rows={SAMPLE_CHART} />
          {spread >= 2 && (
            <p className='text-sm'>
              Your measurements are two or more sizes apart. A stretchy or adjustable style may work better, or you
              could buy the top and bottom separately.
            </p>
          )}

          {regions && row && <RegionSwitch regions={regions} asiaText={usedRange(row, category)} />}
        </div>
      )}

      <p className='text-xs text-muted'>
        Based on a sample size chart for demonstration. Sizes differ between brands, so always check the shop’s own chart.
      </p>
    </section>
  )
}
