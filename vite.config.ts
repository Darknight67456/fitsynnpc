import { defineConfig } from 'vite'
import react from '@tailwindcss/vite'
import reactPlugin from '@vitejs/plugin-react'

const AI_TARGET = process.env.VITE_PROXY_AI_TARGET || 'http://127.0.0.1:8000'
const DEV_SUPA_TARGET = process.env.VITE_PROXY_SUPABASE_TARGET || 'http://127.0.0.1:54321'

export default defineConfig({
  plugins: [reactPlugin(), react()],
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': { target: AI_TARGET, changeOrigin: true },
      '/health': { target: AI_TARGET, changeOrigin: true },
      '/embed': { target: AI_TARGET, changeOrigin: true },
      '/tag': { target: AI_TARGET, changeOrigin: true },
      '/assist': { target: AI_TARGET, changeOrigin: true },
      '/recommend': { target: AI_TARGET, changeOrigin: true },
      '/color-match': { target: AI_TARGET, changeOrigin: true },
      '/color-score': { target: AI_TARGET, changeOrigin: true },
      '/color-selfie': { target: AI_TARGET, changeOrigin: true },
      '/undertone': { target: AI_TARGET, changeOrigin: true },
      '/_dev_supabase': {
        target: DEV_SUPA_TARGET,
        changeOrigin: true,
        rewrite: path => path.replace(/^\/_dev_supabase/, ''),
      },
    },
  },
})