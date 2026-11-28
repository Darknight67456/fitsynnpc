# FitSync Module 4 — System Architecture

## 1. End-to-End Target Architecture

```text
+----------------------+      Wi-Fi (HTTPS / LAN HTTP)      +----------------------------------------+
|  ESP32-CAM Hardware  | ---------------------------------> |         FastAPI Central Server         |
|  (Fixed Mount)       |  - POST /devices/register          |           (ai/service/)                |
|  - OV2640 Camera     |  - POST /devices/{id}/heartbeat    |  +----------------------------------+  |
|  - Status LEDs       |  - GET  /devices/{id}/commands     |  | IoT Gateway (ai/service/iot/)    |  |
|  - LAN Preview       |  - POST /devices/{id}/frames       |  | - Pairing codes & token hashing  |  |
|  (NO AI on device)   | <--------------------------------- |  | - Idempotent command queue       |  |
+----------------------+   Device-initiated command poll    |  | - Frame validation & dedup       |  |
                                                            |  +----------------------------------+  |
                                                            |  +----------------------------------+  |
                                                            |  | Smart Fashion Engine             |  |
                                                            |  | (ai/service/smart_fashion/)      |  |
                                                            |  | - Quality check & SegFormer      |  |
                                                            |  | - Fashion-CLIP + tagger/itemtype |  |
                                                            |  | - Color theory + Polyvore compat |  |
                                                            |  | - Gemini Multimodal + fallback   |  |
                                                            |  +----------------------------------+  |
                                                            +-------------------+--------------------+
                                                                                |
                                                    +---------------------------+---------------------------+
                                                    v                                                       v
                                     +------------------------------+                        +-----------------------------+
                                     |          Supabase            |                        |     Google Gemini API       |
                                     |  - Auth (User JWT)           |                        |  - Server-side API key only |
                                     |  - Postgres + RLS            |                        |  - Multimodal outfit review |
                                     |    * iot_devices             |                        |  - Pydantic JSON validation |
                                     |    * iot_commands            |                        |  - Wardrobe ID grounding    |
                                     |    * capture_sessions        |                        +-----------------------------+
                                     |    * fashion_analysis        |
                                     |  - Private Storage Bucket    |
                                     |    (iot-captures, signed URL)|
                                     +--------------+---------------+
                                                    ^
                                                    | HTTPS (Supabase Auth JWT + REST / Polling)
                                                    v
                                     +------------------------------+
                                     |  Smartphone / Web FitSync    |
                                     |  PWA (React 19 + Vite)       |
                                     |  /visualizer (FitSync Studio)|
                                     |  1. 3D Studio                |
                                     |  2. Smart IoT Camera         |
                                     |  3. AI Virtual Try-On        |
                                     |  4. Outfit Analysis          |
                                     +--------------+---------------+
                                                    |
                                                    | Explicit user click ONLY (never auto-triggered per frame)
                                                    v
                                     +------------------------------+      +-------------------------------+
                                     | Supabase Edge Function       | ---> | RunPod Serverless GPU Worker  |
                                     | (catvton-tryon)              |      | (runpod-worker/)              |
                                     | - Mode A: 3D Mannequin       |      | - CatVTON + AutoMasker        |
                                     | - Mode B: ESP32 Human Photo  |      | - Mock mode preserved locally |
                                     +------------------------------+      +-------------------------------+
```

---

## 2. Core Architectural Principles

### 2.1 Device-Initiated Communication (NAT & Firewall Safe)
- The FastAPI server **never initiates outbound TCP/HTTP connections** to a private ESP32-CAM IP address.
- When a user taps **Capture** in the FitSync web/smartphone UI:
  1. Frontend calls `POST /api/v1/iot/devices/{device_id}/capture` with user JWT.
  2. Server enqueues an idempotent command (`capture_frame`) with a short expiry TTL (`expires_at`).
  3. ESP32-CAM polls `GET /api/v1/iot/devices/{device_id}/commands` over outbound HTTP(S) using its scoped `X-Device-Token`.
  4. ESP32-CAM captures a validated JPEG, computes its SHA-256 digest, and uploads it via `POST /api/v1/iot/devices/{device_id}/frames` with `X-Command-Id` and `X-Frame-SHA256`.
  5. Server validates JPEG magic bytes, dimensions, max payload size, and deduplication, then transitions the capture session through the async analysis pipeline.

