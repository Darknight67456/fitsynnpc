// Typed client for FitSync Module 4 IoT Gateway (/api/v1/iot) and Smart Fashion (/api/v1/fashion).
import { AI_URL } from '../../lib/ai'
import { supabase } from '../../lib/supabase'
import type { BodyProfile, Category, ClothingItem, SizeChartRow } from '../../types'

export type JobState =
  | 'queued'
  | 'capturing'
  | 'uploaded'
  | 'classifying'
  | 'generating_recommendations'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type DeviceStatusValue = 'online' | 'degraded' | 'offline' | 'revoked'

export interface DeviceSummary {
  id: string
  user_id: string
  device_name: string
  device_identifier: string
  firmware_version: string
  board_model: string
  status: DeviceStatusValue
  is_online: boolean
  last_seen: string | null
  last_heartbeat_age_s: number | null
  local_ip: string | null
  wifi_rssi: number | null
  camera: Record<string, unknown>
  created_at: string
}

export interface DeviceStatusResponse {
  device: DeviceSummary
  latest_session_id: string | null
  latest_session_status: JobState | null
  has_latest_frame: boolean
  pending_commands: number
}

export interface PairResponse {
  pairing_code: string
  device_name: string
  expires_at: string
  ttl_seconds: number
  instructions: string
}

export interface CaptureCommandResponse {
  command_id: string
  session_id: string | null
  device_id: string
  command_type: string
  status: string
  job_status: JobState | null
  expires_at: string
  idempotent_replay: boolean
}

export interface QualityWarning {
  code: string
  severity: 'info' | 'warning' | 'error'
  message: string
}

export interface DetectedGarment {
  id: string
  category: Category
  subtype: string | null
  label: string
  color_hex: string
  dominant_colors: string[]
  pattern: string | null
  fabric: string | null
  season: string | null
  formality: number | null
  confidence: Record<string, number>
  inference_source: 'trained' | 'zero_shot' | 'segmentation_plus_zero_shot' | 'heuristic_fallback'
  uncertain: boolean
  uncertainty_reason: string | null
  area_fraction: number | null
  crop_data_uri: string | null
  user_corrected: boolean
}

export interface ColorPaletteAnalysis {
  dominant_colors: string[]
  harmony_score: number | null
  scheme: string | null
  reason: string
  undertone_used: string | null
  weakest_piece_index: number | null
}

export interface WardrobeRecommendationItem {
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
}

export interface StyleFeedback {
  provider: 'gemini_multimodal' | 'rule_based_fallback'
  model_name: string
  outfit_summary: string
  color_harmony_analysis: string
  style_compatibility: string
  occasion_suitability: string
  recommended_improvements: string[]
  recommended_item_ids: string[]
  personalized_explanations: string[]
  disclaimer: string
}

export interface SizingGuidance {
  available: boolean
  recommended_sizes: {
    brand: string
    category: string
    size: string
    matched_dimensions: number
    fit_preference: string
  }[]
  note: string
}

export interface ModelWeightsStatus {
  fashion_clip_available: boolean
  segformer_available: boolean
  deepfashion_tagger_trained: boolean
  polyvore_itemtype_trained: boolean
  polyvore_compat_trained: boolean
  inference_mode: 'trained_heads' | 'hybrid_trained_and_zero_shot' | 'zero_shot_fashion_clip' | 'lightweight_fallback'
  confidence_threshold: number
}

export interface FashionAnalysisResponse {
  session_id: string
  user_id: string
  device_id: string | null
  status: JobState
  capture_source: string
  image_mode: 'person' | 'item' | 'unknown'
  image_url: string | null
  model_version: string
  weights_status: ModelWeightsStatus | null
  quality_warnings: QualityWarning[]
  detected_items: DetectedGarment[]
  classification_scores: Record<string, unknown>
  color_palette: ColorPaletteAnalysis | null
  style_feedback: StyleFeedback | null
  recommendations: WardrobeRecommendationItem[]
  sizing_guidance: SizingGuidance | null
  processing_time_ms: number | null
  error_message: string | null
  created_at: string
  updated_at: string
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
    // ignore non-json error body
  }
  return `Server returned HTTP ${res.status}.`
}

export async function createPairingCode(deviceName: string): Promise<PairResponse> {
  const res = await fetch(`${AI_URL}/api/v1/iot/pair`, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ device_name: deviceName, ttl_seconds: 300 }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<PairResponse>
}

