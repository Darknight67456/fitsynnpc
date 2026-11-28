import type { Category } from '../../types'
import type { BodyFrame } from './bodyTracker'
import type { GarmentAnchors, Pt } from './garmentGeometry'
import { add, clamp, dist, lerpP, mid, norm, overlaySlot, scale, sub } from './poseMath'

/**
 * Where a garment goes on the body (pure maths, no canvas).
 *
 * The garment's own anchors are pinned to body landmarks:
 *   shoulder seams -> shoulder points (widened by an "ease" for loose fit, lifted to the
 *                     top of the shoulder because MediaPipe marks the joint centre)
 *   hem            -> below the seams by the garment's own length, scaled with the body
 *   waistband      -> just above the hip landmarks (trousers/skirts)
 *   trouser legs   -> ankles (or knees) when visible
 * The body panel is warped with a bilinear map defined by those four corners (the
 * renderer draws it as a triangle mesh = piecewise affine). Sleeves are rigid pieces
 * that rotate around the shoulder seam to follow the upper arm.
 * All widths derive from tracked body sizes; nothing is a fixed pixel value.
 */

export interface UpperFit {
  /** Seam-to-seam width / MediaPipe shoulder-joint distance. */
  shoulderEase: number
  /** Lift of the seams above the joint centres, in shoulder widths. */
  seamLift: number
  /** Typical torso length / shoulder width, used to adapt garment length to the user's build. */
  torsoRatioRef: number
  lengthClamp: [number, number]
  /** Minimum hem width / hip-joint distance for tops ending near the hips. */
  hipEase: number
}

export interface FitConfig {
  top: UpperFit
  outerwear: UpperFit
  dress: UpperFit
  lower: {
    /** Visible waist width / hip-joint distance. */
    waistEase: number
    /** Waistband height above the hip joints, in torso lengths. */
    waistLift: number
  }
  /** Largest turn (radians) of a sleeve away from its flat-lay angle to follow the arm. */
  sleeveMaxTurn: number
}

export const DEFAULT_FIT: FitConfig = {
  top: { shoulderEase: 1.2, seamLift: 0.07, torsoRatioRef: 1.25, lengthClamp: [0.85, 1.15], hipEase: 1.55 },
  outerwear: { shoulderEase: 1.3, seamLift: 0.08, torsoRatioRef: 1.25, lengthClamp: [0.85, 1.15], hipEase: 1.65 },
  dress: { shoulderEase: 1.16, seamLift: 0.07, torsoRatioRef: 1.25, lengthClamp: [0.9, 1.1], hipEase: 0 },
  lower: { waistEase: 1.85, waistLift: 0.13 },
  sleeveMaxTurn: (80 * Math.PI) / 180,
}

export interface SleeveFit {
  /** Sleeve pivot in sprite pixels. */
  pivot: Pt
  /** Where the pivot lands on the stage. */
  dest: Pt
  /** Rotation applied to the sleeve piece (radians). */
  angle: number
}

export interface GarmentFit {
  /** Uniform garment scale (sprite px -> stage px) at the shoulders / waist. */
  scale: number
  /** Maps any sprite pixel of the body panel to the stage. */
  map: (p: Pt) => Pt
  /** Destination of the panel corners: top-left, top-right, bottom-right, bottom-left. */
  quad: [Pt, Pt, Pt, Pt]
  sleeveL: SleeveFit | null
  sleeveR: SleeveFit | null
  /** Where the garment's neckline lands (upper/dress). */
  neck: Pt | null
  longSleeves: boolean
}

const angleOf = (v: Pt) => Math.atan2(v.y, v.x)
function angleDiff(a: number, b: number) {
  let d = a - b
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  return d
}

/**
 * Bilinear map from a source trapezoid (top edge tl-tr at row topY, bottom edge bl-br at
 * row bottomY) to a destination quad. Rows above/below extrapolate linearly; the
 * left/right interpolation is clamped to the panel so a collar keeps the shoulder scale.
 */
export function bilinearMap(
  src: { tl: Pt; tr: Pt; br: Pt; bl: Pt },
  dst: { tl: Pt; tr: Pt; br: Pt; bl: Pt }
): (p: Pt) => Pt {
  const topY = (src.tl.y + src.tr.y) / 2
  const botY = (src.bl.y + src.br.y) / 2
  const h = Math.max(1, botY - topY)
  return (p: Pt) => {
    const v = (p.y - topY) / h
    const vc = clamp(v, 0, 1)
    const xl = src.tl.x + (src.bl.x - src.tl.x) * vc
    const xr = src.tr.x + (src.br.x - src.tr.x) * vc
    const u = (p.x - xl) / Math.max(1, xr - xl)
    const top = lerpP(dst.tl, dst.tr, u)
    const bottom = lerpP(dst.bl, dst.br, u)
    return lerpP(top, bottom, v)
  }
}

function sleeveFit(
  sleeve: { pivot: Pt; tip: Pt } | null,
  dest: Pt,
  arm: BodyFrame['armL'],
  torsoRoll: number,
  long: boolean,
  maxTurn: number
): SleeveFit | null {
  if (!sleeve) return null
  const natural = angleOf(sub(sleeve.tip, sleeve.pivot)) + torsoRoll
  const target = long && arm.wrist ? arm.wrist : arm.elbow
  let turn = 0
  if (target) turn = clamp(angleDiff(angleOf(sub(target, arm.shoulder)), natural), -maxTurn, maxTurn)
  return { pivot: sleeve.pivot, dest, angle: torsoRoll + turn }
}

