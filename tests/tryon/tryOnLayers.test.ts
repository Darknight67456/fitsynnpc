import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layerOrder, tryOnCategory } from '../../src/modules/tryon/tryOnLayers.ts'
import type { Category, ClothingItem } from '../../src/types.ts'

const item = (category: Category): ClothingItem => ({ id: category, category }) as ClothingItem
const order = (...categories: Category[]) => layerOrder(categories.map(item)).map(i => i.category)

test('shoes can go into an AI photo', () => {
  assert.equal(tryOnCategory('shoes'), 'shoes')
})

test('clothes keep their body zone', () => {
  assert.equal(tryOnCategory('top'), 'upper_body')
  assert.equal(tryOnCategory('outerwear'), 'upper_body')
  assert.equal(tryOnCategory('bottom'), 'lower_body')
  assert.equal(tryOnCategory('dress'), 'dresses')
})

test('accessories still cannot go into an AI photo', () => {
  assert.equal(tryOnCategory('accessory'), null)
})

test('shoes are put on last, after the clothes', () => {
  assert.deepEqual(order('shoes', 'outerwear', 'top', 'bottom'), ['bottom', 'top', 'outerwear', 'shoes'])
  assert.deepEqual(order('shoes', 'dress'), ['dress', 'shoes'])
})

test('shoes alone are one run', () => {
  assert.deepEqual(order('shoes'), ['shoes'])
})
