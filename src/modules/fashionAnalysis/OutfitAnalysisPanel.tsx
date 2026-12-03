import { useState } from 'react'
import Button from '../../components/Button'
import Card from '../../components/Card'
import type { Category, ClothingItem } from '../../types'
import type { TrendVisualItem } from '../fashionChat/chatService'
import { GAYA_STRINGS, type GayaUiLang } from '../fashionChat/gayaStrings'
import TrendRadarCard from '../fashionChat/TrendRadarCard'
import {
  deleteFashionAnalysis,
  submitGarmentCorrections,
  type DetectedGarment,
  type FashionAnalysisResponse,
} from './fashionService'

interface OutfitAnalysisPanelProps {
  analysis: FashionAnalysisResponse | null
  capturedImageUrl: string | null
  wardrobeById: Map<string, ClothingItem>
  onAnalysisUpdated: (next: FashionAnalysisResponse) => void
  onAnalysisDeleted: () => void
  onOpenInTryOn: (garment?: ClothingItem) => void
  onSaveOutfitIds: (itemIds: string[]) => Promise<void>
  onGoToCamera: () => void
  onAskGaya?: () => void
  uiLang?: GayaUiLang
  onSelectTrendKeyword?: (keyword: string) => void
  onTryOnTrendItem?: (item: TrendVisualItem) => void
  onSaveTrendItem?: (item: TrendVisualItem) => void
  onAskGayaPrompt?: (prompt: string) => void
}

const VALID_CATEGORIES: Category[] = ['top', 'bottom', 'dress', 'outerwear', 'shoes', 'accessory']

