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
- LAN access for ESP32-CAM: find your host IP (`ip a` / `ipconfig`) and point ESP32-CAM `server http://<HOST_LAN_IP>:8000`.

### 1.3 Simulator Verification (Before Connecting Hardware)
```bash
# 1. Open FitSync Studio -> IoT Camera -> Pair camera -> Generate code
# 2. Run the ESP32-CAM simulator with that code:
python3 scripts/device-simulator/simulator.py \
  --server http://localhost:8000 \
  --pairing-code <8_CHAR_CODE> \
  --image runpod-worker/samples/mannequin_front_768x1024.png
```

---

## 2. Supabase Database & Private Storage Setup (Manual Approval Step)

1. Open **Supabase Dashboard → SQL Editor** and inspect [`supabase/migrations/20261124000100_module4_iot_smart_fashion.sql`](../../supabase/migrations/20261124000100_module4_iot_smart_fashion.sql).
2. Run the migration to create:
   - `public.iot_devices`, `public.iot_pairing_codes`, `public.capture_sessions`, `public.iot_commands`, `public.fashion_analysis`
   - Per-user Row Level Security policies on all 5 tables
   - Private Storage bucket `iot-captures` (`public = false`) with owner-only folder RLS policies.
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

---

## 5. ESP32-CAM Hardware Deployment

Follow [`docs/module4/MODULE4_HARDWARE_SETUP.md`](./MODULE4_HARDWARE_SETUP.md):
1. Confirm physical board model, flash, PSRAM, and optional LED wiring.
2. Set `#define FITSYNC_HARDWARE_VERIFIED 1` in gitignored `hardware/esp32-cam/include/fitsync_config.h`.
3. Flash with `pio run -e ai_thinker_esp32_cam -t upload`.
4. Provision Wi-Fi, server URL, and pairing code over 115200-baud serial (`wifi`, `server`, `pair`).
5. Never expose ESP32 local port 80 to the public internet.
