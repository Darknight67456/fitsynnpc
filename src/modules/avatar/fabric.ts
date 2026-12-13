/**
 * Fabric weave for a garment: which tileable texture it uses and how it reflects light.
 * Pure (no React or drei) so node tests can load it.
 */

export type FabricKind = 'jersey' | 'twill' | 'denim' | 'knit' | 'linen' | 'silk' | 'leather'

const KINDS: FabricKind[] = ['jersey', 'twill', 'denim', 'knit', 'linen', 'silk', 'leather']

export const FABRIC_TEXTURES = {
  ...(Object.fromEntries(KINDS.map(k => [k, `/textures/fabric/${k}_normal.webp`])) as Record<FabricKind, string>),
  folds: '/textures/fabric/folds_normal.webp',
}

/** Real-world size of one texture tile, in metres. */
export const FABRIC_TILE_METRES: Record<FabricKind, number> = {
  jersey: 0.03,
  twill: 0.025,
  denim: 0.02,
  knit: 0.06,
  linen: 0.03,
  silk: 0.02,
  leather: 0.08,
}
export const FOLDS_TILE_METRES = 0.25
/** One UV unit on the planar garments (tops, bottoms, dresses, outerwear), in metres. */
export const GARMENT_UV_METRES = 0.62
/** One v unit on the cylindrical skirts, in metres. */
export const SKIRT_UV_METRES = 0.65
/** A skirt's u runs once around it: about this many metres of circumference. */
export const SKIRT_CIRCUMFERENCE_METRES = 0.85

/** The weave a fabric word names (substring, case-insensitive), or null when none matches. */
function namedWeave(text: string): FabricKind | null {
  const f = text.toLowerCase()
  if (f.includes('denim') || f.includes('jean')) return 'denim'
  if (f.includes('wool') || f.includes('knit') || f.includes('cashmere')) return 'knit'
  if (f.includes('silk') || f.includes('satin') || f.includes('chiffon')) return 'silk'
  if (f.includes('linen')) return 'linen'
  if (f.includes('leather') || f.includes('suede')) return 'leather'
  if (f.includes('canvas') || f.includes('twill') || f.includes('chino')) return 'twill'
  return null
}

function defaultWeave(category: string, hasFabric: boolean): FabricKind {
  if (!hasFabric && (category === 'shoes' || category === 'accessory')) return 'leather'
  return category === 'bottom' || category === 'outerwear' || category === 'shoes' ? 'twill' : 'jersey'
}

/** Matches fabric names by substring, case-insensitive, like getFabricSurfaceProps. */
export function fabricKind(fabric: string | null | undefined, category: string): FabricKind {
  return namedWeave(fabric ?? '') ?? defaultWeave(category, !!fabric)
}

/** Like fabricKind, but with no stated fabric the item's name and tags may name one. */
export function itemFabricKind(
  fabric: string | null | undefined,
  description: string,
  category: string
): FabricKind {
  if (fabric) return fabricKind(fabric, category)
  return namedWeave(description) ?? defaultWeave(category, false)
}

// Cloth draped in Blender (scripts/blender/drape_cloth.py): UVs are metres of flat fabric.
const DRAPED_CLOTH = new Set(['GarmentSariPallu', 'GarmentSariPleats', 'GarmentDupatta'])

/** Texture repeats across one UV unit so the weave has its real-world size. */
export function weaveRepeat(kind: FabricKind, meshName: string): [number, number] {
  const tile = FABRIC_TILE_METRES[kind]
  if (meshName.startsWith('GarmentSkirt')) return [SKIRT_CIRCUMFERENCE_METRES / tile, SKIRT_UV_METRES / tile]
  // Cloth draped in Blender (sari pallu and pleats, dupatta) has 1 m of flat fabric per UV unit.
  if (DRAPED_CLOTH.has(meshName)) return [1 / tile, 1 / tile]
  return [GARMENT_UV_METRES / tile, GARMENT_UV_METRES / tile]
}

export interface FabricLook {
  normalScale: number
  roughness: number
  sheen: number
  sheenRoughness: number
  clearcoat: number
}

const LOOKS: Record<FabricKind, FabricLook> = {
  jersey: { roughness: 0.8, sheen: 0.35, sheenRoughness: 0.6, normalScale: 0.5, clearcoat: 0 },
  twill: { roughness: 0.75, sheen: 0.25, sheenRoughness: 0.6, normalScale: 0.6, clearcoat: 0 },
  denim: { roughness: 0.85, sheen: 0.2, sheenRoughness: 0.7, normalScale: 0.8, clearcoat: 0 },
  knit: { roughness: 0.9, sheen: 0.5, sheenRoughness: 0.7, normalScale: 0.9, clearcoat: 0 },
  linen: { roughness: 0.82, sheen: 0.2, sheenRoughness: 0.6, normalScale: 0.6, clearcoat: 0 },
  silk: { roughness: 0.38, sheen: 0.8, sheenRoughness: 0.3, normalScale: 0.15, clearcoat: 0 },
  leather: { roughness: 0.45, sheen: 0, sheenRoughness: 0.5, normalScale: 0.4, clearcoat: 0.3 },
}

export function fabricLook(kind: FabricKind): FabricLook {
  return LOOKS[kind]
}
