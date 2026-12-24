"""Tests for scripts/upstream_ppxf_worker.py."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER = REPO_ROOT / "scripts" / "upstream_ppxf_worker.py"


def _load_worker_module():
    spec = importlib.util.spec_from_file_location("upstream_ppxf_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_worker_rejects_nonpositive_flux_err_or_short_input() -> None:
    proc = subprocess.run(
        [sys.executable, str(WORKER)],
        input=json.dumps({
            "wavelength_a": [4000.0 + i for i in range(40)],
            "flux": [1.0] * 40,
            "flux_err": [0.0] * 40,
        }),
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode != 0
    payload = json.loads(proc.stdout)
    assert "error" in payload


def test_worker_runs_real_upstream_ppxf_and_is_cgs_scale_invariant() -> None:
    pytest.importorskip("ppxf")
    wave = np.linspace(3700.0, 6800.0, 1200)
    x = wave / 5000.0
    v_true = 110.0
    shift = 1.0 + v_true / 299_792.458
    cont = (
        x**0.15
        * (1.0 - 0.35 * np.exp(-0.5 * ((wave - 5175.4 * shift) / 4.2) ** 2))
        * (1.0 - 0.45 * np.exp(-0.5 * ((wave - 3933.66 * shift) / 3.8) ** 2))
    )
    em = 0.9 * np.exp(-0.5 * ((wave - 6562.82 * shift) / 3.5) ** 2)
    flux = cont + em
    err = np.full_like(flux, 0.02)

    p_norm = {
        "wavelength_a": wave.tolist(),
        "flux": flux.tolist(),
        "flux_err": err.tolist(),
        "velscale_kms": 65.0,
        "degree": 2,
        "mdegree": 2,
        "fit_gas": True,
        "tie_gas_kinematics": False,
        "fit_moments_4": True,
    }
    p_cgs = {
        **p_norm,
        "flux": (flux * 1e-17).tolist(),
        "flux_err": (err * 1e-17).tolist(),
    }

    mod = _load_worker_module()
    r1 = mod.run_upstream_ppxf(p_norm)
    r2 = mod.run_upstream_ppxf(p_cgs)

    assert r1["engine_mode"] == "upstream"
    assert r1["engine_label"].startswith("Upstream pPXF ")
    assert r1["upstream_version"]
    assert abs(r1["stellar"]["v_kms"] - r2["stellar"]["v_kms"]) < 1e-6
    assert abs(r1["gas"]["v_kms"] - v_true) < 10.0
    assert abs(r1["chi2"] - r2["chi2"]) < 1e-6
    assert len(r1["emission_lines"]) > 0
    for l1, l2 in zip(r1["emission_lines"], r2["emission_lines"]):
        assert abs(l1["equivalent_width_a"] - l2["equivalent_width_a"]) < 1e-6
        assert l2["integrated_flux"] == pytest.approx(l1["integrated_flux"] * 1e-17, rel=1e-6, abs=1e-24)
