/**
 * Per-vertex distance (metres) to the garment's nearest open edge (a hem, cuff, neckline or
 * waistband), capped at `maxDist`. An open edge belongs to exactly one triangle. Vertices at the
 * same position are treated as one, so the splits at UV seams are not mistaken for hems.
 * Brute force: garments have at most a few thousand vertices.
 */
export function boundaryDistance(
  positions: ArrayLike<number>,
  index: ArrayLike<number>,
  maxDist: number
): Float32Array {
  const count = positions.length / 3
  const weld = new Int32Array(count)
  const keys = new Map<string, number>()
  for (let v = 0; v < count; v++) {
    const key = [0, 1, 2].map(k => Math.round(positions[v * 3 + k] / 1e-5)).join(',')
    let id = keys.get(key)
    if (id === undefined) {
      id = keys.size
      keys.set(key, id)
    }
    weld[v] = id
  }

  const edgeUse = new Map<string, number>()
  for (let t = 0; t < index.length; t += 3) {
    for (let j = 0; j < 3; j++) {
      const a = weld[index[t + j]]
      const b = weld[index[t + ((j + 1) % 3)]]
      const key = a < b ? `${a}_${b}` : `${b}_${a}`
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1)
    }
  }
  const onHem = new Set<number>()
  for (const [key, uses] of edgeUse) {
    if (uses !== 1) continue
    const [a, b] = key.split('_').map(Number)
    onHem.add(a)
    onHem.add(b)
  }

  // One position per welded vertex on a hem.
  const hem: number[] = []
  const seen = new Set<number>()
  for (let v = 0; v < count; v++) {
    if (onHem.has(weld[v]) && !seen.has(weld[v])) {
      seen.add(weld[v])
      hem.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])
    }
  }

  const out = new Float32Array(count)
  for (let v = 0; v < count; v++) {
    let best = maxDist * maxDist
    const x = positions[v * 3]
    const y = positions[v * 3 + 1]
    const z = positions[v * 3 + 2]
    for (let h = 0; h < hem.length; h += 3) {
      const d = (hem[h] - x) ** 2 + (hem[h + 1] - y) ** 2 + (hem[h + 2] - z) ** 2
      if (d < best) best = d
    }
    out[v] = Math.sqrt(best)
  }
  return out
}
