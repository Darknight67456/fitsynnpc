"""Trend Radar Visual Resolver — maps Malaysian trend keywords to FitSync catalog & user wardrobe items.

Guarantees:
1. Never calls SerpApi or any external image/scraping API.
2. Uses attribute-based match rules from `trend_keywords.TREND_KEYWORDS` (no hardcoded item IDs).
3. Strictly isolates wardrobe matching to the authenticated caller's `user_id`.
4. Ranks user's own wardrobe items first (`cover_type="wardrobe"`), then by Fashion-CLIP text
   similarity (with deterministic lightweight fallback), breaking ties by newest item.
5. Falls back to curated editorial illustrations in `public/trends/illustrations/` when no
   matching garment exists, and cleanly to `cover_type="none"` if neither exists.
6. Caches resolved visuals in memory for 10 minutes per user, invalidated on wardrobe/catalog edits.
"""
from __future__ import annotations

import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

import colortheory

from .catalog_store import CatalogItemRecord, catalog_store, map_to_fashn_category, tryon_category
from .repo_paths import find_repo_root
from .trend_keywords import TREND_KEYWORDS

CoverType = Literal["catalog", "wardrobe", "illustration", "none"]
VisualItemSource = Literal["wardrobe", "catalog"]

TREND_VISUAL_CACHE_TTL_SECONDS = 600  # 10 minutes per user
MAX_TREND_ITEMS = 4
_REPO_ROOT = find_repo_root()


class TrendVisualItem(BaseModel):
    id: str
    name_en: str
    name_ms: str
    thumb_url: str | None = None
    source: VisualItemSource
    tryon_supported: bool
    category: str = "top"
    color_hex: str = "#808080"


class TrendVisual(BaseModel):
    keyword: str
    cover_image_url: str | None = None
    cover_type: CoverType
    items: list[TrendVisualItem] = Field(default_factory=list)
    # AI-generated editorial illustrations for this trend (public URLs), shown as a gallery.
    gallery_urls: list[str] = Field(default_factory=list)


@dataclass
class _CandidateRecord:
    id: str
    name_en: str
    name_ms: str
    category: str
    subtype: str | None
    color_hex: str
    color_name: str
    pattern: str
    fabric: str
    formality: int
    occasions: list[str]
    thumb_url: str | None
    source: VisualItemSource
    tryon_supported: bool
    created_ts: float = 0.0
    from_wardrobe: bool = False


