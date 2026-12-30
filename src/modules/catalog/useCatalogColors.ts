import { useEffect, useRef, useState } from 'react'
import { detectDominantColorFromUrl } from '../wardrobe/photoTools'
import { catalogColorReads } from './catalogColorReads'
import type { CatalogItem } from './catalogTypes'

// Shared across mounts so each thumbnail is only analysed once per page load.
// Two-piece outfits also store "<id>:lower" for the trousers or skirt.
const colorCache = new Map<string, string>()

/** Every cached color for these items, including the lower-piece colors. */
function cachedColors(items: CatalogItem[]): Record<string, string> {
  return Object.fromEntries(
    items.flatMap(i => [i.id, `${i.id}:lower`].filter(k => colorCache.has(k)).map(k => [k, colorCache.get(k)!]))
  )
}

/**
 * The main color of each catalog item, so demo garments show on the 3D mannequin in their
 * real color instead of a placeholder grey: the confirmed color when the catalog has one,
 * else read from the thumbnail in the browser.
 * Returns a map of catalog item id to hex color; items still loading are absent.
 */
export function useCatalogColors(items: CatalogItem[], priorityIds: string[] = []): Record<string, string> {
  const [colors, setColors] = useState<Record<string, string>>(() => cachedColors(items))
  // Read when a run starts; changing it later does not restart the run.
  const priorityRef = useRef(priorityIds)
  useEffect(() => {
    priorityRef.current = priorityIds
  }, [priorityIds])

  useEffect(() => {
    let cancelled = false
    // Garments already on the mannequin get their color first.
    const first = new Set(priorityRef.current)
    const pending = items
      .filter(i => !colorCache.has(i.id))
      .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)))
    if (pending.length === 0) {
      setColors(cachedColors(items))
      return
    }

    void (async () => {
      // A few at a time keeps the page responsive while ~100 thumbnails are read.
      const batchSize = 8
      for (let start = 0; start < pending.length && !cancelled; start += batchSize) {
        const batch = pending.slice(start, start + batchSize)
        await Promise.all(
          batch.map(async item => {
            try {
              for (const read of catalogColorReads(item)) {
                colorCache.set(read.key, 'color' in read ? read.color : await detectDominantColorFromUrl(item.thumbUrl, read.options))
              }
            } catch {
              // Leave it out: the garment keeps its placeholder color.
            }
          })
        )
        if (cancelled) return
        setColors(cachedColors(items))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [items])

  return colors
}
