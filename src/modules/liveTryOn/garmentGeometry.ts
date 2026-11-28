/**
 * Garment geometry from an alpha mask (pure; no DOM, no React).
 *
 * A cut-out is not a rectangle of clothing: there is margin, sleeves spread out, maybe a
 * hanger hook. This finds the points the renderer pins to the body:
 *
 *   upper / dress: neckline centre, left/right shoulder seam, left/right underarm,
 *                  left/right hem corner, the two body-panel side outlines and each
 *                  sleeve (pivot at the shoulder seam, tip at the cuff)
 *   lower:         waistband corners, hem corners, crotch and ankle points for trousers
 *
 * It also reports problems (hanger hook, several separate objects, cut-off garment, ...)
 * so unsuitable photos are explained instead of drawn as a floating rectangle.
 * Coordinates are pixels of the analysed mask; "L"/"R" are image-left/right.
 */

export type GarmentKind = 'upper' | 'dress' | 'lower'

export interface Pt {
  x: number
  y: number
}

export interface SleeveAnchor {
  pivot: Pt
  tip: Pt
}

export interface GarmentAnchors {
  kind: GarmentKind
  top: number
  bottom: number
  neck: Pt | null
  shoulderL: Pt | null
  shoulderR: Pt | null
  underarmL: Pt | null
  underarmR: Pt | null
  hemL: Pt
  hemR: Pt
  waistL: Pt | null
  waistR: Pt | null
  crotchY: number | null
  ankleL: Pt | null
  ankleR: Pt | null
  /** Body-panel side boundaries from top to bottom (upper/dress). Left of outlineL is the left sleeve. */
  outlineL: Pt[] | null
  outlineR: Pt[] | null
  sleeveL: SleeveAnchor | null
  sleeveR: SleeveAnchor | null
}

export type GarmentIssue =
  | 'no_garment'
  | 'multiple_parts'
  | 'touches_edge'
  | 'hanger_removed'
  | 'anchors_estimated'
  | 'asymmetric'
  | 'low_resolution'
  | 'thin_coverage'
  | 'transparency_repaired'
  | 'broken_cutout'

export interface GarmentAnalysis {
  anchors: GarmentAnchors
  /** Area to keep (hanger hook trimmed off), with a small margin. */
  crop: { x: number; y: number; w: number; h: number }
  issues: GarmentIssue[]
  /** Opaque pixels of the kept garment / all pixels of the mask. */
  coverage: number
}

const OPAQUE = 128

type Run = [number, number]

function median(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Labels connected opaque regions on a coarse grid; returns the label grid and sizes. */
function components(alpha: ArrayLike<number>, w: number, h: number) {
  const cell = Math.max(1, Math.round(Math.max(w, h) / 160))
  const gw = Math.ceil(w / cell)
  const gh = Math.ceil(h / cell)
  const filled = new Uint8Array(gw * gh)
  for (let y = 0; y < h; y++) {
    const gy = Math.floor(y / cell) * gw
    for (let x = 0; x < w; x++) if (alpha[y * w + x] >= OPAQUE) filled[gy + Math.floor(x / cell)] = 1
  }
  const label = new Int32Array(gw * gh).fill(-1)
  const sizes: number[] = []
  const stack: number[] = []
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i] || label[i] !== -1) continue
    const id = sizes.length
    let size = 0
    stack.push(i)
    label[i] = id
    while (stack.length) {
      const j = stack.pop()!
      size++
      const jx = j % gw
      const jy = (j - jx) / gw
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = jx + dx
        const ny = jy + dy
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue
        const k = ny * gw + nx
        if (filled[k] && label[k] === -1) {
          label[k] = id
          stack.push(k)
        }
      }
    }
    sizes.push(size)
  }
  return { cell, gw, label, sizes }
}

export type SleeveHint = 'short_sleeve' | 'long_sleeve' | 'sleeveless' | null

/**
 * @param sleeveHint  catalog sleeve length if known; only used to tell long sleeves lying along
 *                the body apart from a sleeveless top when the mask shows no sleeve step.
 */
