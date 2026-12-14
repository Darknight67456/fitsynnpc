/*
 * Neck bands (crew rib) and folded shirt collars grown from a garment's neckline. New geometry joins the
 * garment mesh: each new vertex copies the uv kind, arm weight and morph deltas of the neckline vertex it
 * grows from, and the garment records where the new vertices start in mesh.extras.collarStart.
 */
import { appendVertices, extended, openEdgeLoops, vertexNormals } from './meshEdges.mjs'

const UV_METRES = 0.62
const GARMENT_CZ = 0.025
const ANGLE_BINS = 36
const Y_BIN = 0.01

const angleOf = (x, z, cz) => Math.atan2(x, z - cz)
/** Angle measured from the left front (+x) around the back to the right front: 0 … 2π. */
const sweep = (x, z, cz) => {
  const a = angleOf(x, z, cz)
  return a >= 0 ? a : a + 2 * Math.PI
}

/**
 * The body's neck: axis (cx, cz) from the neck column (y 1.42–1.52, |x| < 0.08) and radiusAt(y, θ, maxR), the
 * largest body radius near that height (±1 cm) and angle (±10°) among body points closer than maxR to the axis.
 * maxR lets callers ignore the shoulders: pass the garment's own radius there. nearest(x, y, z) is the
 * closest body point above y 1.15 as [distance, x, y, z] (distance 0.25 and the query point if none within 25 cm).
 * @returns {{ cx: number, cz: number, radiusAt: (y: number, theta: number, maxR?: number) => number,
 *   nearest: (x: number, y: number, z: number) => number[] }}
 */
export function neckProfile(bodyPositions, bodyArmWeights) {
  let sz = 0
  let n = 0
  for (let v = 0; v < bodyPositions.length / 3; v++) {
    const y = bodyPositions[v * 3 + 1]
    if (y < 1.42 || y > 1.52 || Math.abs(bodyPositions[v * 3]) > 0.08 || (bodyArmWeights[v] ?? 0) > 0.35) continue
    sz += bodyPositions[v * 3 + 2]
    n++
  }
  const cx = 0
  const cz = n ? sz / n : GARMENT_CZ
  const cells = new Map()
  const key = (b, row) => row * ANGLE_BINS + ((b + ANGLE_BINS) % ANGLE_BINS)
  const binOf = theta => Math.floor(((theta + Math.PI) / (2 * Math.PI)) * ANGLE_BINS) % ANGLE_BINS
  for (let v = 0; v < bodyPositions.length / 3; v++) {
    const x = bodyPositions[v * 3]
    const y = bodyPositions[v * 3 + 1]
    const z = bodyPositions[v * 3 + 2]
    if (y < 1.27 || y > 1.56 || Math.abs(x) > 0.15 || (bodyArmWeights[v] ?? 0) > 0.35) continue
    const k = key(binOf(angleOf(x - cx, z, cz)), Math.round(y / Y_BIN))
    if (!cells.has(k)) cells.set(k, [])
    cells.get(k).push(Math.hypot(x - cx, z - cz))
  }
  const radiusAt = (y, theta, maxR = Infinity) => {
    const b = binOf(theta)
    const row = Math.round(y / Y_BIN)
    let best = 0
    for (let dr = -1; dr <= 1; dr++) {
      for (let db = -1; db <= 1; db++) {
        for (const r of cells.get(key(b + db, row + dr)) ?? []) if (r < maxR && r > best) best = r
      }
    }
    return best
  }
  const cell = 0.025
  const grid = new Map()
  const gridKey = (a, b, c) => `${a},${b},${c}`
  for (let v = 0; v < bodyPositions.length / 3; v++) {
    if (bodyPositions[v * 3 + 1] < 1.15) continue
    const k = gridKey(...[0, 1, 2].map(i => Math.floor(bodyPositions[v * 3 + i] / cell)))
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k).push(v)
  }
  const nearest = (x, y, z) => {
    let best = [0.25, x, y, z]
    const c = [x, y, z].map(q => Math.floor(q / cell))
    for (let ring = 0; ring * cell <= 0.25; ring++) {
      for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) for (let d = -ring; d <= ring; d++) {
        if (Math.max(Math.abs(a), Math.abs(b), Math.abs(d)) !== ring) continue
        for (const u of grid.get(gridKey(c[0] + a, c[1] + b, c[2] + d)) ?? []) {
          const bx = bodyPositions[u * 3]
          const by = bodyPositions[u * 3 + 1]
          const bz = bodyPositions[u * 3 + 2]
          const dist = Math.hypot(x - bx, y - by, z - bz)
          if (dist < best[0]) best = [dist, bx, by, bz]
        }
      }
      if (best[0] <= ring * cell) break
    }
    return best
  }
  return { cx, cz, radiusAt, nearest }
}

