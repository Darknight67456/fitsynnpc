import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Category, ClothingItem } from '../../types'
import { DEMO_ITEM_PREFIX } from '../catalog/demoGarment'
import { removePhotoBackground } from '../wardrobe/photoTools'
import { analyzeGarmentMask, solidifyInterior, suitabilityOf, transformAnchors, type GarmentAnchors, type SleeveHint } from './garmentGeometry'
import { buildPieces, type GarmentAsset } from './garmentWarp'
import { eraseAboveCollar, needsHangerCleanup } from './hangerCleanup'
import { overlaySlot } from './poseMath'

/**
 * Garment pictures for the live overlay, best source first:
 *  1. processed catalog asset (public/live-tryon/, made by the dev-only batch step):
 *     transparent WebP + anchors + suitability, loads instantly;
 *  2. a photo that already has a transparent background (wardrobe cut-outs);
 *  3. an opaque photo: the user can make a cut-out on demand with the background
 *     remover the wardrobe upload uses (runs in the browser, nothing is uploaded).
 * Original catalog JPGs are never changed. Runtime cut-outs stay in memory.
 */

export const LIVE_TRYON_BASE = `${import.meta.env.BASE_URL}live-tryon/`
export const MANIFEST_SCHEMA = 'fitsync-live-tryon/1'
/** Longest side of a garment sprite; the stage is at most ~900 device pixels wide. */
export const SPRITE_MAX_SIDE = 800

export interface ManifestEntry {
  /** Relative to LIVE_TRYON_BASE; absent for unsuitable items. */
  file?: string
  width: number
  height: number
  category: Category
  suitability: 'good' | 'warning' | 'unsuitable'
  issues: string[]
  anchors?: GarmentAnchors
  source: { image: string; sha256: string }
}

export interface LiveTryOnManifest {
  schema: string
  generatedAt: string
  generator: string
  items: Record<string, ManifestEntry>
}

export type GarmentOverlayState =
  | { status: 'unsupported'; reason: string }
  | { status: 'loading' }
  | { status: 'ready'; asset: GarmentAsset }
  | { status: 'unsuitable'; issues: string[] }
  | { status: 'opaque' }
  | { status: 'cutting'; percent: number }
  | { status: 'error'; message: string }

let manifestJob: Promise<LiveTryOnManifest | null> | null = null
export function loadManifest(): Promise<LiveTryOnManifest | null> {
  manifestJob ??= fetch(`${LIVE_TRYON_BASE}manifest.json`, { cache: 'no-cache' })
    .then(async res => {
      const type = res.headers.get('content-type') ?? ''
      if (!res.ok || !type.includes('json')) return null
      const data = (await res.json()) as LiveTryOnManifest
      return data?.schema === MANIFEST_SCHEMA ? data : null
    })
    .catch(() => null)
  return manifestJob
}

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url, { mode: 'cors' })
  if (!res.ok) throw new Error(`Could not load the garment photo (HTTP ${res.status}).`)
  return res.blob()
}

function canvasFromBitmap(bitmap: ImageBitmap, maxSide: number) {
  const k = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * k))
  canvas.height = Math.max(1, Math.round(bitmap.height * k))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas is not available in this browser.')
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return { canvas, ctx }
}

/** True when a picture already has a real transparent background (not just a few clear pixels). */
export function hasTransparentBackground(alpha: ArrayLike<number>, w: number, h: number): boolean {
  let clear = 0
  for (let i = 0; i < w * h; i++) if (alpha[i] < 20) clear++
  const corners = [alpha[0], alpha[w - 1], alpha[(h - 1) * w], alpha[h * w - 1]].filter(a => a < 20).length
  return clear / (w * h) >= 0.08 && corners >= 3
}

export interface PreparedGarment {
  sprite: HTMLCanvasElement
  anchors: GarmentAnchors
  issues: string[]
}

/** Sleeve length from catalog tags ('long-sleeve', 'short-sleeve', 'sleeveless'). */
export function sleeveHintOf(tags: string[]): SleeveHint {
  if (tags.includes('long-sleeve')) return 'long_sleeve'
  if (tags.includes('short-sleeve')) return 'short_sleeve'
  if (tags.includes('sleeveless')) return 'sleeveless'
  return null
}

/**
 * Turns a picture with transparency into a trimmed sprite + anchors. Returns null when
 * `requireTransparency` is set and the picture has a solid background.
 */
export async function prepareGarment(
  blob: Blob,
  category: Category,
  requireTransparency: boolean,
  sleeve: SleeveHint = null
): Promise<PreparedGarment | null> {
  const kind = overlaySlot(category)
  if (!kind) return null
  const bitmap = await createImageBitmap(blob)
  const { canvas, ctx } = canvasFromBitmap(bitmap, 1024)
  bitmap.close()
  const { width: w, height: h } = canvas
  const image = ctx.getImageData(0, 0, w, h)
  const rgba = image.data
  const raw = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) raw[i] = rgba[i * 4 + 3]
  if (requireTransparency && !hasTransparentBackground(raw, w, h)) return null
  // Fill see-through patches that background removal leaves on light fabric.
  const { alpha, repairedShare } = solidifyInterior(raw, w, h)
  if (repairedShare > 0.002) {
    for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = alpha[i]
    ctx.putImageData(image, 0, 0)
  }
  const analysis = analyzeGarmentMask(alpha, w, h, kind, sleeve)
  // Small fills (soft alpha inside the fabric) are routine; only report real see-through patches.
  if (repairedShare > 0.1) analysis.issues.push('transparency_repaired')
  const { x, y, w: cw, h: ch } = analysis.crop
  const k = Math.min(1, SPRITE_MAX_SIDE / Math.max(cw, ch))
  const sprite = document.createElement('canvas')
  sprite.width = Math.max(1, Math.round(cw * k))
  sprite.height = Math.max(1, Math.round(ch * k))
  const sctx = sprite.getContext('2d')
  if (!sctx) throw new Error('Canvas is not available in this browser.')
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(canvas, x, y, cw, ch, 0, 0, sprite.width, sprite.height)
  return { sprite, anchors: transformAnchors(analysis.anchors, -x, -y, k), issues: analysis.issues }
}

