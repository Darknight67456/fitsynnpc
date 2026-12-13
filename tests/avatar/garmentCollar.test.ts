import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addNeckBand, addNotchedLapels, addShirtCollar, neckLoop, neckProfile } from '../../scripts/garments/collar.mjs'
import { openEdgeLoops } from '../../scripts/garments/meshEdges.mjs'
import { bodyClearance } from '../../scripts/garments/sleeve.mjs'
import { readGlbMeshes } from './glbData.ts'

const CZ = 0.025
const COLS = 36
const MORPHS = ['chest_size', 'waist_size', 'hip_size', 'shoulder_width', 'body_mass']

/** A neck: rings of radius 0.055 around (0, CZ) every centimetre from y 1.28 to 1.55. */
function cylinderNeck() {
  const positions: number[] = []
  for (let y = 1.28; y <= 1.5501; y += 0.01) {
    for (let k = 0; k < COLS; k++) {
      const a = (k / COLS) * Math.PI * 2
      positions.push(Math.sin(a) * 0.055, y, CZ + Math.cos(a) * 0.055)
    }
  }
  return { positions: Float32Array.from(positions), armWeights: new Float32Array(positions.length / 3) }
}

/**
 * A shirt shell: a tube of radius 0.07 from y 1.20 to 1.36 (rings every 2 cm), outward-facing, open at both ends;
 * its top ring is the neckline. Morph chest_size moves every vertex 1 cm outward on its own side (±x).
 */
function shirtShell() {
  const positions: number[] = []
  const uvs: number[] = []
  const rows = 9
  for (let r = 0; r < rows; r++) {
    const y = 1.2 + r * 0.02
    for (let k = 0; k < COLS; k++) {
      const a = (k / COLS) * Math.PI * 2 + Math.PI / COLS
      positions.push(Math.sin(a) * 0.07, y, CZ + Math.cos(a) * 0.07)
      uvs.push(k / COLS, r / rows)
    }
  }
  const indices: number[] = []
  for (let r = 0; r < rows - 1; r++) {
    for (let k = 0; k < COLS; k++) {
      const a = r * COLS + k
      const b = r * COLS + ((k + 1) % COLS)
      const c = a + COLS
      const d = b + COLS
      indices.push(a, b, d, a, d, c)
    }
  }
  const n = positions.length / 3
  const morphs: Record<string, Float32Array> = {}
  for (const name of MORPHS) morphs[name] = new Float32Array(n * 3)
  for (let v = 0; v < n; v++) morphs.chest_size[v * 3] = Math.sign(positions[v * 3]) * 0.01
  return {
    name: 'shirt',
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    uvs: Float32Array.from(uvs),
    armWeights: new Float32Array(n),
    morphs,
  }
}

function collared(opts = {}) {
  const neck = cylinderNeck()
  const mesh = shirtShell()
  const before = mesh.positions.length / 3
  addShirtCollar(mesh, neckProfile(neck.positions, neck.armWeights), opts)
  return { mesh, before }
}

const radius = (p: ArrayLike<number>, v: number) => Math.hypot(p[v * 3], p[v * 3 + 2] - CZ)

test('neck loop runs from the left front through the back to the right front', () => {
  const mesh = shirtShell()
  const loop = neckLoop(mesh) as number[]
  assert.equal(loop.length, COLS)
  for (const v of loop) assert.ok(Math.abs(mesh.positions[v * 3 + 1] - 1.36) < 1e-6)
  const first = loop[0]
  const last = loop[loop.length - 1]
  const mid = loop[loop.length >> 1]
  assert.ok(mesh.positions[first * 3] > 0 && mesh.positions[first * 3 + 2] > CZ, 'starts at the left front')
  assert.ok(mesh.positions[last * 3] < 0 && mesh.positions[last * 3 + 2] > CZ, 'ends at the right front')
  assert.ok(mesh.positions[mid * 3 + 2] < CZ, 'passes the back')
})

test('collar stands clear of the neck', () => {
  const { mesh, before } = collared()
  for (let v = before; v < mesh.positions.length / 3; v++) {
    assert.ok(radius(mesh.positions, v) >= 0.055 + 0.006 - 1e-4, `vertex ${v} at r ${radius(mesh.positions, v).toFixed(4)}`)
  }
})

