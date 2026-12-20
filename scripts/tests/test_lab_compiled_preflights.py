"""Manifest, static-import hygiene, and missing-binary preflight tests for the 7 compiled-binary labs."""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"

COMPILED_LABS = [
    ("cloudy", "needs cloudy, not installed", "CLOUDY_EXE", "nublado.org"),
    ("vpfit", "needs vpfit, not installed", "VPFIT_EXE", "people.ast.cam.ac.uk/~rfc/vpfit.html"),
    ("xspec", "needs xspec, not installed", "XSPEC_EXE", "heasarc.gsfc.nasa.gov/xanadu/xspec"),
    ("skirt", "needs skirt, not installed", "SKIRT_EXE", "skirt.ugent.be"),
    ("rascas", "needs rascas, not installed", "RASCAS_EXE", "rascas.readthedocs.io"),
    ("thor", "needs thor, not installed", "THOR_EXE", "github.com/cbyrohl/thor"),
    ("athena", "needs athena, not installed", "ATHENA_EXE", "athena-astro.org"),
]

CLEAR_ENV_KEYS = (
    "CLOUDY_EXE",
    "VPFIT_EXE",
    "HEADAS",
    "XSPEC_EXE",
    "SKIRT_EXE",
    "RADMC3D_EXE",
    "RASCAS_EXE",
    "COLT_EXE",
    "THOR_EXE",
    "ATHENA_EXE",
    "PLUTO_EXE",
)


def _load_manifest(lab_id: str) -> dict:
    return tomllib.loads((ROOT / "toolkits" / lab_id / "toolkit.toml").read_text(encoding="utf-8"))


