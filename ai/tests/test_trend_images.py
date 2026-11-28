"""Automated tests for Trend Radar Images (Trend -> Catalog/Wardrobe mapping) & SerpApi MY timezone fix."""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[2]
AI_SERVICE_DIR = REPO_ROOT / "ai" / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import colortheory  # noqa: E402
import main as ai_main  # noqa: E402
from smart_fashion import chat_service, trend_images, trend_radar  # noqa: E402
from smart_fashion.catalog_store import CatalogItemRecord, catalog_store  # noqa: E402

client = TestClient(ai_main.app)

AUTH_A = {"Authorization": "Bearer dev:trend-user-a"}
AUTH_B = {"Authorization": "Bearer dev:trend-user-b"}


def _seed_demo_catalog() -> list[CatalogItemRecord]:
    return [
        CatalogItemRecord(
            id="demo-catalog:01",
            name_en="Espresso Wool Blazer",
            name_ms="Blazer Bulu Biri-biri Espresso",
            category="outerwear",
            subtype="blazer",
            color_hex="#3B2A20",
            color_name="espresso brown",
            pattern="solid",
            fabric="wool",
            formality=4,
            seasons=["cool"],
            occasions=["office", "interview", "dinner"],
            image_path="/demo-catalog/01_espresso_wool_blazer.jpg",
            thumb_path="/demo-catalog/01_espresso_wool_blazer.jpg",
            source="generated",
            licence="AI-generated for academic demo",
            fashn_category="tops",
            is_active=True,
            created_at="2026-11-25T02:00:00Z",
        ),
        CatalogItemRecord(
            id="demo-catalog:06",
            name_en="Sage Green Linen Shirt",
            name_ms="Kemeja Linen Hijau Sage",
            category="top",
            subtype="shirt",
            color_hex="#A3B18A",
            color_name="sage green",
            pattern="solid",
            fabric="linen",
            formality=2,
            seasons=["hot"],
            occasions=["casual", "date", "lepak"],
            image_path="/demo-catalog/06_sage_green_linen_shirt.jpg",
            thumb_path="/demo-catalog/06_sage_green_linen_shirt.jpg",
            source="generated",
            licence="AI-generated for academic demo",
            fashn_category="tops",
            is_active=True,
            created_at="2026-11-25T02:05:00Z",
        ),
        CatalogItemRecord(
            id="demo-catalog:10",
            name_en="Black Tailored Slacks",
            name_ms="Seluar Slack Hitam",
            category="bottom",
            subtype="trousers",
            color_hex="#1E1E1E",
            color_name="black",
            pattern="solid",
            fabric="polyester blend",
            formality=4,
            seasons=["all"],
            occasions=["office", "interview", "formal"],
            image_path="/demo-catalog/10_black_tailored_slacks.jpg",
            thumb_path="/demo-catalog/10_black_tailored_slacks.jpg",
            source="generated",
            licence="AI-generated for academic demo",
            fashn_category="bottoms",
            is_active=True,
            created_at="2026-11-25T02:10:00Z",
        ),
        CatalogItemRecord(
            id="demo-catalog:19",
            name_en="Black Penny Loafers",
            name_ms="Kasut Loafer Penny Hitam",
            category="shoes",
            subtype="loafers",
            color_hex="#151515",
            color_name="black",
            pattern="solid",
            fabric="leather",
            formality=4,
            seasons=["all"],
            occasions=["office", "interview", "smart-casual"],
            image_path="/demo-catalog/19_black_penny_loafers.jpg",
            thumb_path="/demo-catalog/19_black_penny_loafers.jpg",
            source="generated",
            licence="AI-generated for academic demo",
            fashn_category="none",
            is_active=True,
            created_at="2026-11-25T02:15:00Z",
        ),
    ]


@pytest.fixture(autouse=True)
def reset_state():
    catalog_store.set_items(_seed_demo_catalog())
    chat_service.user_wardrobe_registry.reset()
    trend_images.clear_trend_visuals_cache()
    trend_radar.trend_store.clear()
    yield
    catalog_store.reset()
    chat_service.user_wardrobe_registry.reset()
    trend_images.clear_trend_visuals_cache()
    trend_radar.trend_store.clear()


# 1. SerpApi params include tz="-480" and geo="MY" (mocked client)
def test_01_serpapi_params_include_malaysia_timezone_and_geo(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, Any] = {}

    class DummyResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return {
                "interest_over_time": {
                    "timeline_data": [
                        {"values": [{"query": "batik", "extracted_value": 55}]},
                        {"values": [{"query": "batik", "extracted_value": 72}]},
                        {"partial_data": True, "values": [{"query": "batik", "extracted_value": 20}]},
                    ]
                }
            }

    def fake_get(url: str, params: dict[str, Any] | None = None, timeout: int = 15):
        captured["url"] = url
        captured["params"] = dict(params or {})
        return DummyResp()

    monkeypatch.setattr(trend_radar.requests, "get", fake_get)
    series = trend_radar._fetch_serpapi_group(["batik"], api_key="test_serp_key")
    assert series["batik"] == [55, 72]
    assert captured["params"]["tz"] == "-480"
    assert captured["params"]["geo"] == "MY"
    assert captured["params"]["date"] == "today 3-m"
    assert captured["params"]["data_type"] == "TIMESERIES"


