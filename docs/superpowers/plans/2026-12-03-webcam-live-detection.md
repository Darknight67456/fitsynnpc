# Webcam Live Detection (and ESP32 removal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the IoT Camera tab with a **Webcam** tab that:
- gives live body-position tips,
- auto-captures a clear frame,
- runs the existing outfit analysis on it,
- hands the frame to AI Try-On.

Then remove all ESP32 code from the project.

**Architecture:**
- **Pure logic, unit-tested:** two new modules. `captureReadiness.ts` decides when to auto-capture. `frameQuality.ts` scores blur.
- **`WebcamDetectPanel.tsx`** runs a lean pose + gesture loop. It reuses the Live Try-On building blocks and calls the fashion API through a new `fashionService.ts`.
- **Server:** the parts of `ai/service/iot/` that analysis, try-on and chat still use move to `ai/service/capture/`. The device routes, firmware, simulator and docs are deleted.

**Tech Stack:** React 19, TypeScript, Vite 8, Tailwind 4, MediaPipe Tasks Vision (installed), `node:test`; FastAPI + pytest (`ai/.venv`).

**Spec:** `docs/superpowers/specs/2026-12-03-webcam-live-detection-design.md`

## Global Constraints
- **Paths unchanged:** the fashion, try-on and chat API paths stay the same (`/api/v1/fashion/*`, `/api/v1/tryon`, chat). Only `/api/v1/iot/*` is removed.
- **Tab:** id `camera`, label **`Webcam`**. `?mode=camera` and `onGoToCamera` keep working.
- **Starting values** (constants, to be tuned on the real webcam):
  - hold still 2000 ms
  - countdown 3000 ms
  - steadiness 4 % of torso length
  - facing ratio ≥ 0.6
  - blur threshold 60 (variance of the Laplacian on a 256-px-wide grey copy)
- **Capture frame:** `captureCleanFrame` output, 768×1024 JPEG data URL.
- **Defaults:** auto capture is on and can be switched off; the ✌️ trigger is on.
- **Blurry frames:** a frame under the blur threshold shows "Photo looks blurry — Retake?". It is sent only after **Analyse anyway**.
- **Camera lifecycle:** starts only from a click; stops on unmount and on Stop camera.
- **Database:** don't touch Supabase migrations or tables.
- **Deployed functions:** don't redeploy the edge function or the RunPod worker. Their edits are comments only.
- **Copy:** plain English, matching the existing studio panels; Malay strings only where the file already has them.

## Review Focus
1. **The person walks out during the 3-2-1.** The countdown cancels and doesn't fire on an empty frame. Test in Task 1.
2. **The AI server is down or Gemini fails.** Show the error, keep the photo, offer Retake, don't leave "Finding your clothes…" stuck. Browser check in Task 7.
3. **Camera permission denied, or the camera busy in another tab.** The message shows and Upload photo still works. Browser check in Task 7.
4. **Auto-capture firing again straight after a capture.** It stays paused until Retake. Test in Task 1.
5. **A saved analysis made before this change (with `device_id`) is read back.** The response must still validate. Test in Task 6.

---

### Task 1: Capture readiness state machine

**Files:**
- Create: `src/modules/webcam/captureReadiness.ts`
- Test: `tests/webcam/captureReadiness.test.ts`

**Interfaces:**
- Consumes:
  - `TrackingIssue` from `src/modules/liveTryOn/bodyTracker.ts`
  - `Point` from `src/modules/liveTryOn/poseMath.ts`
- Produces:
  ```ts
  export const READINESS = { holdMs: 2000, countdownMs: 3000, steadyFraction: 0.04, minFacingRatio: 0.6 } as const
  export interface ReadinessBody { shoulderMid: Point; hipMid: Point; torsoLength: number; facingRatio: number; hipsEstimated: boolean }
  export interface ReadinessInput { now: number; issue: TrackingIssue | null; body: ReadinessBody | null; autoEnabled: boolean }
  export type ReadinessState =
    | { phase: 'not_ready'; issue: TrackingIssue | 'turn_to_camera' | null }
    | { phase: 'ready' }                            // ready but auto capture is off
    | { phase: 'steadying'; progress: number }      // 0..1 of holdMs
    | { phase: 'countdown'; left: number }          // whole seconds left, 3..1
    | { phase: 'fire' }                             // returned exactly once
    | { phase: 'paused' }
  export class CaptureReadiness {
    update(input: ReadinessInput): ReadinessState
    startCountdown(now: number): void   // gesture or Capture button; works even with auto off
    cancel(): void
    setPaused(paused: boolean): void
    reset(): void
  }
  ```

