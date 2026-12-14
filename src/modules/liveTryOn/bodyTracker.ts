import { DEFAULT_ONE_EURO, OneEuroPoint, type OneEuroParams } from './oneEuro'
import {
  LM,
  add,
  dist,
  landmarkScore,
  lerpP,
  mid,
  norm,
  scale,
  sub,
  toStage,
  type LandmarkLike,
  type Point,
  type StageView,
} from './poseMath'

/**
 * Turns raw MediaPipe pose landmarks into a smoothed, screen-space torso frame for the
 * garment renderer, and decides when the body is trustworthy enough to dress.
 *
 * - Confidence: shoulders and hips must pass `minTorsoScore` (visibility/presence).
 * - Smoothing: one One Euro filter per landmark, in stage pixels (low jitter at rest,
 *   little lag when moving). Filters reset when the stage size, camera or mirror changes.
 * - Partial loss: if only the hips drop out (camera too low, hands over the hips), tops
 *   stay on for `hipGraceMs` using the last measured torso proportions.
 * - Guidance: when the body cannot be used, an issue code says what the user should do.
 */

export interface TrackingConfig {
  /** Minimum visibility/presence for shoulders and hips. */
  minTorsoScore: number
  /** Minimum score for elbows, wrists, knees and ankles. */
  minLimbScore: number
  /** How long tops stay on with estimated hips after the hips were last seen. */
  hipGraceMs: number
  /** How long the last body is held when tracking drops completely (bridges one bad frame). */
  lostGraceMs: number
  /** Good frames in a row before the overlay appears. */
  showAfterFrames: number
  filter: OneEuroParams
  /** Shoulder width / stage width below which the user is too far away. */
  tooFarRatio: number
  /** Shoulder width / stage width above which the user is too close. */
  tooCloseRatio: number
  /** Shoulder width / torso length below which the user is turned sideways. */
  minFacingRatio: number
}

export const DEFAULT_TRACKING: TrackingConfig = {
  minTorsoScore: 0.6,
  minLimbScore: 0.5,
  hipGraceMs: 900,
  lostGraceMs: 160,
  showAfterFrames: 2,
  filter: DEFAULT_ONE_EURO,
  tooFarRatio: 0.07,
  tooCloseRatio: 0.62,
  minFacingRatio: 0.42,
}

export interface ArmPose {
  shoulder: Point
  elbow: Point | null
  wrist: Point | null
  /** Rough hand centre (wrist pushed towards the index finger). */
  hand: Point | null
}

export interface LegPose {
  hip: Point
  knee: Point | null
  ankle: Point | null
}

/** Smoothed torso in stage pixels. "L"/"R" are screen-left/right (smaller x = left). */
export interface BodyFrame {
  shoulderL: Point
  shoulderR: Point
  hipL: Point
  hipR: Point
  shoulderMid: Point
  hipMid: Point
  torsoCenter: Point
  shoulderWidth: number
  hipWidth: number
  torsoLength: number
  /** Unit vector along the shoulder line, screen-left to screen-right. */
  across: Point
  /** Unit vector from the shoulder centre towards the hip centre. */
  down: Point
  /** Roll of the shoulder line in radians (clockwise on screen is positive). */
  shoulderAngle: number
  armL: ArmPose
  armR: ArmPose
  legL: LegPose
  legR: LegPose
  /** Estimated base of the neck (between shoulders and ears). */
  neck: Point
  /** Shoulder width / torso length: ~0.7-0.9 facing the camera, smaller when turned. */
  facingRatio: number
  hipsEstimated: boolean
  /** Lowest score of the torso landmarks that were measured. */
  confidence: number
}

export type TrackingIssue =
  | 'no_body'
  | 'low_light'
  | 'move_back'
  | 'step_closer'
  | 'outside_area'
  | 'face_camera'
  | 'show_hips'

export interface TrackerOutput {
  body: BodyFrame | null
  issue: TrackingIssue | null
}

/** A point not seen for this long starts a fresh filter (no slow slide from a stale position). */
const STALE_MS = 300

export function trackingMessage(issue: TrackingIssue | null): string | null {
  switch (issue) {
    case null:
      return null
    case 'no_body':
      return 'Step into the fitting area so your head, shoulders and hips are in view.'
    case 'low_light':
      return 'Your shoulders are unclear. Improve the lighting and face the camera.'
    case 'move_back':
      return 'Move backward so your shoulders and hips fit in the frame.'
    case 'step_closer':
      return 'Step a little closer to the camera.'
    case 'outside_area':
      return 'Stand inside the fitting area, in the middle of the frame.'
    case 'face_camera':
      return 'Face the camera so both shoulders are visible.'
    case 'show_hips':
      return 'Show your shoulders and hips: step back a little or lower your hands.'
  }
}

