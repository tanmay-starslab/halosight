"""Unit and Playwright fixture tests for scripts/e2e_a11y_smoke.py."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path
from unittest import mock

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "e2e_a11y_smoke", Path(__file__).resolve().parents[1] / "e2e_a11y_smoke.py"
)
a11y = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(a11y)

FIXTURE_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>A11y Fixture</title>
<style>
  body { background: #171717; color: #ececec; font-family: sans-serif; }
  .ok-btn { height: 28px; background: #0369a1; color: #ffffff; border: 0; padding: 0 10px; }
  .bad-btn { height: 18px; background: #0284c7; color: #ffffff; border: 0; padding: 0 6px; }
  .narrow-btn { width: 16px; height: 28px; background: #0369a1; color: #ffffff; border: 0; padding: 0; }
  .bad-range { width: 100px; height: 16px; }
</style>
</head>
<body>
  <main>
    <button type="button" class="ok-btn">Accessible Button</button>
    <button type="button" class="bad-btn">Tiny Low Contrast</button>
    <button type="button" class="narrow-btn" aria-label="Narrow">x</button>
    <input type="range" class="bad-range" aria-label="Slider" />
  </main>
</body>
</html>
"""


def test_find_axe_js_resolves_or_raises(tmp_path: Path) -> None:
    missing = tmp_path / "missing.js"
    with pytest.raises(FileNotFoundError):
        a11y.find_axe_js(missing)
    present = tmp_path / "axe.min.js"
    present.write_text("// stub", encoding="utf-8")
    assert a11y.find_axe_js(present) == present


def test_computed_target_size_and_axe_contrast_flag_real_violations() -> None:
    sync_api = pytest.importorskip("playwright.sync_api")
    try:
        axe_path = a11y.find_axe_js()
    except FileNotFoundError:
        pytest.skip("offline axe-core bundle not installed")

    with sync_api.sync_playwright() as pw:
        try:
            browser = pw.chromium.launch()
        except Exception as exc:
            pytest.skip(f"chromium unavailable: {exc}")
        page = browser.new_page(viewport={"width": 1024, "height": 700})
        page.set_content(FIXTURE_HTML)
        cnt, issues = a11y.audit_surface(page, axe_path, "fixture")
        browser.close()

    assert cnt == 4
    assert any("target-size:" in i and "bad-btn" in i and "18.0px < 24px" in i for i in issues), issues
    assert any("target-size:" in i and "narrow-btn" in i and "width 16.0px < 24px" in i for i in issues), issues
    assert any("target-size:" in i and "bad-range" in i and "16.0px < 24px" in i for i in issues), issues
    assert any("axe:color-contrast" in i for i in issues), issues


def test_configure_context_routes_scopes_auth_to_exact_origin_and_aborts_offhost() -> None:
    routes: list[tuple[object, object]] = []

    class _FakeCtx:
        def route(self, pattern, handler):
            routes.append((pattern, handler))

    a11y.configure_context_routes(_FakeCtx(), "http://127.0.0.1:879", "secret-tok")
    assert len(routes) == 2
    auth_handler = routes[0][1]
    offhost_pred, offhost_handler = routes[1]

    # Exact origin receives Bearer token; port-prefix & subdomain-suffix do NOT.
    seen_continues = []

    class _FakeRoute:
        def __init__(self, url: str, headers: dict | None = None):
            self.request = types.SimpleNamespace(url=url, headers=headers or {})

        def continue_(self, **kwargs):
            seen_continues.append((self.request.url, kwargs))

        def abort(self):
            seen_continues.append((self.request.url, "ABORTED"))

    auth_handler(_FakeRoute("http://127.0.0.1:879/api/health"))
    auth_handler(_FakeRoute("http://127.0.0.1:8790/api/health"))
    auth_handler(_FakeRoute("https://example.com.evil.test/api/health"))
    assert seen_continues[0][1]["headers"]["Authorization"] == "Bearer secret-tok"
    assert seen_continues[1][1] == {}
    assert seen_continues[2][1] == {}

    # https://example.com base URL: same-origin is NOT aborted, .evil.test IS aborted, and auth does not leak.
    routes2: list[tuple[object, object]] = []

    class _FakeCtx2:
        def route(self, pattern, handler):
            routes2.append((pattern, handler))

    a11y.configure_context_routes(_FakeCtx2(), "https://example.com", "tok2")
    pred2 = routes2[1][0]
    assert callable(pred2)
    assert pred2("https://example.com/api/health") is False
    assert pred2("https://example.com.evil.test/api/health") is True
    seen2 = []

    class _FakeRoute2(_FakeRoute):
        def continue_(self, **kwargs):
            seen2.append((self.request.url, kwargs))

    routes2[0][1](_FakeRoute2("https://example.com/api/health"))
    routes2[0][1](_FakeRoute2("https://example.com.evil.test/api/health"))
    assert seen2[0][1]["headers"]["Authorization"] == "Bearer tok2"
    assert seen2[1][1] == {}