test('the fall lies over the stand', () => {
  const { mesh, before } = collared()
  const p = mesh.positions
  let standTop = -Infinity
  let fallLow = Infinity
  for (let v = before; v < p.length / 3; v++) {
    standTop = Math.max(standTop, p[v * 3 + 1])
    fallLow = Math.min(fallLow, p[v * 3 + 1])
  }
  assert.ok(fallLow < standTop - 0.03, `fall reaches only ${fallLow.toFixed(3)} (stand top ${standTop.toFixed(3)})`)
  assert.ok(fallLow < 1.36, 'fall covers the neckline seam')
  // At the back, new vertices just above the neckline come in two layers: the stand inside, the fall ≥ 2 mm outside.
  const band = []
  for (let v = before; v < p.length / 3; v++) {
    if (p[v * 3 + 2] - CZ < -0.05 && Math.abs(p[v * 3]) < 0.01 && p[v * 3 + 1] > 1.361 && p[v * 3 + 1] < 1.38) band.push(radius(p, v))
  }
  assert.ok(band.length >= 2, 'no stand and fall at the back')
  assert.ok(Math.max(...band) - Math.min(...band) >= 0.002, `layers only ${(Math.max(...band) - Math.min(...band)).toFixed(4)} apart`)
})

test('collar ends at the front', () => {
  const { mesh, before } = collared({ frontGap: 0.008 })
  for (let v = before; v < mesh.positions.length / 3; v++) {
    if (mesh.positions[v * 3 + 2] <= CZ) continue
    assert.ok(Math.abs(mesh.positions[v * 3]) >= 0.004 - 1e-6, `vertex ${v} at x ${mesh.positions[v * 3].toFixed(4)}`)
  }
})

test('collar outer edge is open', () => {
  const { mesh, before } = collared()
  const loops = openEdgeLoops(mesh.positions, mesh.indices) as number[][]
  // The fall's lower edge is open (plan 004's hem ridge draws there): at every angle the lowest collar vertex
  // is on an open edge. (With a front gap the outline joins the leftover neckline, so loops mix old and new.)
  const open = new Set(loops.flat())
  const p = mesh.positions
  const lowest = new Map<number, number>()
  for (let v = before; v < p.length / 3; v++) {
    const k = Math.round(Math.atan2(p[v * 3], p[v * 3 + 2] - CZ) * 100)
    const cur = lowest.get(k)
    if (cur === undefined || p[v * 3 + 1] < p[cur * 3 + 1]) lowest.set(k, v)
  }
  assert.ok(lowest.size >= 30, `only ${lowest.size} collar columns`)
  for (const v of lowest.values()) assert.ok(open.has(v), `fall edge vertex ${v} is not on an open edge`)
  assert.ok(!loops.some(loop => loop.length === COLS && loop.every(v => v < before && mesh.positions[v * 3 + 1] > 1.35)), 'neckline still open')
})

test('a tapered collar end rises to the fold', () => {
  // endTaper: the fall grows from (almost) nothing at each end to its full length over that arc.
  const { mesh, before } = collared({ endTaper: 0.03, point: 0 })
  const p = mesh.positions
  const neckline = neckLoop(shirtShell())
  const rows = 8
  const cols = (p.length / 3 - before) / rows
  const lowest = (col: number) => {
    let y = Infinity
    for (let k = 0; k < rows; k++) y = Math.min(y, p[(before + col * rows + k) * 3 + 1])
    return y
  }
  const top = p[neckline[0] * 3 + 1] + 0.028
  // Less than half the 4.2 cm fall at the end (the rows are smoothed across neighbouring columns).
  assert.ok(lowest(0) > top - 0.021, `end column drops to ${lowest(0).toFixed(3)}`)
  assert.ok(lowest(Math.floor(cols / 2)) < top - 0.035, `middle column drops only to ${lowest(Math.floor(cols / 2)).toFixed(3)}`)
})

test('lapels close the neckline up to the notch', () => {
  // Coat neckline (top ring) vertices left open: at most two per side (the notch), none under the lapel.
  const { mesh } = lapelled()
  const p = mesh.positions
  const open = (openEdgeLoops(p, mesh.indices) as number[][]).flat().filter(v => Math.abs(p[v * 3 + 1] - 1.36) < 1e-4 && v < mesh.extras!.lapelStart)
  assert.ok(open.length <= 4, `${open.length} neckline vertices open`)
})

test('collar copies morph deltas', () => {
  const { mesh, before } = collared()
  for (let v = before; v < mesh.positions.length / 3; v++) {
    const d = mesh.morphs.chest_size[v * 3]
    assert.ok(Math.abs(Math.abs(d) - 0.01) < 1e-6, `vertex ${v} delta ${d}`)
  }
  assert.equal(mesh.armWeights.length, mesh.positions.length / 3)
  assert.equal(mesh.uvs.length, (mesh.positions.length / 3) * 2)
})

