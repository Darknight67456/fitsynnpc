/**
 * DEV-ONLY visual validation for Live Try-On garment alignment (not imported by the app).
 *
 * Builds repeatable "camera" frames from a still fixture (moved, scaled, tilted, cropped),
 * runs the real MediaPipe Pose Landmarker on them, then renders
 *   - AFTER:  the new tracker + anchor-based mesh fit (exactly what the app draws), and
 *   - BEFORE: the previous bounding-box placement (re-implemented here for comparison),
 * saves both as PNGs to ../_livetryon_audit/evidence and returns placement measurements.
 *
 *   const h = await import('/src/modules/liveTryOn/dev/visualHarness.ts')
 *   await h.runVisualValidation()
 */
import type { ClothingItem } from '../../../types'
import { BodyTracker, type BodyFrame } from '../bodyTracker'
import { loadManifest, LIVE_TRYON_BASE } from '../garmentAssets'
import { fitGarment } from '../garmentFit'
import { analyzeGarmentMask, type GarmentAnchors } from '../garmentGeometry'
import { buildPieces, renderOutfit, type GarmentAsset } from '../garmentWarp'
import { createImagePoseDetector } from '../poseLandmarker'
import { SKELETON, STAGE_ASPECT, dist, landmarkScore, mid, toStage, visibleCrop, type LandmarkLike, type StageView } from '../poseMath'
import { saveEvidence } from './prepareCatalogGarments'

const VW = 1280
const VH = 720
const STAGE_W = 450
const STAGE_H = 600

export interface Scenario {
  name: string
  dx?: number
  scale?: number
  rotateDeg?: number
  /** Hide the fixture below this fraction of its height (hips leaving the frame). */
  clipBelow?: number
  hidden?: boolean
  fixture?: 'front' | 'angled'
}

export const SCENARIOS: Scenario[] = [
  { name: 'upright' },
  { name: 'move-left', dx: -170 },
  { name: 'move-right', dx: 170 },
  { name: 'closer', scale: 1.3 },
  { name: 'farther', scale: 0.72 },
  { name: 'tilt-8deg', rotateDeg: 8 },
  { name: 'partly-outside', dx: 520 },
  { name: 'hips-hidden', clipBelow: 0.42 },
  { name: 'left-frame', hidden: true },
  { name: 'angled-pose', fixture: 'angled' },
]

const images = new Map<string, HTMLImageElement>()
async function img(src: string) {
  let im = images.get(src)
  if (!im) {
    im = new Image()
    im.src = src
    await im.decode()
    images.set(src, im)
  }
  return im
}

async function cameraFrame(s: Scenario) {
  const c = document.createElement('canvas')
  c.width = VW
  c.height = VH
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#ebe8e2'
  ctx.fillRect(0, 0, VW, VH)
  if (s.hidden) return c
  const im = await img(s.fixture === 'angled' ? '/__livetest__/angled.jpg' : '/__livetest__/front.png')
  const k = ((s.scale ?? 1) * VH * 0.98) / im.height
  const w = im.width * k
  const h = im.height * k
  ctx.save()
  ctx.translate(VW / 2 + (s.dx ?? 0), VH / 2 + VH * 0.01)
  ctx.rotate(((s.rotateDeg ?? 0) * Math.PI) / 180)
  if (s.clipBelow !== undefined) {
    ctx.beginPath()
    ctx.rect(-w / 2, -h / 2, w, h * s.clipBelow)
    ctx.clip()
  }
  ctx.drawImage(im, -w / 2, -h / 2, w, h)
  ctx.restore()
  return c
}

function garmentItem(id: string, category: ClothingItem['category'], tags: string[] = []): ClothingItem {
  return {
    id: `demo-catalog:${id}`, user_id: 'demo-catalog', name: id, image_url: null, category, color: '#888', pattern: '', fabric: null,
    season: 'all', formality: 3, tags, wear_count: 0, last_worn_at: null,
  }
}

async function processedAsset(id: string): Promise<GarmentAsset | null> {
  const entry = (await loadManifest())?.items[id]
  if (!entry?.file || !entry.anchors) return null
  const im = await img(`${LIVE_TRYON_BASE}${entry.file}`)
  const c = document.createElement('canvas')
  c.width = im.width
  c.height = im.height
  c.getContext('2d')!.drawImage(im, 0, 0)
  return { sprite: c, anchors: entry.anchors, pieces: buildPieces(c, entry.anchors), source: 'processed', suitability: entry.suitability === 'good' ? 'good' : 'warning', issues: entry.issues }
}

