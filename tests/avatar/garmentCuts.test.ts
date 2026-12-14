import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { frontOpeningPlane, neckPlane } from '../../scripts/garments/cutLines.mjs'
import { bodyClearance, straightenSleeves } from '../../scripts/garments/sleeve.mjs'
import { openEdgeLoops } from '../../scripts/garments/meshEdges.mjs'
import { readGlbMeshes } from './glbData.ts'

test('front opening plane keeps the sides', () => {
  const plane = frontOpeningPlane(0.034)
  assert.ok(plane.eval(0.05, 1.1, 0.1, 0) > 0, 'side of the chest kept')
  assert.ok(plane.eval(0.0, 1.1, 0.1, 0) < 0, 'centre front cut away')
  assert.ok(plane.eval(0.0, 1.1, -0.1, 0) > 0, 'back kept')
  assert.ok(plane.eval(0.01, 1.1, 0.1, 0.5) > 0, 'arms kept')
  assert.deepEqual(plane.snap(0.0335, 1.1, 0.1, 0), [0.034, 1.1, 0.1])
  assert.deepEqual(plane.snap(-0.0345, 1.1, 0.1, 0), [-0.034, 1.1, 0.1])
})

test('neck cut runs smoothly from front to back', () => {
  for (const style of ['crew', 'scoop']) {
    const plane = neckPlane(style)
    for (const x of [0, 0.06, 0.1, 0.12]) {
      let prev = plane.eval(x, 1.4, -0.08, 0)
      for (let z = -0.079; z <= 0.12; z += 0.001) {
        const v = plane.eval(x, 1.4, z, 0)
        assert.ok(Math.abs(v - prev) <= 0.0015, `${style}: jump of ${(v - prev).toFixed(4)} at x ${x}, z ${z.toFixed(3)}`)
        prev = v
      }
    }
    // No hard cut-off at the side: the line climbs steeply past |x| 0.10 instead (no flap of shoulder fabric).
    for (const z of [-0.03, 0, 0.05]) {
      let prev = plane.eval(0.09, 1.42, z, 0)
      for (let x = 0.091; x <= 0.2; x += 0.001) {
        const v = plane.eval(x, 1.42, z, 0)
        assert.ok(Math.abs(v - prev) <= 0.0035, `${style}: jump of ${(v - prev).toFixed(4)} at x ${x.toFixed(3)}, z ${z}`)
        prev = v
      }
    }
    // Arm-weighted vertices by the neck are cut too.
    assert.ok(plane.eval(0.1, 1.45, -0.02, 0.4) < 0, `${style}: shoulder-seam vertex above the neckline kept`)
    assert.ok(plane.eval(0.2, 1.45, 0, 0.9) > 0, `${style}: arm cut`)
  }
})

/** An arm tube along +x in the plane's arm-axis units: rings of 12 every 0.01, flaring past x = 0.3. */
function flaredArm() {
  const positions: number[] = []
  const rings: number[] = []
  // Ring i sits mid-slice (x = 0.155 + i·0.01) so no ring straddles a 1 cm slice boundary.
  for (let i = 0; i <= 30; i++) {
    const x = 0.155 + i * 0.01
    const r = x <= 0.3 ? 0.045 : 0.045 + ((x - 0.3) / 0.15) * 0.025
    rings.push(r)
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2
      positions.push(x, Math.cos(a) * r, Math.sin(a) * r)
    }
  }
  const n = positions.length / 3
  const zero = () => new Float32Array(n * 3)
  return {
    mesh: {
      name: 'arm',
      positions: Float32Array.from(positions),
      indices: new Uint32Array(0),
      uvs: new Float32Array(n * 2),
      armWeights: new Float32Array(n).fill(1),
      morphs: { chest_size: zero(), waist_size: zero(), hip_size: zero(), shoulder_width: zero(), body_mass: zero() },
    },
    rings,
  }
}

// For the synthetic arm the axis distance is simply x.
const alongX = (x: number) => x

test('sleeves do not flare', () => {
  const { mesh, rings } = flaredArm()
  const before = Float32Array.from(mesh.positions)
  straightenSleeves(mesh, { fromDist: 0.15, cuffDist: 0.45, axisDist: alongX })
  const radiusOfRing = (p: Float32Array, i: number) => {
    let s = 0
    for (let k = 0; k < 12; k++) {
      const v = (i * 12 + k) * 3
      s += Math.hypot(p[v + 1], p[v + 2])
    }
    return s / 12
  }
  for (let i = 1; i < rings.length; i++) {
    const x = 0.155 + i * 0.01
    const r = radiusOfRing(mesh.positions, i)
    if (x > 0.3) assert.ok(r <= radiusOfRing(mesh.positions, i - 1) + 0.001 + 1e-6, `ring ${i} flares: ${r}`)
    else assert.ok(r >= radiusOfRing(before, i) - 1e-6, `ring ${i} moved inward`)
  }
})

