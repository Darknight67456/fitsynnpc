import { useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button'
import type { ClothingItem } from '../../types'
import type { DemoGarmentMeta } from '../catalog/catalogTypes'
import type { FrontCaptureFn } from '../avatar/Avatar3D'
import type { GarmentOrigin } from '../fittingRoom/useFittingRoomItems'
import {
  AiTryOnCancelledError,
  generateAiTryOn,
  mapCategoryToCatVTON,
  runServerTryOn,
  runTryOnCompare,
  TRYON_MODE,
  TRYON_PROVIDER,
  TRYON_PROVIDER_LABEL,
  type AiTryOnProgress,
  type AiTryOnResponse,
  type ServerTryOnCompareResponse,
} from './aiTryOnService'
import {
  cancelTryOnRun,
  finishTryOnRun,
  outfitKey,
  setTryOnEntry,
  startTryOnRun,
  useTryOnEntry,
} from './tryOnResults'

interface AiTryOnPanelProps {
  /** Garments currently on the 3D mannequin (the selected outfit). */
  garments: ClothingItem[]
  outfitName: string
  originOf: (item: ClothingItem) => GarmentOrigin
  demoMeta: Record<string, DemoGarmentMeta>
  /** Records that the team may use this catalog photo (by catalog id). */
  onConfirmRights: (catalogId: string) => void
  /** Optional live capture callback when 3D canvas is mounted. */
  onCaptureFrontMannequin?: FrontCaptureFn
  /** Snapshot PNG data URL captured from 3D Studio for mannequin try-on. */
  mannequinSnapshotUrl?: string | null
  /** Optional callback to open 3D Studio if no mannequin snapshot exists yet. */
  onOpen3DStudio?: () => void
  /** Optional user photo captured from ESP32-CAM / Smart Camera. */
  capturedPersonPhotoUrl?: string | null
  /** Optional server-verified IoT capture session_id for server try-on. */
  sessionId?: string | null
  /** Active Studio UI language ('en' | 'ms') for bilingual FASHN consent & error messages. */
  uiLang?: 'en' | 'ms'
  /** Preferred initial try-on input source (defaults to camera photo when available). */
  defaultPersonSource?: 'mannequin' | 'human_photo'
  /**
   * 'studio' (AI Try-On tab): the person is the 3D mannequin or a real photo (upload / IoT camera).
   * 'camera' (Live Try-On): a clean frame from the live camera; there is no mannequin option.
   */
  variant?: 'studio' | 'camera'
  /** Camera only: takes a clean frame from the live camera when no photo was captured yet. */
  onCapturePerson?: () => Promise<string>
  /** False while there is nothing to send yet (camera off). */
  captureReady?: boolean
  /** Camera only: bumped when the user asks for a realistic fit from the photo preview. */
  generateRequest?: number
  /** Height classes shared with the 3D preview so both views frame the outfit the same way. */
  frameClassName: string
}

// FASHN runs on hosted servers (seconds); our CatVTON worker may need a cold GPU start (minutes).
const QUEUED_TEXT =
  TRYON_PROVIDER === 'fashn'
    ? 'Waiting in the FASHN queue. This usually takes a few seconds.'
    : 'Waiting for a GPU. The first run after a quiet spell can take a few minutes.'

const STAGE_TEXT: Record<'studio' | 'camera', Record<AiTryOnProgress | 'capturing', string>> = {
  studio: {
    capturing: 'Preparing subject photo…',
    preparing: 'Preparing the garment photo…',
    queued: QUEUED_TEXT,
    running: 'Generating virtual try-on…',
  },
  camera: {
    capturing: 'Capturing a clean camera frame…',
    preparing: 'Preparing the garment photo…',
    queued: QUEUED_TEXT,
    running: 'Generating the realistic fit…',
  },
}

// The default engine goes through a Supabase edge function: CatVTON on RunPod, or FASHN
// when the build sets VITE_TRYON_PROVIDER=fashn.
const EDGE_ENGINE_LABEL = TRYON_PROVIDER === 'fashn' ? 'FASHN (edge)' : 'CatVTON (free)'

/** A short tag that changes when the person photo changes (results are kept per photo). */
function photoFingerprint(photo: string | null): string {
  if (!photo) return 'none'
  let h = 0
  const step = Math.max(1, Math.floor(photo.length / 4096))
  for (let i = 0; i < photo.length; i += step) h = (h * 31 + photo.charCodeAt(i)) | 0
  return `${photo.length.toString(36)}${(h >>> 0).toString(36)}`
}

/** Why a worn garment cannot go to AI Try-On, or null when it can. */
function blockReason(item: ClothingItem, origin: GarmentOrigin): string | null {
  if (!mapCategoryToCatVTON(item.category)) return `${item.category} is not part of the AI photo`
  if (origin === 'sample' || !item.image_url) return 'no real photo'
  return null
}

/**
 * The order AI Try-On dresses the subject, one garment per run: a dress or bottom first,
 * then the top, and outerwear last so it ends up on the outside.
 */
function layerOrder(items: ClothingItem[]): ClothingItem[] {
  const pick = (cat: ClothingItem['category']) => items.find(i => i.category === cat)
  const dress = pick('dress')
  const base = dress ? [dress] : [pick('bottom'), pick('top')]
  return [...base, pick('outerwear')].filter((i): i is ClothingItem => Boolean(i))
}

export default function AiTryOnPanel({
  garments,
  outfitName,
  originOf,
  demoMeta,
  onConfirmRights,
  onCaptureFrontMannequin,
  mannequinSnapshotUrl = null,
  onOpen3DStudio,
  capturedPersonPhotoUrl = null,
  sessionId = null,
  uiLang = 'en',
  defaultPersonSource,
  frameClassName,
  variant = 'studio',
  onCapturePerson,
  captureReady = true,
  generateRequest,
}: AiTryOnPanelProps) {
  const isCamera = variant === 'camera'
  const [simulateError, setSimulateError] = useState(false)
  const [engine, setEngine] = useState<'catvton' | 'fashn'>('catvton')
  const [fashnConsent, setFashnConsent] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [compareResult, setCompareResult] = useState<ServerTryOnCompareResponse | null>(null)
  const [compareError, setCompareError] = useState<string | null>(null)
  const [personSource, setPersonSource] = useState<'mannequin' | 'human_photo'>(() => {
    if (defaultPersonSource === 'mannequin') return 'mannequin'
    return capturedPersonPhotoUrl ? 'human_photo' : 'mannequin'
  })
  // Live Try-On always dresses the real person in front of the camera.
  const effectiveSource: 'mannequin' | 'human_photo' = isCamera
    ? 'human_photo'
    : personSource === 'human_photo' && capturedPersonPhotoUrl
      ? 'human_photo'
      : 'mannequin'
  const isLive = TRYON_MODE === 'edge_function'
  const hasMannequinInput = Boolean(mannequinSnapshotUrl || onCaptureFrontMannequin)

  const candidates = useMemo(
    () => garments.map(item => ({ item, origin: originOf(item), reason: blockReason(item, originOf(item)) })),
    [garments, originOf]
  )
  const layers = useMemo(() => layerOrder(candidates.filter(c => c.reason === null).map(c => c.item)), [candidates])
  const skipped = candidates.filter(c => c.reason !== null)
  // Results belong to one person photo and one outfit: a new photo starts afresh.
  const photoTag = useMemo(
    () => (effectiveSource === 'human_photo' ? photoFingerprint(capturedPersonPhotoUrl) : 'mannequin'),
    [effectiveSource, capturedPersonPhotoUrl]
  )
  const key = `${variant}:${engine}:${photoTag}:${outfitKey(layers.map(l => l.id))}`
  const entry = useTryOnEntry(key)
  const working = entry?.status === 'working'

  // Catalog photos in this outfit whose usage rights still need a tick before a live run.
  const needsRights =
    isLive || engine === 'fashn'
      ? layers.filter(l => originOf(l) === 'demo_catalog' && !demoMeta[l.id]?.rightsConfirmed)
      : []

  async function resolveMannequinImage(hideOuter: boolean): Promise<string> {
    if (mannequinSnapshotUrl) return mannequinSnapshotUrl
    if (onCaptureFrontMannequin) {
      return onCaptureFrontMannequin(hideOuter ? { hideCategories: ['outerwear'] } : undefined)
    }
    throw new Error('Capture a mannequin pose in 3D Studio first.')
  }

  async function generate() {
    if (layers.length === 0) return
    if (engine === 'fashn' && !fashnConsent) return
    const runKey = key
    const runLayers = layers
    const runName = outfitName
    const runSource = effectiveSource
    const runEngine = engine
    const previous = entry?.status === 'success' ? entry : null
    const controller = startTryOnRun(runKey)
    setTryOnEntry(runKey, { status: 'working', stage: 'capturing' })
    setCompareResult(null)
    setCompareError(null)

    try {
      let captured: string
      if (runSource === 'human_photo' && capturedPersonPhotoUrl) {
        captured = capturedPersonPhotoUrl
      } else if (isCamera) {
        if (!onCapturePerson) throw new Error('Start the live camera first, then capture again.')
        captured = await onCapturePerson()
      } else {
        const hideOuter = runLayers.length > 1 && runLayers[runLayers.length - 1].category === 'outerwear'
        captured = await resolveMannequinImage(hideOuter)
      }
      let person = captured
      const results: AiTryOnResponse[] = []
      for (const [i, layer] of runLayers.entries()) {
        const category = mapCategoryToCatVTON(layer.category)
        if (!category) continue
        const meta = demoMeta[layer.id]
        const step = runLayers.length > 1 ? `Step ${i + 1} of ${runLayers.length} · ${layer.name}` : undefined

        if (runEngine === 'fashn') {
          setTryOnEntry(runKey, { status: 'working', stage: 'running', step })
          const useSession = i === 0 && runSource === 'human_photo' && Boolean(sessionId)
          const srv = await runServerTryOn(
            {
              session_id: useSession ? sessionId : null,
              person_image_base64: useSession ? null : person,
              garment_item_id: layer.id,
              provider: 'fashn',
              mode: 'balanced',
              seed: 42,
              user_consent_fashn: fashnConsent,
              language: uiLang,
            },
            controller.signal
          )
          const mapped: AiTryOnResponse = {
            status: 'success',
            mode: 'server_api',
            providerId: srv.provider,
            cached: srv.cached,
            fallbackReason: srv.fallback_reason,
            resultImageDataUrl: srv.result_image_base64,
            capturedMannequinDataUrl: captured,
            garmentImageUrl: layer.image_url,
            garmentName: layer.name,
            catvtonCategory: category,
            maskingStrategy: 'auto',
            metrics: {
              preprocessingMs: 0,
              inferenceMs: srv.latency_ms,
              totalMs: srv.latency_ms,
              outputResolution: '768x1024',
            },
            backendIntegrationNote: srv.disclaimer,
          }
          results.push(mapped)
          person = mapped.resultImageDataUrl
          continue
        }

        const result = await generateAiTryOn(
          {
            personImageBase64: person,
            garmentItem: layer,
            catvtonCategory: category,
            personSource: runSource,
            maskingStrategy: 'auto',
            numInferenceSteps: 25,
            guidanceScale: 2.5,
            seed: 42,
            garmentSource: originOf(layer) === 'demo_catalog' ? 'demo_catalog' : 'wardrobe',
            garmentRightsConfirmed: meta ? meta.rightsConfirmed : true,
            sleeveLength: meta?.sleeveLength ?? 'auto',
          },
          {
            simulateError,
            signal: controller.signal,
            onProgress: stage => setTryOnEntry(runKey, { status: 'working', stage, step }),
          }
        )
        results.push(result)
        person = result.resultImageDataUrl
      }
      const last = results[results.length - 1]
      const combined: AiTryOnResponse = {
        ...last,
        capturedMannequinDataUrl: captured,
        garmentName: results.map(r => r.garmentName).join(' + '),
        metrics: { ...last.metrics, totalMs: results.reduce((sum, r) => sum + r.metrics.totalMs, 0) },
      }
      // Photos of real people stay in memory only; the user can still download them on purpose.
      setTryOnEntry(
        runKey,
        { status: 'success', result: combined, layers: results, outfitName: runName },
        { persist: runSource === 'mannequin' }
      )
    } catch (err) {
      if (err instanceof AiTryOnCancelledError || (err instanceof DOMException && err.name === 'AbortError')) {
        setTryOnEntry(runKey, previous, { persist: runSource === 'mannequin' })
        return
      }
      setTryOnEntry(runKey, {
        status: 'error',
        message: err instanceof Error ? err.message : 'The AI photo did not finish. Try again.',
      })
    } finally {
      finishTryOnRun(runKey, controller)
    }
  }

  async function runCompare() {
    if (layers.length === 0 || !fashnConsent) return
    const target = layers[0]
    setComparing(true)
    setCompareError(null)
    try {
      const useSession = effectiveSource === 'human_photo' && Boolean(sessionId)
      let personB64: string | null = null
      if (!useSession) {
        personB64 =
          effectiveSource === 'human_photo' && capturedPersonPhotoUrl
            ? capturedPersonPhotoUrl
            : isCamera && onCapturePerson
              ? await onCapturePerson()
              : await resolveMannequinImage(false)
      }
      const cmp = await runTryOnCompare({
        session_id: useSession ? sessionId : null,
        person_image_base64: personB64,
        garment_item_id: target.id,
        provider: 'auto',
        mode: 'balanced',
        seed: 42,
        user_consent_fashn: true,
        language: uiLang,
      })
      setCompareResult(cmp)
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Comparison failed.')
    } finally {
      setComparing(false)
    }
  }

  function confirmRights(itemId: string) {
    const meta = demoMeta[itemId]
    if (!meta) return
    onConfirmRights(meta.catalogId)
    if (entry?.status === 'error') setTryOnEntry(key, null)
  }

  const fashnNeedsConsent = engine === 'fashn' && !fashnConsent
  const missingMannequinPose = effectiveSource === 'mannequin' && !hasMannequinInput
  const canGenerate =
    layers.length > 0 && !working && needsRights.length === 0 && !fashnNeedsConsent && !missingMannequinPose && captureReady
  const usingCapturedPhoto = isCamera && Boolean(capturedPersonPhotoUrl)
  const generateLabel =
    engine === 'fashn'
      ? 'Generate with FASHN.ai'
      : !isCamera
        ? 'Generate AI Photo'
        : usingCapturedPhoto
          ? 'Generate Realistic Fit'
          : 'Capture & Generate Realistic Fit'

  // "Generate Realistic Fit" in the Live Try-On photo preview: a click by the user, never automatic.
  const sectionRef = useRef<HTMLElement>(null)
  const requestGenerateRef = useRef<() => void>(() => {})
  useEffect(() => {
    requestGenerateRef.current = () => {
      if (canGenerate) void generate()
    }
  })
  const handledRequestRef = useRef(generateRequest)
  useEffect(() => {
    if (!isCamera || generateRequest === undefined || generateRequest === handledRequestRef.current) return
    handledRequestRef.current = generateRequest
    sectionRef.current?.scrollIntoView({ block: 'nearest' })
    // If a photo-rights box still needs a tick, nothing runs; the box is shown right here.
    requestGenerateRef.current()
  }, [isCamera, generateRequest])

  const providerBadgeText =
    entry?.status === 'success'
      ? entry.result.providerId === 'fashn_v1_6'
        ? `FASHN${entry.result.cached ? ' · Cached' : ''}`
        : entry.result.providerId === 'catvton_runpod'
          ? `CatVTON${entry.result.fallbackReason ? ` (fallback: ${entry.result.fallbackReason})` : ''}`
          : entry.result.mode === 'edge_function'
            ? `Live · ${TRYON_PROVIDER_LABEL}`
            : 'Preview (no AI)'
      : engine === 'fashn'
        ? 'FASHN (premium)'
        : isLive
          ? `Live · ${TRYON_PROVIDER_LABEL}`
          : 'Preview mode (no AI)'

  return (
    <section
      ref={sectionRef}
      className='flex flex-col gap-3'
      aria-labelledby={isCamera ? 'camera-photo-heading' : 'ai-photo-heading'}
      data-testid={isCamera ? 'camera-tryon-panel' : 'ai-tryon-panel'}
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 id={isCamera ? 'camera-photo-heading' : 'ai-photo-heading'} className='font-semibold'>
          {isCamera ? 'Realistic Fit' : 'AI Try-On Photo'}
        </h2>
        <span
          data-testid='tryon-provider-badge'
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
            engine === 'fashn' || entry?.status === 'success' && entry.result.providerId === 'fashn_v1_6'
              ? 'bg-[#1F2A24] text-white'
              : isLive
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-900'
          }`}
        >
          {providerBadgeText}
        </span>
      </div>

      {/* Engine selector: CatVTON (free) vs FASHN (premium) */}
      <div
        className='grid grid-cols-2 rounded-lg border border-ink/15 bg-stone-50 p-0.5 text-xs'
        role='group'
        aria-label='Try-on engine'
      >
        <button
          id='tryon-engine-catvton'
          type='button'
          disabled={working || comparing}
          onClick={() => setEngine('catvton')}
          className={`rounded-md px-2.5 py-1.5 font-medium transition ${
            engine === 'catvton' ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'
          }`}
        >
          {EDGE_ENGINE_LABEL}
        </button>
        <button
          id='tryon-engine-fashn'
          type='button'
          disabled={working || comparing}
          onClick={() => setEngine('fashn')}
          className={`rounded-md px-2.5 py-1.5 font-medium transition ${
            engine === 'fashn' ? 'bg-[#1F2A24] text-white shadow-sm' : 'text-muted hover:text-ink'
          }`}
        >
          FASHN (premium)
        </button>
      </div>

      {/* Subject source: 3D Mannequin snapshot vs a real photo (upload / IoT camera) */}
      {!isCamera && (
      <div className='grid grid-cols-2 rounded-lg border border-ink/15 p-0.5 text-xs' role='group' aria-label='Try-on subject source'>
        <button
          type='button'
          disabled={working}
          onClick={() => setPersonSource('mannequin')}
          className={`rounded-md px-2.5 py-1.5 font-medium transition ${
            effectiveSource === 'mannequin' ? 'bg-[#223029] text-white' : 'text-ink hover:bg-ink/5'
          }`}
        >
          3D Mannequin
        </button>
        <button
          type='button'
          disabled={working || !capturedPersonPhotoUrl}
          onClick={() => setPersonSource('human_photo')}
          title={capturedPersonPhotoUrl ? 'Use your photo' : 'Upload a photo or capture one in IoT Camera first'}
          className={`rounded-md px-2.5 py-1.5 font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
            effectiveSource === 'human_photo' ? 'bg-[#223029] text-white' : 'text-ink hover:bg-ink/5'
          }`}
        >
          Your Photo
        </button>
      </div>
      )}

      {/* Separate off-by-default PDPA consent required before sending user photos to FASHN.ai */}
      {engine === 'fashn' && (
        <label className='flex cursor-pointer items-start gap-2 rounded-lg border border-stone-300 bg-stone-50 p-2.5 text-xs text-ink'>
          <input
            id='fashn-pdpa-consent'
            type='checkbox'
            checked={fashnConsent}
            disabled={working || comparing}
            onChange={e => setFashnConsent(e.target.checked)}
            className='mt-0.5 h-4 w-4 shrink-0 accent-[#1F2A24]'
          />
          <span>
            {uiLang === 'ms'
              ? 'Hantar foto saya ke FASHN.ai untuk cuba pakai premium (base64 sahaja, tidak disimpan kekal; had 5/hari).'
              : 'Send my photo to FASHN.ai for premium try-on (base64-only, not stored permanently; max 5/day).'}
          </span>
        </label>
      )}

      <div
        className={`relative flex w-full items-center justify-center overflow-hidden rounded-xl border border-ink/10 bg-[#edeae3] p-4 ${frameClassName}`}
        aria-live='polite'
        aria-busy={working}
      >
        {entry?.status === 'success' ? (
          <img
            src={entry.result.resultImageDataUrl}
            alt={`AI try-on photo of ${entry.outfitName}`}
            className='h-full w-full object-contain'
            data-testid='ai-tryon-result-img'
            data-outfit-key={key}
          />
        ) : working ? (
          <div className='flex max-w-xs flex-col items-center gap-3 text-center text-sm' role='status' data-testid='ai-tryon-loading'>
            <span className='h-8 w-8 animate-spin rounded-full border-2 border-brand border-t-transparent motion-reduce:animate-none' />
            {entry.step && <span className='font-medium'>{entry.step}</span>}
            <span className='text-muted'>
              {usingCapturedPhoto && entry.stage === 'capturing' ? 'Using your captured photo…' : STAGE_TEXT[variant][entry.stage]}
            </span>
          </div>
        ) : entry?.status === 'error' ? (
          <div className='flex max-w-xs flex-col items-center gap-3 text-center text-sm' role='alert' data-testid='ai-tryon-error'>
            <p className='text-red-800'>{entry.message}</p>
            <Button onClick={() => void generate()} disabled={!canGenerate}>
              Try again
            </Button>
          </div>
        ) : layers.length === 0 ? (
          <p className='max-w-xs text-center text-sm text-muted'>
            Choose a top, bottom, dress or outerwear with a photo to make an AI photo.
          </p>
        ) : missingMannequinPose ? (
          <div className='flex max-w-xs flex-col items-center gap-3 text-center text-sm'>
            <p className='text-muted'>
              Capture a pose from 3D Studio first, or upload a photo of yourself.
            </p>
            {onOpen3DStudio && (
              <Button variant='secondary' onClick={onOpen3DStudio}>
                Open 3D Studio
              </Button>
            )}
          </div>
        ) : (
          <div className='flex max-w-xs flex-col items-center gap-3 text-center text-sm'>
            {usingCapturedPhoto ? (
              <p className='text-muted'>
                Your captured photo (the clean camera frame, without the overlay) is sent with{' '}
                <span className='font-medium text-ink'>{outfitName}</span> for a realistic photo.
              </p>
            ) : isCamera ? (
              <p className='text-muted'>
                {captureReady
                  ? 'Stand still, facing the camera. This takes one clean camera frame (no landmarks, no overlay) and sends it with '
                  : 'Start the live camera first. Then one clean camera frame is sent with '}
                <span className='font-medium text-ink'>{outfitName}</span> for a realistic photo.
              </p>
            ) : (
              <p className='text-muted'>
                No AI photo for this outfit yet. Generate a visual try-on wearing{' '}
                <span className='font-medium text-ink'>{outfitName}</span>.
              </p>
            )}
            <Button
              onClick={() => void generate()}
              disabled={!canGenerate}
              data-testid={isCamera ? 'capture-generate-btn' : 'generate-ai-tryon-btn'}
            >
              {generateLabel}
            </Button>
            {fashnNeedsConsent && (
              <p className='text-[11px] text-amber-800'>
                {uiLang === 'ms'
                  ? 'Tandakan persetujuan FASHN.ai di atas untuk meneruskan.'
                  : 'Tick FASHN.ai photo consent above to continue.'}
              </p>
            )}
          </div>
        )}
      </div>

      {needsRights.map(item => (
        <label
          key={item.id}
          className='flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900'
        >
          <input
            type='checkbox'
            className='mt-0.5 h-4 w-4 shrink-0'
            checked={false}
            disabled={working}
            onChange={() => confirmRights(item.id)}
          />
          <span>
            The team has the right to use the photo of <span className='font-medium'>{item.name}</span> (owner consent,
            or our own photo or edit). It is sent to the try-on engine for this photo.
          </span>
        </label>
      ))}

      <div className='flex flex-wrap items-center gap-2'>
        {entry?.status === 'success' && (
          <>
            <Button variant='secondary' onClick={() => void generate()} disabled={!canGenerate}>
              {isCamera && !usingCapturedPhoto ? 'Capture again & generate' : 'Generate again'}
            </Button>
            <a
              href={entry.result.resultImageDataUrl}
              download={`fitsync-${entry.outfitName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`}
              className='rounded-lg border border-ink/20 px-4 py-2 text-sm font-semibold hover:bg-ink/5'
            >
              Download photo
            </a>
          </>
        )}
        {engine === 'fashn' && layers.length > 0 && (
          <Button
            variant='secondary'
            onClick={() => void runCompare()}
            disabled={!fashnConsent || working || comparing || needsRights.length > 0}
          >
            {comparing ? 'Comparing…' : 'Compare CatVTON vs FASHN'}
          </Button>
        )}
        {working && (
          <Button variant='secondary' onClick={() => cancelTryOnRun(key)}>
            Cancel
          </Button>
        )}
        {import.meta.env.DEV && engine === 'catvton' && (
          <label className='flex items-center gap-1.5 text-xs text-muted'>
            <input type='checkbox' checked={simulateError} onChange={e => setSimulateError(e.target.checked)} />
            Simulate an error (dev only)
          </label>
        )}
      </div>

      {compareError && (
        <p className='rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800' role='alert'>
          {compareError}
        </p>
      )}

      {compareResult && (
        <div className='space-y-2 rounded-xl border border-ink/15 bg-stone-50 p-3'>
          <div className='flex items-center justify-between text-xs font-semibold text-ink'>
            <span>Side-by-Side Comparison ({compareResult.category})</span>
            <button type='button' onClick={() => setCompareResult(null)} className='text-muted hover:text-ink'>
              Close
            </button>
          </div>
          <div className='grid grid-cols-2 gap-2'>
            <div className='space-y-1 rounded-lg border border-ink/10 bg-white p-2'>
              <p className='text-[11px] font-semibold text-ink'>
                CatVTON (free){compareResult.catvton ? ` · ${(compareResult.catvton.latency_ms / 1000).toFixed(1)}s` : ''}
              </p>
              {compareResult.catvton ? (
                <img
                  src={compareResult.catvton.result_image_base64}
                  alt='CatVTON result'
                  className='aspect-[3/4] w-full rounded object-contain bg-[#edeae3]'
                />
              ) : (
                <p className='text-[11px] text-rose-700'>{compareResult.catvton_error || 'Unavailable'}</p>
              )}
            </div>
            <div className='space-y-1 rounded-lg border border-ink/10 bg-white p-2'>
              <p className='text-[11px] font-semibold text-ink'>
                FASHN{compareResult.fashn ? ` · ${(compareResult.fashn.latency_ms / 1000).toFixed(1)}s` : ''}
              </p>
              {compareResult.fashn ? (
                <img
                  src={compareResult.fashn.result_image_base64}
                  alt='FASHN result'
                  className='aspect-[3/4] w-full rounded object-contain bg-[#edeae3]'
                />
              ) : (
                <p className='text-[11px] text-rose-700'>{compareResult.fashn_error || 'Unavailable'}</p>
              )}
            </div>
          </div>
        </div>
      )}

      <p className='text-xs text-muted'>
        {layers.length > 1
          ? `Dressed in ${layers.length} steps (${layers.map(l => l.name).join(', then ')}).`
          : 'Single garment run.'}{' '}
        A visual preview only; it does not show how the garment fits or which size to buy.
        {effectiveSource === 'human_photo' && ' Your photo is only sent when you press the button and is not saved by FitSync.'}
        {skipped.length > 0 && ` Not in the photo: ${skipped.map(c => `${c.item.name} (${c.reason})`).join(', ')}.`}
        {entry?.status === 'success' && ` Took ${(entry.result.metrics.totalMs / 1000).toFixed(1)} s.`}
      </p>
    </section>
  )
}
