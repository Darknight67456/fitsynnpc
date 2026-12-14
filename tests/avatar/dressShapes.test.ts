import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readGlbMeshes } from './glbData.ts'

// Plan 007: dress shapes by type, built in scripts/buildMannequinGlb.mjs for both mannequins.
const MORPH_NAMES = ['chest_size', 'waist_size', 'hip_size', 'shoulder_width', 'body_mass']
const DRESS_007 = [
  'GarmentDressMini',
  'GarmentLehengaSkirt',
  'GarmentQipao',
  'GarmentQipaoMini',
  'GarmentDressHalter',
  'GarmentDressHalterMidi',
  'GarmentDressOneShoulder',
]

const female = readGlbMeshes('public/models/fashion-mannequin.glb')
const male = readGlbMeshes('public/models/fashion-mannequin-male.glb')
type Mesh = (typeof female)[number]

function mesh(name: string, meshes = female): Mesh {
  const m = meshes.find(x => x.name === name)
  assert.ok(m, `${name} missing`)
  return m
}

function minY(m: Mesh): number {
  let y = Infinity
  for (let i = 1; i < m.positions.length; i += 3) y = Math.min(y, m.positions[i])
  return y
}

/** Largest horizontal distance from the body axis (x 0, z 0.03) among vertices with y in [lo, hi]. */
function maxRadius(m: Mesh, lo: number, hi: number): number {
  let r = 0
  const p = m.positions
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] >= lo && p[i + 1] <= hi) r = Math.max(r, Math.hypot(p[i], p[i + 2] - 0.03))
  }
  return r
}

function maxY(m: Mesh): number {
  let y = -Infinity
  for (let i = 1; i < m.positions.length; i += 3) y = Math.max(y, m.positions[i])
  return y
}

/** True when the cloth's cross-section at height y has a point within `deg` degrees of the +x or -x side. */
function clothAtSide(m: Mesh, y: number, deg: number): boolean {
  const p = m.positions
  const idx = m.indices
  const limit = (deg * Math.PI) / 180
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k] * 3
      const b = idx[t + ((k + 1) % 3)] * 3
      const ya = p[a + 1]
      const yb = p[b + 1]
      if ((ya - y) * (yb - y) > 0 || ya === yb) continue
      const f = (y - ya) / (yb - ya)
      const x = p[a] + f * (p[b] - p[a])
      const z = p[a + 2] + f * (p[b + 2] - p[a + 2])
      const phi = Math.abs(Math.atan2(z - 0.03, x))
      if (Math.min(phi, Math.PI - phi) < limit) return true
    }
  }
  return false
}

test('plan 007 dress meshes are in both mannequins with every body morph', () => {
  for (const meshes of [female, male]) {
    for (const name of DRESS_007) {
      const m = mesh(name, meshes)
      assert.deepEqual(Object.keys(m.morphs).sort(), [...MORPH_NAMES].sort(), name)
      for (const d of Object.values(m.morphs)) assert.equal(d.length, m.positions.length, name)
    }
  }
})

test('the mini dress ends above the knee', () => {
  assert.ok(Math.abs(minY(mesh('GarmentDressMini')) - 0.615) < 0.01)
})

test('the lehenga skirt is a full floor-length skirt with no bodice', () => {
  const skirt = mesh('GarmentLehengaSkirt')
  assert.ok(minY(skirt) < 0.14, `hem at ${minY(skirt)}`)
  let top = -Infinity
  for (let i = 1; i < skirt.positions.length; i += 3) top = Math.max(top, skirt.positions[i])
  assert.ok(top <= 1.0, `top at ${top}`)
  const flare = maxRadius(skirt, 0, 0.2)
  const maxi = maxRadius(mesh('GarmentDressMaxi'), 0, 0.2)
  assert.ok(flare >= 1.25 * maxi, `lehenga ${flare.toFixed(3)} vs maxi ${maxi.toFixed(3)}`)
})

test('qipao: mandarin collar, narrow skirt and side slits', () => {
  const tee = maxY(mesh('GarmentTopTshirt'))
  // Each qipao is compared with the flared dress of the same length: the maxi, and the A-line mini.
  const cases: [string, number, [number, number], number, string, number][] = [
    ['GarmentQipao', 0.125, [0.45, 0.55], 0.3, 'GarmentDressMaxi', 0.8],
    ['GarmentQipaoMini', 0.615, [0.65, 0.75], 0.64, 'GarmentDressMini', 0.9],
  ]
  for (const [name, hem, band, slitY, flared, ratio] of cases) {
    const q = mesh(name)
    assert.ok(maxY(q) >= tee + 0.02, `${name} collar top ${maxY(q).toFixed(3)} vs tee ${tee.toFixed(3)}`)
    const r = maxRadius(q, ...band)
    const rFlared = maxRadius(mesh(flared), ...band)
    assert.ok(r <= ratio * rFlared, `${name} skirt ${r.toFixed(3)} vs ${flared} ${rFlared.toFixed(3)}`)
    assert.equal(clothAtSide(q, slitY, 6), false, `${name} has cloth in the slit at y ${slitY}`)
    assert.ok(Math.abs(minY(q) - hem) < 0.01, `${name} hem at ${minY(q).toFixed(3)}`)
  }
})

/** Vertices above height y, as [x, y, z]. */
function above(m: Mesh, y: number): number[][] {
  const out: number[][] = []
  const p = m.positions
  for (let i = 0; i < p.length; i += 3) if (p[i + 1] > y) out.push([p[i], p[i + 1], p[i + 2]])
  return out
}

test('halter dresses leave the shoulders bare and tie at the neck', () => {
  for (const [name, hem] of [['GarmentDressHalter', 0.125], ['GarmentDressHalterMidi', 0.388]] as const) {
    const m = mesh(name)
    const wide = above(m, 1.3).filter(([x]) => Math.abs(x) > 0.09)
    assert.equal(wide.length, 0, `${name}: ${wide.length} vertices on the shoulders, e.g. ${wide[0]?.map(v => v.toFixed(3))}`)
    assert.ok(maxY(m) >= 1.4, `${name} top at ${maxY(m).toFixed(3)}`)
    assert.ok(Math.abs(minY(m) - hem) < 0.01, `${name} hem at ${minY(m).toFixed(3)}`)
  }
})

test('the one-shoulder gown covers the left shoulder only', () => {
  const m = mesh('GarmentDressOneShoulder')
  const high = above(m, 1.3)
  const right = high.filter(([x]) => x <= -0.02)
  assert.equal(right.length, 0, `${right.length} vertices on the right, e.g. ${right[0]?.map(v => v.toFixed(3))}`)
  assert.ok(high.some(([x]) => x > 0.12), 'left shoulder is bare')
  assert.ok(Math.abs(minY(m) - 0.125) < 0.01, `hem at ${minY(m).toFixed(3)}`)
})
