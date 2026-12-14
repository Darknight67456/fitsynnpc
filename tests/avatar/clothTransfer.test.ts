import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transferMorphs, readObj } from '../../scripts/garments/transfer.mjs'

// Four body vertices on a 10 cm square at y 1, each with its own chest_size delta.
const BODY = Float32Array.from([0, 1, 0, 0.1, 1, 0, 0, 1.1, 0, 0.1, 1.1, 0])
const MORPHS = {
  chest_size: Float32Array.from([0.01, 0, 0, 0.02, 0, 0, 0.03, 0, 0, 0.04, 0, 0]),
}

test('cloth lying on a body vertex takes that vertex delta', () => {
  const out = transferMorphs(Float32Array.from([0.1, 1, 0.002]), BODY, MORPHS, { k: 4 })
  assert.ok(Math.abs(out.chest_size[0] - 0.02) < 1e-4, String(out.chest_size[0]))
})

test('cloth between body vertices takes the distance-weighted average', () => {
  const out = transferMorphs(Float32Array.from([0.05, 1.05, 0]), BODY, MORPHS, { k: 4 })
  // Equal distance to all four: the plain mean.
  assert.ok(Math.abs(out.chest_size[0] - 0.025) < 1e-6, String(out.chest_size[0]))
  assert.equal(out.chest_size.length, 3)
})

test('only the k nearest body vertices count', () => {
  const out = transferMorphs(Float32Array.from([0, 1, 0.01]), BODY, MORPHS, { k: 1 })
  assert.ok(Math.abs(out.chest_size[0] - 0.01) < 1e-9)
})

test('an OBJ with positions, uvs and triangle or quad faces is read into a mesh', () => {
  const obj = [
    'v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0',
    'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
    'f 1/1 2/2 3/3 4/4',
  ].join('\n')
  const mesh = readObj(obj)
  assert.equal(mesh.positions.length, 12)
  assert.deepEqual(Array.from(mesh.indices), [0, 1, 2, 0, 2, 3])
  assert.deepEqual(Array.from(mesh.uvs.slice(2, 4)), [1, 0])
})
