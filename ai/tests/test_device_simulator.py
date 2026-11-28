"""Integration test verifying scripts/device-simulator/simulator.py against FastAPI IoT routes."""
from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVICE_DIR = REPO_ROOT / "ai" / "service"
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import main as app_main  # noqa: E402
from iot.store import iot_store  # noqa: E402


def _load_simulator_module():
    spec = importlib.util.spec_from_file_location(
        "fitsync_device_simulator",
        REPO_ROOT / "scripts" / "device-simulator" / "simulator.py",
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_simulator_end_to_end_pairing_heartbeat_command_and_upload():
    iot_store.reset()
    sim_mod = _load_simulator_module()
    client = TestClient(app_main.app)

    # 1. Authenticated user requests pairing code
    pair = client.post(
        "/api/v1/iot/pair",
        json={"device_name": "Sim Studio Cam"},
        headers={"Authorization": "Bearer dev:sim-user-1"},
    )
    assert pair.status_code == 200
    pairing_code = pair.json()["pairing_code"]

    # Bridge simulator's `requests.get/post` directly onto FastAPI TestClient
    def fake_post(url: str, **kwargs):
        kwargs.pop("timeout", None)
        path = url.replace("http://testserver", "")
        return client.post(path, **kwargs)

    def fake_get(url: str, **kwargs):
        kwargs.pop("timeout", None)
        path = url.replace("http://testserver", "")
        return client.get(path, **kwargs)

    with patch.object(sim_mod.requests, "post", side_effect=fake_post), patch.object(
        sim_mod.requests, "get", side_effect=fake_get
    ):
        sim = sim_mod.Esp32CamSimulator(
            server_url="http://testserver",
            device_identifier="fitsync-sim-UNIT01",
            device_name="Sim Studio Cam",
        )
        reg = sim.register(pairing_code)
        assert reg["device_id"] == sim.device_id
        assert sim.device_token.startswith("fsd_")

        hb = sim.heartbeat()
        assert hb["ok"] is True

        # User triggers remote capture command
        cap = client.post(
            f"/api/v1/iot/devices/{sim.device_id}/capture",
            json={"idempotency_key": "sim-cap-1", "occasion": "casual"},
            headers={"Authorization": "Bearer dev:sim-user-1"},
        )
        assert cap.status_code == 200
        cmd_id = cap.json()["command_id"]
        session_id = cap.json()["session_id"]

        cmds = sim.poll_commands()
        assert len(cmds) == 1
        assert cmds[0]["command_id"] == cmd_id

        jpg_bytes, w, h = sim_mod.load_jpeg_bytes(None)
        up = sim.upload_frame(jpg_bytes, w, h, command_id=cmd_id)
        assert up["ok"] is True
        assert up["session_id"] == session_id

    # Verify analysis completed for the simulator's uploaded frame
    analysis = client.get(
        f"/api/v1/fashion/analysis/{session_id}",
        headers={"Authorization": "Bearer dev:sim-user-1"},
    )
    assert analysis.status_code == 200
    assert analysis.json()["status"] == "completed"
    iot_store.reset()
