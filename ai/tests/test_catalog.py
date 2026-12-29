"""Automated tests (5) for FitSync Curated Demo Catalog pipeline & grounding."""
from __future__ import annotations

import base64
import io
import os
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

AI_DIR = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = AI_DIR / "service"
AI_SCRIPTS_DIR = AI_DIR / "scripts"
for p in (AI_SERVICE_DIR, AI_SCRIPTS_DIR):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import ingest_catalog  # noqa: E402
import main as service_main  # noqa: E402
from smart_fashion import catalog_store as cat_mod  # noqa: E402
from smart_fashion import chat_service  # noqa: E402
from tryon import service as tryon_service  # noqa: E402
from tryon.providers.base import TryOnResult  # noqa: E402

client = TestClient(service_main.app)

USER_EMPTY = "catalog-empty-wardrobe-user"
AUTH_EMPTY = {"Authorization": f"Bearer dev:{USER_EMPTY}"}


def _write_test_garment_png(path: Path, color: tuple[int, int, int]) -> Path:
    img = Image.new("RGB", (320, 420), color)
    img.save(path, format="PNG")
    return path


def _make_person_b64() -> str:
    img = Image.new("RGB", (128, 160), (140, 120, 110))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


@pytest.fixture(autouse=True)
def reset_catalog_and_wardrobe(monkeypatch: pytest.MonkeyPatch):
    cat_mod.catalog_store.reset()
    chat_service.user_wardrobe_registry.reset()
    tryon_service.tryon_guard.reset()
    monkeypatch.setenv("FASHN_API_KEY", "fa-catalog-test-key")
    monkeypatch.setenv("FASHN_SKIP_BALANCE_CHECK", "1")
    yield
    cat_mod.catalog_store.reset()


# 1. ingest_catalog.py fills color_hex, color_name, formality, fashn_category & >=768px square image
def test_01_ingest_catalog_fills_attributes_and_standardizes_image(tmp_path: Path):
    src = _write_test_garment_png(tmp_path / "navy_blazer.png", (30, 58, 95))
    out_dir = tmp_path / "processed"
    store = cat_mod.CatalogStore()

    rec, conf = ingest_catalog.ingest_single_garment(
        image_path=src,
        meta={
            "id": "cat-navy-blazer",
            "name_en": "Tailored Navy Blazer",
            "name_ms": "Blazer Biru Kelasi",
            "category": "outerwear",
            "subtype": "blazer",
            "source_license": "own_photo",
        },
        output_dir=out_dir,
        store=store,
        publish=True,
    )

    assert conf >= ingest_catalog.CONFIDENCE_THRESHOLD
    assert rec.color_hex.startswith("#") and len(rec.color_hex) == 7
    assert rec.color_name in ("navy", "blue")
    assert rec.formality == 4
    assert rec.fashn_category == "tops"
    assert rec.needs_review is False
    assert rec.is_active is True

    # Standardized clean image is square >= 768px and thumbnail is 360x360
    with Image.open(rec.image_path) as std_im:
        assert std_im.width == std_im.height and std_im.width >= 768
    assert rec.thumb_path
    with Image.open(rec.thumb_path) as th_im:
        assert th_im.size == (360, 360)


# 2. Low-confidence (<0.50) auto-tag -> needs_review=True, is_active=False (never auto-published)
def test_02_low_confidence_tag_flagged_for_review_and_inactive(tmp_path: Path):
    src = _write_test_garment_png(tmp_path / "mystery_top.png", (120, 120, 120))
    out_dir = tmp_path / "processed"
    store = cat_mod.CatalogStore()

    def low_conf_tagger(img, category, hint):
        return ingest_catalog.AutoTagPrediction(subtype=None, pattern="unknown", fabric="cotton", confidence=0.31)

    rec, conf = ingest_catalog.ingest_single_garment(
        image_path=src,
        meta={"id": "cat-low-conf", "name_en": "Ambiguous Shirt", "category": "top"},
        output_dir=out_dir,
        store=store,
        tagger_fn=low_conf_tagger,
        publish=True,  # even with publish=True, low confidence must NOT auto-publish!
    )

    assert conf == pytest.approx(0.31)
    assert rec.needs_review is True
    assert rec.is_active is False
    assert store.get_active_item("cat-low-conf") is None