export function analyzeGarmentMask(
  alpha: ArrayLike<number>,
  w: number,
  h: number,
  kind: GarmentKind,
  sleeveHint: SleeveHint = null
): GarmentAnalysis {
  const issues = new Set<GarmentIssue>()
  const comp = components(alpha, w, h)
  const order = comp.sizes.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0])
  const total = w * h
  const empty = (): GarmentAnalysis => ({
    anchors: {
      kind, top: 0, bottom: h - 1, neck: null, shoulderL: null, shoulderR: null, underarmL: null, underarmR: null,
      hemL: { x: 0, y: h - 1 }, hemR: { x: w - 1, y: h - 1 }, waistL: null, waistR: null, crotchY: null,
      ankleL: null, ankleR: null, outlineL: null, outlineR: null, sleeveL: null, sleeveR: null,
    },
    crop: { x: 0, y: 0, w, h },
    issues: ['no_garment'],
    coverage: 0,
  })
  if (order.length === 0) return empty()
  const mainId = order[0][1]
  const cellArea = comp.cell * comp.cell
  if (order.length > 1 && order[1][0] >= order[0][0] * 0.18 && order[1][0] * cellArea >= total * 0.02) issues.add('multiple_parts')

  // Only pixels of the largest object are analysed (stray tags or specks are ignored).
  const inMain = (x: number, y: number) =>
    alpha[y * w + x] >= OPAQUE && comp.label[Math.floor(y / comp.cell) * comp.gw + Math.floor(x / comp.cell)] === mainId

  // Garment touching the image border = cut off, or background not removed.
  let borderHits = 0
  for (let x = 0; x < w; x++) borderHits += (alpha[x] >= OPAQUE ? 1 : 0) + (alpha[(h - 1) * w + x] >= OPAQUE ? 1 : 0)
  for (let y = 0; y < h; y++) borderHits += (alpha[y * w] >= OPAQUE ? 1 : 0) + (alpha[y * w + w - 1] >= OPAQUE ? 1 : 0)
  if (borderHits / (2 * (w + h)) > 0.03) issues.add('touches_edge')

  // Opaque runs per row.
  const rows: Run[][] = new Array(h)
  let minX = w
  let maxX = -1
  let minY = h
  let maxY = -1
  let opaque = 0
  for (let y = 0; y < h; y++) {
    const runs: Run[] = []
    let start = -1
    for (let x = 0; x <= w; x++) {
      const on = x < w && inMain(x, y)
      if (on) {
        opaque++
        if (start < 0) start = x
      } else if (start >= 0) {
        runs.push([start, x - 1])
        start = -1
      }
    }
    rows[y] = runs
    if (runs.length) {
      minY = Math.min(minY, y)
      maxY = y
      minX = Math.min(minX, runs[0][0])
      maxX = Math.max(maxX, runs[runs.length - 1][1])
    }
  }
  if (maxY < 0 || opaque < total * 0.02) return empty()
  const extentW = (y: number) => (rows[y].length ? rows[y][rows[y].length - 1][1] - rows[y][0][0] + 1 : 0)
  let maxRow = 0
  for (let y = minY; y <= maxY; y++) maxRow = Math.max(maxRow, extentW(y))

  // Hanger hook: a narrow stalk at the very top, roughly centred.
  let top = minY
  while (top < maxY && extentW(top) < maxRow * 0.1) top++
  const bboxCx = (minX + maxX) / 2
  if (kind !== 'lower' && top - minY >= (maxY - minY) * 0.012) {
    const hookRuns = rows[Math.floor((minY + top) / 2)]
    const hookCx = hookRuns.length ? (hookRuns[0][0] + hookRuns[hookRuns.length - 1][1]) / 2 : bboxCx
    if (Math.abs(hookCx - bboxCx) < (maxX - minX) * 0.25) issues.add('hanger_removed')
    else top = minY
  } else top = minY
  const bottom = maxY
  const H = bottom - top + 1
  const at = (frac: number) => Math.min(bottom, Math.max(top, Math.round(top + frac * H)))

  let keptOpaque = 0
  for (let y = top; y <= bottom; y++) for (const [s, e] of rows[y]) keptOpaque += e - s + 1
  const coverage = keptOpaque / total
  if (keptOpaque / ((maxX - minX + 1) * H) < 0.22) issues.add('thin_coverage')
  // Share of each row's extent that is solid. Real garments (even shrugs and long sleeves
  // hanging free) stay above ~0.55; a cut-out that kept only a print or the stripes of a
  // light fabric falls far below.
  let rowExtent = 0
  for (let y = top; y <= bottom; y++) rowExtent += extentW(y)
  if (keptOpaque / Math.max(1, rowExtent) < 0.4) issues.add('broken_cutout')
  if (Math.max(maxX - minX + 1, H) < 350) issues.add('low_resolution')

  const cx = bboxCx
  const colTop = (x: number, fromY: number, toY: number) => {
    const xi = Math.round(x)
    for (let y = fromY; y <= toY; y++) if (xi >= 0 && xi < w && inMain(xi, y)) return y
    return toY
  }
  const pad = 2
  const crop = {
    x: Math.max(0, minX - pad),
    y: Math.max(0, top - pad),
    w: Math.min(w, maxX + pad + 1) - Math.max(0, minX - pad),
    h: Math.min(h, bottom + pad + 1) - Math.max(0, top - pad),
  }

  if (kind === 'lower') {
    const wy = at(0.03)
    const waistL = { x: rows[wy][0]?.[0] ?? minX, y: top }
    const waistR = { x: rows[wy][rows[wy].length - 1]?.[1] ?? maxX, y: top }
    const hy = at(0.98)
    const hemL = { x: rows[hy][0]?.[0] ?? minX, y: bottom }
    const hemR = { x: rows[hy][rows[hy].length - 1]?.[1] ?? maxX, y: bottom }
    let crotchY: number | null = null
    for (let y = at(0.2); y <= at(0.9); y++) {
      const runs = rows[y]
      if (runs.length >= 2 && !runs.some(([s, e]) => s <= cx && cx <= e)) {
        crotchY = y
        break
      }
    }
    let ankleL: Pt | null = null
    let ankleR: Pt | null = null
    if (crotchY !== null) {
      const ay = at(0.97)
      const leftRuns = rows[ay].filter(r => (r[0] + r[1]) / 2 < cx)
      const rightRuns = rows[ay].filter(r => (r[0] + r[1]) / 2 >= cx)
      const widest = (rs: Run[]) => rs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a))
      if (leftRuns.length && rightRuns.length) {
        const l = widest(leftRuns)
        const r = widest(rightRuns)
        ankleL = { x: (l[0] + l[1]) / 2, y: bottom }
        ankleR = { x: (r[0] + r[1]) / 2, y: bottom }
      } else crotchY = null
    }
    return {
      anchors: {
        kind, top, bottom, neck: null, shoulderL: null, shoulderR: null, underarmL: null, underarmR: null,
        hemL, hemR, waistL, waistR, crotchY, ankleL, ankleR, outlineL: null, outlineR: null, sleeveL: null, sleeveR: null,
      },
      crop,
      issues: [...issues],
      coverage,
    }
  }

  // ---- upper / dress ----
  // Light fabrics, zips and button plackets leave small holes after background removal;
  // merge runs separated by small gaps so a row of the body is one piece.
  const gapLimit = Math.max(3, maxRow * 0.04)
  const merged: Run[][] = rows.map(runs => {
    const out: Run[] = []
    for (const r of runs) {
      const last = out[out.length - 1]
      if (last && r[0] - last[1] - 1 <= gapLimit) last[1] = r[1]
      else out.push([r[0], r[1]])
    }
    return out
  })
  const bodyRun = (y: number): Run | null => {
    const runs = merged[y]
    if (!runs || !runs.length) return null
    let best = runs[0]
    let bestD = Infinity
    for (const r of runs) {
      const d = cx < r[0] ? r[0] - cx : cx > r[1] ? cx - r[1] : 0
      if (d < bestD) {
        bestD = d
        best = r
      }
    }
    return best
  }
  const runW = (y: number) => {
    const r = bodyRun(y)
    return r ? r[1] - r[0] + 1 : 0
  }
  // Width of the run through the centre, median-smoothed over 5 rows.
  const widthAt = (y: number) => median([-2, -1, 0, 1, 2].map(k => runW(Math.min(bottom, Math.max(top, y + k)))))

  const band = kind === 'upper' ? [0.6, 0.85] : [0.3, 0.45]
  const bandWidths: number[] = []
  for (let y = at(band[0]); y <= at(band[1]); y += 2) bandWidths.push(widthAt(y))
  const bodyWidth = median(bandWidths) || maxX - minX + 1

  // Sleeves make the garment widest somewhere in its upper part. The underarm is where the
  // width falls back to the body width *below* that widest row (the shoulders above it are
  // narrow too, which is why the search must start from the widest row).
  let peakY = at(0.08)
  let peakW = 0
  for (let y = at(0.08); y <= at(kind === 'upper' ? 0.65 : 0.5); y += 1) {
    const w = widthAt(y)
    if (w > peakW) {
      peakW = w
      peakY = y
    }
  }
  let estimated = false
  let mergedSleeves = false
  let underarmY = -1
  if (peakW > bodyWidth * 1.18) {
    for (let y = peakY; y <= at(0.75); y++) {
      if (widthAt(y) <= bodyWidth * 1.1) {
        underarmY = y
        break
      }
    }
    // With long sleeves, a "step" in the lower half is the sleeves hanging away from a fitted
    // waist, not the armpit (which sits in the upper half, ~40% of a dress). Boxy and
    // cropped short-sleeve tops really do have their underarm lower (up to ~0.7).
    if (sleeveHint === 'long_sleeve' && underarmY > at(kind === 'upper' ? 0.5 : 0.4)) underarmY = -1
  }
  if (underarmY < 0) {
    estimated = true
    underarmY = at(kind === 'upper' ? 0.3 : 0.22)
    // No width step: sleeves hang down alongside the body (long sleeves) or there are none.
    mergedSleeves = sleeveHint === 'long_sleeve'
  }
  let underarmL: Pt
  let underarmR: Pt
  let panelBottomL: number
  let panelBottomR: number
  if (mergedSleeves) {
    // Long sleeves fused with the body: assume the body panel is the central ~64%.
    const w = widthAt(at(0.45)) * 0.64
    underarmL = { x: cx - w / 2, y: underarmY }
    underarmR = { x: cx + w / 2, y: underarmY }
    panelBottomL = underarmL.x
    panelBottomR = underarmR.x
  } else {
    const ur = bodyRun(Math.min(bottom, underarmY + Math.round(H * 0.02))) ?? [minX, maxX]
    underarmL = { x: ur[0], y: underarmY }
    underarmR = { x: ur[1], y: underarmY }
    if (underarmR.x - underarmL.x < (maxX - minX) * 0.25) {
      estimated = true
      underarmL = { x: cx - bodyWidth / 2, y: underarmY }
      underarmR = { x: cx + bodyWidth / 2, y: underarmY }
    }
    panelBottomL = NaN
    panelBottomR = NaN
  }
  const panelW = underarmR.x - underarmL.x
  const shoulderAt = (x: number): Pt => {
    const ys: number[] = []
    for (let k = -2; k <= 2; k++) ys.push(colTop(x + k * Math.max(1, panelW * 0.01), top, underarmY))
    return { x, y: median(ys) }
  }
  const shoulderL = shoulderAt(underarmL.x + panelW * 0.03)
  const shoulderR = shoulderAt(underarmR.x - panelW * 0.03)
  const neckX = (shoulderL.x + shoulderR.x) / 2
  let neckY = underarmY
  for (let x = neckX - panelW * 0.06; x <= neckX + panelW * 0.06; x += Math.max(1, panelW * 0.01)) {
    neckY = Math.min(neckY, colTop(x, top, underarmY))
  }
  // A collar sits at most a little above the shoulder seams; anything higher is a hanger
  // or a tag that survived background removal.
  neckY = Math.max(neckY, Math.min(shoulderL.y, shoulderR.y) - H * 0.06)
  const neck = { x: neckX, y: neckY }
  if (Math.abs(neckX - shoulderL.x - (shoulderR.x - neckX)) / Math.max(1, shoulderR.x - shoulderL.x) > 0.25) issues.add('asymmetric')

  let hemY = bottom
  for (let y = bottom; y > underarmY; y--) {
    if (runW(y) >= bodyWidth * 0.5) {
      hemY = y
      break
    }
  }
  const hr = mergedSleeves ? [panelBottomL, panelBottomR] : (bodyRun(hemY) ?? [underarmL.x, underarmR.x])
  const hemL = { x: hr[0], y: hemY }
  const hemR = { x: hr[1], y: hemY }

  // Side outlines of the body panel: shoulder -> underarm (straight), then the body edges.
  const outlineL: Pt[] = [{ x: shoulderL.x, y: top }, shoulderL, underarmL]
  const outlineR: Pt[] = [{ x: shoulderR.x, y: top }, shoulderR, underarmR]
  if (!mergedSleeves) {
    const step = Math.max(2, Math.round(H * 0.04))
    for (let y = underarmY + step; y < bottom; y += step) {
      const r = bodyRun(y)
      if (!r) continue
      // Never let the outline swing far inside the panel (a hole or a sleeve shadow).
      outlineL.push({ x: Math.min(r[0], underarmL.x + panelW * 0.15), y })
      outlineR.push({ x: Math.max(r[1], underarmR.x - panelW * 0.15), y })
    }
  }
  outlineL.push({ x: hemL.x, y: bottom })
  outlineR.push({ x: hemR.x, y: bottom })

  const boundaryX = (outline: Pt[], y: number) => {
    if (y <= outline[0].y) return outline[0].x
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1]
      const b = outline[i]
      if (y <= b.y) return a.x + ((b.x - a.x) * (y - a.y)) / Math.max(1, b.y - a.y)
    }
    return outline[outline.length - 1].x
  }
  const sleeve = (side: -1 | 1, pivot: Pt): SleeveAnchor | null => {
    const outline = side < 0 ? outlineL : outlineR
    let n = 0
    let sx = 0
    let sy = 0
    const pts: Pt[] = []
    // Pixels just outside the outline are the anti-aliased body edge or a flared hem,
    // not sleeve: only count pixels clearly beyond it.
    const margin = Math.max(2, panelW * 0.04)
    for (let y = top; y <= bottom; y += 2) {
      const bx = boundaryX(outline, y)
      for (const [s, e] of rows[y]) {
        for (let x = s; x <= e; x += 2) {
          if (side < 0 ? x < bx - margin : x > bx + margin) {
            n++
            sx += x
            sy += y
            if (n % 7 === 0) pts.push({ x, y })
          }
        }
      }
    }
    if (n * 4 < keptOpaque * 0.015 || pts.length < 4) return null
    const c = { x: sx / n, y: sy / n }
    const dx = c.x - pivot.x
    const dy = c.y - pivot.y
    const l = Math.hypot(dx, dy) || 1
    const ux = dx / l
    const uy = dy / l
    // Cuff = 95th percentile of how far sleeve pixels reach along the sleeve direction
    // (the maximum would follow a single stray pixel).
    const proj = pts.map(p => (p.x - pivot.x) * ux + (p.y - pivot.y) * uy).sort((a, b) => a - b)
    const reach = Math.max(l, proj[Math.floor(proj.length * 0.95)])
    return { pivot, tip: { x: pivot.x + ux * reach, y: pivot.y + uy * reach } }
  }

  if (estimated) issues.add('anchors_estimated')
  return {
    anchors: {
      kind, top, bottom, neck, shoulderL, shoulderR, underarmL, underarmR, hemL, hemR,
      waistL: null, waistR: null, crotchY: null, ankleL: null, ankleR: null,
      outlineL, outlineR,
      sleeveL: sleeve(-1, shoulderL),
      sleeveR: sleeve(1, shoulderR),
    },
    crop,
    issues: [...issues],
    coverage,
  }
}

