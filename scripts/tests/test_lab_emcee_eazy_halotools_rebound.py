"""Manifest schema, input validation, path confinement, offline stub, and real managed uv env tests
for toolkits/{emcee-dynesty, eazy-sextractor, halotools, rebound}/.
"""

from __future__ import annotations

import ast
import importlib.util
import io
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

LAB_SPECS = {
    "emcee-dynesty": {
        "env": "cgm",
        "package": "emcee",
        "import": "emcee",
        "backend_id": "emcee",
        "tested_version": "3.1.6",
        "licence": "MIT",
        "redistributable": True,
        "action": "sample",
        "demo": ROOT / "toolkits" / "emcee-dynesty" / "examples" / "demo_exoplanet_rv.csv",
        "input_slot": "data_table",
    },
    "eazy-sextractor": {
        "env": "sed",
        "package": "eazy",
        "import": "eazy",
        "tested_version": "0.8.7",
        "licence": "MIT",
        "redistributable": True,
        "action": "analyze",
        "demo": ROOT / "toolkits" / "eazy-sextractor" / "examples" / "demo_jwst_photometry.csv",
        "input_slot": "photometry",
    },
    "halotools": {
        "env": "dyn",
        "package": "halotools",
        "import": "halotools",
        "tested_version": "0.9.5",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "model",
        "demo": ROOT / "toolkits" / "halotools" / "examples" / "demo_sdss_wp.csv",
        "input_slot": "observations",
    },
    "rebound": {
        "env": "dyn",
        "package": "rebound",
        "import": "rebound",
        "tested_version": "5.2.3",
        "licence": "GPL-3.0-or-later",
        "redistributable": True,
        "action": "integrate",
        "demo": ROOT / "toolkits" / "rebound" / "examples" / "demo_exoplanet_resonant.csv",
        "input_slot": "initial_conditions",
    },
}


