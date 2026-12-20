"""Manifest schema, static-import hygiene, missing-package preflight, and stub execution tests
for the 5 unbundled Python toolkits: agama, grizli, msaexp, powderday, and smart.
"""

from __future__ import annotations

import ast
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

UNBUNDLED_LABS = [
    (
        "agama",
        "needs agama, not installed",
        ("C++", "GSL", "pip install agama", "github.com/GalacticDynamics-Oxford/Agama"),
        "github.com/GalacticDynamics-Oxford/Agama",
    ),
    (
        "grizli",
        "needs grizli, not installed",
        ("*.beams.fits", "pip install grizli", "grizli.readthedocs.io"),
        "grizli.readthedocs.io",
    ),
    (
        "msaexp",
        "needs msaexp, not installed",
        ("*.spec.fits", "pip install msaexp", "msaexp.readthedocs.io"),
        "msaexp.readthedocs.io",
    ),
    (
        "powderday",
        "needs powderday, not installed",
        ("git repository", "git+https://github.com/dnarayanan/powderday.git", "powderday.readthedocs.io"),
        "powderday.readthedocs.io",
    ),
    (
        "smart",
        "needs smart, not installed",
        ("no PyPI package", "not distributed on PyPI", "github.com/ch-var/SMART"),
        "github.com/ch-var/SMART",
    ),
]


def _load_manifest(lab_id: str) -> dict:
    return tomllib.loads((ROOT / "toolkits" / lab_id / "toolkit.toml").read_text(encoding="utf-8"))