/** Moves and scales anchors (e.g. into a cropped / resized sprite). */
export function transformAnchors(a: GarmentAnchors, dx: number, dy: number, k: number): GarmentAnchors {
  const p = (q: Pt | null) => (q ? { x: (q.x + dx) * k, y: (q.y + dy) * k } : null)
  const pp = (q: Pt) => ({ x: (q.x + dx) * k, y: (q.y + dy) * k })
  const s = (q: SleeveAnchor | null) => (q ? { pivot: pp(q.pivot), tip: pp(q.tip) } : null)
  return {
    kind: a.kind,
    top: (a.top + dy) * k,
    bottom: (a.bottom + dy) * k,
    neck: p(a.neck),
    shoulderL: p(a.shoulderL),
    shoulderR: p(a.shoulderR),
    underarmL: p(a.underarmL),
    underarmR: p(a.underarmR),
    hemL: pp(a.hemL),
    hemR: pp(a.hemR),
    waistL: p(a.waistL),
    waistR: p(a.waistR),
    crotchY: a.crotchY === null ? null : (a.crotchY + dy) * k,
    ankleL: p(a.ankleL),
    ankleR: p(a.ankleR),
    outlineL: a.outlineL ? a.outlineL.map(pp) : null,
    outlineR: a.outlineR ? a.outlineR.map(pp) : null,
    sleeveL: s(a.sleeveL),
    sleeveR: s(a.sleeveR),
  }
}

