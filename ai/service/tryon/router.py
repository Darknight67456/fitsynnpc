"""Versioned REST router for FitSync Dual-Engine Virtual Try-On (/api/v1/tryon)."""
from __future__ import annotations

import base64
import hmac
import io
import os
from typing import Any

import requests
from fastapi import APIRouter, Depends, Header, HTTPException
from PIL import Image

from capture.auth import AuthenticatedUser, require_user
from capture.store import CaptureStore, capture_store
from smart_fashion.catalog_store import TryOnCategory, catalog_store, tryon_category
from smart_fashion.chat_service import load_user_wardrobe_and_profile

from .providers.base import TryOnOptions, TryOnProviderError
from .providers.fashn import check_fashn_credits
from .service import (
    TryOnCompareResponse,
    TryOnRequest,
    TryOnResponse,
    execute_tryon,
    tryon_guard,
)


def _decode_b64_image(raw_b64: str) -> bytes:
    cleaned = raw_b64.split(",", 1)[1] if "," in raw_b64 else raw_b64
    return base64.b64decode(cleaned)


def _fallback_swatch_garment_bytes(hex_color: str) -> bytes:
    """Create a clean 512x512 garment placeholder ONLY when a test wardrobe item has no image_url."""
    h = hex_color.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        rgb = tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))
    except Exception:
        rgb = (128, 128, 128)
    img = Image.new("RGB", (512, 512), rgb)  # type: ignore[arg-type]
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def _garment_or_swatch(garment_bytes: bytes | None, category: TryOnCategory, hex_color: str) -> bytes:
    if garment_bytes is not None:
        return garment_bytes
    if category == "shoes":
        # A plain colour square cannot stand in for shoes, and the run would still cost a credit.
        raise HTTPException(status_code=422, detail="These shoes have no usable photo. Add a photo to try them on.")
    return _fallback_swatch_garment_bytes(hex_color)


