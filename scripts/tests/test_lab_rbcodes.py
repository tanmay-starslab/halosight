"""Lab contract and upstream tests for toolkits/rbcodes/."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "rbcodes"
DEMO = LAB_DIR / "examples" / "demo_cos_ovi_1032.dat"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("rbcodes_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run([sys.executable, "-I", "-c", "import rbcodes"], capture_output=True).returncode
        == 0
    ):
        return Path(sys.executable)
    for root in (
        os.environ.get("CGS_TEST_ENVS_ROOT"),
        "/scratch/tsingh65/cgm_work/lbp_envs",
    ):
        if not root:
            continue
        cur = Path(root) / "envs" / "cgm" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / "venv" / "bin" / "python"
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
    assert MANIFEST["id"] == "rbcodes"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "rbcodes"
    assert DEMO.is_file()

    # Block rbcodes in a clean isolated subprocess so missing-env error is verified even on Sol
    blocker = tmp_path / "rbcodes.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, { _defaults(figure=False)!r })"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "rbcodes" in proc.stderr


def test_invalid_spectrum_inputs_fail_loudly(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("rbcodes not installed and Sol cgm env unavailable")

    bad_short = tmp_path / "short.dat"
    bad_short.write_text("1265.0 1.0 0.05\n1265.1 0.9 0.05\n", encoding="utf-8")
    bad_unsorted = tmp_path / "unsorted.dat"
    bad_unsorted.write_text("\n".join(f"{1270.0 - i * 0.1:.3f} 1.0 0.05" for i in range(30)) + "\n")
    bad_oob = tmp_path / "oob.dat"
    bad_oob.write_text("\n".join(f"{5000.0 + i * 0.1:.3f} 1.0 0.05" for i in range(40)) + "\n")

    for bad_file, expected_msg in [
        (bad_short, "at least 16 pixels"),
        (bad_unsorted, "strictly increasing"),
        (bad_oob, "does not cover requested"),
    ]:
        sub = tmp_path / bad_file.stem
        sub.mkdir()
        proc, _, ev = _run_job(py, sub, {"spectrum": str(bad_file)}, _defaults(figure=False))
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
        assert expected_msg in ev[-1]["error"], ev[-1]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("rbcodes not installed and Sol cgm env unavailable")

    opts = _defaults(figure=True)
    proc, job, ev = _run_job(py, tmp_path, {"spectrum": str(DEMO)}, opts)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "rbcodes"

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["ew_rest_ma"] > 100.0
    assert res["log_n_aodm"] > 13.5
    assert res["n_pixels"] == 201
    assert (job / "artifacts" / "spectrum.png").is_file()

    # Spy check: confirm rb_spec.compute_EW is what computes when running in the upstream python
    spy_code = (
        f"import importlib.util; from rbcodes.GUIs.rb_spec import rb_spec; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        f"m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"calls = []; orig = rb_spec.compute_EW; "
        f"rb_spec.compute_EW = lambda self, *a, **k: (calls.append(a[0]), orig(self, *a, **k))[1]; "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r}, log=lambda _: None); "
        f"assert calls == [1031.9261], calls"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    # Standalone run.py must reproduce artifacts/results.json bit-for-bit
    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
