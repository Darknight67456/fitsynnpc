import type { SizeChartRow } from '../../types'

export interface RegionSizes {
  us: string
  uk: string
  eu: string
}

/**
 * Women's clothing: each letter size covers two numeric sizes.
 * Pattern: UK = US + 4, EU = US + 32. Approximate; brands differ.
 */
const WOMENS_CLOTHING: Record<string, RegionSizes> = {
  XXS: { us: '00', uk: '2', eu: '30' },
  XS: { us: '0–2', uk: '4–6', eu: '32–34' },
  S: { us: '4–6', uk: '8–10', eu: '36–38' },
  M: { us: '8–10', uk: '12–14', eu: '40–42' },
  L: { us: '12–14', uk: '16–18', eu: '44–46' },
  XL: { us: '16–18', uk: '20–22', eu: '48–50' },
  XXL: { us: '20–22', uk: '24–26', eu: '52–54' },
}

/** US, UK and EU labels for a letter size, or null if the letter is unknown. */
export function regionSizes(letter: string): RegionSizes | null {
  return WOMENS_CLOTHING[letter.trim().toUpperCase()] ?? null
}

/** The real body-measurement range of a chart row, which means the same in every country. */
export function measurementRange(row: SizeChartRow): string {
  return `Chest ${row.chest_min}–${row.chest_max} cm · Waist ${row.waist_min}–${row.waist_max} cm · Hips ${row.hips_min}–${row.hips_max} cm`
}
