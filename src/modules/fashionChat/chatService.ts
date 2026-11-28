// Typed client for Gaya (/api/v1/fashion/chat) and Malaysian Trend Radar (/api/v1/fashion/trends).
import { AI_URL } from '../../lib/ai'
import { supabase } from '../../lib/supabase'
import type { GayaLangPref, GayaUiLang } from './gayaStrings'

export type SuitabilityVerdict = 'suitable' | 'needs_adjustment' | 'not_suitable' | 'recommendation_only'
export type ChatIntent = 'critique' | 'recommend' | 'swap' | 'general'
export type FallbackReason = 'no_consent' | 'no_api_key' | 'timeout' | 'error' | 'rate_limited'
export type WeatherOption = 'hot' | 'rainy' | 'cool' | 'all'
export type ItemSource = 'wardrobe' | 'catalog'
export type TrendLabel = 'Rising' | 'Stable' | 'Cooling' | 'Low'

export interface ChatMessageTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface OutfitChatRequest {
  message: string
  history: ChatMessageTurn[]
  occasion?: string | null
  weather?: WeatherOption | null
  session_id?: string | null
  active_outfit_ids: string[]
  user_consent_gemini: boolean
  language?: GayaLangPref
}

export interface SuitabilityCriterion {
  aspect: 'occasion' | 'color_harmony' | 'formality' | 'weather'
  status: 'pass' | 'caution' | 'fail'
  note: string
}

export interface OutfitSwapSuggestion {
  replace_category: string
  suggested_item_id: string
  suggested_item_name: string
  reason: string
  source: ItemSource
  verified_in_wardrobe: boolean
}

export interface ChatRecommendedItem {
  item_id: string
  name: string
  category: string
  color: string
  image_url: string | null
  score: number
  color_score: number | null
  scheme: string | null
  reason: string
  verified_in_wardrobe: boolean
  source: ItemSource
}

export type TrendCoverType = 'catalog' | 'wardrobe' | 'illustration' | 'none'

export interface TrendVisualItem {
  id: string
  name_en: string
  name_ms: string
  thumb_url: string | null
  source: ItemSource
  tryon_supported: boolean
  category?: string
  color_hex?: string
}

export interface TrendVisual {
  keyword: string
  cover_image_url: string | null
  cover_type: TrendCoverType
  items: TrendVisualItem[]
  /** AI-generated editorial illustrations for this trend. */
  gallery_urls?: string[]
}

export interface TrendNote {
  keyword: string
  label: TrendLabel
  momentum_pct: number
  note: string
  wardrobe_items?: TrendVisualItem[]
}

export interface OutfitChatResponse {
  reply: string
  language: GayaUiLang
  intent: ChatIntent
  trend_notes: TrendNote[]
  verdict: SuitabilityVerdict
  verdict_label: string
  suitability_score: number | null
  criteria: SuitabilityCriterion[]
  recommended_items: ChatRecommendedItem[]
  swaps: OutfitSwapSuggestion[]
  follow_up_prompts: string[]
  verdict_disagreement: boolean
  provider: 'gemini_multimodal' | 'gemini_text' | 'rule_based_fallback'
  fallback_reason: FallbackReason | null
  model_name: string
  disclaimer: string
}

export interface TrendKeywordItem {
  keyword: string
  group_id: number
  bucket: string
  trend_score: number
  momentum: number
  label: TrendLabel
  fetched_at: string
  source: string
  visual?: TrendVisual | null
}

export interface TrendSourceLink {
  title: string
  url: string
}

export interface TrendsResponse {
  language: GayaUiLang
  keywords: TrendKeywordItem[]
  summary: string
  sources: TrendSourceLink[]
  last_updated: string | null
  is_stale: boolean
  stale_notice: string | null
  data_source: string
  /** True while the server is fetching trends (e.g. right after it starts). */
  refreshing?: boolean
}

async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  const headers: Record<string, string> = { ...extra }
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string; message?: string }
    if (body.detail) return body.detail
    if (body.message) return body.message
  } catch {
    // ignore non-JSON body
  }
  return `Gaya could not reply (HTTP ${res.status}).`
}

export async function sendOutfitChatMessage(req: OutfitChatRequest): Promise<OutfitChatResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/chat`, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(req),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<OutfitChatResponse>
}

export async function fetchFashionTrends(lang: GayaUiLang = 'en'): Promise<TrendsResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/trends?lang=${encodeURIComponent(lang)}`, {
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<TrendsResponse>
}

export async function invalidateTrendVisualsCache(): Promise<void> {
  try {
    await fetch(`${AI_URL}/api/v1/fashion/trends/cache/invalidate`, {
      method: 'POST',
      headers: await authHeaders(),
    })
  } catch {
    // non-fatal cache hint
  }
}

export interface ApiKeysStatusResponse {
  gemini_configured: boolean
  gemini_masked: string | null
  gemini_model: string
  available_gemini_models: string[]
  serpapi_configured: boolean
  serpapi_masked: string | null
  fashn_configured: boolean
  fashn_masked: string | null
  tryon_provider: 'auto' | 'catvton' | 'fashn'
  requires_admin_key: boolean
  trends_refreshed: boolean
}

export interface UpdateApiKeysRequest {
  gemini_api_key?: string | null
  clear_gemini_api_key?: boolean
  gemini_model?: string | null
  serpapi_key?: string | null
  clear_serpapi_key?: boolean
  fashn_api_key?: string | null
  clear_fashn_api_key?: boolean
  tryon_provider?: 'auto' | 'catvton' | 'fashn' | null
  refresh_trends?: boolean
}

export interface ProviderTestResult {
  configured: boolean
  ok: boolean
  message: string
  searches_left: number | null
  credits_left?: number | null
}

export interface ApiKeysTestResponse {
  gemini: ProviderTestResult
  serpapi: ProviderTestResult
  fashn: ProviderTestResult
}

export async function getApiKeysStatus(): Promise<ApiKeysStatusResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/settings/keys`, {
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<ApiKeysStatusResponse>
}

export async function updateApiKeys(
  req: UpdateApiKeysRequest,
  adminKey?: string
): Promise<ApiKeysStatusResponse> {
  const extra: Record<string, string> = { 'Content-Type': 'application/json' }
  if (adminKey && adminKey.trim()) extra['X-Admin-Key'] = adminKey.trim()
  const res = await fetch(`${AI_URL}/api/v1/fashion/settings/keys`, {
    method: 'PUT',
    headers: await authHeaders(extra),
    body: JSON.stringify(req),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<ApiKeysStatusResponse>
}

export async function testApiKeys(): Promise<ApiKeysTestResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/settings/keys/test`, {
    method: 'POST',
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<ApiKeysTestResponse>
}
