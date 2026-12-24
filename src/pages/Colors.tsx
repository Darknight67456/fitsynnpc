import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  colorCheck, colorMatch, colorSelfie, detectUndertone,
  type ColorCheckResult, type ColorMatchResult, type ColorPayload, type ColorSelfieResult, type Undertone, type UndertoneResult,
} from '../lib/ai'
import { useWardrobe } from '../modules/wardrobe/useWardrobe'
import { useBodyProfile } from '../modules/profile/useBodyProfile'
import { colorName } from '../modules/wardrobe/colorFamily'
import { ACCESSORY_TYPES, CATEGORIES, labelOf } from '../modules/wardrobe/options'
import SelfieCapture from '../modules/stylist/SelfieCapture'
import { Select } from '../components/Field'
import Button from '../components/Button'
import Card from '../components/Card'
import type { ClothingItem } from '../types'

const SCHEMES: Record<string, string> = {
  neutral: 'All neutrals', accent: 'One color + neutrals', monochromatic: 'Same color family', analogous: 'Neighbor colors',
  complementary: 'Opposite colors', 'split-complementary': 'Split complementary', triadic: 'Triadic',
  contrasting: 'Contrasting', multicolor: 'Many colors',
}

const payload = (i: ClothingItem): ColorPayload => ({
  id: i.id, color: i.color, category: i.category, subtype: i.subtype ?? null, embedding: i.embedding ?? null,
})

const groupName = (group: string, category: string) =>
  ACCESSORY_TYPES.some(a => a.value === group) ? labelOf(ACCESSORY_TYPES, group) : labelOf(CATEGORIES, category)

function scoreLabel(score: number) {
  if (score >= 80) return { text: 'Great match', cls: 'text-emerald-700' }
  if (score >= 60) return { text: 'Good match', cls: 'text-amber-700' }
  return { text: 'Risky match', cls: 'text-red-600' }
}

function Swatches({ colors }: { colors: string[] }) {
  return (
    <span className='inline-flex'>
      {colors.map((c, i) => (
        <span key={i} title={colorName(c)} className='-ml-1 h-5 w-5 rounded-full border border-white/90 shadow-sm first:ml-0' style={{ background: c }} />
      ))}
    </span>
  )
}

function ItemButton({ item, selected, onClick }: { item: ClothingItem; selected: boolean; onClick: () => void }) {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-pressed={selected}
      className={`group rounded-2xl border p-1.5 text-left text-xs backdrop-blur-sm transition-all duration-200 hover:-translate-y-0.5 ${
        selected
          ? 'border-brand bg-white/95 shadow-[0_8px_20px_-6px_rgba(31,46,39,0.28)] ring-2 ring-brand/40'
          : 'border-ink/10 bg-white/65 hover:bg-white/90'
      }`}
    >
      <div className='card-media overflow-hidden rounded-xl bg-page/60'>
        {item.image_url
          ? <img src={item.image_url} alt={item.name} className='aspect-square w-full object-cover' />
          : <div className='aspect-square w-full' style={{ background: item.color }} />}
      </div>
      <span className='mt-1.5 flex items-center gap-1.5 px-0.5'>
        <Swatches colors={[item.color]} />
        <span className='truncate font-medium text-ink'>{item.name}</span>
      </span>
    </button>
  )
}

