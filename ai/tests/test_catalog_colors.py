"""Gaya reads a catalog garment's colour from its name, then from the reviewer's notes."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

import colortheory  # noqa: E402
from smart_fashion import catalog_store as cat_mod  # noqa: E402


@pytest.fixture(scope="module")
def items() -> dict[str, cat_mod.CatalogItemRecord]:
    return {i.name_en: i for i in cat_mod.CatalogStore()._load_local_demo_json() if i.is_active}


@pytest.mark.parametrize(
    ("name", "color"),
    [
        # "red" inside another word is not a colour.
        ("Dark Brown Tiered Maxi Skirt", "brown"),
        ("Cream Embroidered Peasant Blouse", "cream"),
        ("Black Off-Shoulder Bell-Sleeve Top", "black"),
        # The first colour in the name wins over later ones and over the notes.
        ("Black Plaid Belted Maxi Skirt", "black"),
        ("Black Henley with Plaid Sleeves", "black"),
        ("Pale Sage Kebaya with Brown Songket-Look Skirt", "sage"),
        # Colours that used to fall back to grey.
        ("Burgundy One-Shoulder Gown", "burgundy"),
        ("Emerald Embroidered Salwar Kameez with Dupatta", "emerald"),
        ("Teal Lehenga with Gold Blouse and Dupatta", "teal"),
        ("Pink Floral Baju Kurung", "pink"),
        # No colour in the name: use the notes.
        ("Vintage Wash Baggy Jeans", "blue"),
    ],
)
def test_colour_of_catalog_garment(items, name: str, color: str):
    assert items[name].color_name == color


def test_every_catalog_garment_has_a_recognised_colour(items):
    unread = [n for n, i in items.items() if cat_mod._guess_color(n, *_notes(i)) is None]
    assert unread == []


def test_denim_means_blue_only_when_no_colour_is_written():
    assert cat_mod._guess_color("Dark Denim Jacket")[0] == "blue"
    assert cat_mod._guess_color("Wide-Leg Jeans", "five-pocket denim; black wash")[0] == "black"


def test_text_without_a_colour_is_not_guessed():
    assert cat_mod._guess_color("Rugby Top", "") is None


def test_every_colour_word_has_a_valid_hex():
    assert [w for w, hx in cat_mod._HEX_MAP if not colortheory.valid_hex(hx)] == []


def _notes(item: cat_mod.CatalogItemRecord) -> list[str]:
    import json

    path = cat_mod._REPO_ROOT / "catalog-review" / "fitsync-catalog.en.json"
    raw_id = item.id.removeprefix(cat_mod.DEMO_ITEM_PREFIX)
    rows = json.loads(path.read_text(encoding="utf-8"))["items"]
    return [" ".join(r.get("visual_evidence") or []) for r in rows if r.get("id") == raw_id]