def _load_manifest(lab_id: str) -> dict:
    return tomllib.loads((ROOT / "toolkits" / lab_id / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(lab_id: str, **over) -> dict:
    manifest = _load_manifest(lab_id)
    opts = {o["id"]: o["default"] for o in manifest["options"]}
    opts.update(over)
    return opts


def _load_adapter(lab_id: str):
    path = ROOT / "toolkits" / lab_id / "adapter.py"
    spec = importlib.util.spec_from_file_location(f"{lab_id.replace('-', '_')}_lab_adapter", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_runtime():
    spec = importlib.util.spec_from_file_location("halosight_lab_run_test", RUNTIME)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python(env_group: str, import_name: str) -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", f"import {import_name}"],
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
        cur = base / "envs" / env_group / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _run_job(lab_id: str, py: Path, tmp_path: Path, inputs: dict, options: dict):
    job = tmp_path / "job"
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
        [str(py), "-I", str(RUNTIME), "--job-dir", str(job)],
        capture_output=True,
        text=True,
        timeout=300,
    )
    events = [json.loads(line) for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()]
    return proc, job, events


# ---------------------------------------------------------------------------
# 1. Manifest schema, static-import hygiene, and missing-env preflight
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("lab_id", sorted(LAB_SPECS))
def test_manifest_schema_static_imports_and_missing_env(lab_id: str, tmp_path: Path) -> None:
    spec = LAB_SPECS[lab_id]
    manifest = _load_manifest(lab_id)
    assert manifest["id"] == lab_id
    assert manifest["env"] == spec["env"]
    assert manifest["native_fallback"] == lab_id
    assert manifest["upstream"]["package"] == spec["package"]
    assert manifest["upstream"]["import"] == spec["import"]
    assert manifest["upstream"]["tested_version"] == spec["tested_version"]
    assert manifest["upstream"]["licence"] == spec["licence"]
    assert manifest["upstream"]["redistributable"] is spec["redistributable"]
    assert manifest["upstream"]["backend_id"] == spec.get("backend_id", lab_id)
    assert manifest["actions"][0]["id"] == spec["action"]
    assert manifest["actions"][0]["entry"] == f"adapter.py:{spec['action']}"
    assert manifest["cluster"] == {"supported": False}
    assert spec["demo"].is_file()

    # Validate option defaults and types
    opt_ids = {o["id"] for o in manifest["options"]}
    for opt in manifest["options"]:
        assert opt["type"] in ("float", "int", "bool", "enum", "string")
        if opt["type"] == "enum":
            assert opt["default"] in opt["choices"]
        if "when" in opt:
            ref_opt = opt["when"].split("==", 1)[0].strip()
            assert ref_opt in opt_ids

    # Static-import hygiene: zero importlib.import_module and zero __import__
    adapter_path = ROOT / "toolkits" / lab_id / "adapter.py"
    tree = ast.parse(adapter_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Attribute) and fn.attr == "import_module":
                raise AssertionError(f"{lab_id}/adapter.py must not call import_module")
            if isinstance(fn, ast.Name) and fn.id == "__import__":
                raise AssertionError(f"{lab_id}/adapter.py must not call __import__")
        if isinstance(node, ast.ImportFrom) and node.module == "importlib":
            for alias in node.names:
                assert alias.name != "import_module"

    # run_script generates valid Python with zero HaloSight mentions in the code body
    mod = _load_adapter(lab_id)
    script = mod.run_script(spec["action"], {spec["input_slot"]: f"inputs/{spec['input_slot']}__demo.csv"}, _defaults(lab_id))
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Missing upstream package fails cleanly in isolated subprocess
    blocker = tmp_path / f"{spec['import']}.py"
    blocker.write_text(f"raise ImportError('blocked {spec['import']} for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(adapter_path)!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(lab_id, figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode == 1
    assert "ImportError" in proc.stderr and spec["package"] in proc.stderr


# ---------------------------------------------------------------------------
# 2. Offline stubs for each of the 4 upstream packages
# ---------------------------------------------------------------------------


def _install_stub_emcee_dynesty(monkeypatch):
    emcee_mod = types.ModuleType("emcee")
    emcee_mod.__version__ = "3.1.6-stub"
    dynesty_mod = types.ModuleType("dynesty")
    dynesty_mod.__version__ = "3.2.0-stub"
    calls = {"emcee": 0, "dynesty": 0, "log_likes": []}

    class _FakeSampler:
        def __init__(self, nwalkers, ndim, log_prob_fn):
            self.nwalkers = nwalkers
            self.ndim = ndim
            self.log_prob_fn = log_prob_fn
            self.random_state = None
            self.acceptance_fraction = np.full(nwalkers, 0.42)

        def run_mcmc(self, p0, nsteps, progress=False):
            calls["emcee"] += 1
            rng = np.random.default_rng(17)
            self._p0 = np.asarray(p0, dtype=float)
            self._nsteps = nsteps
            self._rng = rng
            # Probe log_prob once to ensure likelihood executes
            self.log_prob_fn(self._p0[0])

        def get_chain(self, discard=0, flat=False):
            keep = max(4, self._nsteps - discard)
            base = np.mean(self._p0, axis=0)
            chain = base[None, None, :] + self._rng.normal(0.0, 0.05, size=(keep, self.nwalkers, self.ndim))
            return chain.reshape((-1, self.ndim)) if flat else chain

        def get_autocorr_time(self, discard=0, quiet=True):
            return np.full(self.ndim, 6.5)

    class _FakeNested:
        def __init__(self, log_like, prior_transform, ndim, nlive=80, rstate=None):
            self.log_like = log_like
            self.prior_transform = prior_transform
            self.ndim = ndim
            self.nlive = nlive
            self.rstate = rstate or np.random.default_rng(42)

        def run_nested(self, dlogz=0.3, maxiter=2000, print_progress=False):
            calls["dynesty"] += 1
            u = np.full(self.ndim, 0.5)
            theta = self.prior_transform(u)
            calls["log_likes"].append(float(self.log_like(theta)))
            samples = theta[None, :] + self.rstate.normal(0.0, 0.05, size=(120, self.ndim))
            self.results = types.SimpleNamespace(
                logz=np.array([-18.4, -14.2]),
                logzerr=np.array([0.35, 0.22]),
                information=np.array([3.2, 4.1]),
                logwt=np.zeros(120),
                samples=samples,
                niter=120,
                ncall=np.array([480]),
            )

    emcee_mod.EnsembleSampler = _FakeSampler
    dynesty_mod.NestedSampler = _FakeNested
    monkeypatch.setitem(sys.modules, "emcee", emcee_mod)
    monkeypatch.setitem(sys.modules, "dynesty", dynesty_mod)
    return calls


def _install_stub_eazy_sep(monkeypatch):
    eazy_pkg = types.ModuleType("eazy")
    eazy_pkg.__version__ = "0.8.7-stub"
    filters_mod = types.ModuleType("eazy.filters")
    igm_mod = types.ModuleType("eazy.igm")
    templates_mod = types.ModuleType("eazy.templates")
    sep_mod = types.ModuleType("sep")
    sep_mod.__version__ = "1.4.1-stub"
    calls = {"igm": [], "sep": 0, "masks": []}

    class _Template:
        def __init__(self, arrays=None, name=""):
            self.wave = np.asarray(arrays[0], dtype=float)
            self.flux = [np.asarray(arrays[1], dtype=float)]
            self.name = name

    class _FilterDef:
        def __init__(self, name="", wave=None, throughput=None):
            self.name = name
            self.wave = np.asarray(wave, dtype=float)
            self.throughput = np.asarray(throughput, dtype=float)

    class _Inoue14:
        def full_IGM(self, z, wave_obs):
            calls["igm"].append("inoue14")
            ly_cut = 1215.67 * (1.0 + z)
            return np.where(np.asarray(wave_obs, dtype=float) < ly_cut, 0.01, 1.0)

    class _Asada24:
        def full_IGM(self, z, wave_obs):
            calls["igm"].append("asada24")
            ly_cut = 1215.67 * (1.0 + z)
            return np.where(np.asarray(wave_obs, dtype=float) < ly_cut, 0.005, 1.0)

    class _Background:
        def __init__(self, data, mask=None):
            calls["masks"].append(mask)
            self.globalback = float(np.median(data))
            self.globalrms = max(float(np.std(data)), 1.0)
            self._arr = np.full_like(data, self.globalback)

        def back(self):
            return self._arr

        def __rsub__(self, other):
            return other - self._arr

    def _extract(data_sub, thresh, err=1.0, minarea=5, mask=None):
        calls["sep"] += 1
        n = 4
        dt = np.dtype([("x", float), ("y", float), ("a", float), ("b", float), ("theta", float), ("flag", int)])
        arr = np.zeros(n, dtype=dt)
        arr["x"] = [20.0, 42.0, 60.0, 75.0]
        arr["y"] = [22.0, 40.0, 58.0, 70.0]
        arr["a"] = [2.2, 2.5, 2.0, 1.8]
        arr["b"] = [1.9, 2.1, 1.7, 1.6]
        arr["theta"] = [0.1, 0.4, -0.2, 0.0]
        arr["flag"] = [0, 2, 0, 4]
        return arr

    def _sum_circle(data_sub, x, y, r, err=1.0, mask=None):
        n = len(x)
        return np.full(n, 420.0), np.full(n, 14.0), np.zeros(n, dtype=int)

    def _kron_radius(data_sub, x, y, a, b, theta, r, mask=None):
        n = len(x)
        return np.full(n, 1.6), np.zeros(n, dtype=int)

    def _sum_ellipse(data_sub, x, y, a, b, theta, r, subpix=1, err=1.0, mask=None):
        n = len(x)
        return np.linspace(500.0, 900.0, n), np.full(n, 16.0), np.zeros(n, dtype=int)

    def _flux_radius(data_sub, x, y, rmax, frac, normflux=None, subpix=5, mask=None):
        n = len(x)
        return np.full(n, 2.4), np.zeros(n, dtype=int)

    filters_mod.FilterDefinition = _FilterDef
    igm_mod.Inoue14 = _Inoue14
    igm_mod.Asada24 = _Asada24
    templates_mod.Template = _Template
    eazy_pkg.filters = filters_mod
    eazy_pkg.igm = igm_mod
    eazy_pkg.templates = templates_mod

    sep_mod.Background = _Background
    sep_mod.extract = _extract
    sep_mod.sum_circle = _sum_circle
    sep_mod.kron_radius = _kron_radius
    sep_mod.sum_ellipse = _sum_ellipse
    sep_mod.flux_radius = _flux_radius

    monkeypatch.setitem(sys.modules, "eazy", eazy_pkg)
    monkeypatch.setitem(sys.modules, "eazy.filters", filters_mod)
    monkeypatch.setitem(sys.modules, "eazy.igm", igm_mod)
    monkeypatch.setitem(sys.modules, "eazy.templates", templates_mod)
    monkeypatch.setitem(sys.modules, "sep", sep_mod)
    return calls


def _install_stub_halotools(monkeypatch, include_halomod=True):
    ht_pkg = types.ModuleType("halotools")
    ht_pkg.__version__ = "0.9.5-stub"
    emp_mod = types.ModuleType("halotools.empirical_models")
    calls = {"hod": [], "halomod": 0, "halomod_kwargs": []}

    class _FakeHod:
        def __init__(self, model_name, redshift=0.1, modulate_with_cenocc=True):
            calls["hod"].append((model_name, redshift, modulate_with_cenocc))
            self.param_dict = {
                "logMmin": 12.78,
                "sigma_logM": 0.68,
                "logM0": 12.71,
                "logM1": 13.76,
                "alpha": 1.15,
            }

        def mean_occupation_centrals(self, prim_haloprop):
            lm = np.log10(np.asarray(prim_haloprop, dtype=float))
            return 0.5 * (1.0 + np.tanh((lm - self.param_dict["logMmin"]) / max(self.param_dict["sigma_logM"], 0.05)))

        def mean_occupation_satellites(self, prim_haloprop):
            m = np.asarray(prim_haloprop, dtype=float)
            m0 = 10.0 ** self.param_dict["logM0"]
            m1 = 10.0 ** self.param_dict["logM1"]
            return np.where(m > m0, ((np.maximum(m - m0, 0.0)) / m1) ** self.param_dict["alpha"], 0.0)

    emp_mod.PrebuiltHodModelFactory = _FakeHod
    ht_pkg.empirical_models = emp_mod
    monkeypatch.setitem(sys.modules, "halotools", ht_pkg)
    monkeypatch.setitem(sys.modules, "halotools.empirical_models", emp_mod)

    if include_halomod:
        hm_mod = types.ModuleType("halomod")
        hm_mod.__version__ = "2.2.3-stub"

        class _FakeTracerHaloModel:
            def __init__(self, **kw):
                calls["halomod"] += 1
                calls["halomod_kwargs"].append(kw)
                self.m = np.geomspace(1.0e10, 1.0e16, 60)
                self.dndlnm = 1.0e-3 * (self.m / 1.0e12) ** (-0.9)
                self.halo_bias = 0.8 + 0.5 * (self.m / 1.0e12) ** 0.3
                self.k = np.geomspace(1.0e-3, 30.0, 40)
                self.power = 2.0e4 * (self.k / 0.02) ** (-1.5) / (1.0 + (self.k / 0.02) ** 2)
                self.k_hm = self.k
                self.power_1h_auto_tracer = 120.0 / (1.0 + (self.k / 3.0) ** 2)
                self.power_2h_auto_tracer = 1.8 * self.power
                self.power_auto_tracer = self.power_1h_auto_tracer + self.power_2h_auto_tracer
                self.r = np.geomspace(0.05, 120.0, 50)
                self.corr_1h_auto_tracer = (2.5 / self.r) ** 2.1
                self.corr_2h_auto_tracer = (5.2 / self.r) ** 1.7
                self.corr_auto_tracer = self.corr_1h_auto_tracer + self.corr_2h_auto_tracer
                self.mean_tracer_den = 0.0024
                self.satellite_fraction = 0.19
                self.bias_effective_tracer = 1.42
                self.growth_factor = 0.94

        hm_mod.TracerHaloModel = _FakeTracerHaloModel
        monkeypatch.setitem(sys.modules, "halomod", hm_mod)
    else:
        monkeypatch.setitem(sys.modules, "halomod", None)
    return calls


def _install_stub_rebound(monkeypatch):
    reb_mod = types.ModuleType("rebound")
    reb_mod.__version__ = "5.2.3-stub"
    calls = {"integrators": [], "megno_seeds": [], "masses": []}

    class _FakeParticle:
        def __init__(self, m, x, y, z):
            self.m = m
            self.x = x
            self.y = y
            self.z = z

    class _FakeOrbit:
        def __init__(self, a, e, inc):
            self.a = a
            self.e = e
            self.inc = inc

    class _FakeSim:
        def __init__(self):
            self.G = 1.0
            self.integrator = "whfast"
            self.dt = 0.05
            self.softening = 0.0
            self.t = 0.0
            self.steps_done = 0
            self.particles = []
            self._elems = []
            self._megno_on = False

        def add(self, m=0.0, x=None, y=None, z=0.0, vx=0.0, vy=0.0, vz=0.0, a=None, e=0.0, inc=0.0, **_kw):
            calls["masses"].append(float(m))
            if a is not None and a > 0.0:
                px, py = float(a), 0.0
                self._elems.append((float(a), float(e), float(inc)))
            else:
                px = float(x or 0.0)
                py = float(y or 0.0)
                if len(self.particles) > 0:
                    self._elems.append((max(np.hypot(px, py), 0.5), 0.05, 0.02))
            self.particles.append(_FakeParticle(float(m), px, py, float(z)))

        def move_to_com(self):
            pass

        def init_megno(self, seed=None):
            self._megno_on = True
            calls["megno_seeds"].append(seed)

        def integrate(self, t_target, exact_finish_time=0):
            if not calls["integrators"] or calls["integrators"][-1] != self.integrator:
                calls["integrators"].append(self.integrator)
            self.t = float(t_target)
            self.steps_done += 10
            for idx in range(1, len(self.particles)):
                a = self._elems[idx - 1][0]
                theta = self.t / (a ** 1.5)
                self.particles[idx].x = a * np.cos(theta)
                self.particles[idx].y = a * np.sin(theta)

        def energy(self):
            return -0.001 * (1.0 + 1.0e-7 * np.sin(self.t))

        def angular_momentum(self):
            return [0.0, 0.0, 0.05 * (1.0 + 1.0e-9 * np.cos(self.t))]

        def megno(self):
            return 1.92 if self._megno_on else 0.0

        def orbits(self, jacobi_masses=True):
            out = []
            for idx, (a, e, inc) in enumerate(self._elems):
                bump = 0.25 * abs(np.sin(0.05 * self.t)) if inc > 0.7 else 0.0
                out.append(_FakeOrbit(a, e + bump, inc))
            return out

    reb_mod.Simulation = _FakeSim
    monkeypatch.setitem(sys.modules, "rebound", reb_mod)
    return calls


# ---------------------------------------------------------------------------
# 3. Input validation, path confinement, and offline mock runs
# ---------------------------------------------------------------------------


def test_emcee_dynesty_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_emcee_dynesty(monkeypatch)
    mod = _load_adapter("emcee-dynesty")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="sampler"):
        mod.compute({}, _defaults("emcee-dynesty", sampler="nuts", figure=False))
    with pytest.raises(ValueError, match="model"):
        mod.compute({}, _defaults("emcee-dynesty", model="unknown", figure=False))
    with pytest.raises(ValueError, match="n_walkers"):
        mod.compute({}, _defaults("emcee-dynesty", n_walkers=2, figure=False))
    with pytest.raises(ValueError, match="n_live"):
        mod.compute({}, _defaults("emcee-dynesty", n_live=5, figure=False))

    # Path confinement checks
    outside = tmp_path / "outside.csv"
    outside.write_text("x,y,y_err\n0,1,0.1\n1,2,0.1\n2,3,0.1\n3,4,0.1\n", encoding="utf-8")
    work = tmp_path / "work"
    work.mkdir()
    monkeypatch.chdir(work)
    with pytest.raises(ValueError, match="escapes working directory"):
        mod.compute({"data_table": "../outside.csv"}, _defaults("emcee-dynesty", figure=False))
    bad_ext = work / "bad.exe"
    bad_ext.write_text("1,2\n", encoding="utf-8")
    with pytest.raises(ValueError, match="extension"):
        mod.compute({"data_table": str(bad_ext)}, _defaults("emcee-dynesty", figure=False))

    # Offline job execution with demo RV curve
    job = tmp_path / "emcee_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.sample(
            ctx,
            {"data_table": str(LAB_SPECS["emcee-dynesty"]["demo"])},
            _defaults("emcee-dynesty", figure=True),
        )
    finally:
        ctx.close()
    assert calls["emcee"] == 1 and calls["dynesty"] == 1
    assert summary["log_evidence"] == pytest.approx(-14.2)
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "posteriors.json").is_file()
    assert (job / "artifacts" / "posterior.png").is_file()

    # Synthetic benchmark for another model (galaxy_rotation) with emcee-only
    res_rot = mod.compute({}, _defaults("emcee-dynesty", sampler="emcee", model="galaxy_rotation", figure=False))
    assert res_rot["dynesty"] is None
    assert res_rot["emcee"]["n_walkers"] == 16


