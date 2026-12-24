import { useId, useMemo, useState } from 'react'
import type { BodyProfile, SizeChartRow } from '../../types'
import FitGauge from './FitGauge'
import { recommendSize } from './recommendSize'
import type { FitCategory } from './recommendSize'

type Measure = 'chest' | 'waist' | 'hips'

const MEASURES_FOR: Record<FitCategory, Measure[]> = {
  top: ['chest'],
  bottom: ['waist', 'hips'],
  dress: ['chest', 'waist', 'hips'],
}

const LABEL: Record<Measure, string> = { chest: 'Chest', waist: 'Waist', hips: 'Hips' }

const LEVEL_TEXT = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
} as const

/** How far, in cm, the slider can move either way. */
const RANGE = 15

export default function WhatIfSlider({
  profile,
  category,
  rows,
}: {
  profile: BodyProfile
  category: FitCategory
  rows: SizeChartRow[]
}) {
  const id = useId()
  const options = MEASURES_FOR[category]
  const [chosen, setChosen] = useState<Measure>('waist')
  const [delta, setDelta] = useState(0)

  // If the garment type changes and the chosen measurement no longer applies, fall back to the first one.
  const measure = options.includes(chosen) ? chosen : options[0]
  const base = profile[measure]
  const usable = options.every(m => Number.isFinite(profile[m]) && profile[m] > 0)

  const { before, after, value } = useMemo(() => {
    const original = { chest: profile.chest, waist: profile.waist, hips: profile.hips }
    const v = Math.max(1, base + delta)
    const changed = { ...original, [measure]: v }
    return {
      value: v,
      before: recommendSize(original, rows, category),
      after: recommendSize(changed, rows, category),
    }
  }, [profile.chest, profile.waist, profile.hips, measure, base, delta, rows, category])

  if (!usable || !before || !after) return null

  const same = before.size === after.size
  const vote = after.votes.find(v => v.measure === measure)
  const sign = delta > 0 ? `+${delta}` : `${delta}`

  return (
    <div className='space-y-2 rounded-lg border p-3'>
      <p className='text-sm font-medium'>What if my measurement changes?</p>
      <p className='text-xs text-muted'>Drag the slider to see how the suggested size reacts. Nothing here is saved.</p>

      <div className='flex flex-wrap gap-2 text-sm' role='group' aria-label='Measurement to change'>
        {options.map(m => (
          <button
            key={m}
            type='button'
            aria-pressed={m === measure}
            onClick={() => {
              setChosen(m)
              setDelta(0)
            }}
            className={`rounded-full border px-3 py-1 ${m === measure ? 'bg-black text-white' : ''}`}
          >
            {LABEL[m]}
          </button>
        ))}
      </div>

      <label htmlFor={id} className='block text-sm'>
        {LABEL[measure]}: {base} cm → <strong>{value} cm</strong> ({delta === 0 ? 'no change' : `${sign} cm`})
      </label>
      <input
        id={id}
        type='range'
        min={-RANGE}
        max={RANGE}
        step={1}
        value={delta}
        onChange={e => setDelta(Number(e.target.value))}
        className='w-full'
      />

      <p className='text-sm' aria-live='polite'>
        {same ? `Size stays ${after.size}` : `Size changes from ${before.size} to ${after.size}`} ·{' '}
        {LEVEL_TEXT[after.level]}
      </p>
      <p className='text-xs text-muted'>{after.reason}</p>
      {vote && <FitGauge rows={rows} measure={measure} value={value} pointsTo={vote.size} />}
    </div>
  )
}
