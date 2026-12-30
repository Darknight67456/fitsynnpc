import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogColorReads } from '../../src/modules/catalog/catalogColorReads.ts'

test('a single item is read without the photo background', () => {
  // A small garment on a white product photo would otherwise come out white.
  assert.deepEqual(catalogColorReads({ id: 'jacket', details: undefined }), [
    { key: 'jacket', options: { ignoreBackground: true } },
  ])
})

test('a two-piece outfit reads the tunic and the lower piece from their own bands', () => {
  assert.deepEqual(catalogColorReads({ id: 'set', details: { garment_type: 'baju_kurung' } }), [
    { key: 'set', options: { band: { from: 0.05, to: 0.5 }, preferColorful: true, ignoreBackground: true } },
    { key: 'set:lower', options: { band: { from: 0.62, to: 0.95 }, ignoreBackground: true } },
  ])
})

test('a confirmed color is used instead of reading the photo', () => {
  // The model's black trousers fill more of this photo than the white polo does.
  assert.deepEqual(catalogColorReads({ id: 'polo', review: { color: '#F8F3F6' } }), [{ key: 'polo', color: '#f8f3f6' }])
})

test('an unusable confirmed color falls back to reading the photo', () => {
  for (const color of [null, undefined, '', 'white', '#fff']) {
    assert.deepEqual(catalogColorReads({ id: 'polo', review: { color } }), [
      { key: 'polo', options: { ignoreBackground: true } },
    ])
  }
})

test('a confirmed color on a two-piece outfit covers the tunic; the lower piece is still read', () => {
  const reads = catalogColorReads({ id: 'set', details: { garment_type: 'kebaya' }, review: { color: '#4c1b1c' } })
  assert.deepEqual(reads, [
    { key: 'set', color: '#4c1b1c' },
    { key: 'set:lower', options: { band: { from: 0.62, to: 0.95 }, ignoreBackground: true } },
  ])
})
