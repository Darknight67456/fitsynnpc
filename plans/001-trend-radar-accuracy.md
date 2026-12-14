# 001 — Make Trend Radar numbers trustworthy and cheap to run

- **Written against:** commit `c857be7` (branch `merged`, repo `D:\Workshop2\FitSync_Merged`)
- **Area:** `ai/service/smart_fashion/` (backend) + `src/modules/fashionChat/TrendRadarCard.tsx` (frontend)
- **Status:** TODO

## Why this matters

Trend Radar shows Google Trends Malaysia data (via SerpApi) as scores, a radar chart and
Rising / Stable / Cooling labels. Today the labels and the chart are mostly noise:

| # | Problem | Evidence (checked 2026-11-29) |
|---|---------|-------------------------------|
| 1 | **Momentum compares days, not weeks.** `date="today 3-m"` returns ~93 *daily* points; `compute_momentum` compares the last 2 points with the 4 before them, so "momentum" is a 2-day vs 4-day blip. The docstring in `trend_keywords.py` promises a 4-week change. | `trend_radar.py` `_fetch_serpapi_group` and `compute_momentum` |
| 2 | **The last point is partial (today, incomplete).** SerpApi marks it `partial_data: true`; it is used as the score, so scores dip (batik shows 71 while the previous days are ~80) and momentum turns negative. | raw response: last point `partial_data=True`, batik `[81,82,80,82,81,84,79,71]` |
| 3 | **Tiny numbers become fake trends.** Keywords with volume 0–2 get labels like navy outfit **+300 % Rising**, wide leg pants **−100 % Cooling**, baju kurung moden **Cooling** at score 1. | cache: navy 0 / 3.0, wide leg 0 / −1.0, beige 0 / −1.0 |
| 4 | **Scores from different groups are not comparable, but are mixed.** Google Trends scales 0–100 *within each 5-keyword request*. The UI sorts all 15 together and the radar chart takes the global top 6, so "batik 71" (group 1) and "black outfit 30" (group 3) look comparable when they are not. | `TrendRadarCard.tsx:128` `slice(0, 6)` over all keywords |
| 5 | **Several keywords have no Malaysian search volume** (`oversized blazer`, `wide leg pants`, `sage green outfit`, `beige outfit`, `navy outfit` ≈ 0), so 1/3 of the radar is always empty. | cache scores 0 |
| 6 | **Persistence only lives in the OS temp folder.** `TrendStore` reads only `%TEMP%/fitsync_fashion_trends_cache.json`; Supabase is written (only with a service-role key, which is not configured) but **never read back**. On Cloud Run (scale to zero) every cold start starts empty, re-fetches (3 SerpApi searches) and the in-process 03:13 scheduler never runs. | `trend_radar.py` `TrendStore.__init__` → `_load_local_cache()` only |
| 7 | **First page load after a restart shows "No trend data fetched yet"** because the startup refresh runs in the background and the UI does not retry. | observed in app after restart |
| 8 | **Weekly summary is not refreshed when data changes** (only "if none exists" or Monday scheduler), and the no-search fallback has no sources. | `main.py` `_refresh_trends_if_stale`, `summarize_week` |

## Steps (in order — each has its own check)

Run all commands from the repo root `D:\Workshop2\FitSync_Merged`.
Backend tests: `ai/.venv/Scripts/python.exe -m pytest -q ai/tests` — expected: everything passes
except the known Windows-only failure `test_api_keys_settings.py::test_02_save_masked_persisted_0600_and_reload`.
Frontend: `npx tsc -b` and `npx eslint src` — expected: no output.

### Step 1 — Weekly series, drop partial point (fixes 1, 2)
In `_fetch_serpapi_group` (`trend_radar.py`):
- Skip timeline points where `point.get("partial_data")` is true.
- Aggregate daily points into ISO weeks (average per week) before returning, so the series is weekly.
  (Alternative: `date="today 12-m"` returns weekly points directly — pick this if simpler; it costs the same 1 search.)

In `compute_momentum`: score = average of the **last 4 weeks**; momentum = (avg last 4 weeks − avg previous 4 weeks) / max(prev, 1).
Check: add a unit test in `ai/tests/test_outfit_chat.py` next to the existing `fetch_trends` test (it mocks
`_fetch_serpapi_group`) feeding a 13-week series and asserting the score/momentum.

