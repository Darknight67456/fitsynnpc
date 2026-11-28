import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useBodyProfile } from '../modules/profile/useBodyProfile'
import BodyMeasurementsEditor from '../modules/profile/BodyMeasurementsEditor'
import PersonPhotoInput from '../modules/fittingRoom/PersonPhotoInput'
import { setMannequinGender as setClothesFor } from '../modules/fittingRoom/mannequinGenderStore'
import { PREVIEW_FRAME_HEIGHT } from '../modules/fittingRoom/previewFrame'
import AiTryOnPanel from '../modules/tryon/AiTryOnPanel'
import GarmentPicker, { type GarmentSource, type GarmentSourceId } from '../modules/fittingRoom/GarmentPicker'
import { useFittingRoomItems } from '../modules/fittingRoom/useFittingRoomItems'
import { useSavedLooks } from '../modules/fittingRoom/useSavedLooks'
import { setRightsConfirmed } from '../modules/catalog/catalogReview'
import { DEMO_ITEM_PREFIX } from '../modules/catalog/demoGarment'
import SidePanel from '../components/SidePanel'
import Card from '../components/Card'
import Button from '../components/Button'
import type { Category, ClothingItem } from '../types'
import type { CameraCaptureFn } from '../modules/liveTryOn/LiveTryOnStage'

// Camera + MediaPipe code is only downloaded when someone opens Live Try-On.
const LiveTryOnStage = lazy(() => import('../modules/liveTryOn/LiveTryOnStage'))

type RoomMode = 'photo' | 'live'

// Order garments are layered and listed in the outfit name.
const WEARABLE: Category[] = ['dress', 'top', 'bottom', 'outerwear', 'shoes', 'accessory']
// The current outfit survives a visit to another page for this browser tab.
const OUTFIT_KEY = 'fitsync.fittingRoom.outfit'

type Outfit = Partial<Record<Category, ClothingItem>>

/** Puts an item into an outfit; a dress replaces top + bottom and the other way round. */
function wearInto(outfit: Outfit, item: ClothingItem) {
  outfit[item.category] = item
  if (item.category === 'dress') {
    delete outfit.top
    delete outfit.bottom
  } else if (item.category === 'top' || item.category === 'bottom') {
    delete outfit.dress
  }
}

function outfitFromIds(ids: string[], byId: Map<string, ClothingItem>): { outfit: Outfit; found: number } {
  const outfit: Outfit = {}
  let found = 0
  for (const id of ids) {
    const item = byId.get(id)
    if (!item) continue
    wearInto(outfit, item)
    found++
  }
  return { outfit, found }
}

function readStoredOutfit(): string[] {
  try {
    const raw = sessionStorage.getItem(OUTFIT_KEY)
    const ids: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(ids) ? ids.filter((i): i is string => typeof i === 'string') : []
  } catch {
    return []
  }
}

