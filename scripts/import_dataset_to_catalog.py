#!/usr/bin/env python3
"""Import downloaded products from dataset/catalog_metadata.json into FitSync's Demo Catalog.

Reads `dataset/catalog_metadata.json` produced by `scripts/build_dataset.py`,
copies resized web images + thumbnails into `public/demo-catalog/images/retail_catalog/`
and `public/demo-catalog/thumbs/retail_catalog/`, and updates `public/demo-catalog/catalog.json`
idempotently (replacing prior `retail_catalog` items while preserving all other catalog groups).

Usage:
    python scripts/import_dataset_to_catalog.py
    python scripts/import_dataset_to_catalog.py --metadata dataset/catalog_metadata.json --out public/demo-catalog
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from datetime import date
from pathlib import Path

from PIL import Image, ImageOps

from apply_catalog_colors import apply_colors, load_colors

REPO_ROOT = Path(__file__).resolve().parent.parent
GROUP = "retail_catalog"
WEB_MAX_SIDE = 1200
THUMB_MAX_SIDE = 480

BRAND_DISPLAY: dict[str, str] = {
    "bata": "Bata",
    "dr_cardin": "Dr. Cardin",
    "hm": "H&M",
    "padini": "Padini",
    "uniqlo": "Uniqlo",
}


def save_resized(img: Image.Image, path: Path, max_side: int, quality: int) -> tuple[tuple[int, int], int]:
    w, h = img.size
    scale = min(1.0, max_side / float(max(w, h)))
    out_img = img
    if scale < 1.0:
        out_img = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    path.parent.mkdir(parents=True, exist_ok=True)
    out_img.save(path, "JPEG", quality=quality, optimize=True, progressive=True)
    return out_img.size, path.stat().st_size


def map_category(raw_category: str) -> str:
    c = raw_category.strip().lower()
    if any(tok in c for tok in ("pant", "bottom", "jean", "trouser", "chino", "skirt", "short", "seluar")):
        return "bottom"
    if any(tok in c for tok in ("dress", "kurung", "abaya", "jumpsuit")):
        return "dress"
    if any(tok in c for tok in ("jacket", "coat", "blazer", "outer", "cardigan", "hoodie")):
        return "outerwear"
    if any(tok in c for tok in ("shoe", "sneaker", "loafer", "boot", "sandal")):
        return "shoes"
    return "top"


def infer_gender(name: str, product_url: str) -> str:
    text = f" {name} {product_url} ".lower()
    if re.search(r"\b(women|woman|ladies|lady|female)\b", text):
        return "female"
    if re.search(r"\b(men|man|male|boys)\b", text):
        return "male"
    return "unisex"


def infer_sleeve_length(category: str, name: str) -> str | None:
    if category not in ("top", "outerwear", "dress"):
        return None
    text = name.lower()
    if "sleeveless" in text or "no sleeve" in text or "tank" in text:
        return "sleeveless"
    if "long sleeve" in text or "long-sleeve" in text:
        return "long_sleeve"
    return "short_sleeve"


def format_display_name(brand: str, name: str) -> str:
    brand_label = BRAND_DISPLAY.get(brand.lower(), brand.capitalize())
    cleaned = name.strip()
    if cleaned.lower().startswith(brand_label.lower() + " "):
        return cleaned
    return f"{brand_label} · {cleaned}"


def clean_slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "item"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--metadata", type=Path, default=REPO_ROOT / "dataset" / "catalog_metadata.json")
    ap.add_argument("--out", type=Path, default=REPO_ROOT / "public" / "demo-catalog")
    args = ap.parse_args()

    if not args.metadata.is_file():
        raise SystemExit(f"Metadata file not found: {args.metadata}")

    cat_path = args.out / "catalog.json"
    if not cat_path.is_file():
        raise SystemExit(f"Demo catalog file not found: {cat_path}")

    records = json.loads(args.metadata.read_text(encoding="utf-8"))
    demo = json.loads(cat_path.read_text(encoding="utf-8"))

    # Remove previously imported retail_catalog entries and stale image files.
    demo["items"] = [i for i in demo["items"] if i.get("source_group") != GROUP]
    demo["excluded"] = [e for e in demo.get("excluded", []) if not e.get("source_path", "").startswith(f"{GROUP}:")]

    for sub in ("images", "thumbs"):
        group_dir = args.out / sub / GROUP
        if group_dir.is_dir():
            for old_file in group_dir.glob("*.jpg"):
                old_file.unlink()

    taken_ids = {i["id"] for i in demo["items"]}
    new_items = []
    skipped = 0

    for rec in records:
        if rec.get("status") != "downloaded" or not rec.get("local_image"):
            skipped += 1
            continue

        img_path = REPO_ROOT / rec["local_image"]
        if not img_path.is_file():
            skipped += 1
            continue

        raw_bytes = img_path.read_bytes()
        sha256 = hashlib.sha256(raw_bytes).hexdigest()
        # Demo catalog review storage requires lowercase hex IDs (8-64 chars).
        item_id = hashlib.sha256(f"{GROUP}:{rec['id']}".encode("utf-8")).hexdigest()[:16]
        if item_id in taken_ids:
            item_id = hashlib.sha256(f"{GROUP}:{rec['id']}:{sha256}".encode("utf-8")).hexdigest()[:16]
        taken_ids.add(item_id)

        brand = rec.get("brand", "unknown")
        brand_label = BRAND_DISPLAY.get(brand.lower(), brand.capitalize())
        category = map_category(rec.get("category", "tops"))
        gender = infer_gender(rec.get("name", ""), rec.get("product_url", ""))
        sleeve_length = infer_sleeve_length(category, rec.get("name", ""))
        display_name = format_display_name(brand, rec.get("name", "Untitled Product"))
        price = rec.get("price", "").strip()
        product_url = rec.get("product_url", "").strip()

        stem = clean_slug(f"{brand}-{rec.get('category', '')}-{rec.get('name', '')}")
        rel = f"images/{GROUP}/{item_id}-{stem}.jpg"
        thumb_rel = f"thumbs/{GROUP}/{item_id}-{stem}.jpg"

        with Image.open(img_path) as raw_img:
            rgb_img = ImageOps.exif_transpose(raw_img).convert("RGB")
            (ww, wh), wbytes = save_resized(rgb_img, args.out / rel, WEB_MAX_SIDE, 88)
            (tw, th), _ = save_resized(rgb_img, args.out / thumb_rel, THUMB_MAX_SIDE, 82)

        origin_label = f"{brand_label} · {price}" if price else brand_label
        origin_detail_parts = [f"Scraped product photo from {brand_label} Malaysia"]
        if price:
            origin_detail_parts.append(f"Price: {price}")
        if product_url:
            origin_detail_parts.append(f"Source: {product_url}")
        origin_detail_parts.append("Confirm usage rights before production use.")

        new_items.append({
            "id": item_id,
            "image": rel,
            "thumb": thumb_rel,
            "width": ww,
            "height": wh,
            "bytes": wbytes,
            "thumb_width": tw,
            "thumb_height": th,
            "source_group": GROUP,
            "role": "catalog_item",
            "origin": {
                "label": origin_label,
                "detail": " · ".join(origin_detail_parts),
            },
            "source_path": f"{GROUP}:{rec['local_image']}",
            "original_sha256": sha256,
            "display_name": display_name,
            "suggested": {
                "category": category,
                "sleeve_length": sleeve_length,
                "gender": gender,
                "note": price or None,
                "by": f"retail dataset import {date.today().isoformat()}",
            },
            "review": {
                "status": "pending",
                "category": category,
                "name": display_name,
                "rights_confirmed": False,
                "sleeve_length": sleeve_length,
                "gender": gender,
            },
            "flags": ["third_party_source_likely"],
        })

    # Prepend newly imported retail brand garments so they appear first in the Catalog view.
    demo["items"] = new_items + demo["items"]
    demo.setdefault("imports", [])
    demo["imports"] = [i for i in demo["imports"] if i.get("source_group") != GROUP]
    demo["imports"].append({
        "source_group": GROUP,
        "source_archive": "dataset/catalog_metadata.json",
        "catalog_schema": "product-dataset/1",
        "imported_on": date.today().isoformat(),
        "items": len(new_items),
    })

    apply_colors(demo, load_colors())
    serialized = json.dumps(demo, indent=2, ensure_ascii=False) + "\n"
    cat_path.write_text(serialized, encoding="utf-8")

    # Keep the Cloud Run bundled catalog snapshot in sync with public/demo-catalog/catalog.json.
    ai_cat_path = REPO_ROOT / "ai" / "service" / "data" / "public" / "demo-catalog" / "catalog.json"
    if ai_cat_path.parent.is_dir():
        ai_cat_path.write_text(serialized, encoding="utf-8")

    print(f"Imported {len(new_items)} retail items (skipped {skipped}); catalog now has {len(demo['items'])} total items.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