def test_review_regressions_emcee_eazy_halotools_rebound(monkeypatch, tmp_path: Path) -> None:
    """Regression coverage for R1 + Codex findings across all 4 adapters."""
    # 1. emcee-dynesty: Gaussian normalization in _log_like, mixed y_err rejection, non-UTF8, synthetic_* filename
    calls_ed = _install_stub_emcee_dynesty(monkeypatch)
    mod_ed = _load_adapter("emcee-dynesty")

    mixed_tbl = tmp_path / "mixed_err.dat"
    mixed_tbl.write_text("0.0 1.0 0.1\n1.0 2.0\n2.0 3.0 0.1\n3.0 4.0 0.1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="mixes rows"):
        mod_ed.compute({"data_table": str(mixed_tbl)}, _defaults("emcee-dynesty", figure=False))

    bad_utf8 = tmp_path / "bad_utf8.csv"
    bad_utf8.write_bytes(b"\xff\xfe\x00\x01")
    with pytest.raises(ValueError, match="UTF-8"):
        mod_ed.compute({"data_table": str(bad_utf8)}, _defaults("emcee-dynesty", figure=False))

    # Exact-fit data with known sigma=2.0 -> log_like at truth equals -N * log(sqrt(2*pi)*2.0)
    const_sigma = 2.0
    n_pts = 8
    xs = np.linspace(0.0, 21.0, n_pts)
    ys = 42.0 * np.sin((2.0 * np.pi / 14.5) * xs + 0.75)
    # Name file starting with 'synthetic_' to verify user upload is not treated as synthetic data
    synth_named = tmp_path / "synthetic_user_rv.csv"
    lines = ["x,y,y_err"] + [f"{x:.6f},{y:.6f},{const_sigma}" for x, y in zip(xs, ys)]
    synth_named.write_text("\n".join(lines) + "\n", encoding="utf-8")
    calls_ed["log_likes"].clear()
    res_ed = mod_ed.compute({"data_table": str(synth_named)}, _defaults("emcee-dynesty", sampler="dynesty", figure=False))
    assert res_ed["dynesty"]["converged"] is True
    assert res_ed["dynesty"]["stopping_reason"] == "dlogz"
    # At the prior midpoint u=0.5 (K=62.5, P=22, phi=0), log_like must include the Gaussian norm term
    expected_norm = -n_pts * float(np.log(np.sqrt(2.0 * np.pi) * const_sigma))
    assert calls_ed["log_likes"][0] < expected_norm

    # Parent-directory symlink escape check when allowed_roots is unset
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    (outside_dir / "secret.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    work_sub = tmp_path / "work_sub"
    work_sub.mkdir()
    link_dir = work_sub / "escaped_parent"
    link_dir.symlink_to(outside_dir)
    with pytest.raises(ValueError, match="escapes its parent directory"):
        mod_ed.compute({"data_table": str(link_dir / "secret.csv")}, _defaults("emcee-dynesty", figure=False))

    # 2. eazy-sextractor: objects['flag'] preservation, negative flux mag_auto=None, NaN Kron radius, masked pixels, z_peak in pz_curve
    calls_es = _install_stub_eazy_sep(monkeypatch)
    mod_es = _load_adapter("eazy-sextractor")
    import sep as sep_stub

    def _kron_with_nan(data_sub, x, y, a, b, theta, r, mask=None):
        return np.array([np.nan, 1.8, np.nan, 2.0]), np.zeros(len(x), dtype=int)

    def _sum_ellipse_mixed(data_sub, x, y, a, b, theta, r, subpix=1, err=1.0, mask=None):
        return np.array([500.0, -25.0, 200.0, 0.0]), np.full(len(x), 10.0), np.array([1, 0, 0, 0])

    monkeypatch.setattr(sep_stub, "kron_radius", _kron_with_nan)
    monkeypatch.setattr(sep_stub, "sum_ellipse", _sum_ellipse_mixed)

    # Image containing NaN pixel triggers mask propagation
    img_arr = np.full((24, 24), 10.0)
    img_arr[5, 5] = np.nan
    img_nan_path = tmp_path / "nan_img.dat"
    img_nan_path.write_text("\n".join(" ".join(str(v) for v in row) for row in img_arr) + "\n", encoding="utf-8")
    res_es = mod_es.compute(
        {"image": str(img_nan_path)},
        _defaults("eazy-sextractor", z_min=0.0, z_max=15.0, z_step=0.05, figure=False),
    )
    assert calls_es["masks"][-1] is not None and bool(calls_es["masks"][-1][5, 5]) is True
    srcs = res_es["sep"]["sources"]
    # Negative and zero flux_auto sources must have mag_auto=None and flux_radius_r50_px=None
    neg_srcs = [s for s in srcs if s["flux_auto_adu"] <= 0.0]
    assert len(neg_srcs) == 2
    for ns in neg_srcs:
        assert ns["mag_auto"] is None
        assert ns["flux_radius_r50_px"] is None
    # Kron radius NaNs must fall back to 1.5, never NaN
    assert all(np.isfinite(s["kron_radius_px"]) and s["kron_radius_px"] >= 1.5 for s in srcs)
    # objects["flag"] bits ([0, 2, 0, 4]) must be preserved OR'd with flag_auto ([1, 0, 0, 0])
    flags_by_x = {s["x_px"]: s["flag"] for s in srcs}
    assert flags_by_x[20.0] == 1
    assert flags_by_x[42.0] == 2
    assert flags_by_x[75.0] == 4
    # z_peak must appear in pz_curve even when downsampled
    assert any(abs(p["z"] - res_es["eazy"]["z_peak"]) < 1.0e-4 for p in res_es["eazy"]["pz_curve"])

    # 3. halotools: Tinker+10 HMF normalization, sat_conc_ratio wired into halomod, fallback_notice, _project_wp accuracy
    calls_ht = _install_stub_halotools(monkeypatch, include_halomod=True)
    mod_ht = _load_adapter("halotools")
    mod_ht.compute({}, _defaults("halotools", sat_conc_ratio=2.0, figure=False))
    hm_kw = calls_ht["halomod_kwargs"][-1]
    # The table starts at k = 1e-3; halomod's own range starts at 1e-2, which left P(k) flat below it.
    assert (hm_kw["hm_logk_min"], hm_kw["hm_logk_max"]) == (-3.0, 1.5)
    assert hm_kw["tracer_profile_model"] == "NFW"
    assert hm_kw["tracer_concentration_model"] == "Duffy08"
    assert hm_kw["tracer_concentration_params"] == {"norm": pytest.approx(2.0)}

    # Verify Tinker+10 HMF normalization and _project_wp log-spaced projection accuracy on xi=(5/r)^1.8
    import halomod as hm_stub

    _orig_init = hm_stub.TracerHaloModel.__init__

    def _pl_init(self, **kw):
        _orig_init(self, **kw)
        self.r = np.geomspace(0.05, 250.0, 200)
        self.corr_1h_auto_tracer = (5.0 / self.r) ** 1.8
        self.corr_2h_auto_tracer = np.zeros_like(self.r)
        self.corr_auto_tracer = self.corr_1h_auto_tracer

    monkeypatch.setattr(hm_stub.TracerHaloModel, "__init__", _pl_init)
    res_wp60 = mod_ht.compute({}, _defaults("halotools", pi_max_mpc_h=60.0, figure=False))
    res_wp200 = mod_ht.compute({}, _defaults("halotools", pi_max_mpc_h=200.0, figure=False))
    # Exact 2 * int_0^pi_max (5 / sqrt(0.1^2 + pi^2))^1.8 d_pi: ~418.9 at pi_max=60, ~420.0 at pi_max=200
    assert res_wp60["projected_corr"][0]["rp_mpc_h"] == pytest.approx(0.1)
    assert res_wp60["projected_corr"][0]["wp_tot"] == pytest.approx(418.9, rel=0.01)
    assert res_wp200["projected_corr"][0]["wp_tot"] == pytest.approx(420.0, rel=0.01)

    # Fallback notice logged & recorded when halomod is absent under halo_solver="auto"
    _install_stub_halotools(monkeypatch, include_halomod=False)
    res_ht_fb = mod_ht.compute({}, _defaults("halotools", halo_model="tinker10", figure=False))
    assert res_ht_fb["backend_used"] == "halotools"
    assert res_ht_fb["fallback_notice"] is not None
    # Verify Tinker+10 HMF integral and reasonable galaxy density (~1e-3 - 1e-2 h^3/Mpc^3, not 19x inflated)
    nu_grid = np.geomspace(1.0e-4, 20.0, 20000)
    f_t10 = nu_grid * 0.368 * (1.0 + (0.589 * nu_grid) ** 1.458) * (nu_grid ** (-0.486)) * np.exp(-0.5 * 0.864 * nu_grid ** 2)
    norm_t10 = float(np.trapezoid(f_t10, np.log(nu_grid)) if hasattr(np, "trapezoid") else np.trapz(f_t10, np.log(nu_grid)))
    assert 0.95 < norm_t10 < 1.02
    assert 1.0e-4 < res_ht_fb["n_gal_h3_mpc3"] < 2.0e-2

    # 4. rebound: mass_scale on uploaded IC table & non-finite MEGNO/energy/orbital handling
    calls_rb = _install_stub_rebound(monkeypatch)
    mod_rb = _load_adapter("rebound")
    calls_rb["masses"].clear()
    mod_rb.compute(
        {"initial_conditions": str(LAB_SPECS["rebound"]["demo"])},
        _defaults("rebound", mass_scale=5.0, figure=False),
    )
    # Primary mass unchanged (1.0), companion masses scaled by 5.0
    assert calls_rb["masses"][0] == pytest.approx(1.0)
    assert calls_rb["masses"][1] == pytest.approx(0.00003 * 5.0)
    assert calls_rb["masses"][2] == pytest.approx(0.00095 * 5.0)
    assert calls_rb["masses"][3] == pytest.approx(0.00045 * 5.0)

    # Non-finite energy / MEGNO / orbital elements must produce None / Non-finite (not 0.0 or 500.0)
    import rebound as reb_stub

    monkeypatch.setattr(reb_stub.Simulation, "megno", lambda self: float("nan"))
    monkeypatch.setattr(reb_stub.Simulation, "energy", lambda self: float("nan") if self.t > 0.0 else -0.001)
    monkeypatch.setattr(
        reb_stub.Simulation,
        "orbits",
        lambda self, jacobi_masses=True: [types.SimpleNamespace(a=float("nan"), e=float("nan"), inc=float("nan")) for _ in self._elems],
    )
    res_nan = mod_rb.compute({}, _defaults("rebound", n_samples=20, figure=False))
    assert res_nan["megno_final"] is None
    assert res_nan["chaos_regime"] == "Non-finite (diverged)"
    assert res_nan["lyapunov_time"] is None
    assert res_nan["max_rel_energy_error"] is None
    assert res_nan["rms_rel_energy_error"] is None
    assert res_nan["bodies"][1]["final_e"] is None
    assert res_nan["bodies"][1]["final_inc_deg"] is None


def test_eazy_sextractor_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_eazy_sep(monkeypatch)
    mod = _load_adapter("eazy-sextractor")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="workflow"):
        mod.compute({}, _defaults("eazy-sextractor", workflow="invalid", figure=False))
    with pytest.raises(ValueError, match="z_max"):
        mod.compute({}, _defaults("eazy-sextractor", z_min=4.0, z_max=2.0, figure=False))
    with pytest.raises(ValueError, match="detect_thresh_sigma"):
        mod.compute({}, _defaults("eazy-sextractor", detect_thresh_sigma=0.2, figure=False))

    # CGS_LAB_INPUT_ROOT confinement check
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    other = tmp_path / "other"
    other.mkdir()
    bad_phot = other / "phot.csv"
    bad_phot.write_text("band,lambda_um,flux_ujy,flux_err_ujy\nB1,0.5,1,0.1\nB2,1.0,2,0.1\nB3,2.0,3,0.1\n", encoding="utf-8")
    monkeypatch.setenv("CGS_LAB_INPUT_ROOT", str(allowed))
    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute({"photometry": str(bad_phot)}, _defaults("eazy-sextractor", figure=False))
    monkeypatch.delenv("CGS_LAB_INPUT_ROOT", raising=False)

    # Offline job execution with demo JWST photometry + Asada24 IGM
    job = tmp_path / "eazy_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.analyze(
            ctx,
            {"photometry": str(LAB_SPECS["eazy-sextractor"]["demo"])},
            _defaults("eazy-sextractor", igm_model="asada24", figure=True),
        )
    finally:
        ctx.close()
    assert "asada24" in calls["igm"]
    assert calls["sep"] == 1
    assert summary["z_peak"] > 8.0
    assert summary["n_detected"] == 4
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "pz.json").is_file()
    assert (job / "artifacts" / "sources.json").is_file()
    assert (job / "artifacts" / "eazy_sep.png").is_file()

    # ASCII 2D image extraction mode
    grid = "\n".join(" ".join("10.0" for _ in range(24)) for _ in range(24))
    img_csv = tmp_path / "cutout.dat"
    img_csv.write_text(grid + "\n", encoding="utf-8")
    res_img = mod.compute({"image": str(img_csv)}, _defaults("eazy-sextractor", workflow="extract", figure=False))
    assert res_img["eazy"] is None
    assert res_img["sep"]["image_shape"] == [24, 24]