def test_set_theme_and_open_menu_cmd_fail_cleanly_without_dom_mutation() -> None:
    calls: list[str] = []

    class _FakeLoc:
        def __init__(self, name: str, visible: bool = True, count: int = 1):
            self._name = name
            self._visible = visible
            self._count = count
            self.first = self

        def count(self) -> int:
            return self._count

        def is_visible(self) -> bool:
            return self._visible

        def wait_for(self, **kwargs):
            calls.append(f"wait:{self._name}")

        def click(self, **kwargs):
            calls.append(f"click:{self._name}")

    class _FakePage:
        def __init__(self, theme_seq: list[str], rail_visible: bool = True):
            self._theme_seq = list(theme_seq)
            self._rail_visible = rail_visible

        def evaluate(self, script: str, arg=None):
            return self._theme_seq[0]

        def locator(self, sel: str):
            if "toggle-theme" in sel and "data-rail-util" in sel:
                return _FakeLoc("rail-theme", visible=self._rail_visible, count=1 if self._rail_visible else 0)
            return _FakeLoc(sel)

        def wait_for_function(self, expr: str, arg=None, timeout=None):
            calls.append(f"wait_theme:{arg}")
            if self._theme_seq[-1] != arg:
                raise TimeoutError("real UI toggle did not change data-theme")

        def wait_for_timeout(self, ms: int):
            calls.append(f"sleep:{ms}")

    # 1. Rail toggle succeeds when theme actually transitions
    p_ok = _FakePage(["dark", "light"], rail_visible=True)
    a11y.set_theme(p_ok, "light", 5000)
    assert "click:rail-theme" in calls
    assert "wait_theme:light" in calls

    # 2. Broken UI toggle fails cleanly instead of force-mutating data-theme
    calls.clear()
    p_broken = _FakePage(["dark", "dark"], rail_visible=False)
    with pytest.raises(TimeoutError, match="did not change data-theme"):
        a11y.set_theme(p_broken, "light", 5000)
    assert any("data-cmd=\"toggle-theme\"" in c for c in calls)

    # 3. open_menu_cmd handles both menu=None and menu="file"
    calls.clear()
    a11y.open_menu_cmd(p_ok, None, "open-labs-hub", 5000)
    assert "click:header.top-header button.menu-trigger[data-cmd=\"open-labs-hub\"]" in calls
    calls.clear()
    a11y.open_menu_cmd(p_ok, "file", "open-settings", 5000)
    assert "click:header.top-header button.menu-trigger[data-menu=\"file\"]" in calls
    assert "click:header.top-header .menu-dropdown[data-dropdown=\"file\"] button[data-cmd=\"open-settings\"]" in calls