export type Suitability = 'good' | 'warning' | 'unsuitable'

/** Issues that make a photo unusable on the live camera; the rest are warnings. */
const BLOCKING: ReadonlySet<string> = new Set(['no_garment', 'multiple_parts', 'person_present', 'draped_garment', 'broken_cutout'])

export function suitabilityOf(issues: readonly string[]): Suitability {
  if (issues.some(i => BLOCKING.has(i))) return 'unsuitable'
  return issues.some(i => i !== 'hanger_removed') ? 'warning' : 'good'
}

export const ISSUE_TEXT: Record<string, string> = {
  no_garment: 'no garment was found after removing the background',
  multiple_parts: 'the photo contains several separate items',
  touches_edge: 'the garment is cut off by the photo edge, or the background was not fully removed',
  hanger_removed: 'a hanger hook was trimmed off',
  anchors_estimated: 'shoulder and underarm points had to be estimated',
  asymmetric: 'the garment is photographed at an angle',
  low_resolution: 'the photo is small, so the overlay may look soft',
  thin_coverage: 'the cut-out is thin or broken up (sheer fabric or a hanger left in)',
  person_present: 'a person or mannequin is wearing it, so their body would be pasted on you',
  draped_garment: 'draped garments such as saris cannot be mapped onto the torso',
  set_garment: 'it is a multi-piece set, so the pieces are drawn as one',
  hanger_or_tag: 'the hanger above the collar was erased; a price tag on the fabric may still show',
  transparency_repaired: 'background removal left see-through patches on light fabric; they were filled in',
  broken_cutout: 'background removal kept only parts of the fabric (e.g. the stripes of a white shirt)',
}

