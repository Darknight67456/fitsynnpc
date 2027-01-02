"""Dual-Engine Virtual Try-On orchestrator (CatVTON on RunPod + FASHN.ai tryon-v1.6).

Strict cost, privacy & grounding controls:
1. Per-user daily FASHN cap: FASHN_USER_DAILY_CAP (default 15/day); global cap: FASHN_DAILY_CAP (default 50/day).
2. SHA-256 deduplication cache (`person_img + garment_img + category + mode + seed`) returns
   stored output at 0 credits.
3. Separate PDPA consent (`user_consent_fashn=False` default): FASHN is NEVER called without consent.
4. Low-credit guard: if FASHN balance < 10 credits, `auto` automatically switches to CatVTON.
5. Shoes run on FASHN `tryon-max` only; CatVTON has no footwear category, so there is no fallback.
6. Outputs saved privately to `tryon-results/{user_id}/{run_id}.png` with audit logging.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import threading
import uuid
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, Field

from capture.store import PrivateFrameStorage, capture_store

from .providers.base import (
    FashnMode,
    ProviderChoice,
    ProviderId,
    TryOnCategory,
    TryOnOptions,
    TryOnProviderError,
    TryOnResult,
)
from .providers.catvton_runpod import CatVTONRunPodProvider
from .providers.fashn import FashnTryOnProvider, check_fashn_credits, provider_id_for

logger = logging.getLogger("fitsync.tryon")

USER_DAILY_FASHN_CAP = 15
GLOBAL_DAILY_FASHN_CAP = 50
MIN_CREDITS_FOR_AUTO = 10


class TryOnRequest(BaseModel):
    person_source: Literal["capture", "upload", "mannequin"] = "capture"
    session_id: str | None = Field(default=None, max_length=128)
    person_image_base64: str | None = None
    garment_item_id: str = Field(..., min_length=1, max_length=128)
    provider: ProviderChoice | None = None
    mode: FashnMode = "balanced"
    seed: int = 42
    user_consent_fashn: bool = False
    language: Literal["en", "ms"] = "en"


class TryOnResponse(BaseModel):
    run_id: str
    provider: ProviderId
    model_name: str
    category: TryOnCategory
    latency_ms: int
    credits_used: int
    seed: int
    cached: bool = False
    fallback_used: bool = False
    fallback_reason: str | None = None
    storage_path: str | None = None
    result_image_base64: str
    disclaimer: str = "AI virtual try-on preview only; does not represent physical fit or sizing."


class TryOnCompareResponse(BaseModel):
    category: TryOnCategory
    catvton: TryOnResponse | None = None
    fashn: TryOnResponse | None = None
    catvton_error: str | None = None
    fashn_error: str | None = None


class TryOnUsageGuard:
    """Thread-safe daily FASHN usage counter + SHA-256 result deduplication cache."""

    def __init__(self, user_cap: int | None = None) -> None:
        self._lock = threading.Lock()
        self._fixed_user_cap = user_cap
        self._day: str = date.today().isoformat()
        self._user_counts: dict[str, int] = {}
        self._global_count: int = 0
        self._cache: dict[str, TryOnResult] = {}

    def _rollover_if_needed(self) -> None:
        today = date.today().isoformat()
        if today != self._day:
            self._day = today
            self._user_counts.clear()
            self._global_count = 0

    @property
    def user_cap(self) -> int:
        if self._fixed_user_cap is not None:
            return self._fixed_user_cap
        try:
            return max(0, int(os.getenv("FASHN_USER_DAILY_CAP", str(USER_DAILY_FASHN_CAP))))
        except ValueError:
            return USER_DAILY_FASHN_CAP

    def global_cap(self) -> int:
        try:
            return max(0, int(os.getenv("FASHN_DAILY_CAP", str(GLOBAL_DAILY_FASHN_CAP))))
        except ValueError:
            return GLOBAL_DAILY_FASHN_CAP

    def can_use_fashn(self, user_id: str) -> tuple[bool, str | None]:
        with self._lock:
            self._rollover_if_needed()
            if self._user_counts.get(user_id, 0) >= self.user_cap:
                return False, f"Per-user daily FASHN limit reached ({self.user_cap}/day)."
            if self._global_count >= self.global_cap():
                return False, f"Global daily FASHN limit reached ({self.global_cap()}/day)."
            return True, None

    def record_fashn_credit(self, user_id: str, credits: int = 1) -> None:
        if credits <= 0:
            return
        with self._lock:
            self._rollover_if_needed()
            self._user_counts[user_id] = self._user_counts.get(user_id, 0) + credits
            self._global_count += credits

    def cache_key(
        self,
        person_img: bytes,
        garment_img: bytes,
        category: str,
        mode: str,
        seed: int,
        provider_scope: str,
    ) -> str:
        h = hashlib.sha256()
        h.update(person_img)
        h.update(b"|")
        h.update(garment_img)
        h.update(f"|{category}|{mode}|{seed}|{provider_scope}".encode("utf-8"))
        return h.hexdigest()

    def get_cached(self, key: str) -> TryOnResult | None:
        with self._lock:
            return self._cache.get(key)

    def put_cached(self, key: str, result: TryOnResult) -> None:
        with self._lock:
            self._cache[key] = result

    def stats(self) -> dict[str, Any]:
        with self._lock:
            self._rollover_if_needed()
            return {
                "date": self._day,
                "global_fashn_used": self._global_count,
                "global_fashn_cap": self.global_cap(),
                "per_user_cap": self.user_cap,
                "cached_entries": len(self._cache),
            }

    def reset(self) -> None:
        with self._lock:
            self._user_counts.clear()
            self._global_count = 0
            self._cache.clear()


tryon_guard = TryOnUsageGuard()
catvton_provider = CatVTONRunPodProvider()
fashn_provider = FashnTryOnProvider()


def _log_tryon_event(
    user_id: str,
    provider: str,
    latency_ms: int,
    credits_used: int,
    status: str,
) -> None:
    logger.info(
        json.dumps(
            {
                "event": "fitsync_tryon_run",
                "user_id_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:12],
                "provider": provider,
                "latency_ms": latency_ms,
                "credits_used": credits_used,
                "status": status,
            }
        )
    )


def _save_private_result(user_id: str, run_id: str, image_bytes: bytes, storage: PrivateFrameStorage) -> str:
    return storage.save(f"tryon-results/{user_id}", run_id, image_bytes, mime="image/png")


def _encode_result(
    run_id: str,
    res: TryOnResult,
    category: TryOnCategory,
    fallback_used: bool = False,
    fallback_reason: str | None = None,
) -> TryOnResponse:
    b64 = base64.b64encode(res.image_bytes).decode("ascii")
    return TryOnResponse(
        run_id=run_id,
        provider=res.provider,
        model_name=res.model_name,
        category=category,
        latency_ms=res.latency_ms,
        credits_used=res.credits_used,
        seed=res.seed,
        cached=res.cached,
        fallback_used=fallback_used,
        fallback_reason=fallback_reason,
        storage_path=res.storage_path,
        result_image_base64=f"data:image/png;base64,{b64}",
    )


def _fashn_unavailable_ms(reason_en: str | None) -> str:
    """Malay text for the reasons FASHN may be skipped (the English reasons are set below)."""
    reason = (reason_en or "").lower()
    if "consent" in reason:
        return "Tandakan persetujuan FASHN.ai dahulu untuk menghantar foto."
    if "api_key" in reason:
        return "Kunci FASHN.ai belum ditetapkan pada server."
    if "per-user" in reason:
        return "Had harian FASHN.ai anda sudah habis. Cuba lagi esok."
    if "global" in reason:
        return "Had harian FASHN.ai untuk semua pengguna sudah habis. Cuba lagi esok."
    if "credit" in reason:
        return "Kredit FASHN.ai hampir habis."
    return "FASHN.ai tidak tersedia sekarang."


def _has_sufficient_fashn_credits() -> bool:
    """Check cached/live FASHN balance when configured; fall back to CatVTON if < 10."""
    if os.getenv("FASHN_SKIP_BALANCE_CHECK", "0") == "1":
        return True
    info = check_fashn_credits()
    if not info.get("ok"):
        return False
    total = info.get("total_credits")
    if total is None:
        return True
    return int(total) >= MIN_CREDITS_FOR_AUTO


def execute_tryon(
    *,
    user_id: str,
    person_img: bytes,
    garment_img: bytes,
    category: TryOnCategory,
    requested_provider: ProviderChoice | None,
    options: TryOnOptions,
    user_consent_fashn: bool,
    guard: TryOnUsageGuard = tryon_guard,
    storage: PrivateFrameStorage | None = None,
) -> TryOnResponse:
    """Execute a virtual try-on respecting PDPA consent, daily caps, cache, and fallback."""
    frame_storage = storage or capture_store.frames
    env_default = os.getenv("TRYON_PROVIDER", "auto").strip().lower()
    choice: ProviderChoice = requested_provider or (
        env_default if env_default in ("auto", "catvton", "fashn") else "auto"  # type: ignore[assignment]
    )

    if category == "shoes":
        if requested_provider == "catvton":
            raise TryOnProviderError(
                code="CatVTONUnsupported",
                message_en="CatVTON cannot dress shoes. Shoes are made by FASHN.ai only.",
                message_ms="CatVTON tidak menyokong kasut. Kasut hanya dijana oleh FASHN.ai.",
            )
        choice = "fashn"

    run_id = str(uuid.uuid4())
    fallback_used = False
    fallback_reason: str | None = None

    wants_fashn = choice in ("fashn", "auto")
    fashn_key_present = bool(os.getenv("FASHN_API_KEY", "").strip())

    # 1. Decide whether FASHN is permitted
    use_fashn = False
    if wants_fashn:
        if not user_consent_fashn:
            fallback_reason = "FASHN consent not granted; using CatVTON."
        elif not fashn_key_present:
            fallback_reason = "FASHN_API_KEY not configured; using CatVTON."
        else:
            allowed, cap_msg = guard.can_use_fashn(user_id)
            if not allowed:
                fallback_reason = cap_msg
            elif choice == "auto" and not _has_sufficient_fashn_credits():
                fallback_reason = "FASHN credit balance below 10; using CatVTON."
            else:
                use_fashn = True

        if not use_fashn:
            # The app runs on FASHN only: an explicit FASHN request says why it cannot run
            # instead of quietly producing a CatVTON photo.
            if choice == "fashn":
                raise TryOnProviderError(
                    code="FashnUnavailable",
                    message_en=fallback_reason or "FASHN.ai is not available right now.",
                    message_ms=_fashn_unavailable_ms(fallback_reason),
                )
            fallback_used = True

    # 2. Check SHA-256 deduplication cache BEFORE spending any credit
    if use_fashn:
        # The removal setting changes the picture, so results made with the other setting never match.
        fashn_scope = f"fashn:segfree={int(options.segmentation_free)}"
        ckey = guard.cache_key(person_img, garment_img, category, options.mode, options.seed, fashn_scope)
        cached = guard.get_cached(ckey)
        if cached is not None:
            _log_tryon_event(user_id, cached.provider, 0, 0, "cache_hit")
            cached_copy = TryOnResult(
                image_bytes=cached.image_bytes,
                provider=cached.provider,
                model_name=cached.model_name,
                latency_ms=0,
                credits_used=0,
                seed=cached.seed,
                cached=True,
                storage_path=cached.storage_path,
            )
            return _encode_result(run_id, cached_copy, category)

        try:
            res = fashn_provider.run(person_img, garment_img, category, options)
            rel_path = _save_private_result(user_id, run_id, res.image_bytes, frame_storage)
            stored = TryOnResult(
                image_bytes=res.image_bytes,
                provider=res.provider,
                model_name=res.model_name,
                latency_ms=res.latency_ms,
                credits_used=res.credits_used,
                seed=res.seed,
                cached=False,
                storage_path=rel_path,
            )
            guard.record_fashn_credit(user_id, stored.credits_used)
            guard.put_cached(ckey, stored)
            _log_tryon_event(user_id, stored.provider, stored.latency_ms, stored.credits_used, "completed")
            return _encode_result(run_id, stored, category)
        except TryOnProviderError as exc:
            _log_tryon_event(user_id, provider_id_for(category), 0, 0, f"failed:{exc.code}")
            # An explicit FASHN request never falls back: the user sees FASHN's own message.
            if choice == "fashn":
                raise
            # In `auto` mode (or transient FASHN timeout/error), fall back seamlessly to CatVTON
            fallback_used = True
            fallback_reason = exc.message_for(options.language)

    # 3. CatVTON on RunPod path (default free engine or automatic fallback)
    ckey_cat = guard.cache_key(person_img, garment_img, category, options.mode, options.seed, "catvton")
    cached_cat = guard.get_cached(ckey_cat)
    if cached_cat is not None:
        _log_tryon_event(user_id, cached_cat.provider, 0, 0, "cache_hit")
        cached_copy = TryOnResult(
            image_bytes=cached_cat.image_bytes,
            provider=cached_cat.provider,
            model_name=cached_cat.model_name,
            latency_ms=0,
            credits_used=0,
            seed=cached_cat.seed,
            cached=True,
            storage_path=cached_cat.storage_path,
        )
        return _encode_result(
            run_id,
            cached_copy,
            category,
            fallback_used=fallback_used,
            fallback_reason=fallback_reason,
        )

    cat_res = catvton_provider.run(person_img, garment_img, category, options)
    rel_path = _save_private_result(user_id, run_id, cat_res.image_bytes, frame_storage)
    stored_cat = TryOnResult(
        image_bytes=cat_res.image_bytes,
        provider=cat_res.provider,
        model_name=cat_res.model_name,
        latency_ms=cat_res.latency_ms,
        credits_used=0,
        seed=cat_res.seed,
        cached=False,
        storage_path=rel_path,
    )
    guard.put_cached(ckey_cat, stored_cat)
    _log_tryon_event(user_id, stored_cat.provider, stored_cat.latency_ms, 0, "completed")
    return _encode_result(
        run_id,
        stored_cat,
        category,
        fallback_used=fallback_used,
        fallback_reason=fallback_reason,
    )
