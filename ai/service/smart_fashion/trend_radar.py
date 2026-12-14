"""Malaysian Fashion Trend Radar — SerpApi Google Trends + Weekly Gemini Summary + Cache.

Academic & safety guarantees:
1. Chat requests NEVER call SerpApi directly; they only read cached trend rows.
2. Trend signals are informational only: they produce `trend_notes` and break exact
   compatibility ties, but NEVER alter Gaya's deterministic `verdict` or `suitability_score`.
3. Fetch failures retry once and preserve the last known good snapshot instead of raising.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

import requests
from pydantic import BaseModel, Field

import colortheory

from .gemini_advisor import GEMINI_MODEL_DEFAULT, _strip_code_fences
from .trend_images import TrendVisual, TrendVisualItem
from .trend_keywords import KEYWORDS_BY_NAME, TRACKED_KEYWORDS, TrackedTrendKeyword

logger = logging.getLogger("fitsync.trends")

TrendLabel = Literal["Rising", "Stable", "Cooling", "Low"]

# Every SerpApi request carries this keyword so scores from different requests share one scale.
TREND_ANCHOR = "batik"
# SerpApi allows 5 keywords per request: the anchor plus 4 tracked keywords.
KEYWORDS_PER_REQUEST = 4
MOMENTUM_WINDOW_WEEKS = 4
# Below this score a few searches swing the percentage wildly, so no direction is claimed.
LOW_VOLUME_SCORE = 5
TrendLang = Literal["en", "ms"]


class TrendSourceLink(BaseModel):
    title: str
    url: str


class TrendKeywordItem(BaseModel):
    keyword: str
    group_id: int
    bucket: str = "style"
    trend_score: int = Field(..., ge=0, le=100)
    momentum: float
    label: TrendLabel
    fetched_at: datetime
    source: str = "serpapi_google_trends"
    visual: TrendVisual | None = None


class TrendSummaryRecord(BaseModel):
    week_start: str
    summary_en: str
    summary_ms: str
    sources: list[TrendSourceLink] = Field(default_factory=list)
    created_at: datetime


class TrendNote(BaseModel):
    keyword: str
    label: TrendLabel
    momentum_pct: int
    note: str
    wardrobe_items: list[TrendVisualItem] = Field(default_factory=list)


class TrendsResponse(BaseModel):
    language: TrendLang
    keywords: list[TrendKeywordItem] = Field(default_factory=list)
    summary: str = ""
    sources: list[TrendSourceLink] = Field(default_factory=list)
    last_updated: datetime | None = None
    is_stale: bool = False
    stale_notice: str | None = None
    data_source: str = "cache"
    refreshing: bool = False


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def compute_momentum(series: list[float]) -> tuple[int, float, TrendLabel]:
    """(score, momentum, label) from a weekly series: last 4 weeks against the 4 before them."""
    cleaned = [max(0.0, float(v)) for v in series]
    if not cleaned:
        return 0, 0.0, "Low"
    recent = cleaned[-MOMENTUM_WINDOW_WEEKS:]
    previous = cleaned[-2 * MOMENTUM_WINDOW_WEEKS : -MOMENTUM_WINDOW_WEEKS] or recent
    avg_recent = sum(recent) / len(recent)
    avg_prev = sum(previous) / len(previous)
    score = min(100, int(round(avg_recent)))
    if score < LOW_VOLUME_SCORE:
        return score, 0.0, "Low"
    momentum = round((avg_recent - avg_prev) / max(avg_prev, 1.0), 4)
    if momentum >= 0.20:
        label: TrendLabel = "Rising"
    elif momentum <= -0.20:
        label = "Cooling"
    else:
        label = "Stable"
    return score, momentum, label


def _color_family_of_hex(hex_color: str) -> str | None:
    fam = colortheory.color_family(hex_color)
    return None if fam == "other" else fam


def _default_demo_seed() -> tuple[dict[str, TrendKeywordItem], TrendSummaryRecord]:
    """Clearly labelled local_demo_seed snapshot used ONLY in dev mode before live fetch."""
    now = utcnow()
    seed_rows: list[tuple[str, int, float]] = [
        # Group 1 — Malaysian wear
        ("baju kurung moden", 82, 0.28),
        ("batik", 76, 0.21),
        ("tudung bawal", 68, 0.06),
        ("baju melayu", 54, -0.08),
        ("kebaya", 52, 0.12),
        # Group 2 — Styles
        ("jubah", 78, 0.22),
        ("smart casual", 74, 0.14),
        ("linen shirt", 69, 0.25),
        ("baju raya", 66, 0.08),
        ("old money style", 61, 0.15),
        # Group 3 — Colours
        ("black outfit", 86, 0.04),
        ("brown outfit", 74, 0.35),
        ("beige outfit", 72, 0.24),
        ("sage green outfit", 70, 0.18),
        ("navy outfit", 64, 0.07),
    ]
    rows: dict[str, TrendKeywordItem] = {}
    for kw, score, mom in seed_rows:
        meta = KEYWORDS_BY_NAME[kw]
        lbl: TrendLabel = "Rising" if mom >= 0.20 else "Cooling" if mom <= -0.20 else "Stable"
        rows[kw] = TrendKeywordItem(
            keyword=kw,
            group_id=meta.group_id,
            bucket=meta.bucket,
            trend_score=score,
            momentum=mom,
            label=lbl,
            fetched_at=now,
            source="local_demo_seed",
        )
    monday = (now.date() - timedelta(days=now.date().weekday())).isoformat()
    summary = TrendSummaryRecord(
        week_start=monday,
        summary_en=(
            "• Warm earth tones (espresso brown, cream, sage) lead Malaysian smart-casual layering.\n"
            "• Oversized blazers and breathable linen shirts are rising for office and campus wear.\n"
            "• Modern baju kurung and batik moden remain popular for kenduri and formal invitations."
        ),
        summary_ms=(
            "• Tona bumi hangat (coklat espresso, krim, hijau sage) mendahului gaya smart-casual Malaysia.\n"
            "• Blazer oversized dan kemeja linen yang ringan semakin meningkat untuk pejabat dan kampus.\n"
            "• Baju kurung moden serta batik moden kekal popular untuk kenduri dan majlis rasmi."
        ),
        sources=[
            TrendSourceLink(
                title="Google Trends Malaysia (MY)",
                url="https://trends.google.com/trends/?geo=MY",
            )
        ],
        created_at=now,
    )
    return rows, summary


class TrendStore:
    """Thread-safe cache + optional Supabase persistence for Malaysian fashion trends."""

    def __init__(self, cache_path: str | None = None) -> None:
        self._lock = threading.RLock()
        default_path = os.path.join(tempfile.gettempdir(), "fitsync_fashion_trends_cache.json")
        self.cache_path = Path(cache_path or os.getenv("TREND_CACHE_PATH", default_path))
        self._keywords: dict[str, TrendKeywordItem] = {}
        self._summary: TrendSummaryRecord | None = None
        self.refreshing = False
        self._load_local_cache()

    def _load_local_cache(self) -> None:
        if not self.cache_path.exists():
            return
        try:
            doc = json.loads(self.cache_path.read_text(encoding="utf-8"))
            for row in doc.get("keywords", []):
                item = TrendKeywordItem.model_validate(row)
                self._keywords[item.keyword] = item
            if doc.get("summary"):
                self._summary = TrendSummaryRecord.model_validate(doc["summary"])
        except Exception:
            pass

    def _save_local_cache(self) -> None:
        try:
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "keywords": [k.model_dump(mode="json") for k in self._keywords.values()],
                "summary": self._summary.model_dump(mode="json") if self._summary else None,
            }
            self.cache_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _sync_supabase_trends(self, items: list[TrendKeywordItem]) -> None:
        supa_url = os.getenv("SUPABASE_URL", "").rstrip("/")
        service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        if not supa_url or not service_key or not items:
            return
        try:
            rows = [
                {
                    "keyword": it.keyword,
                    "group_id": it.group_id,
                    "trend_score": it.trend_score,
                    "momentum": it.momentum,
                    "label": it.label,
                    "fetched_at": it.fetched_at.isoformat(),
                    "source": it.source,
                }
                for it in items
            ]
            requests.post(
                f"{supa_url}/rest/v1/fashion_trends",
                headers={
                    "Authorization": f"Bearer {service_key}",
                    "apikey": service_key,
                    "Content-Type": "application/json",
                    "Prefer": "resolution=merge-duplicates",
                },
                json=rows,
                timeout=8,
            )
        except Exception:
            pass

    def _sync_supabase_summary(self, summary: TrendSummaryRecord) -> None:
        supa_url = os.getenv("SUPABASE_URL", "").rstrip("/")
        service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        if not supa_url or not service_key:
            return
        try:
            requests.post(
                f"{supa_url}/rest/v1/fashion_trend_summaries",
                headers={
                    "Authorization": f"Bearer {service_key}",
                    "apikey": service_key,
                    "Content-Type": "application/json",
                    "Prefer": "resolution=merge-duplicates",
                },
                json={
                    "week_start": summary.week_start,
                    "summary_en": summary.summary_en,
                    "summary_ms": summary.summary_ms,
                    "sources": [s.model_dump() for s in summary.sources],
                    "created_at": summary.created_at.isoformat(),
                },
                timeout=8,
            )
        except Exception:
            pass

    def upsert_keywords(self, items: list[TrendKeywordItem]) -> None:
        with self._lock:
            for item in items:
                self._keywords[item.keyword] = item
            self._save_local_cache()
        self._sync_supabase_trends(items)

    def set_summary(self, summary: TrendSummaryRecord) -> None:
        with self._lock:
            self._summary = summary
            self._save_local_cache()
        self._sync_supabase_summary(summary)

    def clear(self) -> None:
        with self._lock:
            self._keywords.clear()
            self._summary = None
            if self.cache_path.exists():
                try:
                    self.cache_path.unlink()
                except Exception:
                    pass

    def _ensure_dev_seed_if_empty(self) -> None:
        if self._keywords:
            return
        if os.getenv("FITSYNC_ALLOW_DEV_AUTH", "0") == "1":
            rows, summary = _default_demo_seed()
            self._keywords.update(rows)
            if self._summary is None:
                self._summary = summary

    def get_all_keywords(self, allow_dev_seed: bool = True) -> list[TrendKeywordItem]:
        with self._lock:
            if allow_dev_seed:
                self._ensure_dev_seed_if_empty()
            # Rows for keywords removed from the registry stay in old caches; hide them.
            items = [k for k in self._keywords.values() if k.keyword in KEYWORDS_BY_NAME]
        items.sort(key=lambda x: (-x.trend_score, x.keyword))
        return items

    def get_summary(self, allow_dev_seed: bool = True) -> TrendSummaryRecord | None:
        with self._lock:
            if allow_dev_seed:
                self._ensure_dev_seed_if_empty()
            return self._summary

    def get_response(self, lang: TrendLang = "en", allow_dev_seed: bool = True) -> TrendsResponse:
        keywords = self.get_all_keywords(allow_dev_seed=allow_dev_seed)
        summary = self.get_summary(allow_dev_seed=allow_dev_seed)
        last_updated = max((k.fetched_at for k in keywords), default=None)
        is_stale = bool(last_updated and (utcnow() - last_updated) > timedelta(days=3))
        stale_notice: str | None = None
        if is_stale:
            stale_notice = (
                "Data trend mungkin sudah lapuk."
                if lang == "ms"
                else "Trend data may be outdated."
            )
        summary_text = ""
        sources: list[TrendSourceLink] = []
        if summary:
            summary_text = summary.summary_ms if lang == "ms" else summary.summary_en
            sources = summary.sources
        data_source = keywords[0].source if keywords else "empty"
        return TrendsResponse(
            language=lang,
            keywords=keywords,
            summary=summary_text,
            sources=sources,
            last_updated=last_updated,
            is_stale=is_stale,
            stale_notice=stale_notice,
            data_source=data_source,
            refreshing=self.refreshing,
        )


trend_store = TrendStore()


# ---------------- External Fetchers (Isolated for Clean Mocking) ----------------


def _fetch_serpapi_group(keywords: list[str], api_key: str) -> dict[str, list[int]]:
    """Daily Google Trends MY interest (last 3 months) for up to 5 keywords in one SerpApi call."""
    joined = ",".join(keywords[:5])
    resp = requests.get(
        "https://serpapi.com/search.json",
        params={
            "engine": "google_trends",
            "q": joined,
            "geo": "MY",
            "tz": "-480",
            "date": "today 3-m",
            "data_type": "TIMESERIES",
            "api_key": api_key,
        },
        timeout=15,
    )
    resp.raise_for_status()
    data = resp.json()
    timeline = (data.get("interest_over_time") or {}).get("timeline_data") or []
    series_map: dict[str, list[int]] = {kw: [] for kw in keywords}
    lower_lookup = {kw.lower(): kw for kw in keywords}
    for point in timeline:
        # The current week is still filling up and always reads low.
        if point.get("partial_data"):
            continue
        for val in point.get("values") or []:
            if not isinstance(val, dict):
                continue
            q_name = str(val.get("query") or "").strip().lower()
            canonical = lower_lookup.get(q_name)
            if canonical is None and len(keywords) == 1:
                canonical = keywords[0]
            raw = val.get("extracted_value")
            if canonical and raw is not None:
                series_map[canonical].append(int(raw))
    if not any(series_map.values()):
        raise ValueError(f"Empty SerpApi series for group '{joined}'")
    return series_map


def _weekly(daily: list[float]) -> list[float]:
    """Average a daily series into 7-day weeks counted back from the newest day."""
    weeks: list[float] = []
    end = len(daily)
    while end - 7 >= 0:
        chunk = daily[end - 7 : end]
        weeks.append(sum(chunk) / 7)
        end -= 7
    return list(reversed(weeks))


def _request_batches(keywords: list[str]) -> list[list[str]]:
    others = [k for k in keywords if k != TREND_ANCHOR]
    chunks = [others[i : i + KEYWORDS_PER_REQUEST] for i in range(0, len(others), KEYWORDS_PER_REQUEST)]
    return [[TREND_ANCHOR, *chunk] for chunk in chunks] or [[TREND_ANCHOR]]


def fetch_trends(
    group: int | None = None,
    store: TrendStore = trend_store,
) -> list[TrendKeywordItem]:
    """Refresh all tracked keywords from SerpApi Google Trends MY (4 requests for 15 keywords).

    Google scales each request to its own 0-100, so every request includes TREND_ANCHOR and
    each series is rescaled by the anchor's level in that request; the strongest keyword
    then becomes 100. `group` is accepted for API compatibility, but a refresh always covers
    every keyword, since a partial refresh could not share the scale.
    Retries each request once. If any request still fails, nothing is updated: a partial
    refresh would mix two scales.
    """
    del group
    api_key = os.getenv("SERPAPI_KEY", "").strip()
    if not api_key:
        logger.info("SERPAPI_KEY not configured; retaining existing trend cache.")
        return store.get_all_keywords(allow_dev_seed=False)

    store.refreshing = True
    try:
        scaled: dict[str, list[float]] = {}
        for batch in _request_batches([k.keyword for k in TRACKED_KEYWORDS]):
            series_map: dict[str, list[int]] | None = None
            last_exc: Exception | None = None
            for _attempt in range(2):
                try:
                    series_map = _fetch_serpapi_group(batch, api_key)
                    break
                except Exception as exc:
                    last_exc = exc
            if series_map is None:
                logger.warning("Trend fetch failed for %s: %s (keeping prior cache)", batch, last_exc)
                return store.get_all_keywords(allow_dev_seed=False)
            series_map = {kw: _weekly([float(v) for v in vals]) for kw, vals in series_map.items()}
            anchor = series_map.get(TREND_ANCHOR) or []
            anchor_level = sum(anchor) / len(anchor) if anchor else 0.0
            if anchor_level <= 0:
                logger.warning("Anchor '%s' has no data in %s (keeping prior cache)", TREND_ANCHOR, batch)
                return store.get_all_keywords(allow_dev_seed=False)
            for kw in batch:
                series = series_map.get(kw) or []
                if series and kw not in scaled:
                    scaled[kw] = [v * 100.0 / anchor_level for v in series]

        if not scaled:
            return store.get_all_keywords(allow_dev_seed=False)

        recent_levels = [
            sum(series[-MOMENTUM_WINDOW_WEEKS:]) / len(series[-MOMENTUM_WINDOW_WEEKS:])
            for series in scaled.values()
        ]
        top = max(recent_levels) or 1.0
        now = utcnow()
        updated: list[TrendKeywordItem] = []
        for kw in TRACKED_KEYWORDS:
            series = scaled.get(kw.keyword)
            if not series:
                continue
            score, momentum, label = compute_momentum([v * 100.0 / top for v in series])
            updated.append(
                TrendKeywordItem(
                    keyword=kw.keyword,
                    group_id=kw.group_id,
                    bucket=kw.bucket,
                    trend_score=score,
                    momentum=momentum,
                    label=label,
                    fetched_at=now,
                    source="serpapi_google_trends",
                )
            )
        if updated:
            store.upsert_keywords(updated)
        return store.get_all_keywords(allow_dev_seed=False)
    finally:
        store.refreshing = False


def _call_gemini_trend_summary_raw(
    keywords_snapshot: list[dict[str, Any]], model_name: str, use_search: bool = True
) -> str:
    """Invoke Gemini 2.5 Flash with Google Search grounding for weekly MY fashion summary."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY not configured.")
    from google import genai
    from google.genai import types

    prompt = (
        "Summarize the top Malaysian fashion trends this week based on the Google Trends MY "
        "snapshot below. Return ONLY valid JSON:\n"
        '{"summary_en": "3 concise bullet lines", "summary_ms": "3 baris ringkas dalam Bahasa Melayu", '
        '"sources": [{"title": string, "url": string}]}\n'
        f"Snapshot: {json.dumps(keywords_snapshot)}"
    )
    client = genai.Client(api_key=api_key)
    resp = client.models.generate_content(
        model=model_name,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            tools=[types.Tool(google_search=types.GoogleSearch())] if use_search else None,
            temperature=0.3,
        ),
    )
    return resp.text or ""


