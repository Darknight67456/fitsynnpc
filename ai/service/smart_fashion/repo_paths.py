"""Locate the repository root both in a checkout and inside the Cloud Run image.

Locally the Python files live at <repo>/ai/service/smart_fashion, so the root is
parents[3]. In the container only `service/` is copied to /app, so that index does
not exist. Walk upwards for a known data directory instead and fall back to /app,
where the optional local catalog files simply do not exist.
"""
from __future__ import annotations

from pathlib import Path

_MARKERS = ("catalog-review", "public/demo-catalog", "public/trends")


def find_repo_root() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if any((parent / marker).exists() for marker in _MARKERS):
            return parent
    # Container layout: /app/smart_fashion/... -> /app
    return here.parents[1]