def _load_adapter(lab_id: str):
    path = ROOT / "toolkits" / lab_id / "adapter.py"
    spec = importlib.util.spec_from_file_location(f"test_adapter_{lab_id}", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _defaults(manifest: dict, **overrides) -> dict:
    opts = {o["id"]: o["default"] for o in manifest.get("options", [])}
    opts.update(overrides)
    return opts


def _clean_env(blocker_dir: Path | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in CLEAR_ENV_KEYS}
    env["PATH"] = ""
    if blocker_dir is not None:
        env["PYTHONPATH"] = str(blocker_dir)
    else:
        env.pop("PYTHONPATH", None)
    return env


def _write_pkg_blockers(blocker_dir: Path) -> None:
    for pkg in ("xspec", "thor", "athena_read"):
        (blocker_dir / f"{pkg}.py").write_text(
            f"raise ImportError('blocked {pkg} for preflight test')\n",
            encoding="utf-8",
        )


def _run_direct_compute(
    lab_id: str,
    inputs: dict,
    options: dict,
    env: dict[str, str],
    extra_sys_path: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    prefix = f"import sys; sys.path.insert(0, {str(extra_sys_path)!r}); " if extra_sys_path else ""
    code = (
        f"{prefix}import importlib.util, json; "
        f"s = importlib.util.spec_from_file_location('ad', {str(ROOT / 'toolkits' / lab_id / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"res = m.compute({inputs!r}, {options!r}); "
        "print('__RESULT_JSON__=' + json.dumps(res))"
    )
    return subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
    )


def _extract_direct_result(proc: subprocess.CompletedProcess[str]) -> dict:
    for line in proc.stdout.splitlines():
        if line.startswith("__RESULT_JSON__="):
            return json.loads(line.split("=", 1)[1])
    raise AssertionError(f"Missing __RESULT_JSON__ in stdout: {proc.stdout!r}\nstderr: {proc.stderr!r}")


def _run_job(tmp_path: Path, lab_id: str, inputs: dict, options: dict, env: dict[str, str]):
    job = tmp_path / f"job_{lab_id}"
    job.mkdir(parents=True, exist_ok=True)
    manifest = _load_manifest(lab_id)
    action = manifest["actions"][0]
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": manifest["id"],
                "action": action["id"],
                "entry": action["entry"],
                "toolkit_dir": str(ROOT / "toolkits" / lab_id),
                "inputs": inputs,
                "options": options,
            }
        ),
        encoding="utf-8",
    )
    proc = subprocess.run(
        [sys.executable, "-I", str(RUNTIME), "--job-dir", str(job)],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
    )
    events = [
        json.loads(line)
        for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    return proc, job, events


def _make_stub_exe(path: Path, body: str) -> Path:
    path.write_text(f"#!{sys.executable}\n{body}\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def _sample_input_for_stub(tmp_path: Path, lab_id: str) -> dict:
    if lab_id == "vpfit":
        f26 = tmp_path / "sample.f26"
        f26.write_text("%% spec.fits 1 3000.0 3050.0\n  H I 2.500000 0.000010 20.00 0.50 14.500 0.050 0\n", encoding="utf-8")
        return {"script": str(f26)}
    if lab_id == "skirt":
        ski = tmp_path / "sample.ski"
        ski.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<skirt-simulation-hierarchy type="MonteCarloSimulation" format="9">\n'
            '  <MonteCarloSimulation userLevel="Basic" simulationMode="OligoNoMedium" numPackets="0"/>\n'
            "</skirt-simulation-hierarchy>\n",
            encoding="utf-8",
        )
        return {"config": str(ski)}
    if lab_id == "rascas":
        cfg = tmp_path / "params_RASCAS.cfg"
        cfg.write_text("[rascas]\nDomDumpDir = ./\n", encoding="utf-8")
        return {"config": str(cfg)}
    return {}


@pytest.mark.parametrize("lab_id,expected_phrase,env_var,doc_domain", COMPILED_LABS)
def test_manifest_schema_and_entry_contract(
    lab_id: str, expected_phrase: str, env_var: str, doc_domain: str
) -> None:
    del expected_phrase, env_var
    manifest = _load_manifest(lab_id)
    assert manifest["id"] == lab_id
    assert "env" not in manifest
    assert manifest.get("native_fallback") == lab_id
    upstream = manifest["upstream"]
    assert isinstance(upstream["package"], str) and upstream["package"]
    assert isinstance(upstream["import"], str) and upstream["import"]
    assert doc_domain in upstream["homepage"]
    assert upstream["citation"]

    for inp in manifest.get("inputs", []):
        assert all(ext.startswith(".") for ext in inp.get("extensions", []))
        assert inp.get("required") is False

    options = manifest.get("options", [])
    assert options, f"{lab_id} manifest must define options"
    for opt in options:
        assert opt["type"] in ("float", "int", "bool", "enum", "string")
        if opt["type"] == "enum":
            assert opt["choices"]
            assert opt["default"] in opt["choices"]
        if opt["type"] in ("float", "int"):
            if "min" in opt:
                assert opt["default"] >= opt["min"]
            if "max" in opt:
                assert opt["default"] <= opt["max"]

    actions = manifest["actions"]
    assert len(actions) >= 1
    entry_file, _, entry_func = actions[0]["entry"].partition(":")
    assert entry_file == "adapter.py"
    mod = _load_adapter(lab_id)
    assert callable(getattr(mod, entry_func, None))
    assert callable(getattr(mod, "compute", None))
    assert callable(getattr(mod, "run_script", None))


@pytest.mark.parametrize("lab_id,_p,_e,_d", COMPILED_LABS)
def test_adapter_static_import_and_subprocess_hygiene(lab_id: str, _p: str, _e: str, _d: str) -> None:
    adapter_path = ROOT / "toolkits" / lab_id / "adapter.py"
    src = adapter_path.read_text(encoding="utf-8")
    assert "# noqa" not in src, f"{lab_id}/adapter.py must not add # noqa suppressions"
    tree = ast.parse(src, filename=str(adapter_path))

    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Attribute) and node.func.attr == "import_module":
                pytest.fail(f"{lab_id}/adapter.py uses forbidden dynamic import_module")
            if isinstance(node.func, ast.Name) and node.func.id in ("eval", "exec", "__import__"):
                pytest.fail(f"{lab_id}/adapter.py calls forbidden builtin {node.func.id}")
            if isinstance(node.func, ast.Attribute) and node.func.attr in ("system", "popen"):
                pytest.fail(f"{lab_id}/adapter.py calls forbidden os.{node.func.attr}")
            for kw in node.keywords:
                if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                    pytest.fail(f"{lab_id}/adapter.py passes shell=True")