**Rules:**
- **Ready** means `issue === null && body && !body.hipsEstimated && body.facingRatio >= minFacingRatio`.
- A body that fails only the facing ratio gives `issue: 'turn_to_camera'`.
- **Steadying:**
  - It anchors `shoulderMid` and `hipMid` at the start of the hold.
  - If either point moves more than `steadyFraction * torsoLength`, the anchor moves there and progress restarts at 0.
- **Countdown:**
  - After `holdMs`, the countdown starts.
  - Losing Ready during the countdown cancels it.
  - Small movement during the countdown is allowed.
- **Fire:** `fire` is returned once, then `paused` until `setPaused(false)` or `reset()`.

- [ ] **Step 1: Write the failing tests** (`node:test` + `assert/strict`, style of `tests/liveTryOn/tracking.test.ts`). Use a helper `body(dx = 0)`: a facing body, torsoLength 200, shifted `dx` px.
  - `not ready while a tracking issue is reported`: `issue: 'move_back'` → `{ phase: 'not_ready', issue: 'move_back' }`
  - `turned body asks to face the camera`: facingRatio 0.4 → `issue: 'turn_to_camera'`
  - `holding still for 2 s starts a 3 s countdown`: t=0, 1000, 2000 → steadying 0, 0.5, then countdown left 3; t=3100 → left 2
  - `moving more than 4 % of torso length restarts the hold`: dx=10 at t=1500 → progress 0
  - `small jitter does not restart the hold`: dx=5 at t=1500 → progress 0.75
  - `walking out during the countdown cancels it`: t=2500 `body: null, issue: 'no_body'` → not_ready; back at t=2600 → steadying 0
  - `fires exactly once, then stays paused`: t=5000 → fire; t=5100 → paused; `setPaused(false)`, t=6000 → steadying
  - `auto off reports ready but never counts down`: 6 s of updates → always `ready`
  - `startCountdown works with auto off`: `startCountdown(0)`, t=3000 → fire
- [ ] **Step 2: Run and see them fail.** `node --import ./tests/register.mjs --test tests/webcam/captureReadiness.test.ts` → module not found.
- [ ] **Step 3: Implement `CaptureReadiness`.** Plain class with no React, DOM or MediaPipe imports.
- [ ] **Step 4: Run and see all 9 pass.**
- [ ] **Step 5: Commit:** `git commit -m "Webcam: readiness state machine for hands-free capture"`

### Task 2: Blur score

**Files:**
- Create: `src/modules/webcam/frameQuality.ts`
- Test: `tests/webcam/frameQuality.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const BLUR_THRESHOLD = 60
  export function laplacianVariance(gray: ArrayLike<number>, width: number, height: number): number
  /** Browser only: draw the data URL 256 px wide, grey = 0.299R+0.587G+0.114B, return laplacianVariance. */
  export async function sharpnessOfDataUrl(dataUrl: string): Promise<number>
  ```

- [ ] **Step 1: Write the failing tests** (`laplacianVariance` only):
  - `flat image scores 0`: 32×32 of 128 → 0
  - `checkerboard is far above the threshold`: → `> BLUR_THRESHOLD * 10`
  - `blurring lowers the score`: 4-px stripes compared with the same after one 3×3 box blur → blurred < sharp and blurred < BLUR_THRESHOLD
  - `tiny image does not throw`: 3×3, centre 255 → finite
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Laplacian is `4c − up − down − left − right` over interior pixels; the score is the population variance.
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit:** `git commit -m "Webcam: blur score for captured frames"`

### Task 3: Fashion API client and shared summary

The fashion code moves out of `iot/`.

**Files:**
- Create: `src/modules/fashionAnalysis/fashionService.ts`
- Create: `src/modules/fashionAnalysis/OutfitAnalysisSummary.tsx`
- Create: `src/modules/webcam/occasions.ts`
- Modify (imports only):
  - `src/modules/fashionAnalysis/OutfitAnalysisPanel.tsx:13`
  - `src/modules/fashionChat/OutfitChatBox.tsx:5`
  - `src/pages/Visualizer.tsx:16`
  - `src/modules/iot/SmartCameraPanel.tsx`
  - `src/modules/iot/iotService.ts`

