import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openEdgeLoops } from '../../scripts/garments/meshEdges.mjs'
import { addEdgeRim } from '../../scripts/garments/edgeRim.mjs'
import { readGlbMeshes } from './glbData.ts'

const MORPH_NAMES = ['chest_size', 'waist_size', 'hip_size', 'shoulder_width', 'body_mass']

/** A cylinder of `cols` x `rows` quads (outward winding); `seam` duplicates the first column at the end. */
function tube(cols = 12, rows = 4, seam = false, radius = 0.1, y0 = 0, height = 0.3) {
  const columns = seam ? cols + 1 : cols
  const positions: number[] = []
  const uvs: number[] = []
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < columns; c++) {
      const a = (c / cols) * Math.PI * 2
      positions.push(Math.cos(a) * radius, y0 + (r / rows) * height, Math.sin(a) * radius)
      uvs.push(c / cols, r / rows)
    }
  }
  const indices: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const c1 = seam ? c + 1 : (c + 1) % cols
      const a = r * columns + c
      const b = r * columns + c1
      const d = (r + 1) * columns + c
      const e = (r + 1) * columns + c1
      indices.push(a, d, b, b, d, e)
    }
  }
  const count = positions.length / 3
  const morphs: Record<string, Float32Array> = {}
  for (const name of MORPH_NAMES) morphs[name] = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) morphs.chest_size[i * 3 + 2] = i * 0.001
  return {
    name: 'Tube',
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    uvs: new Float32Array(uvs),
    armWeights: new Float32Array(count).map((_, i) => i / count),
    morphs,
  }
}

test('an open tube has two loops', () => {
  const t = tube()
  const loops = openEdgeLoops(t.positions, t.indices)
  assert.equal(loops.length, 2)
  for (const loop of loops) assert.equal(loop.length, 12)

  const cube = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]
  const faces = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ]
  assert.equal(openEdgeLoops(cube, faces).length, 0)

  const seamed = tube(12, 4, true)
  const seamLoops = openEdgeLoops(seamed.positions, seamed.indices)
  assert.equal(seamLoops.length, 2)
  for (const loop of seamLoops) assert.equal(loop.length, 12)
})

test('rim adds a thickness strip', () => {
  const t = tube()
  const before = openEdgeLoops(t.positions, t.indices)
  const rimPoints = before.flat().map((v) => [t.positions[v * 3], t.positions[v * 3 + 1], t.positions[v * 3 + 2]])
  const verts = t.positions.length / 3
  const tris = t.indices.length / 3
  addEdgeRim(t, 0.004)
  assert.ok(t.positions instanceof Float32Array)
  assert.ok(t.indices instanceof Uint32Array)
  assert.equal(t.positions.length / 3, verts + 24)
  assert.equal(t.indices.length / 3, tris + 48)
  assert.equal(t.uvs.length / 2, verts + 24)
  assert.equal(t.armWeights.length, verts + 24)

  const after = openEdgeLoops(t.positions, t.indices)
  assert.equal(after.length, 2)
  for (const loop of after) {
    for (const v of loop) {
      const p = [t.positions[v * 3], t.positions[v * 3 + 1], t.positions[v * 3 + 2]]
      const nearest = Math.min(...rimPoints.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))
      assert.ok(Math.abs(nearest - 0.004) < 1e-6, `rim vertex ${nearest} m from the old edge`)
    }
  }
})

test('edges lying on another layer of the same garment get no rim', () => {
  // Two tubes overlapping by 5 cm, 0.5 mm apart: like a blazer's upper body and the hip panel laid over its lower edge.
  const upper = tube(12, 4, false, 0.1, 0.25, 0.3)
  const lower = tube(12, 4, false, 0.1005, 0, 0.3)
  const upperVerts = upper.positions.length / 3
  const mesh = {
    ...upper,
    positions: Float32Array.from([...upper.positions, ...lower.positions]),
    indices: Uint32Array.from([...upper.indices, ...Array.from(lower.indices, (i) => i + upperVerts)]),
    uvs: Float32Array.from([...upper.uvs, ...lower.uvs]),
    armWeights: Float32Array.from([...upper.armWeights, ...lower.armWeights]),
    morphs: Object.fromEntries(MORPH_NAMES.map((n) => [n, Float32Array.from([...upper.morphs[n], ...lower.morphs[n]])])),
  }
  const tris = mesh.indices.length / 3
  const verts = mesh.positions.length / 3
  addEdgeRim(mesh, 0.004)
  const added = Array.from(mesh.indices.subarray(tris * 3))
  const p = mesh.positions
  const inOverlap = added.filter((v) => v < verts && p[v * 3 + 1] > 0.24 && p[v * 3 + 1] < 0.31)
  assert.deepEqual(inOverlap, [], 'no strip on the two edges inside the overlap')
  assert.equal(added.length / 3, 48, 'a strip along the top and the bottom')
})