### Step 2 — "Low data" instead of fake trends (fixes 3)
- If the 4-week average < 5, set `label = "Low"` (new value in `TrendLabel`) and `momentum = 0`.
- Frontend: add the `Low` label text to `gayaStrings.ts` (`trendLabels`: EN "Low search volume", MS "Carian rendah") and a muted tone in `momentumTone`.
Check: test that `[0,0,1,0,...]` gives `Low`, not `Rising`/`Cooling`.

### Step 3 — Comparable scores across groups (fixes 4)
Add one shared **anchor keyword** to every SerpApi request (use `"baju"`), so each request has 4 tracked
keywords + the anchor. Rescale each group by `100 * value / anchor_value_in_that_group`, then normalise
all 15 so the highest is 100. This needs 4 requests for 15 keywords (4+4+4+3): ~120 searches/month at one
refresh a day, still under the 250 free tier. Update the quota comment at the top of `trend_keywords.py`.
Check: unit test with two mocked groups where the anchor differs, assert rescaled scores.

### Step 4 — Replace dead keywords (fixes 5) — **needs the maintainer's choice**
Candidate Malaysian search terms: `tudung sarung`, `baju kurung pahang`, `seluar palazzo`, `blazer wanita`,
`kemeja batik lelaki`, `baju raya`. Before changing `TREND_KEYWORDS`, check volume with **one** SerpApi
call per 5 candidates (`date=today 3-m`, `geo=MY`) and keep those with a 4-week average ≥ 5.
Keep catalog match rules and illustrations in sync (`public/trends/illustrations/<slug>.jpg`,
generator: `ai/scripts/generate_trend_illustrations.py`).
**STOP and ask** before replacing keywords: they are shown in the demo and in `gayaStrings.ts` labels.

### Step 5 — Persist to Supabase and read it back (fixes 6)
- `TrendStore.__init__`: after the local file, if `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set,
  load `fashion_trends` and the latest `fashion_trend_summaries` row (tables exist in
  `supabase/migrations/20261125000100_module4_fashion_trends.sql` — confirm they are applied first).
- Move the cache default from `tempfile.gettempdir()` to `ai/data/trends_cache.json` (git-ignored `ai/data/`).
- For Cloud Run, refresh from an external trigger (Cloud Scheduler → `POST /api/v1/fashion/trends/refresh`
  with `X-Admin-Key`), not the in-process loop. Document it in `docs/module4/MODULE4_DEPLOYMENT_GUIDE.md`.
Check: restart the server with an empty local cache and the service key set → `/trends` returns data
without a SerpApi call (log line).

### Step 6 — UI waits for the first fetch (fixes 7)
- `TrendsResponse`: add `refreshing: bool` (true while the startup refresh thread runs; expose a flag from `main.py`).
- `TrendRadarCard.tsx`: when `refreshing` is true and there are no keywords, show "Fetching trends…" and
  re-request after 5 s (max 6 tries).
- Radar chart: chart the top 6 **after Step 3** (comparable scores); until then chart per group.
Check: restart server, open Trend Radar immediately → spinner, then data without a manual reload.

### Step 7 — Summary follows the data (fixes 8)
Regenerate the weekly summary whenever `fetch_trends` updated keywords and the stored summary's
`week_start` is not this week. Keep the no-search fallback; set `sources` to the Google Trends MY link.

## Out of scope
- Do not touch Gaya chat logic, try-on, IoT, or the illustration files.
- Do not change the SerpApi key handling or `.env` files.

## Done when
- No keyword with score < 5 shows Rising/Cooling.
- Score of a keyword no longer drops on the current day (partial point excluded).
- Radar chart values are comparable across groups.
- Restarting the server does not spend SerpApi searches when Supabase has fresh data.
- All tests pass (except the known Windows `0600` test), `tsc` and `eslint` clean.

## Maintenance note
Changing `TREND_KEYWORDS` changes request grouping (anchor + 4) and the quota maths; update the header
comment in `trend_keywords.py`, `gayaStrings.ts` labels and the illustration files together.
