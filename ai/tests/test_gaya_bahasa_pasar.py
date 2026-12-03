"""Gaya understands casual Malay (bahasa pasar), English and mixed messages."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

AI_SERVICE_DIR = Path(__file__).resolve().parents[1] / "service"
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

from smart_fashion.chat_intent import parse_chat_intent  # noqa: E402

# (message, language, intent or None, occasion label fragment or None)
CASES = [
    ("baju ni ok tak nak pegi kenduri esok?", "ms", "critique", "kenduri"),
    ("outfit ni sesuai x utk interview?", "ms", "critique", "interview"),
    ("camne nak match seluar hitam ni?", "ms", None, None),
    ("weh lawa tak baju ni", "ms", "critique", None),
    ("bro hensem tak aku pakai ni gi dinner", "ms", "critique", "dinner"),
    ("nk g lepak mamak, pakai apa ek?", "ms", "recommend", "lepak"),
    ("sy nak pegi raya umah member, bagi idea baju", "ms", "recommend", "raya"),
    ("tolong cadangkan baju utk majlis kahwin kawan", "ms", "recommend", "kahwin"),
    ("kasut ni padan ke dgn seluar jeans aku", "ms", "critique", None),
    ("tukar kasut lain boleh?", "ms", "swap", None),
    ("ganti baju atas dgn yg lebih formal", "ms", "swap", None),
    ("cuaca panas gila, nak pakai apa pegi kelas", "ms", "recommend", "kelas"),
    ("hujan lebat ni, sesuai ke pakai kasut putih", "ms", "critique", None),
    ("mcm mana nk nampak lebih smart utk presentation", "ms", None, "presentation"),
    ("is this ok for my job interview tomorrow?", "en", "critique", "interview"),
    ("what should i wear to a wedding?", "en", "recommend", "wedding"),
    ("swap my shoes for something better", "en", "swap", None),
    ("does this look good for a date?", "en", "critique", "date"),
    ("is this baju kurung ok for raya?", "en", "critique", "raya"),
    ("recommend a batik shirt for the office", "en", "recommend", "office"),
    ("outfit ni okay tak for office?", "ms", "critique", "office"),
    ("can i wear this pergi kenduri?", "ms", "critique", "kenduri"),
    ("this baju kurung sesuai for raya tak?", "ms", "critique", "raya"),
    ("i nak pergi interview esok, what should i wear ah?", "ms", "recommend", "interview"),
    ("so cantik tak this combo lah", "ms", "critique", None),
    ("boleh tak u suggest outfit for convo", "ms", "recommend", "konvokesyen"),
    ("x sure la this shirt ok ke tak", "ms", "critique", None),
    ("lagi formal sikit boleh?", "ms", None, None),
    ("ok", "en", None, None),
    ("can i wear songket to a kenduri?", "en", "critique", "kenduri"),
    ("which kebaya would you suggest for hari raya?", "en", "recommend", "raya"),
]


@pytest.mark.parametrize("message,language,intent,occasion", CASES, ids=[c[0] for c in CASES])
def test_bahasa_pasar_language_intent_occasion(message: str, language: str, intent: str | None, occasion: str | None):
    p = parse_chat_intent(message=message, history=[], has_active_outfit=True)
    assert p.language == language
    if intent:
        assert p.intent == intent
    if occasion:
        assert not p.occasion_assumed
        assert occasion.lower() in p.occasion_label.lower()
