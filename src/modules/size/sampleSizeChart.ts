import type { SizeChartRow } from '../../types'

/**
 * MADE-UP sample rows (body measurements in cm) for trying the recommendation
 * before the size_charts table has real data. Replace with a real chart later.
 */
export const SAMPLE_CHART: SizeChartRow[] = [
  { brand: 'Sample', category: 'general', size: 'XS', chest_min: 76, chest_max: 81, waist_min: 58, waist_max: 63, hips_min: 84, hips_max: 89 },
  { brand: 'Sample', category: 'general', size: 'S', chest_min: 82, chest_max: 87, waist_min: 64, waist_max: 69, hips_min: 90, hips_max: 95 },
  { brand: 'Sample', category: 'general', size: 'M', chest_min: 88, chest_max: 93, waist_min: 70, waist_max: 75, hips_min: 96, hips_max: 101 },
  { brand: 'Sample', category: 'general', size: 'L', chest_min: 94, chest_max: 99, waist_min: 76, waist_max: 81, hips_min: 102, hips_max: 107 },
  { brand: 'Sample', category: 'general', size: 'XL', chest_min: 100, chest_max: 105, waist_min: 82, waist_max: 87, hips_min: 108, hips_max: 113 },
]