# 3. Gaya chat with empty wardrobe grounds recommendations in active catalog_items labelled source="catalog"
def test_03_gaya_empty_wardrobe_grounds_in_active_catalog_only():
    chat_service.user_wardrobe_registry.set_user_wardrobe(USER_EMPTY, [])
    cat_mod.catalog_store.set_items(
        [
            cat_mod.CatalogItemRecord(
                id="demo-catalog:active-kurung",
                name_en="Sage Baju Kurung Moden",
                name_ms="Baju Kurung Moden Hijau Sage",
                category="dress",
                subtype="baju kurung",
                color_hex="#8BA888",
                color_name="sage green",
                formality=4,
                fashn_category="one-pieces",
                is_active=True,
                needs_review=False,
            ),
            cat_mod.CatalogItemRecord(
                id="demo-catalog:inactive-draft",
                name_en="Unreviewed Draft Blazer",
                name_ms="Blazer Draf",
                category="outerwear",
                subtype="blazer",
                color_hex="#1E3A5F",
                color_name="navy",
                formality=4,
                fashn_category="tops",
                is_active=False,
                needs_review=True,
            ),
        ]
    )

    r = client.post(
        "/api/v1/fashion/chat",
        headers=AUTH_EMPTY,
        json={"message": "Recommend an outfit for a formal kenduri dinner"},
    )
    assert r.status_code == 200
    body = r.json()
    assert len(body["recommended_items"]) >= 1
    assert all(item["source"] == "catalog" for item in body["recommended_items"])
    ids = {item["item_id"] for item in body["recommended_items"]}
    assert "demo-catalog:inactive-draft" not in ids


