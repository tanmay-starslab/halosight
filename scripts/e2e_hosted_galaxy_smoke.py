#!/usr/bin/env python3
"""Hosted-galaxy browser smoke: open real hosted objects in the app, offline, and watch the 3D view.

Releases 0.9.0 to 0.9.2 shipped a frozen 3D view (an echo loop between the app and the 3D iframe), 3D data that failed
for every galaxy but the default one (a manifest that lists gas fields the viewer cannot draw), and wrong stars (a lossy
WebP decode). No check opened a hosted galaxy in a browser. This one does, with local fixtures only: the Hugging Face
hosts (direct and through /api/hf-cache) are answered from tiny synthetic packs (scripts/e2e_hosted_fixtures.py), three.js
from CGS_E2E_THREE_DIR (npm three@0.169.0) when set, and any other external request fails the run.

For a non-default CGM galaxy, an ICM cluster, an ISM box (a real gas-only bundle, gzip-only cubes), an IGM volume, a DREAMS
galaxy (one gas level, no star cubes) and an ISM object of a family hosted in its own repo it asserts: no console or page errors; the LOD
HUD settles on Loaded (never stuck on Refining); a 5 s idle window with a long-task budget, a /ws/live message budget and a
postMessage budget; the 3D view mounted with the extra gas fields skipped and nH as the default field. Once it clicks the
four scale buttons, opens Render Studio and one Lab, and decodes a star pack that keeps RGB under alpha 0 through the
viewer's own loader (the lossless path).

Usage:  python3 scripts/e2e_hosted_galaxy_smoke.py --url http://127.0.0.1:8790
Env:    CGS_E2E_THREE_DIR (three package dir), CGS_E2E_CHROME (browser binary), CGS_E2E_CHROME_ARGS (extra flags)
Exit:   0 pass, 1 a check failed, 2 Playwright or Pillow missing.
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _cgs_http_common import validate_base_url  # noqa: E402

try:
    import e2e_hosted_fixtures as fx  # noqa: E402
except ImportError as exc:  # pragma: no cover
    print(f"ERROR: numpy and Pillow are required ({exc})", file=sys.stderr)
    sys.exit(2)

# (scale, catalog id, raw id): none of these is the default object of its scale.
OBJECTS: Tuple[Tuple[str, str, str], ...] = (
    ("CGM", "cgm-342447", "342447"),
    ("ICM", "icm-tngc_h252455", "tngc_h252455"),
    ("ISM", "ism-supernova_explosion_64_t58", "supernova_explosion_64_t58"),
    ("IGM", "igm-tng100_cosmic_web", "tng100_cosmic_web"),
    # a DREAMS galaxy (one gas level, no star cubes) and an ISM family hosted in its own repo
    ("CGM", "cgm-dreams_cdm_sb5_box_0001", "dreams_cdm_sb5_box_0001"),
    ("ISM", "ism-tigress_r8_4pc_s0280_midplane", "tigress_r8_4pc_s0280_midplane"),
)
SETTLE_TIMEOUT_S = 240.0  # software GL: a settled HUD takes ~20 s on a laptop and ~100 s on a shared runner
QUIET_MAX_S = 90.0
IDLE_WINDOW_S = 5.0
MAX_LONGTASK_TOTAL_MS = 1000.0  # blocked main-thread time in the idle window
MAX_LONGTASK_ONE_MS = 500.0
MAX_MSGS_PER_S = 50.0  # /ws/live frames, and postMessage events between the app and the 3D iframe
# A console "Failed to load resource" for these is the app's own probe of a feature that a hosted object does not have.
EXPECTED_FAILED_RESOURCES = (re.compile(r"/api/hybrid-zoom/[^/]+/meta$"), re.compile(r"/api/hosted/raycast$"))

INIT_JS = """
try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch (e) {}
(() => {
  const S = window.__smoke = {long: [], msgs: 0, raf: 0};
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = f => raf.call(window, t => { S.raf++; f(t); });
  window.addEventListener('message', () => { S.msgs++; }, true);
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) S.long.push([e.startTime, e.duration]); })
    .observe({type: 'longtask', buffered: true}); } catch (e) {}
})();
"""
HUD_JS = """() => { const h = document.querySelector('.cgs-lod-hud');
  return h ? {hidden: h.hidden, stage: h.dataset.stage || '', settled: h.dataset.settled === 'true', label: (h.textContent || '').trim()} : null; }"""
SMOKE_JS = "() => ({now: performance.now(), msgs: window.__smoke ? window.__smoke.msgs : 0, long: window.__smoke ? window.__smoke.long : []})"
VIEWER_JS = """() => {
  const q = s => document.querySelector(s);
  const on = q('input[name="v3-species"]:checked');
  const dis = k => { const e = q(`[data-testid="v3-species-${k}"]`); return e ? e.disabled : null; };
  return {field: on ? on.value : null, hi: dis('HI'), ovi: dis('OVI'), rho: dis('rho'), oviii: dis('OVIII')};
}"""
LEGEND_JS = """() => {
  const seen = e => Boolean(e?.checkVisibility({visibilityProperty: true, opacityProperty: true}));
  const w = document.querySelector('.v3d-leg .mdl');
  return {words: seen(w) ? w.textContent : '', drawer: seen(document.querySelector('#v3-ion-note'))};
}"""
# Runs in the 3D iframe, with its own loader: the star cubes keep colour under alpha 0 only on a lossless decode.
DECODE_JS = """async ({manifest, base}) => {
  const {makeLoader} = await import('/portals/cgm/js/vizload.js');
  const r = await makeLoader({manifest, base, cache: false}).load('stars', null, 'S0');
  const d = r.data; let kept = 0, empty = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 0) { empty++; if (d[i] | d[i + 1] | d[i + 2]) kept++; }
  return {format: r.format, webpError: r.webpError || null, bytes: d.length, alpha0: empty, alpha0_with_colour: kept};
}"""
# The occlusion luma lift (#1436) shipped on in 0.9.0 and changed the look of every star field; it is off by default.
LUMA_JS = """async () => {
  const T = await import('three');
  const {makeMaterial} = await import('/portals/shared/js/raymarch.js');
  const u = makeMaterial(T).uniforms.uLumaLift;
  return u ? u.value : null;
}"""


# ---- pure helpers (unit-tested in scripts/tests/test_e2e_hosted_galaxy_smoke.py) --------------------------------------
def longtask_stats(entries: Sequence[Sequence[float]], t0: float, t1: float) -> Tuple[float, float]:
    """(total ms, longest ms) of the long tasks that started inside [t0, t1]."""
    d = [dur for start, dur in entries if t0 <= start <= t1]
    return sum(d), max(d, default=0.0)


def rate(count: int, seconds: float) -> float:
    return count / seconds if seconds > 0 else float("inf")


def is_expected_console_error(text: str, url: str) -> bool:
    """Only the resource-404 console lines of EXPECTED_FAILED_RESOURCES; every other console error fails the run."""
    return text.startswith("Failed to load resource") and any(rx.search(url.split("?")[0]) for rx in EXPECTED_FAILED_RESOURCES)


def hud_verdict(history: Sequence[dict]) -> Optional[str]:
    """None when the HUD reached Loaded (settled full level); else why not."""
    if any(h and h["stage"] == "full_256" and h["settled"] for h in history):
        return None
    last = next((h for h in reversed(history) if h), None)
    return f"HUD never reached Loaded, last state {last}" if last else "the LOD HUD never appeared"


class Router:
    """Answers every hosted-pack URL from the synthetic packs. Cubes are found by their last three path segments."""

    def __init__(self) -> None:
        self.packs: Dict[Tuple[str, str], fx.Pack] = {}
        self.cubes: Dict[str, bytes] = {}
        self.never: set = set()
        self.templates: Dict[str, dict] = {}
        self.manifests_served: List[str] = []
        self.misses: List[str] = []

    def pack(self, scale: str, raw_id: str) -> fx.Pack:
        key = (scale, raw_id)
        if key not in self.packs:
            if scale not in self.templates:
                self.templates[scale] = fx.load_template(scale)
            tmpl = self.templates[scale]
            p = self.packs[key] = fx.Pack(scale, raw_id, fx.dreams_template(tmpl) if raw_id.startswith("dreams_") else tmpl)
            self.cubes.update({"/".join(k.split("/")[-3:]): v for k, v in p.files.items()})
            self.never |= {k.split("/")[-1] for k in p.never_served}
        return self.packs[key]

    @staticmethod
    def scale_of(url: str) -> str:
        m = re.search(r"/portals/(cgm|icm|igm|ism)/", url)
        if m:
            return m.group(1).upper()
        m = re.search(r"/datasets/[^/]+/([^/]+)/", url)
        name = m.group(1) if m else ""
        return next((s for s in ("ism", "icm", "igm") if s in name), "cgm").upper()

    def resolve(self, url: str) -> Tuple[int, bytes, str]:
        path = url.split("?")[0]
        if path.endswith("/catalog.json"):
            return 200, b'{"entries": []}', "application/json"
        if path.endswith("/manifest_v2.json"):
            m = re.search(r"/([^/]+)/viz/manifest_v2\.json$", path)
            scale = self.scale_of(url)
            self.manifests_served.append(path)
            return 200, self.pack(scale, m.group(1) if m else f"default-{scale}").manifest_json(), "application/json"
        tail = "/".join(path.split("/")[-3:])
        if tail.split("/")[-1] in self.never:
            return 404, b"not hosted", "text/plain"
        if tail in self.cubes:
            return 200, self.cubes[tail], "application/octet-stream"
        self.misses.append(path)
        return 404, b"not hosted", "text/plain"


# ---- the run --------------------------------------------------------------------------------------------------------
class Run:
    def __init__(self, ctx, router: Router, three_dir: Optional[str]) -> None:
        self.router, self.three_dir = router, three_dir
        self.problems: List[str] = []
        self.external: List[str] = []
        self.ws_frames = 0
        self.label = "setup"
        ctx.route(re.compile(r"https://.*"), self._external)
        ctx.route(re.compile(r".*/api/hf-cache\?.*"), self._hf_cache)
        ctx.route(re.compile(r".*/portals/(cgm|icm|igm|ism)/data/viz/manifest_v2\.json.*"), self._local_manifest)
        # the server would fetch these from Hugging Face; a hosted object without a ray bundle answers 404 and the app falls back
        ctx.route(re.compile(r".*/api/(hosted/raycast|hybrid-zoom/[^/]+/meta)$"), lambda r: r.fulfill(status=404, body="{}", content_type="application/json"))

    def fail(self, msg: str) -> None:
        self.problems.append(f"[{self.label}] {msg}")
        print(f"  FAIL {msg}", flush=True)

    def _answer(self, route, url: str) -> None:
        st, body, ct = self.router.resolve(url)
        route.fulfill(status=st, body=body, content_type=ct, headers={"access-control-allow-origin": "*"})

    def _external(self, route) -> None:
        url = route.request.url
        m = re.match(r"https://cdn\.jsdelivr\.net/npm/three@0\.169\.0/(.*)", url)
        if m and self.three_dir:
            return route.fulfill(path=str(Path(self.three_dir) / m.group(1)), content_type="text/javascript",
                                 headers={"access-control-allow-origin": "*"})
        if m:  # no local copy: the same CDN the existing 3D checks use
            return route.continue_()
        if "huggingface.co/datasets/" in url:
            return self._answer(route, url)
        self.external.append(url)
        route.abort()

    def _hf_cache(self, route) -> None:
        self._answer(route, parse_qs(urlparse(route.request.url).query).get("url", [""])[0])

    def _local_manifest(self, route) -> None:
        self._answer(route, route.request.url)

    def watch(self, page) -> None:
        def on_console(m) -> None:
            if m.type == "error" and not is_expected_console_error(m.text, m.location.get("url", "")):
                self.fail(f"console error: {m.text[:200]} ({m.location.get('url', '')[-90:]})")

        page.on("console", on_console)
        page.on("pageerror", lambda e: self.fail(f"page error: {str(e)[:200]}"))
        page.on("requestfailed", lambda r: None if "ERR_ABORTED" in (r.failure or "") else self.fail(f"request failed: {r.url[-100:]} {r.failure}"))

        def on_ws(w) -> None:
            if "/ws/live" in w.url:
                w.on("framereceived", lambda _f: setattr(self, "ws_frames", self.ws_frames + 1))
                w.on("framesent", lambda _f: setattr(self, "ws_frames", self.ws_frames + 1))

        page.on("websocket", on_ws)

    def settle(self, page, what: str) -> None:
        """Poll the LOD HUD until it reaches Loaded; fail on a timeout (stuck on Loading or Refining)."""
        history: List[dict] = []
        try:  # a Loaded pill left by the previous object must not count for this one
            page.wait_for_function("() => { const h = document.querySelector('.cgs-lod-hud'); return !h || h.hidden || h.dataset.settled !== 'true'; }", timeout=15000)
        except Exception:
            self.fail(f"{what}: the previous object's LOD pill stayed on screen")
        t0 = time.time()
        while time.time() - t0 < SETTLE_TIMEOUT_S:
            h = page.evaluate(HUD_JS)
            if h and (not history or history[-1] != h):
                history.append(h)
            if hud_verdict(history) is None:
                print(f"  {what}: HUD Loaded after {time.time() - t0:.0f} s ({' > '.join(sorted({x['stage'] for x in history if x}))})", flush=True)
                return
            page.wait_for_timeout(300)
        self.fail(f"{what}: {hud_verdict(history)} after {SETTLE_TIMEOUT_S:.0f} s")

    def mounted(self, page, what: str, manifests_before: int = 0) -> None:
        """The viewers of ICM, ISM and IGM have no LOD HUD: wait for a new manifest, a field menu and no 'not available' message."""
        t0, last = time.time(), "no 3D iframe"
        while time.time() - t0 < SETTLE_TIMEOUT_S:
            frame = self.viewer_frame(page)
            if frame is not None and len(self.router.manifests_served) > manifests_before:
                try:
                    st = frame.evaluate("() => ({on: !!document.querySelector('input[name=\"v3-species\"]:checked'), msg: (document.querySelector('.v3d-msg')?.textContent || '').trim()})")
                except Exception:  # the iframe is navigating
                    st = {"on": False, "msg": ""}
                last = str(st)
                if st["on"] and "not available" not in st["msg"]:
                    page.wait_for_timeout(2000)  # the first cubes
                    print(f"  {what}: 3D view mounted after {time.time() - t0:.0f} s", flush=True)
                    return
            page.wait_for_timeout(300)
        self.fail(f"{what}: the 3D view did not mount in {SETTLE_TIMEOUT_S:.0f} s ({last})")

    def _draws(self, page) -> Tuple[int, int]:
        """(animation frames of the 3D iframe, long tasks of the app) so far."""
        frame = self.viewer_frame(page)
        try:
            raf = frame.evaluate("() => window.__smoke ? window.__smoke.raf : 0") if frame else 0
        except Exception:  # the iframe is navigating
            raf = -1
        return raf, len(page.evaluate(SMOKE_JS)["long"])

    def idle(self, page, what: str) -> None:
        """5 s with nothing touched: bounded long tasks, /ws/live frames and postMessage events."""
        page.wait_for_timeout(3500)  # the HUD fades 2.8 s after Loaded
        # The viewers draw a burst of refinement frames after they mount; with software GL on a slow runner each frame is a
        # multi-second task and the burst lasts tens of seconds. Wait until the 3D view draws nothing for 4 s (at most
        # QUIET_MAX_S) so the budget below measures idle, not the tail of the load. A view that never goes quiet is
        # measured anyway and fails the budget.
        t0 = time.time()
        while time.time() - t0 < QUIET_MAX_S:
            n0 = self._draws(page)
            page.wait_for_timeout(4000)
            if self._draws(page) == n0:
                break
        a, ws0 = page.evaluate(SMOKE_JS), self.ws_frames
        page.wait_for_timeout(int(IDLE_WINDOW_S * 1000))
        b, ws1 = page.evaluate(SMOKE_JS), self.ws_frames
        secs = (b["now"] - a["now"]) / 1000.0
        total, one = longtask_stats(b["long"], a["now"], b["now"])
        frames, msgs = rate(ws1 - ws0, secs), rate(b["msgs"] - a["msgs"], secs)
        print(f"  {what}: idle {secs:.1f} s: long tasks {total:.0f} ms (max {one:.0f}), /ws/live {frames:.1f}/s, postMessage {msgs:.1f}/s, {len(b['long'])} long tasks since load", flush=True)
        if total > MAX_LONGTASK_TOTAL_MS or one > MAX_LONGTASK_ONE_MS:
            self.fail(f"{what}: main thread busy at idle, long tasks {total:.0f} ms total, {one:.0f} ms longest in {secs:.1f} s")
        if frames >= MAX_MSGS_PER_S:
            self.fail(f"{what}: /ws/live at {frames:.0f} messages/s at idle (budget {MAX_MSGS_PER_S:.0f})")
        if msgs >= MAX_MSGS_PER_S:
            self.fail(f"{what}: {msgs:.0f} postMessage events/s at idle (budget {MAX_MSGS_PER_S:.0f}), an echo loop between the app and the 3D view")

    @staticmethod
    def viewer_frame(page):
        return next((f for f in page.frames if "/portals/unified3d/" in f.url), None)

    def check_viewer(self, page, what: str, scale: str, raw_id: str) -> None:
        frame = self.viewer_frame(page)
        if frame is None:
            return self.fail(f"{what}: the 3D iframe is not on the page")
        v = frame.evaluate(VIEWER_JS)
        if v["field"] != "nH":
            self.fail(f"{what}: default field is {v['field']!r}, expected 'nH'")
        # ISM objects are real gas-only bundles (nH, T, velocity): their packs list no HI or OVI cube to select.
        have = self.router.pack(scale, raw_id).manifest["gas"]["fields"]
        if any(k in have and v[k.lower()] is not False for k in ("HI", "OVI")):
            self.fail(f"{what}: the hosted gas fields HI/OVI are not selectable ({v})")
        if any(v[k] is not None for k in ("rho", "oviii")):
            self.fail(f"{what}: unknown gas fields leaked into the field menu ({v})")
        if not any(raw_id in p for p in self.router.manifests_served):
            self.fail(f"{what}: the {raw_id} manifest was never requested (the app showed another object)")

    def check_ion_model_words(self, page) -> None:
        """The fixture names no ion model: the colour bar legend says so on an ion, with the controls drawer closed."""
        frame = self.viewer_frame(page)
        for key, name, want in (("OVI", "O VI", True), ("nH", "H", False)):
            frame.evaluate("k => document.querySelector(`input[name=\"v3-species\"][value=\"${k}\"]`).click()", key)
            frame.wait_for_function("n => document.querySelector('.v3d-leg .ttl').textContent.includes(n)", arg=f"({name})" if want else name, timeout=60000)
            got = frame.evaluate(LEGEND_JS)
            print(f"  legend on {key}: {got}", flush=True)
            if got["drawer"] or got["words"] != ("Older ion model" if want else ""):
                self.fail(f"the 3D legend on {key} shows {got}")
        for mode, want in (("swipe", "O VI: older ion model"), ("off", "")):  # nH on screen, O VI beside it
            frame.evaluate("""m => { document.getElementById('v3d-cmp-field-b').value = 'OVI';
              document.querySelector(`[data-v3d-cmp-mode="${m}"]`).click(); }""", mode)
            try:
                frame.wait_for_function(f"want => ({LEGEND_JS})().words === want", arg=want, timeout=60000)
            except Exception:
                self.fail(f"the 3D legend in Compare {mode} shows {frame.evaluate(LEGEND_JS)}, expected {want!r}")

    def check_star_decode(self, page, scale: str, raw_id: str) -> None:
        frame = self.viewer_frame(page)
        pack = self.router.pack(scale, raw_id)
        base = f"https://huggingface.co/datasets/fixture/pack/resolve/main/{raw_id}/viz/"
        want = int(((fx.star_cube()[..., 3] == 0) & (fx.star_cube()[..., :3].max(axis=-1) > 0)).sum())
        r = frame.evaluate(DECODE_JS, {"manifest": pack.manifest, "base": base})
        print(f"  star decode: {r}", flush=True)
        if r["format"] != "webp" or r["webpError"]:
            self.fail(f"star cube did not decode byte-exact from WebP ({r['format']}, {r['webpError']})")
        if r["alpha0_with_colour"] != want:
            self.fail(f"star cube lost RGB under alpha 0: {r['alpha0_with_colour']} of {want} voxels kept colour")

    def check_luma_lift_default(self, page) -> None:
        got = self.viewer_frame(page).evaluate(LUMA_JS)
        print(f"  luma lift default: {got}", flush=True)
        if got != 0:
            self.fail(f"the star/dust luma lift default is {got!r}, expected 0 (off)")

    def click_scales(self, page) -> None:
        for scale in ("ISM", "CGM", "ICM", "IGM"):
            before = len(self.router.manifests_served)
            page.mouse.move(700, 450)  # the previous pill's tooltip sits on its right-hand neighbour
            page.wait_for_timeout(500)
            page.locator(f'.rail-scale-pill[data-scale="{scale}"]').click(timeout=120000)
            page.wait_for_function("(s) => document.querySelector(`.rail-scale-pill[data-scale=\"${s}\"]`)?.classList.contains('active')", arg=scale, timeout=30000)
            print(f"  scale {scale} active", flush=True)
            self.settle(page, f"scale {scale}") if scale == "CGM" else self.mounted(page, f"scale {scale}", before)

    def open_studio_and_lab(self, page) -> None:
        page.locator("[data-rs-toggle]").first.click()
        page.wait_for_timeout(1500)
        page.locator("header.top-header button.menu-trigger[data-cmd='open-labs-hub']").click()
        hub = page.locator("[data-labs-hub-modal='true'].open")
        hub.wait_for(state="visible", timeout=30000)
        hub.locator("button.labs-hub-card[data-lab-id='scale-ladder']").click()
        page.locator(".sl-backdrop.open").wait_for(state="visible", timeout=30000)
        print("  Render Studio toggled, Scale Ladder lab open", flush=True)
        page.keyboard.press("Escape")


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8790")
    ap.add_argument("--only", default=None, help="scale to run (CGM, ICM, ISM, IGM); the click-through runs with CGM")
    ap.add_argument("--timeout-ms", type=int, default=60000)
    args = ap.parse_args(argv)
    validate_base_url(args.url)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2

    router, t_start = Router(), time.time()
    three = os.environ.get("CGS_E2E_THREE_DIR")
    if not three:
        print("note: CGS_E2E_THREE_DIR unset, three.js comes from the CDN", flush=True)
    launch = {"headless": True, "args": shlex.split(os.environ.get("CGS_E2E_CHROME_ARGS", ""))}
    if os.environ.get("CGS_E2E_CHROME"):
        launch["executable_path"] = os.environ["CGS_E2E_CHROME"]
    problems: List[str] = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**launch)
        try:
            for scale, obj_id, raw_id in OBJECTS:
                if args.only and args.only.upper() != scale:
                    continue
                ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                ctx.add_init_script(INIT_JS)
                run = Run(ctx, router, three)
                run.label = f"{scale} {obj_id}"
                print(run.label, flush=True)
                page = ctx.new_page()
                page.set_default_timeout(args.timeout_ms)
                run.watch(page)
                try:
                    before = len(router.manifests_served)
                    page.goto(f"{args.url}/#scale={scale}&obj={obj_id}", wait_until="domcontentloaded")
                    if scale == "CGM":
                        run.settle(page, "load")
                    else:
                        run.mounted(page, "load", before)
                    run.check_viewer(page, "3D view", scale, raw_id)
                    full_cgm = scale == "CGM" and not router.pack(scale, raw_id).gas_only  # DREAMS has no star cubes
                    if full_cgm:
                        run.check_star_decode(page, scale, raw_id)
                        run.check_ion_model_words(page)
                        run.check_luma_lift_default(page)
                    run.idle(page, "load")
                    if full_cgm:
                        run.label = "scale buttons"
                        run.click_scales(page)
                        run.label = "studio and lab"
                        run.open_studio_and_lab(page)
                        run.idle(page, "after studio and lab")
                except Exception as exc:  # a Playwright timeout is a failed check, not a crash
                    run.fail(f"{type(exc).__name__}: {str(exc).splitlines()[0][:200]}")
                problems += run.problems
                if run.external:
                    problems += [f"[{run.label}] external request outside the fixtures: {u[:120]}" for u in sorted(set(run.external))]
                ctx.close()
        finally:
            browser.close()
    if router.misses:
        problems.append(f"fixture packs were asked for files they do not have: {sorted(set(router.misses))[:5]}")
    print(f"done in {time.time() - t_start:.0f} s")
    for p in problems:
        print(f"  - {p}")
    print("hosted-galaxy smoke:", "FAIL" if problems else "PASS")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