# 2. brown outfit -> returns Espresso Wool Blazer (color_family = brown); cover_type="catalog"
def test_02_brown_outfit_returns_espresso_wool_blazer():
    visual = trend_images.resolve_trend_visuals("brown outfit", user_id="trend-user-a")
    assert visual.cover_type == "catalog"
    assert visual.cover_image_url == "/demo-catalog/01_espresso_wool_blazer.jpg"
    assert len(visual.items) >= 1
    assert visual.items[0].id == "demo-catalog:01"
    assert visual.items[0].name_en == "Espresso Wool Blazer"
    assert visual.items[0].source == "catalog"
    assert visual.items[0].tryon_supported is True


# 3. User owns a matching item -> ranked first, labelled wardrobe, cover_type="wardrobe"
def test_03_user_owned_matching_item_ranked_first():
    chat_service.user_wardrobe_registry.set_user_wardrobe(
        "trend-user-a",
        [
            {
                "id": "wardrobe-brown-jacket",
                "name": "My Mocha Tailored Jacket",
                "category": "outerwear",
                "subtype": "blazer",
                "color": "#4A3222",
                "fabric": "wool",
                "formality": 4,
                "image_url": "https://cdn.fitsync.test/user-a/mocha-jacket.jpg",
            }
        ],
    )
    visual = trend_images.resolve_trend_visuals("brown outfit", user_id="trend-user-a")
    assert visual.cover_type == "wardrobe"
    assert visual.cover_image_url == "https://cdn.fitsync.test/user-a/mocha-jacket.jpg"
    assert visual.items[0].id == "wardrobe-brown-jacket"
    assert visual.items[0].source == "wardrobe"
    assert any(it.id == "demo-catalog:01" and it.source == "catalog" for it in visual.items)


# 4. kebaya with no kebaya in catalog -> cover_type="illustration"
def test_04_kebaya_without_catalog_match_falls_back_to_illustration():
    visual = trend_images.resolve_trend_visuals("kebaya", user_id="trend-user-a")
    assert visual.cover_type == "illustration"
    assert visual.cover_image_url == "/trends/illustrations/kebaya.jpg"
    assert visual.items == []


# 5. Keyword with no match and no illustration -> cover_type="none", no crash
def test_05_keyword_without_match_or_illustration_returns_none(monkeypatch: pytest.MonkeyPatch, tmp_path):
    monkeypatch.setenv("TREND_ILLUSTRATIONS_DIR", str(tmp_path))
    visual = trend_images.resolve_trend_visuals("baju kurung moden", user_id="trend-user-a")
    assert visual.cover_type == "none"
    assert visual.cover_image_url is None
    assert visual.items == []

    unknown = trend_images.resolve_trend_visuals("nonexistent futuristic cape", user_id="trend-user-a")
    assert unknown.cover_type == "none"
    assert unknown.cover_image_url is None
    assert unknown.items == []


# 6. Black Penny Loafers in results -> tryon_supported=False
def test_06_black_penny_loafers_have_tryon_supported_false():
    visual = trend_images.resolve_trend_visuals("black outfit", user_id="trend-user-a")
    loafers = [it for it in visual.items if it.id == "demo-catalog:19"]
    slacks = [it for it in visual.items if it.id == "demo-catalog:10"]
    assert len(loafers) == 1
    assert loafers[0].tryon_supported is False
    assert len(slacks) == 1
    assert slacks[0].tryon_supported is True


# 7. Another user's wardrobe items are never returned
def test_07_other_users_wardrobe_never_leaks():
    chat_service.user_wardrobe_registry.set_user_wardrobe(
        "trend-user-b",
        [
            {
                "id": "user-b-secret-blazer",
                "name": "User B Private Espresso Blazer",
                "category": "outerwear",
                "subtype": "blazer",
                "color": "#3B2A20",
                "image_url": "https://cdn.fitsync.test/user-b/secret.jpg",
            }
        ],
    )
    visual_a = trend_images.resolve_trend_visuals("brown outfit", user_id="trend-user-a")
    assert visual_a.cover_type == "catalog"
    assert all(it.id != "user-b-secret-blazer" for it in visual_a.items)
    assert all(it.source == "catalog" for it in visual_a.items)

    visual_b = trend_images.resolve_trend_visuals("brown outfit", user_id="trend-user-b")
    assert visual_b.cover_type == "wardrobe"
    assert visual_b.items[0].id == "user-b-secret-blazer"


