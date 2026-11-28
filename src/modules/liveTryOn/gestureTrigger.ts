/**
 * Hands-free capture trigger: pure state machine, no MediaPipe or React.
 *
 * The Victory gesture (✌️) must be held with a score of at least 0.80 for about one
 * second before it fires. Short drop-outs (a blurred frame, the hand turning a little)
 * are bridged so the hold does not restart, but a longer gap does. After a capture a
 * 5-second cooldown stops the same raised hand from firing again straight away.
 */

export const GESTURE_TRIGGER = {
  /** MediaPipe canned gesture label. */
  gesture: 'Victory',
  minScore: 0.8,
  holdMs: 1000,
  /** A missed frame shorter than this keeps the hold going. */
  maxGapMs: 300,
  cooldownMs: 5000,
} as const

export interface GestureSample {
  /** Top canned gesture of the detected hand, or null when no hand is in view. */
  gesture: string | null
  score: number
}

export type TriggerStatus =
  | { phase: 'paused' }
  | { phase: 'cooldown'; remainingMs: number }
  | { phase: 'no_hand' }
  | { phase: 'hand'; gesture: string | null; score: number }
  | { phase: 'holding'; progress: number; score: number }

export class GestureTrigger {
  private holdStart: number | null = null
  private lastMatch = Number.NEGATIVE_INFINITY
  private lastScore = 0
  private cooldownUntil = 0
  private paused = false
  private readonly config: typeof GESTURE_TRIGGER

  constructor(config: typeof GESTURE_TRIGGER = GESTURE_TRIGGER) {
    this.config = config
  }

  /** While paused (countdown running, photo being reviewed) nothing can fire. */
  setPaused(paused: boolean) {
    this.paused = paused
    if (paused) this.holdStart = null
  }

  /** Called after every capture, by gesture or by button. */
  startCooldown(now: number) {
    this.cooldownUntil = now + this.config.cooldownMs
    this.holdStart = null
  }

  /** Forgets any hold and cooldown (new camera stream); the paused flag is owned by the UI. */
  reset() {
    this.holdStart = null
    this.lastMatch = Number.NEGATIVE_INFINITY
    this.cooldownUntil = 0
  }

  /** Feeds one recognition result. `fired` is true exactly once per completed hold. */
  update(now: number, sample: GestureSample): { status: TriggerStatus; fired: boolean } {
    const c = this.config
    if (this.paused) return { status: { phase: 'paused' }, fired: false }
    if (now < this.cooldownUntil) {
      this.holdStart = null
      return { status: { phase: 'cooldown', remainingMs: this.cooldownUntil - now }, fired: false }
    }

    const match = sample.gesture === c.gesture && sample.score >= c.minScore
    if (match) {
      this.lastMatch = now
      this.lastScore = sample.score
      if (this.holdStart === null) this.holdStart = now
    } else if (this.holdStart !== null && now - this.lastMatch > c.maxGapMs) {
      this.holdStart = null
    }

    if (this.holdStart === null) {
      if (sample.gesture === null) return { status: { phase: 'no_hand' }, fired: false }
      return { status: { phase: 'hand', gesture: sample.gesture, score: sample.score }, fired: false }
    }

    const progress = Math.min(1, (now - this.holdStart) / c.holdMs)
    if (progress >= 1 && match) {
      // Fire once; the caller pauses the trigger for the countdown and starts the cooldown after capturing.
      this.holdStart = null
      this.cooldownUntil = now + c.cooldownMs
      return { status: { phase: 'cooldown', remainingMs: c.cooldownMs }, fired: true }
    }
    return { status: { phase: 'holding', progress, score: match ? sample.score : this.lastScore }, fired: false }
  }
}

/**
 * Reduces a recognizer result to one sample: the trigger gesture on any hand wins,
 * otherwise the strongest gesture; null when no hand was found.
 */
export function topGesture(
  gestures: { categoryName: string; score: number }[][] | undefined,
  wanted: string = GESTURE_TRIGGER.gesture
): GestureSample {
  if (!gestures || gestures.length === 0) return { gesture: null, score: 0 }
  const tops = gestures.map(hand => hand[0]).filter((t): t is { categoryName: string; score: number } => Boolean(t))
  if (tops.length === 0) return { gesture: 'None', score: 0 }
  const pool = tops.some(t => t.categoryName === wanted) ? tops.filter(t => t.categoryName === wanted) : tops
  const best = pool.reduce((a, b) => (b.score > a.score ? b : a))
  return { gesture: best.categoryName || 'None', score: best.score }
}
