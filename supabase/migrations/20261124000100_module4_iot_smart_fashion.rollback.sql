-- =============================================================================
-- FitSync Module 4 — Rollback Script for Migration 20261124000100
-- Safely removes only Module 4 tables and storage policies.
-- Existing Modules 1–3 tables (clothing_items, outfits, body_profiles, wear_log)
-- and the `wardrobe-images` bucket are NOT affected.
-- =============================================================================

begin;

drop policy if exists "iot captures owner delete" on storage.objects;
drop policy if exists "iot captures owner write" on storage.objects;
drop policy if exists "iot captures owner read" on storage.objects;

drop table if exists public.fashion_analysis cascade;
drop table if exists public.iot_commands cascade;
drop table if exists public.capture_sessions cascade;
drop table if exists public.iot_pairing_codes cascade;
drop table if exists public.iot_devices cascade;

commit;