def summarize_week(store: TrendStore = trend_store) -> TrendSummaryRecord | None:
    """Generate and persist the weekly EN + BM trend summary; preserves prior summary on failure."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        return store.get_summary(allow_dev_seed=False)

    kws = store.get_all_keywords(allow_dev_seed=False)[:10]
    snapshot = [
        {"keyword": k.keyword, "score": k.trend_score, "momentum": k.momentum, "label": k.label}
        for k in kws
    ]
    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL_DEFAULT)
    try:
        try:
            raw = _call_gemini_trend_summary_raw(snapshot, model_name)
        except Exception as exc:
            # Search grounding has its own (small) free quota; the summary still works without it.
            logger.info("Trend summary with Google Search failed (%s); retrying without search.", exc)
            raw = _call_gemini_trend_summary_raw(snapshot, model_name, use_search=False)
        doc = json.loads(_strip_code_fences(raw))
        now = utcnow()
        monday = (now.date() - timedelta(days=now.date().weekday())).isoformat()
        sources = [
            TrendSourceLink(title=str(s.get("title", "Source")), url=str(s.get("url", "")))
            for s in (doc.get("sources") or [])
            if isinstance(s, dict) and str(s.get("url", "")).startswith("http")
        ][:5]
        record = TrendSummaryRecord(
            week_start=monday,
            summary_en=str(doc.get("summary_en") or "").strip(),
            summary_ms=str(doc.get("summary_ms") or "").strip(),
            sources=sources,
            created_at=now,
        )
        if record.summary_en and record.summary_ms:
            store.set_summary(record)
            return record
    except Exception as exc:
        logger.warning("Weekly trend summary failed: %s (keeping prior summary)", exc)
    return store.get_summary(allow_dev_seed=False)


# ---------------- Gaya Non-Overriding Trend Matcher ----------------


def _item_matches_keyword(item: Any, kw: TrackedTrendKeyword) -> bool:
    blob = f"{getattr(item, 'name', '')} {getattr(item, 'subtype', '') or ''} {getattr(item, 'fabric', '') or ''}".lower()
    if any(term in blob for term in kw.match_terms):
        return True
    if kw.color_families:
        fam = _color_family_of_hex(getattr(item, "color", ""))
        if fam and fam in kw.color_families:
            return True
    return False


def match_trends_for_items(
    items: list[Any],
    lang: TrendLang,
    store: TrendStore = trend_store,
) -> tuple[list[TrendNote], dict[str, int]]:
    """Match cached Malaysian trends to outfit/wardrobe items.

    Returns:
      - `trend_notes`: up to 3 concise informational TrendNotes (never affects verdict/score)
      - `item_trend_score`: map of `item.id -> trend_score` used strictly as an equal-score tie-breaker
    """
    cached = store.get_all_keywords(allow_dev_seed=False)
    if not cached or not items:
        return [], {}

    notes: list[TrendNote] = []
    seen_kw: set[str] = set()
    item_tie_score: dict[str, int] = {}

    for row in cached:
        meta = KEYWORDS_BY_NAME.get(row.keyword)
        if not meta:
            continue
        matched_items = [it for it in items if _item_matches_keyword(it, meta)]
        if not matched_items:
            continue
        for it in matched_items:
            it_id = str(getattr(it, "id", ""))
            if it_id:
                item_tie_score[it_id] = max(item_tie_score.get(it_id, 0), row.trend_score)

        if row.keyword in seen_kw or row.label in ("Cooling", "Low"):
            continue
        seen_kw.add(row.keyword)
        pct = int(round(row.momentum * 100))
        sign = "+" if pct >= 0 else ""
        if lang == "ms":
            if row.label == "Rising":
                note = f"'{row.keyword}' sedang meningkat di Malaysia ({sign}{pct}% bulan ini)."
            else:
                note = f"'{row.keyword}' kekal stabil dalam trend Malaysia (skor {row.trend_score}/100)."
        else:
            if row.label == "Rising":
                note = f"'{row.keyword}' is rising in Malaysia ({sign}{pct}% this month)."
            else:
                note = f"'{row.keyword}' is steady in Malaysia (score {row.trend_score}/100)."
        notes.append(
            TrendNote(
                keyword=row.keyword,
                label=row.label,
                momentum_pct=pct,
                note=note,
            )
        )
        if len(notes) >= 3:
            break

    return notes, item_tie_score
