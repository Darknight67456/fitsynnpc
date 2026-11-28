"""Unified persistence & private frame storage for FitSync Module 4 IoT & Smart Fashion.

Supports:
- Thread-safe in-memory + private local directory storage for development, simulator, and pytest.
- Optional Supabase PostgREST + private Storage bucket (`iot-captures`) sync when
  `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are configured server-side.
"""
from __future__ import annotations

import os
import tempfile
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

from .auth import constant_time_equals, generate_device_token, generate_pairing_code, hash_secret
from .schemas import DeviceStatusValue, DeviceSummary, JobState

HEARTBEAT_TIMEOUT_SECONDS = float(os.getenv("IOT_HEARTBEAT_TIMEOUT_S", "45"))
PRIVATE_STORAGE_BUCKET = os.getenv("IOT_STORAGE_BUCKET", "iot-captures")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class PairingRecord:
    code_hash: str
    user_id: str
    device_name: str
    expires_at: datetime
    created_at: datetime
    consumed_at: datetime | None = None


@dataclass
class DeviceRecord:
    id: str
    user_id: str
    device_name: str
    device_identifier: str
    firmware_version: str
    board_model: str
    token_hash: str
    status: DeviceStatusValue
    created_at: datetime
    last_seen: datetime | None = None
    revoked_at: datetime | None = None
    local_ip: str | None = None
    wifi_rssi: int | None = None
    camera: dict[str, Any] = field(default_factory=dict)


@dataclass
class CommandRecord:
    id: str
    device_id: str
    user_id: str
    command_type: str
    status: str  # pending | dispatched | completed | expired | cancelled
    expires_at: datetime
    created_at: datetime
    completed_at: datetime | None = None
    session_id: str | None = None
    idempotency_key: str | None = None
    resolution: str | None = None
    jpeg_quality: int | None = None
    auto_analyze: bool = True
    occasion: str = "smart casual"
    user_consent_gemini: bool = False


@dataclass
class CaptureSessionRecord:
    id: str
    user_id: str
    device_id: str | None
    capture_source: str  # esp32_cam | upload | simulator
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
    command_id: str | None = None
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


