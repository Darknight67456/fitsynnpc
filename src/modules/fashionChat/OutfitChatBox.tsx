import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import SidePanel from '../../components/SidePanel'
import { useAuth } from '../../lib/auth'
import type { ClothingItem } from '../../types'
import type { FashionAnalysisResponse } from '../fashionAnalysis/fashionService'
import {
  sendOutfitChatMessage,
  type ChatMessageTurn,
  type ChatRecommendedItem,
  type FallbackReason,
  type OutfitChatResponse,
  type SuitabilityCriterion,
  type SuitabilityVerdict,
  type TrendVisualItem,
} from './chatService'
import { GAYA_STRINGS, type GayaLangPref, type GayaUiLang } from './gayaStrings'
import GayaAvatar from './GayaAvatar'
import TrendRadarCard from './TrendRadarCard'

const GEMINI_PREF_KEY = 'fitsync.gaya.useGemini'

interface ChatThreadEntry {
  id: string
  role: 'user' | 'assistant'
  content: string
  response?: OutfitChatResponse
}

interface OutfitChatBoxProps {
  open: boolean
  onClose: () => void
  worn: ClothingItem[]
  analysis: FashionAnalysisResponse | null
  byId: Map<string, ClothingItem>
  thumbOf: (item: ClothingItem) => string | null
  onTryOnItem: (item: ClothingItem) => void
  onWearIn3D: (item: ClothingItem) => void
  langPref: GayaLangPref
  onLangPrefChange: (pref: GayaLangPref) => void
  uiLang: GayaUiLang
  onResolvedLang: (lang: GayaUiLang) => void
  pendingPrompt: string | null
  onPendingPromptConsumed: () => void
}

const STORAGE_PREFIX = 'fitsync.gaya.chat.v1.'
const LANG_OPTIONS: { id: GayaLangPref; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'ms', label: 'BM' },
  { id: 'en', label: 'EN' },
]

function verdictTone(verdict: SuitabilityVerdict): string {
  switch (verdict) {
    case 'suitable':
      return 'bg-emerald-50 text-emerald-900 border-emerald-200'
    case 'needs_adjustment':
      return 'bg-amber-50 text-amber-900 border-amber-200'
    case 'not_suitable':
      return 'bg-rose-50 text-rose-900 border-rose-200'
    default:
      return 'bg-stone-100 text-[var(--studio-ink)] border-[var(--studio-hairline)]'
  }
}

function criterionDot(status: SuitabilityCriterion['status']): string {
  if (status === 'pass') return 'bg-emerald-600'
  if (status === 'caution') return 'bg-amber-500'
  return 'bg-rose-600'
}

function loadThread(key: string): ChatThreadEntry[] {
  try {
    const raw = sessionStorage.getItem(key)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? (parsed as ChatThreadEntry[]) : []
  } catch {
    return []
  }
}

