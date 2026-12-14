-- Rollback for FitSync Module 4 Malaysian Fashion Trend Radar tables.
-- Preserves all existing Modules 1-4 tables (clothing_items, outfits, body_profiles, iot_*).

drop table if exists public.fashion_trend_summaries;
drop table if exists public.fashion_trends;
