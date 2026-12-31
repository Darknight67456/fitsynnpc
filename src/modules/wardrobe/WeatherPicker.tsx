import { SEASONS, seasonList, toggleSeason } from './options'

/** Tap-to-pick weather buttons. Several can be picked at once. A single picked weather stays picked when it is tapped
 *  again; tap another to add it, tap one of two to remove it. Picking all three means "all year".
 *  `anyValue` is the value that means "no choice made" ('all' for a filter, '' to let the AI decide). */
export default function WeatherPicker({ value, onChange, anyValue, anyLabel, label }: {
  value: string; onChange: (v: string) => void; anyValue: string; anyLabel: string; label: string
}) {
  const isAny = value === anyValue
  const chosen = isAny ? [] : seasonList(value)
  const lit = (w: string) => chosen.includes('all') || chosen.includes(w)
  const tap = (w: string) => {
    const next = isAny ? w : toggleSeason(value, w)
    onChange(next === 'all' ? anyValue : next)           // picking all three is the same as no choice
  }
  const chip = (on: boolean) =>
    `rounded-full border px-3 py-1 text-sm transition ${
      on ? 'border-brand bg-brand/10 font-medium ring-1 ring-brand' : 'border-ink/20 bg-surface hover:bg-ink/5'}`
  return (
    <div role='group' aria-label={label}>
      <span className='mb-1 block text-sm font-medium'>{label}</span>
      <div className='flex flex-wrap gap-2'>
        <button type='button' onClick={() => onChange(anyValue)} aria-pressed={isAny} className={chip(isAny)}>{anyLabel}</button>
        {SEASONS.filter(o => o.value !== 'all').map(o => (
          <button key={o.value} type='button' onClick={() => tap(o.value)} aria-pressed={!isAny && lit(o.value)}
            className={chip(!isAny && lit(o.value))}>{o.label}</button>
        ))}
      </div>
    </div>
  )
}
