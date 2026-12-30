import type { CatalogItem } from './catalogTypes'

export interface ColorReadOptions {
  band?: { from: number; to: number }
  preferColorful?: boolean
  ignoreBackground?: boolean
}

const TWO_PIECE_TYPES = new Set(['kurta_set', 'salwar_kameez', 'baju_kurung', 'kebaya', 'lehenga'])

/** One color to look up: a confirmed color, or how to read it from the photo. */
export type CatalogColorRead = { key: string; color: string } | { key: string; options: ColorReadOptions }

/**
 * Where an item's color comes from: one entry per cache key. A confirmed color in the catalog
 * (scripts/demo_catalog_colors.json) wins; otherwise it is read from the photo.
 * The photo's background is always left out, so a small garment on a white
 * product photo is not read as white. Two-piece outfits also store "<id>:lower".
 */
export function catalogColorReads(
  item: Pick<CatalogItem, 'id'> & { details?: { garment_type: string }; review?: { color?: string | null } }
): CatalogColorRead[] {
  const reads = photoReads(item)
  const color = item.review?.color
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return reads
  return reads.map(read => (read.key === item.id ? { key: read.key, color: color.toLowerCase() } : read))
}

function photoReads(item: { id: string; details?: { garment_type: string } }): { key: string; options: ColorReadOptions }[] {
  if (item.details && TWO_PIECE_TYPES.has(item.details.garment_type)) {
    // Tunic over a separate lower piece: read each from its own part of the photo.
    return [
      { key: item.id, options: { band: { from: 0.05, to: 0.5 }, preferColorful: true, ignoreBackground: true } },
      { key: `${item.id}:lower`, options: { band: { from: 0.62, to: 0.95 }, ignoreBackground: true } },
    ]
  }
  return [{ key: item.id, options: { ignoreBackground: true } }]
}
