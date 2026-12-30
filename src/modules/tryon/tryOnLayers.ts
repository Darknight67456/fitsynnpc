import type { Category, ClothingItem } from '../../types'
import type { CatVTONCategory } from './aiTryOnService'

/** What an AI photo can show: the CatVTON body zones, plus shoes (made by FASHN.ai tryon-max). */
export type TryOnCategory = CatVTONCategory | 'shoes'

/** Maps a FitSync wardrobe category to its try-on category, or null when it cannot be tried on. */
export function tryOnCategory(category: Category): TryOnCategory | null {
  switch (category) {
    case 'top':
    case 'outerwear':
      return 'upper_body'
    case 'bottom':
      return 'lower_body'
    case 'dress':
      return 'dresses'
    case 'shoes':
      return 'shoes'
    default:
      return null
  }
}

/**
 * The order AI Try-On dresses the subject, one garment per run: a dress or bottom first,
 * then the top, then outerwear so it ends up on the outside. Shoes go on last, so a later
 * clothing run cannot redraw them.
 */
export function layerOrder(items: ClothingItem[]): ClothingItem[] {
  const pick = (cat: Category) => items.find(i => i.category === cat)
  const dress = pick('dress')
  const base = dress ? [dress] : [pick('bottom'), pick('top')]
  return [...base, pick('outerwear'), pick('shoes')].filter((i): i is ClothingItem => Boolean(i))
}
