#!/usr/bin/env python3
"""Wave 65C Reusable Headless Playwright E2E Regression Suite for HaloSight.

Verifies 8 critical end-to-end invariants against a live HaloSight server:
  1. Boot health (GET /api/health, 0 console errors, 0 uncaught page errors,
     0 failed local API requests).
  2. Responsive TopHeader <= 69px at both 1440x900 and 1024x700 viewports.
  3. WebWorker Off-Thread Volume Decoder active
     (window.__cgsVolumeDecodeTelemetry reports workerEnabled === true).
  4. Dark Obsidian <-> Light Alabaster theme toggle works cleanly without errors.
  5. Explorer Mode <-> Research Mode instant segmented toggle works cleanly,
     showing Explorer HUD (Scale Ladder, Save / Share, Shoot Starlight Beam)
     and returning cleanly to Research Mode.
  6. Cosmic Scale Ladder Navigator opens via lazy dynamic chunk, scrubs rungs,
     and launches a target Science Lab (ExoplanetSpecModal) cleanly on demand.
  7. Guided Science Workflows v2 opens via lazy dynamic chunk, displays all
     10 curated pipelines and 5 category filters, and launches a workflow with
     floating WorkflowStepper.
  8. Project Bundler & Reproducibility Studio opens via lazy dynamic chunk and
     validates a live .cgsproj.json snapshot via /api/project/validate (HTTP 200).

Usage:
  python scripts/e2e_smoke_qa.py --url http://127.0.0.1:8790

Exits 0 when all 8 checks pass, 1 on any regression, and 2 if Playwright is missing.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional, Tuple

try:
    from playwright.sync_api import Page, Response, sync_playwright
except ImportError as exc:  # pragma: no cover
    print(
        "ERROR: Python package 'playwright' is required to run scripts/e2e_smoke_qa.py.\n"
        "Install with: pip install playwright && playwright install chromium\n"
        f"Details: {exc}",
        file=sys.stderr,
    )
    sys.exit(2)


MAX_HEADER_HEIGHT_PX = 69.0
EXPECTED_WORKFLOW_COUNT = 10
EXPECTED_WORKFLOW_CATEGORIES = 5
MAX_HEALTH_RESPONSE_BYTES = 1024 * 1024  # 1 MiB
DEFAULT_SERVER_URL = "http://127.0.0.1:8790"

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


def _origin_tuple(url: str) -> Optional[Tuple[str, str, int]]:
    """Return normalized (scheme, hostname, effective_port) for http(s) URLs, else None."""
    parsed = urllib.parse.urlparse(url)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https") or not parsed.hostname:
        return None
    try:
        port = parsed.port if parsed.port is not None else (443 if scheme == "https" else 80)
    except ValueError:
        return None
    return (scheme, parsed.hostname.lower(), port)


def is_same_origin(request_url: str, base_url: str) -> bool:
    """Return True iff request_url shares scheme, hostname, and effective port with base_url."""
    req_origin = _origin_tuple(request_url)
    base_origin = _origin_tuple(base_url)
    return req_origin is not None and req_origin == base_origin


def attach_origin_scoped_auth(context: object, base_url: str, auth_token: str) -> None:
    """Attach Authorization: Bearer <token> only to requests matching base_url's origin."""
    if "\r" in auth_token or "\n" in auth_token:
        raise ValueError("Invalid CGS_AUTH_TOKEN: CR/LF characters are not allowed")
    target_origin = _origin_tuple(validate_base_url(base_url))
    if target_origin is None:
        raise ValueError(f"Invalid server URL {base_url!r}")

    def _route_handler(route: object) -> None:
        req = getattr(route, "request")
        req_url = str(getattr(req, "url", ""))
        if _origin_tuple(req_url) == target_origin:
            headers = dict(getattr(req, "headers", {}) or {})
            if not any(k.lower() == "authorization" for k in headers):
                headers["Authorization"] = f"Bearer {auth_token}"
            getattr(route, "continue_")(headers=headers)
        else:
            getattr(route, "continue_")()

    getattr(context, "route")("**/*", _route_handler)


