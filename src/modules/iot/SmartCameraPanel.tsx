import { useRef, useState } from 'react'
import Button from '../../components/Button'
import type { BodyProfile, ClothingItem } from '../../types'
import {
  analyzeOutfit,
  fetchAnalysisImageDataUrl,
  getFashionAnalysis,
  triggerRemoteCapture,
  type DeviceSummary,
  type FashionAnalysisResponse,
  type JobState,
  type PairResponse,
} from './iotService'

interface SmartCameraPanelProps {
  devices: DeviceSummary[]
  selectedDevice: DeviceSummary | null
  onSelectDevice: (id: string) => void
  latestFrameUrl: string | null
  onLatestFrameChange: (url: string | null) => void
  pairing: PairResponse | null
  onGeneratePairCode: (name: string) => Promise<PairResponse>
  onDisconnectDevice: (id: string) => Promise<void>
  onRefreshDevices: () => Promise<void>
  wardrobe: ClothingItem[]
  bodyProfile: BodyProfile
  analysis: FashionAnalysisResponse | null
  onAnalysisReady: (res: FashionAnalysisResponse, imageDataUrl: string | null) => void
  onOpenAnalysisTab: () => void
  serverError: string
}

const JOB_PROGRESS: Record<JobState, { pct: number; label: string }> = {
  queued: { pct: 15, label: 'Queued — waiting for ESP32-CAM to pick up command…' },
  capturing: { pct: 32, label: 'Camera capturing JPEG frame…' },
  uploaded: { pct: 50, label: 'Frame received & validated…' },
  classifying: { pct: 72, label: 'Running Fashion AI garment segmentation & classification…' },
  generating_recommendations: { pct: 88, label: 'Generating colour harmony, wardrobe picks & style review…' },
  completed: { pct: 100, label: 'Outfit analysis complete.' },
  failed: { pct: 100, label: 'Capture or analysis failed.' },
  cancelled: { pct: 0, label: 'Cancelled.' },
}

const OCCASION_PRESETS = ['smart casual', 'office / business', 'casual weekend', 'formal / dinner', 'rainy day']

