import { test } from 'node:test'
import assert from 'node:assert/strict'
import { garmentDepthOffset } from '../../src/modules/avatar/garmentDepth.ts'

// A slope-scaled offset pulls an inner layer seen edge-on (trousers at the hip sides)
// out through the outer layer (the shirt), showing as dark specks.
test('garment depth offset is never slope-scaled', () => {
  for (const layer of [-1, -2, -3]) {
    assert.equal(garmentDepthOffset(layer).polygonOffsetFactor, 0)
  }
})

test('outer layers are biased further forward than inner layers', () => {
  assert.ok(garmentDepthOffset(-2).polygonOffsetUnits < garmentDepthOffset(-1).polygonOffsetUnits)
  assert.ok(garmentDepthOffset(-1).polygonOffsetUnits < 0)
})