def test_halotools_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_halotools(monkeypatch, include_halomod=True)
    mod = _load_adapter("halotools")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="halo_model"):
        mod.compute({}, _defaults("halotools", halo_model="press_schechter", figure=False))
    with pytest.raises(ValueError, match="omega_b"):
        mod.compute({}, _defaults("halotools", omega_m=0.12, omega_b=0.08, figure=False))
    with pytest.raises(ValueError, match="log_m_min"):
        mod.compute({}, _defaults("halotools", log_m_min=8.0, figure=False))

    # Offline job execution via halomod + halotools
    job = tmp_path / "ht_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.model(
            ctx,
            {"observations": str(LAB_SPECS["halotools"]["demo"])},
            _defaults("halotools", figure=True),
        )
    finally:
        ctx.close()
    assert calls["halomod"] == 1
    assert summary["b_gal"] == pytest.approx(1.42)
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "hod.json").is_file()
    assert (job / "artifacts" / "clustering.json").is_file()
    assert (job / "artifacts" / "clustering.png").is_file()

    # Analytic halo-model fallback when halomod is absent (halotools-only)
    _install_stub_halotools(monkeypatch, include_halomod=False)
    res_fb = mod.compute({}, _defaults("halotools", survey_preset="boss_cmass", figure=False))
    assert res_fb["backend_used"] == "halotools"
    assert res_fb["redshift"] == pytest.approx(0.57)
    assert res_fb["b_gal"] > 1.0


