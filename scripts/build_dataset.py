#!/usr/bin/env python3
"""Build a clean local product dataset from scraped retail CSV exports.

Scans `data/raw/*.csv` (or explicit CSV paths passed via CLI) exported from
Ultimate Web Scraper for brands such as H&M, Padini, and Uniqlo, downloads
product images politely into `dataset/<brand>/<category>/<sanitized_id>.jpg`,
and writes deduplicated metadata to `dataset/catalog_metadata.json`.

Usage:
    python scripts/build_dataset.py
    python scripts/build_dataset.py data/raw/uniqlo_tops.csv data/raw/hm_dresses.csv
    python scripts/build_dataset.py --raw-dir data/raw --output-dir dataset --delay 0.3
"""

from __future__ import annotations

import argparse
import io
import json
import logging
import re
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable, Sequence
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

import pandas as pd
import requests

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RAW_DIR = REPO_ROOT / "data" / "raw"
DEFAULT_OUTPUT_DIR = REPO_ROOT / "dataset"
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_DELAY_SECONDS = 0.3

BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "image/avif,image/webp,image/apng,image/jpeg,image/*,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,ms;q=0.8",
    "Cache-Control": "no-cache",
}

BRAND_ALIASES: dict[str, str] = {
    "hm": "hm",
    "h&m": "hm",
    "h & m": "hm",
    "h-m": "hm",
    "h_m": "hm",
    "hennes": "hm",
    "padini": "padini",
    "padini concept store": "padini",
    "padini_concept_store": "padini",
    "uniqlo": "uniqlo",
    "uniqlo my": "uniqlo",
    "uniqlo_my": "uniqlo",
    "bata": "bata",
    "bata my": "bata",
    "dr. cardin": "dr_cardin",
    "dr cardin": "dr_cardin",
    "drcardin": "dr_cardin",
}

BRAND_REFERERS: dict[str, str] = {
    "bata": "https://www.bata.com/",
    "dr_cardin": "https://www.drcardin.com/",
    "hm": "https://www2.hm.com/",
    "padini": "https://www.padini.com/",
    "uniqlo": "https://www.uniqlo.com/",
}

BRAND_DOMAINS: dict[str, str] = {
    "bata.com": "bata",
    "drcardin.com": "dr_cardin",
    "hm.com": "hm",
    "padini.com": "padini",
    "uniqlo.com": "uniqlo",
}

FILENAME_NOISE_TOKENS = {
    "raw",
    "scrape",
    "scraped",
    "scraper",
    "export",
    "exported",
    "ultimate",
    "web",
    "data",
    "dataset",
    "products",
    "product",
    "catalog",
    "catalogue",
    "items",
    "list",
    "my",
    "malaysia",
}

# Ultimate Web Scraper / Web Scraper metadata columns that should not be
# mistaken for product fields.
IGNORED_COLUMN_KEYS = {
    "web_scraper_order",
    "web_scraper_start_url",
    "pagination",
    "page_number",
    "index",
    "unnamed_0",
}

COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "name": (
        "name",
        "title",
        "product_name",
        "product_title",
        "item_name",
        "item_title",
        "product",
        "heading",
        "label",
    ),
    "price": (
        "price",
        "current_price",
        "sale_price",
        "product_price",
        "final_price",
        "offer_price",
        "regular_price",
        "amount",
        "myr",
        "rm",
    ),
    "image_url": (
        "image_url",
        "img_url",
        "image_src",
        "img_src",
        "image",
        "img",
        "product_image",
        "main_image",
        "thumbnail_url",
        "thumbnail",
        "thumb",
        "photo_url",
        "photo",
        "picture",
        "src",
    ),
    "product_url": (
        "product_url",
        "url",
        "product_link",
        "link",
        "product_href",
        "href",
        "item_url",
        "item_link",
        "page_url",
    ),
    "brand": (
        "brand",
        "brand_name",
        "store",
        "retailer",
        "vendor",
        "merchant",
    ),
    "category": (
        "category",
        "product_category",
        "sub_category",
        "subcategory",
        "department",
        "garment_type",
        "type",
    ),
}

TRACKING_QUERY_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
    "ref",
    "ref_",
}

