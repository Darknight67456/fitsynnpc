import type { BodyProfile, SizeChartRow } from '../../types'

export type FitCategory = 'top' | 'bottom' | 'dress'
type Measure = 'chest' | 'waist' | 'hips'

/** Which body measurements decide the size for each kind of garment. */
const MEASURES_FOR: Record<FitCategory, Measure[]> = {
  top: ['chest'],
  bottom: ['waist', 'hips'],
  dress: ['chest', 'waist', 'hips'],
}

export interface SizeVote {
  measure: Measure
  size: string
  /** 0 = on the edge of the size band, 1 = right in the middle. */
  centrality: number
  insideBand: boolean
  /** Set when the measurement is outside the whole chart. */
  outOfRange: 'below' | 'above' | null
}

export interface SizeRecommendation {
  size: string
  agreement: number
  confidence: number
  level: 'high' | 'medium' | 'low'
  votes: SizeVote[]
  reason: string
}

function bandOf(row: SizeChartRow, measure: Measure): [number, number] {
  if (measure === 'chest') return [row.chest_min, row.chest_max]
  if (measure === 'waist') return [row.waist_min, row.waist_max]
  return [row.hips_min, row.hips_max]
}

/** Picks a size by letting each measurement vote, then rates how sure it is. */
export function recommendSize(
  body: Pick<BodyProfile, 'chest' | 'waist' | 'hips'>,
  rows: SizeChartRow[],
  category: FitCategory,
): SizeRecommendation | null {
  if (rows.length === 0) return null

  // Smallest size first.
  const sorted = [...rows].sort((a, b) => a.chest_min - b.chest_min)
  const order = sorted.map(r => r.size)

  const votes: SizeVote[] = MEASURES_FOR[category].map(measure => {
    const value = body[measure]
    // First size whose upper edge is at or above the value; above the chart means the largest size.
    let index = sorted.findIndex(r => value <= bandOf(r, measure)[1])
    if (index === -1) index = sorted.length - 1
    const row = sorted[index]
    const [min, max] = bandOf(row, measure)
    const insideBand = value >= min && value <= max
    let centrality = 0
    if (insideBand) {
      const p = max > min ? (value - min) / (max - min) : 0.5
      centrality = 1 - Math.abs(2 * p - 1)
    }
    // Is the value outside the whole chart (smaller than the smallest size or bigger than the largest)?
    const lowest = bandOf(sorted[0], measure)[0]
    const highest = bandOf(sorted[sorted.length - 1], measure)[1]
    const outOfRange: SizeVote['outOfRange'] = value < lowest ? 'below' : value > highest ? 'above' : null
    return { measure, size: row.size, centrality, insideBand, outOfRange }
  })

  // When the votes differ, suggest the larger size for comfort.
  const chosen = votes.reduce((best, v) =>
    order.indexOf(v.size) > order.indexOf(best.size) ? v : best,
  ).size

  const counts = new Map<string, number>()
  for (const v of votes) counts.set(v.size, (counts.get(v.size) ?? 0) + 1)
  const agreement = Math.max(...Array.from(counts.values())) / votes.length

  const avgCentrality = votes.reduce((sum, v) => sum + v.centrality, 0) / votes.length
  let confidence = 0.6 * agreement + 0.4 * avgCentrality
  let level: SizeRecommendation['level'] = confidence >= 0.75 ? 'high' : confidence >= 0.5 ? 'medium' : 'low'

  // A measurement outside the whole chart means no listed size is a real fit.
  const off = votes.filter(v => v.outOfRange)
  if (off.length > 0) {
    confidence = Math.min(confidence, 0.3)
    level = 'low'
  }

  let reason: string
  if (off.length > 0) {
    reason = `Your ${off
      .map(v => `${v.measure} is ${v.outOfRange} the sizes on this chart`)
      .join(' and ')}, so ${chosen} is only the closest size, not a confident fit.`
  } else if (counts.size === 1) {
    reason =
      votes.length === 1
        ? `Your ${votes[0].measure} points to ${chosen}.`
        : `All ${votes.length} measurements point to ${chosen}.`
  } else {
    reason = `Your measurements point to different sizes (${votes
      .map(v => `${v.measure} ${v.size}`)
      .join(', ')}), so the larger size, ${chosen}, is suggested for comfort.`
  }

  return { size: chosen, agreement, confidence, level, votes, reason }
}
