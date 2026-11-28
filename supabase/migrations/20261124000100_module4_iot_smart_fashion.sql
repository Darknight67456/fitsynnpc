-- =============================================================================
-- FitSync Module 4 — IoT Smart Fitting Room & Fashion Analysis Schema Migration
-- Version: 20261124000100
-- Additive migration: preserves existing clothing_items, outfits, body_profiles,
-- wear_log, and wardrobe-images without modifying existing tables.
--
-- IMPORTANT: Review and apply manually via Supabase SQL Editor or `supabase db push`
-- after approval. Never auto-execute against production without approval.
-- =============================================================================

begin;

-- 1. Registered ESP32-CAM devices (scoped token hash only; never stores plaintext tokens)
create table if not exists public.iot_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_name text not null,
  device_identifier text not null,
  firmware_version text not null default 'unknown',
  board_model text not null default 'unknown',
  device_token_hash text not null,
  revoked_at timestamptz,
  last_seen timestamptz,
  status text not null default 'offline'
    check (status in ('online', 'degraded', 'offline', 'revoked')),
  local_ip text,
  wifi_rssi integer,
  camera_status jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint iot_devices_user_identifier_uniq unique (user_id, device_identifier)
);

create index if not exists iot_devices_user_id_idx
  on public.iot_devices (user_id, created_at desc);

create index if not exists iot_devices_token_hash_idx
  on public.iot_devices (device_token_hash);

-- 2. Short-lived single-use device pairing codes (hashed)
create table if not exists public.iot_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  code_hash text not null unique,
  device_name text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists iot_pairing_codes_user_expires_idx
  on public.iot_pairing_codes (user_id, expires_at desc);

-- 3. Capture sessions (approved outfit captures + async job state machine)
create table if not exists public.capture_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id uuid references public.iot_devices(id) on delete set null,
  image_path text,
  image_sha256 text,
  capture_source text not null default 'esp32_cam'
    check (capture_source in ('esp32_cam', 'upload', 'simulator')),
  quality_warnings jsonb not null default '[]'::jsonb,
  status text not null default 'queued'
    check (status in (
      'queued',
      'capturing',
      'uploaded',
      'classifying',
      'generating_recommendations',
      'completed',
      'failed',
      'cancelled'
    )),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists capture_sessions_user_created_idx
  on public.capture_sessions (user_id, created_at desc);

create index if not exists capture_sessions_device_status_idx
  on public.capture_sessions (device_id, status, created_at desc);

-- 4. Device-initiated remote commands (idempotent queue)
create table if not exists public.iot_commands (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.iot_devices(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id uuid references public.capture_sessions(id) on delete set null,
  command_type text not null
    check (command_type in ('capture_frame', 'capture', 'reboot')),
  idempotency_key text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'dispatched', 'completed', 'expired', 'cancelled')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists iot_commands_device_pending_idx
  on public.iot_commands (device_id, status, expires_at);

create unique index if not exists iot_commands_device_idempotency_uniq
  on public.iot_commands (device_id, idempotency_key)
  where idempotency_key is not null;

-- 5. Structured Fashion AI + Gemini multimodal analysis results
create table if not exists public.fashion_analysis (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.capture_sessions(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  detected_items jsonb not null default '[]'::jsonb,
  model_version text not null,
  inference_mode text not null default 'zero_shot_fashion_clip',
  classification_scores jsonb not null default '{}'::jsonb,
  color_palette jsonb not null default '{}'::jsonb,
  style_feedback jsonb not null default '{}'::jsonb,
  recommendations jsonb not null default '[]'::jsonb,
  sizing_guidance jsonb,
  processing_time_ms integer check (processing_time_ms is null or processing_time_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists fashion_analysis_user_created_idx
  on public.fashion_analysis (user_id, created_at desc);

-- =============================================================================
-- Row Level Security (Strict per-user isolation across all Module 4 tables)
-- =============================================================================

alter table public.iot_devices enable row level security;
alter table public.iot_pairing_codes enable row level security;
alter table public.iot_commands enable row level security;
alter table public.capture_sessions enable row level security;
alter table public.fashion_analysis enable row level security;

-- iot_devices policies
drop policy if exists "own iot devices select" on public.iot_devices;
create policy "own iot devices select" on public.iot_devices
  for select using (auth.uid() = user_id);

drop policy if exists "own iot devices insert" on public.iot_devices;
create policy "own iot devices insert" on public.iot_devices
  for insert with check (auth.uid() = user_id);

drop policy if exists "own iot devices update" on public.iot_devices;
create policy "own iot devices update" on public.iot_devices
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own iot devices delete" on public.iot_devices;
create policy "own iot devices delete" on public.iot_devices
  for delete using (auth.uid() = user_id);

-- iot_pairing_codes policies
drop policy if exists "own pairing codes" on public.iot_pairing_codes;
create policy "own pairing codes" on public.iot_pairing_codes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- iot_commands policies (must own both command and target device)
drop policy if exists "own iot commands" on public.iot_commands;
create policy "own iot commands" on public.iot_commands
  for all
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.iot_devices d
      where d.id = iot_commands.device_id and d.user_id = auth.uid()
    )
  )
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.iot_devices d
      where d.id = iot_commands.device_id and d.user_id = auth.uid()
    )
  );

-- capture_sessions policies
drop policy if exists "own capture sessions" on public.capture_sessions;
create policy "own capture sessions" on public.capture_sessions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- fashion_analysis policies
drop policy if exists "own fashion analysis" on public.fashion_analysis;
create policy "own fashion analysis" on public.fashion_analysis
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- =============================================================================
-- Private Storage Bucket: `iot-captures` (NEVER public; signed URLs only)
-- Object path convention: `<user_id>/<session_id>.jpg`
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'iot-captures',
  'iot-captures',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "iot captures owner read" on storage.objects;
create policy "iot captures owner read" on storage.objects
  for select
  using (
    bucket_id = 'iot-captures'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

drop policy if exists "iot captures owner write" on storage.objects;
create policy "iot captures owner write" on storage.objects
  for insert
  with check (
    bucket_id = 'iot-captures'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

drop policy if exists "iot captures owner delete" on storage.objects;
create policy "iot captures owner delete" on storage.objects
  for delete
  using (
    bucket_id = 'iot-captures'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

commit;
