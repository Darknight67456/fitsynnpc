# FitSync Module 4 — Project Plan, Baseline Audit & Rollback Strategy

> **Note (2026-12-03):** the ESP32-CAM was removed and the laptop webcam (Webcam tab) replaces it. The firmware, device simulator and `/api/v1/iot/*` API no longer exist. This document is kept as the historical record.

**Branch:** `feature/module4-smart-fashion-iot`  
**Base Commit:** `9178a7e` (`Redesign the fitting room and add the English fashion catalog`)  
**Repository:** `Darknight67456/fitsynnpc`  
**Scope:** Extend FitSync Workshop 2 into an AI-Powered Smart Fashion & IoT Fitting Room (ESP32-CAM + FastAPI + Supabase + Fashion AI + Gemini Multimodal + CatVTON RunPod + Responsive PWA Frontend).

---

## 1. Repository Audit Summary

### 1.1 Existing Reusable Modules & Components

| Area | Existing Files | Status | Reuse Strategy for Module 4 |
|---|---|---|---|
| **Frontend Shell & Auth** | `src/App.tsx`, `src/lib/supabase.ts`, `src/lib/auth.tsx`, `src/components/*` | Working | Preserve all routes (`/`, `/catalog`, `/outfits`, `/stylist`, `/colors`, `/visualizer`, `/size`, `/insights`) and Supabase JWT auth. |
| **3D Studio & Fitting Room** | `src/pages/Visualizer.tsx`, `src/modules/avatar/Avatar3D.tsx`, `src/modules/fittingRoom/GarmentPicker.tsx`, `useFittingRoomItems.ts`, `useSavedLooks.ts` | Working | Keep intact as Mode 1 (**3D Studio**) inside `/visualizer`; add Mode 2 (**Smart IoT Camera**), Mode 3 (**AI Virtual Try-On**), Mode 4 (**Outfit Analysis**). |
| **Virtual Try-On Client** | `src/modules/tryon/AiTryOnPanel.tsx`, `aiTryOnService.ts`, `tryOnResults.ts` | Working (mock + edge_function) | Extend with Mode A (3D mannequin) and Mode B (captured human photo from ESP32-CAM) with explicit `person_source` handling. |
| **Body Profile & Types** | `src/types.ts`, `src/modules/profile/useBodyProfile.ts`, `BodyMeasurementsEditor.tsx` | Working | Preserve `ClothingItem`, `BodyProfile`, `SizeChartRow`, `Category` (`top`, `bottom`, `outerwear`, `dress`, `shoes`, `accessory`). |
| **AI Service Client** | `src/lib/ai.ts` | Working | Keep existing endpoints (`/embed`, `/tag`, `/assist`, `/recommend`, `/color-match`, `/color-score`, `/undertone`, `/color-selfie`); add typed `/api/v1/iot/*` and `/api/v1/fashion/*` clients. |
| **FastAPI AI Service** | `ai/service/main.py`, `features.py`, `tagger.py`, `stylist.py`, `recommend.py`, `colortheory.py`, `compat.py` | Working | Preserve all legacy endpoints; mount isolated routers from `ai/service/iot/` and `ai/service/smart_fashion/`. |
| **ML Training Scripts** | `ai/deepfashion/train_tagger.py`, `ai/polyvore/train_compat.py`, `ai/polyvore/train_itemtypes.py`, `ai/DATASETS.md` | Present, un-evaluated locally | Audit and add reproducible evaluation pipeline (accuracy, precision, recall, macro F1, per-class metrics, confusion matrix, latency, zero-shot vs trained). |
| **Supabase Edge Function** | `supabase/functions/catvton-tryon/index.ts` | Working (mannequin-only defaults) | Extend to allow `person_source: 'mannequin' | 'human_photo'` and cancellation/dedup without breaking existing mannequin calls. |
| **RunPod CatVTON Worker** | `runpod-worker/handler.py`, `preprocessor.py`, `fitsync_mask.py`, `catvton_pipeline.py`, `test_worker.py` | Working (6/6 CPU tests pass) | Audit mannequin-specific `reframe_mannequin_capture` and `verify_mask_torso_and_head_regions`; make human-photo mode safe. |

### 1.2 Existing Database Schema & Storage Contracts

Inspected across `supabase/*.sql` and `src/`:
- **Existing Postgres Tables (RLS-protected):**
  - `public.clothing_items` (extended by `add_dress_category.sql`, `add_accessory_types.sql`, `add_occasions.sql`)
  - `public.outfits` (`id`, `user_id`, `item_ids`, `occasion`, `created_at`)
  - `public.body_profiles` (`user_id`, `height_cm`, `weight_kg`, `chest`, `waist`, `hips`, `shoulder`, `fit_pref`, `skin_undertone`)
  - `public.wear_log` (`id`, `user_id`, `item_id`, `worn_on`, `created_at`)
