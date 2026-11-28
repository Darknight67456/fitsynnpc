"""Versioned REST router for FitSync Module 4 Smart Fashion Analysis (/api/v1/fashion)."""
from __future__ import annotations

import hmac
import json
import os
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Header, HTTPException, Query, Response, UploadFile

from iot.auth import AuthenticatedUser, require_user
from iot.router import set_auto_analyze_hook
from iot.schemas import JobState, QualityWarning
from iot.store import IoTStore, iot_store, utcnow
from iot.validation import ImageValidationError, validate_uploaded_image

from .chat_schemas import OutfitChatRequest, OutfitChatResponse
from .chat_service import generate_outfit_chat_reply
from .key_config import (
    ApiKeysStatusResponse,
    ApiKeysTestResponse,
    UpdateApiKeysRequest,
    get_api_keys_status,
    test_configured_api_keys,
    update_api_keys,
    verify_admin_key_if_required,
)
from .pipeline import MODEL_VERSION, inspect_weights_status, run_fashion_analysis_pipeline
from .trend_images import _load_caller_wardrobe, invalidate_user_trend_visuals, resolve_trend_visuals
from .trend_radar import TrendsResponse, fetch_trends, summarize_week, trend_store
from .schemas import (
    AnalysisListItem,
    AnalysisListResponse,
    BodyProfileInput,
    CorrectionsRequest,
    FashionAnalysisResponse,
    SizeChartRowInput,
    WardrobeCandidateInput,
)


def _execute_session_job(
    store: IoTStore,
    session_id: str,
    occasion: str = "smart casual",
    wardrobe: list[WardrobeCandidateInput] | None = None,
    body_profile: BodyProfileInput | None = None,
    size_chart: list[SizeChartRowInput] | None = None,
    user_consent_gemini: bool = False,
) -> FashionAnalysisResponse | None:
    sess = store.sessions.get(session_id)
    if not sess or sess.status == JobState.CANCELLED:
        return None
    if not sess.image_path:
        store.update_session_status(session_id, JobState.FAILED, "No captured image attached to session.")
        return None
    raw = store.frames.load(sess.image_path)
    if not raw:
        store.update_session_status(session_id, JobState.FAILED, "Captured image could not be loaded from storage.")
        return None

    try:
        signed_or_proxy = store.frames.create_signed_url(sess.image_path) or f"/api/v1/fashion/analysis/{session_id}/image"
        result = run_fashion_analysis_pipeline(
            session_id=sess.id,
            user_id=sess.user_id,
            device_id=sess.device_id,
            capture_source=sess.capture_source,
            raw_bytes=raw,
            mime_type=sess.image_mime,
            created_at=sess.created_at,
            updated_at=utcnow(),
            occasion=occasion or sess.occasion,
            wardrobe=wardrobe or [],
            body_profile=body_profile,
            size_chart=size_chart,
            user_consent_gemini=user_consent_gemini or sess.user_consent_gemini,
            existing_quality_warnings=sess.quality_warnings,
            image_url=signed_or_proxy,
            on_stage=lambda st: store.update_session_status(session_id, st),
        )
        # Respect user cancellation if it happened mid-flight
        current = store.sessions.get(session_id)
        if current and current.status == JobState.CANCELLED:
            return None
        store.save_analysis(session_id, result.model_dump(mode="json"))
        store.update_session_status(session_id, JobState.COMPLETED)
        return result
    except Exception as exc:
        store.update_session_status(session_id, JobState.FAILED, f"Analysis pipeline error: {exc}")
        return None


