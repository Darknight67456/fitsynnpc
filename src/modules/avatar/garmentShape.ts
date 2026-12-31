import type { ClothingItem } from '../../types'

export type GarmentShapeItem = Pick<
  ClothingItem,
  'name' | 'category' | 'tags' | 'subtype' | 'season' | 'fabric' | 'formality'
>

/** Mesh to use when the loaded GLB predates a shape variant. */
export const GARMENT_SHAPE_FALLBACK: Record<string, string> = {
  GarmentTopLongCollar: 'GarmentTopLong',
  GarmentTopTshirtCollar: 'GarmentTopTshirt',
  GarmentOuterCardigan: 'GarmentOuterJacket',
  // Plan 007 dress shapes
  GarmentQipao: 'GarmentDressMaxi',
  GarmentQipaoMini: 'GarmentDressMidi',
  GarmentDressMini: 'GarmentDressMidi',
  GarmentDressHalter: 'GarmentDressMaxi',
  GarmentDressHalterMidi: 'GarmentDressMidi',
  GarmentDressOneShoulder: 'GarmentDressMaxi',
  GarmentLehengaSkirt: 'GarmentDressMaxi',
}

/** The shape if the GLB has it, else its older fallback shape, else the shape itself. */
export function availableShape(shape: string, meshNames: ReadonlySet<string>): string {
  if (meshNames.has(shape)) return shape
  return GARMENT_SHAPE_FALLBACK[shape] ?? shape
}

/** Sleeve length given explicitly in tags (set for demo catalog garments), or null to guess from the name. */
export function explicitSleeve(item: Pick<ClothingItem, 'tags'>): 'long' | 'short' | null {
  const tags = item.tags ?? []
  if (tags.includes('long-sleeve')) return 'long'
  if (tags.includes('short-sleeve') || tags.includes('sleeveless')) return 'short'
  return null
}

// Upper and lower mesh for each traditional outfit stored as one catalog "dress". A floor-length
// dress mesh stands in for a long skirt or sarong; the upper piece is drawn on top of it. Extra
// pieces (a sari's front pleats and pallu) are drawn over both.
const TWO_PIECE: Record<string, { upper: string; lower: string; extra?: string[] }> = {
  'type:kurta_set': { upper: 'GarmentTopKurung', lower: 'GarmentTrousers' },
  'type:salwar_kameez': { upper: 'GarmentTopKurung', lower: 'GarmentTrousers' },
  'type:baju_kurung': { upper: 'GarmentTopKurung', lower: 'GarmentDressMaxi' },
  'type:kebaya': { upper: 'GarmentTopKurung', lower: 'GarmentDressMaxi' },
  'type:lehenga': { upper: 'GarmentTopBlouse', lower: 'GarmentLehengaSkirt' },
  // A waist-length blouse, so the midriff stays covered under the pallu.
  'type:sari': { upper: 'GarmentTopBlouse', lower: 'GarmentDressMaxi', extra: ['GarmentSariPleats', 'GarmentSariPallu'] },
}

const WITH_DUPATTA = new Set(['type:lehenga', 'type:salwar_kameez', 'type:kurta_set'])

/** The dupatta's colour: the outfit colour mixed 40% toward white, so the scarf stands out from the clothes. */
export function dupattaColor(color: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color)
  if (!m) return color
  const n = parseInt(m[1], 16)
  return '#' + [16, 8, 0]
    .map(shift => Math.round(((n >> shift) & 255) * 0.6 + 255 * 0.4).toString(16).padStart(2, '0'))
    .join('')
}

export interface TwoPieceShape {
  upper: string
  lower: string
  extra: string[]
  lowerColor: string | null
}

/** The meshes of a traditional outfit stored as one "dress", or null for any other item. */
export function twoPieceShape(item: Pick<ClothingItem, 'category' | 'tags' | 'name'>): TwoPieceShape | null {
  // Only full outfits; a kebaya sold on its own is a "top" and keeps the normal top shape.
  if (item.category !== 'dress') return null
  const tags = item.tags ?? []
  const tag = tags.find(t => t in TWO_PIECE)
  if (!tag) return null
  const lowerColor = tags.find(t => t.startsWith('lower-color:'))?.slice('lower-color:'.length) ?? null
  const { upper, lower, extra = [] } = TWO_PIECE[tag]
  // A dupatta is drawn only when the outfit's name says it has one.
  const dupatta = WITH_DUPATTA.has(tag) && /\bdupatta\b/i.test(item.name ?? '') ? ['GarmentDupatta'] : []
  return { upper, lower, extra: [...extra, ...dupatta], lowerColor }
}

/** True for shirts, polos, button-ups, flannels and oxfords; false for tees, sweats, henleys and sweaters. */
export function hasShirtCollar(name: string): boolean {
  const lower = name.toLowerCase()
  // A sweatshirt "with shirt layer" is still a sweatshirt.
  if (lower.includes('sweatshirt')) return false
  const stripped = lower.replace(/t-shirt|tshirt/g, '')
  if (stripped.includes('henley') || stripped.includes('sweater')) return false
  if (/\btee\b/.test(stripped)) return false
  return /\b(shirt|polo|button[- ]?(up|down)|flannel|oxford)\b/.test(stripped)
}

