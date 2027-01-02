"""Automated tests (8) for FitSync Dual-Engine Virtual Try-On (CatVTON + FASHN.ai tryon-v1.6).

All FASHN.ai HTTP calls are mocked — 0 paid credits are ever spent in automated tests.
"""
from __future__ import annotations

import base64
import io
import os
import sys
from pathlib import Path
from typing import Any

import pytest
import requests
from fastapi.testclient import TestClient
from PIL import Image

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import main as service_main  # noqa: E402
from capture.store import capture_store  # noqa: E402
from smart_fashion import chat_service  # noqa: E402
from tryon import service as tryon_service  # noqa: E402
from tryon.providers import fashn as fashn_mod  # noqa: E402
from tryon.providers.base import TryOnOptions, TryOnProviderError, TryOnResult  # noqa: E402

client = TestClient(service_main.app)

USER_A = "tryon-user-a"
USER_B = "tryon-user-b"
AUTH_A = {"Authorization": f"Bearer dev:{USER_A}"}
AUTH_B = {"Authorization": f"Bearer dev:{USER_B}"}


def _make_png_bytes(color: tuple[int, int, int] = (40, 70, 120)) -> bytes:
    img = Image.new("RGB", (128, 160), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_data_uri(color: tuple[int, int, int] = (40, 70, 120)) -> str:
    return "data:image/png;base64," + base64.b64encode(_make_png_bytes(color)).decode("ascii")


class _FakeHTTPResponse:
    def __init__(self, payload: dict[str, Any], status_code: int = 200) -> None:
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")

    def json(self) -> dict[str, Any]:
        return self._payload


@pytest.fixture(autouse=True)
def reset_tryon_state(monkeypatch: pytest.MonkeyPatch):
    tryon_service.tryon_guard.reset()
    chat_service.user_wardrobe_registry.reset()
    chat_service.user_wardrobe_registry.set_user_wardrobe(
        USER_A,
        [
            {
                "id": "w-tryon-blazer",
                "name": "Navy Tailored Blazer",
                "category": "outerwear",
                "color": "#1E3A5F",
                "formality": 4,
            },
            {
                "id": "w-tryon-trousers",
                "name": "Charcoal Trousers",
                "category": "bottom",
                "color": "#333333",
                "formality": 4,
            },
        ],
    )
    monkeypatch.setenv("FASHN_API_KEY", "fa-mock-test-key-0000")
    monkeypatch.setenv("FASHN_SKIP_BALANCE_CHECK", "1")
    monkeypatch.setenv("FASHN_DAILY_CAP", "30")
    yield


# 1. FashnTryOnProvider builds correct tryon-v1.6 nested inputs with return_base64=True & data URIs
def test_01_fashn_provider_builds_tryon_v1_6_nested_payload(monkeypatch: pytest.MonkeyPatch):
    captured_post: dict[str, Any] = {}
    out_b64 = _make_data_uri((180, 90, 60))

    def fake_post(url: str, headers=None, json=None, timeout=None):
        captured_post["url"] = url
        captured_post["headers"] = headers
        captured_post["json"] = json
        return _FakeHTTPResponse({"id": "pred-123", "error": None})

    def fake_get(url: str, headers=None, timeout=None):
        return _FakeHTTPResponse({"id": "pred-123", "status": "completed", "output": [out_b64]})

    monkeypatch.setattr(fashn_mod.requests, "post", fake_post)
    monkeypatch.setattr(fashn_mod.requests, "get", fake_get)

    provider = fashn_mod.FashnTryOnProvider(poll_interval_s=0.0, timeout_s=5.0)
    res = provider.run(_make_png_bytes((20, 30, 40)), _make_png_bytes((200, 180, 160)), "tops", TryOnOptions(mode="balanced", seed=42))

    assert captured_post["url"] == "https://api.fashn.ai/v1/run"
    assert captured_post["headers"]["Authorization"] == "Bearer fa-mock-test-key-0000"
    body = captured_post["json"]
    assert body["model_name"] == "tryon-v1.6"
    inputs = body["inputs"]
    assert inputs["model_image"].startswith("data:image/png;base64,")
    assert inputs["garment_image"].startswith("data:image/png;base64,")
    assert inputs["category"] == "tops"
    assert inputs["return_base64"] is True
    assert inputs["moderation_level"] == "conservative"
    # The person's own clothes are removed first, so a long T-shirt cannot show under a cropped top.
    assert inputs["segmentation_free"] is False
    assert res.provider == "fashn_v1_6"
    assert res.credits_used == 1


# 2. Polling starting -> in_queue -> processing -> completed saves output to private storage
def test_02_fashn_polling_sequence_and_private_storage(monkeypatch: pytest.MonkeyPatch):
    out_b64 = _make_data_uri((50, 140, 80))
    poll_states = iter(["starting", "in_queue", "processing", "completed"])
    poll_count = 0

    def fake_post(url: str, **kwargs):
        return _FakeHTTPResponse({"id": "pred-poll-1", "error": None})

    def fake_get(url: str, **kwargs):
        nonlocal poll_count
        poll_count += 1
        st = next(poll_states)
        if st == "completed":
            return _FakeHTTPResponse({"id": "pred-poll-1", "status": st, "output": [out_b64]})
        return _FakeHTTPResponse({"id": "pred-poll-1", "status": st})

    monkeypatch.setattr(fashn_mod.requests, "post", fake_post)
    monkeypatch.setattr(fashn_mod.requests, "get", fake_get)
    monkeypatch.setattr(tryon_service, "fashn_provider", fashn_mod.FashnTryOnProvider(poll_interval_s=0.0, timeout_s=5.0))

    r = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri((10, 20, 30)),
            "garment_item_id": "w-tryon-blazer",
            "provider": "fashn",
            "user_consent_fashn": True,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert poll_count == 4
    assert body["provider"] == "fashn_v1_6"
    assert body["credits_used"] == 1
    assert body["storage_path"] is not None
    assert f"tryon-results/{USER_A}" in body["storage_path"]
    assert capture_store.frames.load(body["storage_path"]) is not None


# 3. FASHN PoseError -> friendly EN/BM message, 0 credits counted
def test_03_fashn_pose_error_friendly_bilingual_zero_credits(monkeypatch: pytest.MonkeyPatch):
    def fake_post(url: str, **kwargs):
        return _FakeHTTPResponse({"id": "pred-pose", "error": None})

    def fake_get(url: str, **kwargs):
        return _FakeHTTPResponse(
            {
                "id": "pred-pose",
                "status": "failed",
                "error": {"name": "PoseError", "message": "Unable to detect body pose"},
            }
        )

    monkeypatch.setattr(fashn_mod.requests, "post", fake_post)
    monkeypatch.setattr(fashn_mod.requests, "get", fake_get)
    monkeypatch.setattr(tryon_service, "fashn_provider", fashn_mod.FashnTryOnProvider(poll_interval_s=0.0, timeout_s=5.0))

    r_en = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri(),
            "garment_item_id": "w-tryon-blazer",
            "provider": "fashn",
            "user_consent_fashn": True,
            "language": "en",
        },
    )
    assert r_en.status_code == 422
    assert r_en.json()["detail"]["code"] == "PoseError"
    assert "Full body not detected" in r_en.json()["detail"]["message"]

    r_ms = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri(),
            "garment_item_id": "w-tryon-blazer",
            "provider": "fashn",
            "user_consent_fashn": True,
            "language": "ms",
        },
    )
    assert r_ms.status_code == 422
    assert "Badan penuh tidak dikesan" in r_ms.json()["detail"]["message"]
    assert tryon_service.tryon_guard.stats()["global_fashn_used"] == 0