export default function Visualizer() {
  const [searchParams] = useSearchParams()
  const demoGarmentParam = searchParams.get('demoGarment')
  const itemsParam = searchParams.get('items')
  // The outfit this visit opens with: from the URL (Catalog "Try on", Outfits "Open"), else the last one.
  const requestedIds = useMemo(
    () =>
      demoGarmentParam
        ? [`${DEMO_ITEM_PREFIX}${demoGarmentParam}`]
        : itemsParam
          ? itemsParam.split(',').map(s => s.trim()).filter(Boolean)
          : readStoredOutfit(),
    [demoGarmentParam, itemsParam]
  )
  const { wardrobe, demoCatalog, catalog, mannequinGender, originOf, byId, thumbOf, ready } =
    useFittingRoomItems(requestedIds)
  const { profile, setProfile, save } = useBodyProfile()
  const { saveLook } = useSavedLooks()

  const [wearing, setWearing] = useState<Outfit>({})
  const [message, setMessage] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerSource, setPickerSource] = useState<GarmentSourceId | null>(null)
  const [measureOpen, setMeasureOpen] = useState(false)
  const [mode, setMode] = useState<RoomMode>(() => (searchParams.get('mode') === 'live' ? 'live' : 'photo'))
  const [cameraLive, setCameraLive] = useState(false)
  // Clean frame of the photo captured in Live Try-On (memory only) and the user's "Generate" clicks.
  const [cameraShot, setCameraShot] = useState<string | null>(null)
  const [fitRequest, setFitRequest] = useState(0)
  const appliedRef = useRef('')
  // The user's own photo for My Photo mode: memory only, never stored.
  const [personPhoto, setPersonPhoto] = useState<string | null>(null)
  const captureCameraRef = useRef<CameraCaptureFn | null>(null)

  useEffect(() => {
    if (!ready) return
    const request = demoGarmentParam ? `demo:${demoGarmentParam}` : itemsParam ? `items:${itemsParam}` : 'stored'
    if (appliedRef.current === request) return
    appliedRef.current = request
    const ids = requestedIds
    const { outfit, found } = outfitFromIds(ids, byId)
    const missing = request !== 'stored' ? ids.length - found : 0
    // Applying the requested outfit once the garments are known is the intended side effect.
    setWearing(outfit)
    setMessage(
      missing === 0
        ? ''
        : found === 0
          ? 'Those clothes are no longer available.'
          : `${missing} item${missing > 1 ? 's are' : ' is'} no longer available and was left out.`
    )
  }, [ready, demoGarmentParam, itemsParam, requestedIds, byId])

  // Look each garment up again so it picks up details that arrive later, such as the color
  // read from a catalog photo after the garment was put on (otherwise it stays placeholder grey).
  const worn = useMemo(
    () =>
      WEARABLE.map(cat => wearing[cat])
        .filter((i): i is ClothingItem => Boolean(i))
        .map(i => byId.get(i.id) ?? i),
    [wearing, byId]
  )
  const wornIds = useMemo(() => new Set(worn.map(i => i.id)), [worn])
  const primary = worn[0] ?? null
  const outfitName = worn.length === 0 ? 'No outfit selected' : worn.map(i => i.name).join(' + ')

  useEffect(() => {
    if (!ready) return
    try {
      sessionStorage.setItem(OUTFIT_KEY, JSON.stringify(worn.map(i => i.id)))
    } catch {
      // Storage blocked: the outfit just will not survive leaving the page.
    }
  }, [ready, worn])

  function toggle(item: ClothingItem) {
    setMessage('')
    setWearing(prev => {
      const next = { ...prev }
      if (prev[item.category]?.id === item.id) delete next[item.category]
      else wearInto(next, item)
      return next
    })
  }

  function openPicker() {
    // Catalog first when the wardrobe is empty, otherwise the user's own clothes.
    setPickerSource(prev => prev ?? (wardrobe.items.length === 0 ? 'catalog' : 'wardrobe'))
    setPickerOpen(true)
  }

  async function onSaveLook() {
    if (worn.length === 0) return
    const { message: msg } = await saveLook(
      worn.map(i => i.id),
      worn.every(i => originOf(i) === 'wardrobe')
    )
    setMessage(msg)
  }

  const handleRegisterCameraCapture = useCallback((captureFn: CameraCaptureFn | null) => {
    captureCameraRef.current = captureFn
  }, [])
  const captureCameraFrame = useCallback(async () => {
    if (!captureCameraRef.current) throw new Error('Start the live camera first, then capture again.')
    return captureCameraRef.current()
  }, [])
  const requestRealisticFit = useCallback((cleanFrame: string) => {
    setCameraShot(cleanFrame)
    setFitRequest(n => n + 1)
  }, [])

  const confirmGarmentRights = useCallback(
    (catalogId: string) => {
      const item = demoCatalog.items.find(i => i.id === catalogId)
      if (item) setRightsConfirmed(item, true)
    },
    [demoCatalog.items]
  )

  const closePicker = useCallback(() => setPickerOpen(false), [])
  const closeMeasure = useCallback(() => setMeasureOpen(false), [])
  const primaryThumb = primary ? thumbOf(primary) : null

  // The catalog tab only shows while it is loading or has clothes; otherwise My Wardrobe is the list.
  const hasCatalog = demoCatalog.state === 'loading' || demoCatalog.items.length > 0
  const allSources: GarmentSource[] = [
    {
      id: 'catalog',
      label: 'Catalog',
      items: catalog.forMannequin,
      loading: demoCatalog.state === 'loading',
      note: (
        <>
          Unisex and {mannequinGender === 'female' ? "women's" : "men's"} clothes
          {catalog.hiddenForGender > 0 && ` (${catalog.hiddenForGender} others hidden)`}. Tap to wear, tap again to take off. The full
          collection is in the{' '}
          <Link to='/catalog' className='font-medium text-brand underline'>
            Catalog
          </Link>
          .
        </>
      ),
      empty: 'The catalog is not available on this build.',
    },
    {
      id: 'wardrobe',
      label: 'My Wardrobe',
      items: wardrobe.items,
      loading: wardrobe.loading,
      empty: (
        <>
          Your wardrobe is empty.{' '}
          <Link to='/' className='font-medium text-brand underline'>
            Add your clothes
          </Link>{' '}
          or pick from the Catalog.
        </>
      ),
    },
  ]
  const pickerSources = hasCatalog ? allSources : allSources.filter(s => s.id !== 'catalog')
  const picker = (
    <GarmentPicker
      activeSource={pickerSource ?? 'catalog'}
      onSourceChange={setPickerSource}
      wornIds={wornIds}
      onToggle={toggle}
      thumbs={catalog.thumbs}
      sources={pickerSources}
    />
  )

  return (
    <div className='space-y-4'>
      <h1 className='text-2xl font-bold'>Fitting room</h1>

      {/* Selected outfit and its actions */}
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex min-w-0 items-center gap-3'>
          {primary &&
            (primaryThumb ? (
              <img src={primaryThumb} alt='' className='h-14 w-11 shrink-0 rounded-lg border border-ink/10 object-cover' />
            ) : (
              <span className='h-14 w-11 shrink-0 rounded-lg border border-ink/10' style={{ backgroundColor: primary.color }} />
            ))}
          <div className='min-w-0'>
            <p className='text-xs font-medium uppercase tracking-wide text-muted'>Selected outfit</p>
            <p className='line-clamp-2 font-semibold' data-testid='outfit-name'>
              {outfitName}
            </p>
          </div>
        </div>
        <div className='flex flex-wrap gap-2'>
          {mode === 'live' && (
            <Button variant='secondary' onClick={openPicker}>
              Change outfit
            </Button>
          )}
          <Button onClick={() => void onSaveLook()} disabled={worn.length === 0}>
            Save look
          </Button>
        </div>
      </div>
      {message && (
        <p className='text-sm text-muted' role='status'>
          {message}{' '}
          {message.includes('Saved looks') && (
            <Link to='/outfits#saved-looks' className='font-medium text-brand underline'>
              Open Saved looks
            </Link>
          )}
        </p>
      )}

      {/* Try-on mode: live camera overlay, or the user's own photo + AI try-on */}
      <div className='grid grid-cols-2 gap-2 sm:gap-3' role='tablist' aria-label='Try-on mode'>
        {(
          [
            { id: 'live', title: 'Live Try-On', detail: 'Camera + MediaPipe', icon: 'camera' },
            { id: 'photo', title: 'My Photo', detail: 'Upload a photo + AI try-on', icon: 'sparkle' },
          ] as const
        ).map(m => {
          const on = mode === m.id
          return (
            <button
              key={m.id}
              type='button'
              role='tab'
              aria-selected={on}
              data-testid={`mode-${m.id}`}
              onClick={() => {
                setMode(m.id)
                // The photo preview lives in Live Try-On; leaving it discards the captured photo.
                if (m.id !== 'live') setCameraShot(null)
              }}
              className={`flex flex-col items-center gap-1 rounded-xl border px-3 py-3 text-center transition sm:py-4 ${
                on ? 'border-brand bg-brand/5 text-ink shadow-sm' : 'border-ink/10 bg-surface text-ink hover:bg-ink/5'
              }`}
            >
              <svg viewBox='0 0 24 24' className={`h-5 w-5 ${on ? 'text-brand' : 'text-muted'}`} fill='none' stroke='currentColor' strokeWidth='1.7' aria-hidden='true'>
                {m.icon === 'camera' ? (
                  <>
                    <path d='M15 10.5 20 7v10l-5-3.5' strokeLinejoin='round' />
                    <rect x='3' y='6' width='12' height='12' rx='2' />
                  </>
                ) : (
                  <path d='M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3zM18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z' strokeLinejoin='round' />
                )}
              </svg>
              <span className='text-sm font-semibold sm:text-base'>{m.title}</span>
              <span className='text-xs text-muted'>{m.detail}</span>
            </button>
          )
        })}
      </div>

      {mode === 'live' ? (
        <div className='grid items-start gap-4 md:grid-cols-2'>
          <Card>
            <Suspense fallback={<p className='p-6 text-center text-sm text-muted'>Loading Live Try-On…</p>}>
              <LiveTryOnStage
                garments={worn}
                onRegisterCapture={handleRegisterCameraCapture}
                onLiveChange={setCameraLive}
                onShotChange={setCameraShot}
                onRequestRealisticFit={requestRealisticFit}
              />
            </Suspense>
          </Card>
          <Card>
            <AiTryOnPanel
              variant='camera'
              captureReady={cameraLive || cameraShot !== null}
              capturedPersonImage={cameraShot}
              generateRequest={fitRequest}
              garments={worn}
              outfitName={outfitName}
              originOf={originOf}
              demoMeta={catalog.meta}
              onConfirmRights={confirmGarmentRights}
              onCapturePerson={captureCameraFrame}
              frameClassName={PREVIEW_FRAME_HEIGHT}
            />
          </Card>
        </div>
      ) : (
        <div className='grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]'>
          {/* 1. Clothes list */}
          <Card className='space-y-2 md:col-span-2 xl:col-span-1' aria-labelledby='clothes-heading'>
            <div className='flex items-center justify-between gap-2'>
              <h2 id='clothes-heading' className='font-semibold'>
                Choose clothes
              </h2>
              {hasCatalog && (
              <div className='flex rounded-lg border border-ink/15 p-0.5' role='group' aria-label='Show clothes for'>
                {(
                  [
                    ['female', 'Women'],
                    ['male', 'Men'],
                  ] as const
                ).map(([g, label]) => (
                  <button
                    key={g}
                    type='button'
                    aria-pressed={mannequinGender === g}
                    onClick={() => setClothesFor(g)}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                      mannequinGender === g ? 'bg-brand text-white' : 'text-ink hover:bg-ink/5'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              )}
            </div>
            <div className='max-h-[60vh] overflow-y-auto pr-1 xl:max-h-[600px]'>{picker}</div>
          </Card>

          {/* 2. The user's own full-body photo (replaces the mannequin) */}
          <Card className='space-y-3' aria-labelledby='person-heading'>
            <h2 id='person-heading' className='font-semibold'>
              Your photo
            </h2>
            <PersonPhotoInput
              photo={personPhoto}
              onPhotoChange={setPersonPhoto}
              frameClassName={PREVIEW_FRAME_HEIGHT}
              onUseCamera={() => setMode('live')}
            />
            <div className='flex flex-wrap items-center justify-between gap-2 text-sm'>
              <span className='text-muted'>
                <span className='font-medium text-ink'>{profile.height_cm} cm</span> ·{' '}
                <span className='capitalize'>{profile.fit_pref}</span> fit
              </span>
              <Button variant='secondary' className='px-3 py-1.5' onClick={() => setMeasureOpen(true)}>
                Edit measurements
              </Button>
            </div>
          </Card>

          {/* 3. Realistic AI try-on photo of the user in the outfit */}
          <Card>
            <AiTryOnPanel
              variant='photo'
              captureReady={personPhoto !== null}
              capturedPersonImage={personPhoto}
              garments={worn}
              outfitName={outfitName}
              originOf={originOf}
              demoMeta={catalog.meta}
              onConfirmRights={confirmGarmentRights}
              frameClassName={PREVIEW_FRAME_HEIGHT}
            />
          </Card>
        </div>
      )}

      <SidePanel
        open={pickerOpen}
        title='Change outfit'
        onClose={closePicker}
        width='md:w-[560px]'
        footer={
          <div className='flex items-center justify-between gap-2'>
            <span className='truncate text-sm text-muted'>{worn.length === 0 ? 'Nothing selected' : outfitName}</span>
            <Button onClick={closePicker}>Done</Button>
          </div>
        }
      >
        {picker}
      </SidePanel>

      <SidePanel open={measureOpen} title='Body measurements' onClose={closeMeasure}>
        <BodyMeasurementsEditor
          profile={profile}
          save={save}
          onSaved={p => {
            setProfile(p)
            setMeasureOpen(false)
            setMessage('Measurements saved. Size suggestions now use them.')
          }}
          onCancel={closeMeasure}
        />
      </SidePanel>
    </div>
  )
}
