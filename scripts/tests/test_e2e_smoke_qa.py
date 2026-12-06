"""Unit and mock tests for scripts/e2e_smoke_qa.py RuntimeErrorTracker and 8 checks."""

from __future__ import annotations

import importlib.util
import json
import sys
import types
from pathlib import Path
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load_e2e_smoke_qa():
    injected = {}
    if "playwright" not in sys.modules:
        pw_mod = types.ModuleType("playwright")
        pw_sync = types.ModuleType("playwright.sync_api")
        pw_sync.Page = object
        pw_sync.Response = object
        pw_sync.sync_playwright = lambda: None
        pw_mod.sync_api = pw_sync
        injected["playwright"] = pw_mod
        injected["playwright.sync_api"] = pw_sync
        sys.modules.update(injected)
    try:
        spec = importlib.util.spec_from_file_location("e2e_smoke_qa_unit", SCRIPTS_DIR / "e2e_smoke_qa.py")
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules["e2e_smoke_qa_unit"] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k in injected:
            sys.modules.pop(k, None)


smoke = _load_e2e_smoke_qa()


def test_runtime_error_tracker_filters_and_snapshots() -> None:
    handlers: dict[str, object] = {}
    fake_page = types.SimpleNamespace(on=lambda ev, fn: handlers.setdefault(ev, fn))

    tracker = smoke.RuntimeErrorTracker("http://127.0.0.1:8790/app", offline=True)
    assert tracker.origin == "http://127.0.0.1:8790"
    assert tracker.is_local_api("http://127.0.0.1:8790/api/health") is True
    assert tracker.is_local_api("https://example.com/api/health") is False
    assert tracker.is_local_js_chunk("http://127.0.0.1:8790/assets/chunk-abc.js") is True
    assert tracker.is_local_js_chunk("https://cdn.example.com/assets/chunk.js") is False

    tracker.attach(fake_page)
    snap0 = tracker.snapshot()
    assert snap0 == (0, 0, 0)

    # Off-origin net::ERR_FAILED is suppressed in offline mode; local error is recorded
    handlers["console"](types.SimpleNamespace(type="error", text="net::ERR_FAILED", location={"url": "https://cdn.example.com/a.js"}))
    handlers["console"](types.SimpleNamespace(type="error", text="net::ERR_FAILED", location={"url": "http://127.0.0.1:8790/api/x"}))
    handlers["console"](types.SimpleNamespace(type="warning", text="ignored", location={}))
    handlers["pageerror"](RuntimeError("boom"))
    handlers["requestfailed"](types.SimpleNamespace(url="http://127.0.0.1:8790/api/fail", failure="ERR_ABORTED"))
    handlers["requestfailed"](types.SimpleNamespace(url="https://cdn.example.com/x.js", failure="ERR_ABORTED"))
    handlers["response"](types.SimpleNamespace(url="http://127.0.0.1:8790/api/bad", status=500))
    handlers["response"](types.SimpleNamespace(url="http://127.0.0.1:8790/assets/lazy.js", status=200))

    assert len(tracker.console_errors) == 1
    assert len(tracker.page_errors) == 1
    assert len(tracker.failed_local_api) == 2
    assert tracker.loaded_js_chunks == ["http://127.0.0.1:8790/assets/lazy.js"]

    delta = tracker.delta_errors(snap0)
    assert len(delta) == 4
    assert any(d.startswith("console.error:") for d in delta)
    assert any(d.startswith("pageerror:") for d in delta)
    assert any(d.startswith("local_api: HTTP 500") for d in delta)


def test_run_check_captures_success_and_failure() -> None:
    ok_res = smoke.run_check(1, "pass-check", lambda: "all good")
    assert ok_res.passed is True
    assert ok_res.detail == "all good"

    def _boom():
        raise AssertionError("broken invariant")

    fail_res = smoke.run_check(2, "fail-check", _boom)
    assert fail_res.passed is False
    assert "broken invariant" in fail_res.detail


