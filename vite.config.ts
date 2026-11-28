import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FashnError, handleTryOn } from './supabase/functions/fashn-tryon/fashn.ts'

// Dev-server proxy targets for the FastAPI central server and a local Supabase stack.
const AI_TARGET = process.env.VITE_PROXY_AI_TARGET || 'http://127.0.0.1:8000'
const DEV_SUPA_TARGET = process.env.VITE_PROXY_SUPABASE_TARGET || 'http://127.0.0.1:54321'
const AI_PATHS = ['/api', '/health', '/embed', '/tag', '/assist', '/recommend', '/color-match', '/color-score', '/color-selfie', '/undertone']

const isLocal = (req: IncomingMessage) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/**
 * Dev-server only (never in builds): lets the Live Try-On garment batch step, which runs
 * in the browser with the existing background remover, save its output files.
 * Accepts requests from this machine only and writes only into fixed folders.
 */
function liveTryOnDevWriter(): Plugin {
  const targets: Record<string, string> = {
    garment: path.resolve('public/live-tryon/garments'),
    manifest: path.resolve('public/live-tryon'),
    evidence: path.resolve('../_livetryon_audit/evidence'),
  }
  return {
    name: 'fitsync-live-tryon-dev-writer',
    apply: 'serve',
    configureServer(server) {
      // public/live-tryon is not watched (see `server.watch` below), so Vite's list of public
      // files does not learn about assets the batch writes; serve them straight from disk.
      const types: Record<string, string> = { '.webp': 'image/webp', '.json': 'application/json' }
      server.middlewares.use('/live-tryon', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0])
        const file = path.join(targets.manifest, rel)
        const type = types[path.extname(file).toLowerCase()]
        if (!type || !file.startsWith(targets.manifest + path.sep) || !fs.existsSync(file)) return next()
        res.setHeader('Content-Type', type)
        res.setHeader('Cache-Control', 'no-cache')
        res.end(fs.readFileSync(file))
      })
      server.middlewares.use('/__dev/live-tryon/save', (req, res) => {
        const url = new URL(req.url ?? '', 'http://localhost')
        const dir = targets[url.searchParams.get('kind') ?? '']
        const name = url.searchParams.get('name') ?? ''
        if (req.method !== 'POST' || !isLocal(req) || !dir || !/^[a-z0-9][a-z0-9._-]{0,100}\.(webp|png|jpg|json)$/i.test(name)) {
          res.statusCode = 400
          res.end('bad request')
          return
        }
        readBody(req, 25 * 1024 * 1024)
          .then(body => {
            fs.mkdirSync(dir, { recursive: true })
            fs.writeFileSync(path.join(dir, name), body)
            res.end('ok')
          })
          .catch(() => {
            res.statusCode = 413
            res.end('too large')
          })
      })
    },
  }
}

/**
 * Dev-server only (never in builds): FASHN.ai try-on on localhost without deploying the
 * `fashn-tryon` edge function. Same logic and reply shapes (supabase/functions/fashn-tryon/fashn.ts).
 * The key is read from FASHN_API_KEY in .env.local: no VITE_ prefix, so it never reaches the
 * browser. Only this machine may call it, so nobody else on the network can spend credits.
 */
function fashnDevProxy(apiKey: string | undefined): Plugin {
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(body))
  }
  return {
    name: 'fitsync-fashn-dev-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/fashn-tryon', async (req, res) => {
        if (req.method !== 'POST' || !isLocal(req)) return send(res, 403, { status: 'error', message: 'Only this computer can use the local try-on.' })
        if (!apiKey) {
          return send(res, 503, { status: 'error', message: 'Add FASHN_API_KEY to .env.local and restart npm run dev to use FASHN on localhost.' })
        }
        try {
          const body = JSON.parse((await readBody(req, 25 * 1024 * 1024)).toString('utf8')) as Record<string, unknown>
          send(res, 200, await handleTryOn(body, apiKey, 'localhost', 25_000))
        } catch (err) {
          if (err instanceof FashnError) return send(res, err.status, { status: 'error', message: err.message })
          console.error('fashn dev proxy failed', err)
          send(res, 502, { status: 'error', message: 'The FASHN try-on service is not reachable right now. Try again in a moment.' })
        }
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  // '' prefix: also loads non-VITE_ variables, for server-side use only.
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), tailwindcss(), liveTryOnDevWriter(), fashnDevProxy(env.FASHN_API_KEY)],
    server: {
      host: true,
      port: 5173,
      allowedHosts: true,
      // Files written by the batch step must not reload the page that is running it.
      watch: { ignored: ['**/public/live-tryon/**'] },
      proxy: {
        ...Object.fromEntries(AI_PATHS.map(p => [p, { target: AI_TARGET, changeOrigin: true }])),
        '/_dev_supabase': {
          target: DEV_SUPA_TARGET,
          changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/_dev_supabase/, ''),
        },
      },
    },
  }
})
