# FitSync Module 4 — Supabase Database & Storage Schema

Migration file: [`supabase/migrations/20261124000100_module4_iot_smart_fashion.sql`](../../supabase/migrations/20261124000100_module4_iot_smart_fashion.sql)  
Rollback script: [`supabase/migrations/20261124000100_module4_iot_smart_fashion.rollback.sql`](../../supabase/migrations/20261124000100_module4_iot_smart_fashion.rollback.sql)

> **2026-12-03:** the ESP32-CAM was removed and the webcam replaced it. `iot_devices`, `iot_pairing_codes` and `iot_commands` below are no longer used by the app but stay in the database (dropping them can't be undone). New `capture_sessions` rows use `capture_source = 'upload'` and `device_id = null`.

> **Safety Rule:** This migration is strictly additive. Existing tables (`clothing_items`, `outfits`, `body_profiles`, `wear_log`) and bucket (`wardrobe-images`) are never altered or dropped. Apply manually in Supabase SQL Editor or via `supabase db push` only after review.

---

## Entity-Relationship Overview

```mermaid
erDiagram
    auth_users ||--o{ iot_devices : owns
    auth_users ||--o{ iot_pairing_codes : creates
    auth_users ||--o{ capture_sessions : owns
    auth_users ||--o{ fashion_analysis : owns
    iot_devices ||--o{ iot_commands : receives
    iot_devices ||--o{ capture_sessions : captures
    capture_sessions ||--o| fashion_analysis : produces
    capture_sessions ||--o{ iot_commands : linked_to
```

---

## Tables

### 1. `public.iot_devices`
Stores registered ESP32-CAM hardware owned by an authenticated user.
- **Columns:** `id (uuid PK)`, `user_id (uuid FK -> auth.users)`, `device_name`, `device_identifier`, `firmware_version`, `board_model`, `device_token_hash` (SHA-256 only — plaintext token never stored), `revoked_at`, `last_seen`, `status ('online'|'degraded'|'offline'|'revoked')`, `local_ip`, `wifi_rssi`, `camera_status (jsonb)`, `created_at`.
- **Constraints & Indexes:** `UNIQUE (user_id, device_identifier)`, index on `(user_id, created_at desc)`, index on `(device_token_hash)`.
- **RLS:** Owner-only `SELECT / INSERT / UPDATE / DELETE` where `auth.uid() = user_id`.

### 2. `public.iot_pairing_codes`
Short-lived, single-use pairing codes exchanged during ESP32-CAM registration.
- **Columns:** `id`, `user_id`, `code_hash (unique)`, `device_name`, `expires_at`, `consumed_at`, `created_at`.
- **RLS:** Owner-only (`auth.uid() = user_id`).

### 3. `public.capture_sessions`
Tracks approved captures and the async job state machine.
- **Columns:** `id`, `user_id`, `device_id (FK -> iot_devices ON DELETE SET NULL)`, `image_path`, `image_sha256`, `capture_source ('esp32_cam'|'upload'|'simulator')`, `quality_warnings (jsonb)`, `status ('queued'|'capturing'|'uploaded'|'classifying'|'generating_recommendations'|'completed'|'failed'|'cancelled')`, `error_message`, `created_at`, `updated_at`.
- **RLS:** Owner-only (`auth.uid() = user_id`).

### 4. `public.iot_commands`
Idempotent command queue polled by the ESP32-CAM.
- **Columns:** `id`, `device_id (FK -> iot_devices ON DELETE CASCADE)`, `user_id`, `session_id (FK -> capture_sessions ON DELETE SET NULL)`, `command_type ('capture_frame'|'capture'|'reboot')`, `idempotency_key`, `payload (jsonb)`, `status ('pending'|'dispatched'|'completed'|'expired'|'cancelled')`, `expires_at`, `created_at`, `completed_at`.
- **Indexes:** `(device_id, status, expires_at)` and partial unique index `UNIQUE (device_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
- **RLS:** Requires `auth.uid() = user_id` AND ownership of `device_id`.

### 5. `public.fashion_analysis`
Structured AI outfit classification, color harmony, Gemini critique, wardrobe recommendations, and sizing guidance.
- **Columns:** `id`, `session_id (unique FK -> capture_sessions ON DELETE CASCADE)`, `user_id`, `detected_items (jsonb)`, `model_version`, `inference_mode`, `classification_scores (jsonb)`, `color_palette (jsonb)`, `style_feedback (jsonb)`, `recommendations (jsonb)`, `sizing_guidance (jsonb)`, `processing_time_ms`, `created_at`.
- **RLS:** Owner-only (`auth.uid() = user_id`).

---

## Private Storage Bucket: `iot-captures`
- `public = false`, max object size `5 MB`, allowed MIME types: `image/jpeg`, `image/png`, `image/webp`.
- Object path convention: `<user_id>/<session_id>.<ext>`.
- Storage RLS policies restrict `SELECT`, `INSERT`, and `DELETE` strictly to `auth.uid()::text = (storage.foldername(name))[1]`.
- Frontend accesses captured frames only through authenticated FastAPI proxy or short-lived Supabase signed URLs (`create_signed_url`).
