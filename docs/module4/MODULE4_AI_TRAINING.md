# FitSync Module 4 — AI Model Training, Audit & Reproducible Evaluation Guide

## 1. Audit of Existing Training Scripts & Model Weights

| Artifact / Script | Status | Audit Findings |
|---|---|---|
| `ai/deepfashion/train_tagger.py` | Present (`tagger.joblib` **MISSING**) | Maps 50 DeepFashion categories → 4 clothing classes (`top`, `bottom`, `dress`, `outerwear`) + pattern/fabric attributes. Uses official `list_eval_partition.txt` split, caches Fashion-CLIP embeddings (`.npz`), fits `LogisticRegression(class_weight='balanced')`. **Audit gaps:** only reports accuracy & macro F1 (no precision, recall, per-class breakdown, confusion matrix, latency, or confidence threshold calibration); `C=2.0` is hardcoded instead of selected on `val`. |
| `ai/polyvore/train_compat.py` | Present (`compat.joblib` **MISSING**) | Uses `mvasil/polyvore-outfits` (`disjoint` subset recommended), generates symmetric pair features `[a*b, |a-b|]`, compares `LogisticRegression` vs `MLPClassifier` on a selection half of `fill_in_blank_valid.json` and reports FITB accuracy on the held-out half. **Audit gaps:** no MRR ranking metric, no duplicate image audit, no latency measurement. |
| `ai/polyvore/train_itemtypes.py` | Present (`itemtype.joblib` **MISSING**) | Reuses `polyvore_emb_*.npz` to classify all 6 FitSync categories (`top`, `bottom`, `dress`, `outerwear`, `shoes`, `accessory`) + 14 accessory subtypes (`CAP_PER_CLASS=1500`, `MIN_PER_SUBTYPE=40`). **Audit gaps:** uses an unstratified 80/20 slice without a separate validation split, no macro F1/confusion matrix/latency. |
| `ai/DATASETS.md` | Present | Records citations for Polyvore Outfits (Vasileva et al., ECCV 2018), DeepFashion (Liu et al., CVPR 2016), Fashion-CLIP (Chia et al., Scientific Reports 2022), Rent the Runway / ModCloth, ANSUR II. **Action:** fill in exact licence strings for Polyvore Outfits and DeepFashion before final academic submission. |

### Current Runtime Weight Status
- `ai/service/tagger.joblib`: **NOT PRESENT** → runtime explicitly reports `deepfashion_tagger_trained: false`
- `ai/service/itemtype.joblib`: **NOT PRESENT** → runtime explicitly reports `polyvore_itemtype_trained: false`
- `ai/service/compat.joblib`: **NOT PRESENT** → runtime explicitly reports `polyvore_compat_trained: false`
- Real benchmark training has **NOT** been executed in this container because raw DeepFashion / Polyvore image datasets and a GPU are not mounted here. **No metrics are fabricated.**

---

## 2. Reproducible Training & Evaluation Workflow

### 2.1 Strict Separation of Training vs. Inference
- **Training runs offline** (Google Colab or dedicated ephemeral RunPod GPU pod) strictly on licensed academic datasets (`DeepFashion`, `Polyvore Outfits`).
- **CatVTON RunPod inference endpoint** (`runpod-worker/`) is completely isolated from training pods.
- **Privacy rule:** Private user photos from the webcam or uploads (`iot-captures` bucket) are **never** automatically added to any training dataset.

### 2.2 Step-by-Step Training Commands (Colab or RunPod Training Pod)

```bash
# 1. Train DeepFashion tagger (saves tagger.joblib + emb_cache_*.npz)
python ai/deepfashion/train_tagger.py \
  --root /workspace/data/deepfashion \
  --out /workspace/models/deepfashion \
  --train 20000 --test 3000 --seed 42

# 2. Train Polyvore compatibility model (saves compat.joblib + polyvore_emb_*.npz)
# Requires HF_TOKEN with dataset access to mvasil/polyvore-outfits
python ai/polyvore/train_compat.py \
  --out /workspace/models/polyvore \
  --subset disjoint --outfits 3000 --fitb 600 --seed 42

# 3. Train Polyvore 6-class category + accessory subtype head (reuses cached embeddings)
python ai/polyvore/train_itemtypes.py \
  --out /workspace/models/polyvore --seed 42

# 4. Run FitSync Module 4 standardized evaluation report
# (produces accuracy, macro precision/recall/F1, per-class metrics, confusion matrix,
#  confidence threshold calibration sweep, duplicate audit, latency p50/p95, and zero-shot delta)
python ai/evaluation/evaluate_models.py \
  --embeddings-npz /workspace/models/deepfashion/eval_embeddings.npz \
  --dataset-version deepfashion-cap-v1 \
  --model-version fitsync-module4-v1.0 \
  --out docs/module4/eval_report_deepfashion.json
```

### 2.3 Evaluation Harness Verification (Synthetic Smoke Only)
To verify the evaluation math without datasets mounted:
```bash
.venv/bin/python ai/evaluation/evaluate_models.py --synthetic-smoke
```
> Any output with `"synthetic_smoke_only": true` verifies code correctness **only** and must **never** be cited as real DeepFashion or Polyvore model accuracy.

---

## 3. Optional RunPod GPU Training Runbook (Cost & Checkpoint Safety)

1. **Pod Selection:** Use a single on-demand **RTX 4000 Ada / L4 / A4000 (16–24 GB VRAM)** pod (NOT the CatVTON serverless inference endpoint).
2. **Spending Limits:** Set a hard RunPod account/pod budget alert (e.g. **\$5–\$10 USD cap**) and auto-stop/terminate timer (`1–2 hours`) before launching.
3. **Checkpoint Management:** Mount a persistent volume at `/workspace/models`, copy `.joblib` and `*_report.json` artifacts to your local machine / Google Drive after training, and **terminate** the pod immediately.
4. **Deploying Weights to FastAPI:** Place `tagger.joblib`, `itemtype.joblib`, and `compat.joblib` into `ai/service/` (or set `TAGGER_PATH`, `ITEMTYPE_PATH`, `COMPAT_PATH` env vars). The `/api/v1/fashion/analyze` response automatically upgrades `weights_status.inference_mode` from `zero_shot_fashion_clip` to `trained_heads`.

---

## 4. Benchmark Results Ledger (Actual Status)

| Experiment | Dataset | Status | Accuracy | Macro F1 | Latency (p50) |
|---|---|---|---:|---:|---:|
| Fashion-CLIP Zero-Shot vs DeepFashion Tagger | DeepFashion CAP | **NOT RUN** (dataset not mounted) | — | — | — |
| Fashion-CLIP Zero-Shot vs Polyvore Item-Type (6-class) | Polyvore Outfits (`disjoint`) | **NOT RUN** (HF dataset auth required) | — | — | — |
| Cosine Similarity vs Polyvore Compatibility (FITB) | Polyvore Outfits (`disjoint`) | **NOT RUN** (HF dataset auth required) | — | — | — |
| SegFormer Clothing Segmentation mIoU | Labelled segmentation masks | **NOT RUN** (labelled masks not mounted) | — | — | — |
| Evaluation Harness Unit & Math Verification | Synthetic verification fixtures | **PASS** (4/4 pytest checks) | N/A (synthetic) | N/A (synthetic) | Verified |
