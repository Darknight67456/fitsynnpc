/** Sharpness of a captured frame, so a blurry photo is caught before it is analysed. */

/** Below this the photo is treated as blurry. Tuned for a 256-px-wide grey copy of a webcam frame. */
export const BLUR_THRESHOLD = 60

/** Variance of the 4-neighbour Laplacian over a grey image (values 0..255, row-major). Higher = sharper. */
export function laplacianVariance(gray: ArrayLike<number>, width: number, height: number): number {
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const v = 4 * gray[i] - gray[i - width] - gray[i + width] - gray[i - 1] - gray[i + 1]
      sum += v
      sumSq += v * v
      n++
    }
  }
  if (n === 0) return 0
  const mean = sum / n
  return sumSq / n - mean * mean
}

/** Browser only: scores a JPEG data URL on a 256-px-wide grey copy. */
export async function sharpnessOfDataUrl(dataUrl: string): Promise<number> {
  const img = new Image()
  img.src = dataUrl
  await img.decode()
  const width = 256
  const height = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * width))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return Number.POSITIVE_INFINITY
  ctx.drawImage(img, 0, 0, width, height)
  const { data } = ctx.getImageData(0, 0, width, height)
  const gray = new Float32Array(width * height)
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  return laplacianVariance(gray, width, height)
}
