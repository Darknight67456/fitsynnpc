"""Versioned REST router for FitSync Module 4 IoT Gateway (/api/v1/iot)."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Header, HTTPException, Response, UploadFile

from .auth import AuthenticatedUser, require_user
from .schemas import (
    CaptureCommandRequest,
    CaptureCommandResponse,
    DeviceCommandItem,
    DeviceCommandsPollResponse,
    DeviceListResponse,
    DeviceRegisterRequest,
    DeviceRegisterResponse,
    DeviceStatusResponse,
    FrameUploadResponse,
    HeartbeatRequest,
    HeartbeatResponse,
    PairRequest,
    PairResponse,
)
from .store import IoTStore, iot_store, utcnow
from .validation import ImageValidationError, validate_uploaded_image

# Hook populated by smart_fashion router to run async Fashion AI analysis on uploaded frames
_auto_analyze_hook: Callable[[str], Any] | None = None


def set_auto_analyze_hook(fn: Callable[[str], Any]) -> None:
    global _auto_analyze_hook
    _auto_analyze_hook = fn


def build_iot_router(store: IoTStore = iot_store) -> APIRouter:
    router = APIRouter(prefix="/api/v1/iot", tags=["Module 4 — IoT Devices"])

    @router.post("/pair", response_model=PairResponse)
    def create_pairing_code(
        req: PairRequest,
        user: AuthenticatedUser = Depends(require_user),
    ) -> PairResponse:
        code, rec = store.create_pairing(user.user_id, req.device_name, req.ttl_seconds)
        return PairResponse(
            pairing_code=code,
            device_name=rec.device_name,
            expires_at=rec.expires_at,
            ttl_seconds=req.ttl_seconds,
            instructions=(
                f"Send 'pair {code}' to your ESP32-CAM serial monitor (or pass --pairing-code {code} to "
                f"scripts/device-simulator/simulator.py) before {rec.expires_at.isoformat()}."
            ),
        )

    @router.post("/devices/register", response_model=DeviceRegisterResponse)
    def register_device(req: DeviceRegisterRequest) -> DeviceRegisterResponse:
        try:
            dev, raw_token = store.register_device(
                pairing_code=req.pairing_code,
                device_identifier=req.device_identifier,
                device_name=req.device_name,
                firmware_version=req.firmware_version,
                board_model=req.board_model,
                has_psram=req.has_psram,
                camera_ready=req.camera_ready,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=401, detail=str(exc)) from exc

        return DeviceRegisterResponse(
            device_id=dev.id,
            device_name=dev.device_name,
            device_identifier=dev.device_identifier,
            device_token=raw_token,
            status=dev.status,
            created_at=dev.created_at,
        )

    @router.post("/devices/{device_id}/heartbeat", response_model=HeartbeatResponse)
    def device_heartbeat(
        device_id: str,
        req: HeartbeatRequest,
        x_device_token: str | None = Header(default=None, alias="X-Device-Token"),
    ) -> HeartbeatResponse:
        try:
            store.verify_device_token(device_id, x_device_token)
        except PermissionError as exc:
            raise HTTPException(status_code=401, detail=str(exc)) from exc

        dev, active_job_status, pending_count = store.record_heartbeat(
            device_id=device_id,
            firmware_version=req.firmware_version,
            status=req.status,
            local_ip=req.local_ip,
            wifi_rssi=req.wifi_rssi,
            camera=req.camera.model_dump(),
        )
        return HeartbeatResponse(
            ok=True,
            device_id=dev.id,
            status=dev.status,
            server_time=utcnow(),
            active_job_status=active_job_status,
            pending_commands_count=pending_count,
        )

    @router.get("/devices", response_model=DeviceListResponse)
    def list_devices(user: AuthenticatedUser = Depends(require_user)) -> DeviceListResponse:
        return DeviceListResponse(devices=store.list_devices(user.user_id))

    @router.get("/devices/{device_id}/status", response_model=DeviceStatusResponse)
    def get_device_status(
        device_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> DeviceStatusResponse:
        try:
            dev = store.get_user_device(user.user_id, device_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Device not found.") from exc

        summary = store.to_device_summary(dev)
        latest = store.latest_device_session(user.user_id, device_id)
        now = utcnow()
        pending_count = sum(
            1
            for c in store.commands.values()
            if c.device_id == device_id and c.status == "pending" and c.expires_at > now
        )
        return DeviceStatusResponse(
            device=summary,
            latest_session_id=latest.id if latest else None,
            latest_session_status=latest.status if latest else None,
            has_latest_frame=bool(latest and latest.image_path),
            pending_commands=pending_count,
        )

    @router.post("/devices/{device_id}/revoke")
    def revoke_device(
        device_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> dict[str, Any]:
        try:
            dev = store.revoke_device(user.user_id, device_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Device not found.") from exc
        return {"ok": True, "device_id": dev.id, "status": dev.status.value}

    @router.post("/devices/{device_id}/capture", response_model=CaptureCommandResponse)
    def request_remote_capture(
        device_id: str,
        req: CaptureCommandRequest = CaptureCommandRequest(),
        x_idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
        user: AuthenticatedUser = Depends(require_user),
    ) -> CaptureCommandResponse:
        idem_key = req.idempotency_key or x_idempotency_key
        try:
            cmd, sess, replay = store.enqueue_command(
                user_id=user.user_id,
                device_id=device_id,
                command_type=req.command_type,
                idempotency_key=idem_key,
                resolution=req.resolution,
                jpeg_quality=req.jpeg_quality,
                expires_in_seconds=req.expires_in_seconds,
                auto_analyze=req.auto_analyze,
                occasion=req.occasion,
                user_consent_gemini=req.user_consent_gemini,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Device not found.") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        return CaptureCommandResponse(
            command_id=cmd.id,
            session_id=sess.id if sess else None,
            device_id=device_id,
            command_type=cmd.command_type,
            status=cmd.status,
            job_status=sess.status if sess else None,
            expires_at=cmd.expires_at,
            idempotent_replay=replay,
        )

    @router.get("/devices/{device_id}/commands", response_model=DeviceCommandsPollResponse)
    def poll_device_commands(
        device_id: str,
        x_device_token: str | None = Header(default=None, alias="X-Device-Token"),
    ) -> DeviceCommandsPollResponse:
        try:
            store.verify_device_token(device_id, x_device_token)
        except PermissionError as exc:
            raise HTTPException(status_code=401, detail=str(exc)) from exc

        cmds = store.poll_pending_commands(device_id)
        return DeviceCommandsPollResponse(
            device_id=device_id,
            commands=[
                DeviceCommandItem(
                    id=c.id,
                    command_id=c.id,
                    command_type=c.command_type,
                    session_id=c.session_id,
                    resolution=c.resolution,
                    jpeg_quality=c.jpeg_quality,
                    expires_at=c.expires_at,
                )
                for c in cmds
            ],
        )

    @router.post("/devices/{device_id}/frames", response_model=FrameUploadResponse)
    async def upload_device_frame(
        device_id: str,
        background_tasks: BackgroundTasks,
        file: UploadFile = File(...),
        command_id: str | None = Form(default=None),
        sha256: str | None = Form(default=None),
        x_device_token: str | None = Header(default=None, alias="X-Device-Token"),
        x_command_id: str | None = Header(default=None, alias="X-Command-Id"),
        x_frame_sha256: str | None = Header(default=None, alias="X-Frame-SHA256"),
    ) -> FrameUploadResponse:
        try:
            store.verify_device_token(device_id, x_device_token)
        except PermissionError as exc:
            raise HTTPException(status_code=401, detail=str(exc)) from exc

        raw = await file.read()
        expected_hash = sha256 or x_frame_sha256
        try:
            validated = validate_uploaded_image(raw, expected_sha256=expected_hash)
        except ImageValidationError as exc:
            status_code = 413 if "exceeds maximum allowed" in str(exc) else 400
            raise HTTPException(status_code=status_code, detail=str(exc)) from exc

        effective_cmd_id = command_id or x_command_id
        sess, is_dup, cmd = store.ingest_device_frame(
            device_id=device_id,
            raw_bytes=validated.raw_bytes,
            mime=validated.mime_type,
            width=validated.width,
            height=validated.height,
            sha256=validated.sha256,
            quality_warnings=[w.model_dump() for w in validated.quality_warnings],
            command_id=effective_cmd_id,
        )

        # Trigger asynchronous Fashion AI classification in background (never blocks ESP32 upload!)
        if not is_dup and _auto_analyze_hook is not None and (cmd is None or cmd.auto_analyze):
            background_tasks.add_task(_auto_analyze_hook, sess.id)

        return FrameUploadResponse(
            ok=True,
            session_id=sess.id,
            device_id=device_id,
            command_id=effective_cmd_id,
            status=sess.status,
            image_sha256=validated.sha256,
            width=validated.width,
            height=validated.height,
            size_bytes=len(validated.raw_bytes),
            duplicate=is_dup,
            quality_warnings=validated.quality_warnings,
            created_at=sess.created_at,
        )

    @router.get("/devices/{device_id}/latest-frame")
    def get_latest_frame_proxied(
        device_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> Response:
        """Authenticated HTTPS-safe latest-frame preview (avoids exposing ESP32 LAN IP publicly)."""
        try:
            store.get_user_device(user.user_id, device_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Device not found.") from exc

        latest = store.latest_device_session(user.user_id, device_id)
        if not latest or not latest.image_path:
            raise HTTPException(status_code=404, detail="No captured frame available for this device yet.")
        raw = store.frames.load(latest.image_path)
        if not raw:
            raise HTTPException(status_code=404, detail="Captured image file is no longer available.")
        return Response(
            content=raw,
            media_type=latest.image_mime,
            headers={
                "Cache-Control": "no-store",
                "X-Session-Id": latest.id,
                "X-Session-Status": latest.status.value,
            },
        )

    return router