def _load_adapter(lab_id: str):
    path = ROOT / "toolkits" / lab_id / "adapter.py"
    spec = importlib.util.spec_from_file_location(f"test_unbundled_{lab_id}", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _defaults(manifest: dict, **overrides) -> dict:
    opts = {o["id"]: o["default"] for o in manifest.get("options", [])}
    opts.update(overrides)
    return opts


def _clean_env(extra_pythonpath: Path | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in ("POWDERDAY_EXE", "CGS_LAB_INPUT_ROOT")}
    env["PATH"] = ""
    if extra_pythonpath is not None:
        env["PYTHONPATH"] = str(extra_pythonpath)
    else:
        env.pop("PYTHONPATH", None)
    return env


def _write_pkg_blockers(blocker_dir: Path) -> None:
    for pkg in ("agama", "grizli", "msaexp", "powderday", "smart", "SMART"):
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


def _write_job_request(tmp_path: Path, lab_id: str, inputs: dict, options: dict) -> Path:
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
    return job


def _run_job_isolated(tmp_path: Path, lab_id: str, inputs: dict, options: dict, env: dict[str, str]):
    job = _write_job_request(tmp_path, lab_id, inputs, options)
    proc = subprocess.run(
        [sys.executable, "-I", str(RUNTIME), "--job-dir", str(job)],
        cwd=str(job),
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


def _run_job_with_stub_path(
    tmp_path: Path, lab_id: str, inputs: dict, options: dict, stub_dir: Path
):
    job = _write_job_request(tmp_path, lab_id, inputs, options)
    code = (
        f"import importlib.util, sys; sys.path.insert(0, {str(stub_dir)!r}); "
        f"s = importlib.util.spec_from_file_location('rt', {str(RUNTIME)!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"raise SystemExit(m.main(['--job-dir', {str(job)!r}]))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(job),
        capture_output=True,
        text=True,
        env=_clean_env(stub_dir),
        timeout=60,
    )
    events = [
        json.loads(line)
        for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    return proc, job, events


def _write_fake_upstream_pkg(stub_dir: Path, lab_id: str) -> None:
    if lab_id == "agama":
        (stub_dir / "agama.py").write_text(
            "import numpy as np\n"
            "__version__ = '1.0.0-stub'\n"
            "def setUnits(**kwargs):\n"
            "    pass\n"
            "class Potential:\n"
            "    def __init__(self, *args, **kwargs):\n"
            "        self.args = args\n"
            "        self.kwargs = kwargs\n"
            "    def force(self, pts):\n"
            "        arr = np.asarray(pts, dtype=float)\n"
            "        r = np.maximum(arr[:, 0], 0.1)\n"
            "        return np.column_stack([-220.0**2 / r, np.zeros_like(r), np.zeros_like(r)])\n"
            "class ActionFinder:\n"
            "    def __init__(self, pot):\n"
            "        self.pot = pot\n"
            "    def __call__(self, posvel):\n"
            "        n = len(posvel)\n"
            "        return np.column_stack([np.full(n, 25.0), np.full(n, 10.0), np.full(n, 1800.0)])\n"
            "class DistributionFunction:\n"
            "    def __init__(self, **kwargs):\n"
            "        self.kwargs = kwargs\n"
            "class GalaxyModel:\n"
            "    def __init__(self, pot, df, af):\n"
            "        self.pot = pot\n"
            "    def sample(self, n):\n"
            "        return np.ones((n, 6), dtype=float), np.ones(n, dtype=float)\n",
            encoding="utf-8",
        )
    elif lab_id == "grizli":
        pkg = stub_dir / "grizli"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "__init__.py").write_text("__version__ = '1.14.3-stub'\n", encoding="utf-8")
        (pkg / "multifit.py").write_text(
            "class MultiBeam:\n"
            "    def __init__(self, beams_file, fcontam=0.2, psf=True, min_sens=0.05):\n"
            "        self.beams_file = beams_file\n"
            "        self.N = 2\n"
            "    def fit_redshift(self, zr, dz, prior=None, fitter='nnls', templates=None, make_figure=False):\n"
            "        return {'zgrid': [1.0, 1.5, 2.0], 'chi2': [12.0, 3.5, 9.0], 'zbest': 1.5, 'z_risk': 1.51}, None\n"
            "    def template_at_z(self, z, templates=None, fitter='nnls'):\n"
            "        return {'cfit': {'line Ha': (4.2e-17, 0.4e-17), 'line OIII': (6.1e-17, 0.5e-17)}}\n",
            encoding="utf-8",
        )
        (pkg / "utils.py").write_text(
            "def load_templates(**kwargs):\n"
            "    return {'stub': True}\n",
            encoding="utf-8",
        )
    elif lab_id == "msaexp":
        pkg = stub_dir / "msaexp"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "__init__.py").write_text("__version__ = '0.9.0-stub'\n", encoding="utf-8")
        (pkg / "spectrum.py").write_text(
            "def fit_redshift(spec_path, z0, nspline=41, scale_disp=1.3, vel_width=100.0, is_prism=True):\n"
            "    return None, None, {\n"
            "        'z': 3.1415,\n"
            "        'fullchi2': 24.5,\n"
            "        'dof': 100,\n"
            "        'coeffs': {'s0': 1.0, 'line_Ha': 2.0},\n"
            "        'wave': [1.0, 2.0, 3.0],\n"
            "        'model': [0.5, 1.2, 0.8],\n"
            "    }\n",
            encoding="utf-8",
        )
    elif lab_id == "powderday":
        (stub_dir / "powderday.py").write_text(
            "__version__ = '0.2.0-stub'\n"
            "def run_sed(workdir, master_file, model_file, params):\n"
            "    return {'wavelength_um': [0.15, 0.62, 100.0], 'flux': [1.2, 4.5, 18.0]}\n",
            encoding="utf-8",
        )
    elif lab_id == "smart":
        (stub_dir / "SMART.py").write_text(
            "__version__ = '1.0.0-stub'\n"
            "def run_sed_fit(cfg):\n"
            "    return {\n"
            "        'best_fit': {'log10_m_star': 10.4, 'f_agn': 0.25},\n"
            "        'sed_curve': [\n"
            "            {'wavelength_obs_um': 1.0, 'total_ujy': 12.5},\n"
            "            {'wavelength_obs_um': 10.0, 'total_ujy': 240.0},\n"
            "            {'wavelength_obs_um': 100.0, 'total_ujy': 3100.0},\n"
            "        ],\n"
            "    }\n",
            encoding="utf-8",
        )


def _sample_input_for_stub(tmp_path: Path, lab_id: str) -> dict:
    if lab_id == "grizli":
        beams = tmp_path / "obj_00001.beams.fits"
        beams.write_bytes(b"SIMPLE  =                    T\n")
        return {"beams_fits": str(beams)}
    if lab_id == "msaexp":
        spec = tmp_path / "nirspec_001.spec.fits"
        spec.write_bytes(b"SIMPLE  =                    T\n")
        return {"spectrum": str(spec)}
    if lab_id == "smart":
        phot = tmp_path / "photometry.csv"
        phot.write_text("band,flux_ujy,err_ujy\nF150W,10.5,1.0\nF444W,25.2,2.1\n", encoding="utf-8")
        return {"photometry": str(phot)}
    return {}


@pytest.mark.parametrize("lab_id,expected_phrase,expected_notes,doc_domain", UNBUNDLED_LABS)
def test_manifest_schema_and_unbundled_contract(
    lab_id: str, expected_phrase: str, expected_notes: tuple[str, ...], doc_domain: str
) -> None:
    del expected_phrase, expected_notes
    manifest = _load_manifest(lab_id)
    assert manifest["id"] == lab_id
    assert "env" not in manifest
    assert manifest.get("native_fallback") == lab_id

    upstream = manifest["upstream"]
    assert upstream["package"] == lab_id
    assert upstream["import"] == lab_id
    assert doc_domain in upstream["homepage"]
    assert upstream["citation"]
    assert upstream["bibcode"]
    assert upstream["backend_id"] == lab_id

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


@pytest.mark.parametrize("lab_id,_p,_n,_d", UNBUNDLED_LABS)
def test_adapter_static_import_and_subprocess_hygiene(
    lab_id: str, _p: str, _n: tuple[str, ...], _d: str
) -> None:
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


@pytest.mark.parametrize("lab_id,expected_phrase,expected_notes,doc_domain", UNBUNDLED_LABS)
def test_missing_package_fails_honestly_with_no_fake_outputs(
    tmp_path: Path,
    lab_id: str,
    expected_phrase: str,
    expected_notes: tuple[str, ...],
    doc_domain: str,
) -> None:
    blocker_dir = tmp_path / "blockers"
    blocker_dir.mkdir()
    _write_pkg_blockers(blocker_dir)
    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest)

    # 1. Direct compute() check with blocked packages
    direct = _run_direct_compute(lab_id, {}, opts, _clean_env(blocker_dir), extra_sys_path=blocker_dir)
    assert direct.returncode != 0
    assert expected_phrase in direct.stderr
    assert doc_domain in direct.stderr
    for note in expected_notes:
        assert note in direct.stderr, f"{lab_id} missing expected preflight note {note!r}"

    # 2. Isolated runtime (-I) check: zero fake artifacts, honest error event
    proc, job, events = _run_job_isolated(tmp_path, lab_id, {}, opts, _clean_env())
    assert proc.returncode == 1
    assert events[-1]["t"] == "done" and events[-1]["ok"] is False
    err_msg = events[-1]["error"]
    assert expected_phrase in err_msg, err_msg
    assert doc_domain in err_msg, err_msg
    assert not (job / "artifacts" / "results.json").exists()
    assert not (job / "artifacts" / "summary.json").exists()
    assert not (job / "run.py").exists()


