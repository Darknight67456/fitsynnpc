# FitSync Module 4 — System Architecture

> The ESP32-CAM was removed on 2026-12-03. The laptop webcam (Webcam tab) replaces it.

## 1. End-to-End Target Architecture

```text
+----------------------------------+                               +----------------------------------------+
|  Browser: FitSync PWA            |   HTTPS (Supabase user JWT)   |         FastAPI Central Server         |
|  (React 19 + Vite)               | ----------------------------> |           (ai/service/)                |
|  /visualizer (FitSync Studio)    |  POST /api/v1/fashion/analyze |  +----------------------------------+  |
|  1. 3D Studio                    |  GET  /api/v1/fashion/...     |  | Capture sessions (capture/)      |  |
|  2. Live Try-On (2D overlay)     |  POST /api/v1/tryon           |  | - User auth (Supabase JWT)       |  |
|  3. Webcam (live position tips,  |                               |  | - Upload validation & quality    |  |
|     auto capture; MediaPipe runs |                               |  | - Private photo storage          |  |
|     in the browser)              |                               |  +----------------------------------+  |
|  4. AI Virtual Try-On            |                               |  +----------------------------------+  |
|  5. Outfit Analysis              |                               |  | Smart Fashion Engine             |  |
+----------------+-----------------+                               |  | (ai/service/smart_fashion/)      |  |
                 |                                                 |  | - Quality check & SegFormer      |  |
                 |                                                 |  | - Fashion-CLIP + tagger/itemtype |  |
                 |                                                 |  | - Color theory + Polyvore compat |  |
                 |                                                 |  | - Gemini Multimodal + fallback   |  |
                 |                                                 |  +----------------------------------+  |
                 |                                                 +-------------------+--------------------+
                 |                                                                     |
                 |                                 +-----------------------------------+-------------------+
                 |                                 v                                                       v
                 |                  +------------------------------+                        +-----------------------------+
                 |                  |          Supabase            |                        |     Google Gemini API       |
                 |                  |  - Auth (User JWT)           |                        |  - Server-side API key only |
                 |                  |  - Postgres + RLS            |                        |  - Multimodal outfit review |
                 |                  |    * capture_sessions        |                        |  - Pydantic JSON validation |
                 |                  |    * fashion_analysis        |                        |  - Wardrobe ID grounding    |
                 |                  |  - Private Storage Bucket    |                        +-----------------------------+
                 |                  |    (iot-captures, signed URL)|
                 |                  +------------------------------+
                 |
                 | Explicit user click ONLY (never auto-triggered per frame)
                 v
+------------------------------+      +-------------------------------+
| Supabase Edge Function       | ---> | RunPod Serverless GPU Worker  |
| (catvton-tryon)              |      | (runpod-worker/)              |
| - Mode A: 3D Mannequin       |      | - CatVTON + AutoMasker        |
| - Mode B: Human Photo        |      | - Mock mode preserved locally |
|   (webcam or upload)         |      +-------------------------------+
+------------------------------+
```

The private bucket keeps its original name `iot-captures` so existing stored photos stay reachable.

---

## 2. Core Architectural Principles

### 2.1 Webcam Capture (Browser-Side Live Checks)
- The Webcam tab opens the laptop webcam only after the user clicks **Start webcam**. Leaving the tab or pressing **Stop camera** releases it.
- MediaPipe pose (and the ✌️ hand gesture) run **in the browser** on every frame. They give one tip at a time: step back, face the camera, show your hips, or "Ready ✓".
- When the person is ready and holds still for 2 s, a 3-2-1 countdown takes one 768×1024 frame. A Capture button and the ✌️ gesture do the same.
- A blur check (variance of the Laplacian) runs on the frame in the browser. A blurry frame is only sent if the user chooses **Analyse anyway**.
- Only that one frame is uploaded, via `POST /api/v1/fashion/analyze` with the user JWT. No video and no per-frame data leave the browser.

### 2.2 Security & Credential Isolation
| Principal | Credential Type | Stored Where | Capabilities |
|---|---|---|---|
| **End User (Browser / Phone)** | Supabase JWT (`Authorization: Bearer <jwt>`) | Browser session (Supabase Auth) | Access only own sessions, analyses, wardrobe, and try-on jobs (enforced by RLS + FastAPI auth). |
| **FastAPI Server** | `GEMINI_API_KEY`, optional `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` | Server `.env` / Cloud Run secrets only | Never returned in API responses or logs. |
| **Supabase Edge Function** | `RUNPOD_API_KEY`, `RUNPOD_ENDPOINT_ID` | Supabase Edge Function secrets | Proxies authenticated try-on requests to RunPod. |

