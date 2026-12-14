import type { CatalogItem } from './catalogTypes'

export interface ColorReadOptions {
  band?: { from: number; to: number }
  preferColorful?: boolean
  ignoreBackground?: boolean
}

const TWO_PIECE_TYPES = new Set(['kurta_set', 'salwar_kameez', 'baju_kurung', 'kebaya', 'lehenga'])

/**
 * How to read an item's color from its catalog photo: one read per cache key.
 * The photo's background is always left out, so a small garment on a white
 * product photo is not read as white. Two-piece outfits also store "<id>:lower".
 */
export function catalogColorReads(item: Pick<CatalogItem, 'id'> & { details?: { garment_type: string } }): { key: string; options: ColorReadOptions }[] {
  if (item.details && TWO_PIECE_TYPES.has(item.details.garment_type)) {
    // Tunic over a separate lower piece: read each from its own part of the photo.
    return [
      { key: item.id, options: { band: { from: 0.05, to: 0.5 }, preferColorful: true, ignoreBackground: true } },
      { key: `${item.id}:lower`, options: { band: { from: 0.62, to: 0.95 }, ignoreBackground: true } },
    ]
  }
  return [{ key: item.id, options: { ignoreBackground: true } }]
}
