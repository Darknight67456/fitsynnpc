"""Provider abstraction and contracts for FitSync Dual-Engine Virtual Try-On."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Protocol

from smart_fashion.catalog_store import FashnCategory, map_to_fashn_category

FashnMode = Literal["performance", "balanced", "quality"]
ProviderChoice = Literal["auto", "catvton", "fashn"]
ProviderId = Literal["catvton_runpod", "fashn_v1_6"]

__all__ = [
    "FashnCategory",
    "FashnMode",
    "ProviderChoice",
    "ProviderId",
    "TryOnOptions",
    "TryOnResult",
    "TryOnProviderError",
    "TryOnProvider",
    "map_to_fashn_category",
]


@dataclass(frozen=True)
class TryOnOptions:
    mode: FashnMode = "balanced"
    seed: int = 42
    garment_photo_type: Literal["auto", "flat-lay", "model"] = "auto"
    num_samples: int = 1
    language: Literal["en", "ms"] = "en"
    # FASHN keeps the person's own clothes when True, so a longer T-shirt shows under a
    # cropped top. False removes them first: the new garment is shown as it is worn.
    segmentation_free: bool = False


@dataclass(frozen=True)
class TryOnResult:
    image_bytes: bytes
    provider: ProviderId
    model_name: str
    latency_ms: int
    credits_used: int
    seed: int
    cached: bool = False
    storage_path: str | None = None


class TryOnProviderError(RuntimeError):
    """Structured provider failure with bilingual user-facing messaging."""

    def __init__(
        self,
        code: str,
        message_en: str,
        message_ms: str,
        *,
        is_timeout: bool = False,
        chargeable: bool = False,
    ) -> None:
        super().__init__(message_en)
        self.code = code
        self.message_en = message_en
        self.message_ms = message_ms
        self.is_timeout = is_timeout
        self.chargeable = chargeable

    def message_for(self, lang: Literal["en", "ms"]) -> str:
        return self.message_ms if lang == "ms" else self.message_en


class TryOnProvider(Protocol):
    provider_id: ProviderId

    def run(
        self,
        person_img: bytes,
        garment_img: bytes,
        category: FashnCategory,
        options: TryOnOptions,
    ) -> TryOnResult:
        ...