/** The previous pipeline's sprite: the background-removed photo trimmed to its alpha box (hanger hook included). */
async function legacySprite(image: string): Promise<{ sprite: HTMLCanvasElement; anchors: GarmentAnchors } | null> {
  const { removeBackground } = await import('@imgly/background-removal')
  const blob = await (await fetch(`/demo-catalog/${image}`)).blob()
  const png = await removeBackground(blob, { device: 'gpu', output: { format: 'image/png' } })
  const bm = await createImageBitmap(png)
  const k = Math.min(1, 1024 / Math.max(bm.width, bm.height))
  const c = document.createElement('canvas')
  c.width = Math.round(bm.width * k)
  c.height = Math.round(bm.height * k)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bm, 0, 0, c.width, c.height)
  const d = ctx.getImageData(0, 0, c.width, c.height).data
  let minX = c.width, minY = c.height, maxX = -1, maxY = -1
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++)
      if (d[(y * c.width + x) * 4 + 3] > 24) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
  const t = document.createElement('canvas')
  t.width = maxX - minX + 1
  t.height = maxY - minY + 1
  t.getContext('2d')!.drawImage(c, minX, minY, t.width, t.height, 0, 0, t.width, t.height)
  // Where the real collar/seams of that legacy sprite are (only to measure the old placement).
  const td = t.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, t.width, t.height).data
  const alpha = new Uint8Array(t.width * t.height)
  for (let i = 0; i < alpha.length; i++) alpha[i] = td[i * 4 + 3]
  const a = analyzeGarmentMask(alpha, t.width, t.height, 'upper').anchors
  return { sprite: t, anchors: a }
}

/** The previous placement: bounding box x fixed factor of the shoulder joints, collar = box top. */
function legacyPlacement(item: ClothingItem, body: BodyFrame, aspect: number) {
  const sw = body.shoulderWidth
  const tags = item.tags
  const sleeve = tags.includes('long-sleeve') ? 2.2 : tags.includes('sleeveless') ? 1.4 : tags.includes('short-sleeve') ? 1.9 : 1.95
  const width = sw * (sleeve + (item.category === 'outerwear' ? 0.12 : 0))
  const collar = sw * 0.22
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const height = clamp(body.torsoLength * (item.category === 'outerwear' ? 1.3 : 1.16) + collar, width * aspect * 0.8, width * aspect * 1.3)
  const lean = Math.atan2(-(body.hipMid.x - body.shoulderMid.x), body.hipMid.y - body.shoulderMid.y)
  const angle = clamp(body.shoulderAngle * 0.65 + lean * 0.35, -Math.PI / 4, Math.PI / 4)
  return { anchor: body.shoulderMid, angle, width, height, top: -collar }
}

