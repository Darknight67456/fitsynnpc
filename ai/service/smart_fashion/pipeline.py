"""FitSync Module 4 — Fashion AI Inference Pipeline Orchestrator.

Reuses existing FitSync modules (`stylist.py`, `features.py`, `tagger.py`, `colortheory.py`,
`recommend.py`, `compat.py`) in a structured 12-step pipeline:
  1. Receive captured image
  2. Validate image quality
  3. Identify person vs. single garment
  4. Segment visible clothing (SegFormer)
  5. Extract garment crops
  6. Generate Fashion-CLIP embeddings
  7. Classify garment category (trained heads vs. zero-shot explicitly flagged)
  8. Determine garment subtype
  9. Extract dominant colours
 10. Determine supported clothing attributes with configurable confidence threshold
 11. Rank compatible user wardrobe items
 12. Generate multimodal Gemini critique (or deterministic fallback) + structured output
"""
from __future__ import annotations

import base64
import io
import os
import time
import uuid
from typing import Any

import numpy as np
from PIL import Image

import colortheory
import compat
import features
import recommend as R
import stylist
import tagger
from capture.schemas import JobState, QualityWarning
from capture.validation import assess_image_quality

from .gemini_advisor import compute_sizing_guidance, generate_style_feedback
from .schemas import (
    BodyProfileInput,
    ColorPaletteAnalysis,
    DetectedGarment,
    FashionAnalysisResponse,
    ModelWeightsStatus,
    SizeChartRowInput,
    WardrobeCandidateInput,
    WardrobeRecommendationItem,
)

MODEL_VERSION = "fitsync-module4-v1.0"
DEFAULT_CONFIDENCE_THRESHOLD = float(os.getenv("SMART_FASHION_CONFIDENCE_THRESHOLD", "0.45"))


def _ml_runtime_available() -> bool:
    """Check whether torch + transformers are installed in this Python runtime."""
    if os.getenv("FITSYNC_FORCE_LIGHTWEIGHT_AI", "0") == "1":
        return False
    try:
        import torch  # noqa: F401
        import transformers  # noqa: F401
        return True
    except ImportError:
        return False


def inspect_weights_status() -> ModelWeightsStatus:
    """Explicitly distinguish trained classifiers from zero-shot or lightweight fallback."""
    ml_ok = _ml_runtime_available()
    tagger_ok = bool(tagger.trained_model()) if ml_ok else os.path.exists(tagger.MODEL_PATH)
    itemtype_ok = bool(tagger.itemtype_model()) if ml_ok else os.path.exists(tagger.ITEMTYPE_PATH)
    compat_ok = bool(compat.available()) if os.path.exists(compat.MODEL_PATH) else False

    if not ml_ok:
        mode = "lightweight_fallback"
    elif tagger_ok and itemtype_ok:
        mode = "trained_heads"
    elif tagger_ok or itemtype_ok or compat_ok:
        mode = "hybrid_trained_and_zero_shot"
    else:
        mode = "zero_shot_fashion_clip"

    return ModelWeightsStatus(
        fashion_clip_available=ml_ok,
        segformer_available=ml_ok,
        deepfashion_tagger_trained=tagger_ok,
        polyvore_itemtype_trained=itemtype_ok,
        polyvore_compat_trained=compat_ok,
        inference_mode=mode,
        confidence_threshold=DEFAULT_CONFIDENCE_THRESHOLD,
    )


def extract_dominant_colors(img: Image.Image, n: int = 4) -> list[str]:
    """Extract up to N distinct dominant hex colors via PIL median-cut quantization."""
    small = img.convert("RGB").resize((96, 96))
    arr = np.asarray(small)
    # Trim near-pure studio white background pixels when possible
    fg_mask = (arr < 242).any(axis=2)
    if fg_mask.sum() > 80:
        fg_pixels = arr[fg_mask]
        side = int(np.sqrt(len(fg_pixels)))
        if side >= 8:
            small = Image.fromarray(fg_pixels[: side * side].reshape(side, side, 3), mode="RGB")

    quant = small.quantize(colors=max(2, min(n + 2, 8)), method=Image.Quantize.MEDIANCUT)
    palette = quant.getpalette() or []
    counts = sorted(quant.getcolors() or [], reverse=True)
    hexes: list[str] = []
    for _, idx in counts:
        base = idx * 3
        if base + 2 >= len(palette):
            continue
        r, g, b = palette[base], palette[base + 1], palette[base + 2]
        hx = f"#{r:02x}{g:02x}{b:02x}"
        if hx not in hexes:
            hexes.append(hx)
        if len(hexes) >= n:
            break
    return hexes or ["#808080"]