**Interfaces:**
- **Produces, in `fashionService.ts`:**
  - Moved verbatim from `iotService.ts`: `JobState`, `QualityWarning`, `DetectedGarment`, `ColorPaletteAnalysis`, `WardrobeRecommendationItem`, `StyleFeedback`, `SizingGuidance`, `ModelWeightsStatus`, `FashionAnalysisResponse`, `fetchAnalysisImageDataUrl`, `analyzeOutfit`, `getFashionAnalysis`, `submitGarmentCorrections`, `deleteFashionAnalysis`, and the private helpers they use (`AI_URL`, `authHeaders`, `blobToDataUrl`, …).
  - Remove `device_id` from `FashionAnalysisResponse` (Task 6 removes it on the server).
- **`iotService.ts`** keeps only the device functions and types, and imports what it needs from `fashionService.ts`. It is deleted in Task 5.
- **`OutfitAnalysisSummary`:**
  ```ts
  export default function OutfitAnalysisSummary(props: { analysis: FashionAnalysisResponse | null; emptyText: string; onOpenAnalysisTab: () => void; idPrefix: string }): JSX.Element
  ```
  It is the right-hand `<section>` of `SmartCameraPanel.tsx:430-538`, moved as is. The button id becomes `${idPrefix}-explore-recommendations-btn`. `SmartCameraPanel` uses it until Task 5 deletes the panel.
- **`occasions.ts`:** `export const OCCASION_PRESETS = ['smart casual', 'office / business', 'casual weekend', 'formal / dinner', 'rainy day'] as const`, moved from `SmartCameraPanel`.

- [ ] **Step 1: Move the code and fix the imports.**
- [ ] **Step 2: Check.** `npm run lint`, `npm run build`, `npm test` pass; the studio looks the same.
- [ ] **Step 3: Commit:** `git commit -m "Move the fashion API client and analysis summary out of the IoT module"`

### Task 4: Webcam panel

**Files:**
- Create: `src/modules/webcam/WebcamDetectPanel.tsx`

**Interfaces:**
- Consumes:
  - Task 1: `CaptureReadiness`, `READINESS`, `ReadinessState`
  - Task 2: `sharpnessOfDataUrl`, `BLUR_THRESHOLD`
  - Task 3: `OutfitAnalysisSummary`, `OCCASION_PRESETS`, `analyzeOutfit`, `fetchAnalysisImageDataUrl`, `FashionAnalysisResponse`
  - from `src/modules/liveTryOn/`: `useLiveCamera`, `BodyTracker`, `trackingMessage`, `createPoseLandmarker`, `createGestureRecognizer`, `GestureTrigger`, `topGesture`, `captureCleanFrame`, `SKELETON`, `toStage`, `landmarkScore`
- Produces:
  ```ts
  export interface WebcamDetectPanelProps {
    photoUrl: string | null
    onPhotoChange: (url: string | null) => void
    wardrobe: ClothingItem[]
    bodyProfile: BodyProfile
    analysis: FashionAnalysisResponse | null
    onAnalysisReady: (res: FashionAnalysisResponse, imageDataUrl: string | null) => void
    onOpenAnalysisTab: () => void
    onTryOnPhoto: (photoUrl: string) => void
  }
  export default function WebcamDetectPanel(props: WebcamDetectPanelProps): JSX.Element
  ```

**Layout:** `grid lg:grid-cols-12`. The left column (`lg:col-span-7`) holds the items below. The right column (`lg:col-span-5`) holds `<OutfitAnalysisSummary idPrefix='webcam' emptyText='Stand in front of the webcam. When you are in position, FitSync takes the photo and finds the clothes you are wearing.' />`.

**Left column:**
- **Heading** "Webcam", with a chip: "Off", "Live" or "Photo taken".
- **Stage:** 3:4, mirrored, containing:
  - a `<video>`
  - one overlay `<canvas>`. Draw the `SKELETON` lines for landmarks with score ≥ 0.5: pine `#1f2e27` at 0.9 alpha in the ready, steadying or countdown states, amber otherwise.
  - **Before start:** "Stand about 2 m back, full body in view, in good light" and **Start webcam**. Camera errors appear as `role='alert'`.
  - **Tip bar** (`role='status'`, `aria-live='polite'`, updates only when the text changes):
    - not ready: `trackingMessage(issue)`, or "Turn to face the camera", or "Looking for you…"
    - ready with auto off: "Ready ✓ — press Capture or show ✌️"
    - steadying: "Hold still…" plus a progress bar
    - countdown: a big number (`aria-live='assertive'`) and **Cancel (Esc)**
  - **After capture:** the frozen frame `<img>` replaces the video, and the checks pause.
