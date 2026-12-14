"""Gaya — Grounded AI Stylist & Outfit Suitability Critic service.

Academic & safety architecture:
1. Server-side grounding: wardrobe items & body profile are fetched server-side
   (Supabase PostgREST scoped to caller's verified user_id, or test registry).
   When a user's wardrobe is empty, FitSync's local demo catalog is used as a
   read-only fallback with every item explicitly tagged `source="catalog"`.
2. Verdict authority: deterministic colour theory (`colortheory.py`), optional
   learned compatibility (`compat.py`), formality alignment, and weather rules
   compute `verdict`, `suitability_score`, `criteria`, and ranked swap shortlists.
   Google Gemini writes natural EN/BM explanations and chooses from the shortlist,
   but CANNOT alter `verdict` or `suitability_score`. Disagreements are recorded
   via `verdict_disagreement=True` and structured audit logging.
3. Anti-hallucination & prompt-injection defense: untrusted wardrobe names are
   sanitized and wrapped in `<wardrobe_data>` delimiters; every Gemini output is
   validated with Pydantic and intersected against server-verified item IDs.
4. Safety, privacy & reliability: the capture photo is attached when one exists,
   per-user rate limiting (10/min, 100/day), 15s Gemini timeout, body/weight
   remark filter, and deterministic bilingual fallback on any failure.
"""
from __future__ import annotations

import concurrent.futures
import hashlib
import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any

import requests
from pydantic import ValidationError

import colortheory
import compat

from .chat_intent import ParsedChatIntent, parse_chat_intent
from .chat_prompts import (
    GAYA_DISCLAIMER_EN,
    GAYA_DISCLAIMER_MS,
    VERDICT_LABELS,
    build_delimited_chat_prompt,
    build_deterministic_reply,
    contains_body_comment,
)
from .chat_schemas import (
    ChatRecommendedItem,
    FallbackReason,
    GeminiChatRawOutput,
    ItemSourceLiteral,
    OutfitChatRequest,
    OutfitChatResponse,
    OutfitSwapSuggestion,
    SuitabilityCriterion,
    SuitabilityVerdict,
)
from .gemini_advisor import GEMINI_MODEL_DEFAULT, _strip_code_fences
from .schemas import BodyProfileInput
from .trend_images import clear_trend_visuals_cache, invalidate_user_trend_visuals, resolve_trend_visuals
from .repo_paths import find_repo_root
from .trend_radar import match_trends_for_items, trend_store

logger = logging.getLogger("fitsync.gaya")

GEMINI_CHAT_TIMEOUT_S = float(os.getenv("GEMINI_CHAT_TIMEOUT_S", "15.0"))
DEMO_ITEM_PREFIX = "demo-catalog:"

# Repo root relative to ai/service/smart_fashion/chat_service.py (or /app in the container)
_REPO_ROOT = find_repo_root()


@dataclass
class GroundedItem:
    id: str
    name: str
    category: str
    color: str = "#808080"
    subtype: str | None = None
    season: str = "all"
    formality: int = 2
    formality_levels: list[int] | None = None
    fabric: str | None = None
    pattern: str | None = None
    occasions: list[str] | None = None
    image_url: str | None = None
    embedding: list[float] | None = None
    created_at: str | None = None
    source: ItemSourceLiteral = "wardrobe"


# ---------------- Per-user Gemini Rate Limiter ----------------


class GeminiRateLimiter:
    """Thread-safe sliding-window per-user rate limiter (10/min, 100/day)."""

    def __init__(self, max_per_minute: int = 10, max_per_day: int = 100) -> None:
        self.max_per_minute = max_per_minute
        self.max_per_day = max_per_day
        self._lock = threading.Lock()
        self._hits: dict[str, list[float]] = {}

    def allow(self, user_id: str, now: float | None = None) -> bool:
        ts = time.time() if now is None else now
        with self._lock:
            bucket = self._hits.setdefault(user_id, [])
            cutoff_day = ts - 86400.0
            bucket[:] = [t for t in bucket if t > cutoff_day]
            cutoff_min = ts - 60.0
            recent_min = sum(1 for t in bucket if t > cutoff_min)
            if recent_min >= self.max_per_minute or len(bucket) >= self.max_per_day:
                return False
            bucket.append(ts)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


gemini_rate_limiter = GeminiRateLimiter(max_per_minute=10, max_per_day=100)


# ---------------- Server-Side Wardrobe & Catalog Grounding ----------------


