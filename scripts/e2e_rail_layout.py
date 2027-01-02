#!/usr/bin/env python3
"""Real-browser rail layout test: the left rail and its controls must fit at laptop widths (PR #2942).

Measures `.scale-rail`, its selects and the Customize button at 1024, 1080, 1081, 1180 and
1280 px wide; fails when a control ends past the rail edge, its text is clipped, or the
rail width jumps by more than 2 px between neighbouring widths (1080 to 1081, 1180 to 1280 are allowed to differ).
Also checks that the Spectra absorber chip is at least 24 px high and hit-tests 1 px inside both edges (no clipping by the strip),
that 2D Maps keeps its picture on screen at 1024x768 with the browser zoomed to 100, 110 and 125 percent,
and that a pointer reaches the Analysis buttons at 1280x720 and the ray sliders and the Export close button at 390x844.

Usage: python3 scripts/e2e_rail_layout.py --url http://127.0.0.1:8790
Exit codes: 0 pass, 1 layout problem, 2 Playwright missing.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _cgs_http_common import validate_base_url  # noqa: E402

WIDTHS = (1024, 1080, 1081, 1180, 1280)
EPS = 0.5
# CSS pixels of a 1024x768 window at 100, 110 and 125 percent zoom.
ZOOMED = ((1024, 768), (931, 698), (819, 614))
MIN_MAP_PX = 250
RAY_SLIDERS = ', '.join(f'[data-slider="{s}"]' for s in ("impactB", "azimuth", "inclination"))
MAP_JS = """() => {
  const r = document.querySelector('.cgs-fits-workspace.active .cgs-fits-canvas').getBoundingClientRect();
  return { w: r.width, h: r.height, below: r.bottom - innerHeight };
}"""
# For each control, after it is scrolled into view: does a pointer on its centre hit it?
REACH_JS = """(sel) => [...document.querySelectorAll(sel)].filter((e) => e.checkVisibility()).map((e) => {
  // Only boxes a user can scroll may move: scrollIntoView would also move overflow:hidden ones.
  for (let p = e.parentElement; p; p = p.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(p).overflowY)) continue;
    p.scrollTop += e.getBoundingClientRect().bottom - p.getBoundingClientRect().bottom + 24;
  }
  const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const name = (e.getAttribute('aria-label') || e.dataset.slider || e.innerText || e.className).trim().slice(0, 40);
  return { name, x: r.left, y: r.top, hit: Boolean(hit) && (hit === e || e.contains(hit)) };
})"""
# Widths that must share one rail width (no jump across the 1080/1081 breakpoint).
SAME_RAIL = ((1024, 1080), (1080, 1081), (1081, 1180))

MEASURE_JS = """() => {
  const rail = document.querySelector('.scale-rail');
  const rr = rail.getBoundingClientRect();
  const ctl = [];
  for (const s of ['.rail-select', '.rail-sort-select', '.rail-customize-btn', '.rail-shortcuts-head']) {
    for (const e of rail.querySelectorAll(s)) {
      const q = e.getBoundingClientRect();
      if (q.width) ctl.push({ name: s, over: q.right - rr.right, clip: e.scrollWidth - e.clientWidth });
    }
  }
  const strip = document.createElement('div');
  strip.className = 'spectra-mm-strip spectra-abs-strip mono';
  strip.style.cssText = 'position:fixed;left:300px;top:300px;z-index:99999;width:400px';
  strip.innerHTML = '<span class="spectra-mm-items"><button class="spectra-abs-chip">O VI</button></span>';
  document.body.appendChild(strip);
  const c = strip.querySelector('button'), cr = c.getBoundingClientRect(), x = cr.left + cr.width / 2;
  const chip = { h: cr.height, hitTop: document.elementFromPoint(x, cr.top + 1) === c, hitBot: document.elementFromPoint(x, cr.bottom - 1) === c };
  strip.remove();
  return { railW: rr.width, ctl, chip };
}"""


def find_problems(m: Dict[int, Dict]) -> List[str]:
    """Pure check, unit-tested in scripts/tests/test_e2e_rail_layout.py."""
    out: List[str] = []
    for w, r in m.items():
        for c in r["ctl"]:
            if c["over"] > EPS:
                out.append(f"{w}px: {c['name']} ends {c['over']:.0f}px past the rail edge")
            if c["clip"] > 1:
                out.append(f"{w}px: {c['name']} text clipped by {c['clip']:.0f}px")
        ch = r["chip"]
        if ch["h"] < 24 - EPS:
            out.append(f"{w}px: absorber chip is {ch['h']:.0f}px high, needs 24")
        if not (ch["hitTop"] and ch["hitBot"]):
            out.append(f"{w}px: absorber chip misses a point 1px inside its edge")
    for a, b in SAME_RAIL:
        if a in m and b in m and abs(m[a]["railW"] - m[b]["railW"]) > 2:
            out.append(f"rail jumps {m[a]['railW']:.0f} to {m[b]['railW']:.0f}px between {a} and {b}px")
    return out


def find_map_problems(m: Dict[Tuple[int, int], Dict]) -> List[str]:
    """Pure check of the 2D Maps canvas, unit-tested next to `find_problems`."""
    out: List[str] = []
    for (w, h), r in m.items():
        if min(r["w"], r["h"]) < MIN_MAP_PX:
            out.append(f"{w}x{h}: 2D map is {r['w']:.0f} by {r['h']:.0f}px, needs {MIN_MAP_PX}")
        if r["below"] > EPS:
            out.append(f"{w}x{h}: 2D map ends {r['below']:.0f}px below the page")
    return out


def find_unreachable(m: Dict[str, List[Dict]]) -> List[str]:
    """Pure check of REACH_JS results per place, unit-tested next to `find_problems`."""
    out = [f"{place}: no controls found; selectors are stale" for place, r in m.items() if not r]
    for place, r in m.items():
        out += [f"{place}: {c['name']} at {c['x']:.0f},{c['y']:.0f} cannot be clicked" for c in r if not c["hit"]]
    return out


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8790")
    ap.add_argument("--timeout-ms", type=int, default=60000)
    args = ap.parse_args(argv)
    validate_base_url(args.url)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2
    m: Dict[int, Dict] = {}
    maps: Dict[Tuple[int, int], Dict] = {}
    reach: Dict[str, List[Dict]] = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            for w in WIDTHS:
                page = browser.new_page(viewport={"width": w, "height": 768})
                page.set_default_timeout(args.timeout_ms)
                page.goto(args.url, wait_until="domcontentloaded")
                page.locator(".scale-rail .rail-customize-btn").first.wait_for(state="visible")
                page.wait_for_timeout(500)
                m[w] = page.evaluate(MEASURE_JS)
                print(f"{w}px rail={m[w]['railW']:.0f} chip={m[w]['chip']['h']:.0f}", flush=True)
                page.close()
            for w, h in ZOOMED:
                page = browser.new_page(viewport={"width": w, "height": h})
                page.set_default_timeout(args.timeout_ms)
                page.goto(f"{args.url.rstrip('/')}/?workspace=2dmaps", wait_until="domcontentloaded")
                page.locator(".cgs-fits-workspace.active .cgs-fits-canvas").wait_for(state="attached")
                page.wait_for_timeout(1000)
                maps[(w, h)] = page.evaluate(MAP_JS)
                print(f"{w}x{h} 2D map={maps[(w, h)]['w']:.0f}x{maps[(w, h)]['h']:.0f}", flush=True)
                page.close()
            for w, h in ((1280, 720), (390, 844)):
                page = browser.new_page(viewport={"width": w, "height": h}, reduced_motion="reduce")
                page.set_default_timeout(args.timeout_ms)
                page.goto(f"{args.url.rstrip('/')}/?workspace=spectra", wait_until="domcontentloaded")
                if w > 1000:
                    page.locator('.spectra-root [role="tab"]', has_text="Analysis").first.click()
                    page.locator(".analysis-toolbar-row").first.wait_for(state="visible")
                    page.wait_for_timeout(1000)
                    reach[f"Analysis {w}x{h}"] = page.evaluate(REACH_JS, ".analysis-toolbar-row button:not([hidden])")
                else:
                    page.locator('[data-action="toggle-controls"]').first.click()
                    page.wait_for_timeout(1000)
                    reach[f"Ray sliders {w}x{h}"] = page.evaluate(REACH_JS, RAY_SLIDERS)
                    # A phone turned or a window made smaller while the panel is closed.
                    page.locator('[data-action="toggle-controls"]').first.click()
                    page.set_viewport_size({"width": w, "height": 640})
                    page.locator('[data-action="toggle-controls"]').first.click()
                    page.wait_for_timeout(1000)
                    reach[f"Ray sliders {w}x640 after a resize"] = page.evaluate(REACH_JS, RAY_SLIDERS)
                    page.set_viewport_size({"width": w, "height": h})
                    page.keyboard.press("Escape")
                    page.locator("[data-open-export]").first.click()
                    page.wait_for_timeout(1000)
                    reach[f"Export {w}x{h}"] = page.evaluate(REACH_JS, "[data-export-close], [data-export-mode]")
                page.close()
            print({k: len(v) for k, v in reach.items()}, flush=True)
        finally:
            browser.close()
    probs = find_problems(m) + find_map_problems(maps) + find_unreachable(reach)
    for p in probs:
        print(f"  - {p}")
    print("FAIL" if probs else "PASS")
    return 1 if probs else 0


if __name__ == "__main__":
    sys.exit(main())
