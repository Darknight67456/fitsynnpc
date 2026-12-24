import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { splitDuplicates } from '../../src/modules/catalog/duplicates.ts'
import type { CatalogFile } from '../../src/modules/catalog/catalogTypes'

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const catalog = read('public/demo-catalog/catalog.json') as CatalogFile
const { shown, repeats } = splitDuplicates(catalog.items)
const nameOf = (i: CatalogFile['items'][number]) => i.review.name?.trim() || i.display_name?.trim() || ''

test('a repeated photo is hidden and points to the item it repeats', () => {
  const items = [{ id: 'a' }, { id: 'b', duplicate_of: 'a' }, { id: 'c', duplicate_of: null }]
  const split = splitDuplicates(items)
  assert.deepEqual(split.shown.map(i => i.id), ['a', 'c'])
  assert.deepEqual([...split.repeats], [['b', 'a']])
})

test('every garment shown in the catalog has its own name', () => {
  assert.deepEqual(shown.filter(i => !nameOf(i)).map(i => i.id), [])
})

test('no two garments shown share a name', () => {
  const names = shown.map(i => nameOf(i).toLowerCase())
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [])
})

test('repeated photos point to a garment that is shown, and Gaya skips them', () => {
  const ids = new Set(shown.map(i => i.id))
  assert.equal(repeats.size, 6)
  for (const [id, original] of repeats) {
    assert.ok(ids.has(original), `${id} repeats ${original}, which is not shown`)
    // The AI service leaves out rejected items.
    assert.equal(catalog.items.find(i => i.id === id)?.review.status, 'rejected')
  }
})

test('the files the catalog is built from carry the same names', () => {
  const selection = read('scripts/demo_catalog_selection.json').items as Record<string, { name?: string; duplicate_of?: string }>
  const reviewed = new Map<string, string>(
    read('catalog-review/fitsync-catalog.en.json').items.map((i: { id: string; display_name: string }) => [i.id, i.display_name])
  )
  for (const item of catalog.items) {
    const source = selection[item.id]
    if (source) assert.deepEqual([source.name, source.duplicate_of], [item.review.name ?? undefined, item.duplicate_of ?? undefined])
    else assert.equal(reviewed.get(item.id), item.display_name)
  }
})
