"""Server-side API key configuration manager for FitSync Gaya (Gemini), Trend Radar (SerpApi), and FASHN.ai Try-On.

Security guarantees:
1. Only an explicit allowlist of keys (`GEMINI_API_KEY`, `GEMINI_MODEL`, `SERPAPI_KEY`, `FASHN_API_KEY`, `TRYON_PROVIDER`) can be written.
2. Secrets are stored ONLY server-side in git-ignored `ai/service/.env` (chmod 0600) and `os.environ`,
   NEVER in browser storage or returned in plaintext API responses (masked last-4 only).
3. Values containing newlines or NUL bytes are rejected to prevent `.env` injection.
4. When `FITSYNC_ADMIN_KEY` is configured on the server, mutations require a matching `X-Admin-Key` header.
"""
from __future__ import annotations

import hmac
import os
from pathlib import Path
from typing import Literal

import requests
from pydantic import BaseModel, Field

from .gemini_advisor import GEMINI_MODEL_DEFAULT

ALLOWED_GEMINI_MODELS: tuple[str, ...] = (
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
)

GeminiModelLiteral = Literal[
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
]

TryOnProviderLiteral = Literal["auto", "catvton", "fashn"]

DEFAULT_SERVICE_ENV_PATH = Path(__file__).resolve().parents[1] / ".env"


class ApiKeysStatusResponse(BaseModel):
    gemini_configured: bool
    gemini_masked: str | None = None
    gemini_model: str = GEMINI_MODEL_DEFAULT
    available_gemini_models: list[str] = Field(default_factory=lambda: list(ALLOWED_GEMINI_MODELS))
    serpapi_configured: bool
    serpapi_masked: str | None = None
    fashn_configured: bool = False
    fashn_masked: str | None = None
    tryon_provider: str = "auto"
    requires_admin_key: bool = False
    trends_refreshed: bool = False


class UpdateApiKeysRequest(BaseModel):
    gemini_api_key: str | None = Field(default=None, max_length=256)
    clear_gemini_api_key: bool = False
    gemini_model: GeminiModelLiteral | None = None
    serpapi_key: str | None = Field(default=None, max_length=256)
    clear_serpapi_key: bool = False
    fashn_api_key: str | None = Field(default=None, max_length=256)
    clear_fashn_api_key: bool = False
    tryon_provider: TryOnProviderLiteral | None = None
    refresh_trends: bool = False


class ProviderTestResult(BaseModel):
    configured: bool
    ok: bool
    message: str
    searches_left: int | None = None
    credits_left: int | None = None


class ApiKeysTestResponse(BaseModel):
    gemini: ProviderTestResult
    serpapi: ProviderTestResult
    fashn: ProviderTestResult


def mask_secret(value: str | None) -> str | None:
    """Return masked suffix (e.g. '••••a1b2') and never expose the full secret."""
    raw = (value or "").strip()
    if not raw:
        return None
    if len(raw) <= 6:
        return "••••"
    return f"••••{raw[-4:]}"


def _validate_env_value(name: str, value: str) -> str:
    cleaned = value.strip()
    if any(ch in cleaned for ch in ("\n", "\r", "\x00")):
        raise ValueError(f"{name} contains invalid control characters.")
    return cleaned


def load_service_env(env_path: Path | None = None, override: bool = False) -> int:
    """Load KEY=VALUE pairs from git-ignored `ai/service/.env` using stdlib only."""
    path = env_path or Path(os.getenv("FITSYNC_ENV_FILE", str(DEFAULT_SERVICE_ENV_PATH)))
    if not path.exists() or not path.is_file():
        return 0
    loaded = 0
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, val = stripped.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
                val = val[1:-1]
            if not key:
                continue
            if override or not os.environ.get(key):
                os.environ[key] = val
                loaded += 1
    except Exception:
        return loaded
    return loaded


