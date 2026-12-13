// Takes the nipples off the mannequins (a plain retail mannequin has none): the breast apex is
// pressed onto a smooth dome fitted to the skin around it. The body faces +z.

/** The middle of the vertices a target moves, one centre for each side of the body (x < 0, x > 0). */
export function targetCentres(deltaArrays, positions) {
  const sides = [[0, 0, 0, 0], [0, 0, 0, 0]]
  for (let i = 0; i < positions.length / 3; i++) {
    const moved = deltaArrays.some(d => d[i * 3] !== 0 || d[i * 3 + 1] !== 0 || d[i * 3 + 2] !== 0)
    if (!moved) continue
    const side = sides[positions[i * 3] < 0 ? 0 : 1]
    for (let a = 0; a < 3; a++) side[a] += positions[i * 3 + a]
    side[3]++
  }
  return sides.filter(s => s[3] > 0).map(s => [s[0] / s[3], s[1] / s[3], s[2] / s[3]])
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** Least-squares z = a + bx + cy + dx² + exy + fy² through the points; returns the coefficients. */
function fitQuadric(points) {
  const n = 6
  const A = Array.from({ length: n }, () => new Float64Array(n + 1))
  for (const [x, y, z] of points) {
    const row = [1, x, y, x * x, x * y, y * y]
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] += row[i] * row[j]
      A[i][n] += row[i] * z
    }
  }
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r
    ;[A[col], A[pivot]] = [A[pivot], A[col]]
    for (let r = 0; r < n; r++) {
      if (r === col || A[col][col] === 0) continue
      const f = A[r][col] / A[col][col]
      for (let c = col; c <= n; c++) A[r][c] -= f * A[col][c]
    }
  }
  return A.map((row, i) => (row[i] === 0 ? 0 : row[n] / row[i]))
}

/**
 * Presses the skin within `inner` of `centre` (distance in the xy plane, front side only) down onto
 * a quadric fitted to the skin between `inner` and `outer`. The full press reaches out to 60% of
 * `inner` and fades to nothing at `inner`; vertices only ever move backwards (-z). With `only`
 * (1 per vertex to include), other vertices are neither fitted nor moved. Mutates `positions`.
 */
export function domePatch(positions, { centre, inner, outer, only }) {
  const [cx, cy, cz] = centre
  const front = i => (!only || only[i] === 1) && positions[i * 3 + 2] > cz - outer
  const ring = []
  const count = positions.length / 3
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3] - cx
    const y = positions[i * 3 + 1] - cy
    const r = Math.hypot(x, y)
    if (r >= inner && r <= outer && front(i)) ring.push([x, y, positions[i * 3 + 2]])
  }
  if (ring.length < 6) return positions
  const [a, b, c, d, e, f] = fitQuadric(ring)
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3] - cx
    const y = positions[i * 3 + 1] - cy
    const r = Math.hypot(x, y)
    if (r >= inner || !front(i)) continue
    const dome = a + b * x + c * y + d * x * x + e * x * y + f * y * y
    const z = positions[i * 3 + 2]
    if (dome >= z) continue
    const w = 1 - smoothstep(0.6 * inner, inner, r)
    positions[i * 3 + 2] = z + (dome - z) * w
  }
  return positions
}

/** The same dome for a morph target: the morphed shape is domed and the delta rewritten. Mutates `delta`. */
export function domeMorph(base, delta, options) {
  const morphed = new Float32Array(base.length)
  for (let i = 0; i < base.length; i++) morphed[i] = base[i] + delta[i]
  const before = morphed.slice()
  domePatch(morphed, options)
  // Only the vertices the dome moved get a new delta, so float rounding does not touch the rest.
  for (let i = 0; i < base.length; i++) if (morphed[i] !== before[i]) delta[i] = morphed[i] - base[i]
  return delta
}