const qualifies = (mesh, v) =>
  mesh.positions[v * 3 + 1] > 1.28 && Math.abs(mesh.positions[v * 3]) < 0.13 && (mesh.armWeights[v] ?? 0) < 0.5

/**
 * The neckline: the open-edge run with y > 1.28, |x| < 0.13 and arm weight < 0.5 (shoulder-seam vertices on
 * the neckline carry some arm weight; sleeves never come within |x| < 0.13), ordered from the left
 * front (+x) through the back to the right front. On an open-front garment the steep ends (the tops of the
 * front edges) are trimmed off. Returns [] if there is none.
 * @returns {number[]}
 */
export function neckLoop(mesh) {
  let best = []
  for (const loop of openEdgeLoops(mesh.positions, mesh.indices)) {
    const q = loop.map(v => qualifies(mesh, v))
    let chain
    if (q.every(Boolean)) {
      chain = loop.slice()
    } else {
      // Longest cyclic run of qualifying vertices.
      const start = q.indexOf(false)
      let run = []
      let longest = []
      for (let i = 1; i <= loop.length; i++) {
        const idx = (start + i) % loop.length
        if (q[idx]) run.push(loop[idx])
        else {
          if (run.length > longest.length) longest = run
          run = []
        }
      }
      if (run.length > longest.length) longest = run
      chain = longest
      const steep = (a, b) => {
        const p = mesh.positions
        const dy = Math.abs(p[a * 3 + 1] - p[b * 3 + 1])
        return dy > Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 2] - p[b * 3 + 2])
      }
      while (chain.length > 2 && steep(chain[0], chain[1])) chain.shift()
      while (chain.length > 2 && steep(chain[chain.length - 1], chain[chain.length - 2])) chain.pop()
    }
    if (chain.length > best.length) best = chain
  }
  const p = mesh.positions
  return best.sort((a, b) => sweep(p[a * 3], p[a * 3 + 2], GARMENT_CZ) - sweep(p[b * 3], p[b * 3 + 2], GARMENT_CZ))
}

/** True if the neckline's order runs the same way as the open edge's own (triangle-winding) direction. */
function followsEdgeDirection(mesh, chain) {
  const next = new Map()
  for (const loop of openEdgeLoops(mesh.positions, mesh.indices)) {
    for (let i = 0; i < loop.length; i++) next.set(loop[i], loop[(i + 1) % loop.length])
  }
  let same = 0
  let opposite = 0
  for (let i = 0; i + 1 < chain.length; i++) {
    if (next.get(chain[i]) === chain[i + 1]) same++
    else if (next.get(chain[i + 1]) === chain[i]) opposite++
  }
  return same >= opposite
}

/**
 * Grows rows of new vertices from the neckline columns and stitches them into a strip.
 * rowsFor(column) returns, per new row, { y, r, minR?, offBody? } in the neck's cylindrical frame (angle of the
 * column's source). Every row is first smoothed across neighbouring columns (two [1 2 1] passes) and kept at
 * or beyond minR (the neck clearance) — the raw rows step between the neck profile's 10° bins. A row with offBody is then pushed away from the nearest body point, within the column's
 * vertical plane, until it is at least the column's own neckline distance from the body plus offBody, so it lies
 * outside the garment there.
 */