class _MockLocator:
    def __init__(self, page: "_MockPage", selector: str) -> None:
        self._page = page
        self._selector = selector
        self.first = self

    def wait_for(self, **kwargs) -> None:
        return None

    def click(self, **kwargs) -> None:
        self._page.clicks.append(self._selector)
        if "toggle-theme" in self._selector:
            self._page.theme = "light" if self._page.theme == "dark" else "dark"
        elif 'data-ui-mode-btn="explorer"' in self._selector:
            self._page.ui_mode = "explorer"
        elif 'data-ui-mode-btn="research"' in self._selector:
            self._page.ui_mode = "research"

    def evaluate(self, script: str, arg=None):
        if "scrubber" in self._selector:
            self._page.scrubber_readout = "10^-3.5 pc (Protodisks)"
        return None

    def count(self) -> int:
        if "[data-wf-cat]" in self._selector:
            return 5
        if "[data-wf-card]" in self._selector:
            return 10
        if "[data-rung-id]" in self._selector:
            return 10
        return 1

    def get_attribute(self, attr: str) -> str:
        if attr == "data-theme":
            return self._page.theme
        if attr == "aria-pressed":
            if 'data-ui-mode-btn="explorer"' in self._selector:
                return "true" if self._page.ui_mode == "explorer" else "false"
            if 'data-ui-mode-btn="research"' in self._selector:
                return "true" if self._page.ui_mode == "research" else "false"
        return ""

    def bounding_box(self) -> dict[str, float]:
        return {"x": 0.0, "y": 0.0, "width": 1440.0, "height": 54.0}

    def locator(self, sub: str) -> "_MockLocator":
        return _MockLocator(self._page, f"{self._selector} {sub}")

    def inner_text(self) -> str:
        if "data-exp-scale-ladder-btn" in self._selector:
            return "Scale Ladder"
        if "data-exp-projects-btn" in self._selector:
            return "Save / Share"
        if "data-exp-beam-btn" in self._selector:
            return "Shoot Starlight Beam"
        if "readout-primary" in self._selector:
            return self._page.scrubber_readout
        if "exospec-title" in self._selector:
            return "Exoplanet Transmission Spectroscopy"
        if "wf-stepper-title" in self._selector:
            return "CGM Absorber Paper"
        return "workflow"

    def fill(self, val: str) -> None:
        self._page.fills.append((self._selector, val))


class _MockResponse:
    def __init__(self, status: int, body: dict) -> None:
        self.status = status
        self._body = body

    def json(self) -> dict:
        return self._body


class _MockExpectResponse:
    def __init__(self, resp: _MockResponse) -> None:
        self.value = resp

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class _MockPage:
    def __init__(self) -> None:
        self.theme = "dark"
        self.ui_mode = "research"
        self.scrubber_readout = "10^5 pc (CGM)"
        self.clicks: list[str] = []
        self.fills: list[tuple[str, str]] = []
        self.keyboard = types.SimpleNamespace(press=lambda k: None)

    def goto(self, *a, **kw) -> None:
        return None

    def set_viewport_size(self, vp: dict) -> None:
        return None

    def wait_for_timeout(self, ms: int) -> None:
        return None

    def wait_for_function(self, *a, **kw) -> None:
        return None

    def locator(self, sel: str) -> _MockLocator:
        return _MockLocator(self, sel)

    def evaluate(self, script: str, arg=None):
        if "__cgsVolumeDecodeTelemetry" in script:
            return {"workerEnabled": True, "workerDecoded": 3, "mainThreadFallback": 0}
        if "data-theme" in script:
            return self.theme
        if "data-ui-mode" in script:
            return "research"
        if "wf-card" in script:
            return 10
        if "wf-cat-btn" in script:
            return 5
        if "exoplanet" in script.lower() or "active" in script:
            return True
        return {}

    def expect_response(self, *a, **kw):
        return _MockExpectResponse(
            _MockResponse(
                200,
                {
                    "valid": True,
                    "computed_fingerprint": "abcdef1234567890",
                },
            )
        )


def test_eight_e2e_checks_pass_with_mock_page() -> None:
    page = _MockPage()
    tracker = smoke.RuntimeErrorTracker("http://127.0.0.1:8790", offline=True)

    with mock.patch.object(smoke, "fetch_health", return_value={"status": "ok"}):
        d1 = smoke.check_1_boot_health(page, tracker, "http://127.0.0.1:8790", 5000)
    assert "/api/health HTTP 200" in d1

    d2 = smoke.check_2_responsive_top_header(page, tracker, 5000)
    assert "TopHeader <= 69px" in d2

    d3 = smoke.check_3_webworker_volume_decoder(page, tracker, 5000)
    assert "workerEnabled=true" in d3

    d4 = smoke.check_4_theme_toggle(page, tracker, 5000)
    assert "dark -> light -> dark" in d4

    d5 = smoke.check_5_explorer_research_toggle(page, tracker, 5000)
    assert "Explorer HUD visible" in d5 and "Research Mode" in d5

    d6 = smoke.check_6_scale_ladder_and_exoplanet_launch(page, tracker, 5000)
    assert "Scale Ladder" in d6

    d7 = smoke.check_7_guided_science_workflows(page, tracker, 5000)
    assert "10 pipelines" in d7

    d8 = smoke.check_8_project_bundler_validate(page, tracker, 5000)
    assert "/api/project/validate HTTP 200" in d8
    assert "abcdef123456" in d8


def test_main_rejects_crlf_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CGS_AUTH_TOKEN", "bad\r\ntoken")
    with pytest.raises(ValueError, match="CR/LF"):
        smoke.main(["--url", "http://127.0.0.1:8790"])
