"""Manifest schema, static-import hygiene, missing-package preflight, and honest stub tests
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
        ("conda install -c conda-forge hyperion", "git+https://github.com/dnarayanan/powderday.git", "powderday.readthedocs.io"),
        "powderday.readthedocs.io",
    ),
    (
        "smart",
        "needs smart, not installed",
        ("SMART_v1.0.7z", "PYTHONPATH", "github.com/ch-var/SMART"),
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


def _clean_env(extra_pythonpath: Path | None = None, pd_exe: Path | None = None) -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("POWDERDAY_EXE", "POWDERDAY_DUST_DIR", "CGS_LAB_INPUT_ROOT")
    }
    env["PATH"] = ""
    if extra_pythonpath is not None:
        env["PYTHONPATH"] = str(extra_pythonpath)
    else:
        env.pop("PYTHONPATH", None)
    if pd_exe is not None:
        env["POWDERDAY_EXE"] = str(pd_exe)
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
    tmp_path: Path,
    lab_id: str,
    inputs: dict,
    options: dict,
    stub_dir: Path,
    pd_exe: Path | None = None,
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
        env=_clean_env(stub_dir, pd_exe=pd_exe),
        timeout=60,
    )
    events = [
        json.loads(line)
        for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    return proc, job, events


def _write_fake_upstream_pkg(stub_dir: Path, lab_id: str) -> Path | None:
    if lab_id == "agama":
        (stub_dir / "agama.py").write_text(
            "import numpy as np\n"
            "__version__ = '1.0.0-stub'\n"
            "_SEED = 1\n"
            "def setUnits(**kwargs):\n"
            "    pass\n"
            "def setRandomSeed(seed):\n"
            "    global _SEED\n"
            "    if not isinstance(seed, int) or seed < 0:\n"
            "        raise TypeError('seed must be >= 0')\n"
            "    _SEED = seed\n"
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
            "        arr = np.asarray(posvel, dtype=float)\n"
            "        return np.column_stack([20.0 + arr[:, 0], np.full(len(arr), 10.0), np.full(len(arr), 1800.0)])\n"
            "class DistributionFunction:\n"
            "    def __init__(self, **kwargs):\n"
            "        self.kwargs = kwargs\n"
            "class GalaxyModel:\n"
            "    def __init__(self, pot, df, af):\n"
            "        self.pot = pot\n"
            "    def sample(self, n):\n"
            "        rng = np.random.default_rng(_SEED)\n"
            "        pts = rng.normal(loc=float(_SEED % 17), scale=1.0, size=(n, 6))\n"
            "        return pts, np.ones(n, dtype=float)\n",
            encoding="utf-8",
        )
        return None
    if lab_id == "grizli":
        pkg = stub_dir / "grizli"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "__init__.py").write_text("__version__ = '1.14.3-stub'\n", encoding="utf-8")
        (pkg / "multifit.py").write_text(
            "class MultiBeam:\n"
            "    def __init__(self, beams_file, fcontam=0.2, psf=True, min_sens=0.05):\n"
            "        self.beams_file = beams_file\n"
            "        self.N = 2\n"
            "    def fit_redshift(self, zr, dz, prior=None, fitter='nnls', templates=None, make_figure=False):\n"
            "        return {'zgrid': [1.0, 1.5, 2.0], 'chi2': [12.0, 3.5, 9.0], 'zbest': 1.5}, None\n"
            "    def template_at_z(self, z, templates=None, fitter='nnls'):\n"
            "        return {'cfit': {'line Ha': (4.2e-17, 0.4e-17), 'line OIII': (6.1e-17, 0.5e-17)}}\n",
            encoding="utf-8",
        )
        (pkg / "utils.py").write_text(
            "def load_templates(**kwargs):\n"
            "    return {'stub': True, 'kwargs': kwargs}\n",
            encoding="utf-8",
        )
        return None
    if lab_id == "msaexp":
        pkg = stub_dir / "msaexp"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "__init__.py").write_text("__version__ = '0.9.0-stub'\n", encoding="utf-8")
        (pkg / "spectrum.py").write_text(
            "LAST_CALL = None\n"
            "class _StubSpec:\n"
            "    def __init__(self, grating):\n"
            "        self.grating = grating\n"
            "def fit_redshift(spec_path, z0, nspline=41, scale_disp=1.3, vel_width=100.0, is_prism=True):\n"
            "    global LAST_CALL\n"
            "    LAST_CALL = {'spec_path': spec_path, 'z0': z0, 'nspline': nspline, 'is_prism': is_prism}\n"
            "    sp = _StubSpec('prism' if is_prism else 'g235m')\n"
            "    return None, sp, {\n"
            "        'z': 3.1415,\n"
            "        'fullchi2': 24.5,\n"
            "        'dof': 100,\n"
            "        'coeffs': {'s0': 1.0, 'line_Ha': 2.0},\n"
            "        'wave': [1.0, 2.0, 3.0],\n"
            "        'model': [0.5, 1.2, 0.8],\n"
            "    }\n",
            encoding="utf-8",
        )
        return None
    if lab_id == "powderday":
        (stub_dir / "powderday.py").write_text("__version__ = '0.1.0-stub'\n", encoding="utf-8")
        hyp_pkg = stub_dir / "hyperion"
        hyp_pkg.mkdir(parents=True, exist_ok=True)
        (hyp_pkg / "__init__.py").write_text("", encoding="utf-8")
        (hyp_pkg / "model.py").write_text(
            "class _SED:\n"
            "    def __init__(self, wav, val):\n"
            "        self.wav = wav\n"
            "        self.val = val\n"
            "class ModelOutput:\n"
            "    def __init__(self, path):\n"
            "        self.path = path\n"
            "    def get_sed(self, inclination=0, aperture=-1):\n"
            "        return _SED([0.15, 0.62, 100.0], [1.2, 4.5, 18.0])\n",
            encoding="utf-8",
        )
        pd_cli = stub_dir / "pd_front_end.py"
        pd_cli.write_text(
            "import pathlib, sys\n"
            "pardir, parfile, modelfile = sys.argv[1:4]\n"
            "sys.path.insert(0, pardir)\n"
            "par = __import__(parfile)\n"
            "model = __import__(modelfile)\n"
            "for req in ('add_neb_emission', 'alpha_enhance', 'dustdir', 'dustfile', 'dusttometals_ratio', 'SED', 'IMAGING', 'MANUAL_ORIENTATION', 'THETA', 'PHI'):\n"
            "    assert hasattr(par, req), f'missing par.{req}'\n"
            "assert not hasattr(par, 'alpha_enhacement'), 'typo alpha_enhacement must not be present'\n"
            "for req in ('hydro_dir', 'snapshot_name', 'PD_output_dir', 'inputfile', 'outputfile', 'THETA', 'PHI'):\n"
            "    assert hasattr(model, req), f'missing model.{req}'\n"
            "assert str(model.hydro_dir).endswith('/')\n"
            "(pathlib.Path(pardir) / 'captured_par.txt').write_text(f'{par.dustfile}|{par.alpha_enhance}', encoding='utf-8')\n"
            "pathlib.Path(model.outputfile + '.sed').write_text('stub hyperion hdf5', encoding='utf-8')\n",
            encoding="utf-8",
        )
        pd_cli.chmod(0o755)
        return pd_cli
    if lab_id == "smart":
        (stub_dir / "SMART.py").write_text(
            "from pathlib import Path\n"
            "__version__ = '1.0.0-stub'\n"
            "def SMART(flag_select, data_file='objects', host_geometry='sph', AGN_model='CYGNUS', walkers=128, run_name='S', num_of_runs=1, **kwargs):\n"
            "    if not isinstance(flag_select, str):\n"
            "        raise TypeError(f'flag_select must be str, got {type(flag_select).__name__}')\n"
            "    if walkers < 32 or walkers % 32 != 0:\n"
            "        raise ValueError(f'walkers must be >= 32 and a multiple of 32, got {walkers}')\n"
            "    if AGN_model not in ('CYGNUS', 'Fritz', 'SKIRTOR', 'Siebenmorgen'):\n"
            "        raise ValueError(f'unexpected AGN_model {AGN_model!r}')\n"
            "    lst = Path(f'./{data_file}_list.txt').read_text(encoding='utf-8')\n"
            "    rows = [ln.split() for ln in lst.splitlines() if ln.strip()]\n"
            "    assert rows[0] == ['name', 'redshift', 'flag', 'AGN_type']\n"
            "    assert rows[1][2] == flag_select\n"
            "    assert rows[1][3] in ('1', '2'), f'AGN_type must be 1 or 2, got {rows[1][3]!r}'\n"
            "    obj = Path(f'./{data_file}/target.txt').read_text(encoding='utf-8')\n"
            "    assert 'micron' in obj\n"
            "    res_dir = Path(f'./{data_file}_results')\n"
            "    res_dir.mkdir(parents=True, exist_ok=True)\n"
            "    (res_dir / f'target_{run_name}1_pars.txt').write_text(\n"
            "        'target\\n\\n'\n"
            "        'fsph  :  0.420 0.050 0.060\\n'\n"
            "        'fagn  :  0.250 0.030 0.040\\n'\n"
            "        'Min_chi_squared :  14.25\\n',\n"
            "        encoding='utf-8',\n"
            "    )\n",
            encoding="utf-8",
        )
        return None
    raise AssertionError(f"unknown lab_id {lab_id}")


def _sample_input_for_stub(tmp_path: Path, lab_id: str) -> dict:
    if lab_id == "grizli":
        beams = tmp_path / "obj_00001.beams.fits"
        beams.write_bytes(b"SIMPLE  =                    T\n")
        return {"beams_fits": str(beams)}
    if lab_id == "msaexp":
        spec = tmp_path / "nirspec_001.spec.fits"
        spec.write_bytes(b"SIMPLE  =                    T\n")
        return {"spectrum": str(spec)}
    if lab_id == "powderday":
        snap = tmp_path / "snap_000.hdf5"
        snap.write_bytes(b"\x89HDF\r\n\x1a\n\x00\x00\x00\x00")
        return {"snapshot": str(snap)}
    if lab_id == "smart":
        phot = tmp_path / "photometry.csv"
        phot.write_text("wave_um,flux_ujy,err_ujy\n1.50,10.5,1.0\n4.44,25.2,2.1\n", encoding="utf-8")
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

    direct = _run_direct_compute(lab_id, {}, opts, _clean_env(blocker_dir), extra_sys_path=blocker_dir)
    assert direct.returncode != 0
    assert expected_phrase in direct.stderr
    assert doc_domain in direct.stderr
    for note in expected_notes:
        assert note in direct.stderr, f"{lab_id} missing expected preflight note {note!r}"

    proc, job, events = _run_job_isolated(tmp_path, lab_id, {}, opts, _clean_env())
    assert proc.returncode == 1
    assert events[-1]["t"] == "done" and events[-1]["ok"] is False
    err_msg = events[-1]["error"]
    assert expected_phrase in err_msg, err_msg
    assert doc_domain in err_msg, err_msg
    assert not (job / "artifacts" / "results.json").exists()
    assert not (job / "artifacts" / "summary.json").exists()
    assert not (job / "run.py").exists()


def test_grizli_msaexp_powderday_and_smart_require_uploaded_inputs_with_zero_fake_fallbacks(
    tmp_path: Path,
) -> None:
    stub_dir = tmp_path / "stubs"
    stub_dir.mkdir()
    for lab_id in ("grizli", "msaexp", "powderday", "smart"):
        pd_cli = _write_fake_upstream_pkg(stub_dir, lab_id)
        opts = _defaults(_load_manifest(lab_id))
        proc = _run_direct_compute(
            lab_id, {}, opts, _clean_env(stub_dir, pd_exe=pd_cli), extra_sys_path=stub_dir
        )
        assert proc.returncode != 0
        assert "requires an uploaded" in proc.stderr


def test_powderday_and_smart_reject_empty_upstream_output_with_no_fake_fallback(tmp_path: Path) -> None:
    stub_dir = tmp_path / "empty_stubs"
    stub_dir.mkdir()
    (stub_dir / "powderday.py").write_text("__version__ = '0.1.0-empty'\n", encoding="utf-8")
    noop_pd = stub_dir / "pd_front_end.py"
    noop_pd.write_text("# does not write .sed output\n", encoding="utf-8")
    noop_pd.chmod(0o755)
    (stub_dir / "SMART.py").write_text(
        "__version__ = '1.0.0-empty'\ndef SMART(*args, **kwargs):\n    return None\n",
        encoding="utf-8",
    )

    pd_snap = _sample_input_for_stub(tmp_path, "powderday")
    pd_opts = _defaults(_load_manifest("powderday"), allowed_roots=[str(tmp_path)])
    proc_pd = _run_direct_compute(
        "powderday", pd_snap, pd_opts, _clean_env(stub_dir, pd_exe=noop_pd), extra_sys_path=stub_dir
    )
    assert proc_pd.returncode != 0
    assert "RuntimeError" in proc_pd.stderr

    sm_phot = _sample_input_for_stub(tmp_path, "smart")
    sm_opts = _defaults(_load_manifest("smart"), allowed_roots=[str(tmp_path)])
    proc_sm = _run_direct_compute(
        "smart", sm_phot, sm_opts, _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert proc_sm.returncode != 0
    assert "RuntimeError" in proc_sm.stderr


def test_powderday_handles_hyperion_two_tuple_get_sed(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stub_pd_tuple"
    stub_dir.mkdir()
    pd_cli = _write_fake_upstream_pkg(stub_dir, "powderday")
    (stub_dir / "hyperion" / "model.py").write_text(
        "class ModelOutput:\n"
        "    def __init__(self, path):\n"
        "        self.path = path\n"
        "    def get_sed(self, inclination=0, aperture=-1):\n"
        "        return [0.2, 2.0, 20.0], [1.1, 3.3, 9.9]\n",
        encoding="utf-8",
    )
    snap = _sample_input_for_stub(tmp_path, "powderday")
    opts = _defaults(_load_manifest("powderday"), figure=False, allowed_roots=[str(tmp_path)])
    proc = _run_direct_compute(
        "powderday", snap, opts, _clean_env(stub_dir, pd_exe=pd_cli), extra_sys_path=stub_dir
    )
    assert proc.returncode == 0, proc.stderr
    res = _extract_direct_result(proc)
    assert res["n_sed_points"] == 3


@pytest.mark.parametrize("lab_id,_p,_n,_d", UNBUNDLED_LABS)
def test_stub_upstream_execution_and_run_py_parity(
    tmp_path: Path, lab_id: str, _p: str, _n: tuple[str, ...], _d: str
) -> None:
    stub_dir = tmp_path / f"stub_{lab_id}"
    stub_dir.mkdir()
    pd_cli = _write_fake_upstream_pkg(stub_dir, lab_id)

    manifest = _load_manifest(lab_id)
    opts = _defaults(manifest, figure=False)
    inputs = _sample_input_for_stub(tmp_path, lab_id)

    proc, job, events = _run_job_with_stub_path(tmp_path, lab_id, inputs, opts, stub_dir, pd_exe=pd_cli)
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
        env=_clean_env(stub_dir, pd_exe=pd_cli),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_agama_uses_internal_rng_and_rejects_zero_seed_or_zero_disk_quasi_isothermal(
    tmp_path: Path,
) -> None:
    stub_dir = tmp_path / "stub_agama_rng"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "agama")

    res1 = _extract_direct_result(
        _run_direct_compute(
            "agama", {}, _defaults(_load_manifest("agama"), seed=1), _clean_env(stub_dir), extra_sys_path=stub_dir
        )
    )
    res2 = _extract_direct_result(
        _run_direct_compute(
            "agama", {}, _defaults(_load_manifest("agama"), seed=2), _clean_env(stub_dir), extra_sys_path=stub_dir
        )
    )
    assert res1["median_jr_kpc_kms"] != res2["median_jr_kpc_kms"]

    p_zero_seed = _run_direct_compute(
        "agama", {}, _defaults(_load_manifest("agama"), seed=0), _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert p_zero_seed.returncode != 0
    assert "setRandomSeed(0)" in p_zero_seed.stderr

    p_zero_disk = _run_direct_compute(
        "agama",
        {},
        _defaults(_load_manifest("agama"), df_kind="quasi_isothermal", disk_mass_msun=0.0),
        _clean_env(stub_dir),
        extra_sys_path=stub_dir,
    )
    assert p_zero_disk.returncode != 0
    assert "disk_mass_msun > 0" in p_zero_disk.stderr


def test_grizli_honest_missing_fields_and_default_templates(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stub_grizli_honest"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "grizli")
    beams = _sample_input_for_stub(tmp_path, "grizli")
    opts = _defaults(_load_manifest("grizli"), allowed_roots=[str(tmp_path)])

    proc = _run_direct_compute("grizli", beams, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
    assert proc.returncode == 0, proc.stderr
    res = _extract_direct_result(proc)
    assert res["z_risk"] is None
    by_line = {row["line_id"]: row for row in res["line_fluxes"]}
    assert by_line["Halpha"]["in_bandpass"] is True
    assert by_line["Halpha"]["flux_1e17"] == pytest.approx(4.2)
    assert by_line["OII_3727"]["in_bandpass"] is False
    assert by_line["OII_3727"]["flux_1e17"] is None
    assert by_line["OII_3727"]["snr"] is None

    # Verify alf_template=False and empty chi2 raises RuntimeError
    (stub_dir / "grizli" / "multifit.py").write_text(
        "class MultiBeam:\n"
        "    def __init__(self, *a, **kw):\n"
        "        self.N = 1\n"
        "    def fit_redshift(self, zr, dz, prior=None, fitter='nnls', templates=None, make_figure=False):\n"
        "        assert templates['kwargs'].get('alf_template') is False\n"
        "        return {'zgrid': [], 'chi2': [], 'zbest': None}, None\n",
        encoding="utf-8",
    )
    p_empty = _run_direct_compute("grizli", beams, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
    assert p_empty.returncode != 0
    assert "RuntimeError" in p_empty.stderr


def test_msaexp_auto_grating_and_ascii_three_column_requirement(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stub_msaexp_contract"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "msaexp")
    spec = _sample_input_for_stub(tmp_path, "msaexp")
    opts = _defaults(_load_manifest("msaexp"), grating="auto", allowed_roots=[str(tmp_path)])
    res = _extract_direct_result(
        _run_direct_compute("msaexp", spec, opts, _clean_env(stub_dir), extra_sys_path=stub_dir)
    )
    # Stub returns grating='g235m' when is_prism=False (auto mode does not force is_prism=True)
    assert res["grating"] == "g235m"

    two_col = tmp_path / "two_col.dat"
    two_col.write_text("\n".join(f"{1.0 + 0.05 * i:.3f} 1.0" for i in range(20)), encoding="utf-8")
    p_two = _run_direct_compute(
        "msaexp", {"spectrum": str(two_col)}, opts, _clean_env(stub_dir), extra_sys_path=stub_dir
    )
    assert p_two.returncode != 0
    assert "3 columns" in p_two.stderr


def test_input_confinement_and_extension_guards(tmp_path: Path) -> None:
    stub_dir = tmp_path / "stubs_guard"
    stub_dir.mkdir()
    pd_cli = None
    for lab_id in ("agama", "grizli", "msaexp", "powderday", "smart"):
        cli = _write_fake_upstream_pkg(stub_dir, lab_id)
        if cli is not None:
            pd_cli = cli

    cases = [
        ("agama", "potential_ini", "outside.ini", "bad.fits", b"[Potential]\ntype=NFW\n"),
        ("grizli", "beams_fits", "outside.beams.fits", "not_beams.fits", b"SIMPLE  =                    T\n"),
        ("msaexp", "spectrum", "outside.spec.fits", "bad.gz", b"SIMPLE  =                    T\n"),
        ("powderday", "snapshot", "outside.hdf5", "bad.txt", b"\x89HDF\r\n\x1a\n\x00"),
        ("smart", "photometry", "outside.csv", "bad.fits", b"1.5,10.0,1.0\n"),
    ]
    for lab_id, slot, good_name, bad_ext_name, payload in cases:
        env = _clean_env(stub_dir, pd_exe=pd_cli)
        outside = tmp_path / good_name
        outside.write_bytes(payload)
        p_escape = _run_direct_compute(
            lab_id, {slot: str(outside)}, _defaults(_load_manifest(lab_id)), env, extra_sys_path=stub_dir
        )
        assert p_escape.returncode != 0, lab_id
        assert "outside allowed input roots" in p_escape.stderr, lab_id

        allowed_opts = _defaults(_load_manifest(lab_id), allowed_roots=[str(tmp_path)])
        bad_ext = tmp_path / bad_ext_name
        bad_ext.write_bytes(payload)
        p_bad_ext = _run_direct_compute(
            lab_id, {slot: str(bad_ext)}, allowed_opts, env, extra_sys_path=stub_dir
        )
        assert p_bad_ext.returncode != 0, lab_id

        sym_target = tmp_path / f"link_{good_name}"
        sym_target.symlink_to(outside)
        p_sym = _run_direct_compute(
            lab_id, {slot: str(sym_target)}, allowed_opts, env, extra_sys_path=stub_dir
        )
        assert p_sym.returncode != 0, lab_id

    bad_h5 = tmp_path / "fake.hdf5"
    bad_h5.write_text("not hdf5", encoding="utf-8")
    pd_opts = _defaults(_load_manifest("powderday"), allowed_roots=[str(tmp_path)])
    p_bad_h5 = _run_direct_compute(
        "powderday",
        {"snapshot": str(bad_h5)},
        pd_opts,
        _clean_env(stub_dir, pd_exe=pd_cli),
        extra_sys_path=stub_dir,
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
        pd_cli = _write_fake_upstream_pkg(stub_dir, lab_id)
        opts = _defaults(_load_manifest(lab_id), **bad_opts)
        proc = _run_direct_compute(
            lab_id, {}, opts, _clean_env(stub_dir, pd_exe=pd_cli), extra_sys_path=stub_dir
        )
        assert proc.returncode != 0
        assert "ValueError" in proc.stderr


def test_smart_agn_type_torus_model_walkers_and_str_flag(tmp_path: Path) -> None:
    manifest = _load_manifest("smart")
    opts_by_id = {o["id"]: o for o in manifest["options"]}
    assert opts_by_id["n_walkers"]["default"] == 128
    assert opts_by_id["n_walkers"]["min"] == 32
    assert opts_by_id["agn_type"]["default"] == 1
    assert opts_by_id["agn_type"]["min"] == 1
    assert opts_by_id["agn_type"]["max"] == 2

    stub_dir = tmp_path / "stub_smart_strict"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "smart")
    capture_file = tmp_path / "smart_captured.txt"
    (stub_dir / "SMART.py").write_text(
        "from pathlib import Path\n"
        "__version__ = '1.0.0-stub'\n"
        "def SMART(flag_select, data_file='objects', host_geometry='sph', AGN_model='CYGNUS', walkers=128, run_name='S', num_of_runs=1, **kwargs):\n"
        "    if not isinstance(flag_select, str):\n"
        "        raise TypeError(f'flag_select must be str, got {type(flag_select).__name__}')\n"
        "    if walkers < 32 or walkers % 32 != 0:\n"
        "        raise ValueError(f'walkers invalid: {walkers}')\n"
        "    lst = Path(f'./{data_file}_list.txt').read_text(encoding='utf-8')\n"
        "    rows = [ln.split() for ln in lst.splitlines() if ln.strip()]\n"
        "    assert rows[0] == ['name', 'redshift', 'flag', 'AGN_type']\n"
        "    assert rows[1][2] == flag_select == '1001'\n"
        "    assert rows[1][3] in ('1', '2')\n"
        f"    Path({str(capture_file)!r}).write_text(\n"
        "        f'{flag_select}|{type(flag_select).__name__}|{AGN_model}|{rows[1][3]}|{walkers}', encoding='utf-8'\n"
        "    )\n"
        "    res_dir = Path(f'./{data_file}_results')\n"
        "    res_dir.mkdir(parents=True, exist_ok=True)\n"
        "    (res_dir / f'target_{run_name}1_pars.txt').write_text(\n"
        "        'fsph : 0.42 0.05 0.06\\nMin_chi_squared : 12.0\\n', encoding='utf-8'\n"
        "    )\n",
        encoding="utf-8",
    )

    # Confirm the tightened stub itself rejects an integer flag
    int_flag_check = subprocess.run(
        [
            sys.executable,
            "-c",
            f"import sys; sys.path.insert(0, {str(stub_dir)!r}); import SMART; SMART.SMART(1001)",
        ],
        capture_output=True,
        text=True,
        env=_clean_env(stub_dir),
        timeout=30,
    )
    assert int_flag_check.returncode != 0
    assert "TypeError: flag_select must be str" in int_flag_check.stderr

    phot = _sample_input_for_stub(tmp_path, "smart")
    # Default run uses n_walkers=128 and agn_type=1
    res_default = _extract_direct_result(
        _run_direct_compute(
            "smart",
            phot,
            _defaults(manifest, allowed_roots=[str(tmp_path)]),
            _clean_env(stub_dir),
            extra_sys_path=stub_dir,
        )
    )
    assert res_default["n_walkers"] == 128
    assert res_default["agn_type"] == 1
    assert res_default["agn_model"] == "CYGNUS"
    assert capture_file.read_text(encoding="utf-8") == "1001|str|CYGNUS|1|128"

    # Explicit torus library + Type 2 AGN + 64 walkers
    res_t2 = _extract_direct_result(
        _run_direct_compute(
            "smart",
            phot,
            _defaults(manifest, agn_model="SKIRTOR", agn_type=2, n_walkers=64, allowed_roots=[str(tmp_path)]),
            _clean_env(stub_dir),
            extra_sys_path=stub_dir,
        )
    )
    assert res_t2["agn_model"] == "SKIRTOR"
    assert res_t2["agn_type"] == 2
    assert res_t2["n_walkers"] == 64
    assert capture_file.read_text(encoding="utf-8") == "1001|str|SKIRTOR|2|64"

    # Invalid agn_type and invalid n_walkers (below min 32 or non-multiple of 32)
    for bad in ({"agn_type": 0}, {"agn_type": 3}, {"n_walkers": 16}, {"n_walkers": 48}, {"n_walkers": 1024}):
        p_bad = _run_direct_compute(
            "smart",
            phot,
            _defaults(manifest, allowed_roots=[str(tmp_path)], **bad),
            _clean_env(stub_dir),
            extra_sys_path=stub_dir,
        )
        assert p_bad.returncode != 0, bad
        assert "ValueError" in p_bad.stderr, bad


def test_powderday_honest_hyperion_dust_models_and_alpha_enhance(tmp_path: Path) -> None:
    manifest = _load_manifest("powderday")
    dust_opt = next(o for o in manifest["options"] if o["id"] == "dust_law")
    assert dust_opt["choices"] == ["draine_mw_rv31", "draine_mw_rv40", "draine_mw_rv55"]
    assert dust_opt["default"] == "draine_mw_rv31"

    stub_dir = tmp_path / "stub_pd_dust"
    stub_dir.mkdir()
    _write_fake_upstream_pkg(stub_dir, "powderday")
    pd_cli = stub_dir / "pd_front_end.py"
    capture_file = tmp_path / "pd_captured.txt"
    pd_cli.write_text(
        "import pathlib, sys\n"
        "pardir, parfile, modelfile = sys.argv[1:4]\n"
        "sys.path.insert(0, pardir)\n"
        "par = __import__(parfile)\n"
        "model = __import__(modelfile)\n"
        "assert hasattr(par, 'alpha_enhance') and par.alpha_enhance is False\n"
        "assert not hasattr(par, 'alpha_enhacement')\n"
        f"pathlib.Path({str(capture_file)!r}).write_text(f'{{par.dustfile}}|{{par.alpha_enhance}}', encoding='utf-8')\n"
        "pathlib.Path(model.outputfile + '.sed').write_text('stub hyperion hdf5', encoding='utf-8')\n",
        encoding="utf-8",
    )
    pd_cli.chmod(0o755)

    snap = _sample_input_for_stub(tmp_path, "powderday")
    for bad_law in ("calzetti", "smc", "draine_mw"):
        p_bad = _run_direct_compute(
            "powderday",
            snap,
            _defaults(manifest, dust_law=bad_law, allowed_roots=[str(tmp_path)]),
            _clean_env(stub_dir, pd_exe=pd_cli),
            extra_sys_path=stub_dir,
        )
        assert p_bad.returncode != 0, bad_law
        assert "ValueError" in p_bad.stderr, bad_law

    expected_files = {
        "draine_mw_rv31": "d03_3.1_6.0_A.hdf5",
        "draine_mw_rv40": "d03_4.0_4.0_A.hdf5",
        "draine_mw_rv55": "d03_5.5_3.0_A.hdf5",
    }
    for law, expected_hdf5 in expected_files.items():
        proc = _run_direct_compute(
            "powderday",
            snap,
            _defaults(manifest, dust_law=law, figure=False, allowed_roots=[str(tmp_path)]),
            _clean_env(stub_dir, pd_exe=pd_cli),
            extra_sys_path=stub_dir,
        )
        assert proc.returncode == 0, proc.stderr
        res = _extract_direct_result(proc)
        assert res["dust_law"] == law
        assert capture_file.read_text(encoding="utf-8") == f"{expected_hdf5}|False"
