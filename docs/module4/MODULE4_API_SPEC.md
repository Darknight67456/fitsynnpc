# FitSync Module 4 — REST API Specification

Base URL: `VITE_AI_URL` (default `http://localhost:8000`). Interactive Swagger UI is served at `GET /docs` and OpenAPI JSON at `GET /openapi.json`.

All Modules 1–3 legacy endpoints (`/health`, `/embed`, `/tag`, `/assist`, `/recommend`, `/color-match`, `/color-score`, `/undertone`, `/color-selfie`) remain unchanged and backwards compatible.

---

## Authentication Headers

| Endpoint Group | Header | Description |
|---|---|---|
| User-facing endpoints | `Authorization: Bearer <supabase_jwt>` | Verified via Supabase Auth / `SUPABASE_JWT_SECRET`. (Local dev tests only: `FITSYNC_ALLOW_DEV_AUTH=1` enables `Bearer dev:<user_id>`.) |
| ESP32-CAM device endpoints | `X-Device-Token: <scoped_device_token>` | High-entropy random token returned once at registration; stored as SHA-256 hash only; revocable anytime. |

---

## IoT Device Management (`/api/v1/iot`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/iot/pair` | User JWT | Create short-lived (default 5 min), single-use 8-char pairing code. |
| `POST` | `/api/v1/iot/devices/register` | Pairing code | Exchange pairing code + unique `device_identifier` for `device_id` and scoped `device_token`. |
| `POST` | `/api/v1/iot/devices/{device_id}/heartbeat` | Device token | Report firmware version, Wi-Fi RSSI, heap/PSRAM, camera telemetry; returns `active_job_status` for LED sync. |
| `GET` | `/api/v1/iot/devices` | User JWT | List caller's paired devices with live `is_online` and heartbeat age (timeout default 45 s). |
| `GET` | `/api/v1/iot/devices/{device_id}/status` | User JWT | Inspect device status, camera telemetry, latest session status, and pending commands. |
| `POST` | `/api/v1/iot/devices/{device_id}/revoke` | User JWT | Immediately revoke device token and mark device disconnected/revoked. |
| `POST` | `/api/v1/iot/devices/{device_id}/capture` | User JWT | Enqueue idempotent remote capture command (`X-Idempotency-Key` / `idempotency_key`) and `capture_session` (`queued`). |
| `GET` | `/api/v1/iot/devices/{device_id}/commands` | Device token | Device-initiated NAT-safe command poll; returns unexpired commands and advances session to `capturing`. |
| `POST` | `/api/v1/iot/devices/{device_id}/frames` | Device token | Multipart JPEG/PNG/WebP upload with signature, size (<= 5 MB), dimension, and SHA-256 verification; schedules async Fashion AI analysis. |
| `GET` | `/api/v1/iot/devices/{device_id}/latest-frame` | User JWT | Authenticated HTTPS-safe server-proxied latest captured frame preview. |

---

## Smart Fashion AI Analysis (`/api/v1/fashion`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/fashion/analyze` | User JWT | Analyze an existing `session_id` or directly uploaded outfit photo (`occasion`, `wardrobe_items`, optional `body_profile`, `size_chart`, `user_consent_gemini`, `async_mode`). |
| `GET` | `/api/v1/fashion/analyses` | User JWT | List caller's recent capture & analysis sessions. |
| `GET` | `/api/v1/fashion/analysis/{session_id}` | User JWT | Poll job state (`queued`, `capturing`, `uploaded`, `classifying`, `generating_recommendations`, `completed`, `failed`, `cancelled`) and retrieve structured results. |
| `GET` | `/api/v1/fashion/analysis/{session_id}/image` | User JWT | Owner-only retrieval of the captured image (returns 404 after deletion or for other users). |
| `PATCH` | `/api/v1/fashion/analysis/{session_id}/corrections` | User JWT | Submit user corrections for low-confidence / uncertain garment classifications. |
| `POST` | `/api/v1/fashion/analysis/{session_id}/cancel` | User JWT | Cancel a queued or in-progress capture/analysis job. |
| `DELETE` | `/api/v1/fashion/analysis/{session_id}` | User JWT | Permanently delete the captured image, session, and analysis record. |
| `POST` | `/api/v1/fashion/chat` | User JWT | **Gaya** — bilingual (`Auto \| BM \| EN`) multi-turn, wardrobe-grounded AI stylist & outfit suitability critic. |
| `GET` | `/api/v1/fashion/trends` | User JWT | **Malaysian Fashion Trend Radar** — cached Google Trends MY keyword scores, momentum labels (`Rising`/`Stable`/`Cooling`), and weekly EN/BM summary (`?lang=ms\|en`). |
| `POST` | `/api/v1/fashion/trends/refresh` | `X-Admin-Key` | Admin-protected manual/cron trigger for refreshing batched SerpApi trends (`?group=1\|2\|3`) and weekly summary (`?include_summary=true`). Returns `403` without valid `FITSYNC_ADMIN_KEY`. |
| `GET` | `/api/v1/fashion/settings/keys` | User JWT | Return masked configuration status (`••••1234`) for `GEMINI_API_KEY`, `GEMINI_MODEL`, `SERPAPI_KEY`, `FASHN_API_KEY`, and `TRYON_PROVIDER`. Never returns plaintext keys. |
| `PUT` | `/api/v1/fashion/settings/keys` | User JWT (+ `X-Admin-Key` if set) | Save/clear allowlisted `GEMINI_API_KEY`, `GEMINI_MODEL`, `SERPAPI_KEY`, `FASHN_API_KEY`, and `TRYON_PROVIDER` server-side in git-ignored `ai/service/.env` (`0600`) with optional immediate Trend Radar refresh. |
| `POST` | `/api/v1/fashion/settings/keys/test` | User JWT | Verify live Gemini, SerpApi (`/account.json`, 0 searches), and FASHN.ai (`/v1/credits`, 0 credits) connectivity without echoing secrets. |

