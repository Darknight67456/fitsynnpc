"""Confirmed garment colours: scripts/apply_catalog_colors.py and the catalog files it updates."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from apply_catalog_colors import apply_colors, load_colors  # noqa: E402

CATALOGS = [
    REPO_ROOT / "public" / "demo-catalog" / "catalog.json",
    REPO_ROOT / "ai" / "service" / "data" / "public" / "demo-catalog" / "catalog.json",
]


def _catalog() -> dict:
    return {"items": [{"id": "aa", "review": {"category": "top"}}, {"id": "bb", "review": {"category": "top"}}]}


def test_01_sets_only_the_listed_items():
    catalog = _catalog()
    missing = apply_colors(catalog, {"aa": "#f8f3f6"})
    assert missing == []
    assert catalog["items"][0]["review"] == {"category": "top", "color": "#f8f3f6"}
    assert catalog["items"][1]["review"] == {"category": "top"}


def test_02_reports_ids_that_are_not_in_the_catalog():
    assert apply_colors(_catalog(), {"aa": "#f8f3f6", "zz": "#000000"}) == ["zz"]


def test_03_a_color_taken_off_the_list_is_removed_from_the_catalog():
    catalog = _catalog()
    apply_colors(catalog, {"aa": "#f8f3f6"})
    apply_colors(catalog, {})
    assert "color" not in catalog["items"][0]["review"]


def test_04_rejects_a_color_that_is_not_six_digit_hex(tmp_path):
    path = tmp_path / "colors.json"
    path.write_text(json.dumps({"items": {"aa": {"color": "white"}}}), encoding="utf-8")
    with pytest.raises(SystemExit):
        load_colors(path)


@pytest.mark.parametrize("path", CATALOGS, ids=["frontend", "ai-service"])
def test_05_both_catalog_files_carry_the_confirmed_colors(path):
    items = json.loads(path.read_text(encoding="utf-8"))["items"]
    stored = {i["id"]: i["review"]["color"] for i in items if i["review"].get("color")}
    assert stored == load_colors()
