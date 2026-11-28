"""Pydantic v2 contracts for Gaya — FitSync AI Stylist & Outfit Suitability Critic Chat."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .trend_radar import TrendNote

SuitabilityVerdict = Literal[
    "suitable",
    "needs_adjustment",
    "not_suitable",
    "recommendation_only",
]
ChatIntent = Literal["critique", "recommend", "swap", "general"]
FallbackReason = Literal[
    "no_consent",
    "no_api_key",
    "timeout",
    "error",
    "rate_limited",
]
WeatherLiteral = Literal["hot", "rainy", "cool", "all"]
ItemSourceLiteral = Literal["wardrobe", "catalog"]
LanguagePreference = Literal["auto", "ms", "en"]
ResolvedLanguage = Literal["ms", "en"]


class ChatMessageTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=1000)


class OutfitChatRequest(BaseModel):
    """Client payload for POST /api/v1/fashion/chat.

    Server-side grounding: wardrobe items and body profile are loaded on the server
    from Supabase (or the demo catalog when the user's wardrobe is empty) — never
    trusted from the client payload.
    """

    message: str = Field(..., min_length=1, max_length=1000)
    history: list[ChatMessageTurn] = Field(default_factory=list, max_length=8)
    occasion: str | None = Field(default=None, max_length=100)
    weather: WeatherLiteral | None = None
    session_id: str | None = Field(default=None, max_length=128)
    active_outfit_ids: list[str] = Field(default_factory=list, max_length=10)
    user_consent_gemini: bool = False
    language: LanguagePreference = "auto"


class SuitabilityCriterion(BaseModel):
    aspect: Literal["occasion", "color_harmony", "formality", "weather"]
    status: Literal["pass", "caution", "fail"]
    note: str


class OutfitSwapSuggestion(BaseModel):
    replace_category: str
    suggested_item_id: str
    suggested_item_name: str
    reason: str
    source: ItemSourceLiteral = "wardrobe"
    verified_in_wardrobe: bool = True


class ChatRecommendedItem(BaseModel):
    item_id: str
    name: str
    category: str
    color: str
    image_url: str | None = None
    score: float
    color_score: int | None = None
    scheme: str | None = None
    reason: str
    verified_in_wardrobe: bool = True
    source: ItemSourceLiteral = "wardrobe"


class GeminiChatSwapRaw(BaseModel):
    replace_category: str = Field(..., min_length=1, max_length=40)
    suggested_item_id: str = Field(..., min_length=1, max_length=128)
    reason: str = Field(..., min_length=3, max_length=300)


class GeminiChatRawOutput(BaseModel):
    """Strict schema validated on every Gemini JSON response."""

    reply: str = Field(..., min_length=5, max_length=1400)
    chosen_item_ids: list[str] = Field(default_factory=list, max_length=6)
    swaps: list[GeminiChatSwapRaw] = Field(default_factory=list, max_length=4)
    follow_up_prompts: list[str] = Field(default_factory=list, max_length=4)
    llm_verdict_opinion: SuitabilityVerdict | None = None


class OutfitChatResponse(BaseModel):
    reply: str
    language: ResolvedLanguage = "en"
    intent: ChatIntent
    trend_notes: list[TrendNote] = Field(default_factory=list)
    verdict: SuitabilityVerdict
    verdict_label: str
    suitability_score: int | None = Field(default=None, ge=0, le=100)
    criteria: list[SuitabilityCriterion] = Field(default_factory=list)
    recommended_items: list[ChatRecommendedItem] = Field(default_factory=list)
    swaps: list[OutfitSwapSuggestion] = Field(default_factory=list)
    follow_up_prompts: list[str] = Field(default_factory=list)
    verdict_disagreement: bool = False
    provider: Literal["gemini_multimodal", "gemini_text", "rule_based_fallback"]
    fallback_reason: FallbackReason | None = None
    model_name: str
    disclaimer: str = (
        "Gaya gives style suggestions based on colour theory and your wardrobe. "
        "Final choice is always yours."
    )
