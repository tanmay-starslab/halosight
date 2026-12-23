"""Static selector & drawer-tab contract tests for scripts/qa_visual_suite.py."""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
QA_SCRIPT = REPO_ROOT / "scripts" / "qa_visual_suite.py"


@lru_cache
def _prod_ui_and_portal_corpus() -> tuple[str, str]:
    ui_texts: list[str] = []
    for p in (REPO_ROOT / "ui" / "src").rglob("*"):
        if not p.is_file() or "__tests__" in p.parts or p.name.endswith(".test.ts"):
            continue
        if p.name == "ToolkitPopoutView.ts":
            continue
        ui_texts.append(p.read_text(encoding="utf-8", errors="replace"))

    portal_texts: list[str] = []
    for p in (REPO_ROOT / "portals").rglob("*"):
        if not p.is_file() or "__tests__" in p.parts or p.suffix not in (".html", ".js", ".css"):
            continue
        portal_texts.append(p.read_text(encoding="utf-8", errors="replace"))
    return "\n".join(ui_texts), "\n".join(portal_texts)


def test_qa_visual_suite_has_no_rotted_workbench_selectors() -> None:
    src = QA_SCRIPT.read_text(encoding="utf-8")
    code = src[src.find("from __future__") :]

    rotted = (
        "[data-action='toggle-theme']",
        '[data-action="toggle-theme"]',
        "[data-action='open-help']",
        '[data-action="open-help"]',
        "[data-action='open-update']",
        '[data-action="open-update"]',
        "[data-action='open-hdf5']",
        '[data-action="open-hdf5"]',
        ".header-right [data-cmd='open-hdf5']",
        "[data-action='collapse']",
        '[data-action="collapse"]',
    )
    for sel in rotted:
        assert sel not in code, f"Rotted selector {sel!r} still present in scripts/qa_visual_suite.py"


def test_qa_visual_suite_action_cmd_rail_selectors_exist_in_prod_ui() -> None:
    src = QA_SCRIPT.read_text(encoding="utf-8")
    code = src[src.find("from __future__") :]
    ui_corpus, portal_corpus = _prod_ui_and_portal_corpus()
    combined = ui_corpus + "\n" + portal_corpus

    # Fallback union selectors where an alternative legacy token is paired with a live selector
    allowed_legacy_fallbacks = {"close-export"}

    for attr in ("data-action", "data-cmd", "data-rail-util"):
        values = sorted(set(re.findall(rf"""{attr}=['"]([^'"]+)['"]""", code)))
        assert values, f"Expected {attr} selectors in scripts/qa_visual_suite.py"
        for val in values:
            if val in allowed_legacy_fallbacks or "{" in val:
                continue
            present = (
                f'{attr}="{val}"' in combined
                or f"{attr}='{val}'" in combined
                or f"{attr}={val}" in combined
            )
            assert present, f"{attr}={val!r} in scripts/qa_visual_suite.py not found in ui/src or portals"


def test_qa_visual_suite_3d_drawer_steps_select_required_tabs() -> None:
    src = QA_SCRIPT.read_text(encoding="utf-8")

    def _fn_body(name: str) -> str:
        start = src.index(f"def {name}(")
        next_def = src.find("\n                    def ", start + 1)
        return src[start : next_def if next_def != -1 else len(src)]

    cloudy_sb = _fn_body("_step_cloudy_sb")
    assert 'select_v3d_drawer_tab(frame, "render"' in cloudy_sb

    thor = _fn_body("_step_thor_depth_ortho_autorange")
    assert 'select_v3d_drawer_tab(frame, "camera"' in thor
    assert 'select_v3d_drawer_tab(frame, "field"' in thor
    assert thor.index('select_v3d_drawer_tab(frame, "camera"') < thor.index('frame.locator("[data-v3d-proj=\'ortho\']")')
    assert thor.index('select_v3d_drawer_tab(frame, "field"') < thor.index('frame.locator("[data-v3d-range-sigmaclip]")')

    voronoi = _fn_body("_step_voronoi_superres_3d_overlay")
    assert 'select_v3d_drawer_tab(frame, "render"' in voronoi

    parttypes = _fn_body("_step_parttypes_dm_smbh_3d_layers")
    assert 'select_v3d_drawer_tab(frame, "overlays"' in parttypes
    assert parttypes.index('select_v3d_drawer_tab(frame, "overlays"') < parttypes.index("[data-v3d-layer='dm']")


@pytest.mark.parametrize("script", ["qa_visual_suite.py", "tooltip_sweep.py", "e2e_hud_layout.py"])
def test_3d_panel_selectors_of_browser_scripts_exist(script: str) -> None:
    """Ids and data-v3d-* attributes that a browser script names must still be set somewhere in the app or portals."""
    code = (REPO_ROOT / "scripts" / script).read_text(encoding="utf-8")
    names = set(re.findall(r"""(?:#|getElementById\(['"])((?:v3d?|pill)-[a-z][\w-]*\w)(?![\w{-])""", code))
    names |= set(re.findall(r"data-v3d-[\w-]*\w", code))
    assert names, script
    corpus = "\n".join(_prod_ui_and_portal_corpus())
    # Both are probed as "absent": the removed bottom bar, and an optional reset button.
    gone = {n for n in names if not re.search(rf"(?<![\w-]){re.escape(n)}(?![\w-])", corpus)} - {"v3d-bottom-bar", "data-v3d-depth-reset"}
    assert not gone, f"scripts/{script} selects 3D panel elements that no longer exist: {sorted(gone)}"
