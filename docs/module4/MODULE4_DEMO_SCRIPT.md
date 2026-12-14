# FitSync Module 4 — Live Academic Demonstration Script

**Estimated Duration:** 7–10 minutes  
**Target Audience:** Workshop 2 (BAXU 3923) assessors & viva panel

---

## Pre-Demo Checklist (5 minutes before presentation)
- [ ] FastAPI Central Server running (`uvicorn main:app --host 0.0.0.0 --port 8000`) and `/health` returns `{"ok": true}`.
- [ ] Frontend running (`npm run dev` or Netlify HTTPS URL) and logged into demo FitSync account with >= 6 wardrobe items.
- [ ] Laptop webcam works and the browser has camera permission for the FitSync site (`http://localhost` or HTTPS). Good front lighting, about 2 m of floor space.
- [ ] Decide live vs mock try-on mode (`VITE_TRYON_MODE=mock` for zero-cost demo or `edge_function` if RunPod credits are loaded).

---

## Step-by-Step Demo Walkthrough

### Act 1 — FitSync Studio Continuity (1 min)
1. Open `/visualizer` (**FitSync Studio**).
2. Show the 5 modes (**3D Studio**, **Live Try-On**, **Webcam**, **AI Try-On**, **Analysis**) and highlight that existing Modules 1–3 (Digital Wardrobe, Occasion Outfits, Colour Theory) and the 3D measurement-based mannequin remain fully intact.
3. Click **Change outfit** → select a garment from **Catalog** or **My Wardrobe** → rotate the 3D mannequin to show live body-profile morphing.

### Act 2 — Webcam Live Detection & Capture (2 min)
1. Switch to the **Webcam** tab and press **Start webcam** (the browser asks for camera permission the first time).
2. Step too close, then too far, then turn sideways: the tip at the top changes each time ("Move backward…", "Turn to face the camera") and the body outline turns amber.
3. Stand facing the camera, full body in view: the outline turns green, "Hold still…" fills, and a 3-2-1 countdown takes the photo by itself. Mention the two other triggers: the **Capture** button and a ✌️ hand gesture.
4. Point out:
   - The pose and gesture checks run in the browser (MediaPipe); only the one captured photo is sent to the server.
   - A blurry photo is caught before upload ("Photo looks blurry — Retake?").
   - Choose an occasion (e.g., `smart casual`) before capturing. Every capture is reviewed by Gemini when a key is set.

### Act 3 — Genuine Fashion AI & Multimodal Gemini Analysis (2.5 min)
1. Click **Explore recommendations & full analysis** (switches to **Analysis** tab).
2. Highlight academic AI transparency:
   - Show **Detected Garments** with segmented thumbnails, categories, colour hexes, and explicit **inference mode badge** (distinguishing trained DeepFashion/Polyvore heads vs. zero-shot Fashion-CLIP vs. fallback — never fabricated probabilities).
   - Click **Correct** on an uncertain garment to demonstrate human-in-the-loop correction (`PATCH /api/v1/fashion/analysis/{session_id}/corrections`).
   - Show **Colour Harmony** swatches, scheme, and rule-based score.
   - Show **Gemini Style Advisor** structured multimodal critique (mention strict Pydantic validation, wardrobe-ID grounding preventing hallucinated IDs, and deterministic local fallback if Gemini is offline).
   - Show **Sizing Guidance** guardrail: explain why FitSync refuses to fabricate body measurements from an uncalibrated webcam photo.

### Act 4 — Virtual Try-On (Mode A & Mode B) + Privacy Deletion (2 min)
1. Under **Recommended from your wardrobe**, click **Try on in Studio** on a recommended jacket or top.
2. Or, from the Webcam tab, press **Try outfit on this photo**. In **AI Try-On**, demonstrate the **Mode A · 3D Mannequin** vs **Mode B · Camera Photo** toggle:
   - Explain the architectural audit: Mode B disables mannequin screenshot reframing and faceless-mannequin head heuristics so real human photos work safely with CatVTON AutoMasker.
   - Trigger **Generate AI Photo** (explicit user click only — GPU is never auto-invoked per camera frame; mock outputs are transparently labelled).
3. Return to **Analysis** and click **Delete photo** → confirm permanent removal of the private capture image and analysis session (`DELETE /api/v1/fashion/analysis/{session_id}`).

### Act 5 — Smartphone PWA & Q&A Readiness (1 min)
- Open FitSync Studio on a smartphone browser (or Chrome DevTools mobile viewport) to show responsive tabs and touch controls. Only the captured photo is uploaded; the live video never leaves the browser.
