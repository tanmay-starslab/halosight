"""Unit tests for scripts/upstream_phoebe_worker.py."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

import numpy as np

WORKER_PATH = Path(__file__).resolve().parents[1] / "upstream_phoebe_worker.py"


def _load_worker_module():
    spec = importlib.util.spec_from_file_location("upstream_phoebe_worker", WORKER_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _sample_payload(morphology: str = "detached") -> dict:
    phases = np.linspace(-0.5, 0.5, 21).tolist()
    return {
        "config": {
            "target_name": "Test_EB",
            "morphology": morphology,
            "passband": "kepler",
            "period_days": 4.2,
            "m1_msun": 1.35,
            "mass_ratio_q": 0.78,
            "r1_rsun": 1.45,
            "r2_rsun": 1.08,
            "fillout_factor": 0.25 if morphology == "contact" else 0.0,
            "teff1_k": 6500.0,
            "teff2_k": 5650.0,
            "inclination_deg": 88.5,
            "eccentricity": 0.0,
            "omega_deg": 90.0,
            "gamma_kms": -8.5,
            "ld1_u1": 0.34,
            "ld1_u2": 0.28,
            "ld2_u1": 0.44,
            "ld2_u2": 0.23,
            "albedo1": 0.5,
            "albedo2": 0.5,
            "third_light": 0.0,
            "include_ellipsoidal": True,
            "include_reflection": True,
            "include_beaming": True,
        },
        "roche": {
            "r1_eff_rsun": 1.45,
            "r2_eff_rsun": 1.08,
            "fillout_factor": 0.25 if morphology == "contact" else 0.0,
        },
        "derived": {
            "semi_major_axis_rsun": 14.2,
            "secondary_eclipse_phase": 0.5,
        },
        "phases": phases,
    }


def test_upstream_phoebe_worker_invokes_phoebe_bundle_contract(monkeypatch):
    """Verify worker builds a PHOEBE bundle, sets morphology constraints, and normalizes outputs."""
    mod = _load_worker_module()

    calls: list[tuple] = []

    class FakeBundle:
        def __init__(self, contact_binary: bool = False):
            self.contact_binary = contact_binary
            self.times = None

        def add_constraint(self, kind: str, component: str):
            calls.append(("add_constraint", kind, component))

        def flip_constraint(self, qualifier: str, solve_for: str):
            calls.append(("flip_constraint", qualifier, solve_for))

        def set_value(self, qualifier: str, value=None, **kwargs):
            calls.append(("set_value", qualifier, value))

        def add_dataset(self, kind: str, compute_times=None, **kwargs):
            self.times = np.asarray(compute_times, dtype=float)
            calls.append(("add_dataset", kind, kwargs.get("dataset")))

        def run_compute(self, **kwargs):
            calls.append(("run_compute", kwargs.get("irrad_method"), kwargs.get("model")))

        def get_value(self, qualifier: str):
            assert self.times is not None
            phases = self.times / 4.2
            if qualifier.startswith("fluxes@lc01"):
                # Synthetic eclipse dip at phase 0 and shallower dip at +/-0.5
                dip_pri = 0.25 * np.exp(-((phases / 0.06) ** 2))
                dip_sec = 0.12 * np.exp(-(((np.abs(phases) - 0.5) / 0.06) ** 2))
                return 2.0 * (1.0 - dip_pri - dip_sec)
            if qualifier.startswith("rvs@primary@rv01"):
                return -8.5 + 80.0 * np.sin(2.0 * np.pi * phases)
            if qualifier.startswith("rvs@secondary@rv01"):
                return -8.5 - 102.5 * np.sin(2.0 * np.pi * phases)
            raise KeyError(qualifier)

    fake_phoebe = types.ModuleType("phoebe")
    fake_phoebe.__version__ = "2.5.4"
    fake_phoebe.default_binary = lambda contact_binary=False: FakeBundle(contact_binary=contact_binary)
    fake_phoebe.progressbars_off = lambda: None
    fake_phoebe.logger = lambda clevel="ERROR": None

    monkeypatch.setitem(sys.modules, "phoebe", fake_phoebe)

    for morph in ("detached", "semi_detached", "contact"):
        calls.clear()
        out = mod.run_upstream_phoebe(_sample_payload(morph))
        assert out["engine_mode"] == "upstream"
        assert out["engine_used"] == "upstream_phoebe"
        assert out["upstream_version"] == "2.5.4"
        assert "2.5.4" in out["engine_label"]
        assert len(out["flux_norm"]) == 21
        assert len(out["rv1_kms"]) == 21
        assert len(out["rv2_kms"]) == 21
        assert out["primary_eclipse_depth"] > 0.20
        assert out["secondary_eclipse_depth"] > 0.08
        assert ("set_value", "ld_mode@primary@rv01", "manual") in calls
        assert ("set_value", "ld_mode@secondary@rv01", "manual") in calls
        assert ("run_compute", "horvat", "halosight_model") in calls
        if morph == "semi_detached":
            assert ("add_constraint", "semidetached", "secondary") in calls
        if morph == "contact":
            assert ("flip_constraint", "fillout_factor@contact_envelope", "requiv@primary") in calls

    # Contact binary with fillout_factor=0.0 clamps to positive envelope value
    calls.clear()
    zero_contact = _sample_payload("contact")
    zero_contact["roche"]["fillout_factor"] = 0.0
    mod.run_upstream_phoebe(zero_contact)
    fillout_calls = [v for op, k, v in calls if op == "set_value" and k == "fillout_factor@contact_envelope"]
    assert fillout_calls and fillout_calls[-1] > 0.0
