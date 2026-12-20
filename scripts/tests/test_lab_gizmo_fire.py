"""Lab contract and upstream tests for toolkits/gizmo-fire/."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "gizmo-fire"
DEMO = LAB_DIR / "examples" / "demo_fire2_snap.hdf5"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import gizmo_analysis, h5py"], capture_output=True
        ).returncode
        == 0
    ):
        return Path(sys.executable)
    rel_py = (
        Path("venv") / "Scripts" / "python.exe"
        if os.name == "nt"
        else Path("venv") / "bin" / "python"
    )
    for var in ("CGS_TEST_ENVS_ROOT", "CGS_ENVS_DIR"):
        root = os.environ.get(var)
        if not root:
            continue
        cur = Path(root) / "envs" / "cgm" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _run_job(py: Path, tmp_path: Path, inputs: dict, options: dict):
    job = tmp_path / "job"
    job.mkdir()
    action = MANIFEST["actions"][0]
    (job / "request.json").write_text(json.dumps({
        "toolkit": MANIFEST["id"],
        "action": action["id"],
        "entry": action["entry"],
        "toolkit_dir": str(LAB_DIR),
        "inputs": inputs,
        "options": options,
    }))
    proc = subprocess.run(
        [str(py), "-I", str(RUNTIME), "--job-dir", str(job)],
        capture_output=True, text=True, timeout=300,
    )
    events = [json.loads(line) for line in (job / "events.ndjson").read_text().splitlines()]
    return proc, job, events


def test_manifest_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "gizmo-fire"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "gizmo-analysis"
    assert DEMO.is_file()

    (tmp_path / "gizmo_analysis.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "gizmo_analysis" in proc.stderr


def test_malformed_hdf5_fails_loudly(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("gizmo_analysis/h5py not installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    bad = tmp_path / "bad.hdf5"
    bad.write_text("not hdf5\n", encoding="utf-8")
    proc, _, ev = _run_job(py, tmp_path, {"snapshot": str(bad)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "HDF5" in ev[-1]["error"]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("gizmo_analysis/h5py not installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    proc, job, ev = _run_job(py, tmp_path, {"snapshot": str(DEMO)}, _defaults(figure=True))
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "gizmo-analysis"

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["n_gas"] == 24
    assert res["n_star"] == 6
    assert res["redshift"] == pytest.approx(0.5)
    assert res["sfr_10myr_msun_yr"] > 0.0
    assert res["mdot_out_025rvir_msun_yr"] > 0.0
    assert res["v_out_95_025rvir_kms"] > 100.0
    assert res["eta_m_025rvir"] > 0.0
    assert (job / "artifacts" / "outflow.png").is_file()

    # Spy check on gizmo_analysis.io.Read.read_snapshots
    spy_code = (
        "import importlib.util, gizmo_analysis as gizmo; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        "calls = []; orig = gizmo.io.Read.read_snapshots; "
        "gizmo.io.Read.read_snapshots = lambda *a, **k: (calls.append(k.get('species')), orig(*a, **k))[1]; "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r}, log=lambda _: None); "
        "assert calls and 'gas' in calls[0], calls"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