def _crop_to_data_uri(img: Image.Image, size: int = 160) -> str:
    copy = img.copy()
    copy.thumbnail((size, size))
    buf = io.BytesIO()
    copy.convert("RGB").save(buf, format="JPEG", quality=80)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _lightweight_region_fallback(img: Image.Image) -> tuple[list[DetectedGarment], str]:
    """Used ONLY when PyTorch/Transformers are unavailable in a lightweight CPU test env.
    Marks items `uncertain=True` and omits fabricated classification probabilities!"""
    w, h = img.size
    upper_crop = img.crop((int(w * 0.2), int(h * 0.22), int(w * 0.8), int(h * 0.56)))
    lower_crop = img.crop((int(w * 0.22), int(h * 0.56), int(w * 0.78), int(h * 0.92)))

    upper_colors = extract_dominant_colors(upper_crop, n=3)
    lower_colors = extract_dominant_colors(lower_crop, n=3)

    garments = [
        DetectedGarment(
            id=f"det-{uuid.uuid4().hex[:8]}",
            category="top",
            subtype=None,
            label="Upper garment (unverified — ML runtime offline)",
            color_hex=upper_colors[0],
            dominant_colors=upper_colors,
            confidence={},  # NEVER fabricate confidence scores
            inference_source="heuristic_fallback",
            uncertain=True,
            uncertainty_reason="SegFormer / Fashion-CLIP runtime is not loaded in this environment; confirm or edit category.",
            crop_data_uri=_crop_to_data_uri(upper_crop),
        ),
        DetectedGarment(
            id=f"det-{uuid.uuid4().hex[:8]}",
            category="bottom",
            subtype=None,
            label="Lower garment (unverified — ML runtime offline)",
            color_hex=lower_colors[0],
            dominant_colors=lower_colors,
            confidence={},
            inference_source="heuristic_fallback",
            uncertain=True,
            uncertainty_reason="SegFormer / Fashion-CLIP runtime is not loaded in this environment; confirm or edit category.",
            crop_data_uri=_crop_to_data_uri(lower_crop),
        ),
    ]
    return garments, "person"


def _classify_with_ml(
    img: Image.Image,
    weights: ModelWeightsStatus,
    threshold: float,
) -> tuple[list[DetectedGarment], str, list[np.ndarray]]:
    """Run real SegFormer + Fashion-CLIP (+ DeepFashion/Polyvore heads if present)."""
    raw_garments, is_person = stylist.analyze(img)
    image_mode = "person" if is_person else "item"
    if not is_person:
        one = tagger.single_item(img)
        if one:
            raw_garments = [one]
            image_mode = "item"

    if not raw_garments:
        return [], image_mode, []

    crops = [g["crop"] for g in raw_garments]
    embeddings = features.embed_images(crops)
    fv = features.embed_text(R.FORMALITY_PROMPTS)

    detected: list[DetectedGarment] = []
    kept_vecs: list[np.ndarray] = []
    for g, vec in zip(raw_garments, embeddings):
        g["embedding"] = vec
        tagger.refine_garment(g)
        tag_out = tagger.suggest(g["crop"], [])
        fields = tag_out.get("fields", {})
        confs = {
            k: round(float(v), 3)
            for k, v in tag_out.get("confidence", {}).items()
            if isinstance(v, (int, float))
        }

        cat = g.get("category") or fields.get("category") or "top"
        if cat not in ("top", "bottom", "dress", "outerwear", "shoes", "accessory"):
            cat = "top"
        sub = g.get("subtype") or fields.get("subtype")

        cat_conf = confs.get("category")
        is_trained = weights.deepfashion_tagger_trained or weights.polyvore_itemtype_trained
        inf_source = "trained" if is_trained else "segmentation_plus_zero_shot"

        uncertain = False
        uncertain_reason = None
        if cat_conf is not None and cat_conf < threshold:
            uncertain = True
            uncertain_reason = (
                f"Category confidence ({cat_conf:.2f}) is below threshold ({threshold:.2f}); please verify."
            )
        elif not is_trained:
            uncertain_reason = "Zero-shot Fashion-CLIP classification (trained head weights not loaded)."

        dom_colors = extract_dominant_colors(g["crop"], n=3)
        color_hex = g.get("color") or dom_colors[0]
        formality = int(min(5, max(1, round(R.expected_formality(vec, fv)))))
        label = (sub or cat).replace("_", " ").title()

        detected.append(
            DetectedGarment(
                id=f"det-{uuid.uuid4().hex[:8]}",
                category=cat,
                subtype=sub,
                label=label,
                color_hex=color_hex,
                dominant_colors=dom_colors,
                pattern=fields.get("pattern"),
                fabric=fields.get("fabric"),
                season=fields.get("season"),
                formality=formality,
                confidence=confs,
                inference_source=inf_source,
                uncertain=uncertain,
                uncertainty_reason=uncertain_reason,
                area_fraction=round(float(g.get("fraction", 0.0)), 4),
                crop_data_uri=stylist.thumbnail_data_uri(g["crop"]),
            )
        )
        kept_vecs.append(vec)
    return detected, image_mode, kept_vecs


