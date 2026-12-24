import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useBodyProfile } from '../modules/profile/useBodyProfile'
import BodyMeasurementsEditor from '../modules/profile/BodyMeasurementsEditor'
import Avatar3D, { type FrontCaptureFn } from '../modules/avatar/Avatar3D'
import { PREVIEW_FRAME_HEIGHT } from '../modules/avatar/previewFrame'
import AiTryOnPanel from '../modules/tryon/AiTryOnPanel'
import PersonPhotoInput from '../modules/fittingRoom/PersonPhotoInput'
import GarmentPicker, { type GarmentSource, type GarmentSourceId } from '../modules/fittingRoom/GarmentPicker'
import { useFittingRoomItems } from '../modules/fittingRoom/useFittingRoomItems'
import { useSavedLooks } from '../modules/fittingRoom/useSavedLooks'
import { tryOnWardrobeItems } from '../modules/fittingRoom/tryOnWardrobe'
import { setRightsConfirmed } from '../modules/catalog/catalogReview'
import { DEMO_ITEM_PREFIX } from '../modules/catalog/demoGarment'
import { CATEGORY_OPTIONS } from '../modules/catalog/catalogLabels'
import type { FashionAnalysisResponse } from '../modules/fashionAnalysis/fashionService'
import OutfitAnalysisPanel from '../modules/fashionAnalysis/OutfitAnalysisPanel'
import GayaLauncher from '../modules/fashionChat/GayaLauncher'
import OutfitChatBox from '../modules/fashionChat/OutfitChatBox'
import type { TrendVisualItem } from '../modules/fashionChat/chatService'
import {
  GAYA_STRINGS,
  readStoredGayaLang,
  resolveUiLang,
  saveGayaLang,
  type GayaLangPref,
  type GayaUiLang,
} from '../modules/fashionChat/gayaStrings'
import SidePanel from '../components/SidePanel'
import Card from '../components/Card'
import Button from '../components/Button'
import type { Category, ClothingItem } from '../types'
import type { CameraCaptureFn } from '../modules/liveTryOn/LiveTryOnStage'

// Camera + MediaPipe code is only downloaded when someone opens Live Try-On.
const LiveTryOnStage = lazy(() => import('../modules/liveTryOn/LiveTryOnStage'))
const WebcamDetectPanel = lazy(() => import('../modules/webcam/WebcamDetectPanel'))

// Order garments are layered on the mannequin and listed in the outfit name.
const WEARABLE: Category[] = ['dress', 'top', 'bottom', 'outerwear', 'shoes', 'accessory']
// The current outfit survives a visit to another page for this browser tab.
const OUTFIT_KEY = 'fitsync.fittingRoom.outfit'

type Outfit = Partial<Record<Category, ClothingItem>>
type StudioMode = '3d' | 'tryon' | 'camera' | 'analysis'
/** Where the person in the Try-On photo comes from. */
type TryOnSource = 'camera' | 'photo' | 'mannequin'

const STUDIO_TABS: { id: StudioMode; label: string }[] = [
  { id: '3d', label: '3D Studio' },
  { id: 'tryon', label: 'Try-On' },
  { id: 'camera', label: 'Webcam' },
  { id: 'analysis', label: 'Analysis' },
]

const TRYON_SOURCES: { id: TryOnSource; label: string }[] = [
  { id: 'camera', label: 'Live camera' },
  { id: 'photo', label: 'My photo' },
  { id: 'mannequin', label: '3D mannequin' },
]