@dataclass
class CheckResult:
    index: int
    name: str
    passed: bool
    detail: str
    elapsed_ms: float


class RuntimeErrorTracker:
    """Tracks console errors, uncaught page errors, and failed local API calls."""

    def __init__(self, base_url: str, *, offline: bool = False) -> None:
        parsed = urllib.parse.urlparse(base_url)
        self.origin = f"{parsed.scheme}://{parsed.netloc}"
        self.offline = offline
        self.console_errors: List[str] = []
        self.page_errors: List[str] = []
        self.failed_local_api: List[str] = []
        self.loaded_js_chunks: List[str] = []

    def is_local_api(self, url: str) -> bool:
        return url.startswith(f"{self.origin}/api/")

    def is_local_js_chunk(self, url: str) -> bool:
        if not url.startswith(self.origin):
            return False
        path = urllib.parse.urlparse(url).path
        return path.endswith(".js") or "/assets/" in path and ".js" in path

    def attach(self, page: Page) -> None:
        def on_console(msg: object) -> None:
            msg_type = getattr(msg, "type", "")
            text = getattr(msg, "text", "")
            if msg_type == "error":
                text_str = str(text)
                if self.offline and "net::ERR_FAILED" in text_str:
                    loc = getattr(msg, "location", None)
                    loc_url = str(loc.get("url", "")) if isinstance(loc, dict) else ""
                    if not loc_url.startswith(self.origin):
                        return
                self.console_errors.append(text_str)

        def on_page_error(exc: object) -> None:
            self.page_errors.append(str(exc))

        def on_request_failed(req: object) -> None:
            url = str(getattr(req, "url", ""))
            failure = getattr(req, "failure", None)
            if url.startswith(self.origin):
                self.failed_local_api.append(f"REQUEST_FAILED {url} ({failure})")

        def on_response(resp: Response) -> None:
            url = resp.url
            if self.is_local_api(url) and resp.status >= 400:
                self.failed_local_api.append(f"HTTP {resp.status} {url}")
            elif self.is_local_js_chunk(url) and resp.status < 400:
                self.loaded_js_chunks.append(url)

        page.on("console", on_console)
        page.on("pageerror", on_page_error)
        page.on("requestfailed", on_request_failed)
        page.on("response", on_response)

    def snapshot(self) -> Tuple[int, int, int]:
        return (
            len(self.console_errors),
            len(self.page_errors),
            len(self.failed_local_api),
        )

    def delta_errors(self, before: Tuple[int, int, int]) -> List[str]:
        c0, p0, a0 = before
        errs: List[str] = []
        for item in self.console_errors[c0:]:
            errs.append(f"console.error: {item}")
        for item in self.page_errors[p0:]:
            errs.append(f"pageerror: {item}")
        for item in self.failed_local_api[a0:]:
            errs.append(f"local_api: {item}")
        return errs


