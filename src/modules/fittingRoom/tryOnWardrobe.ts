import type { Category, ClothingItem } from '../../types'

/** What My Wardrobe offers in Change outfit: the main clothes only ('dress' is any one-piece). */
const TRY_ON_WARDROBE_CATEGORIES: Category[] = ['top', 'bottom', 'dress']

export function tryOnWardrobeItems(items: ClothingItem[]): ClothingItem[] {
  return items.filter(i => TRY_ON_WARDROBE_CATEGORIES.includes(i.category))
}
