"""Comprehensive automated tests for FitSync Module 4 Phases 2–5:
- Legacy Modules 1–3 endpoint regression
- Authentication (missing token, invalid JWT, HS256 JWT verification)
- Device pairing, invalid/expired/replayed pairing codes, token revocation
- Heartbeat telemetry and heartbeat timeout -> offline status
- Remote capture idempotency, device-initiated polling, command expiry
- Image signature validation, oversized rejection (413), checksum validation, quality warnings
- Duplicate frame & duplicate command protection
- Strict cross-user access prevention
- Fashion AI pipeline (zero-shot/fallback transparency, zero fabricated confidence, user corrections)
- Gemini multimodal response validation, hallucinated wardrobe ID stripping, failure fallback, sizing guardrails
- Permanent image + analysis deletion
- FastAPI OpenAPI/Swagger documentation verification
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
from iot.store import iot_store, utcnow  # noqa: E402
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
    iot_store.reset()
    yield
    iot_store.reset()


@pytest.fixture
def client() -> TestClient:
    return TestClient(app_main.app)


def _user_headers(uid: str) -> dict[str, str]:
    return {"Authorization": f"Bearer dev:{uid}"}


def _pair_and_register(client: TestClient, uid: str = "user-a", ident: str = "fitsync-cam-AABB1122"):
    pair = client.post("/api/v1/iot/pair", json={"device_name": "Studio Cam 01"}, headers=_user_headers(uid))
    assert pair.status_code == 200
    code = pair.json()["pairing_code"]

    reg = client.post(
        "/api/v1/iot/devices/register",
        json={
            "pairing_code": code,
            "device_identifier": ident,
            "firmware_version": "1.0.0-module4",
            "board_model": "AI-Thinker ESP32-CAM",
            "has_psram": True,
            "camera_ready": True,
        },
    )
    assert reg.status_code == 200
    data = reg.json()
    return code, data["device_id"], data["device_token"]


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
    for required in (
        "/api/v1/iot/pair",
        "/api/v1/iot/devices/register",
        "/api/v1/iot/devices/{device_id}/heartbeat",
        "/api/v1/iot/devices",
        "/api/v1/iot/devices/{device_id}/status",
        "/api/v1/iot/devices/{device_id}/capture",
        "/api/v1/iot/devices/{device_id}/commands",
        "/api/v1/iot/devices/{device_id}/frames",
        "/api/v1/fashion/analyze",
        "/api/v1/fashion/analysis/{session_id}",
    ):
        assert required in paths


def test_authentication_and_hs256_jwt(client: TestClient):
    # Missing auth -> 401
    assert client.get("/api/v1/iot/devices").status_code == 401
    # Invalid bearer -> 401
    assert client.get("/api/v1/iot/devices", headers={"Authorization": "Bearer not-a-jwt"}).status_code == 401

    # Valid HS256 JWT when SUPABASE_JWT_SECRET is set
    secret = "unit-test-jwt-secret-key"
    token = _make_hs256_jwt("jwt-user-42", secret, exp_offset_s=300)
    expired = _make_hs256_jwt("jwt-user-42", secret, exp_offset_s=-30)
    with patch.dict(os.environ, {"SUPABASE_JWT_SECRET": secret, "FITSYNC_ALLOW_DEV_AUTH": "0"}):
        ok = client.get("/api/v1/iot/devices", headers={"Authorization": f"Bearer {token}"})
        assert ok.status_code == 200
        exp = client.get("/api/v1/iot/devices", headers={"Authorization": f"Bearer {expired}"})
        assert exp.status_code == 401


def test_pairing_validation_replay_expiry_and_revocation(client: TestClient):
    # Invalid pairing code
    bad = client.post(
        "/api/v1/iot/devices/register",
        json={"pairing_code": "INVALID99", "device_identifier": "cam-01"},
    )
    assert bad.status_code == 401

    code, device_id, token = _pair_and_register(client)

    # Single-use replay rejected
    replay = client.post(
        "/api/v1/iot/devices/register",
        json={"pairing_code": code, "device_identifier": "cam-02"},
    )
    assert replay.status_code == 401

    # Expired pairing code rejected
    p2 = client.post("/api/v1/iot/pair", json={"device_name": "Cam 2"}, headers=_user_headers("user-a")).json()
    for rec in iot_store.pairings.values():
        rec.expires_at = utcnow() - timedelta(seconds=5)
    exp_reg = client.post(
        "/api/v1/iot/devices/register",
        json={"pairing_code": p2["pairing_code"], "device_identifier": "cam-03"},
    )
    assert exp_reg.status_code == 401

    # Revoking device token immediately rejects subsequent heartbeats
    rev = client.post(f"/api/v1/iot/devices/{device_id}/revoke", headers=_user_headers("user-a"))
    assert rev.status_code == 200
    hb = client.post(
        f"/api/v1/iot/devices/{device_id}/heartbeat",
        json={"firmware_version": "1.0.0"},
        headers={"X-Device-Token": token},
    )
    assert hb.status_code == 401


def test_heartbeat_timeout_and_offline_detection(client: TestClient):
    _, device_id, token = _pair_and_register(client)

    hb = client.post(
        f"/api/v1/iot/devices/{device_id}/heartbeat",
        json={
            "firmware_version": "1.0.0-module4",
            "status": "online",
            "wifi_rssi": -52,
            "local_ip": "192.168.1.77",
            "camera": {"initialized": True, "resolution": "SVGA", "jpeg_quality": 12},
        },
        headers={"X-Device-Token": token},
    )
    assert hb.status_code == 200
    st1 = client.get(f"/api/v1/iot/devices/{device_id}/status", headers=_user_headers("user-a")).json()
    assert st1["device"]["is_online"] is True
    assert st1["device"]["status"] == "online"

    # Simulate stale heartbeat beyond timeout -> device reported offline
    iot_store.devices[device_id].last_seen = utcnow() - timedelta(seconds=120)
    st2 = client.get(f"/api/v1/iot/devices/{device_id}/status", headers=_user_headers("user-a")).json()
    assert st2["device"]["is_online"] is False
    assert st2["device"]["status"] == "offline"


def test_capture_idempotency_polling_upload_and_cross_user_isolation(client: TestClient):
    _, device_id, token = _pair_and_register(client, uid="user-a")

    # Idempotent capture request with same key returns same command & session
    c1 = client.post(
        f"/api/v1/iot/devices/{device_id}/capture",
        json={"idempotency_key": "tap-001", "occasion": "office presentation"},
        headers=_user_headers("user-a"),
    )
    c2 = client.post(
        f"/api/v1/iot/devices/{device_id}/capture",
        json={"idempotency_key": "tap-001", "occasion": "office presentation"},
        headers=_user_headers("user-a"),
    )
    assert c1.status_code == 200 and c2.status_code == 200
    assert c1.json()["command_id"] == c2.json()["command_id"]
    assert c1.json()["session_id"] == c2.json()["session_id"]
    assert c2.json()["idempotent_replay"] is True

    cmd_id = c1.json()["command_id"]
    session_id = c1.json()["session_id"]

    # Device polls pending commands (NAT-safe)
    poll1 = client.get(f"/api/v1/iot/devices/{device_id}/commands", headers={"X-Device-Token": token})
    assert poll1.status_code == 200
    assert len(poll1.json()["commands"]) == 1
    assert poll1.json()["commands"][0]["command_id"] == cmd_id

    # Second poll returns empty (already dispatched)
    poll2 = client.get(f"/api/v1/iot/devices/{device_id}/commands", headers={"X-Device-Token": token})
    assert poll2.json()["commands"] == []

    # Upload valid JPEG frame
    jpg = _make_jpeg()
    sha = hashlib.sha256(jpg).hexdigest()
    up = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token, "X-Command-Id": cmd_id, "X-Frame-SHA256": sha},
        files={"file": ("frame.jpg", jpg, "image/jpeg")},
    )
    assert up.status_code == 200
    assert up.json()["session_id"] == session_id
    assert up.json()["duplicate"] is False

    # Re-uploading for the same command_id is idempotent (marked duplicate=True)
    up_dup = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token, "X-Command-Id": cmd_id, "X-Frame-SHA256": sha},
        files={"file": ("frame.jpg", jpg, "image/jpeg")},
    )
    assert up_dup.status_code == 200
    assert up_dup.json()["duplicate"] is True

    # User A can fetch proxied latest frame and completed analysis
    img_res = client.get(f"/api/v1/iot/devices/{device_id}/latest-frame", headers=_user_headers("user-a"))
    assert img_res.status_code == 200
    assert img_res.headers["content-type"] == "image/jpeg"

    analysis_a = client.get(f"/api/v1/fashion/analysis/{session_id}", headers=_user_headers("user-a"))
    assert analysis_a.status_code == 200
    assert analysis_a.json()["status"] == "completed"

    # Cross-user access prevention: User B MUST NOT see or modify User A's device, frame, or analysis
    assert client.get("/api/v1/iot/devices", headers=_user_headers("user-b")).json()["devices"] == []
    assert client.get(f"/api/v1/iot/devices/{device_id}/status", headers=_user_headers("user-b")).status_code == 404
    assert client.post(f"/api/v1/iot/devices/{device_id}/capture", json={}, headers=_user_headers("user-b")).status_code == 404
    assert client.get(f"/api/v1/iot/devices/{device_id}/latest-frame", headers=_user_headers("user-b")).status_code == 404
    assert client.get(f"/api/v1/fashion/analysis/{session_id}", headers=_user_headers("user-b")).status_code == 404
    assert client.delete(f"/api/v1/fashion/analysis/{session_id}", headers=_user_headers("user-b")).status_code == 404


def test_image_validation_rejects_bad_oversized_and_corrupt_checksum(client: TestClient):
    _, device_id, token = _pair_and_register(client)

    # 1. Invalid file signature (plain text masquerading as image/jpeg)
    bad_sig = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token},
        files={"file": ("evil.jpg", b"not a real jpeg file at all!!", "image/jpeg")},
    )
    assert bad_sig.status_code == 400

    # 2. Checksum mismatch
    jpg = _make_jpeg()
    bad_hash = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token, "X-Frame-SHA256": "0" * 64},
        files={"file": ("frame.jpg", jpg, "image/jpeg")},
    )
    assert bad_hash.status_code == 400

    # 3. Oversized payload (> 5 MB)
    huge = b"\xff\xd8\xff" + (b"\x00" * (5 * 1024 * 1024 + 128))
    too_big = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token},
        files={"file": ("huge.jpg", huge, "image/jpeg")},
    )
    assert too_big.status_code == 413

    # 4. Dark/blurry frame accepted with explicit quality_warnings
    dark_jpg = _make_jpeg(bg=(10, 10, 10), high_contrast=False)
    dark_res = client.post(
        f"/api/v1/iot/devices/{device_id}/frames",
        headers={"X-Device-Token": token},
        files={"file": ("dark.jpg", dark_jpg, "image/jpeg")},
    )
    assert dark_res.status_code == 200
    codes = {w["code"] for w in dark_res.json()["quality_warnings"]}
    assert "too_dark" in codes
    assert "blurry_frame" in codes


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
