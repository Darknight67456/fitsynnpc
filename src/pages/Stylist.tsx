import { useEffect, useMemo, useState } from 'react'
import { assist, type AssistResult } from '../lib/ai'
import { useWardrobe } from '../modules/wardrobe/useWardrobe'
import { colorName } from '../modules/wardrobe/colorFamily'
import { ACCESSORY_TYPES, CATEGORIES, FORMALITY, labelOf } from '../modules/wardrobe/options'
import SelfieCapture from '../modules/stylist/SelfieCapture'
import Button from '../components/Button'
import Card from '../components/Card'

const QUICK = [
  'What bottom fits this shirt?',
  'What shirt fits this bottom?',
  'What shoes go with this?',
  'Suggest accessories',
  'Should I add a jacket?',
]

const nameOf = (category: string, subtype: string | null) =>
  subtype ? labelOf(ACCESSORY_TYPES, subtype) : labelOf(CATEGORIES, category)

export default function Stylist() {
  const { items } = useWardrobe()
  const [photo, setPhoto] = useState<Blob | null>(null)
  const [prompt, setPrompt] = useState('')
  const [result, setResult] = useState<AssistResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const preview = useMemo(() => (photo ? URL.createObjectURL(photo) : ''), [photo])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const ready = items.filter(i => Array.isArray(i.embedding) && i.embedding.length > 0)
  const byId = new Map(items.map(i => [i.id, i]))

  const canSend = !!photo && prompt.trim().length > 0          // both a photo and a question are needed

  async function ask() {
    if (!photo) { setError('Take or choose a photo first.'); return }
    if (!prompt.trim()) { setError('Type a question first, or tap one of the examples.'); return }
    setError('')
    setResult(null)
    setBusy(true)
    try {
      setResult(await assist(photo, prompt, ready.map(i => ({
        id: i.id, name: i.name, category: i.category, subtype: i.subtype ?? null,
        formality: i.formality, formality_levels: i.formality_levels?.length ? i.formality_levels : [i.formality],
        embedding: i.embedding,
      }))))
    } catch {
      setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    setBusy(false)
  }

  return (
    <div className='mx-auto max-w-5xl space-y-5 p-4'>
      <div style={{ animation: 'fade-up 0.35s cubic-bezier(0.22, 1, 0.36, 1) both' }}>
        <h1 className='text-2xl font-bold tracking-tight text-ink sm:text-3xl'>Ask the stylist</h1>
        <p className='mt-1 text-sm text-muted'>
          Take a photo of what you are wearing, or of a single piece like a watch or a pair of shoes, and ask what goes
          with it. The AI finds the top, bottom, one-piece, shoes and accessories in the photo, then picks matching
          pieces from your wardrobe.
        </p>
      </div>

      <Card className='space-y-4'>
        <SelfieCapture onPhoto={p => { setPhoto(p); setResult(null) }} />
        {preview && (
          <div className='card-media inline-block overflow-hidden rounded-2xl border border-white/80 bg-white/60 shadow-sm'>
            <img src={preview} alt='your photo' className='max-h-72 object-contain' />
          </div>
        )}

        <label htmlFor='stylist-question' className='block text-sm font-medium text-ink'>
          Your question
        </label>
        <textarea
          id='stylist-question'
          rows={2}
          required
          aria-required='true'
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder='Ask anything, e.g. what bottom fits this shirt?'
          className='w-full rounded-2xl border border-ink/10 bg-white/75 p-3 text-sm backdrop-blur-sm transition placeholder:text-muted/70 focus:border-brand/40 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand/15'
        />
        <div className='flex flex-wrap gap-2'>
          {QUICK.map(q => {
            const active = prompt === q
            return (
              <button
                key={q}
                type='button'
                onClick={() => setPrompt(q)}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all duration-200 hover:-translate-y-0.5 ${
                  active
                    ? 'nav-pill-active border-brand bg-brand text-white shadow-[0_6px_14px_-4px_rgba(31,46,39,0.45)]'
                    : 'border-ink/10 bg-white/70 text-ink/85 backdrop-blur-sm hover:bg-white hover:text-ink'
                }`}
              >
                {q}
              </button>
            )
          })}
        </div>
        <div className='flex flex-wrap items-center gap-3 pt-1'>
          <Button onClick={() => void ask()} disabled={busy || ready.length === 0 || !canSend}>
            {busy ? 'Looking...' : 'Send'}
          </Button>
          {!canSend && ready.length > 0 && (
            <p className='text-xs text-muted'>
              To send, {!photo && prompt.trim() ? 'add a photo.' : photo ? 'type a question.' : 'add a photo and type a question.'}
            </p>
          )}
        </div>
        {ready.length === 0 && (
          <p className='text-sm text-muted'>
            The stylist picks matching pieces from your Wardrobe. Add a few clothes there first.
          </p>
        )}
        <p className='text-xs text-muted'>
          Your photo is only used to read the clothes and is not saved. To write the answer, your question and a short
          text description of your outfit (not the photo) may be sent to an AI model.
        </p>
      </Card>

      {error && <p className='text-sm text-red-600'>{error}</p>}

      {busy && (
        <div className='glass-card space-y-4 p-5'>
          <div className='skeleton-shimmer h-5 w-40' />
          <div className='grid grid-cols-3 gap-3'>
            {[1, 2, 3].map(n => (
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
          {result.message && <Card>{result.message}</Card>}

          {result.detected.length > 0 && (
            <Card className='space-y-3'>
              <p className='font-semibold tracking-tight text-ink'>
                {result.mode === 'item' ? 'What I see in your photo' : 'What I see you wearing'}
              </p>
              <div className='flex flex-wrap gap-3'>
                {result.detected.map((d, i) => (
                  <div key={i} className='w-24 text-center text-xs'>
                    <div className='card-media overflow-hidden rounded-2xl border border-white/80 bg-white/90 p-1 shadow-sm'>
                      <img src={d.image} alt={nameOf(d.category, d.subtype)} className='h-22 w-full rounded-xl object-contain' />
                    </div>
                    <p className='mt-1.5 font-medium text-ink'>{nameOf(d.category, d.subtype)}</p>
                    <p className='text-muted'>{colorName(d.color)}</p>
                  </div>
                ))}
              </div>
              {result.formality && (
                <p className='text-xs text-muted'>
                  Looks like: <span className='font-medium text-ink'>{labelOf(FORMALITY, Math.round(result.formality))}</span>
                </p>
              )}
            </Card>
          )}

          {result.targets.map((t, idx) => (
            <Card key={t.target} className={`space-y-3 ${idx === 0 ? 'featured-glow' : ''}`}>
              <p className='font-semibold tracking-tight text-ink'>
                Suggested {nameOf(t.target, ACCESSORY_TYPES.some(a => a.value === t.target) ? t.target : null).toLowerCase()}
              </p>
              {t.picks.length === 0 && (
                <p className='text-sm text-muted'>
                  You have no {nameOf(t.target, ACCESSORY_TYPES.some(a => a.value === t.target) ? t.target : null).toLowerCase()} in your wardrobe yet.
                </p>
              )}
              <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
                {t.picks.map(p => {
                  const it = byId.get(p.item_id)
                  return it ? (
                    <div key={p.item_id} className='space-y-1.5 text-sm'>
                      {it.image_url && (
                        <div className='card-media bg-page/60'>
                          <img src={it.image_url} alt={it.name} className='aspect-[4/5] w-full object-cover' />
                        </div>
                      )}
                      <div className='flex items-center justify-between gap-2'>
                        <p className='truncate text-xs font-medium text-ink'>{it.name}</p>
                        <span className='shrink-0 rounded-full border border-ink/5 bg-white/70 px-2 py-0.5 text-[11px] font-medium text-muted'>
                          {Math.round(p.score * 100)}%
                        </span>
                      </div>
                    </div>
                  ) : null
                })}
              </div>
              {t.reason && <p className='text-sm leading-relaxed text-ink/90'>{t.reason}</p>}
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}