test('new vertices copy morph deltas', () => {
  const t = tube()
  const verts = t.positions.length / 3
  const src = openEdgeLoops(t.positions, t.indices).flat()
  addEdgeRim(t, 0.004)
  assert.equal(t.morphs.chest_size.length, (verts + 24) * 3)
  const tracked = new Set<number>()
  for (let v = verts; v < verts + 24; v++) {
    // Each new vertex sits 0.004 m from exactly one rim vertex; match by position.
    let best = -1
    let bestD = Infinity
    for (const s of src) {
      const d = Math.hypot(
        t.positions[v * 3] - t.positions[s * 3],
        t.positions[v * 3 + 1] - t.positions[s * 3 + 1],
        t.positions[v * 3 + 2] - t.positions[s * 3 + 2],
      )
      if (d < bestD) { bestD = d; best = s }
    }
    tracked.add(best)
    for (const name of MORPH_NAMES) {
      for (let k = 0; k < 3; k++) assert.equal(t.morphs[name][v * 3 + k], t.morphs[name][best * 3 + k])
    }
    assert.equal(t.armWeights[v], t.armWeights[best])
  }
  assert.equal(tracked.size, 24)
  assert.ok(t.morphs.chest_size[src[0] * 3 + 2] !== 0 || t.morphs.chest_size[src[1] * 3 + 2] !== 0)
})

test('readGlbMeshes reads the mannequin', () => {
  const meshes = readGlbMeshes('public/models/fashion-mannequin.glb')
  const body = meshes.find((m) => m.name === 'MannequinBody')
  assert.ok(body)
  assert.equal(Object.keys(body.morphs).length, 5)
  assert.equal(body.positions.length % 3, 0)
  assert.ok(body.indices.length > 0 && body.indices.length % 3 === 0)
  for (const m of Object.values(body.morphs)) assert.equal(m.length, body.positions.length)
})

// Plan 005 reshapes only tops and outerwear. Hashes of positions + indices + morphs (sorted by name),
// taken from the GLBs before plan 005; any change below the waist or to the body fails here.
// MannequinBody hashes are from after the nipples were domed away (scripts/body/patch.mjs).
const UNTOUCHED: Record<string, Record<string, string>> = {
  'public/models/fashion-mannequin.glb': {
    MannequinBody: 'b738334fb09210c5', GarmentTrousers: 'e5be860cb5580248', GarmentShorts: '993b80785db8ffaa',
    GarmentSkirtMidi: '8800a7e16365e7b1', GarmentSkirtMini: '8fc22492a0a561d2', GarmentDressMidi: '1def32de812112a5',
    GarmentDressMaxi: '4091b2cdde869d33', GarmentShoes: '4e12ac437ca8bdc8', GarmentShoesLoafers: '4e12ac437ca8bdc8',
    GarmentShoesHeels: 'cd2f1e6847e98360', GarmentShoesSneakers: 'cb9d6e5a5990117d', GarmentShawl: '36aa8025b98ff226',
    GarmentBelt: '2893b323ddd7a261',
  },
  'public/models/fashion-mannequin-male.glb': {
    MannequinBody: 'e42701d965ae7f09', GarmentTrousers: 'cf8288ddd84f8e6f', GarmentShorts: 'ab7269b567ed46a8',
    GarmentSkirtMidi: '96f28f1db11369d5', GarmentSkirtMini: '2334c82559a35c20', GarmentDressMidi: '79254f666b6ed4d0',
    GarmentDressMaxi: 'e2c2d927dfd04db7', GarmentShoes: '9a00254cb8601ee8', GarmentShoesLoafers: '9a00254cb8601ee8',
    GarmentShoesHeels: 'dc83ab0a2a7947af', GarmentShoesSneakers: 'd5313640369b430f', GarmentShawl: '36aa8025b98ff226',
    GarmentBelt: '709327d38166dd12',
  },
}

const bytes = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

test('lower garments are untouched', () => {
  for (const [file, expected] of Object.entries(UNTOUCHED)) {
    const meshes = readGlbMeshes(file)
    for (const [name, hash] of Object.entries(expected)) {
      const m = meshes.find(x => x.name === name)
      assert.ok(m, `${file}: ${name} missing`)
      const h = createHash('sha1')
      h.update(bytes(m.positions))
      h.update(bytes(m.indices))
      for (const k of Object.keys(m.morphs).sort()) h.update(bytes(m.morphs[k]))
      assert.equal(h.digest('hex').slice(0, 16), hash, `${file}: ${name} changed`)
    }
  }
})

test('cloth draped in Blender is in the female mannequin only, with every body morph', () => {
  const draped = ['GarmentSariPleats', 'GarmentSariPallu', 'GarmentDupatta']
  const female = readGlbMeshes('public/models/fashion-mannequin.glb')
  for (const name of draped) {
    const m = female.find(x => x.name === name)
    assert.ok(m, `${name} missing`)
    assert.deepEqual(Object.keys(m.morphs).sort(), [...MORPH_NAMES].sort())
    for (const d of Object.values(m.morphs)) assert.equal(d.length, m.positions.length)
  }
  const male = readGlbMeshes('public/models/fashion-mannequin-male.glb')
  for (const name of draped) assert.equal(male.find(x => x.name === name), undefined, name)
})
