import { useMemo, useState, type ChangeEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { suggestTags } from '../../lib/ai'
import { checkPurchase, type InsightItemRow, type ShoppingResult, type WearRow } from '../../lib/insightsApi'
import { ACCESSORY_TYPES, CATEGORIES, FORMALITY, ALL_PATTERNS, labelOf } from '../wardrobe/options'
import { Input, Select } from '../../components/Field'
import Button from '../../components/Button'
import Card from '../../components/Card'
import Thumb from './Thumb'
import { useCandidates } from './useInsightsData'

const VERDICT_STYLE: Record<string, string> = {
  buy: 'bg-green-100 text-green-800', maybe: 'bg-amber-100 text-amber-800', skip: 'bg-red-100 text-red-700', unknown: 'bg-ink/10 text-ink',
}
const REASON_ICON: Record<string, string> = { good: '✓', ok: '•', bad: '✗', info: 'i' }
const REASON_COLOR: Record<string, string> = { good: 'text-green-700', ok: 'text-muted', bad: 'text-red-600', info: 'text-brand' }

interface Draft {
  name: string; category: string; subtype: string; color: string; pattern: string
  formality: string; season: string; price: string; brand: string
}
const EMPTY: Draft = { name: '', category: 'top', subtype: '', color: '#808080', pattern: 'plain', formality: '3', season: 'all', price: '', brand: '' }

export default function ShoppingCheck({ owned, wears, onChanged }: { owned: InsightItemRow[]; wears: WearRow[]; onChanged: () => void }) {
  const { user } = useAuth()
  const { candidates, reload } = useCandidates()
  const [file, setFile] = useState<File | null>(null)
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file])
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [embedding, setEmbedding] = useState<number[] | null>(null)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ShoppingResult | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const byId = useMemo(() => new Map(owned.map(i => [i.id, i])), [owned])
  const set = (patch: Partial<Draft>) => { setDraft(d => ({ ...d, ...patch })); setResult(null) }

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null
    setFile(f); setResult(null); setMessage(''); setError(''); setEmbedding(null)
    if (!f) return
    setReading(true)
    try {
      // The AI reads the photo and SUGGESTS the tags. You can change every one before checking or saving.
      const s = await suggestTags(f)
      const x = s.fields as Record<string, unknown>
      const lv = Array.isArray(x.formality_levels) ? (x.formality_levels as number[]) : []
      setDraft(d => ({
        ...d,
        category: typeof x.category === 'string' ? x.category : d.category,
        subtype: typeof x.subtype === 'string' ? x.subtype : '',
        color: typeof x.color === 'string' ? x.color : d.color,
        pattern: typeof x.pattern === 'string' ? x.pattern : d.pattern,
        season: typeof x.season === 'string' ? x.season : d.season,
        formality: String(lv[0] ?? 3),
      }))
      setEmbedding(s.embedding)
    } catch {
      setError('The AI could not read the photo. Fill in the details yourself, then check.')
    }
    setReading(false)
  }

  const candidate = (): Partial<InsightItemRow> => ({
    name: draft.name || null, category: draft.category, subtype: draft.category === 'accessory' ? (draft.subtype || null) : null,
    color: draft.color, pattern: draft.pattern, season: draft.season,
    formality: Number(draft.formality), formality_levels: [Number(draft.formality)],
    price: draft.price ? Number(draft.price) : null, embedding,
  })

  async function check() {
    setBusy(true); setError(''); setMessage('')
    try { setResult(await checkPurchase(candidate(), owned, wears)) }
    catch { setError('Could not reach the AI service. Check that it is running and try again.') }
    setBusy(false)
  }

  async function saveForLater() {
    if (!user || !file) { setError('Choose a photo first.'); return }
    setBusy(true); setError('')
    const ext = file.name.split('.').pop() ?? 'jpg'
    const path = `${user.id}/${crypto.randomUUID()}.${ext}`
    const up = await supabase.storage.from('wardrobe-images').upload(path, file, { contentType: file.type })
    if (up.error) { setError(up.error.message); setBusy(false); return }
    const { data } = supabase.storage.from('wardrobe-images').getPublicUrl(path)
    const c = candidate()
    const ins = await supabase.from('clothing_items').insert({
      name: draft.name || `${labelOf(CATEGORIES, draft.category)} (thinking of buying)`,
      category: c.category, subtype: c.subtype, color: c.color, pattern: c.pattern, season: c.season,
      formality: c.formality, formality_levels: c.formality_levels, price: c.price, brand: draft.brand || null,
      embedding, image_url: data.publicUrl, status: 'considering',
    })
    setBusy(false)
    if (ins.error) { setError(ins.error.message); return }
    setMessage('Saved to your thinking-of-buying list. It will not show up in your wardrobe or outfits.')
    setFile(null); setDraft(EMPTY); setEmbedding(null); setResult(null)
    reload()
  }

  async function bought(c: InsightItemRow) {
    await supabase.from('clothing_items').update({ status: 'owned' }).eq('id', c.id)
    reload(); onChanged()
  }
  async function dropIt(c: InsightItemRow) {
    if (!confirm('Remove this from your list?')) return
    const path = c.image_url?.split('/wardrobe-images/')[1]
    if (path) await supabase.storage.from('wardrobe-images').remove([path])
    await supabase.from('clothing_items').delete().eq('id', c.id)
    reload()
  }
  async function recheck(c: InsightItemRow) {
    setBusy(true); setError(''); setMessage('')
    try { setResult(await checkPurchase(c, owned, wears)); window.scrollTo({ top: 0, behavior: 'smooth' }) }
    catch { setError('Could not reach the AI service.') }
    setBusy(false)
  }

  const patternOptions = ALL_PATTERNS.some(p => p.value === draft.pattern) ? ALL_PATTERNS : [...ALL_PATTERNS, { value: draft.pattern, label: draft.pattern, hint: '' }]

  return (
    <div className='space-y-4'>
      <Card className='space-y-3'>
        <div>
          <h2 className='font-semibold'>Thinking of buying something?</h2>
          <p className='text-sm text-muted'>Take or choose a photo of the piece (a shop photo works). The AI suggests the details and checks it against your wardrobe. Nothing is saved unless you press Save.</p>
        </div>
        <input type='file' accept='image/*' onChange={e => void pick(e)} className='text-sm' />
        {reading && <p className='text-sm text-muted'>Reading the photo…</p>}
        {preview && (
          <div className='flex flex-wrap items-start gap-4'>
            <img src={preview} alt='piece you are checking' className='h-40 rounded-lg border border-ink/10 object-contain' />
            <div className='grid min-w-64 flex-1 gap-2 sm:grid-cols-2'>
              <Select label='What is it?' value={draft.category} onChange={e => set({ category: e.target.value, subtype: '' })}>
                {CATEGORIES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
              {draft.category === 'accessory' && (
                <Select label='Accessory type' value={draft.subtype} onChange={e => set({ subtype: e.target.value })}>
                  <option value=''>Not sure</option>
                  {ACCESSORY_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              )}
              <label className='block text-sm'>
                <span className='mb-1 block font-medium'>Color</span>
                <input type='color' value={draft.color} onChange={e => set({ color: e.target.value })} className='h-9 w-full rounded-lg border border-ink/20' />
              </label>
              <Select label='Pattern' value={draft.pattern} onChange={e => set({ pattern: e.target.value })}>
                {patternOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
              <Select label='How dressed-up?' value={draft.formality} onChange={e => set({ formality: e.target.value })}>
                {FORMALITY.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
              <Input label='Price (optional)' type='number' min='0' step='0.01' value={draft.price} onChange={e => set({ price: e.target.value })} />
              <Input label='Name (optional)' value={draft.name} onChange={e => set({ name: e.target.value })} />
              <Input label='Brand (optional)' value={draft.brand} onChange={e => set({ brand: e.target.value })} />
            </div>
          </div>
        )}
        {preview && (
          <div className='flex flex-wrap gap-2'>
            <Button onClick={() => void check()} disabled={busy || reading}>{busy ? 'Checking…' : 'Check against my wardrobe'}</Button>
            <Button variant='secondary' onClick={() => void saveForLater()} disabled={busy || reading}>Save to thinking-of-buying list</Button>
          </div>
        )}
        {error && <p className='text-sm text-red-600'>{error}</p>}
        {message && <p className='text-sm text-green-700'>{message}</p>}
        {owned.length < 4 && <p className='text-sm text-amber-700'>You only have {owned.length} pieces in your wardrobe, so the check is rough. Add more for better answers.</p>}
      </Card>

      {result && <Result r={result} byId={byId} />}

      <Card className='space-y-3'>
        <h2 className='font-semibold'>Your thinking-of-buying list ({candidates.length})</h2>
        {candidates.length === 0 && <p className='text-sm text-muted'>Nothing saved yet.</p>}
        <div className='grid gap-3 sm:grid-cols-2'>
          {candidates.map(c => (
            <div key={c.id} className='flex items-center gap-3 rounded-lg border border-ink/10 p-2'>
              <Thumb item={c} size='h-20 w-20' />
              <div className='min-w-0 flex-1 text-sm'>
                <div className='truncate font-medium'>{c.name}</div>
                <div className='text-xs text-muted'>{c.brand ? `${c.brand} · ` : ''}{c.price ? `${c.price}` : 'no price'}</div>
                <div className='mt-1 flex flex-wrap gap-1'>
                  <Button variant='secondary' className='!px-2 !py-1 text-xs' onClick={() => void recheck(c)}>Check</Button>
                  <Button variant='secondary' className='!px-2 !py-1 text-xs' onClick={() => void bought(c)}>I bought it</Button>
                  <Button variant='ghost' className='!px-2 !py-1 text-xs' onClick={() => void dropIt(c)}>Remove</Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}

function Result({ r, byId }: { r: ShoppingResult; byId: Map<string, InsightItemRow> }) {
  return (
    <Card className='space-y-3'>
      <div className='flex flex-wrap items-center gap-3'>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${VERDICT_STYLE[r.verdict]}`}>{r.score}/100</span>
        <h2 className='text-lg font-semibold'>{r.headline}</h2>
      </div>
      <ul className='space-y-1 text-sm'>
        {r.reasons.map((x, i) => (
          <li key={i} className='flex gap-2'><span className={`w-4 shrink-0 font-bold ${REASON_COLOR[x.type]}`}>{REASON_ICON[x.type]}</span><span>{x.text}</span></li>
        ))}
      </ul>
      {r.matches.length > 0 && (
        <div>
          <h3 className='mb-1 text-sm font-medium'>It goes with</h3>
          <div className='flex flex-wrap gap-2'>{r.matches.map(id => <Thumb key={id} item={byId.get(id)} />)}</div>
        </div>
      )}
      {r.duplicates.length > 0 && (
        <div>
          <h3 className='mb-1 text-sm font-medium'>You already own something like it</h3>
          <div className='flex flex-wrap gap-2'>
            {r.duplicates.map(d => (
              <Thumb key={d.item_id} item={byId.get(d.item_id)}
                caption={`${d.level}${d.total_wears ? `, worn ${d.total_wears}x` : ', never worn'}`} />
            ))}
          </div>
        </div>
      )}
      <p className='text-xs text-muted'>{r.method}</p>
    </Card>
  )
}
