import { openEdgeLoops, vertexNormals, appendVertices, extended } from './meshEdges.mjs'

/** Distance from point p to triangle (a, b, c). */
function pointTriangle(p, a, b, c) {
  const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]]
  const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2]
  const at = (o, u, s, w = [0, 0, 0], t = 0) => [o[0] + u[0] * s + w[0] * t, o[1] + u[1] * s + w[1] * t, o[2] + u[2] * s + w[2] * t]
  const ab = sub(b, a)
  const ac = sub(c, a)
  const ap = sub(p, a)
  const d1 = dot(ab, ap)
  const d2 = dot(ac, ap)
  const bp = sub(p, b)
  const d3 = dot(ab, bp)
  const d4 = dot(ac, bp)
  const cp = sub(p, c)
  const d5 = dot(ab, cp)
  const d6 = dot(ac, cp)
  const va = d3 * d6 - d5 * d4
  const vb = d5 * d2 - d1 * d6
  const vc = d1 * d4 - d3 * d2
  let q
  if (d1 <= 0 && d2 <= 0) q = a
  else if (d3 >= 0 && d4 <= d3) q = b
  else if (d6 >= 0 && d5 <= d6) q = c
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = at(a, ab, d1 / (d1 - d3))
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = at(a, ac, d2 / (d2 - d6))
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) q = at(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)))
  else q = at(a, ab, vb / (va + vb + vc), ac, vc / (va + vb + vc))
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

/**
 * True for each loop vertex that lies within `gap` of a part of the mesh more than 3 edges away from it: another
 * layer of the garment over or under its edge (a blazer's hip panel laid over the upper body's lower edge).
 */
function onAnotherLayer(positions, indices, vertices, gap) {
  const key = (v) => `${Math.round(positions[v * 3] / 1e-5)},${Math.round(positions[v * 3 + 1] / 1e-5)},${Math.round(positions[v * 3 + 2] / 1e-5)}`
  const weld = new Map()
  const rep = (v) => {
    const k = key(v)
    if (!weld.has(k)) weld.set(k, v)
    return weld.get(k)
  }
  const reps = Array.from({ length: positions.length / 3 }, (_, v) => rep(v))
  const neighbours = new Map()
  for (let t = 0; t + 2 < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = reps[indices[t + k]]
      const b = reps[indices[t + ((k + 1) % 3)]]
      if (!neighbours.has(a)) neighbours.set(a, new Set())
      if (!neighbours.has(b)) neighbours.set(b, new Set())
      neighbours.get(a).add(b)
      neighbours.get(b).add(a)
    }
  }
  const at = (v) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]
  const result = new Map()
  for (const v of vertices) {
    const own = new Set([reps[v]])
    let ring = [reps[v]]
    for (let step = 0; step < 3; step++) {
      const next = []
      for (const u of ring) {
        for (const w of neighbours.get(u) ?? []) {
          if (own.has(w)) continue
          own.add(w)
          next.push(w)
        }
      }
      ring = next
    }
    const p = at(v)
    let near = false
    for (let t = 0; t + 2 < indices.length && !near; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]]
      if (own.has(reps[a]) || own.has(reps[b]) || own.has(reps[c])) continue
      near = pointTriangle(p, at(a), at(b), at(c)) <= gap
    }
    result.set(v, near)
  }
  return result
}

/**
 * Gives open edges a fabric thickness. For each open loop, copies every loop vertex moved by -normal * thickness
 * (same uv, armWeights and morph deltas as its source) and joins the loop to the copy with two triangles per edge.
 * The strip is wound like the surface it continues (opposite to the owning triangle's use of the edge), so the
 * original edge ends up shared by two triangles and the offset loop becomes the new open edge. Mutates the mesh;
 * mesh.normals is dropped. Index arrays that were Uint16Array become Uint32Array.
 * An edge whose two ends both lie within `layerGap` of another layer of the same garment gets no strip: the strip
 * would tilt the shading along an edge that already lies flush on that layer, and the two would show through each
 * other.
 * @param {object} mesh garment mesh
 * @param {number} thickness metres
 * @param {number} [layerGap] metres
 */
export function addEdgeRim(mesh, thickness, layerGap = 0.004) {
  const loops = openEdgeLoops(mesh.positions, mesh.indices)
  if (loops.length === 0) return
  const normals = vertexNormals(mesh.positions, mesh.indices)
  const flush = onAnotherLayer(mesh.positions, mesh.indices, loops.flat(), layerGap)
  const edges = loops.map((loop) => loop.map((a, i) => [a, loop[(i + 1) % loop.length]]).filter(([a, b]) => !(flush.get(a) && flush.get(b))))
  const sources = []
  const newPositions = []
  const newUvs = []
  const copyOf = new Map()
  for (const v of new Set(edges.flat(2))) {
    copyOf.set(v, sources.length)
    sources.push(v)
    newPositions.push(
      mesh.positions[v * 3] - normals[v * 3] * thickness,
      mesh.positions[v * 3 + 1] - normals[v * 3 + 1] * thickness,
      mesh.positions[v * 3 + 2] - normals[v * 3 + 2] * thickness,
    )
    newUvs.push(mesh.uvs[v * 2], mesh.uvs[v * 2 + 1])
  }
  if (sources.length === 0) return
  const first = appendVertices(mesh, sources, newPositions, newUvs)
  const tris = []
  for (const loop of edges) {
    for (const [a, b] of loop) {
      const a2 = first + copyOf.get(a)
      const b2 = first + copyOf.get(b)
      tris.push(b, a, a2, b, a2, b2)
    }
  }
  const idx = mesh.indices instanceof Uint16Array ? Uint32Array.from(mesh.indices) : mesh.indices
  mesh.indices = extended(idx, tris)
}
