import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { embedImage, recommend, type RecommendResult } from '../lib/ai'
import { useWardrobe } from '../modules/wardrobe/useWardrobe'
import { logWornToday } from '../modules/wardrobe/wearLog'
import { ACCESSORY_TYPES, FORMALITY, SEASONS, labelOf } from '../modules/wardrobe/options'
import Button from '../components/Button'
import Card from '../components/Card'
import { Select } from '../components/Field'
import SavedLooks from '../modules/fittingRoom/SavedLooks'

const THEMES = [
  'Office day', 'Job interview', 'Wedding guest', 'Hari Raya visit', 'Date night',
  'Casual hangout', 'Gym session', 'Rainy day errands', 'Graduation', 'Family dinner',
]

export default function Outfits() {
  const { items, loading, error: loadError, reload } = useWardrobe()
  const navigate = useNavigate()
  const [event, setEvent] = useState('')
  const [weather, setWeather] = useState('')       // '' = let the AI decide
  const [formality, setFormality] = useState('')   // '' = let the AI decide
  const [outerwear, setOuterwear] = useState<'auto' | 'yes' | 'no'>('auto')
  const [accessories, setAccessories] = useState<string[]>([])   // accessory types the user wants
  const [result, setResult] = useState<RecommendResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [prep, setPrep] = useState('')
  const [error, setError] = useState('')
  const [worn, setWorn] = useState<number | null>(null)

  const ready = items.filter(i => Array.isArray(i.embedding) && i.embedding.length > 0)
  const missing = items.length - ready.length

  // Older items were saved before the AI existed. This gives them their fingerprint.
  async function prepareOld() {
    setError('')
    const todo = items.filter(i => !i.embedding && i.image_url)
    for (let n = 0; n < todo.length; n++) {
      setPrep(`Preparing ${n + 1} of ${todo.length}...`)
      try {
        const blob = await (await fetch(todo[n].image_url as string)).blob()
        const e = await embedImage(blob)
        const { error } = await supabase.from('clothing_items').update(e).eq('id', todo[n].id)
        if (error) throw new Error(error.message)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not prepare an item.')
        break
      }
    }
    setPrep('')
    reload()
  }

  async function suggest() {
    setError('')
    setResult(null)
    setWorn(null)
    if (!event.trim()) { setError('Describe the event first, or tap a theme.'); return }
    setBusy(true)
    try {
      setResult(await recommend({
        event,
        items: ready.map(i => ({
          id: i.id, name: i.name, category: i.category, season: i.season,
          formality: i.formality, formality_levels: i.formality_levels?.length ? i.formality_levels : [i.formality],
          subtype: i.subtype ?? '',
          wear_count: i.wear_count, embedding: i.embedding as number[],
        })),
        formality: formality ? Number(formality) : undefined,
        weather: weather || undefined,
        outerwear,
        accessories,
      }))
    } catch {
      setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    setBusy(false)
  }

  async function wearThis(index: number) {
    const outfit = result?.outfits[index]
    if (!outfit) return
    const err = await logWornToday(outfit.item_ids)
    if (err) setError(err)
    else { setWorn(index); reload() }
  }

  const byId = new Map(items.map(i => [i.id, i]))

  return (
    <div className='mx-auto max-w-5xl space-y-5 p-4'>
      <div style={{ animation: 'fade-up 0.35s cubic-bezier(0.22, 1, 0.36, 1) both' }}>
        <h1 className='text-2xl font-bold tracking-tight text-ink sm:text-3xl'>Outfits for an event</h1>
        <p className='mt-1 text-sm text-muted'>Tell the AI where you are going. It builds outfits from your own wardrobe.</p>
      </div>

      <Card className='space-y-4'>
        <label htmlFor='outfit-event' className='block text-sm font-medium text-ink'>
          Where are you going?
        </label>
        <textarea
          id='outfit-event'
          rows={2}
          required
          aria-required='true'
          value={event}
          onChange={e => setEvent(e.target.value)}
          placeholder="e.g. friend's wedding, outdoors, evening"
          className='w-full rounded-2xl border border-ink/10 bg-white/75 p-3 text-sm backdrop-blur-sm transition placeholder:text-muted/70 focus:border-brand/40 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand/15'
        />
        <div className='flex flex-wrap gap-2'>
          {THEMES.map(t => {
            const active = event === t
            return (
              <button
                key={t}
                type='button'
                onClick={() => setEvent(t)}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all duration-200 hover:-translate-y-0.5 ${
                  active
                    ? 'nav-pill-active border-brand bg-brand text-white shadow-[0_6px_14px_-4px_rgba(31,46,39,0.45)]'
                    : 'border-ink/10 bg-white/70 text-ink/85 backdrop-blur-sm hover:bg-white hover:text-ink'
                }`}
              >
                {t}
              </button>
            )
          })}
        </div>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          <Select label='Weather (optional)' value={weather} onChange={e => setWeather(e.target.value)}>
            <option value=''>Let the AI decide</option>
            {SEASONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Select label='Dress code (optional)' value={formality} onChange={e => setFormality(e.target.value)}>
            <option value=''>Let the AI decide</option>
            {FORMALITY.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </div>
        <div className='space-y-3'>
          <Select
            label='Outerwear (jacket, blazer)'
            value={outerwear}
            onChange={e => setOuterwear(e.target.value as 'auto' | 'yes' | 'no')}
          >
            <option value='auto'>Only if cool or rainy</option>
            <option value='yes'>Always add one</option>
            <option value='no'>No outerwear</option>
          </Select>
          <div>
            <span className='mb-2 block text-sm font-medium text-ink'>Accessories (pick any, one of each is added)</span>
            <div className='flex flex-wrap gap-2'>
              {ACCESSORY_TYPES.map(t => {
                const on = accessories.includes(t.value)
                const have = ready.filter(i => i.category === 'accessory' && (i.subtype ?? 'other') === t.value).length
                return (
                  <button
                    key={t.value}
                    type='button'
                    aria-pressed={on}
                    title={t.hint}
                    onClick={() => setAccessories(on ? accessories.filter(x => x !== t.value) : [...accessories, t.value])}
                    className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all duration-200 hover:-translate-y-0.5 ${
                      on
                        ? 'nav-pill-active border-brand bg-brand text-white shadow-[0_6px_14px_-4px_rgba(31,46,39,0.45)]'
                        : 'border-ink/10 bg-white/70 text-ink/85 backdrop-blur-sm hover:bg-white hover:text-ink'
                    }`}
                  >
                    {t.label} ({have})
                  </button>
                )
              })}
            </div>
          </div>
        </div>
        <div className='flex flex-wrap items-center gap-3 pt-1'>
          <Button onClick={() => void suggest()} disabled={busy || loading || ready.length === 0 || !event.trim()}>
            {busy ? 'Thinking...' : 'Suggest outfits'}
          </Button>
          {!event.trim() && ready.length > 0 && <span className='text-xs text-muted'>Describe the event to continue.</span>}
          {missing > 0 && (
            <Button variant='secondary' onClick={() => void prepareOld()} disabled={!!prep}>
              {prep || `Prepare ${missing} item${missing > 1 ? 's' : ''} for the AI`}
            </Button>
          )}
        </div>
        {ready.length === 0 && !loading && (
          <p className='text-sm text-muted'>
            {missing > 0
              ? 'Some of your clothes still need a quick scan before Gaya can use them. Press the Prepare button above.'
              : 'Outfits are built from your own clothes. Add a few to your Wardrobe first.'}
          </p>
        )}
      </Card>

      {(error || loadError) && <p className='text-sm text-red-600'>{error || loadError}</p>}

      {busy && (
        <div className='glass-card space-y-3 p-5'>
          <div className='flex items-center justify-between'>
            <div className='skeleton-shimmer h-5 w-28' />
            <div className='skeleton-shimmer h-4 w-20' />
          </div>
          <div className='grid grid-cols-2 gap-3 md:grid-cols-5'>
            {[1, 2, 3, 4].map(n => (
              <div key={n} className='space-y-2'>
                <div className='skeleton-shimmer aspect-[4/5] w-full' />
                <div className='skeleton-shimmer h-3 w-3/4' />
              </div>
            ))}
          </div>
          <div className='skeleton-shimmer h-4 w-2/3' />
        </div>
      )}

      {result && (
        <div className='stagger space-y-4'>
          <p className='text-sm text-muted'>
            Read as: <span className='font-medium text-ink'>{labelOf(FORMALITY, result.formality)}</span> ·{' '}
            <span className='font-medium text-ink'>{labelOf(SEASONS, result.weather)}</span>
          </p>
          {result.message && <Card>{result.message}</Card>}
          {result.notes?.map(n => <p key={n} className='text-sm text-muted'>{n}</p>)}
          {result.outfits.map((o, idx) => (
            <Card key={idx} className={`space-y-4 ${idx === 0 ? 'featured-glow' : ''}`}>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2'>
                  <p className='font-semibold tracking-tight text-ink'>Option {idx + 1}</p>
                  {idx === 0 && (
                    <span className='rounded-full bg-brand/10 px-2.5 py-0.5 text-[11px] font-medium text-brand'>
                      Top match
                    </span>
                  )}
                </div>
                <span className='rounded-full border border-ink/5 bg-white/70 px-2.5 py-0.5 text-xs font-medium text-muted'>
                  match {Math.round(o.score * 100)}%
                </span>
              </div>
              <div className='grid grid-cols-2 gap-3 md:grid-cols-5'>
                {o.item_ids.map(id => {
                  const it = byId.get(id)
                  return it ? (
                    <div key={id} className='space-y-1.5 text-sm'>
                      {it.image_url && (
                        <div className='card-media bg-page/60'>
                          <img src={it.image_url} alt={it.name} className='aspect-[4/5] w-full object-cover' />
                        </div>
                      )}
                      <p className='truncate text-xs font-medium text-ink'>{it.name}</p>
                    </div>
                  ) : null
                })}
              </div>
              <p className='text-sm leading-relaxed text-ink/90'>{o.reason}</p>
              <div className='flex flex-wrap items-center gap-2.5 pt-1'>
                <Button
                  variant={worn === idx ? 'secondary' : 'primary'}
                  disabled={worn === idx}
                  onClick={() => void wearThis(idx)}
                >
                  {worn === idx ? 'Logged as worn today' : 'Wear this'}
                </Button>
                <Button
                  variant='secondary'
                  onClick={() => navigate(`/visualizer?items=${encodeURIComponent(o.item_ids.join(','))}`)}
                >
                  Open in fitting room
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <SavedLooks />
    </div>
  )
}