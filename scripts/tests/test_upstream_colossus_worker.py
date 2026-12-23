"""Unit & contract tests for scripts/upstream_cosmo_igm_worker.py::run_colossus."""

from __future__ import annotations

import importlib.util
import io
import json
import math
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


def _install_fake_colossus(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Install a lightweight fake `colossus` tree into sys.modules and record API calls."""
    calls: dict[str, Any] = {"splashbackModel": [], "splashbackRadius": [], "cosmology": []}

    colossus_mod = types.ModuleType("colossus")
    colossus_mod.__version__ = "1.4.0-mock"

    cosmo_pkg = types.ModuleType("colossus.cosmology")
    cosmology_mod = types.ModuleType("colossus.cosmology.cosmology")

    class FakeCosmology:
        def __init__(self, name: str, params: dict[str, Any]) -> None:
            self.name = name
            self.params = params
            self.Om0 = float(params["Om0"])

        def growthFactor(self, z: float, derivative: int = 0) -> float:
            d = 1.0 / (1.0 + 0.55 * z)
            if derivative == 1:
                return -0.55 / ((1.0 + 0.55 * z) ** 2)
            return d

        def matterPowerSpectrum(self, k: Any, model: str = "eisenstein98") -> Any:
            arr = np.asarray(k, dtype=float)
            pk = 2.0e4 * (arr / 0.02) / ((1.0 + (arr / 0.02) ** 2) ** 1.45)
            if model == "eisenstein98":
                pk = pk * (1.0 + 0.03 * np.sin(80.0 * arr))
            return pk

        def sigma(self, r: Any, z: float = 0.0) -> Any:
            arr = np.asarray(r, dtype=float)
            s = 0.8111 * ((8.0 / np.maximum(arr, 1e-4)) ** 0.45) * self.growthFactor(z)
            return float(s) if arr.ndim == 0 else s

    def set_cosmology(name: str, params: dict[str, Any]) -> FakeCosmology:
        calls["cosmology"].append((name, dict(params)))
        return FakeCosmology(name, params)

    cosmology_mod.setCosmology = set_cosmology  # type: ignore[attr-defined]
    cosmo_pkg.cosmology = cosmology_mod  # type: ignore[attr-defined]

    lss_pkg = types.ModuleType("colossus.lss")
    peaks_mod = types.ModuleType("colossus.lss.peaks")
    mass_function_mod = types.ModuleType("colossus.lss.mass_function")

    peaks_mod.lagrangianR = lambda m: 1.5 * ((np.asarray(m, dtype=float) / 1e12) ** (1.0 / 3.0))  # type: ignore[attr-defined]
    peaks_mod.peakHeight = lambda m, z=0.0: 0.75 * ((np.asarray(m, dtype=float) / 1e12) ** 0.18) * (1.0 + 0.55 * z)  # type: ignore[attr-defined]

    def fake_mass_function(m: Any, z: float, mdef: str = "200m", model: str = "tinker08", q_out: str = "dndlnM") -> Any:
        arr = np.asarray(m, dtype=float)
        scale = 0.92 if model == "despali16" else 1.0
        if mdef == "200c":
            scale *= 0.85
        elif mdef == "vir":
            scale *= 0.91
        vals = scale * 1.0e-3 * ((arr / 1.0e13) ** (-0.95)) * np.exp(-((arr / 4.0e14) ** 0.7) * (1.0 + 0.4 * z))
        return float(vals) if arr.ndim == 0 else vals

    mass_function_mod.massFunction = fake_mass_function  # type: ignore[attr-defined]

    halo_pkg = types.ModuleType("colossus.halo")
    conc_mod = types.ModuleType("colossus.halo.concentration")
    mass_adv_mod = types.ModuleType("colossus.halo.mass_adv")
    mass_defs_mod = types.ModuleType("colossus.halo.mass_defs")
    nfw_mod = types.ModuleType("colossus.halo.profile_nfw")
    ein_mod = types.ModuleType("colossus.halo.profile_einasto")
    dk14_mod = types.ModuleType("colossus.halo.profile_dk14")
    splash_mod = types.ModuleType("colossus.halo.splashback")

    def fake_conc(m: Any, mdef: str, z: float, model: str = "diemer19") -> Any:
        arr = np.asarray(m, dtype=float)
        base = 8.2 if model == "diemer19" else (8.0 if model == "dutton14" else 7.8)
        vals = base * ((arr / 1.0e12) ** (-0.09)) / (1.0 + 0.3 * z)
        return float(vals) if arr.ndim == 0 else vals

    conc_mod.concentration = fake_conc  # type: ignore[attr-defined]
    mass_adv_mod.changeMassDefinitionCModel = lambda m, z, m_in, m_out, c_model="diemer19": (float(m) * 0.85, 950.0, 4.8)  # type: ignore[attr-defined]
    mass_defs_mod.changeMassDefinition = lambda m, c, z, m_in, m_out: (
        float(m) * (1.18 if m_out == "200m" else 1.0),
        1250.0 if m_out == "200m" else 950.0,
        float(c) * (1.25 if m_out == "200m" else 1.0),
    )  # type: ignore[attr-defined]

    class FakeProfile:
        def __init__(self, steep: float = 0.0) -> None:
            self.steep = steep

        def density(self, r_kpc: Any) -> Any:
            arr = np.asarray(r_kpc, dtype=float)
            x = np.maximum(arr, 1.0) / 250.0
            rho = 1.0e7 / (x * ((1.0 + x) ** 2))
            if self.steep > 0:
                rho = rho / ((1.0 + (x / 5.0) ** 6) ** (self.steep / 6.0))
            return rho

    nfw_mod.NFWProfile = lambda **kwargs: FakeProfile(0.0)  # type: ignore[attr-defined]
    ein_mod.EinastoProfile = lambda **kwargs: FakeProfile(0.2)  # type: ignore[attr-defined]
    dk14_mod.getDK14ProfileWithOuterTerms = lambda **kwargs: FakeProfile(3.5)  # type: ignore[attr-defined]

    def fake_splashback_model(qty: str, Gamma: float = 2.0, nu200m: Any = None, z: float = 0.0, model: str = "diemer20", statistic: str = "median", rspdef: Any = None) -> tuple[float, np.ndarray]:
        # real colossus >= 1.3 raises without an Rsp/Msp definition and needs nu200m for diemer20
        if model in ("diemer17", "diemer20") and (rspdef is None or nu200m is None):
            raise Exception("Need Rsp/Msp definition such as sp-apr-mn or sp-apr-p75, none given.")
        calls["splashbackModel"].append({"qty": qty, "Gamma": Gamma, "z": z, "model": model, "statistic": statistic, "rspdef": rspdef, "nu200m": nu200m})
        return 0.54 * (1.0 + 0.53 * 0.3153) * (1.0 + 1.36 * math.exp(-Gamma / 3.04)), np.array([True])

    def fail_splashback_radius(*args: Any, **kwargs: Any) -> Any:
        if "R" not in kwargs and "M" not in kwargs:
            raise ValueError("Either R or M must be passed")
        calls["splashbackRadius"].append((args, kwargs))
        return 1350.0, np.array([True])

    splash_mod.splashbackModel = fake_splashback_model  # type: ignore[attr-defined]
    splash_mod.splashbackRadius = fail_splashback_radius  # type: ignore[attr-defined]

    for name, mod in (
        ("colossus", colossus_mod),
        ("colossus.cosmology", cosmo_pkg),
        ("colossus.cosmology.cosmology", cosmology_mod),
        ("colossus.lss", lss_pkg),
        ("colossus.lss.peaks", peaks_mod),
        ("colossus.lss.mass_function", mass_function_mod),
        ("colossus.halo", halo_pkg),
        ("colossus.halo.concentration", conc_mod),
        ("colossus.halo.mass_adv", mass_adv_mod),
        ("colossus.halo.mass_defs", mass_defs_mod),
        ("colossus.halo.profile_nfw", nfw_mod),
        ("colossus.halo.profile_einasto", ein_mod),
        ("colossus.halo.profile_dk14", dk14_mod),
        ("colossus.halo.splashback", splash_mod),
    ):
        monkeypatch.setitem(sys.modules, name, mod)

    return calls


@pytest.mark.parametrize(
    ("mdef", "hmf_model", "conc_model", "include_bao"),
    [
        ("200m", "tinker08", "diemer19", True),
        ("200c", "despali16", "dutton14", False),
        ("vir", "tinker08", "ishiyama21", True),
    ],
)
def test_run_colossus_uses_splashback_model_and_returns_full_curves(
    monkeypatch: pytest.MonkeyPatch,
    mdef: str,
    hmf_model: str,
    conc_model: str,
    include_bao: bool,
) -> None:
    calls = _install_fake_colossus(monkeypatch)
    worker = _load_worker()

    res = worker.run_colossus(
        {
            "omega_m": 0.3153,
            "omega_b": 0.0493,
            "h": 0.6736,
            "sigma8": 0.8111,
            "n_s": 0.9649,
            "redshift": 0.25,
            "log10_halo_mass": 14.2,
            "gamma_accretion": 2.4,
            "mdef": mdef,
            "hmf_model": hmf_model,
            "conc_model": conc_model,
            "include_bao": include_bao,
            "grid_points": 48,
            "uploaded_rows": [
                {"log10_mass": 13.5, "z": 0.2},
                {"mass": 5.0e14},
            ],
        }
    )

    assert res["ok"] is True
    assert res["toolkit"] == "colossus"
    assert res["engine_mode"] == "upstream"
    assert res["package"] == "colossus"
    assert len(calls["splashbackModel"]) == 1
    assert calls["splashbackModel"][0]["qty"] == "RspR200m"
    assert calls["splashbackModel"][0]["model"] == "diemer20"
    assert calls["splashbackModel"][0]["statistic"] == "median"
    assert calls["splashbackModel"][0]["rspdef"] == "sp-apr-mn"
    assert calls["splashbackModel"][0]["nu200m"] > 0
    assert res["summary"]["rsp_definition"] == "sp-apr-mn"

    assert len(res["power_spectrum"]) == 48
    assert len(res["hmf_curve"]) == 48
    assert len(res["concentration_curve"]) == 48
    assert len(res["profile_curve"]) == 48
    assert res["hmf_curve"][-1]["n_gt_m_primary"] > 1e-30
    assert all(
        res["hmf_curve"][i]["n_gt_m_primary"] >= res["hmf_curve"][i + 1]["n_gt_m_primary"]
        for i in range(len(res["hmf_curve"]) - 1)
    )

    summary = res["summary"]
    for key in (
        "growth_factor_d",
        "growth_rate_f",
        "target_nu",
        "target_c200c",
        "target_c200m",
        "target_r200m_kpc_h",
        "r_sp_over_r200m",
        "min_dk14_slope",
        "concentration",
        "dn_dlnm",
    ):
        assert math.isfinite(float(summary[key])), f"non-finite summary[{key}]"
    assert summary["uploaded_evaluated"] == 2
    assert len(res["uploaded_results"]) == 2


@pytest.mark.parametrize(
    "bad_req",
    [
        {"omega_m": float("nan")},
        {"redshift": float("inf")},
        {"omega_m": 1.5},
        {"grid_points": 5},
        {"mdef": "500c"},
        {"hmf_model": "invalid_hmf"},
        {"conc_model": "invalid_conc"},
    ],
)
def test_run_colossus_rejects_invalid_inputs_cleanly(
    monkeypatch: pytest.MonkeyPatch, bad_req: dict[str, Any]
) -> None:
    _install_fake_colossus(monkeypatch)
    worker = _load_worker()
    buf = io.StringIO()
    monkeypatch.setattr(worker, "_REAL_STDOUT", buf)

    with pytest.raises(SystemExit) as exc_info:
        worker.run_colossus(bad_req)
    assert exc_info.value.code == 2
    payload = json.loads(buf.getvalue().strip())
    assert payload["ok"] is False
    assert payload["toolkit"] == "colossus"
    assert payload["engine_mode"] == "analytical_preview"
    assert payload["error"]


def test_run_colossus_real_upstream_when_installed() -> None:
    pytest.importorskip("colossus")
    worker = _load_worker()
    res = worker.run_colossus({"redshift": 0.2, "grid_points": 32})
    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert len(res["power_spectrum"]) == 32
    assert len(res["hmf_curve"]) == 32
    assert len(res["concentration_curve"]) == 32
    assert len(res["profile_curve"]) == 32
    assert 0.5 < res["summary"]["r_sp_over_r200m"] < 2.0


def test_real_colossus_values_of_the_default_run() -> None:
    """The lab's plain Run gives these numbers (colossus 1.4.0, the managed cgm env)."""
    pytest.importorskip("colossus")
    s = _load_worker().run_colossus({'cosmology_name': 'planck18', 'omega_m': 0.3153, 'omega_b': 0.0493, 'h': 0.6736, 'sigma8': 0.8111, 'n_s': 0.9649, 'redshift': 0, 'log10_halo_mass': 14, 'gamma_accretion': 2, 'mdef': '200m', 'hmf_model': 'tinker08', 'conc_model': 'diemer19', 'include_bao': True, 'grid_points': 72})["summary"]
    assert s["target_c200c"] == pytest.approx(4.63267, rel=1e-3)
    assert s["target_nu"] == pytest.approx(1.80735, rel=1e-3)
    assert s["target_r_sp_kpc_h"] == pytest.approx(1028.559, rel=1e-3)
