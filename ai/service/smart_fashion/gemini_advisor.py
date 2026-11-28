"""Multimodal Google Gemini fashion advisor with strict Pydantic validation & fallback.

Safety and academic integrity guarantees:
1. API key (`GEMINI_API_KEY`) stays strictly server-side.
2. Image bytes are sent to Gemini ONLY when `user_consent_gemini=True`.
3. Every Gemini response is parsed and validated against `GeminiStructuredOutput` (Pydantic).
4. Recommended wardrobe item IDs are strictly intersected with the caller's actual wardrobe IDs;
   Gemini can NEVER invent wardrobe item IDs.
5. Sizing guidance is computed deterministically ONLY when both `body_profile` measurements and
   `size_chart` rows are supplied — never estimated from an uncalibrated ESP32-CAM photograph.
6. Whenever Gemini is unavailable, unconsented, or fails validation, a deterministic Fashion AI +
   color-theory fallback produces structured feedback cleanly.
"""
from __future__ import annotations

import json
import os
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from .schemas import (
    BodyProfileInput,
    ColorPaletteAnalysis,
    DetectedGarment,
    SizeChartRowInput,
    SizingGuidance,
    StyleFeedback,
    WardrobeCandidateInput,
    WardrobeRecommendationItem,
)

GEMINI_MODEL_DEFAULT = "gemini-3.5-flash"


class GeminiStructuredOutput(BaseModel):
    outfit_summary: str = Field(..., min_length=5, max_length=600)
    color_harmony_analysis: str = Field(..., min_length=5, max_length=600)
    style_compatibility: str = Field(..., min_length=5, max_length=600)
    occasion_suitability: str = Field(..., min_length=5, max_length=600)
    recommended_improvements: list[str] = Field(default_factory=list, max_length=6)
    recommended_item_ids: list[str] = Field(default_factory=list, max_length=8)
    personalized_explanations: list[str] = Field(default_factory=list, max_length=8)


def _strip_code_fences(raw_text: str) -> str:
    text = raw_text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1] if "\n" in text else text
        text = text.rsplit("```", 1)[0]
    return text.strip()


def compute_sizing_guidance(
    body_profile: BodyProfileInput | None,
    size_chart: list[SizeChartRowInput] | None,
    detected_categories: set[str],
) -> SizingGuidance:
    """Deterministic measurement-to-size-chart matcher. Never guesses measurements from photos."""
    if not body_profile or not size_chart:
        return SizingGuidance(
            available=False,
            recommended_sizes=[],
            note=(
                "Sizing guidance requires saved body measurements and a garment size chart. "
                "FitSync does not estimate exact body measurements from an uncalibrated ESP32-CAM photo "
                "or guarantee physical fit from virtual try-on previews."
            ),
        )

    have_measurements = all(
        v is not None and v > 0
        for v in (body_profile.chest, body_profile.waist, body_profile.hips)
    )
    if not have_measurements:
        return SizingGuidance(
            available=False,
            recommended_sizes=[],
            note=(
                "Complete your chest, waist, and hip measurements in your Body Profile to receive "
                "size-chart guidance."
            ),
        )

    matches: list[dict[str, Any]] = []
    for row in size_chart:
        if detected_categories and row.category not in detected_categories:
            continue
        chest_ok = row.chest_min <= float(body_profile.chest or 0) <= row.chest_max
        waist_ok = row.waist_min <= float(body_profile.waist or 0) <= row.waist_max
        hips_ok = row.hips_min <= float(body_profile.hips or 0) <= row.hips_max
        score = int(chest_ok) + int(waist_ok) + int(hips_ok)
        if score >= 2:
            matches.append(
                {
                    "brand": row.brand,
                    "category": row.category,
                    "size": row.size,
                    "matched_dimensions": score,
                    "fit_preference": body_profile.fit_pref or "regular",
                }
            )

    if not matches:
        return SizingGuidance(
            available=False,
            recommended_sizes=[],
            note=(
                "No provided size-chart rows closely matched your saved chest/waist/hip measurements "
                "for the detected garment categories."
            ),
        )

    matches.sort(key=lambda m: -m["matched_dimensions"])
    return SizingGuidance(
        available=True,
        recommended_sizes=matches[:5],
        note=(
            "Based strictly on your saved body profile measurements and the supplied size chart "
            "(not estimated from camera images). Check garment ease for your preferred fit."
        ),
    )


