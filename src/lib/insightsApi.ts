// Module 6: talks to /insights and /shopping-check on the FitSync AI service.
import { AI_URL } from './ai'

export interface InsightItemRow {
  id: string
  name?: string | null
  category: string
  subtype?: string | null
  color: string
  pattern?: string | null
  season?: string | null
  formality?: number | null
  formality_levels?: number[] | null
  wear_count?: number | null
  last_worn_at?: string | null
  created_at?: string | null
  price?: number | null
  brand?: string | null
  image_url?: string | null
  embedding?: number[] | null
  status?: string
}
export interface WearRow { item_id: string; worn_on: string }

export interface UsageCard {
  item_id: string
  status: 'new' | 'never' | 'rarely' | 'active'
  total_wears: number
  recent_wears: number
  last_worn: string | null
  days_since: number | null
  owned_days: number | null
  cost_per_wear: number | null
  matches: number
  of: number
  why?: string
  try_with?: string | null
}
export interface Gap {
  kind: 'missing' | 'basic' | 'formality' | 'color' | 'season' | 'size'
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  suggest: { category?: string; color?: string; color_name?: string; matches?: number; of?: number; formality?: number } | null
}
export interface InsightsReport {
  summary: {
    items: number; worn_recently: number; worn_recently_share: number; never_worn: number; rarely_worn: number
    total_wears: number; window_days: number; avg_cost_per_wear: number | null
  }
  most_worn: UsageCard[]
  unworn: UsageCard[]
  hard_to_wear: { item_id: string; matches: number; of: number }[]
  gaps: Gap[]
  breakdown: { category: Record<string, number>; color: Record<string, number>; formality: Record<string, number>; season: Record<string, number> }
  versatility: Record<string, { matches: number; of: number }>
  method: string
  note: string | null
}

export interface ShoppingResult {
  verdict: 'buy' | 'maybe' | 'skip' | 'unknown'
  score: number
  headline: string
  reasons: { type: 'good' | 'ok' | 'bad' | 'info'; text: string }[]
  matches: string[]
  matches_count: number
  partners_count: number
  new_outfits: number
  base_outfits: number
  duplicates: { item_id: string; level: 'duplicate' | 'similar'; similarity: number | null; status: string; total_wears: number }[]
  fills_gap: string | null
  price_note: { price: number; wears_per_year: number; cost_per_wear_year_one: number } | null
  method: string
}

async function post<T>(path: string, body: object): Promise<T> {
  const res = await fetch(`${AI_URL}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error('The AI service returned an error.')
  return res.json() as Promise<T>
}

// Drop fields the AI does not need. Embeddings are only needed to spot duplicates (shopping check), so the
// insights call leaves them out: smaller and faster.
function strip(item: InsightItemRow, keep: { embedding: boolean }) {
  const copy: Partial<InsightItemRow> = { ...item }
  delete copy.image_url
  if (!keep.embedding) delete copy.embedding
  return copy
}

export const getInsights = (items: InsightItemRow[], wears: WearRow[]) =>
  post<InsightsReport>('/insights', { items: items.map(i => strip(i, { embedding: false })), wears })

export const checkPurchase = (candidate: Partial<InsightItemRow>, items: InsightItemRow[], wears: WearRow[]) =>
  post<ShoppingResult>('/shopping-check', {
    candidate: { id: 'candidate', ...candidate },
    items: items.map(i => strip(i, { embedding: true })),
    wears,
  })