def test_main_rejects_crlf_token_and_audits_3d_iframe(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    axe_file = tmp_path / "axe.min.js"
    axe_file.write_text("// stub", encoding="utf-8")

    # Rejects CR/LF in CGS_AUTH_TOKEN before launching browser
    monkeypatch.setenv("CGS_AUTH_TOKEN", "bad\r\ntoken")
    fake_pw_mod = types.ModuleType("playwright")
    fake_pw_sync = types.ModuleType("playwright.sync_api")
    fake_pw_sync.sync_playwright = lambda: None
    fake_pw_mod.sync_api = fake_pw_sync
    with mock.patch.dict(sys.modules, {"playwright": fake_pw_mod, "playwright.sync_api": fake_pw_sync}):
        with pytest.raises(ValueError, match="CR/LF"):
            a11y.main(["--url", "http://127.0.0.1:8790", "--axe-js", str(axe_file)])

    # Mock Playwright run audits workspace + iframe.local3d-iframe + modals
    monkeypatch.setenv("CGS_AUTH_TOKEN", "good-token")
    audited_labels: list[str] = []

    class _FakeLoc:
        def __init__(self, sel: str, iframe_present: bool = True):
            self._sel = sel
            self._iframe_present = iframe_present
            self.first = self

        def count(self) -> int:
            if "iframe.local3d-iframe" in self._sel:
                return 1 if self._iframe_present else 0
            return 1

        def is_visible(self) -> bool:
            return True

        def wait_for(self, **kwargs):
            return None

        def click(self, **kwargs):
            return None

        def focus(self):
            return None

        def element_handle(self):
            return types.SimpleNamespace(content_frame=lambda: _FakeFrame())

    class _FakeFrame:
        def wait_for_load_state(self, *a, **kw):
            return None

        def locator(self, sel: str):
            return _FakeLoc(sel)

        def wait_for_function(self, *a, **kw):
            return None

        def evaluate(self, *a, **kw):
            return "dark"

    class _FakePage:
        def __init__(self, iframe_present: bool = True):
            self._theme = "dark"
            self._iframe_present = iframe_present
            self.keyboard = types.SimpleNamespace(press=lambda k: None)

        def set_default_timeout(self, ms: int):
            return None

        def close(self):
            return None

        def goto(self, *a, **kw):
            return None

        def set_viewport_size(self, vp):
            return None

        def wait_for_timeout(self, ms):
            return None

        def wait_for_function(self, *a, **kw):
            return None

        def evaluate(self, script: str, arg=None):
            return self._theme

        def locator(self, sel: str):
            if "toggle-theme" in sel:
                self._theme = "light" if self._theme == "dark" else "dark"
            return _FakeLoc(sel, iframe_present=self._iframe_present)

    def _fake_audit(target, axe_path, label, scope_selector=None):
        audited_labels.append(label)
        return 3, []

    def _make_pw(iframe_present: bool):
        page_obj = _FakePage(iframe_present=iframe_present)
        ctx = types.SimpleNamespace(
            route=lambda *a, **kw: None,
            add_init_script=lambda *a, **kw: None,
            new_page=lambda: page_obj,
            close=lambda: None,
        )
        browser = types.SimpleNamespace(new_context=lambda **kw: ctx, close=lambda: None)
        pw = types.SimpleNamespace(chromium=types.SimpleNamespace(launch=lambda **kw: browser))

        class _Mgr:
            def __enter__(self):
                return pw

            def __exit__(self, *exc):
                return False

        return _Mgr

    fake_pw_sync.sync_playwright = _make_pw(True)
    with mock.patch.dict(sys.modules, {"playwright": fake_pw_mod, "playwright.sync_api": fake_pw_sync}), mock.patch.object(
        a11y, "audit_surface", side_effect=_fake_audit
    ):
        rc = a11y.main(["--url", "http://127.0.0.1:8790", "--axe-js", str(axe_file)])
    assert rc == 0
    assert "iframe3d:desktop:dark" in audited_labels
    assert "iframe3d:desktop:light" in audited_labels
    assert "docs:desktop:dark" in audited_labels
    assert "docs:mobile:dark" in audited_labels
    assert "docs:desktop:light" in audited_labels
    assert "docs:mobile:light" in audited_labels

    # Missing iframe.local3d-iframe must fail rather than silently skip
    audited_labels.clear()
    fake_pw_sync.sync_playwright = _make_pw(False)
    with mock.patch.dict(sys.modules, {"playwright": fake_pw_mod, "playwright.sync_api": fake_pw_sync}), mock.patch.object(
        a11y, "audit_surface", side_effect=_fake_audit
    ):
        rc_missing = a11y.main(["--url", "http://127.0.0.1:8790", "--axe-js", str(axe_file)])
    assert rc_missing == 1
