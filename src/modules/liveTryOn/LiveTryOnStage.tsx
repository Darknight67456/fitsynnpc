import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button'
import type { ClothingItem } from '../../types'
import { useLiveCamera } from './useLiveCamera'
import { loadSavedCamera } from '../webcam/cameraChoice'
import { useGarmentOverlays } from './garmentAssets'
import { SKELETON, landmarkScore, overlayOrder, toStage, type LandmarkLike, type StageView } from './poseMath'
import { BodyTracker, trackingMessage, type BodyFrame, type TrackingIssue } from './bodyTracker'
import { renderOutfit, type OutfitLayer } from './garmentWarp'
import { GESTURE_TRIGGER, GestureTrigger, topGesture, type GestureSample, type TriggerStatus } from './gestureTrigger'
import { captureCleanFrame, composeShot, type LiveShot } from './liveCapture'
import GarmentOverlayList from './GarmentOverlayList'
import type { GestureRecognizer, PoseLandmarker } from './poseLandmarker'

/** Returns a clean camera frame (no landmarks, no overlay) as a 768x1024 JPEG data URL. */
export type CameraCaptureFn = () => Promise<string>

interface LiveTryOnStageProps {
  /** The outfit chosen in the fitting room (same catalog and wardrobe as the Mannequin view). */
  garments: ClothingItem[]
  onRegisterCapture: (capture: CameraCaptureFn | null) => void
  onLiveChange?: (live: boolean) => void
  /** A photo was captured (its clean frame, for CatVTON) or discarded (null). */
  onShotChange?: (cleanFrame: string | null) => void
  /** The user chose "Generate Realistic Fit" for the captured photo. */
  onRequestRealisticFit?: (cleanFrame: string) => void
}

const COUNTDOWN_MS = 3000
/** Hand landmarks (21 points) drawn on the debug layer. */
const HAND_BONES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
]

/** Fewer inferences on phones and small screens keeps them cool and responsive. */
function isLowPower(): boolean {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches
  const lowCores = (navigator.hardwareConcurrency ?? 8) <= 4
  return Boolean(coarse || lowCores || window.innerWidth < 768)
}

/** Sizes a canvas to its CSS box at the device pixel ratio (capped at 2) and returns the context. */
function fitCanvas(canvas: HTMLCanvasElement, width: number, height: number) {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.max(1, Math.round(width * dpr))
  const h = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  return ctx
}

/** Coarse key so React only re-renders when the gesture feedback visibly changes. */
function statusKey(s: TriggerStatus): string {
  switch (s.phase) {
    case 'holding':
      return `holding:${Math.floor(s.progress * 20)}`
    case 'cooldown':
      return `cooldown:${Math.ceil(s.remainingMs / 1000)}`
    case 'hand':
      return `hand:${s.gesture}:${Math.round(s.score * 20)}`
    default:
      return s.phase
  }
}

type TaskLoad = { stream: MediaStream | null; status: 'loading' | 'ready' | 'error' }
type Tracking = { stream: MediaStream | null; issue: TrackingIssue | null; tracked: boolean; hipsEstimated: boolean }

/** Live numbers for performance checks (dev builds only, read from the console). */
interface LiveStats {
  poseFps: number
  poseMs: number
  gestureMs: number
  renderMs: number
  gestureIntervalMs: number
  delegate: string
}
type GestureUi = { stream: MediaStream | null; status: TriggerStatus | null }
type Countdown = { stream: MediaStream; source: 'gesture' | 'button'; endsAt: number; left: number }

