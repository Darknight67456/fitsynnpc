/**
 * DEV-ONLY batch step that builds the processed Live Try-On garment assets.
 * Not imported by the app, so it is not part of the production bundle.
 *
 * Run it on the dev server (npm run dev, logged in, any page) from the browser console:
 *
 *   const m = await import('/src/modules/liveTryOn/dev/prepareCatalogGarments.ts')
 *   await m.prepareCatalogGarments({ onProgress: console.log })
 *
 * For every top / bottom / dress / outerwear in public/demo-catalog/catalog.json it:
 *   1. skips draped garments (saris) and photos with a person or headed mannequin wearing it,
 *   2. removes the background with the same in-browser remover the wardrobe upload uses
 *      (@imgly/background-removal: runs locally, the photo is not uploaded anywhere),
 *   3. trims the hanger hook, finds the garment anchors and checks for problems,
 *   4. saves a transparent WebP to public/live-tryon/garments/<id>.webp and the anchors,
 *      issues and suitability to public/live-tryon/manifest.json (via the dev-only
 *      /__dev/live-tryon/save endpoint in vite.config.ts).
 * The original catalog JPGs are only read, never changed.
 */
import type { CatalogFile } from '../../catalog/catalogTypes'
import { removePhotoBackground } from '../../wardrobe/photoTools'
import { MANIFEST_SCHEMA, prepareGarment, type LiveTryOnManifest, type ManifestEntry } from '../garmentAssets'
import { suitabilityOf } from '../garmentGeometry'
import { landmarkScore, overlaySlot } from '../poseMath'
import { createImagePoseDetector } from '../poseLandmarker'
import { FaceDetector } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'

const CATALOG_BASE = '/demo-catalog/'

async function save(kind: 'garment' | 'manifest' | 'evidence', name: string, body: Blob | string) {
  const res = await fetch(`/__dev/live-tryon/save?kind=${kind}&name=${encodeURIComponent(name)}`, { method: 'POST', body })
  if (!res.ok) throw new Error(`Saving ${name} failed (HTTP ${res.status}). Is this the Vite dev server?`)
}

export async function saveEvidence(name: string, dataUrl: string) {
  await save('evidence', name, await (await fetch(dataUrl)).blob())
}

/**
 * Same library and model as the wardrobe's removePhotoBackground, but asks for WebGPU first:
 * the default CPU/WASM path takes ~25 s per photo here (single-threaded without
 * cross-origin isolation), which is too slow for ~190 photos. Falls back to the CPU.
 */
let useGpu = true
async function removeBackgroundFast(photo: Blob): Promise<Blob> {
  if (useGpu) {
    try {
      const { removeBackground } = await import('@imgly/background-removal')
      const bitmap = await createImageBitmap(photo)
      const k = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height))
      const c = document.createElement('canvas')
      c.width = Math.round(bitmap.width * k)
      c.height = Math.round(bitmap.height * k)
      c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height)
      bitmap.close()
      const small = await new Promise<Blob>((resolve, reject) => c.toBlob(b => (b ? resolve(b) : reject(new Error('resize failed'))), 'image/png'))
      return await removeBackground(small, { device: 'gpu', output: { format: 'image/png' } })
    } catch (err) {
      console.warn('WebGPU background removal unavailable, using the CPU path.', err)
      useGpu = false
    }
  }
  return removePhotoBackground(photo)
}

/**
 * BlazeFace short-range, used only by this dev batch. Loaded from Google's model bucket at
 * dev time (a catalog photo is analysed locally; nothing is uploaded) so the ~230 KB model
 * does not have to live in the repository.
 */
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite'

async function createFaceDetector(): Promise<FaceDetector> {
  const fileset = { wasmLoaderPath, wasmBinaryPath }
  try {
    return await FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'GPU' },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.6,
    })
  } catch {
    return FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.6,
    })
  }
}

/**
 * The pose model also "finds" bodies in ghost-mannequin and flat-lay product shots and puts
 * the head on the collar. A real face is checked by cropping a square around the predicted
 * head (the face model is short-range, so a full-length photo's small face needs the crop)
 * and running the face detector on it.
 */
function faceAtHead(faces: FaceDetector, photo: ImageBitmap, pose: { x: number; y: number }[]): boolean {
  const sw = Math.hypot((pose[11].x - pose[12].x) * photo.width, (pose[11].y - pose[12].y) * photo.height)
  const side = Math.max(32, sw * 1.4)
  const cx = pose[0].x * photo.width
  const cy = pose[0].y * photo.height
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 256
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#808080'
  ctx.fillRect(0, 0, 256, 256)
  ctx.drawImage(photo, cx - side / 2, cy - side / 2, side, side, 0, 0, 256, 256)
  return faces.detect(c).detections.some(d => (d.categories[0]?.score ?? 0) >= 0.6)
}