# 4. FASHN timeout -> provider="auto" automatically falls back to CatVTONRunPodProvider
def test_04_fashn_timeout_auto_falls_back_to_catvton(monkeypatch: pytest.MonkeyPatch):
    def timeout_fashn(*args, **kwargs):
        raise TryOnProviderError(
            code="FashnTimeout",
            message_en="FASHN timed out",
            message_ms="FASHN tamat masa",
            is_timeout=True,
        )

    monkeypatch.setattr(tryon_service.fashn_provider, "run", timeout_fashn)

    r = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri((60, 80, 100)),
            "garment_item_id": "w-tryon-blazer",
            "provider": "auto",
            "user_consent_fashn": True,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "catvton_runpod"
    assert body["fallback_used"] is True
    assert body["credits_used"] == 0


# 5. Per-user daily cap (15/day) -> 16th FASHN request is refused with a clear message, 0 FASHN calls
def test_05_per_user_daily_cap_enforced(monkeypatch: pytest.MonkeyPatch):
    fashn_calls = 0

    def ok_fashn(person_img, garment_img, category, options):
        nonlocal fashn_calls
        fashn_calls += 1
        return TryOnResult(
            image_bytes=_make_png_bytes((fashn_calls * 10, 100, 120)),
            provider="fashn_v1_6",
            model_name="tryon-v1.6",
            latency_ms=120,
            credits_used=1,
            seed=options.seed,
        )

    monkeypatch.setattr(tryon_service.fashn_provider, "run", ok_fashn)

    for i in range(15):
        r = client.post(
            "/api/v1/tryon",
            headers=AUTH_A,
            json={
                "person_image_base64": _make_data_uri((10 + i * 10, 40, 60)),
                "garment_item_id": "w-tryon-blazer",
                "provider": "fashn",
                "seed": 100 + i,
                "user_consent_fashn": True,
            },
        )
        assert r.status_code == 200
        assert r.json()["provider"] == "fashn_v1_6"

    assert fashn_calls == 15

    # 16th distinct request must NOT call FASHN, and must not quietly switch to CatVTON
    r16 = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri((220, 40, 60)),
            "garment_item_id": "w-tryon-blazer",
            "provider": "fashn",
            "seed": 999,
            "user_consent_fashn": True,
        },
    )
    assert r16.status_code == 422
    assert r16.json()["detail"]["code"] == "FashnUnavailable"
    assert "per-user daily" in r16.json()["detail"]["message"].lower()
    assert fashn_calls == 15