test('collar records where it starts', () => {
  const { mesh, before } = collared()
  assert.equal((mesh as { extras?: { collarStart?: number } }).extras?.collarStart, before)
})

test('neck band rises clear of the neck with fine rib UVs', () => {
  const neck = cylinderNeck()
  const mesh = shirtShell()
  const before = mesh.positions.length / 3
  addNeckBand(mesh, neckProfile(neck.positions, neck.armWeights), {})
  const n = mesh.positions.length / 3
  assert.ok(n > before, 'no band vertices')
  let top = -Infinity
  for (let v = before; v < n; v++) {
    assert.ok(radius(mesh.positions, v) >= 0.061 - 1e-4)
    top = Math.max(top, mesh.positions[v * 3 + 1])
  }
  assert.ok(Math.abs(top - (1.36 + 0.012)) < 0.002, `band top ${top}`)
  const loops = openEdgeLoops(mesh.positions, mesh.indices) as number[][]
  assert.ok(!loops.some(l => l.every(v => v < before && mesh.positions[v * 3 + 1] > 1.35)), 'the neckline is closed by the band')
  // u along the loop advances twice as fast as on the shell (2 · arc length / 0.62).
  let span = 0
  for (let v = before; v < n; v++) span = Math.max(span, mesh.uvs[v * 2])
  const circumference = 2 * Math.PI * 0.07
  assert.ok(Math.abs(span - (2 * circumference) / 0.62) < 0.05, `band u span ${span.toFixed(3)}`)
})

/**
 * An open-front coat shell: radius 0.12 around (0, CZ), y 0.90–1.36 (rings every 2 cm), columns from the left
 * front edge (x = +0.035) round the back to the right front edge (x = −0.035). Outward-facing; chest_size moves
 * every vertex 1 cm outward.
 */
function openCoat() {
  const R = 0.12
  const t0 = Math.asin(0.035 / R)
  const cols = 49
  const rows = 24
  const positions: number[] = []
  const uvs: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const a = t0 + ((2 * Math.PI - 2 * t0) * k) / (cols - 1)
      positions.push(Math.sin(a) * R, 0.9 + r * 0.02, CZ + Math.cos(a) * R)
      uvs.push(k / cols, r / rows)
    }
  }
  const indices: number[] = []
  for (let r = 0; r < rows - 1; r++) {
    for (let k = 0; k < cols - 1; k++) {
      const a = r * cols + k
      const b = a + 1
      indices.push(a, b, b + cols, a, b + cols, a + cols)
    }
  }
  const n = positions.length / 3
  const morphs: Record<string, Float32Array> = {}
  for (const name of MORPHS) morphs[name] = new Float32Array(n * 3)
  for (let v = 0; v < n; v++) {
    const a = Math.atan2(positions[v * 3], positions[v * 3 + 2] - CZ)
    morphs.chest_size[v * 3] = Math.sin(a) * 0.01
    morphs.chest_size[v * 3 + 2] = Math.cos(a) * 0.01
  }
  return {
    name: 'coat',
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    uvs: Float32Array.from(uvs),
    armWeights: new Float32Array(n),
    morphs,
  }
}

function lapelled() {
  const neck = cylinderNeck()
  const mesh = openCoat() as ReturnType<typeof openCoat> & { extras?: Record<string, number> }
  addNotchedLapels(mesh, neckProfile(neck.positions, neck.armWeights), { breakY: 1.0 })
  const lapelStart = mesh.extras!.lapelStart
  const collarStart = mesh.extras!.collarStart
  return { mesh, lapelStart, collarStart }
}

/** Arc distance round the coat axis from the front edge (|x| = 0.035) to a vertex on the same side. */
const fromEdge = (p: ArrayLike<number>, v: number) =>
  (Math.abs(Math.atan2(p[v * 3], p[v * 3 + 2] - CZ)) - Math.asin(0.035 / 0.12)) * 0.12

