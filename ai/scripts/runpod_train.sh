#!/usr/bin/env bash
# Train the three FitSync fashion models on a RunPod GPU pod (PyTorch template).
#
# Before running, on the pod:
#   /workspace/fitsync/ai/                 <- this repo's ai/ folder (scripts)
#   /workspace/fitsync/demo-catalog/       <- public/demo-catalog (catalog.json + images), for Malaysian wear
#   /workspace/data/deepfashion/           <- DeepFashion Category & Attribute benchmark (Anno_fine, Eval, Img)
#   export HF_TOKEN=...                    <- Hugging Face token with access to mvasil/polyvore-outfits
#
# Run:  bash /workspace/fitsync/ai/scripts/runpod_train.sh
# Output: /workspace/models/{tagger,itemtype,compat}.joblib and *_report.json. Stop the pod afterwards.
set -euo pipefail

AI=/workspace/fitsync/ai
CATALOG=/workspace/fitsync/demo-catalog
DEEPFASHION=/workspace/data/deepfashion
OUT=/workspace/models
mkdir -p "$OUT"

if [ -z "${HF_TOKEN:-}" ]; then
  echo "Set HF_TOKEN first (Polyvore Outfits is a gated Hugging Face dataset)." >&2
  exit 1
fi

# Same scikit-learn version as the FitSync server, or the saved models will not load there.
pip install --quiet "scikit-learn==1.6.1" joblib transformers datasets huggingface_hub pillow numpy

nvidia-smi --query-gpu=name,memory.total --format=csv,noheader || echo "No GPU visible: training will be slow."

echo "== 1/3 Category, pattern and fabric tagger (DeepFashion + team catalog)"
python "$AI/scripts/export_catalog_labels.py" --catalog "$CATALOG/catalog.json" --out "$OUT/catalog_labels.json"
python "$AI/deepfashion/train_tagger.py" --root "$DEEPFASHION" --out "$OUT" \
  --extra-labels "$OUT/catalog_labels.json" --extra-root "$CATALOG"

echo "== 2/3 Item types: shoes, bags, accessories (Polyvore)"
python "$AI/polyvore/train_itemtypes.py" --out "$OUT"

echo "== 3/3 Outfit compatibility (Polyvore, fill-in-the-blank check)"
python "$AI/polyvore/train_compat.py" --out "$OUT" --outfits 3000 --fitb 600

echo
echo "Done. Reports:"
for f in "$OUT"/*_report.json; do echo "--- $f"; cat "$f"; echo; done
ls -la "$OUT"/*.joblib
echo "Download the three .joblib files and the reports, then STOP the pod to end billing."