function growStrip(mesh, neck, chain, rowsFor, { wrap, uScale }) {
  const p = mesh.positions
  const columns = chain.map(v => {
    const x = p[v * 3] - neck.cx
    const z = p[v * 3 + 2] - neck.cz
    const bodyDist = neck.nearest(p[v * 3], p[v * 3 + 1], p[v * 3 + 2])[0]
    return { v, theta: Math.atan2(x, z), r: Math.hypot(x, z), y: p[v * 3 + 1], bodyDist }
  })
  const arc = [0]
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1]
    const b = chain[i]
    arc.push(arc[i - 1] + Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]))
  }
  const rows = columns.map((c, i) => rowsFor(c, i))
  const rowCount = rows[0].length
  for (let k = 0; k < rowCount; k++) {
    for (let pass = 0; pass < 2; pass++) {
      const prev = rows.map(col => ({ ...col[k] }))
      const at = i => (wrap ? prev[(i + prev.length) % prev.length] : prev[Math.min(prev.length - 1, Math.max(0, i))])
      rows.forEach((col, i) => {
        col[k].y = (at(i - 1).y + 2 * prev[i].y + at(i + 1).y) / 4
        col[k].r = Math.max(col[k].minR ?? 0, (at(i - 1).r + 2 * prev[i].r + at(i + 1).r) / 4)
      })
    }
  }
  // Push rows marked offBody away from the body (within each column's vertical plane), then smooth the pushes
  // across neighbouring columns — a moving max then a moving mean over ±2 columns, so no column gets less push
  // than it needs and the edge doesn't zigzag between columns.
  for (let k = 0; k < rowCount; k++) {
    if (rows[0][k].offBody === undefined) continue
    const dr = new Float64Array(columns.length)
    const dy = new Float64Array(columns.length)
    const push = (c, r, y, want) => {
      for (let pass = 0; pass < 8; pass++) {
        const at = [neck.cx + Math.sin(c.theta) * r, y, neck.cz + Math.cos(c.theta) * r]
        const [d, bx, by, bz] = neck.nearest(...at)
        if (d >= want - 1e-5) break
        let er = (at[0] - bx) * Math.sin(c.theta) + (at[2] - bz) * Math.cos(c.theta)
        let ey = at[1] - by
        const len = Math.hypot(er, ey)
        if (len < 1e-6) {
          er = 1
          ey = 0
        } else {
          er /= len
          ey /= len
        }
        const step = want - d + 0.0005
        r += er * step
        y += ey * step
      }
      return [r, y]
    }
    const offBody = rows[0][k].offBody
    columns.forEach((c, i) => {
      const row = rows[i][k]
      const [r, y] = push(c, row.r, row.y, c.bodyDist + offBody)
      dr[i] = r - row.r
      dy[i] = y - row.y
    })
    const window = (i, f) => {
      const out = []
      for (let d = -2; d <= 2; d++) {
        let j = i + d
        if (wrap) j = (j + columns.length) % columns.length
        if (j >= 0 && j < columns.length) out.push(f(j))
      }
      return out
    }
    for (const delta of [dr, dy]) {
      const envelope = Array.from(delta, (_, i) => Math.max(...window(i, j => delta[j])))
      const smooth = Array.from(delta, (_, i) => {
        const w = window(i, j => envelope[j])
        return w.reduce((a, b) => a + b, 0) / w.length
      })
      smooth.forEach((v, i) => (delta[i] = v))
    }
    // Smoothing two directions separately can undershoot a push; check each point once more.
    columns.forEach((c, i) => {
      const [r, y] = push(c, rows[i][k].r + dr[i], rows[i][k].y + dy[i], c.bodyDist + offBody)
      rows[i][k] = { y, r }
    })
  }
  const sources = []
  const positions = []
  const uvs = []
  columns.forEach((c, i) => {
    let down = 0
    let prev = { y: c.y, r: c.r }
    for (const row of rows[i]) {
      down += Math.hypot(row.y - prev.y, row.r - prev.r)
      prev = row
      sources.push(c.v)
      positions.push(neck.cx + Math.sin(c.theta) * row.r, row.y, neck.cz + Math.cos(c.theta) * row.r)
      uvs.push((arc[i] * uScale) / UV_METRES, 0.5 + down / UV_METRES)
    }
  })
  const first = appendVertices(mesh, sources, positions, uvs)
  const at = (i, k) => (k === 0 ? chain[i] : first + i * rowCount + (k - 1))
  const same = followsEdgeDirection(mesh, chain)
  const tris = []
  const last = wrap ? chain.length : chain.length - 1
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % chain.length
    for (let k = 0; k < rowCount; k++) {
      const a = at(i, k)
      const b = at(j, k)
      const c = at(i, k + 1)
      const d = at(j, k + 1)
      if (same) tris.push(b, a, c, b, c, d)
      else tris.push(a, b, c, c, b, d)
    }
  }
  const idx = mesh.indices instanceof Uint16Array ? Uint32Array.from(mesh.indices) : mesh.indices
  mesh.indices = extended(idx, tris)
  mesh.extras = { ...(mesh.extras ?? {}), collarStart: mesh.extras?.collarStart ?? first }
  return first
}

