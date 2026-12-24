"""CI-safe checks of upstream_lab_worker.py and compare_lab_values.py: no astronomy package is needed.

The values themselves are compared with direct package calls in crates/cgs-server/tests/labs_show_package_values.rs.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS = Path(__file__).resolve().parents[1]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run(stdin: str) -> dict:
    out = subprocess.run([sys.executable, str(SCRIPTS / "upstream_lab_worker.py")], input=stdin, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


@pytest.mark.parametrize("stdin", ["", "[]", '{"lab": "nope", "input": {}}', '{"lab": "halox"}', '{"lab": "halox", "input": {"redshift": NaN}}'])
def test_bad_requests_are_a_preview_with_a_reason(stdin: str) -> None:
    out = _run(stdin)
    assert out["ok"] is False
    assert out["engine_mode"] == "builtin_preview"
    assert out["error"]


def test_a_value_that_is_not_finite_is_never_shown(monkeypatch: pytest.MonkeyPatch) -> None:
    w = _load("upstream_lab_worker")
    answer = {"package": "x", "version": "1", "display": {"orbit": [{"x": 1.0}, {"x": float("nan")}]}, "builtin": {}, "conventions": {}}
    monkeypatch.setitem(w.LABS, "halox", lambda _: answer)
    with pytest.raises(ValueError, match=r"orbit\.1\.x"):
        w.run({"lab": "halox", "input": {}})
    answer["display"]["orbit"].pop()
    assert w.run({"lab": "halox", "input": {}})["engine_mode"] == "upstream"


def test_orbit_geometry_of_a_circle() -> None:
    w = _load("upstream_lab_worker")
    t = np.linspace(0, 1, 101)
    ph = 2 * np.pi * t
    q, p = np.array([8 * np.cos(ph), 8 * np.sin(ph), 0 * t]), np.array([-220 * np.sin(ph), 220 * np.cos(ph), 0 * t])
    rows, geom = w._orbit_geometry(t, q, p, np.full(101, -5e4), omega_b=40.0)
    assert geom["r_peri_kpc"] == pytest.approx(8) and geom["eccentricity"] == pytest.approx(0, abs=1e-12)
    assert rows[7]["lz_kpc_kms"] == pytest.approx(1760)
    assert geom["jacobi_initial_kms2"] == pytest.approx(-5e4 - 40 * 1760)
    assert geom["is_bound"] is True


def test_built_in_numbers_must_be_declared() -> None:
    c = _load("compare_lab_values")
    preview = {"summary": {"bias": 2.0, "c": 5.0}, "tree": [{"m": 1.0}, {"m": 2.0}], "request": {"h": 0.7}}
    answer = {"summary": {"bias": 2.1, "c": 5.0}, "tree": [{"m": 1.0}, {"m": 2.0}], "request": {"h": 0.7}, "builtin_quantities": {"tree": "merger tree"}}
    assert c.unlabelled(answer, preview) == ["summary.c"]
    answer["builtin_quantities"]["summary.c"] = "concentration"
    assert c.unlabelled(answer, preview) == []


def test_every_lab_of_the_worker_has_a_direct_comparison() -> None:
    assert set(_load("upstream_lab_worker").LABS) <= set(_load("compare_lab_values").LABS)