export class BodyTracker {
  private readonly cfg: TrackingConfig
  private filters = new Map<number, { f: OneEuroPoint; seen: number }>()
  private viewKey = ''
  private proportions: { t: number; torsoRatio: number; hipRatio: number } | null = null
  private held: { body: BodyFrame; t: number } | null = null
  private good = 0
  private shown = false

  constructor(config: Partial<TrackingConfig> = {}) {
    this.cfg = { ...DEFAULT_TRACKING, ...config }
  }

  reset() {
    this.filters.clear()
    this.proportions = null
    this.held = null
    this.good = 0
    this.shown = false
  }

  update(landmarks: LandmarkLike[] | undefined, view: StageView, tMs: number): TrackerOutput {
    const key = `${view.width}x${view.height}|${view.videoWidth}x${view.videoHeight}|${view.mirror}`
    if (key !== this.viewKey) {
      // A different stage size or mirror moves every point: start the filters afresh.
      this.filters.clear()
      this.viewKey = key
    }
    const { body, issue } = this.read(landmarks, view, tMs)
    if (body) {
      this.good++
      if (this.good >= this.cfg.showAfterFrames) this.shown = true
      this.held = { body, t: tMs }
      return { body: this.shown ? body : null, issue: null }
    }
    this.good = 0
    if (this.shown && this.held && tMs - this.held.t <= this.cfg.lostGraceMs) {
      return { body: this.held.body, issue: null }
    }
    this.shown = false
    this.held = null
    return { body: null, issue }
  }

  private filtered(id: number, p: Point, tMs: number): Point {
    let entry = this.filters.get(id)
    if (!entry || tMs - entry.seen > STALE_MS) {
      entry = { f: new OneEuroPoint(this.cfg.filter), seen: tMs }
      this.filters.set(id, entry)
    }
    entry.seen = tMs
    return entry.f.filter(p, tMs)
  }

