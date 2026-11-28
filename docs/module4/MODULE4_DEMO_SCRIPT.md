# FitSync Module 4 — Live Academic Demonstration Script

**Estimated Duration:** 7–10 minutes  
**Target Audience:** Workshop 2 (BAXU 3923) assessors & viva panel

---

## Pre-Demo Checklist (5 minutes before presentation)
- [ ] FastAPI Central Server running (`uvicorn main:app --host 0.0.0.0 --port 8000`) and `/health` returns `{"ok": true}`.
- [ ] Frontend running (`npm run dev` or Netlify HTTPS URL) and logged into demo FitSync account with >= 6 wardrobe items.
- [ ] Either physical ESP32-CAM powered via 5 V >= 1 A supply (Green LED steady = Connected & Ready) **OR** `scripts/device-simulator/simulator.py` ready as documented fallback.
- [ ] Decide live vs mock try-on mode (`VITE_TRYON_MODE=mock` for zero-cost demo or `edge_function` if RunPod credits are loaded).

---

## Step-by-Step Demo Walkthrough

### Act 1 — FitSync Studio Continuity (1 min)
1. Open `/visualizer` (**FitSync Studio**).
2. Show the 4 modes (**3D Studio**, **IoT Camera**, **AI Try-On**, **Analysis**) and highlight that existing Modules 1–3 (Digital Wardrobe, Occasion Outfits, Colour Theory) and the 3D measurement-based mannequin remain fully intact.
3. Click **Change outfit** → select a garment from **Catalog** or **My Wardrobe** → rotate the 3D mannequin to show live body-profile morphing.

### Act 2 — Secure IoT Camera Pairing & Remote Capture (2 min)
1. Switch to **IoT Camera** tab and open **Pair camera**.
2. Click **Generate code** → explain that FitSync creates a short-lived (5-minute), single-use pairing code and issues a revocable scoped `device_token` (hashed with SHA-256 server-side; **no Supabase service-role key on the ESP32**).
3. Show the ESP32-CAM status pill flipping to **Live** with heartbeat age & Wi-Fi RSSI (explain NAT-safe device-initiated polling: server never initiates connections into private LAN IPs).
4. Select an occasion (e.g., `smart casual`), keep **Allow Gemini multimodal style critique** checked, and tap **Capture outfit**.
5. Point out:
   - Physical LED transition: **Green (Ready) → Blue (Capturing/Uploading) → Yellow (AI Processing) → Green (Done)**.
   - Live job state progress bar (`queued → capturing → uploaded → classifying → generating_recommendations → completed`).

### Act 3 — Genuine Fashion AI & Multimodal Gemini Analysis (2.5 min)
1. Click **Explore recommendations & full analysis** (switches to **Analysis** tab).
2. Highlight academic AI transparency:
   - Show **Detected Garments** with segmented thumbnails, categories, colour hexes, and explicit **inference mode badge** (distinguishing trained DeepFashion/Polyvore heads vs. zero-shot Fashion-CLIP vs. fallback — never fabricated probabilities).
   - Click **Correct** on an uncertain garment to demonstrate human-in-the-loop correction (`PATCH /api/v1/fashion/analysis/{session_id}/corrections`).
   - Show **Colour Harmony** swatches, scheme, and rule-based score.
   - Show **Gemini Style Advisor** structured multimodal critique (mention strict Pydantic validation, wardrobe-ID grounding preventing hallucinated IDs, and deterministic local fallback if Gemini is offline).
   - Show **Sizing Guidance** guardrail: explain why FitSync refuses to fabricate body measurements from an uncalibrated ESP32-CAM photograph.

### Act 4 — Virtual Try-On (Mode A & Mode B) + Privacy Deletion (2 min)
1. Under **Recommended from your wardrobe**, click **Try on in Studio** on a recommended jacket or top.
2. In **AI Try-On**, demonstrate the **Mode A · 3D Mannequin** vs **Mode B · Camera Photo** toggle:
   - Explain the architectural audit: Mode B disables mannequin screenshot reframing and faceless-mannequin head heuristics so real human photos work safely with CatVTON AutoMasker.
   - Trigger **Generate AI Photo** (explicit user click only — GPU is never auto-invoked per camera frame; mock outputs are transparently labelled).
3. Return to **Analysis** and click **Delete photo** → confirm permanent removal of the private capture image and analysis session (`DELETE /api/v1/fashion/analysis/{session_id}`).

### Act 5 — Smartphone PWA & Q&A Readiness (1 min)
- Open FitSync Studio on a smartphone browser (or Chrome DevTools mobile viewport) to show responsive tabs, touch controls, and authenticated server-proxied frame preview (zero unauthenticated ESP32 stream exposed to the public internet).
