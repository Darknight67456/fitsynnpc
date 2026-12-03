"""Image signature, dimension, size, hash, and studio quality validation."""
from __future__ import annotations

import hashlib
import io
import os
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageOps

from .schemas import QualityWarning

MAX_UPLOAD_BYTES = int(os.getenv("IOT_MAX_UPLOAD_BYTES", str(5 * 1024 * 1024)))  # 5 MB
MIN_IMAGE_WIDTH = int(os.getenv("IOT_MIN_IMAGE_WIDTH", "160"))
MIN_IMAGE_HEIGHT = int(os.getenv("IOT_MIN_IMAGE_HEIGHT", "160"))
MAX_IMAGE_WIDTH = int(os.getenv("IOT_MAX_IMAGE_WIDTH", "4096"))
MAX_IMAGE_HEIGHT = int(os.getenv("IOT_MAX_IMAGE_HEIGHT", "4096"))


class ImageValidationError(ValueError):
    """Raised when an uploaded image fails binary signature, size, or dimension checks."""


@dataclass
class ValidatedImage:
    raw_bytes: bytes
    image: Image.Image
    mime_type: str
    width: int
    height: int
    sha256: str
    quality_warnings: list[QualityWarning]


def detect_image_signature(raw: bytes) -> str | None:
    """Inspect magic bytes only (never trust client Content-Type header alone)."""
    if len(raw) < 12:
        return None
    if raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


def assess_image_quality(img: Image.Image) -> list[QualityWarning]:
    """Compute real, deterministic exposure/sharpness/resolution warnings (no fabricated scores)."""
    warnings: list[QualityWarning] = []
    w, h = img.size

    if min(w, h) < 320:
        warnings.append(
            QualityWarning(
                code="low_resolution",
                severity="warning",
                message=f"Resolution ({w}x{h}) is low; SVGA (800x600) or higher gives more reliable garment detection.",
            )
        )

    gray = np.asarray(img.convert("L").resize((256, 256)), dtype=np.float32)
    mean_lum = float(gray.mean())
    if mean_lum < 45.0:
        warnings.append(
            QualityWarning(
                code="too_dark",
                severity="warning",
                message="Image is underexposed / too dark. Increase front studio lighting for accurate colour reading.",
            )
        )
    elif mean_lum > 235.0:
        warnings.append(
            QualityWarning(
                code="overexposed",
                severity="warning",
                message="Image is overexposed / washed out. Reduce direct glare or backlight behind the subject.",
            )
        )

    # Discrete Laplacian variance on 256x256 grayscale to detect severe motion/focus blur
    lap = (
        -4.0 * gray[1:-1, 1:-1]
        + gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
    )
    sharpness_var = float(lap.var())
    if sharpness_var < 25.0:
        warnings.append(
            QualityWarning(
                code="blurry_frame",
                severity="warning",
                message="Frame appears soft or out of focus. Hold still and verify the ESP32-CAM lens focus.",
            )
        )

    return warnings


def validate_uploaded_image(
    raw: bytes,
    expected_sha256: str | None = None,
    max_bytes: int = MAX_UPLOAD_BYTES,
) -> ValidatedImage:
    """Validate file size, magic bytes, optional SHA-256, PIL decode, dimensions, and quality."""
    if not raw:
        raise ImageValidationError("Uploaded image payload is empty.")
    if len(raw) > max_bytes:
        raise ImageValidationError(
            f"Image size ({len(raw)} bytes) exceeds maximum allowed ({max_bytes} bytes)."
        )

    mime = detect_image_signature(raw)
    if mime is None:
        raise ImageValidationError(
            "Unsupported or invalid image signature. Expected JPEG, PNG, or WebP."
        )

    actual_sha = hashlib.sha256(raw).hexdigest()
    if expected_sha256 and expected_sha256.strip().lower() != actual_sha:
        raise ImageValidationError("Image SHA-256 checksum mismatch (corrupted transfer).")

    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Exception as exc:
        raise ImageValidationError(f"Corrupted or unreadable image data: {exc}") from exc

    w, h = img.size
    if w < MIN_IMAGE_WIDTH or h < MIN_IMAGE_HEIGHT:
        raise ImageValidationError(
            f"Image dimensions ({w}x{h}) are below minimum ({MIN_IMAGE_WIDTH}x{MIN_IMAGE_HEIGHT})."
        )
    if w > MAX_IMAGE_WIDTH or h > MAX_IMAGE_HEIGHT:
        raise ImageValidationError(
            f"Image dimensions ({w}x{h}) exceed maximum ({MAX_IMAGE_WIDTH}x{MAX_IMAGE_HEIGHT})."
        )

    warnings = assess_image_quality(img)
    return ValidatedImage(
        raw_bytes=raw,
        image=img,
        mime_type=mime,
        width=w,
        height=h,
        sha256=actual_sha,
        quality_warnings=warnings,
    )