class UserWardrobeRegistry:
    """In-memory server-side wardrobe/profile registry for dev & automated tests."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._wardrobes: dict[str, list[GroundedItem]] = {}
        self._profiles: dict[str, BodyProfileInput] = {}

    def set_user_wardrobe(self, user_id: str, items: list[dict[str, Any] | GroundedItem]) -> None:
        normalized: list[GroundedItem] = []
        for raw in items:
            if isinstance(raw, GroundedItem):
                normalized.append(raw)
            else:
                normalized.append(_item_from_dict(raw, source="wardrobe"))
        with self._lock:
            self._wardrobes[user_id] = normalized
        invalidate_user_trend_visuals(user_id)

    def set_user_profile(self, user_id: str, profile: BodyProfileInput | dict[str, Any]) -> None:
        parsed = profile if isinstance(profile, BodyProfileInput) else BodyProfileInput.model_validate(profile)
        with self._lock:
            self._profiles[user_id] = parsed

    def get_user_wardrobe(self, user_id: str) -> list[GroundedItem] | None:
        with self._lock:
            if user_id in self._wardrobes:
                return list(self._wardrobes[user_id])
            return None

    def get_user_profile(self, user_id: str) -> BodyProfileInput | None:
        with self._lock:
            return self._profiles.get(user_id)

    def reset(self) -> None:
        with self._lock:
            self._wardrobes.clear()
            self._profiles.clear()
        clear_trend_visuals_cache()


user_wardrobe_registry = UserWardrobeRegistry()

_DEMO_CATALOG_CACHE: list[GroundedItem] | None = None


def _infer_formality_from_text(name: str, category: str, subtype: str | None = None) -> int:
    text = f"{name} {subtype or ''} {category}".lower()
    if any(k in text for k in ("tuxedo", "gown", "ballgown", "black tie", "three-piece suit", "songket")):
        return 5
    if any(
        k in text
        for k in (
            "blazer",
            "suit",
            "dress shirt",
            "oxford",
            "derby",
            "heels",
            "pumps",
            "trousers",
            "slacks",
            "tailored",
            "baju melayu",
            "baju kurung",
            "kurung",
            "pencil skirt",
            "button-down",
            "kemeja",
        )
    ):
        return 4
    if any(
        k in text
        for k in (
            "polo",
            "chinos",
            "loafer",
            "cardigan",
            "blouse",
            "midi dress",
            "kurta",
            "knit",
            "tote",
            "leather bag",
            "vest",
            "shirt",
            "skirt",
            "trench",
        )
    ):
        return 3
    if any(
        k in text
        for k in (
            "pajama",
            "pyjama",
            "sweatpants",
            "jogger",
            "lounge",
            "hoodie",
            "gym",
            "track",
            "flip-flop",
            "slipper",
            "selipar",
            "athletic shorts",
            "singlet",
        )
    ):
        return 1
    if any(k in text for k in ("t-shirt", "tee", "jeans", "denim", "sneaker", "shorts", "cargo", "cap", "sandal")):
        return 2
    return 3 if category in ("outerwear", "dress") else 2


_COLOR_NAME_HEX: tuple[tuple[str, str], ...] = (
    ("navy", "#1f2a44"),
    ("forest green", "#224a38"),
    ("olive", "#556b2f"),
    ("sage", "#8aa28b"),
    ("green", "#2e6b4e"),
    ("burgundy", "#6e2636"),
    ("maroon", "#6b1f2c"),
    ("red", "#b83333"),
    ("pink", "#d98ca3"),
    ("beige", "#d6c6ae"),
    ("cream", "#ece6d8"),
    ("ivory", "#f2eee3"),
    ("camel", "#b88b5a"),
    ("brown", "#5c3d2e"),
    ("tan", "#b9936c"),
    ("khaki", "#a99a74"),
    ("white", "#f4f4f2"),
    ("charcoal", "#36383c"),
    ("grey", "#7d8085"),
    ("gray", "#7d8085"),
    ("black", "#1c1c1e"),
    ("blue", "#355c8c"),
    ("yellow", "#d4a634"),
    ("mustard", "#c29228"),
    ("orange", "#c96832"),
    ("purple", "#5b4475"),
)


def _infer_hex_from_text(text: str) -> str:
    low = text.lower()
    for token, hx in _COLOR_NAME_HEX:
        if token in low:
            return hx
    return "#7d8085"


def _item_from_dict(raw: dict[str, Any], source: ItemSourceLiteral = "wardrobe") -> GroundedItem:
    category = str(raw.get("category") or "top").lower()
    name = str(raw.get("name") or raw.get("display_name") or raw.get("label") or category.title())
    subtype = raw.get("subtype") or raw.get("garment_type")
    color = str(raw.get("color") or raw.get("color_hex") or "")
    if not colortheory.valid_hex(color):
        color = _infer_hex_from_text(name)

    raw_formality = raw.get("formality")
    if isinstance(raw_formality, (int, float)) and 1 <= int(raw_formality) <= 5:
        formality = int(raw_formality)
    else:
        formality = _infer_formality_from_text(name, category, subtype)

    levels_raw = raw.get("formality_levels")
    levels = (
        [int(v) for v in levels_raw if isinstance(v, (int, float)) and 1 <= int(v) <= 5]
        if isinstance(levels_raw, list) and levels_raw
        else None
    )

    raw_occ = raw.get("occasions") or raw.get("tags")
    occasions = [str(o) for o in raw_occ] if isinstance(raw_occ, list) else None

    return GroundedItem(
        id=str(raw.get("id") or raw.get("item_id") or ""),
        name=name,
        category=category,
        color=color,
        subtype=str(subtype) if subtype else None,
        season=str(raw.get("season") or "all").lower(),
        formality=formality,
        formality_levels=levels,
        fabric=str(raw["fabric"]).lower() if raw.get("fabric") else None,
        pattern=str(raw["pattern"]).lower() if raw.get("pattern") else None,
        occasions=occasions,
        image_url=raw.get("image_url"),
        embedding=raw.get("embedding") if isinstance(raw.get("embedding"), list) else None,
        created_at=str(raw["created_at"]) if raw.get("created_at") else None,
        source=source,
    )


def load_demo_catalog() -> list[GroundedItem]:
    """Load strictly active (`is_active=True`) curated catalog items from CatalogStore."""
    from .catalog_store import catalog_store

    active_records = catalog_store.list_active_items()
    if active_records:
        return [
            GroundedItem(
                id=rec.id,
                name=rec.name_en,
                category=rec.category,
                color=rec.color_hex,
                subtype=rec.subtype,
                season=rec.seasons[0] if rec.seasons else "all",
                formality=rec.formality,
                fabric=rec.fabric,
                pattern=rec.pattern,
                image_url=rec.thumb_path or rec.image_path or None,
                source="catalog",
            )
            for rec in active_records
        ]

    return [
        GroundedItem(
            id=f"{DEMO_ITEM_PREFIX}fallback-shirt",
            name="Crisp White Oxford Shirt",
            category="top",
            color="#f4f4f2",
            formality=4,
            source="catalog",
        ),
        GroundedItem(
            id=f"{DEMO_ITEM_PREFIX}fallback-trousers",
            name="Charcoal Tailored Trousers",
            category="bottom",
            color="#36383c",
            formality=4,
            source="catalog",
        ),
        GroundedItem(
            id=f"{DEMO_ITEM_PREFIX}fallback-blazer",
            name="Structured Navy Blazer",
            category="outerwear",
            color="#1f2a44",
            formality=4,
            source="catalog",
        ),
        GroundedItem(
            id=f"{DEMO_ITEM_PREFIX}fallback-loafers",
            name="Black Leather Loafers",
            category="shoes",
            color="#1c1c1e",
            formality=4,
            source="catalog",
        ),
    ]


def load_user_wardrobe_and_profile(
    user_id: str,
    bearer_token: str | None = None,
) -> tuple[list[GroundedItem], BodyProfileInput | None]:
    """Load the authenticated user's wardrobe and body profile server-side.

    Order:
    1. In-memory server registry (used by automated tests and local dev fixtures).
    2. Supabase PostgREST using the caller's bearer JWT (RLS-enforced) or server
       service-role key strictly filtered by `user_id=eq.<verified_user_id>`.
    3. Empty list / None (caller falls back to read-only Demo Catalog tagged `source="catalog"`).
    """
    reg_items = user_wardrobe_registry.get_user_wardrobe(user_id)
    reg_profile = user_wardrobe_registry.get_user_profile(user_id)
    if reg_items is not None or reg_profile is not None:
        return (reg_items if reg_items is not None else []), reg_profile

    supa_url = os.getenv("SUPABASE_URL", "").rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    anon_key = os.getenv("SUPABASE_ANON_KEY", "").strip()
    if not supa_url or not (service_key or (anon_key and bearer_token)):
        return [], None

    if service_key:
        headers = {"Authorization": f"Bearer {service_key}", "apikey": service_key}
    else:
        headers = {"Authorization": f"Bearer {bearer_token}", "apikey": anon_key}

    items: list[GroundedItem] = []
    profile: BodyProfileInput | None = None
    try:
        r_items = requests.get(
            f"{supa_url}/rest/v1/clothing_items",
            params={"user_id": f"eq.{user_id}", "select": "*", "limit": "100"},
            headers=headers,
            timeout=5,
        )
        if r_items.status_code == 200 and isinstance(r_items.json(), list):
            items = [_item_from_dict(row, source="wardrobe") for row in r_items.json() if row.get("id")]
    except Exception:
        pass

    try:
        r_prof = requests.get(
            f"{supa_url}/rest/v1/body_profiles",
            params={"user_id": f"eq.{user_id}", "select": "*", "limit": "1"},
            headers=headers,
            timeout=5,
        )
        if r_prof.status_code == 200:
            rows = r_prof.json()
            if isinstance(rows, list) and rows:
                profile = BodyProfileInput.model_validate(rows[0])
    except Exception:
        pass

    return items, profile


# ---------------- Deterministic Suitability Engine ----------------


@dataclass
class DeterministicEvaluation:
    verdict: SuitabilityVerdict
    suitability_score: int | None
    criteria: list[SuitabilityCriterion]
    recommended_items: list[ChatRecommendedItem]
    swaps: list[OutfitSwapSuggestion]
    color_harmony_score: int | None
    formality_alignment: int | None
    weather_alignment: int | None
    active_items: list[GroundedItem]
    candidate_pool: list[GroundedItem]
    used_catalog_fallback: bool
    weakest_item_id: str | None = None


def _effective_formality(item: GroundedItem, target: int) -> int:
    if item.formality_levels:
        return min(item.formality_levels, key=lambda lvl: abs(lvl - target))
    return max(1, min(5, int(item.formality)))


def _evaluate_weather(items: list[GroundedItem], weather: str, lang: str) -> tuple[int, str, str]:
    if weather == "all" or not items:
        note = (
            "Tiada kekangan cuaca khusus dinyatakan."
            if lang == "ms"
            else "No specific weather constraints detected."
        )
        return 85, "pass", note

    text_blob = " ".join(
        f"{i.name} {i.subtype or ''} {i.fabric or ''} {i.season} {i.category}" for i in items
    ).lower()
    has_outerwear = any(i.category == "outerwear" for i in items)
    has_heavy = any(k in text_blob for k in ("wool", "puffer", "winter", "coat", "fleece", "heavy", "thick"))
    has_open_shoes = any(k in text_blob for k in ("sandal", "flip-flop", "slipper", "suede"))
    has_light_bottom = any(
        i.category == "bottom" and (i.color.lower() in ("#ffffff", "#f4f4f2", "#ece6d8") or "white" in i.name.lower())
        for i in items
    )

    if weather == "hot":
        if has_heavy:
            return (
                42,
                "fail",
                "Fabrik berat atau lapisan musim sejuk terlalu panas untuk cuaca panas."
                if lang == "ms"
                else "Heavy or winter layers will feel too warm for hot, humid weather.",
            )
        if has_outerwear:
            return (
                68,
                "caution",
                "Lapisan luar sesuai di bilik berhawa dingin tetapi mungkin agak panas di luar."
                if lang == "ms"
                else "Outerwear works indoors with AC but may feel warm outdoors in hot weather.",
            )
        return (
            92,
            "pass",
            "Pilihan pakaian ringan dan selesa untuk cuaca panas."
            if lang == "ms"
            else "Breathable pieces suited for hot weather.",
        )

    if weather == "rainy":
        if has_open_shoes or has_light_bottom:
            return (
                55,
                "caution",
                "Elakkan seluar warna cerah atau kasut terbuka semasa hujan."
                if lang == "ms"
                else "Light-coloured bottoms or open/suede footwear are vulnerable in the rain.",
            )
        if not has_outerwear:
            return (
                72,
                "caution",
                "Pertimbangkan jaket ringan atau payung untuk cuaca hujan."
                if lang == "ms"
                else "Consider adding a light water-resistant layer or umbrella for rainy weather.",
            )
        return (
            90,
            "pass",
            "Berlapis dengan baik dan praktikal untuk cuaca hujan."
            if lang == "ms"
            else "Well-layered and practical for rainy weather.",
        )

    # weather == "cool"
    if has_outerwear or has_heavy:
        return (
            92,
            "pass",
            "Lapisan luar memberi keselesaan yang baik untuk suasana sejuk."
            if lang == "ms"
            else "Layering provides comfortable warmth for cool or air-conditioned settings.",
        )
    if any(k in text_blob for k in ("shorts", "sleeveless", "tank", "singlet")):
        return (
            52,
            "caution",
            "Pakaian tanpa lengan atau seluar pendek mungkin terlalu sejuk; tambah jaket ringan."
            if lang == "ms"
            else "Shorts or sleeveless pieces may feel chilly; add a light cardigan or jacket.",
        )
    return (
        78,
        "pass",
        "Sesuai untuk suasana sejuk sederhana; lapisan ringan adalah pilihan tambahan."
        if lang == "ms"
        else "Comfortable for mildly cool weather; a light jacket is optional.",
    )


# Garments that suit an occasion beyond formality: (occasion words, preferred words, avoided words).
_OCCASION_FIT: tuple[tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]], ...] = (
    (
        ("kenduri", "kahwin", "perkahwinan", "nikah", "bersanding", "resepsi", "raya", "rumah terbuka", "open house"),
        ("baju kurung", "baju_kurung", "kurung", "baju melayu", "kebaya", "batik", "songket", "jubah"),
        ("graphic", "cargo", "sweatpants", "denim", "jeans", "crop", "mini", "off-shoulder", "halter"),
    ),
    (
        ("interview", "temuduga", "office", "pejabat", "corporate", "mesyuarat", "presentation", "pembentangan"),
        ("blazer", "button", "shirt", "blouse", "trousers", "slack", "polo", "knit", "cardigan"),
        ("graphic", "cargo", "sweatpants", "crop", "mini", "halter", "off-shoulder", "sari", "lehenga"),
    ),
    (
        ("pantai", "beach"),
        ("linen", "shirt", "shorts", "sundress", "camp", "t-shirt", "tshirt", "skirt"),
        ("outerwear", "jacket", "coat", "sweatpants", "knit", "sweater", "wool", "gown", "heel"),
    ),
)
_PLACEHOLDER_NAME = re.compile(r"^(top|bottom|dress|outerwear|shoes|accessory|item)\s+[0-9a-f]{6}$", re.I)

# Pieces worn by women; left out when the message is clearly about a man's outfit.
_WOMENS_WORDS = (
    "kebaya", "kurung", "dress", "gown", "skirt", "heel", "mule", "pump", "blouse", "halter", "corset",
    "nyonya", "tudung", "lehenga", "sari", "choli", "cheongsam", "maxi", "midi", "camisole",
)


def _item_text(c: "GroundedItem") -> str:
    return f"{c.name} {c.subtype or ''}".lower()


def _is_womens(c: "GroundedItem") -> bool:
    return c.category == "dress" or any(w in _item_text(c) for w in _WOMENS_WORDS)


def _matches_named_garment(c: "GroundedItem", parsed: ParsedChatIntent) -> bool:
    return any(term in _item_text(c) for term in parsed.garment_terms)


def _suitable_candidate(c: "GroundedItem", parsed: ParsedChatIntent) -> bool:
    """Code-named rows look broken, a piece two levels off the occasion's formality is wrong, and men's hints are honoured."""
    if _PLACEHOLDER_NAME.match(c.name.strip()):
        return False
    if parsed.wants_mens and _is_womens(c):
        return False
    return abs(_effective_formality(c, parsed.target_formality) - parsed.target_formality) < 2


# Names that describe a complete outfit on their own, so no separate bottom is added.
_FULL_OUTFIT_WORDS = ("baju kurung", "baju_kurung", "jubah", "sari", "lehenga", "salwar", "kameez", " set", "sarong", "skirt", "trousers", "dress", "gown", "choli")


def _is_full_outfit(c: GroundedItem) -> bool:
    text = f" {c.name} {c.subtype or ''}".lower()
    return c.category == "dress" or any(w in text for w in _FULL_OUTFIT_WORDS)


def _occasion_fit_bonus(c: GroundedItem, occasion_label: str) -> float:
    occasion = (occasion_label or "").lower()
    text = f"{c.name} {c.subtype or ''} {c.category}".lower()
    for occasion_words, preferred, avoided in _OCCASION_FIT:
        if any(w in occasion for w in occasion_words):
            if any(w in text for w in avoided):
                return -20.0
            if any(w in text for w in preferred):
                # A matching complete set (kebaya with sarong) beats a lone top.
                return 24.0 if _is_full_outfit(c) else 18.0
            return 0.0
    return 0.0


def _rank_candidates(
    active_items: list[GroundedItem],
    candidates: list[GroundedItem],
    parsed: ParsedChatIntent,
    undertone: str | None,
    weakest_id: str | None,
    trend_tie_scores: dict[str, int] | None = None,
) -> tuple[list[ChatRecommendedItem], list[OutfitSwapSuggestion]]:
    tie_scores = trend_tie_scores or {}
    active_ids = {i.id for i in active_items}
    active_cats = {i.category for i in active_items}
    style_fn = compat.pair_score if compat.available() else None

    pool = [c for c in candidates if c.id and c.id not in active_ids and _suitable_candidate(c, parsed)]
    if not pool:
        return [], []

    def candidate_score(c: GroundedItem, anchor_items: list[GroundedItem]) -> tuple[float, int, str, str]:
        eff_f = _effective_formality(c, parsed.target_formality)
        f_gap = abs(eff_f - parsed.target_formality)
        f_score = max(15.0, 100.0 - f_gap * 24.0)

        if anchor_items:
            colors = [a.color for a in anchor_items] + [c.color]
            cats = [a.category for a in anchor_items] + [c.category]
            pal = colortheory.score_palette(colors, cats, undertone, lang=parsed.language)
            c_score = int(pal["score"])
            scheme = str(pal["scheme"])
            color_reason = str(pal["reason"])
        else:
            pal = colortheory.score_palette([c.color], [c.category], undertone, lang=parsed.language)
            c_score = int(pal["score"])
            scheme = str(pal["scheme"])
            color_reason = str(pal["reason"])

        style_bonus = 0.0
        if style_fn and c.embedding:
            sims = [float(style_fn(a.embedding, c.embedding)) for a in anchor_items if a.embedding]
            if sims:
                style_bonus = (sum(sims) / len(sims)) * 12.0

        weather_bonus = 0.0
        if parsed.weather == "rainy" and c.category == "outerwear":
            weather_bonus = 8.0
        elif parsed.weather == "hot" and c.season == "winter":
            weather_bonus = -18.0
        elif parsed.weather == "cool" and c.category == "outerwear":
            weather_bonus = 8.0

        cat_bonus = 10.0 if parsed.requested_categories and c.category in parsed.requested_categories else 0.0
        fit_bonus = _occasion_fit_bonus(c, parsed.occasion_label)
        named_bonus = 30.0 if _matches_named_garment(c, parsed) else 0.0
        total = max(
            0.0,
            min(100.0, 0.45 * c_score + 0.45 * f_score + style_bonus + weather_bonus + cat_bonus + fit_bonus + named_bonus),
        )
        return total, c_score, scheme, color_reason

    def sort_key(pair: tuple[tuple[float, int, str, str], GroundedItem]) -> tuple[float, int]:
        # Primary: deterministic compatibility score. Tie-breaker ONLY: Malaysian trend score.
        return (-round(pair[0][0], 2), -tie_scores.get(pair[1].id, 0))

    # 1. Build swap suggestions for weak or formality-mismatched active items
    swaps: list[OutfitSwapSuggestion] = []
    if active_items:
        swap_targets: list[GroundedItem] = []
        # Prioritize severe formality mismatches first, then weakest color piece
        mismatched = sorted(
            [a for a in active_items if abs(_effective_formality(a, parsed.target_formality) - parsed.target_formality) >= 1],
            key=lambda a: -abs(_effective_formality(a, parsed.target_formality) - parsed.target_formality),
        )
        swap_targets.extend(mismatched)
        if weakest_id:
            w_item = next((a for a in active_items if a.id == weakest_id), None)
            if w_item and w_item not in swap_targets:
                swap_targets.append(w_item)
        if parsed.intent == "swap" and not swap_targets:
            if parsed.requested_categories:
                swap_targets.extend(a for a in active_items if a.category in parsed.requested_categories)
            else:
                swap_targets.extend(active_items[:2])

        seen_swap_cats: set[str] = set()
        for target_item in swap_targets:
            if target_item.category in seen_swap_cats:
                continue
            same_cat_pool = [c for c in pool if c.category == target_item.category]
            if not same_cat_pool:
                continue
            others = [a for a in active_items if a.id != target_item.id]
            ranked = sorted(
                ((candidate_score(c, others), c) for c in same_cat_pool),
                key=sort_key,
            )
            best_metrics, best_item = ranked[0]
            best_f = _effective_formality(best_item, parsed.target_formality)
            cur_f = _effective_formality(target_item, parsed.target_formality)
            if abs(best_f - parsed.target_formality) < abs(cur_f - parsed.target_formality):
                reason = (
                    f"Lebih sesuai dengan tahap formal {parsed.occasion_label} ({best_f}/5 vs {cur_f}/5)."
                    if parsed.language == "ms"
                    else f"Matches {parsed.occasion_label} formality better ({best_f}/5 vs {cur_f}/5)."
                )
            else:
                reason = (
                    f"Meningkatkan keharmonian warna ({best_metrics[2]}, {best_metrics[1]}/100)."
                    if parsed.language == "ms"
                    else f"Improves colour harmony ({best_metrics[2]}, {best_metrics[1]}/100)."
                )
            swaps.append(
                OutfitSwapSuggestion(
                    replace_category=target_item.category,
                    suggested_item_id=best_item.id,
                    suggested_item_name=best_item.name,
                    reason=reason,
                    source=best_item.source,
                    verified_in_wardrobe=best_item.source == "wardrobe",
                )
            )
            seen_swap_cats.add(target_item.category)
            if len(swaps) >= 3:
                break

    # 2. Build recommended items (either complete outfit or complementary missing categories)
    rec_items: list[ChatRecommendedItem] = []
    if not active_items:
        # Build a balanced outfit across core categories
        occasion = (parsed.occasion_label or "").lower()
        festive_words = _OCCASION_FIT[0][0]
        occasion_is_festive = any(w in occasion for w in festive_words)
        if parsed.requested_categories:
            desired_order = list(parsed.requested_categories)
        elif occasion_is_festive:
            # Try complete outfits first (baju kurung, kebaya sets) when the occasion calls for them.
            desired_order = ["dress", "top", "bottom", "outerwear", "shoes", "accessory"]
        else:
            desired_order = ["top", "bottom", "outerwear", "shoes", "dress", "accessory"]
        named_cats = [c.category for c in pool if _matches_named_garment(c, parsed)]
        desired_order = list(dict.fromkeys(named_cats + desired_order))
        chosen_so_far: list[GroundedItem] = []
        for cat in desired_order:
            cat_pool = [c for c in pool if c.category == cat]
            if not cat_pool:
                continue
            if cat == "dress" and any(x.category in ("top", "bottom") for x in chosen_so_far):
                continue
            if cat in ("bottom", "dress") and any(x.category == "top" and _is_full_outfit(x) for x in chosen_so_far):
                continue
            if cat in ("top", "bottom") and any(x.category == "dress" for x in chosen_so_far):
                continue
            ranked = sorted(
                ((candidate_score(c, chosen_so_far), c) for c in cat_pool),
                key=sort_key,
            )
            (total, c_score, scheme, color_reason), pick = ranked[0]
            # Even the best piece in this category does not suit the occasion (a coat for the beach).
            if _occasion_fit_bonus(pick, parsed.occasion_label) < 0:
                continue
            chosen_so_far.append(pick)
            rec_items.append(
                ChatRecommendedItem(
                    item_id=pick.id,
                    name=pick.name,
                    category=pick.category,
                    color=pick.color,
                    image_url=pick.image_url,
                    score=round(total / 100.0, 2),
                    color_score=c_score,
                    scheme=scheme,
                    reason=f"{'Formaliti' if parsed.language == 'ms' else 'Formality'} {pick.formality}/5 · {color_reason}",
                    verified_in_wardrobe=pick.source == "wardrobe",
                    source=pick.source,
                )
            )
            if len(rec_items) >= 4:
                break
    else:
        # Recommend complementary categories + include swap candidates so UI cards are actionable
        complementary = [c for c in pool if c.category not in active_cats or c.category in parsed.requested_categories]
        if not complementary:
            complementary = pool
        ranked_all = sorted(
            ((candidate_score(c, active_items), c) for c in complementary),
            key=sort_key,
        )
        seen_ids: set[str] = set()
        # Put swap targets first so recommended_items always has rich card metadata for swaps
        by_id_pool = {c.id: c for c in pool}
        for sw in swaps:
            item = by_id_pool.get(sw.suggested_item_id)
            if item and item.id not in seen_ids:
                (total, c_score, scheme, _), _ = candidate_score(item, active_items), item
                rec_items.append(
                    ChatRecommendedItem(
                        item_id=item.id,
                        name=item.name,
                        category=item.category,
                        color=item.color,
                        image_url=item.image_url,
                        score=round(total / 100.0, 2),
                        color_score=c_score,
                        scheme=scheme,
                        reason=sw.reason,
                        verified_in_wardrobe=item.source == "wardrobe",
                        source=item.source,
                    )
                )
                seen_ids.add(item.id)
        for (total, c_score, scheme, color_reason), pick in ranked_all:
            if pick.id in seen_ids:
                continue
            rec_items.append(
                ChatRecommendedItem(
                    item_id=pick.id,
                    name=pick.name,
                    category=pick.category,
                    color=pick.color,
                    image_url=pick.image_url,
                    score=round(total / 100.0, 2),
                    color_score=c_score,
                    scheme=scheme,
                    reason=color_reason,
                    verified_in_wardrobe=pick.source == "wardrobe",
                    source=pick.source,
                )
            )
            seen_ids.add(pick.id)
            if len(rec_items) >= 4:
                break

    return rec_items, swaps


def evaluate_outfit_deterministically(
    parsed: ParsedChatIntent,
    active_items: list[GroundedItem],
    candidate_pool: list[GroundedItem],
    undertone: str | None,
    used_catalog_fallback: bool,
    trend_tie_scores: dict[str, int] | None = None,
) -> DeterministicEvaluation:
    """Compute authoritative verdict, score (0..100), criteria, and ranked swaps."""
    lang = parsed.language
    criteria: list[SuitabilityCriterion] = []

    # Case A: Recommendation request with NO active outfit to critique
    if not active_items:
        occ_status = "caution" if parsed.occasion_assumed else "pass"
        occ_note = (
            (
                "Acara tidak dinyatakan dengan jelas; Gaya anggarkan smart-casual (3/5)."
                if lang == "ms"
                else "Occasion unclear; assumed smart-casual."
            )
            if parsed.occasion_assumed
            else (
                f"Sasaran acara: {parsed.occasion_label} (formaliti {parsed.target_formality}/5)."
                if lang == "ms"
                else f"Target occasion: {parsed.occasion_label} (formality {parsed.target_formality}/5)."
            )
        )
        criteria.append(SuitabilityCriterion(aspect="occasion", status=occ_status, note=occ_note))
        rec_items, swaps = _rank_candidates([], candidate_pool, parsed, undertone, None, trend_tie_scores)
        return DeterministicEvaluation(
            verdict="recommendation_only",
            suitability_score=None,
            criteria=criteria,
            recommended_items=rec_items,
            swaps=swaps,
            color_harmony_score=None,
            formality_alignment=None,
            weather_alignment=None,
            active_items=[],
            candidate_pool=candidate_pool,
            used_catalog_fallback=used_catalog_fallback,
        )

    # Case B: Active outfit present — run deterministic colour, formality & weather checks
    # 1. Color harmony via colortheory.py
    color_dicts = [{"id": i.id, "color": i.color, "category": i.category} for i in active_items]
    if len(color_dicts) >= 2:
        color_res = colortheory.check_outfit(color_dicts, undertone=undertone)
    else:
        color_res = {
            **colortheory.score_palette(
                [color_dicts[0]["color"]], [color_dicts[0]["category"]], undertone=undertone
            ),
            "weakest": None,
        }
    color_score = int(color_res.get("score", 70))
    scheme = str(color_res.get("scheme", "neutral"))
    weakest_id = (color_res.get("weakest") or {}).get("item_id")

    if color_score >= 75:
        c_status: Any = "pass"
    elif color_score >= 55:
        c_status = "caution"
    else:
        c_status = "fail"
    color_note = (
        f"Skema warna {scheme} ({color_score}/100). {color_res.get('reason', '')}".strip()
        if lang == "ms"
        else f"{scheme.capitalize()} palette ({color_score}/100). {color_res.get('reason', '')}".strip()
    )

    # 2. Formality alignment
    eff_formalities = [_effective_formality(i, parsed.target_formality) for i in active_items]
    avg_f = sum(eff_formalities) / len(eff_formalities)
    min_f = min(eff_formalities)
    avg_gap = abs(avg_f - parsed.target_formality)
    # Severe under-dressing (e.g., hoodie/loungewear=1 at formal wedding=5)
    underdress_gap = max(0, parsed.target_formality - min_f)
    max_gap = max(avg_gap, float(underdress_gap))

    if max_gap >= 3.0:
        formality_score = 10
        f_status: Any = "fail"
        f_note = (
            f"Jurang formaliti terlalu besar untuk {parsed.occasion_label} "
            f"(pakaian purata {avg_f:.1f}/5 berbanding sasaran {parsed.target_formality}/5)."
            if lang == "ms"
            else f"Major formality mismatch for {parsed.occasion_label} "
            f"(outfit averages {avg_f:.1f}/5 vs target {parsed.target_formality}/5)."
        )
    elif max_gap >= 2.0:
        formality_score = 40
        f_status = "fail"
        f_note = (
            f"Tahap formaliti belum menepati {parsed.occasion_label} "
            f"(pakaian {avg_f:.1f}/5 vs sasaran {parsed.target_formality}/5)."
            if lang == "ms"
            else f"Formality is off for {parsed.occasion_label} "
            f"(outfit {avg_f:.1f}/5 vs target {parsed.target_formality}/5)."
        )
    elif max_gap >= 1.2:
        formality_score = 65
        f_status = "caution"
        f_note = (
            f"Hampir menepati {parsed.occasion_label}, tetapi satu tukaran boleh mengemaskannya."
            if lang == "ms"
            else f"Close to {parsed.occasion_label} dress code, though one swap would sharpen it."
        )
    else:
        formality_score = 94 if max_gap <= 0.5 else 84
        f_status = "pass"
        f_note = (
            f"Tahap formaliti ({avg_f:.1f}/5) menepati acara {parsed.occasion_label}."
            if lang == "ms"
            else f"Formality ({avg_f:.1f}/5) aligns well with {parsed.occasion_label}."
        )

    # 3. Weather alignment
    weather_score, w_status, w_note = _evaluate_weather(active_items, parsed.weather, lang)

    # 4. Occasion summary criterion
    if parsed.occasion_assumed:
        occ_status: Any = "caution"
        occ_note = (
            "Acara tidak dinyatakan; dinilai berdasarkan andaian smart-casual (3/5)."
            if lang == "ms"
            else "Occasion unclear; assumed smart-casual."
        )
    else:
        occ_status = f_status
        occ_note = (
            f"Dinilai untuk {parsed.occasion_label} (sasaran formaliti {parsed.target_formality}/5)."
            if lang == "ms"
            else f"Evaluated for {parsed.occasion_label} (target formality {parsed.target_formality}/5)."
        )

    criteria = [
        SuitabilityCriterion(aspect="occasion", status=occ_status, note=occ_note),
        SuitabilityCriterion(aspect="color_harmony", status=c_status, note=color_note),
        SuitabilityCriterion(aspect="formality", status=f_status, note=f_note),
        SuitabilityCriterion(aspect="weather", status=w_status, note=w_note),
    ]

    # 5. Composite score & authoritative verdict rules
    raw_score = int(round(0.40 * color_score + 0.35 * formality_score + 0.25 * weather_score))
    raw_score = max(0, min(100, raw_score))

    if max_gap >= 3.0:
        verdict: SuitabilityVerdict = "not_suitable"
        final_score = min(raw_score, 45)
    elif raw_score >= 75:
        verdict = "suitable"
        final_score = raw_score
    elif raw_score >= 50:
        verdict = "needs_adjustment"
        final_score = raw_score
    else:
        verdict = "not_suitable"
        final_score = raw_score

    # Rule: any formality fail caps verdict at needs_adjustment (never suitable)
    if f_status == "fail" and verdict == "suitable":
        verdict = "needs_adjustment"
        final_score = min(final_score, 74)

    rec_items, swaps = _rank_candidates(active_items, candidate_pool, parsed, undertone, weakest_id, trend_tie_scores)

    return DeterministicEvaluation(
        verdict=verdict,
        suitability_score=final_score,
        criteria=criteria,
        recommended_items=rec_items,
        swaps=swaps,
        color_harmony_score=color_score,
        formality_alignment=formality_score,
        weather_alignment=weather_score,
        active_items=active_items,
        candidate_pool=candidate_pool,
        used_catalog_fallback=used_catalog_fallback,
        weakest_item_id=weakest_id,
    )


# ---------------- Gemini Call (Isolated for Clean Mocking & Timeout) ----------------


def _call_gemini_chat_raw(
    prompt: str,
    model_name: str,
    image_bytes: bytes | None = None,
    mime_type: str | None = None,
    timeout_s: float = GEMINI_CHAT_TIMEOUT_S,
) -> str:
    """Invoke Google Gemini server-side with JSON output (isolated for mocking in tests)."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not configured on the server.")
    from google import genai
    from google.genai import types

    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=max(10000, int(timeout_s * 1000))),
    )
    contents: list[Any] = []
    if image_bytes and mime_type:
        contents.append(types.Part.from_bytes(data=image_bytes, mime_type=mime_type))
    contents.append(prompt)

    response = client.models.generate_content(
        model=model_name,
        contents=contents,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            temperature=0.35,
        ),
    )
    return response.text or ""