export async function listIoTDevices(): Promise<DeviceSummary[]> {
  const res = await fetch(`${AI_URL}/api/v1/iot/devices`, {
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  const data = (await res.json()) as { devices: DeviceSummary[] }
  return data.devices
}

export async function getDeviceStatus(deviceId: string): Promise<DeviceStatusResponse> {
  const res = await fetch(`${AI_URL}/api/v1/iot/devices/${encodeURIComponent(deviceId)}/status`, {
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<DeviceStatusResponse>
}

export async function revokeIoTDevice(deviceId: string): Promise<void> {
  const res = await fetch(`${AI_URL}/api/v1/iot/devices/${encodeURIComponent(deviceId)}/revoke`, {
    method: 'POST',
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
}

export async function triggerRemoteCapture(
  deviceId: string,
  options: { occasion?: string; userConsentGemini?: boolean; resolution?: string } = {}
): Promise<CaptureCommandResponse> {
  const idempotencyKey = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const res = await fetch(`${AI_URL}/api/v1/iot/devices/${encodeURIComponent(deviceId)}/capture`, {
    method: 'POST',
    headers: await authHeaders({
      'Content-Type': 'application/json',
      'X-Idempotency-Key': idempotencyKey,
    }),
    body: JSON.stringify({
      command_type: 'capture_frame',
      idempotency_key: idempotencyKey,
      occasion: options.occasion ?? 'smart casual',
      user_consent_gemini: Boolean(options.userConsentGemini),
      resolution: options.resolution,
      auto_analyze: true,
    }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<CaptureCommandResponse>
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read captured image data.'))
    reader.readAsDataURL(blob)
  })
}

export async function fetchLatestFrameDataUrl(deviceId: string): Promise<string | null> {
  const res = await fetch(`${AI_URL}/api/v1/iot/devices/${encodeURIComponent(deviceId)}/latest-frame`, {
    headers: await authHeaders(),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(await readError(res))
  return blobToDataUrl(await res.blob())
}

export async function fetchAnalysisImageDataUrl(sessionId: string): Promise<string | null> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/analysis/${encodeURIComponent(sessionId)}/image`, {
    headers: await authHeaders(),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(await readError(res))
  return blobToDataUrl(await res.blob())
}

export async function analyzeOutfit(args: {
  file?: Blob
  sessionId?: string
  occasion: string
  wardrobe: ClothingItem[]
  bodyProfile?: BodyProfile | null
  sizeChart?: SizeChartRow[]
  userConsentGemini: boolean
}): Promise<FashionAnalysisResponse> {
  const form = new FormData()
  if (args.file) form.append('file', args.file, 'outfit.jpg')
  if (args.sessionId) form.append('session_id', args.sessionId)
  form.append('occasion', args.occasion || 'smart casual')
  form.append(
    'wardrobe_items',
    JSON.stringify(
      args.wardrobe.map(i => ({
        id: i.id,
        name: i.name,
        category: i.category,
        color: i.color,
        subtype: i.subtype ?? null,
        season: i.season,
        formality: i.formality,
        formality_levels: i.formality_levels ?? null,
        image_url: i.image_url,
        embedding: i.embedding ?? null,
      }))
    )
  )
  if (args.bodyProfile) {
    form.append('body_profile', JSON.stringify(args.bodyProfile))
  }
  if (args.sizeChart && args.sizeChart.length > 0) {
    form.append('size_chart', JSON.stringify(args.sizeChart))
  }
  form.append('user_consent_gemini', String(args.userConsentGemini))

  const res = await fetch(`${AI_URL}/api/v1/fashion/analyze`, {
    method: 'POST',
    headers: await authHeaders(),
    body: form,
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<FashionAnalysisResponse>
}

export async function getFashionAnalysis(sessionId: string): Promise<FashionAnalysisResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/analysis/${encodeURIComponent(sessionId)}`, {
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<FashionAnalysisResponse>
}

export async function submitGarmentCorrections(
  sessionId: string,
  corrections: { garment_id: string; category?: Category; color_hex?: string; pattern?: string; fabric?: string }[]
): Promise<FashionAnalysisResponse> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/analysis/${encodeURIComponent(sessionId)}/corrections`, {
    method: 'PATCH',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ corrections }),
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json() as Promise<FashionAnalysisResponse>
}

export async function deleteFashionAnalysis(sessionId: string): Promise<void> {
  const res = await fetch(`${AI_URL}/api/v1/fashion/analysis/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  })
  if (!res.ok) throw new Error(await readError(res))
}
