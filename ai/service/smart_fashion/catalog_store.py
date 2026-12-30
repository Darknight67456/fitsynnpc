"""Server-side Curated FitSync Demo Catalog store & FASHN category mapper.

Enforces single-source catalog grounding across both Gaya (`chat_service.py`) and
Dual-Provider Virtual Try-On (`tryon/service.py`):
- Only `is_active=True` items are exposed to recommendations or try-on.
- Inactive or unknown catalog IDs are strictly rejected (404 on `/api/v1/tryon`,
  dropped from Gaya grounding).
"""
from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import requests

import colortheory

from .repo_paths import find_repo_root

FashnCategory = Literal["tops", "bottoms", "one-pieces", "auto", "none"]
# What the try-on service can dress: tryon-v1.6 clothing categories plus shoes (FASHN tryon-max).
TryOnCategory = Literal["tops", "bottoms", "one-pieces", "auto", "shoes", "none"]

DEMO_ITEM_PREFIX = "demo-catalog:"
_REPO_ROOT = find_repo_root()
# The Cloud Run image carries the catalog JSON but not its images; the web app publishes them.
PUBLIC_ASSET_BASE = os.getenv("FITSYNC_PUBLIC_ASSET_BASE", "https://fitsync-group8.netlify.app").rstrip("/")


def map_to_fashn_category(
    category: str | None,
    subtype: str | None = None,
    name: str | None = None,
) -> FashnCategory:
    """Map FitSync garment category/subtype/name to FASHN.ai tryon-v1.6 category ('none' for shoes/bags)."""
    cat = (category or "").strip().lower()
    blob = f"{cat} {subtype or ''} {name or ''}".lower()

    if cat in ("shoes", "bag", "accessory", "accessories") or any(
        k in blob for k in ("loafer", "sneaker", "boot", "sandal", "heel", "shoe", "tote", "handbag", "bag", "clutch")
    ):
        return "none"
    if cat in ("dress", "one-piece") or any(
        k in blob for k in ("dress", "jumpsuit", "baju kurung", "kurung", "gown", "jubah", "one-piece")
    ):
        return "one-pieces"
    if cat in ("top", "outerwear") or any(
        k in blob
        for k in (
            "top",
            "blouse",
            "shirt",
            "blazer",
            "jacket",
            "cardigan",
            "polo",
            "hoodie",
            "kurta",
            "kebaya",
            "baju melayu",
            "knit",
        )
    ):
        return "tops"
    if cat == "bottom" or any(
        k in blob for k in ("trouser", "pants", "slacks", "skirt", "jeans", "chinos", "shorts", "seluar")
    ):
        return "bottoms"
    return "auto"


def tryon_category(
    category: str | None,
    subtype: str | None = None,
    name: str | None = None,
    stored: str | None = None,
) -> TryOnCategory:
    """Category for the try-on service. `stored` is the catalog row's own fashn_category, if any.

    Shoes keep 'none' in stored rows (the database check has no 'shoes'), so they are
    recognised by their FitSync category here.
    """
    if (category or "").strip().lower() == "shoes":
        return "shoes"
    return stored or map_to_fashn_category(category, subtype, name)  # type: ignore[return-value]


def infer_color_name(hex_color: str) -> str:
    """Map a hex colour to a clean human-readable colour name via HSL rules."""
    if not colortheory.valid_hex(hex_color):
        return "grey"
    h, s, l = colortheory.hls(hex_color)
    if l >= 0.90:
        return "white"
    if l <= 0.14:
        return "black"
    if s < 0.14:
        return "charcoal" if l < 0.35 else "grey"
    if 15 <= h <= 55:
        if l >= 0.72:
            return "cream" if l >= 0.82 else "beige"
        if l <= 0.38:
            return "brown"
        return "tan"
    if 195 <= h <= 255:
        return "navy" if l < 0.32 else "blue"
    if 75 <= h <= 165:
        return "sage green" if s < 0.35 else "green"
    if h < 15 or h >= 340:
        return "maroon" if l < 0.35 else "red"
    if 255 < h < 340:
        return "pink" if l > 0.65 else "purple"
    if 55 < h < 75:
        return "yellow"
    return "neutral"


