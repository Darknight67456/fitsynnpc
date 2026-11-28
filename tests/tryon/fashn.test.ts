import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FashnError, handleTryOn, outcomeOf, signJob, tryOnInputs, verifyJob } from '../../supabase/functions/fashn-tryon/fashn.ts'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

test('try-on inputs map FitSync categories to FASHN and keep results inline', () => {
  const inputs = tryOnInputs({ person_image: PNG, garment_image: PNG, category: 'lower_body' })
  assert.equal(inputs.category, 'bottoms')
  assert.equal(inputs.model_image, PNG)
  assert.equal(inputs.return_base64, true)
  assert.equal(inputs.mode, 'balanced')
  assert.equal(tryOnInputs({ person_image: PNG, garment_image: PNG, category: 'dresses', mode: 'quality' }).category, 'one-pieces')
})

test('bad requests are refused before any credit is spent', () => {
  assert.throws(() => tryOnInputs({ person_image: 'https://x/y.jpg', garment_image: PNG, category: 'upper_body' }), FashnError)
  assert.throws(() => tryOnInputs({ person_image: PNG, garment_image: PNG, category: 'shoes' }), FashnError)
})

test('a completed prediction becomes an image data URL', () => {
  const done = outcomeOf({ id: 'a', status: 'completed', output: ['data:image/jpeg;base64,AAAA'] })
  assert.deepEqual(done, { status: 'success', image_base64: 'data:image/jpeg;base64,AAAA', metrics: { provider: 'fashn', model: 'tryon-v1.6' } })
  const bare = outcomeOf({ id: 'a', status: 'completed', output: ['AAAA'] })
  assert.equal(bare.status === 'success' && bare.image_base64, 'data:image/jpeg;base64,AAAA')
  assert.deepEqual(outcomeOf({ id: 'a', status: 'in_queue' }), { status: 'pending', provider_status: 'in_queue' })
})

test('a failed prediction gives a message the user can act on', () => {
  assert.throws(
    () => outcomeOf({ id: 'a', status: 'failed', error: { name: 'PoseError', message: 'no pose' } }),
    (err: unknown) => err instanceof FashnError && /body/.test(err.message) && err.status === 502
  )
})

test('job ids only verify for the caller that started them', async () => {
  const token = await signJob('job-1', 'user-a', 'secret')
  assert.equal(await verifyJob(token, 'user-a', 'secret'), 'job-1')
  assert.equal(await verifyJob(token, 'user-b', 'secret'), null)
  await assert.rejects(handleTryOn({ job_id: token }, 'secret', 'user-b', 0), (err: unknown) => err instanceof FashnError && err.status === 403)
})
