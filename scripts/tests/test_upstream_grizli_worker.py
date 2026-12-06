"""Tests for `scripts/upstream_grizli_worker.py` and grizli 1.14.3 API signature parity.

Verifies:
  1. `run_upstream_grizli` invokes `multifit.MultiBeam`, `utils.load_templates`,
     `mb.fit_redshift`, and `mb.template_at_z` and returns `engine_mode = "upstream"`,
     `zbest`, normalized `pz_grid`, and line fluxes in `1e-17 erg s^-1 cm^-2`.
  2. Non-`.beams.fits` and missing paths are rejected cleanly.
  3. Every exported grizli call across:
       - `scripts/upstream_grizli_worker.py`
       - `crates/cgs-core/src/grizli_toolkit.rs` (`build_run_grizli_py`)
       - `ui/src/lib/toolkitRegistry.ts` (`case 'grizli'`)
     binds cleanly against real `grizli` via `inspect.signature(...).bind(...)`.
     When `CGS_REQUIRE_GRIZLI=1` (as in the CI `grizli-signature-check` job),
     missing `grizli` fails instead of skipping.
"""

from __future__ import annotations

import ast
import inspect
import os
import re
import sys
import types
from pathlib import Path
from typing import Dict, List, Tuple

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import upstream_grizli_worker as worker  # noqa: E402


def _extract_calls(src: str) -> List[Tuple[str, List[str], int]]:
    """Return `(dotted_callee, kwarg_names, n_positional)` for attribute calls in Python source."""
    calls: List[Tuple[str, List[str], int]] = []
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            parts: List[str] = []
            func = node.func
            while isinstance(func, ast.Attribute):
                parts.append(func.attr)
                func = func.value
            if isinstance(func, ast.Name):
                parts.append(func.id)
            calls.append(
                (
                    ".".join(reversed(parts)),
                    [kw.arg for kw in node.keywords if kw.arg is not None],
                    len(node.args),
                )
            )
    return calls


def _rust_exported_grizli_script() -> str:
    src = (REPO_ROOT / "crates" / "cgs-core" / "src" / "grizli_toolkit.rs").read_text(encoding="utf-8")
    m = re.search(r'r#"(#!/usr/bin/env python3.*?)"#', src, re.DOTALL)
    assert m is not None, "Could not locate build_run_grizli_py template in grizli_toolkit.rs"
    tmpl = m.group(1)
    # Substitute Rust format placeholders with valid Python literals.
    return (
        tmpl.replace("{{", "{")
        .replace("}}", "}")
        .replace("{preset}", "niriss_glass_z185")
        .replace("{disp}", "JWST NIRISS GR150R")
        .replace("{wmin:.3}", "0.800")
        .replace("{wmax:.3}", "2.220")
        .replace("{r:.0}", "150")
        .replace("{pa_list}", "0.0, 90.0")
        .replace("{z_true:.4}", "1.8500")
        .replace("{z_text}", "z_MAP = 1.8500")
        .replace("{z_min:.3}", "0.400")
        .replace("{z_max:.3}", "3.600")
    )


def _ui_registry_grizli_script() -> str:
    src = (REPO_ROOT / "ui" / "src" / "lib" / "toolkitRegistry.ts").read_text(encoding="utf-8")
    m = re.search(r"case 'grizli':\s*return \[(.*?)\]\.join\('\\n'\);", src, re.DOTALL)
    assert m is not None, "Could not locate case 'grizli' in toolkitRegistry.ts"
    lines = re.findall(r"`([^`]*)`", m.group(1))
    rendered = "\n".join(lines)
    rendered = re.sub(r"\$\{[^}]+\}", "1.85", rendered)
    return rendered