def _invoke_gemini_with_timeout(
    prompt: str,
    model_name: str,
    image_bytes: bytes | None,
    mime_type: str | None,
    timeout_s: float,
) -> str:
    """Run `_call_gemini_chat_raw` bounded by a hard wall-clock timeout."""
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    future = pool.submit(
        _call_gemini_chat_raw,
        prompt,
        model_name,
        image_bytes,
        mime_type,
        timeout_s,
    )
    try:
        return future.result(timeout=timeout_s)
    except concurrent.futures.TimeoutError as exc:
        future.cancel()
        raise TimeoutError(f"Gemini request exceeded {timeout_s:.1f}s timeout.") from exc
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


# ---------------- Main Orchestrator ----------------


def generate_outfit_chat_reply(
    req: OutfitChatRequest,
    user_id: str,
    bearer_token: str | None = None,
    session_analysis: dict[str, Any] | None = None,
    session_image_bytes: bytes | None = None,
    session_image_mime: str | None = None,
    rate_limiter: GeminiRateLimiter = gemini_rate_limiter,
) -> OutfitChatResponse:
    """End-to-end Gaya chat handler combining deterministic AI + optional Gemini."""
    # 1. Server-side wardrobe & body profile grounding
    user_wardrobe, body_profile = load_user_wardrobe_and_profile(user_id, bearer_token=bearer_token)
    catalog_items = load_demo_catalog()
    catalog_by_id = {c.id: c for c in catalog_items}
    wardrobe_by_id = {w.id: w for w in user_wardrobe}

    used_catalog_fallback = len(user_wardrobe) == 0
    candidate_pool = list(catalog_items) if used_catalog_fallback else list(user_wardrobe)

    # 2. Resolve active outfit strictly from server-known items (wardrobe, catalog, or verified session)
    active_items: list[GroundedItem] = []
    seen_active: set[str] = set()
    for oid in req.active_outfit_ids:
        if oid in seen_active:
            continue
        item = wardrobe_by_id.get(oid) or catalog_by_id.get(oid)
        if item:
            active_items.append(item)
            seen_active.add(oid)

    if not active_items and session_analysis:
        for det in session_analysis.get("detected_items", []):
            det_id = str(det.get("id") or f"detected-{len(active_items)}")
            if det_id in seen_active:
                continue
            active_items.append(_item_from_dict(det, source="wardrobe"))
            seen_active.add(det_id)

    # 3. Parse bilingual intent, occasion, formality, weather & explicit/auto language
    parsed = parse_chat_intent(
        message=req.message,
        history=req.history,
        explicit_occasion=req.occasion,
        explicit_weather=req.weather,
        has_active_outfit=len(active_items) > 0,
        requested_language=req.language,
    )

    undertone = body_profile.skin_undertone if body_profile else None

    # 3b. Load cached Malaysian Trend Radar signals (informational + equal-score tie-breaker ONLY)
    trend_notes, trend_tie_scores = match_trends_for_items(
        active_items if active_items else candidate_pool[:20],
        lang=parsed.language,
        store=trend_store,
    )
    if trend_notes and user_wardrobe:
        enriched_notes = []
        for tn in trend_notes:
            vis = resolve_trend_visuals(
                tn.keyword,
                user_id=user_id,
                wardrobe_items=user_wardrobe,
                use_cache=False,
            )
            owned_picks = [it for it in vis.items if it.source == "wardrobe"]
            enriched_notes.append(tn.model_copy(update={"wardrobe_items": owned_picks}))
        trend_notes = enriched_notes
    if active_items and candidate_pool:
        _, cand_tie = match_trends_for_items(candidate_pool[:25], lang=parsed.language, store=trend_store)
        for k, v in cand_tie.items():
            trend_tie_scores[k] = max(trend_tie_scores.get(k, 0), v)

    # 4. Run authoritative deterministic evaluation (trends NEVER alter verdict or score)
    eval_res = evaluate_outfit_deterministically(
        parsed=parsed,
        active_items=active_items,
        candidate_pool=candidate_pool,
        undertone=undertone,
        used_catalog_fallback=used_catalog_fallback,
        trend_tie_scores=trend_tie_scores,
    )

    verdict_label = VERDICT_LABELS[eval_res.verdict][parsed.language]
    disclaimer = GAYA_DISCLAIMER_MS if parsed.language == "ms" else GAYA_DISCLAIMER_EN
    fallback_reply, fallback_follow_ups = build_deterministic_reply(
        parsed=parsed,
        verdict=eval_res.verdict,
        suitability_score=eval_res.suitability_score,
        criteria=eval_res.criteria,
        recommended_items=eval_res.recommended_items,
        swaps=eval_res.swaps,
        active_names=[i.name for i in eval_res.active_items],
        used_catalog_fallback=eval_res.used_catalog_fallback,
        trend_note_text=trend_notes[0].note if trend_notes else None,
    )

    def _fallback_response(reason: FallbackReason) -> OutfitChatResponse:
        return OutfitChatResponse(
            reply=fallback_reply,
            language=parsed.language,
            intent=parsed.intent,
            trend_notes=trend_notes,
            verdict=eval_res.verdict,
            verdict_label=verdict_label,
            suitability_score=eval_res.suitability_score,
            criteria=eval_res.criteria,
            recommended_items=eval_res.recommended_items,
            swaps=eval_res.swaps,
            follow_up_prompts=fallback_follow_ups,
            verdict_disagreement=False,
            provider="rule_based_fallback",
            fallback_reason=reason,
            model_name="fitsync-gaya-deterministic",
            disclaimer=disclaimer,
        )

    # 5. API key & rate-limit gates
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        return _fallback_response("no_api_key")

    if not rate_limiter.allow(user_id):
        return _fallback_response("rate_limited")

    # 6. Build prompt-injection-hardened prompt & invoke Gemini with 15s timeout
    det_summary = {
        "language": parsed.language,
        "intent": parsed.intent,
        "occasion": parsed.occasion_label,
        "target_formality": parsed.target_formality,
        "weather": parsed.weather,
        "verdict": eval_res.verdict,
        "suitability_score": eval_res.suitability_score,
        "criteria": [c.model_dump() for c in eval_res.criteria],
        "active_outfit": [
            {"id": i.id, "name": i.name, "category": i.category, "color": i.color, "formality": i.formality}
            for i in eval_res.active_items
        ],
        "shortlist_recommended_ids": [r.item_id for r in eval_res.recommended_items],
        "shortlist_swaps": [s.model_dump() for s in eval_res.swaps],
        "using_catalog_fallback": eval_res.used_catalog_fallback,
        "not_in_catalog": [
            term
            for term in parsed.garment_terms
            if not any(term in _item_text(i) for i in eval_res.candidate_pool + eval_res.active_items)
        ],
    }
    wardrobe_shortlist_dicts = [
        {
            "id": item.id,
            "name": item.name,
            "category": item.category,
            "color": item.color,
            "formality": item.formality,
            "season": item.season,
            "source": item.source,
        }
        for item in [c for c in eval_res.candidate_pool if _suitable_candidate(c, parsed)][:25]
    ]
    prompt = build_delimited_chat_prompt(
        user_message=req.message,
        history=req.history,
        deterministic_summary=det_summary,
        wardrobe_shortlist=wardrobe_shortlist_dicts,
        reply_language=parsed.language,
        trend_notes=[t.model_dump() for t in trend_notes],
    )

    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL_DEFAULT)
    attach_image = bool(session_image_bytes and session_image_mime)
    gemini_kwargs = dict(
        prompt=prompt,
        model_name=model_name,
        image_bytes=session_image_bytes if attach_image else None,
        mime_type=session_image_mime if attach_image else None,
        timeout_s=GEMINI_CHAT_TIMEOUT_S,
    )
    try:
        try:
            raw_text = _invoke_gemini_with_timeout(**gemini_kwargs)
        except TimeoutError:
            raise
        except Exception as exc:
            # Gemini returns the odd 503/429; one retry clears most of them.
            logger.warning("gaya_gemini_retry", extra={"error_type": type(exc).__name__})
            raw_text = _invoke_gemini_with_timeout(**gemini_kwargs)
        parsed_json = json.loads(_strip_code_fences(raw_text))
        validated = GeminiChatRawOutput.model_validate(parsed_json)
    except TimeoutError:
        return _fallback_response("timeout")
    except Exception as exc:
        logger.warning("gaya_gemini_failed", extra={"error_type": type(exc).__name__, "detail": str(exc)[:200]})
        return _fallback_response("error")

    # 7. Output safety guard: block any body/weight/measurement commentary
    reply_text = validated.reply.strip()
    if contains_body_comment(reply_text):
        logger.warning(
            json.dumps(
                {
                    "event": "gaya_body_comment_filtered",
                    "user_id_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:12],
                    "intent": parsed.intent,
                }
            )
        )
        reply_text = fallback_reply

    # 8. Strict anti-hallucination intersection against server-verified candidate pool
    pool_by_id = {c.id: c for c in eval_res.candidate_pool if _suitable_candidate(c, parsed)}
    det_rec_by_id = {r.item_id: r for r in eval_res.recommended_items}

    verified_recs: list[ChatRecommendedItem] = []
    seen_rec_ids: set[str] = set()
    for cid in validated.chosen_item_ids:
        if cid in seen_rec_ids or cid not in pool_by_id:
            continue
        if cid in det_rec_by_id:
            verified_recs.append(det_rec_by_id[cid])
        else:
            item = pool_by_id[cid]
            verified_recs.append(
                ChatRecommendedItem(
                    item_id=item.id,
                    name=item.name,
                    category=item.category,
                    color=item.color,
                    image_url=item.image_url,
                    score=0.75,
                    color_score=None,
                    scheme=None,
                    reason=(
                        f"Dipilih daripada {'Katalog' if item.source == 'catalog' else 'almari anda'}."
                        if parsed.language == "ms"
                        else f"Selected from {'Catalog' if item.source == 'catalog' else 'your wardrobe'}."
                    ),
                    verified_in_wardrobe=item.source == "wardrobe",
                    source=item.source,
                )
            )
        seen_rec_ids.add(cid)

    if not verified_recs:
        verified_recs = eval_res.recommended_items

    verified_swaps: list[OutfitSwapSuggestion] = []
    for raw_sw in validated.swaps:
        item = pool_by_id.get(raw_sw.suggested_item_id)
        if not item:
            continue
        sw_reason = raw_sw.reason if not contains_body_comment(raw_sw.reason) else "Better match for the occasion."
        verified_swaps.append(
            OutfitSwapSuggestion(
                replace_category=raw_sw.replace_category,
                suggested_item_id=item.id,
                suggested_item_name=item.name,
                reason=sw_reason,
                source=item.source,
                verified_in_wardrobe=item.source == "wardrobe",
            )
        )
    if not verified_swaps:
        verified_swaps = eval_res.swaps

    # 9. Verdict authority rule: deterministic engine ALWAYS wins; log disagreements
    disagreement = bool(
        validated.llm_verdict_opinion is not None
        and validated.llm_verdict_opinion != eval_res.verdict
    )
    if disagreement:
        logger.info(
            json.dumps(
                {
                    "event": "gaya_verdict_disagreement",
                    "user_id_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:12],
                    "verdict": eval_res.verdict,
                    "llm_opinion": validated.llm_verdict_opinion,
                    "intent": parsed.intent,
                }
            )
        )

    follow_ups = [
        p.strip()
        for p in validated.follow_up_prompts
        if p.strip() and not contains_body_comment(p)
    ][:3] or fallback_follow_ups

    return OutfitChatResponse(
        reply=reply_text,
        language=parsed.language,
        intent=parsed.intent,
        trend_notes=trend_notes,
        verdict=eval_res.verdict,
        verdict_label=verdict_label,
        suitability_score=eval_res.suitability_score,
        criteria=eval_res.criteria,
        recommended_items=verified_recs,
        swaps=verified_swaps,
        follow_up_prompts=follow_ups,
        verdict_disagreement=disagreement,
        provider="gemini_multimodal" if attach_image else "gemini_text",
        fallback_reason=None,
        model_name=model_name,
        disclaimer=disclaimer,
    )
