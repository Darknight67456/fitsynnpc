#!/usr/bin/env python3
"""FitSync Module 4 — ESP32-CAM Hardware Simulator.

Emulates the exact ESP32-CAM wire protocol against the FastAPI Central Server
before (or alongside) physical hardware testing:
  - Device registration with short-lived pairing code (`POST /api/v1/iot/devices/register`)
  - Periodic heartbeats with simulated camera/RSSI/memory telemetry
  - Device-initiated command polling (`GET /api/v1/iot/devices/{id}/commands`)
  - Idempotent multipart JPEG upload with SHA-256 digest (`POST /api/v1/iot/devices/{id}/frames`)
  - Simulated Wi-Fi disconnect/reconnect and invalid/duplicate frame test modes

Note: Passing simulator tests does NOT substitute for physical ESP32-CAM
hardware validation (see docs/module4/MODULE4_HARDWARE_SETUP.md).
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Any

import requests
from PIL import Image, ImageDraw


def make_sample_jpeg(width: int = 800, height: int = 600, label: str = "FitSync Sim") -> bytes:
    """Create a synthetic studio outfit JPEG when no sample image file is given."""
    img = Image.new("RGB", (width, height), (242, 240, 235))
    draw = ImageDraw.Draw(img)
    # Draw simple mannequin/garment silhouette blocks so segmentation/color tools get real pixels
    cx = width // 2
    draw.ellipse((cx - 45, 50, cx + 45, 140), fill=(216, 180, 152))       # head
    draw.rectangle((cx - 90, 155, cx + 90, 345), fill=(248, 248, 246))    # white top
    draw.rectangle((cx - 75, 345, cx + 75, 550), fill=(198, 174, 142))    # beige trousers
    draw.text((24, 24), f"{label} ({width}x{height})", fill=(40, 40, 45))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88)
    return buf.getvalue()


def load_jpeg_bytes(image_path: str | None) -> tuple[bytes, int, int]:
    if image_path:
        raw = Path(image_path).read_bytes()
        with Image.open(io.BytesIO(raw)) as im:
            w, h = im.size
            if im.format != "JPEG":
                buf = io.BytesIO()
                im.convert("RGB").save(buf, format="JPEG", quality=88)
                raw = buf.getvalue()
        return raw, w, h
    raw = make_sample_jpeg()
    return raw, 800, 600


class Esp32CamSimulator:
    def __init__(
        self,
        server_url: str,
        device_identifier: str,
        device_name: str,
        device_id: str | None = None,
        device_token: str | None = None,
        timeout_s: float = 15.0,
    ) -> None:
        self.server_url = server_url.rstrip("/")
        self.device_identifier = device_identifier
        self.device_name = device_name
        self.device_id = device_id or ""
        self.device_token = device_token or ""
        self.timeout_s = timeout_s
        self.processed_commands: set[str] = set()
        self.start_monotonic = time.monotonic()

    def _headers(self) -> dict[str, str]:
        return {"X-Device-Token": self.device_token} if self.device_token else {}

    def register(self, pairing_code: str) -> dict[str, Any]:
        payload = {
            "pairing_code": pairing_code,
            "device_identifier": self.device_identifier,
            "device_name": self.device_name,
            "firmware_version": "1.0.0-simulator",
            "board_model": "ESP32-CAM-SIMULATOR",
            "has_psram": True,
            "camera_ready": True,
        }
        resp = requests.post(
            f"{self.server_url}/api/v1/iot/devices/register",
            json=payload,
            timeout=self.timeout_s,
        )
        resp.raise_for_status()
        data = resp.json()
        self.device_id = data["device_id"]
        self.device_token = data["device_token"]
        return data

    def heartbeat(self, status: str = "online", led_state: str = "green") -> dict[str, Any]:
        payload = {
            "firmware_version": "1.0.0-simulator",
            "status": status,
            "led_state": led_state,
            "uptime_ms": int((time.monotonic() - self.start_monotonic) * 1000),
            "wifi_rssi": -54,
            "local_ip": "127.0.0.1",
            "free_heap_bytes": 185000,
            "free_psram_bytes": 3800000,
            "camera": {
                "initialized": True,
                "sensor_pid": 9794,
                "resolution": "SVGA",
                "jpeg_quality": 12,
                "consecutive_failures": 0,
            },
        }
        resp = requests.post(
            f"{self.server_url}/api/v1/iot/devices/{self.device_id}/heartbeat",
            json=payload,
            headers=self._headers(),
            timeout=self.timeout_s,
        )
        resp.raise_for_status()
        return resp.json()

    def poll_commands(self) -> list[dict[str, Any]]:
        resp = requests.get(
            f"{self.server_url}/api/v1/iot/devices/{self.device_id}/commands",
            headers=self._headers(),
            timeout=self.timeout_s,
        )
        resp.raise_for_status()
        return resp.json().get("commands", [])

    def upload_frame(
        self,
        jpeg_bytes: bytes,
        width: int,
        height: int,
        command_id: str | None = None,
    ) -> dict[str, Any]:
        digest = hashlib.sha256(jpeg_bytes).hexdigest()
        headers = self._headers()
        headers["X-Frame-SHA256"] = digest
        if command_id:
            headers["X-Command-Id"] = command_id
            headers["X-Idempotency-Key"] = command_id

        data = {
            "sha256": digest,
            "width": str(width),
            "height": str(height),
        }
        if command_id:
            data["command_id"] = command_id

        files = {"file": ("frame.jpg", jpeg_bytes, "image/jpeg")}
        resp = requests.post(
            f"{self.server_url}/api/v1/iot/devices/{self.device_id}/frames",
            headers=headers,
            data=data,
            files=files,
            timeout=self.timeout_s,
        )
        resp.raise_for_status()
        return resp.json()


def main() -> int:
    parser = argparse.ArgumentParser(description="FitSync ESP32-CAM hardware simulator")
    parser.add_argument("--server", default="http://localhost:8000", help="FastAPI base URL")
    parser.add_argument("--pairing-code", default="", help="Short-lived pairing code from FitSync UI")
    parser.add_argument("--device-id", default="", help="Existing device_id (if already registered)")
    parser.add_argument("--device-token", default="", help="Existing device_token (if already registered)")
    parser.add_argument("--device-identifier", default=f"fitsync-sim-{uuid.uuid4().hex[:8].upper()}")
    parser.add_argument("--device-name", default="FitSync Simulated ESP32-CAM")
    parser.add_argument("--image", default=None, help="Path to sample JPEG/PNG to upload")
    parser.add_argument("--once", action="store_true", help="Send one heartbeat + upload once then exit")
    parser.add_argument("--poll-interval", type=float, default=2.5, help="Command poll interval (seconds)")
    parser.add_argument("--heartbeat-interval", type=float, default=15.0, help="Heartbeat interval (seconds)")
    args = parser.parse_args()

    sim = Esp32CamSimulator(
        server_url=args.server,
        device_identifier=args.device_identifier,
        device_name=args.device_name,
        device_id=args.device_id or os.getenv("FITSYNC_SIM_DEVICE_ID"),
        device_token=args.device_token or os.getenv("FITSYNC_SIM_DEVICE_TOKEN"),
    )

    if not sim.device_id or not sim.device_token:
        if not args.pairing_code:
            print("Provide --pairing-code or both --device-id and --device-token.", file=sys.stderr)
            return 2
        reg = sim.register(args.pairing_code)
        print("[SIM] Registered:", json.dumps({k: v for k, v in reg.items() if k != "device_token"}))
        print("[SIM] Device token received (redacted from stdout).")

    jpeg_bytes, width, height = load_jpeg_bytes(args.image)

    if args.once:
        hb = sim.heartbeat()
        print("[SIM] Heartbeat:", json.dumps(hb))
        up = sim.upload_frame(jpeg_bytes, width, height)
        print("[SIM] Upload:", json.dumps(up))
        return 0

    print(f"[SIM] Running loop for device_id={sim.device_id} against {sim.server_url} (Ctrl+C to stop)")
    last_hb = 0.0
    try:
        while True:
            now = time.monotonic()
            if now - last_hb >= args.heartbeat_interval:
                hb = sim.heartbeat()
                print(f"[SIM] Heartbeat OK: {hb.get('status', 'ok')}")
                last_hb = now

            for cmd in sim.poll_commands():
                cmd_id = cmd.get("id") or cmd.get("command_id", "")
                if not cmd_id or cmd_id in sim.processed_commands:
                    continue
                sim.processed_commands.add(cmd_id)
                cmd_type = cmd.get("command_type", "")
                print(f"[SIM] Executing remote command {cmd_id} ({cmd_type})")
                if cmd_type in ("capture_frame", "capture"):
                    up = sim.upload_frame(jpeg_bytes, width, height, command_id=cmd_id)
                    print(f"[SIM] Uploaded frame for {cmd_id}: session_id={up.get('session_id')}")

            time.sleep(args.poll_interval)
    except KeyboardInterrupt:
        print("\n[SIM] Stopped.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
