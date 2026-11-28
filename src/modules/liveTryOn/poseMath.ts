import type { Category, ClothingItem } from '../../types'

/**
 * Coordinate helpers shared by tracking, rendering and capture. No React, no MediaPipe runtime.
 *
 * Coordinate spaces:
 *  - "normalized": MediaPipe landmarks, 0..1 across the full camera frame (never mirrored).
 *  - "stage": CSS pixels of the 3:4 stage the user sees. The video is shown with
 *    object-fit: cover, so the stage is a centred crop of the camera frame, and in
 *    mirror mode it is flipped horizontally. Every canvas and both captures use this mapping.
 */

/** MediaPipe Pose landmark indices used here. */
export const LM = {
  NOSE: 0,
  L_EAR: 7,
  R_EAR: 8,
  MOUTH_L: 9,
  MOUTH_R: 10,
  L_SHOULDER: 11,
  R_SHOULDER: 12,
  L_ELBOW: 13,
  R_ELBOW: 14,
  L_WRIST: 15,
  R_WRIST: 16,
  L_INDEX: 19,
  R_INDEX: 20,
  L_HIP: 23,
  R_HIP: 24,
  L_KNEE: 25,
  R_KNEE: 26,
  L_ANKLE: 27,
  R_ANKLE: 28,
} as const

/** Bones drawn on the debug canvas (upper body, arms and legs; the face is left out). */
export const SKELETON: ReadonlyArray<readonly [number, number]> = [
  [LM.L_SHOULDER, LM.R_SHOULDER],
  [LM.L_SHOULDER, LM.L_ELBOW],
  [LM.L_ELBOW, LM.L_WRIST],
  [LM.R_SHOULDER, LM.R_ELBOW],
  [LM.R_ELBOW, LM.R_WRIST],
  [LM.L_SHOULDER, LM.L_HIP],
  [LM.R_SHOULDER, LM.R_HIP],
  [LM.L_HIP, LM.R_HIP],
  [LM.L_HIP, LM.L_KNEE],
  [LM.L_KNEE, LM.L_ANKLE],
  [LM.R_HIP, LM.R_KNEE],
  [LM.R_KNEE, LM.R_ANKLE],
]

/** The stage is portrait 3:4, the same shape CatVTON works in (768 x 1024). */
export const STAGE_ASPECT = 3 / 4

export interface Point {
  x: number
  y: number
}

/** The part of a landmark this module reads (matches MediaPipe's NormalizedLandmark). */
export interface LandmarkLike {
  x: number
  y: number
  z?: number
  visibility?: number
  presence?: number
}

export interface StageView {
  videoWidth: number
  videoHeight: number
  /** Stage size in CSS pixels. */
  width: number
  height: number
  mirror: boolean
}

/**
 * How sure the model is that a landmark is really there and in view.
 * Some builds report visibility as 0 for every point; presence is used then.
 */
export function landmarkScore(lm: LandmarkLike | undefined): number {
  if (!lm) return 0
  const visibility = typeof lm.visibility === 'number' && lm.visibility > 0 ? lm.visibility : null
  const presence = typeof lm.presence === 'number' ? lm.presence : null
  if (visibility !== null && presence !== null) return Math.min(visibility, presence)
  return visibility ?? presence ?? 0
}

/** The rectangle of the camera frame (in video pixels) that the cover-fit stage shows. */
export function visibleCrop(videoWidth: number, videoHeight: number, stageAspect = STAGE_ASPECT) {
  const videoAspect = videoWidth / videoHeight
  if (videoAspect > stageAspect) {
    const sw = videoHeight * stageAspect
    return { sx: (videoWidth - sw) / 2, sy: 0, sw, sh: videoHeight }
  }
  const sh = videoWidth / stageAspect
  return { sx: 0, sy: (videoHeight - sh) / 2, sw: videoWidth, sh }
}

/** Maps a normalized landmark to stage pixels, applying the cover crop and the mirror. */
export function toStage(lm: { x: number; y: number }, view: StageView): Point {
  const scale = Math.max(view.width / view.videoWidth, view.height / view.videoHeight)
  const offsetX = (view.width - view.videoWidth * scale) / 2
  const offsetY = (view.height - view.videoHeight * scale) / 2
  const x = offsetX + lm.x * view.videoWidth * scale
  const y = offsetY + lm.y * view.videoHeight * scale
  return { x: view.mirror ? view.width - x : x, y }
}

export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
export const scale = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k })
export const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
export const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export const len = (a: Point) => Math.hypot(a.x, a.y)
export const norm = (a: Point): Point => {
  const l = Math.hypot(a.x, a.y) || 1
  return { x: a.x / l, y: a.y / l }
}
export const lerpP = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export type OverlaySlot = 'upper' | 'dress' | 'lower'

export function overlaySlot(category: Category): OverlaySlot | null {
  if (category === 'top' || category === 'outerwear') return 'upper'
  if (category === 'dress') return 'dress'
  if (category === 'bottom') return 'lower'
  return null
}

/** Draw order: trousers first, then the dress or top, outerwear last (on the outside). */
export function overlayOrder(items: ClothingItem[]): ClothingItem[] {
  const rank: Partial<Record<Category, number>> = { bottom: 0, dress: 1, top: 2, outerwear: 3 }
  return items.filter(i => overlaySlot(i.category)).sort((a, b) => (rank[a.category] ?? 9) - (rank[b.category] ?? 9))
}
