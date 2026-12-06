"""Unit and Playwright fixture tests for scripts/e2e_a11y_smoke.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path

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
