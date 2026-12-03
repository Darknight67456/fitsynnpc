"""Automated tests for the FitSync Module 4 server:
- Legacy Modules 1–3 endpoint regression and OpenAPI paths (no /api/v1/iot device API)
- Authentication (missing token, invalid JWT, HS256 JWT verification)
- Upload validation: bad signature, oversized (413), quality warnings
- Cross-user access prevention and sessions saved before the ESP32 removal
- Fashion AI pipeline (zero-shot/fallback transparency, zero fabricated confidence, user corrections)
- Gemini multimodal response validation, hallucinated wardrobe ID stripping, failure fallback, sizing guardrails
- Permanent image + analysis deletion
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import sys
import time
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

# Make ai/service importable
SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import main as app_main  # noqa: E402
from capture.store import capture_store  # noqa: E402
from smart_fashion import gemini_advisor  # noqa: E402


def _make_jpeg(width: int = 800, height: int = 600, bg=(230, 228, 222), high_contrast: bool = True) -> bytes:
    img = Image.new("RGB", (width, height), bg)
    if high_contrast:
        draw = ImageDraw.Draw(img)
        draw.rectangle((width // 4, height // 5, 3 * width // 4, height // 2), fill=(245, 245, 245), outline=(25, 25, 25), width=4)
        draw.rectangle((width // 3, height // 2, 2 * width // 3, int(height * 0.9)), fill=(186, 154, 118), outline=(30, 30, 30), width=4)
        for y in range(20, height, 40):
            draw.line((10, y, 60, y), fill=(40, 40, 40), width=2)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88)
    return buf.getvalue()


def _make_hs256_jwt(sub: str, secret: str, exp_offset_s: int = 3600) -> str:
    def b64u(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

    h = b64u(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    p = b64u(json.dumps({"sub": sub, "exp": int(time.time()) + exp_offset_s}).encode())
    sig = hmac.new(secret.encode(), f"{h}.{p}".encode("ascii"), hashlib.sha256).digest()
    return f"{h}.{p}.{b64u(sig)}"


@pytest.fixture(autouse=True)
def clean_store():
    capture_store.reset()
    yield
    capture_store.reset()


@pytest.fixture
def client() -> TestClient:
    return TestClient(app_main.app)


def _user_headers(uid: str) -> dict[str, str]:
    return {"Authorization": f"Bearer dev:{uid}"}


def test_legacy_endpoints_and_swagger_intact(client: TestClient):
    assert client.get("/health").json() == {"ok": True}

    cs = client.post(
        "/color-score",
        json={
            "items": [
                {"id": "1", "color": "#1b2a4a", "category": "bottom"},
                {"id": "2", "color": "#f5f5f5", "category": "top"},
            ],
            "undertone": "neutral",
        },
    )
    assert cs.status_code == 200
    assert "score" in cs.json()

    openapi = client.get("/openapi.json")
    assert openapi.status_code == 200
    paths = openapi.json()["paths"]
    # The ESP32 device API was removed; the webcam uploads through /api/v1/fashion/analyze.
    assert not [p for p in paths if p.startswith("/api/v1/iot")]
    for required in (
        "/api/v1/fashion/analyze",
        "/api/v1/fashion/analysis/{session_id}",
    ):
        assert required in paths


def test_authentication_and_hs256_jwt(client: TestClient):
    # Missing auth -> 401
    assert client.get("/api/v1/fashion/analyses").status_code == 401
    # Invalid bearer -> 401
    assert client.get("/api/v1/fashion/analyses", headers={"Authorization": "Bearer not-a-jwt"}).status_code == 401

    # Valid HS256 JWT when SUPABASE_JWT_SECRET is set
    secret = "unit-test-jwt-secret-key"
    token = _make_hs256_jwt("jwt-user-42", secret, exp_offset_s=300)
    expired = _make_hs256_jwt("jwt-user-42", secret, exp_offset_s=-30)
    with patch.dict(os.environ, {"SUPABASE_JWT_SECRET": secret, "FITSYNC_ALLOW_DEV_AUTH": "0"}):
        ok = client.get("/api/v1/fashion/analyses", headers={"Authorization": f"Bearer {token}"})
        assert ok.status_code == 200
        exp = client.get("/api/v1/fashion/analyses", headers={"Authorization": f"Bearer {expired}"})
        assert exp.status_code == 401


def _analyze(client: TestClient, raw: bytes, name: str = "outfit.jpg", uid: str = "user-a"):
    return client.post(
        "/api/v1/fashion/analyze",
        headers=_user_headers(uid),
        files={"file": (name, raw, "image/jpeg")},
        data={"wardrobe_items": "[]", "user_consent_gemini": "false"},
    )


def test_image_validation_rejects_bad_and_oversized_uploads(client: TestClient):
    # 1. Invalid file signature (plain text masquerading as image/jpeg)
    assert _analyze(client, b"not a real jpeg file at all!!", "evil.jpg").status_code == 400

    # 2. Oversized payload (> 5 MB)
    huge = b"\xff\xd8\xff" + (b"\x00" * (5 * 1024 * 1024 + 128))
    assert _analyze(client, huge, "huge.jpg").status_code == 413

    # 3. Dark/blurry frame accepted with explicit quality_warnings
    dark = _analyze(client, _make_jpeg(bg=(10, 10, 10), high_contrast=False), "dark.jpg")
    assert dark.status_code == 200
    codes = {w["code"] for w in dark.json()["quality_warnings"]}
    assert "too_dark" in codes
    assert "blurry_frame" in codes


def test_old_session_with_device_id_still_reads(client: TestClient):
    """An analysis saved before the ESP32 removal still carries device_id; it must still open."""
    res = _analyze(client, _make_jpeg())
    assert res.status_code == 200
    sid = res.json()["session_id"]
    old = dict(capture_store.analyses[sid])
    old["device_id"] = "dev-1"
    capture_store.save_analysis(sid, old)

    got = client.get(f"/api/v1/fashion/analysis/{sid}", headers=_user_headers("user-a"))
    assert got.status_code == 200
    assert "device_id" not in got.json()
    # Another user still cannot read or delete it.
    assert client.get(f"/api/v1/fashion/analysis/{sid}", headers=_user_headers("user-b")).status_code == 404
    assert client.delete(f"/api/v1/fashion/analysis/{sid}", headers=_user_headers("user-b")).status_code == 404


def test_fashion_analysis_corrections_gemini_grounding_fallback_and_deletion(client: TestClient):
    jpg = _make_jpeg()
    wardrobe = [
        {"id": "w-blazer-1", "name": "Brown Tailored Blazer", "category": "outerwear", "color": "#5c3d2e"},
        {"id": "w-loafers-2", "name": "Black Leather Loafers", "category": "shoes", "color": "#1a1a1a"},
    ]
    profile = {"height_cm": 168, "chest": 90, "waist": 74, "hips": 96, "fit_pref": "regular", "skin_undertone": "neutral"}
    size_chart = [
        {"brand": "FitSync Studio", "category": "top", "size": "M", "chest_min": 88, "chest_max": 94, "waist_min": 72, "waist_max": 78, "hips_min": 94, "hips_max": 100}
    ]

    # 1. Mock Gemini returning one valid wardrobe ID AND one hallucinated ID -> hallucinated ID MUST be stripped!
    mocked_gemini = json.dumps(
        {
            "outfit_summary": "A crisp neutral smart-casual outfit combining light upper and beige lower tones.",
            "color_harmony_analysis": "Warm neutral palette with clean contrast.",
            "style_compatibility": "Pairs cleanly with structured outerwear and classic loafers.",
            "occasion_suitability": "Well suited for smart casual office or presentation settings.",
            "recommended_improvements": ["Layer with a dark brown blazer for structured contrast."],
            "recommended_item_ids": ["w-blazer-1", "HALLUCINATED-ID-999"],
            "personalized_explanations": ["Brown Tailored Blazer adds warm depth to the neutral base."],
        }
    )

    with patch.dict(os.environ, {"GEMINI_API_KEY": "test-server-only-key"}):
        with patch.object(gemini_advisor, "_call_gemini_multimodal_raw", return_value=mocked_gemini):
            res = client.post(
                "/api/v1/fashion/analyze",
                headers=_user_headers("user-a"),
                files={"file": ("outfit.jpg", jpg, "image/jpeg")},
                data={
                    "occasion": "smart casual presentation",
                    "wardrobe_items": json.dumps(wardrobe),
                    "body_profile": json.dumps(profile),
                    "size_chart": json.dumps(size_chart),
                    "user_consent_gemini": "true",
                },
            )
    assert res.status_code == 200
    body = res.json()
    session_id = body["session_id"]
    assert body["style_feedback"]["provider"] == "gemini_multimodal"
    assert "w-blazer-1" in body["style_feedback"]["recommended_item_ids"]
    assert "HALLUCINATED-ID-999" not in body["style_feedback"]["recommended_item_ids"]
    assert body["sizing_guidance"]["available"] is True
    assert body["sizing_guidance"]["recommended_sizes"][0]["size"] == "M"
    # Lightweight fallback NEVER fabricates fake confidence scores
    assert body["weights_status"]["inference_mode"] == "lightweight_fallback"
    for item in body["detected_items"]:
        assert item["confidence"] == {}
        assert item["uncertain"] is True

    # 2. User corrects an uncertain garment prediction
    first_id = body["detected_items"][0]["id"]
    patched = client.patch(
        f"/api/v1/fashion/analysis/{session_id}/corrections",
        headers=_user_headers("user-a"),
        json={"corrections": [{"garment_id": first_id, "category": "outerwear", "pattern": "plain"}]},
    )
    assert patched.status_code == 200
    corrected = next(g for g in patched.json()["detected_items"] if g["id"] == first_id)
    assert corrected["category"] == "outerwear"
    assert corrected["uncertain"] is False
    assert corrected["user_corrected"] is True

    # 3. Gemini failure gracefully triggers rule-based fallback AND sizing is disabled without chart
    with patch.dict(os.environ, {"GEMINI_API_KEY": "test-server-only-key"}):
        with patch.object(gemini_advisor, "_call_gemini_multimodal_raw", side_effect=RuntimeError("Gemini 503")):
            res_fb = client.post(
                "/api/v1/fashion/analyze",
                headers=_user_headers("user-a"),
                files={"file": ("outfit2.jpg", jpg, "image/jpeg")},
                data={"wardrobe_items": json.dumps(wardrobe), "user_consent_gemini": "true"},
            )
    assert res_fb.status_code == 200
    fb_body = res_fb.json()
    assert fb_body["style_feedback"]["provider"] == "rule_based_fallback"
    assert fb_body["sizing_guidance"]["available"] is False

    # 4. Permanent deletion removes session, analysis, and private image
    del_res = client.delete(f"/api/v1/fashion/analysis/{session_id}", headers=_user_headers("user-a"))
    assert del_res.status_code == 200
    assert client.get(f"/api/v1/fashion/analysis/{session_id}", headers=_user_headers("user-a")).status_code == 404
    assert client.get(f"/api/v1/fashion/analysis/{session_id}/image", headers=_user_headers("user-a")).status_code == 404
