import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BodyProfile, ClothingItem } from '../../types'
import { useLiveCamera } from '../liveTryOn/useLiveCamera'
import { BodyTracker, trackingMessage } from '../liveTryOn/bodyTracker'
import { GestureTrigger, topGesture, type GestureSample } from '../liveTryOn/gestureTrigger'
import { captureCleanFrame } from '../liveTryOn/liveCapture'
import { SKELETON, landmarkScore, toStage, type LandmarkLike, type StageView } from '../liveTryOn/poseMath'
import type { GestureRecognizer, PoseLandmarker } from '../liveTryOn/poseLandmarker'
import { analyzeOutfit, fetchAnalysisImageDataUrl, type FashionAnalysisResponse } from '../fashionAnalysis/fashionService'
import OutfitAnalysisSummary from '../fashionAnalysis/OutfitAnalysisSummary'
import { cameraOptions, loadSavedCamera, saveCamera } from './cameraChoice'
import { CaptureReadiness, type ReadinessState } from './captureReadiness'
import { BLUR_THRESHOLD, sharpnessOfDataUrl } from './frameQuality'
import { OCCASION_PRESETS } from './occasions'

export interface WebcamDetectPanelProps {
  /** Current person photo, shared with AI Try-On and Analysis. */
  photoUrl: string | null
  onPhotoChange: (url: string | null) => void
  wardrobe: ClothingItem[]
  bodyProfile: BodyProfile
  analysis: FashionAnalysisResponse | null
  onAnalysisReady: (res: FashionAnalysisResponse, imageDataUrl: string | null) => void
  onOpenAnalysisTab: () => void
  /** "Try outfit on this photo": open AI Try-On with this photo. */
  onTryOnPhoto: (photoUrl: string) => void
}

const POSE_INTERVAL_MS = 66
const GESTURE_INTERVAL_MS = 150
/** Bright enough to read on camera footage (the studio pine disappears on dark video). */
const LINE_READY = 'rgba(52, 211, 153, 0.95)'
const LINE_WAIT = 'rgba(251, 191, 36, 0.9)'

type ModelLoad = 'loading' | 'ready' | 'error'
type Notice = { kind: 'blurry' } | { kind: 'error'; message: string } | null

/** Stable key so React re-renders only when the visible tip changes. */
function stateKey(s: ReadinessState): string {
  switch (s.phase) {
    case 'not_ready':
      return `n:${s.issue}`
    case 'steadying':
      return `s:${Math.floor(s.progress * 10)}`
    case 'countdown':
      return `c:${s.left}`
    default:
      return s.phase
  }
}

function tipFor(s: ReadinessState, gestureOn: boolean): string {
  switch (s.phase) {
    case 'not_ready':
      if (s.issue === 'turn_to_camera') return 'Turn to face the camera.'
      return trackingMessage(s.issue) ?? 'Looking for you…'
    case 'ready':
      return gestureOn ? 'Ready ✓ — press Capture or show ✌️' : 'Ready ✓ — press Capture'
    case 'steadying':
      return 'Hold still…'
    case 'countdown':
      return 'Hold your pose…'
    default:
      return ''
  }
}