  private read(lms: LandmarkLike[] | undefined, view: StageView, t: number): { body: BodyFrame | null; issue: TrackingIssue | null } {
    if (!lms || lms.length < 29) return { body: null, issue: 'no_body' }
    const c = this.cfg
    const score = (i: number) => landmarkScore(lms[i])
    const W = view.width
    const H = view.height
    const onStage = (p: Point, mx = 0.03, myTop = 0.03, myBottom = 0.03) =>
      p.x >= -W * mx && p.x <= W * (1 + mx) && p.y >= -H * myTop && p.y <= H * (1 + myBottom)

    const sScore = Math.min(score(LM.L_SHOULDER), score(LM.R_SHOULDER))
    if (sScore < c.minTorsoScore) {
      const upper = [LM.NOSE, LM.L_SHOULDER, LM.R_SHOULDER].map(score)
      const anyone = Math.max(...upper) >= 0.3
      return { body: null, issue: anyone ? 'low_light' : 'no_body' }
    }
    const rawS1 = toStage(lms[LM.L_SHOULDER], view)
    const rawS2 = toStage(lms[LM.R_SHOULDER], view)
    if (!onStage(rawS1) || !onStage(rawS2)) {
      const above = rawS1.y < 0 || rawS2.y < 0
      return { body: null, issue: above ? 'move_back' : 'outside_area' }
    }
    const rawSW = dist(rawS1, rawS2)
    if (rawSW < W * c.tooFarRatio) return { body: null, issue: 'step_closer' }
    if (rawSW > W * c.tooCloseRatio) return { body: null, issue: 'move_back' }

    const hScore = Math.min(score(LM.L_HIP), score(LM.R_HIP))
    const rawH1 = toStage(lms[LM.L_HIP], view)
    const rawH2 = toStage(lms[LM.R_HIP], view)
    let hipsMeasured = hScore >= c.minTorsoScore && onStage(rawH1, 0.05, 0.03, 0.04) && onStage(rawH2, 0.05, 0.03, 0.04)
    if (hipsMeasured) {
      const sMid = mid(rawS1, rawS2)
      const hMid = mid(rawH1, rawH2)
      const torso = dist(sMid, hMid)
      if (hMid.y <= sMid.y || torso < rawSW * 0.6 || torso > rawSW * 4) hipsMeasured = false
      else if (rawSW / torso < c.minFacingRatio) return { body: null, issue: 'face_camera' }
    }

    // Filter the measured points (by landmark id, before deciding screen left/right).
    const S1 = this.filtered(LM.L_SHOULDER, rawS1, t)
    const S2 = this.filtered(LM.R_SHOULDER, rawS2, t)
    const across0 = norm(sub(S2, S1))
    // Screen-left/right ordering (MediaPipe's left shoulder is screen-left only in mirror mode).
    const s1IsLeft = S1.x <= S2.x
    const shoulderL = s1IsLeft ? S1 : S2
    const shoulderR = s1IsLeft ? S2 : S1
    const across = norm(sub(shoulderR, shoulderL))
    const shoulderMid = mid(S1, S2)
    const shoulderWidth = dist(S1, S2)
    const perpDown: Point = { x: -across.y, y: across.x }

    let H1: Point
    let H2: Point
    let hipsEstimated = false
    if (hipsMeasured) {
      H1 = this.filtered(LM.L_HIP, rawH1, t)
      H2 = this.filtered(LM.R_HIP, rawH2, t)
      const torsoLength = dist(shoulderMid, mid(H1, H2))
      this.proportions = { t, torsoRatio: torsoLength / shoulderWidth, hipRatio: dist(H1, H2) / shoulderWidth }
    } else {
      const prop = this.proportions
      if (!prop || t - prop.t > c.hipGraceMs) {
        const below = rawH1.y > H || rawH2.y > H
        return { body: null, issue: below ? 'move_back' : 'show_hips' }
      }
      // Hips out of view for a moment: keep the last torso proportions, square to the shoulders.
      const hipMid = add(shoulderMid, scale(perpDown, prop.torsoRatio * shoulderWidth))
      const halfHip = (prop.hipRatio * shoulderWidth) / 2
      const a = add(hipMid, scale(across0, -halfHip))
      const b = add(hipMid, scale(across0, halfHip))
      H1 = this.filtered(LM.L_HIP, a, t)
      H2 = this.filtered(LM.R_HIP, b, t)
      hipsEstimated = true
    }
    // The hip on the same body side as each shoulder.
    const hipL = s1IsLeft ? H1 : H2
    const hipR = s1IsLeft ? H2 : H1
    const hipMid = mid(hipL, hipR)
    const torsoLength = dist(shoulderMid, hipMid)
    const down = norm(sub(hipMid, shoulderMid))

    const limb = (id: number): Point | null => {
      if (score(id) < c.minLimbScore) return null
      const p = toStage(lms[id], view)
      if (!onStage(p, 0.25, 0.25, 0.25)) return null
      return this.filtered(id, p, t)
    }
    const arm = (eId: number, wId: number, iId: number, shoulder: Point): ArmPose => {
      const elbow = limb(eId)
      const wrist = elbow ? limb(wId) : null
      const index = wrist ? limb(iId) : null
      let hand: Point | null = null
      if (wrist && elbow) hand = index ? lerpP(wrist, index, 0.55) : add(wrist, scale(norm(sub(wrist, elbow)), shoulderWidth * 0.1))
      return { shoulder, elbow, wrist, hand }
    }
    const arm1 = arm(LM.L_ELBOW, LM.L_WRIST, LM.L_INDEX, S1)
    const arm2 = arm(LM.R_ELBOW, LM.R_WRIST, LM.R_INDEX, S2)
    const leg1: LegPose = { hip: H1, knee: hipsEstimated ? null : limb(LM.L_KNEE), ankle: hipsEstimated ? null : limb(LM.L_ANKLE) }
    const leg2: LegPose = { hip: H2, knee: hipsEstimated ? null : limb(LM.R_KNEE), ankle: hipsEstimated ? null : limb(LM.R_ANKLE) }
    for (const leg of [leg1, leg2]) {
      if (leg.knee && leg.knee.y <= leg.hip.y) leg.knee = null
      if (leg.ankle && (!leg.knee || leg.ankle.y <= leg.knee.y)) leg.ankle = null
    }

    // Base of the neck: a little above the shoulder line, towards the ears (or nose).
    const earL = score(LM.L_EAR) >= 0.5 ? toStage(lms[LM.L_EAR], view) : null
    const earR = score(LM.R_EAR) >= 0.5 ? toStage(lms[LM.R_EAR], view) : null
    let neck: Point
    if (earL && earR) neck = lerpP(shoulderMid, this.filtered(LM.L_EAR, mid(earL, earR), t), 0.25)
    else if (score(LM.NOSE) >= 0.5) neck = lerpP(shoulderMid, this.filtered(LM.NOSE, toStage(lms[LM.NOSE], view), t), 0.2)
    else neck = add(shoulderMid, scale(perpDown, -0.18 * shoulderWidth))

    return {
      body: {
        shoulderL,
        shoulderR,
        hipL,
        hipR,
        shoulderMid,
        hipMid,
        torsoCenter: mid(shoulderMid, hipMid),
        shoulderWidth,
        hipWidth: dist(hipL, hipR),
        torsoLength,
        across,
        down,
        shoulderAngle: Math.atan2(across.y, across.x),
        armL: s1IsLeft ? arm1 : arm2,
        armR: s1IsLeft ? arm2 : arm1,
        legL: s1IsLeft ? leg1 : leg2,
        legR: s1IsLeft ? leg2 : leg1,
        neck,
        facingRatio: shoulderWidth / Math.max(1, torsoLength),
        hipsEstimated,
        confidence: hipsEstimated ? sScore : Math.min(sScore, hScore),
      },
      issue: null,
    }
  }
}
