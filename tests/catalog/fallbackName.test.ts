import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fallbackGarmentName } from '../../src/modules/catalog/catalogLabels.ts'

test('the reviewer note wins and is capitalised', () => {
  assert.equal(fallbackGarmentName('top', 'long_sleeve', 'knit sweater'), 'Knit sweater')
})

test('a blank note falls back to sleeve and category', () => {
  assert.equal(fallbackGarmentName('top', 'long_sleeve', '  '), 'Long-sleeve top')
})

test('bottoms ignore sleeve length', () => {
  assert.equal(fallbackGarmentName('bottom', 'short_sleeve', null), 'Bottom')
})

test('no category says so plainly', () => {
  assert.equal(fallbackGarmentName(null, null, null), 'Unsorted item')
})
