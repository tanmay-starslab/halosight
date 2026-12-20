"""Lab contract, offline validation, and real-upstream tests for toolkits/linetools/."""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import subprocess
import sys
import tomllib
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "linetools"
DEMO = LAB_DIR / "examples" / "demo_cos_ovi_doublet.dat"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("linetools_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import linetools"],
            capture_output=True,
        ).returncode
        == 0
    ):
        return Path(sys.executable)
    rel_py = (
        Path("venv") / "Scripts" / "python.exe"
        if os.name == "nt"
        else Path("venv") / "bin" / "python"
    )
    candidates = []
    for var in ("CGS_TEST_ENVS_ROOT", "CGS_ENVS_DIR"):
        root = os.environ.get(var)
        if root:
            candidates.append(Path(root))
    candidates.append(Path.home() / ".local" / "share" / "halosight")
    for base in candidates:
        cur = base / "envs" / "cgm" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _run_job(py: Path, tmp_path: Path, inputs: dict, options: dict):
    job = tmp_path / "job"
    job.mkdir()
    action = MANIFEST["actions"][0]
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": MANIFEST["id"],
                "action": action["id"],
                "entry": action["entry"],
                "toolkit_dir": str(LAB_DIR),
                "inputs": inputs,
                "options": options,
            }
        ),
        encoding="utf-8",
    )
    proc = subprocess.run(
        [str(py), "-I", str(RUNTIME), "--job-dir", str(job)],
        capture_output=True,
        text=True,
        timeout=300,
    )
    events = [json.loads(line) for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()]
    return proc, job, events


