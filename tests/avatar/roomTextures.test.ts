import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ROOM_TEXTURES, wallRepeat, wallShade } from '../../src/modules/avatar/roomTextures.ts'

const files = Object.values(ROOM_TEXTURES).map(path => `public${path}`)

test('every room texture exists', () => {
  for (const file of files) assert.ok(fs.existsSync(file), `${file} is missing`)
})

test('room textures stay small', () => {
  let total = 0
  for (const file of files) {
    const size = fs.statSync(file).size
    assert.ok(size <= 300_000, `${file} is ${size} bytes`)
    total += size
  }
  assert.ok(total <= 1_500_000, `room textures total ${total} bytes`)
})

test('wall texture repeats a whole number of times', () => {
  assert.ok(Number.isInteger(wallRepeat(3.4, 1.2)))
  assert.equal(wallRepeat(3.4, 1.2), 18)
  assert.equal(wallRepeat(0.1, 5), 1)
})

test('wall is darker at its base', () => {
  assert.ok(wallShade(90, 0) <= 0.8)
  assert.equal(wallShade(90, 0.5), 1)
})

test('wall is darker straight behind the mannequin', () => {
  assert.equal(wallShade(0, 1.5), 0.86)
  assert.equal(wallShade(90, 1.5), 1)
  assert.equal(wallShade(180, 1.5), 1)
})

test('wall top is a little darker', () => {
  assert.equal(wallShade(90, 3.2), 0.92)
})
