"""Unit tests for scripts/upstream_galapy_worker.py."""

from __future__ import annotations

import builtins
import io
import json
import sys
import types
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import upstream_galapy_worker as worker  # noqa: E402


def test_galapy_worker_honest_fallback_when_galapy_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    real_import = builtins.__import__

    def _blocked_import(name: str, *args: object, **kwargs: object) -> object:
        if name == "galapy" or name.startswith("galapy."):
            raise ModuleNotFoundError("No module named 'galapy'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _blocked_import)
    out = worker.run_upstream_galapy({"redshift": 2.0, "age_gyr": 0.4})
    assert out["ok"] is False
    assert out["toolkit"] == "galapy"
    assert out["engine_mode"] == "analytical_preview"
    assert "galapy-fit" in out["error"]


def test_galapy_worker_executes_gxy_upstream_path(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_galapy = types.ModuleType("galapy")
    fake_galapy.__version__ = "0.6.2"

    fake_galaxy = types.ModuleType("galapy.Galaxy")

    class _FakeGXY:
        def __init__(self, age: float, redshift: float, **_kw: object) -> None:
            self.age = age
            self.redshift = redshift

        def set_parameters(self, **kwargs: object) -> None:
            self.params = kwargs

        def wl(self, obs: bool = True) -> list[float]:
            assert obs is True
            return [1000.0 * (i + 1) for i in range(16)]

        def get_SED(self) -> list[float]:
            return [0.25 * (i + 1) for i in range(16)]

    fake_galaxy.GXY = _FakeGXY  # type: ignore[attr-defined]

    fake_cosmo = types.ModuleType("galapy.Cosmology")

    class _FakeCSM:
        def __init__(self, name: str = "Planck18") -> None:
            pass

        def DL(self, z: float) -> float:
            return 15800.0 + z

    fake_cosmo.CSM = _FakeCSM  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "galapy", fake_galapy)
    monkeypatch.setitem(sys.modules, "galapy.Galaxy", fake_galaxy)
    monkeypatch.setitem(sys.modules, "galapy.Cosmology", fake_cosmo)
    monkeypatch.setattr(worker.importlib.metadata, "version", lambda name: "0.6.2")

    out = worker.run_upstream_galapy({"redshift": 2.5, "age_gyr": 0.45, "sfh_kind": "in_situ"})
    assert out["ok"] is True
    assert out["toolkit"] == "galapy"
    assert out["engine_mode"] == "upstream"
    assert out["engine_used"] == "upstream_galapy (0.6.2)"
    assert out["version"] == "0.6.2"
    assert out["execution_path"] == "galapy.Galaxy.GXY"
    assert len(out["sed_samples"]) == 16
    assert out["luminosity_distance_mpc"] == pytest.approx(15802.5)


def test_galapy_worker_falls_back_to_csm_sfh_when_ssp_tables_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_galapy = types.ModuleType("galapy")
    fake_galapy.__version__ = "0.6.2"

    fake_galaxy = types.ModuleType("galapy.Galaxy")

    class _MissingSspGXY:
        def __init__(self, **_kwargs: object) -> None:
            raise FileNotFoundError("SSP HDF5 table not downloaded")

    fake_galaxy.GXY = _MissingSspGXY  # type: ignore[attr-defined]

    fake_cosmo = types.ModuleType("galapy.Cosmology")

    class _FakeCSM:
        def __init__(self, name: str = "Planck18") -> None:
            pass

        def DL(self, z: float) -> float:
            return 10000.0 * z

    fake_cosmo.CSM = _FakeCSM  # type: ignore[attr-defined]

    fake_sfh = types.ModuleType("galapy.StarFormationHistory")

    class _FakeSFH:
        def __init__(self, model: str = "insitu") -> None:
            self.model = model

        def __call__(self, age_yr: float) -> float:
            return 42.5 if age_yr > 0 else 0.0

    fake_sfh.SFH = _FakeSFH  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "galapy", fake_galapy)
    monkeypatch.setitem(sys.modules, "galapy.Galaxy", fake_galaxy)
    monkeypatch.setitem(sys.modules, "galapy.Cosmology", fake_cosmo)
    monkeypatch.setitem(sys.modules, "galapy.StarFormationHistory", fake_sfh)
    monkeypatch.setattr(worker.importlib.metadata, "version", lambda name: "0.6.2")

    out = worker.run_upstream_galapy({"redshift": 1.5, "age_gyr": 0.5, "sfh_kind": "delayed_exponential"})
    assert out["ok"] is True
    assert out["engine_mode"] == "upstream"
    assert out["execution_path"] == "galapy.Cosmology.CSM+StarFormationHistory.SFH"
    assert out["sfh_model"] == "delayedexp"
    assert out["luminosity_distance_mpc"] == pytest.approx(15000.0)
    assert out["sfr_msun_yr"] == pytest.approx(42.5)
    assert "SSP HDF5 table not downloaded" in out["provenance_note"]


def test_galapy_worker_main_rejects_invalid_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(sys, "stdin", io.StringIO("{not-json"))
    rc = worker.main()
    assert rc == 0
    parsed = json.loads(capsys.readouterr().out)
    assert parsed["ok"] is False
    assert parsed["engine_mode"] == "analytical_preview"