def test_upstream_grizli_worker_runs_multibeam_and_returns_upstream_payload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    beams_file = tmp_path / "glass_00001.beams.fits"
    beams_file.write_bytes(b"SIMPLE  =                    T")

    recorded: Dict[str, object] = {}

    class FakeMultiBeam:
        def __init__(self, beams_path: str, fcontam: float = 0.0, psf: bool = False, min_sens: float = 0.0) -> None:
            recorded["init"] = (beams_path, fcontam, psf, min_sens)
            self.grisms = ["GR150R", "GR150C"]
            self.N = 2

        def fit_redshift(
            self,
            zr: List[float],
            dz: List[float],
            prior: object,
            fitter: str,
            templates: object,
            make_figure: bool,
        ) -> Tuple[Dict[str, object], None]:
            recorded["fit_redshift"] = (zr, dz, fitter, make_figure)
            return (
                {
                    "zgrid": [1.84, 1.85, 1.86],
                    "chi2": [430.0, 412.0, 434.0],
                    "zbest": 1.85,
                    "z_risk": 1.85,
                    "min_risk": 0.0005,
                },
                None,
            )

        def template_at_z(self, z: float, templates: object, fitter: str) -> Dict[str, object]:
            recorded["template_at_z"] = (z, fitter)
            return {
                "cfit": {
                    "line Ha": (1.45e-16, 1.2e-17),
                    "line OIII": (1.80e-16, 1.5e-17),
                    "line OII": (8.5e-17, 1.1e-17),
                }
            }

    fake_grizli = types.ModuleType("grizli")
    fake_grizli.__version__ = "1.14.3"  # type: ignore[attr-defined]
    fake_multifit = types.ModuleType("grizli.multifit")
    fake_multifit.MultiBeam = FakeMultiBeam  # type: ignore[attr-defined]
    fake_utils = types.ModuleType("grizli.utils")
    fake_utils.load_templates = lambda **kwargs: {"kwargs": kwargs}  # type: ignore[attr-defined]
    fake_grizli.multifit = fake_multifit  # type: ignore[attr-defined]
    fake_grizli.utils = fake_utils  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "grizli", fake_grizli)
    monkeypatch.setitem(sys.modules, "grizli.multifit", fake_multifit)
    monkeypatch.setitem(sys.modules, "grizli.utils", fake_utils)

    out = worker.run_upstream_grizli(
        {"beams_fits_path": str(beams_file), "z_min": 0.4, "z_max": 3.6}
    )
    assert out["engine_mode"] == "upstream"
    assert out["grizli_version"] == "1.14.3"
    assert out["zbest"] == pytest.approx(1.85)
    assert len(out["pz_grid"]) == 3
    # Trapezoid-normalized pdf integrates to 1.
    pts = out["pz_grid"]
    area = sum(
        0.5 * (pts[i]["pdf"] + pts[i - 1]["pdf"]) * (pts[i]["z"] - pts[i - 1]["z"])
        for i in range(1, len(pts))
    )
    assert area == pytest.approx(1.0, abs=1e-9)
    fluxes = {lf["line_id"]: lf for lf in out["line_fluxes"]}
    assert fluxes["Halpha"]["flux_1e17"] == pytest.approx(14.5)
    assert fluxes["OIII_5007"]["flux_1e17"] == pytest.approx(18.0)
    assert fluxes["OII_3727"]["flux_1e17"] == pytest.approx(8.5)
    assert recorded["fit_redshift"] == ([0.4, 3.6], [0.004, 0.0005], "nnls", False)


def test_upstream_grizli_worker_rejects_non_beams_paths(tmp_path: Path) -> None:
    bad_file = tmp_path / "spectrum.fits"
    bad_file.write_bytes(b"SIMPLE  =                    T")
    with pytest.raises(ValueError, match=r"\*\.beams\.fits"):
        worker.run_upstream_grizli({"beams_fits_path": str(bad_file)})
    with pytest.raises(FileNotFoundError):
        worker.run_upstream_grizli({"beams_fits_path": str(tmp_path / "missing.beams.fits")})


def test_all_exported_grizli_calls_bind_real_inspect_signature() -> None:
    worker_src = (SCRIPTS_DIR / "upstream_grizli_worker.py").read_text(encoding="utf-8")
    rust_script = _rust_exported_grizli_script()
    ui_script = _ui_registry_grizli_script()

    sources = {
        "upstream_grizli_worker.py": _extract_calls(worker_src),
        "grizli_toolkit.rs:build_run_grizli_py": _extract_calls(rust_script),
        "toolkitRegistry.ts:grizli": _extract_calls(ui_script),
    }
    # Sanity: every source must contain MultiBeam, load_templates, and fit_redshift calls.
    for label, calls in sources.items():
        names = {c[0] for c in calls}
        assert {"multifit.MultiBeam", "utils.load_templates", "mb.fit_redshift"} <= names, (
            f"{label} missing expected grizli calls: {names}"
        )

    require_real = os.environ.get("CGS_REQUIRE_GRIZLI", "").strip() == "1"
    if require_real:
        import grizli  # type: ignore[import-not-found]
    else:
        grizli = pytest.importorskip("grizli")

    from grizli import fitting, multifit, utils  # type: ignore[import-not-found]

    signatures = {
        "multifit.MultiBeam": inspect.signature(multifit.MultiBeam.__init__),
        "utils.load_templates": inspect.signature(utils.load_templates),
        "mb.fit_redshift": inspect.signature(multifit.MultiBeam.fit_redshift),
        "mb.template_at_z": inspect.signature(multifit.MultiBeam.template_at_z),
        "fitting.run_all": inspect.signature(fitting.run_all),
    }

    bound_count = 0
    for label, calls in sources.items():
        for callee, kw_names, n_pos in calls:
            if callee not in signatures:
                continue
            sig = signatures[callee]
            n_self = 1 if "self" in sig.parameters else 0
            pos_args = [None] * (n_pos + n_self)
            kw_args = {k: None for k in kw_names}
            try:
                sig.bind(*pos_args, **kw_args)
            except TypeError as exc:  # pragma: no cover
                pytest.fail(
                    f"{label}: call `{callee}` (npos={n_pos}, kwargs={kw_names}) "
                    f"failed inspect.signature bind against grizli {grizli.__version__}: {exc}"
                )
            bound_count += 1

    assert bound_count >= 10, f"Expected >= 10 bound grizli calls, got {bound_count}"
