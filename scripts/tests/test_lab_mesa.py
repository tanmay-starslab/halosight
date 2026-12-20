"""Lab contract and upstream tests for toolkits/mesa/."""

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
LAB_DIR = ROOT / "toolkits" / "mesa"
DEMO = LAB_DIR / "examples" / "demo_1msun_history.data"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _upstream_python() -> Path | None:
    if (
        subprocess.run([sys.executable, "-I", "-c", "import mesa_reader"], capture_output=True).returncode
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
        cur = Path(root) / "envs" / "dyn" / "current"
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
    assert MANIFEST["id"] == "mesa"
    assert MANIFEST["env"] == "dyn"
    assert MANIFEST["upstream"]["package"] == "mesa-reader"
    assert "$MESA_DIR" in MANIFEST["summary"]
    assert DEMO.is_file()

    (tmp_path / "mesa_reader.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "dyn" in proc.stderr and "mesa_reader" in proc.stderr


def test_missing_columns_and_empty_file_fail_loudly(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("mesa_reader not installed and CGS_TEST_ENVS_ROOT dyn env unavailable")

    empty = tmp_path / "empty.data"
    empty.write_text("   \n", encoding="utf-8")
    sub1 = tmp_path / "empty"
    sub1.mkdir()
    proc, _, ev = _run_job(py, sub1, {"data": str(empty)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "empty" in ev[-1]["error"]

    bad_cols = tmp_path / "bad_cols.data"
    bad_cols.write_text(
        '1 2\nversion_number compiler\n1 "gfortran"\n\n1 2\nfoo bar\n1.0 2.0\n',
        encoding="utf-8",
    )
    sub2 = tmp_path / "bad_h5"
    sub2.mkdir()
    proc2, _, ev2 = _run_job(py, sub2, {"data": str(bad_cols)}, _defaults(figure=False))
    assert proc2.returncode == 1
    assert "lacks required MESA" in ev2[-1]["error"], ev2


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("mesa_reader not installed and CGS_TEST_ENVS_ROOT dyn env unavailable")

    proc, job, ev = _run_job(py, tmp_path, {"data": str(DEMO)}, _defaults(figure=True))
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "mesa-reader"
    assert "$MESA_DIR" in eng[0]["step"]

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["kind"] == "mesa_history"
    assert res["n_rows"] == 12
    assert res["initial_mass_msun"] == pytest.approx(1.0)
    assert res["peak_log_l"] == pytest.approx(3.25)
    assert res["remnant_type"] == "CO White Dwarf"
    assert (job / "artifacts" / "hrd.png").is_file()

    # Spy check on mesa_reader.MesaData.read_data
    spy_code = (
        "import importlib.util, mesa_reader as mr; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        "calls = []; orig = mr.MesaData.read_data; "
        "mr.MesaData.read_data = lambda self, *a, **k: (calls.append(self.file_name), orig(self, *a, **k))[1]; "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r}, log=lambda _: None); "
        "assert len(calls) == 1, calls"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
