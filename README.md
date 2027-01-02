# FitSync

**FitSync** is a personal-use web app that helps you choose outfits from clothes you already own: catalogue your wardrobe, get occasion-based outfit ideas, mix and match with colour theory, and see outfits on yourself: live on your camera, or as a realistic AI try-on photo made from your own picture.

Built by **Group 8** for Workshop 2 (BAXU 3923), Faculty of AI and Cyber Security, UTeM. This is a **non-commercial academic prototype**.

---

## Features

| # | Module | Page | Status |
|---|--------|------|--------|
| 1 | **Digital Wardrobe** — upload clothing photos, background removal, auto-tagging (category, colour, pattern, fabric, season) | `/` | ✅ |
| 2 | **Occasion & Theme Outfits** — complete outfits for an event or theme, plus an AI stylist | `/outfits`, `/stylist` | ✅ |
| 3 | **Colour Theory Mix & Match** — complementary / analogous / triadic / neutral scoring, skin-undertone aware | `/colors` | ✅ |
| 4 | **Outfit Visualization (Virtual Try-On)** — live camera try-on (MediaPipe), AI try-on photo of your own picture with FASHN.ai (CatVTON as fallback), demo clothing catalog | `/visualizer`, `/catalog` | ✅ |
| 5 | **Size & Fit Recommendation** | `/size` | 🚧 coming soon |
| 6 | **Wardrobe Insights & Smart Shopping** | `/insights` | 🚧 coming soon |

### Module 4 in short
- **Live Try-On**: the laptop or phone camera with MediaPipe pose tracking; garment cut-outs follow your body on screen.
- **My Photo**: upload a full-body photo of yourself (kept in the browser tab only) and pick clothes from the catalog or your wardrobe.
- **Clothes sources**: *My wardrobe* (your Supabase items) and the *Catalog* (team demo garments), filtered for women's or men's clothes.
- **AI try-on photo**: your photo (or a clean camera frame) plus the real garment photo are sent to **FASHN.ai** (Try-On v1.6) — or to our **CatVTON** worker on **RunPod** — through a Supabase Edge Function. One garment per run; outerwear goes on last. It is a visual preview only — it does not prove fit or size.
- **Saved looks**: looks made of wardrobe items are saved to your account; looks that include catalog items are saved on the device.

---

## Architecture

```
Browser (React + Vite, Netlify)
 ├─ Supabase: Auth, Postgres (RLS), Storage (wardrobe-images)
 ├─ FitSync AI service (FastAPI, Google Cloud Run)  ← VITE_AI_URL
 │    /tag /embed /recommend /assist /color-match /color-score /undertone /color-selfie
 │    /api/v1/tryon                                  ← FASHN premium try-on (FASHN.ai Try-On v1.6)
 └─ Supabase Edge Function "catvton-tryon"           ← CatVTON try-on (free)
        └─ RunPod Serverless GPU: CatVTON + AutoMasker (runpod-worker/)
```

The FASHN and RunPod API keys live only in Supabase Edge Function secrets (or, on localhost, in `.env.local` without a `VITE_` prefix). Nothing secret is shipped to the browser.

---

## Tech stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS 4, React Router, MediaPipe Tasks Vision
- **Backend**: Supabase (Auth, Postgres with RLS, Storage, Edge Functions)
- **AI service**: Python, FastAPI, Fashion-CLIP, SegFormer clothes segmentation, scikit-learn models (`ai/`)
- **Virtual try-on**: FASHN.ai API; fallback CatVTON (diffusion) + DensePose + SCHP on RunPod Serverless (`runpod-worker/`)
- **Hosting**: Netlify (frontend), Google Cloud Run (AI service), RunPod (GPU)

---

## Getting started

### Prerequisites
- Node.js **22+** and npm
- A Supabase project (URL + anon key)
- Optional: Python 3.11 for the AI service

### Install and run
```bash
git clone https://github.com/Darknight67456/fitsynnpc.git
cd fitsynnpc
npm install
cp .env.example .env   # then fill in the values
npm run dev            # http://localhost:5173
```

### Environment variables (`.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_SUPABASE_URL` | ✅ | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | ✅ | Supabase anon (public) key |
| `VITE_AI_URL` | for Modules 1–3 AI features | FitSync AI service URL (default `http://localhost:8000`) |
| `VITE_TRYON_MODE` | optional | `mock` (default, no AI) or `edge_function` (real AI try-on) |

> ⚠️ Every `VITE_*` value is visible in the browser. Never put FASHN or RunPod keys, or the Supabase service-role key, in a `VITE_*` variable.

### FASHN premium try-on
FASHN runs through the FastAPI service (`POST /api/v1/tryon`), never from the browser. Put `FASHN_API_KEY` in `ai/service/.env`.
Clothes use the `tryon-v1.6` model; shoes use `tryon-max`, with the same key (bags and accessories are not supported).
Each garment in an outfit is its own run and uses 1 FASHN credit (USD 0.075), so a top, bottom and shoes use 3. Users must tick a FASHN consent box first. Limits: `FASHN_USER_DAILY_CAP`
(default 15 per user per day) and `FASHN_DAILY_CAP` (default 50 per server per day); repeat requests for the same photo
and garment come from a cache and use no credit.

### Scripts
| Command | What it does |
|---------|--------------|
| `npm run dev` | Start the dev server |
| `npm run build` | Type-check and build to `dist/` |
| `npm run lint` | Run ESLint |
| `npm run preview` | Serve the production build locally |

---

## Supabase setup

Tables used by the app: `clothing_items`, `outfits`, `body_profiles`, `wear_log`, plus the storage bucket `wardrobe-images`. Each user can only see their own rows (RLS).