export default function SmartCameraPanel({
  devices,
  selectedDevice,
  onSelectDevice,
  latestFrameUrl,
  onLatestFrameChange,
  pairing,
  onGeneratePairCode,
  onDisconnectDevice,
  onRefreshDevices,
  wardrobe,
  bodyProfile,
  analysis,
  onAnalysisReady,
  onOpenAnalysisTab,
  serverError,
}: SmartCameraPanelProps) {
  const [deviceNameDraft, setDeviceNameDraft] = useState('FitSync Camera 01')
  const [showPairing, setShowPairing] = useState(false)
  const [occasion, setOccasion] = useState('smart casual')
  const [consentGemini, setConsentGemini] = useState(true)
  const [busy, setBusy] = useState(false)
  const [jobState, setJobState] = useState<JobState | null>(null)
  const [localError, setLocalError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const activeDevices = devices.filter(d => d.status !== 'revoked')
  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:'

  async function handlePair() {
    setLocalError('')
    try {
      await onGeneratePairCode(deviceNameDraft.trim() || 'FitSync Camera 01')
      setShowPairing(true)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not create pairing code.')
    }
  }

  async function handleRemoteCapture() {
    if (!selectedDevice) return
    setLocalError('')
    setBusy(true)
    setJobState('queued')
    try {
      const cmd = await triggerRemoteCapture(selectedDevice.id, {
        occasion,
        userConsentGemini: consentGemini,
      })
      if (!cmd.session_id) throw new Error('Server did not return a capture session id.')

      // Poll job state until the ESP32-CAM uploads the JPEG and Fashion AI finishes
      const deadline = Date.now() + 75_000
      let latest: FashionAnalysisResponse = await getFashionAnalysis(cmd.session_id)
      setJobState(latest.status)
      while (
        latest.status !== 'completed' &&
        latest.status !== 'failed' &&
        latest.status !== 'cancelled' &&
        Date.now() < deadline
      ) {
        await new Promise(r => setTimeout(r, 1500))
        latest = await getFashionAnalysis(cmd.session_id)
        setJobState(latest.status)
      }

      if (latest.status === 'failed') {
        throw new Error(latest.error_message || 'ESP32-CAM capture timed out or failed.')
      }
      if (latest.status !== 'completed') {
        throw new Error('Camera did not upload a frame in time. Check ESP32-CAM power and Wi-Fi.')
      }

      // Re-run analysis with caller's full wardrobe + body profile context for personalized picks
      const imgUrl = await fetchAnalysisImageDataUrl(latest.session_id)
      if (imgUrl) onLatestFrameChange(imgUrl)
      const enriched = await analyzeOutfit({
        sessionId: latest.session_id,
        occasion,
        wardrobe,
        bodyProfile,
        userConsentGemini: consentGemini,
      })
      setJobState('completed')
      onAnalysisReady(enriched, imgUrl)
    } catch (err) {
      setJobState('failed')
      setLocalError(err instanceof Error ? err.message : 'Remote capture failed.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDirectPhoto(file: File) {
    setLocalError('')
    setBusy(true)
    setJobState('classifying')
    try {
      const localUrl = URL.createObjectURL(file)
      onLatestFrameChange(localUrl)
      const result = await analyzeOutfit({
        file,
        occasion,
        wardrobe,
        bodyProfile,
        userConsentGemini: consentGemini,
      })
      const persistedUrl = (await fetchAnalysisImageDataUrl(result.session_id)) ?? localUrl
      onLatestFrameChange(persistedUrl)
      setJobState('completed')
      onAnalysisReady(result, persistedUrl)
    } catch (err) {
      setJobState('failed')
      setLocalError(err instanceof Error ? err.message : 'Could not analyze that photo.')
    } finally {
      setBusy(false)
    }
  }

  function handleRetake() {
    onLatestFrameChange(null)
    setJobState(null)
    setLocalError('')
  }

  const progress = jobState ? JOB_PROGRESS[jobState] : null

  return (
    <div className='grid items-start gap-5 lg:grid-cols-12'>
      {/* Left Studio Camera Column */}
      <section className='studio-panel space-y-4 p-4 sm:p-5 lg:col-span-7'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-2.5'>
            <h2 className='text-[0.95rem] font-semibold tracking-[-0.01em] text-[var(--studio-ink)]'>
              {selectedDevice ? selectedDevice.device_name : 'Camera 01'}
            </h2>
            {selectedDevice ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  selectedDevice.is_online
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'bg-stone-100 text-stone-600'
                }`}
              >
                {selectedDevice.is_online ? 'Live' : 'Offline'}
              </span>
            ) : (
              <span className='rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600'>
                Not paired
              </span>
            )}
          </div>

          <div className='flex flex-wrap items-center gap-2'>
            {activeDevices.length > 1 && (
              <select
                id='iot-device-select'
                aria-label='Select ESP32-CAM device'
                value={selectedDevice?.id ?? ''}
                onChange={e => onSelectDevice(e.target.value)}
                className='studio-btn-secondary px-2.5 py-1.5 text-xs'
              >
                {activeDevices.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.device_name} ({d.is_online ? 'Online' : 'Offline'})
                  </option>
                ))}
              </select>
            )}
            <button
              id='iot-pair-toggle-btn'
              type='button'
              className='studio-btn-secondary px-3 py-1.5 text-xs'
              onClick={() => setShowPairing(v => !v)}
            >
              {showPairing ? 'Close pairing' : 'Pair camera'}
            </button>
            {selectedDevice && (
              <Button
                variant='ghost'
                className='px-2.5 py-1.5 text-xs text-red-700 hover:bg-red-50'
                onClick={() => void onDisconnectDevice(selectedDevice.id)}
              >
                Disconnect
              </Button>
            )}
          </div>
        </div>

        {/* Pairing Drawer (clean inline band, not nested card-in-card) */}
        {showPairing && (
          <div className='space-y-3 border-y studio-divider py-3.5 text-sm'>
            <div className='flex flex-wrap items-end gap-2'>
              <label className='min-w-[180px] flex-1 space-y-1'>
                <span className='text-xs font-medium text-[var(--studio-muted)]'>Camera name</span>
                <input
                  id='iot-device-name-input'
                  type='text'
                  value={deviceNameDraft}
                  onChange={e => setDeviceNameDraft(e.target.value)}
                  className='w-full rounded-lg border studio-divider bg-[var(--studio-canvas)] px-3 py-1.5 text-sm'
                  placeholder='FitSync Camera 01'
                />
              </label>
              <button id='iot-generate-code-btn' type='button' onClick={() => void handlePair()} className='studio-btn-primary px-3.5 py-2 text-xs'>
                Generate code
              </button>
              <button type='button' className='studio-btn-secondary px-3 py-2 text-xs' onClick={() => void onRefreshDevices()}>
                Refresh
              </button>
            </div>
            {pairing && (
              <div className='space-y-1.5 pt-1'>
                <div className='flex items-center justify-between gap-2'>
                  <span className='text-xs uppercase tracking-wider text-[var(--studio-muted)]'>Pairing code · expires in 5 min</span>
                  <code className='rounded-md bg-[var(--studio-stone)] px-2.5 py-1 text-base font-bold tracking-widest text-[var(--studio-ink)]'>
                    {pairing.pairing_code}
                  </code>
                </div>
                <p className='text-xs text-[var(--studio-muted)]'>
                  Serial monitor: <code className='rounded bg-[var(--studio-stone)] px-1'>pair {pairing.pairing_code}</code> · Simulator:{' '}
                  <code className='rounded bg-[var(--studio-stone)] px-1'>
                    simulator.py --pairing-code {pairing.pairing_code}
                  </code>
                </p>
              </div>
            )}
          </div>
        )}

        {/* Camera Frame / Latest Capture Viewport */}
        <div className='studio-frame relative flex aspect-[4/5] max-h-[540px] w-full items-center justify-center overflow-hidden'>
          {latestFrameUrl ? (
            <img
              src={latestFrameUrl}
              alt='Latest outfit capture from FitSync Smart Camera'
              className='h-full w-full object-contain'
            />
          ) : (
            <div className='max-w-xs space-y-2 px-6 text-center'>
              <p className='text-sm font-medium text-[var(--studio-ink)]'>
                {selectedDevice
                  ? selectedDevice.is_online
                    ? 'Camera ready — tap Capture outfit below'
                    : 'Camera is currently offline'
                  : 'No ESP32-CAM paired yet'}
              </p>
              <p className='text-xs leading-relaxed text-[var(--studio-muted)]'>
                Stand 1.8–2.5 m from the fixed fitting-room camera in even daylight, or upload an outfit photograph directly.
              </p>
            </div>
          )}

          {busy && progress && (
            <div className='absolute inset-x-3 bottom-3 rounded-xl border studio-divider bg-white/95 p-3 backdrop-blur-xs'>
              <div className='mb-1.5 flex items-center justify-between text-xs'>
                <span className='font-medium text-[var(--studio-ink)]'>{progress.label}</span>
                <span className='font-mono text-[var(--studio-muted)]'>{progress.pct}%</span>
              </div>
              <div className='h-1.5 w-full overflow-hidden rounded-full bg-[var(--studio-stone)]'>
                <div
                  className='h-full rounded-full bg-[var(--studio-pine)] transition-all duration-300'
                  style={{ width: `${progress.pct}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Quality Warnings */}
        {analysis && analysis.quality_warnings.length > 0 && (
          <div className='space-y-1 border-l-2 border-amber-500 bg-amber-50/70 px-3 py-2 text-xs text-amber-950' role='alert'>
            <p className='font-semibold'>Image quality notice</p>
            {analysis.quality_warnings.map((w, i) => (
              <p key={`${w.code}-${i}`}>• {w.message}</p>
            ))}
          </div>
        )}

        {/* Capture Controls */}
        <div className='space-y-3'>
          <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
            <label className='flex items-center gap-2'>
              <span className='font-medium text-[var(--studio-muted)]'>Occasion</span>
              <select
                id='iot-occasion-select'
                value={occasion}
                onChange={e => setOccasion(e.target.value)}
                className='studio-btn-secondary px-2.5 py-1.5 text-xs'
              >
                {OCCASION_PRESETS.map(o => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </label>

            <label className='flex items-center gap-1.5 text-[var(--studio-muted)]'>
              <input
                id='iot-gemini-consent-checkbox'
                type='checkbox'
                checked={consentGemini}
                onChange={e => setConsentGemini(e.target.checked)}
                className='h-3.5 w-3.5 rounded accent-[var(--studio-pine)]'
              />
              Gemini multimodal style review
            </label>
          </div>

          <div className='flex flex-wrap gap-2'>
            <button
              id='iot-capture-outfit-btn'
              type='button'
              disabled={!selectedDevice || !selectedDevice.is_online || busy}
              onClick={() => void handleRemoteCapture()}
              className='studio-btn-primary flex-1 px-4 py-3 text-sm'
            >
              {busy ? 'Capturing & analyzing…' : 'Capture outfit'}
            </button>

            <button
              id='iot-upload-photo-btn'
              type='button'
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className='studio-btn-secondary px-4 py-3 text-sm'
            >
              Upload photo
            </button>

            {latestFrameUrl && (
              <button
                id='iot-retake-btn'
                type='button'
                disabled={busy}
                className='studio-btn-secondary px-3.5 py-3 text-sm'
                onClick={handleRetake}
              >
                Retake
              </button>
            )}
            <input
              ref={fileInputRef}
              type='file'
              accept='image/jpeg,image/png,image/webp'
              className='hidden'
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void handleDirectPhoto(f)
                e.target.value = ''
              }}
            />
          </div>
        </div>

        {/* Device Telemetry Footer */}
        <div className='flex flex-wrap items-center justify-between gap-2 border-t studio-divider pt-3 text-xs text-[var(--studio-muted)]'>
          {selectedDevice ? (
            <>
              <span>
                Last heartbeat:{' '}
                <strong className='text-[var(--studio-ink)]'>
                  {selectedDevice.last_heartbeat_age_s !== null
                    ? `${Math.round(selectedDevice.last_heartbeat_age_s)}s ago`
                    : 'Never'}
                </strong>
                {selectedDevice.wifi_rssi !== null && ` · RSSI ${selectedDevice.wifi_rssi} dBm`}
                {typeof selectedDevice.camera?.resolution === 'string' && ` · ${selectedDevice.camera.resolution}`}
              </span>
              <span>{isHttpsPage ? 'Authenticated HTTPS frame proxy' : 'Server-proxied frame (LAN-safe)'}</span>
            </>
          ) : (
            <span>Pair your ESP32-CAM or upload a photo to run Smart Fashion AI analysis.</span>
          )}
        </div>

        {(localError || serverError) && (
          <p className='border-l-2 border-red-600 bg-red-50/70 px-3 py-2 text-xs text-red-900' role='alert'>
            {localError || serverError}
          </p>
        )}
      </section>

      {/* Right Live AI Outfit Analysis Summary Panel (single-level editorial layout) */}
      <section className='studio-panel space-y-5 p-4 sm:p-5 lg:col-span-5'>
        <div className='flex items-center justify-between gap-2'>
          <h2 className='text-[0.95rem] font-semibold tracking-[-0.01em] text-[var(--studio-ink)]'>
            AI Outfit Analysis
          </h2>
          {analysis?.weights_status && (
            <span className='text-[11px] font-medium text-[var(--studio-muted)]'>
              {analysis.weights_status.inference_mode.replace(/_/g, ' ')}
            </span>
          )}
        </div>

        {!analysis ? (
          <div className='studio-frame p-6 text-center text-sm leading-relaxed text-[var(--studio-muted)]'>
            Capture an outfit or upload a photo to segment garments, extract the dominant colour palette, and rank compatible pieces from your wardrobe.
          </div>
        ) : (
          <div className='space-y-5'>
            {/* Detected Garments (flat hairline list — no nested boxes) */}
            <div className='space-y-2.5'>
              <p className='text-xs font-medium text-[var(--studio-muted)]'>Detected garments</p>
              {analysis.detected_items.length === 0 ? (
                <p className='text-sm text-[var(--studio-muted)]'>No garments isolated. Try retaking in brighter daylight.</p>
              ) : (
                <ul className='divide-y studio-divider border-y studio-divider'>
                  {analysis.detected_items.map(item => {
                    const confVal = item.confidence.category
                    return (
                      <li key={item.id} className='flex items-center justify-between gap-3 py-3'>
                        <div className='flex min-w-0 items-center gap-3'>
                          {item.crop_data_uri ? (
                            <img
                              src={item.crop_data_uri}
                              alt={item.label}
                              className='h-12 w-12 shrink-0 rounded-full border studio-divider object-cover'
                            />
                          ) : (
                            <span
                              className='h-12 w-12 shrink-0 rounded-full border studio-divider'
                              style={{ backgroundColor: item.color_hex }}
                            />
                          )}
                          <div className='min-w-0'>
                            <p className='truncate text-sm font-medium text-[var(--studio-ink)]'>{item.label}</p>
                            <p className='text-xs capitalize text-[var(--studio-muted)]'>
                              {item.category}
                              {item.uncertain ? ' · uncertain' : ''}
                            </p>
                          </div>
                        </div>
                        <span className='shrink-0 font-mono text-xs font-semibold text-emerald-700'>
                          {typeof confVal === 'number' ? `${Math.round(confVal * 100)}%` : 'Unscored'}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            {/* Dominant Colour Palette */}
            {analysis.color_palette && (
              <div className='space-y-2.5'>
                <div className='flex items-center justify-between text-xs'>
                  <span className='font-medium text-[var(--studio-muted)]'>Colour palette</span>
                  {analysis.color_palette.harmony_score !== null && (
                    <span className='font-medium text-[var(--studio-ink)]'>
                      {analysis.color_palette.harmony_score}/100 · {analysis.color_palette.scheme}
                    </span>
                  )}
                </div>
                <div className='flex items-center gap-2.5'>
                  {analysis.color_palette.dominant_colors.map((hex, i) => (
                    <span
                      key={`${hex}-${i}`}
                      title={hex}
                      className='h-8 w-8 rounded-full border studio-divider shadow-2xs'
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Gemini Style Advisor Snippet */}
            {analysis.style_feedback && (
              <div className='space-y-1.5 border-t studio-divider pt-4'>
                <div className='flex items-center justify-between gap-2'>
                  <p className='text-sm font-semibold text-[var(--studio-ink)]'>Gemini Style Advisor</p>
                  <span className='text-[11px] text-[var(--studio-muted)]'>
                    {analysis.style_feedback.provider === 'gemini_multimodal' ? 'Gemini Multimodal' : 'Local AI Fallback'}
                  </span>
                </div>
                <p className='text-sm leading-relaxed text-[var(--studio-muted)]'>{analysis.style_feedback.outfit_summary}</p>
              </div>
            )}

            <button
              id='iot-explore-recommendations-btn'
              type='button'
              onClick={onOpenAnalysisTab}
              className='studio-btn-primary w-full px-4 py-2.5 text-sm'
            >
              Explore recommendations
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