def _install_stub_linetools(monkeypatch):
    """Install minimal offline linetools + astropy.units stubs in sys.modules for unit tests."""
    lt_mod = types.ModuleType("linetools")
    lists_mod = types.ModuleType("linetools.lists")
    linelist_mod = types.ModuleType("linetools.lists.linelist")
    spectra_mod = types.ModuleType("linetools.spectra")
    xspec_mod = types.ModuleType("linetools.spectra.xspectrum1d")
    sline_mod = types.ModuleType("linetools.spectralline")

    class _FakeQuantity:
        def __init__(self, value):
            self.value = value

        def to_value(self, _unit):
            return self.value

        def __rmul__(self, other):
            return _FakeQuantity(other)

        def __truediv__(self, _other):
            return self

    class _FakeUnit:
        def __rmul__(self, other):
            return _FakeQuantity(other)

        def __truediv__(self, _other):
            return self

    astropy_mod = types.ModuleType("astropy")
    units_mod = types.ModuleType("astropy.units")
    units_mod.AA = _FakeUnit()
    units_mod.km = _FakeUnit()
    units_mod.s = _FakeUnit()
    astropy_mod.units = units_mod

    class _FakeLineList:
        def __init__(self, name, verbose=False):
            self.name = name

        def available_transitions(self, _wvlims, n_max_tuple=None):
            return [
                {"name": "OVI 1031", "wrest": 1031.9261, "f": 0.1325, "gamma": 4.16e8},
                {"name": "OVI 1037", "wrest": 1037.6167, "f": 0.0658, "gamma": 4.09e8},
            ]

    class _FakeXSpec:
        @classmethod
        def from_tuple(cls, ituple):
            return cls()

    class _FakeLimits:
        def set(self, _lims):
            pass

    class _FakeAbsLine:
        def __init__(self, wrest_q, z=0.0, linelist=None):
            self.wrest = float(wrest_q.value)
            self.analy = {}
            self.limits = _FakeLimits()
            self.attrib = {}

        def measure_restew(self):
            is_strong = self.wrest < 1035.0
            self.attrib["EW"] = _FakeQuantity(0.11 if is_strong else 0.06)
            self.attrib["sig_EW"] = _FakeQuantity(0.005)

        def measure_aodm(self):
            self.attrib["logN"] = 14.12
            self.attrib["sig_logN"] = 0.02
            self.attrib["flag_N"] = 1

    linelist_mod.LineList = _FakeLineList
    xspec_mod.XSpectrum1D = _FakeXSpec
    sline_mod.AbsLine = _FakeAbsLine

    monkeypatch.setitem(sys.modules, "astropy", astropy_mod)
    monkeypatch.setitem(sys.modules, "astropy.units", units_mod)
    monkeypatch.setitem(sys.modules, "linetools", lt_mod)
    monkeypatch.setitem(sys.modules, "linetools.lists", lists_mod)
    monkeypatch.setitem(sys.modules, "linetools.lists.linelist", linelist_mod)
    monkeypatch.setitem(sys.modules, "linetools.spectra", spectra_mod)
    monkeypatch.setitem(sys.modules, "linetools.spectra.xspectrum1d", xspec_mod)
    monkeypatch.setitem(sys.modules, "linetools.spectralline", sline_mod)


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "linetools"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "linetools"
    assert MANIFEST["upstream"]["backend_id"] == "linetools"
    assert DEMO.is_file()

    # Static-import hygiene: adapter.py must not use dynamic importlib.import_module or __import__
    tree = ast.parse((LAB_DIR / "adapter.py").read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Attribute) and fn.attr == "import_module":
                raise AssertionError("adapter.py must not call import_module")
            if isinstance(fn, ast.Name) and fn.id == "__import__":
                raise AssertionError("adapter.py must not call __import__")

    # run_script must produce valid standalone Python with no halosight imports
    mod = _load_adapter()
    script = mod.run_script("analyze", {"spectrum": "inputs/spectrum__demo.dat"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block linetools in a clean isolated subprocess so missing-env error is verified even on SOL
    blocker = tmp_path / "linetools.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "linetools" in proc.stderr


def test_offline_validation_and_stub_analyze(tmp_path, monkeypatch):
    _install_stub_linetools(monkeypatch)
    mod = _load_adapter()

    with pytest.raises(ValueError, match="strictly less than"):
        mod.compute(str(DEMO), _defaults(v_min_kms=100.0, v_max_kms=-100.0))

    short = tmp_path / "short.dat"
    short.write_text("1265.0 1.0 0.05\n1265.1 0.9 0.05\n", encoding="utf-8")
    with pytest.raises(ValueError, match="at least 16 pixels"):
        mod.compute(str(short), _defaults())

    unsorted = tmp_path / "unsorted.dat"
    unsorted.write_text("\n".join(f"{1270.0 - i * 0.1:.3f} 1.0 0.05" for i in range(30)) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="strictly increasing"):
        mod.compute(str(unsorted), _defaults())

    oob = tmp_path / "oob.dat"
    oob.write_text("\n".join(f"{5000.0 + i * 0.1:.3f} 1.0 0.05" for i in range(40)) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="No transitions from LineList"):
        mod.compute(str(oob), _defaults())

    # Full stubbed compute + action path via LabContext
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_lt", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)
    job = tmp_path / "offline_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.analyze(ctx, {"spectrum": str(DEMO)}, _defaults(figure=False))
    finally:
        ctx.close()
    assert summary["n_measured"] == 2
    assert summary["n_detected"] == 2
    assert (job / "artifacts" / "lines.json").is_file()
    assert (job / "artifacts" / "ions.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()


def test_invalid_spectrum_inputs_fail_loudly_upstream(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("linetools not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")

    bad_short = tmp_path / "short.dat"
    bad_short.write_text("1265.0 1.0 0.05\n1265.1 0.9 0.05\n", encoding="utf-8")
    bad_unsorted = tmp_path / "unsorted.dat"
    bad_unsorted.write_text("\n".join(f"{1270.0 - i * 0.1:.3f} 1.0 0.05" for i in range(30)) + "\n")
    bad_oob = tmp_path / "oob.dat"
    bad_oob.write_text("\n".join(f"{5000.0 + i * 0.1:.3f} 1.0 0.05" for i in range(40)) + "\n")

    for bad_file, opts, expected_msg in [
        (bad_short, _defaults(figure=False), "at least 16 pixels"),
        (bad_unsorted, _defaults(figure=False), "strictly increasing"),
        (bad_oob, _defaults(figure=False), "No transitions from LineList"),
        (DEMO, _defaults(figure=False, v_min_kms=50.0, v_max_kms=-50.0), "strictly less than"),
    ]:
        sub = tmp_path / f"{bad_file.stem}_{expected_msg.replace(' ', '_')[:12]}"
        sub.mkdir()
        proc, _, ev = _run_job(py, sub, {"spectrum": str(bad_file)}, opts)
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
        assert expected_msg in ev[-1]["error"], ev[-1]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("linetools not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")

    opts = _defaults(figure=True)
    proc, job, ev = _run_job(py, tmp_path, {"spectrum": str(DEMO)}, opts)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "linetools" and eng[0]["version"] == "0.3.2"

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["n_pixels"] == 320
    assert res["n_measured"] >= 2
    assert res["n_detected"] >= 2
    ovi_rows = [r for r in res["lines"] if r["ion"] == "OVI" and r["detected"]]
    assert len(ovi_rows) == 2
    assert all(13.8 < r["log_n_aodm"] < 14.5 for r in ovi_rows)
    ovi_ion = [i for i in res["ions"] if i["ion"] == "OVI"][0]
    assert ovi_ion["status"] == "detected" and ovi_ion["n_detected"] == 2
    assert (job / "artifacts" / "lines.png").is_file()

    # Spy check: confirm AbsLine.measure_restew and measure_aodm execute in the upstream python
    spy_code = (
        "import importlib.util; from linetools.spectralline import AbsLine; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        "ew_calls, aodm_calls = [], []; "
        "orig_ew, orig_aodm = AbsLine.measure_restew, AbsLine.measure_aodm; "
        "AbsLine.measure_restew = lambda self, *a, **k: (ew_calls.append(float(self.wrest.value)), orig_ew(self, *a, **k))[1]; "
        "AbsLine.measure_aodm = lambda self, *a, **k: (aodm_calls.append(float(self.wrest.value)), orig_aodm(self, *a, **k))[1]; "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r}, log=lambda _: None); "
        "assert len(ew_calls) >= 2 and len(aodm_calls) >= 2, (ew_calls, aodm_calls)"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    # Standalone run.py must reproduce artifacts/results.json bit-for-bit
    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
