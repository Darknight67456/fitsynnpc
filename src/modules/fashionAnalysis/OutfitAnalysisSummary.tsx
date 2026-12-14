import type { FashionAnalysisResponse } from './fashionService'

interface OutfitAnalysisSummaryProps {
  analysis: FashionAnalysisResponse | null
  /** Shown before the first analysis. */
  emptyText: string
  onOpenAnalysisTab: () => void
  /** Prefix for element ids, e.g. 'webcam' -> 'webcam-explore-recommendations-btn'. */
  idPrefix: string
}

/** Short results column next to a camera: detected garments, palette, Gemini note. */
export default function OutfitAnalysisSummary({ analysis, emptyText, onOpenAnalysisTab, idPrefix }: OutfitAnalysisSummaryProps) {
  return (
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
          {emptyText}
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
            id={`${idPrefix}-explore-recommendations-btn`}
            type='button'
            onClick={onOpenAnalysisTab}
            className='studio-btn-primary w-full px-4 py-2.5 text-sm'
          >
            Explore recommendations
          </button>
        </div>
      )}
    </section>
  )
}