export default function WebcamDetectPanel({
  photoUrl,
  onPhotoChange,
  wardrobe,
  bodyProfile,
  analysis,
  onAnalysisReady,
  onOpenAnalysisTab,
  onTryOnPhoto,
}: WebcamDetectPanelProps) {
  const camera = useLiveCamera()
  const stream = camera.state.status === 'live' ? camera.state.stream : null
  const live = stream !== null
  const cameras = useMemo(() => cameraOptions(camera.devices), [camera.devices])
  const activeCamera = camera.state.status === 'live' ? camera.state.deviceId : ''

  const [occasion, setOccasion] = useState<string>(OCCASION_PRESETS[0])
  const [autoCapture, setAutoCapture] = useState(true)
  const [gestureOn, setGestureOn] = useState(true)
  const [poseLoad, setPoseLoad] = useState<ModelLoad>('loading')
  const [readinessUi, setReadinessUi] = useState<ReadinessState>({ phase: 'not_ready', issue: null })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [analysedPhoto, setAnalysedPhoto] = useState<string | null>(null)

  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)
  const [readiness] = useState(() => new CaptureReadiness())
  const [trigger] = useState(() => new GestureTrigger())
  const settingsRef = useRef({ autoCapture, gestureOn })
  const captureRef = useRef<() => void>(() => {})

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    settingsRef.current = { autoCapture, gestureOn }
  }, [autoCapture, gestureOn])

  // A photo on screen (taken here, uploaded, or kept from another tab) pauses the live checks.
  const reviewing = photoUrl !== null
  useEffect(() => {
    readiness.setPaused(reviewing)
    trigger.setPaused(reviewing)
  }, [readiness, trigger, reviewing])

  // ---- Analysis of a frame (taken or uploaded) ----
  const runAnalysis = useCallback(
    async (file: Blob, previewUrl: string) => {
      setNotice(null)
      setBusy(true)
      try {
        const res = await analyzeOutfit({ file, occasion, wardrobe, bodyProfile })
        const stored = (await fetchAnalysisImageDataUrl(res.session_id)) ?? previewUrl
        // The parent keeps the result even if the user already switched tabs.
        onAnalysisReady(res, stored)
        if (mountedRef.current) setAnalysedPhoto(previewUrl)
      } catch (err) {
        if (!mountedRef.current) return
        setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'The photo could not be analysed. Try again.' })
      } finally {
        if (mountedRef.current) setBusy(false)
      }
    },
    [occasion, wardrobe, bodyProfile, onAnalysisReady]
  )

  const analyseDataUrl = useCallback(
    async (url: string) => {
      const file = await (await fetch(url)).blob()
      await runAnalysis(file, url)
    },
    [runAnalysis]
  )

  const capture = useCallback(async () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    const url = captureCleanFrame(video, true)
    readiness.setPaused(true)
    trigger.startCooldown(performance.now())
    onPhotoChange(url)
    setAnalysedPhoto(null)
    const sharpness = await sharpnessOfDataUrl(url).catch(() => Number.POSITIVE_INFINITY)
    if (!mountedRef.current) return
    if (sharpness < BLUR_THRESHOLD) {
      setNotice({ kind: 'blurry' })
      return
    }
    await analyseDataUrl(url)
  }, [readiness, trigger, onPhotoChange, analyseDataUrl])

  useEffect(() => {
    captureRef.current = () => void capture()
  }, [capture])

  // ---- Live loop: pose and hand checks on the webcam video ----
  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!stream || !video) return
    video.srcObject = stream
    void video.play().catch(() => {
      // Muted inline video may autoplay after the click that started the camera.
    })

    let disposed = false
    let raf = 0
    let landmarker: PoseLandmarker | null = null
    let recognizer: GestureRecognizer | null = null
    const tracker = new BodyTracker()
    let lastPoseAt = 0
    let lastGestureAt = 0
    let lastTimestamp = 0
    let reported = ''
    readiness.reset()
    trigger.reset()

    const stageView = (): StageView | null => {
      const stage = stageRef.current
      if (!stage || !video.videoWidth) return null
      return { videoWidth: video.videoWidth, videoHeight: video.videoHeight, width: stage.clientWidth, height: stage.clientHeight, mirror: true }
    }

    const draw = (view: StageView, landmarks: LandmarkLike[] | undefined, good: boolean) => {
      if (!canvas) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.round(view.width * dpr)
      const h = Math.round(view.height * dpr)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, view.width, view.height)
      if (!landmarks) return
      const pts = landmarks.map(lm => toStage(lm, view))
      ctx.lineWidth = 4
      ctx.lineCap = 'round'
      ctx.strokeStyle = good ? LINE_READY : LINE_WAIT
      for (const [a, b] of SKELETON) {
        if (landmarkScore(landmarks[a]) < 0.5 || landmarkScore(landmarks[b]) < 0.5) continue
        ctx.beginPath()
        ctx.moveTo(pts[a].x, pts[a].y)
        ctx.lineTo(pts[b].x, pts[b].y)
        ctx.stroke()
      }
    }

    const nextTimestamp = (now: number) => (lastTimestamp = Math.max(now, lastTimestamp + 1))

    const runPose = (now: number) => {
      const view = stageView()
      if (!view || !landmarker) return
      lastPoseAt = now
      let landmarks: LandmarkLike[] | undefined
      try {
        landmarks = landmarker.detectForVideo(video, nextTimestamp(now)).landmarks[0]
      } catch (err) {
        console.error('Pose detection failed for a frame', err)
        return
      }
      const { body, issue } = tracker.update(landmarks, view, now)
      const state = readiness.update({ now, issue, body, autoEnabled: settingsRef.current.autoCapture })
      const good = state.phase === 'ready' || state.phase === 'steadying' || state.phase === 'countdown'
      draw(view, state.phase === 'paused' ? undefined : landmarks, good)
      report(state)
    }

    const runGesture = (now: number) => {
      if (!recognizer) return
      lastGestureAt = now
      let sample: GestureSample
      try {
        const result = recognizer.recognizeForVideo(video, nextTimestamp(now))
        sample = result.landmarks[0] ? topGesture(result.gestures) : { gesture: null, score: 0 }
      } catch (err) {
        console.error('Gesture recognition failed for a frame', err)
        return
      }
      const { fired } = trigger.update(now, sample)
      if (fired) readiness.startCountdown(now)
    }

    const report = (state: ReadinessState) => {
      if (state.phase === 'fire') captureRef.current()
      const key = stateKey(state)
      if (key !== reported) {
        reported = key
        setReadinessUi(state)
      }
    }

    // Without body tracking (still loading, or failed) a Capture or ✌️ countdown runs on the clock alone.
    const runClock = (now: number) => {
      lastPoseAt = now
      report(readiness.update({ now, issue: null, body: null, autoEnabled: false }))
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (video.readyState < 2 || !video.videoWidth) return
      if (landmarker === null && now - lastPoseAt >= POSE_INTERVAL_MS) runClock(now)
      const poseDue = landmarker !== null && now - lastPoseAt >= POSE_INTERVAL_MS
      const gestureDue = recognizer !== null && settingsRef.current.gestureOn && now - lastGestureAt >= GESTURE_INTERVAL_MS
      // One model per animation frame keeps the page smooth.
      if (poseDue && (!gestureDue || lastPoseAt <= lastGestureAt)) runPose(now)
      else if (gestureDue) runGesture(now)
    }
    raf = requestAnimationFrame(tick)

    const models = import('../liveTryOn/poseLandmarker')
    models
      .then(m => m.createPoseLandmarker())
      .then(created => {
        if (disposed) return created.landmarker.close()
        landmarker = created.landmarker
        setPoseLoad('ready')
      })
      .catch(err => {
        console.error('Could not start MediaPipe Pose Landmarker', err)
        if (!disposed) setPoseLoad('error')
      })
    models
      .then(m => m.createGestureRecognizer())
      .then(created => {
        if (disposed) return created.recognizer.close()
        recognizer = created.recognizer
      })
      .catch(err => console.error('Could not start the hand gesture recognizer', err))

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      landmarker?.close()
      recognizer?.close()
      landmarker = null
      recognizer = null
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
      if (video.srcObject === stream) video.srcObject = null
      if (mountedRef.current) setReadinessUi({ phase: 'not_ready', issue: null })
    }
  }, [stream, readiness, trigger])

  // Esc cancels a running countdown.
  const counting = live && !reviewing && readinessUi.phase === 'countdown'
  useEffect(() => {
    if (!counting) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') readiness.cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [counting, readiness])

  function retake() {
    setNotice(null)
    setAnalysedPhoto(null)
    onPhotoChange(null)
    readiness.reset()
    trigger.startCooldown(performance.now())
  }

  function stopCamera() {
    readiness.cancel()
    camera.stop()
  }

  function chooseCamera(deviceId: string) {
    saveCamera(deviceId)
    readiness.cancel()
    void camera.start('user', deviceId)
  }

  async function handleUpload(file: File) {
    const url = URL.createObjectURL(file)
    readiness.setPaused(true)
    onPhotoChange(url)
    setAnalysedPhoto(null)
    await runAnalysis(file, url)
  }

  const chip = reviewing ? 'Photo taken' : live ? 'Live' : 'Off'
  const tip =
    !live || reviewing
      ? null
      : poseLoad === 'loading'
        ? 'Loading body tracking…'
        : poseLoad === 'error'
          ? 'Body tracking could not load. Use Capture or Upload photo.'
          : tipFor(readinessUi, gestureOn)
  const tipGood = readinessUi.phase !== 'not_ready' && poseLoad === 'ready'

  return (
    <div className='grid items-start gap-5 lg:grid-cols-12'>
      <section className='studio-panel space-y-4 p-4 sm:p-5 lg:col-span-7' aria-labelledby='webcam-heading'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 id='webcam-heading' className='text-[0.95rem] font-semibold tracking-[-0.01em] text-[var(--studio-ink)]'>
            Webcam
          </h2>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${live && !reviewing ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-100 text-stone-600'}`}
            data-testid='webcam-chip'
          >
            {chip}
          </span>
        </div>

        <div
          ref={stageRef}
          className='relative mx-auto aspect-[3/4] w-full overflow-hidden rounded-xl bg-[var(--studio-ink)]'
          style={{ maxWidth: 'min(460px, calc((100dvh - 7rem) * 0.75))' }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`absolute inset-0 h-full w-full object-cover ${live && !reviewing ? '' : 'invisible'}`}
            style={{ transform: 'scaleX(-1)' }}
            data-testid='webcam-video'
          />
          <canvas ref={canvasRef} className='pointer-events-none absolute inset-0 h-full w-full' aria-hidden='true' />

          {reviewing && photoUrl && (
            <img src={photoUrl} alt='Your captured photo' className='absolute inset-0 h-full w-full object-cover' data-testid='webcam-photo' />
          )}

          {!live && !reviewing && (
            <div className='absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center text-white'>
              <p className='max-w-xs text-sm text-white/85'>Stand about 2 m back, full body in view, in good light.</p>
              <button
                type='button'
                className='studio-btn-primary px-4 py-2.5 text-sm'
                onClick={() => void camera.start('user', loadSavedCamera() ?? undefined)}
                disabled={camera.state.status === 'starting'}
                data-testid='webcam-start-btn'
              >
                {camera.state.status === 'starting' ? 'Waiting for camera permission…' : 'Start webcam'}
              </button>
              {camera.state.status === 'error' && (
                <p className='max-w-xs rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800' role='alert' data-testid='webcam-camera-error'>
                  {camera.state.message}
                </p>
              )}
            </div>
          )}

          {tip && (
            <div
              className={`absolute inset-x-3 top-3 rounded-lg px-3 py-1.5 text-center text-xs font-medium backdrop-blur ${
                tipGood ? 'bg-emerald-600/90 text-white' : 'bg-amber-100/95 text-amber-950'
              }`}
            >
              <p role='status' aria-live='polite' data-testid='webcam-tip'>
                {tip}
              </p>
              {readinessUi.phase === 'steadying' && (
                <div className='mt-1 h-1 w-full overflow-hidden rounded-full bg-white/40'>
                  <div className='h-full rounded-full bg-white' style={{ width: `${Math.round(readinessUi.progress * 100)}%` }} />
                </div>
              )}
            </div>
          )}

          {counting && readinessUi.phase === 'countdown' && (
            <div className='absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/20'>
              <span className='text-8xl font-bold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)]' aria-live='assertive' data-testid='webcam-countdown'>
                {readinessUi.left}
              </span>
              <button type='button' className='studio-btn-secondary px-3 py-1.5 text-xs' onClick={() => readiness.cancel()}>
                Cancel (Esc)
              </button>
            </div>
          )}

          {busy && (
            <p className='absolute inset-x-3 bottom-3 rounded-lg bg-white/95 px-3 py-2 text-center text-xs font-medium text-[var(--studio-ink)]' role='status'>
              Finding your clothes…
            </p>
          )}
        </div>

        {notice?.kind === 'blurry' && (
          <div className='flex flex-wrap items-center justify-between gap-2 border-l-2 border-amber-500 bg-amber-50/70 px-3 py-2 text-xs text-amber-950' role='alert'>
            <span>Photo looks blurry — Retake?</span>
            <span className='flex gap-2'>
              <button type='button' className='studio-btn-primary px-3 py-1.5 text-xs' onClick={retake}>
                Retake
              </button>
              <button type='button' className='studio-btn-secondary px-3 py-1.5 text-xs' onClick={() => photoUrl && void analyseDataUrl(photoUrl)}>
                Analyse anyway
              </button>
            </span>
          </div>
        )}
        {notice?.kind === 'error' && (
          <p className='border-l-2 border-red-600 bg-red-50/70 px-3 py-2 text-xs text-red-900' role='alert'>
            {notice.message}
          </p>
        )}
        {analysis && analysis.quality_warnings.length > 0 && analysedPhoto && (
          <div className='space-y-1 border-l-2 border-amber-500 bg-amber-50/70 px-3 py-2 text-xs text-amber-950'>
            <p className='font-semibold'>Image quality notice</p>
            {analysis.quality_warnings.map((w, i) => (
              <p key={`${w.code}-${i}`}>• {w.message}</p>
            ))}
          </div>
        )}

        <div className='flex flex-wrap items-center gap-x-4 gap-y-2 text-xs'>
          {live && cameras.length > 1 && (
            <label className='flex items-center gap-2'>
              <span className='font-medium text-[var(--studio-muted)]'>Camera</span>
              <select
                value={activeCamera}
                onChange={e => chooseCamera(e.target.value)}
                disabled={counting || busy}
                className='studio-btn-secondary max-w-[14rem] truncate px-2.5 py-1.5 text-xs'
                data-testid='webcam-camera-select'
              >
                {cameras.map(c => (
                  <option key={c.deviceId} value={c.deviceId}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className='flex items-center gap-2'>
            <span className='font-medium text-[var(--studio-muted)]'>Occasion</span>
            <select value={occasion} onChange={e => setOccasion(e.target.value)} className='studio-btn-secondary px-2.5 py-1.5 text-xs'>
              {OCCASION_PRESETS.map(o => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <label className='flex items-center gap-1.5 text-[var(--studio-muted)]'>
            <input type='checkbox' checked={autoCapture} onChange={e => setAutoCapture(e.target.checked)} className='h-3.5 w-3.5 accent-[var(--studio-pine)]' data-testid='webcam-auto-toggle' />
            Auto capture
          </label>
          <label className='flex items-center gap-1.5 text-[var(--studio-muted)]'>
            <input type='checkbox' checked={gestureOn} onChange={e => setGestureOn(e.target.checked)} className='h-3.5 w-3.5 accent-[var(--studio-pine)]' />
            Hand gesture ✌️
          </label>
        </div>

        <div className='flex flex-wrap gap-2'>
          {live && !reviewing && (
            <button
              type='button'
              className='studio-btn-primary flex-1 px-4 py-3 text-sm'
              disabled={counting || busy}
              onClick={() => readiness.startCountdown(performance.now())}
              data-testid='webcam-capture-btn'
            >
              Capture (3 s)
            </button>
          )}
          {reviewing && (
            <button type='button' className='studio-btn-secondary px-4 py-3 text-sm' disabled={busy} onClick={retake} data-testid='webcam-retake-btn'>
              Retake
            </button>
          )}
          {reviewing && analysedPhoto && !busy && (
            <button type='button' className='studio-btn-primary flex-1 px-4 py-3 text-sm' onClick={() => onTryOnPhoto(analysedPhoto)} data-testid='webcam-tryon-btn'>
              Try outfit on this photo
            </button>
          )}
          <button type='button' className='studio-btn-secondary px-4 py-3 text-sm' disabled={busy} onClick={() => fileInputRef.current?.click()}>
            Upload photo
          </button>
          {live && (
            <button type='button' className='studio-btn-secondary px-4 py-3 text-sm' onClick={stopCamera} data-testid='webcam-stop-btn'>
              Stop camera
            </button>
          )}
          <input
            ref={fileInputRef}
            type='file'
            accept='image/jpeg,image/png,image/webp'
            className='hidden'
            onChange={e => {
              const f = e.target.files?.[0]
              if (f) void handleUpload(f)
              e.target.value = ''
            }}
          />
        </div>

        <p className='text-xs text-[var(--studio-muted)]'>
          The live checks run in this browser. Only the photo you take or upload is sent for analysis, and you can delete it in the Analysis tab.
        </p>
      </section>

      <OutfitAnalysisSummary
        analysis={analysis}
        emptyText='Stand in front of the webcam. When you are in position, FitSync takes the photo and finds the clothes you are wearing.'
        onOpenAnalysisTab={onOpenAnalysisTab}
        idPrefix='webcam'
      />
    </div>
  )
}