---

## Dual-Engine Virtual Try-On (`/api/v1/tryon`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/tryon` | User JWT | Run server-grounded virtual try-on via **CatVTON (free)** or **FASHN.ai `tryon-v1.6` (premium)** with PDPA consent gating, daily credit caps, SHA-256 deduplication cache, and automatic CatVTON fallback. |
| `POST` | `/api/v1/tryon/compare` | User JWT + `X-Admin-Key` (or dev mode) | Admin/demo side-by-side comparison running CatVTON and FASHN.ai on identical inputs. |
| `GET` | `/api/v1/tryon/credits` | `X-Admin-Key` (or dev mode) | Check live FASHN.ai credit balance (`GET /v1/credits`, 0 credits consumed) and daily cap usage stats. |

### Try-On Cost, Privacy & Grounding Guarantees
- **Garment & session verification:** `garment_item_id` is resolved strictly server-side from the caller's Supabase wardrobe (`clothing_items`) or FitSync's curated active catalog (`catalog_items WHERE is_active = true`). Inactive or unknown IDs return `404`. Cross-user `session_id` access returns `404`.
- **PDPA privacy:** `user_consent_fashn` defaults to `false`; FASHN.ai is **never** called without explicit opt-in. Person and garment images are sent strictly as base64 data URIs with `return_base64=true` (no public user URLs). Outputs are stored privately under `tryon-results/{user_id}/{run_id}.png`.
- **Credit protection:** Per-user cap `5/day`, global cap `FASHN_DAILY_CAP` (default `30/day`), SHA-256 deduplication cache (`0` credits on repeat), automatic fallback to CatVTON if credits `< 10` or FASHN times out, and bilingual EN/BM `PoseError` guidance (`0` credits).

---

## Gaya — AI Stylist & Outfit Suitability Critic (`POST /api/v1/fashion/chat`)

