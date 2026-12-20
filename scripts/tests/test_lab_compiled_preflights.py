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
    code = (
        f"import sys; sys.path.insert(0, {str(blocker_dir)!r}); "
        "import importlib.util; "
        f"s = importlib.util.spec_from_file_location('ad', {str(ROOT / 'toolkits' / lab_id / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {opts!r})"
    )
    direct = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        env=_clean_env(blocker_dir),
        timeout=60,
    )
    assert direct.returncode != 0
    assert expected_phrase in direct.stderr
    assert doc_domain in direct.stderr

    # 2. Full runtime check via halosight_lab_run.py: zero artifacts, honest error event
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
        sub = tmp_path / f"{lab_id}_{opt_over['engine']}"
        proc, _, events = _run_job(sub, lab_id, {}, opts, _clean_env())
        assert proc.returncode == 1
        assert phrase in events[-1]["error"], events[-1]


def test_non_executable_and_directory_env_paths_rejected(tmp_path: Path) -> None:
    non_exec = tmp_path / "cloudy_not_exec"
    non_exec.write_text("#!/bin/sh\necho fake\n", encoding="utf-8")
    non_exec.chmod(0o644)
    dir_path = tmp_path / "cloudy_dir"
    dir_path.mkdir()

    manifest = _load_manifest("cloudy")
    opts = _defaults(manifest)
    for idx, bad_val in enumerate((str(non_exec), str(dir_path), str(tmp_path / "missing"), "bad\nexe")):
        env = _clean_env()
        env["CLOUDY_EXE"] = bad_val
        sub = tmp_path / f"bad_{idx}"
        proc, _, events = _run_job(sub, "cloudy", {}, opts, env)
        assert proc.returncode == 1
        assert "needs cloudy, not installed" in events[-1]["error"]


@pytest.mark.parametrize("lab_id,_p,env_var,_d", COMPILED_LABS)
def test_real_executable_run_and_run_py_parity(
    tmp_path: Path, lab_id: str, _p: str, env_var: str, _d: str
) -> None:
    stub = tmp_path / f"stub_{lab_id}"
    stub.write_text(
        f"#!{sys.executable}\nimport sys\nprint('{lab_id} stub ran:', sys.argv[1:])\n",
        encoding="utf-8",
    )
    stub.chmod(stub.stat().st_mode | stat.S_IXUSR)

    env = _clean_env()
    env[env_var] = str(stub)
    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest)

    proc, job, events = _run_job(tmp_path, lab_id, {}, opts, env)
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