/**
 * A neck band: two rows rising `height` above the neckline, leaning in by `lean`, never closer than
 * `clearance` to the neck. By default a crew-neck rib (3 mm lean, u at twice the garment's density so the weave
 * reads as rib knit); a mandarin collar passes a large lean so the band stands close around the neck.
 */
export function addNeckBand(mesh, neck, { height = 0.012, clearance = 0.006, lean = 0.003, uScale = 2 } = {}) {
  const chain = neckLoop(mesh)
  if (chain.length < 3) return
  growStrip(
    mesh,
    neck,
    chain,
    c =>
      [0.5, 1].map(t => {
        const y = c.y + height * t
        const minR = neck.radiusAt(y, c.theta, c.r) + clearance
        return { y, r: Math.max(c.r - lean * t, minR), minR }
      }),
    { wrap: isClosed(mesh, chain), uScale },
  )
}

/** True if the neckline is a full loop (no open front). */
function isClosed(mesh, chain) {
  const p = mesh.positions
  const a = chain[0]
  const b = chain[chain.length - 1]
  return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 2] - p[b * 3 + 2]) < 0.05 && p[a * 3 + 2] > GARMENT_CZ
}

/**
 * A folded shirt collar on the neckline: a stand rising `stand` (leaning in toward the neck, never closer than
 * `clearance`), a 3 mm fold, and a fall coming back down `fall` over the stand, 3 mm outside it and spreading
 * 6 mm, and never nearer the body than the neckline it grows from plus 5 mm (so it rests outside the garment,
 * with room for the body growing under it at the largest sizes). The two front ends drop a further `point` into collar
 * points. Neckline vertices within frontGap/2 of the centre front are left without collar. `chain` replaces the
 * garment's own neckline (notched lapels pass the part between the notches). With endTaper (metres of neckline)
 * the fall grows from a sliver at each end to its full length over that arc, so the collar's end slants up to
 * the fold (a notched collar's end).
 */
export function addShirtCollar(
  mesh,
  neck,
  { stand = 0.028, fall = 0.042, point = 0.025, clearance = 0.006, frontGap = 0.008, endTaper = 0, chain: given } = {},
) {
  const p = mesh.positions
  const chain = given ?? neckLoop(mesh).filter(v => !(p[v * 3 + 2] > GARMENT_CZ && Math.abs(p[v * 3]) < frontGap / 2))
  if (chain.length < 3) return
  const STAND_ROWS = 3
  const FALL_ROWS = 4
  const n = chain.length
  const arc = [0]
  for (let i = 1; i < n; i++) {
    const a = chain[i - 1]
    const b = chain[i]
    arc.push(arc[i - 1] + Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]))
  }
  growStrip(
    mesh,
    neck,
    chain,
    (c, i) => {
      const yTop = c.y + stand
      const rTopTarget = Math.min(c.r, neck.radiusAt(yTop, c.theta, c.r) + clearance + 0.004)
      const standRows = []
      for (let k = 1; k <= STAND_ROWS; k++) {
        const t = k / STAND_ROWS
        const y = c.y + stand * t
        const minR = neck.radiusAt(y, c.theta, c.r) + clearance
        standRows.push({ y, r: Math.max(c.r + (rTopTarget - c.r) * t, minR), minR })
      }
      const crown = standRows[STAND_ROWS - 1]
      const fold = { y: crown.y + 0.002, r: crown.r + 0.003 }
      // Collar points: the end columns reach further, blending out over the next three.
      const end = Math.min(i, n - 1 - i)
      const pointWeight = end >= 4 ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * end) / 4)
      const standAt = y => {
        if (y <= c.y) return c.r
        const t = Math.min(1, (y - c.y) / stand)
        return c.r + (crown.r - c.r) * t
      }
      const fromEnd = Math.min(arc[i], arc[n - 1] - arc[i])
      const length = endTaper > 0 ? 0.15 + 0.85 * Math.min(1, fromEnd / endTaper) : 1
      const fallRows = []
      for (let j = 1; j <= FALL_ROWS; j++) {
        const t = (j / FALL_ROWS) * length
        const y = fold.y - (fall + point * pointWeight) * t
        const r = Math.max(standAt(y), crown.r) + 0.003 + 0.006 * t + point * 0.5 * pointWeight * t
        fallRows.push({ y, r, offBody: 0.005 })
      }
      return [...standRows, fold, ...fallRows]
    },
    { wrap: false, uScale: 1 },
  )
}

