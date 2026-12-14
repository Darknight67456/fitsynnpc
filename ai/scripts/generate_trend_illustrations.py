"""Generate editorial illustrations for the Trend Radar keywords with a Gemini image model.

Images are saved to public/trends/illustrations/<slug>.jpg (and <slug>_2.jpg, <slug>_3.jpg ...
for extra gallery images), 768x1024 JPEG. The Trend Radar picks them up automatically.

Needs GEMINI_API_KEY (ai/service/.env) on a Google project with billing enabled:
the free tier has no image-generation quota.

Usage (from the repo root):
    ai/.venv/Scripts/python.exe ai/scripts/generate_trend_illustrations.py              # 1 image per trend that has none
    ai/.venv/Scripts/python.exe ai/scripts/generate_trend_illustrations.py --per-trend 3  # top up to 3 per trend
    ai/.venv/Scripts/python.exe ai/scripts/generate_trend_illustrations.py --keywords batik kebaya --per-trend 2
    ai/.venv/Scripts/python.exe ai/scripts/generate_trend_illustrations.py --dry-run
"""
from __future__ import annotations

import argparse
import io
import os
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "ai" / "service"))

from smart_fashion.key_config import load_service_env  # noqa: E402
from smart_fashion.trend_images import get_illustrations_dir, trend_illustration_files, trend_slug  # noqa: E402
from smart_fashion.trend_keywords import TRACKED_KEYWORDS, TREND_KEYWORDS  # noqa: E402

DEFAULT_MODEL = "gemini-3.1-flash-image"
SIZE = (768, 1024)
BACKGROUND = (243, 239, 232)

STYLE = (
    "Soft editorial fashion illustration in a calm, premium boutique style. "
    "Full-length view, centred, on a plain warm cream background. "
    "Gentle watercolour and gouache texture, natural light, muted refined palette. "
    "The figure is a stylised illustrated model whose face is turned away or softly abstracted, "
    "so no real person is depicted. Modest styling suitable for Malaysia. "
    "No text, no letters, no logos, no watermark, no brand names. Portrait 3:4."
)

# What each trend should show. Variants give the gallery some range.
SUBJECTS: dict[str, list[str]] = {
    "baju kurung moden": [
        "a woman in a modern baju kurung with a clean straight cut, pastel colour, paired with a matching tudung",
        "a modern baju kurung in a soft floral print with a long flowing skirt",
        "a minimalist baju kurung moden in a solid jewel tone with subtle pleats",
    ],
    "baju melayu": [
        "a man in a modern slim-fit baju melayu with a songket samping and a songkok",
        "a baju melayu cekak musang in a deep green with a neutral samping",
        "a pastel baju melayu teluk belanga worn for Hari Raya",
    ],
    "kebaya": [
        "a woman in an elegant nyonya kebaya with delicate embroidery and a batik sarong",
        "a modern kebaya in soft cream lace with a fitted silhouette",
        "a kebaya labuh in a muted rose tone with a tudung",
    ],
    "batik": [
        "a man in a modern Malaysian batik shirt with organic floral motifs, tucked into chinos",
        "a woman in a flowing Malaysian batik dress with hand-drawn leaf motifs",
        "a relaxed batik shirt in earthy blue and brown tones for a smart casual look",
    ],
    "tudung bawal": [
        "a woman wearing a neatly folded tudung bawal in a soft dusty pink with a simple blouse",
        "a satin tudung bawal in sage green styled with a long cardigan",
        "a printed tudung bawal paired with a neutral modest office outfit",
    ],
    "jubah": [
        "a woman in a flowing modern jubah in dusty rose with a matching tudung",
        "a man in a simple ivory jubah with a kopiah",
        "an embroidered navy jubah with a long chiffon shawl",
    ],
    "baju raya": [
        "a family-style Hari Raya look: a woman in a pastel baju kurung with a matching tudung",
        "a man in a pastel baju melayu with a songket samping for Hari Raya",
        "a festive kebaya in soft gold for Hari Raya visiting",
    ],
    "oversized blazer": [
        "an oversized beige blazer worn over a white tee and straight trousers",
        "a relaxed oversized black blazer with wide trousers and loafers",
        "an oversized grey check blazer layered over a modest maxi dress",
    ],
    "wide leg pants": [
        "high-waisted cream wide leg pants with a tucked-in knit top",
        "flowing olive wide leg trousers with a crisp white shirt",
        "denim wide leg pants with a relaxed linen blouse",
    ],
    "linen shirt": [
        "a relaxed white linen shirt with rolled sleeves and light chinos",
        "a sand-coloured linen shirt worn open over a tee for a tropical day",
        "a soft blue linen shirt with linen trousers for a breezy look",
    ],
    "smart casual": [
        "a smart casual outfit: navy knit polo, beige chinos and white sneakers",
        "a smart casual look with a light cardigan, blouse and straight trousers",
        "a smart casual outfit with an unstructured blazer, tee and dark jeans",
    ],
    "old money style": [
        "an old money style outfit: cream cable-knit sweater, pleated trousers and loafers",
        "a quiet luxury look with a camel coat, neutral knit and tailored trousers",
        "an old money style long pleated skirt with a silk blouse in ivory",
    ],
    "sage green outfit": [
        "a full sage green outfit: sage green blouse with matching wide trousers",
        "a sage green midi dress with neutral accessories",
        "a sage green overshirt with cream trousers",
    ],
    "brown outfit": [
        "an all-brown tonal outfit with a chocolate knit, tan trousers and brown loafers",
        "a brown suede jacket over a cream top with brown wide trousers",
        "a brown modest maxi dress with a matching tudung",
    ],
    "navy outfit": [
        "a navy outfit with a navy blazer, striped top and white trousers",
        "a navy blue modest dress with simple silver accessories",
        "a navy knit polo with grey trousers",
    ],
    "beige outfit": [
        "an all-beige outfit with a beige trench coat, knit and trousers",
        "a beige linen co-ord set with sandals",
        "a beige modest abaya-style dress with a cream tudung",
    ],
    "black outfit": [
        "an all-black minimalist outfit: black turtleneck, black wide trousers and boots",
        "a sleek black modest maxi dress with a black tudung",
        "a black blazer over a black tee and black straight trousers",
    ],
}