@pytest.mark.parametrize("lab_id,expected_phrase,env_var,doc_domain", COMPILED_LABS)
def test_missing_binary_fails_honestly_with_no_fake_outputs(
    tmp_path: Path, lab_id: str, expected_phrase: str, env_var: str, doc_domain: str
) -> None:
    del env_var
    blocker_dir = tmp_path / "blockers"
    blocker_dir.mkdir()
    _write_pkg_blockers(blocker_dir)
    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest)

    # 1. Direct compute() check in a clean subprocess without PATH or binary env vars
    direct = _run_direct_compute(lab_id, {}, opts, _clean_env(blocker_dir), extra_sys_path=blocker_dir)
    assert direct.returncode != 0
    assert expected_phrase in direct.stderr
    assert doc_domain in direct.stderr
    assert "conda-forge" not in direct.stderr
    assert "athena-read" not in direct.stderr

    # 2. Full runtime check via halosight_lab_run.py (-I): zero artifacts, honest error event
    proc, job, events = _run_job(tmp_path, lab_id, {}, opts, _clean_env())
    assert proc.returncode == 1
    assert events[-1]["t"] == "done" and events[-1]["ok"] is False
    err_msg = events[-1]["error"]
    assert expected_phrase in err_msg, err_msg
    assert doc_domain in err_msg, err_msg
    assert not (job / "artifacts" / "results.json").exists()
    assert not (job / "artifacts" / "summary.json").exists()
    assert not (job / "run.py").exists()


def test_variant_engine_preflight_messages(tmp_path: Path) -> None:
    blocker_dir = tmp_path / "blockers"
    blocker_dir.mkdir()
    _write_pkg_blockers(blocker_dir)

    cases = [
        ("skirt", {"engine": "radmc3d"}, "needs radmc3d, not installed"),
        ("rascas", {"engine": "colt"}, "needs colt, not installed"),
        ("athena", {"engine": "athena_read"}, "needs athena_read, not installed"),
    ]
    for lab_id, opt_over, phrase in cases:
        manifest = _load_manifest(lab_id)
        opts = _defaults(manifest, **opt_over)

        direct = _run_direct_compute(
            lab_id, {}, opts, _clean_env(blocker_dir), extra_sys_path=blocker_dir
        )
        assert direct.returncode != 0
        assert phrase in direct.stderr
        assert "conda-forge" not in direct.stderr
        assert "athena-read" not in direct.stderr

        sub = tmp_path / f"{lab_id}_{opt_over['engine']}"
        proc, _, events = _run_job(sub, lab_id, {}, opts, _clean_env())
        assert proc.returncode == 1
        assert phrase in events[-1]["error"], events[-1]


def test_thor_ignores_unrelated_pypi_thor_module(tmp_path: Path) -> None:
    """Installing PyPI's HTTP `thor` library must not satisfy THOR preflight."""
    fake_pkg_dir = tmp_path / "fake_pkgs"
    fake_pkg_dir.mkdir()
    (fake_pkg_dir / "thor.py").write_text(
        "__version__ = '2.0.0'\ndef run(**kwargs):\n    return {'http': True}\n",
        encoding="utf-8",
    )
    opts = _defaults(_load_manifest("thor"))
    direct = _run_direct_compute(
        "thor", {}, opts, _clean_env(fake_pkg_dir), extra_sys_path=fake_pkg_dir
    )
    assert direct.returncode != 0
    assert "needs thor, not installed" in direct.stderr


