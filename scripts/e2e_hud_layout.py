#!/usr/bin/env python3
"""Real-browser HUD layout test for the 3D View (issue #2791).

Complements the CSS-arithmetic test `ui/src/__tests__/viewport3dHudNoOverlap.test.ts`,
which never lays out the DOM. Here the standalone 3D page is loaded in headless
Chromium at 1440x900 and 1280x720, in dark and light themes, and every visible HUD
element is measured with `getBoundingClientRect()`. The test fails when two HUD
elements intersect or when one leaves the viewport.

Usage:
  python3 scripts/e2e_hud_layout.py --url http://127.0.0.1:8790
  python3 scripts/e2e_hud_layout.py --url ... --shift ".v3d-scale=.v3d-left-rail"   # self-check: must exit 1

Exit codes: 0 pass, 1 overlap or off-screen element, 2 Playwright missing.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Dict, List, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _cgs_http_common import validate_base_url  # noqa: E402

# Sibling overlays of the standalone 3D stage: toolbar rails, scale bar, legend,
# status pills and badges. Hidden or zero-size elements are skipped. The spectra
# panel and the tooltip host (#cgs-unified-tooltip) live in the main app shell,
# not on this page, so they are NOT measured here (follow-up for #2791).
HUD_SELECTORS: Sequence[str] = (
    ".v3d-left-rail",
    ".cgs-cam-preset-pill",
    ".v3d-scale",
    ".v3d-leg",
    ".v3d-msg",
    ".v3d-pv",
    ".v3d-orb",
    ".v3d-svb",
    ".v3d-fsb",
    ".v3d-lod-hud",
    ".v3d-loading-chip",
    "#v3d-superres-badge",
    "#v3d-compare-badge",
    ".cgs-hud-status-lane",
)
VIEWPORTS = ({"width": 1440, "height": 900}, {"width": 1280, "height": 720})
THEMES = ("dark", "light")
EPS = 0.5  # px of sub-pixel rounding slack

MEASURE_JS = """(sels) => {
  const out = [], seen = new Set();
  for (const sel of sels) {
    document.querySelectorAll(sel).forEach((el, i) => {
      if (seen.has(el)) return;  // one element can match several selectors (.v3d-svb is also .v3d-fsb)
      seen.add(el);
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || el.closest('[hidden]')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      out.push({ name: sel + (i ? '#' + i : ''), l: r.left, t: r.top, r: r.right, b: r.bottom });
    });
  }
  return { vw: innerWidth, vh: innerHeight, rects: out };
}"""


def find_problems(vw: float, vh: float, rects: List[Dict]) -> List[str]:
    """Pure geometry check, unit-tested in scripts/tests/test_e2e_hud_layout.py."""
    problems: List[str] = []
    for a in rects:
        if a["l"] < -EPS or a["t"] < -EPS or a["r"] > vw + EPS or a["b"] > vh + EPS:
            problems.append(
                f"{a['name']} leaves the {vw:.0f}x{vh:.0f} viewport "
                f"({a['l']:.0f},{a['t']:.0f})-({a['r']:.0f},{a['b']:.0f})"
            )
    for i, a in enumerate(rects):
        for b in rects[i + 1:]:
            w = min(a["r"], b["r"]) - max(a["l"], b["l"])
            h = min(a["b"], b["b"]) - max(a["t"], b["t"])
            if w > EPS and h > EPS:
                problems.append(f"{a['name']} overlaps {b['name']} by {w:.0f}x{h:.0f}px")
    return problems


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8790")
    ap.add_argument("--timeout-ms", type=int, default=120000)  # software GL (CI runners) now loads the real volume: the main thread blocks 15 s+ per viewport
    ap.add_argument("--shot-dir", type=Path, default=None, help="save a screenshot per case")
    ap.add_argument("--shift", default=None, help="SEL=TARGET: move SEL on top of TARGET (self-check only)")
    args = ap.parse_args(argv)
    validate_base_url(args.url)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2

    failures: List[str] = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            for vp in VIEWPORTS:
                ctx = browser.new_context(viewport=vp)
                ctx.add_init_script("try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch (e) {}")
                page = ctx.new_page()
                page.set_default_timeout(args.timeout_ms)
                page.goto(f"{args.url}/portals/unified3d/index.html", wait_until="domcontentloaded")
                page.locator("#v3d-left-rail").wait_for(state="visible")
                page.locator(".v3d-scale").first.wait_for(state="visible")
                page.wait_for_timeout(500)
                for theme in THEMES:
                    page.evaluate("(t) => document.documentElement.setAttribute('data-theme', t)", theme)
                    page.wait_for_timeout(150)
                    if args.shift:
                        sel, target = args.shift.split("=", 1)
                        page.evaluate(
                            """([s, t]) => { const a = document.querySelector(s), b = document.querySelector(t).getBoundingClientRect();
                            a.style.cssText += `;position:fixed!important;left:${b.left}px!important;top:${b.top}px!important;right:auto!important;bottom:auto!important`; }""",
                            [sel, target],
                        )
                    m = page.evaluate(MEASURE_JS, list(HUD_SELECTORS))
                    label = f"{vp['width']}x{vp['height']}:{theme}"
                    probs = find_problems(m["vw"], m["vh"], m["rects"])
                    if len(m["rects"]) < 3:
                        probs.append(f"only {len(m['rects'])} HUD elements found; selectors are stale")
                    print(f"[{'FAIL' if probs else 'PASS'}] {label} (hud elements={len(m['rects'])})", flush=True)
                    failures += [f"[{label}] {p}" for p in probs]
                    if args.shot_dir:
                        args.shot_dir.mkdir(parents=True, exist_ok=True)
                        page.screenshot(path=str(args.shot_dir / f"hud-{vp['width']}x{vp['height']}-{theme}.png"))
                ctx.close()
        finally:
            browser.close()
    for f in failures:
        print(f"  - {f}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