/**
 * The embedded GLB sub-mesh name for a wardrobe item, or null for external
 * prop accessories (watch, hat, bag).
 */
export function garmentShapeFor(item: GarmentShapeItem): string | null {
  const nameLower = item.name.toLowerCase()
  const tagsLower = (item.tags ?? []).map(t => t.toLowerCase())
  const subtypeLower = (item.subtype ?? '').toLowerCase()

  if (item.category === 'top') {
    const isKurungOrTunic =
      nameLower.includes('kurung') ||
      nameLower.includes('tunic') ||
      tagsLower.includes('traditional')
    if (isKurungOrTunic) return 'GarmentTopKurung'

    const collar = hasShirtCollar(item.name)
    const sleeve = explicitSleeve(item)
    if (sleeve === 'long') return collar ? 'GarmentTopLongCollar' : 'GarmentTopLong'
    if (sleeve === 'short') return collar ? 'GarmentTopTshirtCollar' : 'GarmentTopTshirt'

    const isLongSleeveTop =
      nameLower.includes('oxford') ||
      nameLower.includes('sweater') ||
      nameLower.includes('hoodie') ||
      nameLower.includes('cardigan') ||
      nameLower.includes('long sleeve') ||
      (nameLower.includes('shirt') && !nameLower.includes('t-shirt')) ||
      (item.season ?? '').split(',').includes('cool')
    if (isLongSleeveTop) return collar ? 'GarmentTopLongCollar' : 'GarmentTopLong'

    const isThreeQuarterBlouse =
      nameLower.includes('blouse') || item.fabric === 'silk'
    if (isThreeQuarterBlouse) return 'GarmentTopBlouse'

    return collar ? 'GarmentTopTshirtCollar' : 'GarmentTopTshirt'
  }

  if (item.category === 'bottom') {
    if (nameLower.includes('skirt')) {
      return nameLower.includes('midi') || item.formality >= 3
        ? 'GarmentSkirtMidi'
        : 'GarmentSkirtMini'
    }
    if (nameLower.includes('short') || tagsLower.includes('sportswear')) {
      return 'GarmentShorts'
    }
    return 'GarmentTrousers'
  }

  if (item.category === 'dress') {
    if (tagsLower.includes('type:qipao') || /\b(qipao|cheongsam)\b/.test(nameLower)) {
      return /\bmini\b/.test(nameLower) ? 'GarmentQipaoMini' : 'GarmentQipao'
    }
    const isMaxiDress =
      nameLower.includes('evening') ||
      nameLower.includes('maxi') ||
      nameLower.includes('gown') ||
      item.formality >= 5
    if (nameLower.includes('halter')) return isMaxiDress ? 'GarmentDressHalter' : 'GarmentDressHalterMidi'
    if (/\bone[- ]shoulder\b/.test(nameLower)) return 'GarmentDressOneShoulder'
    if (tagsLower.includes('type:mini_dress') || /\bmini\b/.test(nameLower)) return 'GarmentDressMini'
    return isMaxiDress ? 'GarmentDressMaxi' : 'GarmentDressMidi'
  }

  if (item.category === 'outerwear') {
    if (nameLower.includes('trench') || nameLower.includes('coat')) {
      return 'GarmentOuterCoat'
    }
    if (nameLower.includes('blazer')) {
      return 'GarmentOuterBlazer'
    }
    if (
      nameLower.includes('cardigan') ||
      nameLower.includes('knit') ||
      nameLower.includes('sweater')
    ) {
      return 'GarmentOuterCardigan'
    }
    return 'GarmentOuterJacket'
  }

  if (item.category === 'shoes') {
    const tagsJoined = (item.tags || []).join(' ').toLowerCase()
    if (
      nameLower.includes('heel') ||
      nameLower.includes('pump') ||
      nameLower.includes('stiletto') ||
      nameLower.includes('wedge') ||
      subtypeLower.includes('heel') ||
      subtypeLower.includes('pump') ||
      tagsJoined.includes('heel')
    ) {
      return 'GarmentShoesHeels'
    }
    if (
      nameLower.includes('sneaker') ||
      nameLower.includes('trainer') ||
      nameLower.includes('running') ||
      nameLower.includes('sport') ||
      nameLower.includes('canvas') ||
      nameLower.includes('athletic') ||
      subtypeLower.includes('sneaker') ||
      subtypeLower.includes('trainer') ||
      tagsJoined.includes('sneaker') ||
      tagsJoined.includes('sport')
    ) {
      return 'GarmentShoesSneakers'
    }
    return 'GarmentShoesLoafers'
  }

  if (item.category === 'accessory') {
    if (subtypeLower === 'belt' || nameLower.includes('belt')) {
      return 'GarmentBelt'
    }
    const isPropAccessory =
      subtypeLower === 'watch' ||
      subtypeLower === 'jewellery' ||
      nameLower.includes('watch') ||
      nameLower.includes('bracelet') ||
      subtypeLower === 'hat' ||
      nameLower.includes('hat') ||
      nameLower.includes('cap') ||
      nameLower.includes('beret') ||
      subtypeLower === 'bag' ||
      nameLower.includes('bag') ||
      nameLower.includes('tote') ||
      nameLower.includes('clutch') ||
      nameLower.includes('purse')
    if (isPropAccessory) return null
    return 'GarmentShawl'
  }

  return null
}
