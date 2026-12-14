-- =============================================================================
-- FitSync Module 4 — Curated Demo Catalog Table & Public-Read Bucket (Additive)
-- Single source of catalog garments for Gaya recommendations and Virtual Try-On.
-- RLS: authenticated users may SELECT strictly where is_active = true.
-- Writes restricted to service_role.
-- Do NOT execute automatically against production without explicit approval.
-- =============================================================================

create table if not exists public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  name_en text not null,
  name_ms text not null,
  category text not null check (category in ('top', 'bottom', 'dress', 'outerwear', 'shoes', 'accessory')),
  subtype text,
  color_hex text not null default '#808080',
  color_name text not null default 'grey',
  pattern text not null default 'solid',
  fabric text not null default 'cotton',
  formality integer not null default 3 check (formality between 1 and 5),
  seasons text[] not null default array['all']::text[],
  occasions text[] not null default array['smart_casual']::text[],
  image_path text not null,
  thumb_path text not null,
  source text not null default 'own_photo',
  licence text not null default 'team_owned',
  fashn_category text not null default 'auto' check (fashn_category in ('tops', 'bottoms', 'one-pieces', 'auto')),
  is_active boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_catalog_items_active_category
  on public.catalog_items (is_active, category, formality);

alter table public.catalog_items enable row level security;

drop policy if exists "Authenticated users can read active catalog_items" on public.catalog_items;
create policy "Authenticated users can read active catalog_items"
  on public.catalog_items
  for select
  to authenticated
  using (is_active = true);

-- Public-read Storage bucket for curated catalog product photography (never private user photos)
insert into storage.buckets (id, name, public)
values ('catalog', 'catalog', true)
on conflict (id) do nothing;

drop policy if exists "Public read access for catalog bucket" on storage.objects;
create policy "Public read access for catalog bucket"
  on storage.objects
  for select
  to public
  using (bucket_id = 'catalog');
