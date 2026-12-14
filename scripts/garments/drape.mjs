/*
 * Drape: tops and outerwear hang from the chest (front) and the shoulder blades (back) instead of
 * following every hollow of the body below them. Works on un-posed garment shells around the
 * vertical axis through (0, cz).
 */

const ANGLE_BINS = 72
const Y_BIN = 0.01
const ARM = 0.35
const SIDE_BLEND_DEG = 20
const SMOOTH_BINS = 2

/**
 * Heights the fabric hangs from: chestY is the y of the most forward torso point (z > 0), bladeY of the
 * most backward one (z < 0), both between 1.10 and 1.38 within |x| < 0.15, arm vertices excluded.
 * @returns {{ chestY: number, bladeY: number }}
 */
export function chestLine(bodyPositions, bodyArmWeights) {
  let front = -Infinity
  let back = Infinity
  let chestY = NaN
  let bladeY = NaN
  for (let v = 0; v < bodyPositions.length / 3; v++) {
    if ((bodyArmWeights[v] ?? 0) > ARM) continue
    const x = bodyPositions[v * 3]
    const y = bodyPositions[v * 3 + 1]
    const z = bodyPositions[v * 3 + 2]
    if (y < 1.1 || y > 1.38 || Math.abs(x) > 0.15) continue
    if (z > 0 && z > front) {
      front = z
      chestY = y
    }
    if (z < 0 && z < back) {
      back = z
      bladeY = y
    }
  }
  if (Number.isNaN(chestY) || Number.isNaN(bladeY)) throw new Error('chestLine: no torso vertices between y 1.10 and 1.38')
  return { chestY, bladeY }
}

const smoothstep = (a, b, t) => {
  const s = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return s * s * (3 - 2 * s)
}

/**
 * Lets the fabric fall from the chest/blade line: below the line a torso vertex (arm weight ≤ 0.35, y ≥ hemY)
 * is pushed out to at least max over y' in [y, line] of r(θ, y') − taper·(y' − y), where r(θ, y') are the
 * radii of the shell's own torso vertices in the same 5° angle bin or the bin on either side. The line is chestY on the front half and
 * bladeY on the back, blended over ±20° at the sides. The added offset is then softened over ±2 angle bins
 * (never lowered), so side seams don't crease. Vertices only move outward, along their horizontal radius, and by
 * at most maxOutward (one number, or one per vertex: e.g. how far the vertex may go before it nears the arm).
 * @returns {Float32Array} new positions
 */
export function drapeShell(positions, armWeights, { chestY, bladeY, hemY, taper, cz = 0.025, maxOutward = Infinity }) {
  const n = positions.length / 3
  const out = Float32Array.from(positions)
  const bin = new Int32Array(n).fill(-1)
  const radius = new Float64Array(n)
  const columns = Array.from({ length: ANGLE_BINS }, () => [])
  const lineOf = theta => {
    const s = smoothstep(90 - SIDE_BLEND_DEG, 90 + SIDE_BLEND_DEG, (Math.abs(theta) * 180) / Math.PI)
    return chestY * (1 - s) + bladeY * s
  }
  const line = new Float64Array(n)
  for (let v = 0; v < n; v++) {
    if ((armWeights[v] ?? 0) > ARM) continue
    const x = positions[v * 3]
    const y = positions[v * 3 + 1]
    const dz = positions[v * 3 + 2] - cz
    const r = Math.hypot(x, dz)
    if (r < 1e-6) continue
    const theta = Math.atan2(x, dz)
    const l = lineOf(theta)
    if (y < hemY || y > l + 1e-6) continue
    const b = Math.floor(((theta + Math.PI) / (2 * Math.PI)) * ANGLE_BINS) % ANGLE_BINS
    bin[v] = b
    radius[v] = r
    line[v] = l
    columns[b].push(v)
  }

  // A vertex hangs from its own angle bin and the one on each side (vertices on a bin edge can round either way).
  const offset = new Float64Array(n)
  for (let b = 0; b < ANGLE_BINS; b++) {
    const near = [-1, 0, 1].flatMap(d => columns[(b + d + ANGLE_BINS) % ANGLE_BINS])
    for (const v of columns[b]) {
      const y = positions[v * 3 + 1]
      let hang = radius[v]
      for (const u of near) {
        const yu = positions[u * 3 + 1]
        if (yu < y || yu > line[v] + 1e-6) continue
        hang = Math.max(hang, radius[u] - taper * (yu - y))
      }
      offset[v] = hang - radius[v]
    }
  }

  // Soften: each cell (angle bin × 1 cm of height) takes the mean of the largest offsets of the cells
  // within ±2 bins at the same height; a vertex keeps the larger of its own offset and that mean.
  const cellMax = new Map()
  const cellKey = (b, row) => row * ANGLE_BINS + b
  for (let v = 0; v < n; v++) {
    if (bin[v] < 0) continue
    const key = cellKey(bin[v], Math.round(positions[v * 3 + 1] / Y_BIN))
    cellMax.set(key, Math.max(cellMax.get(key) ?? 0, offset[v]))
  }
  for (let v = 0; v < n; v++) {
    if (bin[v] < 0) continue
    const row = Math.round(positions[v * 3 + 1] / Y_BIN)
    let sum = 0
    let count = 0
    for (let d = -SMOOTH_BINS; d <= SMOOTH_BINS; d++) {
      const m = cellMax.get(cellKey((bin[v] + d + ANGLE_BINS) % ANGLE_BINS, row))
      if (m === undefined) continue
      sum += m
      count++
    }
    const cap = typeof maxOutward === 'number' ? maxOutward : maxOutward[v]
    const off = Math.min(cap, Math.max(offset[v], count ? sum / count : 0))
    if (off <= 0) continue
    const k = (radius[v] + off) / radius[v]
    out[v * 3] = positions[v * 3] * k
    out[v * 3 + 2] = cz + (positions[v * 3 + 2] - cz) * k
  }
  return out
}

/**
 * drapeShell on the base shape. Morph deltas are left as they are: the app adds the morphs together, and a
 * per-morph drape correction would be counted once per morph (at +1.45 on every morph it pulled coats inside
 * the shirt beneath). The garment's deltas already follow the body under it.
 * @param {object} mesh garment mesh (un-posed); positions are written in place
 * @param {{ chestY: number, bladeY: number, hemY: number, taper: number, cz?: number,
 *   maxOutward?: number | ArrayLike<number> }} opts
 */
export function drapeMesh(mesh, opts) {
  const draped = drapeShell(Float32Array.from(mesh.positions), mesh.armWeights, opts)
  for (let i = 0; i < draped.length; i++) mesh.positions[i] = draped[i]
}
