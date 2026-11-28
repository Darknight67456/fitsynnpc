import { useCallback, useEffect, useRef, useState } from 'react'

export type Facing = 'user' | 'environment'

export type CameraState =
  | { status: 'idle' }
  | { status: 'starting' }
  | { status: 'live'; stream: MediaStream; facing: Facing }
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

function constraints(facing: Facing): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      // "ideal" prefers this camera but still opens a laptop webcam that reports no facing mode.
      facingMode: { ideal: facing },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
  }
}

/**
 * Camera for the Live Try-On. Nothing is requested until start() is called from a click,
 * and every track is stopped on stop(), on a camera switch and when the component unmounts.
 */
export function useLiveCamera() {
  const [state, setState] = useState<CameraState>({ status: 'idle' })
  const [canSwitch, setCanSwitch] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  // Each start gets a number; a slow permission prompt that resolves after stop() is discarded.
  const attemptRef = useRef(0)

  const release = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
  }, [])

  const start = useCallback(
    async (facing: Facing = 'user') => {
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
        const stream = await navigator.mediaDevices.getUserMedia(constraints(facing))
        if (attempt !== attemptRef.current) {
          stream.getTracks().forEach(t => t.stop())
          return
        }
        streamRef.current = stream
        // If the camera is unplugged or taken by the system, show that instead of a frozen picture.
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (streamRef.current !== stream) return
          release()
          setState({ status: 'error', message: 'The camera stopped. Press Start Live Camera to try again.' })
        })
        setState({ status: 'live', stream, facing })
        // Device labels and counts are only reliable after permission was granted.
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
        if (attempt === attemptRef.current) setCanSwitch(devices.filter(d => d.kind === 'videoinput').length > 1)
      } catch (err) {
        if (attempt !== attemptRef.current) return
        setState({ status: 'error', message: cameraErrorMessage(err) })
      }
    },
    [release]
  )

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

  return { state, start, stop, switchCamera, canSwitch }
}
