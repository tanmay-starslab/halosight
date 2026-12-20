"""Lab contract, SPS_HOME preflight, offline validation, and real-upstream tests for toolkits/prospector/."""

from __future__ import annotations

import ast
import copy
import importlib.util
import json
import os
import subprocess
import sys
import tomllib
import types
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "prospector"
DEMO = LAB_DIR / "examples" / "demo_gal_photometry.csv"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("prospector_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import prospect, sedpy"],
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
        cur = base / "envs" / "sed" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _run_job(py: Path, tmp_path: Path, inputs: dict, options: dict, env: dict | None = None):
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
        env=env,
    )
    events = [json.loads(line) for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()]
    return proc, job, events


def _make_fake_sps_home(root: Path, *, with_spectra: bool = True) -> Path:
    sps_dir = root / "fsps_data"
    (sps_dir / "data").mkdir(parents=True)
    (sps_dir / "data" / "emlines_info.dat").write_text(
        "6562.8, H alpha\n4861.3, H beta\n", encoding="utf-8"
    )
    if with_spectra:
        (sps_dir / "SPECTRA").mkdir()
        (sps_dir / "ISOCHRONES").mkdir()
    return sps_dir


def _install_stub_prospector(monkeypatch):
    """Install offline astro-prospector, sedpy, and fsps stubs mirroring 1.4.1 TemplateLibrary quirks."""
    calls = {"predict": [], "fit_model": [], "basis": []}
    entries = {
        "continuity_sfh": {
            "zred": {"init": 0.1, "isfree": False},
            "logmass": {"init": 10.0, "isfree": True},
            "logzsol": {"init": -0.5, "isfree": True},
            "dust2": {"init": 0.6, "isfree": True},
            "logsfr_ratios": {"N": 2, "init": [0.0, 0.0], "isfree": True},
            "agebins": {"N": 3, "init": [[0.0, 8.0], [8.0, 9.0], [9.0, 10.0]], "isfree": False},
            "mass": {"N": 3, "init": [1e9, 1e9, 1e9], "isfree": False},
        },
        "parametric_sfh": {
            "zred": {"init": 0.1, "isfree": False},
            "mass": {"init": 1e10, "isfree": True},
            "logzsol": {"init": -0.5, "isfree": True},
            "dust2": {"init": 0.6, "isfree": True},
            "tage": {"init": 1.0, "isfree": True},
            "tau": {"init": 1.0, "isfree": True},
        },
        "nebular": {
            "gas_logu": {"init": -2.0, "isfree": False},
            "gas_logz": {"init": 0.0, "isfree": False, "depends_on": lambda **_kw: 0.0},
        },
    }

    class _Library:
        # Deliberately omit __contains__ so `"nebular" in TemplateLibrary` would raise KeyError(0)!
        def __getitem__(self, key):
            return copy.deepcopy(entries[key])

    class _SpecModel:
        def __init__(self, params):
            sps_home = os.getenv("SPS_HOME")
            os.path.join(sps_home, "data", "emlines_info.dat")
            self._raw = params
            self.params = {k: copy.deepcopy(v.get("init")) for k, v in params.items()}
            self.free_params = [k for k, v in params.items() if v.get("isfree")]
            self.theta_index = {}
            init_theta = []
            idx = 0
            for k in self.free_params:
                val = np.asarray(self.params[k], dtype=float).ravel()
                self.theta_index[k] = slice(idx, idx + val.size)
                init_theta.extend(val.tolist())
                idx += val.size
            self.theta = np.asarray(init_theta, dtype=float)
            self.ndim = int(self.theta.size)

        def set_parameters(self, theta):
            self.theta = np.asarray(theta, dtype=float)
            for k in self.free_params:
                sl = self.theta_index[k]
                vals = self.theta[sl]
                if np.ndim(self._raw[k].get("init")) == 0:
                    self.params[k] = float(vals[0])
                else:
                    self.params[k] = vals.copy()

        def prior_product(self, theta):
            self.set_parameters(theta)
            lz = float(np.asarray(self.params.get("logzsol", -0.2)).ravel()[0])
            d2 = float(np.asarray(self.params.get("dust2", 0.4)).ravel()[0])
            lm = float(np.asarray(self.params.get("logmass", 10.5)).ravel()[0])
            if lz > 0.19 or d2 > 2.0 or lm < 7.0 or lm > 12.0:
                return -np.inf
            return -1.25 if lm > 10.8 else -2.5

        def prior_transform(self, u):
            return np.asarray(u, dtype=float)

        def predict(self, theta, obs=None, sps=None):
            calls["predict"].append((len(theta), type(sps).__name__))
            n_flt = len((obs or {}).get("filters") or [])
            wavs = (obs or {}).get("wavelength")
            spec = np.full(len(wavs), 1.0e-9, dtype=float) if wavs is not None else None
            phot = np.geomspace(1.0e-11, 2.0e-9, n_flt) if n_flt else None
            return spec, phot, 0.72

    def _logsfr_ratios_to_masses(logmass=10.0, logsfr_ratios=None, agebins=None):
        n_bins = len(agebins)
        ratios = np.asarray(logsfr_ratios if logsfr_ratios is not None else np.zeros(n_bins - 1), dtype=float).ravel()
        weights = np.ones(n_bins, dtype=float)
        for i, r in enumerate(ratios[: n_bins - 1]):
            weights[i + 1] = weights[i] / (10.0 ** float(r))
        weights /= np.sum(weights)
        return (10.0 ** float(logmass)) * weights

    prospect_mod = types.ModuleType("prospect")
    prospect_mod.__version__ = "1.4.1-stub"
    models_mod = types.ModuleType("prospect.models")
    models_mod.SpecModel = _SpecModel
    priors_mod = types.ModuleType("prospect.models.priors")
    priors_mod.StudentT = lambda **kw: kw
    models_mod.priors = priors_mod
    templates_mod = types.ModuleType("prospect.models.templates")
    templates_mod.TemplateLibrary = _Library()
    transforms_mod = types.ModuleType("prospect.models.transforms")
    transforms_mod.logsfr_ratios_to_masses = _logsfr_ratios_to_masses
    models_mod.templates = templates_mod
    models_mod.transforms = transforms_mod

    sources_mod = types.ModuleType("prospect.sources")

    class _FakeBasis:
        def __init__(self, zcontinuous=1):
            calls["basis"].append((type(self).__name__, zcontinuous))

    class CSPSpecBasis(_FakeBasis):
        pass

    class FastStepBasis(_FakeBasis):
        pass

    sources_mod.CSPSpecBasis = CSPSpecBasis
    sources_mod.FastStepBasis = FastStepBasis

    fitting_mod = types.ModuleType("prospect.fitting")

    def fake_fit_model(obs, model, sps, **_kwargs):
        calls["fit_model"].append(len(obs.get("filters") or []))
        post = model.theta.copy()
        if "logmass" in model.theta_index:
            post[model.theta_index["logmass"]] = 11.2
        if "logzsol" in model.theta_index:
            post[model.theta_index["logzsol"]] = 0.05
        if "dust2" in model.theta_index:
            post[model.theta_index["dust2"]] = 0.15
        if "logsfr_ratios" in model.theta_index:
            sl = model.theta_index["logsfr_ratios"]
            post[sl] = np.linspace(0.4, -0.3, post[sl].size)
        samples = np.tile(post, (10, 1))
        return {
            "sampling": (
                {
                    "logz": np.array([-15.0, -12.4]),
                    "samples": samples,
                    "logwt": np.zeros(10, dtype=float),
                },
                0.5,
            )
        }

    fitting_mod.fit_model = fake_fit_model

    sedpy_mod = types.ModuleType("sedpy")
    sedpy_obs = types.ModuleType("sedpy.observate")
    sedpy_obs.__version__ = "0.4.1-stub"

    class _FakeFilter:
        def __init__(self, data=None, nick="filt"):
            self.name = nick
            self.wave_effective = float(np.mean(data[0])) if data is not None else 5500.0

    sedpy_obs.Filter = _FakeFilter
    sedpy_obs.load_filters = lambda names: [_FakeFilter(data=(np.array([4500.0, 5500.0]), np.array([1.0, 1.0])), nick=n) for n in names]
    sedpy_mod.observate = sedpy_obs

    fsps_mod = types.ModuleType("fsps")
    fsps_mod.__version__ = "0.5.0-stub"

    for name, mod in (
        ("prospect", prospect_mod),
        ("prospect.models", models_mod),
        ("prospect.models.priors", priors_mod),
        ("prospect.models.templates", templates_mod),
        ("prospect.models.transforms", transforms_mod),
        ("prospect.sources", sources_mod),
        ("prospect.fitting", fitting_mod),
        ("sedpy", sedpy_mod),
        ("sedpy.observate", sedpy_obs),
        ("fsps", fsps_mod),
    ):
        monkeypatch.setitem(sys.modules, name, mod)
    return calls


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "prospector"
    assert MANIFEST["env"] == "sed"
    assert MANIFEST["native_fallback"] == "prospector"
    assert MANIFEST["upstream"]["package"] == "astro-prospector"
    assert MANIFEST["upstream"]["import"] == "prospect"
    assert MANIFEST["upstream"]["backend_id"] == "prospector"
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

    mod = _load_adapter()
    script = mod.run_script("run", {"observations": "inputs/observations__demo.csv"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block prospect in a clean subprocess so missing-env error is verified even on SOL
    (tmp_path / "prospect.py").write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(mode='model_only', figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "sed" in proc.stderr and "astro-prospector" in proc.stderr


def test_sps_home_preflight_and_never_cryptic_specmodel_zero(tmp_path, monkeypatch):
    _install_stub_prospector(monkeypatch)
    mod = _load_adapter()

    # 1. Unset SPS_HOME
    monkeypatch.delenv("SPS_HOME", raising=False)
    pf_unset = mod.preflight_fsps(require_fsps=False)
    assert pf_unset["ok"] is False
    assert pf_unset["status"] == "unset"
    assert "SPS_HOME is not set" in pf_unset["reason"]

    with pytest.raises(FileNotFoundError, match="SPS_HOME is not set"):
        mod.preflight_fsps(require_fsps=True)
    with pytest.raises(FileNotFoundError, match="SPS_HOME is not set"):
        mod.compute({}, _defaults(mode="sps_predict", figure=False))
    with pytest.raises(FileNotFoundError, match="SPS_HOME is not set"):
        mod.compute({"observations": str(DEMO)}, _defaults(mode="fit", figure=False))

    # 2. Nonexistent SPS_HOME directory fails explicitly even in auto mode
    monkeypatch.setenv("SPS_HOME", str(tmp_path / "missing_fsps"))
    with pytest.raises(FileNotFoundError, match="does not exist"):
        mod.compute({}, _defaults(mode="auto", figure=False))

    # 3. SPS_HOME missing data/emlines_info.dat fails explicitly
    empty_sps = tmp_path / "empty_sps"
    empty_sps.mkdir()
    monkeypatch.setenv("SPS_HOME", str(empty_sps))
    with pytest.raises(FileNotFoundError, match="emlines_info.dat"):
        mod.compute({}, _defaults(mode="auto", figure=False))

    # 4. SPS_HOME with emlines_info.dat but missing SPECTRA/ISOCHRONES
    partial_sps = _make_fake_sps_home(tmp_path / "partial", with_spectra=False)
    monkeypatch.setenv("SPS_HOME", str(partial_sps))
    pf_inc = mod.preflight_fsps(require_fsps=False)
    assert pf_inc["ok"] is False
    assert pf_inc["status"] == "incomplete_data"
    with pytest.raises(FileNotFoundError, match="SPECTRA"):
        mod.compute({}, _defaults(mode="sps_predict", figure=False))

    # 5. Unset SPS_HOME in auto mode with add_neb_emission=True must NEVER raise "SpecModel failed: 0"
    monkeypatch.delenv("SPS_HOME", raising=False)
    res_auto = mod.compute({}, _defaults(mode="auto", add_neb_emission=True, figure=False))
    assert res_auto["fsps_sps_executed"] is False
    assert "SPS_HOME is not set" in res_auto["fsps_note"]
    assert "SPS_HOME" not in os.environ


def test_path_confinement_and_observations_validation(tmp_path, monkeypatch):
    _install_stub_prospector(monkeypatch)
    monkeypatch.delenv("SPS_HOME", raising=False)
    mod = _load_adapter()

    # 1. NUL byte / directory / missing / bad extension / empty file
    with pytest.raises(ValueError, match="valid file path"):
        mod.compute({"observations": "bad\x00.csv"}, _defaults())

    d = tmp_path / "subdir.csv"
    d.mkdir()
    with pytest.raises(ValueError, match="regular file"):
        mod.compute({"observations": str(d)}, _defaults())

    bad_ext = tmp_path / "phot.fits"
    bad_ext.write_text("band,wave_um,flux_ujy,err_ujy\nu,0.35,1.0,0.1\ng,0.48,2.0,0.1\n", encoding="utf-8")
    with pytest.raises(ValueError, match=r"\.csv"):
        mod.compute({"observations": str(bad_ext)}, _defaults())

    empty_csv = tmp_path / "empty.csv"
    empty_csv.write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="empty"):
        mod.compute({"observations": str(empty_csv)}, _defaults())

    # 2. Path confinement via allowed_roots / CGS_LAB_INPUT_ROOT and escaping symlinks
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside_csv = tmp_path / "outside.csv"
    outside_csv.write_text("band,wave_um,flux_ujy,err_ujy\nu,0.35,1.0,0.1\ng,0.48,2.0,0.1\n", encoding="utf-8")

    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute({"observations": str(outside_csv)}, _defaults(allowed_roots=[str(allowed_dir)]))

    monkeypatch.setenv("CGS_LAB_INPUT_ROOT", str(allowed_dir))
    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute({"observations": str(outside_csv)}, _defaults())
    monkeypatch.delenv("CGS_LAB_INPUT_ROOT", raising=False)

    if hasattr(os, "symlink"):
        escape_link = allowed_dir / "escape.csv"
        escape_link.symlink_to(outside_csv)
        with pytest.raises(ValueError, match="outside allowed input roots"):
            mod.compute({"observations": str(escape_link)}, _defaults(allowed_roots=[str(allowed_dir)]))
        with pytest.raises(ValueError, match="escapes its parent directory"):
            mod.compute({"observations": str(escape_link)}, _defaults())

    monkeypatch.chdir(allowed_dir)
    with pytest.raises(ValueError, match="escapes working directory"):
        mod.compute({"observations": "../outside.csv"}, _defaults())


def test_offline_validation_and_stub_execution(tmp_path, monkeypatch):
    calls = _install_stub_prospector(monkeypatch)
    monkeypatch.delenv("SPS_HOME", raising=False)
    mod = _load_adapter()

    # Invalid options & tables fail loudly
    with pytest.raises(ValueError, match="Unsupported execution mode"):
        mod.compute({}, _defaults(mode="bad"))
    with pytest.raises(ValueError, match="Unsupported sfh_model"):
        mod.compute({}, _defaults(sfh_model="burst"))
    with pytest.raises(ValueError, match="exceeds cosmic age"):
        mod.compute({}, _defaults(sfh_model="parametric_sfh", redshift=5.0, tage_gyr=4.0))
    with pytest.raises(ValueError, match="requires a photometry observations table"):
        mod.compute({}, _defaults(mode="fit"))

    one_band = tmp_path / "one.csv"
    one_band.write_text("band,wave_um,flux_ujy,err_ujy\nu,0.35,1.0,0.1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="at least 2 bands"):
        mod.compute({"observations": str(one_band)}, _defaults())

    # Out-of-prior parameters emit explicit warning rather than silently returning ln_prior=None
    res_oob = mod.compute({}, _defaults(mode="model_only", logzsol=0.25, figure=False))
    assert res_oob["ln_prior"] is None
    assert any("prior bounds" in w for w in res_oob["warnings"])

    # Full stubbed FSPS + dynesty fit via LabContext when SPS_HOME is ready
    valid_sps = _make_fake_sps_home(tmp_path / "valid", with_spectra=True)
    monkeypatch.setenv("SPS_HOME", str(valid_sps))

    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_pr", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)

    job = tmp_path / "offline_fit_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.run_prospector(ctx, {"observations": str(DEMO)}, _defaults(mode="fit", figure=True))
    finally:
        ctx.close()
    assert summary["execution_mode"] == "fit"
    assert summary["fsps_sps_executed"] is True
    assert calls["basis"][0][0] == "FastStepBasis"
    assert len(calls["fit_model"]) == 1
    assert len(calls["predict"]) == 1
    res_fit = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    # Posterior active_theta must update summary fields, ln_prior, and SFH bins
    assert res_fit["log_mass"] == pytest.approx(11.2, abs=1e-4)
    assert res_fit["logzsol"] == pytest.approx(0.05, abs=1e-4)
    assert res_fit["dust2"] == pytest.approx(0.15, abs=1e-4)
    assert res_fit["ln_prior"] == pytest.approx(-1.25, abs=1e-4)
    assert sum(b["mass_msun"] for b in res_fit["sfh_bins"]) == pytest.approx(10.0 ** 11.2, rel=1e-3)
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "sfh.json").is_file()
    assert (job / "artifacts" / "photometry.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()
    assert (job / "artifacts" / "sed.png").is_file()


def test_real_upstream_prospector_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("astro-prospector/sedpy not installed and CGS_TEST_ENVS_ROOT sed env unavailable")

    clean_env = {k: v for k, v in os.environ.items() if k != "SPS_HOME"}

    # 1. Real auto run without SPS_HOME + run.py parity
    job1_dir = tmp_path / "model_only_auto"
    job1_dir.mkdir()
    opts1 = _defaults(mode="auto", sfh_model="continuity_leja19", figure=True)
    proc1, job1, ev1 = _run_job(py, job1_dir, {"observations": str(DEMO)}, opts1, env=clean_env)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "astro-prospector"

    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["prospector_version"].startswith("1.4")
    assert res1["execution_mode"] == "model_only"
    assert res1["fsps_sps_executed"] is False
    assert res1["fsps_preflight"]["status"] == "unset"
    assert res1["sedpy_filters_loaded"] == 8
    assert len(res1["sfh_bins"]) == 5
    assert (job1 / "artifacts" / "sed.png").is_file()

    # Exported run.py must reproduce artifacts/results.json bit-for-bit
    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=180, env=clean_env)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # 2. Custom/unrecognized filter names must NOT crash sedpy.observate.Filter and must emit a warning
    custom_csv = tmp_path / "custom_bands.csv"
    custom_csv.write_text(
        "band,wave_um,flux_ujy,err_ujy\nmadeup_band_1,0.55,2.5,0.2\nmadeup_band_2,1.25,6.0,0.4\n",
        encoding="utf-8",
    )
    job_cust = tmp_path / "custom_filt_job"
    job_cust.mkdir()
    proc_c, job_c, _ = _run_job(py, job_cust, {"observations": str(custom_csv)}, _defaults(mode="model_only", figure=False), env=clean_env)
    assert proc_c.returncode == 0, proc_c.stdout + proc_c.stderr
    res_c = json.loads((job_c / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_c["sedpy_filters_loaded"] == 2
    assert any("top-hat approximation" in w for w in res_c["warnings"])

    # 3. Real dynesty >= 3 fit integration in sed env (with lightweight mock fsps/FastStepBasis + fake SPS_HOME)
    fake_sps = _make_fake_sps_home(tmp_path / "real_fit_sps", with_spectra=True)
    fit_probe = (
        "import json, sys, types, numpy as np\n"
        "fsps_mod = types.ModuleType('fsps'); fsps_mod.__version__ = '0.5.0-probe'\n"
        "sys.modules['fsps'] = fsps_mod\n"
        "import prospect.sources as ps\n"
        "class _MockBasis:\n"
        "    def __init__(self, zcontinuous=1): pass\n"
        "    def get_galaxy_spectrum(self, **params):\n"
        "        w = np.geomspace(1000.0, 50000.0, 200)\n"
        "        lm = float(np.asarray(params.get('logmass', [10.0])).ravel()[0])\n"
        "        return w, np.full_like(w, 1e-19) * (10.0 ** (lm - 10.0)), 0.72\n"
        "    def get_galaxy_elines(self):\n"
        "        return np.array([6562.8, 4861.3]), np.array([0.0, 0.0])\n"
        "ps.FastStepBasis = _MockBasis\n"
        "import importlib.util\n"
        f"spec = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r})\n"
        "mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)\n"
        f"res = mod.compute({{'observations': {str(DEMO)!r}}}, {_defaults(mode='fit', nlive_init=20, figure=False)!r})\n"
        "print(json.dumps({'mode': res['execution_mode'], 'fsps': res['fsps_sps_executed'], 'ln_z': res['ln_z'], 'chi2': res['chi2'], 'log_mass': res['log_mass']}))\n"
    )
    fit_env = dict(clean_env)
    fit_env["SPS_HOME"] = str(fake_sps)
    proc_fit = subprocess.run([str(py), "-I", "-c", fit_probe], capture_output=True, text=True, timeout=180, env=fit_env)
    assert proc_fit.returncode == 0, proc_fit.stdout + proc_fit.stderr
    fit_out = json.loads(proc_fit.stdout.strip().splitlines()[-1])
    assert fit_out["mode"] == "fit"
    assert fit_out["fsps"] is True
    assert fit_out["ln_z"] is not None

    # 4. Varying SFH/mass changes outputs
    job2_dir = tmp_path / "parametric_run"
    job2_dir.mkdir()
    opts2 = _defaults(mode="auto", sfh_model="parametric_sfh", log_mass=11.2, tage_gyr=3.0, figure=False)
    proc2, job2, _ = _run_job(py, job2_dir, {}, opts2, env=clean_env)
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["template"] == "parametric_sfh"
    assert sum(b["mass_msun"] for b in res2["sfh_bins"]) > sum(b["mass_msun"] for b in res1["sfh_bins"]) * 2.0

    # 5. mode='sps_predict' without SPS_HOME fails loudly with clear SPS_HOME preflight error (not "0")
    job3_dir = tmp_path / "sps_required_fail"
    job3_dir.mkdir()
    proc3, _, ev3 = _run_job(py, job3_dir, {}, _defaults(mode="sps_predict", figure=False), env=clean_env)
    assert proc3.returncode == 1
    assert ev3[-1]["t"] == "done" and ev3[-1]["ok"] is False
    assert "SPS_HOME is not set" in ev3[-1]["error"]
    assert "SpecModel failed: 0" not in ev3[-1]["error"]
