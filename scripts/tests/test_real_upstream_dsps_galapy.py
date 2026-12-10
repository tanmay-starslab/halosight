#!/usr/bin/env python3
"""Acceptance: the real upstream dsps and galapy-fit packages run end to end.

Needs the packages plus their data, so each test skips with the reason when they are absent:
  dsps:   the `jax` managed env (or any Python with dsps) and the SSP file
          ssp_data_fsps_v3.2_lgmet_age.h5 (CGS_DSPS_SSP_FILE or DSPS_DRN).
  galapy: the `sed` managed env (or any Python with galapy-fit) and its database
          (`galapy-download-database`, stored under ~/.galapy).
Point CGS_ACCEPT_DSPS_PYTHON / CGS_ACCEPT_GALAPY_PYTHON at other interpreters if needed.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
SSP = "ssp_data_fsps_v3.2_lgmet_age.h5"
POINTS = [
    {"label": "g", "wave_um": 0.4686, "flux_ujy": 5.0, "err_ujy": 0.4},
    {"label": "r", "wave_um": 0.6166, "flux_ujy": 8.0, "err_ujy": 0.6},
    {"label": "i", "wave_um": 0.748, "flux_ujy": 10.0, "err_ujy": 0.8},
    {"label": "z", "wave_um": 0.8932, "flux_ujy": 11.0, "err_ujy": 0.9},
    {"label": "F150W", "wave_um": 1.501, "flux_ujy": 14.0, "err_ujy": 1.1},
]
PRIORS = {
    "z": [0.3, 1.0], "log_mstar": [7.0, 12.5], "av_mag": [0.0, 4.0],
    "log_age_gyr": [-1.5, 1.1], "log_z_zsun": [-2.0, 0.4],
}


def _py(var: str) -> str:
    return os.environ.get(var) or sys.executable


def _probe(python: str, code: str) -> str | None:
    """None when `code` runs cleanly under `python`, else the reason."""
    p = subprocess.run([python, "-c", code], capture_output=True, text=True, timeout=300)
    return None if p.returncode == 0 else (p.stderr.strip().splitlines() or ["failed"])[-1]


def _run(python: str, script: str, payload: dict, *args: str, timeout: int = 900) -> dict:
    p = subprocess.run(
        [python, str(SCRIPTS / script), *args], input=json.dumps(payload),
        capture_output=True, text=True, timeout=timeout, check=False,
    )
    assert p.returncode == 0, p.stderr[-800:]
    return json.loads(p.stdout)


def _ssp_file() -> str | None:
    for c in (os.environ.get("CGS_DSPS_SSP_FILE"), os.path.join(os.environ.get("DSPS_DRN", ""), SSP)):
        if c and os.path.isfile(c):
            return c
    return None


@pytest.fixture(scope="module")
def dsps_py() -> str:
    py = _py("CGS_ACCEPT_DSPS_PYTHON")
    why = _probe(py, "import dsps, jax")
    if why:
        pytest.skip(f"real dsps/jax not importable in {py}: {why}")
    if _ssp_file() is None:
        pytest.skip(f"DSPS SSP templates ({SSP}) not found: set CGS_DSPS_SSP_FILE or DSPS_DRN")
    return py


@pytest.fixture(scope="module")
def galapy_py() -> str:
    py = _py("CGS_ACCEPT_GALAPY_PYTHON")
    why = _probe(py, "from galapy.Galaxy import GXY; GXY(age=1e9, redshift=1.0)")
    if why:
        pytest.skip(f"real galapy-fit not usable in {py} (package or database missing): {why}")
    return py


def test_dsps_toolkit_runs_real_sps(dsps_py: str) -> None:
    t = [0.1 + 0.13 * i for i in range(60)]
    out = _run(dsps_py, "upstream_dsps_worker.py", {
        "redshift": 0.5, "a_v": 0.3, "dust_law": "calzetti", "lg_z_solar": -0.2,
        "sfh_t_gyr": t, "sfh_sfr_msun_yr": [20.0 * 2.718281828 ** (-x / 3.0) for x in t],
    })
    assert out["ok"] and out["engine_mode"] == "upstream"
    assert out["upstream_scope"] == "sps", out.get("sps_note")
    sed = out["sed_samples"]
    assert len(sed) >= 100
    # Dust only dims, and a ~1e11 Msun galaxy has L_nu(V) near 1e29 erg/s/Hz.
    assert all(s["log10_lnu_attenuated"] <= s["log10_lnu_intrinsic"] for s in sed)
    v = min(sed, key=lambda s: abs(s["wave_rest_a"] - 5500.0))
    assert 28.0 < v["log10_lnu_intrinsic"] < 31.0


def test_dsps_workbench_runs_real_upstream(dsps_py: str) -> None:
    env_ssp = _ssp_file()
    assert env_ssp
    os.environ["CGS_DSPS_SSP_FILE"] = env_ssp
    out = _run(dsps_py, "upstream_sed_worker.py", {
        "engine": "dsps", "sampler": "auto", "data_kind": "photometry", "n_walkers": 12,
        "n_steps": 20, "seed": 1, "points": POINTS, "priors": PRIORS,
    }, "--mode", "run")
    assert out["engine_mode"] == "upstream", out.get("fallback_reason")
    assert out["fallback_reason"] is None and out["n_points"] == 5


def test_galapy_toolkit_runs_real_gxy(galapy_py: str) -> None:
    out = _run(galapy_py, "upstream_galapy_worker.py", {"redshift": 1.0, "sfh_kind": "in_situ"})
    assert out["ok"] and out["engine_mode"] == "upstream"
    assert out["execution_path"] == "galapy.Galaxy.GXY"
    assert len(out["sed_samples"]) >= 100 and max(s["fnu_mjy"] for s in out["sed_samples"]) > 0
    # galapy's tabulated Planck18 D_L(z=1) is 6.79 Gpc.
    assert out["luminosity_distance_mpc"] == pytest.approx(6791.0, rel=0.01)


def test_galapy_workbench_runs_real_upstream(galapy_py: str) -> None:
    out = _run(galapy_py, "upstream_sed_worker.py", {
        "engine": "galapy", "sampler": "auto", "data_kind": "photometry", "n_walkers": 12,
        "n_steps": 20, "seed": 1, "points": POINTS, "priors": PRIORS,
    }, "--mode", "run")
    assert out["engine_mode"] == "upstream", out.get("fallback_reason")
    assert out["fallback_reason"] is None and "GalaPy" in out["provenance_note"]
