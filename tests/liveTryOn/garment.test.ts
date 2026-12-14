import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeGarmentMask, solidifyInterior, suitabilityOf, transformAnchors } from '../../src/modules/liveTryOn/garmentGeometry.ts'
import { bilinearMap, fitGarment, pointInPolygon, triangleAffine } from '../../src/modules/liveTryOn/garmentFit.ts'
import { BodyTracker, type BodyFrame } from '../../src/modules/liveTryOn/bodyTracker.ts'
import { GestureTrigger, topGesture } from '../../src/modules/liveTryOn/gestureTrigger.ts'
import { longSleeveMask, mask, person, realisticTeeMask, stageView, trousersMask, tshirtMask } from './fixtures.ts'

const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`)

test('T-shirt anchors: shoulders, underarms, neckline, hem and sleeves', () => {
  const r = analyzeGarmentMask(tshirtMask(), 400, 400, 'upper')
  const a = r.anchors
  // The synthetic mask is small, so only the resolution warning is expected.
  assert.deepEqual(r.issues, ['low_resolution'])
  near(a.underarmL!.y, 150, 2, 'underarm y')
  near(a.underarmL!.x, 120, 1, 'underarm left x')
  near(a.underarmR!.x, 279, 1, 'underarm right x')
  near(a.shoulderL!.y, 60, 1, 'left shoulder seam y')
  near(a.shoulderL!.x, 125, 2, 'left shoulder seam x')
  near(a.neck!.x, 200, 2, 'neckline x')
  near(a.neck!.y, 60, 1, 'neckline y')
  near(a.hemL.y, 289, 1, 'hem y')
  assert.ok(a.sleeveL && a.sleeveR, 'both sleeves found')
  assert.ok(a.sleeveL!.tip.x < 90, 'left sleeve points left')
  assert.equal(suitabilityOf(r.issues), 'warning')
})

test('realistic tee: underarm found below the widest (sleeve) rows, not at the narrow top; placket gap ignored', () => {
  const r = analyzeGarmentMask(realisticTeeMask(), 600, 600, 'upper', 'short_sleeve')
  const a = r.anchors
  assert.ok(!r.issues.includes('anchors_estimated'), r.issues.join(','))
  near(a.underarmL!.y, 210, 3, 'underarm y')
  near(a.underarmL!.x, 180, 2, 'underarm left x (body edge, not the sleeve edge)')
  near(a.underarmR!.x, 419, 2, 'underarm right x')
  near(a.shoulderL!.x, 187, 3, 'left seam above the body edge')
  assert.ok(a.shoulderL!.y >= 94 && a.shoulderL!.y <= 111, `left seam on the shoulder slope (${a.shoulderL!.y})`)
  near(a.neck!.y, 80, 1, 'neckline at the collar top')
  assert.ok(a.sleeveL && a.sleeveL.tip.x < 120, 'left sleeve found')
  for (const p of a.outlineL!) assert.ok(p.x <= 215, `left outline stays at the body edge (${p.x})`)
})

test('flared hem slivers outside the body edge do not drag the sleeve cuff down to the hem', () => {
  const a = realisticTeeMask()
  for (const [x0, x1] of [[174, 180], [420, 426]]) for (let y = 300; y < 440; y++) for (let x = x0; x < x1; x++) a[y * 600 + x] = 255
  const s = analyzeGarmentMask(a, 600, 600, 'upper', 'short_sleeve').anchors
  assert.ok(s.sleeveL && s.sleeveL.tip.y <= 230 && s.sleeveL.tip.x < 120, `left cuff ${JSON.stringify(s.sleeveL?.tip)}`)
  assert.ok(s.sleeveR && s.sleeveR.tip.y <= 230 && s.sleeveR.tip.x > 480, `right cuff ${JSON.stringify(s.sleeveR?.tip)}`)
})

test('a hanger bar that survives trimming is not taken as the collar', () => {
  const a = realisticTeeMask()
  for (const [x0, y0, x1, y1] of [[297, 20, 303, 50], [230, 50, 370, 80]]) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) a[y * 600 + x] = 255
  const r = analyzeGarmentMask(a, 600, 600, 'upper', 'short_sleeve')
  assert.ok(r.anchors.neck!.y >= 65, `neckline not on the hanger (${r.anchors.neck!.y})`)
})

test('see-through patches from background removal are filled; real openings and the outside stay clear', () => {
  const w = 200
  const a = mask(w, 200, [[20, 20, 180, 180]])
  for (let y = 60; y < 100; y++) for (let x = 40; x < 80; x++) a[y * w + x] = 90 // light fabric, half transparent
  for (let y = 120; y < 124; y++) for (let x = 50; x < 54; x++) a[y * w + x] = 0 // pin hole
  for (let y = 110; y < 160; y++) for (let x = 110; x < 160; x++) a[y * w + x] = 0 // real opening (~10%)
  for (let x = 20; x < 180; x++) a[20 * w + x] = 120 // anti-aliased top edge
  const { alpha, repairedShare } = solidifyInterior(a, w, 200)
  assert.equal(alpha[80 * w + 60], 255, 'semi-transparent patch filled')
  assert.equal(alpha[121 * w + 51], 255, 'pin hole filled')
  assert.equal(alpha[135 * w + 135], 0, 'large opening kept')
  assert.equal(alpha[5 * w + 5], 0, 'outside untouched')
  assert.equal(alpha[20 * w + 100], 120, 'soft rim along the outline kept')
  assert.ok(repairedShare > 0.05 && repairedShare < 0.1, `repaired share ${repairedShare}`)
  // A clean mask is left alone.
  assert.equal(solidifyInterior(mask(w, 200, [[20, 20, 180, 180]]), w, 200).repairedShare, 0)
})

test('long sleeves lying along the body: body panel assumed central, flagged as estimated', () => {
  const r = analyzeGarmentMask(longSleeveMask(), 600, 600, 'upper', 'long_sleeve')
  assert.ok(r.issues.includes('anchors_estimated'))
  const w = r.anchors.underarmR!.x - r.anchors.underarmL!.x
  near(w, 340 * 0.64, 4, 'panel width = 64% of the full width')
  assert.ok(r.anchors.sleeveL && r.anchors.sleeveR, 'sleeves still split off')
})

test('fitted jacket with long sleeves flaring out: the waist is not mistaken for the underarm', () => {
  const w = 600
  const a = mask(w, 600, [[210, 80, 390, 320], [235, 320, 365, 480]]) // shoulders/chest, nipped waist
  for (let y = 100; y < 470; y++) {
    const out = Math.round((y - 100) * 0.22)
    for (let x = 150 - out; x < 210 - out * 0.3; x++) a[y * w + x] = 255
    for (let x = 390 + out * 0.3; x < 450 + out; x++) a[y * w + Math.round(x)] = 255
  }
  const r = analyzeGarmentMask(a, w, 600, 'upper', 'long_sleeve')
  const H = r.anchors.bottom - r.anchors.top
  assert.ok(r.anchors.underarmL!.y - r.anchors.top <= H * 0.5, `underarm at ${r.anchors.underarmL!.y}`)
})

test('boxy cropped tee: a low underarm (~0.58 of the length) is still accepted', () => {
  const r = analyzeGarmentMask(mask(600, 600, [[180, 95, 420, 300], [70, 110, 180, 215], [420, 110, 530, 215]]), 600, 600, 'upper', 'short_sleeve')
  assert.ok(!r.issues.includes('anchors_estimated'), r.issues.join(','))
  near(r.anchors.underarmL!.y, 215, 3, 'underarm y')
})

test('hanger hook above the collar is trimmed off, not taken as the neckline', () => {
  const r = analyzeGarmentMask(tshirtMask(true), 400, 400, 'upper')
  assert.ok(r.issues.includes('hanger_removed'))
  assert.equal(r.anchors.top, 60)
  near(r.anchors.neck!.y, 60, 1, 'neckline after trimming')
  assert.ok(r.crop.y >= 55, `crop starts below the hook (${r.crop.y})`)
})

test('trousers: waistband, crotch and ankles', () => {
  const a = analyzeGarmentMask(trousersMask(), 300, 500, 'lower').anchors
  assert.equal(a.waistL!.x, 80)
  assert.equal(a.waistR!.x, 219)
  assert.ok(a.crotchY !== null && Math.abs(a.crotchY - 120) <= 2)
  near(a.ankleL!.x, 112, 1, 'left ankle')
  near(a.ankleR!.x, 187, 1, 'right ankle')
})

test('unsuitable masks are reported, not drawn', () => {
  assert.ok(analyzeGarmentMask(new Uint8Array(200 * 200), 200, 200, 'upper').issues.includes('no_garment'))
  const two = analyzeGarmentMask(mask(400, 200, [[10, 10, 180, 190], [220, 10, 390, 190]]), 400, 200, 'upper')
  assert.ok(two.issues.includes('multiple_parts'))
  assert.equal(suitabilityOf(two.issues), 'unsuitable')
  const edge = analyzeGarmentMask(mask(200, 200, [[0, 0, 200, 200]]), 200, 200, 'upper')
  assert.ok(edge.issues.includes('touches_edge'))
  assert.equal(suitabilityOf(['person_present']), 'unsuitable')
  assert.equal(suitabilityOf(['draped_garment']), 'unsuitable')
  assert.equal(suitabilityOf(['hanger_removed']), 'good')
  // Background removal kept only the dark stripes of a white shirt (joined by the collar).
  const stripes: [number, number, number, number][] = [[60, 40, 340, 60]]
  for (let x = 60; x < 340; x += 28) stripes.push([x, 40, x + 6, 380])
  const broken = analyzeGarmentMask(mask(400, 400, stripes), 400, 400, 'upper')
  assert.ok(broken.issues.includes('broken_cutout'), broken.issues.join(','))
  assert.equal(suitabilityOf(broken.issues), 'unsuitable')
})

function bodyOf(spec: Parameters<typeof person>[0] = {}, mirror = true): BodyFrame {
  const t = new BodyTracker()
  let b: BodyFrame | null = null
  for (let i = 0; i < 3; i++) b = t.update(person(spec), stageView(mirror), i * 33).body
  return b!
}

const tee = { category: 'top' as const, tags: ['short-sleeve'] }
const teeAnchors = analyzeGarmentMask(tshirtMask(), 400, 400, 'upper').anchors

test('fit: seams sit on the shoulders with ease, neckline at the neck base, centred', () => {
  const body = bodyOf()
  const fit = fitGarment(tee, teeAnchors, body)!
  const [tl, tr] = fit.quad
  near(Math.hypot(tr.x - tl.x, tr.y - tl.y), body.shoulderWidth * 1.2, 0.5, 'seam width = 1.2 x shoulder width')
  near((tl.x + tr.x) / 2, body.shoulderMid.x, 0.5, 'centred on the torso')
  // The neckline must be above the shoulder line (the old renderer put the hanger there and the collar too low).
  assert.ok(fit.neck!.y < body.shoulderMid.y, `neckline ${fit.neck!.y} above shoulders ${body.shoulderMid.y}`)
  near(fit.neck!.y, body.shoulderMid.y - body.shoulderWidth * 0.07, 1, 'neckline at seam height (flat collar)')
  const hemY = (fit.quad[2].y + fit.quad[3].y) / 2
  assert.ok(hemY > body.hipMid.y - body.torsoLength * 0.1 && hemY < body.hipMid.y + body.torsoLength * 0.45, `hem ${hemY} near hips ${body.hipMid.y}`)
})

test('fit scales with distance and keeps proportions', () => {
  const far = fitGarment(tee, teeAnchors, bodyOf({ sw: 90 }))!
  const close = fitGarment(tee, teeAnchors, bodyOf({ sw: 180, shoulderY: 180 }))!
  near(close.scale / far.scale, 2, 0.01, 'scale ratio')
  const h = (f: typeof far) => (f.quad[3].y - f.quad[0].y) / (f.quad[1].x - f.quad[0].x)
  near(h(close), h(far), 0.01, 'height/width ratio unchanged')
})

test('fit follows a shoulder tilt', () => {
  const roll = (10 * Math.PI) / 180
  const fit = fitGarment(tee, teeAnchors, bodyOf({ roll }, false))!
  const [tl, tr] = fit.quad
  near(Math.atan2(tr.y - tl.y, tr.x - tl.x), roll, 0.02, 'top edge angle')
})

test('sleeves turn towards the arms (arms down = sleeves point down)', () => {
  const fit = fitGarment(tee, teeAnchors, bodyOf())!
  const leftDir = fit.sleeveL!.angle + Math.atan2(teeAnchors.sleeveL!.tip.y - teeAnchors.sleeveL!.pivot.y, teeAnchors.sleeveL!.tip.x - teeAnchors.sleeveL!.pivot.x)
  // Pointing mostly downwards on screen (between 45 and 135 degrees).
  assert.ok(leftDir > Math.PI / 4 && leftDir < (3 * Math.PI) / 4, `left sleeve direction ${(leftDir * 180) / Math.PI} deg`)
})

test('trousers: waist above the hip joints, hems at the ankles', () => {
  const body = bodyOf()
  const a = analyzeGarmentMask(trousersMask(), 300, 500, 'lower').anchors
  const fit = fitGarment({ category: 'bottom', tags: [] }, a, body)!
  assert.ok(fit.quad[0].y < body.hipMid.y)
  // The hem line is one bilinear edge across both legs, so a leg centre lands within a few px of its ankle.
  near(fit.map(a.ankleL!).x, body.legL.ankle!.x, 3, 'left hem on left ankle')
  near(fit.map(a.ankleL!).y, body.legL.ankle!.y, 0.5, 'hem height at ankle')
  near(fit.map(a.ankleR!).x, body.legR.ankle!.x, 3, 'right hem on right ankle')
})

test('triangle affine and bilinear map hit their control points exactly', () => {
  const s: [number, number][] = [[0, 0], [100, 0], [0, 50]]
  const d: [number, number][] = [[10, 20], [110, 40], [0, 80]]
  const m = triangleAffine(...(s.map(([x, y]) => ({ x, y })) as [never, never, never]), ...(d.map(([x, y]) => ({ x, y })) as [never, never, never]))!
  for (let i = 0; i < 3; i++) {
    const [x, y] = s[i]
    near(m[0] * x + m[2] * y + m[4], d[i][0], 1e-9, 'x')
    near(m[1] * x + m[3] * y + m[5], d[i][1], 1e-9, 'y')
  }
  const map = bilinearMap(
    { tl: { x: 0, y: 0 }, tr: { x: 10, y: 0 }, br: { x: 10, y: 10 }, bl: { x: 0, y: 10 } },
    { tl: { x: 5, y: 5 }, tr: { x: 25, y: 5 }, br: { x: 30, y: 30 }, bl: { x: 0, y: 30 } }
  )
  assert.deepEqual(map({ x: 10, y: 10 }), { x: 30, y: 30 })
  assert.ok(pointInPolygon({ x: 5, y: 5 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]))
})

test('anchors move with crop and resize', () => {
  const a = transformAnchors(teeAnchors, -100, -50, 0.5)
  near(a.neck!.x, (teeAnchors.neck!.x - 100) * 0.5, 1e-9, 'neck x')
  near(a.hemL.y, (teeAnchors.hemL.y - 50) * 0.5, 1e-9, 'hem y')
})

test('gesture trigger: 1 s hold at >= 0.80, debounced, cooldown, paused', () => {
  const V = (s: number) => ({ gesture: 'Victory', score: s })
  const run = (t: GestureTrigger, seq: { gesture: string | null; score: number }[]) =>
    seq.reduce<number[]>((fires, s, i) => (t.update(i * 100, s).fired ? [...fires, i * 100] : fires), [])
  assert.deepEqual(run(new GestureTrigger(), Array(15).fill(V(0.9))), [1000])
  assert.deepEqual(run(new GestureTrigger(), Array(30).fill(V(0.79))), [])
  assert.deepEqual(run(new GestureTrigger(), [...Array(8).fill(V(0.9)), ...Array(10).fill({ gesture: null, score: 0 })]), [])
  assert.deepEqual(run(new GestureTrigger(), [...Array(5).fill(V(0.9)), { gesture: null, score: 0 }, { gesture: null, score: 0 }, ...Array(6).fill(V(0.9))]), [1000])
  assert.equal(run(new GestureTrigger(), Array(80).fill(V(0.95))).length, 2)
  const p = new GestureTrigger()
  p.setPaused(true)
  assert.deepEqual(run(p, Array(20).fill(V(0.95))), [])
  assert.deepEqual(topGesture([[{ categoryName: 'Open_Palm', score: 0.9 }], [{ categoryName: 'Victory', score: 0.82 }]]), { gesture: 'Victory', score: 0.82 })
})