def build_fashion_router(store: IoTStore = iot_store) -> APIRouter:
    router = APIRouter(prefix="/api/v1/fashion", tags=["Module 4 — Smart Fashion AI"])

    # Wire IoT frame upload auto-analysis hook to this store
    set_auto_analyze_hook(lambda sid: _execute_session_job(store, sid))

    @router.post("/analyze", response_model=FashionAnalysisResponse)
    async def analyze_outfit(
        background_tasks: BackgroundTasks,
        file: UploadFile | None = File(default=None),
        session_id: str | None = Form(default=None),
        occasion: str = Form(default="smart casual"),
        wardrobe_items: str = Form(default="[]"),
        body_profile: str | None = Form(default=None),
        size_chart: str | None = Form(default=None),
        user_consent_gemini: bool = Form(default=False),
        async_mode: bool = Form(default=False),
        user: AuthenticatedUser = Depends(require_user),
    ) -> FashionAnalysisResponse:
        """Analyze an ESP32-CAM capture session or a direct uploaded outfit photo."""
        try:
            wardrobe_parsed = [
                WardrobeCandidateInput.model_validate(item)
                for item in (json.loads(wardrobe_items) if wardrobe_items else [])
            ]
            profile_parsed = (
                BodyProfileInput.model_validate(json.loads(body_profile))
                if body_profile and body_profile.strip()
                else None
            )
            chart_parsed = (
                [SizeChartRowInput.model_validate(row) for row in json.loads(size_chart)]
                if size_chart and size_chart.strip()
                else None
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid JSON input field: {exc}") from exc

        if session_id:
            try:
                sess = store.get_user_session(user.user_id, session_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="Capture session not found.") from exc
            if not sess.image_path:
                raise HTTPException(status_code=409, detail="Capture session has no uploaded image yet.")
        elif file is not None:
            raw = await file.read()
            try:
                validated = validate_uploaded_image(raw)
            except ImageValidationError as exc:
                status_code = 413 if "exceeds maximum allowed" in str(exc) else 400
                raise HTTPException(status_code=status_code, detail=str(exc)) from exc
            sess = store.create_direct_session(
                user_id=user.user_id,
                raw_bytes=validated.raw_bytes,
                mime=validated.mime_type,
                width=validated.width,
                height=validated.height,
                sha256=validated.sha256,
                quality_warnings=[w.model_dump() for w in validated.quality_warnings],
                occasion=occasion,
                user_consent_gemini=user_consent_gemini,
                capture_source="upload",
            )
        else:
            raise HTTPException(status_code=400, detail="Provide either an uploaded 'file' or an existing 'session_id'.")

        if async_mode:
            store.update_session_status(sess.id, JobState.QUEUED)
            background_tasks.add_task(
                _execute_session_job,
                store,
                sess.id,
                occasion,
                wardrobe_parsed,
                profile_parsed,
                chart_parsed,
                user_consent_gemini,
            )
            return FashionAnalysisResponse(
                session_id=sess.id,
                user_id=sess.user_id,
                device_id=sess.device_id,
                status=JobState.QUEUED,
                capture_source=sess.capture_source,
                image_url=f"/api/v1/fashion/analysis/{sess.id}/image",
                model_version=MODEL_VERSION,
                weights_status=inspect_weights_status(),
                quality_warnings=[QualityWarning.model_validate(w) for w in sess.quality_warnings],
                created_at=sess.created_at,
                updated_at=sess.updated_at,
            )

        result = _execute_session_job(
            store=store,
            session_id=sess.id,
            occasion=occasion,
            wardrobe=wardrobe_parsed,
            body_profile=profile_parsed,
            size_chart=chart_parsed,
            user_consent_gemini=user_consent_gemini,
        )
        if result is None:
            raise HTTPException(status_code=500, detail="Outfit analysis failed or was cancelled.")
        return result

    @router.get("/analyses", response_model=AnalysisListResponse)
    def list_analyses(
        limit: int = 20,
        user: AuthenticatedUser = Depends(require_user),
    ) -> AnalysisListResponse:
        sessions = store.list_user_sessions(user.user_id, limit=max(1, min(limit, 50)))
        items: list[AnalysisListItem] = []
        for s in sessions:
            analysis = store.analyses.get(s.id)
            items.append(
                AnalysisListItem(
                    session_id=s.id,
                    device_id=s.device_id,
                    status=s.status,
                    capture_source=s.capture_source,
                    detected_count=len(analysis.get("detected_items", [])) if analysis else 0,
                    created_at=s.created_at,
                    updated_at=s.updated_at,
                )
            )
        return AnalysisListResponse(analyses=items)

    @router.get("/analysis/{session_id}", response_model=FashionAnalysisResponse)
    def get_analysis(
        session_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> FashionAnalysisResponse:
        try:
            sess, analysis_dict = store.get_analysis(user.user_id, session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Analysis session not found.") from exc

        if analysis_dict:
            merged = dict(analysis_dict)
            merged["status"] = sess.status.value
            merged["updated_at"] = sess.updated_at.isoformat()
            return FashionAnalysisResponse.model_validate(merged)

        return FashionAnalysisResponse(
            session_id=sess.id,
            user_id=sess.user_id,
            device_id=sess.device_id,
            status=sess.status,
            capture_source=sess.capture_source,
            image_url=f"/api/v1/fashion/analysis/{sess.id}/image" if sess.image_path else None,
            model_version=MODEL_VERSION,
            weights_status=inspect_weights_status(),
            quality_warnings=[QualityWarning.model_validate(w) for w in sess.quality_warnings],
            error_message=sess.error_message,
            created_at=sess.created_at,
            updated_at=sess.updated_at,
        )

    @router.get("/analysis/{session_id}/image")
    def get_analysis_image(
        session_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> Response:
        """Serve the private captured image ONLY to its authenticated owner."""
        try:
            sess = store.get_user_session(user.user_id, session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Analysis session not found.") from exc
        if not sess.image_path:
            raise HTTPException(status_code=404, detail="No image stored for this session.")
        raw = store.frames.load(sess.image_path)
        if not raw:
            raise HTTPException(status_code=404, detail="Captured image has been deleted.")
        return Response(content=raw, media_type=sess.image_mime, headers={"Cache-Control": "no-store"})

    @router.patch("/analysis/{session_id}/corrections", response_model=FashionAnalysisResponse)
    def apply_user_corrections(
        session_id: str,
        req: CorrectionsRequest,
        user: AuthenticatedUser = Depends(require_user),
    ) -> FashionAnalysisResponse:
        """Allow users to correct low-confidence / uncertain garment classifications."""
        try:
            sess, analysis_dict = store.get_analysis(user.user_id, session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Analysis session not found.") from exc
        if not analysis_dict:
            raise HTTPException(status_code=409, detail="Analysis is not completed yet.")

        patches = {c.garment_id: c for c in req.corrections}
        updated_items: list[dict[str, Any]] = []
        for item in analysis_dict.get("detected_items", []):
            patch = patches.get(item.get("id", ""))
            if patch:
                if patch.category is not None:
                    item["category"] = patch.category
                    item["label"] = (patch.subtype or patch.category).replace("_", " ").title()
                if patch.subtype is not None:
                    item["subtype"] = patch.subtype
                if patch.color_hex is not None:
                    item["color_hex"] = patch.color_hex
                if patch.pattern is not None:
                    item["pattern"] = patch.pattern
                if patch.fabric is not None:
                    item["fabric"] = patch.fabric
                item["uncertain"] = False
                item["uncertainty_reason"] = None
                item["user_corrected"] = True
            updated_items.append(item)

        analysis_dict["detected_items"] = updated_items
        analysis_dict["updated_at"] = utcnow().isoformat()
        store.save_analysis(session_id, analysis_dict)
        return FashionAnalysisResponse.model_validate(analysis_dict)

    @router.post("/analysis/{session_id}/cancel")
    def cancel_analysis(
        session_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> dict[str, Any]:
        try:
            sess = store.cancel_session(user.user_id, session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Analysis session not found.") from exc
        return {"ok": True, "session_id": sess.id, "status": sess.status.value}

    @router.delete("/analysis/{session_id}")
    def delete_analysis(
        session_id: str,
        user: AuthenticatedUser = Depends(require_user),
    ) -> dict[str, Any]:
        """Permanently delete a capture session, its private image, and its analysis record."""
        try:
            store.delete_session(user.user_id, session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Analysis session not found.") from exc
        return {"ok": True, "deleted": True, "session_id": session_id}

    @router.post("/chat", response_model=OutfitChatResponse)
    def outfit_chat(
        req: OutfitChatRequest,
        user: AuthenticatedUser = Depends(require_user),
        authorization: str | None = Header(default=None, alias="Authorization"),
    ) -> OutfitChatResponse:
        """Gaya — multi-turn, wardrobe-grounded AI stylist and outfit suitability critic."""
        session_analysis: dict[str, Any] | None = None
        session_image_bytes: bytes | None = None
        session_image_mime: str | None = None

        if req.session_id:
            try:
                sess, session_analysis = store.get_analysis(user.user_id, req.session_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="Analysis session not found.") from exc
            if req.user_consent_gemini and sess.image_path:
                session_image_bytes = store.frames.load(sess.image_path)
                session_image_mime = sess.image_mime

        bearer_token: str | None = None
        if authorization and authorization.lower().startswith("bearer "):
            raw_tok = authorization[7:].strip()
            if raw_tok and not raw_tok.startswith("dev:"):
                bearer_token = raw_tok

        return generate_outfit_chat_reply(
            req=req,
            user_id=user.user_id,
            bearer_token=bearer_token,
            session_analysis=session_analysis,
            session_image_bytes=session_image_bytes,
            session_image_mime=session_image_mime,
        )

    @router.get("/trends", response_model=TrendsResponse)
    def get_fashion_trends(
        lang: Literal["en", "ms"] = Query(default="en"),
        user: AuthenticatedUser = Depends(require_user),
        authorization: str | None = Header(default=None, alias="Authorization"),
    ) -> TrendsResponse:
        """Return cached Malaysian fashion trends, weekly summary, and per-user visuals (never calls SerpApi)."""
        bearer_token: str | None = None
        if authorization and authorization.lower().startswith("bearer "):
            raw_tok = authorization[7:].strip()
            if raw_tok and not raw_tok.startswith("dev:"):
                bearer_token = raw_tok

        resp = trend_store.get_response(lang=lang)
        # Load the caller's wardrobe once for all keywords (it used to be fetched per keyword).
        wardrobe = _load_caller_wardrobe(user.user_id, bearer_token) if resp.keywords else []
        enriched = [
            kw.model_copy(
                update={
                    "visual": resolve_trend_visuals(
                        kw.keyword,
                        user_id=user.user_id,
                        bearer_token=bearer_token,
                        wardrobe_items=wardrobe,
                    )
                }
            )
            for kw in resp.keywords
        ]
        return resp.model_copy(update={"keywords": enriched})

    @router.post("/trends/cache/invalidate")
    def invalidate_my_trend_visuals(
        user: AuthenticatedUser = Depends(require_user),
    ) -> dict[str, Any]:
        """Clear the authenticated user's 10-minute TrendVisual cache after wardrobe updates."""
        invalidate_user_trend_visuals(user.user_id)
        return {"ok": True}

    @router.post("/trends/refresh")
    def refresh_fashion_trends(
        group: int | None = Query(default=None, ge=1, le=3),
        include_summary: bool = Query(default=False),
        x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    ) -> dict[str, Any]:
        """Admin-protected manual/cron trigger for refreshing SerpApi trends & weekly summary."""
        expected = os.getenv("FITSYNC_ADMIN_KEY", "").strip()
        if not expected or not x_admin_key or not hmac.compare_digest(x_admin_key.strip(), expected):
            raise HTTPException(status_code=403, detail="Invalid or missing X-Admin-Key.")
        updated = fetch_trends(group=group, store=trend_store)
        summary = summarize_week(store=trend_store) if include_summary else trend_store.get_summary(allow_dev_seed=False)
        return {
            "ok": True,
            "keywords_count": len(updated),
            "summary_updated": bool(include_summary and summary is not None),
        }

    @router.get("/settings/keys", response_model=ApiKeysStatusResponse)
    def read_api_keys_status(
        _user: AuthenticatedUser = Depends(require_user),
    ) -> ApiKeysStatusResponse:
        """Return masked configuration status for Gemini LLM & SerpApi Trend Radar keys."""
        return get_api_keys_status()

    @router.put("/settings/keys", response_model=ApiKeysStatusResponse)
    def save_api_keys_settings(
        req: UpdateApiKeysRequest,
        _user: AuthenticatedUser = Depends(require_user),
        x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    ) -> ApiKeysStatusResponse:
        """Store Gemini / SerpApi keys server-side in git-ignored ai/service/.env (never returned in plaintext)."""
        if not verify_admin_key_if_required(x_admin_key):
            raise HTTPException(status_code=403, detail="Invalid or missing X-Admin-Key.")
        try:
            status = update_api_keys(req)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        trends_refreshed = False
        if req.refresh_trends and status.serpapi_configured:
            fetch_trends(group=None, store=trend_store)
            trends_refreshed = True
        return get_api_keys_status(trends_refreshed=trends_refreshed)

    @router.post("/settings/keys/test", response_model=ApiKeysTestResponse)
    def test_api_keys_endpoint(
        _user: AuthenticatedUser = Depends(require_user),
    ) -> ApiKeysTestResponse:
        """Verify live Gemini & SerpApi connectivity without echoing any secret values."""
        return test_configured_api_keys()

    return router