export function fitGarment(
  garment: { category: Category; tags: string[] },
  a: GarmentAnchors,
  body: BodyFrame,
  cfg: FitConfig = DEFAULT_FIT
): GarmentFit | null {
  const slot = overlaySlot(garment.category)
  if (!slot) return null
  const across = body.across
  const up = scale(body.down, -1)
  const hemAcross: Pt = { x: body.down.y, y: -body.down.x }
  const roll = body.shoulderAngle

  if (slot === 'lower') {
    if (!a.waistL || !a.waistR) return null
    const gWaist = Math.max(1, dist(a.waistL, a.waistR))
    const waistW = body.hipWidth * cfg.lower.waistEase
    const s = waistW / gWaist
    const hipAcross = norm(sub(body.hipR, body.hipL))
    const waistMid = add(body.hipMid, scale(up, cfg.lower.waistLift * body.torsoLength))
    const dWL = add(waistMid, scale(hipAcross, -waistW / 2))
    const dWR = add(waistMid, scale(hipAcross, waistW / 2))
    const gLen = Math.max(1, (a.hemL.y + a.hemR.y) / 2 - (a.waistL.y + a.waistR.y) / 2)
    let dHL: Pt
    let dHR: Pt
    const kneeOrAnkle = (leg: BodyFrame['legL']) =>
      leg.ankle ?? (leg.knee ? add(leg.hip, scale(sub(leg.knee, leg.hip), 2.05)) : null)
    const footL = kneeOrAnkle(body.legL)
    const footR = kneeOrAnkle(body.legR)
    if (a.ankleL && a.ankleR && footL && footR) {
      // Trousers: each leg's hem follows that ankle.
      dHL = add(footL, scale(hipAcross, (a.hemL.x - a.ankleL.x) * s))
      dHR = add(footR, scale(hipAcross, (a.hemR.x - a.ankleR.x) * s))
    } else {
      const hemMid = add(waistMid, scale(body.down, gLen * s))
      dHL = add(hemMid, scale(hemAcross, -dist(a.hemL, a.hemR) * s * 0.5))
      dHR = add(hemMid, scale(hemAcross, dist(a.hemL, a.hemR) * s * 0.5))
    }
    const map = bilinearMap({ tl: a.waistL, tr: a.waistR, br: a.hemR, bl: a.hemL }, { tl: dWL, tr: dWR, br: dHR, bl: dHL })
    return { scale: s, map, quad: [dWL, dWR, dHR, dHL], sleeveL: null, sleeveR: null, neck: null, longSleeves: false }
  }

  if (!a.shoulderL || !a.shoulderR) return null
  const c = garment.category === 'outerwear' ? cfg.outerwear : slot === 'dress' ? cfg.dress : cfg.top
  const gSeam = Math.max(1, dist(a.shoulderL, a.shoulderR))
  const seamW = body.shoulderWidth * c.shoulderEase
  const s = seamW / gSeam
  const seamMid = add(body.shoulderMid, scale(up, c.seamLift * body.shoulderWidth))
  const dSL = add(seamMid, scale(across, -seamW / 2))
  const dSR = add(seamMid, scale(across, seamW / 2))

  const gSeamY = (a.shoulderL.y + a.shoulderR.y) / 2
  const gLen = Math.max(1, (a.hemL.y + a.hemR.y) / 2 - gSeamY)
  const build = clamp(body.torsoLength / body.shoulderWidth / c.torsoRatioRef, c.lengthClamp[0], c.lengthClamp[1])
  const dLen = gLen * s * build
  const hemMid = add(mid(dSL, dSR), scale(body.down, dLen))
  let hemW = dist(a.hemL, a.hemR) * s
  // Tops that end around the hips must at least cover the hips.
  if (c.hipEase > 0 && dLen > body.torsoLength * 0.7) hemW = Math.max(hemW, body.hipWidth * c.hipEase)
  const dHL = add(hemMid, scale(hemAcross, -hemW / 2))
  const dHR = add(hemMid, scale(hemAcross, hemW / 2))
  const map = bilinearMap(
    { tl: a.shoulderL, tr: a.shoulderR, br: a.hemR, bl: a.hemL },
    { tl: dSL, tr: dSR, br: dHR, bl: dHL }
  )

  const reach = (sl: { pivot: Pt; tip: Pt } | null) => (sl ? dist(sl.pivot, sl.tip) / gSeam : 0)
  const longSleeves = garment.tags.includes('long-sleeve') || (!garment.tags.includes('short-sleeve') && Math.max(reach(a.sleeveL), reach(a.sleeveR)) > 0.95)
  return {
    scale: s,
    map,
    quad: [dSL, dSR, dHR, dHL],
    sleeveL: sleeveFit(a.sleeveL, dSL, body.armL, roll, longSleeves, cfg.sleeveMaxTurn),
    sleeveR: sleeveFit(a.sleeveR, dSR, body.armR, roll, longSleeves, cfg.sleeveMaxTurn),
    neck: a.neck ? map(a.neck) : null,
    longSleeves,
  }
}

/** Affine matrix (canvas transform order a,b,c,d,e,f) mapping triangle s0,s1,s2 onto d0,d1,d2. */
export function triangleAffine(s0: Pt, s1: Pt, s2: Pt, d0: Pt, d1: Pt, d2: Pt): [number, number, number, number, number, number] | null {
  const den = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y)
  if (Math.abs(den) < 1e-9) return null
  const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / den
  const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / den
  const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / den
  const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / den
  const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) / den
  const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) / den
  return [a, b, c, d, e, f]
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
