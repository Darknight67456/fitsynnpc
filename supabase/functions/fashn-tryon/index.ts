// FitSync: secure proxy from the browser to the FASHN.ai virtual try-on API.
//
// Secret (set with `supabase secrets set FASHN_API_KEY=...`, never in VITE_* or frontend code):
//   FASHN_API_KEY   API key from https://app.fashn.ai/api
// Provided by Supabase automatically: SUPABASE_URL, SUPABASE_ANON_KEY.
//
// Same request/reply shapes as catvton-tryon, so the browser can switch providers freely:
//   1. Start a job:  { person_image, garment_image, category, garment_source, garment_id, mode? }
//   2. Check a job:  { job_id }   (job_id is the signed token returned by call 1)
// Replies: { status: 'success', image_base64, metrics } | { status: 'pending', job_id, provider_status } | { status: 'error', message }
//
// During development the same logic runs in the Vite dev server instead (vite.config.ts,
// /__dev/fashn-tryon), so nothing has to be deployed to try FASHN on localhost.

import { createClient } from 'npm:@supabase/supabase-js@2.49.4'
import { FashnError, handleTryOn } from './fashn.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const SOURCES = new Set(['wardrobe', 'demo_catalog'])
// Wait this long before handing the browser a job id to poll.
const INLINE_WAIT_MS = 25_000

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
const fail = (message: string, status = 400) => reply({ status: 'error', message }, status)

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return fail('Use POST.', 405)

  const apiKey = Deno.env.get('FASHN_API_KEY')
  if (!apiKey) return fail('FASHN try-on is not configured on the server yet.', 503)

  // Who is calling? Uses the caller's own session, so RLS applies to every query below.
  const authHeader = req.headers.get('Authorization') ?? ''
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError || !userData.user) return fail('Please log in again.', 401)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail('The request body is not valid JSON.')
  }

  try {
    if (typeof body.job_id !== 'string') {
      // Wardrobe garments must belong to the caller (RLS hides other users' rows).
      const { garment_source, garment_id } = body
      if (typeof garment_source !== 'string' || !SOURCES.has(garment_source)) return fail('Unknown garment source.')
      if (garment_source === 'wardrobe') {
        if (typeof garment_id !== 'string') return fail('Missing garment id.')
        const { data: owned, error } = await supabase.from('clothing_items').select('id').eq('id', garment_id).maybeSingle()
        if (error || !owned) return fail('That garment is not in your wardrobe.', 403)
      }
    }
    return reply(await handleTryOn(body, apiKey, userData.user.id, INLINE_WAIT_MS))
  } catch (err) {
    if (err instanceof FashnError) return fail(err.message, err.status)
    console.error('fashn-tryon failed', err)
    return fail('The FASHN try-on service is not reachable right now. Try again in a moment.', 502)
  }
})