function toAsset(p: PreparedGarment, source: GarmentAsset['source']): GarmentOverlayState {
  const suitability = suitabilityOf(p.issues)
  if (suitability === 'unsuitable') return { status: 'unsuitable', issues: p.issues }
  if (needsHangerCleanup(p.anchors, p.issues)) eraseAboveCollar(p.sprite, p.anchors)
  return { status: 'ready', asset: { sprite: p.sprite, anchors: p.anchors, pieces: buildPieces(p.sprite, p.anchors), source, suitability, issues: p.issues } }
}

async function loadProcessed(entry: ManifestEntry): Promise<GarmentOverlayState> {
  if (entry.suitability === 'unsuitable' || !entry.file || !entry.anchors) return { status: 'unsuitable', issues: entry.issues }
  const bitmap = await createImageBitmap(await fetchBlob(`${LIVE_TRYON_BASE}${entry.file}`))
  const { canvas } = canvasFromBitmap(bitmap, SPRITE_MAX_SIDE)
  bitmap.close()
  const k = canvas.width / entry.width
  const anchors = k === 1 ? entry.anchors : transformAnchors(entry.anchors, 0, 0, k)
  if (needsHangerCleanup(anchors, entry.issues)) eraseAboveCollar(canvas, anchors)
  return {
    status: 'ready',
    asset: { sprite: canvas, anchors, pieces: buildPieces(canvas, anchors), source: 'processed', suitability: entry.suitability, issues: entry.issues },
  }
}

const resolved = new Map<string, Promise<GarmentOverlayState>>()
const cutouts = new Map<string, GarmentOverlayState>()

/** First automatic look at a garment (no background removal yet). */
function resolveGarment(item: ClothingItem): Promise<GarmentOverlayState> {
  const url = item.image_url!
  const key = `${item.id}|${url}|${item.category}`
  let job = resolved.get(key)
  if (!job) {
    job = (async () => {
      if (item.id.startsWith(DEMO_ITEM_PREFIX)) {
        const entry = (await loadManifest())?.items[item.id.slice(DEMO_ITEM_PREFIX.length)]
        if (entry) return loadProcessed(entry)
      }
      const prepared = await prepareGarment(await fetchBlob(url), item.category, true, sleeveHintOf(item.tags))
      return prepared ? toAsset(prepared, 'transparent_photo') : ({ status: 'opaque' } as const)
    })()
    job.catch(() => resolved.delete(key))
    resolved.set(key, job)
  }
  return job
}

function baseState(item: ClothingItem): GarmentOverlayState {
  if (!overlaySlot(item.category)) return { status: 'unsupported', reason: `${item.category} is not drawn on the live camera` }
  if (!item.image_url) return { status: 'unsupported', reason: 'no photo' }
  return cutouts.get(`${item.id}|${item.image_url}`) ?? { status: 'loading' }
}

/** Overlay state per worn garment, plus an action that makes a cut-out for an opaque photo. */
export function useGarmentOverlays(garments: ClothingItem[]) {
  // Filled by async callbacks only, so switching garments never resets finished work.
  const [found, setFound] = useState<Record<string, GarmentOverlayState>>({})

  useEffect(() => {
    let cancelled = false
    for (const item of garments) {
      if (baseState(item).status !== 'loading') continue
      const key = `${item.id}|${item.image_url}`
      resolveGarment(item)
        .then(state => {
          if (!cancelled) setFound(prev => (prev[key] ? prev : { ...prev, [key]: state }))
        })
        .catch((err: unknown) => {
          if (!cancelled)
            setFound(prev => (prev[key] ? prev : { ...prev, [key]: { status: 'error', message: err instanceof Error ? err.message : 'Could not read the garment photo.' } }))
        })
    }
    return () => {
      cancelled = true
    }
  }, [garments])

  const states = useMemo(() => {
    const out: Record<string, GarmentOverlayState> = {}
    for (const item of garments) {
      const base = baseState(item)
      out[item.id] = base.status === 'loading' ? (found[`${item.id}|${item.image_url}`] ?? base) : base
    }
    return out
  }, [garments, found])

  const makeCutout = useCallback(async (item: ClothingItem) => {
    const url = item.image_url
    if (!url) return
    const key = `${item.id}|${url}`
    const set = (state: GarmentOverlayState) => setFound(prev => ({ ...prev, [key]: state }))
    set({ status: 'cutting', percent: 0 })
    try {
      const png = await removePhotoBackground(await fetchBlob(url), percent =>
        setFound(prev => (prev[key]?.status === 'cutting' ? { ...prev, [key]: { status: 'cutting', percent } } : prev))
      )
      const prepared = await prepareGarment(png, item.category, false, sleeveHintOf(item.tags))
      const state: GarmentOverlayState = prepared ? toAsset(prepared, 'cutout') : { status: 'unsuitable', issues: ['no_garment'] }
      cutouts.set(key, state)
      set(state)
    } catch (err) {
      set({ status: 'error', message: err instanceof Error ? err.message : 'The cut-out did not work for this photo.' })
    }
  }, [])

  return { states, makeCutout }
}
