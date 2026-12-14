"""CatVTON on RunPod virtual try-on provider wrapper (preserves existing RunPod behaviour)."""
from __future__ import annotations

import base64
import io
import os
import time

import requests
from PIL import Image

from .base import FashnCategory, ProviderId, TryOnOptions, TryOnProviderError, TryOnResult


def _map_fashn_to_catvton(category: FashnCategory) -> str:
    if category == "bottoms":
        return "lower_body"
    if category == "one-pieces":
        return "dresses"
    return "upper_body"


def _local_dev_preview(person_img: bytes, garment_img: bytes) -> bytes:
    """Deterministic zero-cost local preview used ONLY in dev/test when RunPod creds are absent."""
    person = Image.open(io.BytesIO(person_img)).convert("RGB").resize((512, 680))
    garment = Image.open(io.BytesIO(garment_img)).convert("RGB").resize((240, 280))
    canvas = person.copy()
    canvas.paste(garment, ((512 - 240) // 2, 175))
    buf = io.BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


class CatVTONRunPodProvider:
    provider_id: ProviderId = "catvton_runpod"

    def run(
        self,
        person_img: bytes,
        garment_img: bytes,
        category: FashnCategory,
        options: TryOnOptions,
    ) -> TryOnResult:
        t0 = time.perf_counter()
        api_key = os.getenv("RUNPOD_API_KEY", "").strip()
        endpoint_id = os.getenv("RUNPOD_ENDPOINT_ID", "").strip()

        if not api_key or not endpoint_id:
            if os.getenv("FITSYNC_ALLOW_DEV_AUTH", "0") == "1":
                out_bytes = _local_dev_preview(person_img, garment_img)
                return TryOnResult(
                    image_bytes=out_bytes,
                    provider="catvton_runpod",
                    model_name="catvton-local-dev-preview",
                    latency_ms=int((time.perf_counter() - t0) * 1000),
                    credits_used=0,
                    seed=options.seed,
                )
            raise TryOnProviderError(
                code="CatVTONNotConfigured",
                message_en="CatVTON RunPod endpoint is not configured on this server.",
                message_ms="Titik akhir CatVTON RunPod belum dikonfigurasi pada pelayan ini.",
            )

        payload = {
            "input": {
                "person_image": base64.b64encode(person_img).decode("ascii"),
                "garment_image": base64.b64encode(garment_img).decode("ascii"),
                "category": _map_fashn_to_catvton(category),
                "person_source": "human_photo",
                "masking_strategy": "auto",
                "seed": options.seed,
            }
        }
        try:
            resp = requests.post(
                f"https://api.runpod.ai/v2/{endpoint_id}/runsync",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=90,
            )
            resp.raise_for_status()
            data = resp.json()
            out_b64 = (data.get("output") or {}).get("result_image") or data.get("result_image")
            if not out_b64:
                raise ValueError("RunPod response missing result_image.")
            if "," in out_b64:
                out_b64 = out_b64.split(",", 1)[1]
            img_bytes = base64.b64decode(out_b64)
        except requests.Timeout as exc:
            raise TryOnProviderError(
                code="CatVTONTimeout",
                message_en="CatVTON timed out waiting for a GPU worker.",
                message_ms="CatVTON tamat masa menunggu pekerja GPU.",
                is_timeout=True,
            ) from exc
        except Exception as exc:
            raise TryOnProviderError(
                code="CatVTONError",
                message_en=f"CatVTON try-on failed: {type(exc).__name__}",
                message_ms=f"Cuba pakai CatVTON gagal: {type(exc).__name__}",
            ) from exc

        return TryOnResult(
            image_bytes=img_bytes,
            provider="catvton_runpod",
            model_name="catvton-runpod",
            latency_ms=int((time.perf_counter() - t0) * 1000),
            credits_used=0,
            seed=options.seed,
        )