# 4. Active catalog item sent to /api/v1/tryon with FASHN uses its mapped fashn_category
def test_04_active_catalog_item_tryon_uses_mapped_fashn_category(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    garment_path = _write_test_garment_png(tmp_path / "kurung.png", (139, 168, 136))
    cat_mod.catalog_store.set_items(
        [
            cat_mod.CatalogItemRecord(
                id="demo-catalog:active-kurung-tryon",
                name_en="Sage Baju Kurung",
                name_ms="Baju Kurung Hijau Sage",
                category="dress",
                subtype="baju kurung",
                color_hex="#8BA888",
                color_name="sage green",
                formality=4,
                fashn_category="one-pieces",
                image_path=str(garment_path),
                is_active=True,
            )
        ]
    )

    seen_category: dict[str, Any] = {}

    def fake_fashn_run(person_img, garment_img, category, options):
        seen_category["category"] = category
        buf = io.BytesIO()
        Image.new("RGB", (128, 160), (90, 120, 100)).save(buf, format="PNG")
        return TryOnResult(
            image_bytes=buf.getvalue(),
            provider="fashn_v1_6",
            model_name="tryon-v1.6",
            latency_ms=110,
            credits_used=1,
            seed=options.seed,
        )

    monkeypatch.setattr(tryon_service.fashn_provider, "run", fake_fashn_run)

    r = client.post(
        "/api/v1/tryon",
        headers=AUTH_EMPTY,
        json={
            "person_image_base64": _make_person_b64(),
            "garment_item_id": "demo-catalog:active-kurung-tryon",
            "provider": "fashn",
            "user_consent_fashn": True,
        },
    )
    assert r.status_code == 200
    assert seen_category["category"] == "one-pieces"
    assert r.json()["category"] == "one-pieces"


# 5. Inactive catalog item ID is rejected by Gaya grounding AND returns 404 on /api/v1/tryon
def test_05_inactive_catalog_id_rejected_by_gaya_and_tryon_404():
    cat_mod.catalog_store.set_items(
        [
            cat_mod.CatalogItemRecord(
                id="demo-catalog:hidden-item",
                name_en="Hidden Unapproved Jacket",
                name_ms="Jaket Draf",
                category="outerwear",
                color_hex="#222222",
                color_name="black",
                formality=3,
                fashn_category="tops",
                is_active=False,
                needs_review=True,
            )
        ]
    )

    # Gaya must not return the inactive catalog item
    r_chat = client.post(
        "/api/v1/fashion/chat",
        headers=AUTH_EMPTY,
        json={
            "message": "Is this outfit suitable for campus?",
            "active_outfit_ids": ["demo-catalog:hidden-item"],
        },
    )
    assert r_chat.status_code == 200
    rec_ids = {i["item_id"] for i in r_chat.json()["recommended_items"]}
    swap_ids = {s["suggested_item_id"] for s in r_chat.json()["swaps"]}
    assert "demo-catalog:hidden-item" not in rec_ids
    assert "demo-catalog:hidden-item" not in swap_ids

    # /api/v1/tryon must return 404 for inactive catalog ID
    r_tryon = client.post(
        "/api/v1/tryon",
        headers=AUTH_EMPTY,
        json={
            "person_image_base64": _make_person_b64(),
            "garment_item_id": "demo-catalog:hidden-item",
            "provider": "catvton",
            "user_consent_fashn": False,
        },
    )
    assert r_tryon.status_code == 404


# 6. Remote Netlify catalog auto-sync resolves newly published retail items & refreshes on cache miss
def test_06_remote_catalog_auto_sync_and_fallback(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("FITSYNC_REMOTE_CATALOG_SYNC", "1")
    store = cat_mod.CatalogStore()
    monkeypatch.setattr(store, "_load_supabase_items", lambda: None)

    calls = {"n": 0}

    class FakeResp:
        def __init__(self, status_code: int, payload: dict[str, Any]):
            self.status_code = status_code
            self._payload = payload

        def json(self) -> dict[str, Any]:
            return self._payload

    def fake_get(url: str, timeout: int = 5):
        calls["n"] += 1
        items = [
            {
                "id": "e40042d928cd8485",
                "display_name": "Uniqlo · AIRism Cotton Oversized Crew Neck T-Shirt (Men)",
                "image": "images/retail_catalog/e40042d928cd8485-uniqlo.jpg",
                "thumb": "thumbs/retail_catalog/e40042d928cd8485-uniqlo.jpg",
                "source_group": "retail_catalog",
                "suggested": {"category": "top", "gender": "male"},
                "review": {"status": "pending", "category": "top", "name": "Uniqlo · AIRism Tee"},
            }
        ]
        if calls["n"] >= 2:
            items.append(
                {
                    "id": "a1b2c3d4e5f60718",
                    "display_name": "H&M · Relaxed Linen Shirt (Men)",
                    "image": "images/retail_catalog/a1b2c3d4e5f60718-hm.jpg",
                    "thumb": "thumbs/retail_catalog/a1b2c3d4e5f60718-hm.jpg",
                    "source_group": "retail_catalog",
                    "suggested": {"category": "top", "gender": "male"},
                    "review": {"status": "pending", "category": "top", "name": "H&M · Relaxed Linen Shirt"},
                }
            )
        return FakeResp(200, {"schema": "fitsync-demo-catalog/1", "items": items})

    monkeypatch.setattr(cat_mod.requests, "get", fake_get)

    first = store.get_active_item("demo-catalog:e40042d928cd8485")
    assert first is not None
    assert first.fashn_category == "tops"
    assert first.image_path == "/demo-catalog/images/retail_catalog/e40042d928cd8485-uniqlo.jpg"
    assert calls["n"] == 1

    # Simulate cooldown elapsed, then request a newly published item -> triggers on-demand refresh.
    store._last_remote_attempt_ts -= cat_mod.REMOTE_CATALOG_MIN_REFRESH_S + 1.0
    second = store.get_active_item("demo-catalog:a1b2c3d4e5f60718")
    assert second is not None
    assert second.name_en == "H&M · Relaxed Linen Shirt"
    assert calls["n"] == 2

    # When remote fetch fails on a fresh store, it falls back seamlessly to the local bundled catalog.
    failing_store = cat_mod.CatalogStore()
    monkeypatch.setattr(failing_store, "_load_supabase_items", lambda: None)

    def broken_get(url: str, timeout: int = 5):
        raise cat_mod.requests.ConnectionError("network down")

    monkeypatch.setattr(cat_mod.requests, "get", broken_get)
    fallback_items = failing_store.list_active_items()
    assert len(fallback_items) > 0
    assert any(it.id == "demo-catalog:e40042d928cd8485" for it in fallback_items)