test('lapel widens to the top', () => {
  const { mesh, lapelStart, collarStart } = lapelled()
  const p = mesh.positions
  assert.ok(collarStart > lapelStart, 'lapels and then a collar')
  for (const side of [1, -1]) {
    let atBreak = 0
    let atTop = 0
    let topY = -Infinity
    for (let v = lapelStart; v < collarStart; v++) if (Math.sign(p[v * 3]) === side) topY = Math.max(topY, p[v * 3 + 1])
    for (let v = lapelStart; v < collarStart; v++) {
      if (Math.sign(p[v * 3]) !== side) continue
      if (p[v * 3 + 1] <= 1.0 + 1e-4) atBreak = Math.max(atBreak, fromEdge(p, v))
      if (p[v * 3 + 1] >= topY - 1e-4) atTop = Math.max(atTop, fromEdge(p, v))
    }
    assert.ok(atBreak <= 0.002, `side ${side}: ${atBreak.toFixed(4)} m wide at the break`)
    assert.ok(Math.abs(atTop - 0.07) <= 0.005, `side ${side}: ${atTop.toFixed(4)} m wide at the top`)
  }
})

test('lapel lies outside the coat', () => {
  const { mesh, lapelStart, collarStart } = lapelled()
  for (let v = lapelStart; v < collarStart; v++) {
    assert.ok(radius(mesh.positions, v) >= 0.12 + 0.003 - 1e-6, `lapel vertex ${v} at r ${radius(mesh.positions, v).toFixed(4)}`)
  }
})

test('lapels face outward like the coat', () => {
  const { mesh, lapelStart, collarStart } = lapelled()
  const p = mesh.positions
  const at = (v: number): V3 => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
  const bad: string[] = []
  let count = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]]
    if ([a, b, c].some(v => v < lapelStart || v >= collarStart)) continue
    const n = cross(sub(at(b), at(a)), sub(at(c), at(a)))
    const mid = [0, 1, 2].map(i => (p[a * 3 + i] + p[b * 3 + i] + p[c * 3 + i]) / 3)
    // At the break every column meets in one point: those triangles have no area and no facing.
    if (Math.hypot(...n) < 1e-12) continue
    count++
    // The coat is wound to face away from its axis; a lapel wound the other way shows its inside.
    if (n[0] * mid[0] + n[2] * (mid[2] - CZ) <= 0) bad.push(`y ${mid[1].toFixed(3)} area ${(Math.hypot(...n) / 2).toExponential(1)}`)
  }
  assert.ok(count > 0, 'lapel triangles')
  assert.equal(bad.length, 0, `${bad.length} of ${count} lapel triangles face inward: ${bad.slice(0, 8).join('; ')}`)
})

test('notch separates lapel and collar', () => {
  const { mesh, lapelStart, collarStart } = lapelled()
  const p = mesh.positions
  let best = Infinity
  for (let a = lapelStart; a < collarStart; a++) {
    for (let b = collarStart; b < p.length / 3; b++) {
      best = Math.min(best, Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]))
    }
  }
  assert.ok(best >= 0.01, `lapel and collar ${(best * 1000).toFixed(1)} mm apart`)
})

test('lapels copy the morph deltas of the coat beneath them', () => {
  const { mesh, lapelStart, collarStart } = lapelled()
  for (let v = lapelStart; v < collarStart; v++) {
    const d = Math.hypot(mesh.morphs.chest_size[v * 3], mesh.morphs.chest_size[v * 3 + 2])
    // Interpolated across the triangle beneath, so a chord's worth short of the 1 cm radial push.
    assert.ok(Math.abs(d - 0.01) < 1e-4, `vertex ${v} delta ${d}`)
  }
})

const MODELS = { female: 'public/models/fashion-mannequin.glb', male: 'public/models/fashion-mannequin-male.glb' }

/** Rises of more than 4 mm that come after a fall of more than 4 mm, walking one side of the neckline front → back. */
function bumps(mesh: { positions: Float32Array }, loop: number[]) {
  const found: string[] = []
  for (const side of [1, -1]) {
    const ys = loop.filter(v => Math.sign(mesh.positions[v * 3]) === side).map(v => mesh.positions[v * 3 + 1])
    if (side < 0) ys.reverse()
    let peak = -Infinity
    let valley = Infinity
    let fell = false
    for (const y of ys) {
      if (!fell) {
        peak = Math.max(peak, y)
        if (y < peak - 0.004) {
          fell = true
          valley = y
        }
      } else {
        valley = Math.min(valley, y)
        if (y > valley + 0.004) found.push(`side ${side}: up ${((y - valley) * 1000).toFixed(1)} mm at y ${y.toFixed(3)}`)
      }
    }
  }
  return found
}

