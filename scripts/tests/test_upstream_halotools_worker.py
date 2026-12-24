"""Unit & contract tests for scripts/upstream_cosmo_igm_worker.py::run_halotools."""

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


def _install_fake_halomod(
    monkeypatch: pytest.MonkeyPatch, captured_kwargs: list[dict[str, Any]]
) -> None:
    """Install lightweight fake `astropy.cosmology.FlatLambdaCDM` and `halomod.TracerHaloModel`."""
    astropy_mod = types.ModuleType("astropy")
    cosmo_mod = types.ModuleType("astropy.cosmology")

    class FakeFlatLambdaCDM:
        def __init__(self, H0: float, Om0: float, Ob0: float, **kwargs: Any) -> None:
            self.H0 = H0
            self.Om0 = Om0
            self.Ob0 = Ob0
            self.kwargs = kwargs  # Tcmb0 must be explicit for hmf/CAMB

    cosmo_mod.FlatLambdaCDM = FakeFlatLambdaCDM  # type: ignore[attr-defined]
    units_mod = types.ModuleType("astropy.units")

    class _Unit:
        def __rmul__(self, other: Any) -> Any:
            return other

    units_mod.eV = _Unit()  # type: ignore[attr-defined]
    astropy_mod.units = units_mod  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "astropy", astropy_mod)
    monkeypatch.setitem(sys.modules, "astropy.cosmology", cosmo_mod)
    monkeypatch.setitem(sys.modules, "astropy.units", units_mod)

    halomod_mod = types.ModuleType("halomod")
    halomod_mod.__version__ = "2.2.3"

    class FakeHod:
        def __init__(self, m: np.ndarray, params: dict[str, Any]) -> None:
            lm = np.log10(m)
            m_min = float(params["M_min"])
            sig = max(float(params["sig_logm"]), 1e-4)
            m0 = 10.0 ** float(params["M_0"])
            m1 = 10.0 ** float(params["M_1"])
            alpha = float(params["alpha"])
            central = bool(params.get("central", True))
            self.central_occupation = np.array(
                [0.5 * (1.0 + math.erf((float(x) - m_min) / sig)) for x in lm], dtype=float
            )
            sc = np.where(lm > float(params["M_0"]), (np.maximum(m - m0, 0.0) / m1) ** alpha, 0.0)
            self.satellite_occupation = self.central_occupation * sc if central else sc
            self.total_occupation = self.central_occupation + self.satellite_occupation

    class FakeTracerHaloModel:
        def __init__(self, **kwargs: Any) -> None:
            captured_kwargs.append(kwargs)
            self.m = np.logspace(10.0, 15.6, 80)
            self.hod = FakeHod(self.m, kwargs["hod_params"])
            self.dndlnm = 1e-3 * (self.m / 1e12) ** -1.9
            self.halo_bias = 0.8 + 0.5 * (self.m / 1e12) ** 0.35
            self.cmz_relation = 7.0 * (self.m / 1e12) ** -0.1
            self.k = np.geomspace(1e-3, 30.0, 50)
            self.power = 1.5e4 * (self.k / 0.05) ** -1.6 * (float(kwargs["sigma_8"]) / 0.81) ** 2
            self.k_hm = self.k
            smt_boost = 1.15 if kwargs.get("hmf_model") == "SMT" else 1.0
            self.power_1h_auto_tracer = 120.0 * smt_boost / (1.0 + (self.k_hm / 2.5) ** 2)
            self.power_2h_auto_tracer = self.power * (1.8 * smt_boost) ** 2
            self.power_auto_tracer = self.power_1h_auto_tracer + self.power_2h_auto_tracer
            self.r = np.geomspace(0.05, 180.0, 60)
            self.corr_1h_auto_tracer = 40.0 * (self.r / 0.5) ** -2.2 * np.exp(-self.r / 3.0)
            self.corr_2h_auto_tracer = 1.2 * (self.r / 5.0) ** -1.7 * np.exp(-self.r / 80.0)
            self.corr_auto_tracer = self.corr_1h_auto_tracer + self.corr_2h_auto_tracer
            self.mean_tracer_den = 0.00142 * smt_boost
            self.satellite_fraction = 0.19 if kwargs["hod_params"].get("central", True) else 0.24
            self.bias_effective_tracer = 1.48 * smt_boost
            self.growth_factor = 1.0 / (1.0 + 0.5 * float(kwargs["z"]))

    halomod_mod.TracerHaloModel = FakeTracerHaloModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "halomod", halomod_mod)
    monkeypatch.setitem(sys.modules, "halotools", None)


