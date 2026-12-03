-- Module 6: "thinking of buying" pieces live in the SAME table as owned clothes, marked by status.
-- Run once in Supabase > SQL Editor. Safe to run twice.
alter table public.clothing_items
  add column if not exists status text not null default 'owned',
  add column if not exists price numeric,
  add column if not exists brand text,
  add column if not exists store_url text;

alter table public.clothing_items drop constraint if exists clothing_items_status_check;
alter table public.clothing_items add constraint clothing_items_status_check check (status in ('owned', 'considering'));

create index if not exists clothing_items_status_idx on public.clothing_items (user_id, status);
-- Existing rows become 'owned' automatically because of the column default. RLS policies already cover the new columns.