function stageImage(frame: HTMLCanvasElement, view: StageView) {
  const c = document.createElement('canvas')
  c.width = STAGE_W
  c.height = STAGE_H
  const ctx = c.getContext('2d')!
  const crop = visibleCrop(VW, VH, STAGE_ASPECT)
  ctx.save()
  if (view.mirror) {
    ctx.translate(STAGE_W, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(frame, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, STAGE_W, STAGE_H)
  ctx.restore()
  return { c, ctx }
}

function drawLandmarks(ctx: CanvasRenderingContext2D, lms: LandmarkLike[] | undefined, view: StageView) {
  if (!lms) return
  const pts = lms.map(l => toStage(l, view))
  ctx.strokeStyle = 'rgba(91,61,245,0.8)'
  ctx.lineWidth = 2
  for (const [a, b] of SKELETON) {
    if (landmarkScore(lms[a]) < 0.5 || landmarkScore(lms[b]) < 0.5) continue
    ctx.beginPath()
    ctx.moveTo(pts[a].x, pts[a].y)
    ctx.lineTo(pts[b].x, pts[b].y)
    ctx.stroke()
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100

export async function runVisualValidation(opts: { garments?: { id: string; category: ClothingItem['category']; tags?: string[]; image?: string }[]; scenarios?: Scenario[]; save?: boolean } = {}) {
  const garments = opts.garments ?? [{ id: '1db7556914ff7431', category: 'top', tags: ['short-sleeve'], image: 'images/edited_clothing/1db7556914ff-ChatGPT-Image-Nov-9-2026-12_33_39-PM-2.jpg' }]
  const scenarios = opts.scenarios ?? SCENARIOS
  const detector = await createImagePoseDetector()
  const view: StageView = { videoWidth: VW, videoHeight: VH, width: STAGE_W, height: STAGE_H, mirror: true }
  const results: Record<string, unknown>[] = []
  try {
    for (const g of garments) {
      const item = garmentItem(g.id, g.category, g.tags)
      const asset = await processedAsset(g.id)
      const legacy = g.image ? await legacySprite(g.image) : null
      for (const s of scenarios) {
        const frame = await cameraFrame(s)
        const lms = detector.detect(frame).landmarks[0]
        const tracker = new BodyTracker()
        let t = 0
        if (s.clipBelow !== undefined) {
          // Hips disappearing *temporarily*: the user was fully visible a moment ago.
          const full = detector.detect(await cameraFrame({ name: 'prime' })).landmarks[0]
          for (let i = 0; i < 3; i++) tracker.update(full, view, (t += 33))
        }
        let out = tracker.update(lms, view, (t += 33))
        for (let i = 1; i < 3; i++) out = tracker.update(lms, view, (t += 33))
        const body = out.body
        const row: Record<string, unknown> = { garment: g.id, scenario: s.name, tracked: Boolean(body), issue: out.issue, hipsEstimated: body?.hipsEstimated ?? null }

        // AFTER
        const after = stageImage(frame, view)
        if (body && asset) {
          const layer = document.createElement('canvas')
          layer.width = STAGE_W
          layer.height = STAGE_H
          renderOutfit(layer.getContext('2d')!, body, [{ item, asset }])
          after.ctx.drawImage(layer, 0, 0)
          const fit = fitGarment(item, asset.anchors, body)!
          const [tl, tr, br, bl] = fit.quad
          row.after = {
            seamWidth_per_shoulderWidth: r2(dist(tl, tr) / body.shoulderWidth),
            neck_minus_neckBase_per_torso: fit.neck ? r2((fit.neck.y - body.neck.y) / body.torsoLength) : null,
            neck_minus_shoulderLine_per_torso: fit.neck ? r2((fit.neck.y - body.shoulderMid.y) / body.torsoLength) : null,
            centre_offset_per_shoulderWidth: r2((mid(tl, tr).x - body.shoulderMid.x) / body.shoulderWidth),
            hem_minus_hipLine_per_torso: r2((mid(bl, br).y - body.hipMid.y) / body.torsoLength),
          }
        }
        // BEFORE
        const before = stageImage(frame, view)
        if (body && legacy) {
          const p = legacyPlacement(item, body, legacy.sprite.height / legacy.sprite.width)
          before.ctx.save()
          before.ctx.translate(p.anchor.x, p.anchor.y)
          before.ctx.rotate(p.angle)
          before.ctx.globalAlpha = 0.96
          before.ctx.drawImage(legacy.sprite, -p.width / 2, p.top, p.width, p.height)
          before.ctx.restore()
          const a = legacy.anchors
          const kx = p.width / legacy.sprite.width
          const ky = p.height / legacy.sprite.height
          if (a.neck && a.shoulderL && a.shoulderR) {
            const neckY = p.anchor.y + p.top + a.neck.y * ky
            row.before = {
              seamWidth_per_shoulderWidth: r2(((a.shoulderR.x - a.shoulderL.x) * kx) / body.shoulderWidth),
              neck_minus_neckBase_per_torso: r2((neckY - body.neck.y) / body.torsoLength),
              neck_minus_shoulderLine_per_torso: r2((neckY - body.shoulderMid.y) / body.torsoLength),
              hem_minus_hipLine_per_torso: r2((p.anchor.y + p.top + a.hemL.y * ky - body.hipMid.y) / body.torsoLength),
            }
          }
        }
        drawLandmarks(after.ctx, undefined, view)
        if (opts.save !== false) {
          await saveEvidence(`after_${g.id.slice(0, 6)}_${s.name}.png`, after.c.toDataURL('image/png'))
          if (legacy) await saveEvidence(`before_${g.id.slice(0, 6)}_${s.name}.png`, before.c.toDataURL('image/png'))
          const dbg = stageImage(frame, view)
          drawLandmarks(dbg.ctx, lms, view)
          await saveEvidence(`landmarks_${s.name}.png`, dbg.c.toDataURL('image/png'))
        }
        results.push(row)
      }
    }
  } finally {
    detector.close()
  }
  if (opts.save !== false) await saveEvidence('results.json', `data:application/json,${encodeURIComponent(JSON.stringify(results, null, 1))}`)
  return results
}