def _rank_wardrobe_recommendations(
    detected: list[DetectedGarment],
    detected_vecs: list[np.ndarray],
    wardrobe: list[WardrobeCandidateInput],
    undertone: str | None,
    limit: int = 6,
) -> list[WardrobeRecommendationItem]:
    """Rank actual user wardrobe items compatible with the detected outfit."""
    if not detected or not wardrobe:
        return []

    by_id = {w.id: w for w in wardrobe}
    style_fn = compat.pair_score if compat.available() else None

    # Use primary detected garment as anchor for color-theory + optional Polyvore style compatibility
    anchor_g = detected[0]
    anchor_payload: dict[str, Any] = {
        "id": "__anchor__",
        "color": anchor_g.color_hex,
        "category": anchor_g.category,
        "subtype": anchor_g.subtype,
    }
    if detected_vecs:
        anchor_payload["embedding"] = detected_vecs[0].tolist()

    cand_payloads = [
        {
            "id": w.id,
            "color": w.color,
            "category": w.category,
            "subtype": w.subtype,
            "embedding": w.embedding,
        }
        for w in wardrobe
    ]

    groups = colortheory.match(anchor_payload, cand_payloads, undertone=undertone, per_group=3, style_fn=style_fn)
    ranked: list[WardrobeRecommendationItem] = []
    seen: set[str] = set()
    for grp in groups:
        for pick in grp.get("picks", []):
            item_id = pick["item_id"]
            if item_id in seen or item_id not in by_id:
                continue
            seen.add(item_id)
            w = by_id[item_id]
            ranked.append(
                WardrobeRecommendationItem(
                    item_id=w.id,
                    name=w.name,
                    category=w.category,
                    color=w.color,
                    image_url=w.image_url,
                    score=round(float(pick["score"]) / 100.0, 3),
                    color_score=int(pick["color_score"]),
                    scheme=pick.get("scheme"),
                    reason=pick.get("reason", "Compatible with detected outfit palette."),
                    verified_in_wardrobe=True,
                )
            )
    ranked.sort(key=lambda r: -r.score)
    return ranked[:limit]


