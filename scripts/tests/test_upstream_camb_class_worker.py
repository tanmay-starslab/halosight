"""Unit & contract tests for scripts/upstream_cosmo_igm_worker.py::run_camb_class."""

from __future__ import annotations

import copy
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
PROBE_PATH = REPO_ROOT / "scripts" / "cgs_backends_probe.py"


def _load_module(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(name, None)
        raise
    return mod


def _install_fake_camb(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Install a lightweight fake `camb` module capturing all forwarded physics args."""
    captured: dict[str, Any] = {}
    camb_mod = types.ModuleType("camb")
    camb_mod.__version__ = "2.0.5"
    model_mod = types.ModuleType("camb.model")
    model_mod.NonLinear_none = 0  # type: ignore[attr-defined]
    model_mod.NonLinear_both = 3  # type: ignore[attr-defined]
    camb_mod.model = model_mod  # type: ignore[attr-defined]

    class FakeInitPower:
        def set_params(self, **kwargs: Any) -> None:
            captured["init_power"] = dict(kwargs)

    class FakeNonLinearModel:
        def set_params(self, **kwargs: Any) -> None:
            captured["nl_model"] = dict(kwargs)

    class FakeCAMBparams:
        def __init__(self) -> None:
            self.InitPower = FakeInitPower()
            self.NonLinearModel = FakeNonLinearModel()
            self.WantTensors = False
            self.NonLinear = 0
            self.reference = False  # a copy: the massless-neutrino run, which must not overwrite `captured`

        def copy(self) -> FakeCAMBparams:
            ref = copy.copy(self)
            ref.reference = True
            return ref

        def set_cosmology(self, **kwargs: Any) -> None:
            captured["reference_cosmology" if self.reference else "cosmology"] = dict(kwargs)

        def set_dark_energy(self, **kwargs: Any) -> None:
            captured["dark_energy"] = dict(kwargs)

        def set_for_lmax(self, lmax: int, **kwargs: Any) -> None:
            captured["lmax"] = lmax
            captured["lmax_kwargs"] = dict(kwargs)

        def set_matter_power(self, **kwargs: Any) -> None:
            captured["matter_power"] = dict(kwargs)

    class FakeCAMBResults:
        def __init__(self, pars: FakeCAMBparams) -> None:
            self.Params = pars
            if not pars.reference:
                captured["want_tensors"] = pars.WantTensors
                captured["nonlinear"] = pars.NonLinear

        def get_derived_params(self) -> dict[str, float]:
            return {
                "rdrag": 147.09,
                "thetastar": 1.0411,
                "age": 13.797,
                "zstar": 1089.92,
                "zdrag": 1059.94,
                "DAstar": 12.71,
            }

        def get_sigma8_0(self) -> float:
            redshifts = captured.get("matter_power", {}).get("redshifts", [])
            assert 0.0 in redshifts, "CAMB get_sigma8_0 requires 0.0 in redshifts"
            mnu = float(captured.get("cosmology", {}).get("mnu", 0.06))
            return 0.811 - 0.22 * (mnu - 0.06)

        def get_cmb_power_spectra(self, pars: FakeCAMBparams, CMB_unit: str = "muK") -> dict[str, Any]:
            lmax = int(captured["lmax"])
            ell = np.arange(lmax + 1, dtype=float)
            tt = 5750.0 * np.exp(-((ell - 220.0) / 140.0) ** 2) + 200.0
            ee = 42.0 * np.exp(-((ell - 400.0) / 220.0) ** 2) + 1.0
            bb_lens = 0.08 * (ell / 1000.0) ** 2 / (1.0 + (ell / 950.0) ** 2.6)
            r_val = float(captured.get("init_power", {}).get("r", 0.0))
            bb_tens = (r_val * 0.07) * np.exp(-((ell - 80.0) / 45.0) ** 2)
            te = 120.0 * np.sin(ell / 90.0) * np.exp(-ell / 1400.0)
            total = np.column_stack([tt, ee, bb_lens + bb_tens, te])
            lensed_scalar = np.column_stack([tt, ee, bb_lens, te])
            tensor = np.column_stack([tt * 0.0, ee * 0.0, bb_tens, te * 0.0])
            lens_pot = np.column_stack([1.2e-7 * np.exp(-((ell - 50.0) / 250.0) ** 2) + 1e-10])
            return {
                "total": total,
                "lensed_scalar": lensed_scalar,
                "tensor": tensor,
                "lens_potential": lens_pot,
            }

        def get_matter_power_spectrum(
            self, minkh: float = 1e-4, maxkh: float = 10.0, npoints: int = 160
        ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
            kh = np.logspace(math.log10(minkh), math.log10(maxkh), npoints)
            redshifts = np.asarray(captured["matter_power"]["redshifts"], dtype=float)
            pk = np.zeros((len(redshifts), npoints), dtype=float)
            for i, z in enumerate(redshifts):
                pk[i] = 2.5e4 * (kh / 0.02) / (1.0 + (kh / 0.02) ** 3.2) / ((1.0 + z) ** 1.4)
            if self.Params.reference:
                pk = pk * 1.03
            if self.Params.NonLinear:  # like CAMB: this method returns non-linear power when the parameters ask for it
                pk = pk * (1.0 + 4.0 * np.maximum(0.0, kh - 0.1) ** 1.2)
            return kh, redshifts, pk

    camb_mod.CAMBparams = FakeCAMBparams  # type: ignore[attr-defined]
    camb_mod.get_results = lambda pars: FakeCAMBResults(pars)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "camb", camb_mod)
    monkeypatch.setitem(sys.modules, "camb.model", model_mod)
    return captured


def _install_fake_classy(
    monkeypatch: pytest.MonkeyPatch, *, fail_compute: bool = False
) -> dict[str, Any]:
    """Install a lightweight fake `classy` module capturing parameters and cleanup."""
    captured: dict[str, Any] = {"cleaned": False, "emptied": False}
    classy_mod = types.ModuleType("classy")
    classy_mod.__version__ = "3.4.4.0"

    class FakeClass:
        def __init__(self) -> None:
            self.params: dict[str, Any] = {}

        def set(self, params: dict[str, Any]) -> None:
            self.params = dict(params)
            captured["params"] = dict(params)

        def compute(self) -> None:
            if fail_compute:
                raise RuntimeError("CLASS compute failure")

        def sigma8(self) -> float:
            return 0.812

        def rs_drag(self) -> float:
            return 147.18

        def theta_s_100(self) -> float:
            return 1.0412

        def age(self) -> float:
            return 13.81

        def Omega_m(self) -> float:
            return 0.315

        def lensed_cl(self, lmax: int) -> dict[str, np.ndarray]:
            ell = np.arange(lmax + 1, dtype=float)
            fac = np.maximum(ell * (ell + 1.0) / (2.0 * math.pi) * (2.7255e6 ** 2), 1.0)
            tt = (5750.0 * np.exp(-((ell - 220.0) / 140.0) ** 2) + 200.0) / fac
            ee = (40.0 * np.exp(-((ell - 400.0) / 220.0) ** 2) + 1.0) / fac
            bb = (0.08 * (ell / 1000.0) ** 2 / (1.0 + (ell / 950.0) ** 2.6)) / fac
            te = (110.0 * np.sin(ell / 90.0) * np.exp(-ell / 1400.0)) / fac
            pp = np.full_like(ell, 1.0e-12)
            return {"ell": ell, "tt": tt, "ee": ee, "bb": bb, "te": te, "pp": pp}

        def raw_cl(self, lmax: int) -> dict[str, np.ndarray]:
            ell = np.arange(lmax + 1, dtype=float)
            r_val = float(self.params.get("r", 0.0))
            fac = np.maximum(ell * (ell + 1.0) / (2.0 * math.pi) * (2.7255e6 ** 2), 1.0)
            bb = ((r_val * 0.07) * np.exp(-((ell - 80.0) / 45.0) ** 2)) / fac
            return {"ell": ell, "bb": bb}

        def pk(self, k_mpc: float, z: float) -> float:
            return 1.2e4 * (k_mpc / 0.02) / (1.0 + (k_mpc / 0.02) ** 3.1) / ((1.0 + z) ** 1.3)

        def pk_lin(self, k_mpc: float, z: float) -> float:
            return 1.0e4 * (k_mpc / 0.02) / (1.0 + (k_mpc / 0.02) ** 3.2) / ((1.0 + z) ** 1.4)

        def struct_cleanup(self) -> None:
            captured["cleaned"] = True

        def empty(self) -> None:
            captured["emptied"] = True

    classy_mod.Class = FakeClass  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "classy", classy_mod)
    return captured


def test_run_camb_forwards_cpl_neff_tensors_nonlinear_and_returns_spectra(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = _install_fake_camb(monkeypatch)
    worker = _load_module("upstream_cosmo_igm_worker", WORKER_PATH)

    res = worker.run_camb_class(
        {
            "code_target": "camb",
            "nonlinear_model": "hmcode2020",
            "h0": 67.9,
            "omega_b_h2": 0.02242,
            "omega_c_h2": 0.1193,
            "tau_reio": 0.0544,
            "ln10_10_as": 3.044,
            "n_s": 0.9649,
            "sum_mnu_ev": 0.30,
            "n_eff": 3.36,
            "w0": -0.827,
            "wa": -0.75,
            "r_tensor": 0.03,
            "redshift_pk": 0.5,
            "l_max": 1500,
            "num_k": 64,
        }
    )

    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["package"] == "camb"
    assert captured["cosmology"]["nnu"] == pytest.approx(3.36)
    assert captured["cosmology"]["mnu"] == pytest.approx(0.30)
    assert captured["dark_energy"] == {"w": -0.827, "wa": -0.75, "dark_energy_model": "ppf"}
    assert captured["want_tensors"] is True
    assert captured["nl_model"] == {"halofit_version": "mead2020"}
    assert captured["matter_power"]["redshifts"] == [0.5, 0.0]
    assert len(res["cmb"]) > 50
    assert len(res["matter_pk"]) == 64
    # The linear curve is linear, and the neutrino suppression is measured against a massless run.
    last = res["matter_pk"][-1]
    assert last["nl_boost_ratio"] == pytest.approx(1.0 + 4.0 * 9.9**1.2)
    assert captured["reference_cosmology"]["mnu"] == 0.0
    assert last["nu_suppression_ratio"] == pytest.approx(1 / 1.03)
    assert res["derived"]["r_d_mpc"] == pytest.approx(147.09)
    assert res["derived"]["s_8"] > 0.5


def test_run_class_forwards_all_physics_scales_low_neff_and_cleans_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = _install_fake_classy(monkeypatch)
    worker = _load_module("upstream_cosmo_igm_worker", WORKER_PATH)

    # DESI CPL + massive neutrinos + tensor modes + low N_eff (< 3.04)
    res = worker.run_camb_class(
        {
            "code_target": "class",
            "nonlinear_model": "hmcode2020",
            "h0": 67.9,
            "omega_b_h2": 0.02242,
            "omega_c_h2": 0.1193,
            "sum_mnu_ev": 0.30,
            "n_eff": 2.40,
            "w0": -0.827,
            "wa": -0.75,
            "r_tensor": 0.03,
            "redshift_pk": 0.5,
            "l_max": 1500,
            "num_k": 48,
        }
    )

    assert res["ok"] is True
    assert res["package"] == "classy"
    p = captured["params"]
    assert p["w0_fld"] == pytest.approx(-0.827)
    assert p["wa_fld"] == pytest.approx(-0.75)
    assert p["Omega_Lambda"] == 0.0
    assert p["modes"] == "s,t"
    assert p["r"] == pytest.approx(0.03)
    assert p["non linear"] == "hmcode"
    assert p["z_max_pk"] == pytest.approx(0.5)
    assert "z_pk" not in p
    assert p["N_ncdm"] == 1
    assert p["N_ur"] == 0.0
    assert p["deg_ncdm"] == pytest.approx(2.40 / 1.0132, rel=1e-5)
    assert p["deg_ncdm"] * p["m_ncdm"] == pytest.approx(0.30, rel=1e-6)
    assert captured["cleaned"] is True
    assert captured["emptied"] is True
    assert len(res["cmb"]) > 50
    assert len(res["matter_pk"]) == 48


def test_run_class_cleans_up_on_compute_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _install_fake_classy(monkeypatch, fail_compute=True)
    worker = _load_module("upstream_cosmo_igm_worker", WORKER_PATH)

    with pytest.raises(RuntimeError, match="CLASS compute failure"):
        worker.run_camb_class({"code_target": "class", "h0": 67.36})

    assert captured["cleaned"] is True
    assert captured["emptied"] is True


def test_run_camb_class_evaluates_uploaded_cmb_and_pk_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_fake_camb(monkeypatch)
    worker = _load_module("upstream_cosmo_igm_worker", WORKER_PATH)

    cmb_res = worker.run_camb_class(
        {
            "code_target": "camb",
            "l_max": 1000,
            "num_k": 32,
            "uploaded_rows": [
                {"ell": 220, "d_tt_uk2": 5950.0, "err": 100.0},
                {"ell": 500, "d_tt_uk2": 320.0, "err": 50.0},
            ],
        }
    )
    ev = cmb_res["uploaded_evaluation"]
    assert ev is not None
    assert ev["kind"] == "cmb"
    assert ev["channel"] == "tt"
    assert ev["n_points"] == 2
    assert math.isfinite(ev["chi2"]) and ev["chi2"] >= 0.0
    assert cmb_res["summary"]["uploaded_evaluated"] == 2

    pk_res = worker.run_camb_class(
        {
            "code_target": "camb",
            "l_max": 1000,
            "num_k": 32,
            "uploaded_rows": [
                {"k_h_mpc": 0.01, "p_lin_mpc3_h3": 12000.0, "err": 500.0},
                {"k_h_mpc": 0.1, "p_lin_mpc3_h3": 1500.0, "err": 150.0},
            ],
        }
    )
    pk_ev = pk_res["uploaded_evaluation"]
    assert pk_ev is not None
    assert pk_ev["kind"] == "pk"
    assert pk_ev["channel"] == "linear"
    assert pk_ev["n_points"] == 2
    assert math.isfinite(pk_ev["reduced_chi2"])


def test_backends_probe_detects_classy_when_camb_absent(monkeypatch: pytest.MonkeyPatch) -> None:
    probe = _load_module("cgs_backends_probe", PROBE_PATH)
    spec = next(s for s in probe.BACKEND_CATALOG if s.id == "camb-class")
    assert "classy" in spec.alt_import_names

    orig_find_spec = probe.importlib.util.find_spec

    def fake_find_spec(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "camb":
            return None
        if name == "classy":
            return object()
        return orig_find_spec(name, *args, **kwargs)

    monkeypatch.setattr(probe.importlib.util, "find_spec", fake_find_spec)
    out = probe.probe_spec(spec)
    assert out["installed"] is True
    assert out["effective_mode"] == "upstream"


def test_load_module_registers_sys_modules_before_exec_for_dataclasses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Regression: Python 3.12 @dataclass with __future__ annotations requires sys.modules registration."""
    monkeypatch.delitem(sys.modules, "cgs_backends_probe", raising=False)
    probe = _load_module("cgs_backends_probe", PROBE_PATH)
    assert sys.modules["cgs_backends_probe"] is probe
    assert any(s.id == "camb-class" for s in probe.BACKEND_CATALOG)


def test_run_camb_class_missing_package_fails_honestly() -> None:
    if importlib.util.find_spec("camb") is not None:
        pytest.skip("camb is installed in this interpreter")
    proc = subprocess.run(
        [sys.executable, str(WORKER_PATH), "--toolkit", "camb-class"],
        input=json.dumps({"code_target": "camb", "h0": 67.36}),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode != 0
    payload = json.loads(proc.stdout)
    assert payload["ok"] is False
    assert payload["engine_mode"] == "analytical_preview"


def test_run_camb_class_validates_bounds_h_alias_and_zero_grid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = _install_fake_camb(monkeypatch)
    worker = _load_module("upstream_cosmo_igm_worker", WORKER_PATH)

    # Dimensionless h alias is converted to h0 = 100 * h
    res = worker.run_camb_class({"code_target": "camb", "h": 0.715})
    assert res["ok"] is True
    assert captured["cosmology"]["H0"] == pytest.approx(71.5)

    for bad_req in [
        {"code_target": "camb", "h0": 5.0},
        {"code_target": "camb", "H0": 250.0},
        {"code_target": "camb", "h": -0.5},
        {"code_target": "camb", "h0": 67.4, "h": 0.7},
        {"code_target": "camb", "l_max": 0},
        {"code_target": "camb", "num_k": 0},
    ]:
        with pytest.raises(SystemExit):
            worker.run_camb_class(bad_req)
