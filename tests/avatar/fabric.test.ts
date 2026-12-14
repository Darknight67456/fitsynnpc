import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import {
  FABRIC_TEXTURES,
  FABRIC_TILE_METRES,
  fabricKind,
  fabricLook,
  itemFabricKind,
  weaveRepeat,
} from '../../src/modules/avatar/fabric.ts'

test('fabric names map to weaves', () => {
  assert.equal(fabricKind('denim', 'bottom'), 'denim')
  assert.equal(fabricKind('Wool', 'outerwear'), 'knit')
  assert.equal(fabricKind('knit', 'top'), 'knit')
  assert.equal(fabricKind('satin', 'dress'), 'silk')
  assert.equal(fabricKind('chiffon', 'top'), 'silk')
  assert.equal(fabricKind('linen', 'top'), 'linen')
  assert.equal(fabricKind('leather', 'outerwear'), 'leather')
})

test('cotton depends on the garment', () => {
  assert.equal(fabricKind('cotton', 'top'), 'jersey')
  assert.equal(fabricKind('cotton', 'bottom'), 'twill')
  assert.equal(fabricKind('cotton', 'outerwear'), 'twill')
  assert.equal(fabricKind('cotton', 'dress'), 'jersey')
})

test('unknown or missing fabric falls back', () => {
  assert.equal(fabricKind(null, 'top'), 'jersey')
  assert.equal(fabricKind('rayon', 'bottom'), 'twill')
  assert.equal(fabricKind('', 'dress'), 'jersey')
})

test('shoes and belts default to leather', () => {
  assert.equal(fabricKind(null, 'shoes'), 'leather')
  assert.equal(fabricKind(null, 'accessory'), 'leather')
  assert.equal(fabricKind('canvas', 'shoes'), 'twill')
})

test("weave repeat matches the garment's UV scale", () => {
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)
  const [u, v] = weaveRepeat('jersey', 'GarmentTopTshirt')
  close(u, 0.62 / 0.03)
  close(v, 0.62 / 0.03)
  const [su, sv] = weaveRepeat('jersey', 'GarmentSkirtMidi')
  close(su, 0.85 / 0.03)
  close(sv, 0.65 / 0.03)
})

test('cloth draped in Blender has 1 m of flat fabric per UV unit', () => {
  for (const mesh of ['GarmentSariPallu', 'GarmentSariPleats', 'GarmentDupatta']) {
    const [u, v] = weaveRepeat('silk', mesh)
    assert.equal(u, v)
    assert.ok(Math.abs(u * FABRIC_TILE_METRES.silk - 1) < 1e-9, `${mesh}: ${u}`)
  }
})

test('silk is glossier than cotton', () => {
  assert.ok(fabricLook('silk').roughness < fabricLook('jersey').roughness)
  assert.ok(fabricLook('silk').sheen > fabricLook('jersey').sheen)
  assert.equal(fabricLook('leather').sheen, 0)
  assert.ok(fabricLook('leather').clearcoat > 0)
})

test('every fabric texture exists and is small', () => {
  let total = 0
  for (const path of Object.values(FABRIC_TEXTURES)) {
    const file = `public${path}`
    assert.ok(existsSync(file), `${file} missing`)
    const size = statSync(file).size
    assert.ok(size <= 150_000, `${file} is ${size} bytes`)
    total += size
  }
  assert.ok(total <= 1_000_000, `fabric textures total ${total} bytes`)
})

test('without a fabric, the item name picks the weave', () => {
  assert.equal(itemFabricKind(null, 'Knit sweater', 'top'), 'knit')
  assert.equal(itemFabricKind(null, 'Mid-Blue Wide-Leg Jeans', 'bottom'), 'denim')
  assert.equal(itemFabricKind(null, 'Cream Striped Camp Shirt', 'top'), 'jersey')
  assert.equal(itemFabricKind(null, 'Black loafers', 'shoes'), 'leather')
})

test('a stated fabric beats the name', () => {
  assert.equal(itemFabricKind('cotton', 'Knit sweater', 'top'), 'jersey')
})
