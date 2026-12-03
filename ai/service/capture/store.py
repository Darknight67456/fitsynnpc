"""Capture sessions, analyses and private photo storage for FitSync Smart Fashion.

Supports:
- Thread-safe in-memory + private local directory storage for development and pytest.
- Optional Supabase PostgREST + private Storage bucket (`iot-captures`) sync when
  `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are configured server-side.
"""
from __future__ import annotations

import os
import tempfile
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from .schemas import JobState

PRIVATE_STORAGE_BUCKET = os.getenv("IOT_STORAGE_BUCKET", "iot-captures")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class CaptureSessionRecord:
    id: str
    user_id: str
    capture_source: str  # upload | webcam
    status: JobState
    created_at: datetime
    updated_at: datetime
    image_path: str | None = None
    image_sha256: str | None = None
    image_mime: str = "image/jpeg"
    width: int | None = None
    height: int | None = None
    quality_warnings: list[dict[str, Any]] = field(default_factory=list)
    error_message: str | None = None
    occasion: str = "smart casual"
    user_consent_gemini: bool = False


class PrivateFrameStorage:
    """Stores approved capture images privately (local disk + optional Supabase private bucket)."""

    def __init__(self, base_dir: str | None = None) -> None:
        default_dir = os.getenv("IOT_LOCAL_FRAME_DIR") or os.path.join(
            tempfile.gettempdir(), "fitsync_private_captures"
        )
        self.base_dir = Path(base_dir or default_dir)
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.supabase_url = os.getenv("SUPABASE_URL", "").rstrip("/")
        self.service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")

    def _safe_local_path(self, rel_path: str) -> Path:
        target = (self.base_dir / rel_path).resolve()
        if not str(target).startswith(str(self.base_dir.resolve())):
            raise ValueError("Invalid storage path.")
        return target

    def save(self, user_id: str, session_id: str, raw: bytes, mime: str = "image/jpeg") -> str:
        ext = "jpg" if "jpeg" in mime else "png" if "png" in mime else "webp"
        rel_path = f"{user_id}/{session_id}.{ext}"
        local = self._safe_local_path(rel_path)
        local.parent.mkdir(parents=True, exist_ok=True)
        local.write_bytes(raw)

        # Best-effort upload to Supabase private bucket when server credentials exist
        if self.supabase_url and self.service_key:
            try:
                requests.post(
                    f"{self.supabase_url}/storage/v1/object/{PRIVATE_STORAGE_BUCKET}/{rel_path}",
                    headers={
                        "Authorization": f"Bearer {self.service_key}",
                        "apikey": self.service_key,
                        "Content-Type": mime,
                        "x-upsert": "true",
                    },
                    data=raw,
                    timeout=10,
                )
            except Exception:
                pass
        return rel_path

    def load(self, rel_path: str) -> bytes | None:
        if not rel_path:
            return None
        local = self._safe_local_path(rel_path)
        if local.exists():
            return local.read_bytes()
        if self.supabase_url and self.service_key:
            try:
                resp = requests.get(
                    f"{self.supabase_url}/storage/v1/object/authenticated/{PRIVATE_STORAGE_BUCKET}/{rel_path}",
                    headers={
                        "Authorization": f"Bearer {self.service_key}",
                        "apikey": self.service_key,
                    },
                    timeout=10,
                )
                if resp.status_code == 200:
                    return resp.content
            except Exception:
                return None
        return None

    def delete(self, rel_path: str | None) -> bool:
        if not rel_path:
            return False
        removed = False
        try:
            local = self._safe_local_path(rel_path)
            if local.exists():
                local.unlink()
                removed = True
        except Exception:
            pass

        if self.supabase_url and self.service_key:
            try:
                requests.delete(
                    f"{self.supabase_url}/storage/v1/object/{PRIVATE_STORAGE_BUCKET}/{rel_path}",
                    headers={
                        "Authorization": f"Bearer {self.service_key}",
                        "apikey": self.service_key,
                    },
                    timeout=8,
                )
            except Exception:
                pass
        return removed

    def create_signed_url(self, rel_path: str | None, expires_in: int = 300) -> str | None:
        """Create short-lived signed URL from Supabase private bucket when available."""
        if not rel_path or not self.supabase_url or not self.service_key:
            return None
        try:
            resp = requests.post(
                f"{self.supabase_url}/storage/v1/object/sign/{PRIVATE_STORAGE_BUCKET}/{rel_path}",
                headers={
                    "Authorization": f"Bearer {self.service_key}",
                    "apikey": self.service_key,
                    "Content-Type": "application/json",
                },
                json={"expiresIn": expires_in},
                timeout=6,
            )
            if resp.status_code == 200:
                signed = resp.json().get("signedURL")
                if signed:
                    return f"{self.supabase_url}/storage/v1{signed}"
        except Exception:
            return None
        return None


