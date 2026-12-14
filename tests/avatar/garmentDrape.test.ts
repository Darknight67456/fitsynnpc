import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chestLine, drapeMesh, drapeShell } from '../../scripts/garments/drape.mjs'

const CZ = 0.025
const ANGLES = 36
const OPTS = { chestY: 1.25, bladeY: 1.25, hemY: 0.85, taper: 0.1 }

/**
 * A vertical torso tube of radius 0.15 around (0, CZ), rings every 0.05 m from y 0.85 to 1.35,
 * with a 4 cm inward dent on the front half at y 1.0 (a belly hollow the fabric should bridge).
 */
function dentedTube() {
  const positions: number[] = []
  const ys: number[] = []
  for (let y = 0.85; y <= 1.3501; y += 0.05) {
    for (let k = 0; k < ANGLES; k++) {
      const a = (k / ANGLES) * Math.PI * 2
      const front = Math.cos(a) > 0
      const r = Math.abs(y - 1.0) < 1e-6 && front ? 0.11 : 0.15
      positions.push(Math.sin(a) * r, y, CZ + Math.cos(a) * r)
      ys.push(y)
    }
  }
  return { positions: Float32Array.from(positions), armWeights: new Float32Array(ys.length) }
}

const radius = (p: ArrayLike<number>, v: number) => Math.hypot(p[v * 3], p[v * 3 + 2] - CZ)

test('hollows are filled', () => {
  const { positions, armWeights } = dentedTube()
  const out = drapeShell(positions, armWeights, OPTS)
  for (let v = 0; v < out.length / 3; v++) {
    const y = out[v * 3 + 1]
    if (y >= 1.25 || out[v * 3 + 2] <= CZ) continue
    assert.ok(radius(out, v) >= 0.15 - 0.1 * (1.25 - y) - 1e-4, `front vertex at y ${y.toFixed(2)} r ${radius(out, v).toFixed(4)}`)
  }
})

test('nothing moves inward', () => {
  const { positions, armWeights } = dentedTube()
  const out = drapeShell(positions, armWeights, OPTS)
  for (let v = 0; v < out.length / 3; v++) assert.ok(radius(out, v) >= radius(positions, v) - 1e-6)
})

test('arms and shoulders are untouched', () => {
  const { positions, armWeights } = dentedTube()
  // Mark a column of the dent as arm: it must stay dented.
  for (let v = 0; v < armWeights.length; v++) if (v % ANGLES === 0) armWeights[v] = 0.9
  const out = drapeShell(positions, armWeights, OPTS)
  for (let v = 0; v < armWeights.length; v++) {
    if (armWeights[v] > 0.35 || positions[v * 3 + 1] > 1.25 + 1e-6) {
      for (let i = 0; i < 3; i++) assert.equal(out[v * 3 + i], positions[v * 3 + i], `vertex ${v} moved`)
    }
  }
})

test('morph deltas are left as they are', () => {
  // The app adds the five morphs together: a per-morph drape correction would be counted once per morph and,
  // at +1.45 on all of them, pull the coat inside the shirt. The push goes on the base shape only.
  const { positions, armWeights } = dentedTube()
  const n = positions.length / 3
  const zero = () => new Float32Array(n * 3)
  const chest = zero()
  for (let v = 0; v < n; v++) {
    if (Math.abs(positions[v * 3 + 1] - 1.25) > 1e-6) continue
    const r = radius(positions, v)
    chest[v * 3] = (positions[v * 3] / r) * 0.02
    chest[v * 3 + 2] = ((positions[v * 3 + 2] - CZ) / r) * 0.02
  }
  const before = Float32Array.from(chest)
  const mesh = {
    positions: Float32Array.from(positions),
    armWeights,
    morphs: { chest_size: chest, waist_size: zero(), hip_size: zero(), shoulder_width: zero(), body_mass: zero() },
  }
  drapeMesh(mesh, OPTS)
  assert.deepEqual(Array.from(mesh.morphs.chest_size), Array.from(before))
  assert.ok(mesh.positions.some((p, i) => Math.abs(p - positions[i]) > 0.005), 'the base shape is draped')
})

test('a per-vertex maxOutward limits the push', () => {
  const { positions, armWeights } = dentedTube()
  const cap = new Float32Array(positions.length / 3).map((_, v) => (v % 3 ? 0.03 : 0.004))
  const out = drapeShell(positions, armWeights, { ...OPTS, maxOutward: cap })
  let bound = 0
  for (let v = 0; v < cap.length; v++) {
    const grown = radius(out, v) - radius(positions, v)
    assert.ok(grown <= cap[v] + 1e-6, `vertex ${v} pushed ${grown.toFixed(4)} > ${cap[v]}`)
    if (cap[v] < 0.01 && grown > 0.003) bound++
  }
  assert.ok(bound > 0, 'the cap never bound: test does not exercise it')
})

test('chest line finds the bust and the shoulder blades', () => {
  // Front bulges most at 1.25, back at 1.30; an arm vertex sticks out further but is ignored.
  const positions: number[] = []
  const armWeights: number[] = []
  for (let y = 1.0; y <= 1.4001; y += 0.01) {
    const front = 0.12 - Math.abs(y - 1.25) * 0.3
    const back = 0.1 - Math.abs(y - 1.3) * 0.3
    positions.push(0, y, CZ + front, 0, y, CZ - back)
    armWeights.push(0, 0)
  }
  positions.push(0.05, 1.15, 0.4)
  armWeights.push(0.9)
  const { chestY, bladeY } = chestLine(Float32Array.from(positions), Float32Array.from(armWeights))
  assert.ok(Math.abs(chestY - 1.25) <= 0.006, `chestY ${chestY}`)
  assert.ok(Math.abs(bladeY - 1.3) <= 0.006, `bladeY ${bladeY}`)
})
