import { useEffect, useMemo } from 'react'
import { useTexture } from '@react-three/drei'
import {
  BufferAttribute,
  Color,
  DoubleSide,
  MeshPhysicalMaterial,
  RepeatWrapping,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Texture,
} from 'three'
import type { ClothingItem } from '../../types'
import {
  FABRIC_TEXTURES,
  FOLDS_TILE_METRES,
  GARMENT_UV_METRES,
  SKIRT_CIRCUMFERENCE_METRES,
  SKIRT_UV_METRES,
  fabricLook,
  itemFabricKind,
  weaveRepeat,
  type FabricKind,
} from './fabric'
import { garmentDepthOffset } from './garmentDepth'
import { resolveGarmentMaterial } from './garmentMaterials'
import { boundaryDistance } from './garmentSurface'
import { patchGarmentShader } from './garmentShader'

type Vec3 = [number, number, number]
export interface GarmentJoints {
  elbowL: Vec3
  elbowR: Vec3
  kneeL: Vec3
  kneeR: Vec3
  waistY: number
}

const HEM_REACH = 0.03
// Tuned in the app: at the plan's 0.9 / 0.4 / 0.7 the folds did not show.
const FOLD_STRENGTH: Partial<Record<FabricKind, number>> = { knit: 2.0, silk: 0.9, leather: 0.9 }
const DEFAULT_FOLD_STRENGTH = 1.6

/** Adds a `hemDist` attribute (metres to the nearest open edge) once per shared geometry. */
function ensureHemDistance(geometry: BufferGeometry) {
  if (geometry.getAttribute('hemDist') || !geometry.index) return
  const distance = boundaryDistance(geometry.attributes.position.array, geometry.index.array, HEM_REACH)
  geometry.setAttribute('hemDist', new BufferAttribute(distance, 1))
}

/**
 * The fabric material for one garment: colour and pattern from resolveGarmentMaterial, a weave
 * normal map and sheen chosen by fabric, soft folds near the elbows, knees, waist and hems, and a
 * turned hem along every open edge. Suspends while the fabric textures load.
 */
export function useGarmentMaterial(
  item: ClothingItem,
  meshName: string | null,
  geometry: BufferGeometry | null,
  joints: GarmentJoints | null,
  options: { polygonOffset: boolean; offsetFactor: number }
): MeshPhysicalMaterial {
  const maps = useTexture(FABRIC_TEXTURES) as Record<keyof typeof FABRIC_TEXTURES, Texture>
  const base = useMemo(() => resolveGarmentMaterial(item), [item])
  const kind = itemFabricKind(base.fabric, `${item.name} ${(item.tags ?? []).join(' ')}`, item.category)
  const [ru, rv] = weaveRepeat(kind, meshName ?? '')
  const isSkirt = (meshName ?? '').startsWith('GarmentSkirt')

  if (geometry) ensureHemDistance(geometry)
  const hasHem = !!geometry?.getAttribute('hemDist')
  const { polygonOffset, offsetFactor } = options

  const weave = useMemo(() => {
    const tex = maps[kind].clone()
    tex.wrapS = RepeatWrapping
    tex.wrapT = RepeatWrapping
    tex.anisotropy = 8
    tex.repeat.set(ru, rv)
    tex.needsUpdate = true
    return tex
  }, [maps, kind, ru, rv])

  const folds = useMemo(() => {
    const tex = maps.folds.clone()
    tex.wrapS = RepeatWrapping
    tex.wrapT = RepeatWrapping
    tex.needsUpdate = true
    return tex
  }, [maps])

  const material = useMemo(() => {
    const look = fabricLook(kind)
    const depth = garmentDepthOffset(offsetFactor)
    // Folds tile every FOLDS_TILE_METRES; the shader reaches them from the weave's UVs.
    const foldsPerUv = isSkirt
      ? [SKIRT_CIRCUMFERENCE_METRES / FOLDS_TILE_METRES, SKIRT_UV_METRES / FOLDS_TILE_METRES]
      : [GARMENT_UV_METRES / FOLDS_TILE_METRES, GARMENT_UV_METRES / FOLDS_TILE_METRES]
    // The garment's own colour: base.color is white when a pattern texture carries the colour.
    const sheenColor = new Color(item.color || base.color)
    const hsl = { h: 0, s: 0, l: 0 }
    sheenColor.getHSL(hsl)
    sheenColor.setHSL(hsl.h, hsl.s, Math.min(1, hsl.l * 1.25))

    const m = new MeshPhysicalMaterial({
      color: base.color,
      map: base.patternTexture,
      roughness: look.roughness,
      metalness: base.metalness,
      normalMap: weave,
      normalScale: new Vector2(look.normalScale, look.normalScale),
      sheen: look.sheen,
      sheenRoughness: look.sheenRoughness,
      sheenColor,
      clearcoat: look.clearcoat,
      clearcoatRoughness: 0.4,
      side: DoubleSide,
      polygonOffset,
      polygonOffsetFactor: polygonOffset ? depth.polygonOffsetFactor : 0,
      polygonOffsetUnits: polygonOffset ? depth.polygonOffsetUnits : 0,
    })

    const uniforms = {
      foldsMap: { value: folds },
      foldsPerWeave: { value: new Vector2(foldsPerUv[0] / ru, foldsPerUv[1] / rv) },
      foldStrength: { value: FOLD_STRENGTH[kind] ?? DEFAULT_FOLD_STRENGTH },
      elbowL: { value: new Vector3(...(joints?.elbowL ?? [0, 0, 0])) },
      elbowR: { value: new Vector3(...(joints?.elbowR ?? [0, 0, 0])) },
      kneeL: { value: new Vector3(...(joints?.kneeL ?? [0, 0, 0])) },
      kneeR: { value: new Vector3(...(joints?.kneeR ?? [0, 0, 0])) },
      waistY: { value: joints?.waistY ?? 0 },
      // Full folds within 6 cm of a joint centre, none past 12 cm (a limb's surface is 4-7 cm out).
      jointReach: { value: new Vector2(0.06, 0.12) },
      // Turned hem: 0.9 mm high, its edge softened over 2 mm so it does not alias into dots.
      hemRidge: { value: new Vector2(0.0009, 0.002) },
    }
    m.userData.garmentUniforms = uniforms // for inspection and tuning in dev tools
    m.defines = {
      ...(hasHem ? { GARMENT_HEM: '' } : {}),
      ...(joints ? { GARMENT_JOINTS: '' } : {}),
    }
    m.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms)
      patchGarmentShader(shader)
    }
    m.customProgramCacheKey = () => `garment-${hasHem ? 'hem' : ''}-${joints ? 'joints' : ''}`
    return m
  }, [base, item.color, weave, folds, kind, isSkirt, ru, rv, joints, hasHem, polygonOffset, offsetFactor])

  useEffect(() => () => material.dispose(), [material])
  useEffect(() => () => weave.dispose(), [weave])
  useEffect(() => () => folds.dispose(), [folds])
  return material
}
