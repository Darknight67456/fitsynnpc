// Mesh helpers shared by the garment builders: open edges, vertex normals and vertex appending.
// A garment mesh is { name, positions, indices, uvs, armWeights, morphs } (un-posed, before finishSurface).
// Fields may be typed arrays or plain arrays; helpers keep each field's kind.

const WELD = 1e-5

/** Maps every vertex to the first vertex index sharing its position on a 1e-5 m grid. */
function weldMap(positions) {
  const count = Math.floor(positions.length / 3)
  const first = new Map()
  const rep = new Array(count)
  for (let i = 0; i < count; i++) {
    const key = `${Math.round(positions[i * 3] / WELD)},${Math.round(positions[i * 3 + 1] / WELD)},${Math.round(positions[i * 3 + 2] / WELD)}`
    const seen = first.get(key)
    if (seen === undefined) {
      first.set(key, i)
      rep[i] = i
    } else {
      rep[i] = seen
    }
  }
  return rep
}

/**
 * Open edge loops: edges used by exactly one triangle, with vertices welded by position (1e-5 m).
 * Returns ordered vertex index lists (one representative index per welded position), each closed
 * implicitly (first != last) and walked in the direction of the owning triangles' winding.
 * @param {ArrayLike<number>} positions flat xyz
 * @param {ArrayLike<number>} indices flat triangle list
 * @returns {number[][]}
 */
export function openEdgeLoops(positions, indices) {
  const rep = weldMap(positions)
  const edges = new Map()
  for (let t = 0; t + 2 < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = rep[indices[t + k]]
      const b = rep[indices[t + ((k + 1) % 3)]]
      if (a === b) continue
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      const entry = edges.get(key)
      if (entry) entry.uses++
      else edges.set(key, { a, b, uses: 1 })
    }
  }
  const outgoing = new Map()
  for (const e of edges.values()) {
    if (e.uses !== 1) continue
    if (!outgoing.has(e.a)) outgoing.set(e.a, [])
    outgoing.get(e.a).push(e)
  }
  const loops = []
  for (const list of outgoing.values()) {
    for (const start of list) {
      if (start.used) continue
      const loop = []
      let edge = start
      while (edge && !edge.used) {
        edge.used = true
        loop.push(edge.a)
        edge = (outgoing.get(edge.b) ?? []).find((e) => !e.used)
      }
      if (loop.length >= 3) loops.push(loop)
    }
  }
  return loops
}

/**
 * Area-weighted vertex normals, welded across vertices at equal positions (1e-5 m) so UV seams stay smooth.
 * @param {ArrayLike<number>} positions flat xyz
 * @param {ArrayLike<number>} indices flat triangle list
 * @returns {Float32Array} flat xyz, unit length (zero for isolated vertices)
 */
export function vertexNormals(positions, indices) {
  const rep = weldMap(positions)
  const count = Math.floor(positions.length / 3)
  const acc = new Float64Array(count * 3)
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const ia = indices[t]
    const ib = indices[t + 1]
    const ic = indices[t + 2]
    const ux = positions[ib * 3] - positions[ia * 3]
    const uy = positions[ib * 3 + 1] - positions[ia * 3 + 1]
    const uz = positions[ib * 3 + 2] - positions[ia * 3 + 2]
    const vx = positions[ic * 3] - positions[ia * 3]
    const vy = positions[ic * 3 + 1] - positions[ia * 3 + 1]
    const vz = positions[ic * 3 + 2] - positions[ia * 3 + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const i of [ia, ib, ic]) {
      const r = rep[i] * 3
      acc[r] += nx
      acc[r + 1] += ny
      acc[r + 2] += nz
    }
  }
  const out = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const r = rep[i] * 3
    const len = Math.hypot(acc[r], acc[r + 1], acc[r + 2])
    if (len > 0) {
      out[i * 3] = acc[r] / len
      out[i * 3 + 1] = acc[r + 1] / len
      out[i * 3 + 2] = acc[r + 2] / len
    }
  }
  return out
}

/** Returns `array` extended by `values`, as the same kind (plain array stays a plain array). */
export function extended(array, values) {
  if (Array.isArray(array)) {
    for (const v of values) array.push(v)
    return array
  }
  const out = new array.constructor(array.length + values.length)
  out.set(array)
  out.set(values, array.length)
  return out
}

/**
 * Appends vertices to a garment mesh. Vertex i is placed at newPositions[i*3..], gets newUvs[i*2..], and copies
 * armWeights and all morph deltas of vertex sources[i]. Normals are not maintained: mesh.normals is deleted
 * (finishSurface recomputes them). Mutates the mesh.
 * @param {object} mesh garment mesh
 * @param {ArrayLike<number>} sources existing vertex index per new vertex
 * @param {ArrayLike<number>} newPositions flat xyz
 * @param {ArrayLike<number>} newUvs flat uv
 * @returns {number} index of the first new vertex
 */
export function appendVertices(mesh, sources, newPositions, newUvs) {
  const first = Math.floor(mesh.positions.length / 3)
  const n = sources.length
  mesh.positions = extended(mesh.positions, Array.from(newPositions))
  mesh.uvs = extended(mesh.uvs, Array.from(newUvs))
  if (mesh.armWeights) {
    mesh.armWeights = extended(mesh.armWeights, Array.from(sources, (s) => mesh.armWeights[s]))
  }
  for (const name of Object.keys(mesh.morphs ?? {})) {
    const m = mesh.morphs[name]
    const add = new Array(n * 3)
    for (let i = 0; i < n; i++) {
      add[i * 3] = m[sources[i] * 3]
      add[i * 3 + 1] = m[sources[i] * 3 + 1]
      add[i * 3 + 2] = m[sources[i] * 3 + 2]
    }
    mesh.morphs[name] = extended(m, add)
  }
  delete mesh.normals
  return first
}
