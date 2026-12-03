import type { InsightItemRow } from '../../lib/insightsApi'

// A small picture of a wardrobe piece (or its color if it has no photo).
export default function Thumb({ item, size = 'h-16 w-16', caption }: { item?: InsightItemRow; size?: string; caption?: string }) {
  if (!item) return null
  return (
    <div className='text-center text-xs'>
      {item.image_url
        ? <img src={item.image_url} alt={item.name ?? item.category} className={`${size} rounded-lg border border-ink/10 object-cover`} />
        : <div className={`${size} rounded-lg border border-ink/10`} style={{ background: item.color }} />}
      <div className='mt-1 max-w-16 truncate text-muted'>{caption ?? item.name ?? item.category}</div>
    </div>
  )
}
