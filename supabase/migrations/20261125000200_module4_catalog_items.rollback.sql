-- Rollback for FitSync Module 4 Curated Demo Catalog table.
-- Preserves all existing Modules 1-4 tables (clothing_items, outfits, body_profiles, iot_*, fashion_trends*).

drop policy if exists "Public read access for catalog bucket" on storage.objects;
drop table if exists public.catalog_items;
