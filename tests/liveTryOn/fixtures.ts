// Synthetic, repeatable inputs for the Live Try-On tests (no camera, no MediaPipe).
import type { LandmarkLike, StageView } from '../../src/modules/liveTryOn/poseMath.ts'

export const VIDEO_W = 1280
export const VIDEO_H = 720

export function stageView(mirror = true, width = 450, height = 600): StageView {
  return { videoWidth: VIDEO_W, videoHeight: VIDEO_H, width, height, mirror }
}

export interface PersonSpec {
  /** Centre of the shoulders in video pixels. */
  cx?: number
  shoulderY?: number
  /** Shoulder-joint distance in video pixels. */
  sw?: number
  /** Shoulder roll in radians (clockwise on screen). */
  roll?: number
  vis?: number
  hipVis?: number
  /** Arms hanging down (default) or wrists crossed in front of the torso. */
  arms?: 'down' | 'front'
}

/**
 * A frontal person as MediaPipe would report it (33 landmarks, normalized to the frame).
 * The person's left side (odd ids) is image-right, as in a real, un-mirrored camera frame.
 */
export function person(spec: PersonSpec = {}): LandmarkLike[] {
  const { cx = 640, shoulderY = 230, sw = 120, roll = 0, vis = 0.95, hipVis = vis, arms = 'down' } = spec
  const torso = sw * 1.3
  const pts: [number, number, number][] = new Array(33).fill(null).map(() => [cx, shoulderY, 0.2])
  // Local frame: x to image-right, y down; rotate by roll around the shoulder centre.
  const put = (id: number, lx: number, ly: number, v = vis) => {
    const c = Math.cos(roll)
    const s = Math.sin(roll)
    pts[id] = [cx + lx * c - ly * s, shoulderY + lx * s + ly * c, v]
  }
  put(0, 0, -sw * 0.75)
  put(2, sw * 0.12, -sw * 0.85)
  put(5, -sw * 0.12, -sw * 0.85)
  put(7, sw * 0.3, -sw * 0.75)
  put(8, -sw * 0.3, -sw * 0.75)
  put(9, sw * 0.08, -sw * 0.6)
  put(10, -sw * 0.08, -sw * 0.6)
  put(11, sw / 2, 0)
  put(12, -sw / 2, 0)
  if (arms === 'down') {
    put(13, sw * 0.62, torso * 0.6)
    put(14, -sw * 0.62, torso * 0.6)
    put(15, sw * 0.66, torso * 1.15)
    put(16, -sw * 0.66, torso * 1.15)
    put(19, sw * 0.67, torso * 1.27)
    put(20, -sw * 0.67, torso * 1.27)
  } else {
    put(13, sw * 0.62, torso * 0.6)
    put(14, -sw * 0.62, torso * 0.6)
    put(15, sw * 0.1, torso * 0.55)
    put(16, -sw * 0.1, torso * 0.55)
    put(19, 0, torso * 0.5)
    put(20, 0, torso * 0.5)
  }
  put(23, sw * 0.33, torso, hipVis)
  put(24, -sw * 0.33, torso, hipVis)
  put(25, sw * 0.3, torso * 1.9)
  put(26, -sw * 0.3, torso * 1.9)
  put(27, sw * 0.3, torso * 2.75)
  put(28, -sw * 0.3, torso * 2.75)
  return pts.map(([x, y, v]) => ({ x: x / VIDEO_W, y: y / VIDEO_H, z: 0, visibility: v, presence: v }))
}

/** A mask (alpha 0/255) drawn from rectangles. */
export function mask(w: number, h: number, rects: [number, number, number, number][]): Uint8Array {
  const a = new Uint8Array(w * h)
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) a[y * w + x] = 255
  return a
}

/**
 * Flat-lay T-shirt, 400x400 with typical proportions (length ~1.5x seam width): body panel
 * x 120..280 from y 60 to 290, short sleeves 40..120 and 280..360 between y 70 and 150.
 * Optional hanger hook above the collar.
 */
export function tshirtMask(withHook = false): Uint8Array {
  const rects: [number, number, number, number][] = [
    [120, 60, 280, 290], // body
    [40, 70, 120, 150], // left sleeve
    [280, 70, 360, 150], // right sleeve
  ]
  if (withHook) rects.push([197, 20, 203, 60])
  return mask(400, 400, rects)
}

/**
 * A realistic flat-lay tee, 600x600: the top is the narrow collar/shoulder area, the sleeves
 * start below it (so the widest rows are the sleeves, not the top), and a 4 px button-placket
 * gap splits the body down the middle. Body 180..420, y 80..440; shoulders slope 80->110;
 * sleeves 70..180 / 420..530 from y 110 to 210 (underarm at 210).
 */
export function realisticTeeMask(): Uint8Array {
  const rects: [number, number, number, number][] = [
    [240, 80, 298, 110], // left of the collar / shoulder slope
    [302, 80, 360, 110],
    [180, 95, 298, 440], // body (left half)
    [302, 95, 420, 440], // body (right half), 4 px placket gap at 298..302
    [70, 110, 180, 210], // left sleeve
    [420, 110, 530, 210], // right sleeve
  ]
  return mask(600, 600, rects)
}

/** Long sleeves lying along the body (no width step): 600x600, body 200..400, sleeves 130..200 / 400..470 down to y 470. */
export function longSleeveMask(): Uint8Array {
  return mask(600, 600, [
    [200, 80, 400, 480],
    [130, 100, 200, 470],
    [400, 100, 470, 470],
  ])
}

/** Trousers 300x500: waistband 80..220 from y 20 to 120, legs 80..145 and 155..220 down to y 480. */
export function trousersMask(): Uint8Array {
  return mask(300, 500, [
    [80, 20, 220, 120],
    [80, 120, 145, 480],
    [155, 120, 220, 480],
  ])
}
