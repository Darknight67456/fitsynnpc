import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBaseLayer, withBaseLayer } from '../../src/modules/avatar/baseLayer.ts'
import { garmentShapeFor } from '../../src/modules/avatar/garmentShape.ts'
import type { Category, ClothingItem } from '../../src/types.ts'

function piece(id: string, category: Category, name = id, tags: string[] = []): ClothingItem {
  return {
    id, user_id: 'u', name, image_url: null, category, color: '#123456', pattern: 'solid', fabric: null,
    season: 'all', formality: 3, tags, wear_count: 0, last_worn_at: null,
  }
}

const baseIds = (items: ClothingItem[]) => items.filter(isBaseLayer).map(i => i.id).sort()

test('a bare mannequin gets the base T-shirt and shorts', () => {
  assert.deepEqual(baseIds(withBaseLayer([])), ['base-layer:bottom', 'base-layer:top'])
})

test('a top alone gets only the base shorts, a bottom alone only the base T-shirt', () => {
  assert.deepEqual(baseIds(withBaseLayer([piece('t', 'top')])), ['base-layer:bottom'])
  assert.deepEqual(baseIds(withBaseLayer([piece('b', 'bottom')])), ['base-layer:top'])
})

test('a dress, baju kurung included, covers both', () => {
  assert.deepEqual(baseIds(withBaseLayer([piece('d', 'dress')])), [])
  assert.deepEqual(baseIds(withBaseLayer([piece('k', 'dress', 'Pink Floral Baju Kurung', ['type:baju_kurung'])])), [])
})

test('a jacket alone keeps the base T-shirt and shorts under it', () => {
  const jacket = piece('j', 'outerwear', 'Denim jacket')
  const out = withBaseLayer([jacket])
  assert.deepEqual(baseIds(out), ['base-layer:bottom', 'base-layer:top'])
  assert.ok(out.includes(jacket))
})

test('shoes or accessories alone still get both base pieces', () => {
  assert.deepEqual(baseIds(withBaseLayer([piece('s', 'shoes'), piece('a', 'accessory')])), ['base-layer:bottom', 'base-layer:top'])
})

test('the base pieces use the plain crew-neck T-shirt (no shirt collar) and the shorts shapes', () => {
  const out = withBaseLayer([])
  const top = out.find(i => i.id === 'base-layer:top')!
  const bottom = out.find(i => i.id === 'base-layer:bottom')!
  assert.equal(garmentShapeFor(top), 'GarmentTopTshirt')
  assert.equal(garmentShapeFor(bottom), 'GarmentShorts')
})

test('worn pieces are kept as they are', () => {
  const worn = [piece('t', 'top'), piece('b', 'bottom')]
  assert.deepEqual(withBaseLayer(worn), worn)
})