export default function OutfitAnalysisPanel({
  analysis,
  capturedImageUrl,
  wardrobeById,
  onAnalysisUpdated,
  onAnalysisDeleted,
  onOpenInTryOn,
  onSaveOutfitIds,
  onGoToCamera,
  onAskGaya,
  uiLang = 'en',
  onSelectTrendKeyword,
  onTryOnTrendItem,
  onSaveTrendItem,
  onAskGayaPrompt,
}: OutfitAnalysisPanelProps) {
  const t = GAYA_STRINGS[uiLang]
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftCategory, setDraftCategory] = useState<Category>('top')
  const [savingPatch, setSavingPatch] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')

  if (!analysis) {
    return (
      <div className='mx-auto max-w-2xl space-y-5'>
        <Card className='space-y-3 bg-white py-10 text-center'>
          <h2 className='text-lg font-semibold text-ink'>No outfit analysis yet</h2>
          <p className='text-sm text-muted'>
            Take a photo in the Webcam tab or upload one to see detected garments, colour harmony, Gemini style feedback and wardrobe picks.
          </p>
          <div className='pt-2'>
            <Button onClick={onGoToCamera} className='bg-[#223029] hover:bg-[#1a251f]'>
              Open Webcam
            </Button>
          </div>
        </Card>
        {onSelectTrendKeyword && (
          <TrendRadarCard
            lang={uiLang}
            onSelectKeyword={onSelectTrendKeyword}
            onTryOnItem={onTryOnTrendItem}
            onSaveItem={onSaveTrendItem}
            onAskGayaPrompt={onAskGayaPrompt}
          />
        )}
      </div>
    )
  }

  function startEdit(item: DetectedGarment) {
    setEditingId(item.id)
    setDraftCategory(item.category)
    setStatusMsg('')
  }

  async function saveCorrection(garmentId: string) {
    if (!analysis) return
    setSavingPatch(true)
    setStatusMsg('')
    try {
      const updated = await submitGarmentCorrections(analysis.session_id, [
        { garment_id: garmentId, category: draftCategory },
      ])
      onAnalysisUpdated(updated)
      setEditingId(null)
      setStatusMsg('Classification correction saved.')
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not save correction.')
    } finally {
      setSavingPatch(false)
    }
  }

  async function handleDelete() {
    if (!analysis) return
    setDeleting(true)
    try {
      await deleteFashionAnalysis(analysis.session_id)
      onAnalysisDeleted()
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not delete capture.')
    } finally {
      setDeleting(false)
    }
  }

  async function handleSaveRecommendedOutfit() {
    if (!analysis) return
    const recIds = analysis.recommendations.map(r => r.item_id).filter(id => wardrobeById.has(id)).slice(0, 4)
    if (recIds.length === 0) {
      setStatusMsg('Add items to your wardrobe to save recommended outfits.')
      return
    }
    await onSaveOutfitIds(recIds)
    setStatusMsg('Recommended outfit saved to your Saved looks.')
  }

  return (
    <div className='space-y-5'>
      <div className='grid items-start gap-5 lg:grid-cols-12'>
        {/* Left: Captured Photo & Actions */}
        <Card className='space-y-3 bg-white lg:col-span-5'>
          <div className='flex items-center justify-between gap-2'>
            <h2 className='text-base font-semibold text-ink'>Captured Outfit</h2>
            <span className='font-mono text-xs text-muted'>
              {analysis.processing_time_ms !== null ? `${analysis.processing_time_ms} ms` : analysis.status}
            </span>
          </div>

          <div className='aspect-[3/4] w-full overflow-hidden rounded-xl border border-ink/10 bg-[#eeece6]'>
            {capturedImageUrl ? (
              <img
                src={capturedImageUrl}
                alt='Captured outfit for AI analysis'
                className='h-full w-full object-contain'
              />
            ) : (
              <div className='flex h-full items-center justify-center p-6 text-center text-sm text-muted'>
                Image preview unavailable
              </div>
            )}
          </div>

          <div className='flex flex-wrap gap-2'>
            <button
              type='button'
              onClick={() => onOpenInTryOn()}
              className='flex-1 rounded-xl bg-[#223029] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1a251f]'
            >
              Open in Virtual Try-On
            </button>
            {onAskGaya && (
              <Button variant='secondary' onClick={onAskGaya}>
                Ask Gaya
              </Button>
            )}
            <Button variant='secondary' onClick={() => void handleSaveRecommendedOutfit()}>
              Save outfit
            </Button>
            <Button
              variant='ghost'
              disabled={deleting}
              className='text-red-700 hover:bg-red-50'
              onClick={() => void handleDelete()}
            >
              {deleting ? 'Deleting…' : 'Delete photo'}
            </Button>
          </div>

          {analysis.weights_status && (
            <p className='text-xs text-muted'>
              Model: <code className='rounded bg-stone-100 px-1'>{analysis.model_version}</code> · Mode:{' '}
              <span className='font-medium text-ink'>
                {analysis.weights_status.inference_mode.replace(/_/g, ' ')}
              </span>
            </p>
          )}
        </Card>

        {/* Right: Detections, Palette, Gemini Style Critique & Sizing */}
        <div className='space-y-4 lg:col-span-7'>
          {/* Detected Garments + User Corrections */}
          <Card className='space-y-3 bg-white'>
            <div className='flex items-center justify-between gap-2'>
              <h2 className='text-base font-semibold text-ink'>Detected Garments</h2>
              <span className='text-xs text-muted'>Mode: {analysis.image_mode}</span>
            </div>

            <div className='space-y-2.5'>
              {analysis.detected_items.map(item => {
                const catConf = item.confidence.category
                const isEditing = editingId === item.id
                return (
                  <div
                    key={item.id}
                    className='rounded-xl border border-ink/10 bg-[#faf9f6] p-3 space-y-2'
                  >
                    <div className='flex flex-wrap items-center justify-between gap-3'>
                      <div className='flex items-center gap-3'>
                        {item.crop_data_uri ? (
                          <img
                            src={item.crop_data_uri}
                            alt={item.label}
                            className='h-12 w-12 rounded-lg border border-ink/10 object-cover'
                          />
                        ) : (
                          <span
                            className='h-12 w-12 rounded-lg border border-ink/10'
                            style={{ backgroundColor: item.color_hex }}
                          />
                        )}
                        <div>
                          <p className='text-sm font-semibold text-ink'>{item.label}</p>
                          <p className='text-xs text-muted'>
                            Category: <span className='capitalize text-ink'>{item.category}</span>
                            {item.pattern ? ` · ${item.pattern}` : ''}
                            {item.fabric ? ` · ${item.fabric}` : ''}
                            {' · '}
                            <span className='font-mono'>{item.color_hex}</span>
                          </p>
                        </div>
                      </div>

                      <div className='flex items-center gap-2'>
                        {typeof catConf === 'number' && (
                          <span className='rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-700'>
                            {Math.round(catConf * 100)}%
                          </span>
                        )}
                        {item.uncertain && (
                          <span className='rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900'>
                            Uncertain
                          </span>
                        )}
                        {item.user_corrected && (
                          <span className='rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800'>
                            Verified by you
                          </span>
                        )}
                        <button
                          type='button'
                          onClick={() => (isEditing ? setEditingId(null) : startEdit(item))}
                          className='text-xs font-medium text-brand underline'
                        >
                          {isEditing ? 'Cancel' : 'Correct'}
                        </button>
                      </div>
                    </div>

                    {item.uncertainty_reason && !isEditing && (
                      <p className='text-xs text-amber-800'>{item.uncertainty_reason}</p>
                    )}

                    {isEditing && (
                      <div className='flex flex-wrap items-center gap-2 border-t border-ink/10 pt-2'>
                        <select
                          aria-label='Correct garment category'
                          value={draftCategory}
                          onChange={e => setDraftCategory(e.target.value as Category)}
                          className='rounded-lg border border-ink/15 bg-white px-2.5 py-1.5 text-xs'
                        >
                          {VALID_CATEGORIES.map(c => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <Button
                          className='px-3 py-1.5 text-xs'
                          disabled={savingPatch}
                          onClick={() => void saveCorrection(item.id)}
                        >
                          {savingPatch ? 'Saving…' : 'Save correction'}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </Card>

          {/* Dominant Colour Palette & Compatibility */}
          {analysis.color_palette && (
            <Card className='space-y-2.5 bg-white'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <h2 className='text-base font-semibold text-ink'>Colour Harmony</h2>
                {analysis.color_palette.harmony_score !== null && (
                  <span className='rounded-full bg-stone-100 px-3 py-0.5 text-xs font-semibold text-ink'>
                    {analysis.color_palette.harmony_score}/100 · {analysis.color_palette.scheme}
                  </span>
                )}
              </div>
              <div className='flex flex-wrap items-center gap-2.5'>
                {analysis.color_palette.dominant_colors.map((hex, i) => (
                  <div key={`${hex}-${i}`} className='flex items-center gap-1.5 rounded-full border border-ink/10 px-2.5 py-1'>
                    <span className='h-4 w-4 rounded-full border border-ink/15' style={{ backgroundColor: hex }} />
                    <span className='font-mono text-xs text-ink'>{hex}</span>
                  </div>
                ))}
              </div>
              <p className='text-sm text-muted'>{analysis.color_palette.reason}</p>
            </Card>
          )}

          {/* Gemini Style Advisor */}
          {analysis.style_feedback && (
            <Card className='space-y-3 bg-white'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <h2 className='text-base font-semibold text-ink'>Gemini Style Advisor</h2>
                <span className='rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700'>
                  {analysis.style_feedback.provider === 'gemini_multimodal'
                    ? analysis.style_feedback.model_name
                    : 'Local Fashion AI Fallback'}
                </span>
              </div>
              <div className='space-y-2 text-sm text-ink'>
                <p>{analysis.style_feedback.outfit_summary}</p>
                <p className='text-muted'>
                  <strong className='text-ink'>Colour harmony:</strong> {analysis.style_feedback.color_harmony_analysis}
                </p>
                <p className='text-muted'>
                  <strong className='text-ink'>Occasion fit:</strong> {analysis.style_feedback.occasion_suitability}
                </p>
                {analysis.style_feedback.recommended_improvements.length > 0 && (
                  <ul className='list-disc space-y-1 pl-5 text-muted'>
                    {analysis.style_feedback.recommended_improvements.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className='flex flex-wrap items-center justify-between gap-2 pt-1'>
                <p className='text-[11px] text-muted'>{analysis.style_feedback.disclaimer}</p>
                {onAskGaya && (
                  <button
                    type='button'
                    onClick={onAskGaya}
                    className='text-xs font-semibold text-[var(--studio-pine)] underline underline-offset-2 hover:opacity-80'
                  >
                    {t.askGayaAboutThis}
                  </button>
                )}
              </div>
            </Card>
          )}

          {/* Malaysian Fashion Trend Radar (informational signal below Gemini Style Advisor) */}
          {onSelectTrendKeyword && (
            <TrendRadarCard
              lang={uiLang}
              onSelectKeyword={onSelectTrendKeyword}
              onTryOnItem={onTryOnTrendItem}
              onSaveItem={onSaveTrendItem}
              onAskGayaPrompt={onAskGayaPrompt}
            />
          )}

          {/* Optional Sizing Guidance */}
          {analysis.sizing_guidance && (
            <Card className='space-y-2 bg-white'>
              <h2 className='text-base font-semibold text-ink'>Sizing Guidance</h2>
              {analysis.sizing_guidance.available ? (
                <div className='flex flex-wrap gap-2'>
                  {analysis.sizing_guidance.recommended_sizes.map((row, idx) => (
                    <span
                      key={idx}
                      className='rounded-lg border border-ink/15 bg-[#f7f5f0] px-3 py-1.5 text-xs font-medium text-ink'
                    >
                      {row.brand} · {row.category}: <strong>{row.size}</strong>
                    </span>
                  ))}
                </div>
              ) : null}
              <p className='text-xs text-muted'>{analysis.sizing_guidance.note}</p>
            </Card>
          )}
        </div>
      </div>

      {/* Recommended from Your Wardrobe */}
      <Card className='space-y-3 bg-white'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 className='text-base font-semibold text-ink'>Recommended from your wardrobe</h2>
          <span className='text-xs text-muted'>Verified wardrobe items only</span>
        </div>

        {analysis.recommendations.length === 0 ? (
          <p className='text-sm text-muted'>
            No compatible items found yet. Add tops, bottoms, outerwear, or accessories to your Wardrobe to unlock personalised recommendations.
          </p>
        ) : (
          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            {analysis.recommendations.map(rec => {
              const item = wardrobeById.get(rec.item_id)
              return (
                <div
                  key={rec.item_id}
                  className='flex flex-col justify-between gap-2 rounded-xl border border-ink/10 bg-[#faf9f6] p-3'
                >
                  <div className='space-y-2'>
                    <div className='aspect-square w-full overflow-hidden rounded-lg border border-ink/10 bg-white'>
                      {rec.image_url ? (
                        <img src={rec.image_url} alt={rec.name} className='h-full w-full object-cover' />
                      ) : (
                        <div className='h-full w-full' style={{ backgroundColor: rec.color }} />
                      )}
                    </div>
                    <div>
                      <p className='truncate text-sm font-semibold text-ink'>{rec.name}</p>
                      <p className='text-xs capitalize text-muted'>
                        {rec.category} · Match {Math.round(rec.score * 100)}%
                      </p>
                      <p className='mt-1 line-clamp-2 text-xs text-muted'>{rec.reason}</p>
                    </div>
                  </div>
                  {item && (
                    <Button
                      variant='secondary'
                      className='w-full py-1.5 text-xs'
                      onClick={() => onOpenInTryOn(item)}
                    >
                      Try on in Studio
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {statusMsg && (
        <p className='text-sm text-emerald-700' role='status'>
          {statusMsg}
        </p>
      )}
    </div>
  )
}