### 2.2 Security & Credential Isolation
| Principal | Credential Type | Stored Where | Capabilities |
|---|---|---|---|
| **End User (Browser / Phone)** | Supabase JWT (`Authorization: Bearer <jwt>`) | Browser session (Supabase Auth) | Access only own devices, sessions, analyses, wardrobe, and try-on jobs (enforced by RLS + FastAPI auth). |
| **ESP32-CAM Device** | Scoped `device_token` (high-entropy random secret) | ESP32 NVS `Preferences`; **SHA-256 hash** only in DB | Heartbeat, poll own commands, upload frames for own `device_id`. Revocable anytime. **Never holds Supabase service-role key or Gemini key.** |
| **Pairing Handshake** | Short-lived 6–8 char pairing code (5 min TTL, single-use) | Server/DB hashed/ephemeral | Exchanges pairing code + unique `device_identifier` for a scoped `device_token`. |
| **FastAPI Server** | `GEMINI_API_KEY`, optional `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` | Server `.env` / Cloud Run secrets only | Never returned in API responses or logs. |
| **Supabase Edge Function** | `RUNPOD_API_KEY`, `RUNPOD_ENDPOINT_ID` | Supabase Edge Function secrets | Proxies authenticated try-on requests to RunPod. |

### 2.3 Camera Preview & Mixed-Content Strategy
- Direct `http://<esp32-lan-ip>/preview` fails on HTTPS-hosted FitSync sites due to browser mixed-content blocking and fails outside the home LAN.
- Therefore:
  - **Local LAN mode (development/same Wi-Fi):** ESP32 exposes a token-protected local `/capture` and `/preview` endpoint on port 80 (strictly LAN-only; never port-forwarded to the public internet).
  - **Standard / Smartphone / HTTPS mode:** FitSync UI uses **authenticated server-proxied latest-frame preview** (`GET /api/v1/iot/devices/{device_id}/latest-frame` or signed Supabase Storage URL) refreshed on demand or via controlled polling.

### 2.4 Asynchronous Job State Machine

Long-running computer vision, Gemini analysis, and RunPod GPU inference are **never** executed synchronously inside blocking device upload requests.

```text
queued ──► capturing ──► uploaded ──► classifying ──► generating_recommendations ──► completed
  │            │            │              │                      │
  └────────────┴────────────┴──────────────┴──────────────────────┴──► failed | cancelled
```

- State transitions are persisted per `capture_session` / analysis job.
- Clients poll `GET /api/v1/fashion/analysis/{session_id}` (or subscribe to Supabase Realtime on `capture_sessions` / `fashion_analysis`).

### 2.5 Separation of Training vs. Inference & Privacy Controls
- **Training workflow (`ai/deepfashion/`, `ai/polyvore/`):** Runs offline or on dedicated ephemeral RunPod training pods using only licensed academic datasets (`DeepFashion`, `Polyvore Outfits`).
- **Inference workflow (`ai/service/`, `runpod-worker/`):** Strictly read-only with respect to model weights. Private ESP32-CAM user captures are **never** automatically ingested into training datasets.
- **Retention:** Camera frames are stored in a private bucket (`iot-captures`) only for explicit user-approved captures; users can permanently delete any capture session and its associated image + analysis via `DELETE /api/v1/fashion/analysis/{session_id}`.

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
│   │   ├── iot/                 # [Module 4] Device pairing, auth, commands, frame ingestion
│   │   └── smart_fashion/       # [Module 4] Pipeline orchestrator, Gemini multimodal, jobs
│   ├── deepfashion/             # DeepFashion training & evaluation
│   ├── polyvore/                # Polyvore training & evaluation
│   └── tests/                   # [Module 4] FastAPI, IoT, Fashion AI, Gemini automated tests
├── hardware/
│   └── esp32-cam/               # [Module 4 Phase 1] PlatformIO/Arduino firmware + native tests
│       ├── include/
│       ├── src/
│       ├── test/
│       ├── platformio.ini
│       └── README.md
├── src/
│   ├── modules/
│   │   ├── avatar/              # Existing 3D mannequin (preserved)
│   │   ├── fittingRoom/         # Existing GarmentPicker & SavedLooks (preserved)
│   │   ├── tryon/               # Extended for Mode A (mannequin) + Mode B (human photo)
│   │   ├── iot/                 # [Module 4] Device pairing, live frame, status & capture hooks/UI
│   │   └── fashionAnalysis/     # [Module 4] Outfit analysis results, palette, Gemini critique UI
│   └── pages/
│       └── Visualizer.tsx       # FitSync Studio (3D Studio | IoT Camera | AI Try-On | Analysis)
├── supabase/
│   ├── migrations/              # [Module 4] Versioned SQL migrations + RLS + private bucket
│   └── functions/catvton-tryon/ # Existing Edge Function extended for Mode B safety
├── runpod-worker/               # Existing CatVTON worker extended for Mode B human photos
├── scripts/
│   └── device-simulator/        # [Module 4] Python ESP32-CAM emulator for end-to-end testing
└── docs/
    └── module4/                 # Architecture, API, Hardware, DB, Training, Test, Deploy, Demo docs
```
