// Typed client for the FitSync Module 4 IoT Gateway (/api/v1/iot).
import { AI_URL } from '../../lib/ai'
import { blobToDataUrl, readError, authHeaders, type JobState } from '../fashionAnalysis/fashionService'
export type { JobState, FashionAnalysisResponse } from '../fashionAnalysis/fashionService'
export { analyzeOutfit, fetchAnalysisImageDataUrl, getFashionAnalysis } from '../fashionAnalysis/fashionService'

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

export async function fetchLatestFrameDataUrl(deviceId: string): Promise<string | null> {
  const res = await fetch(`${AI_URL}/api/v1/iot/devices/${encodeURIComponent(deviceId)}/latest-frame`, {
    headers: await authHeaders(),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(await readError(res))
  return blobToDataUrl(await res.blob())
}
