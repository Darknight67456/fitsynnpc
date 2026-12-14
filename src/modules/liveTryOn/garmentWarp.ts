import type { ClothingItem } from '../../types'
import type { BodyFrame } from './bodyTracker'
import { DEFAULT_FIT, fitGarment, pointInPolygon, triangleAffine, type FitConfig, type GarmentFit } from './garmentFit'
import type { GarmentAnchors, Pt } from './garmentGeometry'
import { add, norm, scale, sub } from './poseMath'

/**
 * Canvas rendering of fitted garments: the body panel as a piecewise-affine triangle mesh,
 * sleeves as rigid pieces rotated to the arms, then hands/forearms in front of the torso
 * cut back out of the overlay. Used for the live overlay and for the outfit screenshot.
 */

export interface GarmentPieces {
  width: number
  height: number
  /** Garment without its sleeves (whole garment for trousers/skirts and sleeveless tops). */
  body: HTMLCanvasElement
  sleeveL: HTMLCanvasElement | null
  sleeveR: HTMLCanvasElement | null
}

/** A garment ready for the live overlay. Anchors are in sprite pixels. */
export interface GarmentAsset {
  sprite: HTMLCanvasElement
  anchors: GarmentAnchors
  pieces: GarmentPieces
  source: 'processed' | 'transparent_photo' | 'cutout'
  suitability: 'good' | 'warning'
  issues: string[]
}

const MESH_COLS = 4
const MESH_ROWS = 6

function canvasOf(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available in this browser.')
  return { c, ctx }
}

/** Splits the sprite into body panel and sleeves along the panel outlines. */
export function buildPieces(sprite: HTMLCanvasElement, a: GarmentAnchors): GarmentPieces {
  const { width: w, height: h } = sprite
  if (a.kind === 'lower' || !a.outlineL || !a.outlineR) {
    return { width: w, height: h, body: sprite, sleeveL: null, sleeveR: null }
  }
  const outlineL = a.outlineL
  const outlineR = a.outlineR
  const clipTo = (ctx: CanvasRenderingContext2D, poly: Pt[]) => {
    ctx.beginPath()
    poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
    ctx.clip()
  }
  const leftEdge = a.sleeveL ? outlineL : [{ x: -1, y: -1 }, { x: -1, y: h + 1 }]
  const rightEdge = a.sleeveR ? outlineR : [{ x: w + 1, y: -1 }, { x: w + 1, y: h + 1 }]
  const body = canvasOf(w, h)
  // Extend the panel to the top edge so the collar is kept.
  clipTo(body.ctx, [{ x: leftEdge[0].x, y: -1 }, ...leftEdge, ...[...rightEdge].reverse(), { x: rightEdge[0].x, y: -1 }])
  body.ctx.drawImage(sprite, 0, 0)
  const sleeve = (edge: Pt[], side: -1 | 1) => {
    const piece = canvasOf(w, h)
    const outer = side < 0 ? -1 : w + 1
    // A sliver of overlap with the panel hides the seam when the sleeve turns.
    const shift = side < 0 ? 2 : -2
    clipTo(piece.ctx, [{ x: outer, y: -1 }, ...edge.map(p => ({ x: p.x + shift, y: p.y })), { x: outer, y: h + 1 }])
    piece.ctx.drawImage(sprite, 0, 0)
    return piece.c
  }
  return {
    width: w,
    height: h,
    body: body.c,
    sleeveL: a.sleeveL ? sleeve(outlineL, -1) : null,
    sleeveR: a.sleeveR ? sleeve(outlineR, 1) : null,
  }
}

function drawTriangle(ctx: CanvasRenderingContext2D, img: HTMLCanvasElement, s: [Pt, Pt, Pt], d: [Pt, Pt, Pt]) {
  const m = triangleAffine(s[0], s[1], s[2], d[0], d[1], d[2])
  if (!m) return
  // Grow the clip a little so neighbouring triangles overlap (no hairline seams).
  const cx = (d[0].x + d[1].x + d[2].x) / 3
  const cy = (d[0].y + d[1].y + d[2].y) / 3
  ctx.save()
  ctx.beginPath()
  d.forEach((p, i) => {
    const dx = p.x - cx
    const dy = p.y - cy
    const l = Math.hypot(dx, dy) || 1
    const x = p.x + (dx / l) * 0.8
    const y = p.y + (dy / l) * 0.8
    if (i) ctx.lineTo(x, y)
    else ctx.moveTo(x, y)
  })
  ctx.closePath()
  ctx.clip()
  ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5])
  const minX = Math.max(0, Math.floor(Math.min(s[0].x, s[1].x, s[2].x)) - 2)
  const minY = Math.max(0, Math.floor(Math.min(s[0].y, s[1].y, s[2].y)) - 2)
  const maxX = Math.min(img.width, Math.ceil(Math.max(s[0].x, s[1].x, s[2].x)) + 2)
  const maxY = Math.min(img.height, Math.ceil(Math.max(s[0].y, s[1].y, s[2].y)) + 2)
  if (maxX > minX && maxY > minY) ctx.drawImage(img, minX, minY, maxX - minX, maxY - minY, minX, minY, maxX - minX, maxY - minY)
  ctx.restore()
}