def _install_fake_halotools_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """Install fake `halotools` without `halomod` to test fallback parity."""
    monkeypatch.setitem(sys.modules, "halomod", None)
    ht_mod = types.ModuleType("halotools")
    ht_mod.__version__ = "0.9.5"
    emp_mod = types.ModuleType("halotools.empirical_models")

    class FakeZheng07:
        def __init__(
            self, model_name: str, redshift: float = 0.0, modulate_with_cenocc: bool = True
        ) -> None:
            self.model_name = model_name
            self.redshift = redshift
            self.modulate = modulate_with_cenocc
            self.param_dict = {
                "logMmin": 12.78,
                "sigma_logM": 0.68,
                "logM0": 12.71,
                "logM1": 13.76,
                "alpha": 1.15,
            }

        def mean_occupation_centrals(self, prim_haloprop: Any) -> np.ndarray:
            arr = np.asarray(prim_haloprop, dtype=float)
            lm = np.log10(arr)
            sig = max(float(self.param_dict["sigma_logM"]), 1e-4)
            return np.array(
                [0.5 * (1.0 + math.erf((float(x) - float(self.param_dict["logMmin"])) / sig)) for x in lm],
                dtype=float,
            )

        def mean_occupation_satellites(self, prim_haloprop: Any) -> np.ndarray:
            arr = np.asarray(prim_haloprop, dtype=float)
            m0 = 10.0 ** float(self.param_dict["logM0"])
            m1 = 10.0 ** float(self.param_dict["logM1"])
            alpha = float(self.param_dict["alpha"])
            sc = np.where(arr > m0, (np.maximum(arr - m0, 0.0) / m1) ** alpha, 0.0)
            return self.mean_occupation_centrals(arr) * sc if self.modulate else sc

    emp_mod.PrebuiltHodModelFactory = FakeZheng07  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "halotools", ht_mod)
    monkeypatch.setitem(sys.modules, "halotools.empirical_models", emp_mod)


@pytest.mark.parametrize("halo_model,expected_hmf,expected_bias", [
    ("tinker10", "Tinker10", "Tinker10"),
    ("sheth_tormen", "SMT", "SMT01"),
])
def test_run_halotools_halomod_passes_cosmology_hmf_and_emits_curves(
    monkeypatch: pytest.MonkeyPatch,
    halo_model: str,
    expected_hmf: str,
    expected_bias: str,
) -> None:
    captured: list[dict[str, Any]] = []
    _install_fake_halomod(monkeypatch, captured)
    worker = _load_worker()

    base_req = {
        "preset": "boss_cmass",
        "log_m_min": 13.09,
        "sigma_log_m": 0.596,
        "log_m0": 13.077,
        "log_m1": 14.00,
        "alpha": 1.013,
        "modulate_with_cen": True,
        "redshift": 0.57,
        "pi_max_mpc_h": 40.0,
        "sat_conc_ratio": 1.4,
        "halo_model": halo_model,
        "omega_m": 0.305,
        "omega_b": 0.0485,
        "h": 0.68,
        "sigma_8": 0.825,
        "n_s": 0.962,
        "uploaded_rows": [
            {"rp_mpc_h": 1.0, "wp_tot": 25.0, "wp_err": 5.0},
            {"k_h_mpc": 0.2, "p_gg": 5000.0},
            {"log_m_msun_h": 13.5, "n_tot": 1.2},
        ],
    }
    res = worker.run_halotools(base_req)

    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["package"] == "halomod"
    assert res["version"] == "2.2.3"
    assert len(captured) == 1
    kw = captured[0]
    # The output k grid is 1e-3 to 30 h/Mpc. halomod's default starts at 1e-2, which left P(k) flat below it.
    assert 10.0 ** kw["hm_logk_min"] <= res["power_spectrum"][0]["k_h_mpc"] * (1 + 1e-9)
    assert 10.0 ** kw["hm_logk_max"] >= res["power_spectrum"][-1]["k_h_mpc"] * (1 - 1e-9)
    assert kw["tracer_concentration_params"] == {"norm": 1.4}
    assert kw["hmf_model"] == expected_hmf
    assert kw["bias_model"] == expected_bias
    assert abs(kw["sigma_8"] - 0.825) < 1e-12
    assert abs(kw["n"] - 0.962) < 1e-12
    assert abs(kw["cosmo_model"].H0 - 68.0) < 1e-12
    assert abs(kw["cosmo_model"].Om0 - 0.305) < 1e-12
    assert abs(kw["cosmo_model"].Ob0 - 0.0485) < 1e-12
    assert kw["cosmo_model"].kwargs["Tcmb0"] > 2.0  # hmf/CAMB: "CMB temperature must be set explicitly"

    assert len(res["hod_curve"]) == 71
    assert len(res["power_spectrum"]) == 96
    assert len(res["projected_corr"]) == 28
    assert res["summary"]["uploaded_evaluated"] == 3
    assert "uploaded_chi2" in res["summary"] and res["summary"]["uploaded_chi2"] >= 0.0
    assert len(res["uploaded_results"]) == 3

    for key in (
        "n_gal_h3_mpc3",
        "n_cen_h3_mpc3",
        "n_sat_h3_mpc3",
        "f_sat",
        "b_gal",
        "mean_log_m_halo",
        "growth_factor_d_z",
        "r0_mpc_h",
        "k_cross_h_mpc",
        "redshift",
    ):
        assert key in res["summary"]
        assert math.isfinite(float(res["summary"][key]))

    # Verify pi_max_mpc_h changes projected_corr wp_tot
    res_pi120 = worker.run_halotools({**base_req, "pi_max_mpc_h": 120.0})
    assert res_pi120["projected_corr"][-1]["wp_tot"] > res["projected_corr"][-1]["wp_tot"]

    # Verify sat_conc_ratio scales c200 on hod_curve
    res_c07 = worker.run_halotools({**base_req, "sat_conc_ratio": 0.7})
    assert res["hod_curve"][10]["c200"] > res_c07["hod_curve"][10]["c200"]