def build_rule_based_feedback(
    detected: list[DetectedGarment],
    palette: ColorPaletteAnalysis,
    recommendations: list[WardrobeRecommendationItem],
    occasion: str,
    reason_prefix: str = "",
) -> StyleFeedback:
    """Deterministic fallback advisor using Fashion AI detections + color theory + wardrobe matches."""
    if detected:
        pieces_txt = ", ".join(
            f"{g.label} ({g.color_hex})" for g in detected
        )
        summary = f"Detected {len(detected)} garment(s): {pieces_txt}."
    else:
        summary = "No garments were confidently isolated in this capture. Try standing back in brighter, even light."

    if palette.harmony_score is not None and palette.scheme:
        color_msg = (
            f"Palette follows a {palette.scheme} scheme (rule-based harmony score {palette.harmony_score}/100). "
            f"{palette.reason}"
        ).strip()
    else:
        color_msg = (
            "Dominant colours were extracted from the visible garment region(s). "
            "Pair bright focal tones with neutral anchors (black, white, beige, navy) for balance."
        )

    uncertain_items = [g for g in detected if g.uncertain]
    improvements: list[str] = []
    if uncertain_items:
        improvements.append(
            "One or more garment classifications had low confidence — review and correct the detected tags if needed."
        )
    if palette.weakest_piece_index is not None and palette.weakest_piece_index < len(detected):
        weak = detected[palette.weakest_piece_index]
        improvements.append(
            f"Consider swapping the {weak.label} ({weak.color_hex}) for a closer neutral or harmonious accent to raise palette balance."
        )
    if recommendations:
        top_pick = recommendations[0]
        improvements.append(
            f"Pair with your '{top_pick.name}' ({top_pick.category}) to complete the look."
        )
    if not improvements:
        improvements.append("Add a contrasting neutral layer or accessory to elevate texture and structure.")

    rec_ids = [r.item_id for r in recommendations[:4]]
    explanations = [
        f"{r.name} ({r.category}): {r.reason}" for r in recommendations[:4]
    ]
    occ_label = occasion.strip() or "everyday smart casual"
    style_compat = (
        f"{reason_prefix}Wardrobe compatibility was ranked using FitSync Fashion AI embeddings and color-theory scoring."
    ).strip()

    return StyleFeedback(
        provider="rule_based_fallback",
        model_name="fitsync-colortheory-fashion-ai-fallback",
        outfit_summary=summary,
        color_harmony_analysis=color_msg,
        style_compatibility=style_compat,
        occasion_suitability=(
            f"Evaluated for '{occ_label}'. Verify formality and footwear against the venue dress code."
        ),
        recommended_improvements=improvements,
        recommended_item_ids=rec_ids,
        personalized_explanations=explanations,
    )