test('morph deltas are kept', () => {
  // Morphs add up in the app; a per-morph straightening would be counted once per morph (see the drape test).
  const { mesh } = flaredArm()
  for (let i = 0; i < mesh.positions.length; i += 3) {
    mesh.morphs.body_mass[i + 1] = mesh.positions[i + 1] * 0.1
    mesh.morphs.body_mass[i + 2] = mesh.positions[i + 2] * 0.1
  }
  const before = Float32Array.from(mesh.morphs.body_mass)
  straightenSleeves(mesh, { fromDist: 0.15, cuffDist: 0.45, axisDist: alongX })
  assert.deepEqual(Array.from(mesh.morphs.body_mass), Array.from(before))
})

test('straightening never pulls fabric in by more than maxInward', () => {
  const { mesh } = flaredArm()
  const before = Float32Array.from(mesh.positions)
  straightenSleeves(mesh, { fromDist: 0.15, cuffDist: 0.45, axisDist: alongX, maxInward: 0.005 })
  let moved = 0
  for (let v = 0; v < before.length / 3; v++) {
    const r0 = Math.hypot(before[v * 3 + 1], before[v * 3 + 2])
    const r1 = Math.hypot(mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2])
    assert.ok(r0 - r1 <= 0.005 + 1e-6, `vertex ${v} pulled in ${(r0 - r1).toFixed(4)}`)
    if (r0 - r1 > 0.004) moved++
  }
  assert.ok(moved > 0, 'the cap was never reached: test does not bind')
})

test('clearance is the distance to the nearest body point', () => {
  const body = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const garment = Float32Array.from([0.1, 0, 0, 0.9, 0.05, 0, 0, 0, 0.2, 5, 5, 5])
  const c = bodyClearance(garment, body)
  assert.ok(Math.abs(c[0] - 0.1) < 1e-6)
  assert.ok(Math.abs(c[1] - Math.hypot(0.1, 0.05)) < 1e-6)
  assert.ok(Math.abs(c[2] - 0.2) < 1e-6)
  assert.ok(c[3] >= 0.25, 'far vertices report at least the search radius')
})

test('a per-vertex maxInward keeps each vertex its own distance off', () => {
  const { mesh } = flaredArm()
  const before = Float32Array.from(mesh.positions)
  const cap = new Float32Array(before.length / 3).map((_, v) => (v % 2 ? 0 : 0.02))
  straightenSleeves(mesh, { fromDist: 0.15, cuffDist: 0.45, axisDist: alongX, maxInward: cap })
  for (let v = 0; v < cap.length; v++) {
    const r0 = Math.hypot(before[v * 3 + 1], before[v * 3 + 2])
    const r1 = Math.hypot(mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2])
    assert.ok(r0 - r1 <= cap[v] + 1e-6, `vertex ${v} pulled in ${(r0 - r1).toFixed(4)} > ${cap[v]}`)
  }
})

/** Smallest distance from any sleeve vertex (|x| > 0.2) of a garment to the body surface (body vertices). */
function sleeveClearance(meshes: ReturnType<typeof readGlbMeshes>, name: string) {
  const body = meshes.find(m => m.name === 'MannequinBody')!.positions
  const cell = 0.02
  const grid = new Map<string, number[]>()
  for (let v = 0; v < body.length / 3; v++) {
    const key = [0, 1, 2].map(i => Math.floor(body[v * 3 + i] / cell)).join(',')
    if (!grid.has(key)) grid.set(key, [])
    grid.get(key)!.push(v)
  }
  const p = meshes.find(m => m.name === name)!.positions
  let worst = Infinity
  let at = 0
  for (let v = 0; v < p.length / 3; v++) {
    if (Math.abs(p[v * 3]) < 0.2) continue
    const c = [0, 1, 2].map(i => Math.floor(p[v * 3 + i] / cell))
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
      for (const u of grid.get(`${c[0] + a},${c[1] + b},${c[2] + d}`) ?? []) {
        const dist = Math.hypot(p[v * 3] - body[u * 3], p[v * 3 + 1] - body[u * 3 + 1], p[v * 3 + 2] - body[u * 3 + 2])
        if (dist < worst) {
          worst = dist
          at = p[v * 3 + 1]
        }
      }
    }
  }
  return { worst, at }
}

type Vec3 = [number, number, number]
const MODELS = { female: 'public/models/fashion-mannequin.glb', male: 'public/models/fashion-mannequin-male.glb' }

function joints(path: string): Record<string, Vec3 | number> {
  const glb = readFileSync(path)
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'))
  return json.scenes[0].extras.joints
}

