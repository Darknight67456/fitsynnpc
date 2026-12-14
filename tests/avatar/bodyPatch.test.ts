import { test } from 'node:test'
import assert from 'node:assert/strict'
import { domeMorph, domePatch, targetCentres } from '../../scripts/body/patch.mjs'

const SPHERE = 0.1

/** A sphere cap of radius 0.1 m facing +z, sampled on a 5 mm grid, with a 1 cm cone at the top. */
function spikedDome() {
  const positions: number[] = []
  for (let x = -0.08; x <= 0.0801; x += 0.005) {
    for (let y = -0.08; y <= 0.0801; y += 0.005) {
      const r = Math.hypot(x, y)
      if (r > 0.08) continue
      positions.push(x, y, Math.sqrt(SPHERE * SPHERE - r * r) + Math.max(0, 0.01 * (1 - r / 0.02)))
    }
  }
  return Float32Array.from(positions)
}

const sphereZ = (x: number, y: number) => Math.sqrt(SPHERE * SPHERE - x * x - y * y)
const OPTIONS = { centre: [0, 0, 0.11], inner: 0.03, outer: 0.05 }

test('the tip of a cone on a dome is pressed down onto the dome', () => {
  const positions = spikedDome()
  domePatch(positions, OPTIONS)
  for (let i = 0; i < positions.length / 3; i++) {
    const [x, y, z] = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]
    if (Math.hypot(x, y) > 0.018) continue
    assert.ok(Math.abs(z - sphereZ(x, y)) < 0.001, `(${x.toFixed(3)}, ${y.toFixed(3)}) is ${(z - sphereZ(x, y)) * 1000} mm off`)
  }
})

test('skin beyond the inner radius is not moved, and nothing is pushed outwards', () => {
  const before = spikedDome()
  const positions = before.slice()
  domePatch(positions, OPTIONS)
  for (let i = 0; i < positions.length / 3; i++) {
    const r = Math.hypot(before[i * 3], before[i * 3 + 1])
    assert.ok(positions[i * 3 + 2] <= before[i * 3 + 2], 'never pushed outwards')
    if (r >= 0.03) for (let a = 0; a < 3; a++) assert.equal(positions[i * 3 + a], before[i * 3 + a])
  }
})

test('a morph that grows the cone gets the same dome', () => {
  const base = spikedDome()
  domePatch(base, OPTIONS)
  const delta = new Float32Array(base.length)
  const raw = spikedDome()
  for (let i = 0; i < raw.length / 3; i++) {
    delta[i * 3 + 2] = 0.002 + (raw[i * 3 + 2] - sphereZ(raw[i * 3], raw[i * 3 + 1])) // lift 2 mm, cone again
  }
  domeMorph(base, delta, OPTIONS)
  for (let i = 0; i < base.length / 3; i++) {
    const [x, y] = [base[i * 3], base[i * 3 + 1]]
    if (Math.hypot(x, y) > 0.018) continue
    const z = base[i * 3 + 2] + delta[i * 3 + 2]
    assert.ok(Math.abs(z - (sphereZ(x, y) + 0.002)) < 0.001, `morphed tip ${(z - sphereZ(x, y) - 0.002) * 1000} mm off`)
  }
})

test('target centres are the middle of each side the target moves', () => {
  const positions = Float32Array.from([-0.1, 1.2, 0.15, -0.12, 1.2, 0.15, 0.1, 1.2, 0.15, 0.12, 1.2, 0.15, 0, 1, 0])
  const deltas = new Float32Array(positions.length)
  for (const i of [0, 1, 2, 3]) deltas[i * 3 + 2] = 0.005
  const centres = targetCentres([deltas], positions)
  assert.deepEqual(centres.map(c => c.map(v => +v.toFixed(3))), [[-0.11, 1.2, 0.15], [0.11, 1.2, 0.15]])
})

test('only the listed vertices are fitted and moved', () => {
  const dome = spikedDome()
  const count = dome.length / 3
  // A second layer 5 mm in front of the dome (like a garment shell over the body)
  const positions = new Float32Array(count * 6)
  positions.set(dome)
  for (let i = 0; i < count; i++) {
    positions[(count + i) * 3] = dome[i * 3]
    positions[(count + i) * 3 + 1] = dome[i * 3 + 1]
    positions[(count + i) * 3 + 2] = dome[i * 3 + 2] + 0.005
  }
  const only = new Uint8Array(count * 2)
  only.fill(1, 0, count)
  const before = positions.slice()
  domePatch(positions, { ...OPTIONS, only })
  for (let i = count * 3; i < positions.length; i++) assert.equal(positions[i], before[i], 'the outer layer is untouched')
  const tip = dome.length / 6 // a vertex near the middle of the grid is the tip
  assert.ok(Math.abs(positions[(tip | 0) * 3 + 2] - sphereZ(positions[(tip | 0) * 3], positions[(tip | 0) * 3 + 1])) < 0.001)
})

test('a morph keeps its exact deltas wherever the dome does not move the skin', () => {
  const base = spikedDome()
  const delta = new Float32Array(base.length)
  for (let i = 0; i < delta.length; i++) delta[i] = 0.0001234 * ((i % 7) - 3)
  const before = delta.slice()
  domeMorph(base, delta, OPTIONS)
  for (let i = 0; i < base.length / 3; i++) {
    if (Math.hypot(base[i * 3], base[i * 3 + 1]) < 0.03) continue
    for (let a = 0; a < 3; a++) assert.equal(delta[i * 3 + a], before[i * 3 + a])
  }
})
