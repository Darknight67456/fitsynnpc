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
