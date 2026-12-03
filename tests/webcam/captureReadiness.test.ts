import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CaptureReadiness, type ReadinessBody, type ReadinessInput } from '../../src/modules/webcam/captureReadiness.ts'

/** A person facing the camera, torso 200 px long, shifted sideways by dx px. */
function body(dx = 0): ReadinessBody {
  return {
    shoulderMid: { x: 300 + dx, y: 200 },
    hipMid: { x: 300 + dx, y: 400 },
    torsoLength: 200,
    facingRatio: 0.8,
    hipsEstimated: false,
  }
}

function at(now: number, b: ReadinessBody | null = body(), extra: Partial<ReadinessInput> = {}): ReadinessInput {
  return { now, issue: b ? null : 'no_body', body: b, autoEnabled: true, ...extra }
}

test('not ready while a tracking issue is reported', () => {
  const r = new CaptureReadiness()
  assert.deepEqual(r.update(at(0, body(), { issue: 'move_back' })), { phase: 'not_ready', issue: 'move_back' })
})

test('turned body asks to face the camera', () => {
  const r = new CaptureReadiness()
  assert.deepEqual(r.update(at(0, { ...body(), facingRatio: 0.4 })), { phase: 'not_ready', issue: 'turn_to_camera' })
})

test('holding still for 2 s starts a 3 s countdown', () => {
  const r = new CaptureReadiness()
  assert.deepEqual(r.update(at(0)), { phase: 'steadying', progress: 0 })
  assert.deepEqual(r.update(at(1000)), { phase: 'steadying', progress: 0.5 })
  assert.deepEqual(r.update(at(2000)), { phase: 'countdown', left: 3 })
  assert.deepEqual(r.update(at(3100)), { phase: 'countdown', left: 2 })
})

test('moving more than 4 % of torso length restarts the hold', () => {
  const r = new CaptureReadiness()
  r.update(at(0))
  assert.deepEqual(r.update(at(1500, body(10))), { phase: 'steadying', progress: 0 })
})

test('small jitter does not restart the hold', () => {
  const r = new CaptureReadiness()
  r.update(at(0))
  assert.deepEqual(r.update(at(1500, body(5))), { phase: 'steadying', progress: 0.75 })
})

test('walking out during the countdown cancels it', () => {
  const r = new CaptureReadiness()
  r.update(at(0))
  r.update(at(2000))
  assert.deepEqual(r.update(at(2500, null)), { phase: 'not_ready', issue: 'no_body' })
  assert.deepEqual(r.update(at(2600)), { phase: 'steadying', progress: 0 })
})

test('fires exactly once, then stays paused', () => {
  const r = new CaptureReadiness()
  r.update(at(0))
  r.update(at(2000))
  assert.deepEqual(r.update(at(5000)), { phase: 'fire' })
  assert.deepEqual(r.update(at(5100)), { phase: 'paused' })
  r.setPaused(false)
  assert.deepEqual(r.update(at(6000)), { phase: 'steadying', progress: 0 })
})

test('auto off reports ready but never counts down', () => {
  const r = new CaptureReadiness()
  for (let t = 0; t <= 6000; t += 500) {
    assert.deepEqual(r.update(at(t, body(), { autoEnabled: false })), { phase: 'ready' })
  }
})

test('startCountdown works with auto off', () => {
  const r = new CaptureReadiness()
  r.startCountdown(0)
  assert.deepEqual(r.update(at(1000, body(), { autoEnabled: false })), { phase: 'countdown', left: 2 })
  assert.deepEqual(r.update(at(3000, body(), { autoEnabled: false })), { phase: 'fire' })
})

test('hips out of view asks to show the hips, not to turn', () => {
  const r = new CaptureReadiness()
  assert.deepEqual(r.update(at(0, { ...body(), hipsEstimated: true })), { phase: 'not_ready', issue: 'show_hips' })
})

test('a manual countdown is not cancelled when the person is not ready', () => {
  const r = new CaptureReadiness()
  r.startCountdown(0)
  assert.deepEqual(r.update(at(1000, body(), { issue: 'move_back' })), { phase: 'countdown', left: 2 })
  assert.deepEqual(r.update(at(3000, null)), { phase: 'fire' })
})

test('a manual countdown runs on the clock alone while body tracking is unavailable', () => {
  const r = new CaptureReadiness()
  r.startCountdown(0)
  assert.deepEqual(r.update({ now: 1500, issue: null, body: null, autoEnabled: false }), { phase: 'countdown', left: 2 })
  assert.deepEqual(r.update({ now: 3000, issue: null, body: null, autoEnabled: false }), { phase: 'fire' })
})

test('reset keeps a paused machine paused', () => {
  const r = new CaptureReadiness()
  r.setPaused(true)
  r.reset()
  assert.deepEqual(r.update(at(0)), { phase: 'paused' })
  r.setPaused(false)
  assert.deepEqual(r.update(at(100)), { phase: 'steadying', progress: 0 })
})
