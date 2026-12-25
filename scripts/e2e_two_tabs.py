#!/usr/bin/env python3
"""Real-browser test that two tabs stay independent.

An object, layout or setting chosen in one tab must not change another; a pop-out must follow the window it came
from, a script on `/ws/live` must drive the tab used last (which says so), and a tab must not keep the name of a
local file after another tab had the server open a different one. Also checks the one-time move to the new ion model.

Usage: python3 scripts/e2e_two_tabs.py --url http://127.0.0.1:8790
Exit codes: 0 pass, 1 failure, 2 Playwright missing.
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from typing import Sequence

from _cgs_http_common import validate_base_url

OBJECTS = '[data-slot="object-select"]'
STATE_JS = """() => {
  const h = new URLSearchParams(location.hash.slice(1));
  return { obj: h.get('obj'), layout: h.get('layout'), ion: document.documentElement.dataset.ionizationTable,
           theme: document.documentElement.dataset.theme };
}"""
# A notebook or script: a plain client that signs nothing.
DRIVE_JS = """(params) => new Promise((done, fail) => {
  const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws/live');
  ws.onerror = () => fail(new Error('no /ws/live'));
  ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sync_ui_state', params }));
  ws.onmessage = (ev) => { if (JSON.parse(ev.data).id === 1) { ws.close(); done(true); } };
})"""
TOASTS_JS = """() => {
  window.__toasts = [];
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
    if (!n.classList?.contains('cgs-toast')) return;
    window.__toasts.push(n.textContent);
    // Measured on arrival: a slow software-rendered start can outlast the notice.
    const t = n.querySelector('.cgs-toast-text');
    if (n.classList.contains('is-notice')) window.__noticeCut = [t.scrollWidth - t.clientWidth, t.scrollHeight - t.clientHeight];
  }))).observe(document, { childList: true, subtree: true });
}"""


def write_files(folder: Path) -> list[Path]:
    """Two small gas clouds. NPZ, because the server reads it without any Python package."""
    import numpy as np

    rng = np.random.default_rng(1)
    paths = []
    for name in ("first_cloud", "second_cloud"):
        pos = rng.normal(0.0, 20.0, (500, 3))
        ones = np.ones(500)
        path = folder / f"{name}.npz"
        np.savez(path, Coordinates=pos, Velocities=pos * 0.1, nh_cm3=ones * 1e-3, temp_k=ones * 1e5,
                 metallicity_zsun=ones * 0.3, hsml_kpc=ones * 5.0, mass_msun=ones * 1e5)
        paths.append(path)
    return paths


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default="http://127.0.0.1:8790")
    ap.add_argument("--timeout-ms", type=int, default=60000)
    ap.add_argument("--shots", type=Path, help="save screenshots here")
    args = ap.parse_args(argv)
    url = validate_base_url(args.url).rstrip("/")
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ERROR: playwright is required", file=sys.stderr)
        return 2

    problems: list[str] = []

    def check(ok: bool, what: str, got: object = "") -> None:
        print(f"{'ok  ' if ok else 'FAIL'} {what}{'' if ok else f': {got}'}", flush=True)
        if not ok:
            problems.append(what)

    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        files = write_files(Path(tmp))
        browser = pw.chromium.launch(headless=True)

        def context():
            # wait_for_function evaluates strings, which the page's own policy forbids.
            ctx = browser.new_context(viewport={"width": 1366, "height": 768}, reduced_motion="reduce", bypass_csp=True)
            ctx.set_default_timeout(args.timeout_ms)
            # The 3D view is not under test, and software rendering would take most of the time.
            ctx.route("**/portals/unified3d/**", lambda r: r.abort())
            ctx.add_init_script(f"({TOASTS_JS})()")
            return ctx

        def settle(page) -> None:
            page.wait_for_function(f"document.querySelectorAll({(OBJECTS + ' option')!r}).length > 8")
            page.wait_for_timeout(1500)

        def nth_object(page, n: int) -> str:
            return page.locator(f"{OBJECTS} option").nth(n).get_attribute("value")

        def open_tab(ctx, path: str = "/"):
            page = ctx.new_page()
            page.goto(url + path, wait_until="domcontentloaded")
            settle(page)
            return page

        def pick(page, n: int) -> str:
            obj = nth_object(page, n)
            page.locator(OBJECTS).select_option(obj)
            page.wait_for_function("(id) => new URLSearchParams(location.hash.slice(1)).get('obj') === id", arg=obj)
            return obj

        def state(page) -> dict:
            return page.evaluate(STATE_JS)

        def comes_to(page, obj: str) -> bool:
            for _ in range(20):
                if state(page)["obj"] == obj:
                    return True
                page.wait_for_timeout(500)
            return False

        def toasts(page) -> str:
            return " / ".join(page.evaluate("window.__toasts"))

        def shot(page, name: str) -> None:
            if args.shots:
                args.shots.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(args.shots / f"{name}.png"))

        def choose(page, setting: str, value: str) -> None:
            button = f'[data-setting-seg="{setting}"][data-value="{value}"]'
            if not page.locator(button).count():
                page.keyboard.press("Control+Comma")
            page.locator(button).wait_for(state="attached")
            page.evaluate("(q) => document.querySelector(q).click()", button)
            page.wait_for_timeout(800)

        def open_file(page, path: Path) -> None:
            page.evaluate("document.querySelector('[data-cmd=\"open-hdf5\"]').click()")
            box = page.locator('[data-slot="path-input"]')
            box.wait_for(state="visible")
            box.fill(str(path))
            page.locator('[data-action="submit-path"]').click()
            page.wait_for_function("location.hash.includes('obj=native-')")

        try:
            ctx = context()
            a, b = open_tab(ctx), open_tab(ctx)
            obj_a, obj_b = pick(a, 2), pick(b, 4)
            a.wait_for_timeout(1500)
            check(state(a)["obj"] == obj_a and state(b)["obj"] == obj_b, "two tabs show two galaxies", (state(a), state(b)))
            shot(a, "tab-a")
            shot(b, "tab-b")

            before = state(a)["layout"]
            b.keyboard.press("Alt+1")
            b.wait_for_timeout(1000)
            check(state(b)["layout"] != before, "the layout key works in its own tab", state(b))
            check(state(a)["layout"] == before, "a layout stays in its tab", state(a))

            choose(b, "ionizationTable", "fg11")
            choose(b, "themePreference", "light")
            check(state(b)["ion"] == "fg11" and state(a)["ion"] == "fg20", "the ion model stays in its tab", (state(a), state(b)))
            check(state(a)["theme"] == state(b)["theme"] == "light", "the theme is shared", (state(a), state(b)))
            b.keyboard.press("Escape")

            with ctx.expect_page() as popped:
                a.locator('[data-action="popout-workspace"]').click()
            pop = popped.value
            pop.wait_for_load_state("domcontentloaded")
            pop.wait_for_function("(id) => new URLSearchParams(location.hash.slice(1)).get('obj') === id", arg=obj_a)
            pop.wait_for_timeout(1500)
            check(state(pop)["ion"] == "fg20", "a pop-out has the ion model of its window", state(pop))
            check("group=" not in pop.url, "the pop-out address can be copied without its parent", pop.url)
            for reload in (False, True):
                if reload:
                    a.reload(wait_until="domcontentloaded")
                    settle(a)
                    check(state(a)["ion"] == "fg20", "a reload keeps the ion model of the tab", state(a))
                obj_a = pick(a, 6 if reload else 5)
                when = " after a reload of its window" if reload else ""
                check(comes_to(pop, obj_a), f"a pop-out follows its window{when}", state(pop))
                check(state(b)["obj"] == obj_b, f"and no other tab does{when}", state(b))
            pop.close()

            script = context().new_page()
            script.goto(url + "/api/health")
            obj_b = pick(b, 7)
            b.wait_for_timeout(800)
            driven = nth_object(a, 1)
            script.evaluate(DRIVE_JS, {"object_id": driven})
            check(comes_to(b, driven), "a script drives the tab used last", state(b))
            check("controlling this page" in toasts(b), "that tab says so", toasts(b))
            check(state(a)["obj"] == obj_a and "controlling" not in toasts(a), "the other tab is left alone", state(a))
            shot(b, "driven")
            b.close()
            a.wait_for_timeout(3000)
            script.evaluate(DRIVE_JS, {"object_id": driven})
            check(comes_to(a, driven), "once it is closed, the script drives the one left", state(a))

            for same_browser in (True, False):
                where = "tab" if same_browser else "browser"
                c = open_tab(ctx if same_browser else context())
                open_file(a, files[0])
                first = state(a)["obj"]
                a.wait_for_timeout(1000)
                name = a.locator(f"{OBJECTS} option:checked").inner_text().split(" (")[0]
                check(name[:8] in a.locator("header.top-header").inner_text(), f"the file's name is shown ({where})", name)
                open_file(c, files[1])
                a.wait_for_function("(id) => !location.hash.includes(id)", arg=first)
                check(not str(state(a)["obj"]).startswith("native-"), f"a file opened in another {where} takes the old name down", state(a))
                check("was closed here" in toasts(a), f"with the reason ({where})", toasts(a))
                a.wait_for_timeout(1000)
                header = a.locator("header.top-header").inner_text()
                check(a.evaluate("window.__noticeCut?.every((px) => px <= 1)") is True, f"readable in full ({where})")
                check(name not in header, f"and out of the header ({where})", header)
                shot(a, f"file-replaced-{where}")
                c.close()

            # What 0.9.4 left behind, chosen or not.
            old = json.dumps({"schemaVersion": 2, "schema": "cgs.settings.v2", "ionizationTable": "fg11"})
            user = context()
            seed = user.new_page()
            seed.goto(url + "/api/health")
            seed.evaluate("(v) => localStorage.setItem('cgs_studio_settings_v1', v)", old)
            m = user.new_page()
            m.goto(url, wait_until="domcontentloaded")
            m.locator(".cgs-toast.is-notice.visible").wait_for(state="visible")
            m.wait_for_timeout(400)
            shot(m, "ion-notice")
            settle(m)
            check(state(m)["ion"] == "fg20", "a saved old ion model is moved", state(m))
            check("newer ionization model" in toasts(m), "with a notice", toasts(m))
            cut = m.evaluate("window.__noticeCut")
            check(cut is not None and max(cut) <= 1, "the notice is readable in full", cut)
            choose(m, "ionizationTable", "fg11")
            m.reload(wait_until="domcontentloaded")
            settle(m)
            check(state(m)["ion"] == "fg11", "after going back it stays", state(m))
            check("newer ionization model" not in toasts(m), "and nothing is said again", toasts(m))
            m.keyboard.press("Control+s")
            save = m.locator('[data-tooltip^="Download reproducible .cgs-session"]')
            save.wait_for(state="attached")
            with m.expect_download() as saved:
                save.evaluate("(el) => el.click()")
            named = json.loads(Path(saved.value.path()).read_text())["analysis"]["cloudyModel"]
            check(named == "c17-fg11", "a saved session names the model in use", named)
        finally:
            browser.close()
    print("FAIL" if problems else "PASS")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