def _call_gemini_multimodal_raw(
    image_bytes: bytes,
    mime_type: str,
    prompt: str,
    model_name: str,
) -> str:
    """Invoke Google Gemini multimodal API server-side (isolated for clean mocking in tests)."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not configured on the server.")
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    response = client.models.generate_content(
        model=model_name,
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
            prompt,
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            temperature=0.3,
        ),
    )
    return response.text or ""


def generate_style_feedback(
    image_bytes: bytes,
    mime_type: str,
    detected: list[DetectedGarment],
    palette: ColorPaletteAnalysis,
    recommendations: list[WardrobeRecommendationItem],
    wardrobe_candidates: list[WardrobeCandidateInput],
    occasion: str,
    user_consent_gemini: bool,
    preferences: dict[str, Any] | None = None,
) -> StyleFeedback:
    """Run Gemini multimodal styling when consented & configured, else deterministic fallback."""
    if not user_consent_gemini or not os.getenv("GEMINI_API_KEY", "").strip():
        prefix = (
            "Gemini multimodal review was not enabled for this capture. "
            if not user_consent_gemini
            else "Gemini API key is not configured on the server; using local Fashion AI fallback. "
        )
        return build_rule_based_feedback(detected, palette, recommendations, occasion, reason_prefix=prefix)

    allowed_ids = {w.id for w in wardrobe_candidates}
    wardrobe_brief = [
        {"id": w.id, "name": w.name, "category": w.category, "color": w.color, "subtype": w.subtype}
        for w in wardrobe_candidates[:25]
    ]
    detected_brief = [
        {
            "category": g.category,
            "subtype": g.subtype,
            "label": g.label,
            "color_hex": g.color_hex,
            "pattern": g.pattern,
            "fabric": g.fabric,
            "uncertain": g.uncertain,
        }
        for g in detected
    ]

    prompt = (
        "You are FitSync's multimodal fashion advisor. Analyze the attached outfit photo together with "
        "the Fashion AI detection context below and return ONLY valid JSON matching this exact schema:\n"
        "{\n"
        '  "outfit_summary": string,\n'
        '  "color_harmony_analysis": string,\n'
        '  "style_compatibility": string,\n'
        '  "occasion_suitability": string,\n'
        '  "recommended_improvements": [string],\n'
        '  "recommended_item_ids": [string],\n'
        '  "personalized_explanations": [string]\n'
        "}\n"
        "STRICT RULES:\n"
        "1. NEVER invent wardrobe item IDs. Every entry in recommended_item_ids MUST appear verbatim in wardrobe_candidates.\n"
        "2. Do NOT estimate exact body measurements (cm/kg) from this uncalibrated photo.\n"
        "3. Do NOT claim guaranteed physical garment sizing or fit accuracy.\n"
        "4. Do NOT output fake ML confidence percentages.\n\n"
        f"Occasion: {occasion or 'smart casual'}\n"
        f"Detected garments: {json.dumps(detected_brief)}\n"
        f"Color analysis: {json.dumps(palette.model_dump())}\n"
        f"Preferences: {json.dumps(preferences or {})}\n"
        f"wardrobe_candidates: {json.dumps(wardrobe_brief)}\n"
    )

    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL_DEFAULT)
    try:
        raw_text = _call_gemini_multimodal_raw(image_bytes, mime_type, prompt, model_name)
        parsed_json = json.loads(_strip_code_fences(raw_text))
        validated = GeminiStructuredOutput.model_validate(parsed_json)
    except (ValidationError, ValueError, RuntimeError, Exception):
        return build_rule_based_feedback(
            detected,
            palette,
            recommendations,
            occasion,
            reason_prefix="Gemini service was unavailable or returned invalid JSON; fell back to local Fashion AI. ",
        )

    # Strictly ground recommended_item_ids against actual user wardrobe (zero hallucinated IDs!)
    verified_ids = [item_id for item_id in validated.recommended_item_ids if item_id in allowed_ids]
    if not verified_ids and recommendations:
        verified_ids = [r.item_id for r in recommendations[:3] if r.item_id in allowed_ids]

    return StyleFeedback(
        provider="gemini_multimodal",
        model_name=model_name,
        outfit_summary=validated.outfit_summary,
        color_harmony_analysis=validated.color_harmony_analysis,
        style_compatibility=validated.style_compatibility,
        occasion_suitability=validated.occasion_suitability,
        recommended_improvements=validated.recommended_improvements,
        recommended_item_ids=verified_ids,
        personalized_explanations=validated.personalized_explanations,
    )