def get_illustrations_dir() -> Path:
    env_dir = os.getenv("TREND_ILLUSTRATIONS_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    return _REPO_ROOT / "public" / "trends" / "illustrations"


def trend_slug(keyword: str) -> str:
    """File-name stem for a trend's illustrations, e.g. 'old money style' -> 'old_money_style'."""
    return re.sub(r"[^a-z0-9]+", "_", keyword.strip().lower()).strip("_")


def trend_illustration_files(keyword: str, configured: str | None = None) -> list[str]:
    """Existing illustration files for a trend: the configured one, then `<slug>.jpg`, `<slug>_N.jpg`."""
    folder = get_illustrations_dir()
    if not folder.is_dir():
        return []
    names: list[str] = []
    if configured and (folder / configured).is_file():
        names.append(configured)
    slug = trend_slug(keyword)
    pattern = re.compile(rf"^{re.escape(slug)}(_\d+)?\.(jpg|jpeg|png|webp)$")
    extra = sorted(
        (p.name for p in folder.iterdir() if p.is_file() and pattern.match(p.name)),
        key=lambda n: (len(n), n),
    )
    names.extend(n for n in extra if n not in names)
    return names


def _norm_token(value: str | None) -> str:
    return re.sub(r"[\-_]+", " ", (value or "").strip().lower()).strip()


def _parse_created_ts(val: Any) -> float:
    if val is None:
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, datetime):
        return val.timestamp()
    try:
        return datetime.fromisoformat(str(val).replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def _candidate_from_catalog(item: CatalogItemRecord) -> _CandidateRecord:
    fashn_cat = item.fashn_category or map_to_fashn_category(item.category, item.subtype, item.name_en)
    tryon_ok = item.category == "shoes" or (
        fashn_cat != "none" and map_to_fashn_category(item.category, item.subtype, item.name_en) != "none"
    )
    thumb = (item.thumb_path or item.image_path or "").strip() or None
    return _CandidateRecord(
        id=item.id,
        name_en=item.name_en,
        name_ms=item.name_ms or item.name_en,
        category=item.category,
        subtype=item.subtype,
        color_hex=item.color_hex,
        color_name=item.color_name,
        pattern=item.pattern or "solid",
        fabric=item.fabric or "cotton",
        formality=int(item.formality),
        occasions=list(item.occasions or []),
        thumb_url=thumb,
        source="catalog",
        tryon_supported=tryon_ok,
        created_ts=_parse_created_ts(item.created_at),
        from_wardrobe=False,
    )


def _candidate_from_wardrobe(item: Any) -> _CandidateRecord:
    name = str(getattr(item, "name", "") or "Item")
    category = str(getattr(item, "category", "top") or "top").lower()
    subtype = getattr(item, "subtype", None)
    color_hex = str(getattr(item, "color", "#808080") or "#808080")
    pattern = str(getattr(item, "pattern", None) or "")
    fabric = str(getattr(item, "fabric", None) or "")
    formality = int(getattr(item, "formality", 3) or 3)
    occasions = list(getattr(item, "occasions", None) or getattr(item, "tags", None) or [])
    image_url = getattr(item, "image_url", None) or getattr(item, "thumb_url", None)
    created_ts = _parse_created_ts(getattr(item, "created_at", None))
    return _CandidateRecord(
        id=str(getattr(item, "id", "")),
        name_en=name,
        name_ms=name,
        category=category,
        subtype=str(subtype) if subtype else None,
        color_hex=color_hex,
        color_name="",
        pattern=pattern,
        fabric=fabric,
        formality=formality,
        occasions=[str(o) for o in occasions],
        thumb_url=str(image_url) if image_url else None,
        source="wardrobe",
        tryon_supported=tryon_category(category, subtype, name) != "none",
        created_ts=created_ts,
        from_wardrobe=True,
    )


# Colour words in garment names, mapped to colortheory.color_family buckets.
_NAME_COLOR_FAMILY: dict[str, str] = {
    "black": "black", "charcoal": "black", "jet": "black",
    "white": "white", "ivory": "white", "off-white": "white",
    "cream": "beige", "beige": "beige", "khaki": "beige", "camel": "beige", "sand": "beige",
    "oatmeal": "beige", "taupe": "beige", "champagne": "beige", "nude": "beige", "stone": "beige",
    "brown": "brown", "chocolate": "brown", "mocha": "brown", "espresso": "brown", "tan": "brown",
    "rust": "brown", "cognac": "brown", "coffee": "brown",
    "navy": "navy", "midnight": "navy",
    "blue": "blue", "teal": "blue", "turquoise": "blue", "denim": "blue", "cobalt": "blue",
    "sky": "blue", "aqua": "blue",
    "green": "green", "sage": "green", "olive": "green", "emerald": "green", "mint": "green",
    "forest": "green", "moss": "green",
    "red": "red", "maroon": "red", "burgundy": "red", "wine": "red", "pink": "red", "blush": "red",
    "rose": "red", "coral": "red", "magenta": "red", "peach": "red",
    "grey": "other", "gray": "other", "silver": "other", "purple": "other", "lavender": "other",
    "lilac": "other", "yellow": "other", "mustard": "other", "orange": "other", "gold": "other",
}


def _name_color_family(name: str) -> str | None:
    """Colour family of the first colour word in a garment name ('Teal and Gold Sari' -> blue)."""
    for word in re.findall(r"[a-z]+(?:-[a-z]+)?", (name or "").lower()):
        if word in _NAME_COLOR_FAMILY:
            return _NAME_COLOR_FAMILY[word]
    return None


def _matches_rule(cand: _CandidateRecord, rule: dict[str, Any]) -> bool:
    """Evaluate attribute-based trend match rules.

    - Empty rule `{}` matches nothing (allows explicit illustration-only keywords).
    - All listed fields must match (AND across keys).
    - A list value means any target matches (OR within list).
    - `formality_min` checks `formality >= value`.
    - `exclude_name` rejects items whose name contains any of the words.
    """
    if not rule:
        return False

    name_norm = _norm_token(cand.name_en)
    sub_norm = _norm_token(cand.subtype)
    pat_norm = _norm_token(cand.pattern)
    fab_norm = _norm_token(cand.fabric)
    occ_norms = {_norm_token(o) for o in cand.occasions if o}

    for field_name, expected in rule.items():
        if field_name == "subtype":
            targets = [_norm_token(t) for t in expected]
            haystack = sub_norm if sub_norm else name_norm
            if not any(t and (t in haystack or t in name_norm) for t in targets):
                return False

        elif field_name == "pattern":
            targets = [_norm_token(t) for t in expected]
            haystack = f"{pat_norm} {name_norm}".strip()
            if not any(t and t in haystack for t in targets):
                return False

        elif field_name == "fabric":
            targets = [_norm_token(t) for t in expected]
            haystack = fab_norm if (fab_norm and not cand.from_wardrobe) else f"{fab_norm} {name_norm}".strip()
            if not any(t and t in haystack for t in targets):
                return False

        elif field_name == "occasions":
            targets = [_norm_token(t) for t in expected]
            if not any(t in occ_norms for t in targets):
                return False

        elif field_name == "formality_min":
            if cand.formality < int(expected):
                return False

        elif field_name == "exclude_name":
            if any(_norm_token(t) in name_norm for t in expected):
                return False

        elif field_name == "color_family":
            targets = [_norm_token(t) for t in expected]
            # Catalog hex colours are rough (a turquoise sari is stored as navy); the name is reliable.
            name_fam = _name_color_family(cand.name_en)
            fam = name_fam or colortheory.color_family(cand.color_hex)
            matched = fam in targets
            if not matched and "neutral" in targets:
                hex_neutral = name_fam is None and colortheory.valid_hex(cand.color_hex) and colortheory.is_neutral(cand.color_hex)
                matched = hex_neutral or fam in ("black", "white", "beige", "brown", "navy")
            if not matched:
                return False

        else:
            # Unknown attribute key: require exact normalized match if present
            raw = getattr(cand, field_name, None)
            if isinstance(expected, list):
                targets = [_norm_token(str(t)) for t in expected]
                if _norm_token(str(raw or "")) not in targets:
                    return False
            elif raw != expected:
                return False

    return True


def _lightweight_text_similarity(keyword: str, cand: _CandidateRecord) -> float:
    """Fast deterministic token-overlap similarity when Fashion-CLIP is not active."""
    kw_tokens = set(_norm_token(keyword).split())
    if not kw_tokens:
        return 0.0
    item_text = _norm_token(
        f"{cand.name_en} {cand.subtype or ''} {cand.fabric} {cand.pattern} {cand.color_name} {' '.join(cand.occasions)}"
    )
    item_tokens = set(item_text.split())
    overlap = len(kw_tokens & item_tokens)
    score = overlap / max(len(kw_tokens), 1)
    if _norm_token(keyword) in item_text:
        score += 0.5
    if cand.thumb_url:
        score += 0.05
    return round(score, 4)


def _compute_text_similarities(keyword: str, candidates: list[_CandidateRecord]) -> list[float]:
    """Rank matched candidates by Fashion-CLIP text similarity when available, else lightweight overlap."""
    if not candidates:
        return []

    force_lightweight = os.getenv("FITSYNC_FORCE_LIGHTWEIGHT_AI", "0") == "1"
    if not force_lightweight:
        try:
            import numpy as np
            import features  # type: ignore

            # Only invoke CLIP if already cached or explicitly enabled for heavy inference
            if getattr(features._load, "cache_info", None) and features._load.cache_info().currsize > 0:
                descriptions = [
                    f"{c.color_name} {c.fabric} {c.pattern} {c.name_en} {c.subtype or c.category}".strip()
                    for c in candidates
                ]
                vecs = features.embed_text([keyword, *descriptions])
                kw_vec = vecs[0]
                item_vecs = vecs[1:]
                return [float(np.dot(kw_vec, iv)) for iv in item_vecs]
        except Exception:
            pass

    return [_lightweight_text_similarity(keyword, c) for c in candidates]


class TrendVisualCache:
    """Thread-safe 10-minute per-user in-memory TTL cache for TrendVisual responses."""

    def __init__(self, ttl_seconds: int = TREND_VISUAL_CACHE_TTL_SECONDS) -> None:
        self._lock = threading.RLock()
        self._ttl = ttl_seconds
        self._entries: dict[tuple[str, str], tuple[float, TrendVisual]] = {}

    def get(self, user_id: str | None, keyword: str) -> TrendVisual | None:
        key = (user_id or "", keyword.strip().lower())
        now = time.monotonic()
        with self._lock:
            hit = self._entries.get(key)
            if not hit:
                return None
            expires_at, visual = hit
            if now >= expires_at:
                self._entries.pop(key, None)
                return None
            return visual.model_copy(deep=True)

    def set(self, user_id: str | None, keyword: str, visual: TrendVisual) -> None:
        key = (user_id or "", keyword.strip().lower())
        with self._lock:
            self._entries[key] = (time.monotonic() + self._ttl, visual.model_copy(deep=True))

    def invalidate_user(self, user_id: str) -> None:
        uid = user_id or ""
        with self._lock:
            to_del = [k for k in self._entries if k[0] == uid]
            for k in to_del:
                self._entries.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


trend_visual_cache = TrendVisualCache()
catalog_store.add_change_listener(trend_visual_cache.clear)


def invalidate_user_trend_visuals(user_id: str) -> None:
    """Clear cached TrendVisual results for a single user (call after wardrobe edits)."""
    trend_visual_cache.invalidate_user(user_id)


def clear_trend_visuals_cache() -> None:
    """Clear all cached TrendVisual results (call after catalog edits or in tests)."""
    trend_visual_cache.clear()


def _load_caller_wardrobe(user_id: str | None, bearer_token: str | None = None) -> list[Any]:
    if not user_id:
        return []
    from .chat_service import load_user_wardrobe_and_profile

    wardrobe_items, _ = load_user_wardrobe_and_profile(user_id, bearer_token=bearer_token)
    return wardrobe_items


def resolve_trend_visuals(
    keyword: str,
    user_id: str | None = None,
    *,
    bearer_token: str | None = None,
    wardrobe_items: list[Any] | None = None,
    use_cache: bool = True,
) -> TrendVisual:
    """Resolve cover image + up to 4 ranked wardrobe/catalog items for a Malaysian trend keyword."""
    kw_clean = keyword.strip()
    if use_cache and wardrobe_items is None:
        cached = trend_visual_cache.get(user_id, kw_clean)
        if cached is not None:
            return cached

    cfg = TREND_KEYWORDS.get(kw_clean) or TREND_KEYWORDS.get(kw_clean.lower())
    rule: dict[str, Any] = dict(cfg.get("match") or {}) if cfg else {}
    illustration_files = trend_illustration_files(kw_clean, cfg.get("illustration") if cfg else None)
    gallery_urls = [f"/trends/illustrations/{name}" for name in illustration_files]

    # 1. Load strictly the caller's own wardrobe items (never another user's)
    caller_wardrobe = wardrobe_items if wardrobe_items is not None else _load_caller_wardrobe(user_id, bearer_token)
    matched: list[_CandidateRecord] = []
    seen_ids: set[str] = set()

    for w in caller_wardrobe:
        cand = _candidate_from_wardrobe(w)
        if cand.id and cand.id not in seen_ids and _matches_rule(cand, rule):
            matched.append(cand)
            seen_ids.add(cand.id)

    # 2. Match active Demo Catalog items (skipping any ID already matched in user's wardrobe)
    for cat_item in catalog_store.list_active_items():
        if cat_item.id in seen_ids:
            continue
        cand = _candidate_from_catalog(cat_item)
        if _matches_rule(cand, rule):
            matched.append(cand)
            seen_ids.add(cand.id)

    # 3. Rank: user's wardrobe first -> best text similarity -> newest item -> stable ID
    if matched:
        sims = _compute_text_similarities(kw_clean, matched)
        paired = list(zip(matched, sims))
        paired.sort(
            key=lambda pair: (
                0 if pair[0].source == "wardrobe" else 1,
                -pair[1],
                -pair[0].created_ts,
                pair[0].id,
            )
        )
        top_cands = [p[0] for p in paired[:MAX_TREND_ITEMS]]
        items_out = [
            TrendVisualItem(
                id=c.id,
                name_en=c.name_en,
                name_ms=c.name_ms,
                thumb_url=c.thumb_url,
                source=c.source,
                tryon_supported=c.tryon_supported,
                category=c.category,
                color_hex=c.color_hex,
            )
            for c in top_cands
        ]
        top_item = items_out[0]
        visual = TrendVisual(
            keyword=kw_clean,
            cover_image_url=top_item.thumb_url,
            cover_type="wardrobe" if top_item.source == "wardrobe" else "catalog",
            items=items_out,
            gallery_urls=gallery_urls,
        )
    else:
        # 4. No garment match -> check curated editorial illustration fallback -> neutral none
        cover_url: str | None = gallery_urls[0] if gallery_urls else None
        cover_type: CoverType = "illustration" if cover_url else "none"
        visual = TrendVisual(
            keyword=kw_clean,
            cover_image_url=cover_url,
            cover_type=cover_type,
            items=[],
            gallery_urls=gallery_urls,
        )

    if use_cache and wardrobe_items is None:
        trend_visual_cache.set(user_id, kw_clean, visual)
    return visual
