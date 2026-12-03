"""Pydantic v2 schemas for FitSync Module 4 Fashion AI & Multimodal Gemini Analysis."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from capture.schemas import JobState, QualityWarning

CategoryLiteral = Literal["top", "bottom", "dress", "outerwear", "shoes", "accessory"]


class WardrobeCandidateInput(BaseModel):
    id: str
    name: str
    category: str
    color: str = "#808080"
    subtype: str | None = None
    season: str = "all"
    formality: int = 2
    formality_levels: list[int] | None = None
    image_url: str | None = None
    embedding: list[float] | None = None


class BodyProfileInput(BaseModel):
    height_cm: float | None = None
    weight_kg: float | None = None
    chest: float | None = None
    waist: float | None = None
    hips: float | None = None
    shoulder: float | None = None
    fit_pref: str | None = None
    skin_undertone: Literal["warm", "cool", "neutral"] | None = None


class SizeChartRowInput(BaseModel):
    brand: str
    category: str
    size: str
    chest_min: float
    chest_max: float
    waist_min: float
    waist_max: float
    hips_min: float
    hips_max: float


class DetectedGarment(BaseModel):
    id: str
    category: CategoryLiteral
    subtype: str | None = None
    label: str
    color_hex: str
    dominant_colors: list[str] = Field(default_factory=list)
    pattern: str | None = None
    fabric: str | None = None
    season: str | None = None
    formality: int | None = None
    # Per-field confidence scores are ONLY populated when the underlying model produces them.
    confidence: dict[str, float] = Field(default_factory=dict)
    inference_source: Literal[
        "trained",
        "zero_shot",
        "segmentation_plus_zero_shot",
        "heuristic_fallback",
    ]
    uncertain: bool = False
    uncertainty_reason: str | None = None
    area_fraction: float | None = None
    crop_data_uri: str | None = None
    user_corrected: bool = False


class ColorPaletteAnalysis(BaseModel):
    dominant_colors: list[str] = Field(default_factory=list)
    harmony_score: int | None = None
    scheme: str | None = None
    reason: str = ""
    undertone_used: str | None = None
    weakest_piece_index: int | None = None


class WardrobeRecommendationItem(BaseModel):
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


class SizingGuidance(BaseModel):
    available: bool = False
    recommended_sizes: list[dict[str, Any]] = Field(default_factory=list)
    note: str


class StyleFeedback(BaseModel):
    provider: Literal["gemini_multimodal", "rule_based_fallback"]
    model_name: str
    outfit_summary: str
    color_harmony_analysis: str
    style_compatibility: str
    occasion_suitability: str
    recommended_improvements: list[str] = Field(default_factory=list)
    recommended_item_ids: list[str] = Field(default_factory=list)
    personalized_explanations: list[str] = Field(default_factory=list)
    disclaimer: str = (
        "Style commentary is advisory and is not a calibrated ML probability or physical fit guarantee."
    )


class ModelWeightsStatus(BaseModel):
    fashion_clip_available: bool
    segformer_available: bool
    deepfashion_tagger_trained: bool
    polyvore_itemtype_trained: bool
    polyvore_compat_trained: bool
    inference_mode: Literal[
        "trained_heads",
        "hybrid_trained_and_zero_shot",
        "zero_shot_fashion_clip",
        "lightweight_fallback",
    ]
    confidence_threshold: float


class FashionAnalysisResponse(BaseModel):
    session_id: str
    user_id: str
    status: JobState
    capture_source: str
    image_mode: Literal["person", "item", "unknown"] = "unknown"
    image_url: str | None = None
    model_version: str
    weights_status: ModelWeightsStatus | None = None
    quality_warnings: list[QualityWarning] = Field(default_factory=list)
    detected_items: list[DetectedGarment] = Field(default_factory=list)
    classification_scores: dict[str, Any] = Field(default_factory=dict)
    color_palette: ColorPaletteAnalysis | None = None
    style_feedback: StyleFeedback | None = None
    recommendations: list[WardrobeRecommendationItem] = Field(default_factory=list)
    sizing_guidance: SizingGuidance | None = None
    processing_time_ms: int | None = None
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class GarmentCorrectionPatch(BaseModel):
    garment_id: str
    category: CategoryLiteral | None = None
    subtype: str | None = None
    color_hex: str | None = None
    pattern: str | None = None
    fabric: str | None = None


class CorrectionsRequest(BaseModel):
    corrections: list[GarmentCorrectionPatch] = Field(..., min_length=1)


class AnalysisListItem(BaseModel):
    session_id: str
    status: JobState
    capture_source: str
    detected_count: int = 0
    created_at: datetime
    updated_at: datetime


class AnalysisListResponse(BaseModel):
    analyses: list[AnalysisListItem]
