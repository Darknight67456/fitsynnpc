import { BufferGeometry, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from 'three'

/** Small repeatable random generator (Park–Miller); `seed` must be a positive integer. */
export function random(seed: number) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return s / 2147483647
  }
}

const LEAF_LENGTH = 0.05
const LEAF_HALF_WIDTH = 0.006
const LEAF_FOLD = 0.0015

/**
 * One olive leaf lying along +z with its tip at +z: 5 cm long, 1.2 cm at its widest,
 * pointed at both ends, the two halves folded slightly down from the midrib.
 */
export function createOliveLeafGeometry(): BufferGeometry {
  const SEGMENTS = 8
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let i = 0; i <= SEGMENTS; i++) {
    const t = i / SEGMENTS
    const z = (t - 0.5) * LEAF_LENGTH
    const halfWidth = LEAF_HALF_WIDTH * Math.sin(Math.PI * t) ** 0.8
    const fold = -LEAF_FOLD * (halfWidth / LEAF_HALF_WIDTH)
    for (const side of [-1, 0, 1]) {
      const x = side * halfWidth
      positions.push(x, side === 0 ? 0 : fold, z)
      uvs.push(0.5 + x / (2 * LEAF_HALF_WIDTH), t)
    }
  }
  for (let i = 0; i < SEGMENTS; i++) {
    const row = i * 3
    const next = row + 3
    // left half, then right half; counter-clockwise seen from +y
    indices.push(row, next, row + 1, row + 1, next, next + 1)
    indices.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Repeatable leaf placements for one crown: every leaf inside the ellipsoid
 * `center ± radii`, denser towards its outside, tips leaning outward and a little down.
 */
export function scatterCrown(
  seed: number,
  count: number,
  center: [number, number, number],
  radii: [number, number, number]
): Matrix4[] {
  const rnd = random(seed)
  const forward = new Vector3(0, 0, 1)
  const out: Matrix4[] = []
  for (let i = 0; i < count; i++) {
    const dir = new Vector3()
    do dir.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1)
    while (dir.lengthSq() > 1 || dir.lengthSq() < 1e-6)
    dir.normalize()
    const reach = 0.3 + 0.7 * Math.sqrt(rnd())
    const position = new Vector3(
      center[0] + dir.x * reach * radii[0],
      center[1] + dir.y * reach * radii[1],
      center[2] + dir.z * reach * radii[2]
    )
    // Mostly random, leaning a little outward and down, so the crown does not look like a starburst
    const tip = new Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1)
      .normalize()
      .addScaledVector(dir, 0.45)
      .add(new Vector3(0, -0.35, 0))
      .normalize()
    const rotation = new Quaternion().setFromUnitVectors(forward, tip)
    rotation.multiply(new Quaternion().setFromAxisAngle(forward, rnd() * Math.PI * 2))
    const s = 0.8 + rnd() * 0.5
    out.push(new Matrix4().compose(position, rotation, new Vector3(s, s, s)))
  }
  return out
}
