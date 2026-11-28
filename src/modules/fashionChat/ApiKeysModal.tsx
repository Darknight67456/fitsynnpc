import { useEffect, useState } from 'react'
import {
  getApiKeysStatus,
  testApiKeys,
  updateApiKeys,
  type ApiKeysStatusResponse,
  type ApiKeysTestResponse,
} from './chatService'

interface ApiKeysModalProps {
  open: boolean
  onClose: () => void
  onSaved?: (status: ApiKeysStatusResponse) => void
}

/**
 * Secure server-side API Keys modal for Google Gemini (Gaya LLM) and SerpApi (Trend Radar).
 * Keys are sent directly over authenticated FastAPI PUT /api/v1/fashion/settings/keys and stored
 * ONLY in git-ignored `ai/service/.env` (0600) — never in browser localStorage or sessionStorage.
 */
export default function ApiKeysModal({ open, onClose, onSaved }: ApiKeysModalProps) {
  const [status, setStatus] = useState<ApiKeysStatusResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

  const [geminiKey, setGeminiKey] = useState('')
  const [showGemini, setShowGemini] = useState(false)
  const [geminiModel, setGeminiModel] = useState('gemini-3.5-flash')

  const [serpKey, setSerpKey] = useState('')
  const [showSerp, setShowSerp] = useState(false)
  const [refreshTrends, setRefreshTrends] = useState(true)

  const [fashnKey, setFashnKey] = useState('')
  const [showFashn, setShowFashn] = useState(false)
  const [tryonProvider, setTryonProvider] = useState<'auto' | 'catvton' | 'fashn'>('auto')

  const [adminKey, setAdminKey] = useState('')
  const [testResult, setTestResult] = useState<ApiKeysTestResponse | null>(null)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    Promise.resolve().then(() => {
      if (cancelled) return
      setLoading(true)
      setFeedback(null)
      setTestResult(null)
    })
    getApiKeysStatus()
      .then(res => {
        if (cancelled) return
        setStatus(res)
        setGeminiModel(res.gemini_model || 'gemini-3.5-flash')
        setTryonProvider(res.tryon_provider || 'auto')
        setLoading(false)
      })
      .catch(err => {
        if (cancelled) return
        setFeedback({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Could not load server key status.',
        })
        setLoading(false)
      })

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open) return null

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setFeedback(null)
    setTestResult(null)
    try {
      const next = await updateApiKeys(
        {
          gemini_api_key: geminiKey.trim() || null,
          gemini_model: geminiModel,
          serpapi_key: serpKey.trim() || null,
          fashn_api_key: fashnKey.trim() || null,
          tryon_provider: tryonProvider,
          refresh_trends: Boolean(serpKey.trim() && refreshTrends),
        },
        adminKey
      )
      setStatus(next)
      setGeminiKey('')
      setSerpKey('')
      setFashnKey('')
      setFeedback({
        tone: 'ok',
        text: next.trends_refreshed
          ? 'API keys saved to server and Malaysian Trend Radar refreshed.'
          : 'API keys saved securely to server (ai/service/.env).',
      })
      onSaved?.(next)
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not save API keys.',
      })
    } finally {
      setSaving(false)
    }
  }

  async function handleClear(provider: 'gemini' | 'serpapi' | 'fashn') {
    setSaving(true)
    setFeedback(null)
    try {
      const next = await updateApiKeys(
        provider === 'gemini'
          ? { clear_gemini_api_key: true }
          : provider === 'serpapi'
            ? { clear_serpapi_key: true }
            : { clear_fashn_api_key: true },
        adminKey
      )
      setStatus(next)
      setFeedback({
        tone: 'ok',
        text:
          provider === 'gemini'
            ? 'Gemini API key cleared from server.'
            : provider === 'serpapi'
              ? 'SerpApi key cleared from server.'
              : 'FASHN.ai API key cleared from server.',
      })
      onSaved?.(next)
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not clear key.',
      })
    } finally {
      setSaving(false)
    }
  }

  async function handleTest() {
    setTesting(true)
    setFeedback(null)
    try {
      const res = await testApiKeys()
      setTestResult(res)
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not test keys.',
      })
    } finally {
      setTesting(false)
    }
  }

  const models = status?.available_gemini_models ?? [
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
  ]

  return (
    <div
      className='fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4'
      onClick={onClose}
    >
      <div
        role='dialog'
        aria-modal='true'
        aria-labelledby='api-keys-modal-title'
        className='studio-panel w-full max-w-lg overflow-hidden bg-white'
        onClick={e => e.stopPropagation()}
      >
        <div className='flex items-center justify-between border-b border-[var(--studio-hairline)] px-5 py-4'>
          <div>
            <h2
              id='api-keys-modal-title'
              className='text-base font-semibold tracking-tight text-[var(--studio-ink)]'
            >
              AI &amp; Trend Radar API Keys
            </h2>
            <p className='text-xs text-[var(--studio-muted)]'>
              Saved server-side only in git-ignored <code className='font-mono'>ai/service/.env</code>.
            </p>
          </div>
          <button
            type='button'
            onClick={onClose}
            className='rounded-lg px-2.5 py-1 text-xs font-medium text-[var(--studio-muted)] hover:bg-[var(--studio-canvas)] hover:text-[var(--studio-ink)]'
          >
            Close
          </button>
        </div>

        <form onSubmit={e => void handleSave(e)} className='max-h-[80vh] space-y-5 overflow-y-auto px-5 py-4'>
          {loading && <p className='text-xs text-[var(--studio-muted)]'>Checking server status…</p>}

          {/* Section 1: Google Gemini LLM */}
          <div className='space-y-3 border-b border-[var(--studio-hairline)] pb-4'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <p className='text-sm font-semibold text-[var(--studio-ink)]'>Google Gemini LLM (Gaya)</p>
                <p className='text-[11px] text-[var(--studio-muted)]'>
                  Powers Gaya explanations, multimodal photo review, and weekly Trend Radar summaries.
                </p>
              </div>
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                  status?.gemini_configured
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-[var(--studio-hairline)] bg-[var(--studio-canvas)] text-[var(--studio-muted)]'
                }`}
              >
                {status?.gemini_configured ? `Configured ${status.gemini_masked ?? ''}` : 'Not set'}
              </span>
            </div>

            <div className='space-y-1.5'>
              <label htmlFor='input-gemini-key' className='block text-xs font-medium text-[var(--studio-ink)]'>
                GEMINI_API_KEY
              </label>
              <div className='flex gap-2'>
                <input
                  id='input-gemini-key'
                  type={showGemini ? 'text' : 'password'}
                  autoComplete='off'
                  spellCheck={false}
                  value={geminiKey}
                  onChange={e => setGeminiKey(e.target.value)}
                  placeholder={status?.gemini_configured ? 'Enter new key to replace existing…' : 'AIzaSy…'}
                  className='min-w-0 flex-1 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-2 font-mono text-xs text-[var(--studio-ink)] focus:bg-white'
                />
                <button
                  type='button'
                  onClick={() => setShowGemini(s => !s)}
                  className='studio-btn-secondary px-3 py-2 text-xs'
                >
                  {showGemini ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div className='flex items-center gap-2'>
                <label htmlFor='select-gemini-model' className='text-xs font-medium text-[var(--studio-ink)]'>
                  Model
                </label>
                <select
                  id='select-gemini-model'
                  value={geminiModel}
                  onChange={e => setGeminiModel(e.target.value)}
                  className='rounded-lg border border-[var(--studio-hairline)] bg-white px-2.5 py-1.5 font-mono text-xs text-[var(--studio-ink)]'
                >
                  {models.map(m => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              {status?.gemini_configured && (
                <button
                  type='button'
                  disabled={saving}
                  onClick={() => void handleClear('gemini')}
                  className='text-xs font-medium text-rose-700 underline underline-offset-2 hover:text-rose-900'
                >
                  Clear Gemini key
                </button>
              )}
            </div>
          </div>

          {/* Section 2: SerpApi Trend Radar */}
          <div className='space-y-3 border-b border-[var(--studio-hairline)] pb-4'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <p className='text-sm font-semibold text-[var(--studio-ink)]'>SerpApi (Malaysian Trend Radar)</p>
                <p className='text-[11px] text-[var(--studio-muted)]'>
                  Fetches Google Trends Malaysia (`geo=MY`, 250 free searches/month).
                </p>
              </div>
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                  status?.serpapi_configured
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-[var(--studio-hairline)] bg-[var(--studio-canvas)] text-[var(--studio-muted)]'
                }`}
              >
                {status?.serpapi_configured ? `Configured ${status.serpapi_masked ?? ''}` : 'Not set'}
              </span>
            </div>

            <div className='space-y-1.5'>
              <label htmlFor='input-serpapi-key' className='block text-xs font-medium text-[var(--studio-ink)]'>
                SERPAPI_KEY
              </label>
              <div className='flex gap-2'>
                <input
                  id='input-serpapi-key'
                  type={showSerp ? 'text' : 'password'}
                  autoComplete='off'
                  spellCheck={false}
                  value={serpKey}
                  onChange={e => setSerpKey(e.target.value)}
                  placeholder={status?.serpapi_configured ? 'Enter new key to replace existing…' : 'Your SerpApi private key…'}
                  className='min-w-0 flex-1 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-2 font-mono text-xs text-[var(--studio-ink)] focus:bg-white'
                />
                <button
                  type='button'
                  onClick={() => setShowSerp(s => !s)}
                  className='studio-btn-secondary px-3 py-2 text-xs'
                >
                  {showSerp ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            <div className='flex flex-wrap items-center justify-between gap-2'>
              <label className='flex cursor-pointer items-center gap-2 text-xs text-[var(--studio-ink)]'>
                <input
                  type='checkbox'
                  checked={refreshTrends}
                  onChange={e => setRefreshTrends(e.target.checked)}
                  className='h-4 w-4 accent-[var(--studio-pine)]'
                />
                <span>Refresh Malaysian Trend Radar after saving</span>
              </label>

              {status?.serpapi_configured && (
                <button
                  type='button'
                  disabled={saving}
                  onClick={() => void handleClear('serpapi')}
                  className='text-xs font-medium text-rose-700 underline underline-offset-2 hover:text-rose-900'
                >
                  Clear SerpApi key
                </button>
              )}
            </div>
          </div>

          {/* Section 3: FASHN.ai Premium Try-On */}
          <div className='space-y-3 border-b border-[var(--studio-hairline)] pb-4'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <p className='text-sm font-semibold text-[var(--studio-ink)]'>FASHN.ai (Premium Try-On tryon-v1.6)</p>
                <p className='text-[11px] text-[var(--studio-muted)]'>
                  Optional second VTON engine alongside free CatVTON. Test uses <code className='font-mono'>/v1/credits</code> (0 credits).
                </p>
              </div>
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                  status?.fashn_configured
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-[var(--studio-hairline)] bg-[var(--studio-canvas)] text-[var(--studio-muted)]'
                }`}
              >
                {status?.fashn_configured ? `Configured ${status.fashn_masked ?? ''}` : 'Not set'}
              </span>
            </div>

            <div className='space-y-1.5'>
              <label htmlFor='input-fashn-key' className='block text-xs font-medium text-[var(--studio-ink)]'>
                FASHN_API_KEY
              </label>
              <div className='flex gap-2'>
                <input
                  id='input-fashn-key'
                  type={showFashn ? 'text' : 'password'}
                  autoComplete='off'
                  spellCheck={false}
                  value={fashnKey}
                  onChange={e => setFashnKey(e.target.value)}
                  placeholder={status?.fashn_configured ? 'Enter new key to replace existing…' : 'fa-…'}
                  className='min-w-0 flex-1 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-2 font-mono text-xs text-[var(--studio-ink)] focus:bg-white'
                />
                <button
                  type='button'
                  onClick={() => setShowFashn(s => !s)}
                  className='studio-btn-secondary px-3 py-2 text-xs'
                >
                  {showFashn ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div className='flex items-center gap-2'>
                <label htmlFor='select-tryon-provider' className='text-xs font-medium text-[var(--studio-ink)]'>
                  Default engine
                </label>
                <select
                  id='select-tryon-provider'
                  value={tryonProvider}
                  onChange={e => setTryonProvider(e.target.value as 'auto' | 'catvton' | 'fashn')}
                  className='rounded-lg border border-[var(--studio-hairline)] bg-white px-2.5 py-1.5 font-mono text-xs text-[var(--studio-ink)]'
                >
                  <option value='auto'>auto (CatVTON + FASHN fallback)</option>
                  <option value='catvton'>catvton (free self-hosted)</option>
                  <option value='fashn'>fashn (tryon-v1.6 premium)</option>
                </select>
              </div>

              {status?.fashn_configured && (
                <button
                  type='button'
                  disabled={saving}
                  onClick={() => void handleClear('fashn')}
                  className='text-xs font-medium text-rose-700 underline underline-offset-2 hover:text-rose-900'
                >
                  Clear FASHN key
                </button>
              )}
            </div>
          </div>

          {/* Optional Admin Key input when server sets FITSYNC_ADMIN_KEY */}
          {status?.requires_admin_key && (
            <div className='space-y-1.5'>
              <label htmlFor='input-admin-key' className='block text-xs font-medium text-[var(--studio-ink)]'>
                Server Admin Key (<code className='font-mono'>X-Admin-Key</code>)
              </label>
              <input
                id='input-admin-key'
                type='password'
                autoComplete='off'
                value={adminKey}
                onChange={e => setAdminKey(e.target.value)}
                placeholder='Required to modify keys on this server'
                className='w-full rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-2 font-mono text-xs text-[var(--studio-ink)] focus:bg-white'
              />
            </div>
          )}

          {/* Live Test Output */}
          {testResult && (
            <div className='space-y-1.5 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] p-3 text-xs'>
              <p className={testResult.gemini.ok ? 'text-emerald-800' : 'text-[var(--studio-muted)]'}>
                <strong>Gemini:</strong> {testResult.gemini.message}
              </p>
              <p className={testResult.serpapi.ok ? 'text-emerald-800' : 'text-[var(--studio-muted)]'}>
                <strong>SerpApi:</strong> {testResult.serpapi.message}
              </p>
              {testResult.fashn && (
                <p className={testResult.fashn.ok ? 'text-emerald-800' : 'text-[var(--studio-muted)]'}>
                  <strong>FASHN.ai:</strong> {testResult.fashn.message}
                </p>
              )}
            </div>
          )}

          {feedback && (
            <p
              role='status'
              className={`rounded-lg border px-3 py-2 text-xs ${
                feedback.tone === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {feedback.text}
            </p>
          )}

          <div className='flex flex-wrap items-center justify-between gap-2 pt-1'>
            <button
              type='button'
              disabled={testing || saving}
              onClick={() => void handleTest()}
              className='studio-btn-secondary px-3.5 py-2 text-xs'
            >
              {testing ? 'Testing…' : 'Test Keys'}
            </button>

            <div className='flex gap-2'>
              <button type='button' onClick={onClose} className='studio-btn-secondary px-3.5 py-2 text-xs'>
                Cancel
              </button>
              <button
                id='btn-save-api-keys'
                type='submit'
                disabled={saving}
                className='studio-btn-primary px-4 py-2 text-xs'
              >
                {saving ? 'Saving…' : 'Save to Server'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
