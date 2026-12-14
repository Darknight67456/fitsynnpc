"""Bilingual (English + Malay) intent, occasion, formality, and weather parser for Gaya."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from .chat_schemas import ChatIntent, ChatMessageTurn, WeatherLiteral

LanguageLiteral = Literal["en", "ms"]


@dataclass(frozen=True)
class ParsedChatIntent:
    intent: ChatIntent
    language: LanguageLiteral
    occasion_label: str
    target_formality: int
    occasion_assumed: bool
    weather: WeatherLiteral
    weather_explicit: bool
    formality_delta: int = 0
    requested_categories: tuple[str, ...] = ()
    garment_terms: tuple[str, ...] = ()
    wants_mens: bool = False


# Ordered longest/most-specific phrase first so "formal wedding" beats "formal" or "wedding".
OCCASION_FORMALITY_MAP: tuple[tuple[str, int, str], ...] = (
    ("formal wedding", 5, "formal wedding"),
    ("majlis perkahwinan rasmi", 5, "majlis rasmi"),
    ("majlis rasmi", 5, "majlis rasmi"),
    ("majlis makan malam", 5, "majlis makan malam"),
    ("black tie", 5, "black tie"),
    ("dinner gala", 5, "gala dinner"),
    ("gala", 5, "gala"),
    ("convocation", 5, "convocation"),
    ("konvokesyen", 5, "konvokesyen"),
    ("konvo", 5, "konvokesyen"),
    ("convo", 5, "konvokesyen"),
    ("award ceremony", 5, "award ceremony"),
    ("job interview", 4, "job interview"),
    ("office presentation", 4, "office presentation"),
    ("business formal", 4, "business formal"),
    ("board meeting", 4, "board meeting"),
    ("temuduga", 4, "temuduga"),
    ("interview", 4, "job interview"),
    ("corporate", 4, "corporate"),
    ("mesyuarat", 4, "mesyuarat pejabat"),
    ("pejabat", 4, "pejabat"),
    ("office", 4, "office"),
    ("wedding", 4, "wedding"),
    ("majlis perkahwinan", 4, "majlis perkahwinan"),
    ("majlis kahwin", 4, "majlis kahwin"),
    ("akad nikah", 4, "akad nikah"),
    ("bersanding", 4, "majlis bersanding"),
    ("resepsi", 4, "resepsi perkahwinan"),
    ("perkahwinan", 4, "majlis perkahwinan"),
    ("kahwin", 4, "majlis kahwin"),
    ("nikah", 4, "majlis nikah"),
    ("formal", 4, "formal event"),
    ("campus presentation", 3, "campus presentation"),
    ("smart-casual", 3, "smart-casual"),
    ("smart casual", 3, "smart-casual"),
    ("business casual", 3, "business casual"),
    ("semi-formal", 3, "semi-formal"),
    ("semi formal", 3, "semi-formal"),
    ("rumah terbuka", 3, "rumah terbuka"),
    ("open house", 3, "open house"),
    ("hari raya", 3, "Hari Raya"),
    ("aidilfitri", 3, "Hari Raya"),
    ("kenduri", 3, "kenduri"),
    ("raya", 3, "Hari Raya"),
    ("pembentangan", 3, "pembentangan"),
    ("presentation", 3, "presentation"),
    ("jamuan", 3, "jamuan"),
    ("dinner", 3, "dinner"),
    ("date", 3, "date"),
    ("jalan-jalan", 2, "jalan-jalan"),
    ("lepak", 2, "lepak"),
    ("santai", 2, "santai"),
    ("casual", 2, "casual"),
    ("weekend", 2, "weekend"),
    ("shopping", 2, "shopping"),
    ("hangout", 2, "hangout"),
    ("mall", 2, "mall"),
    ("cafe", 2, "cafe"),
    ("kuliah", 2, "kuliah"),
    ("kelas", 2, "kelas"),
    ("kampus", 2, "kampus"),
    ("campus", 2, "campus"),
    ("class", 2, "class"),
    ("everyday", 2, "everyday"),
    ("loungewear", 1, "loungewear"),
    ("workout", 1, "workout"),
    ("jogging", 1, "jogging"),
    ("running", 1, "running"),
    ("sukan", 1, "sukan"),
    ("gym", 1, "gym"),
    ("pajama", 1, "home lounge"),
    ("tidur", 1, "tidur"),
    ("sleep", 1, "sleep"),
    ("rumah", 1, "di rumah"),
    ("home", 1, "home"),
    ("pantai", 1, "pantai"),
    ("beach", 1, "beach"),
)

MALAY_MARKERS = (
    "baju",
    "sesuai",
    "untuk",
    "tukar",
    "cadang",
    "cadangkan",
    "temuduga",
    "kenduri",
    "lepak",
    "santai",
    "hujan",
    "panas",
    "sejuk",
    "kasut",
    "seluar",
    "warna",
    "saya",
    "aku",
    "tak",
    "ni",
    "ini",
    "majlis",
    "pejabat",
    "raya",
    "lebih",
    "boleh",
    "pakai",
    "padan",
    "gaya",
    "cantik",
    "nampak",
    "keluar",
)

# Everyday Malay grammar and chat words, short forms included. English speakers rarely type these,
# unlike Malay nouns such as "baju kurung" or "raya", so two of them are enough to reply in Malay.
MALAY_CHAT_WORDS = frozenset({
    "nak", "nk", "tak", "tk", "x", "takde", "xde", "ni", "tu", "ke", "kat", "dgn", "dengan", "utk", "untuk",
    "yg", "yang", "dah", "da", "belum", "blm", "lagi", "sikit", "je", "jer", "la", "lah", "kan", "ek", "eh",
    "weh", "wei", "jom", "boleh", "bole", "pakai", "pakaikan", "apa", "ape", "camne", "macam", "mcm",
    "mana", "saya", "sy", "aku", "aq", "kau", "awak", "korang", "kita", "pergi", "pegi", "gi", "esok",
    "malam", "mlm", "petang", "pagi", "nanti", "kalau", "kalo", "sebab", "sbb", "tolong", "bagi", "bg",
    "cuba", "nampak", "lawa", "hensem", "segak", "cantik", "sesuai", "padan", "tukar", "ganti", "umah",
    "rumah", "member", "kawan", "gila", "betul",
})
MALAY_CHAT_WORDS_STRONG = MALAY_CHAT_WORDS - {"la", "x", "ni", "tu", "ke", "kan", "eh"}

CRITIQUE_KEYWORDS = (
    "suitable",
    "suit ",
    "critique",
    "appropriate",
    "is this",
    "does this",
    "how does this look",
    "rate my",
    "check my",
    "is my",
    "wear this",
    "okay for",
    "ok for",
    "good for",
    "sesuai",
    "ok tak",
    "oke tak",
    "cantik tak",
    "nampak ok",
    "kritik",
    "padan tak",
    "padan ke",
    "boleh pakai",
    "sesuai ke",
    "sesuai x",
    "ok ke",
    "okay ke",
    "ok x",
    "okey ke",
    "lawa tak",
    "lawa ke",
    "lawa x",
    "hensem tak",
    "hensem ke",
    "segak tak",
    "segak ke",
    "cantik ke",
    "match tak",
    "match ke",
    "jadi tak",
)

SWAP_KEYWORDS = (
    "swap",
    "replace",
    "change the",
    "switch",
    "instead of",
    "better shoes",
    "better jacket",
    "better top",
    "better bottom",
    "what should i fix",
    "what to fix",
    "tukar",
    "ganti",
    "ubah",
)

RECOMMEND_KEYWORDS = (
    "recommend",
    "suggest",
    "what should i wear",
    "what to wear",
    "pick an outfit",
    "build an outfit",
    "give me an outfit",
    "outfit ideas",
    "style me",
    "make it more",
    "make it less",
    "dress it up",
    "dress it down",
    "cadang",
    "cadangkan",
    "nak pakai apa",
    "pakai apa",
    "pakai ape",
    "bagi idea",
    "bg idea",
    "idea baju",
    "idea outfit",
    "suggest",
    "baju apa",
    "lebih formal",
    "lebih santai",
    "lebih kasual",
)

WEATHER_PATTERNS: tuple[tuple[WeatherLiteral, tuple[str, ...]], ...] = (
    ("rainy", ("rainy", "rain", "raining", "hujan", "storm", "ribut", "monsoon", "tengkujuh", "wet")),
    ("hot", ("hot", "humid", "panas", "bahang", "terik", "sunny", "summer", "tropical", "heat")),
    ("cool", ("cool", "cold", "chilly", "sejuk", "aircond", "air-cond", "aircon", "ac room", "winter", "genting", "cameron")),
)

# Specific garments a user may name; the first matching catalog piece is put forward.
GARMENT_TERMS: tuple[str, ...] = (
    "baju melayu", "baju kurung", "kebaya", "batik", "songket", "jubah", "sampin", "songkok",
    "cheongsam", "kurta", "sari", "blazer", "kemeja", "tudung", "selendang", "loafers", "sneakers",
)
# Clear signs the outfit is for a man; women's pieces (heels, kebaya, dresses) are then left out.
MENS_HINTS: tuple[str, ...] = (
    "bro", "abang", "lelaki", "baju melayu", "sampin", "songkok", "men", "mens", "men's", "male", "for him",
)

CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "top": ("top", "shirt", "blouse", "tee", "t-shirt", "polo", "kemeja"),
    "bottom": ("bottom", "pants", "trousers", "jeans", "skirt", "chinos", "seluar", "kain"),
    "outerwear": ("jacket", "blazer", "coat", "cardigan", "outerwear", "hoodie", "jaket"),
    "dress": ("dress", "gown", "jubah", "baju kurung", "kurung"),
    "shoes": ("shoes", "loafers", "sneakers", "heels", "boots", "sandals", "kasut"),
    "accessory": ("bag", "tote", "belt", "watch", "scarf", "accessory", "beg", "tudung"),
}


def _has_phrase(text_lower: str, phrase: str) -> bool:
    if " " in phrase or "-" in phrase:
        return phrase in text_lower
    return bool(re.search(rf"\b{re.escape(phrase)}\b", text_lower))


def detect_language(
    message: str,
    history: list[ChatMessageTurn] | None = None,
    requested_language: Literal["auto", "ms", "en"] = "auto",
) -> LanguageLiteral:
    """Resolve reply language ('ms' | 'en'). Explicit 'ms'/'en' overrides auto detection.

    In 'auto' mode, computes the ratio of Malay function/fashion tokens against total
    words (ratio >= 0.30 -> 'ms', else 'en') so mixed Manglish inputs like
    'outfit ni sesuai tak untuk kenduri?' cleanly resolve to Bahasa Melayu.
    """
    if requested_language == "ms":
        return "ms"
    if requested_language == "en":
        return "en"

    tokens = re.findall(r"[a-zA-Z]+", message.lower())
    if not tokens:
        return "en"

    malay_vocab = set(MALAY_MARKERS) | MALAY_CHAT_WORDS | {"pakaian", "majlis", "hujung", "minggu"}
    chat_hits = sum(1 for tok in tokens if tok in MALAY_CHAT_WORDS)
    strong_hits = sum(1 for tok in tokens if tok in MALAY_CHAT_WORDS_STRONG)
    ratio = sum(1 for tok in tokens if tok in malay_vocab) / len(tokens)
    # Mixed messages ("i nak pergi interview, what should i wear ah?") are Malay speakers writing casually.
    if ratio >= 0.30 or strong_hits >= 1 and chat_hits >= 2:
        return "ms"

    # Carry over Malay if the current message is a very short follow-up and previous user turn was Malay.
    if history and len(tokens) <= 4:
        for turn in reversed(history):
            if turn.role == "user":
                prev_tokens = re.findall(r"[a-zA-Z]+", turn.content.lower())
                if prev_tokens and (sum(1 for t in prev_tokens if t in malay_vocab) / len(prev_tokens)) >= 0.30:
                    return "ms"
                break
    return "en"


def _extract_occasion(text: str) -> tuple[str, int] | None:
    low = text.lower()
    for phrase, formality, canonical in OCCASION_FORMALITY_MAP:
        if _has_phrase(low, phrase):
            return canonical, formality
    return None


def _extract_weather(text: str) -> WeatherLiteral | None:
    low = text.lower()
    for weather_val, kws in WEATHER_PATTERNS:
        if any(_has_phrase(low, kw) for kw in kws):
            return weather_val
    return None


def _extract_formality_delta(text: str) -> int:
    low = text.lower()
    up_phrases = (
        "more formal",
        "dress it up",
        "dress up",
        "smarter",
        "elevate",
        "lebih formal",
        "formal sikit",
        "kemas lagi",
    )
    down_phrases = (
        "more casual",
        "less formal",
        "dress it down",
        "dress down",
        "more relaxed",
        "lebih santai",
        "lebih kasual",
        "kasual sikit",
        "santai sikit",
    )
    if any(p in low for p in up_phrases):
        return 1
    if any(p in low for p in down_phrases):
        return -1
    return 0


def _extract_categories(text: str) -> tuple[str, ...]:
    low = text.lower()
    found = [cat for cat, kws in CATEGORY_KEYWORDS.items() if any(_has_phrase(low, kw) for kw in kws)]
    return tuple(found)


def parse_chat_intent(
    message: str,
    history: list[ChatMessageTurn] | None = None,
    explicit_occasion: str | None = None,
    explicit_weather: WeatherLiteral | None = None,
    has_active_outfit: bool = False,
    requested_language: Literal["auto", "ms", "en"] = "auto",
) -> ParsedChatIntent:
    """Parse user message + recent history into structured intent, formality, weather & language."""
    history = history or []
    lang = detect_language(message, history, requested_language=requested_language)
    low = message.lower()

    delta = _extract_formality_delta(message)
    categories = _extract_categories(message)
    garment_terms = tuple(t for t in GARMENT_TERMS if _has_phrase(low, t))
    wants_mens = any(_has_phrase(low, h) for h in MENS_HINTS)

    # 1. Determine intent
    has_critique = any(kw in low for kw in CRITIQUE_KEYWORDS)
    has_swap = any(_has_phrase(low, kw) for kw in SWAP_KEYWORDS)
    has_recommend = any(kw in low for kw in RECOMMEND_KEYWORDS)

    if has_swap and not has_critique:
        intent: ChatIntent = "swap"
    elif has_critique:
        intent = "critique"
    elif has_recommend or delta != 0:
        intent = "recommend"
    elif has_active_outfit and any(w in low for w in ("color", "colour", "warna", "match", "fit", "look", "wear")):
        intent = "critique"
    elif categories:
        intent = "recommend"
    else:
        intent = "general"

    # 2. Resolve occasion & target formality (explicit param -> current message -> recent history -> default 3)
    msg_for_occasion = message
    if delta != 0:
        msg_for_occasion = re.sub(
            r"\b(more\s+formal|less\s+formal|more\s+casual|more\s+relaxed|"
            r"lebih\s+formal|formal\s+sikit|lebih\s+santai|lebih\s+kasual|"
            r"kasual\s+sikit|santai\s+sikit)\b",
            " ",
            message,
            flags=re.IGNORECASE,
        )

    occ_match = _extract_occasion(explicit_occasion) if explicit_occasion else None
    if not occ_match:
        occ_match = _extract_occasion(msg_for_occasion)

    inherited_from_history = False
    if not occ_match and history:
        for turn in reversed(history):
            if turn.role == "user":
                m = _extract_occasion(turn.content)
                if m:
                    occ_match = m
                    inherited_from_history = True
                    break

    if occ_match:
        occasion_label, base_formality = occ_match
        occasion_assumed = False
    elif explicit_occasion and explicit_occasion.strip():
        occasion_label = explicit_occasion.strip()
        base_formality = 3
        occasion_assumed = True
    else:
        occasion_label = "smart-casual"
        base_formality = 3
        occasion_assumed = True

    # Apply multi-turn relative formality adjustment (e.g., "Make it more formal")
    target_formality = max(1, min(5, base_formality + delta))
    if delta != 0:
        occasion_assumed = False
        if inherited_from_history or occasion_label == "smart-casual":
            formality_names = {
                1: "relaxed lounge",
                2: "casual",
                3: "smart-casual",
                4: "business formal",
                5: "formal event",
            }
            occasion_label = formality_names[target_formality]

    # 3. Resolve weather (explicit param -> current message -> history -> "all")
    weather_val: WeatherLiteral | None = explicit_weather if explicit_weather and explicit_weather != "all" else None
    if not weather_val:
        weather_val = _extract_weather(message)
    if not weather_val and history:
        for turn in reversed(history):
            if turn.role == "user":
                w = _extract_weather(turn.content)
                if w:
                    weather_val = w
                    break

    weather_explicit = weather_val is not None
    return ParsedChatIntent(
        intent=intent,
        language=lang,
        occasion_label=occasion_label,
        target_formality=target_formality,
        occasion_assumed=occasion_assumed,
        weather=weather_val or "all",
        weather_explicit=weather_explicit,
        formality_delta=delta,
        requested_categories=categories,
        garment_terms=garment_terms,
        wants_mens=wants_mens,
    )