def run_fashion_analysis_pipeline(
    session_id: str,
    user_id: str,
    capture_source: str,
    raw_bytes: bytes,
    mime_type: str,
    created_at: Any,
    updated_at: Any,
    occasion: str = "smart casual",
    wardrobe: list[WardrobeCandidateInput] | None = None,
    body_profile: BodyProfileInput | None = None,
    size_chart: list[SizeChartRowInput] | None = None,
    user_consent_gemini: bool = False,
    existing_quality_warnings: list[dict[str, Any]] | None = None,
    image_url: str | None = None,
    confidence_threshold: float = DEFAULT_CONFIDENCE_THRESHOLD,
    on_stage: Any = None,
) -> FashionAnalysisResponse:
    """Execute the complete Fashion AI + Color Theory + Multimodal Gemini pipeline."""
    t0 = time.perf_counter()
    wardrobe = wardrobe or []

    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    quality_warnings = (
        [QualityWarning.model_validate(w) for w in existing_quality_warnings]
        if existing_quality_warnings is not None
        else assess_image_quality(img)
    )

    if on_stage:
        on_stage(JobState.CLASSIFYING)

    weights = inspect_weights_status()
    detected_vecs: list[np.ndarray] = []
    if weights.fashion_clip_available and weights.segformer_available:
        try:
            detected, image_mode, detected_vecs = _classify_with_ml(img, weights, confidence_threshold)
        except Exception:
            detected, image_mode = _lightweight_region_fallback(img)
            weights = weights.model_copy(update={"inference_mode": "lightweight_fallback"})
    else:
        detected, image_mode = _lightweight_region_fallback(img)

    # Colour palette & harmony scoring (pure rule-based colortheory.py)
    undertone = body_profile.skin_undertone if body_profile else None
    palette_colors: list[str] = []
    for g in detected:
        if g.color_hex not in palette_colors:
            palette_colors.append(g.color_hex)
    if len(palette_colors) < 4:
        for hx in extract_dominant_colors(img, n=4):
            if hx not in palette_colors:
                palette_colors.append(hx)
            if len(palette_colors) >= 4:
                break

    if len(detected) >= 2:
        check_items = [
            {"id": str(i), "color": g.color_hex, "category": g.category, "subtype": g.subtype}
            for i, g in enumerate(detected)
        ]
        verdict = colortheory.check_outfit(check_items, undertone=undertone)
        weakest_idx = int(verdict["weakest"]["item_id"]) if verdict.get("weakest") else None
        palette = ColorPaletteAnalysis(
            dominant_colors=palette_colors,
            harmony_score=int(verdict["score"]),
            scheme=verdict["scheme"],
            reason=verdict["reason"],
            undertone_used=undertone,
            weakest_piece_index=weakest_idx,
        )
    else:
        single_score = colortheory.score_palette(palette_colors[:2], undertone=undertone)
        palette = ColorPaletteAnalysis(
            dominant_colors=palette_colors,
            harmony_score=int(single_score["score"]),
            scheme=single_score["scheme"],
            reason=single_score["reason"],
            undertone_used=undertone,
            weakest_piece_index=None,
        )

    if on_stage:
        on_stage(JobState.GENERATING_RECOMMENDATIONS)

    recommendations = _rank_wardrobe_recommendations(
        detected=detected,
        detected_vecs=detected_vecs,
        wardrobe=wardrobe,
        undertone=undertone,
    )

    style_feedback = generate_style_feedback(
        image_bytes=raw_bytes,
        mime_type=mime_type,
        detected=detected,
        palette=palette,
        recommendations=recommendations,
        wardrobe_candidates=wardrobe,
        occasion=occasion,
        user_consent_gemini=user_consent_gemini,
        preferences={"fit_pref": body_profile.fit_pref} if body_profile else None,
    )

    sizing_guidance = compute_sizing_guidance(
        body_profile=body_profile,
        size_chart=size_chart,
        detected_categories={g.category for g in detected},
    )

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    classification_scores = {
        "inference_mode": weights.inference_mode,
        "confidence_threshold": confidence_threshold,
        "per_item": {g.id: g.confidence for g in detected},
        "uncertain_count": sum(1 for g in detected if g.uncertain),
    }

    return FashionAnalysisResponse(
        session_id=session_id,
        user_id=user_id,
        status=JobState.COMPLETED,
        capture_source=capture_source,
        image_mode=image_mode,  # type: ignore[arg-type]
        image_url=image_url,
        model_version=MODEL_VERSION,
        weights_status=weights,
        quality_warnings=quality_warnings,
        detected_items=detected,
        classification_scores=classification_scores,
        color_palette=palette,
        style_feedback=style_feedback,
        recommendations=recommendations,
        sizing_guidance=sizing_guidance,
        processing_time_ms=elapsed_ms,
        created_at=created_at,
        updated_at=updated_at,
    )
