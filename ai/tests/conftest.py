"""Shared test setup: keep tests away from the real server's Trend Radar cache.

`trend_radar.trend_store` reads TREND_CACHE_PATH when the module is first imported, and tests
clear and rewrite it. Point it at a throwaway file before any test module imports the service.
"""
import os
import tempfile

os.environ["TREND_CACHE_PATH"] = os.path.join(tempfile.mkdtemp(prefix="fitsync-tests-"), "trends_cache.json")