def test_run_halotools_only_fallback_emits_compatible_summary_and_curves(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_fake_halotools_only(monkeypatch)
    worker = _load_worker()

    res = worker.run_halotools(
        {
            "redshift": 0.57,
            "log_m_min": 13.09,
            "sigma_log_m": 0.596,
            "log_m0": 13.077,
            "log_m1": 14.00,
            "alpha": 1.013,
            "modulate_with_cen": False,
            "halo_model": "sheth_tormen",
            "pi_max_mpc_h": 80.0,
            "sat_conc_ratio": 1.25,
            "omega_m": 0.315,
            "omega_b": 0.0493,
            "h": 0.674,
            "sigma_8": 0.811,
            "n_s": 0.965,
            "uploaded_rows": [{"rp": 1.2, "wp": 45.0, "err": 6.0}],
        }
    )

    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["package"] == "halotools"
    assert len(res["hod_curve"]) == 71
    assert len(res["power_spectrum"]) == 96
    assert len(res["projected_corr"]) == 28
    assert res["summary"]["uploaded_evaluated"] == 1
    assert "n_cen_at_m1" not in res["summary"]
    for key in (
        "n_gal_h3_mpc3",
        "n_cen_h3_mpc3",
        "n_sat_h3_mpc3",
        "f_sat",
        "b_gal",
        "mean_log_m_halo",
        "growth_factor_d_z",
        "r0_mpc_h",
        "k_cross_h_mpc",
    ):
        assert math.isfinite(float(res["summary"][key]))


def test_run_halotools_missing_package_fails_honestly() -> None:
    if importlib.util.find_spec("halomod") is not None or importlib.util.find_spec("halotools") is not None:
        pytest.skip("halomod/halotools is installed in this interpreter")
    proc = subprocess.run(
        [sys.executable, str(WORKER_PATH), "--toolkit", "halotools"],
        input=json.dumps({"redshift": 0.1}),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode != 0
    payload = json.loads(proc.stdout)
    assert payload["ok"] is False
    assert payload["engine_mode"] == "analytical_preview"
    assert "halotools" in payload["error"].lower()


def test_real_halomod_large_scale_power_is_bias_squared_times_linear() -> None:
    """On large scales P_gg = b^2 P_lin. It read 34100 instead of 5900 at k = 0.001 before hm_logk_min was set."""
    pytest.importorskip("halomod")
    res = _load_worker().run_halotools({"preset": "sdss_mr21"})
    assert res["ok"] is True, res
    b2 = res["summary"]["b_gal"] ** 2
    for p in res["power_spectrum"]:
        if p["k_h_mpc"] < 0.01:
            assert abs(p["p_gg"] / (b2 * p["p_lin"]) - 1.0) < 0.05, p


def test_real_halomod_values_of_the_default_run() -> None:
    """The lab's plain Run gives these numbers (halomod 2.2.3, the managed dyn env)."""
    pytest.importorskip("halomod")
    res = _load_worker().run_halotools({"preset": "sdss_mr21", "log_m_min": 12.78, "sigma_log_m": 0.68, "log_m0": 12.71, "log_m1": 13.76, "alpha": 1.15, "modulate_with_cen": True, "redshift": 0.1, "pi_max_mpc_h": 60, "sat_conc_ratio": 1, "halo_model": "tinker10", "omega_m": 0.3111, "omega_b": 0.0493, "h": 0.6766, "sigma_8": 0.8102, "n_s": 0.9665, "uploaded_rows": []})
    assert res["summary"]["b_gal"] == pytest.approx(1.33119, rel=1e-3)
    assert res["summary"]["n_gal_h3_mpc3"] == pytest.approx(1.69907e-3, rel=1e-3)
    assert res["power_spectrum"][0]["p_gg"] == pytest.approx(6116.73, rel=1e-3)
    assert res["projected_corr"][0]["wp_tot"] == pytest.approx(795.138, rel=1e-3)