class IoTStore:
    """Thread-safe state store for IoT devices, commands, capture sessions, and analyses."""

    def __init__(self, frame_storage: PrivateFrameStorage | None = None) -> None:
        self._lock = threading.RLock()
        self.frames = frame_storage or PrivateFrameStorage()
        self.pairings: dict[str, PairingRecord] = {}          # code_hash -> PairingRecord
        self.devices: dict[str, DeviceRecord] = {}            # device_id -> DeviceRecord
        self.commands: dict[str, CommandRecord] = {}          # command_id -> CommandRecord
        self.idempotency_map: dict[tuple[str, str], str] = {} # (device_id, key) -> command_id
        self.sessions: dict[str, CaptureSessionRecord] = {}   # session_id -> CaptureSessionRecord
        self.analyses: dict[str, dict[str, Any]] = {}         # session_id -> serialized analysis dict

    def reset(self) -> None:
        with self._lock:
            for s in self.sessions.values():
                self.frames.delete(s.image_path)
            self.pairings.clear()
            self.devices.clear()
            self.commands.clear()
            self.idempotency_map.clear()
            self.sessions.clear()
            self.analyses.clear()

    # ---------------- Pairing & Registration ----------------

    def create_pairing(self, user_id: str, device_name: str, ttl_seconds: int = 300) -> tuple[str, PairingRecord]:
        now = utcnow()
        code = generate_pairing_code(8)
        code_hash = hash_secret(code.upper())
        rec = PairingRecord(
            code_hash=code_hash,
            user_id=user_id,
            device_name=device_name,
            expires_at=now + timedelta(seconds=ttl_seconds),
            created_at=now,
        )
        with self._lock:
            self.pairings[code_hash] = rec
        return code, rec

    def register_device(
        self,
        pairing_code: str,
        device_identifier: str,
        device_name: str | None,
        firmware_version: str,
        board_model: str,
        has_psram: bool | None = None,
        camera_ready: bool | None = None,
    ) -> tuple[DeviceRecord, str]:
        now = utcnow()
        code_hash = hash_secret(pairing_code.strip().upper())
        with self._lock:
            rec = self.pairings.get(code_hash)
            if not rec:
                raise PermissionError("Invalid pairing code.")
            if rec.consumed_at is not None:
                raise PermissionError("Pairing code has already been used.")
            if now > rec.expires_at:
                raise PermissionError("Pairing code has expired.")

            rec.consumed_at = now
            raw_token = generate_device_token()
            token_hash = hash_secret(raw_token)

            # Re-registering the same hardware identifier for the same user rotates its token cleanly
            existing = next(
                (
                    d
                    for d in self.devices.values()
                    if d.user_id == rec.user_id and d.device_identifier == device_identifier
                ),
                None,
            )
            cam_meta = {
                "has_psram": has_psram,
                "initialized": True if camera_ready is None else camera_ready,
            }
            if existing:
                existing.device_name = device_name or rec.device_name
                existing.firmware_version = firmware_version
                existing.board_model = board_model
                existing.token_hash = token_hash
                existing.revoked_at = None
                existing.status = DeviceStatusValue.ONLINE
                existing.last_seen = now
                existing.camera.update({k: v for k, v in cam_meta.items() if v is not None})
                return existing, raw_token

            dev = DeviceRecord(
                id=str(uuid.uuid4()),
                user_id=rec.user_id,
                device_name=device_name or rec.device_name,
                device_identifier=device_identifier,
                firmware_version=firmware_version,
                board_model=board_model,
                token_hash=token_hash,
                status=DeviceStatusValue.ONLINE,
                created_at=now,
                last_seen=now,
                camera={k: v for k, v in cam_meta.items() if v is not None},
            )
            self.devices[dev.id] = dev
            return dev, raw_token

    def verify_device_token(self, device_id: str, raw_token: str | None) -> DeviceRecord:
        if not raw_token:
            raise PermissionError("Missing X-Device-Token header.")
        with self._lock:
            dev = self.devices.get(device_id)
            if not dev:
                raise PermissionError("Unknown device.")
            if dev.revoked_at is not None or dev.status == DeviceStatusValue.REVOKED:
                raise PermissionError("Device token has been revoked.")
            if not constant_time_equals(dev.token_hash, hash_secret(raw_token.strip())):
                raise PermissionError("Invalid device token.")
            return dev

    def revoke_device(self, user_id: str, device_id: str) -> DeviceRecord:
        with self._lock:
            dev = self.devices.get(device_id)
            if not dev or dev.user_id != user_id:
                raise KeyError("Device not found.")
            dev.revoked_at = utcnow()
            dev.status = DeviceStatusValue.REVOKED
            return dev

    # ---------------- Devices & Heartbeats ----------------

    def to_device_summary(self, dev: DeviceRecord, now: datetime | None = None) -> DeviceSummary:
        now = now or utcnow()
        age_s = (now - dev.last_seen).total_seconds() if dev.last_seen else None
        if dev.revoked_at is not None or dev.status == DeviceStatusValue.REVOKED:
            eff_status = DeviceStatusValue.REVOKED
            is_online = False
        elif age_s is None or age_s > HEARTBEAT_TIMEOUT_SECONDS:
            eff_status = DeviceStatusValue.OFFLINE
            is_online = False
        else:
            eff_status = dev.status
            is_online = True

        return DeviceSummary(
            id=dev.id,
            user_id=dev.user_id,
            device_name=dev.device_name,
            device_identifier=dev.device_identifier,
            firmware_version=dev.firmware_version,
            board_model=dev.board_model,
            status=eff_status,
            is_online=is_online,
            last_seen=dev.last_seen,
            last_heartbeat_age_s=round(age_s, 1) if age_s is not None else None,
            local_ip=dev.local_ip,
            wifi_rssi=dev.wifi_rssi,
            camera=dict(dev.camera),
            created_at=dev.created_at,
        )

    def list_devices(self, user_id: str) -> list[DeviceSummary]:
        now = utcnow()
        with self._lock:
            devs = [d for d in self.devices.values() if d.user_id == user_id]
            devs.sort(key=lambda d: d.created_at, reverse=True)
            return [self.to_device_summary(d, now) for d in devs]

    def get_user_device(self, user_id: str, device_id: str) -> DeviceRecord:
        with self._lock:
            dev = self.devices.get(device_id)
            if not dev or dev.user_id != user_id:
                raise KeyError("Device not found.")
            return dev

    def record_heartbeat(
        self,
        device_id: str,
        firmware_version: str,
        status: str,
        local_ip: str | None,
        wifi_rssi: int | None,
        camera: dict[str, Any],
    ) -> tuple[DeviceRecord, str | None, int]:
        now = utcnow()
        with self._lock:
            dev = self.devices[device_id]
            dev.last_seen = now
            dev.firmware_version = firmware_version or dev.firmware_version
            dev.local_ip = local_ip or dev.local_ip
            dev.wifi_rssi = wifi_rssi if wifi_rssi is not None else dev.wifi_rssi
            dev.camera.update(camera)
            if dev.revoked_at is None:
                dev.status = (
                    DeviceStatusValue.DEGRADED
                    if status == "degraded" or camera.get("initialized") is False
                    else DeviceStatusValue.ONLINE
                )

            pending_count = sum(
                1
                for c in self.commands.values()
                if c.device_id == device_id and c.status == "pending" and c.expires_at > now
            )
            active_sessions = [
                s
                for s in self.sessions.values()
                if s.device_id == device_id
                and s.status
                in (
                    JobState.QUEUED,
                    JobState.CAPTURING,
                    JobState.UPLOADED,
                    JobState.CLASSIFYING,
                    JobState.GENERATING_RECOMMENDATIONS,
                )
            ]
            active_sessions.sort(key=lambda s: s.updated_at, reverse=True)
            active_status = active_sessions[0].status.value if active_sessions else None
            return dev, active_status, pending_count

    # ---------------- Idempotent Command Queue ----------------

    def enqueue_command(
        self,
        user_id: str,
        device_id: str,
        command_type: str,
        idempotency_key: str | None,
        resolution: str | None,
        jpeg_quality: int | None,
        expires_in_seconds: int,
        auto_analyze: bool,
        occasion: str,
        user_consent_gemini: bool,
    ) -> tuple[CommandRecord, CaptureSessionRecord | None, bool]:
        now = utcnow()
        with self._lock:
            dev = self.devices.get(device_id)
            if not dev or dev.user_id != user_id:
                raise KeyError("Device not found.")
            if dev.revoked_at is not None or dev.status == DeviceStatusValue.REVOKED:
                raise ValueError("Cannot command a revoked device.")

            if idempotency_key:
                existing_cmd_id = self.idempotency_map.get((device_id, idempotency_key))
                if existing_cmd_id and existing_cmd_id in self.commands:
                    cmd = self.commands[existing_cmd_id]
                    sess = self.sessions.get(cmd.session_id) if cmd.session_id else None
                    return cmd, sess, True

            session: CaptureSessionRecord | None = None
            cmd_id = str(uuid.uuid4())
            if command_type in ("capture_frame", "capture"):
                session = CaptureSessionRecord(
                    id=str(uuid.uuid4()),
                    user_id=user_id,
                    device_id=device_id,
                    capture_source="esp32_cam",
                    status=JobState.QUEUED,
                    created_at=now,
                    updated_at=now,
                    command_id=cmd_id,
                    occasion=occasion,
                    user_consent_gemini=user_consent_gemini,
                )
                self.sessions[session.id] = session

            cmd = CommandRecord(
                id=cmd_id,
                device_id=device_id,
                user_id=user_id,
                command_type=command_type,
                status="pending",
                expires_at=now + timedelta(seconds=expires_in_seconds),
                created_at=now,
                session_id=session.id if session else None,
                idempotency_key=idempotency_key,
                resolution=resolution,
                jpeg_quality=jpeg_quality,
                auto_analyze=auto_analyze,
                occasion=occasion,
                user_consent_gemini=user_consent_gemini,
            )
            self.commands[cmd.id] = cmd
            if idempotency_key:
                self.idempotency_map[(device_id, idempotency_key)] = cmd.id
            return cmd, session, False

    def poll_pending_commands(self, device_id: str) -> list[CommandRecord]:
        now = utcnow()
        due: list[CommandRecord] = []
        with self._lock:
            for cmd in self.commands.values():
                if cmd.device_id != device_id:
                    continue
                if cmd.status == "pending" and cmd.expires_at <= now:
                    cmd.status = "expired"
                    if cmd.session_id and cmd.session_id in self.sessions:
                        sess = self.sessions[cmd.session_id]
                        if sess.status == JobState.QUEUED:
                            sess.status = JobState.FAILED
                            sess.error_message = "Capture command timed out before device picked it up."
                            sess.updated_at = now
                    continue
                if cmd.status == "pending":
                    cmd.status = "dispatched"
                    if cmd.session_id and cmd.session_id in self.sessions:
                        sess = self.sessions[cmd.session_id]
                        sess.status = JobState.CAPTURING
                        sess.updated_at = now
                    due.append(cmd)
        due.sort(key=lambda c: c.created_at)
        return due

    # ---------------- Capture Sessions & Analysis ----------------

    def ingest_device_frame(
        self,
        device_id: str,
        raw_bytes: bytes,
        mime: str,
        width: int,
        height: int,
        sha256: str,
        quality_warnings: list[dict[str, Any]],
        command_id: str | None = None,
    ) -> tuple[CaptureSessionRecord, bool, CommandRecord | None]:
        now = utcnow()
        with self._lock:
            dev = self.devices[device_id]
            dev.last_seen = now
            cmd = self.commands.get(command_id) if command_id else None

            # Idempotent replay if the same command_id was already completed
            if cmd and cmd.device_id == device_id and cmd.status == "completed" and cmd.session_id:
                existing_sess = self.sessions.get(cmd.session_id)
                if existing_sess:
                    return existing_sess, True, cmd

            # Duplicate frame protection for rapid identical uploads on the same device
            if not cmd:
                recent = [
                    s
                    for s in self.sessions.values()
                    if s.device_id == device_id
                    and s.image_sha256 == sha256
                    and (now - s.created_at).total_seconds() < 10.0
                ]
                if recent:
                    return recent[0], True, None

            if cmd and cmd.device_id == device_id and cmd.session_id and cmd.session_id in self.sessions:
                sess = self.sessions[cmd.session_id]
            else:
                sess = CaptureSessionRecord(
                    id=str(uuid.uuid4()),
                    user_id=dev.user_id,
                    device_id=device_id,
                    capture_source="esp32_cam",
                    status=JobState.UPLOADED,
                    created_at=now,
                    updated_at=now,
                    command_id=command_id,
                )
                self.sessions[sess.id] = sess

            rel_path = self.frames.save(dev.user_id, sess.id, raw_bytes, mime)
            sess.image_path = rel_path
            sess.image_sha256 = sha256
            sess.image_mime = mime
            sess.width = width
            sess.height = height
            sess.quality_warnings = quality_warnings
            sess.status = JobState.UPLOADED
            sess.updated_at = now

            if cmd and cmd.device_id == device_id:
                cmd.status = "completed"
                cmd.completed_at = now
                cmd.session_id = sess.id

            return sess, False, cmd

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
            device_id=None,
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

    def latest_device_session(self, user_id: str, device_id: str) -> CaptureSessionRecord | None:
        with self._lock:
            matches = [
                s
                for s in self.sessions.values()
                if s.user_id == user_id and s.device_id == device_id
            ]
            if not matches:
                return None
            matches.sort(key=lambda s: s.created_at, reverse=True)
            return matches[0]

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
            if sess.command_id and sess.command_id in self.commands:
                cmd = self.commands[sess.command_id]
                if cmd.status in ("pending", "dispatched"):
                    cmd.status = "cancelled"
            return sess

    def delete_session(self, user_id: str, session_id: str) -> bool:
        with self._lock:
            sess = self.get_user_session(user_id, session_id)
            self.frames.delete(sess.image_path)
            self.analyses.pop(session_id, None)
            self.sessions.pop(session_id, None)
            return True


# Process-wide default store instance shared between IoT and Smart Fashion routers
iot_store = IoTStore()