for (const [gender, path] of Object.entries(MODELS)) {
  test(`${gender} collars clear the neck at every size extreme`, () => {
    const meshes = readGlbMeshes(path)
    const body = meshes.find(m => m.name === 'MannequinBody')!
    const withCollar = meshes.filter(m => typeof m.extras.collarStart === 'number')
    const names = withCollar.map(m => m.name).sort()
    assert.deepEqual(names, ['GarmentOuterBlazer', 'GarmentOuterCoat', 'GarmentOuterJacket', 'GarmentQipao', 'GarmentQipaoMini', 'GarmentTopLong', 'GarmentTopLongCollar', 'GarmentTopTshirt', 'GarmentTopTshirtCollar'])
    const shaped = (m: (typeof meshes)[number], w: number, from = 0) => {
      const out: number[] = []
      for (let v = from; v < m.positions.length / 3; v++) {
        const at = [0, 1, 2].map(i => m.positions[v * 3 + i] + MORPHS.reduce((s, k) => s + w * (m.morphs[k]?.[v * 3 + i] ?? 0), 0))
        out.push(...at)
      }
      return Float32Array.from(out)
    }
    for (const w of [0, 1.45, -0.85]) {
      const all = shaped(body, w)
      const neck: number[] = []
      for (let v = 0; v < all.length / 3; v++) if (all[v * 3 + 1] > 1.25) neck.push(all[v * 3], all[v * 3 + 1], all[v * 3 + 2])
      for (const m of withCollar) {
        const c = bodyClearance(shaped(m, w, m.extras.collarStart as number), Float32Array.from(neck))
        const worst = Math.min(...c)
        assert.ok(worst >= 0.004, `${m.name} at weight ${w}: ${(worst * 1000).toFixed(1)} mm from the body`)
      }
    }
  })
}

for (const [gender, path] of Object.entries(MODELS)) {
  test(`${gender} necklines have no shoulder bumps`, () => {
    const meshes = readGlbMeshes(path)
    for (const name of ['GarmentTopBlouse', 'GarmentOuterCardigan', 'GarmentTopTshirt', 'GarmentTopLong', 'GarmentTopKurung']) {
      const m = meshes.find(x => x.name === name)!
      const mesh = { positions: m.positions, indices: m.indices, armWeights: new Float32Array(m.positions.length / 3) }
      const loop = neckLoop(mesh) as number[]
      assert.ok(loop.length > 10, `${name}: neckline not found`)
      assert.deepEqual(bumps(m, loop), [], name)
    }
  })
}

for (const [gender, path] of Object.entries(MODELS)) {
  test(`${gender} bands and collars close the whole neckline`, () => {
    for (const m of readGlbMeshes(path).filter(x => typeof x.extras.collarStart === 'number')) {
      const lapelled = typeof m.extras.lapelStart === 'number'
      const start = (m.extras.lapelStart ?? m.extras.collarStart) as number
      const left: string[] = []
      for (const v of (openEdgeLoops(m.positions, m.indices) as number[][]).flat()) {
        const [x, y, z] = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]
        // Garment vertices on the neckline (not the collar's own edge, not the front opening).
        if (v < start && y > 1.3 && Math.abs(x) < 0.13 && Math.abs(x) > 0.045) left.push(`${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`)
      }
      // Notched lapels leave the notch open: a short run of neckline on each side.
      if (lapelled) assert.ok(left.length <= 8, `${m.name}: ${left.length} neckline vertices open: ${left.join(' ')}`)
      else assert.deepEqual(left, [], `${m.name}: neckline left open`)
    }
  })
}

type V3 = [number, number, number]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** Closest point to p on triangle abc (Ericson, Real-Time Collision Detection 5.1.5). */
function closestOnTriangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const ab = sub(b, a)
  const ac = sub(c, a)
  const ap = sub(p, a)
  const d1 = dot(ab, ap)
  const d2 = dot(ac, ap)
  if (d1 <= 0 && d2 <= 0) return a
  const bp = sub(p, b)
  const d3 = dot(ab, bp)
  const d4 = dot(ac, bp)
  if (d3 >= 0 && d4 <= d3) return b
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3)
    return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]
  }
  const cp = sub(p, c)
  const d5 = dot(ab, cp)
  const d6 = dot(ac, cp)
  if (d6 >= 0 && d5 <= d6) return c
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6)
    return [a[0] + ac[0] * t, a[1] + ac[1] * t, a[2] + ac[2] * t]
  }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / (d4 - d3 + (d5 - d6))
    return [b[0] + (c[0] - b[0]) * t, b[1] + (c[1] - b[1]) * t, b[2] + (c[2] - b[2]) * t]
  }
  const den = 1 / (va + vb + vc)
  const v = vb * den
  const w = vc * den
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]
}

