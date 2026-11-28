-- =============================================================================
-- FitSync Module 4 — Malaysian Fashion Trend Radar Tables (Additive Migration)
-- Public trend metadata (NOT private user data).
-- RLS: authenticated users may SELECT; only service_role may INSERT/UPDATE/DELETE.
-- Do NOT execute automatically against production without explicit approval.
-- =============================================================================

create table if not exists public.fashion_trends (
  keyword text primary key,
  group_id integer not null default 1 check (group_id in (1, 2, 3)),
  trend_score integer not null check (trend_score between 0 and 100),
  momentum real not null default 0,
  label text not null check (label in ('Rising', 'Stable', 'Cooling')),
  fetched_at timestamptz not null default now(),
  source text not null default 'serpapi_google_trends'
);

create index if not exists idx_fashion_trends_score
  on public.fashion_trends (trend_score desc, fetched_at desc);

create table if not exists public.fashion_trend_summaries (
  week_start date primary key,
  summary_en text not null,
  summary_ms text not null,
  sources jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_fashion_trend_summaries_week
  on public.fashion_trend_summaries (week_start desc);

alter table public.fashion_trends enable row level security;
alter table public.fashion_trend_summaries enable row level security;

drop policy if exists "Authenticated users can read fashion_trends" on public.fashion_trends;
create policy "Authenticated users can read fashion_trends"
  on public.fashion_trends
  for select
  to authenticated
  using (true);

drop policy if exists "Authenticated users can read fashion_trend_summaries" on public.fashion_trend_summaries;
create policy "Authenticated users can read fashion_trend_summaries"
  on public.fashion_trend_summaries
  for select
  to authenticated
  using (true);