# 8. GET /trends does NOT call SerpApi (mock asserts zero calls)
def test_08_get_trends_never_calls_serpapi(monkeypatch: pytest.MonkeyPatch):
    serp_calls = 0

    def forbid_serpapi(*args: Any, **kwargs: Any):
        nonlocal serp_calls
        serp_calls += 1
        raise AssertionError("GET /api/v1/fashion/trends must never call SerpApi")

    monkeypatch.setattr(trend_radar, "_fetch_serpapi_group", forbid_serpapi)
    monkeypatch.setattr(trend_radar.requests, "get", forbid_serpapi)

    trend_radar.trend_store.upsert_keywords(
        [
            trend_radar.TrendKeywordItem(
                keyword="brown outfit",
                group_id=3,
                bucket="color",
                trend_score=78,
                momentum=0.31,
                label="Rising",
                fetched_at=trend_radar.utcnow(),
                source="serpapi_google_trends",
            ),
            trend_radar.TrendKeywordItem(
                keyword="kebaya",
                group_id=1,
                bucket="malaysian",
                trend_score=64,
                momentum=0.05,
                label="Stable",
                fetched_at=trend_radar.utcnow(),
                source="serpapi_google_trends",
            ),
        ]
    )

    resp = client.get("/api/v1/fashion/trends?lang=ms", headers=AUTH_A)
    assert resp.status_code == 200
    assert serp_calls == 0

    body = resp.json()
    by_kw = {k["keyword"]: k for k in body["keywords"]}
    assert by_kw["brown outfit"]["visual"]["cover_type"] == "catalog"
    assert by_kw["brown outfit"]["visual"]["items"][0]["id"] == "demo-catalog:01"
    assert by_kw["kebaya"]["visual"]["cover_type"] == "illustration"


# 9. color_family: #A3B18A (sage) and #6B6B3A (olive) -> green; #3B2A20 -> brown
def test_09_color_family_buckets():
    assert colortheory.color_family("#A3B18A") == "green"  # sage
    assert colortheory.color_family("#6B6B3A") == "green"  # olive
    assert colortheory.color_family("#3B2A20") == "brown"  # espresso brown
    assert colortheory.color_family("#1F2A44") == "navy"
    assert colortheory.color_family("#D8C7A8") == "beige"
    assert colortheory.color_family("#151515") == "black"
    assert colortheory.color_family("#F5F3EE") == "white"


# 10. Gaya trend_notes include user's matching wardrobe quick picks without changing verdict/score
def test_10_gaya_trend_notes_include_wardrobe_quick_picks_and_preserve_verdict():
    chat_service.user_wardrobe_registry.set_user_wardrobe(
        "trend-user-a",
        [
            {
                "id": "w-brown-blazer",
                "name": "Espresso Wool Blazer",
                "category": "outerwear",
                "subtype": "blazer",
                "color": "#3B2A20",
                "fabric": "wool",
                "formality": 4,
                "image_url": "https://cdn.fitsync.test/w-brown-blazer.jpg",
            },
            {
                "id": "w-black-slacks",
                "name": "Black Tailored Slacks",
                "category": "bottom",
                "subtype": "trousers",
                "color": "#1E1E1E",
                "formality": 4,
                "image_url": "https://cdn.fitsync.test/w-black-slacks.jpg",
            },
        ],
    )

    payload = {
        "message": "Is this outfit suitable for an office presentation?",
        "active_outfit_ids": ["w-brown-blazer", "w-black-slacks"],
        "user_consent_gemini": False,
        "language": "en",
    }
    base = client.post("/api/v1/fashion/chat", json=payload, headers=AUTH_A).json()

    trend_radar.trend_store.upsert_keywords(
        [
            trend_radar.TrendKeywordItem(
                keyword="brown outfit",
                group_id=3,
                bucket="color",
                trend_score=85,
                momentum=0.35,
                label="Rising",
                fetched_at=trend_radar.utcnow(),
                source="serpapi_google_trends",
            )
        ]
    )
    with_trends = client.post("/api/v1/fashion/chat", json=payload, headers=AUTH_A).json()

    assert with_trends["verdict"] == base["verdict"]
    assert with_trends["suitability_score"] == base["suitability_score"]
    assert len(with_trends["trend_notes"]) >= 1
    brown_note = next(n for n in with_trends["trend_notes"] if n["keyword"] == "brown outfit")
    assert len(brown_note["wardrobe_items"]) >= 1
    assert brown_note["wardrobe_items"][0]["id"] == "w-brown-blazer"
    assert brown_note["wardrobe_items"][0]["source"] == "wardrobe"


def test_name_colour_beats_rough_catalog_hex():
    # The catalog stores this teal sari with a navy hex; the name decides.
    assert trend_images._name_color_family("Teal and Gold Lace Sari") == "blue"
    assert trend_images._name_color_family("Navy Baju Kurung with Lace Trim") == "navy"
    assert trend_images._name_color_family("Cream Sari with Teal Border") == "beige"
    assert trend_images._name_color_family("Top 0395f0") is None


def test_exclude_name_rule_rejects_listed_words():
    cand = trend_images._CandidateRecord(
        id="x", name_en="Black Halter Maxi Dress", name_ms="", category="dress", subtype="maxi_dress",
        color_hex="#111111", color_name="black", pattern="solid", fabric="cotton", formality=3,
        occasions=[], thumb_url=None, source="catalog", tryon_supported=True,
    )
    assert trend_images._matches_rule(cand, {"subtype": ["maxi_dress"]})
    assert not trend_images._matches_rule(cand, {"subtype": ["maxi_dress"], "exclude_name": ["halter"]})