def test_rebound_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_rebound(monkeypatch)
    mod = _load_adapter("rebound")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="integrator"):
        mod.compute({}, _defaults("rebound", integrator="rk4", figure=False))
    with pytest.raises(ValueError, match="dt_years"):
        mod.compute({}, _defaults("rebound", dt_years=2.0, figure=False))
    with pytest.raises(ValueError, match="200,000 cap"):
        mod.compute({}, _defaults("rebound", t_end_orbits=400.0, dt_years=0.0005, figure=False))

    # Offline job execution with demo resonant planets
    job = tmp_path / "reb_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.integrate(
            ctx,
            {"initial_conditions": str(LAB_SPECS["rebound"]["demo"])},
            _defaults("rebound", seed=99, figure=True),
        )
    finally:
        ctx.close()
    assert calls["integrators"] == ["whfast"]
    assert calls["megno_seeds"] == [99]
    assert summary["n_bodies"] == 4
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "bodies.json").is_file()
    assert (job / "artifacts" / "orbits.png").is_file()

    # Leapfrog disables MEGNO cleanly and reports Unsupported (leapfrog)
    res_lf = mod.compute({}, _defaults("rebound", integrator="leapfrog", preset="binary_smbh_disk", figure=False))
    assert res_lf["chaos_regime"] == "Unsupported (leapfrog)"
    assert res_lf["megno_final"] is None