for (const [gender, path] of Object.entries(MODELS)) {
  test(`${gender} joints include wrists`, () => {
    const j = joints(path)
    const l = j.wristL as Vec3
    const r = j.wristR as Vec3
    assert.ok(l && r, 'wrists missing')
    for (const w of [l, r]) assert.ok(w[1] >= 0.7 && w[1] <= 1.0, `wrist y ${w[1]}`)
    assert.ok(Math.sign(l[0]) === -Math.sign(r[0]) && l[0] !== 0)
    assert.equal(Math.sign(l[0]), Math.sign((j.elbowL as Vec3)[0]))
  })

  const meshes = readGlbMeshes(path)
  const outer = ['GarmentOuterJacket', 'GarmentOuterCardigan', 'GarmentOuterBlazer', 'GarmentOuterCoat']

  test(`${gender} jacket sleeves reach the wrist`, () => {
    const j = joints(path)
    for (const name of outer) {
      const m = meshes.find(x => x.name === name)
      assert.ok(m, `${name} missing`)
      const loops = openEdgeLoops(m.positions, m.indices) as number[][]
      for (const wrist of [j.wristL as Vec3, j.wristR as Vec3]) {
        const side = Math.sign(wrist[0])
        // The cuff: the open loop on this side lying farthest down the arm.
        let best: Vec3 | null = null
        for (const loop of loops) {
          const c = [0, 1, 2].map(k => loop.reduce((s, v) => s + m.positions[v * 3 + k], 0) / loop.length) as Vec3
          if (Math.sign(c[0]) !== side || Math.abs(c[0]) < 0.2) continue
          if (!best || c[1] < best[1]) best = c
        }
        assert.ok(best, `${name}: no cuff on side ${side}`)
        const d = Math.hypot(best[0] - wrist[0], best[1] - wrist[1], best[2] - wrist[2])
        assert.ok(d <= 0.035, `${name}: cuff ${d.toFixed(3)} m from the wrist`)
      }
    }
  })

  // The cut sits at the half-gap; the 5 mm inward rim can pull the open edge in ~1–2 mm, and the drape and
  // layering passes push the fronts out (radially) by up to ~9 mm below the bust, smoothly.
  // Today's face-deletion opening stair-steps by 1–3 cm between neighbouring edge vertices.
  // Old sleeves stayed 10–15 mm off the arm; the inward fabric rim at the cuff may come 5 mm closer.
  test(`${gender} sleeves keep clear of the arm`, () => {
    for (const name of [...outer, 'GarmentTopLong']) {
      const { worst, at } = sleeveClearance(meshes, name)
      assert.ok(worst >= 0.004, `${name}: sleeve ${(worst * 1000).toFixed(1)} mm from the arm at y ${at.toFixed(2)}`)
    }
  })

  test(`${gender} front edge is straight`, () => {
    const gaps: Record<string, number> = {
      GarmentOuterJacket: 0.034, GarmentOuterCardigan: 0.034, GarmentOuterBlazer: 0.036, GarmentOuterCoat: 0.038,
    }
    for (const name of outer) {
      const m = meshes.find(x => x.name === name)!
      // The opening's edge: open-edge vertices, and on a lapelled coat (whose lapel folds over the edge above the
      // break, closing it) the coat vertices the lapel is joined to. Lapel, collar and rim vertices are left out.
      const lapelStart = (m.extras.lapelStart as number | undefined) ?? Infinity
      const onEdge = new Set((openEdgeLoops(m.positions, m.indices) as number[][]).flat().filter(v => v < lapelStart))
      if (lapelStart < Infinity) {
        const collarStart = m.extras.collarStart as number
        for (let t = 0; t < m.indices.length; t += 3) {
          const tri = [m.indices[t], m.indices[t + 1], m.indices[t + 2]]
          if (tri.some(v => v >= lapelStart && v < collarStart)) for (const v of tri) if (v < lapelStart) onEdge.add(v)
        }
      }
      for (const side of [-1, 1]) {
        const edge: [number, number][] = []
        {
          for (const v of onEdge) {
            const [x, y, z] = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]
            if (Math.sign(x) !== side || z <= 0.03 || y <= 1.0 || y >= 1.28 || Math.abs(x) > 0.08) continue
            edge.push([y, Math.abs(x)])
          }
        }
        assert.ok(edge.length >= 8, `${name}: only ${edge.length} front-edge vertices`)
        edge.sort((a, b) => a[0] - b[0])
        for (const [y, ax] of edge) {
          assert.ok(ax >= gaps[name] - 0.002 && ax <= gaps[name] + 0.012, `${name}: front edge at |x| ${ax.toFixed(4)}, y ${y.toFixed(3)}`)
        }
        for (let i = 1; i < edge.length; i++) {
          // 3.5 mm: the coats keep a 3 mm step where the waist push ends (y ≈ 1.17), once hidden between rim vertices.
          assert.ok(Math.abs(edge[i][1] - edge[i - 1][1]) <= 0.0035, `${name}: step of ${(edge[i][1] - edge[i - 1][1]).toFixed(4)} at y ${edge[i][0].toFixed(3)}`)
        }
      }
    }
  })
}
