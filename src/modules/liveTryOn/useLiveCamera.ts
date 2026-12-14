import { useCallback, useEffect, useRef, useState } from 'react'

export type Facing = 'user' | 'environment'

export type CameraState =
  | { status: 'idle' }
  | { status: 'starting' }
  /** deviceId is the camera actually opened (empty if the browser doesn't say). */
  | { status: 'live'; stream: MediaStream; facing: Facing; deviceId: string }
  | { status: 'error'; message: string }

/** Turns a getUserMedia failure into something the user can act on. */
export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow the camera for this site in your browser settings, then press Start Live Camera again.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device. Connect a webcam, or use the Mannequin view instead.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy in another app or tab. Close it there and try again.'
    default:
      return 'The camera could not be started. Check that no other app is using it and try again.'
  }
}

function constraints(facing: Facing, deviceId?: string): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      // A chosen camera (e.g. a USB webcam next to the laptop one) wins over the facing mode.
      // "ideal" facing prefers this camera but still opens a laptop webcam that reports no facing mode.
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } }),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
  }
}

const isMissingCamera = (err: unknown) =>
  (err instanceof DOMException || err instanceof Error) && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')

/**
 * Camera for the Live Try-On. Nothing is requested until start() is called from a click,
 * and every track is stopped on stop(), on a camera switch and when the component unmounts.
 */
export function useLiveCamera() {
  const [state, setState] = useState<CameraState>({ status: 'idle' })
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  // Each start gets a number; a slow permission prompt that resolves after stop() is discarded.
  const attemptRef = useRef(0)

  const release = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
  }, [])

  // Device labels and ids are only filled in after permission was granted.
  const refreshDevices = useCallback(async () => {
    const all = await navigator.mediaDevices?.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
    setDevices((all ?? []).filter(d => d.kind === 'videoinput'))
  }, [])

  const start = useCallback(
    async (facing: Facing = 'user', deviceId?: string) => {
      const attempt = ++attemptRef.current
      release()
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState({
          status: 'error',
          message: 'The camera only works on a secure page. Open FitSync over https:// or on http://localhost.',
        })
        return
      }
      setState({ status: 'starting' })
      try {
        let stream: MediaStream
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints(facing, deviceId))
        } catch (err) {
          // The chosen camera was unplugged: open the default one instead of failing.
          if (!deviceId || !isMissingCamera(err)) throw err
          stream = await navigator.mediaDevices.getUserMedia(constraints(facing))
        }
        if (attempt !== attemptRef.current) {
          stream.getTracks().forEach(t => t.stop())
          return
        }
        streamRef.current = stream
        const track = stream.getVideoTracks()[0]
        // If the camera is unplugged or taken by the system, show that instead of a frozen picture.
        track?.addEventListener('ended', () => {
          if (streamRef.current !== stream) return
          release()
          setState({ status: 'error', message: 'The camera stopped. Press Start Live Camera to try again.' })
        })
        setState({ status: 'live', stream, facing, deviceId: track?.getSettings().deviceId ?? '' })
        if (attempt === attemptRef.current) await refreshDevices()
      } catch (err) {
        if (attempt !== attemptRef.current) return
        setState({ status: 'error', message: cameraErrorMessage(err) })
      }
    },
    [release, refreshDevices]
  )

  // A webcam plugged in or out while the tab is open updates the camera list.
  useEffect(() => {
    const media = navigator.mediaDevices
    if (!media?.addEventListener) return
    const onChange = () => void refreshDevices()
    media.addEventListener('devicechange', onChange)
    return () => media.removeEventListener('devicechange', onChange)
  }, [refreshDevices])

  const stop = useCallback(() => {
    attemptRef.current++
    release()
    setState({ status: 'idle' })
  }, [release])

  const switchCamera = useCallback(() => {
    if (state.status !== 'live') return
    void start(state.facing === 'user' ? 'environment' : 'user')
  }, [start, state])

  useEffect(
    () => () => {
      attemptRef.current++
      release()
    },
    [release]
  )

  return { state, start, stop, switchCamera, canSwitch: state.status === 'live' && devices.length > 1, devices }
}