class CaptureStore:
    """Thread-safe state store for capture sessions and their analyses."""

    def __init__(self, frame_storage: PrivateFrameStorage | None = None) -> None:
        self._lock = threading.RLock()
        self.frames = frame_storage or PrivateFrameStorage()
        self.sessions: dict[str, CaptureSessionRecord] = {}   # session_id -> CaptureSessionRecord
        self.analyses: dict[str, dict[str, Any]] = {}         # session_id -> serialized analysis dict

    def reset(self) -> None:
        with self._lock:
            for s in self.sessions.values():
                self.frames.delete(s.image_path)
            self.sessions.clear()
            self.analyses.clear()

    def create_direct_session(
        self,
        user_id: str,
        raw_bytes: bytes,
        mime: str,
        width: int,
        height: int,
        sha256: str,
        quality_warnings: list[dict[str, Any]],
        occasion: str = "smart casual",
        user_consent_gemini: bool = False,
        capture_source: str = "upload",
    ) -> CaptureSessionRecord:
        now = utcnow()
        sid = str(uuid.uuid4())
        rel_path = self.frames.save(user_id, sid, raw_bytes, mime)
        sess = CaptureSessionRecord(
            id=sid,
            user_id=user_id,
            capture_source=capture_source,
            status=JobState.UPLOADED,
            created_at=now,
            updated_at=now,
            image_path=rel_path,
            image_sha256=sha256,
            image_mime=mime,
            width=width,
            height=height,
            quality_warnings=quality_warnings,
            occasion=occasion,
            user_consent_gemini=user_consent_gemini,
        )
        with self._lock:
            self.sessions[sid] = sess
        return sess

    def get_user_session(self, user_id: str, session_id: str) -> CaptureSessionRecord:
        with self._lock:
            sess = self.sessions.get(session_id)
            if not sess or sess.user_id != user_id:
                raise KeyError("Session not found.")
            return sess

    def update_session_status(
        self,
        session_id: str,
        status: JobState,
        error_message: str | None = None,
    ) -> None:
        with self._lock:
            sess = self.sessions.get(session_id)
            if not sess:
                return
            if sess.status == JobState.CANCELLED and status != JobState.CANCELLED:
                return
            sess.status = status
            sess.updated_at = utcnow()
            if error_message is not None:
                sess.error_message = error_message

    def save_analysis(self, session_id: str, analysis_dict: dict[str, Any]) -> None:
        with self._lock:
            self.analyses[session_id] = analysis_dict

    def get_analysis(self, user_id: str, session_id: str) -> tuple[CaptureSessionRecord, dict[str, Any] | None]:
        with self._lock:
            sess = self.get_user_session(user_id, session_id)
            return sess, self.analyses.get(session_id)

    def list_user_sessions(self, user_id: str, limit: int = 20) -> list[CaptureSessionRecord]:
        with self._lock:
            rows = [s for s in self.sessions.values() if s.user_id == user_id]
            rows.sort(key=lambda s: s.created_at, reverse=True)
            return rows[:limit]

    def cancel_session(self, user_id: str, session_id: str) -> CaptureSessionRecord:
        with self._lock:
            sess = self.get_user_session(user_id, session_id)
            if sess.status in (JobState.COMPLETED, JobState.FAILED):
                return sess
            sess.status = JobState.CANCELLED
            sess.updated_at = utcnow()
            return sess

    def delete_session(self, user_id: str, session_id: str) -> bool:
        with self._lock:
            sess = self.get_user_session(user_id, session_id)
            self.frames.delete(sess.image_path)
            self.analyses.pop(session_id, None)
            self.sessions.pop(session_id, None)
            return True


# Process-wide store shared by the Smart Fashion, try-on and chat routers
capture_store = CaptureStore()
