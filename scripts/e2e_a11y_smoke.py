#!/usr/bin/env python3
"""Headless Playwright + axe-core WCAG Contrast & Target-Size Audit for HaloSight.

Complements static checks in `scripts/audit_ui_invariants.py` with live browser
computed-style assertions across Dark Obsidian & Light Alabaster themes and
desktop (1440x900) & mobile (390x844) viewports:
  1. WCAG 2.2 SC 2.5.8 Target Size: visible interactive controls in audited
     surfaces must measure `getBoundingClientRect().height >= 24` px.
  2. Offline `axe-core` WCAG 2 A/AA checks (`color-contrast`, `button-name`,
     `select-name`, `label`, `aria-valid-attr`, `aria-valid-attr-value`).

Audited surfaces:
  - Main workspace (1440x900 dark & light; 390x844 dark & light)
  - Settings modal (`[data-settings-modal]`) in dark & light
  - Labs Hub modal (`[data-labs-hub-modal]`) in dark & light
  - Project Bundler modal (`.pb-backdrop.open`) in dark & light

Usage:
  python3 scripts/e2e_a11y_smoke.py --url http://127.0.0.1:8790

Exit codes:
  0  All audited surfaces passed contrast & target-size checks.
  1  One or more violations detected.
  2  Missing Playwright or offline axe-core bundle.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    from _cgs_http_common import validate_base_url
except ImportError:
    try:
        from scripts._cgs_http_common import validate_base_url
    except ImportError:
        _script_dir = str(Path(__file__).resolve().parent)
        if _script_dir not in sys.path:
            sys.path.insert(0, _script_dir)
        from _cgs_http_common import validate_base_url

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_AXE_JS = ROOT / "ui" / "node_modules" / "axe-core" / "axe.min.js"
DEFAULT_SERVER_URL = "http://127.0.0.1:8790"
MIN_TARGET_HEIGHT_PX = 23.9  # 24px target with 0.1px fractional-DPR tolerance
OFFHOST_RE = re.compile(r"^(?!https?://(127\.0\.0\.1|localhost)[:/])https?://")

AXE_RULES = [
    "color-contrast",
    "button-name",
    "select-name",
    "label",
    "aria-valid-attr",
    "aria-valid-attr-value",
]

TARGET_SIZE_JS = """(opts) => {
  const minH = opts.minHeightPx || 23.9;
  const root = opts.scopeSelector ? document.querySelector(opts.scopeSelector) : document.body;
  if (!root) return { checked: 0, violations: ['missing scope: ' + opts.scopeSelector] };
  const selector = [
    'button',
    'select',
    'input:not([type="hidden"]):not([type="range"]):not([type="checkbox"]):not([type="radio"])',
    '[role="button"]',
    '[role="tab"]',
    '[role="menuitem"]',
  ].join(', ');
  const isVisible = (el) => {
    if (!el.isConnected || el.closest('[hidden], [aria-hidden="true"]')) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };
  const describe = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
      : '';
    const txt = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 32);
    return `${el.tagName.toLowerCase()}${id}${cls}${txt ? ' "' + txt + '"' : ''}`;
  };
  const els = Array.from(root.querySelectorAll(selector)).filter(isVisible);
  const violations = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.height < minH) {
      violations.push(`${describe(el)}: height ${r.height.toFixed(1)}px < 24px`);
    }
  }
  return { checked: els.length, violations };
}"""


def find_axe_js(explicit: Optional[Path] = None) -> Path:
    env_path = Path(os.environ["AXE_JS_PATH"]) if os.environ.get("AXE_JS_PATH") else None
    candidates = [explicit] if explicit else [
        env_path,
        DEFAULT_AXE_JS,
        ROOT / "axe.min.js",
        ROOT / "ui" / "axe.min.js",
    ]
    for path in candidates:
        if path is not None and path.is_file():
            return path
    raise FileNotFoundError(
        f"Offline axe-core bundle not found (checked {[str(p) for p in candidates if p]})"
    )


def run_axe_audit(page: Any, axe_path: Path, scope_selector: Optional[str] = None) -> Dict[str, Any]:
    has_axe = page.evaluate("() => typeof window.axe !== 'undefined'")
    if not has_axe:
        page.add_script_tag(path=str(axe_path))
    return page.evaluate(
        """async ({ rules, scopeSelector }) => {
          const ctx = scopeSelector ? document.querySelector(scopeSelector) : document;
          if (!ctx) return { violations: [{ id: 'missing-scope', nodes: [{ target: [scopeSelector] }] }] };
          const res = await window.axe.run(ctx, {
            runOnly: { type: 'rule', values: rules },
            resultTypes: ['violations'],
          });
          return {
            violations: (res.violations || []).map((v) => ({
              id: v.id,
              impact: v.impact,
              count: (v.nodes || []).length,
              samples: (v.nodes || []).slice(0, 3).map((n) => ({
                target: (n.target || []).join(' '),
                summary: (n.failureSummary || '').split('\\n').slice(0, 2).join(' | '),
              })),
            })),
          };
        }""",
        {"rules": AXE_RULES, "scopeSelector": scope_selector},
    )


def set_theme(page: Any, theme: str, timeout_ms: int) -> None:
    current = page.evaluate("() => document.documentElement.getAttribute('data-theme') || 'dark'")
    if current == theme:
        return
    page.evaluate(
        """(targetTheme) => {
          const trigger = document.querySelector('header.top-header button.menu-trigger[data-menu="view"]');
          if (trigger) trigger.click();
          const item = document.querySelector('header.top-header .menu-dropdown[data-dropdown="view"] button[data-cmd="toggle-theme"]');
          if (item) item.click();
          if ((document.documentElement.getAttribute('data-theme') || 'dark') !== targetTheme) {
            document.documentElement.setAttribute('data-theme', targetTheme);
          }
        }""",
        theme,
    )
    page.wait_for_function(
        "(t) => (document.documentElement.getAttribute('data-theme') || 'dark') === t",
        arg=theme,
        timeout=timeout_ms,
    )
    page.wait_for_timeout(150)


def open_menu_cmd(page: Any, menu: Optional[str], cmd: str, timeout_ms: int) -> None:
    if menu is None:
        trigger = page.locator(f'header.top-header button.menu-trigger[data-cmd="{cmd}"]')
        trigger.wait_for(state="visible", timeout=timeout_ms)
        trigger.click()
        return
    trigger = page.locator(f'header.top-header button.menu-trigger[data-menu="{menu}"]')
    trigger.wait_for(state="visible", timeout=timeout_ms)
    trigger.click()
    item = page.locator(
        f'header.top-header .menu-dropdown[data-dropdown="{menu}"] button[data-cmd="{cmd}"]'
    )
    item.wait_for(state="visible", timeout=timeout_ms)
    item.click()


def audit_surface(
    page: Any,
    axe_path: Path,
    label: str,
    scope_selector: Optional[str] = None,
) -> Tuple[int, List[str]]:
    ts = page.evaluate(
        TARGET_SIZE_JS,
        {"minHeightPx": MIN_TARGET_HEIGHT_PX, "scopeSelector": scope_selector},
    )
    axe_res = run_axe_audit(page, axe_path, scope_selector=scope_selector)
    issues: List[str] = []
    for v in ts.get("violations", []):
        issues.append(f"[{label}] target-size: {v}")
    for v in axe_res.get("violations", []):
        samples = "; ".join(
            f"{s.get('target')} ({s.get('summary')})" for s in v.get("samples", [])
        )
        issues.append(f"[{label}] axe:{v['id']} ({v.get('impact')}, n={v.get('count')}): {samples}")
    return int(ts.get("checked", 0)), issues


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Run Playwright + axe-core WCAG contrast & target-size smoke.")
    ap.add_argument("--url", default=DEFAULT_SERVER_URL, help=f"Base URL (default: {DEFAULT_SERVER_URL})")
    ap.add_argument("--axe-js", type=Path, default=None, help="Path to offline axe.min.js")
    ap.add_argument("--timeout-ms", type=int, default=20000, help="Per-action timeout in ms")
    return ap.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    base_url = validate_base_url(args.url)
    timeout_ms = max(3000, int(args.timeout_ms))

    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        print(f"ERROR: playwright is required: {exc}", file=sys.stderr)
        return 2

    try:
        axe_path = find_axe_js(args.axe_js)
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    auth_token = os.environ.get("CGS_AUTH_TOKEN") or None
    all_issues: List[str] = []
    total_controls = 0

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            reduced_motion="reduce",
            bypass_csp=True,
        )

        def _route(route: Any) -> None:
            url = str(route.request.url)
            if OFFHOST_RE.match(url):
                route.abort()
                return
            if auth_token and url.startswith(base_url):
                headers = dict(route.request.headers or {})
                if not any(k.lower() == "authorization" for k in headers):
                    headers["Authorization"] = f"Bearer {auth_token}"
                route.continue_(headers=headers)
            else:
                route.continue_()

        context.route("**/*", _route)
        context.add_init_script("(() => { try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch {} })();")

        page = context.new_page()
        page.set_default_timeout(timeout_ms)
        try:
            page.goto(base_url, wait_until="domcontentloaded", timeout=timeout_ms)
            page.locator("header.top-header").wait_for(state="visible", timeout=timeout_ms)
            page.wait_for_timeout(400)

            for vp_name, vp in (("desktop", {"width": 1440, "height": 900}), ("mobile", {"width": 390, "height": 844})):
                page.set_viewport_size(vp)
                page.wait_for_timeout(150)
                for theme in ("dark", "light"):
                    set_theme(page, theme, timeout_ms)
                    cnt, issues = audit_surface(page, axe_path, f"workspace:{vp_name}:{theme}")
                    total_controls += cnt
                    all_issues.extend(issues)
                    print(f"[{'PASS' if not issues else 'FAIL'}] workspace:{vp_name}:{theme} (controls={cnt}, issues={len(issues)})")

            page.set_viewport_size({"width": 1440, "height": 900})
            page.wait_for_timeout(150)

            surfaces = [
                ("settings", "file", "open-settings", "[data-settings-modal].open"),
                ("labs-hub", None, "open-labs-hub", "[data-labs-hub-modal='true'].open"),
                ("project-bundler", "file", "open-project-bundler", ".pb-backdrop.open"),
            ]
            for name, menu, cmd, sel in surfaces:
                open_menu_cmd(page, menu, cmd, timeout_ms)
                page.locator(sel).wait_for(state="visible", timeout=timeout_ms)
                page.wait_for_timeout(200)
                for theme in ("dark", "light"):
                    set_theme(page, theme, timeout_ms)
                    cnt, issues = audit_surface(page, axe_path, f"{name}:{theme}", scope_selector=sel)
                    total_controls += cnt
                    all_issues.extend(issues)
                    print(f"[{'PASS' if not issues else 'FAIL'}] {name}:{theme} (controls={cnt}, issues={len(issues)})")
                page.keyboard.press("Escape")
                page.locator(sel).wait_for(state="hidden", timeout=timeout_ms)

            set_theme(page, "dark", timeout_ms)
        finally:
            context.close()
            browser.close()

    print(f"\nChecked {total_controls} live visible interactive controls; total issues={len(all_issues)}")
    for item in all_issues:
        print(f"  - {item}")
    return 1 if all_issues else 0


if __name__ == "__main__":
    sys.exit(main())
