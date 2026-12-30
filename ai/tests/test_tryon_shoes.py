"""Shoe try-on: footwear goes to FASHN.ai `tryon-max`, never to tryon-v1.6 or CatVTON.

All FASHN.ai HTTP calls are mocked, so no credit is ever spent here.
"""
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

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import main as service_main  # noqa: E402
from smart_fashion import catalog_store as cat_mod  # noqa: E402
from smart_fashion import chat_service  # noqa: E402
from tryon import service as tryon_service  # noqa: E402
from tryon.providers import fashn as fashn_mod  # noqa: E402

client = TestClient(service_main.app)

USER = "tryon-shoes-user"
AUTH = {"Authorization": f"Bearer dev:{USER}"}
SHOE_ID = "demo-catalog:test-loafers"


def _png(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (128, 160), color).save(buf, format="PNG")
    return buf.getvalue()


def _uri(color: tuple[int, int, int]) -> str:
    return "data:image/png;base64," + base64.b64encode(_png(color)).decode("ascii")


class _Reply:
    status_code = 200

    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


@pytest.fixture
def fashn_posts(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """The request bodies sent to FASHN; every run completes at once."""
    posts: list[dict[str, Any]] = []

    def fake_post(url: str, headers=None, json=None, timeout=None):
        posts.append(json)
        return _Reply({"id": "pred-shoes", "error": None})

    def fake_get(url: str, headers=None, timeout=None):
        return _Reply({"id": "pred-shoes", "status": "completed", "output": [_uri((90, 60, 40))]})

    monkeypatch.setattr(fashn_mod.requests, "post", fake_post)
    monkeypatch.setattr(fashn_mod.requests, "get", fake_get)
    return posts


@pytest.fixture(autouse=True)
def shoe_state(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    shoe_photo = tmp_path / "loafers.png"
    shoe_photo.write_bytes(_png((30, 20, 10)))
    tryon_service.tryon_guard.reset()
    chat_service.user_wardrobe_registry.reset()
    chat_service.user_wardrobe_registry.set_user_wardrobe(
        USER,
        [
            {"id": "w-no-photo", "name": "White Sneakers", "category": "shoes", "color": "#ffffff", "formality": 2},
            {"id": "w-tote", "name": "Canvas Tote", "category": "accessory", "color": "#ddccaa", "formality": 2},
        ],
    )
    # Remember the current override so other test files keep the catalog they expect.
    monkeypatch.setattr(cat_mod.catalog_store, "_override_items", cat_mod.catalog_store._override_items)
    cat_mod.catalog_store.set_items(
        [
            cat_mod.CatalogItemRecord(
                id=SHOE_ID,
                name_en="Black Penny Loafers",
                name_ms="Kasut Loafer Penny Hitam",
                category="shoes",
                subtype="loafers",
                color_hex="#1a1a1a",
                color_name="black",
                formality=4,
                # Stored rows keep 'none': the database check does not allow 'shoes'.
                fashn_category="none",
                image_path=str(shoe_photo),
                is_active=True,
            )
        ]
    )
    monkeypatch.setenv("FASHN_API_KEY", "fa-mock-test-key-0000")
    monkeypatch.setenv("FASHN_SKIP_BALANCE_CHECK", "1")


def _try_on(item_id: str = SHOE_ID, path: str = "/api/v1/tryon", **extra: Any):
    body = {
        "person_image_base64": _uri((10, 20, 30)),
        "garment_item_id": item_id,
        "provider": "fashn",
        "mode": "quality",
        "user_consent_fashn": True,
        **extra,
    }
    return client.post(path, headers=AUTH, json=body)


def test_shoes_are_sent_to_tryon_max_as_a_product_image(fashn_posts):
    r = _try_on()

    assert r.status_code == 200, r.text
    assert fashn_posts[0]["model_name"] == "tryon-max"
    inputs = fashn_posts[0]["inputs"]
    assert inputs["model_image"].startswith("data:image/png;base64,")
    assert inputs["product_image"].startswith("data:image/")
    assert inputs["return_base64"] is True
    # tryon-max rejects or ignores the v1.6-only settings.
    assert not {"garment_image", "category", "mode", "segmentation_free", "num_samples"} & inputs.keys()
    body = r.json()
    assert body["category"] == "shoes"
    assert body["provider"] == "fashn_max"
    assert body["model_name"] == "tryon-max"


def test_shoes_cost_one_credit_even_when_quality_mode_is_requested(fashn_posts):
    r = _try_on(mode="quality")

    # 'quality' would cost 2 credits on tryon-max; 'balanced' costs 1.
    assert fashn_posts[0]["inputs"]["generation_mode"] == "balanced"
    assert fashn_posts[0]["inputs"]["num_images"] == 1
    assert r.json()["credits_used"] == 1
    assert tryon_service.tryon_guard.stats()["global_fashn_used"] == 1


@pytest.mark.parametrize(("provider", "code"), [("auto", "FashnUnavailable"), ("catvton", "CatVTONUnsupported")])
def test_shoes_never_fall_back_to_catvton(monkeypatch: pytest.MonkeyPatch, fashn_posts, provider: str, code: str):
    def forbidden(*args, **kwargs):
        raise AssertionError("CatVTON would paint the shoes on as a top")

    monkeypatch.setattr(tryon_service.catvton_provider, "run", forbidden)

    r = _try_on(provider=provider, user_consent_fashn=False)

    assert r.status_code == 422
    assert r.json()["detail"]["code"] == code
    assert fashn_posts == []


def test_compare_reports_shoes_as_unsupported_by_catvton(monkeypatch: pytest.MonkeyPatch, fashn_posts):
    r = _try_on(path="/api/v1/tryon/compare")

    assert r.status_code == 200, r.text
    assert r.json()["catvton"] is None
    assert "shoes" in r.json()["catvton_error"].lower()
    assert r.json()["fashn"]["model_name"] == "tryon-max"


def test_shoes_without_a_photo_do_not_spend_a_credit(fashn_posts):
    r = _try_on("w-no-photo")

    assert r.status_code == 422
    assert "photo" in r.json()["detail"].lower()
    assert fashn_posts == []


def test_bags_are_still_refused(fashn_posts):
    r = _try_on("w-tote")

    assert r.status_code == 422
    assert fashn_posts == []
