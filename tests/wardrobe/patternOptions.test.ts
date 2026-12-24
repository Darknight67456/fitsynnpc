import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_PATTERNS, CATEGORIES, PATTERNS_BY_CATEGORY, patternsInUse,
} from '../../src/modules/wardrobe/options.ts'

test('the search filter offers every pattern the add-item form can save', () => {
  const canonical = new Set(ALL_PATTERNS.map(p => p.value))
  for (const category of CATEGORIES) {
    for (const p of PATTERNS_BY_CATEGORY[category.value] ?? []) {
      assert.ok(canonical.has(p.value), `${category.value}: ${p.value} is missing from the filter`)
    }
  }
  assert.equal(ALL_PATTERNS.length, canonical.size, 'the shared list has no duplicate options')
})

test('custom patterns saved on old items appear once in the filter', () => {
  const options = patternsInUse([
    { pattern: 'batik' }, { pattern: 'custom print' }, { pattern: 'custom print' }, { pattern: '' },
  ])
  assert.equal(options.filter(p => p.value === 'custom print').length, 1)
  assert.equal(options.find(p => p.value === 'custom print')?.label, 'custom print')
  assert.ok(options.some(p => p.value === 'batik'))
})