function categoryLabel(category: Category): string {
  return CATEGORY_OPTIONS.find(o => o.value === category)?.label ?? category
}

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
  const initialModeParam = searchParams.get('mode')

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

  // "?mode=live" is the old Live Try-On tab: it opens Try-On on the live camera.
  const [studioMode, setStudioMode] = useState<StudioMode>(
    initialModeParam === 'live'
      ? 'tryon'
      : initialModeParam && STUDIO_TABS.some(t => t.id === initialModeParam)
        ? (initialModeParam as StudioMode)
        : '3d'
  )
  const [tryOnSource, setTryOnSource] = useState<TryOnSource>('camera')
  const [wearing, setWearing] = useState<Outfit>({})
  const [spin, setSpin] = useState(false)
  const [message, setMessage] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerSource, setPickerSource] = useState<GarmentSourceId | null>(null)
  const [measureOpen, setMeasureOpen] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [gayaLangPref, setGayaLangPref] = useState<GayaLangPref>(() => readStoredGayaLang())
  const [lastReplyLang, setLastReplyLang] = useState<GayaUiLang>('en')
  const [hasCaptureBadge, setHasCaptureBadge] = useState(false)
  const [pendingGayaPrompt, setPendingGayaPrompt] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<FashionAnalysisResponse | null>(null)
  const [capturedPhotoUrl, setCapturedPhotoUrl] = useState<string | null>(null)
  const [mannequinSnapshotUrl, setMannequinSnapshotUrl] = useState<string | null>(null)

  // Try-On live camera: camera state, the clean frame of a captured photo (memory only) and "Generate" clicks.
  const [cameraLive, setCameraLive] = useState(false)
  const [cameraShot, setCameraShot] = useState<string | null>(null)
  const [fitRequest, setFitRequest] = useState(0)

  const appliedRef = useRef('')
  const captureFrontRef = useRef<FrontCaptureFn | null>(null)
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
        : wardrobe.error
          ? 'Some clothes could not be loaded. Check your connection, then reload the page.'
          : found === 0
            ? 'Those clothes are no longer available.'
            : `${missing} item${missing > 1 ? 's are' : ' is'} no longer available and was left out.`
    )
  }, [ready, demoGarmentParam, itemsParam, requestedIds, byId, wardrobe.error])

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

  // The catalog tab only shows while it is loading or has clothes; otherwise My Wardrobe is the list.
  const hasCatalog = demoCatalog.state === 'loading' || demoCatalog.items.length > 0
  const wardrobeForTryOn = useMemo(() => tryOnWardrobeItems(wardrobe.items), [wardrobe.items])

  function openPicker() {
    // Catalog first when the wardrobe has nothing to try on, otherwise the user's own clothes.
    // A wardrobe that failed to load opens too, so its message is seen.
    const nothingToTryOn = wardrobeForTryOn.length === 0 && !wardrobe.error
    setPickerSource(prev => prev ?? (nothingToTryOn && hasCatalog ? 'catalog' : 'wardrobe'))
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

  const handleSaveRecommendedIds = useCallback(
    async (itemIds: string[]) => {
      const { message: msg } = await saveLook(itemIds, true)
      setMessage(msg)
    },
    [saveLook]
  )

  const handleRegisterFrontCapture = useCallback((captureFn: FrontCaptureFn) => {
    captureFrontRef.current = captureFn
  }, [])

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

  const captureMannequinPose = useCallback(async () => {
    if (!captureFrontRef.current) return null
    try {
      // A bare mannequin: the AI dresses it layer by layer, so no rough 3D shapes leak into the photo.
      const snap = await captureFrontRef.current({ bare: true })
      setMannequinSnapshotUrl(snap)
      return snap
    } catch {
      return null
    }
  }, [])

  // Leaving the live camera turns it off (the stage unmounts) and drops its captured frame.
  const changeTryOnSource = useCallback((next: TryOnSource) => {
    if (next !== 'camera') {
      setCameraShot(null)
      setCameraLive(false)
    }
    setTryOnSource(next)
  }, [])

  const switchStudioMode = useCallback(
    (nextMode: StudioMode) => {
      if (nextMode !== 'tryon') {
        setCameraShot(null)
        setCameraLive(false)
      }
      if (studioMode === '3d' && nextMode !== '3d' && captureFrontRef.current) {
        void captureMannequinPose().finally(() => setStudioMode(nextMode))
        return
      }
      setStudioMode(nextMode)
    },
    [studioMode, captureMannequinPose]
  )

  const handleUsePoseForTryOn = useCallback(async () => {
    await captureMannequinPose()
    changeTryOnSource('mannequin')
    setStudioMode('tryon')
  }, [captureMannequinPose, changeTryOnSource])

  const confirmGarmentRights = useCallback(
    (catalogId: string) => {
      const item = demoCatalog.items.find(i => i.id === catalogId)
      if (item) setRightsConfirmed(item, true)
    },
    [demoCatalog.items]
  )

  const gayaUiLang = resolveUiLang(gayaLangPref, lastReplyLang)

  const handleLangPrefChange = useCallback((pref: GayaLangPref) => {
    setGayaLangPref(pref)
    saveGayaLang(pref)
  }, [])

  const openGaya = useCallback(() => {
    setHasCaptureBadge(false)
    setChatOpen(true)
  }, [])

  const handleSelectTrendKeyword = useCallback(
    (keyword: string) => {
      setHasCaptureBadge(false)
      setPendingGayaPrompt(GAYA_STRINGS[gayaUiLang].trendPromptForKeyword(keyword))
      setChatOpen(true)
    },
    [gayaUiLang]
  )

  const handleAskGayaPrompt = useCallback((prompt: string) => {
    setHasCaptureBadge(false)
    setPendingGayaPrompt(prompt)
    setChatOpen(true)
  }, [])

  const consumePendingGayaPrompt = useCallback(() => setPendingGayaPrompt(null), [])

  const handleAnalysisReady = useCallback((res: FashionAnalysisResponse, imgUrl: string | null) => {
    setAnalysis(res)
    if (imgUrl) setCapturedPhotoUrl(imgUrl)
    setHasCaptureBadge(true)
  }, [])

  const handleOpenInTryOn = useCallback((garment?: ClothingItem) => {
    if (garment) {
      setWearing(prev => {
        const next = { ...prev }
        wearInto(next, garment)
        return next
      })
    }
    // Analysis and Gaya suggestions are tried on the photo they came from, else on the mannequin.
    const openTryOn = () => {
      changeTryOnSource(capturedPhotoUrl ? 'photo' : 'mannequin')
      setStudioMode('tryon')
    }
    if (studioMode === '3d' && captureFrontRef.current) {
      void captureMannequinPose().finally(openTryOn)
    } else {
      openTryOn()
    }
  }, [capturedPhotoUrl, studioMode, captureMannequinPose, changeTryOnSource])

  const resolveTrendVisualItem = useCallback(
    (it: TrendVisualItem): ClothingItem => {
      const existing = byId.get(it.id)
      if (existing) return existing
      const rawCat = (it.category || 'top').toLowerCase()
      const validCat: ClothingItem['category'] =
        rawCat === 'bottom' ||
        rawCat === 'dress' ||
        rawCat === 'outerwear' ||
        rawCat === 'shoes' ||
        rawCat === 'accessory'
          ? rawCat
          : rawCat === 'one-piece'
            ? 'dress'
            : rawCat === 'bag'
              ? 'accessory'
              : 'top'
      return {
        id: it.id,
        user_id: it.source === 'catalog' ? 'demo-catalog' : '',
        name: gayaUiLang === 'ms' ? it.name_ms || it.name_en : it.name_en,
        image_url: it.thumb_url ?? '',
        category: validCat,
        color: it.color_hex || '#808080',
        pattern: 'solid',
        fabric: null,
        season: 'all',
        formality: 3,
        formality_levels: null,
        tags: it.source === 'catalog' ? ['demo-catalog'] : [],
        wear_count: 0,
        last_worn_at: null,
      }
    },
    [byId, gayaUiLang]
  )

  const handleTryOnTrendItem = useCallback(
    (it: TrendVisualItem) => {
      handleOpenInTryOn(resolveTrendVisualItem(it))
    },
    [handleOpenInTryOn, resolveTrendVisualItem]
  )

  const handleSaveTrendItem = useCallback(
    (it: TrendVisualItem) => {
      const name = gayaUiLang === 'ms' ? it.name_ms || it.name_en : it.name_en
      setMessage(
        gayaUiLang === 'ms'
          ? `${name} disimpan (kasut & beg tidak menyokong Cuba Pakai AI).`
          : `Saved ${name} (shoes and bags are Save-only).`
      )
    },
    [gayaUiLang]
  )

  const handleWearIn3D = useCallback((garment: ClothingItem) => {
    setMessage('')
    setWearing(prev => {
      const next = { ...prev }
      wearInto(next, garment)
      return next
    })
    setStudioMode('3d')
  }, [])

  const closePicker = useCallback(() => setPickerOpen(false), [])
  const closeMeasure = useCallback(() => setMeasureOpen(false), [])
  const closeChat = useCallback(() => setChatOpen(false), [])

  const activePhotoForTryOn = capturedPhotoUrl

  // The user's own photo (memory only, never stored).
  const handlePersonPhotoChange = (photo: string | null) => {
    setCapturedPhotoUrl(photo)
  }

  return (
    <div className='studio-shell space-y-5 p-4 pb-24 sm:p-6 sm:pb-24'>
      {/* FitSync Studio Header */}
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-[1.65rem] font-semibold tracking-[-0.025em] text-[var(--studio-ink)]'>
          FitSync Studio
        </h1>
      </header>

      {/* Studio modes: a 2x2 grid on phones, one row from sm up */}
      <nav
        className='grid grid-cols-2 gap-1.5 sm:inline-flex sm:flex-wrap sm:gap-2'
        role='tablist'
        aria-label='FitSync Studio modes'
      >
        {STUDIO_TABS.map(t => {
          const active = studioMode === t.id
          return (
            <button
              id={`studio-tab-${t.id}`}
              key={t.id}
              type='button'
              role='tab'
              aria-selected={active}
              onClick={() => switchStudioMode(t.id)}
              className={`studio-tab ${active ? 'studio-tab-active' : ''}`}
            >
              {t.label}
            </button>
          )
        })}
      </nav>

      {/* Outfit strip (3D Studio and Try-On) */}
      {(studioMode === '3d' || studioMode === 'tryon') && (
        worn.length === 0 ? (
          <div>
            <button
              id='studio-change-outfit-btn'
              type='button'
              className='studio-btn-primary px-4 py-2 text-sm'
              onClick={openPicker}
            >
              Choose outfit
            </button>
          </div>
        ) : (
          <section
            aria-labelledby='studio-outfit-heading'
            className='studio-panel flex flex-wrap items-start justify-between gap-3 px-4 py-3'
          >
            <div className='min-w-0 flex-1'>
              <h2 id='studio-outfit-heading' className='text-sm font-semibold text-[var(--studio-ink)]'>
                Your outfit · {worn.length} {worn.length === 1 ? 'piece' : 'pieces'}
              </h2>
              <ul className='mt-2 flex flex-wrap gap-2' data-testid='outfit-list'>
                {worn.map(item => {
                  const thumb = thumbOf(item)
                  const origin = originOf(item)
                  const source =
                    origin === 'wardrobe'
                      ? 'My wardrobe'
                      : origin === 'demo_catalog'
                        ? `Catalog · ${item.id.slice(DEMO_ITEM_PREFIX.length, DEMO_ITEM_PREFIX.length + 6)}`
                        : 'Sample'
                  return (
                    <li
                      key={item.id}
                      className='flex min-w-0 max-w-full items-center gap-3 rounded-xl border studio-divider bg-[var(--studio-paper)] py-1.5 pl-1.5 pr-2 sm:max-w-xs'
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt=''
                          width={36}
                          height={48}
                          className='h-12 w-9 shrink-0 rounded-lg border studio-divider object-cover'
                        />
                      ) : (
                        <span
                          aria-hidden='true'
                          className='h-12 w-9 shrink-0 rounded-lg border studio-divider'
                          style={{ backgroundColor: item.color }}
                        />
                      )}
                      <div className='min-w-0 flex-1'>
                        <p className='text-xs text-[var(--studio-muted)]'>
                          {categoryLabel(item.category)} · {source}
                        </p>
                        <p className='truncate text-sm font-semibold text-[var(--studio-ink)]' title={item.name}>
                          {item.name}
                        </p>
                      </div>
                      <button
                        type='button'
                        className='studio-btn-secondary min-h-11 shrink-0 px-2.5 text-xs'
                        aria-label={`Remove ${item.name} from the outfit`}
                        onClick={() => toggle(item)}
                      >
                        Remove
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
            <div className='flex flex-wrap gap-2'>
              <button id='studio-change-outfit-btn' type='button' className='studio-btn-secondary px-3.5 py-2 text-sm' onClick={openPicker}>
                Change outfit
              </button>
              <button
                id='studio-save-look-btn'
                type='button'
                className='studio-btn-primary px-4 py-2 text-sm'
                onClick={() => void onSaveLook()}
              >
                Save look
              </button>
            </div>
          </section>
        )
      )}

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

      {/* MODE 1: 3D STUDIO (Focused on 3D Mannequin only) */}
      {studioMode === '3d' && (
        <div className='mx-auto max-w-3xl'>
          <Card className='space-y-3 bg-white' aria-labelledby='preview-3d-heading'>
            <div className='flex items-center justify-between gap-2'>
              <h2 id='preview-3d-heading' className='font-semibold text-ink'>
                3D Mannequin Studio
              </h2>
              <Button variant='ghost' className='px-2 py-1 text-xs' onClick={() => setSpin(!spin)} aria-pressed={spin}>
                {spin ? 'Stop rotating' : 'Rotate'}
              </Button>
            </div>
            <Avatar3D
              profile={profile}
              worn={worn}
              autoRotate={spin}
              onAutoRotateChange={setSpin}
              onRegisterFrontCapture={handleRegisterFrontCapture}
              showProfileBadge={false}
              note={worn.length > 0 ? 'Approximate 3D Preview' : undefined}
            />
            <div className='flex flex-wrap items-center justify-between gap-2 text-sm'>
              <span className='text-muted'>
                <span className='font-medium text-ink'>{profile.height_cm} cm</span> ·{' '}
                <span className='capitalize'>{profile.fit_pref}</span> fit · {mannequinGender} mannequin
              </span>
              <div className='flex flex-wrap items-center gap-2'>
                <Button variant='secondary' className='px-3 py-1.5' onClick={() => setMeasureOpen(true)}>
                  Edit measurements
                </Button>
                <Button className='px-3 py-1.5' onClick={() => void handleUsePoseForTryOn()}>
                  Use this pose for Try-On
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* TRY-ON: who to dress (live camera, own photo or 3D mannequin) beside one FASHN.ai result.
          The result panel stays mounted across sources, so consent and results carry over. */}
      {studioMode === 'tryon' && (
        <div className='grid items-start gap-5 md:grid-cols-2'>
          <Card className='space-y-3 bg-white'>
            <div
              role='group'
              aria-label='Who to dress'
              className='grid grid-cols-3 gap-1 rounded-xl border studio-divider bg-[var(--studio-canvas)] p-1'
            >
              {TRYON_SOURCES.map(s => {
                const active = tryOnSource === s.id
                return (
                  <button
                    key={s.id}
                    id={`tryon-source-${s.id}`}
                    type='button'
                    aria-pressed={active}
                    onClick={() => changeTryOnSource(s.id)}
                    className={`min-h-11 rounded-lg px-2 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-[#223029] text-white'
                        : 'text-[var(--studio-ink)] hover:bg-[var(--studio-paper)]'
                    }`}
                  >
                    {s.label}
                  </button>
                )
              })}
            </div>

            {tryOnSource === 'camera' && (
              <Suspense fallback={<p className='p-6 text-center text-sm text-muted'>Loading the camera…</p>}>
                <LiveTryOnStage
                  garments={worn}
                  onRegisterCapture={handleRegisterCameraCapture}
                  onLiveChange={setCameraLive}
                  onShotChange={setCameraShot}
                  onRequestRealisticFit={requestRealisticFit}
                />
              </Suspense>
            )}

            {tryOnSource === 'photo' && (
              <>
                <h2 className='font-semibold text-ink'>Your photo</h2>
                <PersonPhotoInput
                  photo={activePhotoForTryOn}
                  onPhotoChange={handlePersonPhotoChange}
                  frameClassName={PREVIEW_FRAME_HEIGHT}
                  onUseCamera={() => changeTryOnSource('camera')}
                />
                <p className='text-xs text-muted'>
                  Upload a full-body photo, or take one in the Webcam tab with position tips.
                </p>
              </>
            )}

            {tryOnSource === 'mannequin' && (
              <>
                <h2 className='font-semibold text-ink'>3D mannequin pose</h2>
                {mannequinSnapshotUrl ? (
                  <>
                    <div
                      className={`flex items-center justify-center overflow-hidden rounded-xl border studio-divider bg-[#edeae3] ${PREVIEW_FRAME_HEIGHT}`}
                    >
                      <img
                        src={mannequinSnapshotUrl}
                        alt='The mannequin pose that will be dressed'
                        width={768}
                        height={1024}
                        className='h-full w-auto object-contain'
                      />
                    </div>
                    <Button variant='secondary' onClick={() => switchStudioMode('3d')}>
                      Change pose in 3D Studio
                    </Button>
                  </>
                ) : (
                  <p className='text-sm text-muted'>
                    No pose yet. Set the mannequin in 3D Studio, then press Use this pose for Try-On.
                  </p>
                )}
              </>
            )}
          </Card>

          <Card className='bg-white'>
            <AiTryOnPanel
              variant={tryOnSource === 'camera' ? 'camera' : 'studio'}
              subject={tryOnSource === 'photo' ? 'human_photo' : 'mannequin'}
              captureReady={tryOnSource === 'camera' ? cameraLive || cameraShot !== null : true}
              capturedPersonPhotoUrl={
                tryOnSource === 'camera' ? cameraShot : tryOnSource === 'photo' ? activePhotoForTryOn : null
              }
              generateRequest={fitRequest}
              onCapturePerson={captureCameraFrame}
              garments={worn}
              outfitName={outfitName}
              originOf={originOf}
              demoMeta={catalog.meta}
              onConfirmRights={confirmGarmentRights}
              mannequinSnapshotUrl={mannequinSnapshotUrl}
              onOpen3DStudio={() => switchStudioMode('3d')}
              sessionId={tryOnSource === 'photo' ? (analysis?.session_id ?? null) : null}
              uiLang={gayaUiLang}
              frameClassName={PREVIEW_FRAME_HEIGHT}
            />
          </Card>
        </div>
      )}

      {/* MODE 3: WEBCAM (live position tips, auto capture, outfit analysis) */}
      {studioMode === 'camera' && (
        <Suspense fallback={<p className='p-6 text-center text-sm text-muted'>Loading Webcam…</p>}>
          <WebcamDetectPanel
            photoUrl={activePhotoForTryOn}
            onPhotoChange={setCapturedPhotoUrl}
            wardrobe={wardrobe.items}
            bodyProfile={profile}
            analysis={analysis}
            onAnalysisReady={handleAnalysisReady}
            onOpenAnalysisTab={() => switchStudioMode('analysis')}
            onTryOnPhoto={url => {
              setCapturedPhotoUrl(url)
              changeTryOnSource('photo')
              switchStudioMode('tryon')
            }}
          />
        </Suspense>
      )}

      {/* MODE 5: OUTFIT ANALYSIS */}
      {studioMode === 'analysis' && (
        <OutfitAnalysisPanel
          analysis={analysis}
          capturedImageUrl={activePhotoForTryOn}
          wardrobeById={byId}
          onAnalysisUpdated={setAnalysis}
          onAnalysisDeleted={() => {
            setAnalysis(null)
            setCapturedPhotoUrl(null)
            setMessage('Captured photo and outfit analysis permanently deleted.')
          }}
          onOpenInTryOn={handleOpenInTryOn}
          onSaveOutfitIds={handleSaveRecommendedIds}
          onGoToCamera={() => switchStudioMode('camera')}
          onAskGaya={openGaya}
          uiLang={gayaUiLang}
          onSelectTrendKeyword={handleSelectTrendKeyword}
          onTryOnTrendItem={handleTryOnTrendItem}
          onSaveTrendItem={handleSaveTrendItem}
          onAskGayaPrompt={handleAskGayaPrompt}
        />
      )}

      {/* Existing Reusable SidePanels (Garment Picker & Body Measurements) */}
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
        <GarmentPicker
          activeSource={pickerSource ?? (hasCatalog ? 'catalog' : 'wardrobe')}
          onSourceChange={setPickerSource}
          wornIds={wornIds}
          onToggle={toggle}
          thumbs={catalog.thumbs}
          sources={([
            {
              id: 'catalog',
              label: 'Catalog',
              items: catalog.forMannequin,
              loading: demoCatalog.state === 'loading',
              note: (
                <>
                  Showing unisex and {mannequinGender} clothes for the {mannequinGender} mannequin
                  {catalog.hiddenForGender > 0 && ` (${catalog.hiddenForGender} for the other mannequin hidden)`}. The
                  full collection is in the{' '}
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
              items: wardrobeForTryOn,
              loading: wardrobe.loading,
              error: wardrobe.error && (
                <>
                  <p>Your wardrobe could not be loaded. Check your connection and try again.</p>
                  <Button variant='secondary' className='mt-3 text-ink' onClick={wardrobe.reload}>
                    Try again
                  </Button>
                </>
              ),
              empty: (
                <>
                  Your wardrobe has no tops, bottoms or one-pieces yet.{' '}
                  <Link to='/' className='font-medium text-brand underline'>
                    Add your clothes
                  </Link>{' '}
                  or pick from the Catalog.
                </>
              ),
            },
          ] satisfies GarmentSource[]).filter(src => hasCatalog || src.id !== 'catalog')}
        />
      </SidePanel>

      <SidePanel open={measureOpen} title='Body measurements' onClose={closeMeasure}>
        <BodyMeasurementsEditor
          profile={profile}
          save={save}
          onSaved={p => {
            setProfile(p)
            setMeasureOpen(false)
            setMessage('Measurements saved. The mannequin now uses them.')
          }}
          onCancel={closeMeasure}
        />
      </SidePanel>

      <GayaLauncher
        open={chatOpen}
        onOpen={openGaya}
        hasSuggestionBadge={hasCaptureBadge}
        lang={gayaUiLang}
      />

      <OutfitChatBox
        open={chatOpen}
        onClose={closeChat}
        worn={worn}
        analysis={analysis}
        byId={byId}
        thumbOf={thumbOf}
        onTryOnItem={handleOpenInTryOn}
        onWearIn3D={handleWearIn3D}
        langPref={gayaLangPref}
        onLangPrefChange={handleLangPrefChange}
        uiLang={gayaUiLang}
        onResolvedLang={setLastReplyLang}
        pendingPrompt={pendingGayaPrompt}
        onPendingPromptConsumed={consumePendingGayaPrompt}
      />
    </div>
  )
}