- **Controls:**
  - Occasion select
  - "Gemini style review" (on)
  - "Auto capture" (on)
  - "Hand gesture ✌️" (on)
  - Buttons: **Capture (3 s)**, **Retake**, **Upload photo** (`image/jpeg,image/png,image/webp`), **Stop camera**
  - After a successful analysis: **Try outfit on this photo**, which calls `onTryOnPhoto(photoUrl)`

**Loop:**
- One `requestAnimationFrame`. Pose about every 66 ms; gesture about every 150 ms, never in the same frame.
- Feed `tracker.update(landmarks, view, now)` into `readiness.update({ now, issue, body, autoEnabled })`.
- A gesture `fired` calls `readiness.startCountdown(now)`. A `fire` state runs `capture()`.
- Models load lazily via `import('../liveTryOn/poseLandmarker')`.
- If pose fails to load: "Body tracking could not load. Use Capture or Upload photo."

**capture():**
1. `url = captureCleanFrame(video, true)`, then `onPhotoChange(url)`, then `readiness.setPaused(true)`.
2. If `await sharpnessOfDataUrl(url) < BLUR_THRESHOLD`, show the blurry notice with **Retake** / **Analyse anyway**.
3. Otherwise:
   - `file = await (await fetch(url)).blob()`
   - `analyzeOutfit({ file, occasion, wardrobe, bodyProfile, userConsentGemini })`
   - then `onAnalysisReady(res, (await fetchAnalysisImageDataUrl(res.session_id)) ?? url)`
4. Busy text: "Finding your clothes…".
5. On error: show the message as `role='alert'` and keep the photo and Retake.
6. Guard every `setState` after an `await` with a `mountedRef`.

**Retake:** clears the notices, calls `onPhotoChange(null)` and `readiness.reset()`.

**Upload photo:** same as the old `handleDirectPhoto`, with no blur check.

**Unmount:** cancel the animation frame, close the models, set the video's `srcObject` to null.

- [ ] **Step 1: Build the component** as described.
- [ ] **Step 2: Check.** `npm run lint`, `npm run build`, `npm test` pass.
- [ ] **Step 3: Commit:** `git commit -m "Webcam: live position tips, auto capture and outfit analysis"`

### Task 5: Webcam tab in the studio; ESP32 out of the app

**Files:**
- Modify: `src/pages/Visualizer.tsx`
  - imports at lines 14–16
  - tab label at line 49
  - `useIoTDevices` at line 138
  - `iot.*` uses at lines 252, 259, 263, 324, 332, 405–411, 573–595, 643
  - hint text at line 609
- Delete: `src/modules/iot/` (`SmartCameraPanel.tsx`, `useIoTDevices.ts`, `iotService.ts`)
- Modify (copy only):
  - `src/modules/fashionAnalysis/OutfitAnalysisPanel.tsx:63,67`
  - `src/modules/fashionChat/OutfitChatBox.tsx:178-179`
  - `src/modules/tryon/AiTryOnPanel.tsx:42,44,51,447,464`
  - `src/modules/tryon/aiTryOnService.ts:93`
  - `index.html:13,21`
  - `public/manifest.webmanifest:2,4`

**Interfaces:** consumes `WebcamDetectPanel` (Task 4).

- [ ] **Step 1: Update `Visualizer.tsx`:**
  - Remove `useIoTDevices` and `SmartCameraPanel`.
  - `activePhotoForTryOn = capturedPhotoUrl`.
  - Every `capturedPhotoUrl || iot.latestFrameUrl` becomes `capturedPhotoUrl`, and the `iot.setLatestFrameUrl(null)` calls go.
  - Tab label: `'Webcam'`.
  - The camera branch renders a lazy `WebcamDetectPanel` inside `<Suspense>` (the same pattern as `LiveTryOnStage`):
    ```tsx
    <WebcamDetectPanel photoUrl={activePhotoForTryOn} onPhotoChange={setCapturedPhotoUrl} wardrobe={wardrobe.items}
      bodyProfile={profile} analysis={analysis} onAnalysisReady={handleAnalysisReady}
      onOpenAnalysisTab={() => switchStudioMode('analysis')}
      onTryOnPhoto={url => { setCapturedPhotoUrl(url); setPreferredTryOnSource('human_photo'); switchStudioMode('tryon') }} />
    ```
  - Hint text: "Upload a full-body photo, capture one in Webcam, or leave it empty to use the 3D mannequin pose."
