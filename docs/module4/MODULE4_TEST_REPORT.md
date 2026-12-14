# FitSync Module 4 — Test & Validation Report

> **Note (2026-12-03):** the ESP32-CAM was removed and the laptop webcam (Webcam tab) replaces it. The firmware, device simulator and `/api/v1/iot/*` API no longer exist. This document is kept as the historical record.

**Branch:** `feature/module4-smart-fashion-iot`  
**Validation Policy:** Automated results and physical hardware / cloud GPU checks are recorded strictly as **PASS**, **FAIL**, or **NOT TESTED**. Simulation results are never reported as physical hardware passes.

---

## 1. Automated Verification Summary

| Test Suite / Build | Command | Status | Actual Result |
|---|---|---|---|
| Frontend ESLint | `npm run lint` | **PASS** | 0 errors, 0 warnings |
| Frontend TypeScript + Vite Build | `npm run build` | **PASS** | 691 modules built in 6.35 s (pre-existing >500 kB chunk warning on `index-*.js`) |
| Module 4 Backend + Security + Gemini + Simulator Suite | `.venv/bin/pytest ai/tests/ -v` | **PASS** | **12 / 12 passed** (3.41 s) |
| Legacy Color Theory Regression | `.venv/bin/python ai/service/test_colortheory.py` | **PASS** | **6 / 6 passed** |
| RunPod CatVTON Worker (Mode A + Mode B) | `(cd runpod-worker && ../.venv/bin/python -m unittest test_worker -v)` | **PASS** | **7 / 7 passed** (19.29 s, CPU mocked inference) |
| ESP32-CAM Core C++17 Logic | `g++ -std=c++17 -Wall -Wextra -Werror hardware/esp32-cam/test/test_device_logic.cpp` | **PASS** | **5 / 5 passed** |
| ESP32-CAM Firmware Compile (AI-Thinker) | `.venv/bin/pio run -e ai_thinker_esp32_cam` | **PASS** | `firmware.bin` built cleanly (RAM 15.8% / 51,788 B; Flash 34.2% / 1,077,405 B) |
| Evaluation Harness Smoke Math Check | `.venv/bin/python ai/evaluation/evaluate_models.py --synthetic-smoke` | **PASS** | Valid JSON report (`synthetic_smoke_only: true`) |

---

## 2. Requirement Coverage Matrix (PASS / FAIL / NOT TESTED)

| Test Case | Category | Status | Evidence / Notes |
|---|---|---|---|
| Existing FitSync module regression (Modules 1–3, 3D mannequin, catalog, try-on) | Automated | **PASS** | `npm run lint`, `npm run build`, `test_colortheory.py`, `test_legacy_endpoints_and_swagger_intact` |
| User authentication & HS256 JWT expiry enforcement | Automated | **PASS** | `test_authentication_and_hs256_jwt` (401 on missing, malformed, and expired tokens) |
| Device pairing & single-use token issuance | Automated | **PASS** | `test_pairing_validation_replay_expiry_and_revocation` |
| Invalid / expired / replayed pairing tokens | Automated | **PASS** | Rejected with HTTP 401 |
| Device token revocation | Automated | **PASS** | Revoked device immediately gets HTTP 401 on heartbeat |
| Heartbeat timeout → offline detection | Automated | **PASS** | `test_heartbeat_timeout_and_offline_detection` |
| Idempotent remote capture commands & duplicate replay protection | Automated | **PASS** | `test_capture_idempotency_polling_upload_and_cross_user_isolation` |
| Invalid image signature, corrupted SHA-256, oversized upload (> 5 MB) | Automated | **PASS** | `test_image_validation_rejects_bad_oversized_and_corrupt_checksum` (HTTP 400 / 413) |
| Dark / blurry image quality warnings | Automated | **PASS** | `too_dark` & `blurry_frame` warnings emitted deterministically |
| Cross-user access prevention (devices, frames, analyses, deletion) | Automated | **PASS** | User B gets empty device list & HTTP 404 on User A's resources |
| Fashion AI classification + low-confidence `uncertain` flag + user correction PATCH | Automated | **PASS** | `test_fashion_analysis_corrections_gemini_grounding_fallback_and_deletion` |
| Gemini Pydantic validation & hallucinated wardrobe ID stripping | Automated | **PASS** | `HALLUCINATED-ID-999` stripped; valid wardrobe ID kept |
| Gemini service failure → local Fashion AI fallback | Automated | **PASS** | Mocked `RuntimeError("Gemini 503")` cleanly falls back to `rule_based_fallback` |
| Sizing guidance guardrail (no measurement estimation from photo) | Automated | **PASS** | Enabled only when saved `body_profile` + `size_chart` rows are supplied |
| Permanent image & analysis deletion | Automated | **PASS** | `DELETE /api/v1/fashion/analysis/{session_id}` removes image & record (404 afterwards) |
| Mode B (human photo) CatVTON worker preprocessing & mask validation | Automated | **PASS** | `test_07_mode_b_human_photo_defaults_and_mask_validation` (`reframe_person=False`, `mask_refinement='official'`) |
| Device simulator end-to-end (pair → heartbeat → poll → JPEG upload → analysis) | Automated | **PASS** | `test_simulator_end_to_end_pairing_heartbeat_command_and_upload` |
| Mock try-on mode labelling | Automated / Code Audit | **PASS** | `VITE_TRYON_MODE=mock` default; unmistakable mock banner + badge preserved |
| Real DeepFashion / Polyvore GPU training & benchmark metrics | ML Experiment | **NOT TESTED** | Datasets (`DeepFashion`, `Polyvore Outfits`) and GPU not mounted in this environment |
| Live Supabase production migration & RLS execution | Cloud DB | **NOT TESTED** | Migration SQL written & reviewed; awaits manual approval before running on production |
| Live RunPod GPU cold start, timeout & live CatVTON Mode B visual output | Cloud GPU | **NOT TESTED** | Paid GPU service intentionally not auto-deployed |
| Mobile browser live layout & PWA install check on physical smartphone | Manual UI | **NOT TESTED** | Build & responsive classes verified; requires real phone test |
| Physical ESP32-CAM flashing, Wi-Fi disconnect/reconnect, OV2640 capture & LEDs | Manual Hardware | **NOT TESTED** | Scheduled for hardware assembly (see checklist below) |