/** Share of opaque pixels in the cut-out around the nose and eyes (normalized landmark positions). */
async function headInCutout(cutout: Blob, pose: { x: number; y: number }[]): Promise<boolean> {
  const bm = await createImageBitmap(cutout)
  const c = document.createElement('canvas')
  c.width = bm.width
  c.height = bm.height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bm, 0, 0)
  bm.close()
  const r = Math.max(2, Math.round(Math.min(c.width, c.height) * 0.015))
  let solid = 0
  let total = 0
  for (const k of [0, 2, 5]) {
    const cx = Math.round(pose[k].x * c.width)
    const cy = Math.round(pose[k].y * c.height)
    if (cx < r || cy < r || cx >= c.width - r || cy >= c.height - r) continue
    const d = ctx.getImageData(cx - r, cy - r, 2 * r, 2 * r).data
    for (let i = 3; i < d.length; i += 4) {
      total++
      if (d[i] > 128) solid++
    }
  }
  return total > 0 && solid / total > 0.6
}

function toWebp(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('WebP encoding failed'))), 'image/webp', 0.9)
  )
}

export interface PrepareOptions {
  /** Only these catalog ids (default: all overlay categories). */
  ids?: string[]
  /** Keep entries already in the manifest for the same original photo (resume an interrupted run). */
  skipExisting?: boolean
  onProgress?: (done: number, total: number, id: string, entry: ManifestEntry) => void
}

export async function prepareCatalogGarments(opts: PrepareOptions = {}): Promise<LiveTryOnManifest> {
  const catalog = (await (await fetch(`${CATALOG_BASE}catalog.json`, { cache: 'no-cache' })).json()) as CatalogFile
  const existing = await fetch('/live-tryon/manifest.json', { cache: 'no-cache' })
    .then(r => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? (r.json() as Promise<LiveTryOnManifest>) : null))
    .catch(() => null)
  const manifest: LiveTryOnManifest = {
    schema: MANIFEST_SCHEMA,
    generatedAt: new Date().toISOString(),
    generator: 'FitSync prepareCatalogGarments: @imgly/background-removal (in browser) + garmentGeometry anchors',
    items: existing?.schema === MANIFEST_SCHEMA ? existing.items : {},
  }
  const items = catalog.items.filter(it => {
    const category = it.review.category ?? it.suggested.category
    return category && overlaySlot(category) && (!opts.ids || opts.ids.includes(it.id))
  })
  const detector = await createImagePoseDetector()
  const faces = await createFaceDetector()
  try {
    for (const [i, it] of items.entries()) {
      const category = (it.review.category ?? it.suggested.category)!
      const known = manifest.items[it.id]
      if (opts.skipExisting && known?.source.sha256 === it.original_sha256 && known.category === category) {
        opts.onProgress?.(i + 1, items.length, it.id, known)
        continue
      }
      const issues: string[] = []
      if (it.details?.item_kind === 'draped_garment') issues.push('draped_garment')
      if (it.details?.item_kind === 'set') issues.push('set_garment')
      const original = await (await fetch(`${CATALOG_BASE}${it.image}`)).blob()

      const bitmap = await createImageBitmap(original)
      const pose = detector.detect(bitmap).landmarks[0]
      const posed = !!pose && [0, 2, 5, 11, 12].every(k => landmarkScore(pose[k]) >= 0.8)
      const hasFace = posed && faceAtHead(faces, bitmap, pose)
      bitmap.close()

      let entry: ManifestEntry = {
        width: 0,
        height: 0,
        category,
        suitability: 'unsuitable',
        issues,
        source: { image: it.image, sha256: it.original_sha256 },
      }
      if (suitabilityOf(issues) !== 'unsuitable') {
        const cutout = await removeBackgroundFast(original)
        // A person wearing the garment would paste their body onto the user. Ghost-mannequin
        // and flat-lay shots also produce a "pose", so it only counts when there is a real
        // face at the predicted head and that head survived background removal.
        if (hasFace && (await headInCutout(cutout, pose))) {
          issues.push('person_present')
        }
        const sleeve = it.review.sleeve_length ?? it.suggested.sleeve_length ?? null
        const prepared = suitabilityOf(issues) === 'unsuitable' ? null : await prepareGarment(cutout, category, false, sleeve)
        if (prepared) {
          const all = [...issues, ...prepared.issues]
          if (prepared.issues.includes('hanger_removed')) all.push('hanger_or_tag')
          const suitability = suitabilityOf(all)
          entry = { ...entry, issues: all, suitability, width: prepared.sprite.width, height: prepared.sprite.height }
          if (suitability !== 'unsuitable') {
            const file = `garments/${it.id}.webp`
            await save('garment', `${it.id}.webp`, await toWebp(prepared.sprite))
            entry = { ...entry, file, anchors: prepared.anchors }
          }
        } else entry = { ...entry, issues: issues.includes('person_present') ? issues : [...issues, 'no_garment'] }
      }
      manifest.items[it.id] = entry
      opts.onProgress?.(i + 1, items.length, it.id, entry)
      if ((i + 1) % 15 === 0) await save('manifest', 'manifest.json', JSON.stringify(manifest, null, 1))
    }
  } finally {
    detector.close()
    faces.close()
  }
  manifest.generatedAt = new Date().toISOString()
  await save('manifest', 'manifest.json', JSON.stringify(manifest, null, 1))
  return manifest
}
