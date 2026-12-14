import Button from '../../components/Button'
import type { ClothingItem } from '../../types'
import { ISSUE_TEXT } from './garmentGeometry'
import type { GarmentOverlayState } from './garmentAssets'

/** Per-garment status of the 2D overlay (camera or mannequin), with the cut-out action. */
export default function GarmentOverlayList({
  garments,
  states,
  onMakeCutout,
  surface = 'camera',
}: {
  garments: ClothingItem[]
  /** Where the garments are drawn, for the labels: the live camera or the 2D mannequin. */
  surface?: 'camera' | 'mannequin'
  states: Record<string, GarmentOverlayState>
  onMakeCutout: (item: ClothingItem) => void
}) {
  if (garments.length === 0) {
    return (
      <p className='rounded-lg border border-ink/10 bg-page px-3 py-2 text-sm text-muted'>
        Choose a top, dress, trousers or outerwear with <span className='font-medium text-ink'>Change outfit</span> to see it on the {surface === 'camera' ? 'camera' : 'mannequin'}.
      </p>
    )
  }
  return (
    <ul className='divide-y divide-ink/10 rounded-lg border border-ink/10' aria-label={surface === 'camera' ? 'Garments on the live camera' : 'Garments on the mannequin'}>
      {garments.map(item => {
        const s = states[item.id] ?? { status: 'loading' }
        const warnings = s.status === 'ready' ? s.asset.issues.filter(i => i !== 'hanger_removed' || s.asset.suitability !== 'good') : []
        return (
          <li key={item.id} className='flex flex-col gap-1 px-3 py-2 text-sm' data-testid='overlay-garment' data-status={s.status}>
            <div className='flex flex-wrap items-center justify-between gap-2'>
            <span className='min-w-0 truncate font-medium'>{item.name}</span>
            <span className='flex items-center gap-2 text-xs text-muted'>
              {s.status === 'ready' && (
                <span
                  className={`rounded-full px-2 py-0.5 font-semibold ${
                    s.asset.suitability === 'good' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {s.asset.source === 'cutout' ? 'Cut-out' : 'Shown'} on {surface}
                  {s.asset.suitability === 'warning' && ' · check fit'}
                </span>
              )}
              {s.status === 'unsuitable' && (
                <span className='rounded-full bg-red-50 px-2 py-0.5 font-semibold text-red-800'>Not suitable for the overlay</span>
              )}
              {s.status === 'loading' && 'Checking photo…'}
              {s.status === 'unsupported' && `Not on ${surface} (${s.reason})`}
              {s.status === 'cutting' && `Removing background… ${s.percent}%`}
              {s.status === 'error' && <span className='text-red-700'>{s.message}</span>}
              {(s.status === 'opaque' || s.status === 'error') && item.image_url && (
                <>
                  {s.status === 'opaque' && <span>Photo has a background</span>}
                  <Button
                    variant='secondary'
                    className='px-2.5 py-1 text-xs'
                    onClick={() => onMakeCutout(item)}
                    title='Removes the background in your browser. The first time downloads the background remover (tens of MB).'
                  >
                    Make cut-out
                  </Button>
                </>
              )}
            </span>
            </div>
            {s.status === 'unsuitable' && (
              <p className='text-xs text-red-800'>
                {s.issues.map(i => ISSUE_TEXT[i] ?? i).join('; ')}. Choose another garment; the AI try-on photo can still use it.
              </p>
            )}
            {warnings.length > 0 && (
              <p className='text-xs text-amber-900'>The overlay may look off: {warnings.map(i => ISSUE_TEXT[i] ?? i).join('; ')}.</p>
            )}
          </li>
        )
      })}
    </ul>
  )
}