/** Draws one fitted garment: sleeves first, the warped body panel on top. */
export function drawGarment(ctx: CanvasRenderingContext2D, asset: GarmentAsset, fit: GarmentFit) {
  const { pieces, anchors: a } = asset
  for (const [piece, sf] of [
    [pieces.sleeveL, fit.sleeveL],
    [pieces.sleeveR, fit.sleeveR],
  ] as const) {
    if (!piece || !sf) continue
    ctx.save()
    ctx.translate(sf.dest.x, sf.dest.y)
    ctx.rotate(sf.angle)
    ctx.scale(fit.scale, fit.scale)
    ctx.drawImage(piece, -sf.pivot.x, -sf.pivot.y)
    ctx.restore()
  }
  // Mesh over the panel: from the panel's left/right extent and top to bottom of the sprite.
  const xs = [...(a.outlineL ?? []), ...(a.outlineR ?? []), a.hemL, a.hemR, a.waistL ?? a.hemL, a.waistR ?? a.hemR].map(p => p.x)
  const x0 = Math.max(0, Math.min(...xs) - 4)
  const x1 = Math.min(pieces.width, Math.max(...xs) + 4)
  const y0 = 0
  const y1 = pieces.height
  const grid: Pt[][] = []
  const src: Pt[][] = []
  for (let r = 0; r <= MESH_ROWS; r++) {
    grid.push([])
    src.push([])
    for (let col = 0; col <= MESH_COLS; col++) {
      const p = { x: x0 + ((x1 - x0) * col) / MESH_COLS, y: y0 + ((y1 - y0) * r) / MESH_ROWS }
      src[r].push(p)
      grid[r].push(fit.map(p))
    }
  }
  for (let r = 0; r < MESH_ROWS; r++) {
    for (let col = 0; col < MESH_COLS; col++) {
      const s00 = src[r][col], s10 = src[r][col + 1], s01 = src[r + 1][col], s11 = src[r + 1][col + 1]
      const d00 = grid[r][col], d10 = grid[r][col + 1], d01 = grid[r + 1][col], d11 = grid[r + 1][col + 1]
      drawTriangle(ctx, pieces.body, [s00, s10, s11], [d00, d10, d11])
      drawTriangle(ctx, pieces.body, [s00, s11, s01], [d00, d11, d01])
    }
  }
}

/**
 * Hands (and forearms of short sleeves) that are in front of the torso are cut back out
 * of the overlay so they appear in front of the clothes, using the arm landmarks
 * (no segmentation model needed).
 */
export function occludeHands(ctx: CanvasRenderingContext2D, body: BodyFrame, keepForearms: boolean) {
  const sw = body.shoulderWidth
  const grow = (p: Pt, c: Pt, k: number) => add(c, scale(sub(p, c), k))
  const c = body.torsoCenter
  const torso = [body.shoulderL, body.shoulderR, body.hipR, body.hipL].map(p => grow(p, c, 1.35))
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.lineCap = 'round'
  for (const arm of [body.armL, body.armR]) {
    if (!arm.wrist || !arm.elbow || !arm.hand) continue
    if (!pointInPolygon(arm.hand, torso) && !pointInPolygon(arm.wrist, torso)) continue
    if (!keepForearms) {
      ctx.lineWidth = sw * 0.2
      ctx.beginPath()
      const start = add(arm.elbow, scale(norm(sub(arm.wrist, arm.elbow)), sw * 0.12))
      ctx.moveTo(start.x, start.y)
      ctx.lineTo(arm.wrist.x, arm.wrist.y)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(arm.hand.x, arm.hand.y, sw * 0.15, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

export interface OutfitLayer {
  item: ClothingItem
  asset: GarmentAsset
}

/** Draws every garment of the outfit (in layer order) on `ctx`, whose units are stage pixels. */
export function renderOutfit(ctx: CanvasRenderingContext2D, body: BodyFrame, layers: OutfitLayer[], cfg: FitConfig = DEFAULT_FIT) {
  let longSleeves = false
  let drew = false
  for (const { item, asset } of layers) {
    const fit = fitGarment(item, asset.anchors, body, cfg)
    if (!fit) continue
    drawGarment(ctx, asset, fit)
    drew = true
    if (item.category !== 'bottom') longSleeves = longSleeves || fit.longSleeves
  }
  if (drew) occludeHands(ctx, body, longSleeves)
  return drew
}