- [ ] **Step 2: Delete `src/modules/iot/`.** `git rm -r src/modules/iot`
- [ ] **Step 3: Update the copy:**
  - Analysis empty state: "Take a photo in the Webcam tab or upload one to see detected garments, colour harmony, Gemini style feedback and wardrobe picks." Button: "Open Webcam".
  - Gaya chip: "Webcam capture · N detected" / "Tangkapan webcam · N dikesan".
  - Try-On comments and the title: "Upload a photo or capture one in Webcam first".
  - `index.html` and the manifest:
    - name "FitSync Studio — Smart Fashion Fitting Room"
    - description "AI-powered digital wardrobe, webcam fitting room, outfit analysis, and 3D/AI virtual try-on."
- [ ] **Step 4: Check.**
  - `npm run lint`, `npm run build`, `npm test` pass.
  - The Grep pattern `iot|ESP32` (case-insensitive) over `src/`, `index.html` and `public/manifest.webmanifest` finds nothing.
- [ ] **Step 5: Commit:** `git commit -m "Studio: Webcam tab replaces IoT Camera; remove the ESP32 panel"`

### Task 6: Server: keep the shared capture code, remove the device API

**Files:**
- Create the `ai/service/capture/` package:
  - `__init__.py`
  - `auth.py`: `require_user`, `AuthenticatedUser`, `verify_hs256_jwt`, `verify_supabase_token_remote`, `_b64url_decode`. Drop `generate_pairing_code`, `generate_device_token`, `hash_secret` and `constant_time_equals` unless something outside the device code uses them.
  - `validation.py`: moved as is.
  - `schemas.py`: only `JobState` and `QualityWarning`.
  - `store.py`:
    - `utcnow`, `PrivateFrameStorage` and `CaptureSessionRecord` without `device_id` and `command_id`. `capture_source` comment: `# upload | webcam`.
    - `CaptureStore` (renamed from `IoTStore`) with `reset`, `create_direct_session`, `get_user_session`, `update_session_status`, `save_analysis`, `get_analysis`, `list_user_sessions`, `cancel_session`, `delete_session`, `sessions`, `analyses`, `frames`
    - module singleton `capture_store`
    - drop pairing, device, command, heartbeat and `ingest_device_frame`
- Delete: `ai/service/iot/`
- Modify:
  - `ai/service/main.py:22,73,77,83`. Title "FitSync AI & Smart Fashion Server"; the description no longer mentions `/api/v1/iot`; no IoT router.
  - `ai/service/smart_fashion/router.py`, `pipeline.py`, `schemas.py`: imports become `capture.*`. Remove `set_auto_analyze_hook` and its registration (line 98). Remove `device_id=` arguments and the two `device_id` schema fields (lines 137, 172).
  - `ai/service/tryon/router.py:14-15,54,109` and `ai/service/tryon/service.py:25,253`: `capture.*`, `CaptureStore`, `capture_store`.
  - `ai/tests/test_outfit_chat.py:24,127,137,155,164` and `ai/tests/test_tryon_providers.py:27,166,363`: `from capture.store import capture_store`.
  - `ai/tests/test_module4_backend.py`:
    - Delete `test_pairing_validation_replay_expiry_and_revocation`, `test_heartbeat_timeout_and_offline_detection` and `test_capture_idempotency_polling_upload_and_cross_user_isolation`, plus their device helpers (lines ~80–104).
    - `test_legacy_endpoints_and_swagger_intact`: assert no path in the OpenAPI schema starts with `/api/v1/iot`.
    - `test_authentication_and_hs256_jwt`: use `GET /api/v1/fashion/analysis` (the list endpoint) instead of `/api/v1/iot/devices`, with the same 401 / ok / expired assertions.
    - `test_image_validation_rejects_bad_oversized_and_corrupt_checksum`: post the same bad, oversized and corrupt files to `POST /api/v1/fashion/analyze` and keep the status assertions. Drop the checksum case if that endpoint has no checksum header.
    - Add `test_old_session_with_device_id_still_reads` (Review Focus 5): `capture_store.save_analysis(sid, {...previous fields..., "device_id": "dev-1"})` on a direct session, then `GET /api/v1/fashion/analysis/{sid}` returns 200. If it fails, set `model_config = ConfigDict(extra='ignore')` on the response model.
  - Delete `ai/tests/test_device_simulator.py`.