Extra SQL to run once in **SQL Editor** (in `supabase/`):
- `add_dress_category.sql`, `add_accessory_types.sql`, `add_occasions.sql`, `wear_log.sql`

**Authentication → URL Configuration**: add your local URL and the Netlify site URL to *Site URL* / *Redirect URLs*, otherwise Google sign-in and email links will not return to the app.

### AI try-on edge functions (Module 4)
**CatVTON (free engine):**
1. Deploy `supabase/functions/catvton-tryon/index.ts` as an Edge Function named **`catvton-tryon`** (dashboard editor or `supabase functions deploy catvton-tryon`). Keep *Verify JWT* on.
2. Add the secrets (**Edge Functions → Secrets**):
   - `RUNPOD_API_KEY` — your RunPod API key
   - `RUNPOD_ENDPOINT_ID` — the RunPod serverless endpoint ID
3. Set `VITE_TRYON_MODE=edge_function` in the frontend environment.

The function checks the user's session, makes sure wardrobe garments belong to that user, starts a RunPod job and returns a signed job id that the browser polls during cold starts.

---

## RunPod worker (`runpod-worker/`)

CatVTON + AutoMasker (DensePose + SCHP) serverless worker, with FitSync mask refinement for sleeves and mannequin reframing.

- **Build**: from the `Dockerfile` (CUDA 12.1, PyTorch 2.4). RunPod can build it straight from a GitHub repository.
- **Recommended endpoint settings**: previous-generation GPUs only (16–24 GB: A4000, A4500, RTX 4000 Ada, A5000, L4, 3090 — latest-gen GPUs need a CUDA 12.8+ image), active workers **0**, max workers **1**, idle timeout 5 s, execution timeout 600 s, container disk 30 GB, allowed CUDA 12.1+.
- **Test**: send `runpod-worker/test_input.json` from the endpoint's *Requests* tab. The first run downloads the models and takes a few minutes.
- **Local unit tests** (CPU, mocked model): `python -m unittest test_worker` inside `runpod-worker/`.
- **Cost**: billed per second only while a worker runs; roughly a few US cents per try-on photo.

---

## AI service (`ai/`)

FastAPI service used by Modules 1–3.

```bash
cd ai
pip install -r requirements.txt
cd service
uvicorn main:app --reload --port 8000
```

Deployed with the included `Dockerfile` to Google Cloud Run (`gcloud run deploy --source .`). Training notebooks and scripts live in `ai/notebooks`, `ai/deepfashion` and `ai/polyvore`. Dataset sources, licences and citations are recorded in [`ai/DATASETS.md`](ai/DATASETS.md).

---

## Demo clothing catalog

The `/catalog` page reads `public/demo-catalog/catalog.json` (33 garments). It is separate from users' wardrobes and is never written to Supabase.

- Kept garments and their confirmed categories: `scripts/demo_catalog_selection.json`
- Rebuild from the team dataset: `python scripts/build_demo_catalog.py --dataset "Dataset Cloth.zip" --manifest FitSync_Cloth_manifest.json --out public/demo-catalog`
- Trim an existing catalog to the selection: `python scripts/apply_catalog_selection.py --catalog public/demo-catalog --selection scripts/demo_catalog_selection.json --backup <folder>`

Usage rights for catalog photos are tracked per item in **Catalog → Review**; the live GPU path only accepts photos whose rights are confirmed.

---

## Deploying to Netlify

`netlify.toml` builds with `npm run build` and publishes `dist/` (single-page-app redirect included).

1. Connect the GitHub repository in Netlify.
2. Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AI_URL` and `VITE_TRYON_MODE` under **Site configuration → Environment variables**.
3. Add the Netlify URL to Supabase **Authentication → URL Configuration**.

> **Private repo on Netlify's free plan:** builds are blocked with *"Unrecognized Git contributor"* when the commit author is not a member of the Netlify team. Merge pull requests from a Netlify team member's GitHub account using **"Create a merge commit"** (not squash or rebase), or upload `dist/` manually under **Deploys**.

---

## Project structure

```
src/
  pages/               Wardrobe, Outfits, Stylist, Colors, Visualizer (fitting room), DemoCatalog, Login…
  modules/
    wardrobe/          upload, photo tools (colour, background removal), wardrobe hooks
    liveTryOn/         camera, MediaPipe pose tracking, 2D garment overlay
    catalog/           demo catalog loading, review, colours
    fittingRoom/       garment picker, photo upload, device-saved looks
    tryon/             AI try-on panel and service (mock / edge function)
  lib/                 Supabase client, auth actions, AI service client
ai/                    FastAPI AI service, training notebooks and scripts
runpod-worker/         CatVTON serverless worker (Docker)
supabase/              SQL migrations and the catvton-tryon edge function
scripts/               catalog build/trim
public/                MediaPipe models, demo catalog, live try-on garments, icons
```

---

## Licences and credits

- **CatVTON** — CC BY-NC-SA 4.0 (non-commercial use only); used here for an academic prototype.
- **MakeHuman / MPFB2** base mesh and targets — CC0.
- **Fashion-CLIP**, **SegFormer**, **DensePose**, **SCHP** — see their own licences.
- Datasets (Polyvore Outfits, DeepFashion, Rent the Runway / ModCloth fit data, ANSUR II) — see [`ai/DATASETS.md`](ai/DATASETS.md) for terms and citations.
- Demo catalog images are for demonstration only; check usage rights before any reuse.

UI inspired at a high level by AI styling apps; no third-party code or design assets were copied.
