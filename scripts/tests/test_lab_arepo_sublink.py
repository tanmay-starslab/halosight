"""Lab contract and upstream tests for toolkits/arepo-sublink/."""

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
LAB_DIR = ROOT / "toolkits" / "arepo-sublink"
DEMO = LAB_DIR / "examples" / "demo_tng_subhalo.hdf5"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import illustris_python, h5py"], capture_output=True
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
    assert MANIFEST["id"] == "arepo-sublink"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "illustris-python"
    assert DEMO.is_file()

    (tmp_path / "illustris_python.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "illustris_python" in proc.stderr


def test_non_hdf5_and_missing_header_fail_loudly(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("illustris_python/h5py not installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    bad_text = tmp_path / "not_hdf5.hdf5"
    bad_text.write_text("plain text\n", encoding="utf-8")
    sub1 = tmp_path / "bad_text"
    sub1.mkdir()
    proc, _, ev = _run_job(py, sub1, {"dataset": str(bad_text)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "HDF5" in ev[-1]["error"]

    bad_h5 = tmp_path / "no_header.hdf5"
    subprocess.run(
        [str(py), "-I", "-c", f"import h5py; h5py.File({str(bad_h5)!r}, 'w').create_group('Other')"],
        check=True, capture_output=True, text=True,
    )
    sub2 = tmp_path / "bad_h5"
    sub2.mkdir()
    proc2, _, ev2 = _run_job(py, sub2, {"dataset": str(bad_h5)}, _defaults(figure=False))
    assert proc2.returncode == 1
    assert "/Header" in ev2[-1]["error"]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("illustris_python/h5py not installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    proc, job, ev = _run_job(py, tmp_path, {"dataset": str(DEMO)}, _defaults(figure=True))
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "illustris-python"

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["dataset_kind"] == "snapshot"
    assert res["n_gas_cells"] == 32
    assert res["n_star_particles"] == 8
    assert res["redshift"] == pytest.approx(0.5)
    assert res["total_gas_mass_msun"] > 0.0
    assert (job / "artifacts" / "overview.png").is_file()

    # Spy check on illustris_python.snapshot.loadSubset
    spy_code = (
        "import importlib.util, illustris_python as il; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        "calls = []; orig = il.snapshot.loadSubset; "
        "il.snapshot.loadSubset = lambda *a, **k: (calls.append(a[2]), orig(*a, **k))[1]; "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r}, log=lambda _: None); "
        "assert 'gas' in calls, calls"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