def infer_formality(name: str, category: str, subtype: str | None = None) -> int:
    text = f"{name} {subtype or ''} {category}".lower()
    if any(k in text for k in ("tuxedo", "gown", "ballgown", "black tie", "three-piece suit", "songket")):
        return 5
    if any(
        k in text
        for k in (
            "blazer",
            "suit",
            "dress shirt",
            "oxford",
            "derby",
            "heels",
            "pumps",
            "trousers",
            "slacks",
            "tailored",
            "baju melayu",
            "baju kurung",
            "kurung",
            "pencil skirt",
            "button-down",
            "kemeja",
        )
    ):
        return 4
    if any(
        k in text
        for k in (
            "polo",
            "chinos",
            "loafer",
            "cardigan",
            "blouse",
            "midi dress",
            "kurta",
            "kebaya",
            "batik",
            "knit",
            "tote",
            "leather bag",
            "vest",
            "shirt",
            "skirt",
            "trench",
        )
    ):
        return 3
    if any(
        k in text
        for k in (
            "pajama",
            "pyjama",
            "sweatpants",
            "jogger",
            "lounge",
            "hoodie",
            "gym",
            "track",
            "flip-flop",
            "slipper",
            "selipar",
            "athletic shorts",
            "singlet",
        )
    ):
        return 1
    if any(k in text for k in ("t-shirt", "tee", "jeans", "denim", "sneaker", "shorts", "cargo", "cap", "sandal")):
        return 2
    return 3 if category in ("outerwear", "dress") else 2


@dataclass
class CatalogItemRecord:
    id: str
    name_en: str
    name_ms: str
    category: str
    subtype: str | None = None
    color_hex: str = "#808080"
    color_name: str = "grey"
    pattern: str = "solid"
    fabric: str = "cotton"
    formality: int = 3
    seasons: list[str] = field(default_factory=lambda: ["all"])
    occasions: list[str] = field(default_factory=lambda: ["smart_casual"])
    image_path: str = ""
    thumb_path: str = ""
    source: str = "own_photo"
    licence: str = "team_owned"
    fashn_category: FashnCategory = "auto"
    is_active: bool = True
    needs_review: bool = False
    created_at: str | None = None

    @property
    def color_family(self) -> str:
        return colortheory.color_family(self.color_hex)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name_en": self.name_en,
            "name_ms": self.name_ms,
            "category": self.category,
            "subtype": self.subtype,
            "color_hex": self.color_hex,
            "color_name": self.color_name,
            "color_family": self.color_family,
            "pattern": self.pattern,
            "fabric": self.fabric,
            "formality": self.formality,
            "seasons": list(self.seasons),
            "occasions": list(self.occasions),
            "image_path": self.image_path,
            "thumb_path": self.thumb_path,
            "source": self.source,
            "licence": self.licence,
            "fashn_category": self.fashn_category,
            "is_active": self.is_active,
            "needs_review": self.needs_review,
            "created_at": self.created_at,
        }


SUPABASE_CACHE_TTL_S = 60.0
REMOTE_CATALOG_CACHE_TTL_S = 300.0
REMOTE_CATALOG_MIN_REFRESH_S = 10.0


def _remote_catalog_sync_enabled() -> bool:
    """Enable live sync of `{PUBLIC_ASSET_BASE}/demo-catalog/catalog.json` in production.

    Disabled by default under `FITSYNC_FORCE_LIGHTWEIGHT_AI=1` (unit tests) unless
    explicitly enabled via `FITSYNC_REMOTE_CATALOG_SYNC=1`.
    """
    explicit = os.getenv("FITSYNC_REMOTE_CATALOG_SYNC", "").strip().lower()
    if explicit in ("1", "true", "yes", "on"):
        return True
    if explicit in ("0", "false", "no", "off"):
        return False
    return os.getenv("FITSYNC_FORCE_LIGHTWEIGHT_AI", "").strip() != "1"