def _resolve_person_and_garment(
    req: TryOnRequest,
    user: AuthenticatedUser,
    bearer_token: str | None,
    store: CaptureStore,
) -> tuple[bytes, bytes, TryOnCategory]:
    """Verify ownership of session_id and resolve garment_item_id strictly server-side."""
    # 1. Person image (verified session ownership -> 404 for cross-user access)
    person_bytes: bytes | None = None
    if req.session_id:
        try:
            sess = store.get_user_session(user.user_id, req.session_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Capture session not found.") from exc
        if not sess.image_path:
            raise HTTPException(status_code=409, detail="Capture session has no uploaded image.")
        person_bytes = store.frames.load(sess.image_path)
        if not person_bytes:
            raise HTTPException(status_code=404, detail="Captured image could not be loaded.")
    elif req.person_image_base64:
        try:
            person_bytes = _decode_b64_image(req.person_image_base64)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid person_image_base64 payload.") from exc
    else:
        raise HTTPException(status_code=400, detail="Provide either session_id or person_image_base64.")

    # 2. Garment resolution strictly server-side: caller's wardrobe OR active catalog_items
    wardrobe_items, _ = load_user_wardrobe_and_profile(user.user_id, bearer_token=bearer_token)
    wardrobe_match = next((w for w in wardrobe_items if w.id == req.garment_item_id), None)

    if wardrobe_match is not None:
        cat = tryon_category(wardrobe_match.category, wardrobe_match.subtype, wardrobe_match.name)
        if cat == "none":
            raise HTTPException(status_code=422, detail="Bags and accessories cannot be virtually tried on; use Save instead.")
        garment_bytes: bytes | None = None
        if wardrobe_match.image_url and wardrobe_match.image_url.startswith(("http://", "https://")):
            try:
                r = requests.get(wardrobe_match.image_url, timeout=8)
                if r.status_code == 200:
                    garment_bytes = r.content
            except Exception:
                garment_bytes = None
        return person_bytes, _garment_or_swatch(garment_bytes, cat, wardrobe_match.color), cat

    active_cat = catalog_store.get_active_item(req.garment_item_id)
    if active_cat is not None:
        cat = tryon_category(
            active_cat.category, active_cat.subtype, active_cat.name_en, stored=active_cat.fashn_category
        )
        if cat == "none":
            raise HTTPException(status_code=422, detail="Bags and accessories cannot be virtually tried on; use Save instead.")
        garment_bytes = catalog_store.load_item_image_bytes(active_cat)
        return person_bytes, _garment_or_swatch(garment_bytes, cat, active_cat.color_hex), cat

    raise HTTPException(status_code=404, detail="Garment item not found or inactive.")


def build_tryon_router(store: CaptureStore = capture_store) -> APIRouter:
    router = APIRouter(prefix="/api/v1/tryon", tags=["Module 4 — Dual-Engine Virtual Try-On"])

    @router.post("", response_model=TryOnResponse)
    def run_virtual_tryon(
        req: TryOnRequest,
        user: AuthenticatedUser = Depends(require_user),
        authorization: str | None = Header(default=None, alias="Authorization"),
    ) -> TryOnResponse:
        """Run server-grounded virtual try-on via CatVTON (free) or FASHN.ai (premium; shoes are FASHN only)."""
        bearer = (
            authorization[7:].strip()
            if authorization and authorization.lower().startswith("bearer ") and not authorization[7:].strip().startswith("dev:")
            else None
        )
        person_bytes, garment_bytes, fashn_cat = _resolve_person_and_garment(req, user, bearer, store)
        opts = TryOnOptions(mode=req.mode, seed=req.seed, language=req.language)
        try:
            return execute_tryon(
                user_id=user.user_id,
                person_img=person_bytes,
                garment_img=garment_bytes,
                category=fashn_cat,
                requested_provider=req.provider,
                options=opts,
                user_consent_fashn=req.user_consent_fashn,
                storage=store.frames,
            )
        except TryOnProviderError as exc:
            raise HTTPException(
                status_code=422,
                detail={"code": exc.code, "message": exc.message_for(req.language)},
            ) from exc

    @router.post("/compare", response_model=TryOnCompareResponse)
    def compare_tryon_providers(
        req: TryOnRequest,
        user: AuthenticatedUser = Depends(require_user),
        authorization: str | None = Header(default=None, alias="Authorization"),
        x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    ) -> TryOnCompareResponse:
        """Admin/demo endpoint running CatVTON and FASHN side-by-side on identical inputs."""
        # Demo mode: dev auth, or FITSYNC_ALLOW_COMPARE=1 (compare only; logged-in users still required).
        allow_demo = os.getenv("FITSYNC_ALLOW_DEV_AUTH", "0") == "1" or os.getenv("FITSYNC_ALLOW_COMPARE", "0") == "1"
        expected = os.getenv("FITSYNC_ADMIN_KEY", "").strip()
        admin_ok = bool(expected and x_admin_key and hmac.compare_digest(x_admin_key.strip(), expected))
        if not allow_demo and not admin_ok:
            raise HTTPException(status_code=403, detail="Compare mode requires admin key or demo mode.")

        bearer = (
            authorization[7:].strip()
            if authorization and authorization.lower().startswith("bearer ") and not authorization[7:].strip().startswith("dev:")
            else None
        )
        person_bytes, garment_bytes, fashn_cat = _resolve_person_and_garment(req, user, bearer, store)
        opts = TryOnOptions(mode=req.mode, seed=req.seed, language=req.language)

        cat_res: TryOnResponse | None = None
        cat_err: str | None = None
        try:
            cat_res = execute_tryon(
                user_id=user.user_id,
                person_img=person_bytes,
                garment_img=garment_bytes,
                category=fashn_cat,
                requested_provider="catvton",
                options=opts,
                user_consent_fashn=False,
                storage=store.frames,
            )
        except TryOnProviderError as exc:
            cat_err = exc.message_for(req.language)

        fashn_res: TryOnResponse | None = None
        fashn_err: str | None = None
        if not req.user_consent_fashn:
            fashn_err = (
                "Sila benarkan penghantaran foto ke FASHN.ai terlebih dahulu."
                if req.language == "ms"
                else "Enable FASHN.ai photo consent to compare against FASHN."
            )
        else:
            try:
                fashn_res = execute_tryon(
                    user_id=user.user_id,
                    person_img=person_bytes,
                    garment_img=garment_bytes,
                    category=fashn_cat,
                    requested_provider="fashn",
                    options=opts,
                    user_consent_fashn=True,
                    storage=store.frames,
                )
            except TryOnProviderError as exc:
                fashn_err = exc.message_for(req.language)

        return TryOnCompareResponse(
            category=fashn_cat,
            catvton=cat_res,
            fashn=fashn_res,
            catvton_error=cat_err,
            fashn_error=fashn_err,
        )

    @router.get("/credits")
    def get_tryon_credits(
        x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    ) -> dict[str, Any]:
        """Admin-protected FASHN.ai credit balance & daily cap status (0 credits consumed)."""
        expected = os.getenv("FITSYNC_ADMIN_KEY", "").strip()
        allow_dev = os.getenv("FITSYNC_ALLOW_DEV_AUTH", "0") == "1"
        if expected:
            if not x_admin_key or not hmac.compare_digest(x_admin_key.strip(), expected):
                raise HTTPException(status_code=403, detail="Invalid or missing X-Admin-Key.")
        elif not allow_dev:
            raise HTTPException(status_code=403, detail="Admin key required.")

        return {
            "fashn": check_fashn_credits(),
            "usage": tryon_guard.stats(),
        }

    return router
