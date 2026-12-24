import { useEffect, useMemo, useState } from 'react'
import { useWardrobe } from '../modules/wardrobe/useWardrobe'
import { useWearRows } from '../modules/insights/useInsightsData'
import ShoppingCheck from '../modules/insights/ShoppingCheck'
import Thumb from '../modules/insights/Thumb'
import { getInsights, type Gap, type InsightItemRow, type InsightsReport, type UsageCard } from '../lib/insightsApi'
import { CATEGORIES, labelOf } from '../modules/wardrobe/options'
import PageHeader from '../components/PageHeader'
import Card from '../components/Card'
import Button from '../components/Button'

type Tab = 'use' | 'gaps' | 'shop'
const TABS: { id: Tab; label: string }[] = [
  { id: 'use', label: 'What you wear' }, { id: 'gaps', label: 'What is missing' }, { id: 'shop', label: 'Smart shopping' },
]
const SEVERITY: Record<string, string> = {
  high: 'bg-red-100/90 text-red-700',
  medium: 'bg-amber-100/90 text-amber-800',
  low: 'bg-ink/10 text-muted',
}

function Bars({ title, data, order, colorOf }: { title: string; data: Record<string, number>; order?: string[]; colorOf?: (k: string) => string }) {
  const keys = (order ?? Object.keys(data)).filter(k => data[k])
  const max = Math.max(1, ...keys.map(k => data[k]))
  return (
    <div>
      <h3 className='mb-2.5 text-sm font-semibold tracking-tight text-ink'>{title}</h3>
      <div className='space-y-2'>
        {keys.map(k => (
          <div key={k} className='flex items-center gap-2.5 text-xs'>
            <span className='w-20 shrink-0 truncate text-muted'>{k}</span>
            <div className='h-3 flex-1 overflow-hidden rounded-full bg-ink/5'>
              <div
                className='h-3 rounded-full bg-brand transition-all duration-500'
                style={{ width: `${(data[k] / max) * 100}%`, background: colorOf?.(k) }}
              />
            </div>
            <span className='w-6 text-right font-medium text-ink'>{data[k]}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

const FAMILY_COLOR: Record<string, string> = {
  neutral: '#9ca3af', red: '#ef4444', orange: '#f97316', yellow: '#eab308', green: '#22c55e', blue: '#3b82f6', purple: '#a855f7', pink: '#ec4899',
}
const FORMAL_NAME: Record<string, string> = { '1': 'Loungewear', '2': 'Casual', '3': 'Smart casual', '4': 'Business', '5': 'Formal' }

export default function Insights() {
  const { items, loading, error, reload } = useWardrobe()
  const { wears, loading: wearsLoading } = useWearRows()
  const owned = items as unknown as InsightItemRow[]
  const byId = useMemo(() => new Map(owned.map(i => [i.id, i])), [owned])
  const [tab, setTab] = useState<Tab>('use')
  const [state, setState] = useState<{ report: InsightsReport | null; err: string }>({ report: null, err: '' })

  useEffect(() => {
    if (loading || wearsLoading || owned.length === 0) return
    let cancelled = false
    getInsights(owned, wears)
      .then(r => { if (!cancelled) setState({ report: r, err: '' }) })
      .catch(() => { if (!cancelled) setState({ report: null, err: 'Could not reach the AI service. Check that it is running, then reload.' }) })
    return () => { cancelled = true }
  }, [loading, wearsLoading, owned, wears])

  const report = owned.length > 0 ? state.report : null
  const err = state.err
  const busy = !loading && !wearsLoading && owned.length > 0 && !state.report && !state.err

  return (
    <div className='mx-auto max-w-5xl space-y-5 p-4'>
      <PageHeader title='Wardrobe insights' subtitle='What you wear, what you do not, what is missing, and whether a new piece is worth buying.' />
      <div className='flex flex-wrap gap-2'>
        {TABS.map(t => (
          <Button key={t.id} variant={tab === t.id ? 'primary' : 'secondary'} onClick={() => setTab(t.id)}>{t.label}</Button>
        ))}
      </div>
      {error && <p className='text-sm text-red-600'>{error}</p>}
      {err && <p className='text-sm text-red-600'>{err}</p>}
      {(loading || busy) && (
        <div className='space-y-4'>
          <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
            {[1, 2, 3, 4].map(n => (
              <div key={n} className='glass-card space-y-2 p-4'>
                <div className='skeleton-shimmer h-7 w-16' />
                <div className='skeleton-shimmer h-3 w-24' />
              </div>
            ))}
          </div>
          <div className='glass-card space-y-3 p-5'>
            <div className='skeleton-shimmer h-5 w-40' />
            <div className='grid gap-2 md:grid-cols-2'>
              {[1, 2].map(n => (
                <div key={n} className='skeleton-shimmer h-20 w-full rounded-2xl' />
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'shop' && <ShoppingCheck owned={owned} wears={wears} onChanged={reload} />}
      {tab !== 'shop' && owned.length === 0 && !loading && (
        <Card className='py-10 text-center'>
          <div className='float-soft mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/80 bg-white/75 text-xl shadow-sm'>
            📊
          </div>
          <p className='text-sm text-muted'>Your wardrobe is empty. Add some clothes on the Wardrobe page and the insights will appear here.</p>
        </Card>
      )}
      {tab === 'use' && report && <Usage report={report} byId={byId} />}
      {tab === 'gaps' && report && <Gaps report={report} byId={byId} onShop={() => setTab('shop')} />}
    </div>
  )
}

function UsageRow({ c, byId, showWhy }: { c: UsageCard; byId: Map<string, InsightItemRow>; showWhy?: boolean }) {
  const item = byId.get(c.item_id)
  const partner = c.try_with ? byId.get(c.try_with) : undefined
  if (!item) return null
  const when = c.status === 'never' ? 'Never worn' : c.days_since != null ? `Last worn ${c.days_since} day${c.days_since === 1 ? '' : 's'} ago` : 'Not worn lately'
  return (
    <div className='flex items-center gap-3 rounded-2xl border border-white/80 bg-white/65 p-2.5 backdrop-blur-sm transition-all duration-200 hover:-translate-y-0.5 hover:bg-white/90 hover:shadow-[0_8px_20px_-10px_rgba(31,46,39,0.2)]'>
      <Thumb item={item} size='h-16 w-16' caption={labelOf(CATEGORIES, item.category)} />
      <div className='min-w-0 flex-1 text-sm'>
        <div className='truncate font-semibold tracking-tight text-ink'>{item.name}</div>
        <div className='text-xs text-muted'>{when} · worn {c.total_wears}x in total{c.cost_per_wear != null ? ` · ${c.cost_per_wear} per wear` : ''}</div>
        {showWhy && c.why && <div className='mt-1 text-xs leading-relaxed text-ink/85'>{c.why}</div>}
      </div>
      {showWhy && partner && <Thumb item={partner} size='h-12 w-12' caption='try with' />}
    </div>
  )
}

function Usage({ report, byId }: { report: InsightsReport; byId: Map<string, InsightItemRow> }) {
  const s = report.summary
  const stats = [
    { label: 'Pieces', value: s.items },
    { label: `Worn in last ${s.window_days} days`, value: `${s.worn_recently} (${Math.round(s.worn_recently_share * 100)}%)` },
    { label: 'Never worn', value: s.never_worn },
    { label: 'Rarely worn', value: s.rarely_worn },
  ]
  return (
    <div className='space-y-5'>
      {report.note && <Card><p className='text-sm text-ink/90'>{report.note}</p></Card>}
      <div className='stagger grid grid-cols-2 gap-3 md:grid-cols-4'>
        {stats.map((x, idx) => (
          <Card key={x.label} className={idx === 1 ? 'featured-glow' : ''}>
            <div className='text-2xl font-bold tracking-tight text-brand'>{x.value}</div>
            <div className='mt-0.5 text-xs text-muted'>{x.label}</div>
          </Card>
        ))}
      </div>
      <Card className='space-y-3'>
        <div>
          <h2 className='font-semibold tracking-tight text-ink'>Worn rarely or never ({report.unworn.length})</h2>
          <p className='mt-0.5 text-xs text-muted'>
            &quot;Rarely&quot; means worn once or less in the last {s.window_days} days after you have owned it for 6 weeks or more. Pieces added in the last 30 days are not counted.
          </p>
        </div>
        {report.unworn.length === 0 && <p className='text-sm text-emerald-700'>You wear everything you own. Nice.</p>}
        <div className='stagger grid gap-2.5 md:grid-cols-2'>{report.unworn.map(c => <UsageRow key={c.item_id} c={c} byId={byId} showWhy />)}</div>
      </Card>
      <Card className='space-y-3'>
        <h2 className='font-semibold tracking-tight text-ink'>Your most worn</h2>
        {report.most_worn.length === 0 && <p className='text-sm text-muted'>Log what you wear on the Wardrobe page and your favorites will show here.</p>}
        <div className='stagger grid gap-2.5 md:grid-cols-2'>{report.most_worn.map(c => <UsageRow key={c.item_id} c={c} byId={byId} />)}</div>
      </Card>
      {report.hard_to_wear.length > 0 && (
        <Card className='space-y-3'>
          <div>
            <h2 className='font-semibold tracking-tight text-ink'>Hard to style</h2>
            <p className='mt-0.5 text-xs text-muted'>These go with fewer than a quarter of the pieces they are normally worn with.</p>
          </div>
          <div className='flex flex-wrap gap-3'>
            {report.hard_to_wear.map(h => <Thumb key={h.item_id} item={byId.get(h.item_id)} caption={`${h.matches} of ${h.of}`} />)}
          </div>
        </Card>
      )}
      <Card className='grid gap-6 md:grid-cols-2'>
        <Bars title='By kind' data={report.breakdown.category} />
        <Bars title='By color' data={report.breakdown.color} colorOf={k => FAMILY_COLOR[k]} />
        <Bars title='By dress code' data={Object.fromEntries(Object.entries(report.breakdown.formality).map(([k, v]) => [FORMAL_NAME[k] ?? k, v]))} />
        <Bars title='By season' data={report.breakdown.season} />
      </Card>
    </div>
  )
}

function Gaps({ report, byId, onShop }: { report: InsightsReport; byId: Map<string, InsightItemRow>; onShop: () => void }) {
  void byId
  const gaps: Gap[] = report.gaps
  return (
    <div className='stagger space-y-3'>
      {gaps.length === 0 && <Card><p className='text-sm text-emerald-700'>No obvious gaps. Your wardrobe is well balanced.</p></Card>}
      {gaps.map((g, i) => (
        <Card key={i} className={`flex flex-wrap items-start gap-3 sm:flex-nowrap ${i === 0 ? 'featured-glow' : ''}`}>
          {g.suggest?.color && <span className='mt-1 h-8 w-8 shrink-0 rounded-full border border-white/90 shadow-sm' style={{ background: g.suggest.color }} title={g.suggest.color_name} />}
          <div className='flex-1'>
            <div className='flex flex-wrap items-center gap-2'>
              <h3 className='font-semibold tracking-tight text-ink'>{g.title}</h3>
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${SEVERITY[g.severity]}`}>{g.severity}</span>
            </div>
            <p className='mt-1 text-sm leading-relaxed text-muted'>{g.detail}</p>
          </div>
          {g.suggest && <Button variant='secondary' onClick={onShop}>Check a piece</Button>}
        </Card>
      ))}
      <p className='text-xs text-muted'>{report.method}</p>
    </div>
  )
}