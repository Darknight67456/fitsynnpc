import { armAxisDist } from './cutLines.mjs'

const BIN = 0.01
const MAX_GROW_PER_BIN = 0.001

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = a => {
  const l = Math.hypot(a[0], a[1], a[2])
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null
}

/** Straightens one shape (flat xyz array, edited in place). */
function straightenShape(pos, armWeights, { fromDist, cuffDist, axisDist, maxInward }) {
  for (const side of [-1, 1]) {
    const bins = new Map()
    const along = new Map()
    for (let v = 0; v < pos.length / 3; v++) {
      const x = pos[v * 3]
      if ((armWeights[v] ?? 0) <= 0.35 || Math.sign(x) !== side) continue
      const t = axisDist(x, pos[v * 3 + 1], pos[v * 3 + 2])
      if (t < fromDist || t > cuffDist + BIN) continue
      const b = Math.floor((t - fromDist) / BIN)
      if (!bins.has(b)) bins.set(b, [])
      bins.get(b).push(v)
      along.set(v, t)
    }
    const keys = [...bins.keys()].sort((a, c) => a - c)
    if (keys.length < 2) continue
    const centre = new Map()
    for (const b of keys) {
      const vs = bins.get(b)
      centre.set(b, [0, 1, 2].map(k => vs.reduce((sum, v) => sum + pos[v * 3 + k], 0) / vs.length))
    }
    // The arm's local direction through each slice, from the neighbouring slices' centres.
    const axis = new Map()
    keys.forEach((b, i) => {
      const prev = centre.get(keys[Math.max(0, i - 1)])
      const next = centre.get(keys[Math.min(keys.length - 1, i + 1)])
      axis.set(b, unit(sub(next, prev)) ?? [1, 0, 0])
    })
    const across = (v, b) => {
      const d = sub([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], centre.get(b))
      const a = axis.get(b)
      const t = dot(d, a)
      return { along: [a[0] * t, a[1] * t, a[2] * t], perp: [d[0] - a[0] * t, d[1] - a[1] * t, d[2] - a[2] * t] }
    }
    const scale = new Map()
    let previous = Infinity
    for (const b of keys) {
      const vs = bins.get(b)
      const own = vs.reduce((sum, v) => sum + Math.hypot(...across(v, b).perp), 0) / vs.length
      const target = Math.min(own, previous + MAX_GROW_PER_BIN)
      scale.set(b, own > 0 ? target / own : 1)
      previous = target
    }
    const moved = []
    for (const b of keys) {
      const mid = fromDist + (b + 0.5) * BIN
      for (const v of bins.get(b)) {
        // Blend toward the neighbouring slice's scale so no crease shows at slice borders.
        const f = (along.get(v) - mid) / BIN
        const other = scale.get(f >= 0 ? b + 1 : b - 1) ?? scale.get(b)
        const k = scale.get(b) + (other - scale.get(b)) * Math.min(0.5, Math.abs(f))
        if (k >= 1) continue
        const { along: ax, perp } = across(v, b)
        const r = Math.hypot(...perp)
        if (r < 1e-9) continue
        const cap = typeof maxInward === 'number' ? maxInward : maxInward[v]
        const rNew = Math.max(r * k, r - cap)
        const c = centre.get(b)
        moved.push([v, [0, 1, 2].map(i => c[i] + ax[i] + (perp[i] * rNew) / r)])
      }
    }
    for (const [v, p] of moved) for (let i = 0; i < 3; i++) pos[v * 3 + i] = p[i]
  }
}

/**
 * Removes a sleeve's flare: walking down each arm from fromDist to cuffDist in 1 cm slices, a slice's mean
 * radius (measured across the arm's local direction, from the slice centre) may grow by at most 1 mm over the
 * previous slice. Only flaring slices move, inward across the arm, by at most maxInward; the scale is blended
 * between neighbouring slices. maxInward is one number or one per vertex (see bodyClearance). Base shape only:
 * morph deltas are kept, since the app adds morphs together and per-morph corrections would add up too.
 * @param {object} mesh garment mesh (un-posed)
 * @param {{ fromDist: number, cuffDist: number, maxInward?: number | ArrayLike<number>,
 *   axisDist?: (x: number, y: number, z: number) => number }} opts
 */
export function straightenSleeves(mesh, { fromDist, cuffDist, maxInward = Infinity, axisDist = armAxisDist }) {
  const pos = Array.from(mesh.positions)
  straightenShape(pos, mesh.armWeights, { fromDist, cuffDist, axisDist, maxInward })
  for (let i = 0; i < pos.length; i++) mesh.positions[i] = pos[i]
}

const SEARCH = 0.25

/**
 * Distance from each garment vertex to the nearest body vertex (a 2.5 cm grid; vertices with no body point
 * within 25 cm report 0.25). Used to cap how far straightening may pull fabric toward the arm.
 * @returns {Float32Array}
 */
export function bodyClearance(garmentPositions, bodyPositions) {
  const cell = 0.025
  const grid = new Map()
  const keyOf = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  for (let u = 0; u < bodyPositions.length / 3; u++) {
    const key = keyOf(bodyPositions[u * 3], bodyPositions[u * 3 + 1], bodyPositions[u * 3 + 2])
    if (!grid.has(key)) grid.set(key, [])
    grid.get(key).push(u)
  }
  const out = new Float32Array(garmentPositions.length / 3)
  for (let v = 0; v < out.length; v++) {
    const x = garmentPositions[v * 3]
    const y = garmentPositions[v * 3 + 1]
    const z = garmentPositions[v * 3 + 2]
    let best = SEARCH
    // Grow the search ring until the nearest point found is closer than the ring's inner edge.
    for (let ring = 0; ring * cell <= SEARCH; ring++) {
      const cx = Math.floor(x / cell)
      const cy = Math.floor(y / cell)
      const cz = Math.floor(z / cell)
      for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) for (let c = -ring; c <= ring; c++) {
        if (Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) !== ring) continue
        for (const u of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
          best = Math.min(best, Math.hypot(x - bodyPositions[u * 3], y - bodyPositions[u * 3 + 1], z - bodyPositions[u * 3 + 2]))
        }
      }
      if (best <= ring * cell) break
    }
    out[v] = best
  }
  return out
}