/**
 * The garment surface along a horizontal ray from the torso axis (0, y, GARMENT_CZ) at angle theta: the nearest
 * hit among the given triangles, as { r, tri: [a, b, c], bary: [wa, wb, wc] }, or null.
 */
function surfaceHit(p, tris, y, theta) {
  const dx = Math.sin(theta)
  const dz = Math.cos(theta)
  let best = null
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]
    const b = tris[t + 1]
    const c = tris[t + 2]
    // Möller–Trumbore with origin o = (0, y, cz) and direction d = (dx, 0, dz).
    const e1 = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]]
    const e2 = [p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]]
    const h = [-e2[1] * dz, dz * e2[0] - dx * e2[2], dx * e2[1]]
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2]
    if (Math.abs(det) < 1e-12) continue
    const s = [-p[a * 3], y - p[a * 3 + 1], GARMENT_CZ - p[a * 3 + 2]]
    const u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det
    if (u < -1e-6 || u > 1 + 1e-6) continue
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]]
    const v = (dx * q[0] + dz * q[2]) / det
    if (v < -1e-6 || u + v > 1 + 1e-6) continue
    const r = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det
    if (r > 0.02 && (!best || r < best.r)) best = { r, tri: [a, b, c], bary: [1 - u - v, u, v] }
  }
  return best
}

/** The front edge below a neckline end: open-edge vertices from `top` down to the first one under breakY, rising. */
function frontEdge(mesh, top, breakY) {
  const p = mesh.positions
  const loop = openEdgeLoops(mesh.positions, mesh.indices).find(l => l.includes(top))
  if (!loop) return [top]
  const i = loop.indexOf(top)
  const prev = loop[(i - 1 + loop.length) % loop.length]
  const next = loop[(i + 1) % loop.length]
  const dir = p[prev * 3 + 1] < p[next * 3 + 1] ? -1 : 1
  const edge = [top]
  for (let k = 1; k < loop.length; k++) {
    const v = loop[(i + dir * k + loop.length * 2) % loop.length]
    if (p[v * 3 + 1] < breakY - 1e-6 || p[v * 3 + 2] < GARMENT_CZ) break
    edge.push(v)
  }
  return edge.reverse()
}

/** Turns each new triangle so it shares every edge with its neighbours (old or new) in opposite directions. */
function orientLike(oldIndices, tris) {
  const key = (a, b) => `${a},${b}`
  const directed = new Set()
  for (let t = 0; t < oldIndices.length; t += 3) {
    for (let k = 0; k < 3; k++) directed.add(key(oldIndices[t + k], oldIndices[t + ((k + 1) % 3)]))
  }
  const count = tris.length / 3
  const byEdge = new Map()
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k]
      const b = tris[t * 3 + ((k + 1) % 3)]
      const u = key(Math.min(a, b), Math.max(a, b))
      if (!byEdge.has(u)) byEdge.set(u, [])
      byEdge.get(u).push(t)
    }
  }
  const flip = t => {
    const x = tris[t * 3 + 1]
    tris[t * 3 + 1] = tris[t * 3 + 2]
    tris[t * 3 + 2] = x
  }
  const uses = (t, a, b) => [0, 1, 2].some(k => tris[t * 3 + k] === a && tris[t * 3 + ((k + 1) % 3)] === b)
  const done = new Uint8Array(count)
  const queue = []
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3 && !done[t]; k++) {
      const a = tris[t * 3 + k]
      const b = tris[t * 3 + ((k + 1) % 3)]
      if (directed.has(key(a, b))) {
        flip(t)
        done[t] = 1
      } else if (directed.has(key(b, a))) done[t] = 1
    }
    if (done[t]) queue.push(t)
  }
  while (queue.length) {
    const t = queue.shift()
    for (let k = 0; k < 3; k++) {
      const a = tris[t * 3 + k]
      const b = tris[t * 3 + ((k + 1) % 3)]
      for (const o of byEdge.get(key(Math.min(a, b), Math.max(a, b)))) {
        if (done[o]) continue
        if (uses(o, a, b)) flip(o)
        done[o] = 1
        queue.push(o)
      }
    }
  }
}

