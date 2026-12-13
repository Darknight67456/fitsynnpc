import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  availableShape,
  garmentShapeFor,
  hasShirtCollar,
  twoPieceShape,
  dupattaColor,
  type GarmentShapeItem,
} from '../../src/modules/avatar/garmentShape.ts'

function item(
  name: string,
  category: GarmentShapeItem['category'],
  tags: string[] = []
): GarmentShapeItem {
  return { name, category, tags, season: 'all', formality: 2 } as GarmentShapeItem
}

test('shirts get a collar', () => {
  for (const name of [
    'Blue Plaid Button-Up Shirt',
    'Green Cable-Knit Polo',
    'Brown Plaid Oversized Flannel Shirt',
    'Grey Washed Denim-Look Shirt',
    'Retro Striped Rugby Polo',
    'White Oxford',
    'Cream Striped Camp Shirt',
  ]) {
    assert.equal(hasShirtCollar(name), true, name)
  }
})

test('tees, sweats and henleys do not', () => {
  for (const name of [
    'Cream Ringer T-Shirt',
    'Brown Boxy Tshirt',
    'Grey Sweatshirt with Plaid Shirt Layer',
    'Black Henley with Plaid Sleeves',
    'Navy Thermal-Knit Henley',
    'Knit sweater',
    'Graphic Tee',
  ]) {
    assert.equal(hasShirtCollar(name), false, name)
  }
})

test('collar variants by sleeve', () => {
  assert.equal(
    garmentShapeFor(item('Blue Plaid Button-Up Shirt', 'top', ['long-sleeve'])),
    'GarmentTopLongCollar'
  )
  assert.equal(
    garmentShapeFor(item('Cream Striped Camp Shirt', 'top', ['short-sleeve'])),
    'GarmentTopTshirtCollar'
  )
  assert.equal(
    garmentShapeFor(item('Cream Ringer T-Shirt', 'top', ['short-sleeve'])),
    'GarmentTopTshirt'
  )
  assert.equal(
    garmentShapeFor(item('Long-sleeve top', 'top', ['long-sleeve'])),
    'GarmentTopLong'
  )
})

test('cardigans and jackets split', () => {
  assert.equal(garmentShapeFor(item('Cardigan', 'outerwear')), 'GarmentOuterCardigan')
  assert.equal(garmentShapeFor(item('Chunky Knit Jacket', 'outerwear')), 'GarmentOuterCardigan')
  assert.equal(garmentShapeFor(item('Leather jacket', 'outerwear')), 'GarmentOuterJacket')
  assert.equal(garmentShapeFor(item('Denim jacket', 'outerwear')), 'GarmentOuterJacket')
  assert.equal(garmentShapeFor(item('Wool Blazer', 'outerwear')), 'GarmentOuterBlazer')
  assert.equal(garmentShapeFor(item('Trench coat', 'outerwear')), 'GarmentOuterCoat')
})

test('other categories unchanged', () => {
  assert.equal(garmentShapeFor(item('Silk blouse', 'top')), 'GarmentTopBlouse')
  assert.equal(garmentShapeFor(item('Baju kurung', 'top')), 'GarmentTopKurung')
  assert.equal(garmentShapeFor(item('Jeans', 'bottom')), 'GarmentTrousers')
  assert.equal(garmentShapeFor(item('Cardigan', 'top')), 'GarmentTopLong')
})

test('missing variants fall back', () => {
  assert.equal(
    availableShape('GarmentTopLongCollar', new Set(['GarmentTopLong'])),
    'GarmentTopLong'
  )
  assert.equal(
    availableShape('GarmentOuterCardigan', new Set(['GarmentOuterJacket', 'GarmentOuterCardigan'])),
    'GarmentOuterCardigan'
  )
})

test('a sari is a waist-length blouse over a long skirt with front pleats and a pallu', () => {
  const sari = { ...item('Navy Embellished Sari', 'dress', ['demo-catalog', 'type:sari']), color: '#1b2a4a' } as GarmentShapeItem & { color: string }
  assert.deepEqual(twoPieceShape(sari), {
    upper: 'GarmentTopBlouse',
    lower: 'GarmentDressMaxi',
    extra: ['GarmentSariPleats', 'GarmentSariPallu'],
    lowerColor: null,
  })
})

