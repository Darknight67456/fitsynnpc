"""Pydantic v2 request and response schemas for FitSync Module 4 IoT Gateway."""
from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class JobState(str, Enum):
    QUEUED = "queued"
    CAPTURING = "capturing"
    UPLOADED = "uploaded"
    CLASSIFYING = "classifying"
    GENERATING_RECOMMENDATIONS = "generating_recommendations"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class DeviceStatusValue(str, Enum):
    ONLINE = "online"
    DEGRADED = "degraded"
    OFFLINE = "offline"
    REVOKED = "revoked"


class PairRequest(BaseModel):
    device_name: str = Field(default="FitSync Fitting Room Cam", min_length=1, max_length=80)
    ttl_seconds: int = Field(default=300, ge=60, le=900)


class PairResponse(BaseModel):
    pairing_code: str
    device_name: str
    expires_at: datetime
    ttl_seconds: int
    instructions: str


class DeviceRegisterRequest(BaseModel):
    pairing_code: str = Field(..., min_length=4, max_length=32)
    device_identifier: str = Field(..., min_length=4, max_length=128)
    device_name: str | None = Field(default=None, max_length=80)
    firmware_version: str = Field(default="unknown", max_length=48)
    board_model: str = Field(default="unknown", max_length=80)
    has_psram: bool | None = None
    camera_ready: bool | None = None


class DeviceRegisterResponse(BaseModel):
    device_id: str
    device_name: str
    device_identifier: str
    device_token: str = Field(
        ...,
        description="Scoped device bearer token returned ONCE. Store in ESP32 NVS; never embed Supabase service keys.",
    )
    status: DeviceStatusValue
    created_at: datetime


class CameraTelemetry(BaseModel):
    initialized: bool = True
    sensor_pid: int | None = None
    resolution: str = "SVGA"
    jpeg_quality: int = Field(default=12, ge=1, le=63)
    consecutive_failures: int = Field(default=0, ge=0)
    last_error: str | None = None


class HeartbeatRequest(BaseModel):
    firmware_version: str = Field(default="unknown", max_length=48)
    status: str = Field(default="online", max_length=24)
    led_state: str = Field(default="green", max_length=24)
    uptime_ms: int = Field(default=0, ge=0)
    wifi_rssi: int | None = None
    local_ip: str | None = Field(default=None, max_length=64)
    free_heap_bytes: int | None = Field(default=None, ge=0)
    free_psram_bytes: int | None = Field(default=None, ge=0)
    camera: CameraTelemetry = Field(default_factory=CameraTelemetry)


class HeartbeatResponse(BaseModel):
    ok: bool = True
    device_id: str
    status: DeviceStatusValue
    server_time: datetime
    active_job_status: str | None = None
    pending_commands_count: int = 0


class DeviceSummary(BaseModel):
    id: str
    user_id: str
    device_name: str
    device_identifier: str
    firmware_version: str
    board_model: str = "unknown"
    status: DeviceStatusValue
    is_online: bool
    last_seen: datetime | None = None
    last_heartbeat_age_s: float | None = None
    local_ip: str | None = None
    wifi_rssi: int | None = None
    camera: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class DeviceListResponse(BaseModel):
    devices: list[DeviceSummary]


class DeviceStatusResponse(BaseModel):
    device: DeviceSummary
    latest_session_id: str | None = None
    latest_session_status: JobState | None = None
    has_latest_frame: bool = False
    pending_commands: int = 0


class CaptureCommandRequest(BaseModel):
    command_type: str = Field(default="capture_frame", pattern="^(capture_frame|capture|reboot)$")
    idempotency_key: str | None = Field(default=None, max_length=128)
    resolution: str | None = Field(default=None, pattern="^(QVGA|CIF|VGA|SVGA|XGA|SXGA|UXGA)$")
    jpeg_quality: int | None = Field(default=None, ge=10, le=63)
    expires_in_seconds: int = Field(default=60, ge=10, le=300)
    auto_analyze: bool = True
    occasion: str = Field(default="smart casual", max_length=120)
    user_consent_gemini: bool = False


class CaptureCommandResponse(BaseModel):
    command_id: str
    session_id: str | None = None
    device_id: str
    command_type: str
    status: str
    job_status: JobState | None = None
    expires_at: datetime
    idempotent_replay: bool = False


class DeviceCommandItem(BaseModel):
    id: str
    command_id: str
    command_type: str
    session_id: str | None = None
    resolution: str | None = None
    jpeg_quality: int | None = None
    expires_at: datetime


class DeviceCommandsPollResponse(BaseModel):
    device_id: str
    commands: list[DeviceCommandItem]


class QualityWarning(BaseModel):
    code: str
    severity: str = Field(pattern="^(info|warning|error)$")
    message: str


class FrameUploadResponse(BaseModel):
    ok: bool = True
    session_id: str
    device_id: str
    command_id: str | None = None
    status: JobState
    image_sha256: str
    width: int
    height: int
    size_bytes: int
    duplicate: bool = False
    quality_warnings: list[QualityWarning] = Field(default_factory=list)
    created_at: datetime
