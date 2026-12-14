"""Gaya's picks: right formality, no code-named items, men's hints respected, named garments first, Malay reasons."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

os.environ["FITSYNC_ALLOW_DEV_AUTH"] = "1"
os.environ["FITSYNC_FORCE_LIGHTWEIGHT_AI"] = "1"

import colortheory  # noqa: E402
import main as service_main  # noqa: E402
from smart_fashion import catalog_store as cat_mod  # noqa: E402
from smart_fashion import chat_service  # noqa: E402

client = TestClient(service_main.app)
USER = "gaya-recs-user"
AUTH = {"Authorization": f"Bearer dev:{USER}"}


def _item(item_id: str, name: str, category: str, formality: int, color: str, subtype: str | None = None):
    return cat_mod.CatalogItemRecord(
        id=f"demo-catalog:{item_id}",
        name_en=name,
        name_ms=name,
        category=category,
        subtype=subtype,
        color_hex=color,
        formality=formality,
        is_active=True,
        needs_review=False,
    )


CATALOG = [
    _item("code-top", "Top 1db755", "top", 4, "#f4f4f2"),
    _item("oxford", "White Oxford Shirt", "top", 4, "#f5f5f0"),
    _item("polo", "Green Cable-Knit Polo", "top", 3, "#2f6b3a"),
    _item("trousers", "Charcoal Tailored Trousers", "bottom", 4, "#36383c"),
    _item("cardigan", "Brown Argyle Knit Cardigan", "outerwear", 3, "#7a5230"),
    _item("mules", "Green Nyonya Beaded Heeled Mules", "shoes", 2, "#2f6b3a"),
    _item("kebaya", "Maroon Kebaya with Batik Sarong", "dress", 4, "#7b1e2b", "kebaya"),
    _item("kurung", "Pink Floral Baju Kurung", "dress", 4, "#e8a0b4", "baju kurung"),
]


@pytest.fixture(autouse=True)
def catalog_only_user():
    chat_service.user_wardrobe_registry.reset()
    chat_service.user_wardrobe_registry.set_user_wardrobe(USER, [])
    chat_service.gemini_rate_limiter.reset()
    cat_mod.catalog_store.set_items(CATALOG)
    yield
    cat_mod.catalog_store.reset()
    chat_service.user_wardrobe_registry.reset()


def _ask(message: str) -> dict:
    res = client.post("/api/v1/fashion/chat", headers=AUTH, json={"message": message})
    assert res.status_code == 200, res.text
    return res.json()


def _names(body: dict) -> list[str]:
    return [i["name"] for i in body["recommended_items"]]


def test_interview_skips_items_two_levels_too_casual():
    names = _names(_ask("what should i wear to a job interview?"))
    assert "Green Nyonya Beaded Heeled Mules" not in names
    assert "White Oxford Shirt" in names
    assert "Green Cable-Knit Polo" not in names


def test_code_named_items_never_recommended_even_if_gemini_picks_them(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-only")
    seen: dict = {}

    def fake_gemini(prompt: str, model_name: str, image_bytes=None, mime_type=None, timeout_s=15.0) -> str:
        seen["prompt"] = prompt
        return json.dumps({"reply": "Try this clean top for the office.", "chosen_item_ids": ["demo-catalog:code-top"]})

    monkeypatch.setattr(chat_service, "_call_gemini_chat_raw", fake_gemini)
    body = _ask("recommend an office outfit")
    assert "Top 1db755" not in _names(body)
    assert "demo-catalog:code-top" not in seen["prompt"]


def test_mens_hint_excludes_womens_items():
    names = _names(_ask("bro hensem tak kalau aku pakai baju melayu gi dinner office?"))
    for womens in ("Green Nyonya Beaded Heeled Mules", "Maroon Kebaya with Batik Sarong", "Pink Floral Baju Kurung"):
        assert womens not in names


def test_named_garment_is_recommended_first():
    names = _names(_ask("nak pakai kebaya pergi kenduri, ok tak?"))
    assert names and names[0] == "Maroon Kebaya with Batik Sarong"


def test_missing_named_garment_is_told_to_gemini(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-only")
    seen: dict = {}

    def fake_gemini(prompt: str, model_name: str, image_bytes=None, mime_type=None, timeout_s=15.0) -> str:
        seen["prompt"] = prompt
        return json.dumps({"reply": "Baju Melayu memang segak untuk majlis makan malam pejabat."})

    monkeypatch.setattr(chat_service, "_call_gemini_chat_raw", fake_gemini)
    _ask("bro hensem tak kalau aku pakai baju melayu gi dinner office?")
    assert '"not_in_catalog": ["baju melayu"]' in seen["prompt"]


def test_reasons_are_in_malay_for_malay_messages():
    body = _ask("nk g lepak mamak, pakai apa ek?")
    assert body["language"] == "ms"
    reasons = [i["reason"] for i in body["recommended_items"]]
    assert reasons
    english = list(colortheory.SCHEME_REASON.values()) + ["Formality", "A neutral piece keeps it grounded."]
    for reason in reasons:
        assert not any(text in reason for text in english), reason


def test_one_transient_gemini_error_is_retried(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-only")
    calls = {"n": 0}

    def flaky_gemini(prompt: str, model_name: str, image_bytes=None, mime_type=None, timeout_s=15.0) -> str:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("503 UNAVAILABLE")
        return json.dumps({"reply": "Kemeja putih dan seluar slack sesuai untuk temuduga."})

    monkeypatch.setattr(chat_service, "_call_gemini_chat_raw", flaky_gemini)
    body = _ask("i nak pergi interview esok, what should i wear ah?")
    assert body["provider"] == "gemini_text"
    assert calls["n"] == 2
