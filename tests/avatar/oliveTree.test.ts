import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { createOliveLeafGeometry, scatterCrown } from '../../src/modules/avatar/oliveTree.ts'

test('a leaf is 5 cm long and 1.2 cm wide', () => {
  const leaf = createOliveLeafGeometry()
  leaf.computeBoundingBox()
  const size = leaf.boundingBox!.getSize(new Vector3())
  assert.ok(Math.abs(size.z - 0.05) <= 0.002, `length ${size.z}`)
  assert.ok(Math.abs(size.x - 0.012) <= 0.001, `width ${size.x}`)
  assert.ok(size.y <= 0.003, `thickness ${size.y}`)
})

test('a leaf has normals and uvs', () => {
  const leaf = createOliveLeafGeometry()
  const count = leaf.attributes.position.count
  assert.equal(leaf.attributes.normal?.count, count)
  assert.equal(leaf.attributes.uv?.count, count)
})

test('crown placement is repeatable', () => {
  const a = scatterCrown(7, 50, [0, 2, 0], [0.3, 0.25, 0.2]).map(m => m.elements.join())
  const b = scatterCrown(7, 50, [0, 2, 0], [0.3, 0.25, 0.2]).map(m => m.elements.join())
  const c = scatterCrown(8, 50, [0, 2, 0], [0.3, 0.25, 0.2]).map(m => m.elements.join())
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, c)
})

test('every leaf stays inside its crown', () => {
  const center = [0.1, 2, -0.2] as [number, number, number]
  const radii = [0.32, 0.26, 0.22] as [number, number, number]
  const p = new Vector3()
  for (const m of scatterCrown(3, 500, center, radii)) {
    p.setFromMatrixPosition(m)
    const r = ((p.x - center[0]) / radii[0]) ** 2 + ((p.y - center[1]) / radii[1]) ** 2 + ((p.z - center[2]) / radii[2]) ** 2
    assert.ok(r <= 1 + 1e-9, `leaf at ${p.toArray()} is outside (${r})`)
  }
})
