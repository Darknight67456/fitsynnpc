import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundaryDistance } from '../../src/modules/avatar/garmentSurface.ts'

/** A flat grid of (n - 1)^2 quads, `step` metres apart. */
function grid(n: number, step: number) {
  const positions: number[] = []
  const index: number[] = []
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) positions.push(c * step, r * step, 0)
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c
      index.push(a, a + 1, a + n, a + 1, a + n + 1, a + n)
    }
  }
  return { positions, index }
}

const CUBE = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]
const CUBE_FACES = [
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
]

test('open edges are at distance 0', () => {
  const { positions, index } = grid(4, 0.01)
  const d = boundaryDistance(positions, index, 1)
  const inner = [5, 6, 9, 10]
  for (let v = 0; v < 16; v++) {
    const expected = inner.includes(v) ? 0.01 : 0
    assert.ok(Math.abs(d[v] - expected) < 1e-6, `vertex ${v}: ${d[v]}`)
  }
})

test('distance is capped', () => {
  const { positions, index } = grid(4, 0.01)
  const d = boundaryDistance(positions, index, 0.005)
  for (const v of [5, 6, 9, 10]) assert.ok(Math.abs(d[v] - 0.005) < 1e-9)
})

test('a closed shape has no hems', () => {
  const d = boundaryDistance(CUBE, CUBE_FACES, 0.3)
  for (const v of d) assert.ok(Math.abs(v - 0.3) < 1e-6, `${v}`)
})

test('UV seams are not hems', () => {
  // The top face (4, 5, 6, 7) gets its own copies of its vertices, as a UV seam would.
  const positions = [...CUBE, ...CUBE.slice(12)]
  const faces = CUBE_FACES.slice()
  faces.splice(6, 6, 8, 9, 10, 8, 10, 11)
  const d = boundaryDistance(positions, faces, 0.3)
  for (const v of d) assert.ok(Math.abs(v - 0.3) < 1e-6, `${v}`)
})
