import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OneEuroFilter } from '../../src/modules/liveTryOn/oneEuro.ts'
import { BodyTracker } from '../../src/modules/liveTryOn/bodyTracker.ts'
import { toStage, visibleCrop } from '../../src/modules/liveTryOn/poseMath.ts'
import { person, stageView, VIDEO_H, VIDEO_W } from './fixtures.ts'

const std = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length)
}

/** Seeded noise so the tests are repeatable. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296 - 0.5
  }
}

test('One Euro filter removes most jitter on a still point', () => {
  const f = new OneEuroFilter()
  const r = rng(1)
  const raw: number[] = []
  const out: number[] = []
  for (let i = 0; i < 120; i++) {
    const v = 200 + r() * 6 // +-3 px jitter at 30 fps (typical for a still person)
    raw.push(v)
    out.push(f.filter(v, i * 33))
  }
  assert.ok(std(out.slice(20)) < std(raw.slice(20)) * 0.4, `filtered std ${std(out.slice(20))} vs raw ${std(raw.slice(20))}`)
})

test('One Euro filter follows a fast move with little lag', () => {
  const f = new OneEuroFilter()
  let last = 0
  // 600 px/s sideways movement for one second at 30 fps.
  for (let i = 0; i <= 30; i++) last = f.filter(100 + 20 * i, i * 33)
  const truth = 100 + 20 * 30
  assert.ok(truth - last < 25, `lag ${truth - last}px`)
})

test('cover crop and mirroring map landmarks onto the 3:4 stage', () => {
  const crop = visibleCrop(VIDEO_W, VIDEO_H)
  assert.equal(Math.round(crop.sw), 540)
  const view = stageView(false)
  // Centre of the frame -> centre of the stage; mirroring flips x only.
  assert.deepEqual(toStage({ x: 0.5, y: 0.5 }, view), { x: 225, y: 300 })
  const p = toStage({ x: 0.6, y: 0.4 }, view)
  const m = toStage({ x: 0.6, y: 0.4 }, stageView(true))
  assert.ok(Math.abs(p.x + m.x - 450) < 1e-9 && p.y === m.y)
})

function track(t: BodyTracker, frames: ReturnType<typeof person>[], mirror = true, start = 0) {
  return frames.map((lm, i) => t.update(lm, stageView(mirror), start + i * 33))
}

test('upright user: overlay appears after two good frames, shoulders in screen order', () => {
  const t = new BodyTracker()
  const out = track(t, [person(), person(), person()])
  assert.equal(out[0].body, null)
  const b = out[2].body!
  assert.ok(b)
  assert.ok(b.shoulderL.x < b.shoulderR.x)
  // 120 video px at 0.8333 stage px per video px.
  assert.ok(Math.abs(b.shoulderWidth - 100) < 1, `shoulder width ${b.shoulderWidth}`)
  assert.ok(Math.abs(b.shoulderAngle) < 1e-6)
  assert.ok(b.neck.y < b.shoulderMid.y, 'neck base above the shoulder line')
})

test('mirror on/off gives mirrored positions and the same sizes', () => {
  const a = track(new BodyTracker(), [person({ cx: 560 }), person({ cx: 560 }), person({ cx: 560 })], true)[2].body!
  const b = track(new BodyTracker(), [person({ cx: 560 }), person({ cx: 560 }), person({ cx: 560 })], false)[2].body!
  assert.ok(Math.abs(a.shoulderMid.x + b.shoulderMid.x - 450) < 1e-6)
  assert.ok(Math.abs(a.shoulderWidth - b.shoulderWidth) < 1e-6)
})

test('moving closer scales the torso proportionally', () => {
  const near = track(new BodyTracker(), [1, 2, 3].map(() => person({ sw: 180, shoulderY: 200 })))[2].body!
  const far = track(new BodyTracker(), [1, 2, 3].map(() => person({ sw: 90 })))[2].body!
  assert.ok(Math.abs(near.shoulderWidth / far.shoulderWidth - 2) < 0.01)
  assert.ok(Math.abs(near.torsoLength / far.torsoLength - 2) < 0.01)
})

test('shoulder tilt is measured', () => {
  const roll = (8 * Math.PI) / 180
  const b = track(new BodyTracker(), [1, 2, 3].map(() => person({ roll })), false)[2].body!
  assert.ok(Math.abs(b.shoulderAngle - roll) < 0.01, `angle ${b.shoulderAngle}`)
})

test('hips briefly missing: tops stay on with estimated hips, then guidance', () => {
  const t = new BodyTracker()
  track(t, [person(), person(), person()])
  const lost = track(t, Array.from({ length: 40 }, () => person({ hipVis: 0.1 })), true, 99)
  assert.ok(lost[0].body?.hipsEstimated, 'estimated hips right after loss')
  assert.ok(Math.abs(lost[0].body!.torsoLength - 130) < 3)
  const after = lost[lost.length - 1]
  assert.equal(after.body, null)
  assert.equal(after.issue, 'show_hips')
})

test('leaving the frame hides the overlay and asks to step in', () => {
  const t = new BodyTracker()
  track(t, [person(), person(), person()])
  const gone = track(t, Array.from({ length: 10 }, () => person({ vis: 0.05 })), true, 99)
  assert.ok(gone[0].body, 'one bad frame is bridged')
  assert.equal(gone[9].body, null)
  assert.equal(gone[9].issue, 'no_body')
})

test('standing outside the fitting area or too close gives guidance', () => {
  const side = track(new BodyTracker(), [person({ cx: 1000 })])[0]
  assert.equal(side.issue, 'outside_area')
  const close = track(new BodyTracker(), [person({ sw: 400, shoulderY: 150 })])[0]
  assert.equal(close.issue, 'move_back')
})

test('landmark jitter is damped in the torso used for the garment', () => {
  const t = new BodyTracker()
  const r = rng(7)
  const xs: number[] = []
  const raw: number[] = []
  for (let i = 0; i < 90; i++) {
    const dx = r() * 10
    raw.push(640 + dx)
    const b = t.update(person({ cx: 640 + dx }), stageView(false), i * 33).body
    if (b && i > 20) xs.push(b.shoulderMid.x)
  }
  const rawStage = raw.slice(21).map(x => x * (600 / 720))
  assert.ok(std(xs) < std(rawStage) * 0.4, `smoothed ${std(xs)} vs raw ${std(rawStage)}`)
})