# 5b. Without FASHN_DAILY_CAP on the server, all users together get 50 FASHN credits a day
def test_05b_global_daily_cap_defaults_to_50(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("FASHN_DAILY_CAP")
    guard = tryon_service.TryOnUsageGuard()

    for i in range(49):
        guard.record_fashn_credit(f"user-{i}")
    assert guard.can_use_fashn("user-new") == (True, None)

    guard.record_fashn_credit("user-49")
    allowed, reason = guard.can_use_fashn("user-new")
    assert allowed is False
    assert reason == "Global daily FASHN limit reached (50/day)."


# 6. SHA-256 deduplication cache hit returns stored image without calling FASHN twice
def test_06_dedup_cache_returns_stored_result_at_zero_credits(monkeypatch: pytest.MonkeyPatch):
    fashn_calls = 0

    def ok_fashn(person_img, garment_img, category, options):
        nonlocal fashn_calls
        fashn_calls += 1
        return TryOnResult(
            image_bytes=_make_png_bytes((70, 150, 90)),
            provider="fashn_v1_6",
            model_name="tryon-v1.6",
            latency_ms=150,
            credits_used=1,
            seed=options.seed,
        )

    monkeypatch.setattr(tryon_service.fashn_provider, "run", ok_fashn)
    payload = {
        "person_image_base64": _make_data_uri((90, 90, 90)),
        "garment_item_id": "w-tryon-blazer",
        "provider": "fashn",
        "seed": 42,
        "user_consent_fashn": True,
    }

    r1 = client.post("/api/v1/tryon", headers=AUTH_A, json=payload)
    r2 = client.post("/api/v1/tryon", headers=AUTH_A, json=payload)

    assert r1.status_code == 200 and r2.status_code == 200
    assert fashn_calls == 1
    assert r1.json()["cached"] is False
    assert r2.json()["cached"] is True
    assert r2.json()["credits_used"] == 0
    assert r2.json()["result_image_base64"] == r1.json()["result_image_base64"]


# 7. user_consent_fashn=False -> FASHN is NEVER called even if provider="fashn"
def test_07_no_fashn_consent_never_calls_fashn(monkeypatch: pytest.MonkeyPatch):
    def forbidden_fashn(*args, **kwargs):
        raise AssertionError("FASHN must NEVER be called when user_consent_fashn=False")

    monkeypatch.setattr(tryon_service.fashn_provider, "run", forbidden_fashn)

    r = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "person_image_base64": _make_data_uri((30, 60, 90)),
            "garment_item_id": "w-tryon-blazer",
            "provider": "fashn",
            "user_consent_fashn": False,
        },
    )
    assert r.status_code == 422
    detail = r.json()["detail"]
    assert detail["code"] == "FashnUnavailable"
    assert "consent" in detail["message"].lower()


# 8. Cross-user session_id -> 404; unknown garment_item_id -> 404
def test_08_cross_user_session_and_unknown_garment_return_404():
    # Create a real capture session owned by USER_A
    sess = capture_store.create_direct_session(
        user_id=USER_A,
        raw_bytes=_make_png_bytes((100, 120, 140)),
        mime="image/png",
        width=128,
        height=160,
        sha256="tryon-test-sha",
        quality_warnings=[],
    )

    # USER_B trying to use USER_A's session_id -> 404
    r_cross = client.post(
        "/api/v1/tryon",
        headers=AUTH_B,
        json={
            "session_id": sess.id,
            "garment_item_id": "w-tryon-blazer",
            "provider": "catvton",
            "user_consent_fashn": False,
        },
    )
    assert r_cross.status_code == 404

    # Unknown garment_item_id -> 404
    r_unknown = client.post(
        "/api/v1/tryon",
        headers=AUTH_A,
        json={
            "session_id": sess.id,
            "garment_item_id": "nonexistent-garment-999",
            "provider": "catvton",
            "user_consent_fashn": False,
        },
    )
    assert r_unknown.status_code == 404
