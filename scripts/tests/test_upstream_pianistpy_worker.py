"""Unit and contract tests for scripts/upstream_pianistpy_worker.py."""

from __future__ import annotations

import builtins
import json
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import upstream_pianistpy_worker as worker  # noqa: E402


def _make_fake_pianistpy(version: str = "1.0.2") -> types.ModuleType:
    """Create a minimal faithful mock of the pianistpy 1.0.2 public API."""
    mod = types.ModuleType("pianistpy")
    mod.__version__ = version  # type: ignore[attr-defined]

    class FakeProfile:
        def __init__(self, kind: str, gamma: float = 1.0) -> None:
            self.kind = kind
            self.gamma = gamma
            self.mass_total = 1.0

        def mass(self, r: float) -> float:
            return float(np.log(1.0 + r) - r / (1.0 + r))

    class DoublePowerLaw:
        def __init__(self, rho_alpha: float = 1.0, rho_beta: float = 4.0, rho_gamma: float = 1.0) -> None:
            self.kind = "dehnen"
            self.gamma = rho_gamma
            self.mass_total = 1.0

        @staticmethod
        def nfw() -> FakeProfile:
            return FakeProfile("nfw")

        @staticmethod
        def hernquist() -> FakeProfile:
            return FakeProfile("hernquist")

        @staticmethod
        def plummer() -> FakeProfile:
            return FakeProfile("plummer")

    class Anisotropy:
        def __init__(self, beta_c: float = 0.0, r_a: float | None = None, kind: str = "I") -> None:
            self.beta_c = beta_c
            self.r_a = r_a
            self.kind = kind

    class Component:
        def __init__(self, profile: Any, anisotropy: Any) -> None:
            self.profile = profile
            self.anisotropy = anisotropy

    class Truncation:
        def __init__(self, r_t: float) -> None:
            self.r_t = r_t

    class Validation:
        tier = "A"

    class Model:
        def __init__(self, component: Component, truncation: Truncation) -> None:
            self.component = component
            self.truncation = truncation
            self.validation = Validation()

    class Sampled:
        def __init__(self, n: int, seed: int) -> None:
            rng = np.random.default_rng(seed)
            self.position = rng.normal(0.0, 1.0, size=(n, 3))
            self.velocity = rng.normal(0.0, 0.5, size=(n, 3))
            self.mass = np.full(n, 1.0 / n, dtype=float)

    class Sampler:
        def __init__(self, model: Model) -> None:
            self.model = model

        def sample(self, n: int, seed: int = 42) -> Sampled:
            return Sampled(n, seed)

    mod.DoublePowerLaw = DoublePowerLaw  # type: ignore[attr-defined]
    mod.Anisotropy = Anisotropy  # type: ignore[attr-defined]
    mod.Component = Component  # type: ignore[attr-defined]
    mod.Truncation = Truncation  # type: ignore[attr-defined]
    mod.solve = lambda comp, trunc: Model(comp, trunc)  # type: ignore[attr-defined]
    mod.Sampler = Sampler  # type: ignore[attr-defined]
    return mod


def test_missing_pianistpy_returns_honest_analytical_preview(monkeypatch: pytest.MonkeyPatch) -> None:
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "pianistpy":
            raise ImportError("No module named 'pianistpy'")
        return real_import(name, *args, **kwargs)

    monkeypatch.delitem(sys.modules, "pianistpy", raising=False)
    monkeypatch.setattr(builtins, "__import__", fake_import)

    out = worker.run_upstream_pianistpy({"profile": "nfw", "n_particles": 64})
    assert out["ok"] is False
    assert out["toolkit"] == "pianistpy"
    assert out["engine_mode"] == "analytical_preview"
    assert "pianistpy" in out["error"].lower()


@pytest.mark.parametrize(
    ("profile", "anisotropy"),
    [
        ("nfw", "osipkov_merritt"),
        ("hernquist", "isotropic"),
        ("dehnen", "cuddeford"),
        ("plummer", "isotropic"),
    ],
)
def test_upstream_pianistpy_executes_and_reports_provenance(
    monkeypatch: pytest.MonkeyPatch,
    profile: str,
    anisotropy: str,
) -> None:
    fake_pp = _make_fake_pianistpy("1.0.2")
    fake_jax = types.ModuleType("jax")
    fake_jax.__version__ = "0.6.2"  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pianistpy", fake_pp)
    monkeypatch.setitem(sys.modules, "jax", fake_jax)

    out = worker.run_upstream_pianistpy(
        {
            "profile": profile,
            "anisotropy": anisotropy,
            "mass_msun": 1.0e11,
            "r_s_kpc": 5.0,
            "dehnen_gamma": 1.5,
            "r_a_kpc": 10.0,
            "beta_0": 0.2,
            "r_t_kpc": 80.0,
            "n_particles": 96,
            "seed": 7,
        }
    )
    assert out["ok"] is True
    assert out["toolkit"] == "pianistpy"
    assert out["engine_mode"] == "upstream"
    assert out["version"] == "1.0.2"
    assert out["engine_used"] == "upstream_pianistpy (1.0.2)"
    assert out["jax_version"] == "0.6.2"
    assert out["validation_tier"] == "A"
    assert out["n_particles"] == 96
    assert len(out["particles"]) == 96
    assert out["virial"]["total_mass_msun"] > 0.0
    assert out["virial"]["virial_ratio_2t_over_w"] > 0.0
    assert "pianistpy 1.0.2" in out["provenance_note"]


def test_upstream_pianistpy_rejects_invalid_parameters(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "pianistpy", _make_fake_pianistpy("1.0.2"))

    for bad in [
        {"mass_msun": -1.0},
        {"r_s_kpc": 0.0},
        {"r_s_kpc": 20.0, "r_t_kpc": 10.0},
        {"profile": "invalid_profile"},
        {"anisotropy": "invalid_aniso"},
    ]:
        out = worker.run_upstream_pianistpy(bad)
        assert out["ok"] is False
        assert out["engine_mode"] == "analytical_preview"


def test_cli_stdin_invalid_json_returns_structured_fallback() -> None:
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "upstream_pianistpy_worker.py")],
        input="{bad json",
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert proc.returncode == 0
    data = json.loads(proc.stdout)
    assert data["ok"] is False
    assert data["toolkit"] == "pianistpy"
    assert data["engine_mode"] == "analytical_preview"