export default function LiveTryOnStage({
  garments,
  onRegisterCapture,
  onLiveChange,
  onShotChange,
  onRequestRealisticFit,
}: LiveTryOnStageProps) {
  const camera = useLiveCamera()
  const stream = camera.state.status === 'live' ? camera.state.stream : null
  const live = stream !== null

  // Mirrored like a mirror for the front camera, true-to-life for the back one, unless the user changes it.
  const facing = camera.state.status === 'live' ? camera.state.facing : 'user'
  const [mirrorChoice, setMirrorChoice] = useState<{ facing: string; value: boolean } | null>(null)
  const mirror = mirrorChoice?.facing === facing ? mirrorChoice.value : facing === 'user'
  const setMirror = (value: boolean) => setMirrorChoice({ facing, value })
  const [showLandmarks, setShowLandmarks] = useState(false)
  const [showOverlay, setShowOverlay] = useState(true)
  const [gestureEnabled, setGestureEnabled] = useState(true)
  const [poseLoad, setPoseLoad] = useState<TaskLoad>({ stream: null, status: 'loading' })
  const [gestureLoad, setGestureLoad] = useState<TaskLoad>({ stream: null, status: 'loading' })
  const [tracking, setTracking] = useState<Tracking>({ stream: null, issue: null, tracked: false, hipsEstimated: false })
  const [gestureUi, setGestureUi] = useState<GestureUi>({ stream: null, status: null })
  const [countdown, setCountdown] = useState<Countdown | null>(null)
  const [shot, setShot] = useState<LiveShot | null>(null)
  const [previewView, setPreviewView] = useState<'outfit' | 'clean'>('outfit')
  const [flashKey, setFlashKey] = useState(0)
  const [captureError, setCaptureError] = useState('')

  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const debugRef = useRef<HTMLCanvasElement>(null)

  const ordered = useMemo(() => overlayOrder(garments), [garments])
  const { states: overlayStates, makeCutout } = useGarmentOverlays(ordered)

  // The animation loop reads the latest settings through refs instead of restarting.
  const settingsRef = useRef({ mirror, showLandmarks, showOverlay })
  const layersRef = useRef<OutfitLayer[]>([])
  /** Body the overlay was last drawn on (null while hidden), for the outfit screenshot. */
  const shownBodyRef = useRef<{ body: BodyFrame; stageWidth: number; stageHeight: number } | null>(null)
  const gestureRef = useRef<{ recognizer: GestureRecognizer; lastTimestamp: number } | null>(null)
  const [trigger] = useState(() => new GestureTrigger())
  const fireRef = useRef<() => void>(() => {})

  useEffect(() => {
    settingsRef.current = { mirror, showLandmarks, showOverlay }
  }, [mirror, showLandmarks, showOverlay])
  useEffect(() => {
    layersRef.current = ordered.flatMap(item => {
      const s = overlayStates[item.id]
      return s?.status === 'ready' ? [{ item, asset: s.asset }] : []
    })
  }, [ordered, overlayStates])

  useEffect(() => {
    onLiveChange?.(live)
    // Leaving Live Try-On (unmount) turns the camera off, so report that too.
    return () => onLiveChange?.(false)
  }, [live, onLiveChange])

  const activeCountdown = countdown && countdown.stream === stream ? countdown : null

  // Gestures only arm when nothing else is going on: no countdown and no photo under review.
  useEffect(() => {
    trigger.setPaused(!gestureEnabled || activeCountdown !== null || shot !== null)
  }, [trigger, gestureEnabled, activeCountdown, shot])

  const startCountdown = useCallback(
    (source: Countdown['source']) => {
      if (!stream) return
      setCaptureError('')
      setCountdown({ stream, source, endsAt: performance.now() + COUNTDOWN_MS, left: COUNTDOWN_MS / 1000 })
    },
    [stream]
  )
  useEffect(() => {
    fireRef.current = () => startCountdown('gesture')
  }, [startCountdown])

  const cancelCountdown = useCallback(() => {
    setCountdown(null)
    // The hand may still be up: wait the cooldown before a gesture can fire again.
    trigger.startCooldown(performance.now())
  }, [trigger])

  // ---- Gesture Recognizer: only while the camera is on and hand gestures are enabled. ----
  useEffect(() => {
    if (!stream || !gestureEnabled) return
    let disposed = false
    import('./poseLandmarker')
      .then(m => m.createGestureRecognizer())
      .then(({ recognizer }) => {
        if (disposed) {
          recognizer.close()
          return
        }
        gestureRef.current = { recognizer, lastTimestamp: 0 }
        setGestureLoad({ stream, status: 'ready' })
      })
      .catch(err => {
        console.error('Could not start MediaPipe Gesture Recognizer', err)
        if (!disposed) setGestureLoad({ stream, status: 'error' })
      })
    return () => {
      disposed = true
      const g = gestureRef.current
      gestureRef.current = null
      g?.recognizer.close()
      trigger.reset()
    }
  }, [stream, gestureEnabled, trigger])

  // ---- Main loop: pose every ~40 ms, gestures more slowly, never both in the same frame. ----
  useEffect(() => {
    const video = videoRef.current
    const overlayCanvas = overlayRef.current
    const debugCanvas = debugRef.current
    if (!stream || !video) return
    video.srcObject = stream
    void video.play().catch(() => {
      // Autoplay of a muted inline video is allowed after the click that started the camera.
    })

    let disposed = false
    let raf = 0
    let landmarker: PoseLandmarker | null = null
    let delegate: 'GPU' | 'CPU' = 'GPU'
    const tracker = new BodyTracker()
    let lastLandmarks: LandmarkLike[] | undefined
    let lastBody: BodyFrame | null = null
    let lastHand: { landmarks: LandmarkLike[]; at: number } | null = null
    let renderCost = 0

    const lowPower = isLowPower()
    // Desktop starts at 30 inferences/s and drops to 24 if a pose takes too long; phones run 15.
    let poseInterval = 1000 / (lowPower ? 15 : 30)
    const gestureBaseInterval = lowPower ? 166 : 100
    let gestureInterval = gestureBaseInterval
    let poseCost = 0
    let gestureCost = 0
    let lastPoseAt = 0
    let lastGestureAt = 0
    let lastPoseVideoTime = -1
    let lastGestureVideoTime = -1
    let lastPoseTimestamp = 0
    let fpsWindowStart = performance.now()
    let fpsFrames = 0
    let fps = 0
    let reportedTracking: string | null = null
    let reportedGesture: string | null = null
    trigger.reset()

    const stageView = (): StageView | null => {
      const stage = stageRef.current
      if (!stage || !video.videoWidth) return null
      return {
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        width: stage.clientWidth,
        height: stage.clientHeight,
        mirror: settingsRef.current.mirror,
      }
    }

    const drawOverlay = (view: StageView, body: BodyFrame | null) => {
      if (!overlayCanvas) return
      const ctx = fitCanvas(overlayCanvas, view.width, view.height)
      if (!ctx) return
      ctx.clearRect(0, 0, view.width, view.height)
      if (!body || !settingsRef.current.showOverlay || layersRef.current.length === 0) return
      const t0 = performance.now()
      ctx.imageSmoothingQuality = 'high'
      renderOutfit(ctx, body, layersRef.current)
      renderCost = renderCost * 0.8 + (performance.now() - t0) * 0.2
    }

    const drawDebug = (view: StageView) => {
      if (!debugCanvas) return
      const ctx = fitCanvas(debugCanvas, view.width, view.height)
      if (!ctx) return
      ctx.clearRect(0, 0, view.width, view.height)
      if (!settingsRef.current.showLandmarks) return
      if (lastLandmarks) {
        const lms = lastLandmarks
        const pts = lms.map(lm => toStage(lm, view))
        ctx.lineWidth = 3
        for (const [a, b] of SKELETON) {
          const ok = landmarkScore(lms[a]) >= 0.5 && landmarkScore(lms[b]) >= 0.5
          ctx.strokeStyle = ok ? 'rgba(91, 61, 245, 0.9)' : 'rgba(255, 122, 89, 0.55)'
          ctx.beginPath()
          ctx.moveTo(pts[a].x, pts[a].y)
          ctx.lineTo(pts[b].x, pts[b].y)
          ctx.stroke()
        }
        for (const [i, p] of pts.entries()) {
          if (i > 0 && i < 11) continue // face points other than the nose
          const score = landmarkScore(lms[i])
          ctx.fillStyle = score >= 0.6 ? '#22c55e' : score >= 0.5 ? '#f59e0b' : '#ef4444'
          ctx.beginPath()
          ctx.arc(p.x, p.y, [11, 12, 23, 24].includes(i) ? 6 : 4, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      if (lastHand && performance.now() - lastHand.at < 400) {
        const hp = lastHand.landmarks.map(lm => toStage(lm, view))
        ctx.strokeStyle = 'rgba(255, 122, 89, 0.95)'
        ctx.lineWidth = 2
        for (const [a, b] of HAND_BONES) {
          if (!hp[a] || !hp[b]) continue
          ctx.beginPath()
          ctx.moveTo(hp[a].x, hp[a].y)
          ctx.lineTo(hp[b].x, hp[b].y)
          ctx.stroke()
        }
      }
      if (lastBody) {
        // Smoothed torso (what the garment is fitted to) and the estimated neck base.
        const b = lastBody
        ctx.save()
        ctx.strokeStyle = b.hipsEstimated ? 'rgba(255, 196, 0, 0.9)' : 'rgba(255,255,255,0.85)'
        ctx.setLineDash([6, 5])
        ctx.lineWidth = 1.5
        ctx.beginPath()
        for (const [i, p] of [b.shoulderL, b.shoulderR, b.hipR, b.hipL].entries()) {
          if (i) ctx.lineTo(p.x, p.y)
          else ctx.moveTo(p.x, p.y)
        }
        ctx.closePath()
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(b.neck.x, b.neck.y, 4, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      const gestureFps = gestureRef.current ? ` · hand ${(1000 / gestureInterval).toFixed(0)}/s` : ''
      const label = `${fps.toFixed(0)} fps · ${delegate}${lastBody ? ` · torso ${(lastBody.confidence * 100).toFixed(0)}%` : ''} · draw ${renderCost.toFixed(1)} ms${gestureFps}`
      ctx.font = '600 12px Inter, system-ui, sans-serif'
      const w = ctx.measureText(label).width + 16
      ctx.fillStyle = 'rgba(28, 27, 34, 0.75)'
      ctx.fillRect(8, view.height - 30, w, 22)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(label, 16, view.height - 15)
    }

    const runPose = (now: number) => {
      const view = stageView()
      if (!view || !landmarker) return
      lastPoseAt = now
      lastPoseVideoTime = video.currentTime
      const timestamp = Math.max(now, lastPoseTimestamp + 1)
      lastPoseTimestamp = timestamp
      const t0 = performance.now()
      try {
        lastLandmarks = landmarker.detectForVideo(video, timestamp).landmarks[0]
      } catch (err) {
        console.error('Pose detection failed for a frame', err)
        return
      }
      poseCost = poseCost * 0.8 + (performance.now() - t0) * 0.2
      if (!lowPower) poseInterval = 1000 / (poseCost > 18 ? 24 : 30)
      fpsFrames++
      if (now - fpsWindowStart >= 1000) {
        fps = (fpsFrames * 1000) / (now - fpsWindowStart)
        fpsFrames = 0
        fpsWindowStart = now
      }

      const { body, issue } = tracker.update(lastLandmarks, view, now)
      lastBody = body
      shownBodyRef.current = body ? { body, stageWidth: view.width, stageHeight: view.height } : null
      drawOverlay(view, body)
      drawDebug(view)
      if (import.meta.env.DEV) {
        const stats: LiveStats = { poseFps: fps, poseMs: poseCost, gestureMs: gestureCost, renderMs: renderCost, gestureIntervalMs: gestureInterval, delegate }
        ;(window as unknown as { __fitsyncLiveStats?: LiveStats }).__fitsyncLiveStats = stats
      }

      // Tell React only when the message changes, not on every frame.
      const tracked = body !== null
      const hipsEstimated = Boolean(body?.hipsEstimated)
      const key = `${issue}|${tracked}|${hipsEstimated}`
      if (key !== reportedTracking) {
        reportedTracking = key
        setTracking({ stream, issue, tracked, hipsEstimated })
      }
    }

    const runGesture = (now: number) => {
      const g = gestureRef.current
      if (!g) return
      lastGestureAt = now
      lastGestureVideoTime = video.currentTime
      const timestamp = Math.max(now, g.lastTimestamp + 1)
      g.lastTimestamp = timestamp
      const t0 = performance.now()
      let sample: GestureSample
      try {
        const result = g.recognizer.recognizeForVideo(video, timestamp)
        const hand = result.landmarks[0]
        lastHand = hand ? { landmarks: hand, at: now } : null
        sample = hand ? topGesture(result.gestures) : { gesture: null, score: 0 }
        if (hand && sample.gesture === null) sample = { gesture: 'None', score: 0 }
      } catch (err) {
        console.error('Gesture recognition failed for a frame', err)
        return
      }
      // Adaptive throttle: slow gesture checks down when inference gets expensive.
      gestureCost = gestureCost * 0.8 + (performance.now() - t0) * 0.2
      if (gestureCost > 30 || poseCost > 40) gestureInterval = Math.min(400, gestureInterval * 1.25)
      else if (gestureCost < 15) gestureInterval = Math.max(gestureBaseInterval, gestureInterval * 0.9)

      const { status, fired } = trigger.update(now, sample)
      if (fired) fireRef.current()
      const key = statusKey(status)
      if (key !== reportedGesture) {
        reportedGesture = key
        setGestureUi({ stream, status })
      }
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (video.readyState < 2 || !video.videoWidth) return
      const poseDue = landmarker !== null && now - lastPoseAt >= poseInterval && video.currentTime !== lastPoseVideoTime
      const gestureDue =
        gestureRef.current !== null && now - lastGestureAt >= gestureInterval && video.currentTime !== lastGestureVideoTime
      // One inference per animation frame keeps the page smooth; the task that waited longest goes first.
      if (poseDue && (!gestureDue || lastPoseAt <= lastGestureAt)) runPose(now)
      else if (gestureDue) runGesture(now)
    }
    raf = requestAnimationFrame(tick)

    import('./poseLandmarker')
      .then(m => m.createPoseLandmarker())
      .then(created => {
        if (disposed) {
          created.landmarker.close()
          return
        }
        landmarker = created.landmarker
        delegate = created.delegate
        setPoseLoad({ stream, status: 'ready' })
      })
      .catch(err => {
        console.error('Could not start MediaPipe Pose Landmarker', err)
        if (!disposed) setPoseLoad({ stream, status: 'error' })
      })

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      landmarker?.close()
      landmarker = null
      shownBodyRef.current = null
      for (const c of [overlayCanvas, debugCanvas]) c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
      if (video.srcObject === stream) video.srcObject = null
    }
  }, [stream, trigger])

  // ---- Capture ----
  const takeShot = useCallback((): LiveShot => {
    const video = videoRef.current
    if (!video) throw new Error('Start the live camera first, then capture again.')
    return composeShot({
      video,
      mirror: settingsRef.current.mirror,
      overlay: settingsRef.current.showOverlay ? shownBodyRef.current : null,
      layers: layersRef.current,
    })
  }, [])

  // Countdown: ticks the big number, then takes the photo. Cancelled by the button, Esc, or stopping the camera.
  const countdownEndsAt = activeCountdown?.endsAt ?? null
  useEffect(() => {
    if (countdownEndsAt === null) return
    const id = window.setInterval(() => {
      const leftMs = countdownEndsAt - performance.now()
      if (leftMs > 0) {
        const left = Math.ceil(leftMs / 1000)
        setCountdown(c => (c && c.left !== left ? { ...c, left } : c))
        return
      }
      window.clearInterval(id)
      setCountdown(null)
      trigger.startCooldown(performance.now())
      try {
        const taken = takeShot()
        setShot(taken)
        setPreviewView('outfit')
        setFlashKey(k => k + 1)
        onShotChange?.(taken.cleanJpeg)
      } catch (err) {
        setCaptureError(err instanceof Error ? err.message : 'The photo could not be captured. Try again.')
      }
    }, 100)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelCountdown()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('keydown', onKey)
    }
  }, [countdownEndsAt, takeShot, trigger, onShotChange, cancelCountdown])

  function retake() {
    setShot(null)
    setCaptureError('')
    onShotChange?.(null)
  }

  function stopCamera() {
    setCountdown(null)
    camera.stop()
  }

  // Live clean frame for the CatVTON panel when no photo has been captured.
  const capture = useCallback<CameraCaptureFn>(async () => {
    const video = videoRef.current
    if (!live || !video || !video.videoWidth) throw new Error('Start the live camera first, then capture again.')
    return captureCleanFrame(video, settingsRef.current.mirror)
  }, [live])

  useEffect(() => {
    onRegisterCapture(live ? capture : null)
    return () => onRegisterCapture(null)
  }, [live, capture, onRegisterCapture])

  // ---- Status text ----
  const poseStatus = !live ? null : poseLoad.stream === stream ? poseLoad.status : 'loading'
  const track = tracking.stream === stream ? tracking : { issue: null, tracked: false, hipsEstimated: false }
  const overlayReady = ordered.filter(i => overlayStates[i.id]?.status === 'ready').length

  let statusText: string | null = null
  let statusTone: 'info' | 'ok' | 'warn' = 'info'
  if (poseStatus === 'loading') statusText = 'Loading body tracking…'
  else if (poseStatus === 'error') {
    statusText = 'Body tracking could not load. You can still capture a photo for the realistic fit.'
    statusTone = 'warn'
  } else if (poseStatus === 'ready') {
    if (track.tracked && track.hipsEstimated) {
      statusText = 'Hips out of view: holding the fit for a moment. Show your hips to keep it steady.'
      statusTone = 'warn'
    } else if (track.tracked) {
      statusText = overlayReady > 0 && showOverlay ? 'Body tracked · overlay on' : 'Body tracked'
      statusTone = 'ok'
    } else {
      statusText = trackingMessage(track.issue) ?? 'Looking for you…'
      statusTone = track.issue ? 'warn' : 'info'
    }
  }

  const gestureLoadStatus = !live || !gestureEnabled ? null : gestureLoad.stream === stream ? gestureLoad.status : 'loading'
  const gestureStatus = gestureUi.stream === stream ? gestureUi.status : null

  return (
    <section className='flex flex-col gap-3' aria-labelledby='live-tryon-heading' data-testid='live-tryon-stage'>
      <div className='flex items-center justify-between gap-2'>
        <h2 id='live-tryon-heading' className='font-semibold'>
          Live Try-On
        </h2>
        <span className='rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-muted'>2D overlay · approximate</span>
      </div>

      <div
        ref={stageRef}
        className='relative mx-auto aspect-[3/4] w-full overflow-hidden rounded-xl border border-ink/10 bg-ink'
        // Portrait 3:4 that also fits a landscape phone's short screen height.
        style={{ maxWidth: 'min(450px, calc((100dvh - 7rem) * 0.75))' }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 h-full w-full object-cover ${live ? '' : 'invisible'}`}
          style={mirror ? { transform: 'scaleX(-1)' } : undefined}
          data-testid='live-video'
        />
        <canvas ref={overlayRef} className='pointer-events-none absolute inset-0 h-full w-full' aria-hidden='true' data-testid='live-overlay-canvas' />
        <canvas
          ref={debugRef}
          className={`pointer-events-none absolute inset-0 h-full w-full ${showLandmarks ? '' : 'hidden'}`}
          aria-hidden='true'
          data-testid='live-debug-canvas'
        />

        {!live && (
          <div className='absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center text-white'>
            <svg viewBox='0 0 24 24' className='h-10 w-10 opacity-80' fill='none' stroke='currentColor' strokeWidth='1.6' aria-hidden='true'>
              <path d='M15 10.5 20 7v10l-5-3.5' strokeLinejoin='round' />
              <rect x='3' y='6' width='12' height='12' rx='2' />
            </svg>
            <p className='max-w-xs text-sm text-white/80'>
              See the selected clothes follow your shoulders and hips. Stand about 1.5–2 m back, facing the camera, in good light.
            </p>
            <Button onClick={() => void camera.start('user', loadSavedCamera() ?? undefined)} disabled={camera.state.status === 'starting'} data-testid='start-live-camera-btn'>
              {camera.state.status === 'starting' ? 'Waiting for camera permission…' : 'Start Live Camera'}
            </Button>
            {camera.state.status === 'error' && (
              <p className='max-w-xs rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800' role='alert' data-testid='live-camera-error'>
                {camera.state.message}
              </p>
            )}
          </div>
        )}

        {live && statusText && (
          <p
            className={`absolute inset-x-3 top-3 rounded-lg px-3 py-1.5 text-center text-xs font-medium backdrop-blur ${
              statusTone === 'ok' ? 'bg-emerald-600/85 text-white' : statusTone === 'warn' ? 'bg-amber-100/95 text-amber-900' : 'bg-ink/70 text-white'
            }`}
            role='status'
            aria-live='polite'
            data-testid='live-tracking-status'
          >
            {statusText}
          </p>
        )}

        {live && gestureLoadStatus && !activeCountdown && (
          <GestureIndicator loadStatus={gestureLoadStatus} status={gestureStatus} reviewing={shot !== null} />
        )}

        {activeCountdown && (
          <div className='absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ink/25' data-testid='capture-countdown'>
            {activeCountdown.source === 'gesture' && (
              <p className='rounded-full bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white shadow' role='status'>
                Gesture Detected!
              </p>
            )}
            <span
              key={activeCountdown.left}
              className='text-8xl font-bold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)] animate-[fitsync-pop_1s_ease-out] motion-reduce:animate-none'
              aria-live='assertive'
              data-testid='countdown-number'
            >
              {activeCountdown.left}
            </span>
            <p className='rounded-lg bg-ink/70 px-3 py-1 text-xs text-white'>You can lower your hand. Hold your pose…</p>
            <Button variant='secondary' className='px-3 py-1.5 text-xs' onClick={cancelCountdown} data-testid='cancel-countdown-btn'>
              Cancel (Esc)
            </Button>
          </div>
        )}

        {flashKey > 0 && (
          <div
            key={flashKey}
            className='pointer-events-none absolute inset-0 bg-white opacity-0 animate-[fitsync-flash_700ms_ease-out_forwards] motion-reduce:hidden'
            aria-hidden='true'
            data-testid='capture-flash'
          />
        )}
      </div>

      {live && (
        <div className='flex flex-wrap items-center gap-2'>
          <Button onClick={() => startCountdown('button')} disabled={activeCountdown !== null} data-testid='manual-capture-btn'>
            Capture photo (3 s)
          </Button>
          <Button variant='secondary' onClick={stopCamera} data-testid='stop-live-camera-btn'>
            Stop camera
          </Button>
          {camera.canSwitch && (
            <Button variant='secondary' onClick={camera.switchCamera}>
              Switch camera
            </Button>
          )}
          <label className='flex items-center gap-1.5 text-sm'>
            <input type='checkbox' checked={gestureEnabled} onChange={e => setGestureEnabled(e.target.checked)} data-testid='gesture-toggle' />
            Hand gesture capture ✌️
          </label>
          <label className='flex items-center gap-1.5 text-sm'>
            <input type='checkbox' checked={mirror} onChange={e => setMirror(e.target.checked)} />
            Mirror view
          </label>
          <label className='flex items-center gap-1.5 text-sm'>
            <input type='checkbox' checked={showOverlay} onChange={e => setShowOverlay(e.target.checked)} />
            Garment overlay
          </label>
          <label className='flex items-center gap-1.5 text-sm'>
            <input type='checkbox' checked={showLandmarks} onChange={e => setShowLandmarks(e.target.checked)} data-testid='show-landmarks-toggle' />
            Show landmarks
          </label>
        </div>
      )}

      {captureError && (
        <p className='rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800' role='alert'>
          {captureError}
        </p>
      )}

      {shot && (
        <ShotPreview
          shot={shot}
          view={previewView}
          onViewChange={setPreviewView}
          onRetake={retake}
          onGenerate={onRequestRealisticFit ? () => onRequestRealisticFit(shot.cleanJpeg) : undefined}
        />
      )}

      <GarmentOverlayList garments={ordered} states={overlayStates} onMakeCutout={item => void makeCutout(item)} />

      <p className='text-xs text-muted'>
        The overlay is a rough 2D guide that follows your shoulders and hips. It is not the AI try-on and does not show
        how the garment fits or which size to buy. Camera frames and captured photos stay in this browser; nothing is
        uploaded or saved unless you press <span className='font-medium text-ink'>Generate Realistic Fit</span> or download a photo.
      </p>
    </section>
  )
}

function GestureIndicator({
  loadStatus,
  status,
  reviewing,
}: {
  loadStatus: 'loading' | 'ready' | 'error'
  status: TriggerStatus | null
  reviewing: boolean
}) {
  let text: string
  let tone = 'bg-ink/70 text-white'
  let progress: number | null = null
  if (loadStatus === 'loading') text = 'Loading hand gestures…'
  else if (loadStatus === 'error') {
    text = 'Hand gestures unavailable. Use Capture photo.'
    tone = 'bg-amber-100/95 text-amber-900'
  } else if (reviewing || status?.phase === 'paused') text = 'Gestures paused while you review the photo'
  else if (!status || status.phase === 'no_hand') text = 'No hand in view · show ✌️ to take a photo'
  else if (status.phase === 'cooldown') text = `Ready again in ${Math.ceil(status.remainingMs / 1000)} s`
  else if (status.phase === 'holding') {
    text = 'Hold ✌️ steady…'
    tone = 'bg-brand/90 text-white'
    progress = status.progress
  } else if (status.gesture === GESTURE_TRIGGER.gesture) {
    text = `✌️ seen (${Math.round(status.score * 100)}%), hold it clearer`
  } else {
    text = 'Hand seen · show ✌️ to take a photo'
  }
  return (
    <div
      className={`absolute inset-x-3 bottom-3 overflow-hidden rounded-lg text-center text-xs font-medium backdrop-blur ${tone}`}
      data-testid='gesture-indicator'
      data-phase={loadStatus === 'ready' ? (reviewing ? 'paused' : (status?.phase ?? 'no_hand')) : loadStatus}
    >
      <p className='px-3 py-1.5'>{text}</p>
      {progress !== null && (
        <span className='block h-1 bg-white/80 transition-[width] duration-100' style={{ width: `${Math.round(progress * 100)}%` }} aria-hidden='true' />
      )}
    </div>
  )
}

function ShotPreview({
  shot,
  view,
  onViewChange,
  onRetake,
  onGenerate,
}: {
  shot: LiveShot
  view: 'outfit' | 'clean'
  onViewChange: (v: 'outfit' | 'clean') => void
  onRetake: () => void
  onGenerate?: () => void
}) {
  const stamp = new Date(shot.takenAt).toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const tab = (on: boolean) => `rounded-md px-2.5 py-1 text-xs font-medium transition ${on ? 'bg-brand text-white' : 'text-ink hover:bg-ink/5'}`
  return (
    <section className='flex flex-col gap-3 rounded-xl border border-ink/10 bg-page p-3 sm:flex-row' aria-label='Captured photo' data-testid='live-shot-preview'>
      <img
        src={view === 'outfit' ? shot.outfitPng : shot.cleanJpeg}
        alt={view === 'outfit' ? 'Captured photo with the garment overlay' : 'Captured clean camera photo'}
        className='mx-auto aspect-[3/4] w-40 shrink-0 rounded-lg border border-ink/10 object-cover sm:mx-0'
        data-testid='live-shot-img'
        data-view={view}
      />
      <div className='flex min-w-0 flex-1 flex-col gap-2'>
        <p className='font-semibold'>Captured photo</p>
        <div className='inline-flex w-fit rounded-lg border border-ink/15 p-0.5' role='tablist' aria-label='Photo version'>
          <button type='button' role='tab' aria-selected={view === 'outfit'} className={tab(view === 'outfit')} onClick={() => onViewChange('outfit')}>
            With overlay
          </button>
          <button type='button' role='tab' aria-selected={view === 'clean'} className={tab(view === 'clean')} onClick={() => onViewChange('clean')}>
            Clean (for AI)
          </button>
        </div>
        <p className='text-xs text-muted'>
          {shot.hadOverlay
            ? 'The overlay photo is the 2D preview you saw. '
            : 'No garment overlay in this photo (body not tracked or no cut-out). '}
          Generate Realistic Fit sends only the clean photo to FASHN.ai.
        </p>
        <div className='flex flex-wrap gap-2'>
          <Button variant='secondary' onClick={onRetake} data-testid='retake-btn'>
            Retake
          </Button>
          <a
            href={shot.outfitPng}
            download={`fitsync-live-tryon-${stamp}.png`}
            className='rounded-lg border border-ink/20 bg-surface px-4 py-2 text-sm font-semibold hover:bg-ink/5'
            data-testid='download-png-link'
          >
            Download PNG
          </a>
          {onGenerate && (
            <Button onClick={onGenerate} data-testid='shot-generate-btn'>
              Generate Realistic Fit
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