# ---------------------------------------------------------------------------
# 4. Real managed uv env tests (runs wherever managed envs or packages exist)
# ---------------------------------------------------------------------------


def test_real_upstream_emcee_dynesty_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("cgm", "emcee")
    if py is None:
        pytest.skip("emcee not installed and managed cgm env unavailable")
    if subprocess.run([str(py), "-I", "-c", "import dynesty"], capture_output=True).returncode != 0:
        pytest.skip("dynesty not installed in cgm env")

    opts1 = _defaults("emcee-dynesty", n_walkers=12, n_steps=100, n_live=50, figure=True)
    proc1, job1, ev1 = _run_job(
        "emcee-dynesty",
        py,
        tmp_path / "ed1",
        {"data_table": str(LAB_SPECS["emcee-dynesty"]["demo"])},
        opts1,
    )
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert {e["package"] for e in eng1} == {"emcee", "dynesty"}
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["emcee_version"].startswith("3.")
    assert res1["dynesty_version"].startswith("3.")
    assert res1["reduced_chi2"] < 5.0
    assert 35.0 < res1["emcee"]["parameters"][0]["median"] < 50.0
    assert (job1 / "artifacts" / "posterior.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Synthetic galaxy_rotation model runs cleanly with dynesty-only
    proc2, job2, _ = _run_job(
        "emcee-dynesty",
        py,
        tmp_path / "ed2",
        {},
        _defaults("emcee-dynesty", sampler="dynesty", model="galaxy_rotation", n_live=40, figure=False),
    )
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["emcee"] is None
    assert np.isfinite(res2["log_evidence"])


def test_real_upstream_eazy_sextractor_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("sed", "eazy")
    if py is None:
        pytest.skip("eazy not installed and managed sed env unavailable")
    if subprocess.run([str(py), "-I", "-c", "import sep"], capture_output=True).returncode != 0:
        pytest.skip("sep not installed in sed env")

    opts1 = _defaults("eazy-sextractor", figure=True)
    proc1, job1, ev1 = _run_job(
        "eazy-sextractor",
        py,
        tmp_path / "es1",
        {"photometry": str(LAB_SPECS["eazy-sextractor"]["demo"])},
        opts1,
    )
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert {e["package"] for e in eng1} == {"eazy", "sep"}
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["eazy_version"].startswith("0.8")
    assert res1["sep_version"].startswith("1.4")
    assert res1["z_peak"] > 8.5
    assert res1["n_detected"] >= 4
    assert (job1 / "artifacts" / "eazy_sep.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # FITS image upload + cosmos_lbg_z3 preset with Asada24 IGM
    from astropy.io import fits

    rng = np.random.default_rng(7)
    img = rng.normal(50.0, 2.0, (64, 64)).astype(np.float32)
    yy, xx = np.mgrid[:64, :64]
    img += 70.0 * np.exp(-0.5 * ((xx - 32.0) ** 2 + (yy - 32.0) ** 2) / 2.2 ** 2)
    fits_path = tmp_path / "cutout.fits"
    buf = io.BytesIO()
    fits.PrimaryHDU(img).writeto(buf)
    fits_path.write_bytes(buf.getvalue())

    proc2, job2, _ = _run_job(
        "eazy-sextractor",
        py,
        tmp_path / "es2",
        {"image": str(fits_path)},
        _defaults("eazy-sextractor", preset="cosmos_lbg_z3", igm_model="asada24", figure=False),
    )
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert 2.0 < res2["z_peak"] < 4.5
    assert res2["sep"]["n_detected"] >= 1


def test_real_upstream_halotools_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("dyn", "halotools")
    if py is None:
        pytest.skip("halotools not installed and managed dyn env unavailable")

    opts1 = _defaults("halotools", figure=True)
    proc1, job1, ev1 = _run_job(
        "halotools",
        py,
        tmp_path / "ht1",
        {"observations": str(LAB_SPECS["halotools"]["demo"])},
        opts1,
    )
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert any(e["package"] == "halotools" for e in eng1)
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["halotools_version"].startswith("0.9")
    assert res1["b_gal"] > 0.8
    assert 0.0 < res1["f_sat"] < 1.0
    assert (job1 / "artifacts" / "clustering.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Higher halo mass threshold log_m_min increases galaxy bias b_gal and reduces n_gal
    proc2, job2, _ = _run_job(
        "halotools",
        py,
        tmp_path / "ht2",
        {},
        _defaults("halotools", log_m_min=13.5, log_m0=13.4, log_m1=14.4, halo_model="sheth_tormen", figure=False),
    )
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["b_gal"] > res1["b_gal"]
    assert res2["n_gal_h3_mpc3"] < res1["n_gal_h3_mpc3"]

    # Varying sat_conc_ratio under halomod changes small-scale 1-halo clustering
    if res1["backend_used"] == "halomod":
        proc3, job3, _ = _run_job(
            "halotools",
            py,
            tmp_path / "ht3",
            {},
            _defaults("halotools", sat_conc_ratio=2.5, figure=False),
        )
        assert proc3.returncode == 0, proc3.stderr
        res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
        proc4, job4, _ = _run_job(
            "halotools",
            py,
            tmp_path / "ht4",
            {},
            _defaults("halotools", sat_conc_ratio=1.0, figure=False),
        )
        assert proc4.returncode == 0, proc4.stderr
        res4 = json.loads((job4 / "artifacts" / "results.json").read_text(encoding="utf-8"))
        assert res3["projected_corr"][0]["wp_1h"] > res4["projected_corr"][0]["wp_1h"]


def test_real_upstream_rebound_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("dyn", "rebound")
    if py is None:
        pytest.skip("rebound not installed and managed dyn env unavailable")

    opts1 = _defaults("rebound", figure=True)
    proc1, job1, ev1 = _run_job(
        "rebound",
        py,
        tmp_path / "rb1",
        {"initial_conditions": str(LAB_SPECS["rebound"]["demo"])},
        opts1,
    )
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "rebound"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["rebound_version"].startswith("5.")
    assert res1["max_rel_energy_error"] < 1.0e-4
    assert res1["n_bodies"] == 4
    assert (job1 / "artifacts" / "orbits.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Kozai-Lidov hierarchical triple with IAS15 excites inner eccentricity and conserves energy tightly
    proc2, job2, _ = _run_job(
        "rebound",
        py,
        tmp_path / "rb2",
        {},
        _defaults("rebound", preset="kozai_lidov_triple", integrator="ias15", t_end_orbits=80.0, figure=False),
    )
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["max_rel_energy_error"] < 1.0e-8
    assert res2["bodies"][1]["e_max"] > 0.15
