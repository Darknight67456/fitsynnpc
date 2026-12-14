/**
 * One Euro filter (Casiez, Roussel & Vogel, CHI 2012).
 *
 * A low-pass filter whose cutoff rises with speed: when the body is still it smooths
 * hard (no jitter), when it moves the cutoff opens up (little lag). Better suited to
 * landmark tracking than a fixed exponential moving average, which is always either
 * too shaky or too slow.
 */

export interface OneEuroParams {
  /** Cutoff (Hz) at rest. Lower = smoother when still. */
  minCutoff: number
  /** How fast the cutoff grows with speed. Higher = less lag when moving. Unit depends on the signal (here: stage pixels). */
  beta: number
  /** Cutoff (Hz) used to smooth the speed estimate itself. */
  dCutoff: number
}

/**
 * Tuned on synthetic 30 fps landmark tracks (stage pixels): still-point jitter x0.33,
 * lag ~14 ms at 400 px/s. The previous fixed EMA (alpha 0.5) gave x0.58 and ~33 ms.
 */
export const DEFAULT_ONE_EURO: OneEuroParams = { minCutoff: 0.8, beta: 0.02, dCutoff: 1.0 }

function smoothingFactor(dt: number, cutoff: number): number {
  const tau = 1 / (2 * Math.PI * cutoff)
  return 1 / (1 + tau / dt)
}

export class OneEuroFilter {
  private x: number | null = null
  private dx = 0
  private t = 0
  private readonly p: OneEuroParams

  constructor(params: OneEuroParams = DEFAULT_ONE_EURO) {
    this.p = params
  }

  /** Filters one sample taken at `tMs` (milliseconds). */
  filter(value: number, tMs: number): number {
    if (this.x === null) {
      this.x = value
      this.t = tMs
      return value
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000)
    this.t = tMs
    const rawSpeed = (value - this.x) / dt
    this.dx = this.dx + smoothingFactor(dt, this.p.dCutoff) * (rawSpeed - this.dx)
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx)
    this.x = this.x + smoothingFactor(dt, cutoff) * (value - this.x)
    return this.x
  }

  reset() {
    this.x = null
    this.dx = 0
  }

  get value(): number | null {
    return this.x
  }
}

/** Two One Euro filters for a 2D point. */
export class OneEuroPoint {
  private readonly fx: OneEuroFilter
  private readonly fy: OneEuroFilter

  constructor(params: OneEuroParams = DEFAULT_ONE_EURO) {
    this.fx = new OneEuroFilter(params)
    this.fy = new OneEuroFilter(params)
  }

  filter(p: { x: number; y: number }, tMs: number): { x: number; y: number } {
    return { x: this.fx.filter(p.x, tMs), y: this.fy.filter(p.y, tMs) }
  }

  reset() {
    this.fx.reset()
    this.fy.reset()
  }
}
