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
from pathlib import Path
from typing import Sequence

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from _cgs_http_common import validate_base_url  # noqa: E402

FILES = [
    ROOT / "toolkits/gizmo-fire/examples/demo_fire2_snap.hdf5",
    ROOT / "toolkits/arepo-sublink/examples/demo_tng_subhalo.hdf5",
]
STATE_JS = """() => {
  const h = new URLSearchParams(location.hash.slice(1));
  return { obj: h.get('obj'), layout: h.get('layout'), ion: document.documentElement.dataset.ionizationTable,
           theme: document.documentElement.dataset.theme };
}"""
# A notebook or script: a plain client that signs nothing.
DRIVE_JS = """(params) => new Promise((done, fail) => {
  const ws = new WebSocket(`ws://${location.host}/ws/live`);
  ws.onerror = () => fail(new Error('no /ws/live'));
  ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sync_ui_state', params }));
  ws.onmessage = (ev) => { if (JSON.parse(ev.data).id === 1) { ws.close(); done(true); } };
})"""
TOASTS_JS = """() => {
  window.__toasts = [];
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
    if (n.classList?.contains('cgs-toast')) window.__toasts.push(n.textContent);
  }))).observe(document, { childList: true, subtree: true });
}"""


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

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)

        def context():
            ctx = browser.new_context(viewport={"width": 1366, "height": 768}, reduced_motion="reduce")
            ctx.set_default_timeout(args.timeout_ms)
            ctx.add_init_script(f"({TOASTS_JS})(); try {{ sessionStorage.setItem('tng50.gpuLite', '1'); }} catch {{}}")
            return ctx

        def open_tab(ctx, path: str = "/"):
            page = ctx.new_page()
            page.goto(url + path, wait_until="domcontentloaded")
            page.locator(".object-item").first.wait_for(state="visible")
            page.wait_for_timeout(1500)
            return page

        def pick(page, n: int) -> str:
            row = page.locator(".object-item").nth(n)
            obj = row.get_attribute("data-object-id")
            row.click()
            page.wait_for_function("(id) => new URLSearchParams(location.hash.slice(1)).get('obj') === id", arg=obj)
            return obj

        def state(page) -> dict:
            return page.evaluate(STATE_JS)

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
            check("group=" not in pop.url, "the pop-out address can be copied without its parent", pop.url)
            for reload in (False, True):
                if reload:
                    a.reload(wait_until="domcontentloaded")
                    a.locator(".object-item").first.wait_for(state="visible")
                    a.wait_for_timeout(1500)
                obj_a = pick(a, 6 if reload else 5)
                pop.wait_for_timeout(1500)
                when = " after a reload of its window" if reload else ""
                check(state(pop)["obj"] == obj_a, f"a pop-out follows its window{when}", state(pop))
                check(state(b)["obj"] == obj_b, f"and no other tab does{when}", state(b))
            pop.close()

            script = context().new_page()
            script.goto(url + "/api/health")
            obj_b = pick(b, 7)
            b.wait_for_timeout(800)
            driven = a.locator(".object-item").nth(1).get_attribute("data-object-id")
            script.evaluate(DRIVE_JS, {"object_id": driven})
            b.wait_for_timeout(1500)
            check(state(b)["obj"] == driven, "a script drives the tab used last", state(b))
            check("controlling this page" in toasts(b), "that tab says so", toasts(b))
            check(state(a)["obj"] == obj_a and "controlling" not in toasts(a), "the other tab is left alone", state(a))
            shot(b, "driven")
            b.close()
            a.wait_for_timeout(1500)
            script.evaluate(DRIVE_JS, {"object_id": driven})
            a.wait_for_timeout(1500)
            check(state(a)["obj"] == driven, "once it is closed, the script drives the one left", state(a))

            for same_browser in (True, False):
                where = "tab" if same_browser else "browser"
                c = open_tab(ctx if same_browser else context())
                open_file(a, FILES[0])
                first = state(a)["obj"]
                open_file(c, FILES[1])
                a.wait_for_function("(id) => !location.hash.includes(id)", arg=first)
                check(not str(state(a)["obj"]).startswith("native-"), f"a file opened in another {where} takes the old name down", state(a))
                check("was closed here" in toasts(a), f"with the reason ({where})", toasts(a))
                name = a.locator(".object-item.active .object-name").first.inner_text() if a.locator(".object-item.active").count() else ""
                check(FILES[0].stem not in name, f"no row names it as open ({where})", name)
                shot(a, f"file-replaced-{where}")
                c.close()

            # What 0.9.4 left behind, chosen or not.
            old = json.dumps({"schemaVersion": 2, "schema": "cgs.settings.v2", "ionizationTable": "fg11"})
            user = context()
            seed = user.new_page()
            seed.goto(url + "/api/health")
            seed.evaluate("(v) => localStorage.setItem('cgs_studio_settings_v1', v)", old)
            m = open_tab(user)
            check(state(m)["ion"] == "fg20", "a saved old ion model is moved", state(m))
            check("newer ionization model" in toasts(m), "with a notice", toasts(m))
            box = m.evaluate(
                "() => { const t = document.querySelector('.cgs-toast.is-notice .cgs-toast-text');"
                " return t && [t.scrollWidth - t.clientWidth, t.scrollHeight - t.clientHeight]; }"
            )
            check(box is not None and max(box) <= 1, "the notice is readable in full", box)
            shot(m, "ion-notice")
            choose(m, "ionizationTable", "fg11")
            m.reload(wait_until="domcontentloaded")
            m.locator(".object-item").first.wait_for(state="visible")
            m.wait_for_timeout(1500)
            check(state(m)["ion"] == "fg11", "after going back it stays", state(m))
            check("newer ionization model" not in toasts(m), "and nothing is said again", toasts(m))
        finally:
            browser.close()
    print("FAIL" if problems else "PASS")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
