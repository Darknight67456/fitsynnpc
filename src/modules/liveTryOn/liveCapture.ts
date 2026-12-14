import type { BodyFrame } from './bodyTracker'
import { renderOutfit, type OutfitLayer } from './garmentWarp'
import { STAGE_ASPECT, visibleCrop } from './poseMath'

/** Both captures use CatVTON's canonical portrait size, the same 3:4 crop the stage shows. */
export const CAPTURE_WIDTH = 768
export const CAPTURE_HEIGHT = 1024

/** One hands-free or button capture, kept in memory only. */
export interface LiveShot {
  /** Camera frame + rendered garment overlay (no landmarks, boxes or UI), PNG data URL. */
  outfitPng: string
  /** The untouched camera frame for CatVTON, JPEG data URL. */
  cleanJpeg: string
  /** False when the body was not tracked (or the overlay was off) at the moment of capture. */
  hadOverlay: boolean
  mirrored: boolean
  takenAt: number
}

/** Draws the part of the camera frame the stage shows, mirrored like the stage when asked. */
export function drawCameraFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, mirror: boolean, w: number, h: number) {
  const crop = visibleCrop(video.videoWidth, video.videoHeight, STAGE_ASPECT)
  ctx.save()
  if (mirror) {
    ctx.translate(w, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h)
  ctx.restore()
}

function canvas2d(w: number, h: number) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not capture the camera frame in this browser.')
  return { canvas, ctx }
}

/** The clean frame only: what CatVTON receives. */
export function captureCleanFrame(video: HTMLVideoElement, mirror: boolean): string {
  const { canvas, ctx } = canvas2d(CAPTURE_WIDTH, CAPTURE_HEIGHT)
  drawCameraFrame(ctx, video, mirror, CAPTURE_WIDTH, CAPTURE_HEIGHT)
  return canvas.toDataURL('image/jpeg', 0.92)
}

/**
 * Takes both pictures from the same video frame: the clean frame and the outfit
 * screenshot (frame + garment overlay re-rendered at capture resolution, so it is sharp).
 * Landmarks, the torso box, FPS text and all buttons live on other layers and are never drawn here.
 */
export function composeShot(opts: {
  video: HTMLVideoElement
  mirror: boolean
  /** Latest body the overlay was drawn on, with the stage size it was measured in. */
  overlay: { body: BodyFrame; stageWidth: number; stageHeight: number } | null
  layers: OutfitLayer[]
}): LiveShot {
  const { video, mirror, overlay, layers } = opts
  if (!video.videoWidth) throw new Error('Start the live camera first, then capture again.')
  const clean = canvas2d(CAPTURE_WIDTH, CAPTURE_HEIGHT)
  drawCameraFrame(clean.ctx, video, mirror, CAPTURE_WIDTH, CAPTURE_HEIGHT)

  const outfit = canvas2d(CAPTURE_WIDTH, CAPTURE_HEIGHT)
  outfit.ctx.drawImage(clean.canvas, 0, 0)
  let hadOverlay = false
  if (overlay && layers.length > 0) {
    // The garment layer is rendered on its own canvas so hand cut-outs only remove garment pixels.
    const garments = canvas2d(CAPTURE_WIDTH, CAPTURE_HEIGHT)
    garments.ctx.imageSmoothingQuality = 'high'
    // Stage pixels -> capture pixels (the stage is the same 3:4 crop, just smaller).
    garments.ctx.scale(CAPTURE_WIDTH / overlay.stageWidth, CAPTURE_HEIGHT / overlay.stageHeight)
    hadOverlay = renderOutfit(garments.ctx, overlay.body, layers)
    outfit.ctx.drawImage(garments.canvas, 0, 0)
  }
  return {
    outfitPng: outfit.canvas.toDataURL('image/png'),
    cleanJpeg: clean.canvas.toDataURL('image/jpeg', 0.92),
    hadOverlay,
    mirrored: mirror,
    takenAt: Date.now(),
  }
}
