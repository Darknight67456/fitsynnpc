// FASHN.ai try-on client shared by the `fashn-tryon` edge function (Deno) and the
// localhost dev proxy in vite.config.ts (Node). Plain fetch only, no runtime-specific APIs.
//
// FASHN API (docs.fashn.ai): POST /v1/run { model_name: 'tryon-v1.6', inputs }, then
// GET /v1/status/{id} until 'completed' or 'failed'. 1 credit (USD 0.075) per output;
// failed predictions are not charged.

const FASHN = 'https://api.fashn.ai/v1'
export const FASHN_MODEL = 'tryon-v1.6'

// FitSync (CatVTON-style) categories -> FASHN categories.
export const FASHN_CATEGORY: Record<string, string> = { upper_body: 'tops', lower_body: 'bottoms', dresses: 'one-pieces' }
const MODES = new Set(['performance', 'balanced', 'quality'])
// Base64 text of an 8 MB image.
const MAX_IMAGE_CHARS = 11_000_000
// v1.6 'balanced' takes ~8 s.
const POLL_MS = 1_500

export interface FashnStatus {
  id: string
  status: 'starting' | 'in_queue' | 'processing' | 'completed' | 'failed'
  output?: string[]
  error?: { name?: string; message?: string } | null
}

/** A failure with a message that can be shown to the user, and the HTTP status to reply with. */
export class FashnError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const API_ERRORS: Record<string, string> = {
  UnauthorizedAccess: 'AI try-on is not configured correctly (the FASHN key was rejected).',
  OutOfCredits: 'The FASHN account has run out of credits. Top up at app.fashn.ai, then try again.',
  RateLimitExceeded: 'Too many try-on requests right now. Wait a few seconds and try again.',
  ConcurrencyLimitExceeded: 'Several try-ons are already running. Wait for them to finish and try again.',
}

// Runtime errors of a failed prediction (no credits are charged for these).
const RUN_ERRORS: Record<string, string> = {
  ImageLoadError: 'FASHN could not read one of the pictures. Try another photo.',
  ContentModerationError: 'FASHN declined this picture under its content rules. Try another photo.',
  InputValidationError: 'FASHN did not accept one of the pictures (size or shape). Try another photo.',
  PoseError: 'FASHN could not find a body in your photo. Use a photo where you stand fully in view, facing the camera.',
}

