#!/usr/bin/env python3
"""Hosted-cell 2D maps in a browser: a hosted CGM object draws its 2D map from real gas cells at the pixel size asked for.

Needs a running cgs-server whose disk cache already holds the object's CGS1 bundle (no network is used for it):
    CGS_CACHE_DIR=<dir> with <dir>/hf/tng50-sub488530-viz/resolve/main/gas.cgs1   (any CGS1 bundle works for the check)
The hosted 3D packs the app asks Hugging Face for are answered from tiny synthetic fixtures (e2e_hosted_galaxy_smoke).

It opens cgm-488530, switches to 2D Maps and asserts: no console or page errors; the cube preview is replaced by a cell map
(status line starts "Real gas cells", the request body names source hosted_cells and the object, no demo halo); the pixel,
kernel and projection controls are enabled; asking for 1024 pixels sends 1024 and draws a non-blank canvas; the status line
never says the cube is all there is.

Usage:  python3 scripts/e2e_hosted_cells_maps.py --url http://127.0.0.1:8830
Env:    CGS_E2E_CHROME (browser binary), CGS_E2E_CHROME_ARGS (extra flags)
Exit:   0 pass, 1 a check failed, 2 Playwright or the fixtures are missing.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _cgs_http_common import validate_base_url  # noqa: E402

try:
    import e2e_hosted_galaxy_smoke as smoke  # noqa: E402
except ImportError as exc:  # pragma: no cover
    print(f"ERROR: numpy and Pillow are required ({exc})", file=sys.stderr)
    sys.exit(2)

NOTE = '[data-slot="status-note"]'
CANVAS_SPREAD_JS = """() => { const c = [...document.querySelectorAll('#cgs-ws-panel-fits canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set();
  for (let i = 0; i < d.length; i += 4 * 97) seen.add(d[i] + 256 * d[i + 1] + 65536 * d[i + 2]); return seen.size; }"""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8830")
    ap.add_argument("--pixels", type=int, default=1024)
    ap.add_argument("--timeout-ms", type=int, default=120000)
    args = ap.parse_args(argv)
    validate_base_url(args.url)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2
    launch = {"headless": True, "args": shlex.split(os.environ.get("CGS_E2E_CHROME_ARGS", ""))}
    if os.environ.get("CGS_E2E_CHROME"):
        launch["executable_path"] = os.environ["CGS_E2E_CHROME"]
    bodies: list = []
    answers: list = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**launch)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        run = smoke.Run(ctx, smoke.Router(), os.environ.get("CGS_E2E_THREE_DIR"))
        run.label = "hosted cells maps"
        page = ctx.new_page()
        page.set_default_timeout(args.timeout_ms)
        run.watch(page)
        page.on("request", lambda r: bodies.append(json.loads(r.post_data)) if r.url.endswith("/api/maps/render") and r.post_data else None)
        page.on("response", lambda r: answers.append(r.status) if r.url.endswith("/api/maps/render") else None)
        try:
            page.goto(f"{args.url}/#scale=CGM&obj=cgm-488530", wait_until="domcontentloaded")
            page.locator("button.cgs-ws-tab[data-workspace='fits']").click()
            page.locator("#cgs-ws-panel-fits").wait_for(state="visible")
            page.wait_for_function(f"() => /Real gas cells/.test(document.querySelector('#cgs-ws-panel-fits {NOTE}')?.textContent || '')")
            note = page.locator(f"#cgs-ws-panel-fits {NOTE}").text_content() or ""
            print(f"  status: {note}", flush=True)
            first = bodies[-1] if bodies else {}
            if first.get("source") != "hosted_cells" or first.get("object_id") != "cgm-488530" or "demo_scale" in first:
                run.fail(f"first map request is not a hosted-cell request: {first}")
            for slot in ("pix-input", "kernel-select", "projection-select", "width-input"):
                if page.locator(f'#cgs-ws-panel-fits [data-slot="{slot}"]').is_disabled():
                    run.fail(f"{slot} is still locked for a hosted object")
            n = len(bodies)
            page.locator('#cgs-ws-panel-fits [data-slot="pix-input"]').fill(str(args.pixels))
            page.locator('#cgs-ws-panel-fits [data-slot="pix-input"]').dispatch_event("change")
            for _ in range(600):  # the request for the new size must have left before the status can be trusted
                if len(bodies) > n:
                    break
                page.wait_for_timeout(100)
            page.wait_for_function(f"() => /Real gas cells/.test(document.querySelector('#cgs-ws-panel-fits {NOTE}')?.textContent || '') && !/Computing/.test(document.querySelector('#cgs-ws-panel-fits {NOTE}')?.textContent || '')")
            big = bodies[-1] if len(bodies) > n else {}
            if big.get("n_pix") != args.pixels or big.get("source") != "hosted_cells":
                run.fail(f"{args.pixels} pixel request not sent as asked: {big}")
            note = page.locator(f"#cgs-ws-panel-fits {NOTE}").text_content() or ""
            print(f"  status at {args.pixels}: {note}", flush=True)
            if re.search(r"Cube preview only|fixed 256", note):
                run.fail(f"status says the cube is all there is: {note}")
            spread = page.evaluate(CANVAS_SPREAD_JS)
            print(f"  canvas distinct colours sampled: {spread}", flush=True)
            if spread < 8:
                run.fail("the map canvas looks blank")
            if any(s != 200 for s in answers):
                run.fail(f"render answers were not all 200: {answers}")
        except Exception as exc:  # a Playwright timeout is a failed check
            run.fail(f"{type(exc).__name__}: {str(exc).splitlines()[0][:200]}")
        browser.close()
    for p in run.problems:
        print(f"  - {p}")
    print("hosted-cell maps:", "FAIL" if run.problems else "PASS")
    return 1 if run.problems else 0


if __name__ == "__main__":
    sys.exit(main())
