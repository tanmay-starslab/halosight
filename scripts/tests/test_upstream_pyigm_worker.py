"""Unit & contract tests for scripts/upstream_cosmo_igm_worker.py::run_pyigm."""

from __future__ import annotations

import importlib.util
import json
import math
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = REPO_ROOT / "scripts" / "upstream_cosmo_igm_worker.py"


def _load_worker() -> Any:
    spec = importlib.util.spec_from_file_location("upstream_cosmo_igm_worker", WORKER_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _install_fake_pyigm(monkeypatch: pytest.MonkeyPatch) -> None:
    """Install a lightweight fake `pyigm.fN.fnmodel.FNModel` into sys.modules."""
    pyigm_mod = types.ModuleType("pyigm")
    pyigm_mod.__version__ = "0.1.dev0"
    fn_pkg = types.ModuleType("pyigm.fN")
    fnmodel_mod = types.ModuleType("pyigm.fN.fnmodel")

    class FakeFNModel:
        def __init__(self, model_type: str = "Hspline") -> None:
            self.model_type = model_type

        @classmethod
        def default_model(cls, use_mcmc: bool = False) -> "FakeFNModel":
            return cls("Hspline")

        def evaluate(self, logN: Any, z: float) -> Any:
            arr = np.asarray(logN, dtype=float)
            # Physically realistic Prochaska+14-like slope anchored near logN=17.2 -> -18.30
            vals = -18.30 - 1.50 * (arr - 17.2) + 0.5 * math.log10((1.0 + z) / 3.4)
            return float(vals) if arr.ndim == 0 else vals

        def calculate_lox(self, z: float, logNmin: float, logNmax: float = 22.0) -> float:
            grid = np.linspace(logNmin, logNmax, 41)
            lf = self.evaluate(grid, z)
            trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
            return float(trapz(math.log(10.0) * (10.0 ** (lf + grid)), grid))

    fnmodel_mod.FNModel = FakeFNModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pyigm", pyigm_mod)
    monkeypatch.setitem(sys.modules, "pyigm.fN", fn_pkg)
    monkeypatch.setitem(sys.modules, "pyigm.fN.fnmodel", fnmodel_mod)


@pytest.mark.parametrize("cddf_model", ["prochaska2014", "inoue2014", "double_power_law"])
def test_run_pyigm_honors_cddf_model_grids_and_cgm_params(
    monkeypatch: pytest.MonkeyPatch, cddf_model: str
) -> None:
    _install_fake_pyigm(monkeypatch)
    worker = _load_worker()

    res = worker.run_pyigm(
        {
            "cddf_model": cddf_model,
            "redshift": 3.0,
            "log_nhi_min": 13.0,
            "log_nhi_max": 21.5,
            "n_cddf_bins": 45,
            "gamma_z": 1.8,
            "dpl_log_n_star": 20.4,
            "dpl_beta_1": 1.25,
            "dpl_beta_2": 2.65,
            "z_min": 0.5,
            "z_max": 5.0,
            "n_z_bins": 20,
            "r_vir_kpc": 210.0,
            "log_mstar": 10.6,
            "log_nhi_threshold": 15.0,
            "galaxy_population": "quiescent",
            "n_cgm_bins": 18,
        }
    )

    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["package"] == "pyigm"
    assert res["cddf_model"] == cddf_model
    assert len(res["cddf_curve"]) == 45
    assert len(res["cddf_sample"]) == 45
    assert len(res["incidence_curve"]) == 20
    assert len(res["cgm_profile"]) == 18

    summary = res["summary"]
    for key in (
        "redshift",
        "dx_dz",
        "l_z_plls",
        "l_z_lls",
        "l_z_dla",
        "l_x_lls",
        "l_x_dla",
        "omega_hi_1e3",
        "lambda_mfp_w14_pmpc",
        "lambda_mfp_cddf_pmpc",
        "cgm_fc_at_0p5_rvir",
        "cgm_fc_at_1p0_rvir",
        "cgm_r50_rvir",
        "log_f_nx_at_lls",
        "log_f_nx_at_dla",
    ):
        assert key in summary, f"missing summary key {key}"
        assert math.isfinite(float(summary[key])), f"non-finite summary[{key}]"

    # CGM radius scaling must honor r_vir_kpc = 210
    assert abs(res["cgm_profile"][-1]["r_kpc"] - 2.0 * 210.0) < 1e-6


def test_run_pyigm_evaluates_uploaded_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_fake_pyigm(monkeypatch)
    worker = _load_worker()

    res = worker.run_pyigm(
        {
            "cddf_model": "prochaska2014",
            "redshift": 2.4,
            "r_vir_kpc": 200.0,
            "log_nhi_threshold": 15.0,
            "uploaded_rows": [
                {"log_nhi": 17.5, "log_f_nx": -18.5, "z": 2.4, "r_kpc": 80.0},
                {"logN": 14.2, "redshift": 2.2, "r_over_rvir": 0.9},
                {"NHI": 1.0e21, "r_kpc": 40.0},
            ],
        }
    )

    assert res["summary"]["uploaded_evaluated"] == 3
    assert abs(res["summary"]["uploaded_covering_fraction"] - (2.0 / 3.0)) < 1e-9
    rows = res["uploaded_results"]
    assert len(rows) == 3
    assert rows[0]["regime"] == "lls"
    assert rows[0]["above_threshold"] is True
    assert "residual_log_f_nx" in rows[0]
    assert abs(rows[0]["r_over_rvir"] - 0.4) < 1e-9
    assert rows[1]["above_threshold"] is False
    assert rows[2]["regime"] == "dla"
    assert abs(rows[2]["log_nhi"] - 21.0) < 1e-9


def test_run_pyigm_missing_package_fails_honestly() -> None:
    """When pyigm is not installed, worker exits non-zero with engine_mode=analytical_preview."""
    if importlib.util.find_spec("pyigm") is not None:
        pytest.skip("pyigm is installed in this interpreter")
    proc = subprocess.run(
        [sys.executable, str(WORKER_PATH), "--toolkit", "pyigm"],
        input=json.dumps({"cddf_model": "prochaska2014", "redshift": 2.4}),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode != 0
    payload = json.loads(proc.stdout)
    assert payload["ok"] is False
    assert payload["engine_mode"] == "analytical_preview"
    assert "pyigm" in payload["error"].lower()


def test_run_pyigm_rejects_invalid_bounds_and_handles_string_bool_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    """run_pyigm validates numeric bounds and safely parses string/bool values in uploaded_rows."""
    _install_fake_pyigm(monkeypatch)
    worker = _load_worker()

    with pytest.raises(SystemExit):
        worker.run_pyigm({"redshift": 99.0})
    with pytest.raises(SystemExit):
        worker.run_pyigm({"log_nhi_min": 20.0, "log_nhi_max": 20.1})
    with pytest.raises(SystemExit):
        worker.run_pyigm({"dpl_beta_1": 2.5, "dpl_beta_2": 2.0})
    with pytest.raises(SystemExit):
        worker.run_pyigm({"z_min": 3.0, "z_max": 2.0})

    res = worker.run_pyigm(
        {
            "redshift": 2.4,
            "uploaded_rows": [
                {"log_nhi": "17.8", "z": "2.4", "r_over_rvir": "0.5"},
                {"log_nhi": True, "z": False},
            ],
        }
    )
    assert res["ok"] is True
    assert res["summary"]["uploaded_evaluated"] == 1
    assert abs(res["uploaded_results"][0]["log_nhi"] - 17.8) < 1e-9


def test_imp_shim_gives_pyigm_its_find_module(monkeypatch: pytest.MonkeyPatch) -> None:
    """pyigm does `import imp; imp.find_module('pyigm')[1]` at import time; Python 3.12 has no imp."""
    worker = _load_worker()
    monkeypatch.delitem(sys.modules, "imp", raising=False)
    try:
        worker._install_imp_shim()
        import imp  # type: ignore[import-not-found]  # noqa: PLC0415

        path = imp.find_module("numpy")[1]
        assert Path(path).is_dir() and (Path(path) / "__init__.py").is_file()
        with pytest.raises(ImportError):
            imp.find_module("definitely_not_a_module_xyz")
    finally:
        if getattr(sys.modules.get("imp"), "__file__", None) is None:
            sys.modules.pop("imp", None)


def test_run_pyigm_holds_edge_value_outside_fit_range_instead_of_stopping_in_pdb(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Real FNModel (P14 spline) is valid for 0.5 <= z <= 3 and calls pdb.set_trace() outside it."""
    _install_fake_pyigm(monkeypatch)
    fn_cls = sys.modules["pyigm.fN.fnmodel"].FNModel
    inner_eval = fn_cls.evaluate

    def strict_evaluate(self: Any, logN: Any, z: float) -> Any:
        if not 0.5 <= z <= 3.0:
            raise ValueError("fN.model.eval: z not within self.zmnx")
        return np.asarray(inner_eval(self, logN, z)).reshape(-1, 1)  # real pyigm returns (N, 1)

    monkeypatch.setattr(fn_cls, "evaluate", strict_evaluate)
    monkeypatch.setattr(fn_cls, "zmnx", (0.5, 3.0), raising=False)
    worker = _load_worker()

    res = worker.run_pyigm({"z_min": 0.0, "z_max": 5.5, "redshift": 2.4})

    assert res["ok"] is True
    assert res["summary"]["fn_valid_z_range"] == [0.5, 3.0]
    assert res["summary"]["z_clamped_to_fn_range"] is True


def test_real_pyigm_values_of_the_default_run() -> None:
    """The lab's plain Run gives these numbers (pyigm 0.1.dev0, the managed cgm env)."""
    pytest.importorskip("pyigm")
    s = _load_worker().run_pyigm({'preset_id': 'kbss_z24', 'cddf_model': 'prochaska2014', 'redshift': 2.4, 'log_nhi_min': 12, 'log_nhi_max': 22, 'n_cddf_bins': 80, 'gamma_z': 1.5, 'dpl_log_n_star': 20.5, 'dpl_beta_1': 1.25, 'dpl_beta_2': 2.65, 'z_min': 0, 'z_max': 5.5, 'n_z_bins': 56, 'r_vir_kpc': 160, 'log_mstar': 10.4, 'log_nhi_threshold': 14.5, 'galaxy_population': 'star_forming', 'n_cgm_bins': 40})["summary"]
    assert s["l_z_lls"] == pytest.approx(1.136221, rel=1e-3)
    assert s["l_z_dla"] == pytest.approx(0.182037, rel=1e-3)
    assert s["lambda_mfp_cddf_pmpc"] == pytest.approx(154.8706, rel=1e-3)