### Request Body (`OutfitChatRequest`)
- `message` (`string`, 1–1000 chars): User question in English, Bahasa Melayu, or Manglish.
- `history` (`ChatMessageTurn[]`, max 8 turns): Recent conversation turns (`role: "user" | "assistant"`, `content` max 1000 chars).
- `occasion` (`string | null`, max 100 chars): Optional explicit occasion override (otherwise parsed from `message` + `history`).
- `weather` (`"hot" | "rainy" | "cool" | "all" | null`): Optional weather context.
- `session_id` (`string | null`): Optional ESP32-CAM or uploaded capture session ID (verified server-side against caller's `user_id`; returns `404` on cross-user access).
- `active_outfit_ids` (`string[]`, max 10): IDs of garments currently worn in 3D Studio.
- `user_consent_gemini` (`boolean`, default `false`): PDPA-gated opt-in for sending text/capture photo to Google Gemini.
- `language` (`"auto" | "ms" | "en"`, default `"auto"`): Explicit reply language override or automatic detection (Malay function-word ratio `>= 0.30` → `"ms"`, else `"en"`).

> **Server-side Grounding Rule:** Clients do **not** send `wardrobe_items` or `body_profile`. FastAPI loads the authenticated user's wardrobe (`clothing_items`) and skin undertone (`body_profiles`) server-side from Supabase (or falls back to FitSync's curated active `catalog_items` with `source="catalog"` only when the user's wardrobe is empty; `is_active=false` items are strictly excluded).

### Response Body (`OutfitChatResponse`)
- `reply` (`string`): Concise explanation in the resolved `language`.
- `language` (`"ms" | "en"`): Resolved reply language.
- `intent` (`"critique" | "recommend" | "swap" | "general"`): Parsed user intent.
- `trend_notes` (`TrendNote[]`): Optional informational Malaysian trend matches (never alters `verdict` or `suitability_score`).
- `verdict` (`"suitable" | "needs_adjustment" | "not_suitable" | "recommendation_only"`): Authoritative deterministic suitability verdict.
- `verdict_label` (`string`): Localised EN/BM label (`Suitable` / `Sesuai`, `Needs Adjustment` / `Perlu Penambahbaikan`, `Not Suitable` / `Tidak Sesuai`, `Style Recommendation` / `Cadangan Gaya`).
- `suitability_score` (`int | null`, 0–100): Deterministic composite score (`null` when `verdict == "recommendation_only"`).
- `criteria` (`SuitabilityCriterion[]`): Breakdown across `occasion`, `color_harmony`, `formality`, and `weather` (`pass` / `caution` / `fail`).
- `recommended_items` (`ChatRecommendedItem[]`): Strictly server-verified picks with `source: "wardrobe" | "catalog"`.
- `swaps` (`OutfitSwapSuggestion[]`): Actionable category swap suggestions verified against server candidates (equal-score ties broken by Malaysian trend score).
- `follow_up_prompts` (`string[]`): Suggested next turns.
- `verdict_disagreement` (`boolean`): `true` when Gemini's `llm_verdict_opinion` differed from the authoritative deterministic verdict (logged server-side for audit).
- `provider` (`"gemini_multimodal" | "gemini_text" | "rule_based_fallback"`).
- `fallback_reason` (`"no_consent" | "no_api_key" | "timeout" | "error" | "rate_limited" | null`).
- `model_name` (`string`) & `disclaimer` (`string`).

### Deterministic Score Formula & Verdict Authority Rule
- `suitability_score = round(0.40 * color_harmony + 0.35 * formality_alignment + 0.25 * weather_alignment)`
- Thresholds: `>= 75` → `suitable`, `50–74` → `needs_adjustment`, `< 50` → `not_suitable`.
- Hard dress-code guards:
  - Any `formality` criterion with `status == "fail"` caps verdict at `needs_adjustment` (score capped at `74`).
  - A formality gap `>= 3` (e.g., loungewear at a formal wedding) forces `not_suitable` (score capped at `45`).
- **Verdict authority:** Google Gemini writes explanations and selects swaps from the server shortlist, and Trend Radar supplies informational `trend_notes` + equal-score tie-breaking, but **neither Gemini nor trends can ever override `verdict` or `suitability_score`**.
- **Safety & reliability:** Per-user Gemini rate limits (`10 req/min`, `100 req/day`), hard `15s` timeout, `<wardrobe_data>` prompt-injection delimiters, strict ID intersection (hallucinated IDs dropped), and body/weight-remark output filter.

---

## Malaysian Fashion Trend Radar (`GET /api/v1/fashion/trends`)
- Tracks **15 keywords** (source of truth: `ai/service/smart_fashion/trend_keywords.py`):
  - Group 1 (Malaysian wear): `baju kurung moden, baju melayu, kebaya, batik, tudung bawal`
  - Group 2 (Styles): `jubah, baju raya, linen shirt, smart casual, old money style`
  - Group 3 (Colours): `sage green outfit, brown outfit, navy outfit, beige outfit, black outfit`
- Every SerpApi request holds the anchor `batik` plus 4 keywords, so a refresh is **4 requests (~120/month at one a day)** and all scores share one scale.
- Daily points from `date=today 3-m` are grouped into weeks (the unfinished day is skipped). `momentum = (avg_last_4_weeks - avg_prev_4_weeks) / max(avg_prev_4_weeks, 1.0)`: `Rising` (`>= +20%`), `Stable`, `Cooling` (`<= -20%`); scores under 5 are `Low`.
- Optional FastAPI `lifespan` scheduler (`ENABLE_TREND_SCHEDULER=1`) runs daily at `03:13 MYT` (`Asia/Kuala_Lumpur`) and generates a weekly bilingual Gemini summary on Mondays. Fetch errors retry once and retain the last known good snapshot.

---

## Curated FitSync Demo Catalog (`catalog_items` & `ai/scripts/ingest_catalog.py`)
- Single source of truth for non-user garments across Gaya recommendations and Virtual Try-On (`supabase/migrations/20261125000200_module4_catalog_items.sql`).
- `ai/scripts/ingest_catalog.py` removes backgrounds / pads onto a white square canvas (`>= 768 px`) + `360 px` thumbnail, extracts `color_hex` & `color_name` via `colortheory`, computes `formality` & `fashn_category`, and enforces review gating (`confidence < 0.50` → `needs_review=true, is_active=false`, never auto-published).



