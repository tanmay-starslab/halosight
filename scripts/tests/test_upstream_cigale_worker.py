"""Functional unit tests for scripts/upstream_cosmo_igm_worker.py::run_cigale."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = REPO_ROOT / "scripts" / "upstream_cosmo_igm_worker.py"


def _load_worker():
    name = "upstream_cosmo_igm_worker_test"
    spec = importlib.util.spec_from_file_location(name, WORKER_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(name, None)
        raise
    return mod


SAMPLE_INI = """# HaloSight CIGALE config
data_file = observations.txt
parameters_file =
sed_modules = sfhdelayed, bc03, dustatt_modified_starburst, dl2014, skirtor2016, radio, redshifting
analysis_method = pdf_analysis
cores = 4
bands = galex.FUV, sdss.gp, sdss.rp
[sed_modules_params]
  [[redshifting]]
    redshift = 0.05
"""


def test_run_cigale_fails_cleanly_when_pcigale_missing(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_worker()
    monkeypatch.setitem(sys.modules, "pcigale", None)
    with pytest.raises(SystemExit) as exc:
        mod.run_cigale({"pcigale_ini": SAMPLE_INI, "redshift": 0.1})
    assert exc.value.code == 2
    out = json.loads(capsys.readouterr().out.strip())
    assert out["ok"] is False
    assert out["toolkit"] == "cigale"
    assert out["engine_mode"] == "analytical_preview"
    assert "pcigale" in out["error"].lower()


def test_run_cigale_fails_when_ini_missing(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_worker()
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"
    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    with pytest.raises(SystemExit) as exc:
        mod.run_cigale({"pcigale_ini": "   ", "redshift": 0.1})
    assert exc.value.code == 2
    out = json.loads(capsys.readouterr().out.strip())
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"


def test_run_cigale_fails_when_pcigale_check_exits_nonzero(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_worker()
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"

    def fake_run(cmd, cwd, capture_output, text, timeout, check, env=None):
        assert cmd[-2:] == ["pcigale", "check"]
        return subprocess.CompletedProcess(cmd, 2, stdout="", stderr="invalid module parameter")

    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    with pytest.raises(SystemExit) as exc:
        mod.run_cigale({"pcigale_ini": SAMPLE_INI, "redshift": 0.2})
    assert exc.value.code == 2
    out = json.loads(capsys.readouterr().out.strip())
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"
    assert "invalid module parameter" in out["error"]


def test_run_cigale_fails_when_pcigale_run_exits_nonzero(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_worker()
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"

    calls: list[list[str]] = []

    def fake_run(cmd, cwd, capture_output, text, timeout, check, env=None):
        calls.append(cmd)
        if cmd[-1] == "check":
            return subprocess.CompletedProcess(cmd, 0, stdout="check ok", stderr="")
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="database missing")

    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    with pytest.raises(SystemExit) as exc:
        mod.run_cigale({"pcigale_ini": SAMPLE_INI, "redshift": 0.2})
    assert exc.value.code == 2
    assert len(calls) == 2
    out = json.loads(capsys.readouterr().out.strip())
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"
    assert "database missing" in out["error"]


def test_run_cigale_writes_observations_for_uploaded_rows_and_runs_both_steps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker()
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"

    captured: dict[str, object] = {}

    def fake_run(cmd, cwd, capture_output, text, timeout, check, env=None):
        if cmd[-1] == "check":
            captured["ini"] = (Path(cwd) / "pcigale.ini").read_text(encoding="utf-8")
            obs_file = Path(cwd) / "observations.txt"
            captured["obs_exists"] = obs_file.is_file()
            captured["obs_text"] = obs_file.read_text(encoding="utf-8") if obs_file.is_file() else ""
            return subprocess.CompletedProcess(cmd, 0, stdout="check ok", stderr="")
        os.makedirs(Path(cwd) / "out", exist_ok=True)
        return subprocess.CompletedProcess(cmd, 0, stdout="run ok", stderr="")

    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    res = mod.run_cigale(
        {
            "pcigale_ini": SAMPLE_INI,
            "redshift": 0.35,
            "uploaded_rows": [
                {"band": "sdss.gp", "f_nu_mjy": 1.25, "f_nu_err_mjy": 0.12},
                {"band": "sdss.rp", "f_nu_mjy": 2.40, "f_nu_err_mjy": 0.20},
            ],
        }
    )

    assert res["ok"] is True
    assert res["toolkit"] == "cigale"
    assert res["engine_mode"] == "upstream"
    assert res["version"] == "2022.1"
    assert res["summary"]["analysis_method"] == "pdf_analysis"
    assert res["summary"]["observations_written"] is True
    assert res["summary"]["uploaded_row_count"] == 2
    assert captured["obs_exists"] is True
    obs_text = str(captured["obs_text"])
    assert "sdss.gp" in obs_text and "sdss.gp_err" in obs_text
    assert "0.350000" in obs_text
    ini_text = str(captured["ini"])
    assert "data_file = observations.txt" in ini_text
    assert "analysis_method = pdf_analysis" in ini_text
    assert "cores = 1" in ini_text


def test_run_cigale_switches_to_savefluxes_when_no_uploaded_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker()
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"

    captured_ini = ""

    def fake_run(cmd, cwd, capture_output, text, timeout, check, env=None):
        nonlocal captured_ini
        if cmd[-1] == "check":
            captured_ini = (Path(cwd) / "pcigale.ini").read_text(encoding="utf-8")
            assert not (Path(cwd) / "observations.txt").exists()
        return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    res = mod.run_cigale({"pcigale_ini": SAMPLE_INI, "redshift": 0.15, "uploaded_rows": []})

    assert res["ok"] is True
    assert res["summary"]["analysis_method"] == "savefluxes"
    assert res["summary"]["observations_written"] is False
    assert "analysis_method = savefluxes" in captured_ini
    assert "data_file =" in captured_ini
    assert "cores = 1" in captured_ini


def test_cigale_followed_by_astropy_test_in_same_pytest_process() -> None:
    """Regression: patching pcigale via monkeypatch must not evict astropy from sys.modules."""
    pytest.importorskip("astropy.io.fits")
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            str(REPO_ROOT / "scripts" / "tests" / "test_upstream_cigale_worker.py"),
            str(REPO_ROOT / "scripts" / "tests" / "test_upstream_lenstronomy_worker.py"),
            "-k",
            "test_run_cigale_writes_observations_for_uploaded_rows_and_runs_both_steps "
            "or test_load_data_parses_fits_cutout_when_astropy_installed",
        ],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode == 0, f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    assert "2 passed" in proc.stdout


def test_extract_cigale_outputs_separates_savefluxes_metrics_from_photometry(
    tmp_path: Path,
) -> None:
    """In savefluxes mode, physical properties without best./bayes. prefixes must land in metrics, not photometry."""
    astropy_table = pytest.importorskip("astropy.table")
    mod = _load_worker()

    out_dir = tmp_path / "out"
    out_dir.mkdir()
    tbl = astropy_table.Table(
        {
            "id": [0],
            "sfh.sfr": [12.4],
            "stellar.m_star": [3.5e10],
            "dust.luminosity": [1.8e37],
            "agn.fracAGN": [0.15],
            "galex.FUV": [0.042],
            "sdss.gp": [0.85],
            "sdss.gp_err": [0.04],
        }
    )
    tbl.write(out_dir / "results.fits", overwrite=True)

    metrics, _sed, photometry = mod._extract_cigale_outputs(str(out_dir))
    assert metrics["sfh.sfr"] == pytest.approx(12.4)
    assert metrics["stellar.m_star"] == pytest.approx(3.5e10)
    assert metrics["dust.luminosity"] == pytest.approx(1.8e37)
    assert metrics["agn.fracAGN"] == pytest.approx(0.15)
    bands = {p["band"] for p in photometry}
    assert bands == {"galex.FUV", "sdss.gp"}


def test_patch_cigale_ini_neutralizes_parameters_file_and_mixed_case_data_file() -> None:
    """Cycle 4 security: user-supplied pcigale.ini must not read arbitrary host files via parameters_file or DATA_FILE."""
    mod = _load_worker()
    hostile_ini = (
        "DATA_FILE = /etc/shadow\n"
        "Parameters_File = /etc/passwd\n"
        "CORES = 64\n"
        "analysis_method = pdf_analysis\n"
        "[[redshifting]]\n"
        "  redshift = 0.2\n"
    )
    patched, method = mod._patch_cigale_ini(
        hostile_ini,
        has_observations=False,
        obs_bands=[],
        redshift=0.25,
    )
    assert method == "savefluxes"
    assert "/etc/shadow" not in patched
    assert "/etc/passwd" not in patched
    assert "data_file =" in patched
    assert "parameters_file =" in patched
    assert "cores = 1" in patched
    assert "redshift = 0.250000" in patched