---

## Webcam testing phase: OBSBOT Meet SE (2026-12-05)

Hardware: **OBSBOT Meet SE** USB webcam (`VID_3564&PID_FEFE`), plugged in next to the laptop's Integrated Camera. Windows lists both as cameras. The OBSBOT Center app is installed.

### Automated checks

| Check | Command | Status | Result |
|---|---|---|---|
| Front-end unit tests (readiness, blur score, camera list, Live Try-On) | `npm test` | **PASS** | 50 / 50 |
| ESLint | `npm run lint` | **PASS** | 0 problems |
| Type check + Vite build | `npm run build` | **PASS** | Built; the old >500 kB chunk warning remains |
| AI service tests | `ai/.venv/Scripts/python -m pytest ai/tests -q` | **FAIL (1, Windows only)** | 102 / 103. `test_02_save_masked_persisted_0600_and_reload` expects file mode `0600`; Windows has no Unix file modes (got `0666`). Not related to the webcam. |
| AI server starts | `fitsync-ai` launch config, `GET /health` | **PASS** | `{"ok": true}` |

### Change made for the testing phase
With two cameras, the app had no way to choose: the browser opens its default camera, which can be the laptop one, and the Live Try-On "Switch camera" button only flips front/back, which does not move between two USB webcams. The Webcam tab now has a **Camera** list (shown when more than one camera is found). The choice is saved in the browser (`fitsync.webcam.deviceId`), and Live Try-On opens the same camera. If the saved camera is unplugged, the default camera opens instead.

### Live checks in Chrome (user, on `http://localhost:5173`)
The Claude desktop browser pane blocks camera access, so these run in Chrome or Edge.

| # | Check | Status |
|---|---|---|
| W-01 | Start webcam, pick **OBSBOT Meet SE StreamCamera** in the Camera list; the picture comes from the OBSBOT | NOT TESTED |
| W-02 | Tips change when stepping too close, too far, and turning sideways | NOT TESTED |
| W-03 | Standing still, full body in view: "Hold still…" fills, 3-2-1, the photo is taken | NOT TESTED |
| W-04 | The analysis appears on the right (garments, colours, Gemini review) | NOT TESTED |
| W-05 | **Try outfit on this photo** opens AI Try-On with this photo | NOT TESTED |
| W-06 | Walking out during an automatic countdown cancels it | NOT TESTED |
| W-07 | ✌️ gesture starts the countdown | NOT TESTED |
| W-08 | Leaving the tab turns the OBSBOT light off | NOT TESTED |
| W-09 | Reloading the page and pressing Start webcam opens the OBSBOT again (choice remembered) | NOT TESTED |
| W-10 | Live Try-On's Start Live Camera opens the OBSBOT | NOT TESTED |

---

## 3. Manual Physical Hardware Validation Checklist (For ESP32-CAM Assembly)

Complete each row on real hardware and mark `PASS` / `FAIL` with date:

- [ ] **HW-01 Board Identification:** Verified exact PCB model, flash size (`esptool.py flash_id`), and PSRAM (`PSRAM=YES` in serial boot log). Updated `FITSYNC_HARDWARE_VERIFIED` to `1` in local `include/fitsync_config.h`.
- [ ] **HW-02 Power Stability:** Powered via regulated 5 V >= 1 A supply (+ 470 µF cap across `5V`/`GND`); zero `Brownout detector was triggered` resets across 10 consecutive captures.
- [ ] **HW-03 Firmware Flashing:** Flashed via PlatformIO (`pio run -e <board> -t upload`), removed `IO0 ↔ GND` jumper, pressed `RST`, confirmed clean serial boot at 115200 baud.
- [ ] **HW-04 Wi-Fi & Reconnection:** Provisioned 2.4 GHz Wi-Fi via `wifi <ssid> <pass>`; temporarily disabled router/hotspot → confirmed **Red LED**, then re-enabled → confirmed automatic reconnection and **Green LED**.
- [ ] **HW-05 Secure Pairing & Heartbeat:** Generated pairing code in FitSync Studio → ran `pair <CODE>` on serial → verified device shows **Live** in UI with updating heartbeat age & RSSI.
- [ ] **HW-06 Remote Capture & Upload:** Clicked **Capture outfit** in FitSync Studio → verified **Blue LED** during capture/upload → **Yellow LED** during AI processing → **Green LED** on completion and crisp `SVGA` (800×600) photo displayed in UI.
- [ ] **HW-07 Duplicate / Rapid Click Guard:** Double-tapped capture and verified idempotent single capture without duplicate analysis rows.
- [ ] **HW-08 Local LAN Preview Security:** Verified `http://<esp32-ip>/status` requires `X-Preview-Token` when configured and confirmed port 80 is NOT port-forwarded publicly.
- [ ] **HW-09 Physical LED Verification:** Confirmed all 4 LEDs (Green=GPIO 14, Blue=GPIO 13, Yellow=GPIO 15, Red=GPIO 12) illuminate with correct polarity and board boots cleanly without GPIO 12 strapping error.
- [ ] **HW-10 Privacy Deletion:** Clicked **Delete photo** in FitSync Studio Analysis tab and verified the captured image is permanently removed.
