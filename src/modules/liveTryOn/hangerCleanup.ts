import type { GarmentAnchors } from './garmentGeometry'

/**
 * Catalog photos of tops are often taken on a hanger. Background removal keeps the hanger's
 * wooden or metal shoulders, because they touch the fabric, and they show above the collar.
 * The back of the collar is the highest point of the real garment (`anchors.neck`), so
 * everything above it is erased, with a small margin. Price tags hanging on the front of
 * the fabric cannot be told apart from print and stay.
 */
export const HANGER_ISSUES = ['hanger_removed', 'hanger_or_tag']

export function needsHangerCleanup(anchors: GarmentAnchors, issues: string[]): boolean {
  return anchors.kind !== 'lower' && anchors.neck !== null && issues.some(i => HANGER_ISSUES.includes(i))
}

/** Erases the sprite above the collar line in place. Returns the number of rows cleared. */
export function eraseAboveCollar(sprite: HTMLCanvasElement, anchors: GarmentAnchors): number {
  if (!anchors.neck) return 0
  const margin = sprite.height * 0.012
  const cut = Math.floor(anchors.neck.y - margin)
  if (cut <= 0) return 0
  const ctx = sprite.getContext('2d')
  if (!ctx) return 0
  ctx.clearRect(0, 0, sprite.width, cut)
  return cut
}