### 2.3 Camera Access
- Browsers allow the webcam only on secure pages: `https://` or `http://localhost`.
- Errors are shown in plain words: permission blocked, no camera found, or camera busy in another app or tab. **Upload photo** keeps working in every case.

### 2.4 Asynchronous Job State Machine

Long-running computer vision, Gemini analysis, and RunPod GPU inference can run as background jobs (`async_mode`) so the upload request returns quickly.

```text
queued ──► uploaded ──► classifying ──► generating_recommendations ──► completed
  │            │              │                      │
  └────────────┴──────────────┴──────────────────────┴──► failed | cancelled
```

- State transitions are persisted per `capture_session` / analysis job.
- Clients poll `GET /api/v1/fashion/analysis/{session_id}` (or subscribe to Supabase Realtime on `capture_sessions` / `fashion_analysis`).

### 2.5 Separation of Training vs. Inference & Privacy Controls
- **Training workflow (`ai/deepfashion/`, `ai/polyvore/`):** Runs offline or on dedicated ephemeral RunPod training pods using only licensed academic datasets (`DeepFashion`, `Polyvore Outfits`).
- **Inference workflow (`ai/service/`, `runpod-worker/`):** Strictly read-only with respect to model weights. Users' webcam and uploaded photos are **never** automatically ingested into training datasets.
- **Retention:** Photos are stored in a private bucket (`iot-captures`) only for explicit user-approved captures; users can permanently delete any capture session and its associated image + analysis via `DELETE /api/v1/fashion/analysis/{session_id}`.

---

## 3. Target Repository Layout (Adapted to `fitsynnpc`)

```text
fitsynnpc/
├── ai/
│   ├── service/
│   │   ├── main.py              # Existing legacy endpoints + mounted /api/v1 routers
│   │   ├── features.py          # Fashion-CLIP embeddings
│   │   ├── tagger.py            # DeepFashion/Polyvore + zero-shot classifier
│   │   ├── stylist.py           # SegFormer segmentation & ranking
│   │   ├── recommend.py         # Occasion/event outfit builder
│   │   ├── colortheory.py       # Color wheel + undertone harmony
│   │   ├── compat.py            # Polyvore compatibility scorer
│   │   ├── capture/             # [Module 4] User auth, upload validation, sessions, private photo storage
│   │   └── smart_fashion/       # [Module 4] Pipeline orchestrator, Gemini multimodal, jobs
│   ├── deepfashion/             # DeepFashion training & evaluation
│   ├── polyvore/                # Polyvore training & evaluation
│   └── tests/                   # [Module 4] FastAPI, Fashion AI, Gemini, try-on automated tests
├── src/
│   ├── modules/
│   │   ├── avatar/              # Existing 3D mannequin (preserved)
│   │   ├── fittingRoom/         # Existing GarmentPicker & SavedLooks (preserved)
│   │   ├── liveTryOn/           # Live camera, MediaPipe pose & gestures, 2D garment overlay
│   │   ├── webcam/              # [Module 4] Webcam tab: readiness, blur check, capture panel
│   │   ├── tryon/               # Extended for Mode A (mannequin) + Mode B (human photo)
│   │   └── fashionAnalysis/     # [Module 4] Fashion API client, analysis results, palette, Gemini critique UI
│   └── pages/
│       └── Visualizer.tsx       # FitSync Studio (3D Studio | Live Try-On | Webcam | AI Try-On | Analysis)
├── supabase/
│   ├── migrations/              # [Module 4] Versioned SQL migrations + RLS + private bucket
│   └── functions/catvton-tryon/ # Existing Edge Function extended for Mode B safety
├── runpod-worker/               # Existing CatVTON worker extended for Mode B human photos
└── docs/
    └── module4/                 # Architecture, API, DB, Training, Test, Deploy, Demo docs
```

The device tables (`iot_devices`, `iot_commands`, …) still exist in the Supabase migrations but are no longer used. They were left in place because dropping them can't be undone.
