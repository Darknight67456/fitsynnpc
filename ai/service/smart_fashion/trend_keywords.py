"""Editable Malaysian & global fashion trend keyword registry (15 keywords, 3 display groups).

Quota budget:
- SerpApi Google Trends accepts up to 5 comma-separated keywords per request.
- Each request holds the anchor keyword (`TREND_ANCHOR` in trend_radar.py) plus 4 tracked
  keywords, so 15 keywords take 4 requests per refresh (~120/month at one refresh a day,
  under SerpApi's 250/month free tier).
- The anchor puts all requests on one scale, so scores are comparable across groups.
- Groups (1 Malaysian wear, 2 styles, 3 colours) are for display only.
- Each keyword carries attribute-based catalog match rules (`TREND_KEYWORDS`) and
  an optional editorial illustration fallback when no matching garment exists.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


_SMART_CASUAL = ["button_down", "polo", "blouse", "camp_collar", "henley", "cardigan", "knit", "chino", "trousers", "straight_leg_jeans"]
_NOT_SMART = ["cargo", "sweatpants", "pyjama", "graphic", "drawstring", "ringer"]
_NOT_MODEST = ["halter", "strapless", "off-shoulder", "off shoulder", "one-shoulder", "one shoulder", "sleeveless", "sundress", "mini", "slip", "gown"]

TREND_KEYWORDS: dict[str, dict[str, Any]] = {
    # Group 1 — Malaysian wear
    "baju kurung moden": {"group": 1, "match": {"subtype": ["baju kurung"]}},
    "baju melayu":       {"group": 1, "match": {"subtype": ["baju melayu"]}},
    "kebaya":            {"group": 1, "match": {"subtype": ["kebaya"]}, "illustration": "kebaya.jpg"},
    "batik":             {"group": 1, "match": {"pattern": ["batik"]}},
    "tudung bawal":      {"group": 1, "match": {}, "illustration": "tudung_bawal.jpg"},
    # Group 2 — styles
    "jubah":             {"group": 2, "match": {"subtype": ["jubah", "abaya", "kaftan", "maxi_dress"], "exclude_name": _NOT_MODEST}},
    "baju raya":         {"group": 2, "match": {"subtype": ["baju_kurung", "kebaya", "baju melayu"]}},
    "linen shirt":       {"group": 2, "match": {"subtype": ["shirt"], "fabric": ["linen"]}},
    # Every catalog item is tagged smart_casual by default, so garment types decide here.
    "smart casual":      {"group": 2, "match": {"subtype": _SMART_CASUAL, "exclude_name": _NOT_SMART}},
    "old money style":   {"group": 2, "match": {"subtype": _SMART_CASUAL, "color_family": ["neutral"], "exclude_name": _NOT_SMART}, "illustration": "old_money.jpg"},
    # Group 3 — colours
    "sage green outfit": {"group": 3, "match": {"color_family": ["green"]}},
    "brown outfit":      {"group": 3, "match": {"color_family": ["brown"]}},
    "navy outfit":       {"group": 3, "match": {"color_family": ["navy"]}},
    "beige outfit":      {"group": 3, "match": {"color_family": ["beige"]}},
    "black outfit":      {"group": 3, "match": {"color_family": ["black"]}},
}


@dataclass(frozen=True)
class TrackedTrendKeyword:
    keyword: str
    group_id: int  # 1 (Malaysian wear), 2 (styles), 3 (colours)
    bucket: str  # "malaysian" | "style" | "color"
    match_terms: tuple[str, ...]
    color_families: tuple[str, ...] = ()
    categories: tuple[str, ...] = ()
    match: dict[str, Any] = field(default_factory=dict)
    illustration: str | None = None


def _kw(
    keyword: str,
    bucket: str,
    match_terms: tuple[str, ...],
    color_families: tuple[str, ...] = (),
    categories: tuple[str, ...] = (),
) -> TrackedTrendKeyword:
    cfg = TREND_KEYWORDS[keyword]
    return TrackedTrendKeyword(
        keyword=keyword,
        group_id=int(cfg["group"]),
        bucket=bucket,
        match_terms=match_terms,
        color_families=color_families,
        categories=categories,
        match=dict(cfg.get("match") or {}),
        illustration=cfg.get("illustration"),
    )


TRACKED_KEYWORDS: tuple[TrackedTrendKeyword, ...] = (
    # Group 1 — Malaysian wear (5 keywords)
    _kw(
        keyword="baju kurung moden",
        bucket="malaysian",
        match_terms=("baju kurung", "kurung", "kurung moden"),
        categories=("dress", "top"),
    ),
    _kw(
        keyword="baju melayu",
        bucket="malaysian",
        match_terms=("baju melayu", "kurta", "sampin"),
        categories=("top", "dress"),
    ),
    _kw(
        keyword="kebaya",
        bucket="malaysian",
        match_terms=("kebaya", "nyonya"),
        categories=("dress", "top"),
    ),
    _kw(
        keyword="batik",
        bucket="malaysian",
        match_terms=("batik", "songket"),
        categories=("top", "dress", "bottom"),
    ),
    _kw(
        keyword="tudung bawal",
        bucket="malaysian",
        match_terms=("tudung", "bawal", "shawl", "scarf", "hijab"),
        categories=("accessory",),
    ),
    # Group 2 — Styles (5 keywords)
    _kw(
        keyword="jubah",
        bucket="style",
        match_terms=("jubah", "abaya", "kaftan", "maxi dress", "robe"),
        categories=("dress",),
    ),
    _kw(
        keyword="baju raya",
        bucket="style",
        match_terms=("baju raya", "raya", "baju kurung", "kebaya", "baju melayu", "songket"),
        categories=("dress", "top"),
    ),
    _kw(
        keyword="linen shirt",
        bucket="style",
        match_terms=("linen", "button-down", "oxford shirt", "dress shirt", "kemeja"),
        categories=("top",),
    ),
    _kw(
        keyword="smart casual",
        bucket="style",
        match_terms=("polo", "chinos", "loafer", "cardigan", "blazer"),
        categories=("top", "bottom", "outerwear", "shoes"),
    ),
    _kw(
        keyword="old money style",
        bucket="style",
        match_terms=("cable-knit", "knit polo", "loafer", "trench", "tailored", "blazer"),
        categories=("top", "outerwear", "shoes"),
    ),
    # Group 3 — Colours (5 keywords)
    _kw(
        keyword="sage green outfit",
        bucket="color",
        match_terms=("sage", "olive", "forest green", "green", "emerald", "hijau"),
        color_families=("green",),
    ),
    _kw(
        keyword="brown outfit",
        bucket="color",
        match_terms=("brown", "espresso", "camel", "tan", "chocolate", "coklat"),
        color_families=("brown",),
    ),
    _kw(
        keyword="navy outfit",
        bucket="color",
        match_terms=("navy", "midnight blue", "dark blue", "biru gelap"),
        color_families=("navy",),
    ),
    _kw(
        keyword="beige outfit",
        bucket="color",
        match_terms=("beige", "cream", "ivory", "khaki", "taupe", "sand"),
        color_families=("beige",),
    ),
    _kw(
        keyword="black outfit",
        bucket="color",
        match_terms=("black", "charcoal", "hitam", "monochrome"),
        color_families=("black",),
    ),
)

GROUP_IDS: tuple[int, ...] = (1, 2, 3)
KEYWORDS_BY_NAME: dict[str, TrackedTrendKeyword] = {k.keyword: k for k in TRACKED_KEYWORDS}


def keywords_for_group(group_id: int | None) -> list[TrackedTrendKeyword]:
    if group_id is None:
        return list(TRACKED_KEYWORDS)
    return [k for k in TRACKED_KEYWORDS if k.group_id == group_id]