def fetch_health(
    base_url: str,
    timeout_s: float,
    auth_token: Optional[str] = None,
) -> dict:
    safe_base = validate_base_url(base_url)
    health_url = f"{safe_base}/api/health"
    headers = {"Accept": "application/json"}
    token = auth_token if auth_token is not None else (os.environ.get("CGS_AUTH_TOKEN") or None)
    if token:
        if "\r" in token or "\n" in token:
            raise ValueError("Invalid CGS_AUTH_TOKEN: CR/LF characters are not allowed")
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(health_url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        if resp.status != 200:
            raise AssertionError(f"GET /api/health returned HTTP {resp.status}")
        raw_bytes = resp.read(MAX_HEALTH_RESPONSE_BYTES + 1)
        if len(raw_bytes) > MAX_HEALTH_RESPONSE_BYTES:
            raise AssertionError(
                f"GET /api/health response exceeded {MAX_HEALTH_RESPONSE_BYTES} bytes"
            )
        raw = raw_bytes.decode("utf-8")
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise AssertionError(f"GET /api/health returned non-object JSON: {type(data)}")
        return data


def build_chromium_launch_args(full_gpu: bool) -> List[str]:
    use_gl_egl = (
        sys.platform.startswith("linux")
        and not full_gpu
        and Path("/usr/lib64/dri/swrast_dri.so").exists()
    )
    if use_gl_egl:
        return [
            "--use-gl=angle",
            "--use-angle=gl-egl",
            "--enable-webgl",
            "--ignore-gpu-blocklist",
            "--disable-dev-shm-usage",
        ]
    return [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "--disable-dev-shm-usage",
    ]


def wait_for_idle_settle(page: Page, ms: int = 250) -> None:
    page.wait_for_timeout(ms)


def open_header_menu_item(page: Page, menu_name: str, cmd: str, timeout_ms: int) -> None:
    trigger = page.locator(f'header.top-header button.menu-trigger[data-menu="{menu_name}"]')
    trigger.wait_for(state="visible", timeout=timeout_ms)
    trigger.click()
    item = page.locator(
        f'header.top-header .menu-dropdown[data-dropdown="{menu_name}"] button[data-cmd="{cmd}"]'
    )
    item.wait_for(state="visible", timeout=timeout_ms)
    item.click()


def open_labs_hub_card(page: Page, lab_id: str, timeout_ms: int) -> None:
    trigger = page.locator('header.top-header button.menu-trigger[data-cmd="open-labs-hub"]')
    trigger.wait_for(state="visible", timeout=timeout_ms)
    trigger.click()
    hub = page.locator('[data-labs-hub-modal="true"].open')
    hub.wait_for(state="visible", timeout=timeout_ms)
    card = hub.locator(f'button.labs-hub-card[data-lab-id="{lab_id}"]')
    card.wait_for(state="visible", timeout=timeout_ms)
    card.click()


def check_1_boot_health(
    page: Page, tracker: RuntimeErrorTracker, base_url: str, timeout_ms: int
) -> str:
    health = fetch_health(base_url, timeout_s=max(5.0, timeout_ms / 1000.0))
    page.goto(base_url, wait_until="domcontentloaded", timeout=timeout_ms)
    page.locator("header.top-header").wait_for(state="visible", timeout=timeout_ms)
    # Wait for initial client boot and API bootstrap to settle.
    page.wait_for_function(
        "() => typeof window.__cgsVolumeDecodeTelemetry === 'function'",
        polling=100,
        timeout=timeout_ms,
    )
    wait_for_idle_settle(page, 600)

    if tracker.console_errors or tracker.page_errors or tracker.failed_local_api:
        problems = tracker.delta_errors((0, 0, 0))
        raise AssertionError("; ".join(problems[:5]))

    status_label = health.get("status", "ok")
    return (
        f"/api/health HTTP 200 (status={status_label}), "
        f"0 console errors, 0 page errors, 0 failed local API calls"
    )


def check_2_responsive_top_header(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    measurements: List[str] = []
    for width, height in ((1440, 900), (1024, 700)):
        page.set_viewport_size({"width": width, "height": height})
        wait_for_idle_settle(page, 200)
        header = page.locator("header.top-header")
        header.wait_for(state="visible", timeout=timeout_ms)
        box = header.bounding_box()
        if box is None:
            raise AssertionError(f"TopHeader bounding box missing at {width}x{height}")
        hdr_h = float(box["height"])
        measurements.append(f"{width}x{height}={hdr_h:.1f}px")
        if hdr_h > MAX_HEADER_HEIGHT_PX:
            raise AssertionError(
                f"TopHeader height {hdr_h:.1f}px exceeded {MAX_HEADER_HEIGHT_PX:.0f}px at {width}x{height}"
            )

    page.set_viewport_size({"width": 1440, "height": 900})
    wait_for_idle_settle(page, 150)

    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return f"TopHeader <= {MAX_HEADER_HEIGHT_PX:.0f}px ({', '.join(measurements)})"


def check_3_webworker_volume_decoder(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    page.wait_for_function(
        """() => {
            const fn = window.__cgsVolumeDecodeTelemetry;
            if (typeof fn !== 'function') return false;
            const t = fn();
            return Boolean(t && t.workerEnabled === true);
        }""",
        polling=100,
        timeout=timeout_ms,
    )
    telemetry = page.evaluate(
        "() => (typeof window.__cgsVolumeDecodeTelemetry === 'function' ? window.__cgsVolumeDecodeTelemetry() : null)"
    )
    if not isinstance(telemetry, dict) or telemetry.get("workerEnabled") is not True:
        raise AssertionError(f"Expected workerEnabled === true, got {telemetry!r}")

    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    jobs = telemetry.get("jobsCompleted", 0)
    fallback = telemetry.get("fallbackUsed", False)
    return f"workerEnabled=true, jobsCompleted={jobs}, fallbackUsed={fallback}"


def check_4_theme_toggle(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()

    initial_theme = page.evaluate(
        "() => document.documentElement.getAttribute('data-theme') || 'dark'"
    )

    open_header_menu_item(page, "view", "toggle-theme", timeout_ms)
    page.wait_for_function(
        "(prev) => (document.documentElement.getAttribute('data-theme') || 'dark') !== prev",
        arg=initial_theme,
        polling=100,
        timeout=timeout_ms,
    )
    toggled_theme = page.evaluate(
        "() => document.documentElement.getAttribute('data-theme') || 'dark'"
    )

    open_header_menu_item(page, "view", "toggle-theme", timeout_ms)
    page.wait_for_function(
        "(orig) => (document.documentElement.getAttribute('data-theme') || 'dark') === orig",
        arg=initial_theme,
        polling=100,
        timeout=timeout_ms,
    )
    restored_theme = page.evaluate(
        "() => document.documentElement.getAttribute('data-theme') || 'dark'"
    )

    if {initial_theme, toggled_theme} != {"dark", "light"}:
        raise AssertionError(
            f"Expected dark <-> light transition, observed {initial_theme!r} -> {toggled_theme!r}"
        )

    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return f"toggled cleanly: {initial_theme} -> {toggled_theme} -> {restored_theme}"


def check_5_explorer_research_toggle(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    exp_btn = page.locator('header.top-header button[data-ui-mode-btn="explorer"]')
    res_btn = page.locator('header.top-header button[data-ui-mode-btn="research"]')
    exp_btn.wait_for(state="visible", timeout=timeout_ms)
    res_btn.wait_for(state="visible", timeout=timeout_ms)

    exp_btn.click()
    hud = page.locator("[data-explorer-hud]")
    hud.wait_for(state="visible", timeout=timeout_ms)

    scale_btn = hud.locator("[data-exp-scale-ladder-btn]")
    save_btn = hud.locator("[data-exp-projects-btn]")
    beam_btn = hud.locator("[data-exp-beam-btn]")

    for label, loc in (
        ("Scale Ladder", scale_btn),
        ("Save / Share", save_btn),
        ("Shoot Starlight Beam", beam_btn),
    ):
        loc.wait_for(state="visible", timeout=timeout_ms)
        txt = (loc.inner_text() or "").strip()
        if label not in txt:
            raise AssertionError(f"Explorer HUD control expected '{label}', got {txt!r}")

    if exp_btn.get_attribute("aria-pressed") != "true":
        raise AssertionError("Explorer toggle button did not set aria-pressed='true'")

    res_btn.click()
    page.wait_for_function(
        """() => {
            const btn = document.querySelector('header.top-header button[data-ui-mode-btn="research"]');
            const hudEl = document.querySelector('[data-explorer-hud]');
            if (!btn || btn.getAttribute('aria-pressed') !== 'true') return false;
            if (!hudEl) return true;
            const style = window.getComputedStyle(hudEl);
            return style.display === 'none' || style.visibility === 'hidden' || hudEl.offsetParent === null;
        }""",
        polling=100,
        timeout=timeout_ms,
    )

    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return "Explorer HUD visible (Scale Ladder, Save / Share, Shoot Starlight Beam) and restored to Research Mode"


def check_6_scale_ladder_and_exoplanet_launch(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    chunks_before = len(tracker.loaded_js_chunks)

    open_labs_hub_card(page, "scale-ladder", timeout_ms)
    ladder = page.locator(".sl-backdrop.open")
    ladder.wait_for(state="visible", timeout=timeout_ms)

    # Verify rung nodes exist and scrub across rungs via both scrubber input and rung click.
    rung_count = ladder.locator("[data-rung-id]").count()
    if rung_count < 6:
        raise AssertionError(f"Expected >= 6 cosmic scale rungs, found {rung_count}")

    initial_readout = (ladder.locator('[data-slot="readout-primary"]').inner_text() or "").strip()

    # Scrub logarithmic range input to protodisks (-3.5) and verify readout updates.
    scrubber = ladder.locator('input[data-slot="scrubber"]')
    scrubber.evaluate(
        """(el) => {
            el.value = '-3.5';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }"""
    )
    mid_readout = (ladder.locator('[data-slot="readout-primary"]').inner_text() or "").strip()
    if not mid_readout or mid_readout == initial_readout:
        raise AssertionError(
            f"Scale Ladder scrubber failed to update readout ({initial_readout!r} -> {mid_readout!r})"
        )

    # Click the Exoplanets rung and launch ExoplanetSpecModal on demand.
    exo_rung = ladder.locator('button[data-rung-id="exoplanets"]')
    exo_rung.click()
    launch_exo_btn = ladder.locator('button[data-launch-action="exoplanetSpec"]')
    launch_exo_btn.wait_for(state="visible", timeout=timeout_ms)
    launch_exo_btn.click()

    exo_modal = page.locator(".exospec-backdrop.open")
    exo_modal.wait_for(state="visible", timeout=timeout_ms)
    exo_title = (exo_modal.locator(".exospec-title").inner_text() or "").strip()
    page.wait_for_function(
        """() => {
            const st = document.querySelector('.exospec-backdrop.open [data-slot="status"]');
            return Boolean(st && st.textContent && st.textContent.includes('|'));
        }""",
        polling=100,
        timeout=timeout_ms,
    )

    # Close ExoplanetSpecModal cleanly after initial RT fetch finishes.
    page.keyboard.press("Escape")
    exo_modal.wait_for(state="hidden", timeout=timeout_ms)

    new_chunks = len(tracker.loaded_js_chunks) - chunks_before
    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return (
        f"opened Scale Ladder ({rung_count} rungs, scrubbed {initial_readout} -> {mid_readout}), "
        f"launched '{exo_title}' ({new_chunks} lazy JS chunk(s) loaded)"
    )


def check_7_guided_science_workflows(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    chunks_before = len(tracker.loaded_js_chunks)

    open_labs_hub_card(page, "workflow-workbench", timeout_ms)
    modal = page.locator("[data-workflow-workbench].open")
    modal.wait_for(state="visible", timeout=timeout_ms)

    cat_count = modal.locator("[data-wf-cat]").count()
    card_count = modal.locator("[data-wf-card]").count()
    if cat_count != EXPECTED_WORKFLOW_CATEGORIES:
        raise AssertionError(
            f"Expected {EXPECTED_WORKFLOW_CATEGORIES} workflow category filters, got {cat_count}"
        )
    if card_count != EXPECTED_WORKFLOW_COUNT:
        raise AssertionError(
            f"Expected {EXPECTED_WORKFLOW_COUNT} curated workflow pipelines, got {card_count}"
        )

    # Launch the first workflow (cgm-absorber-paper) and confirm floating WorkflowStepper activates.
    launch_btn = modal.locator('button[data-wf-action="launch"]').first
    launch_btn.wait_for(state="visible", timeout=timeout_ms)
    launch_btn.click()

    stepper = page.locator("[data-workflow-stepper]")
    stepper.wait_for(state="visible", timeout=timeout_ms)
    stepper_title = (stepper.locator(".wf-stepper-title").inner_text() or "").strip()

    # Close any modal opened by step 0 (if any) and close the floating stepper cleanly.
    close_stepper_btn = stepper.locator('button[data-stepper-action="close"]')
    close_stepper_btn.click()
    stepper.wait_for(state="hidden", timeout=timeout_ms)

    new_chunks = len(tracker.loaded_js_chunks) - chunks_before
    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return (
        f"{card_count} pipelines, {cat_count} category filters, "
        f"WorkflowStepper active ('{stepper_title}', {new_chunks} lazy JS chunk(s))"
    )


def check_8_project_bundler_validate(
    page: Page, tracker: RuntimeErrorTracker, timeout_ms: int
) -> str:
    before = tracker.snapshot()
    chunks_before = len(tracker.loaded_js_chunks)

    with page.expect_response(
        lambda r: "/api/project/validate" in r.url and r.request.method == "POST",
        timeout=timeout_ms,
    ) as resp_info:
        open_header_menu_item(page, "file", "open-project-bundler", timeout_ms)

    resp = resp_info.value
    if resp.status != 200:
        raise AssertionError(f"POST /api/project/validate returned HTTP {resp.status}")

    payload = resp.json()
    if not isinstance(payload, dict) or payload.get("valid") is not True:
        raise AssertionError(f"/api/project/validate returned invalid payload: {payload!r}")

    pb_modal = page.locator(".pb-backdrop.open")
    pb_modal.wait_for(state="visible", timeout=timeout_ms)

    # Also exercise the explicit 'Validate & Stamp' button to verify interactive validation.
    with page.expect_response(
        lambda r: "/api/project/validate" in r.url and r.request.method == "POST",
        timeout=timeout_ms,
    ) as revalidate_info:
        pb_modal.locator('button[data-action="revalidate"]').click()
    if revalidate_info.value.status != 200:
        raise AssertionError(
            f"Interactive POST /api/project/validate returned HTTP {revalidate_info.value.status}"
        )

    pb_modal.locator('button[data-action="close"]').click()
    pb_modal.wait_for(state="hidden", timeout=timeout_ms)

    fp = str(payload.get("computed_fingerprint", ""))[:12]
    new_chunks = len(tracker.loaded_js_chunks) - chunks_before
    new_errs = tracker.delta_errors(before)
    if new_errs:
        raise AssertionError("; ".join(new_errs[:5]))

    return (
        f"/api/project/validate HTTP 200 (valid=true, sha256={fp}..., "
        f"{new_chunks} lazy JS chunk(s))"
    )


def run_check(index: int, name: str, fn: Callable[[], str]) -> CheckResult:
    t0 = time.perf_counter()
    try:
        detail = fn()
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return CheckResult(index=index, name=name, passed=True, detail=detail, elapsed_ms=elapsed_ms)
    except Exception as exc:  # noqa: BLE001
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return CheckResult(
            index=index,
            name=name,
            passed=False,
            detail=str(exc),
            elapsed_ms=elapsed_ms,
        )


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run HaloSight 8-invariant headless Playwright E2E regression suite."
    )
    parser.add_argument(
        "--url",
        default=DEFAULT_SERVER_URL,
        help=f"Base URL of the running cgs-server instance (default: {DEFAULT_SERVER_URL})",
    )
    parser.add_argument(
        "--timeout-ms",
        type=int,
        default=20000,
        help="Per-action Playwright timeout in milliseconds (default: 20000)",
    )
    parser.add_argument(
        "--full-gpu",
        action="store_true",
        help="Disable software WebGL2 gpuLite hint and use full hardware GPU flags",
    )
    parser.add_argument(
        "--headed",
        action="store_true",
        help="Run Chromium with a visible browser window for local debugging",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Abort off-host https requests (prevents heavy external WebGL assets from starving software rAF)",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    base_url = validate_base_url(args.url)
    timeout_ms = max(3000, int(args.timeout_ms))
    auth_token = os.environ.get("CGS_AUTH_TOKEN") or None
    if auth_token and ("\r" in auth_token or "\n" in auth_token):
        raise ValueError("Invalid CGS_AUTH_TOKEN: CR/LF characters are not allowed")

    print(f"=== HaloSight Headless Playwright E2E Smoke QA ({base_url}) ===")

    results: List[CheckResult] = []
    tracker = RuntimeErrorTracker(base_url, offline=args.offline)

    launch_args = build_chromium_launch_args(full_gpu=args.full_gpu)

    with sync_playwright() as pw:
        try:
            browser = pw.chromium.launch(
                headless=not args.headed,
                channel="chromium",
                args=launch_args,
            )
        except Exception:  # noqa: BLE001
            browser = pw.chromium.launch(
                headless=not args.headed,
                args=launch_args,
            )

        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            device_scale_factor=1,
            reduced_motion="reduce",
        )
        if auth_token:
            attach_origin_scoped_auth(context, base_url, auth_token)
        if args.offline:
            context.route(
                re.compile(r"^(?!https?://(127\.0\.0\.1|localhost)[:/])https?://"),
                lambda r: r.abort(),
            )
        if not args.full_gpu:
            context.add_init_script(
                """(() => {
                    try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch {}
                })();"""
            )
        page = context.new_page()
        page.set_default_timeout(timeout_ms)
        tracker.attach(page)

        checks: List[Tuple[int, str, Callable[[], str]]] = [
            (
                1,
                "Boot Health (/api/health & zero runtime errors)",
                lambda: check_1_boot_health(page, tracker, base_url, timeout_ms),
            ),
            (
                2,
                "Responsive TopHeader <= 69px (1440x900 & 1024x700)",
                lambda: check_2_responsive_top_header(page, tracker, timeout_ms),
            ),
            (
                3,
                "WebWorker Off-Thread Volume Decoder Active",
                lambda: check_3_webworker_volume_decoder(page, tracker, timeout_ms),
            ),
            (
                4,
                "Dark Obsidian <-> Light Alabaster Theme Toggle",
                lambda: check_4_theme_toggle(page, tracker, timeout_ms),
            ),
            (
                5,
                "Explorer Mode <-> Research Mode Segmented Toggle",
                lambda: check_5_explorer_research_toggle(page, tracker, timeout_ms),
            ),
            (
                6,
                "Cosmic Scale Ladder Navigator & ExoplanetSpecModal Launch",
                lambda: check_6_scale_ladder_and_exoplanet_launch(page, tracker, timeout_ms),
            ),
            (
                7,
                "Guided Science Workflows v2 (10 Pipelines, 5 Filters & Stepper)",
                lambda: check_7_guided_science_workflows(page, tracker, timeout_ms),
            ),
            (
                8,
                "Project Bundler & /api/project/validate (HTTP 200)",
                lambda: check_8_project_bundler_validate(page, tracker, timeout_ms),
            ),
        ]

        try:
            for idx, name, fn in checks:
                res = run_check(idx, name, fn)
                results.append(res)
                tag = "PASS" if res.passed else "FAIL"
                print(f"[{tag}] ({res.index}/8) {res.name} [{res.elapsed_ms:.0f} ms] -- {res.detail}")
        finally:
            context.close()
            browser.close()

    passed_count = sum(1 for r in results if r.passed)
    total_count = len(results)
    print(f"\nSummary: {passed_count}/{total_count} E2E invariants passed.")
    if passed_count != total_count:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
