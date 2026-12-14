import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BLUR_THRESHOLD, laplacianVariance } from '../../src/modules/webcam/frameQuality.ts'

const N = 32
const image = (f: (x: number, y: number) => number) => {
  const out: number[] = []
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) out.push(f(x, y))
  return out
}

function boxBlur(src: number[]): number[] {
  return image((x, y) => {
    let sum = 0
    let n = 0
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx
        const yy = y + dy
        if (xx < 0 || yy < 0 || xx >= N || yy >= N) continue
        sum += src[yy * N + xx]
        n++
      }
    return sum / n
  })
}

test('flat image scores 0', () => {
  assert.equal(laplacianVariance(image(() => 128), N, N), 0)
})

test('checkerboard is far above the threshold', () => {
  assert.ok(laplacianVariance(image((x, y) => ((x + y) % 2 ? 255 : 0)), N, N) > BLUR_THRESHOLD * 10)
})

test('blurring lowers the score', () => {
  const sharp = image(x => (Math.floor(x / 4) % 2 ? 255 : 0))
  let blurred = sharp
  for (let i = 0; i < 3; i++) blurred = boxBlur(blurred)
  const s = laplacianVariance(sharp, N, N)
  const b = laplacianVariance(blurred, N, N)
  assert.ok(b < s, `blurred ${b} should be below sharp ${s}`)
  assert.ok(b < BLUR_THRESHOLD * 20, `blurred ${b}`)
})

test('tiny image does not throw', () => {
  const v = laplacianVariance([0, 0, 0, 0, 255, 0, 0, 0, 0], 3, 3)
  assert.ok(Number.isFinite(v))
})
