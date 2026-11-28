"""Authentication and token security for FitSync Module 4 IoT & Smart Fashion APIs.

Design:
- Users authenticate with a Supabase JWT (`Authorization: Bearer <token>`).
  Verification order:
    1. If SUPABASE_URL + SUPABASE_ANON_KEY are configured, verify via Supabase Auth `/auth/v1/user`.
    2. If SUPABASE_JWT_SECRET is configured, verify HS256 JWT signature + exp locally (stdlib HMAC).
    3. ONLY when `FITSYNC_ALLOW_DEV_AUTH=1` (local dev / automated tests), accept `dev:<user_id>` tokens
       or `X-Dev-User-Id` header so tests can exercise multi-user isolation without live Supabase.
- ESP32-CAM devices authenticate with a high-entropy scoped `X-Device-Token`.
  Only the SHA-256 hash is stored server-side; revocation immediately rejects the device.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass

import requests
from fastapi import Header, HTTPException

PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # omits O/0/I/1 to avoid typing errors


def hash_secret(raw: str) -> str:
    """Return SHA-256 hex digest of a pairing code or device token."""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def generate_pairing_code(length: int = 8) -> str:
    return "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(length))


def generate_device_token() -> str:
    return f"fsd_{secrets.token_urlsafe(32)}"


def _b64url_decode(segment: str) -> bytes:
    pad = "=" * ((4 - len(segment) % 4) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def verify_hs256_jwt(token: str, secret: str) -> dict | None:
    """Verify a standard HS256 JWT (header.payload.signature) using stdlib HMAC."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64))
        if header.get("alg") != "HS256":
            return None
        expected_sig = hmac.new(
            secret.encode("utf-8"),
            f"{header_b64}.{payload_b64}".encode("ascii"),
            hashlib.sha256,
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64))
        exp = payload.get("exp")
        if exp is not None and float(exp) < time.time():
            return None
        return payload
    except Exception:
        return None


def verify_supabase_token_remote(token: str) -> str | None:
    """Ask Supabase Auth `/auth/v1/user` to validate a bearer JWT (works with HS256 & RS256/ES256)."""
    supa_url = os.getenv("SUPABASE_URL", "").rstrip("/")
    supa_key = os.getenv("SUPABASE_ANON_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    if not supa_url or not supa_key:
        return None
    try:
        resp = requests.get(
            f"{supa_url}/auth/v1/user",
            headers={"Authorization": f"Bearer {token}", "apikey": supa_key},
            timeout=5,
        )
        if resp.status_code == 200:
            data = resp.json()
            return str(data["id"]) if data.get("id") else None
    except Exception:
        return None
    return None


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    auth_mode: str


def require_user(
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_dev_user_id: str | None = Header(default=None, alias="X-Dev-User-Id"),
) -> AuthenticatedUser:
    """FastAPI dependency enforcing authenticated Supabase user identity."""
    allow_dev = os.getenv("FITSYNC_ALLOW_DEV_AUTH", "0") == "1"

    token = ""
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()

    if token:
        # 1. Explicit local/test dev token (`Bearer dev:<user_id>`)
        if allow_dev and token.startswith("dev:") and len(token) > 4:
            return AuthenticatedUser(user_id=token[4:].strip(), auth_mode="dev_bearer")

        # 2. Local HS256 JWT verification via SUPABASE_JWT_SECRET
        jwt_secret = os.getenv("SUPABASE_JWT_SECRET", "")
        if jwt_secret:
            payload = verify_hs256_jwt(token, jwt_secret)
            if payload and payload.get("sub"):
                return AuthenticatedUser(user_id=str(payload["sub"]), auth_mode="supabase_jwt")

        # 3. Remote Supabase Auth introspection
        remote_uid = verify_supabase_token_remote(token)
        if remote_uid:
            return AuthenticatedUser(user_id=remote_uid, auth_mode="supabase_auth_api")

        raise HTTPException(status_code=401, detail="Invalid or expired user authentication token.")

    if allow_dev and x_dev_user_id and x_dev_user_id.strip():
        return AuthenticatedUser(user_id=x_dev_user_id.strip(), auth_mode="dev_header")

    raise HTTPException(status_code=401, detail="Authentication required. Provide Authorization: Bearer <token>.")
