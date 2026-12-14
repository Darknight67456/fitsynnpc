import type { ClothingItem } from '../../types'

// A plain T-shirt and shorts the 3D mannequin wears where the outfit leaves the body bare, so the
// studio never shows an undressed mannequin. Display only: never part of the outfit itself.

const BASE_COLOR = '#d8d0c5'

function basePiece(slot: 'top' | 'bottom', name: string, extraTags: string[]): ClothingItem {
  return {
    id: `base-layer:${slot}`,
    user_id: 'base-layer',
    name,
    image_url: null,
    category: slot,
    color: BASE_COLOR,
    pattern: 'solid',
    fabric: 'cotton',
    season: 'all',
    formality: 1,
    tags: ['base-layer', ...extraTags],
    wear_count: 0,
    last_worn_at: null,
  }
}

const BASE_TOP = basePiece('top', 'Base T-shirt', ['short-sleeve'])
const BASE_BOTTOM = basePiece('bottom', 'Base shorts', [])

export function isBaseLayer(item: Pick<ClothingItem, 'id'>): boolean {
  return item.id.startsWith('base-layer:')
}

/**
 * The worn pieces plus the base T-shirt where nothing covers the chest (no top or dress; an open
 * jacket does not count) and the base shorts where nothing covers the hips (no bottom or dress).
 */
export function withBaseLayer(worn: ClothingItem[]): ClothingItem[] {
  const has = (category: ClothingItem['category']) => worn.some(i => i.category === category)
  const out = [...worn]
  if (!has('top') && !has('dress')) out.push(BASE_TOP)
  if (!has('bottom') && !has('dress')) out.push(BASE_BOTTOM)
  return out
}