export default function Colors() {
  const { items } = useWardrobe()
  const navigate = useNavigate()
  const { profile, setProfile, save, loading: profileLoading } = useBodyProfile()
  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items])

  // the undertone the user picked here, or the saved one from their profile
  const [chosenUndertone, setChosenUndertone] = useState<Undertone | null>(null)
  const undertone: Undertone = chosenUndertone ?? (profileLoading ? 'neutral' : profile.skin_undertone)

  const [tab, setTab] = useState<'match' | 'check' | 'selfie'>('match')
  const [anchorId, setAnchorId] = useState('')
  const [match, setMatch] = useState<ColorMatchResult | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [check, setCheck] = useState<ColorCheckResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef(0)                       // ignore answers that arrive after a newer request

  const [selfie, setSelfie] = useState<UndertoneResult | null>(null)
  const [reading, setReading] = useState(false)
  const [saveNote, setSaveNote] = useState('')

  async function runMatch(id: string, u: Undertone) {
    const anchor = byId.get(id)
    if (!anchor) return
    const mine = ++latest.current
    setBusy(true)
    setError('')
    try {
      const r = await colorMatch(payload(anchor), items.map(payload), u)
      if (mine === latest.current) setMatch(r)
    } catch {
      if (mine === latest.current) setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    if (mine === latest.current) setBusy(false)
  }

  function chooseAnchor(id: string) {
    setAnchorId(id)
    setMatch(null)
    void runMatch(id, undertone)
  }

  function changeUndertone(u: Undertone) {
    setChosenUndertone(u)
    setCheck(null)
    if (anchorId) void runMatch(anchorId, u)
  }

  function toggle(id: string) {
    setCheck(null)
    setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : p.length >= 5 ? p : [...p, id]))
  }

  async function runCheck() {
    setError('')
    setBusy(true)
    try {
      setCheck(await colorCheck(picked.map(id => payload(byId.get(id) as ClothingItem)), undertone))
    } catch {
      setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    setBusy(false)
  }

  // Judge my outfit: a selfie of the person wearing the clothes
  const [outfitPhoto, setOutfitPhoto] = useState<Blob | null>(null)
  const outfitUrl = useMemo(() => (outfitPhoto ? URL.createObjectURL(outfitPhoto) : ''), [outfitPhoto])
  useEffect(() => () => { if (outfitUrl) URL.revokeObjectURL(outfitUrl) }, [outfitUrl])
  const [useSelfieSkin, setUseSelfieSkin] = useState(true)
  const [judge, setJudge] = useState<ColorSelfieResult | null>(null)

  async function runJudge(photo: Blob, useSkin: boolean, u: Undertone) {
    const mine = ++latest.current
    setBusy(true)
    setError('')
    try {
      const r = await colorSelfie(photo, u, useSkin, items.map(payload))
      if (mine === latest.current) setJudge(r)
    } catch {
      if (mine === latest.current) setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    if (mine === latest.current) setBusy(false)
  }

  function onOutfitPhoto(p: Blob) {
    setOutfitPhoto(p)
    setJudge(null)
    void runJudge(p, useSelfieSkin, undertone)
  }

  function toggleSelfieSkin(on: boolean) {
    setUseSelfieSkin(on)
    if (outfitPhoto) void runJudge(outfitPhoto, on, undertone)
  }

  async function readSelfie(photo: Blob) {
    setReading(true)
    setError('')
    setSelfie(null)
    try {
      const r = await detectUndertone(photo)
      setSelfie(r)
      if (r.undertone) changeUndertone(r.undertone)     // a suggestion: the user can change it below
    } catch {
      setError("Gaya's style service is not responding right now. Try again in a moment.")
    }
    setReading(false)
  }

  async function saveUndertone() {
    const msg = await save({ ...profile, skin_undertone: undertone })
    if (!msg) setProfile({ ...profile, skin_undertone: undertone })
    setSaveNote(msg || 'Saved to your profile.')
  }

  return (
    <div className='mx-auto max-w-5xl space-y-5 p-4'>
      <div style={{ animation: 'fade-up 0.35s cubic-bezier(0.22, 1, 0.36, 1) both' }}>
        <h1 className='text-2xl font-bold tracking-tight text-ink sm:text-3xl'>Color match</h1>
        <p className='mt-1 text-sm text-muted'>
          Pick a piece and see which of your clothes go with it by color, or check how well the colors of an outfit work together.
        </p>
      </div>

      <Card className='space-y-4'>
        <div>
          <p className='font-semibold tracking-tight text-ink'>Your skin undertone</p>
          <p className='mt-1 text-sm text-muted'>
            Colors near your face can look different depending on your undertone. Take a selfie in daylight and the AI will
            guess it, or just choose it yourself.
          </p>
        </div>
        <SelfieCapture onPhoto={p => void readSelfie(p)} />
        {reading && (
          <div className='flex items-center gap-3 rounded-2xl border border-ink/5 bg-white/60 p-3'>
            <div className='skeleton-shimmer h-8 w-8 shrink-0 rounded-full' />
            <div className='skeleton-shimmer h-4 w-48' />
          </div>
        )}
        {selfie && (
          <div className='flex items-start gap-3 rounded-2xl border border-brand/15 bg-brand/5 p-3.5 text-sm backdrop-blur-sm'>
            {selfie.color && <span className='mt-0.5 h-8 w-8 shrink-0 rounded-full border border-white/90 shadow-sm' style={{ background: selfie.color }} />}
            <div>
              {selfie.undertone
                ? <p>The AI thinks your undertone is <b>{selfie.undertone}</b>{selfie.confidence ? ` (${Math.round(selfie.confidence * 100)}% sure)` : ''}. Change it below if that does not sound right.</p>
                : <p>{selfie.message}</p>}
              {selfie.undertone && <p className='mt-0.5 text-xs text-muted'>{selfie.message} Your photo is not saved.</p>}
            </div>
          </div>
        )}
        <div className='flex flex-wrap items-end gap-3'>
          <div className='w-52'>
            <Select label='Undertone used for scoring' value={undertone} onChange={e => changeUndertone(e.target.value as Undertone)}>
              <option value='neutral'>Neutral / not sure</option>
              <option value='warm'>Warm</option>
              <option value='cool'>Cool</option>
            </Select>
          </div>
          <Button variant='secondary' onClick={() => void saveUndertone()}>Save to my profile</Button>
        </div>
        {saveNote && <p className='text-sm text-emerald-700'>{saveNote}</p>}
        <p className='text-xs text-muted'>Saving also stores your body profile from the Try-on page, with its current values.</p>
      </Card>

      <div className='flex flex-wrap gap-2'>
        <Button variant={tab === 'match' ? 'primary' : 'secondary'} onClick={() => setTab('match')}>Find matches</Button>
        <Button variant={tab === 'check' ? 'primary' : 'secondary'} onClick={() => setTab('check')}>Check an outfit</Button>
        <Button variant={tab === 'selfie' ? 'primary' : 'secondary'} onClick={() => setTab('selfie')}>Judge my outfit (selfie)</Button>
      </div>

      {items.length === 0 && <Card className='py-8 text-center text-muted'>Add some clothes to your wardrobe first.</Card>}
      {error && <p className='text-sm text-red-600'>{error}</p>}

      {tab === 'match' && items.length > 0 && (
        <>
          <Card className='space-y-3'>
            <p className='font-semibold tracking-tight text-ink'>1. Choose a piece</p>
            <div className='stagger grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6'>
              {items.map(i => <ItemButton key={i.id} item={i} selected={i.id === anchorId} onClick={() => chooseAnchor(i.id)} />)}
            </div>
          </Card>

          {busy && (
            <div className='glass-card space-y-3 p-5'>
              <div className='skeleton-shimmer h-5 w-32' />
              <div className='grid gap-3 sm:grid-cols-3'>
                {[1, 2, 3].map(n => (
                  <div key={n} className='space-y-2'>
                    <div className='skeleton-shimmer aspect-[4/5] w-full' />
                    <div className='skeleton-shimmer h-3.5 w-2/3' />
                  </div>
                ))}
              </div>
            </div>
          )}
          {match && match.groups.length === 0 && !busy && (
            <Card>No other pieces to match with yet. Add a different kind of item, like a bottom or shoes.</Card>
          )}
          {match && match.groups.length > 0 && (
            <div className='stagger space-y-4'>
              {match.groups.map((g, gIdx) => (
                <Card key={g.group} className={`space-y-3 ${gIdx === 0 ? 'featured-glow' : ''}`}>
                  <p className='font-semibold tracking-tight text-ink'>Best {groupName(g.group, g.category).toLowerCase()}</p>
                  <div className='grid gap-4 sm:grid-cols-3'>
                    {g.picks.map(p => {
                      const it = byId.get(p.item_id)
                      const anchor = byId.get(anchorId)
                      if (!it || !anchor) return null
                      const lab = scoreLabel(p.score)
                      return (
                        <div key={p.item_id} className='space-y-1.5 text-sm'>
                          {it.image_url && (
                            <div className='card-media bg-page/60'>
                              <img src={it.image_url} alt={it.name} className='aspect-[4/5] w-full object-cover' />
                            </div>
                          )}
                          <p className='font-medium text-ink'>{it.name}</p>
                          <p className='flex items-center gap-2'>
                            <Swatches colors={[anchor.color, it.color]} />
                            <span className='text-xs text-muted'>{SCHEMES[p.scheme] ?? p.scheme}</span>
                          </p>
                          <p className={`text-xs font-semibold ${lab.cls}`}>{p.score}/100 · {lab.text}</p>
                          {p.style_score !== null && (
                            <p className='text-xs text-muted'>Color {p.color_score} · Style (learned from outfits) {p.style_score}</p>
                          )}
                          <p className='text-xs leading-relaxed text-ink/85'>{p.reason}</p>
                          <button
                            type='button'
                            onClick={() => navigate(`/visualizer?items=${encodeURIComponent(`${anchor.id},${it.id}`)}`)}
                            className='mt-1 inline-block text-xs font-medium text-brand hover:underline'
                          >
                            Preview pair in the fitting room →
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'check' && items.length > 0 && (
        <>
          <Card className='space-y-3'>
            <p className='font-semibold tracking-tight text-ink'>Choose 2 to 5 pieces ({picked.length} chosen)</p>
            <div className='stagger grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6'>
              {items.map(i => <ItemButton key={i.id} item={i} selected={picked.includes(i.id)} onClick={() => toggle(i.id)} />)}
            </div>
            <div className='flex flex-wrap items-center gap-2.5 pt-1'>
              <Button onClick={() => void runCheck()} disabled={busy || picked.length < 2}>
                {busy ? 'Checking...' : 'Check the colors'}
              </Button>
              {picked.length >= 1 && (
                <Button
                  variant='secondary'
                  onClick={() => navigate(`/visualizer?items=${encodeURIComponent(picked.join(','))}`)}
                >
                  Preview in the fitting room
                </Button>
              )}
            </div>
          </Card>
          {check && (
            <Card className='featured-glow space-y-2.5'>
              <p className='flex flex-wrap items-center gap-3'>
                <Swatches colors={picked.map(id => byId.get(id)?.color ?? '#ccc')} />
                <span className={`text-2xl font-bold tracking-tight ${scoreLabel(check.score).cls}`}>{check.score}/100</span>
                <span className='rounded-full border border-ink/5 bg-white/70 px-2.5 py-0.5 text-xs font-medium text-muted'>
                  {SCHEMES[check.scheme] ?? check.scheme}
                </span>
              </p>
              <p className='text-sm leading-relaxed text-ink/90'>{check.reason}</p>
              {check.weakest?.item_id && byId.get(check.weakest.item_id) && (
                <p className='text-sm text-ink/85'>
                  <b>{byId.get(check.weakest.item_id)?.name}</b> is the weakest color match. Without it the score would
                  rise by about {check.weakest.gain_if_removed} points.
                </p>
              )}
            </Card>
          )}
        </>
      )}

      {tab === 'selfie' && (
        <>
          <Card className='space-y-4'>
            <div>
              <p className='font-semibold tracking-tight text-ink'>Take a selfie in your outfit</p>
              <p className='mt-1 text-sm text-muted'>
                The AI finds each piece you are wearing, reads your skin tone from your face, and tells you how well the colors
                work together and on you. Stand back so your outfit shows, in daylight if you can.
              </p>
            </div>
            <SelfieCapture onPhoto={onOutfitPhoto} />
            <label className='flex items-center gap-2 text-sm text-ink/90'>
              <input type='checkbox' checked={useSelfieSkin} onChange={e => toggleSelfieSkin(e.target.checked)} />
              Use the skin tone from this selfie (otherwise I use the undertone set above)
            </label>
            {outfitUrl && (
              <div className='card-media inline-block overflow-hidden rounded-2xl border border-white/80 bg-white/60 shadow-sm'>
                <img src={outfitUrl} alt='your outfit' className='max-h-72 object-contain' />
              </div>
            )}
            {busy && (
              <div className='flex items-center gap-3 rounded-2xl border border-ink/5 bg-white/60 p-3'>
                <div className='skeleton-shimmer h-10 w-10 shrink-0 rounded-xl' />
                <div className='skeleton-shimmer h-4 w-48' />
              </div>
            )}
            <p className='text-xs text-muted'>Your photo is sent to the AI service to read the clothes and is not saved.</p>
          </Card>

          {judge && judge.pieces.length === 0 && <Card>{judge.message}</Card>}
          {judge && judge.pieces.length > 0 && judge.score !== undefined && (
            <Card className='featured-glow space-y-4'>
              <div className='flex flex-wrap gap-3'>
                {judge.pieces.map((p, i) => (
                  <div
                    key={i}
                    className={`w-24 rounded-2xl p-1 text-center text-xs ${
                      judge.weakest?.index === i ? 'ring-2 ring-red-400/80' : ''
                    }`}
                  >
                    <div className='card-media overflow-hidden rounded-xl border border-white/80 bg-white/90 p-1 shadow-sm'>
                      <img src={p.image} alt={groupName(p.subtype ?? p.category, p.category)} className='h-20 w-full rounded-lg object-contain' />
                    </div>
                    <p className='mt-1.5 font-medium text-ink'>{groupName(p.subtype ?? p.category, p.category)}</p>
                    <p className='flex items-center justify-center gap-1'>
                      <Swatches colors={[p.color]} />
                      <span className='text-muted'>{colorName(p.color)}</span>
                    </p>
                    {p.fit && (
                      <p className={p.fit === 'suits' ? 'text-emerald-700' : p.fit === 'less flattering' ? 'text-red-600' : 'text-muted'}>
                        {p.fit === 'neutral' ? 'neutral on you' : `${p.fit} on you`}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <p className='flex flex-wrap items-center gap-3'>
                <span className={`text-2xl font-bold tracking-tight ${scoreLabel(judge.score).cls}`}>{judge.score}/100</span>
                <span className='rounded-full border border-ink/5 bg-white/70 px-2.5 py-0.5 text-xs font-medium text-muted'>
                  {SCHEMES[judge.scheme ?? ''] ?? judge.scheme}
                </span>
              </p>
              <p className='text-sm leading-relaxed text-ink/90'>{judge.reason}</p>
              {judge.undertone?.used && (
                <p className='flex items-center gap-2 text-xs text-muted'>
                  {judge.undertone.source === 'selfie' && judge.undertone.estimate && (
                    <span className='h-4 w-4 rounded-full border border-white/90 shadow-sm' style={{ background: judge.undertone.estimate.color }} />
                  )}
                  Undertone used: <b>{judge.undertone.used}</b> ({judge.undertone.source === 'selfie' ? 'read from your selfie' : 'set above'}).
                  Lighting changes this, so correct it above if it is wrong.
                </p>
              )}
              {judge.weakest && judge.pieces[judge.weakest.index] && (
                <p className='text-sm text-ink/85'>
                  The <b>{groupName(judge.pieces[judge.weakest.index].subtype ?? judge.pieces[judge.weakest.index].category, judge.pieces[judge.weakest.index].category).toLowerCase()}</b> (outlined in red)
                  is the weakest color match. Without it the score would rise by about {judge.weakest.gain_if_removed} points.
                </p>
              )}
              {judge.swaps && judge.swaps.length > 0 && (
                <div className='space-y-2 pt-1'>
                  <p className='text-sm font-semibold tracking-tight text-ink'>From your wardrobe, these would look better instead:</p>
                  <div className='flex flex-wrap gap-3'>
                    {judge.swaps.map(sw => {
                      const it = byId.get(sw.item_id)
                      return it ? (
                        <div key={sw.item_id} className='w-24 text-center text-xs'>
                          {it.image_url && (
                            <div className='card-media overflow-hidden rounded-xl border border-white/80 bg-page/60 shadow-sm'>
                              <img src={it.image_url} alt={it.name} className='h-24 w-full object-cover' />
                            </div>
                          )}
                          <p className='mt-1 truncate font-medium text-ink'>{it.name}</p>
                          <p className='text-muted'>would score {sw.score}</p>
                        </div>
                      ) : null
                    })}
                  </div>
                </div>
              )}
            </Card>
          )}
        </>
      )}

      <p className='text-xs text-muted'>
        The color rules come from color theory (the color wheel). The score is a guide, not a verdict, and the undertone
        guess depends on your photo's lighting.
      </p>
    </div>
  )
}