IMAGE_MAGIC_SIGNATURES = (
    b"\xff\xd8\xff",  # JPEG
    b"\x89PNG\r\n\x1a\n",  # PNG
    b"GIF87a",  # GIF87a
    b"GIF89a",  # GIF89a
    b"RIFF",  # WebP (RIFF....WEBP)
)

logger = logging.getLogger("build_dataset")


@dataclass
class RawProduct:
    brand: str
    category: str
    name: str
    price: str
    product_url: str
    image_url: str
    source_file: str


@dataclass
class CatalogRecord:
    id: str
    brand: str
    category: str
    name: str
    price: str
    product_url: str
    image_url: str
    local_image: str | None
    status: str


@dataclass
class DownloadFailure:
    id: str
    brand: str
    category: str
    name: str
    image_url: str
    reason: str


def sanitize_slug(value: str, fallback: str = "unknown") -> str:
    """Convert arbitrary text into a lowercase filesystem-safe underscore slug."""
    cleaned = value.strip().lower()
    cleaned = cleaned.replace("&", " ")
    cleaned = re.sub(r"[^a-z0-9]+", "_", cleaned)
    cleaned = cleaned.strip("_")
    return cleaned or fallback


def normalize_column_key(column_name: str) -> str:
    """Normalize CSV header names for flexible alias matching."""
    cleaned = str(column_name).lstrip("\ufeff").strip().lower()
    cleaned = re.sub(r"[^a-z0-9]+", "_", cleaned).strip("_")
    return cleaned


def detect_columns(columns: Sequence[str]) -> dict[str, str]:
    """Map canonical schema fields to actual column names present in a CSV."""
    normalized_pairs = [(col, normalize_column_key(col)) for col in columns]
    eligible = [(orig, norm) for orig, norm in normalized_pairs if norm and norm not in IGNORED_COLUMN_KEYS]

    mapping: dict[str, str] = {}
    used_originals: set[str] = set()

    # Pass 1: exact alias matches in priority order.
    for field, aliases in COLUMN_ALIASES.items():
        for alias in aliases:
            for orig, norm in eligible:
                if orig in used_originals:
                    continue
                if norm == alias:
                    mapping[field] = orig
                    used_originals.add(orig)
                    break
            if field in mapping:
                break

    # Pass 2: keyword heuristics for scraper-generated headers like `card_title_text`
    # or `product_img_src`.
    substring_rules: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
        "image_url": (("image", "img", "thumb", "photo", "picture"), ("alt", "title", "name")),
        "product_url": (("url", "href", "link"), ("image", "img", "thumb", "photo", "start")),
        "price": (("price", "cost", "myr"), ("original_currency",)),
        "name": (("title", "name", "product"), ("brand", "category", "url", "href", "link", "image", "img", "file", "id")),
        "brand": (("brand", "store", "vendor"), ("url", "href")),
        "category": (("category", "department", "section"), ("url", "href")),
    }

    for field, (include_tokens, exclude_tokens) in substring_rules.items():
        if field in mapping:
            continue
        for orig, norm in eligible:
            if orig in used_originals:
                continue
            tokens = set(norm.split("_"))
            has_include = any(tok in tokens or tok in norm for tok in include_tokens)
            has_exclude = any(tok in tokens for tok in exclude_tokens)
            if has_include and not has_exclude:
                mapping[field] = orig
                used_originals.add(orig)
                break

    return mapping


