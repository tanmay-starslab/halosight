#!/usr/bin/env python3
"""Hover every tooltip anchor on every HaloSight surface and assert exactly one tooltip shows.

Surfaces: the four workspace tabs (3D View, 2D Maps, Spectra, Studio) with the embedded 3D frame,
the top menus, Settings, the Labs Hub and every lab it lists, and every standalone portal page
(cgm, icm, igm, ism, unified3d, local3d, learn) plus /docs when the server serves it.

For each visible element carrying data-tooltip, data-tip, data-tip-title, data-cgs-title or title,
the sweep moves the mouse onto it and counts, across all frames:
  - styled tooltip surfaces that appeared ([role=tooltip], [data-cgs-tooltip], .tip, *tooltip*),
  - a native browser tooltip (a title attribute or SVG <title> still on the hovered chain),
  - CSS pseudo-element tooltips (::before/::after with text on the hovered chain).
Anything but exactly one fails the run (zero is reported as missing; --allow-missing skips that).

  python scripts/tooltip_sweep.py --url http://127.0.0.1:8800
  python scripts/tooltip_sweep.py --server-bin target/release/cgs-server --port 8800

Needs: pip install playwright && playwright install chromium-headless-shell
The 3d-panel states also need numpy and Pillow, and take three.js from CGS_E2E_THREE_DIR (npm three@0.169.0) or its CDN.
Off-host requests are aborted unless --live-3d is given (then only Hugging Face volumes are).
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Optional

try:
    from _cgs_http_common import (
        attach_origin_scoped_auth,
        is_same_origin,
        validate_auth_token,
        validate_base_url,
    )
except ImportError:
    try:
        from scripts._cgs_http_common import (
            attach_origin_scoped_auth,
            is_same_origin,
            validate_auth_token,
            validate_base_url,
        )
    except ImportError:
        _script_dir = str(Path(__file__).resolve().parent)
        if _script_dir not in sys.path:
            sys.path.insert(0, _script_dir)
        from _cgs_http_common import (
            attach_origin_scoped_auth,
            is_same_origin,
            validate_auth_token,
            validate_base_url,
        )

ROOT = Path(__file__).resolve().parents[1]

PORTAL_PAGES = [
    "/portals/cgm/index.html",
    "/portals/icm/index.html",
    "/portals/igm/index.html",
    "/portals/ism/index.html",
    "/portals/unified3d/index.html",
    "/portals/local3d/index.html",
    "/portals/learn/how-a-spectrum-is-made/index.html",
    "/docs/",
]
DRAWER_TABS = ("field", "render", "overlays", "camera", "rays")
WORKSPACES = ["cgm", "fits", "spectra", "studio"]
SETTINGS_SECTIONS = ["general", "appearance", "rendering", "spectra", "data_hpc", "terminal", "scientific_backends", "ai_providers", "shortcuts"]
# (scale, catalog object) whose hosted pack scripts/e2e_hosted_fixtures.py can build offline.
PANEL_OBJECTS = (("CGM", "cgm-342447"), ("ICM", "icm-tngc_h252455"), ("IGM", "igm-tng100_cosmic_web"), ("ISM", "ism-supernova_explosion_64_t58"))
# Off-host requests are aborted by default: the 3D frame then shows its controls without a live
# WebGL scene, which keeps each hover fast. --live-3d only blocks the multi-GB Hugging Face volumes.
OFFHOST = r"^(?!https?://(127\.0\.0\.1|localhost)[:/])https?://"
HEAVY = r"^https?://([^/]*\.)?(huggingface\.co|hf\.co)/"

# Injected into every frame. Elements are kept in window.__tsEls so the sweep never mutates the DOM.
FRAME_JS = r"""
(() => {
  if (window.__ts) return;
  const ANCHORS = '[data-tooltip],[data-tip],[data-tip-title],[data-cgs-title],[title]';
  // .pop: the portal info popovers open on hover and are those buttons' explanation;
  // .menu-dropdown.open: hovering another menu trigger while a menu is open switches menus.
  // Both count as the one surface, so a tooltip shown on top of them is a duplicate.
  const SURFACES = '[role="tooltip"],[data-cgs-tooltip],.tip,[class*="tooltip" i],[id*="tooltip" i],.pop,.menu-dropdown.open';
  const SKIP = new Set(['IFRAME', 'SCRIPT', 'STYLE', 'LINK', 'HTML', 'HEAD', 'BODY']);
  const shown = (e, onScreen = true) => {
    if (!e.isConnected || e.closest('[hidden]')) return false;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (onScreen && (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight)) return false;
    for (let c = e; c && c.nodeType === 1; c = c.parentElement) {
      const s = getComputedStyle(c);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) < 0.05) return false;
    }
    return true;
  };
  const text = (e) => (e.getAttribute('data-tip-title') || e.getAttribute('data-tip') ||
    e.getAttribute('data-tooltip') || e.getAttribute('data-cgs-title') || e.getAttribute('title') || '').trim();
  const desc = (e) => {
    const id = e.id ? '#' + e.id : '';
    const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${e.tagName.toLowerCase()}${id}${cls} "${text(e).slice(0, 50)}"`;
  };
  const surfaces = () => {
    const out = [];
    for (const e of document.querySelectorAll(SURFACES)) {
      if (!shown(e) || !(e.textContent || '').trim()) continue;
      if (out.some((o) => o.contains(e))) continue;
      out.push(e);
    }
    return out;
  };
  window.__ts = {
    // a chip's radio or checkbox is transparent and fills its label: it is on screen when the label is
    collect(within) {
      window.__tsEls = [...document.querySelectorAll(ANCHORS)].filter((e) => (!within || e.closest(within)) && !SKIP.has(e.tagName) && shown(e.matches('label > input') ? e.parentElement : e, false) && text(e));
      return window.__tsEls.map(desc);
    },
    // drop the focus a click left behind, so a focus tooltip is not mistaken for a static surface
    blur() { const a = document.activeElement; if (a && a !== document.body && a.tagName !== 'IFRAME') a.blur(); },
    // a menu is open (here or in the host page) and the anchor is not in it: the app shows no tooltip
    menuOpenElsewhere(i) {
      const e = window.__tsEls[i];
      const open = (d) => [...d.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]')].some((o) => o.getClientRects().length > 0);
      if (open(document) && !e.closest('[role="menu"]')) return true;
      try { return window.parent !== window && open(window.parent.document); } catch { return false; }
    },
    hovered(i) { const e = window.__tsEls[i]; return !!e && e.isConnected && e.matches(':hover'); },
    // scroll an off-screen anchor (inside a scrolling lab or panel) into view; false when something else covers it
    reach(i) {
      const e = window.__tsEls[i];
      if (!e || !e.isConnected) return false;
      let r = e.getBoundingClientRect();
      if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
        e.scrollIntoView({ block: 'center', inline: 'center' });
        r = e.getBoundingClientRect();
      }
      const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!t && (e === t || e.contains(t));
    },
    baseline() { window.__tsBase = new Set(surfaces()); },
    neutral() {
      // a point whose hit chain has no tooltip anchor, no iframe and no canvas
      for (let y = innerHeight - 4; y > 4; y -= 23) for (let x = innerWidth - 4; x > 4; x -= 37) {
        const t = document.elementFromPoint(x, y);
        if (t && !t.closest(ANCHORS + ',iframe,canvas,a,button,input,select,[role=button]')) return [x, y];
      }
      return null;
    },
    // tooltips visible now that were not visible at baseline, plus native and pseudo ones on the hover chain
    count() {
      const base = window.__tsBase || new Set();
      const found = surfaces().filter((e) => !base.has(e)).map((e) =>
        (e.matches('.menu-dropdown.open,[role="menu"]') ? 'menu ' : 'surface ') + desc(e) + ' ' + (e.textContent || '').trim().slice(0, 40));
      const hov = [...document.querySelectorAll(':hover')];
      const deepest = hov[hov.length - 1];
      if (deepest) {
        for (let c = deepest; c && c.nodeType === 1; c = c.parentElement) {
          if (!SKIP.has(c.tagName) && c.hasAttribute('title') && c.getAttribute('title').trim()) { found.push('native title on ' + desc(c)); break; }
          if (c instanceof SVGElement && [...c.children].some((k) => k.tagName.toLowerCase() === 'title' && k.textContent.trim())) { found.push('native svg <title> in ' + desc(c)); break; }
        }
        for (let c = deepest; c && c.nodeType === 1; c = c.parentElement) {
          for (const p of ['::before', '::after']) {
            const s = getComputedStyle(c, p);
            const content = (s.content || '').replace(/^["']|["']$/g, '');
            if (content.length > 2 && content !== 'none' && content !== 'normal' && (s.position === 'absolute' || s.position === 'fixed') &&
                s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) >= 0.05)
              found.push(`pseudo ${p} on ${desc(c)}`);
          }
        }
      }
      return found;
    },
  };
})();
"""


def frames(page):
    out = []
    for f in page.frames:
        try:
            f.evaluate(FRAME_JS)
            out.append(f)
        except Exception:  # detached or cross-origin frame
            pass
    return out


def each_frame(page, expr):
    res = []
    for f in frames(page):
        try:
            res.extend(f.evaluate(expr) or [])
        except Exception:
            pass
    return res


def baseline(fs):
    for g in fs:
        try:
            g.evaluate("window.__ts.baseline()")
        except Exception:
            pass


def anchor_box(f, i):
    try:
        handle = f.evaluate_handle("i => window.__tsEls[i]", i).as_element()
        return handle.bounding_box() if handle else None
    except Exception:
        return None


def sweep_state(page, name, max_anchors, wait_ms, within=None):
    """Hover each anchor of the current page state. Returns (checked, duplicates, missing).

    Anchors are visited in reading order straight from one to the next, the way a user moves, so
    a tooltip left behind by the previous anchor (in this frame or another one) counts as a
    duplicate. When the next anchor is covered (for example by the current tooltip), the pointer
    rests on an empty spot first. within is a selector that limits the anchors to one panel.
    """
    fs = frames(page)
    for f in fs:
        try:
            f.evaluate("window.__ts.blur()")
        except Exception:
            pass
    page.wait_for_timeout(300)
    targets = []
    for f in fs:
        try:
            targets += [(f, i, d) for i, d in enumerate(f.evaluate("(w) => window.__ts.collect(w)", within))]
        except Exception:
            pass
    boxes = {(id(f), i): anchor_box(f, i) for f, i, _ in targets}
    targets.sort(key=lambda t: (round((boxes[(id(t[0]), t[1])] or {"y": 1e9})["y"] / 8), (boxes[(id(t[0]), t[1])] or {"x": 0})["x"]))
    neutral = page.main_frame.evaluate("window.__ts.neutral()") or [2, page.viewport_size["height"] - 2]
    page.mouse.move(*neutral)
    page.wait_for_timeout(250)
    baseline(fs)
    dups, missing, checked = [], [], 0
    todo = targets[:max_anchors] if max_anchors else targets
    seen = collections.Counter()  # (frame, description) -> anchors with that description already visited
    k = 0
    while k < len(todo):
        f, i, d = todo[k]
        k += 1
        try:
            if not f.evaluate("i => !!window.__tsEls[i] && window.__tsEls[i].isConnected", i):
                # the panel re-rendered (the Labs Hub does): re-collect and remap the rest of this frame by description
                fresh = collections.defaultdict(list)
                for j, dd in enumerate(f.evaluate("(w) => window.__ts.collect(w)", within)):
                    fresh[dd].append(j)
                used = collections.Counter()
                rest = []
                for g, gi, gd in [todo[k - 1]] + todo[k:]:
                    if g is f:
                        n = seen[(id(f), gd)] + used[gd]
                        used[gd] += 1
                        if n < len(fresh[gd]):
                            rest.append((g, fresh[gd][n], gd))
                    else:
                        rest.append((g, gi, gd))
                todo = todo[:k - 1] + rest
                if k - 1 >= len(todo):
                    break
                f, i, d = todo[k - 1]
            seen[(id(f), d)] += 1
            reachable = f.evaluate("i => window.__ts.reach(i)", i)
            if not reachable:
                page.mouse.move(*neutral)
                page.wait_for_timeout(250)
                baseline(fs)
                reachable = f.evaluate("i => window.__ts.reach(i)", i)
        except Exception:
            continue
        if not reachable:
            continue  # covered by a modal or another panel at this state
        box = anchor_box(f, i)
        if not box:
            continue
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=4)
        try:
            if not f.evaluate("i => window.__ts.hovered(i)", i):
                continue  # covered by another element: not reachable by a user's pointer here
        except Exception:
            continue
        page.wait_for_timeout(wait_ms)
        found = each_frame(page, "window.__ts.count()")
        if not found:  # unifiedTooltip fades in with delay/transition, which a loading WebGL scene can starve: one more dwell
            page.wait_for_timeout(wait_ms)
            found = each_frame(page, "window.__ts.count()")
        checked += 1
        if f.evaluate("i => window.__ts.menuOpenElsewhere(i)", i):
            # over an open menu the menu is the one popup: any tooltip on top of it is a duplicate
            if any(not x.startswith("menu ") for x in found):
                dups.append({"state": name, "anchor": d, "tooltips": found})
        elif len(found) > 1:
            dups.append({"state": name, "anchor": d, "tooltips": found})
        elif not found:
            missing.append({"state": name, "anchor": d})
    page.mouse.move(*neutral)
    return checked, dups, missing


def open_page(ctx, base, path):
    page = ctx.new_page()
    page.goto(base + path, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(2500)
    return page


def js_click(page, selector):
    """Click the first match in any frame, without Playwright's rAF-based actionability wait
    (WebGL frames can starve rAF)."""
    js = "s => { const e = [...document.querySelectorAll(s)].find(x => x.getBoundingClientRect().width > 0) || document.querySelector(s); if (e) e.click(); return !!e; }"
    for f in page.frames:
        try:
            if f.evaluate(js, selector):
                page.wait_for_timeout(1200)
                return True
        except Exception:
            pass
    return False


def parse_shard(raw: str) -> tuple[int, int]:
    parts = raw.strip().split("/")
    if len(parts) != 2:
        raise ValueError(f"Invalid --shard {raw!r}: expected 'k/n'")
    try:
        k, n = int(parts[0]), int(parts[1])
    except ValueError as exc:
        raise ValueError(f"Invalid --shard {raw!r}: expected integer 'k/n'") from exc
    if n < 1 or k < 0 or k >= n:
        raise ValueError(f"Invalid --shard {raw!r}: require n >= 1 and 0 <= k < n")
    return k, n


def _probe_url_status(
    url: str,
    base_url: str,
    auth_token: Optional[str] = None,
    timeout: float = 10.0,
) -> int:
    headers: dict[str, str] = {}
    if auth_token and is_same_origin(url, base_url):
        headers["Authorization"] = f"Bearer {auth_token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status)
    except Exception:
        return 0


def _stop_server(server: subprocess.Popen[bytes] | subprocess.Popen[str]) -> None:
    if server.poll() is not None:
        return
    if os.name == "posix":
        try:
            pgid = os.getpgid(server.pid)
            if pgid != os.getpgrp():
                os.killpg(pgid, signal.SIGTERM)
            else:
                server.terminate()
        except ProcessLookupError:
            return
        except Exception:
            server.terminate()
    else:
        server.terminate()
    try:
        server.wait(timeout=10)
    except subprocess.TimeoutExpired:
        if os.name == "posix":
            try:
                pgid = os.getpgid(server.pid)
                if pgid != os.getpgrp():
                    os.killpg(pgid, signal.SIGKILL)
                else:
                    server.kill()
            except ProcessLookupError:
                return
            except Exception:
                server.kill()
        else:
            server.kill()
        server.wait(timeout=5)


def build_states(ctx, base, auth_token: Optional[str] = None):
    """(name, path, [selectors to click]) for every surface."""
    states = [(f"tab:{w}", "/", [f"#cgs-ws-tab-{w}"]) for w in WORKSPACES]
    states += [(f"menu:{m}", "/", [f'.menu-trigger[data-menu="{m}"]']) for m in ("file", "view", "help")]
    states += [(f"settings:{sec}", "/", ['[data-rail-util="open-settings"]', f"#cgs-settings-tab-{sec}"]) for sec in SETTINGS_SECTIONS]
    states.append(("labs-hub", "/", [".menu-trigger[data-cmd=open-labs-hub]"]))
    states.append(("ask", "/", ['[data-action="toggle-ask"]']))
    states += [(f"3d-controls:{t}", "/", ["#pill-controls", f"#v3d-tab-{t}"]) for t in DRAWER_TABS]
    states += [("render-studio", "/", ["[data-rs-toggle]"]), ("split-view", "/", ['[data-action="toggle-split-view"]']),
               ("explorer-mode", "/", ['[data-ui-mode-btn="explorer"]'])]
    states.append(("popout:workspace", "/", ['[data-action="popout-workspace"]']))
    page = open_page(ctx, base, "/")
    js_click(page, ".menu-trigger[data-cmd=open-labs-hub]")
    labs = page.evaluate("() => [...new Set([...document.querySelectorAll('.labs-hub-window [data-lab-id][data-action-key]')].map(e => e.dataset.labId))]")
    page.close()
    states += [(f"lab:{lab}", "/", [".menu-trigger[data-cmd=open-labs-hub]", f'.labs-hub-window [data-lab-id="{lab}"][data-action-key]']) for lab in labs]
    for path in PORTAL_PAGES:
        code = _probe_url_status(base + path, base, auth_token=auth_token, timeout=10)
        if code == 200:
            states.append((f"page:{path}", path, []))
    # Off-host is aborted above, so three.js never loads and the 3D-controls states hold only the page's own controls.
    # These mount each viewer3d.js copy on the offline packs of the hosted-galaxy smoke, with its cards in the drawer.
    states += [(f"3d-panel:{scale}", f"/#scale={scale}&obj={obj}", []) for scale, obj in PANEL_OBJECTS]
    return states


def sweep_3d_panel(browser, base, name, path, max_anchors, wait_ms, auth_token: Optional[str] = None):
    """All five drawer tabs of one viewer copy, folded sections open. Returns (checked, duplicates, missing)."""
    import e2e_hosted_galaxy_smoke as hosted

    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    try:
        if auth_token:
            attach_origin_scoped_auth(ctx, base, auth_token)
        ctx.add_init_script(hosted.INIT_JS)
        offline = hosted.Run(ctx, hosted.Router(), os.environ.get("CGS_E2E_THREE_DIR"))
        page = open_page(ctx, base, path)
        offline.mounted(page, name)
        if offline.problems:
            raise RuntimeError(f"{name}: {offline.problems}")
        js_click(page, "#pill-controls")
        checked, dups, missing = 0, [], []
        for tab in DRAWER_TABS:
            js_click(page, f"#v3d-tab-{tab}")
            each_frame(page, "(document.querySelectorAll('#v3d-controls-drawer details').forEach((d) => { d.open = true; }), [])")
            if tab == "render":  # the transfer function is locked in the other modes
                js_click(page, '[data-testid="v3-mode-volume"]')
            c, d, m = sweep_state(page, f"{name}:{tab}", max_anchors, wait_ms, within="#v3d-controls-drawer")
            print(f"  {name}:{tab}: {c} hovered", flush=True)
            if not c:
                raise RuntimeError(f"{name}:{tab}: no control could be hovered")
            checked, dups, missing = checked + c, dups + d, missing + m
        return checked, dups, missing
    finally:
        ctx.close()


def run(base, max_anchors, wait_ms, shard, only, report_path, live_3d=False, auth_token: Optional[str] = None):
    from playwright.sync_api import sync_playwright

    all_dups, all_missing, total = [], [], 0
    block_rx = re.compile(HEAVY if live_3d else OFFHOST)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        if auth_token:
            attach_origin_scoped_auth(ctx, base, auth_token)
        ctx.route(
            lambda url: bool(block_rx.match(str(url))) and not is_same_origin(str(url), base),
            lambda r: r.abort(),
        )
        states = build_states(ctx, base, auth_token=auth_token)
        if only:
            states = [s for s in states if re.search(only, s[0])]
        k, n = shard
        states = states[k::n]
        print(f"{len(states)} states", flush=True)
        for name, path, clicks in states:
            t0 = time.time()
            page = target = None
            try:
                if name.startswith("3d-panel:"):
                    checked, dups, missing = sweep_3d_panel(browser, base, name, path, max_anchors, wait_ms, auth_token)
                else:
                    page = target = open_page(ctx, base, path)
                if name.startswith("popout:"):  # the pop-out window is a second page with its own tooltip engine
                    with ctx.expect_page(timeout=15000) as popup:
                        js_click(page, clicks[0])
                    target = popup.value
                    target.wait_for_load_state("domcontentloaded")
                    target.wait_for_timeout(2500)
                elif not all(js_click(page, sel) for sel in clicks):
                    print(f"SKIP {name}: control not found", flush=True)
                    continue
                if page:
                    checked, dups, missing = sweep_state(target, name, max_anchors, wait_ms)
            finally:
                for pg in {page, target} - {None}:
                    pg.close()
            total += checked
            all_dups += dups
            all_missing += missing
            print(f"{name}: {checked} hovered, {len(dups)} duplicate, {len(missing)} missing ({time.time() - t0:.0f}s)", flush=True)
            for d in dups:
                print(f"  DUPLICATE {d['anchor']}: {d['tooltips']}", flush=True)
            for m in missing:
                print(f"  missing {m['anchor']}", flush=True)
        browser.close()
    if report_path:
        Path(report_path).write_text(json.dumps({"hovered": total, "duplicates": all_dups, "missing": all_missing}, indent=1, ensure_ascii=False))
    print(f"\n{total} anchors hovered, {len(all_dups)} duplicates, {len(all_missing)} missing")
    return all_dups, all_missing


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--url", help="base URL of a running cgs-server")
    ap.add_argument("--server-bin", help="boot this cgs-server binary instead of --url")
    ap.add_argument("--port", type=int, default=8800)
    ap.add_argument("--max-anchors", type=int, default=0, help="cap per state (0 = all)")
    ap.add_argument("--wait-ms", type=int, default=650, help="hover dwell; tooltip delays are 350-400 ms")
    ap.add_argument("--only", help="regex on state names, e.g. 'tab:|page:'")
    ap.add_argument("--shard", default="0/1", help="k/n: run every n-th state starting at k")
    ap.add_argument("--report", help="write a JSON report here")
    ap.add_argument("--live-3d", action="store_true", help="let three.js load so the 3D scene renders (slow under software GL)")
    ap.add_argument("--allow-missing", action="store_true", help="do not fail when a hovered anchor shows no tooltip")
    a = ap.parse_args(argv)
    if not (1 <= a.port <= 65535):
        raise ValueError(f"Invalid --port {a.port}: must be in 1..=65535")
    k, n = parse_shard(a.shard)
    auth_token = validate_auth_token(os.environ.get("CGS_AUTH_TOKEN"))

    server = None
    base = validate_base_url(a.url) if a.url else f"http://127.0.0.1:{a.port}"
    if a.server_bin:
        env = dict(os.environ, CGS_BIND=f"127.0.0.1:{a.port}", CGS_UI_DIR=str(ROOT / "ui/dist"),
                   CGS_PORTALS_DIR=str(ROOT / "portals"), CGS_CACHE_DIR=f"/tmp/cgs-tooltip-sweep-{a.port}")
        server = subprocess.Popen(
            [a.server_bin],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        for _ in range(60):
            if server.poll() is not None:
                raise RuntimeError(f"cgs-server exited prematurely with code {server.returncode}")
            if _probe_url_status(base + "/", base, auth_token=auth_token, timeout=2) == 200:
                break
            time.sleep(1)
    try:
        dups, missing = run(
            base,
            a.max_anchors,
            a.wait_ms,
            (k, n),
            a.only,
            a.report,
            a.live_3d,
            auth_token=auth_token,
        )
    finally:
        if server:
            _stop_server(server)
    return 1 if dups or (missing and not a.allow_missing) else 0


if __name__ == "__main__":
    sys.exit(main())
