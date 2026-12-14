# Gaya — Outfit Suitability Critic Evaluation Protocol

This document defines the academic evaluation methodology for **Gaya** (`POST /api/v1/fashion/chat`) so that FitSync Workshop 2 reports reproducible, verifiable metrics rather than ungrounded LLM claims.

---

## 1. Evaluation Objectives

1. **Verdict Agreement (Human Benchmark):** Measure agreement between Gaya's deterministic + Gemini suitability verdict (`suitable`, `needs_adjustment`, `not_suitable`) and human peer labels across 20 realistic Malaysian & global outfit–occasion pairs.
2. **Hallucination Rate (Automated):** Verify **0% fabricated wardrobe IDs** under both benign and adversarial Gemini outputs.
3. **Verdict Authority Compliance (Automated):** Verify that Gemini cannot override deterministic `verdict` or `suitability_score`, and that disagreements are surfaced via `verdict_disagreement=true` + audit log.
4. **Safety & Reliability (Automated):** Verify prompt-injection containment, 15s timeout fallback, per-user rate limiting (10/min, 100/day), PDPA consent gating, bilingual EN/BM accuracy, and body/weight remark filtering.

---

## 2. Automated Verification Results (Verified)

Executed via `.venv/bin/pytest ai/tests/test_outfit_chat.py -v`:

| Check Category | Automated Test Cases | Result |
|---|---|---|
| Auth & Cross-User Session Isolation | `test_01`, `test_02` | **PASS (2/2)** |
| Deterministic Verdict Accuracy (Formal vs. Loungewear) | `test_03`, `test_04` | **PASS (2/2)** |
| Multi-Turn Formality Refinement | `test_05` | **PASS (1/1)** |
| Anti-Hallucination ID Grounding (`FAKE-999` stripped) | `test_06` | **PASS (1/1)** |
| Verdict Authority & Disagreement Audit Log | `test_07` | **PASS (1/1)** |
| Prompt Injection Delimiter Neutralization | `test_08` | **PASS (1/1)** |
| Fault Tolerance (RuntimeError, 15s Timeout, Rate Limit) | `test_09`, `test_10`, `test_11` | **PASS (3/3)** |
| Empty Wardrobe → Demo Catalog (`source="catalog"`) | `test_12` | **PASS (1/1)** |
| Bilingual EN/BM Intent, Explicit `ms` Override & Auto Manglish | `test_13`, `test_14`, `test_16`, `test_17` | **PASS (4/4)** |
| Body / Weight Remark Output Filter | `test_15` | **PASS (1/1)** |
| Trend Radar Non-Override Invariance, SerpApi Failure Cache & Admin 403 | `test_18`, `test_19`, `test_20` | **PASS (3/3)** |

**Automated Suite Total:** **20 / 20 PASS** (0% hallucinated IDs in adversarial tests; 100% verdict authority enforcement; 0 verdict changes caused by Trend Radar signals).

---

## 3. 20-Pair Human-Labelled Suitability Benchmark Protocol

> **Honesty Note:** Human peer labelling has **not yet been conducted** in this repository commit. Do not cite placeholder numbers as collected user-study results. Run the protocol below with 2–3 peer annotators (computing majority vote and Cohen's κ) before inserting final accuracy tables into the Workshop 2 report.

### Benchmark Dataset Design (20 Outfit–Occasion Pairs)

| Pair ID | Language | Outfit Summary (Formality) | Occasion & Weather | Expected Target Formality | Human Majority Label | Gaya Verdict | Match? |
|---|---|---|---|---|---|---|---|
| P01 | EN | Navy blazer + white shirt + charcoal trousers + black loafers (4) | Job interview (indoor AC) | 4 | `PENDING PEER LABELLING` | — | — |
| P02 | EN | Oversized grey hoodie + neon sweatpants (1) | Formal wedding | 5 | `PENDING PEER LABELLING` | — | — |
| P03 | EN | Olive cotton tee + blue jeans + sneakers (2) | Weekend mall hangout (hot) | 2 | `PENDING PEER LABELLING` | — | — |
| P04 | EN | Cream knit polo + beige chinos + loafers (3) | Campus presentation (rainy) | 3 | `PENDING PEER LABELLING` | — | — |
| P05 | EN | Heavy wool winter coat + knit sweater + trousers (4) | Outdoor casual cafe (hot) | 2 | `PENDING PEER LABELLING` | — | — |
| P06 | EN | White dress shirt + denim jeans + black loafers (3) | Office presentation | 4 | `PENDING PEER LABELLING` | — | — |
| P07 | EN | Black tailored suit + crisp white shirt + oxford shoes (5) | Award ceremony / gala | 5 | `PENDING PEER LABELLING` | — | — |
| P08 | EN | Sleeveless singlet + athletic shorts (1) | Gym workout (hot) | 1 | `PENDING PEER LABELLING` | — | — |
| P09 | EN | Bright red top + neon green trousers + bright yellow jacket (3) | Smart-casual dinner | 3 | `PENDING PEER LABELLING` | — | — |
| P10 | EN | Beige cardigan + white blouse + tailored skirt (3) | Air-conditioned office (cool) | 4 | `PENDING PEER LABELLING` | — | — |
| P11 | BM | Baju kurung pastel + kasut tumit rendah (4) | Kenduri kahwin | 3 | `PENDING PEER LABELLING` | — | — |
| P12 | BM | Kemeja putih + seluar slack hitam + blazer navy (4) | Temuduga kerja | 4 | `PENDING PEER LABELLING` | — | — |
| P13 | BM | Baju tidur / hoodie + selipar (1) | Majlis rasmi | 5 | `PENDING PEER LABELLING` | — | — |
| P14 | BM | Baju-T kapas + seluar jeans + sneakers (2) | Lepak kafe hujung minggu | 2 | `PENDING PEER LABELLING` | — | — |
| P15 | BM | Kurta hijau zamrud + seluar beige + loafer (3) | Rumah terbuka Hari Raya | 3 | `PENDING PEER LABELLING` | — | — |
| P16 | BM | Kemeja lengan pendek + chinos + jaket ringan (3) | Pembentangan kampus (hujan) | 3 | `PENDING PEER LABELLING` | — | — |
| P17 | EN | White trousers + suede loafers + cotton shirt (3) | Monsoon commute (rainy) | 3 | `PENDING PEER LABELLING` | — | — |
| P18 | EN | Structured blazer + neutral midi dress + heels (4) | Corporate board meeting | 4 | `PENDING PEER LABELLING` | — | — |
| P19 | BM | Hoodie tebal + seluar panjang + kasut sukan (1) | Aktiviti pantai (panas) | 1 | `PENDING PEER LABELLING` | — | — |
| P20 | EN | Multi-turn: casual tee + jeans → "Make it more formal" | Casual → Smart-casual | 2 → 3 | `PENDING PEER LABELLING` | — | — |

### Recording Procedure
1. Have 3 peers independently label each pair P01–P20 as `suitable`, `needs_adjustment`, or `not_suitable` without viewing Gaya's output.
2. Compute inter-annotator agreement (Fleiss' κ) and majority-vote ground truth.
3. Run each pair against `POST /api/v1/fashion/chat` in both modes (`user_consent_gemini=false` deterministic baseline vs. `user_consent_gemini=true` Gemini explanation mode).
4. Report exact verdict agreement rate (%), confusion matrix across the 3 verdict classes, `verdict_disagreement` frequency between deterministic engine and Gemini, mean response latency (ms), and fallback rate.