/**
 * Notched lapels for an open-front coat. Along each front edge, from breakY up to the neckline, a flap is folded
 * outward over the coat, `lift` outside its surface (along its normal), growing from nothing at breakY to `width` (arc round the torso
 * axis) at the top. Its top edge follows the neckline and is stitched to it. A shirt-style collar (`collar`
 * options) runs round the back of the neck from the next neckline vertex; its fall tapers to a sliver over
 * 2 × `notch` at each end, which opens the notch between the collar and the lapel top.
 * Each lapel vertex takes its uv, arm weight and morph deltas from the coat surface beneath it. Records mesh.extras.lapelStart;
 * the collar's own vertices start at mesh.extras.collarStart.
 */
export function addNotchedLapels(mesh, neck, { breakY, width = 0.07, notch = 0.015, lift = 0.005, collar = {} }) {
  const chain = neckLoop(mesh)
  if (chain.length < 6) return
  const p = mesh.positions
  const shell = Uint32Array.from(mesh.indices)
  const normals = vertexNormals(p, shell)
  // Which way the coat's winding faces: one sign for the whole coat (per-point tests flip on the shoulder line,
  // where the surface faces up and barely away from the torso axis).
  let facing = 0
  for (let v = 0; v < p.length / 3; v++) facing += normals[v * 3] * p[v * 3] + normals[v * 3 + 2] * (p[v * 3 + 2] - GARMENT_CZ)
  const out = facing < 0 ? -1 : 1
  const oldIndices = shell
  const COLS = 5
  const thetaOf = v => Math.atan2(p[v * 3], p[v * 3 + 2] - GARMENT_CZ)
  const radiusOf = v => Math.hypot(p[v * 3], p[v * 3 + 2] - GARMENT_CZ)
  const sources = []
  const positions = []
  const uvs = []
  const deltas = Object.fromEntries(Object.keys(mesh.morphs ?? {}).map(k => [k, []]))
  const armWeights = []
  // The fold strip continues the coat's winding; the lapel face and its seam to the neckline face out like the coat
  // beneath (a fold carried through would show the lapel's inside).
  const fold = []
  const tris = []
  const facingOut = []
  const first = p.length / 3
  const place = (y, theta) => {
    let hit = null
    for (let drop = 0; drop <= 0.01 + 1e-9 && !hit; drop += 0.002) hit = surfaceHit(p, shell, y - drop, theta)
    const index = first + sources.length
    if (!hit) throw new Error(`no ${mesh.name} surface under a lapel point at y ${y.toFixed(3)}`)
    const [a, b, c] = hit.tri
    const [wa, wb, wc] = hit.bary
    // Lift along the surface normal (turned away from the body): a radial lift would leave next to nothing where
    // the coat slopes up into the neck.
    const n = [0, 1, 2].map(i => wa * normals[a * 3 + i] + wb * normals[b * 3 + i] + wc * normals[c * 3 + i])
    const len = Math.hypot(...n) || 1
    facingOut.push(...n.map(x => (out * x) / len))
    positions.push(
      Math.sin(theta) * hit.r + (out * lift * n[0]) / len,
      y + (out * lift * n[1]) / len,
      GARMENT_CZ + Math.cos(theta) * hit.r + (out * lift * n[2]) / len,
    )
    sources.push(wa >= wb && wa >= wc ? a : wb >= wc ? b : c)
    // Arm weight too: the final arm pose moves shoulder-side coat vertices, and the lapel must move with them.
    armWeights.push(wa * (mesh.armWeights[a] ?? 0) + wb * (mesh.armWeights[b] ?? 0) + wc * (mesh.armWeights[c] ?? 0))
    for (const i of [0, 1]) uvs.push(wa * mesh.uvs[a * 2 + i] + wb * mesh.uvs[b * 2 + i] + wc * mesh.uvs[c * 2 + i])
    for (const [k, m] of Object.entries(mesh.morphs ?? {})) {
      for (const i of [0, 1, 2]) deltas[k].push(wa * m[a * 3 + i] + wb * m[b * 3 + i] + wc * m[c * 3 + i])
    }
    return index
  }
  const keep = chain.slice()
  for (const end of [0, chain.length - 1]) {
    const top = chain[end]
    const side = Math.sign(p[top * 3]) || 1
    const edge = frontEdge(mesh, top, breakY)
    if (edge.length < 2) continue
    const topY = p[top * 3 + 1]
    const theta0 = thetaOf(top)
    const span = width / radiusOf(top)
    // The neckline beside this lapel, as (sideways angle from the edge, height).
    const along = end === 0 ? chain : chain.slice().reverse()
    const neckline = []
    for (const v of along) {
      const d = side * (thetaOf(v) - theta0)
      if (d > span + 0.2) break
      neckline.push([d, p[v * 3 + 1], v])
    }
    const neckY = d => {
      const pts = neckline.slice().sort((a, b) => a[0] - b[0])
      if (d <= pts[0][0]) return pts[0][1]
      for (let i = 1; i < pts.length; i++) {
        if (d <= pts[i][0]) return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (d - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0])
      }
      return pts[pts.length - 1][1]
    }
    const grid = edge.map(e => {
      const y = p[e * 3 + 1]
      const t = Math.min(1, Math.max(0, (y - breakY) / (topY - breakY)))
      const w = (width * t) / radiusOf(e)
      return Array.from({ length: COLS }, (_, j) => {
        const d = side * (thetaOf(e) - theta0) + (w * j) / (COLS - 1)
        return place(y + (neckY(d) - topY) * t ** 3, theta0 + side * d)
      })
    })
    for (let i = 0; i + 1 < edge.length; i++) {
      fold.push(edge[i], edge[i + 1], grid[i][0], edge[i + 1], grid[i + 1][0], grid[i][0])
      for (let j = 0; j + 1 < COLS; j++) {
        tris.push(grid[i][j], grid[i + 1][j], grid[i][j + 1], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1])
      }
    }
    // Stitch the lapel's top edge to the neckline it covers.
    const under = neckline.filter(([d]) => d <= span + 1e-6).map(([d, , v]) => [d / span, v])
    const row = grid[grid.length - 1].map((v, j) => [j / (COLS - 1), v])
    let a = 0
    let b = 0
    while (a + 1 < under.length || b + 1 < row.length) {
      if (b + 1 >= row.length || (a + 1 < under.length && under[a + 1][0] <= row[b + 1][0])) {
        tris.push(under[a][1], under[a + 1][1], row[b][1])
        a++
      } else {
        tris.push(under[a][1], row[b + 1][1], row[b][1])
        b++
      }
    }
    // The collar starts at the first neckline vertex past the lapel, so the neck stays covered; its fall tapers
    // to a sliver at the end, which opens the notch toward the outer edge.
    const limit = span + 1e-6
    while (keep.length && side * (thetaOf(keep[end === 0 ? 0 : keep.length - 1]) - theta0) <= limit) {
      if (end === 0) keep.shift()
      else keep.pop()
    }
  }
  if (!sources.length) return
  appendVertices(mesh, sources, positions, uvs)
  for (const [k, add] of Object.entries(deltas)) mesh.morphs[k].set(add, first * 3)
  if (mesh.armWeights) mesh.armWeights.set(armWeights, first)
  orientLike(oldIndices, fold)
  const outAt = (v, i) => (v >= first ? facingOut[(v - first) * 3 + i] : out * normals[v * 3 + i])
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]]
    const e1 = [0, 1, 2].map(i => mesh.positions[b * 3 + i] - mesh.positions[a * 3 + i])
    const e2 = [0, 1, 2].map(i => mesh.positions[c * 3 + i] - mesh.positions[a * 3 + i])
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    let along = 0
    for (let i = 0; i < 3; i++) along += n[i] * (outAt(a, i) + outAt(b, i) + outAt(c, i))
    if (along < 0) [tris[t + 1], tris[t + 2]] = [c, b]
  }
  mesh.indices = extended(oldIndices, [...fold, ...tris])
  mesh.extras = { ...(mesh.extras ?? {}), lapelStart: first }
  addShirtCollar(mesh, neck, { stand: 0.025, fall: 0.045, clearance: 0.016, point: 0, endTaper: 2 * notch, ...collar, chain: keep })
}
