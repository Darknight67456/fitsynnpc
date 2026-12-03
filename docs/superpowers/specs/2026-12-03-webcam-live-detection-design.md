# Webcam live detection (replaces the IoT Camera tab)

Date: 2026-12-03 · Status: draft, waiting for approval

## Why
The ESP32-CAM has hardware problems, so the IoT Camera tab can't be demoed. The laptop webcam gives a clearer picture. The user wants live AI detection with the webcam for trying outfits on.

## Approaches considered
| | Approach | Trade-off |
|---|---|---|
| A | Webcam preview, press Capture, send one frame to `/api/v1/fashion/analyze` | Simplest; only the video is live, not the detection |
| **B (chosen)** | Live checks in the browser (MediaPipe pose: whole body in view, distance, light), auto-capture when ready, then the existing server analysis, then AI Try-On | Feels live and only sends a good frame; Gemini runs once per capture |
| C | Send a frame to the server every 2–3 s | Labels lag by a few seconds, Gemini quota runs out quickly, and every call stores a session. Rejected |

## Goals
- A **Webcam** tab in FitSync Studio replaces **IoT Camera**.
- Live feedback on every frame: a body outline plus one short tip ("Move back a little", "Face the camera", "Ready ✓").
- Capture only a clear frame:
  - **Auto:** body is ready and held still for 2 s, then a 3-2-1 countdown.
  - **Hands-free:** hold a ✌️ (Victory) gesture.
  - **Manual:** a Capture button.
- The captured frame goes to the same analysis as before: detected garments, colour palette, wardrobe picks, Gemini review. The result shows on the right and in the Analysis tab.
- One click, **Try outfit on this photo**, opens AI Try-On with this frame as the person photo.

## Non-goals
- Non-stop analysis on the server (approach C).
- Garment overlays in this tab (that's Live Try-On).
- Server changes beyond removing the ESP32 device routes (the fashion, try-on and chat APIs keep their paths).
- Phone or rear-camera tuning (the laptop webcam is the target).

## Anti-goals (a failure even if it works)
- A blurry or cut-off frame is sent to analysis or try-on without warning.
- The camera stays on after leaving the tab, or two tabs fight over the camera.

## Design
- **New** `src/modules/webcam/WebcamDetectPanel.tsx`. Same two-column layout as today:
  - **Left:** live stage (video plus a canvas showing the body outline and tip), then the occasion, the Gemini review checkbox, Auto capture (on by default), and Capture / Retake / Upload photo.
  - **Right:** analysis summary.
- **Reuses the Live Try-On parts:**
  - `useLiveCamera` (1280×720, started by a click, stopped on unmount)
  - `createPoseLandmarker` + `BodyTracker` (its `TrackingIssue` / `trackingMessage` give the tips)
  - `createGestureRecognizer` + `GestureTrigger`
  - `captureCleanFrame` (768×1024 portrait, the size try-on prefers)
- **New pure helper** `webcam/captureReadiness.ts`. It decides "ready" (no tracking issue and body facing the camera), checks steadiness (shoulder/hip movement under a small threshold for 2 s), and runs the countdown. It has no React or MediaPipe, so it can be unit-tested.
- **Sharpness check on the captured frame** (variance of the Laplacian on a downscaled grey copy). A blurry frame is kept and shown with "Photo looks blurry — Retake?". It is only sent once the user confirms.
- **The right-hand summary** (detected garments, palette, Gemini snippet, Explore recommendations) moves out of `SmartCameraPanel` into a shared `OutfitAnalysisSummary.tsx`. Both panels use it.
- **`Visualizer.tsx`:**
  - The tab keeps id `camera`, so `?mode=camera` links and "Go to camera" from Analysis still work. The label becomes **Webcam**.
  - It renders `WebcamDetectPanel`. A capture sets `capturedPhotoUrl` and calls `handleAnalysisReady`.
  - `useIoTDevices` stops polling unless the IoT flag is on.
  - The AI Try-On hint text says "capture one in Webcam".
- **ESP32 removed** (user decision, 2026-12-03, "All ESP32 code"). See the section below.
- **Privacy:** same as today. The frame stays in memory in the browser, and the analysis session on the server can be deleted from the Analysis tab.

## ESP32 removal
The user decided to remove all ESP32 code rather than hide it.

**What goes:**
- the app's ESP32 panel, the pairing hook and the pairing/device API calls
- `hardware/esp32-cam/`
- `scripts/device-simulator/`
- the server's `/api/v1/iot/*` device routes (pair, register, heartbeat, devices, status, revoke, capture, commands, frames, latest-frame)
- the auto-analyse hook for device uploads
- device schemas and device/pairing/command code in the store
- their tests
- `docs/module4/MODULE4_HARDWARE_SETUP.md`

**What stays:** the shared pieces that outfit analysis, AI Try-On and Gaya chat use:
- login check (`require_user`, JWT)
- upload validation and quality warnings
- capture sessions and analyses
- private frame storage

These move from `ai/service/iot/` to a new `ai/service/capture/` package, and the old `iot` package is deleted. The `device_id` field leaves session records and the fashion API responses.

**Front end:** the fashion API client and its types move from `src/modules/iot/iotService.ts` to `src/modules/fashionAnalysis/fashionService.ts`, and `src/modules/iot/` is deleted.

**Text:** "IoT" and "ESP32" wording goes from the page title, manifest, Analysis/Try-On/Gaya copy, code comments, `.env.example`, `.gitignore`, the README and the Module 4 docs. Historical reports get a one-line note instead of a rewrite.

**Database:** the Supabase device tables and migrations stay as they are. Dropping them can't be undone.

**Deployed functions:** the `catvton-tryon` edge function and the RunPod worker get comment-only edits and are not redeployed.

## My calls (correct any)
- The thresholds (2 s hold, 3 s countdown, steadiness and blur limits) start from Live Try-On's values and get tuned on the real webcam.
- Auto capture is on by default and can be switched off.
- The ✌️ gesture stays as a second trigger, because it already exists and works hands-free from 2 m away.

## Left to the builder
Exact canvas styling of the outline, wording of the tips, and file split inside `modules/webcam/`.

## Verification
- Vitest for `captureReadiness` (ready, steady, countdown, reset when the person moves) and for the blur score.
- In the browser on localhost:
  - the tips change as I move
  - auto-capture fires
  - analysis returns
  - "Try outfit on this photo" opens AI Try-On with the frame
  - leaving the tab turns the webcam light off
- `npm run lint`, `npm run build`, and the existing tests still pass.
