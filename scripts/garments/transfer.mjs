// Cloth draped in Blender (scripts/blender/drape_cloth.py) comes in as an OBJ in the final, posed
// mannequin space. These helpers read it and give it the body's morphs, so it follows the
// chest, waist, hip, shoulder and body-mass sliders like the other garments.
import { addEdgeRim } from './edgeRim.mjs'
import { vertexNormals } from './meshEdges.mjs'

/**
 * Reads an OBJ's positions, uvs and faces (triangles or fans of quads and n-gons). Every
 * position/uv pair used by a face becomes one vertex.
 * @param {string} text
 * @returns {{ positions: Float32Array, uvs: Float32Array, indices: Uint32Array }}
 */
export function readObj(text) {
  const v = []
  const vt = []
  const positions = []
  const uvs = []
  const indices = []
  const corner = new Map()
  const vertexOf = (token) => {
    const known = corner.get(token)
    if (known !== undefined) return known
    const [pi, ti] = token.split('/').map((s) => (s ? Number(s) - 1 : -1))
    const index = positions.length / 3
    positions.push(...v[pi])
    uvs.push(...(ti >= 0 ? vt[ti] : [0, 0]))
    corner.set(token, index)
    return index
  }
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts[0] === 'v') v.push(parts.slice(1, 4).map(Number))
    else if (parts[0] === 'vt') vt.push(parts.slice(1, 3).map(Number))
    else if (parts[0] === 'f') {
      const face = parts.slice(1).map(vertexOf)
      for (let i = 1; i + 1 < face.length; i++) indices.push(face[0], face[i], face[i + 1])
    }
  }
  return { positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices) }
}

/**
 * Morph deltas for cloth vertices: the weighted mean of the deltas of the k
 * nearest body vertices (weight 1 / distance²).
 * @param {ArrayLike<number>} positions cloth xyz
 * @param {ArrayLike<number>} bodyPositions body xyz
 * @param {Record<string, ArrayLike<number>>} bodyMorphs body deltas by morph name
 * @returns {Record<string, Float32Array>}
 */
export function transferMorphs(positions, bodyPositions, bodyMorphs, { k = 4 } = {}) {
  const count = positions.length / 3
  const bodyCount = bodyPositions.length / 3
  const names = Object.keys(bodyMorphs)
  const out = Object.fromEntries(names.map((n) => [n, new Float32Array(count * 3)]))
  const bestD = new Float64Array(k)
  const bestI = new Int32Array(k)
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    bestD.fill(Infinity)
    bestI.fill(-1)
    for (let b = 0; b < bodyCount; b++) {
      const dx = bodyPositions[b * 3] - x
      const dy = bodyPositions[b * 3 + 1] - y
      const dz = bodyPositions[b * 3 + 2] - z
      const d = dx * dx + dy * dy + dz * dz
      if (d >= bestD[k - 1]) continue
      let j = k - 1
      while (j > 0 && bestD[j - 1] > d) {
        bestD[j] = bestD[j - 1]
        bestI[j] = bestI[j - 1]
        j--
      }
      bestD[j] = d
      bestI[j] = b
    }
    let total = 0
    const weights = new Float64Array(k)
    for (let j = 0; j < k; j++) {
      if (bestI[j] < 0) continue
      weights[j] = 1 / (bestD[j] + 1e-8)
      total += weights[j]
    }
    for (const name of names) {
      const src = bodyMorphs[name]
      const dst = out[name]
      for (let j = 0; j < k; j++) {
        const b = bestI[j]
        if (b < 0) continue
        const w = weights[j] / total
        dst[i * 3] += src[b * 3] * w
        dst[i * 3 + 1] += src[b * 3 + 1] * w
        dst[i * 3 + 2] += src[b * 3 + 2] * w
      }
    }
  }
  return out
}

/**
 * A finished garment mesh (positions, normals, uvs, indices, morphs, morphNormals) from a draped OBJ,
 * with morphs taken from the finished (posed) body and a turned edge `rim` metres deep.
 */
export function clothGarment(name, objText, body, { k = 4, rim = 0.002 } = {}) {
  const mesh = { name, ...readObj(objText) }
  mesh.morphs = transferMorphs(mesh.positions, body.positions, body.morphs, { k })
  if (rim > 0) addEdgeRim(mesh, rim)
  mesh.positions = Float32Array.from(mesh.positions)
  mesh.uvs = Float32Array.from(mesh.uvs)
  mesh.indices = Uint32Array.from(mesh.indices)
  mesh.normals = vertexNormals(mesh.positions, mesh.indices)
  mesh.morphNormals = {}
  for (const [morph, delta] of Object.entries(mesh.morphs)) {
    const d = Float32Array.from(delta)
    mesh.morphs[morph] = d
    const target = Float32Array.from(mesh.positions, (p, i) => p + d[i])
    const normals = vertexNormals(target, mesh.indices)
    mesh.morphNormals[morph] = Float32Array.from(normals, (n, i) => n - mesh.normals[i])
  }
  return mesh
}