def to_portrait_jpeg(raw: bytes) -> bytes:
    """Fit any generated image into 768x1024 on the cream background and encode as JPEG."""
    from PIL import Image

    img = Image.open(io.BytesIO(raw)).convert("RGB")
    target_ratio = SIZE[0] / SIZE[1]
    w, h = img.size
    if w / h > target_ratio:  # too wide: crop the sides
        new_w = int(h * target_ratio)
        left = (w - new_w) // 2
        img = img.crop((left, 0, left + new_w, h))
    else:  # too tall: pad top and bottom
        new_h = int(w / target_ratio)
        canvas = Image.new("RGB", (w, new_h), BACKGROUND)
        canvas.paste(img, (0, (new_h - h) // 2))
        img = canvas
    img = img.resize(SIZE, Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=88, optimize=True)
    return out.getvalue()


def generate_one(client, model: str, prompt: str) -> bytes:
    from google.genai import types

    resp = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(response_modalities=["IMAGE"]),
    )
    for cand in resp.candidates or []:
        for part in cand.content.parts or []:
            data = getattr(getattr(part, "inline_data", None), "data", None)
            if data:
                return data
    raise RuntimeError("The model returned no image (it may have been blocked by safety filters).")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--keywords", nargs="*", help="Only these trends (default: all tracked trends)")
    ap.add_argument("--per-trend", type=int, default=1, help="Top up each trend to this many images (default 1)")
    ap.add_argument("--model", default=os.getenv("GEMINI_IMAGE_MODEL", DEFAULT_MODEL))
    ap.add_argument("--dry-run", action="store_true", help="Only list what would be generated")
    args = ap.parse_args()

    load_service_env()
    keywords = args.keywords or [k.keyword for k in TRACKED_KEYWORDS]
    unknown = [k for k in keywords if k not in TREND_KEYWORDS]
    if unknown:
        print(f"Unknown trends: {', '.join(unknown)}")
        return 2

    out_dir = get_illustrations_dir()
    out_dir.mkdir(parents=True, exist_ok=True)

    jobs: list[tuple[str, Path, str]] = []
    for kw in keywords:
        existing = trend_illustration_files(kw, TREND_KEYWORDS[kw].get("illustration"))
        subjects = SUBJECTS.get(kw) or [f"a stylish outfit for the trend '{kw}'"]
        slug = trend_slug(kw)
        taken = set(existing)
        n = 1
        while len(existing) + len([j for j in jobs if j[0] == kw]) < args.per_trend:
            name = f"{slug}.jpg" if n == 1 else f"{slug}_{n}.jpg"
            n += 1
            if name in taken:
                continue
            idx = len([j for j in jobs if j[0] == kw]) + len(existing)
            jobs.append((kw, out_dir / name, f"{STYLE} Subject: {subjects[idx % len(subjects)]}."))

    if not jobs:
        print("Every trend already has enough images. Use --per-trend to add more.")
        return 0
    print(f"{len(jobs)} image(s) to generate with {args.model}:")
    for kw, path, _ in jobs:
        print(f"  {kw:20s} -> {path.name}")
    if args.dry_run:
        return 0

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("GEMINI_API_KEY is not set (ai/service/.env).")
        return 2
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=120_000))
    ok = 0
    for kw, path, prompt in jobs:
        t0 = time.time()
        try:
            path.write_bytes(to_portrait_jpeg(generate_one(client, args.model, prompt)))
            ok += 1
            print(f"OK   {path.name} ({time.time() - t0:.1f}s)")
        except Exception as exc:  # keep going; report at the end
            msg = str(exc)
            print(f"FAIL {path.name}: {type(exc).__name__}: {msg[:160]}")
            if "RESOURCE_EXHAUSTED" in msg or "429" in msg:
                print("Quota exhausted: image generation needs billing enabled on this Gemini key's project.")
                break
    print(f"Done: {ok}/{len(jobs)} generated into {out_dir}")
    return 0 if ok == len(jobs) else 1


if __name__ == "__main__":
    raise SystemExit(main())