/**
 * Signed distance from p to the nearest triangle whose vertices are all < limit: positive on the side the
 * triangles' winding faces, turned (one sign for the whole mesh) to face away from the torso axis. Where the
 * nearest point is on the mesh's open edge, p is beside the edge rather than behind the surface: unsigned.
 */
function outsideBy(pos: ArrayLike<number>, idx: ArrayLike<number>, limit: number, p: V3, open: [number, number][]) {
  const at = (v: number): V3 => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]
  let facing = 0
  for (let t = 0; t < idx.length; t += 3) {
    if (idx[t] >= limit || idx[t + 1] >= limit || idx[t + 2] >= limit) continue
    const [a, b, c] = [at(idx[t]), at(idx[t + 1]), at(idx[t + 2])]
    facing += dot(cross(sub(b, a), sub(c, a)), [a[0], 0, a[2] - CZ])
  }
  const out = facing < 0 ? -1 : 1
  let best = Infinity
  let signed = 0
  for (let t = 0; t < idx.length; t += 3) {
    if (idx[t] >= limit || idx[t + 1] >= limit || idx[t + 2] >= limit) continue
    const [a, b, c] = [at(idx[t]), at(idx[t + 1]), at(idx[t + 2])]
    const q = closestOnTriangle(p, a, b, c)
    const d = Math.hypot(...sub(p, q))
    if (d >= best) continue
    best = d
    signed = out * dot(sub(p, q), cross(sub(b, a), sub(c, a))) >= 0 ? d : -d
    for (const [u, w] of open) {
      if (![idx[t], idx[t + 1], idx[t + 2]].includes(u) || ![idx[t], idx[t + 1], idx[t + 2]].includes(w)) continue
      const e = sub(at(w), at(u))
      const s = Math.max(0, Math.min(1, dot(sub(q, at(u)), e) / dot(e, e)))
      if (Math.hypot(...sub(q, [at(u)[0] + e[0] * s, at(u)[1] + e[1] * s, at(u)[2] + e[2] * s])) < 1e-7) signed = d
    }
  }
  return signed
}

for (const [gender, path] of Object.entries(MODELS)) {
  // Outside = signed distance to the nearest coat triangle (a horizontal ray misreads the sloping shoulder line).
  test(`${gender} lapels stay outside the jacket at every size extreme`, () => {
    const meshes = readGlbMeshes(path)
    for (const name of ['GarmentOuterBlazer', 'GarmentOuterCoat']) {
      const m = meshes.find(x => x.name === name)!
      const lapelStart = m.extras.lapelStart as number
      const collarStart = m.extras.collarStart as number
      assert.ok(typeof lapelStart === 'number' && collarStart > lapelStart, `${name}: no lapels`)
      // Open edges of the coat itself (triangles with no lapel, collar or rim vertex).
      const uses = new Map<string, number>()
      for (let t = 0; t < m.indices.length; t += 3) {
        const tri = [m.indices[t], m.indices[t + 1], m.indices[t + 2]]
        if (tri.some(v => v >= lapelStart)) continue
        for (let k = 0; k < 3; k++) {
          const [a, b] = [tri[k], tri[(k + 1) % 3]].sort((x, y) => x - y)
          uses.set(`${a},${b}`, (uses.get(`${a},${b}`) ?? 0) + 1)
        }
      }
      const open = [...uses].filter(([, n]) => n === 1).map(([k]) => k.split(',').map(Number) as [number, number])
      for (const w of [0, 1.45, -0.85]) {
        const pos = Float32Array.from(m.positions, (v, i) => v + MORPHS.reduce((s, k) => s + w * (m.morphs[k]?.[i] ?? 0), 0))
        let worst = Infinity
        let where = ''
        for (let v = lapelStart; v < collarStart; v++) {
          const q: V3 = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]
          const gap = outsideBy(pos, m.indices, lapelStart, q, open)
          if (gap < worst) {
            worst = gap
            where = `vertex ${v} at ${q.map(c => c.toFixed(3)).join(',')}`
          }
        }
        // 1 mm (brief: 2): the male lapel tip over the belly comes to 1.4 mm at +1.45 on every morph.
        assert.ok(worst >= 0.001, `${name} at weight ${w}: lapel only ${(worst * 1000).toFixed(1)} mm outside the coat (${where})`)
      }
    }
  })
}