- **Existing Storage Buckets:**
  - `wardrobe-images` (public URLs used by `UploadForm.tsx` for wardrobe garments)
- **Existing FastAPI Endpoints (`ai/service/main.py`):**
  - `GET /health`
  - `POST /embed`
  - `POST /recommend`
  - `POST /assist`
  - `POST /tag`
  - `POST /color-match`
  - `POST /color-score`
  - `POST /undertone`
  - `POST /color-selfie`

### 1.3 Missing Dependencies & Trained Model Weights

1. **Missing Trained Model Weights (verified in repo & Google Drive):**
   - `ai/service/tagger.joblib` (DeepFashion category/pattern/fabric classifier) — **NOT PRESENT**. Service currently falls back to Fashion-CLIP zero-shot.
   - `ai/service/itemtype.joblib` (Polyvore 6-class category + accessory subtype classifier) — **NOT PRESENT**. Service falls back to SegFormer + zero-shot.
   - `ai/service/compat.joblib` (Polyvore pairwise outfit compatibility scorer) — **NOT PRESENT**. Service falls back to cosine similarity.
2. **Python Environment Dependencies:**
   - `ai/requirements.txt` does not currently include `httpx` or `pytest` for automated API tests, nor `supabase` / `pyjwt` / `cryptography` for Supabase JWT verification and secure token hashing in Phase 2/3.
   - Deep learning runtime (`torch`, `transformers`, Hugging Face model caches `patrickjohncyh/fashion-clip` and `mattmdjaga/segformer_b2_clothes`) are not pre-installed in the lightweight dev environment; backend must cleanly support both full ML mode and deterministic lightweight test/fallback mode with explicit zero-shot vs trained reporting.
3. **Database Migrations Directory:**
   - Existing `supabase/` has ad-hoc `.sql` patch files (`wear_log.sql`, etc.), no `supabase/migrations/` directory yet. Module 4 will add version-controlled timestamped SQL migrations under `supabase/migrations/`.
4. **Hardware & PWA Gaps:**
   - No `hardware/esp32-cam/` directory or firmware.
   - No `scripts/device-simulator/` simulator.
   - No PWA `manifest.webmanifest` or service worker registration in `public/` / `index.html`.

---

## 2. Baseline Verification Results (Before Code Changes)

Executed on `feature/module4-smart-fashion-iot` at commit `9178a7e`:

| Check | Command | Result | Notes |
|---|---|---|---|
| Frontend install | `npm ci` | **PASS** | 262 packages installed; npm audit reported 11 advisories (9 moderate, 2 high). |
| Frontend lint | `npm run lint` (`eslint .`) | **PASS** | 0 errors, 0 warnings. |
| Frontend build | `npm run build` (`tsc -b && vite build`) | **PASS** | Built in 6.36s; chunk warning (`dist/assets/index-*.js` is 1,704.98 kB > 500 kB). |
| Color theory unit tests | `.venv/bin/python ai/service/test_colortheory.py` | **PASS** | 6/6 tests passed. |
| RunPod worker unit tests | `(cd runpod-worker && ../.venv/bin/python -m unittest test_worker -v)` | **PASS** | 6/6 CPU tests passed (19.49s). |

### Recorded Baseline Issues

1. **Missing trained model artifacts:** `tagger.joblib`, `itemtype.joblib`, `compat.joblib` are absent; zero-shot fallback is active without explicit confidence-calibration warnings in responses.
2. **Mannequin-only coupling in CatVTON path:** `supabase/functions/catvton-tryon/index.ts` unconditionally sets `reframe_person: true` and `mask_refinement: 'fitsync'`, and `runpod-worker/preprocessor.py` enforces faceless-mannequin head ratios (`head < 16%`). Sending a real ESP32-CAM human photograph through this unmodified path risks cutting or rejecting the user's photo.
3. **Unauthenticated FastAPI endpoints:** Legacy endpoints in `ai/service/main.py` have `allow_origins=['*']` by default and no JWT/device-token authentication. New `/api/v1/*` endpoints must enforce strict user JWT and scoped device token auth.
4. **Text-only Gemini integration:** `ask_llm()` in `ai/service/main.py` only sends plain text strings, has no multimodal image support, no Pydantic schema validation, and no wardrobe item ID verification.
5. **Frontend bundle size:** Main JS chunk is ~1.7 MB due to Three.js + ONNX background removal; avoid adding unnecessary heavy libraries in Module 4.
6. **Hardware board unverified:** Physical ESP32-CAM board variant, flash size, PSRAM presence, and external LED GPIO availability must be verified by the developer before flashing.

---

## 3. Phased Implementation Plan (Agents A–G)

