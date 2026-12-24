import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recommendSize } from '../../src/modules/size/recommendSize.ts'
import { SAMPLE_CHART } from '../../src/modules/size/sampleSizeChart.ts'
import { regionSizes } from '../../src/modules/size/regionSizes.ts'

const body = { chest: 84, waist: 66, hips: 92 }

test('measurements in the middle of one band give that size with high confidence', () => {
  const r = recommendSize(body, SAMPLE_CHART, 'dress')
  assert.equal(r?.size, 'S')
  assert.equal(r?.level, 'high')
  assert.equal(r?.votes.length, 3)
})

test('mixed votes choose the larger size for comfort', () => {
  const r = recommendSize({ ...body, waist: 78, hips: 104 }, SAMPLE_CHART, 'dress')
  assert.equal(r?.size, 'L')
  assert.equal(r?.agreement, 2 / 3)
  assert.match(r?.reason ?? '', /larger size/)
})

test('a top uses only the chest measurement', () => {
  const r = recommendSize({ ...body, chest: 90, waist: 200, hips: 200 }, SAMPLE_CHART, 'top')
  assert.equal(r?.size, 'M')
  assert.equal(r?.votes.length, 1)
})

test('a measurement outside the chart is flagged as a low-confidence guess', () => {
  const r = recommendSize({ ...body, chest: 200 }, SAMPLE_CHART, 'dress')
  assert.equal(r?.level, 'low')
  assert.ok(r?.votes.some(v => v.outOfRange === 'above'))
})

test('letter sizes map to US, UK and EU labels', () => {
  assert.deepEqual(regionSizes('m'), { us: '8–10', uk: '12–14', eu: '40–42' })
  assert.equal(regionSizes('unknown'), null)
})