- [ ] **Step 1: Write the new or changed tests.** `test_old_session_with_device_id_still_reads`, plus the swagger/auth/validation rewrites.
- [ ] **Step 2: Run them and see them fail** (`capture` doesn't exist yet). `ai/.venv/Scripts/python.exe -m pytest -q ai/tests/test_module4_backend.py`
- [ ] **Step 3: Create `capture/`, update the imports and delete `iot/`.**
- [ ] **Step 4: Run the whole suite.** `ai/.venv/Scripts/python.exe -m pytest -q ai/tests`. Expected: all pass except the known Windows `0600` permission test.
- [ ] **Step 5: Check for leftovers.** The Grep pattern `\biot\b|IoT|iot_store|IoTStore` over `ai/` finds nothing.
- [ ] **Step 6: Commit:** `git commit -m "Server: remove the ESP32 device API; shared capture code moves to capture/"`

### Task 7: Remove firmware, simulator and docs; full check

**Files:**
- Delete:
  - `hardware/esp32-cam/`
  - `scripts/device-simulator/`
  - `docs/module4/MODULE4_HARDWARE_SETUP.md`
- Modify:
  - `.gitignore:50-52` (remove the ESP32 lines)
  - `.env.example:12,25`: "FitSync AI FastAPI server"; rename `IOT_STORAGE_BUCKET` only if `capture/store.py` reads a new name. Otherwise keep the variable and change only the comment.
  - `README.md`, `docs/module4/*.md` (ARCHITECTURE, API_SPEC, DATABASE_SCHEMA, DEPLOYMENT_GUIDE, DEMO_SCRIPT, PROJECT_PLAN, AI_TRAINING):
    - replace ESP32 / IoT sections with the webcam flow
    - delete the `/api/v1/iot` endpoint docs
    - the demo script uses the Webcam tab
  - `docs/module4/MODULE4_TEST_REPORT.md`: add one line at the top, "ESP32-CAM was removed on 2026-12-03; the webcam replaces it. Results below are historical."
  - Comments only:
    - `supabase/functions/catvton-tryon/index.ts:127,149`
    - `runpod-worker/preprocessor.py:594`
    - `runpod-worker/test_worker.py:490`
    - Wording: "webcam or uploaded photo" instead of "ESP32-CAM". Don't touch `runpod-worker/test_input.json` data, and don't redeploy.

- [ ] **Step 1: Delete the folders and the doc; update the files above.**
- [ ] **Step 2: Repo-wide check.**
  - The Grep pattern `esp32|ESP32|/api/v1/iot|IoT Camera` outside `supabase/migrations/`, `package-lock.json`, `docs/superpowers/` and the test-report note finds nothing.
  - `npm run lint`, `npm run build`, `npm test`, and `ai/.venv/Scripts/python.exe -m pytest -q ai/tests` pass.
- [ ] **Step 3: Browser check on localhost.** Restart `fitsync-ai` and `fitsync-merged`; the user logs in themselves.
  1. The Webcam tab shows, and `fitsync-ai` starts without import errors.
  2. Start webcam: the tips change when stepping close, far, or turning sideways.
  3. Holding still gives a 3-2-1 and a capture; the analysis appears on the right.
  4. **Try outfit on this photo** opens AI Try-On with the frame selected.
  5. Walking out mid-countdown cancels it.
  6. With `fitsync-ai` stopped, a capture shows the error and keeps the photo (Review Focus 2). Restart it afterwards.
  7. Leaving the tab mid-countdown turns off the webcam light, and the console shows no error.
  8. A camera-busy message shows when the camera is held elsewhere (Review Focus 3).
  9. The Analysis tab and Gaya still open the last analysis.
  10. Take a screenshot for the user.
- [ ] **Step 4: Commit:** `git commit -m "Remove ESP32 firmware, device simulator and IoT docs"`, then `git add docs/superpowers && git commit -m "Docs: webcam live detection design and plan"`.