| Phase | Owner Role | Deliverables | Gate / Verification |
|---|---|---|---|
| **Baseline + Phase 1** | Agents A & B | Branch setup, baseline audit, `MODULE4_PROJECT_PLAN.md`, `MODULE4_ARCHITECTURE.md`, `MODULE4_HARDWARE_SETUP.md`, `hardware/esp32-cam/` firmware + board profiles + native C++ unit tests | Baseline builds pass; C++ unit tests pass; PlatformIO build check (or documented toolchain status). |
| **Phase 2** | Agent C | FastAPI `/api/v1/iot/*` & `/api/v1/fashion/*` isolated modules, Pydantic schemas, device auth, idempotent command queue, image validation, async job states, Swagger docs, `MODULE4_API_SPEC.md` | `pytest` API & security tests pass; legacy endpoints unchanged. |
| **Phase 3** | Agent C | `supabase/migrations/` SQL migrations (`iot_devices`, `iot_commands`, `capture_sessions`, `fashion_analysis`), RLS policies, private storage bucket policies, token hashing/revocation, `MODULE4_DATABASE_SCHEMA.md` | Migration SQL lint/syntax verified; cross-user isolation tests pass. |
| **Phase 4** | Agent D | Fashion AI orchestration pipeline (`ai/service/smart_fashion/`): quality check, person/item detection, SegFormer segmentation, Fashion-CLIP embeddings, calibrated thresholds, low-confidence flags, explicit zero-shot vs trained metadata | Unit tests pass; legacy `/tag`, `/embed`, `/assist`, `/recommend`, `/color-match`, `/color-score` intact. |
| **Phase 5** | Agent E | Gemini multimodal analyzer (`google-genai` image + context -> strict Pydantic JSON), wardrobe ID verification, sizing guardrails, deterministic fallback when Gemini unavailable | Unit & mocked failure tests pass; zero invented IDs. |
| **Phase 6** | Agent E | Audit & extend `runpod-worker/` and `supabase/functions/catvton-tryon/` for Mode A (mannequin) vs Mode B (ESP32-CAM human photo), dedup, timeout/retry/cancel, mock labelling | `runpod-worker/test_worker.py` + new human-photo tests pass. |
| **Phase 7** | Agent D & G | Audit DeepFashion & Polyvore training scripts, reproducible evaluation script (accuracy, precision, recall, macro F1, per-class, confusion matrix, latency, zero-shot vs trained), RunPod training runbook, `MODULE4_AI_TRAINING.md` | Dry-run / real evaluation script executed and real metrics logged (zero fabricated numbers). |
| **Phase 8** | Agent F | Redesign `/visualizer` into FitSync Studio with 4 modes (**3D Studio**, **Smart IoT Camera**, **AI Virtual Try-On**, **Outfit Analysis**), `src/modules/iot/`, `src/modules/fashionAnalysis/`, mobile-first controls | `npm run lint` and `npm run build` pass; existing 3D mannequin, picker, try-on, saved looks verified. |
| **Phase 9** | Agent F | PWA manifest, mobile navigation polish, authenticated server-proxied preview / latest-frame fallback, HTTPS/mixed-content handling | Responsive build + PWA metadata validated. |
| **Phase 10** | Agent G | Device simulator (`scripts/device-simulator/`), full automated test suite, manual hardware checklist, `MODULE4_TEST_REPORT.md`, `MODULE4_DEPLOYMENT_GUIDE.md`, `MODULE4_DEMO_SCRIPT.md`, `.env.example` updates | All automated tests run and recorded (PASS / FAIL / NOT TESTED clearly separated). |

---

## 4. Rollback Strategy

1. **Git Branch Isolation:**
   - All Module 4 work is strictly confined to `feature/module4-smart-fashion-iot`. `main` remains untouched at commit `9178a7e`.
   - Instant full rollback: `git checkout main` (or `git revert` individual phase commits).
2. **Backend Isolation:**
   - New FastAPI modules live in `ai/service/iot/` and `ai/service/smart_fashion/` and are mounted via `app.include_router(...)` under `/api/v1/*`.
   - Disabling Module 4 backend routes requires removing two router mounts in `ai/service/main.py` without touching Modules 1–3 endpoints.
3. **Database Rollback:**
   - All new tables (`iot_devices`, `iot_commands`, `capture_sessions`, `fashion_analysis`) are additive and do not alter existing `clothing_items`, `outfits`, `body_profiles`, or `wear_log` columns.
   - Each forward migration in `supabase/migrations/` will include a companion documented rollback script (`DROP TABLE IF EXISTS ... CASCADE`) to restore the database cleanly if needed.
4. **Frontend Rollback:**
   - New UI modules live in `src/modules/iot/` and `src/modules/fashionAnalysis/`.
   - Existing `Avatar3D`, `GarmentPicker`, `AiTryOnPanel`, `useFittingRoomItems`, `useSavedLooks`, and `useBodyProfile` remain backwards compatible so reverting `src/pages/Visualizer.tsx` restores the Workshop 2 fitting room immediately.
5. **Paid Services Safety:**
   - `VITE_TRYON_MODE` stays `mock` in local development; RunPod GPU calls remain user-triggered only; no production migrations or cloud deployments run automatically.
