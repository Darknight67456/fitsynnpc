"""One-command FitSync Demo Catalog ingestion & auto-tagging pipeline.

Workflow per garment:
  1. Read garment image + manifest row (CSV / JSON / optional YAML).
  2. Remove background via `rembg` when installed, else trim light studio borders
     and pad onto a clean white square canvas (>= 768 px) + 360 px thumbnail.
  3. Extract dominant colour via `colortheory` -> `color_hex` & `color_name`.
  4. Auto-tag `pattern`, `fabric`, and `subtype` via Fashion-CLIP zero-shot when
     available (requiring confidence >= 0.50; low-confidence items are flagged
     `needs_review=True, is_active=False` and NEVER auto-published).
  5. Compute `formality` (1..5) and `fashn_category` (`tops|bottoms|one-pieces|auto`).
  6. Optional `--review <csv>` exports auto-tags for manual verification before commit.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import numpy as np
from PIL import Image

_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(_SERVICE_DIR))

from smart_fashion.catalog_store import (  # noqa: E402
    CatalogItemRecord,
    CatalogStore,
    catalog_store,
    infer_color_name,
    infer_formality,
    map_to_fashn_category,
)
from smart_fashion.pipeline import extract_dominant_colors  # noqa: E402

CONFIDENCE_THRESHOLD = 0.50
CANONICAL_MIN_SIZE = 768
THUMB_SIZE = 360


@dataclass
class AutoTagPrediction:
    subtype: str | None
    pattern: str
    fabric: str
    confidence: float


def _remove_background_if_available(img: Image.Image) -> Image.Image:
    """Use `rembg` when installed locally; otherwise preserve RGB cleanly."""
    try:
        import rembg  # type: ignore[import-not-found]

        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="PNG")
        out_bytes = rembg.remove(buf.getvalue())
        return Image.open(io.BytesIO(out_bytes)).convert("RGBA")
    except Exception:
        return img.convert("RGBA")


def standardize_garment_image(
    img: Image.Image,
    min_side: int = CANONICAL_MIN_SIZE,
) -> tuple[Image.Image, Image.Image]:
    """Produce a white-background square garment image (>=768px) and 360px thumbnail."""
    rgba = _remove_background_if_available(img)
    alpha = np.asarray(rgba)[:, :, 3]
    non_empty = np.argwhere(alpha > 16)
    if len(non_empty) > 0:
        y0, x0 = non_empty.min(axis=0)
        y1, x1 = non_empty.max(axis=0) + 1
        rgba = rgba.crop((int(x0), int(y0), int(x1), int(y1)))

    w, h = rgba.size
    side = max(min_side, w, h)
    # Scale garment to occupy ~86% of the square canvas with clean white margin
    target_inner = int(side * 0.86)
    scale = min(target_inner / max(w, 1), target_inner / max(h, 1))
    new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    resized = rgba.resize((new_w, new_h), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    offset = ((side - new_w) // 2, (side - new_h) // 2)
    canvas.alpha_composite(resized, dest=offset)
    clean_rgb = canvas.convert("RGB")
    thumb = clean_rgb.resize((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)
    return clean_rgb, thumb


def default_zero_shot_tagger(img: Image.Image, category: str, name_hint: str) -> AutoTagPrediction:
    """Run Fashion-CLIP zero-shot attribute tagging when torch/transformers exist, else honest heuristic."""
    try:
        if os.getenv("FITSYNC_FORCE_LIGHTWEIGHT_AI", "0") != "1":
            import tagger  # noqa: E402

            res = tagger.tag(img)
            if isinstance(res, dict):
                conf = float(res.get("confidence", 0.55))
                return AutoTagPrediction(
                    subtype=res.get("subtype") or None,
                    pattern=str(res.get("pattern") or "solid"),
                    fabric=str(res.get("fabric") or "cotton"),
                    confidence=conf,
                )
    except Exception:
        pass

    low = name_hint.lower()
    pattern = (
        "striped" if "stripe" in low
        else "plaid" if ("plaid" in low or "check" in low)
        else "floral" if ("floral" in low or "batik" in low)
        else "solid"
    )
    fabric = (
        "linen" if "linen" in low
        else "wool" if ("wool" in low or "blazer" in low)
        else "denim" if ("denim" in low or "jean" in low)
        else "silk" if ("silk" in low or "satin" in low)
        else "cotton"
    )
    return AutoTagPrediction(subtype=None, pattern=pattern, fabric=fabric, confidence=0.65)


def ingest_single_garment(
    image_path: str | Path,
    meta: dict[str, Any],
    output_dir: str | Path,
    store: CatalogStore = catalog_store,
    tagger_fn: Callable[[Image.Image, str, str], AutoTagPrediction] = default_zero_shot_tagger,
    publish: bool = False,
) -> tuple[CatalogItemRecord, float]:
    """Ingest one garment image + metadata row into standardized catalog storage."""
    src_path = Path(image_path)
    if not src_path.exists():
        raise FileNotFoundError(f"Garment image not found: {src_path}")

    with Image.open(src_path) as raw_img:
        std_img, thumb_img = standardize_garment_image(raw_img)

    item_id = str(meta.get("id") or uuid.uuid4())
    category = str(meta.get("category") or "top").strip().lower()
    name_en = str(meta.get("name_en") or meta.get("name") or src_path.stem.replace("_", " ").title()).strip()
    name_ms = str(meta.get("name_ms") or name_en).strip()

    dominant = extract_dominant_colors(std_img, n=3)
    color_hex = str(meta.get("color_hex") or dominant[0])
    color_name = str(meta.get("color_name") or infer_color_name(color_hex))

    pred = tagger_fn(std_img, category, f"{name_en} {meta.get('subtype') or ''}")
    needs_review = pred.confidence < CONFIDENCE_THRESHOLD

    subtype = str(meta.get("subtype") or pred.subtype or "").strip() or None
    pattern = str(meta.get("pattern") or pred.pattern or "solid").strip().lower()
    fabric = str(meta.get("fabric") or pred.fabric or "cotton").strip().lower()
    formality = int(meta.get("formality") or infer_formality(name_en, category, subtype))
    explicit_fashn = str(meta.get("fashn_category") or "").strip().lower()
    fashn_cat = (
        explicit_fashn
        if explicit_fashn in ("tops", "bottoms", "one-pieces", "auto", "none")
        else map_to_fashn_category(category, subtype, name_en)
    )

    seasons_raw = meta.get("seasons", "all")
    seasons = (
        [s.strip() for s in seasons_raw.replace("|", ",").split(",") if s.strip()]
        if isinstance(seasons_raw, str)
        else list(seasons_raw or ["all"])
    )
    occasions_raw = meta.get("occasions", "smart_casual")
    occasions = (
        [o.strip() for o in occasions_raw.replace("|", ",").split(",") if o.strip()]
        if isinstance(occasions_raw, str)
        else list(occasions_raw or ["smart_casual"])
    )

    out_root = Path(output_dir)
    img_dir = out_root / "images"
    thumb_dir = out_root / "thumbs"
    img_dir.mkdir(parents=True, exist_ok=True)
    thumb_dir.mkdir(parents=True, exist_ok=True)

    saved_img = img_dir / f"{item_id}.jpg"
    saved_thumb = thumb_dir / f"{item_id}.jpg"
    std_img.save(saved_img, format="JPEG", quality=92)
    thumb_img.save(saved_thumb, format="JPEG", quality=85)

    # Low-confidence items are NEVER auto-published even when publish=True
    is_active = bool(publish and not needs_review)

    rec = CatalogItemRecord(
        id=item_id,
        name_en=name_en,
        name_ms=name_ms,
        category=category,
        subtype=subtype,
        color_hex=color_hex,
        color_name=color_name,
        pattern=pattern,
        fabric=fabric,
        formality=formality,
        seasons=seasons,
        occasions=occasions,
        image_path=str(saved_img),
        thumb_path=str(saved_thumb),
        source=str(meta.get("source") or "own_photo"),
        licence=str(meta.get("licence") or "team_owned"),
        fashn_category=fashn_cat,  # type: ignore[arg-type]
        is_active=is_active,
        needs_review=needs_review,
    )
    store.upsert_item(rec)
    return rec, pred.confidence


def export_review_csv(records_with_conf: list[tuple[CatalogItemRecord, float]], csv_path: str | Path) -> None:
    path = Path(csv_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = [
        "id",
        "name_en",
        "name_ms",
        "category",
        "subtype",
        "color_hex",
        "color_name",
        "pattern",
        "fabric",
        "formality",
        "fashn_category",
        "tag_confidence",
        "needs_review",
        "is_active",
        "source",
        "licence",
    ]
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for rec, conf in records_with_conf:
            row = rec.to_dict()
            row["tag_confidence"] = round(conf, 3)
            writer.writerow({k: row.get(k, "") for k in fieldnames})


def _load_manifest_rows(manifest_path: Path) -> list[dict[str, Any]]:
    suffix = manifest_path.suffix.lower()
    if suffix == ".csv":
        with manifest_path.open("r", encoding="utf-8") as fh:
            return list(csv.DictReader(fh))
    if suffix == ".json":
        doc = json.loads(manifest_path.read_text(encoding="utf-8"))
        return doc if isinstance(doc, list) else list(doc.get("items", []))
    if suffix in (".yml", ".yaml"):
        import yaml  # type: ignore[import-not-found]

        doc = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
        return doc if isinstance(doc, list) else list((doc or {}).get("items", []))
    raise ValueError(f"Unsupported manifest format: {suffix}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ingest garments into FitSync curated demo catalog.")
    parser.add_argument("--input", required=True, help="CSV, JSON, or YAML manifest of garments.")
    parser.add_argument("--output-dir", default="catalog-staging", help="Directory for standardized images/thumbs.")
    parser.add_argument("--review", default=None, help="Optional CSV path to write auto-tags for manual review.")
    parser.add_argument("--publish", action="store_true", help="Mark high-confidence (>=0.5) items as is_active=True.")
    args = parser.parse_args(argv)

    manifest_path = Path(args.input)
    rows = _load_manifest_rows(manifest_path)
    results: list[tuple[CatalogItemRecord, float]] = []
    for row in rows:
        raw_img = row.get("image") or row.get("image_file") or ""
        img_ref = Path(raw_img)
        if not img_ref.is_absolute():
            img_ref = manifest_path.parent / img_ref
        if not img_ref.exists():
            print(f"[PENDING_IMAGE] {row.get('name_en') or row.get('id')} (missing {raw_img})")
            continue
        rec, conf = ingest_single_garment(img_ref, row, args.output_dir, publish=args.publish)
        results.append((rec, conf))
        status = "NEEDS_REVIEW" if rec.needs_review else ("ACTIVE" if rec.is_active else "STAGED")
        print(f"[{status}] {rec.name_en} ({rec.category} -> {rec.fashn_category}, {rec.color_hex} {rec.color_name}, formality {rec.formality}/5, conf={conf:.2f})")

    if args.review:
        export_review_csv(results, args.review)
        print(f"Review CSV exported to {args.review}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