/**
 * Background removal often makes white / light fabric partly see-through. Everything enclosed
 * by the garment outline (not reachable from the image border through clear pixels) is made
 * opaque, except a soft rim along the outline and large enclosed openings (e.g. between straps).
 *
 * @returns the repaired alpha and the share of garment pixels that were changed.
 */
export function solidifyInterior(
  alpha: ArrayLike<number>,
  w: number,
  h: number
): { alpha: Uint8Array; repairedShare: number } {
  const n = w * h
  const out = Uint8Array.from(alpha as ArrayLike<number>)
  const CLEAR = 16
  // 1. outside = clear pixels connected to the border
  const outside = new Uint8Array(n)
  const stack: number[] = []
  const seed = (i: number) => {
    if (!outside[i] && out[i] < CLEAR) {
      outside[i] = 1
      stack.push(i)
    }
  }
  for (let x = 0; x < w; x++) {
    seed(x)
    seed((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    seed(y * w)
    seed(y * w + w - 1)
  }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w
    if (x > 0) seed(i - 1)
    if (x < w - 1) seed(i + 1)
    if (i >= w) seed(i - w)
    if (i < n - w) seed(i + w)
  }
  let inside = 0
  for (let i = 0; i < n; i++) if (!outside[i]) inside++
  if (inside === 0) return { alpha: out, repairedShare: 0 }

  // 2. enclosed clear holes: keep the big ones (real openings), fill the small ones
  const hole = new Int32Array(n).fill(-1)
  const keepHole: boolean[] = []
  for (let i = 0; i < n; i++) {
    if (outside[i] || out[i] >= CLEAR || hole[i] !== -1) continue
    const id = keepHole.length
    const members: number[] = [i]
    hole[i] = id
    for (let k = 0; k < members.length; k++) {
      const j = members[k]
      const x = j % w
      for (const nb of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) {
        if (nb < 0 || nb >= n || outside[nb] || out[nb] >= CLEAR || hole[nb] !== -1) continue
        hole[nb] = id
        members.push(nb)
      }
    }
    keepHole.push(members.length > inside * 0.01)
  }

  // 3. distance (city block) to anything that stays clear, to keep a soft anti-aliased rim
  const INF = 1 << 20
  const d = new Int32Array(n)
  for (let i = 0; i < n; i++) d[i] = outside[i] || (hole[i] >= 0 && keepHole[hole[i]]) ? 0 : INF
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1)
      if (y > 0) d[i] = Math.min(d[i], d[i - w] + 1)
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 1)
      if (y < h - 1) d[i] = Math.min(d[i], d[i + w] + 1)
    }
  const rim = Math.max(2, Math.round(Math.max(w, h) * 0.004))
  let changed = 0
  for (let i = 0; i < n; i++) {
    if (d[i] > rim && out[i] < 250) {
      out[i] = 255
      changed++
    }
  }
  return { alpha: out, repairedShare: changed / inside }
}
