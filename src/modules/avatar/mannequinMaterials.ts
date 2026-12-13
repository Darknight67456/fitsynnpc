import type { BodyProfile, SkinTone } from '../../types'

export interface MannequinMaterialConfig {
  /** Target skin colour (sRGB hex), for labels and swatches. */
  color: string
  /** Linear multiplier for the baked skin albedo that turns it into `color`. */
  tint: [number, number, number]
  sheen: number
  sheenColor: string
}

/** Average colour baked into public/textures/skin/skin_albedo.webp (sRGB 0-1). */
const BAKED_ALBEDO: [number, number, number] = [0.93, 0.8, 0.72]

const TONES: Record<SkinTone, [number, number, number]> = {
  light: [0.95, 0.84, 0.77],
  medium: [0.86, 0.68, 0.56],
  tan: [0.72, 0.52, 0.38],
  deep: [0.45, 0.3, 0.22],
}

const UNDERTONES: Record<BodyProfile['skin_undertone'], [number, number, number]> = {
  warm: [1.02, 1.0, 0.92],
  cool: [0.98, 0.96, 1.04],
  neutral: [1, 1, 1],
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toHex = (rgb: number[]) =>
  '#' + rgb.map(c => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')

/**
 * Realistic skin for the 3D mannequin: the shared baked skin texture is tinted to the
 * profile's skin tone, shifted warmer or cooler by its undertone.
 */
export function getMannequinMaterialConfig(
  undertone: BodyProfile['skin_undertone'],
  tone: SkinTone = 'medium'
): MannequinMaterialConfig {
  const shift = UNDERTONES[undertone] ?? UNDERTONES.neutral
  const target = (TONES[tone] ?? TONES.medium).map((c, i) => Math.min(1, c * shift[i]))
  const tint = target.map((c, i) => toLinear(c) / toLinear(BAKED_ALBEDO[i])) as MannequinMaterialConfig['tint']

  return {
    color: toHex(target),
    tint,
    // Soft velvety highlight at grazing angles (fine facial and body hair)
    sheen: tone === 'deep' ? 0.35 : 0.25,
    sheenColor: toHex(target.map(c => 0.55 + 0.45 * c)),
  }
}