@pytest.mark.parametrize(
    "lab_id,expected_phrase,env_var",
    [
        ("cloudy", "needs cloudy, not installed", "CLOUDY_EXE"),
        ("vpfit", "needs vpfit, not installed", "VPFIT_EXE"),
        ("xspec", "needs xspec, not installed", "XSPEC_EXE"),
        ("xspec", "needs xspec, not installed", "HEADAS"),
        ("skirt", "needs skirt, not installed", "SKIRT_EXE"),
        ("rascas", "needs rascas, not installed", "RASCAS_EXE"),
        ("thor", "needs thor, not installed", "THOR_EXE"),
        ("athena", "needs athena, not installed", "ATHENA_EXE"),
    ],
)
def test_non_executable_and_directory_env_paths_rejected(
    tmp_path: Path, lab_id: str, expected_phrase: str, env_var: str
) -> None:
    non_exec = tmp_path / f"{lab_id}_not_exec"
    non_exec.write_text("#!/bin/sh\necho fake\n", encoding="utf-8")
    non_exec.chmod(0o644)
    dir_path = tmp_path / f"{lab_id}_dir"
    dir_path.mkdir()
    if env_var == "HEADAS":
        (dir_path / "bin").mkdir()
        (dir_path / "bin" / "xspec").write_text("#!/bin/sh\n", encoding="utf-8")
        (dir_path / "bin" / "xspec").chmod(0o644)

    manifest = _load_manifest(lab_id)
    opt_over = {"interface": "xspec"} if lab_id == "xspec" else {}
    opts = _defaults(manifest, **opt_over)
    for idx, bad_val in enumerate((str(non_exec), str(dir_path), str(tmp_path / "missing"), "bad\nexe")):
        env = _clean_env()
        env[env_var] = bad_val
        sub = tmp_path / f"bad_{lab_id}_{env_var}_{idx}"
        proc, _, events = _run_job(sub, lab_id, {}, opts, env)
        assert proc.returncode == 1
        assert expected_phrase in events[-1]["error"], events[-1]