class CatalogStore:
    """Thread-safe catalog store supporting Supabase `catalog_items`, live site JSON sync, and local demo JSON."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._override_items: dict[str, CatalogItemRecord] | None = None
        self._local_json_cache: list[CatalogItemRecord] | None = None
        self._remote_json_cache: tuple[float, list[CatalogItemRecord]] | None = None
        self._last_remote_attempt_ts: float = 0.0
        self._change_listeners: list[Any] = []
        # Short-lived copy of the Supabase result, so one request touching many trends
        # (Trend Radar, chat) reads the table once instead of once per keyword.
        self._supabase_cache: tuple[float, list[CatalogItemRecord] | None] | None = None

    def add_change_listener(self, cb: Any) -> None:
        with self._lock:
            self._change_listeners.append(cb)

    def _notify_changed(self) -> None:
        self._supabase_cache = None
        for cb in list(self._change_listeners):
            try:
                cb()
            except Exception:
                pass

    def set_items(self, items: list[CatalogItemRecord]) -> None:
        """Replace catalog with explicit records (used by ingestion & unit tests)."""
        with self._lock:
            self._override_items = {it.id: it for it in items}
        self._notify_changed()

    def upsert_item(self, item: CatalogItemRecord) -> None:
        with self._lock:
            if self._override_items is None:
                self._override_items = {it.id: it for it in self._load_local_demo_json()}
            self._override_items[item.id] = item
        self._notify_changed()

    def reset(self) -> None:
        with self._lock:
            self._override_items = None
            self._local_json_cache = None
            self._remote_json_cache = None
            self._last_remote_attempt_ts = 0.0
        self._notify_changed()

    def _load_supabase_items(self) -> list[CatalogItemRecord] | None:
        supa_url = os.getenv("SUPABASE_URL", "").rstrip("/")
        key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip() or os.getenv("SUPABASE_ANON_KEY", "").strip()
        if not supa_url or not key:
            return None
        try:
            resp = requests.get(
                f"{supa_url}/rest/v1/catalog_items",
                params={"select": "*", "limit": "200"},
                headers={"Authorization": f"Bearer {key}", "apikey": key},
                timeout=5,
            )
            if resp.status_code != 200 or not isinstance(resp.json(), list):
                return None
            rows = resp.json()
            if not rows:
                return None
            out: list[CatalogItemRecord] = []
            for r in rows:
                cat = str(r.get("category") or "top").lower()
                sub = r.get("subtype")
                name_en = str(r.get("name_en") or cat.title())
                out.append(
                    CatalogItemRecord(
                        id=str(r["id"]),
                        name_en=name_en,
                        name_ms=str(r.get("name_ms") or name_en),
                        category=cat,
                        subtype=str(sub) if sub else None,
                        color_hex=str(r.get("color_hex") or "#808080"),
                        color_name=str(r.get("color_name") or infer_color_name(str(r.get("color_hex") or ""))),
                        pattern=str(r.get("pattern") or "solid"),
                        fabric=str(r.get("fabric") or "cotton"),
                        formality=int(r.get("formality") or infer_formality(name_en, cat, sub)),
                        seasons=list(r.get("seasons") or ["all"]),
                        occasions=list(r.get("occasions") or ["smart_casual"]),
                        image_path=str(r.get("image_path") or ""),
                        thumb_path=str(r.get("thumb_path") or r.get("image_path") or ""),
                        source=str(r.get("source") or "own_photo"),
                        licence=str(r.get("licence") or "team_owned"),
                        fashn_category=r.get("fashn_category") or map_to_fashn_category(cat, sub, name_en),
                        is_active=bool(r.get("is_active", False)),
                        created_at=str(r.get("created_at")) if r.get("created_at") else None,
                    )
                )
            return out
        except Exception:
            return None

    def _load_meta_by_id(self) -> dict[str, dict[str, Any]]:
        meta_by_id: dict[str, dict[str, Any]] = {}
        en_path = _REPO_ROOT / "catalog-review" / "fitsync-catalog.en.json"
        if en_path.exists():
            try:
                for row in json.loads(en_path.read_text(encoding="utf-8")).get("items", []):
                    if row.get("id"):
                        meta_by_id[str(row["id"])] = row
            except Exception:
                pass
        return meta_by_id

    def _parse_demo_catalog_payload(
        self,
        payload: dict[str, Any],
        meta_by_id: dict[str, dict[str, Any]],
    ) -> list[CatalogItemRecord]:
        items: list[CatalogItemRecord] = []
        for row in payload.get("items", []):
            raw_id = str(row.get("id") or "")
            if not raw_id:
                continue
            review = row.get("review") or {}
            is_active = review.get("status") != "rejected"
            meta = meta_by_id.get(raw_id, {})
            cat = str(
                meta.get("category")
                or review.get("category")
                or (row.get("suggested") or {}).get("category")
                or "top"
            ).lower()
            if cat not in ("top", "bottom", "dress", "outerwear", "shoes", "accessory"):
                continue
            name = str(
                meta.get("display_name")
                or review.get("name")
                or row.get("display_name")
                or f"{cat.title()} {raw_id[:6]}"
            )
            subtype = meta.get("garment_type")
            visual_ev = " ".join(meta.get("visual_evidence") or [])
            hex_c = _guess_hex(f"{name} {visual_ev}")
            img_rel = row.get("image") or ""
            thumb_rel = row.get("thumb") or img_rel
            formality = meta.get("formality")
            if not isinstance(formality, int):
                formality = infer_formality(name, cat, subtype)
            items.append(
                CatalogItemRecord(
                    id=f"{DEMO_ITEM_PREFIX}{raw_id}",
                    name_en=name,
                    name_ms=name,
                    category=cat,
                    subtype=str(subtype) if subtype else None,
                    color_hex=hex_c,
                    color_name=infer_color_name(hex_c),
                    formality=formality,
                    image_path=f"/demo-catalog/{img_rel}" if img_rel else "",
                    thumb_path=f"/demo-catalog/{thumb_rel}" if thumb_rel else "",
                    source=str(row.get("source_group") or "demo_catalog"),
                    licence="demo_review",
                    fashn_category=map_to_fashn_category(cat, subtype, name),
                    is_active=is_active,
                )
            )
        return items

    def _load_local_demo_json(self) -> list[CatalogItemRecord]:
        if self._local_json_cache is not None:
            return list(self._local_json_cache)

        items: list[CatalogItemRecord] = []
        meta_by_id = self._load_meta_by_id()
        cat_path = _REPO_ROOT / "public" / "demo-catalog" / "catalog.json"
        if cat_path.exists():
            try:
                payload = json.loads(cat_path.read_text(encoding="utf-8"))
                items = self._parse_demo_catalog_payload(payload, meta_by_id)
            except Exception:
                pass

        self._local_json_cache = items
        return list(items)

    def _load_remote_demo_json(self, force: bool = False) -> list[CatalogItemRecord] | None:
        """Fetch live `{PUBLIC_ASSET_BASE}/demo-catalog/catalog.json` so Cloud Run stays synced with Netlify."""
        if not _remote_catalog_sync_enabled() or not PUBLIC_ASSET_BASE:
            return None

        now = time.monotonic()
        cached = self._remote_json_cache
        if not force and cached is not None and now - cached[0] < REMOTE_CATALOG_CACHE_TTL_S:
            return list(cached[1])
        if now - self._last_remote_attempt_ts < REMOTE_CATALOG_MIN_REFRESH_S:
            return list(cached[1]) if cached is not None else None

        self._last_remote_attempt_ts = now
        try:
            resp = requests.get(f"{PUBLIC_ASSET_BASE}/demo-catalog/catalog.json", timeout=5)
            if resp.status_code != 200:
                return list(cached[1]) if cached is not None else None
            payload = resp.json()
            if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
                return list(cached[1]) if cached is not None else None
            items = self._parse_demo_catalog_payload(payload, self._load_meta_by_id())
            if not items:
                return list(cached[1]) if cached is not None else None
            self._remote_json_cache = (time.monotonic(), items)
            return list(items)
        except Exception:
            return list(cached[1]) if cached is not None else None

    def list_all_items(self) -> list[CatalogItemRecord]:
        with self._lock:
            if self._override_items is not None:
                return list(self._override_items.values())
        cached = self._supabase_cache
        if cached is not None and time.monotonic() - cached[0] < SUPABASE_CACHE_TTL_S:
            supa = cached[1]
        else:
            supa = self._load_supabase_items()
            self._supabase_cache = (time.monotonic(), supa)
        if supa is not None:
            return supa
        remote = self._load_remote_demo_json()
        if remote is not None:
            return remote
        return self._load_local_demo_json()

    def list_active_items(self) -> list[CatalogItemRecord]:
        return [it for it in self.list_all_items() if it.is_active]

    def get_active_item(self, item_id: str) -> CatalogItemRecord | None:
        for it in self.list_all_items():
            if it.id == item_id:
                return it if it.is_active else None
        # If a newly published Netlify demo-catalog item missed the 5-minute cache, refresh once (rate-limited).
        if self._override_items is None and item_id.startswith(DEMO_ITEM_PREFIX):
            refreshed = self._load_remote_demo_json(force=True)
            if refreshed is not None:
                for it in refreshed:
                    if it.id == item_id:
                        return it if it.is_active else None
        return None

    def load_item_image_bytes(self, item: CatalogItemRecord) -> bytes | None:
        """Read local disk or HTTP image bytes for a verified active catalog item."""
        if not item.image_path:
            return None
        if item.image_path.startswith("/demo-catalog/"):
            rel = item.image_path.lstrip("/")
            disk = _REPO_ROOT / "public" / rel
            if disk.exists():
                return disk.read_bytes()
            # Cloud Run keeps only the catalog JSON; fetch the published image from the site.
            try:
                r = requests.get(f"{PUBLIC_ASSET_BASE}{item.image_path}", timeout=8)
                if r.status_code == 200:
                    return r.content
            except Exception:
                pass
        disk = Path(item.image_path)
        if disk.exists() and disk.is_file():
            return disk.read_bytes()
        if item.image_path.startswith("http://") or item.image_path.startswith("https://"):
            try:
                r = requests.get(item.image_path, timeout=8)
                if r.status_code == 200:
                    return r.content
            except Exception:
                return None
        return None


_HEX_MAP: tuple[tuple[str, str], ...] = (
    ("navy", "#1f2a44"),
    ("forest green", "#224a38"),
    ("olive", "#556b2f"),
    ("sage", "#8aa28b"),
    ("green", "#2e6b4e"),
    ("maroon", "#6b1f2c"),
    ("red", "#b83333"),
    ("pink", "#d98ca3"),
    ("beige", "#d6c6ae"),
    ("cream", "#ece6d8"),
    ("ivory", "#f2eee3"),
    ("camel", "#b88b5a"),
    ("brown", "#5c3d2e"),
    ("tan", "#b9936c"),
    ("white", "#f4f4f2"),
    ("charcoal", "#36383c"),
    ("grey", "#7d8085"),
    ("gray", "#7d8085"),
    ("black", "#1c1c1e"),
    ("blue", "#355c8c"),
)


def _guess_hex(text: str) -> str:
    low = text.lower()
    for token, hx in _HEX_MAP:
        if token in low:
            return hx
    return "#7d8085"


catalog_store = CatalogStore()