def clean_cell(value: object) -> str:
    """Convert a pandas cell to a trimmed string, returning empty string for NaN."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    text = str(value).strip()
    return "" if text.lower() in {"nan", "none", "null"} else text


def normalize_url(raw_url: str, base_url: str = "") -> str:
    """Clean scraped URLs, including protocol-relative links and srcset strings."""
    text = raw_url.strip()
    if not text:
        return ""

    # Handle HTML srcset values such as "https://.../a.jpg 1x, https://.../b.jpg 2x".
    if "," in text and (" 1x" in text or " 2x" in text or re.search(r"\s\d+w\b", text)):
        candidates = [part.strip().split()[0] for part in text.split(",") if part.strip()]
        if candidates:
            text = candidates[-1]

    if text.startswith("//"):
        text = f"https:{text}"
    elif text.startswith("/") and base_url:
        text = urljoin(base_url, text)

    parsed = urlparse(text)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return ""
    return text


def canonicalize_url_for_dedup(url: str) -> str:
    """Normalize a URL by removing tracking query params for stable deduplication."""
    if not url:
        return ""
    parsed = urlparse(url)
    filtered_query = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in TRACKING_QUERY_PARAMS
    ]
    cleaned = parsed._replace(
        scheme=parsed.scheme.lower(),
        netloc=parsed.netloc.lower(),
        path=parsed.path.rstrip("/") or "/",
        query=urlencode(sorted(filtered_query)),
        fragment="",
    )
    return urlunparse(cleaned)


def normalize_brand(raw_brand: str) -> str:
    """Normalize brand labels such as 'H&M', 'Padini', and 'Uniqlo'."""
    lowered = raw_brand.strip().lower()
    if not lowered:
        return ""
    if lowered in BRAND_ALIASES:
        return BRAND_ALIASES[lowered]
    compact = re.sub(r"[^a-z0-9]+", "", lowered)
    if compact == "hm":
        return "hm"
    if "uniqlo" in lowered:
        return "uniqlo"
    if "padini" in lowered:
        return "padini"
    return sanitize_slug(lowered, fallback="")


def infer_brand_from_url(url: str) -> str:
    """Infer a known retail brand from a product or image URL hostname."""
    if not url:
        return ""
    host = urlparse(url).netloc.lower()
    for domain, brand in BRAND_DOMAINS.items():
        if host == domain or host.endswith(f".{domain}"):
            return brand
    return ""


def infer_brand_and_category_from_filename(csv_path: Path) -> tuple[str, str]:
    """Extract brand and category hints from filenames like `uniqlo_tops.csv`."""
    stem = csv_path.stem.strip().lower()
    normalized_stem = re.sub(r"h\s*&\s*m", "hm", stem)
    tokens = [tok for tok in re.split(r"[^a-z0-9]+", normalized_stem) if tok]

    brand = ""
    remaining: list[str] = []
    for tok in tokens:
        if not brand and tok in {"hm", "uniqlo", "padini"}:
            brand = tok
            continue
        if tok in FILENAME_NOISE_TOKENS or re.fullmatch(r"\d{4,8}", tok):
            continue
        remaining.append(tok)

    if not brand and len(remaining) >= 2:
        brand = sanitize_slug(remaining[0], fallback="")
        remaining = remaining[1:]

    category = sanitize_slug("_".join(remaining), fallback="") if remaining else ""
    return brand, category


def read_csv_safely(csv_path: Path) -> pd.DataFrame:
    """Read a scraped CSV handling UTF-8 BOM and common fallback encodings."""
    encodings = ("utf-8-sig", "utf-8", "cp1252", "latin-1")
    last_exc: Exception | None = None
    for enc in encodings:
        try:
            return pd.read_csv(csv_path, dtype=str, keep_default_na=True, encoding=enc)
        except UnicodeDecodeError as exc:
            last_exc = exc
    raise RuntimeError(f"Could not decode {csv_path} with encodings {encodings}: {last_exc}")


def collect_csv_files(inputs: Sequence[str], raw_dir: Path) -> list[Path]:
    """Resolve input CSV files from CLI arguments or default `data/raw/*.csv`."""
    files: list[Path] = []
    if inputs:
        for raw_item in inputs:
            path = Path(raw_item)
            if path.is_dir():
                files.extend(sorted(path.glob("*.csv")))
            elif path.is_file():
                files.append(path)
            else:
                logger.warning("Input path not found, skipping: %s", path)
    else:
        if raw_dir.is_dir():
            files.extend(sorted(raw_dir.glob("*.csv")))

    # Preserve order while removing duplicate paths.
    unique_files: list[Path] = []
    seen: set[Path] = set()
    for path in files:
        resolved = path.resolve()
        if resolved not in seen:
            seen.add(resolved)
            unique_files.append(path)
    return unique_files


def load_and_deduplicate_csvs(
    csv_files: Sequence[Path],
    brand_override: str | None = None,
    category_override: str | None = None,
) -> tuple[list[RawProduct], int, int]:
    """Load, normalize, and deduplicate product rows from all input CSVs.

    Returns `(products, total_rows_seen, duplicate_rows_skipped)`.
    """
    products: list[RawProduct] = []
    seen_keys: set[tuple[str, ...]] = set()
    total_rows = 0
    duplicates_skipped = 0

    for csv_path in csv_files:
        logger.info("Reading CSV: %s", csv_path)
        try:
            df = read_csv_safely(csv_path)
        except Exception as exc:
            logger.error("Failed to read CSV %s: %s", csv_path, exc)
            continue

        if df.empty:
            logger.warning("CSV is empty, skipping: %s", csv_path)
            continue

        col_map = detect_columns(list(df.columns))
        logger.info("Detected columns in %s: %s", csv_path.name, col_map)

        file_brand, file_category = infer_brand_and_category_from_filename(csv_path)

        for _, row in df.iterrows():
            name = clean_cell(row[col_map["name"]]) if "name" in col_map else ""
            price = clean_cell(row[col_map["price"]]) if "price" in col_map else ""
            raw_product_url = clean_cell(row[col_map["product_url"]]) if "product_url" in col_map else ""
            raw_image_url = clean_cell(row[col_map["image_url"]]) if "image_url" in col_map else ""
            row_brand = clean_cell(row[col_map["brand"]]) if "brand" in col_map else ""
            row_category = clean_cell(row[col_map["category"]]) if "category" in col_map else ""

            if not (name or raw_image_url or raw_product_url):
                continue

            total_rows += 1

            prelim_brand = (
                normalize_brand(brand_override or "")
                or normalize_brand(row_brand)
                or file_brand
                or infer_brand_from_url(raw_product_url)
                or infer_brand_from_url(raw_image_url)
            )
            base_url = BRAND_REFERERS.get(prelim_brand, "")

            product_url = normalize_url(raw_product_url, base_url=base_url)
            image_url = normalize_url(raw_image_url, base_url=base_url)

            brand = (
                prelim_brand
                or infer_brand_from_url(product_url)
                or infer_brand_from_url(image_url)
                or "unknown"
            )
            category = (
                sanitize_slug(category_override or "", fallback="")
                or sanitize_slug(row_category, fallback="")
                or file_category
                or "uncategorized"
            )

            canon_product_url = canonicalize_url_for_dedup(product_url)
            canon_image_url = canonicalize_url_for_dedup(image_url)
            if canon_product_url:
                dedup_key: tuple[str, ...] = ("url", canon_product_url)
            elif name and canon_image_url:
                dedup_key = ("name_img", brand, name.lower(), canon_image_url)
            elif canon_image_url:
                dedup_key = ("img", brand, canon_image_url)
            else:
                dedup_key = ("name", brand, category, name.lower())

            if dedup_key in seen_keys:
                duplicates_skipped += 1
                continue
            seen_keys.add(dedup_key)

            products.append(
                RawProduct(
                    brand=brand,
                    category=category,
                    name=name or "Untitled Product",
                    price=price,
                    product_url=product_url,
                    image_url=image_url,
                    source_file=csv_path.name,
                )
            )

    return products, total_rows, duplicates_skipped


def looks_like_image(content: bytes, content_type: str) -> bool:
    """Reject HTML bot-block pages or empty payloads before writing to disk."""
    if not content or len(content) < 64:
        return False
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct.startswith("image/"):
        return True
    if any(content.startswith(sig) for sig in IMAGE_MAGIC_SIGNATURES):
        return True
    # ISO BMFF (AVIF/HEIF) starts with 4-byte size + "ftyp".
    if len(content) >= 12 and content[4:8] == b"ftyp":
        return True
    return False


def convert_to_jpeg_if_available(raw_bytes: bytes) -> bytes:
    """Convert non-JPEG image formats to JPEG when Pillow is installed."""
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return raw_bytes
    try:
        from PIL import Image
    except ImportError:
        return raw_bytes

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = img.convert("RGB")
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=90, optimize=True)
            return buf.getvalue()
    except Exception:
        return raw_bytes


def download_image(
    session: requests.Session,
    image_url: str,
    dest_path: Path,
    brand: str,
    product_url: str = "",
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> None:
    """Download a single product image with browser headers and validation."""
    if not image_url:
        raise ValueError("Missing or invalid image URL")

    referer = ""
    if product_url:
        parsed = urlparse(product_url)
        if parsed.scheme and parsed.netloc:
            referer = f"{parsed.scheme}://{parsed.netloc}/"
    if not referer:
        referer = BRAND_REFERERS.get(brand, "")

    headers = dict(BROWSER_HEADERS)
    if referer:
        headers["Referer"] = referer

    response = session.get(image_url, headers=headers, timeout=timeout, stream=False)
    response.raise_for_status()

    content = response.content
    content_type = response.headers.get("Content-Type", "")
    if not looks_like_image(content, content_type):
        raise ValueError(
            f"Unexpected non-image response (Content-Type: {content_type or 'unknown'}, "
            f"{len(content)} bytes)"
        )

    final_bytes = convert_to_jpeg_if_available(content)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_suffix(".jpg.tmp")
    try:
        tmp_path.write_bytes(final_bytes)
        tmp_path.replace(dest_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def to_relative_posix(path: Path, base: Path) -> str:
    """Format a path relative to the repository root using forward slashes."""
    try:
        return path.resolve().relative_to(base.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def build_dataset(
    csv_files: Sequence[Path],
    output_dir: Path,
    brand_override: str | None = None,
    category_override: str | None = None,
    delay: float = DEFAULT_DELAY_SECONDS,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    overwrite: bool = False,
    dry_run: bool = False,
    max_items: int | None = None,
    error_report_path: Path | None = None,
) -> int:
    """Execute the full CSV ingestion, image download, and metadata build pipeline."""
    if not csv_files:
        logger.warning(
            "No CSV files found. Drop scraped CSV exports into %s or pass paths as arguments.",
            DEFAULT_RAW_DIR,
        )
        return 1

    products, total_rows, duplicates_skipped = load_and_deduplicate_csvs(
        csv_files=csv_files,
        brand_override=brand_override,
        category_override=category_override,
    )

    if max_items is not None and max_items > 0:
        products = products[:max_items]

    logger.info(
        "Loaded %d unique products (%d total rows, %d duplicates removed) across %d CSV file(s).",
        len(products),
        total_rows,
        duplicates_skipped,
        len(csv_files),
    )

    output_dir.mkdir(parents=True, exist_ok=True)

    counters: dict[tuple[str, str], int] = {}
    records: list[CatalogRecord] = []
    failures: list[DownloadFailure] = []
    downloaded_count = 0
    reused_count = 0

    with requests.Session() as session:
        session.headers.update(BROWSER_HEADERS)

        for idx, item in enumerate(products):
            pair = (item.brand, item.category)
            counters[pair] = counters.get(pair, 0) + 1
            product_id = f"{item.brand}_{item.category}_{counters[pair]:03d}"

            dest_path = output_dir / item.brand / item.category / f"{product_id}.jpg"
            rel_image_path = to_relative_posix(dest_path, REPO_ROOT)

            if dry_run:
                records.append(
                    CatalogRecord(
                        id=product_id,
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        price=item.price,
                        product_url=item.product_url,
                        image_url=item.image_url,
                        local_image=rel_image_path if item.image_url else None,
                        status="downloaded" if item.image_url else "failed",
                    )
                )
                continue

            if dest_path.is_file() and dest_path.stat().st_size > 0 and not overwrite:
                reused_count += 1
                downloaded_count += 1
                records.append(
                    CatalogRecord(
                        id=product_id,
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        price=item.price,
                        product_url=item.product_url,
                        image_url=item.image_url,
                        local_image=rel_image_path,
                        status="downloaded",
                    )
                )
                continue

            try:
                download_image(
                    session=session,
                    image_url=item.image_url,
                    dest_path=dest_path,
                    brand=item.brand,
                    product_url=item.product_url,
                    timeout=timeout,
                )
                downloaded_count += 1
                records.append(
                    CatalogRecord(
                        id=product_id,
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        price=item.price,
                        product_url=item.product_url,
                        image_url=item.image_url,
                        local_image=rel_image_path,
                        status="downloaded",
                    )
                )
            except Exception as exc:
                reason = f"{type(exc).__name__}: {exc}"
                logger.warning("Download failed for %s (%s): %s", product_id, item.image_url, reason)
                failures.append(
                    DownloadFailure(
                        id=product_id,
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        image_url=item.image_url,
                        reason=reason,
                    )
                )
                records.append(
                    CatalogRecord(
                        id=product_id,
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        price=item.price,
                        product_url=item.product_url,
                        image_url=item.image_url,
                        local_image=None,
                        status="failed",
                    )
                )

            if delay > 0 and idx < len(products) - 1:
                time.sleep(delay)

    metadata_path = output_dir / "catalog_metadata.json"
    if not dry_run:
        metadata_payload = [asdict(record) for record in records]
        metadata_path.write_text(
            json.dumps(metadata_payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        logger.info("Wrote metadata to %s", metadata_path)

    if error_report_path and failures and not dry_run:
        error_report_path.parent.mkdir(parents=True, exist_ok=True)
        error_report_path.write_text(
            json.dumps([asdict(f) for f in failures], indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        logger.info("Wrote error report to %s", error_report_path)

    print_summary_report(
        csv_files=csv_files,
        total_rows=total_rows,
        duplicates_skipped=duplicates_skipped,
        unique_count=len(records),
        downloaded_count=downloaded_count,
        reused_count=reused_count,
        failures=failures,
        metadata_path=metadata_path,
        dry_run=dry_run,
    )
    return 0


def print_summary_report(
    csv_files: Sequence[Path],
    total_rows: int,
    duplicates_skipped: int,
    unique_count: int,
    downloaded_count: int,
    reused_count: int,
    failures: Sequence[DownloadFailure],
    metadata_path: Path,
    dry_run: bool,
) -> None:
    """Print a concise summary report of the ingestion run."""
    mode = "DRY RUN" if dry_run else "COMPLETE"
    print("\n" + "=" * 60)
    print(f"PRODUCT DATASET INGESTION SUMMARY ({mode})")
    print("=" * 60)
    print(f"CSV files processed : {len(csv_files)}")
    print(f"Total rows read     : {total_rows}")
    print(f"Duplicates removed  : {duplicates_skipped}")
    print(f"Unique products     : {unique_count}")
    if not dry_run:
        print(f"Images downloaded   : {downloaded_count} (reused existing: {reused_count})")
        print(f"Images failed       : {len(failures)}")
        print(f"Metadata file       : {to_relative_posix(metadata_path, REPO_ROOT)}")
    if failures:
        print("\nFailed downloads:")
        for err in failures[:20]:
            print(f"  - [{err.id}] {err.name} | {err.image_url or '(empty URL)'} -> {err.reason}")
        if len(failures) > 20:
            print(f"  ... and {len(failures) - 20} more failure(s).")
    print("=" * 60)


def parse_args(argv: Iterable[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Ingest scraped product CSVs (H&M, Padini, Uniqlo) from data/raw/, "
            "download images into dataset/<brand>/<category>/, and generate "
            "dataset/catalog_metadata.json."
        )
    )
    parser.add_argument(
        "inputs",
        nargs="*",
        help="Optional CSV file or directory paths. Defaults to scanning data/raw/*.csv.",
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=DEFAULT_RAW_DIR,
        help="Directory scanned for *.csv when no positional inputs are given (default: data/raw).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Output directory for downloaded images and catalog_metadata.json (default: dataset).",
    )
    parser.add_argument(
        "--brand",
        type=str,
        default=None,
        help="Optional brand override (e.g., hm, padini, uniqlo).",
    )
    parser.add_argument(
        "--category",
        type=str,
        default=None,
        help="Optional category override (e.g., tops, pants, dresses).",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=DEFAULT_DELAY_SECONDS,
        help=f"Polite delay in seconds between image downloads (default: {DEFAULT_DELAY_SECONDS}).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"HTTP request timeout in seconds (default: {DEFAULT_TIMEOUT_SECONDS}).",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Re-download images even if the local target file already exists.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Parse and deduplicate CSVs without downloading images or writing output files.",
    )
    parser.add_argument(
        "--max-items",
        type=int,
        default=None,
        help="Limit the number of unique products processed (useful for smoke testing).",
    )
    parser.add_argument(
        "--error-report",
        type=Path,
        default=None,
        help="Optional path to save failed download details as JSON.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable verbose debug logging.",
    )
    return parser.parse_args(list(argv) if argv is not None else None)


def main(argv: Iterable[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%H:%M:%S",
    )

    csv_files = collect_csv_files(args.inputs, args.raw_dir)
    return build_dataset(
        csv_files=csv_files,
        output_dir=args.output_dir,
        brand_override=args.brand,
        category_override=args.category,
        delay=max(0.0, args.delay),
        timeout=max(1.0, args.timeout),
        overwrite=args.overwrite,
        dry_run=args.dry_run,
        max_items=args.max_items,
        error_report_path=args.error_report,
    )


if __name__ == "__main__":
    sys.exit(main())