export default function OutfitChatBox({
  open,
  onClose,
  worn,
  analysis,
  byId,
  thumbOf,
  onTryOnItem,
  onWearIn3D,
  langPref,
  onLangPrefChange,
  uiLang,
  onResolvedLang,
  pendingPrompt,
  onPendingPromptConsumed,
}: OutfitChatBoxProps) {
  const { user } = useAuth()
  const storageKey = user?.id ? `${STORAGE_PREFIX}${user.id}` : null
  const t = GAYA_STRINGS[uiLang]

  const [drawerTab, setDrawerTab] = useState<'chat' | 'trends'>('chat')
  const [entries, setEntries] = useState<ChatThreadEntry[]>(() =>
    storageKey ? loadThread(storageKey) : []
  )
  const [input, setInput] = useState('')
  // Gaya answers with Gemini by default; the user can switch to local-only answers (choice is remembered).
  const [consentGemini, setConsentGeminiState] = useState(() => {
    try {
      return localStorage.getItem(GEMINI_PREF_KEY) !== 'off'
    } catch {
      return true
    }
  })
  const setConsentGemini = (on: boolean) => {
    setConsentGeminiState(on)
    try {
      localStorage.setItem(GEMINI_PREF_KEY, on ? 'on' : 'off')
    } catch {
      // Storage blocked: the choice applies for this visit only.
    }
  }
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const endRef = useRef<HTMLDivElement | null>(null)
  const prevStorageKeyRef = useRef<string | null>(storageKey)
  const entriesRef = useRef<ChatThreadEntry[]>(entries)

  useEffect(() => {
    entriesRef.current = entries
  }, [entries])

  // A different user (or logout) must never see the previous user's thread.
  useEffect(() => {
    if (prevStorageKeyRef.current === storageKey) return
    const oldKey = prevStorageKeyRef.current
    prevStorageKeyRef.current = storageKey
    if (!storageKey) {
      if (oldKey) {
        try {
          sessionStorage.removeItem(oldKey)
        } catch {
          // Storage blocked: nothing was stored to remove.
        }
      }
      Promise.resolve().then(() => setEntries([]))
    } else {
      const next = loadThread(storageKey)
      Promise.resolve().then(() => setEntries(next))
    }
  }, [storageKey])

  useEffect(() => {
    if (!storageKey) return
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(entries.slice(-16)))
    } catch {
      // Over quota or blocked: the thread still lives in memory for this visit.
    }
  }, [entries, storageKey])

  useEffect(() => {
    if (open && drawerTab === 'chat') {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      endRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'end' })
    }
  }, [entries, open, sending, drawerTab])

  const activeOutfitIds = useMemo(() => worn.map(i => i.id), [worn])
  const contextLabel = useMemo(() => {
    if (worn.length > 0) {
      return uiLang === 'ms'
        ? `Pakaian 3D · ${worn.length} item`
        : `3D Outfit · ${worn.length} ${worn.length === 1 ? 'item' : 'items'}`
    }
    if (analysis) {
      return uiLang === 'ms'
        ? `Tangkapan webcam · ${analysis.detected_items.length} dikesan`
        : `Webcam capture · ${analysis.detected_items.length} detected`
    }
    return uiLang === 'ms'
      ? 'Tiada pakaian aktif · Mod cadangan'
      : 'No active outfit · Recommendation mode'
  }, [worn.length, analysis, uiLang])

  const fallbackHint = useCallback(
    (reason: FallbackReason | null): string | null => {
      switch (reason) {
        case 'timeout':
          return t.fallbackTimeout
        case 'rate_limited':
          return t.fallbackRateLimited
        case 'error':
          return t.fallbackUnavailable
        case 'no_api_key':
          return t.fallbackNoKey
        default:
          return null
      }
    },
    [t]
  )

  function resolveItem(rec: ChatRecommendedItem): ClothingItem {
    const existing = byId.get(rec.item_id)
    if (existing) return existing
    return {
      id: rec.item_id,
      user_id: rec.source === 'catalog' ? 'demo-catalog' : user?.id ?? '',
      name: rec.name,
      image_url: rec.image_url ?? '',
      category: (rec.category as ClothingItem['category']) || 'top',
      color: rec.color || '#808080',
      pattern: 'solid',
      fabric: null,
      season: 'all',
      formality: 3,
      formality_levels: null,
      tags: rec.source === 'catalog' ? ['demo-catalog'] : [],
      wear_count: 0,
      last_worn_at: null,
    }
  }

  const sessionId = analysis?.session_id ?? null

  const handleSend = useCallback(
    async (textOverride?: string) => {
      const text = (textOverride ?? input).trim()
      if (!text || sending) return
      setDrawerTab('chat')
      setError('')
      setInput('')

      const historyPayload: ChatMessageTurn[] = entriesRef.current.slice(-8).map(e => ({
        role: e.role,
        content: e.content.slice(0, 1000),
      }))

      const userEntry: ChatThreadEntry = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
      }
      setEntries(prev => [...prev, userEntry])
      setSending(true)

      try {
        const res = await sendOutfitChatMessage({
          message: text,
          history: historyPayload,
          session_id: sessionId,
          active_outfit_ids: activeOutfitIds,
          user_consent_gemini: consentGemini,
          language: langPref,
        })
        onResolvedLang(res.language)
        const assistantEntry: ChatThreadEntry = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          response: res,
        }
        setEntries(prev => [...prev, assistantEntry])
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : t.fallbackUnavailable)
      } finally {
        setSending(false)
      }
    },
    [input, sending, sessionId, activeOutfitIds, consentGemini, langPref, onResolvedLang, t.fallbackUnavailable]
  )

  // A prompt handed over from Trend Radar is sent once, as soon as the drawer opens.
  useEffect(() => {
    if (!open || !pendingPrompt) return
    const q = pendingPrompt
    onPendingPromptConsumed()
    Promise.resolve().then(() => {
      void handleSend(q)
    })
  }, [open, pendingPrompt, onPendingPromptConsumed, handleSend])

  function handleClear() {
    setEntries([])
    setError('')
    if (storageKey) {
      try {
        sessionStorage.removeItem(storageKey)
      } catch {
        // Storage blocked: the in-memory thread is already cleared.
      }
    }
  }

  function resolveTrendItem(it: TrendVisualItem): ClothingItem {
    const existing = byId.get(it.id)
    if (existing) return existing
    const rawCat = (it.category || 'top').toLowerCase()
    const validCat: ClothingItem['category'] =
      rawCat === 'bottom' ||
      rawCat === 'dress' ||
      rawCat === 'outerwear' ||
      rawCat === 'shoes' ||
      rawCat === 'accessory'
        ? rawCat
        : rawCat === 'one-piece'
          ? 'dress'
          : rawCat === 'bag'
            ? 'accessory'
            : 'top'
    return {
      id: it.id,
      user_id: it.source === 'catalog' ? 'demo-catalog' : user?.id ?? '',
      name: uiLang === 'ms' ? it.name_ms || it.name_en : it.name_en,
      image_url: it.thumb_url ?? '',
      category: validCat,
      color: it.color_hex || '#808080',
      pattern: 'solid',
      fabric: null,
      season: 'all',
      formality: 3,
      formality_levels: null,
      tags: it.source === 'catalog' ? ['demo-catalog'] : [],
      wear_count: 0,
      last_worn_at: null,
    }
  }

  function handleSelectTrendKeyword(keyword: string) {
    const prompt = t.trendPromptForKeyword(keyword)
    setDrawerTab('chat')
    void handleSend(prompt)
  }

  function handleAskTrendPrompt(prompt: string) {
    setDrawerTab('chat')
    void handleSend(prompt)
  }

  function handleTryOnTrendItem(it: TrendVisualItem) {
    onTryOnItem(resolveTrendItem(it))
    onClose()
  }

  function handleSaveTrendItem(it: TrendVisualItem) {
    onWearIn3D(resolveTrendItem(it))
  }

  return (
    <SidePanel
      open={open}
      title='Gaya'
      header={
        <div className='flex min-w-0 items-center gap-3'>
          <GayaAvatar size={40} status={consentGemini ? 'online' : 'offline'} />
          <div className='min-w-0'>
            <h2 className='truncate text-base font-bold leading-tight text-[var(--studio-ink)]'>
              Gaya
            </h2>
            <p className='truncate text-xs text-[var(--studio-muted)]'>
              {t.subtitle} ·{' '}
              <span className='font-medium text-[var(--studio-ink)]'>
                {consentGemini ? t.providerGemini : t.providerLocal}
              </span>
            </p>
          </div>
        </div>
      }
      onClose={onClose}
      width='md:w-[440px]'
      footer={
        drawerTab === 'chat' ? (
          <form
            onSubmit={e => {
              e.preventDefault()
              void handleSend()
            }}
            className='space-y-2'
          >
            <div className='flex items-center gap-2'>
              <input
                id='gaya-chat-input'
                type='text'
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder={t.inputPlaceholder}
                aria-label={t.inputPlaceholder}
                maxLength={1000}
                className='min-w-0 flex-1 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3.5 py-2.5 text-sm text-[var(--studio-ink)] placeholder:text-[var(--studio-muted)] focus:bg-white'
              />
              <button
                id='gaya-chat-send'
                type='submit'
                disabled={sending || !input.trim()}
                aria-label={sending ? t.sendingLabel : undefined}
                className='studio-btn-primary shrink-0 px-4 py-2.5 text-sm'
              >
                {sending ? '…' : t.send}
              </button>
            </div>
            <p className='text-[11px] leading-snug text-[var(--studio-muted)]'>{t.disclaimer}</p>
          </form>
        ) : undefined
      }
    >
      <div className='flex flex-col space-y-4'>
        <div className='space-y-2.5 border-b border-[var(--studio-hairline)] pb-3.5'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-xs font-medium text-[var(--studio-ink)]'>{contextLabel}</p>

            <div
              className='inline-flex rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] p-0.5'
              role='group'
              aria-label='Gaya language'
            >
              {LANG_OPTIONS.map(opt => {
                const active = langPref === opt.id
                return (
                  <button
                    key={opt.id}
                    type='button'
                    onClick={() => onLangPrefChange(opt.id)}
                    aria-pressed={active}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-[var(--studio-pine)] text-white'
                        : 'text-[var(--studio-muted)] hover:text-[var(--studio-ink)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className='flex items-center justify-between gap-2'>
            <div className='inline-flex gap-1.5' role='tablist' aria-label='Gaya drawer sections'>
              <button
                type='button'
                role='tab'
                aria-selected={drawerTab === 'chat'}
                onClick={() => setDrawerTab('chat')}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  drawerTab === 'chat'
                    ? 'bg-[var(--studio-pine)] text-white'
                    : 'bg-[var(--studio-stone)] text-[var(--studio-ink)] hover:bg-[var(--studio-stone-hover)]'
                }`}
              >
                {t.tabChat}
              </button>
              <button
                type='button'
                role='tab'
                aria-selected={drawerTab === 'trends'}
                onClick={() => setDrawerTab('trends')}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  drawerTab === 'trends'
                    ? 'bg-[var(--studio-pine)] text-white'
                    : 'bg-[var(--studio-stone)] text-[var(--studio-ink)] hover:bg-[var(--studio-stone-hover)]'
                }`}
              >
                {t.tabTrends}
              </button>
            </div>

            {drawerTab === 'chat' && entries.length > 0 && (
              <button
                type='button'
                onClick={handleClear}
                className='text-xs font-medium text-[var(--studio-muted)] underline-offset-2 hover:text-[var(--studio-ink)] hover:underline'
              >
                {t.clearChat}
              </button>
            )}
          </div>

          {drawerTab === 'chat' && (
            <>
              <label className='flex cursor-pointer items-center justify-between gap-3 rounded-lg bg-[var(--studio-canvas)] px-3 py-2 text-xs'>
                <span className='font-medium text-[var(--studio-ink)]'>
                  {analysis ? t.geminiToggleWithPhoto : t.geminiToggleTextOnly}
                </span>
                <input
                  type='checkbox'
                  checked={consentGemini}
                  onChange={e => setConsentGemini(e.target.checked)}
                  className='h-4 w-4 accent-[var(--studio-pine)]'
                />
              </label>

              {consentGemini && (
                <p className='text-[11px] leading-relaxed text-[var(--studio-muted)]'>{t.pdpaNotice}</p>
              )}
            </>
          )}
        </div>

        {drawerTab === 'trends' && (
          <TrendRadarCard
            lang={uiLang}
            compact
            onSelectKeyword={handleSelectTrendKeyword}
            onTryOnItem={handleTryOnTrendItem}
            onSaveItem={handleSaveTrendItem}
            onAskGayaPrompt={handleAskTrendPrompt}
          />
        )}

        {drawerTab === 'chat' && (
          <>
            {entries.length === 0 && (
              <div className='space-y-3.5 py-1'>
                <div className='flex items-start gap-2.5'>
                  <GayaAvatar size={28} />
                  <div className='min-w-0 flex-1 space-y-1'>
                    <p className='text-sm font-medium leading-snug text-[var(--studio-ink)]'>
                      {t.greetingTitle}
                    </p>
                    <p className='text-xs leading-relaxed text-[var(--studio-muted)]'>
                      {t.greetingBody}
                    </p>
                  </div>
                </div>

                <div className='space-y-1.5 pl-[38px]'>
                  <p className='text-xs font-medium text-[var(--studio-muted)]'>
                    {t.quickPromptsHeading}
                  </p>
                  <div className='flex flex-wrap gap-1.5'>
                    {t.quickPrompts.map(prompt => (
                      <button
                        key={prompt}
                        type='button'
                        disabled={sending}
                        onClick={() => void handleSend(prompt)}
                        className='rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-1.5 text-left text-xs text-[var(--studio-ink)] transition hover:bg-[var(--studio-stone)]'
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className='space-y-4' role='log' aria-live='polite' aria-relevant='additions'>
              {entries.map((entry, idx) => {
                if (entry.role === 'user') {
                  return (
                    <div key={entry.id} className='flex justify-end'>
                      <div className='max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--studio-pine)] px-3.5 py-2.5 text-sm leading-relaxed text-white'>
                        {entry.content}
                      </div>
                    </div>
                  )
                }

                const res = entry.response
                const msgStrings = res ? GAYA_STRINGS[res.language] : t
                const hint = res ? fallbackHint(res.fallback_reason) : null
                const swapByItemId = new Map((res?.swaps ?? []).map(s => [s.suggested_item_id, s]))
                const isFirstInAssistantGroup = idx === 0 || entries[idx - 1]?.role !== 'assistant'

                return (
                  <div
                    key={entry.id}
                    className='flex items-start gap-2.5 border-b border-[var(--studio-hairline)] pb-4 last:border-b-0'
                  >
                    {isFirstInAssistantGroup ? (
                      <GayaAvatar size={28} />
                    ) : (
                      <span className='w-7 shrink-0' aria-hidden='true' />
                    )}
                    <div className='min-w-0 flex-1 space-y-3'>
                    {res && (
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <div className='flex items-center gap-2'>
                          <span
                            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${verdictTone(res.verdict)}`}
                          >
                            {res.verdict_label}
                          </span>
                          {res.suitability_score !== null && (
                            <span className='font-mono text-xs font-semibold text-[var(--studio-ink)]'>
                              {res.suitability_score}/100
                            </span>
                          )}
                        </div>
                        <span className='text-[11px] text-[var(--studio-muted)]'>
                          {res.provider === 'rule_based_fallback'
                            ? msgStrings.providerLocal
                            : msgStrings.providerGemini}
                        </span>
                      </div>
                    )}

                    <p className='text-sm leading-relaxed text-[var(--studio-ink)]'>{entry.content}</p>

                    {res && res.criteria.length > 0 && (
                      <div className='divide-y divide-[var(--studio-hairline)] border-y border-[var(--studio-hairline)]'>
                        {res.criteria.map(c => (
                          <div key={c.aspect} className='flex items-start gap-2.5 py-2 text-xs'>
                            <span
                              className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${criterionDot(c.status)}`}
                              aria-hidden='true'
                            />
                            <div className='min-w-0'>
                              <span className='font-semibold text-[var(--studio-ink)]'>
                                {msgStrings.criteriaLabels[c.aspect]}
                                {' · '}
                                {msgStrings.criteriaStatus[c.status]}:{' '}
                              </span>
                              <span className='text-[var(--studio-muted)]'>{c.note}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Trend notes are informational; they never change the verdict. */}
                    {res && res.trend_notes && res.trend_notes.length > 0 && (
                      <div className='space-y-2'>
                        {res.trend_notes.map(tn => (
                          <div
                            key={tn.keyword}
                            className='space-y-1.5 rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-2.5 py-2 text-[11px] text-[var(--studio-muted)]'
                          >
                            <p>
                              <strong className='text-[var(--studio-ink)]'>
                                {msgStrings.trendLabels[tn.label]}
                              </strong>{' '}
                              {tn.note}
                            </p>
                            {tn.wardrobe_items && tn.wardrobe_items.length > 0 && (
                              <div className='flex flex-wrap gap-1.5 pt-0.5'>
                                {tn.wardrobe_items.map(wItem => {
                                  const wLabel =
                                    res.language === 'ms'
                                      ? wItem.name_ms || wItem.name_en
                                      : wItem.name_en
                                  return (
                                    <button
                                      key={wItem.id}
                                      type='button'
                                      onClick={() =>
                                        wItem.tryon_supported
                                          ? handleTryOnTrendItem(wItem)
                                          : handleSaveTrendItem(wItem)
                                      }
                                      className='inline-flex items-center gap-1.5 rounded-md border border-[var(--studio-hairline)] bg-white px-2 py-1 text-[11px] font-medium text-[var(--studio-ink)] transition hover:bg-[var(--studio-stone)]'
                                    >
                                      {wItem.thumb_url && (
                                        <img
                                          src={wItem.thumb_url}
                                          alt={wLabel}
                                          className='h-4 w-4 rounded object-cover'
                                        />
                                      )}
                                      <span className='max-w-[140px] truncate'>{wLabel}</span>
                                      <span className='text-[10px] text-[var(--studio-pine)]'>
                                        · {wItem.tryon_supported ? msgStrings.tryOn : msgStrings.wearIn3D}
                                      </span>
                                    </button>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {res && res.recommended_items.length > 0 && (
                      <div className='space-y-2'>
                        <p className='text-xs font-medium text-[var(--studio-muted)]'>
                          {res.swaps.length > 0 ? msgStrings.swapsHeading : msgStrings.picksHeading}
                        </p>
                        <div className='flex gap-2.5 overflow-x-auto pb-1'>
                          {res.recommended_items.map(rec => {
                            const clothing = resolveItem(rec)
                            const thumb = thumbOf(clothing) ?? rec.image_url
                            const swap = swapByItemId.get(rec.item_id)
                            return (
                              <div
                                key={rec.item_id}
                                className='flex w-[196px] shrink-0 flex-col justify-between gap-2.5 rounded-xl border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] p-2.5'
                              >
                                <div className='space-y-2'>
                                  <div className='flex items-center gap-2.5'>
                                    {thumb ? (
                                      <img
                                        src={thumb}
                                        alt={''}
                                        className='h-12 w-10 shrink-0 rounded-md border border-[var(--studio-hairline)] bg-white object-cover'
                                      />
                                    ) : (
                                      <span
                                        className='h-12 w-10 shrink-0 rounded-md border border-[var(--studio-hairline)]'
                                        style={{ backgroundColor: rec.color }}
                                      />
                                    )}
                                    <div className='min-w-0'>
                                      <p className='truncate text-xs font-semibold text-[var(--studio-ink)]'>
                                        {rec.name}
                                      </p>
                                      <p className='text-[11px] capitalize text-[var(--studio-muted)]'>
                                        {rec.category} ·{' '}
                                        {rec.source === 'catalog'
                                          ? msgStrings.catalogSource
                                          : msgStrings.wardrobeSource}
                                      </p>
                                    </div>
                                  </div>
                                  <p className='line-clamp-2 text-[11px] leading-snug text-[var(--studio-muted)]'>
                                    {swap ? `${swap.replace_category}: ${swap.reason}` : rec.reason}
                                  </p>
                                </div>

                                <div className='flex gap-1.5'>
                                  {['shoes', 'bag', 'accessory'].includes(rec.category.toLowerCase()) ? (
                                    <button
                                      type='button'
                                      onClick={() => {
                                        onWearIn3D(clothing)
                                        onClose()
                                      }}
                                      className='studio-btn-secondary flex-1 px-2.5 py-1.5 text-xs'
                                    >
                                      {msgStrings.wearIn3D}
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        type='button'
                                        onClick={() => {
                                          onTryOnItem(clothing)
                                          onClose()
                                        }}
                                        className='studio-btn-primary flex-1 px-2.5 py-1.5 text-xs'
                                      >
                                        {msgStrings.tryOn}
                                      </button>
                                      <button
                                        type='button'
                                        onClick={() => onWearIn3D(clothing)}
                                        className='studio-btn-secondary px-2.5 py-1.5 text-xs'
                                      >
                                        {msgStrings.wearIn3D}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {res && res.follow_up_prompts.length > 0 && (
                      <div className='flex flex-wrap gap-1.5'>
                        {res.follow_up_prompts.map(fp => (
                          <button
                            key={fp}
                            type='button'
                            disabled={sending}
                            onClick={() => void handleSend(fp)}
                            className='rounded-md border border-[var(--studio-hairline)] bg-white px-2.5 py-1 text-[11px] font-medium text-[var(--studio-ink)] transition hover:bg-[var(--studio-canvas)]'
                          >
                            {fp}
                          </button>
                        ))}
                      </div>
                    )}

                    {hint && <p className='text-[11px] text-[var(--studio-muted)]'>{hint}</p>}
                    </div>
                  </div>
                )
              })}

              {sending && (
                <div className='flex items-start gap-2.5' role='status'>
                  <GayaAvatar size={28} status='thinking' />
                  <p className='pt-1 text-xs text-[var(--studio-muted)]'>{t.thinking}</p>
                </div>
              )}

              {error && (
                <p className='rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900' role='alert'>
                  {error}
                </p>
              )}

              <div ref={endRef} />
            </div>
          </>
        )}
      </div>
    </SidePanel>
  )
}
