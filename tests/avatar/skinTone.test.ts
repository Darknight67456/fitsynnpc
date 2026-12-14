import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeBodyProfile } from '../../src/modules/avatar/avatarMeasurements.ts'
import { getMannequinMaterialConfig } from '../../src/modules/avatar/mannequinMaterials.ts'

test('a missing skin tone becomes medium', () => {
  assert.equal(sanitizeBodyProfile({ height_cm: 170 }).skin_tone, 'medium')
})

test('a valid skin tone is kept', () => {
  assert.equal(sanitizeBodyProfile({ skin_tone: 'deep' }).skin_tone, 'deep')
})

test('an unknown skin tone falls back to medium', () => {
  assert.equal(sanitizeBodyProfile({ skin_tone: 'olive' as never }).skin_tone, 'medium')
})

test('deeper tones give a darker skin tint', () => {
  const luminance = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)
  }
  const tones = ['light', 'medium', 'tan', 'deep'] as const
  const values = tones.map(tone => luminance(getMannequinMaterialConfig('neutral', tone).color))
  for (let i = 1; i < values.length; i++) assert.ok(values[i] < values[i - 1], `${tones[i]} should be darker`)
})

test('warm undertones are warmer than cool ones', () => {
  const red = (hex: string) => parseInt(hex.slice(1, 3), 16) - parseInt(hex.slice(5, 7), 16)
  const warm = getMannequinMaterialConfig('warm', 'medium').color
  const cool = getMannequinMaterialConfig('cool', 'medium').color
  assert.ok(red(warm) > red(cool))
})
