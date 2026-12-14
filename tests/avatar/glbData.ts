import { readFileSync } from 'node:fs'

export interface GlbMesh {
  name: string
  positions: Float32Array
  indices: Uint32Array
  morphs: Record<string, Float32Array>
  extras: Record<string, unknown>
}

interface Accessor {
  bufferView: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
}

interface Gltf {
  accessors: Accessor[]
  bufferViews: { byteOffset?: number; byteStride?: number }[]
  meshes?: { name: string; extras?: Record<string, unknown>; primitives: { attributes: { POSITION: number }; indices?: number; targets?: { POSITION: number }[] }[] }[]
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }
const BYTES: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }

/** Reads each mesh's first primitive from a GLB: positions, indices, morph deltas (keyed by extras.targetNames) and extras. */
export function readGlbMeshes(path: string): GlbMesh[] {
  const file = readFileSync(path)
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let json: Gltf | null = null
  let bin: Buffer | null = null
  let offset = 12
  while (offset + 8 <= file.byteLength) {
    const length = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    const body = file.subarray(offset + 8, offset + 8 + length)
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8')) as Gltf
    else if (type === 0x004e4942 && !bin) bin = body
    offset += 8 + length
  }
  if (!json || !bin) throw new Error(`${path} is not a GLB with JSON and BIN chunks`)
  const data = bin
  const gltf = json

  function read(accessorIndex: number): Float32Array | Uint32Array {
    const acc = gltf.accessors[accessorIndex]
    const bv = gltf.bufferViews[acc.bufferView]
    const comps = COMPONENTS[acc.type]
    const size = BYTES[acc.componentType]
    const tight = comps * size
    const stride = bv.byteStride && bv.byteStride !== tight ? bv.byteStride : tight
    const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
    const out = acc.componentType === 5126 ? new Float32Array(acc.count * comps) : new Uint32Array(acc.count * comps)
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let i = 0; i < acc.count; i++) {
      for (let k = 0; k < comps; k++) {
        const at = start + i * stride + k * size
        out[i * comps + k] =
          acc.componentType === 5126 ? dv.getFloat32(at, true)
          : acc.componentType === 5125 ? dv.getUint32(at, true)
          : acc.componentType === 5123 ? dv.getUint16(at, true)
          : dv.getUint8(at)
      }
    }
    return out
  }

  return (gltf.meshes ?? []).map((mesh): GlbMesh => {
    const prim = mesh.primitives[0]
    const extras = mesh.extras ?? {}
    const names = Array.isArray(extras.targetNames) ? (extras.targetNames as string[]) : []
    const morphs: Record<string, Float32Array> = {}
    ;(prim.targets ?? []).forEach((target, i) => {
      morphs[names[i] ?? `target_${i}`] = read(target.POSITION) as Float32Array
    })
    return {
      name: mesh.name,
      positions: read(prim.attributes.POSITION) as Float32Array,
      indices: prim.indices === undefined ? new Uint32Array(0) : (read(prim.indices) as Uint32Array),
      morphs,
      extras,
    }
  })
}
