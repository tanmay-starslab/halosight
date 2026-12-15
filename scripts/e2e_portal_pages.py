#!/usr/bin/env python3
"""Load each portal page in headless Chromium and fail on page errors or console errors (#2876).

No other job opens the four science portals and the standalone 3D page and asserts a clean load:
tooltip_sweep.py checks tooltips only and e2e_smoke_qa.py watches the main app only.

Usage:
  python3 scripts/e2e_portal_pages.py --url http://127.0.0.1:8790

Exit codes: 0 pass, 1 page or console error, 2 Playwright missing.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import List, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _cgs_http_common import validate_base_url  # noqa: E402

PAGES = tuple(f"/portals/{p}/index.html" for p in ("cgm", "icm", "ism", "igm", "unified3d"))
SETTLE_MS = 2500  # modules run and first frames draw within this on software GL


# The portals probe optional backends (/api/*, a local server on :8787) and fetch sightline bins and
# catalogs from data/, none of which ship in the repo; a failed fetch of those is expected offline.
# A failed script, stylesheet, font or image is not, so it still fails the page.
OPTIONAL_FETCH = re.compile(r"^Failed to load resource\b.*\((?:https?://[^/]+)?(?:/api/|/portals/[^/]+/data/)[^)]*\)$")


def collect_errors(page_errors: Sequence[str], console_errors: Sequence[str]) -> List[str]:
    """Pure filter so the rule is unit-tested: every page error and console error fails, except
    failed fetches of the optional /api/ and data/ resources."""
    return [f"pageerror: {e}" for e in page_errors] + [
        f"console.error: {e}" for e in console_errors if not OPTIONAL_FETCH.match(e)
    ]


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8790")
    ap.add_argument("--timeout-ms", type=int, default=60000)
    ap.add_argument("--pages", default=None, help="comma-separated page paths (default: the five portal pages)")
    args = ap.parse_args(argv)
    validate_base_url(args.url)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2

    pages = args.pages.split(",") if args.pages else list(PAGES)
    failures: List[str] = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script("try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch (e) {}")
            for path in pages:
                page = ctx.new_page()
                page.set_default_timeout(args.timeout_ms)
                page_errors: List[str] = []
                console_errors: List[str] = []
                page.on("pageerror", lambda e, acc=page_errors: acc.append(str(e)))
                page.on("console", lambda m, acc=console_errors: acc.append(f"{m.text} ({m.location.get('url', '')})") if m.type == "error" else None)
                resp = page.goto(f"{args.url}{path}", wait_until="load")
                page.wait_for_timeout(SETTLE_MS)
                errs = collect_errors(page_errors, console_errors)
                if resp is None or resp.status >= 400:
                    errs.insert(0, f"HTTP {resp.status if resp else 'none'}")
                print(f"[{'FAIL' if errs else 'PASS'}] {path}", flush=True)
                failures += [f"{path}: {e}" for e in errs]
                page.close()
            ctx.close()
        finally:
            browser.close()
    for f in failures:
        print(f"  - {f}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
