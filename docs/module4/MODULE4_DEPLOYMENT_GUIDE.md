# FitSync Module 4 — Deployment Guide

> **Safety Gate:** Do not execute production Supabase migrations, deploy paid RunPod GPUs, or merge to `main` until you have reviewed all changes on `feature/module4-smart-fashion-iot` and tested locally in `mock` mode.

---

## 1. Local Development Setup (Zero Paid GPU Cost)

### 1.1 Frontend (React 19 + Vite PWA)
```bash
cp .env.example .env
# Fill in VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
# Keep VITE_AI_URL=http://localhost:8000 and VITE_TRYON_MODE=mock
npm ci
npm run dev
```

### 1.2 FastAPI Central Server (`ai/service/`)
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r ai/requirements.txt

# Optional local dev auth bypass (NEVER enable in production!)
export FITSYNC_ALLOW_DEV_AUTH=0
export SUPABASE_URL="https://<your-project>.supabase.co"
export SUPABASE_ANON_KEY="<your-supabase-anon-key>"
export SUPABASE_JWT_SECRET="<your-supabase-jwt-secret>"
export GEMINI_API_KEY="<your-server-side-gemini-key>"   # optional; falls back locally if unset

cd ai/service
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```
- Interactive Swagger docs: `http://localhost:8000/docs`
- The Webcam tab needs a secure page: open the app on `http://localhost:5173` in development, or over HTTPS when deployed.

### 1.3 Webcam Check
Open FitSync Studio → **Webcam** → **Start webcam**, stand about 2 m back, and let the countdown take a photo. The analysis should appear on the right within a few seconds.

---

## 2. Supabase Database & Private Storage Setup (Manual Approval Step)

1. Open **Supabase Dashboard → SQL Editor** and inspect [`supabase/migrations/20261124000100_module4_iot_smart_fashion.sql`](../../supabase/migrations/20261124000100_module4_iot_smart_fashion.sql).
2. Run the migration to create:
   - `public.iot_devices`, `public.iot_pairing_codes`, `public.capture_sessions`, `public.iot_commands`, `public.fashion_analysis`
   - Per-user Row Level Security policies on all 5 tables
   - Private Storage bucket `iot-captures` (`public = false`) with owner-only folder RLS policies.
   - Since 2026-12-03 the app no longer uses `iot_devices`, `iot_pairing_codes` or `iot_commands` (ESP32-CAM removed); they are left in place.
3. Verify in **Storage → Buckets** that `iot-captures` shows **Private** (NOT Public).
4. To roll back cleanly without affecting Modules 1–3, run [`supabase/migrations/20261124000100_module4_iot_smart_fashion.rollback.sql`](../../supabase/migrations/20261124000100_module4_iot_smart_fashion.rollback.sql).

---

## 3. FastAPI Central Server Deployment (Google Cloud Run)

```bash
cd ai
gcloud run deploy fitsync-ai \
  --source . \
  --region asia-southeast1 \
  --memory 4Gi \
  --cpu 2 \
  --allow-unauthenticated \
  --set-env-vars "ALLOW_ORIGINS=https://<your-netlify-site>.netlify.app,SUPABASE_URL=https://<project>.supabase.co,FITSYNC_ALLOW_DEV_AUTH=0"
```
Configure secrets via Cloud Run **Secret Manager** (never baked into the image):
- `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`.

---

## 4. Supabase Edge Function & RunPod GPU Deployment (Optional Live Mode)

1. Deploy the updated `catvton-tryon` Edge Function (supports Mode A mannequin, Mode B human photo, and job cancellation):
   ```bash
   supabase functions deploy catvton-tryon
   supabase secrets set RUNPOD_API_KEY=<key> RUNPOD_ENDPOINT_ID=<endpoint_id>
   ```
2. Rebuild the RunPod serverless Docker image from `runpod-worker/Dockerfile` so the worker picks up `person_source: "human_photo"` support.
3. Keep `active_workers = 0` and set a hard RunPod spending limit to avoid idle GPU charges.
4. Set `VITE_TRYON_MODE=edge_function` in Netlify **only** after verifying the endpoint.