def test_grizli_and_msaexp_require_uploaded_inputs_with_zero_fake_fallbacks(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stubs"
    stub_dir.mkdir()
    for lab_id in ("grizli", "msaexp"):
        _write_fake_upstream_pkg(stub_dir, lab_id)
        opts = _defaults(_load_manifest(lab_id))
        proc = _run_direct_compute(lab_id, {}, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
        assert proc.returncode != 0
        assert "requires an uploaded" in proc.stderr


def test_powderday_and_smart_reject_empty_upstream_output_with_no_fake_fallback(tmp_path: Path) -> None:
    stub_dir = tmp_path / "empty_stubs"
    stub_dir.mkdir()
    (stub_dir / "powderday.py").write_text("__version__ = '0.2.0-empty'\n", encoding="utf-8")
    (stub_dir / "smart.py").write_text("__version__ = '1.0.0-empty'\n", encoding="utf-8")

    for lab_id in ("powderday", "smart"):
        opts = _defaults(_load_manifest(lab_id))
        proc = _run_direct_compute(lab_id, {}, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
        assert proc.returncode != 0
        assert "RuntimeError" in proc.stderr


@pytest.mark.parametrize("lab_id,_p,_n,_d", UNBUNDLED_LABS)
def test_stub_upstream_execution_and_run_py_parity(
    tmp_path: Path, lab_id: str, _p: str, _n: tuple[str, ...], _d: str
) -> None:
    stub_dir = tmp_path / f"stub_{lab_id}"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, lab_id)

    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest, figure=False)
    inputs = _sample_input_for_stub(tmp_path, lab_id)

    proc, job, events = _run_job_with_stub_path(tmp_path, lab_id, inputs, opts, stub_dir)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert events[-1]["t"] == "done" and events[-1]["ok"] is True

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["toolkit"] == lab_id

    run_py = job / "run.py"
    assert run_py.is_file()
    run_body = run_py.read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert "import halosight" not in run_body and "from halosight" not in run_body
    assert "halosight_lab_run" not in run_body

    out = subprocess.run(
        [sys.executable, "run.py"],
        cwd=job,
        env=_clean_env(stub_dir),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_input_confinement_and_extension_guards(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stubs_guard"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "grizli")
    _write_fake_upstream_pkg(stub_dir, "powderday")

    # Path outside cwd / allowed_roots is rejected by confinement
    outside_beams = tmp_path / "outside.beams.fits"
    outside_beams.write_bytes(b"SIMPLE  =                    T\n")
    g_opts_confined = _defaults(_load_manifest("grizli"))
    p_escape = _run_direct_compute(
        "grizli",
        {"beams_fits": str(outside_beams)},
        g_opts_confined,
        _clean_env(stub_dir),
        extra_sys_path=stub_dir,
    )
    assert p_escape.returncode != 0
    assert "outside allowed input roots" in p_escape.stderr

    # grizli rejects plain .fits (requires *.beams.fits)
    plain_fits = tmp_path / "not_beams.fits"
    plain_fits.write_bytes(b"SIMPLE  =                    T\n")
    g_opts = _defaults(_load_manifest("grizli"), allowed_roots=[str(tmp_path)])
    p_bad_ext = _run_direct_compute(
        "grizli", {"beams_fits": str(plain_fits)}, g_opts, _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert p_bad_ext.returncode != 0
    assert "*.beams.fits" in p_bad_ext.stderr

    # grizli rejects symlinks
    real_beams = tmp_path / "real.beams.fits"
    real_beams.write_bytes(b"SIMPLE  =                    T\n")
    sym_beams = tmp_path / "link.beams.fits"
    sym_beams.symlink_to(real_beams)
    p_sym = _run_direct_compute(
        "grizli", {"beams_fits": str(sym_beams)}, g_opts, _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert p_sym.returncode != 0

    # powderday rejects non-HDF5 snapshot magic
    bad_h5 = tmp_path / "fake.hdf5"
    bad_h5.write_text("not hdf5", encoding="utf-8")
    pd_opts = _defaults(_load_manifest("powderday"), allowed_roots=[str(tmp_path)])
    p_bad_h5 = _run_direct_compute(
        "powderday", {"snapshot": str(bad_h5)}, pd_opts, _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert p_bad_h5.returncode != 0
    assert "HDF5" in p_bad_h5.stderr


def test_runtime_option_bounds_match_manifest(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stubs_bounds"
    stub_dir.mkdir()
    for lab_id, bad_opts in (
        ("agama", {"n_particles": 4}),
        ("grizli", {"z_min": 5.0, "z_max": 4.0}),
        ("msaexp", {"n_spline": 1}),
        ("powderday", {"n_photons": 10}),
        ("smart", {"n_walkers": 2}),
    ):
        _write_fake_upstream_pkg(stub_dir, lab_id)
        opts = _defaults(_load_manifest(lab_id), **bad_opts)
        proc = _run_direct_compute(lab_id, {}, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
        assert proc.returncode != 0
        assert "ValueError" in proc.stderr
