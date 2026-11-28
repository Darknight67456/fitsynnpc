"""Automated security & persistence tests for server-side LLM & Trend Radar API key settings."""
from __future__ import annotations

import os
import stat
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import main as service_main  # noqa: E402
from smart_fashion import key_config  # noqa: E402

client = TestClient(service_main.app)
AUTH = {"Authorization": "Bearer dev:keys-test-user"}


@pytest.fixture(autouse=True)
def isolated_env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    env_file = tmp_path / ".env"
    monkeypatch.setenv("FITSYNC_ENV_FILE", str(env_file))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("SERPAPI_KEY", raising=False)
    monkeypatch.delenv("FASHN_API_KEY", raising=False)
    monkeypatch.delenv("TRYON_PROVIDER", raising=False)
    monkeypatch.delenv("FITSYNC_ADMIN_KEY", raising=False)
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash")
    yield env_file


def test_01_unauthenticated_rejected():
    assert client.get("/api/v1/fashion/settings/keys").status_code == 401
    assert client.put("/api/v1/fashion/settings/keys", json={"gemini_api_key": "abc"}).status_code == 401
    assert client.post("/api/v1/fashion/settings/keys/test").status_code == 401


def test_02_save_masked_persisted_0600_and_reload(isolated_env_file: Path, monkeypatch: pytest.MonkeyPatch):
    fake_gemini = "AIzaSyExampleKeySecret9876"
    fake_serp = "serp_example_token_5432"
    fake_fashn = "fa-example-secret-key-7788"

    r = client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={
            "gemini_api_key": fake_gemini,
            "gemini_model": "gemini-3.5-flash",
            "serpapi_key": fake_serp,
            "fashn_api_key": fake_fashn,
            "tryon_provider": "auto",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["gemini_configured"] is True
    assert body["gemini_masked"] == "••••9876"
    assert body["gemini_model"] == "gemini-3.5-flash"
    assert body["serpapi_configured"] is True
    assert body["serpapi_masked"] == "••••5432"
    assert body["fashn_configured"] is True
    assert body["fashn_masked"] == "••••7788"
    assert body["tryon_provider"] == "auto"
    # Never echo plaintext secrets in API response
    assert fake_gemini not in r.text
    assert fake_serp not in r.text
    assert fake_fashn not in r.text

    # Persisted to isolated .env with 0600 permissions
    assert isolated_env_file.exists()
    mode = stat.S_IMODE(isolated_env_file.stat().st_mode)
    assert mode == 0o600

    # Auto-loader restores keys cleanly on fresh start
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("SERPAPI_KEY", raising=False)
    monkeypatch.delenv("FASHN_API_KEY", raising=False)
    loaded = key_config.load_service_env(isolated_env_file)
    assert loaded >= 3
    assert os.environ["GEMINI_API_KEY"] == fake_gemini
    assert os.environ["SERPAPI_KEY"] == fake_serp
    assert os.environ["FASHN_API_KEY"] == fake_fashn


def test_03_clear_keys_removes_from_env_and_file(isolated_env_file: Path):
    client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={
            "gemini_api_key": "AIzaSyClearMe1111",
            "serpapi_key": "serp_clear_2222",
            "fashn_api_key": "fa-clear-3333",
        },
    )
    r = client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={
            "clear_gemini_api_key": True,
            "clear_serpapi_key": True,
            "clear_fashn_api_key": True,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["gemini_configured"] is False
    assert body["gemini_masked"] is None
    assert body["serpapi_configured"] is False
    assert body["fashn_configured"] is False
    assert body["fashn_masked"] is None
    text = isolated_env_file.read_text(encoding="utf-8")
    assert "GEMINI_API_KEY" not in text
    assert "SERPAPI_KEY" not in text
    assert "FASHN_API_KEY" not in text


def test_04_newline_injection_and_bad_model_rejected():
    r_inj = client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={"gemini_api_key": "valid_part\nFITSYNC_ADMIN_KEY=hacked"},
    )
    assert r_inj.status_code == 400

    r_model = client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={"gemini_model": "evil-model-xyz"},
    )
    assert r_model.status_code == 422


def test_05_admin_key_enforced_when_configured(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("FITSYNC_ADMIN_KEY", "prod-admin-key-xyz")

    r_status = client.get("/api/v1/fashion/settings/keys", headers=AUTH)
    assert r_status.status_code == 200
    assert r_status.json()["requires_admin_key"] is True

    r_denied = client.put(
        "/api/v1/fashion/settings/keys",
        headers=AUTH,
        json={"gemini_api_key": "AIzaSyBlocked0000"},
    )
    assert r_denied.status_code == 403

    r_ok = client.put(
        "/api/v1/fashion/settings/keys",
        headers={**AUTH, "X-Admin-Key": "prod-admin-key-xyz"},
        json={"gemini_api_key": "AIzaSyAllowed4444"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["gemini_masked"] == "••••4444"


def test_06_test_keys_endpoint_probes_without_leaking_secrets(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyProbeSecret9999")
    monkeypatch.setenv("SERPAPI_KEY", "serp_probe_secret_8888")
    monkeypatch.setenv("FASHN_API_KEY", "fa-probe-secret-7777")

    monkeypatch.setattr(key_config, "_probe_gemini_key", lambda k, m: (True, f"Connected to Gemini ({m})."))
    monkeypatch.setattr(key_config, "_probe_serpapi_key", lambda k: (True, "Connected to SerpApi (240 searches left).", 240))
    monkeypatch.setattr(key_config, "_probe_fashn_key", lambda k: (True, "Connected to FASHN.ai (120 credits available).", 120))

    r = client.post("/api/v1/fashion/settings/keys/test", headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert body["gemini"]["ok"] is True
    assert body["serpapi"]["ok"] is True
    assert body["serpapi"]["searches_left"] == 240
    assert body["fashn"]["ok"] is True
    assert body["fashn"]["credits_left"] == 120
    assert "AIzaSyProbeSecret9999" not in r.text
    assert "serp_probe_secret_8888" not in r.text
    assert "fa-probe-secret-7777" not in r.text