def _write_env_updates(updates: dict[str, str | None], env_path: Path | None = None) -> None:
    """Persist allowlisted key updates to `ai/service/.env` with 0600 permissions."""
    path = env_path or Path(os.getenv("FITSYNC_ENV_FILE", str(DEFAULT_SERVICE_ENV_PATH)))
    path.parent.mkdir(parents=True, exist_ok=True)

    existing_lines: list[str] = []
    if path.exists():
        existing_lines = path.read_text(encoding="utf-8").splitlines()

    remaining = dict(updates)
    new_lines: list[str] = []
    for line in existing_lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            new_lines.append(line)
            continue
        k = stripped.split("=", 1)[0].strip()
        if k in remaining:
            val = remaining.pop(k)
            if val is not None:
                new_lines.append(f"{k}={val}")
            # If val is None, drop the line (key cleared)
        else:
            new_lines.append(line)

    for k, val in remaining.items():
        if val is not None:
            new_lines.append(f"{k}={val}")

    content = "\n".join(new_lines).rstrip("\n") + ("\n" if new_lines else "")
    path.write_text(content, encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def requires_admin_key_for_write() -> bool:
    return bool(os.getenv("FITSYNC_ADMIN_KEY", "").strip())


def verify_admin_key_if_required(x_admin_key: str | None) -> bool:
    expected = os.getenv("FITSYNC_ADMIN_KEY", "").strip()
    if not expected:
        return True
    if not x_admin_key:
        return False
    return hmac.compare_digest(x_admin_key.strip(), expected)


def get_api_keys_status(trends_refreshed: bool = False) -> ApiKeysStatusResponse:
    gemini_raw = os.getenv("GEMINI_API_KEY", "").strip()
    serp_raw = os.getenv("SERPAPI_KEY", "").strip()
    fashn_raw = os.getenv("FASHN_API_KEY", "").strip()
    model = os.getenv("GEMINI_MODEL", GEMINI_MODEL_DEFAULT).strip() or GEMINI_MODEL_DEFAULT
    provider = os.getenv("TRYON_PROVIDER", "auto").strip().lower()
    if provider not in ("auto", "catvton", "fashn"):
        provider = "auto"
    return ApiKeysStatusResponse(
        gemini_configured=bool(gemini_raw),
        gemini_masked=mask_secret(gemini_raw),
        gemini_model=model,
        serpapi_configured=bool(serp_raw),
        serpapi_masked=mask_secret(serp_raw),
        fashn_configured=bool(fashn_raw),
        fashn_masked=mask_secret(fashn_raw),
        tryon_provider=provider,
        requires_admin_key=requires_admin_key_for_write(),
        trends_refreshed=trends_refreshed,
    )


def update_api_keys(
    req: UpdateApiKeysRequest,
    env_path: Path | None = None,
) -> ApiKeysStatusResponse:
    """Validate, apply to process env, and persist allowlisted API key settings."""
    updates: dict[str, str | None] = {}

    if req.clear_gemini_api_key:
        updates["GEMINI_API_KEY"] = None
        os.environ.pop("GEMINI_API_KEY", None)
    elif req.gemini_api_key is not None and req.gemini_api_key.strip():
        val = _validate_env_value("GEMINI_API_KEY", req.gemini_api_key)
        updates["GEMINI_API_KEY"] = val
        os.environ["GEMINI_API_KEY"] = val

    if req.gemini_model is not None:
        model_val = _validate_env_value("GEMINI_MODEL", req.gemini_model)
        updates["GEMINI_MODEL"] = model_val
        os.environ["GEMINI_MODEL"] = model_val

    if req.clear_serpapi_key:
        updates["SERPAPI_KEY"] = None
        os.environ.pop("SERPAPI_KEY", None)
    elif req.serpapi_key is not None and req.serpapi_key.strip():
        val = _validate_env_value("SERPAPI_KEY", req.serpapi_key)
        updates["SERPAPI_KEY"] = val
        os.environ["SERPAPI_KEY"] = val

    if req.clear_fashn_api_key:
        updates["FASHN_API_KEY"] = None
        os.environ.pop("FASHN_API_KEY", None)
    elif req.fashn_api_key is not None and req.fashn_api_key.strip():
        val = _validate_env_value("FASHN_API_KEY", req.fashn_api_key)
        updates["FASHN_API_KEY"] = val
        os.environ["FASHN_API_KEY"] = val

    if req.tryon_provider is not None:
        prov_val = _validate_env_value("TRYON_PROVIDER", req.tryon_provider)
        updates["TRYON_PROVIDER"] = prov_val
        os.environ["TRYON_PROVIDER"] = prov_val

    if updates:
        _write_env_updates(updates, env_path=env_path)

    return get_api_keys_status()


def _probe_gemini_key(api_key: str, model_name: str) -> tuple[bool, str]:
    """Lightweight connectivity probe for Gemini API key & active model (isolated for mocking)."""
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=15000))
    resp = client.models.generate_content(
        model=model_name,
        contents="Reply with OK",
        config=types.GenerateContentConfig(max_output_tokens=16, temperature=0.0),
    )
    if resp and getattr(resp, "text", None) is not None:
        return True, f"Connected to Gemini ({model_name})."
    return True, f"Connected to Gemini ({model_name})."


