"""FASHN.ai commercial virtual try-on provider client.

Clothing runs on `tryon-v1.6`; shoes run on `tryon-max`, because v1.6 has no footwear category.

Privacy & reliability guarantees:
- Sends person & garment images strictly as base64 data URIs (no public user URLs).
- Always sets `return_base64=True` so FASHN retains outputs for ~60 min only.
- Polls `GET https://api.fashn.ai/v1/status/{id}` every 1.5 s up to 60 s timeout.
- Maps FASHN errors (including `PoseError`) to friendly EN/BM guidance with 0 credits charged.
"""
from __future__ import annotations

import base64
import os
import time
from typing import Any

import requests

from .base import ProviderId, TryOnCategory, TryOnOptions, TryOnProviderError, TryOnResult

FASHN_BASE_URL = "https://api.fashn.ai/v1"
FASHN_MODEL_NAME = "tryon-v1.6"
FASHN_SHOES_MODEL_NAME = "tryon-max"
FASHN_POLL_INTERVAL_S = 1.5
FASHN_POLL_TIMEOUT_S = 60.0


def _to_base64_data_uri(raw: bytes) -> str:
    mime = "image/png" if raw[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


def _decode_output_image(item: str) -> bytes:
    if item.startswith("data:") and "," in item:
        return base64.b64decode(item.split(",", 1)[1])
    if item.startswith("http://") or item.startswith("https://"):
        r = requests.get(item, timeout=15)
        r.raise_for_status()
        return r.content
    return base64.b64decode(item)


def map_fashn_error(error_obj: Any) -> TryOnProviderError:
    """Translate FASHN API error objects into friendly bilingual EN/BM errors."""
    name = ""
    msg = ""
    if isinstance(error_obj, dict):
        name = str(error_obj.get("name") or error_obj.get("code") or "")
        msg = str(error_obj.get("message") or "")
    else:
        msg = str(error_obj or "")

    combined = f"{name} {msg}".lower()
    if "poseerror" in combined or "pose" in combined or "body" in combined:
        return TryOnProviderError(
            code="PoseError",
            message_en="Full body not detected — stand facing the camera, head to feet in frame.",
            message_ms="Badan penuh tidak dikesan — berdiri menghadap kamera, kepala hingga kaki dalam bingkai.",
            chargeable=False,
        )
    if "contentmoderation" in combined or "moderation" in combined or "nsfw" in combined:
        return TryOnProviderError(
            code="ContentModerationError",
            message_en="Photo was blocked by safety moderation. Try a clear, clothed full-body photo.",
            message_ms="Foto disekat oleh penapis keselamatan. Cuba foto badan penuh berpakaian yang jelas.",
            chargeable=False,
        )
    if "image" in combined and ("load" in combined or "invalid" in combined):
        return TryOnProviderError(
            code="ImageLoadError",
            message_en="Could not read the person or garment image. Try a standard JPEG or PNG photo.",
            message_ms="Tidak dapat membaca foto pengguna atau pakaian. Cuba foto JPEG atau PNG biasa.",
            chargeable=False,
        )
    return TryOnProviderError(
        code=name or "FashnError",
        message_en=msg or "FASHN.ai could not generate this try-on right now.",
        message_ms="FASHN.ai tidak dapat menjana cuba pakai buat masa ini.",
        chargeable=False,
    )


def check_fashn_credits(api_key: str | None = None) -> dict[str, Any]:
    """Query FASHN.ai `GET /v1/credits` (costs 0 credits)."""
    key = (api_key or os.getenv("FASHN_API_KEY", "")).strip()
    if not key:
        return {"configured": False, "ok": False, "total_credits": None, "message": "FASHN_API_KEY is not set."}
    try:
        resp = requests.get(
            f"{FASHN_BASE_URL}/credits",
            headers={"Authorization": f"Bearer {key}"},
            timeout=10,
        )
        if resp.status_code != 200:
            return {
                "configured": True,
                "ok": False,
                "total_credits": None,
                "message": f"FASHN returned HTTP {resp.status_code}.",
            }
        data = resp.json()
        credits_block = data.get("credits") if isinstance(data.get("credits"), dict) else data
        total = credits_block.get("total")
        if total is None:
            total = credits_block.get("on_demand", 0) + credits_block.get("subscription", 0)
        total_int = int(total) if isinstance(total, (int, float)) else None
        return {
            "configured": True,
            "ok": True,
            "total_credits": total_int,
            "message": (
                f"Connected to FASHN.ai ({total_int} credits available)."
                if total_int is not None
                else "Connected to FASHN.ai."
            ),
        }
    except Exception as exc:
        return {
            "configured": True,
            "ok": False,
            "total_credits": None,
            "message": f"FASHN check failed: {type(exc).__name__}",
        }


def _build_request(
    person_img: bytes,
    garment_img: bytes,
    category: TryOnCategory,
    options: TryOnOptions,
) -> dict[str, Any]:
    """The `POST /v1/run` body for this category."""
    person = _to_base64_data_uri(person_img)
    garment = _to_base64_data_uri(garment_img)
    if category == "shoes":
        return {
            "model_name": FASHN_SHOES_MODEL_NAME,
            "inputs": {
                "model_image": person,
                "product_image": garment,
                # Fixed on purpose: 'balanced' at 1k costs 1 credit, 'quality' costs 2.
                "generation_mode": "balanced",
                "resolution": "1k",
                "num_images": 1,
                "seed": options.seed,
                "return_base64": True,
            },
        }
    return {
        "model_name": FASHN_MODEL_NAME,
        "inputs": {
            "model_image": person,
            "garment_image": garment,
            "category": category,
            "mode": options.mode,
            "garment_photo_type": options.garment_photo_type,
            "num_samples": options.num_samples,
            "segmentation_free": options.segmentation_free,
            "seed": options.seed,
            "return_base64": True,
            "moderation_level": "conservative",
        },
    }


def provider_id_for(category: TryOnCategory) -> ProviderId:
    return "fashn_max" if category == "shoes" else "fashn_v1_6"


class FashnTryOnProvider:
    provider_id: ProviderId = "fashn_v1_6"

    def __init__(
        self,
        poll_interval_s: float = FASHN_POLL_INTERVAL_S,
        timeout_s: float = FASHN_POLL_TIMEOUT_S,
    ) -> None:
        self.poll_interval_s = poll_interval_s
        self.timeout_s = timeout_s

    def run(
        self,
        person_img: bytes,
        garment_img: bytes,
        category: TryOnCategory,
        options: TryOnOptions,
    ) -> TryOnResult:
        api_key = os.getenv("FASHN_API_KEY", "").strip()
        if not api_key:
            raise TryOnProviderError(
                code="FashnNotConfigured",
                message_en="FASHN_API_KEY is not configured on this server.",
                message_ms="FASHN_API_KEY belum dikonfigurasi pada pelayan ini.",
            )

        t0 = time.perf_counter()
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = _build_request(person_img, garment_img, category, options)

        try:
            run_resp = requests.post(
                f"{FASHN_BASE_URL}/run",
                headers=headers,
                json=payload,
                timeout=20,
            )
            run_resp.raise_for_status()
            run_data = run_resp.json()
        except requests.Timeout as exc:
            raise TryOnProviderError(
                code="FashnTimeout",
                message_en="FASHN.ai request timed out while submitting.",
                message_ms="Permintaan FASHN.ai tamat masa semasa dihantar.",
                is_timeout=True,
            ) from exc
        except Exception as exc:
            raise TryOnProviderError(
                code="FashnSubmitError",
                message_en=f"FASHN.ai submission failed: {type(exc).__name__}",
                message_ms=f"Penghantaran FASHN.ai gagal: {type(exc).__name__}",
            ) from exc

        if run_data.get("error"):
            raise map_fashn_error(run_data["error"])

        pred_id = run_data.get("id")
        if not pred_id:
            raise TryOnProviderError(
                code="FashnInvalidResponse",
                message_en="FASHN.ai did not return a prediction ID.",
                message_ms="FASHN.ai tidak memulangkan ID ramalan.",
            )

        deadline = time.monotonic() + self.timeout_s
        while time.monotonic() < deadline:
            try:
                st_resp = requests.get(
                    f"{FASHN_BASE_URL}/status/{pred_id}",
                    headers={"Authorization": f"Bearer {api_key}"},
                    timeout=15,
                )
                st_resp.raise_for_status()
                st_data = st_resp.json()
            except requests.Timeout as exc:
                raise TryOnProviderError(
                    code="FashnTimeout",
                    message_en="FASHN.ai timed out while polling status.",
                    message_ms="FASHN.ai tamat masa semasa menyemak status.",
                    is_timeout=True,
                ) from exc
            except Exception as exc:
                raise TryOnProviderError(
                    code="FashnPollError",
                    message_en=f"FASHN.ai status poll failed: {type(exc).__name__}",
                    message_ms=f"Semakan status FASHN.ai gagal: {type(exc).__name__}",
                ) from exc

            status = str(st_data.get("status") or "").lower()
            if status == "completed":
                outputs = st_data.get("output") or []
                if not outputs:
                    raise TryOnProviderError(
                        code="FashnEmptyOutput",
                        message_en="FASHN.ai completed without an output image.",
                        message_ms="FASHN.ai selesai tanpa imej hasil.",
                    )
                img_bytes = _decode_output_image(str(outputs[0]))
                return TryOnResult(
                    image_bytes=img_bytes,
                    provider=provider_id_for(category),
                    model_name=payload["model_name"],
                    latency_ms=int((time.perf_counter() - t0) * 1000),
                    credits_used=1,
                    seed=options.seed,
                )
            if status in ("failed", "canceled", "cancelled"):
                raise map_fashn_error(st_data.get("error"))

            if self.poll_interval_s > 0:
                time.sleep(min(self.poll_interval_s, max(0.0, deadline - time.monotonic())))

        raise TryOnProviderError(
            code="FashnTimeout",
            message_en="FASHN.ai exceeded the 60-second processing timeout.",
            message_ms="FASHN.ai melebihi had masa pemprosesan 60 saat.",
            is_timeout=True,
        )
