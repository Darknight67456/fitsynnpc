"""Locate the repository root both in a checkout and inside the Cloud Run image.

Locally the Python files live at <repo>/ai/service/smart_fashion, so the root is
parents[3]. In the container only `service/` is copied to /app, so that index does
not exist. Walk upwards for a known data directory instead and fall back to /app,
where the optional local catalog files simply do not exist.
"""
from __future__ import annotations

from pathlib import Path

_ROOT_MARKERS = ("catalog-review", "public/demo-catalog", "public/trends")
_DATA_MARKERS = ("data/catalog-review", "data/public/demo-catalog")


def find_repo_root() -> Path:
    here = Path(__file__).resolve()
    parents = list(here.parents)
    # A local checkout keeps the data at the repository root.
    for parent in parents:
        if any((parent / marker).exists() for marker in _ROOT_MARKERS):
            return parent
    # The Cloud Run image copies service/ to /app and the catalog JSONs to /app/data.
    for parent in parents:
        if any((parent / marker).exists() for marker in _DATA_MARKERS):
            return parent / "data"
    # Fallback for an image without the data: optional local files simply do not exist.
    return here.parents[1]