async function call(apiKey: string, path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(`${FASHN}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const name = typeof body.error === 'string' ? body.error : ''
    console.error('FASHN API error', res.status, name, body.message)
    throw new FashnError(
      API_ERRORS[name] ?? 'The FASHN try-on service is not available right now. Try again in a moment.',
      res.status === 429 ? 429 : 502
    )
  }
  return body
}

export function isImageDataUrl(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith('data:image/') && v.length <= MAX_IMAGE_CHARS
}

/** Checks the browser's request; returns the FASHN inputs or throws a FashnError (400). */
export function tryOnInputs(body: Record<string, unknown>): Record<string, unknown> {
  const { person_image, garment_image, category } = body
  if (!isImageDataUrl(person_image)) throw new FashnError('The person photo is missing or too large.', 400)
  if (!isImageDataUrl(garment_image)) throw new FashnError('The garment photo is missing or too large.', 400)
  if (typeof category !== 'string' || !FASHN_CATEGORY[category]) throw new FashnError('Unsupported garment category.', 400)
  return {
    model_image: person_image,
    garment_image,
    category: FASHN_CATEGORY[category],
    garment_photo_type: 'auto',
    mode: typeof body.mode === 'string' && MODES.has(body.mode) ? body.mode : 'balanced',
    moderation_level: 'permissive',
    seed: Number.isInteger(body.seed) ? body.seed : 42,
    num_samples: 1,
    output_format: 'jpeg',
    // The image comes back inline: nothing of the user's is left on a public CDN URL.
    return_base64: true,
  }
}

export async function startPrediction(apiKey: string, inputs: Record<string, unknown>): Promise<string> {
  const started = await call(apiKey, 'run', { method: 'POST', body: JSON.stringify({ model_name: FASHN_MODEL, inputs }) })
  if (typeof started.id !== 'string') {
    console.error('FASHN run returned no id', started.error)
    throw new FashnError('FASHN did not start the try-on. Try again in a moment.', 502)
  }
  return started.id
}

export async function predictionStatus(apiKey: string, id: string): Promise<FashnStatus> {
  return (await call(apiKey, `status/${encodeURIComponent(id)}`)) as unknown as FashnStatus
}

/** Polls until the prediction ends or `waitMs` passes; returns the last status. */
export async function waitForPrediction(apiKey: string, id: string, waitMs: number): Promise<FashnStatus> {
  let job: FashnStatus = { id, status: 'starting' }
  const until = Date.now() + waitMs
  while (job.status !== 'completed' && job.status !== 'failed' && Date.now() < until) {
    await new Promise(r => setTimeout(r, POLL_MS))
    job = await predictionStatus(apiKey, id)
  }
  return job
}

export type TryOnOutcome =
  | { status: 'success'; image_base64: string; metrics: { provider: 'fashn'; model: string } }
  | { status: 'pending'; provider_status: FashnStatus['status'] }

/** The reply body for a status; a failed prediction throws a FashnError. */
export function outcomeOf(job: FashnStatus): TryOnOutcome {
  if (job.status === 'completed') {
    let image = job.output?.[0]
    if (!image) throw new FashnError('The try-on finished without an image. Try again.', 502)
    // return_base64 gives a data URI; add the prefix in case only the base64 text comes back.
    if (!image.startsWith('data:') && !image.startsWith('http')) image = `data:image/jpeg;base64,${image}`
    return { status: 'success', image_base64: image, metrics: { provider: 'fashn', model: FASHN_MODEL } }
  }
  if (job.status === 'failed') {
    const name = job.error?.name ?? ''
    console.error('FASHN prediction failed', job.id, name, job.error?.message)
    throw new FashnError(RUN_ERRORS[name] ?? 'FASHN could not make this try-on photo. Try again or pick another garment.', 502)
  }
  return { status: 'pending', provider_status: job.status }
}

// Job ids handed to the browser are signed, so one caller cannot poll another caller's result.
async function hmac(text: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))
  return Array.from(new Uint8Array(sig).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
}
export async function signJob(jobId: string, owner: string, secret: string) {
  return `${jobId}.${await hmac(`${owner}:${jobId}`, secret)}`
}
export async function verifyJob(token: string, owner: string, secret: string): Promise<string | null> {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const jobId = token.slice(0, dot)
  return (await hmac(`${owner}:${jobId}`, secret)) === token.slice(dot + 1) ? jobId : null
}

/**
 * One browser request (start a try-on, or check `{ job_id }`), runtime-independent.
 * `owner` identifies the caller (the user id; 'localhost' for the dev proxy).
 */
export async function handleTryOn(body: Record<string, unknown>, apiKey: string, owner: string, inlineWaitMs: number) {
  if (typeof body.job_id === 'string') {
    const jobId = await verifyJob(body.job_id, owner, apiKey)
    if (!jobId) throw new FashnError('Unknown try-on job.', 403)
    return withJob(outcomeOf(await predictionStatus(apiKey, jobId)), jobId, owner, apiKey)
  }
  const id = await startPrediction(apiKey, tryOnInputs(body))
  return withJob(outcomeOf(await waitForPrediction(apiKey, id, inlineWaitMs)), id, owner, apiKey)
}

async function withJob(outcome: TryOnOutcome, id: string, owner: string, apiKey: string) {
  return outcome.status === 'pending' ? { ...outcome, job_id: await signJob(id, owner, apiKey) } : outcome
}
