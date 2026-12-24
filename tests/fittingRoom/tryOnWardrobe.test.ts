import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tryOnWardrobeItems } from '../../src/modules/fittingRoom/tryOnWardrobe.ts'
import type { Category, ClothingItem } from '../../src/types'

const item = (id: string, category: Category) => ({ id, category }) as ClothingItem

test('keeps tops, bottoms and one-pieces in their original order', () => {
  const items = [item('skirt', 'bottom'), item('knit', 'top'), item('kurung', 'dress'), item('tee', 'top')]
  assert.deepEqual(
    tryOnWardrobeItems(items).map(i => i.id),
    ['skirt', 'knit', 'kurung', 'tee']
  )
})

test('leaves out shoes, accessories and outerwear', () => {
  const items = [item('heels', 'shoes'), item('bag', 'accessory'), item('blazer', 'outerwear'), item('knit', 'top')]
  assert.deepEqual(
    tryOnWardrobeItems(items).map(i => i.id),
    ['knit']
  )
})

test('is empty when the wardrobe only has clothes that are left out', () => {
  assert.deepEqual(tryOnWardrobeItems([item('heels', 'shoes'), item('bag', 'accessory')]), [])
})
