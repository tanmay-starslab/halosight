"""Unit tests for the error rule in scripts/e2e_portal_pages.py (no browser needed)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from e2e_portal_pages import PAGES, collect_errors  # noqa: E402


def test_clean_load_has_no_errors():
    assert collect_errors([], []) == []


def test_page_and_console_errors_both_fail():
    errs = collect_errors(["ReferenceError: x"], ["Failed to load resource"])
    assert errs == ["pageerror: ReferenceError: x", "console.error: Failed to load resource"]


def test_pages_cover_four_portals_and_unified3d():
    assert [p.split("/")[2] for p in PAGES] == ["cgm", "icm", "ism", "igm", "unified3d"]


def test_optional_api_and_data_fetches_are_ignored_but_assets_are_not():
    api = "Failed to load resource: net::ERR_CONNECTION_REFUSED (http://127.0.0.1:8787/api/health)"
    data = "Failed to load resource: the server responded with a status of 404 (Not Found) (http://127.0.0.1:8811/portals/cgm/data/s/x.bin)"
    js = "Failed to load resource: the server responded with a status of 404 (Not Found) (http://127.0.0.1:8811/portals/cgm/js/app.js)"
    assert collect_errors([], [api, data]) == []
    assert collect_errors([], [js]) == ["console.error: " + js]