def _probe_serpapi_key(api_key: str) -> tuple[bool, str, int | None]:
    """Check SerpApi account endpoint (uses 0 searches from monthly quota)."""
    resp = requests.get(
        "https://serpapi.com/account.json",
        params={"api_key": api_key},
        timeout=8,
    )
    if resp.status_code != 200:
        return False, f"SerpApi returned HTTP {resp.status_code}.", None
    data = resp.json()
    if data.get("error"):
        return False, str(data["error"]), None
    left = data.get("plan_searches_left")
    left_int = int(left) if isinstance(left, (int, float)) else None
    msg = (
        f"Connected to SerpApi ({left_int} searches left this month)."
        if left_int is not None
        else "Connected to SerpApi."
    )
    return True, msg, left_int


def _probe_fashn_key(api_key: str) -> tuple[bool, str, int | None]:
    """Check FASHN.ai /v1/credits endpoint (costs 0 credits)."""
    from tryon.providers.fashn import check_fashn_credits

    info = check_fashn_credits(api_key)
    return bool(info.get("ok")), str(info.get("message") or ""), info.get("total_credits")


def test_configured_api_keys() -> ApiKeysTestResponse:
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    gemini_model = os.getenv("GEMINI_MODEL", GEMINI_MODEL_DEFAULT).strip() or GEMINI_MODEL_DEFAULT
    if not gemini_key:
        gemini_res = ProviderTestResult(configured=False, ok=False, message="GEMINI_API_KEY is not set.")
    else:
        try:
            ok, msg = _probe_gemini_key(gemini_key, gemini_model)
            gemini_res = ProviderTestResult(configured=True, ok=ok, message=msg)
        except Exception as exc:
            gemini_res = ProviderTestResult(
                configured=True,
                ok=False,
                message=f"Gemini check failed: {type(exc).__name__}",
            )

    serp_key = os.getenv("SERPAPI_KEY", "").strip()
    if not serp_key:
        serp_res = ProviderTestResult(configured=False, ok=False, message="SERPAPI_KEY is not set.")
    else:
        try:
            ok, msg, left = _probe_serpapi_key(serp_key)
            serp_res = ProviderTestResult(configured=True, ok=ok, message=msg, searches_left=left)
        except Exception as exc:
            serp_res = ProviderTestResult(
                configured=True,
                ok=False,
                message=f"SerpApi check failed: {type(exc).__name__}",
            )

    fashn_key = os.getenv("FASHN_API_KEY", "").strip()
    if not fashn_key:
        fashn_res = ProviderTestResult(configured=False, ok=False, message="FASHN_API_KEY is not set.")
    else:
        try:
            ok, msg, credits_left = _probe_fashn_key(fashn_key)
            fashn_res = ProviderTestResult(configured=True, ok=ok, message=msg, credits_left=credits_left)
        except Exception as exc:
            fashn_res = ProviderTestResult(
                configured=True,
                ok=False,
                message=f"FASHN check failed: {type(exc).__name__}",
            )

    return ApiKeysTestResponse(gemini=gemini_res, serpapi=serp_res, fashn=fashn_res)
