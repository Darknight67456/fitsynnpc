import { useEffect, useState } from 'react'
import {
  fetchFashionTrends,
  type TrendKeywordItem,
  type TrendLabel,
  type TrendsResponse,
  type TrendVisualItem,
} from './chatService'
import { GAYA_STRINGS, type GayaUiLang } from './gayaStrings'

interface TrendRadarCardProps {
  lang: GayaUiLang
  compact?: boolean
  occasion?: string | null
  onSelectKeyword: (keyword: string) => void
  onTryOnItem?: (item: TrendVisualItem) => void
  onSaveItem?: (item: TrendVisualItem) => void
  onAskGayaPrompt?: (prompt: string) => void
}

const REFRESH_RETRIES = 6
const REFRESH_RETRY_MS = 5000

function momentumTone(label: TrendLabel): string {
  if (label === 'Rising') return 'text-[var(--studio-pine)]'
  if (label === 'Cooling' || label === 'Low') return 'text-[var(--studio-muted)]'
  return 'text-[var(--studio-ink)]'
}

function formatDateMY(iso: string | null, lang: GayaUiLang): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(lang === 'ms' ? 'ms-MY' : 'en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function TrendThumb({
  src,
  alt,
  fallbackLetter,
  sizeClass,
}: {
  src: string | null | undefined
  alt: string
  fallbackLetter: string
  sizeClass: string
}) {
  const [failed, setFailed] = useState(false)
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        loading='lazy'
        onError={() => setFailed(true)}
        className={`${sizeClass} shrink-0 rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] object-cover`}
      />
    )
  }
  return (
    <span
      aria-hidden='true'
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] text-sm font-semibold uppercase text-[var(--studio-muted)]`}
    >
      {fallbackLetter}
    </span>
  )
}

export default function TrendRadarCard({
  lang,
  compact = false,
  occasion,
  onSelectKeyword,
  onTryOnItem,
  onSaveItem,
  onAskGayaPrompt,
}: TrendRadarCardProps) {
  const t = GAYA_STRINGS[lang]
  const [data, setData] = useState<TrendsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedKeyword, setExpandedKeyword] = useState<string | null>(null)
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set())
  const [showLow, setShowLow] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let tries = 0
    const load = () => {
      fetchFashionTrends(lang)
        .then(res => {
          if (cancelled) return
          setData(res)
          setError('')
          setLoading(false)
          // Right after a server restart the first fetch is still running: ask again shortly.
          if (res.refreshing && res.keywords.length === 0 && tries < REFRESH_RETRIES) {
            tries += 1
            timer = setTimeout(load, REFRESH_RETRY_MS)
          }
        })
        .catch(err => {
          if (cancelled) return
          setError(err instanceof Error ? err.message : t.trendEmpty)
          setLoading(false)
        })
    }
    load()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [lang, t.trendEmpty])

  const rows = data?.keywords ?? []
  // Styles with almost no searches go behind a toggle so the list leads with what people search.
  const popularRows = rows.filter(row => row.label !== 'Low')
  const lowRows = rows.filter(row => row.label === 'Low')
  const hasRows = rows.length > 0
  const effectiveOccasion = occasion?.trim() || t.trendDefaultOccasion

  function handleToggleRow(keyword: string) {
    setExpandedKeyword(prev => (prev === keyword ? null : keyword))
  }

  function handleSave(item: TrendVisualItem) {
    setSavedIds(prev => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
    onSaveItem?.(item)
  }

  function handleAskItem(item: TrendVisualItem, keyword: string) {
    const itemName = lang === 'ms' ? item.name_ms || item.name_en : item.name_en
    const kwLabel = t.trendKeywordLabels[keyword] || keyword
    const prompt = t.trendItemPrompt(itemName, kwLabel, effectiveOccasion)
    if (onAskGayaPrompt) {
      onAskGayaPrompt(prompt)
    } else {
      onSelectKeyword(keyword)
    }
  }

  function renderRow(row: TrendKeywordItem) {
    const pct = Math.round(row.momentum * 100)
    const sign = pct > 0 ? '+' : ''
    const visual = row.visual ?? null
    const displayLabel = t.trendKeywordLabels[row.keyword] || row.keyword
    const isExpanded = expandedKeyword === row.keyword
    const matchedItems = (visual?.items ?? []).slice(0, 4)
    const gallery = visual?.gallery_urls ?? []
    const firstLetter = (displayLabel.trim()[0] || '?').toUpperCase()

    return (
      <div key={row.keyword} className='py-2.5'>
        <button
          type='button'
          aria-expanded={isExpanded}
          onClick={() => handleToggleRow(row.keyword)}
          className='flex w-full items-center gap-3 text-left transition hover:opacity-85'
        >
          <TrendThumb
            src={visual?.cover_type === 'none' ? null : visual?.cover_image_url}
            alt={displayLabel}
            fallbackLetter={firstLetter}
            sizeClass='h-12 w-12 sm:h-14 sm:w-14'
          />

          <div className='min-w-0 flex-1'>
            <div className='flex items-baseline justify-between gap-2'>
              <span className='truncate text-sm font-semibold text-[var(--studio-ink)]'>
                {displayLabel}
              </span>
              <span className='shrink-0 text-xs tabular-nums text-[var(--studio-ink)]'>
                {row.trend_score}
              </span>
            </div>
            <div className='mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--studio-stone)]' aria-hidden='true'>
              <div
                className='h-full rounded-full bg-[var(--studio-pine)]'
                style={{ width: `${Math.max(row.trend_score, 2)}%` }}
              />
            </div>

            <div className='mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]'>
              <span className={`font-medium ${momentumTone(row.label)}`}>
                {t.trendLabels[row.label]}
                {pct !== 0 ? ` (${sign}${pct}%)` : ''}
              </span>
            </div>
          </div>
        </button>

        {isExpanded && (
          <div className='mt-3 space-y-2.5 pl-0 sm:pl-[68px]'>
            {gallery.length > 0 && (
              <div>
                <div className='flex gap-2 overflow-x-auto pb-1' role='list' aria-label={`${displayLabel} illustrations`}>
                  {gallery.map((url, i) => (
                    <a
                      key={url}
                      href={url}
                      target='_blank'
                      rel='noreferrer'
                      role='listitem'
                      className='shrink-0 overflow-hidden rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)]'
                    >
                      <img
                        src={url}
                        alt={`${displayLabel} ${i + 1}`}
                        loading='lazy'
                        className='h-36 w-[108px] object-cover sm:h-40 sm:w-[120px]'
                      />
                    </a>
                  ))}
                </div>
                <p className='mt-1 text-[10px] text-[var(--studio-muted)]'>
                  {lang === 'ms' ? 'Ilustrasi dijana AI, sebagai inspirasi sahaja.' : 'AI-generated illustrations, for inspiration only.'}
                </p>
              </div>
            )}
            {matchedItems.length > 0 ? (
              <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                {matchedItems.map(item => {
                  const itemName =
                    lang === 'ms' ? item.name_ms || item.name_en : item.name_en
                  const isSaved = savedIds.has(item.id)
                  const itemSourceLabel =
                    item.source === 'wardrobe' ? t.inYourWardrobe : t.catalog
                  return (
                    <div
                      key={item.id}
                      className='flex items-start gap-2.5 rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] p-2'
                    >
                      <TrendThumb
                        src={item.thumb_url}
                        alt={itemName}
                        fallbackLetter={(itemName[0] || '?').toUpperCase()}
                        sizeClass='h-12 w-12 sm:h-14 sm:w-14'
                      />
                      <div className='min-w-0 flex-1 space-y-1.5'>
                        <div>
                          <p className='truncate text-xs font-semibold text-[var(--studio-ink)]'>
                            {itemName}
                          </p>
                          <p className='text-[11px] text-[var(--studio-muted)]'>
                            {itemSourceLabel}
                          </p>
                        </div>
                        <div className='flex flex-wrap gap-1.5'>
                          {item.tryon_supported ? (
                            <button
                              type='button'
                              onClick={() => onTryOnItem?.(item)}
                              className='studio-btn-primary px-2.5 py-1 text-[11px]'
                            >
                              {t.tryOn}
                            </button>
                          ) : (
                            <button
                              type='button'
                              onClick={() => handleSave(item)}
                              className='studio-btn-secondary px-2.5 py-1 text-[11px]'
                            >
                              {isSaved ? t.saved : t.save}
                            </button>
                          )}
                          <button
                            type='button'
                            onClick={() => handleAskItem(item, row.keyword)}
                            className='studio-btn-secondary px-2.5 py-1 text-[11px]'
                          >
                            {t.askGaya}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--studio-hairline)] bg-[var(--studio-canvas)] px-3 py-2'>
                <span className='text-xs text-[var(--studio-muted)]'>{t.noMatchYet}</span>
                <button
                  type='button'
                  onClick={() => onSelectKeyword(row.keyword)}
                  className='studio-btn-secondary px-2.5 py-1 text-[11px]'
                >
                  {t.askGaya}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className={
        compact
          ? 'space-y-3.5 pb-16 sm:pb-4'
          : 'studio-panel space-y-4 p-4 pb-20 sm:p-5 sm:pb-6'
      }
    >
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div>
          <h3 className='text-sm font-semibold text-[var(--studio-ink)]'>{t.trendTitle}</h3>
          <p className='text-[11px] text-[var(--studio-muted)]'>{t.trendSubtitle}</p>
        </div>
        {data?.last_updated && (
          <span className='text-[11px] text-[var(--studio-muted)]'>
            {t.trendLastUpdated}: {formatDateMY(data.last_updated, lang)} MYT
          </span>
        )}
      </div>

      {data?.is_stale && (
        <p className='border-l-2 border-[var(--studio-ink)] pl-3 text-xs text-[var(--studio-muted)]'>
          {data.stale_notice || t.trendStaleWarning}
        </p>
      )}

      {loading && <p className='text-xs text-[var(--studio-muted)]'>{t.trendLoading}</p>}

      {!loading && error && (
        <p className='text-xs text-[var(--studio-muted)]'>{error}</p>
      )}

      {!loading && data?.summary && (
        <div className='space-y-1.5 rounded-xl bg-[var(--studio-canvas)] p-3'>
          <p className='text-xs font-semibold text-[var(--studio-ink)]'>
            {t.trendWeeklyHeading}
          </p>
          <p className='whitespace-pre-line text-xs leading-relaxed text-[var(--studio-ink)]'>
            {data.summary}
          </p>
          {data.sources.length > 0 && (
            <div className='flex flex-wrap gap-2 pt-0.5'>
              {data.sources.map(src => (
                <a
                  key={src.url}
                  href={src.url}
                  target='_blank'
                  rel='noreferrer'
                  className='text-[11px] font-medium text-[var(--studio-pine)] underline underline-offset-2 hover:opacity-80'
                >
                  {src.title}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {!loading && !error && !hasRows && (
        <p className='text-xs text-[var(--studio-muted)]' role='status'>
          {data?.refreshing ? t.trendRefreshing : t.trendEmpty}
        </p>
      )}

      {!loading && hasRows && (
        <div className='space-y-1.5'>
          <p className='text-xs text-[var(--studio-muted)]'>
            {t.trendTapHint} {t.trendScaleHint}
          </p>
          <div className='divide-y divide-[var(--studio-hairline)] border-y border-[var(--studio-hairline)]'>
            {popularRows.map(renderRow)}
            {showLow && lowRows.map(renderRow)}
          </div>
          {lowRows.length > 0 && (
            <button
              type='button'
              aria-expanded={showLow}
              onClick={() => setShowLow(v => !v)}
              className='studio-btn-secondary mt-1 w-full px-3 py-2 text-xs'
            >
              {showLow ? t.trendHideLow : t.trendShowLow(lowRows.length)}
            </button>
          )}
        </div>
      )}

    </div>
  )
}
