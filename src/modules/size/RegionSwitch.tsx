import { useState } from 'react'
import type { RegionSizes } from './regionSizes'

type Tab = 'us' | 'uk' | 'eu' | 'asia'

const TABS: { key: Tab; label: string }[] = [
  { key: 'us', label: 'US' },
  { key: 'uk', label: 'UK' },
  { key: 'eu', label: 'EU' },
  { key: 'asia', label: 'Asia' },
]

export default function RegionSwitch({ regions, asiaText }: { regions: RegionSizes; asiaText: string }) {
  const [tab, setTab] = useState<Tab>('us')
  const [status, setStatus] = useState<'' | 'copied' | 'failed'>('')

  const label = TABS.find(t => t.key === tab)?.label ?? ''
  const shown = tab === 'asia' ? asiaText : `${label} ${regions[tab]}`

  async function copy() {
    try {
      await navigator.clipboard.writeText(shown)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
    window.setTimeout(() => setStatus(''), 1500)
  }

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap gap-2 text-sm' role='group' aria-label='Sizing region'>
        {TABS.map(t => (
          <button
            key={t.key}
            type='button'
            aria-pressed={t.key === tab}
            onClick={() => {
              setTab(t.key)
              setStatus('')
            }}
            className={`rounded-full border px-3 py-1 ${t.key === tab ? 'bg-black text-white' : ''}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className={tab === 'asia' ? 'text-sm' : 'text-xl font-semibold'}>{shown}</p>
      {tab === 'asia' && (
        <p className='text-sm text-muted'>
          Asia sizing varies by country, so compare these body measurements with the shop’s own chart.
        </p>
      )}

      <button type='button' onClick={() => void copy()} className='rounded border px-3 py-1 text-sm'>
        Copy
      </button>
      <span className='ml-2 text-sm text-muted' aria-live='polite'>
        {status === 'copied' ? 'Copied' : status === 'failed' ? 'Could not copy. Select the text and copy it by hand.' : ''}
      </span>
    </div>
  )
}