test('a baju kurung keeps its two pieces with no extras, and its own skirt colour', () => {
  const kurung = { ...item('Pink Floral Baju Kurung', 'dress', ['type:baju_kurung', 'lower-color:#ffffff']), color: '#f4a' } as GarmentShapeItem & { color: string }
  assert.deepEqual(twoPieceShape(kurung), { upper: 'GarmentTopKurung', lower: 'GarmentDressMaxi', extra: [], lowerColor: '#ffffff' })
})

test('a sari top sold alone is not a full outfit', () => {
  assert.equal(twoPieceShape({ ...item('Sari blouse', 'top', ['type:sari']), color: '#000' } as GarmentShapeItem & { color: string }), null)
})

test('dress shapes follow the dress type and name', () => {
  const cases: [string, string[], string][] = [
    ['Sage Jacquard Mini Qipao', ['type:qipao'], 'GarmentQipaoMini'],
    ['Red Jacquard Long Qipao', ['type:qipao'], 'GarmentQipao'],
    ['Pale Blue Brocade Qipao Dress', ['type:qipao'], 'GarmentQipao'],
    ['Red Cheongsam', [], 'GarmentQipao'],
    ['Pink Sweetheart Long-Sleeve Mini Dress', ['type:mini_dress'], 'GarmentDressMini'],
    ['Black Halter Maxi Dress', ['type:maxi_dress'], 'GarmentDressHalter'],
    ['Navy Leaf-Print Halter Dress', ['type:midi_dress'], 'GarmentDressHalterMidi'],
    ['Burgundy One-Shoulder Gown', ['type:maxi_dress'], 'GarmentDressOneShoulder'],
    ['Navy Gingham Swing Dress', ['type:midi_dress'], 'GarmentDressMidi'],
    ['Sage Satin Wrap Gown', ['type:maxi_dress'], 'GarmentDressMaxi'],
  ]
  for (const [name, tags, shape] of cases) assert.equal(garmentShapeFor(item(name, 'dress', tags)), shape, name)
})

test('a lehenga has a full skirt, and a dupatta only when the name has one', () => {
  const lehenga = twoPieceShape(item('Lavender Lehenga Choli with Dupatta', 'dress', ['type:lehenga']))!
  assert.equal(lehenga.lower, 'GarmentLehengaSkirt')
  assert.deepEqual(lehenga.extra, ['GarmentDupatta'])
  assert.deepEqual(twoPieceShape(item('Navy Embroidered Lehenga Choli', 'dress', ['type:lehenga']))!.extra, [])
  assert.deepEqual(
    twoPieceShape(item('Navy Embroidered Sharara Suit with Dupatta', 'dress', ['type:salwar_kameez']))!.extra,
    ['GarmentDupatta']
  )
  assert.deepEqual(twoPieceShape(item('Pink Floral Baju Kurung', 'dress', ['type:baju_kurung']))!.extra, [])
})

test('new dress shapes fall back to existing meshes on an old model', () => {
  const old = new Set(['GarmentDressMidi', 'GarmentDressMaxi'])
  assert.equal(availableShape('GarmentQipao', old), 'GarmentDressMaxi')
  assert.equal(availableShape('GarmentQipaoMini', old), 'GarmentDressMidi')
  assert.equal(availableShape('GarmentDressMini', old), 'GarmentDressMidi')
  assert.equal(availableShape('GarmentDressHalter', old), 'GarmentDressMaxi')
  assert.equal(availableShape('GarmentDressHalterMidi', old), 'GarmentDressMidi')
  assert.equal(availableShape('GarmentDressOneShoulder', old), 'GarmentDressMaxi')
  assert.equal(availableShape('GarmentLehengaSkirt', old), 'GarmentDressMaxi')
})

test('a dupatta is a lighter shade of the outfit colour', () => {
  assert.equal(dupattaColor('#000000'), '#666666')
  assert.equal(dupattaColor('#1f2a44'), '#797f8f')
  assert.equal(dupattaColor('#ffffff'), '#ffffff')
  assert.equal(dupattaColor('not a colour'), 'not a colour')
})
