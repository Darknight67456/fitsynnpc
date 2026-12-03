/**
 * Decides when the Webcam tab takes a photo by itself: no React, DOM or MediaPipe here.
 *
 * Ready = body tracked, facing the camera, hips in view. Holding still for holdMs starts a
 * countdown; leaving Ready cancels it. After the photo the machine stays paused until Retake.
 */
import type { TrackingIssue } from '../liveTryOn/bodyTracker'
import type { Point } from '../liveTryOn/poseMath'

export const READINESS = { holdMs: 2000, countdownMs: 3000, steadyFraction: 0.04, minFacingRatio: 0.6 } as const

export interface ReadinessBody {
  shoulderMid: Point
  hipMid: Point
  torsoLength: number
  facingRatio: number
  hipsEstimated: boolean
}

export interface ReadinessInput {
  now: number
  issue: TrackingIssue | null
  body: ReadinessBody | null
  autoEnabled: boolean
}

export type ReadinessState =
  | { phase: 'not_ready'; issue: TrackingIssue | 'turn_to_camera' | null }
  | { phase: 'ready' }
  | { phase: 'steadying'; progress: number }
  | { phase: 'countdown'; left: number }
  | { phase: 'fire' }
  | { phase: 'paused' }

const moved = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

export class CaptureReadiness {
  private hold: { start: number; shoulder: Point; hip: Point } | null = null
  private countdownEndsAt: number | null = null
  private paused = false

  update(input: ReadinessInput): ReadinessState {
    if (this.paused) return { phase: 'paused' }
    const { now, issue, body, autoEnabled } = input

    // A countdown started by the button or a gesture only needs the clock.
    if (this.countdownEndsAt !== null && (!autoEnabled || this.isReady(issue, body))) {
      const leftMs = this.countdownEndsAt - now
      if (leftMs <= 0) {
        this.countdownEndsAt = null
        this.hold = null
        this.paused = true
        return { phase: 'fire' }
      }
      return { phase: 'countdown', left: Math.ceil(leftMs / 1000) }
    }

    if (!this.isReady(issue, body) || !body) {
      this.cancel()
      const why = issue ?? (!body ? null : body.hipsEstimated ? 'show_hips' : 'turn_to_camera')
      return { phase: 'not_ready', issue: why }
    }
    if (!autoEnabled) {
      this.hold = null
      return { phase: 'ready' }
    }

    const limit = READINESS.steadyFraction * body.torsoLength
    if (!this.hold || moved(body.shoulderMid, this.hold.shoulder) > limit || moved(body.hipMid, this.hold.hip) > limit) {
      this.hold = { start: now, shoulder: body.shoulderMid, hip: body.hipMid }
    }
    const held = now - this.hold.start
    if (held >= READINESS.holdMs) {
      this.countdownEndsAt = now + READINESS.countdownMs
      return { phase: 'countdown', left: READINESS.countdownMs / 1000 }
    }
    return { phase: 'steadying', progress: held / READINESS.holdMs }
  }

  startCountdown(now: number): void {
    if (this.paused) return
    this.countdownEndsAt = now + READINESS.countdownMs
  }

  cancel(): void {
    this.hold = null
    this.countdownEndsAt = null
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (paused) this.cancel()
  }

  reset(): void {
    this.cancel()
    this.paused = false
  }

  private isReady(issue: TrackingIssue | null, body: ReadinessBody | null): boolean {
    return issue === null && body !== null && !body.hipsEstimated && body.facingRatio >= READINESS.minFacingRatio
  }
}
