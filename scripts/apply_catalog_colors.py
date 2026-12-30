#!/usr/bin/env python3
"""Copy the confirmed garment colours in demo_catalog_colors.json into the Demo Catalog.

    python scripts/apply_catalog_colors.py

The app reads each garment's colour from its photo, which goes wrong when hair, skin, the
background or another garment fills more of the picture. A colour listed here is stored as
review.color and used instead. Both catalog.json files are updated (front end and AI service).
The import scripts call apply_colors() too, so a re-import keeps the colours.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
COLORS_PATH = REPO_ROOT / "scripts" / "demo_catalog_colors.json"
CATALOG_PATHS = (
    REPO_ROOT / "public" / "demo-catalog" / "catalog.json",
    REPO_ROOT / "ai" / "service" / "data" / "public" / "demo-catalog" / "catalog.json",
)


def load_colors(path: Path = COLORS_PATH) -> dict[str, str]:
    """Item id -> "#rrggbb"."""
    colors = {}
    for item_id, entry in json.loads(path.read_text(encoding="utf-8"))["items"].items():
        color = str(entry["color"]).lower()
        if not re.fullmatch(r"#[0-9a-f]{6}", color):
            raise SystemExit(f"{path.name}: {item_id} has color {entry['color']!r}; use #rrggbb")
        colors[item_id] = color
    return colors


def apply_colors(catalog: dict, colors: dict[str, str]) -> list[str]:
    """Set review.color on the listed items and clear it elsewhere; returns ids not in the catalog."""
    for item in catalog["items"]:
        item["review"].pop("color", None)
        if item["id"] in colors:
            item["review"]["color"] = colors[item["id"]]
    return sorted(set(colors) - {item["id"] for item in catalog["items"]})


def main() -> None:
    colors = load_colors()
    for path in CATALOG_PATHS:
        raw = path.read_bytes().decode("utf-8")
        catalog = json.loads(raw)
        missing = apply_colors(catalog, colors)
        if missing:
            raise SystemExit(f"ids not in {path}: {missing}")
        text = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
        if "\r\n" in raw:
            text = text.replace("\n", "\r\n")
        path.write_bytes(text.encode("utf-8"))
        print(f"{path.relative_to(REPO_ROOT)}: {len(colors)} confirmed colours")


if __name__ == "__main__":
    main()