@pytest.mark.parametrize("lab_id,_p,env_var,_d", COMPILED_LABS)
def test_stub_executable_run_and_run_py_parity(
    tmp_path: Path, lab_id: str, _p: str, env_var: str, _d: str
) -> None:
    """Test execution wiring and run.py parity using synthetic Python echo stubs (not real upstream binaries)."""
    stub = _make_stub_exe(
        tmp_path / f"stub_{lab_id}",
        f"import sys\nprint('{lab_id} stub ran:', sys.argv[1:])",
    )

    env = _clean_env()
    env[env_var] = str(stub)
    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest)
    inputs = _sample_input_for_stub(tmp_path, lab_id)

    proc, job, events = _run_job(tmp_path, lab_id, inputs, opts, env)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert events[-1]["t"] == "done" and events[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["toolkit"] == lab_id
    assert res["returncode"] == 0
    assert res["executable"] == stub.name

    run_py = job / "run.py"
    assert run_py.is_file()
    run_body = run_py.read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert "import halosight" not in run_body and "from halosight" not in run_body
    assert "halosight_lab_run" not in run_body
    out = subprocess.run([sys.executable, "-I", "run.py"], cwd=job, env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_required_config_rejected_when_omitted_for_skirt_rascas_vpfit(tmp_path: Path) -> None:
    for lab_id, env_var, opt_over in (
        ("skirt", "SKIRT_EXE", {"engine": "skirt"}),
        ("rascas", "RASCAS_EXE", {"engine": "rascas"}),
        ("rascas", "COLT_EXE", {"engine": "colt"}),
        ("vpfit", "VPFIT_EXE", {}),
    ):
        stub = _make_stub_exe(tmp_path / f"stub_{lab_id}_{env_var}", "import sys; print('ok')")
        env = _clean_env()
        env[env_var] = str(stub)
        opts = _defaults(_load_manifest(lab_id), **opt_over)
        proc = _run_direct_compute(lab_id, {}, opts, env)
        assert proc.returncode != 0
        assert "requires an uploaded" in proc.stderr


def test_radmc3d_and_athena_generated_inputs_are_complete(tmp_path: Path) -> None:
    # RADMC-3D stub captures invoked commands and files in cwd
    radmc_stub = _make_stub_exe(
        tmp_path / "stub_radmc3d",
        "import pathlib, sys\n"
        "log = pathlib.Path('invocations.log')\n"
        "prev = log.read_text() if log.exists() else ''\n"
        "files = sorted(p.name for p in pathlib.Path('.').iterdir() if p.is_file())\n"
        "log.write_text(prev + ' '.join(sys.argv[1:]) + '|' + ','.join(files) + '\\n')\n"
        "inp = pathlib.Path('radmc3d.inp').read_text()\n"
        "assert 'incl =' not in inp, f'invalid keyword in radmc3d.inp: {inp}'\n"
        "print('radmc3d ok:', sys.argv[1:])",
    )
    env = _clean_env()
    env["RADMC3D_EXE"] = str(radmc_stub)
    opts = _defaults(_load_manifest("skirt"), engine="radmc3d", inclination_deg=35.0)
    proc = _run_direct_compute("skirt", {}, opts, env)
    assert proc.returncode == 0, proc.stderr
    res = _extract_direct_result(proc)
    assert res["engine"] == "radmc3d"
    assert "mctherm" in res["stdout_tail"]
    assert "sed" in res["stdout_tail"] and "35.00" in res["stdout_tail"]

    # Athena++ stub verifies complete athinput blocks for all 4 presets
    ath_stub = _make_stub_exe(
        tmp_path / "stub_athena",
        "import pathlib\n"
        "txt = pathlib.Path('athinput').read_text()\n"
        "for req in ('<comment>', '<job>', '<output1>', '<time>', 'cfl_number', '<mesh>', 'x1min', 'x1max', 'ix1_bc', 'ox1_bc', 'nx3', '<hydro>'):\n"
        "    assert req in txt, f'missing {req} in athinput'\n"
        "print('athena ok')",
    )
    ath_env = _clean_env()
    ath_env["ATHENA_EXE"] = str(ath_stub)
    for preset in ("orszag_tang", "blast", "sod", "kh"):
        ath_opts = _defaults(_load_manifest("athena"), problem=preset)
        aproc = _run_direct_compute("athena", {}, ath_opts, ath_env)
        assert aproc.returncode == 0, f"{preset}: {aproc.stderr}"


def test_pyxspec_branch_handles_generated_pha_and_xcm_inputs(tmp_path: Path) -> None:
    fake_pkg_dir = tmp_path / "fake_xspec"
    fake_pkg_dir.mkdir()
    trace_file = tmp_path / "pyxspec_trace.json"
    (fake_pkg_dir / "xspec.py").write_text(
        "import json, pathlib\n"
        "__version__ = '2.1.4'\n"
        f"TRACE = pathlib.Path({str(trace_file)!r})\n"
        "def _rec(ev):\n"
        "    data = json.loads(TRACE.read_text()) if TRACE.exists() else []\n"
        "    data.append(ev)\n"
        "    TRACE.write_text(json.dumps(data))\n"
        "class Xset:\n"
        "    version = ('12.14.0', '2024')\n"
        "    @staticmethod\n"
        "    def restore(path):\n"
        "        _rec({'restore': pathlib.Path(path).read_text()})\n"
        "        AllModels.nModels = 1\n"
        "        AllModels._m1 = Model('diskbb')\n"
        "class AllData:\n"
        "    nSpectra = 0\n"
        "    _s1 = None\n"
        "    @classmethod\n"
        "    def clear(cls):\n"
        "        cls.nSpectra = 0\n"
        "        cls._s1 = None\n"
        "        _rec({'alldata': 'clear'})\n"
        "    @classmethod\n"
        "    def dummyrsp(cls, *args):\n"
        "        _rec({'dummyrsp': list(args)})\n"
        "    def __new__(cls, idx=1):\n"
        "        return cls._s1\n"
        "class Spectrum:\n"
        "    def __init__(self, path):\n"
        "        self.path = path\n"
        "        self.response = None\n"
        "        self.flux = (1.23e-11, 0.0, 0.0, 1e-4, 0.0, 0.0)\n"
        "        AllData.nSpectra = 1\n"
        "        AllData._s1 = self\n"
        "        _rec({'spectrum': path})\n"
        "class Model:\n"
        "    def __init__(self, expr, setPars=None):\n"
        "        self.expr = expr\n"
        "        self.setPars = setPars\n"
        "        self.flux = (4.56e-11, 0.0, 0.0, 2e-4, 0.0, 0.0)\n"
        "        AllModels.nModels = 1\n"
        "        AllModels._m1 = self\n"
        "        _rec({'model': expr, 'setPars': setPars})\n"
        "class AllModels:\n"
        "    nModels = 0\n"
        "    _m1 = None\n"
        "    @classmethod\n"
        "    def clear(cls):\n"
        "        cls.nModels = 0\n"
        "        cls._m1 = None\n"
        "        _rec({'allmodels': 'clear'})\n"
        "    @classmethod\n"
        "    def calcFlux(cls, rng):\n"
        "        _rec({'calcFlux': rng})\n"
        "    def __new__(cls, idx=1):\n"
        "        return cls._m1\n",
        encoding="utf-8",
    )

    env = _clean_env(fake_pkg_dir)
    opts = _defaults(_load_manifest("xspec"), interface="pyxspec")

    # 1. Generated model: calls AllData.dummyrsp and returns Model.flux
    p1 = _run_direct_compute("xspec", {}, opts, env, extra_sys_path=fake_pkg_dir)
    assert p1.returncode == 0, p1.stderr
    r1 = _extract_direct_result(p1)
    assert r1["backend"] == "pyxspec"
    assert r1["executable"] == "pyxspec 2.1.4"
    assert r1["flux_0p5_10_kev"] == pytest.approx(4.56e-11)
    t1 = json.loads(trace_file.read_text())
    assert any("dummyrsp" in ev for ev in t1)

    # 2. Uploaded .pha spectrum: loads Spectrum and returns Spectrum.flux
    trace_file.unlink()
    pha = tmp_path / "obs spectrum.pha"
    pha.write_bytes(b"SIMPLE  =                    T\n")
    p2 = _run_direct_compute("xspec", {"script": str(pha)}, opts, env, extra_sys_path=fake_pkg_dir)
    assert p2.returncode == 0, p2.stderr
    r2 = _extract_direct_result(p2)
    assert r2["input_source"] == "obs spectrum.pha"
    assert r2["flux_0p5_10_kev"] == pytest.approx(1.23e-11)
    t2 = json.loads(trace_file.read_text())
    assert any(ev.get("spectrum", "").endswith("obs spectrum.pha") for ev in t2)

    # 3. Uploaded .xcm script: restores via Xset.restore instead of silently using default options
    trace_file.unlink()
    xcm = tmp_path / "custom.xcm"
    xcm.write_text("model diskbb & 1.2 & 0.5\nexit\n", encoding="utf-8")
    p3 = _run_direct_compute("xspec", {"script": str(xcm)}, opts, env, extra_sys_path=fake_pkg_dir)
    assert p3.returncode == 0, p3.stderr
    r3 = _extract_direct_result(p3)
    assert r3["input_source"] == "custom.xcm"
    assert r3["model"] == "from_script"
    t3 = json.loads(trace_file.read_text())
    assert any("model diskbb" in ev.get("restore", "") for ev in t3)


def test_xspec_cli_path_quoting_and_tcl_metachar_guard(tmp_path: Path) -> None:
    xcm_dump = tmp_path / "captured.xcm"
    xspec_stub = _make_stub_exe(
        tmp_path / "stub_xspec",
        f"import pathlib; pathlib.Path({str(xcm_dump)!r}).write_text(pathlib.Path('halosight_xspec.xcm').read_text()); print('xspec ok')",
    )
    env = _clean_env()
    env["XSPEC_EXE"] = str(xspec_stub)
    opts = _defaults(_load_manifest("xspec"), interface="xspec")

    space_pha = tmp_path / "my spec.pha"
    space_pha.write_bytes(b"SIMPLE  =                    T\n")
    p_ok = _run_direct_compute("xspec", {"script": str(space_pha)}, opts, env)
    assert p_ok.returncode == 0, p_ok.stderr
    xcm_text = xcm_dump.read_text()
    assert "data 1 {" in xcm_text and "my spec.pha}" in xcm_text

    bad_pha = tmp_path / "evil[puts].pha"
    bad_pha.write_bytes(b"SIMPLE  =                    T\n")
    p_bad = _run_direct_compute("xspec", {"script": str(bad_pha)}, opts, env)
    assert p_bad.returncode != 0
    assert "unsupported characters" in p_bad.stderr


def test_athena_read_handles_multielement_array_and_bytes_variablenames(tmp_path: Path) -> None:
    fake_pkg_dir = tmp_path / "fake_athena_read"
    fake_pkg_dir.mkdir()
    (fake_pkg_dir / "athena_read.py").write_text(
        "class _ArrayLike:\n"
        "    def __init__(self, items):\n"
        "        self._items = items\n"
        "    def __iter__(self):\n"
        "        return iter(self._items)\n"
        "    def __bool__(self):\n"
        "        raise ValueError('The truth value of an array with more than one element is ambiguous')\n"
        "def athdf(path):\n"
        "    return {\n"
        "        'Time': 0.25,\n"
        "        'Cycle': 12,\n"
        "        'VariableNames': _ArrayLike([b'dens', b'press', 'vel1']),\n"
        "    }\n",
        encoding="utf-8",
    )
    snap = tmp_path / "out.00012.athdf"
    snap.write_bytes(b"\x89HDF\r\n\x1a\n")
    env = _clean_env(fake_pkg_dir)
    opts = _defaults(_load_manifest("athena"), engine="athena_read")
    proc = _run_direct_compute("athena", {"input_file": str(snap)}, opts, env, extra_sys_path=fake_pkg_dir)
    assert proc.returncode == 0, proc.stderr
    res = _extract_direct_result(proc)
    assert res["backend"] == "athena_read"
    assert res["variables"] == ["dens", "press", "vel1"]


def test_direct_compute_rejects_symlinks_empty_and_missing_inputs(tmp_path: Path) -> None:
    stub = _make_stub_exe(tmp_path / "stub_cloudy", "print('ok')")
    env = _clean_env()
    env["CLOUDY_EXE"] = str(stub)
    opts = _defaults(_load_manifest("cloudy"))

    empty_in = tmp_path / "empty.in"
    empty_in.write_text("   \n", encoding="utf-8")
    p_empty = _run_direct_compute("cloudy", {"input_deck": str(empty_in)}, opts, env)
    assert p_empty.returncode != 0
    assert "empty" in p_empty.stderr

    real_in = tmp_path / "real.in"
    real_in.write_text("blackbody 40000 K\n", encoding="utf-8")
    sym_in = tmp_path / "link.in"
    sym_in.symlink_to(real_in)
    p_sym = _run_direct_compute("cloudy", {"input_deck": str(sym_in)}, opts, env)
    assert p_sym.returncode != 0
    assert "symlink" in p_sym.stderr

    p_miss = _run_direct_compute("cloudy", {"input_deck": str(tmp_path / "missing.in")}, opts, env)
    assert p_miss.returncode != 0
    assert "not found" in p_miss.stderr


def test_runtime_option_bounds_match_manifest(tmp_path: Path) -> None:
    for lab_id, env_var, bad_opts in (
        ("cloudy", "CLOUDY_EXE", {"temperature_k": 10.0}),
        ("athena", "ATHENA_EXE", {"nx1": 4}),
        ("skirt", "RADMC3D_EXE", {"engine": "radmc3d", "n_photons": 10}),
        ("thor", "THOR_EXE", {"n_photons": 5}),
    ):
        stub = _make_stub_exe(tmp_path / f"stub_bounds_{lab_id}", "print('ok')")
        env = _clean_env()
        env[env_var] = str(stub)
        opts = _defaults(_load_manifest(lab_id), **bad_opts)
        proc = _run_direct_compute(lab_id, {}, opts, env)
        assert proc.returncode != 0
        assert "ValueError" in proc.stderr
