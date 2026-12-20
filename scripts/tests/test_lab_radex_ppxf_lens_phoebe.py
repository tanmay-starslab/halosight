"""Manifest schema, input validation, path confinement, offline stub, and real managed uv env tests
for toolkits/{radex, ppxf, lenstronomy, phoebe}/.
"""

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

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"

LAB_SPECS = {
    "radex": {
        "env": "radex",
        "package": "pythonradex",
        "import": "pythonradex",
        "tested_version": "3.0.2",
        "licence": "MIT",
        "redistributable": True,
        "action": "solve",
        "demo": ROOT / "toolkits" / "radex" / "examples" / "demo_co_sled.csv",
        "input_slot": "observations",
    },
    "ppxf": {
        "env": "ppxf",
        "package": "ppxf",
        "import": "ppxf",
        "tested_version": "9.6.2",
        "licence": "Non-Commercial Research",
        "redistributable": False,
        "action": "fit",
        "demo": ROOT / "toolkits" / "ppxf" / "examples" / "demo_galaxy_spectrum.csv",
        "input_slot": "spectrum",
    },
    "lenstronomy": {
        "env": "dyn",
        "package": "lenstronomy",
        "import": "lenstronomy",
        "tested_version": "1.14.3",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "model",
        "demo": ROOT / "toolkits" / "lenstronomy" / "examples" / "demo_lens_images.csv",
        "input_slot": "observations",
    },
    "phoebe": {
        "env": "dyn",
        "package": "phoebe",
        "import": "phoebe",
        "tested_version": "2.5.4",
        "licence": "GPL-3.0-or-later",
        "redistributable": True,
        "action": "synthesize",
        "demo": ROOT / "toolkits" / "phoebe" / "examples" / "demo_eb_lc_rv.csv",
        "input_slot": "observations",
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
    spec = importlib.util.spec_from_file_location(f"{lab_id}_lab_adapter", path)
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
    assert manifest["upstream"]["backend_id"] == lab_id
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


def _install_stub_radex(monkeypatch):
    pr_mod = types.ModuleType("pythonradex")
    pr_mod.__version__ = "3.0.2-stub"
    helpers_mod = types.ModuleType("pythonradex.helpers")
    helpers_mod.B_nu = lambda nu, T: 1.0e-18 * np.ones_like(np.asarray(nu, dtype=float))
    rt_mod = types.ModuleType("pythonradex.radiative_transfer")
    calls = {"solve": 0, "geometries": []}

    class _Level:
        def __init__(self, idx, j):
            self.index = idx
            self.g = float(2 * j + 1)
            self.E = 1.380649e-23 * 2.766 * j * (j + 1)

    class _Trans:
        def __init__(self, j_up):
            self.nu0 = 115.271e9 * j_up
            self.A21 = 7.2e-8 * (j_up ** 3)
            self.up = _Level(j_up, j_up)
            self.low = _Level(j_up - 1, j_up - 1)

    class _CollTrans:
        def __init__(self, u, k12=1.1e-17, k21=3.3e-17):
            self.up = _Level(u, u)
            self._k12 = k12
            self._k21 = k21

        def coeffs(self, _tk):
            return [self._k12, self._k21]

    class _Source:
        def __init__(self, datafilepath, geometry, line_profile_type, width_v, **_kwargs):
            calls["geometries"].append((geometry, line_profile_type))
            self._n = 12
            txt = Path(datafilepath).read_text(encoding="utf-8")
            if "p-H2" in txt and "o-H2" in txt:
                coll = {
                    "p-H2": [_CollTrans(j, k12=5.0e-18, k21=2.0e-17) for j in range(1, self._n + 1)],
                    "o-H2": [_CollTrans(j, k12=1.0e-17, k21=4.0e-17) for j in range(1, self._n + 1)],
                }
            else:
                coll = {"H2": [_CollTrans(j) for j in range(1, self._n + 1)]}
            self.emitting_molecule = types.SimpleNamespace(
                rad_transitions=[_Trans(j) for j in range(1, self._n + 1)],
                coll_transitions=coll,
            )

        def update_parameters(self, **kwargs):
            self._tkin = kwargs["Tkin"]

        def solve_radiative_transfer(self):
            calls["solve"] += 1
            n = self._n + 1
            pops = np.exp(-np.arange(n) * 0.45)
            self.level_pop = pops / np.sum(pops)
            self.tau_nu0_individual_transitions = np.linspace(0.6, 2.8, self._n)
            self.Tex = np.full(self._n, max(self._tkin * 0.85, 10.0))

    rt_mod.Source = _Source
    pr_mod.helpers = helpers_mod
    pr_mod.radiative_transfer = rt_mod
    monkeypatch.setitem(sys.modules, "pythonradex", pr_mod)
    monkeypatch.setitem(sys.modules, "pythonradex.helpers", helpers_mod)
    monkeypatch.setitem(sys.modules, "pythonradex.radiative_transfer", rt_mod)
    return calls


def _install_stub_ppxf(monkeypatch):
    ppxf_pkg = types.ModuleType("ppxf")
    ppxf_pkg.__version__ = "9.6.2-stub"
    util_mod = types.ModuleType("ppxf.ppxf_util")
    solver_mod = types.ModuleType("ppxf.ppxf")
    calls = {"ppxf": []}

    def log_rebin(lam, spec, velscale=65.0):
        c_kms = 299792.458
        dln = velscale / c_kms
        ln_grid = np.arange(np.log(lam[0]), np.log(lam[-1]), dln)
        rebinned = np.interp(np.exp(ln_grid), lam, spec)
        return rebinned, ln_grid, float(velscale)

    def emission_lines(ln_lam_temp, lam_range, _fwhm_gal):
        lam_temp = np.exp(ln_lam_temp)
        lines = [("Hbeta", 4861.33), ("[OIII]5007", 5006.84), ("Halpha", 6562.80)]
        cols = []
        names = []
        waves = []
        for nm, l0 in lines:
            if lam_range[0] <= l0 <= lam_range[1]:
                cols.append(np.exp(-0.5 * ((lam_temp - l0) / 2.5) ** 2))
                names.append(nm)
                waves.append(l0)
        if not cols:
            return np.zeros((len(lam_temp), 0)), np.array([]), np.array([])
        return np.column_stack(cols), np.array(names), np.array(waves)

    class _FakePpxf:
        def __init__(self, templates, galaxy, noise, velscale, start, **kwargs):
            calls["ppxf"].append({"velscale": velscale, "moments": kwargs["moments"], "degree": kwargs["degree"]})
            gas_comp = kwargs.get("gas_component")
            has_gas = gas_comp is not None and isinstance(kwargs.get("component"), list) and len(set(kwargs["component"])) > 1
            if has_gas:
                m_star = kwargs["moments"][0]
                self.sol = [np.array([112.0, 152.0, 0.02, -0.01][:m_star]), np.array([118.0, 96.0])]
                self.error = [np.array([4.0, 5.0, 0.02, 0.02][:m_star]), np.array([3.5, 4.0])]
            else:
                m_star = kwargs["moments"] if isinstance(kwargs["moments"], int) else kwargs["moments"][0]
                self.sol = np.array([112.0, 152.0, 0.02, -0.01][:m_star])
                self.error = np.array([4.0, 5.0, 0.02, 0.02][:m_star])
            self.chi2 = 1.05
            self.bestfit = galaxy * 0.99
            n_t = templates.shape[1]
            self.weights = np.full(n_t, 1.0 / max(n_t, 1))
            if gas_comp is not None:
                n_gas = int(np.sum(gas_comp))
                self.gas_bestfit = galaxy * 0.08
                self.gas_flux = np.full(n_gas, 0.45)
                self.gas_flux_error = np.full(n_gas, 0.05)
            else:
                self.gas_bestfit = None

    util_mod.log_rebin = log_rebin
    util_mod.emission_lines = emission_lines
    solver_mod.ppxf = _FakePpxf
    ppxf_pkg.ppxf_util = util_mod
    ppxf_pkg.ppxf = solver_mod
    monkeypatch.setitem(sys.modules, "ppxf", ppxf_pkg)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf_util", util_mod)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf", solver_mod)
    return calls


def _install_stub_lenstronomy(monkeypatch):
    astropy_mod = types.ModuleType("astropy")
    cosmo_mod = types.ModuleType("astropy.cosmology")

    class _FakeCosmo:
        def __init__(self, H0=70.0, Om0=0.3):
            self.H0 = H0
            self.Om0 = Om0

        def angular_diameter_distance(self, z):
            return types.SimpleNamespace(value=900.0 * z / (1.0 + z))

        def angular_diameter_distance_z1z2(self, z1, z2):
            return types.SimpleNamespace(value=650.0 * max(z2 - z1, 0.05))

    cosmo_mod.FlatLambdaCDM = _FakeCosmo
    astropy_mod.cosmology = cosmo_mod

    ls_pkg = types.ModuleType("lenstronomy")
    ls_pkg.__version__ = "1.14.3-stub"
    ls_cosmo_pkg = types.ModuleType("lenstronomy.Cosmo")
    ls_lens_cosmo_mod = types.ModuleType("lenstronomy.Cosmo.lens_cosmo")
    ls_lm_pkg = types.ModuleType("lenstronomy.LensModel")
    ls_lm_mod = types.ModuleType("lenstronomy.LensModel.lens_model")
    ls_solver_pkg = types.ModuleType("lenstronomy.LensModel.Solver")
    ls_solver_mod = types.ModuleType("lenstronomy.LensModel.Solver.lens_equation_solver")
    ls_light_pkg = types.ModuleType("lenstronomy.LightModel")
    ls_light_mod = types.ModuleType("lenstronomy.LightModel.light_model")
    ls_util_pkg = types.ModuleType("lenstronomy.Util")
    ls_param_util_mod = types.ModuleType("lenstronomy.Util.param_util")

    class _FakeLensCosmo:
        def __init__(self, **_kw):
            self.ddt = 2100.0
            self.sigma_crit = 2.5e15

        def nfw_physical2angle(self, M, c):
            return 0.25, 0.02

    class _FakeLensModel:
        def __init__(self, lens_model_list, **_kw):
            self.lens_model_list = lens_model_list

        def ray_shooting(self, x, y, _kw):
            xa = np.asarray(x, dtype=float)
            ya = np.asarray(y, dtype=float)
            if xa.size <= 16:
                return np.full_like(xa, 0.12), np.full_like(ya, 0.07)
            r = np.maximum(np.hypot(xa, ya), 1e-6)
            return xa - 1.6 * xa / r, ya - 1.6 * ya / r

        def kappa(self, x, y, _kw):
            r = np.maximum(np.hypot(x, y), 0.1)
            return 0.8 / r

        def gamma(self, x, y, _kw):
            r = np.maximum(np.hypot(x, y), 0.1)
            return 0.7 / r, np.zeros_like(np.asarray(x, dtype=float))

        def magnification(self, x, y, _kw):
            return np.full_like(np.asarray(x, dtype=float), 4.5)

        def fermat_potential(self, x, y, _kw, x_source=0.0, y_source=0.0):
            return 0.1 * (np.asarray(x, dtype=float) ** 2 + np.asarray(y, dtype=float) ** 2)

        def arrival_time(self, x, y, _kw):
            return 10.0 * (np.asarray(x, dtype=float) ** 2 + np.asarray(y, dtype=float) ** 2)

    class _FakeSolver:
        def __init__(self, _lm):
            pass

        def image_position_from_source(self, sx, sy, _kw, **_opts):
            return np.array([1.72, -0.55, -0.95, -1.05]), np.array([-0.05, 1.48, -1.12, 0.20])

    class _FakeLightModel:
        def __init__(self, _list):
            pass

        def surface_brightness(self, x, y, _kw):
            return np.exp(-0.5 * (np.asarray(x, dtype=float) ** 2 + np.asarray(y, dtype=float) ** 2) / 0.15)

    ls_lens_cosmo_mod.LensCosmo = _FakeLensCosmo
    ls_lm_mod.LensModel = _FakeLensModel
    ls_solver_mod.LensEquationSolver = _FakeSolver
    ls_light_mod.LightModel = _FakeLightModel
    ls_param_util_mod.phi_q2_ellipticity = lambda phi, q: ((1.0 - q) / (1.0 + q), 0.0)
    ls_param_util_mod.shear_polar2cartesian = lambda phi, gamma: (gamma * np.cos(2 * phi), gamma * np.sin(2 * phi))

    for name, mod in (
        ("astropy", astropy_mod),
        ("astropy.cosmology", cosmo_mod),
        ("lenstronomy", ls_pkg),
        ("lenstronomy.Cosmo", ls_cosmo_pkg),
        ("lenstronomy.Cosmo.lens_cosmo", ls_lens_cosmo_mod),
        ("lenstronomy.LensModel", ls_lm_pkg),
        ("lenstronomy.LensModel.lens_model", ls_lm_mod),
        ("lenstronomy.LensModel.Solver", ls_solver_pkg),
        ("lenstronomy.LensModel.Solver.lens_equation_solver", ls_solver_mod),
        ("lenstronomy.LightModel", ls_light_pkg),
        ("lenstronomy.LightModel.light_model", ls_light_mod),
        ("lenstronomy.Util", ls_util_pkg),
        ("lenstronomy.Util.param_util", ls_param_util_mod),
    ):
        monkeypatch.setitem(sys.modules, name, mod)


def _install_stub_phoebe(monkeypatch):
    ph_mod = types.ModuleType("phoebe")
    ph_mod.__version__ = "2.5.4-stub"
    calls = {"morphologies": []}

    class _FakeBundle:
        def __init__(self, morph):
            self.morph = morph
            self.vals = {}
            self.times = np.linspace(-0.5, 0.5, 101)

        def flip_constraint(self, *_args, **_kw):
            pass

        def add_constraint(self, *_args, **_kw):
            pass

        def set_value(self, qual, value=None, **_kw):
            self.vals[qual] = value

        def add_dataset(self, kind, compute_times=None, **_kw):
            if compute_times is not None:
                self.times = np.asarray(compute_times, dtype=float)

        def run_compute(self, **_kw):
            pass

        def get_value(self, qual):
            p = float(self.vals.get("period@binary", 2.5))
            ph = self.times / p
            if qual.startswith("fluxes@"):
                return 1.0 - 0.25 * np.exp(-0.5 * (ph / 0.04) ** 2) - 0.12 * np.exp(-0.5 * ((np.abs(ph) - 0.5) / 0.04) ** 2)
            if qual.startswith("rvs@primary"):
                return -95.0 * np.sin(2.0 * np.pi * ph)
            return 118.0 * np.sin(2.0 * np.pi * ph)

    def default_binary(contact_binary=False):
        calls["morphologies"].append("contact" if contact_binary else "detached")
        return _FakeBundle("contact" if contact_binary else "detached")

    ph_mod.logger = lambda **_kw: None
    ph_mod.progressbars_off = lambda: None
    ph_mod.default_binary = default_binary
    monkeypatch.setitem(sys.modules, "phoebe", ph_mod)
    return calls


# ---------------------------------------------------------------------------
# 3. Input validation, path confinement, and offline mock runs
# ---------------------------------------------------------------------------


def test_radex_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_radex(monkeypatch)
    mod = _load_adapter("radex")
    rt = _load_runtime()

    # Option validation
    with pytest.raises(ValueError, match="molecule"):
        mod.compute({}, _defaults("radex", molecule="nh3", figure=False))
    with pytest.raises(ValueError, match="t_kin_k"):
        mod.compute({}, _defaults("radex", t_kin_k=1.0, figure=False))
    with pytest.raises(ValueError, match="t_bg_k"):
        mod.compute({}, _defaults("radex", t_bg_k=1.5, figure=False))

    # Path confinement checks
    outside = tmp_path / "outside.csv"
    outside.write_text("j_upper,integrated_intensity_k_kms\n1,50.0\n", encoding="utf-8")
    work_dir = tmp_path / "work"
    work_dir.mkdir()
    monkeypatch.chdir(work_dir)
    with pytest.raises(ValueError, match="escapes working directory"):
        mod.compute({"observations": "../outside.csv"}, _defaults("radex", figure=False))
    bad_ext = work_dir / "bad.exe"
    bad_ext.write_text("1,50.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="extension"):
        mod.compute({"observations": str(bad_ext)}, _defaults("radex", figure=False))
    link_path = work_dir / "link.csv"
    link_path.symlink_to(outside)
    with pytest.raises(ValueError, match="symlink"):
        mod.compute({"observations": str(link_path)}, _defaults("radex", figure=False))

    # Offline job execution with demo SLED
    job = tmp_path / "radex_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.solve(ctx, {"observations": str(LAB_SPECS["radex"]["demo"])}, _defaults("radex", figure=True))
    finally:
        ctx.close()
    assert calls["solve"] == 1
    assert summary["molecule"] == "CO"
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "transitions.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()
    assert (job / "artifacts" / "sled.png").is_file()
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["observed_comparison"]["matched_lines"] == 5

    # Custom LAMDA upload with multi-partner p-H2/o-H2 verifies K21 (not K12) and weighted n_crit_cm3,
    # plus non-zero flux_cgs residual preservation and LVG rectangular profile / escape prob.
    lamda_file = tmp_path / "custom_co.dat"
    lamda_file.write_text("!MOLECULE\nCO-CUSTOM\n!NUMBER OF ENERGY LEVELS\n2\np-H2\no-H2\n", encoding="utf-8")
    flux_obs = tmp_path / "flux_obs.csv"
    flux_obs.write_text("j_upper,flux_cgs,uncertainty\n1,4.2e-7,5.0e-8\n", encoding="utf-8")
    res_lamda = mod.compute(
        {"lamda_datafile": str(lamda_file), "observations": str(flux_obs)},
        _defaults("radex", geometry="lvg", figure=False),
    )
    assert res_lamda["data_source"] == "uploaded_lamda"
    assert res_lamda["molecule"] == "CO-CUSTOM"
    # Weighted k_down = (0.25*2e-17 + 0.75*4e-17)*1e6 = 3.5e-11 cm^3/s; A21=7.2e-8 -> n_crit = 2057.143
    assert res_lamda["transitions"][0]["n_crit_cm3"] == pytest.approx(2057.143, rel=1e-4)
    # LVG uses rectangular profile (factor=1.0) and LVG sphere RADEX beta(tau=0.6) = (1-exp(-1.17*0.6))/(1.17*0.6)
    tr0 = res_lamda["transitions"][0]
    assert tr0["integrated_intensity_k_kms"] == pytest.approx(tr0["t_r_k"] * 5.0, rel=1e-4)
    expected_beta = (1.0 - np.exp(-1.17 * 0.6)) / (1.17 * 0.6)
    assert tr0["escape_prob"] == pytest.approx(expected_beta, rel=1e-4)
    assert res_lamda["observed_comparison"]["rms_residual"] > 0.0
    assert abs(res_lamda["observed_comparison"]["residuals"][0]["residual"]) > 0.0


def test_ppxf_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_ppxf(monkeypatch)
    mod = _load_adapter("ppxf")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="moments"):
        mod.compute({}, _defaults("ppxf", moments=6, figure=False))
    with pytest.raises(ValueError, match="velscale_kms"):
        mod.compute({}, _defaults("ppxf", velscale_kms=2.0, figure=False))

    # Confinement with CGS_LAB_INPUT_ROOT
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    other_dir = tmp_path / "other"
    other_dir.mkdir()
    other_spec = other_dir / "spec.csv"
    other_spec.write_text("4000,1.0,0.05\n", encoding="utf-8")
    monkeypatch.setenv("CGS_LAB_INPUT_ROOT", str(allowed_dir))
    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute({"spectrum": str(other_spec)}, _defaults("ppxf", figure=False))
    monkeypatch.delenv("CGS_LAB_INPUT_ROOT", raising=False)

    # Offline job execution with demo spectrum and synthetic mode
    job = tmp_path / "ppxf_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.fit(ctx, {"spectrum": str(LAB_SPECS["ppxf"]["demo"])}, _defaults("ppxf", figure=True))
    finally:
        ctx.close()
    assert len(calls["ppxf"]) == 1
    assert summary["stellar_v_kms"] == pytest.approx(112.0)
    assert summary["n_emission_lines"] == 3
    assert (job / "artifacts" / "kinematics.json").is_file()
    assert (job / "artifacts" / "emission_lines.json").is_file()
    assert (job / "artifacts" / "fit.png").is_file()

    # Synthetic spectrum without upload & gas tied
    res_syn = mod.compute({}, _defaults("ppxf", tie_gas_kinematics=True, figure=False))
    assert res_syn["input_source"] == "synthetic_galaxy"
    assert res_syn["gas_tied_to_stars"] is True

    # Physical cgs (~1e-17) 2-column (errorless) spectrum: scale invariance, non-zero serialized fluxes, dlam EW scaling
    demo_lines = LAB_SPECS["ppxf"]["demo"].read_text(encoding="utf-8").splitlines()[1:]
    cgs_scale = 1.0e-17
    cgs_2col = tmp_path / "cgs_2col.csv"
    rows_2col = ["wavelength_a,flux"]
    for ln in demo_lines:
        w_s, f_s, _ = ln.split(",")
        rows_2col.append(f"{w_s},{float(f_s) * cgs_scale:.8e}")
    cgs_2col.write_text("\n".join(rows_2col) + "\n", encoding="utf-8")
    res_unit = mod.compute({"spectrum": str(LAB_SPECS["ppxf"]["demo"])}, _defaults("ppxf", figure=False))
    res_cgs = mod.compute({"spectrum": str(cgs_2col)}, _defaults("ppxf", figure=False))
    assert res_cgs["rms_residual"] > 0.0
    assert res_cgs["reduced_chi2"] < 20.0
    assert any(row["data_flux"] > 0.0 for row in res_cgs["spectrum_sample"])
    assert any(abs(row["residual"]) > 0.0 for row in res_cgs["spectrum_sample"])
    em_u = res_unit["emission_lines"][0]
    em_c = res_cgs["emission_lines"][0]
    assert em_c["integrated_flux"] > 0.0 and em_c["flux_err"] > 0.0
    assert em_c["integrated_flux"] == pytest.approx(em_u["integrated_flux"] * cgs_scale, rel=1e-4)
    # Verify dlam factor doubles EW and integrated_flux when velscale doubles
    res_2v = mod.compute({"spectrum": str(cgs_2col)}, _defaults("ppxf", velscale_kms=130.0, figure=False))
    assert res_2v["emission_lines"][0]["equivalent_width_a"] == pytest.approx(
        2.0 * em_c["equivalent_width_a"], rel=5e-2
    )
    assert res_2v["emission_lines"][0]["integrated_flux"] == pytest.approx(
        2.0 * em_c["integrated_flux"], rel=2e-3
    )


def test_lenstronomy_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    _install_stub_lenstronomy(monkeypatch)
    mod = _load_adapter("lenstronomy")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="z_source"):
        mod.compute({}, _defaults("lenstronomy", z_lens=0.8, z_source=0.5, figure=False))
    with pytest.raises(ValueError, match="grid_size"):
        mod.compute({}, _defaults("lenstronomy", grid_size=4, figure=False))
    with pytest.raises(ValueError, match="subhalo_log10_m200"):
        mod.compute({}, _defaults("lenstronomy", subhalo_enabled=True, subhalo_log10_m200=20.0, figure=False))
    with pytest.raises(ValueError, match="subhalo_c200"):
        mod.compute({}, _defaults("lenstronomy", subhalo_c200=120.0, figure=False))
    with pytest.raises(ValueError, match="Sersic"):
        mod.compute({}, _defaults("lenstronomy", source_r_eff_arcsec=25.0, figure=False))
    with pytest.raises(ValueError, match="non-empty"):
        mod.compute({"observations": "bad\x00.csv"}, _defaults("lenstronomy", figure=False))

    bad_fr = tmp_path / "bad_fr.csv"
    bad_fr.write_text("label,x_arcsec,y_arcsec,flux_ratio\nA,1.7,-0.05,nan\n", encoding="utf-8")
    with pytest.raises(ValueError, match="flux_ratio"):
        mod.compute({"observations": str(bad_fr)}, _defaults("lenstronomy", figure=False))

    # 1-to-1 matching prevents two observed points near image A from matching the same predicted image
    dup_obs = tmp_path / "dup_obs.csv"
    dup_obs.write_text(
        "label,x_arcsec,y_arcsec,flux_ratio\nA1,1.72,-0.05,1.0\nA2,1.62,-0.05,1.0\n",
        encoding="utf-8",
    )
    res_dup = mod.compute({"observations": str(dup_obs)}, _defaults("lenstronomy", figure=False))
    assert res_dup["observed_comparison"]["matched_images"] == 2
    assert res_dup["observed_comparison"]["astrometric_rms_arcsec"] > 1.0
    assert res_dup["observed_comparison"]["flux_ratio_rms"] is not None

    job = tmp_path / "lens_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.model(
            ctx,
            {"observations": str(LAB_SPECS["lenstronomy"]["demo"])},
            _defaults("lenstronomy", subhalo_enabled=True, figure=True),
        )
    finally:
        ctx.close()
    assert summary["num_images"] == 4
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "images.json").is_file()
    assert (job / "artifacts" / "lensing.png").is_file()
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["observed_comparison"]["n_observed"] == 4


def test_phoebe_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    calls = _install_stub_phoebe(monkeypatch)
    mod = _load_adapter("phoebe")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="passband"):
        mod.compute({}, _defaults("phoebe", passband="SDSS:u", figure=False))
    with pytest.raises(ValueError, match="overlap at periastron"):
        mod.compute({}, _defaults("phoebe", r1_rsun=6.0, r2_rsun=6.0, sma_rsun=10.0, figure=False))
    with pytest.raises(ValueError, match="circular orbits"):
        mod.compute({}, _defaults("phoebe", morphology="contact", eccentricity=0.2, figure=False))
    with pytest.raises(ValueError, match="Roche lobe"):
        mod.compute({}, _defaults("phoebe", morphology="semi_detached", r1_rsun=100.0, sma_rsun=10.5, figure=False))
    with pytest.raises(ValueError, match="gamma_kms"):
        mod.compute({}, _defaults("phoebe", gamma_kms=5000.0, figure=False))
    with pytest.raises(ValueError, match="limb darkening"):
        mod.compute({}, _defaults("phoebe", ld1_u1=1.5, figure=False))

    # High-eccentricity window check (ecc=0.85, omega=0 previously gave depth_win < 0 and 0.0 depth)
    res_ecc = mod.compute(
        {},
        _defaults("phoebe", eccentricity=0.85, omega_deg=0.0, sma_rsun=30.0, figure=False),
    )
    assert res_ecc["primary_eclipse_depth"] > 0.2

    job = tmp_path / "phoebe_job"
    job.mkdir()
    ctx = rt.LabContext(job)
    try:
        summary = mod.synthesize(
            ctx,
            {"observations": str(LAB_SPECS["phoebe"]["demo"])},
            _defaults("phoebe", figure=True),
        )
    finally:
        ctx.close()
    assert calls["morphologies"] == ["detached", "detached"]
    assert summary["primary_eclipse_depth"] > 0.2
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "curves.json").is_file()
    assert (job / "artifacts" / "light_curve.png").is_file()


# ---------------------------------------------------------------------------
# 4. Real managed uv env tests (runs wherever managed envs or packages exist)
# ---------------------------------------------------------------------------


def test_real_upstream_radex_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("radex", "pythonradex")
    if py is None:
        pytest.skip("pythonradex not installed and managed radex env unavailable")

    opts1 = _defaults("radex", t_kin_k=45.0, log_n_h2=3.8, figure=True)
    proc1, job1, ev1 = _run_job("radex", py, tmp_path / "r1", {"observations": str(LAB_SPECS["radex"]["demo"])}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "pythonradex"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["pythonradex_version"].startswith("3.0")
    assert len(res1["transitions"]) == 12
    assert (job1 / "artifacts" / "sled.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Varying T_kin and density increases higher-J excitation and total molecular cooling
    proc2, job2, _ = _run_job("radex", py, tmp_path / "r2", {}, _defaults("radex", t_kin_k=120.0, log_n_h2=4.5, figure=False))
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["total_cooling_erg_s_mol"] > res1["total_cooling_erg_s_mol"]
    assert res2["peak_sled_j_upper"] >= res1["peak_sled_j_upper"]
    assert res2["transitions"][3]["t_ex_k"] > res1["transitions"][3]["t_ex_k"]

    # Real custom LAMDA upload with multi-partner colliders (p-H2 + o-H2) and flux_cgs residual check
    lamda_dat = tmp_path / "co_two_partner.dat"
    lamda_dat.write_text(
        "!MOLECULE\nCO-TEST\n!MOLECULAR WEIGHT\n28.0\n!NUMBER OF ENERGY LEVELS\n3\n"
        "!LEVEL + ENERGIES(cm^-1) + WEIGHT + J\n"
        "1 0.0 1.0 0\n2 3.845033 3.0 1\n3 11.534920 5.0 2\n"
        "!NUMBER OF RADIATIVE TRANSITIONS\n2\n"
        "!TRANS + UP + LOW + EINSTEINA(s^-1) + FREQ(GHz) + E_u(K)\n"
        "1 2 1 7.203e-08 115.271202 5.532\n"
        "2 3 2 6.910e-07 230.538000 16.596\n"
        "!NUMBER OF COLL PARTNERS\n2\n"
        "!COLLISIONS BETWEEN\n1 CO-pH2\n!NUMBER OF COLL TRANS\n3\n!NUMBER OF COLL TEMPS\n2\n!COLL TEMPS\n10.0 100.0\n"
        "!TRANS + UP + LOW + COLLRATES(cm^3 s^-1)\n"
        "1 2 1 3.3e-11 3.5e-11\n2 3 1 1.5e-11 2.0e-11\n3 3 2 3.0e-11 3.5e-11\n"
        "!COLLISIONS BETWEEN\n2 CO-oH2\n!NUMBER OF COLL TRANS\n3\n!NUMBER OF COLL TEMPS\n2\n!COLL TEMPS\n10.0 100.0\n"
        "!TRANS + UP + LOW + COLLRATES(cm^3 s^-1)\n"
        "1 2 1 3.3e-11 3.5e-11\n2 3 1 1.5e-11 2.0e-11\n3 3 2 3.0e-11 3.5e-11\n",
        encoding="utf-8",
    )
    obs_flux = tmp_path / "obs_flux.csv"
    obs_flux.write_text("j_upper,flux_cgs,uncertainty\n1,4.0e-7,5.0e-8\n", encoding="utf-8")
    proc3, job3, _ = _run_job(
        "radex",
        py,
        tmp_path / "r3",
        {"lamda_datafile": str(lamda_dat), "observations": str(obs_flux)},
        _defaults("radex", t_kin_k=35.0, log_n_h2=3.5, figure=False),
    )
    assert proc3.returncode == 0, proc3.stderr
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["data_source"] == "uploaded_lamda"
    assert res3["transitions"][0]["n_crit_cm3"] == pytest.approx(7.203e-8 / 3.3555556e-11, rel=0.05)
    assert res3["observed_comparison"]["rms_residual"] > 0.0


def test_real_upstream_ppxf_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("ppxf", "ppxf")
    if py is None:
        pytest.skip("ppxf not installed and managed ppxf env unavailable")

    opts1 = _defaults("ppxf", figure=True)
    proc1, job1, ev1 = _run_job("ppxf", py, tmp_path / "p1", {"spectrum": str(LAB_SPECS["ppxf"]["demo"])}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "ppxf"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["ppxf_version"].startswith("9.6")
    assert 60.0 < res1["stellar_v_kms"] < 170.0
    assert 90.0 < res1["stellar_sigma_kms"] < 230.0
    assert (job1 / "artifacts" / "fit.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Synthetic spectrum without file upload
    proc2, job2, _ = _run_job("ppxf", py, tmp_path / "p2", {}, _defaults("ppxf", moments=2, fit_gas=False, figure=False))
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["input_source"] == "synthetic_galaxy"
    assert res2["fit_gas"] is False

    # Physical cgs (~1e-17) 2-column (errorless) spectrum in real ppxf
    cgs_2col = tmp_path / "real_cgs_2col.csv"
    demo_rows = LAB_SPECS["ppxf"]["demo"].read_text(encoding="utf-8").splitlines()[1:]
    cgs_2col.write_text(
        "wavelength_a,flux\n"
        + "\n".join(f"{ln.split(',')[0]},{float(ln.split(',')[1]) * 1e-17:.8e}" for ln in demo_rows)
        + "\n",
        encoding="utf-8",
    )
    proc3, job3, _ = _run_job("ppxf", py, tmp_path / "p3", {"spectrum": str(cgs_2col)}, _defaults("ppxf", figure=False))
    assert proc3.returncode == 0, proc3.stderr
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["rms_residual"] > 0.0
    assert res3["reduced_chi2"] < 5.0
    assert res3["emission_lines"][0]["integrated_flux"] > 0.0
    assert res3["emission_lines"][0]["integrated_flux"] == pytest.approx(
        res1["emission_lines"][0]["integrated_flux"] * 1e-17, rel=0.05
    )


def test_real_upstream_lenstronomy_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("dyn", "lenstronomy")
    if py is None:
        pytest.skip("lenstronomy not installed and managed dyn env unavailable")

    opts1 = _defaults("lenstronomy", figure=True)
    proc1, job1, ev1 = _run_job("lenstronomy", py, tmp_path / "l1", {"observations": str(LAB_SPECS["lenstronomy"]["demo"])}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "lenstronomy"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["lenstronomy_version"].startswith("1.14")
    assert res1["num_images"] == 4
    assert (job1 / "artifacts" / "lensing.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Varying source position to double-image regime changes num_images
    proc2, job2, _ = _run_job("lenstronomy", py, tmp_path / "l2", {}, _defaults("lenstronomy", source_x_arcsec=0.55, source_y_arcsec=0.35, figure=False))
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["num_images"] == 2

    # NFW subhalo enabled in real upstream
    proc3, job3, _ = _run_job("lenstronomy", py, tmp_path / "l3", {}, _defaults("lenstronomy", subhalo_enabled=True, figure=False))
    assert proc3.returncode == 0, proc3.stderr
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["num_images"] >= 2


def test_real_upstream_phoebe_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("dyn", "phoebe")
    if py is None:
        pytest.skip("phoebe not installed and managed dyn env unavailable")

    opts1 = _defaults("phoebe", n_phases=61, ntriangles=250, figure=True)
    proc1, job1, ev1 = _run_job("phoebe", py, tmp_path / "b1", {"observations": str(LAB_SPECS["phoebe"]["demo"])}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "phoebe"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["phoebe_version"].startswith("2.5")
    assert res1["primary_eclipse_depth"] > 0.1
    assert res1["k1_kms"] > 50.0
    assert (job1 / "artifacts" / "light_curve.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Varying inclination changes eclipse depth
    proc2, job2, _ = _run_job("phoebe", py, tmp_path / "b2", {}, _defaults("phoebe", inclination_deg=70.0, n_phases=61, ntriangles=250, figure=False))
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["primary_eclipse_depth"] < res1["primary_eclipse_depth"]

    # High-eccentricity binary (ecc=0.85, omega=0) recovers non-zero primary & secondary eclipse depths
    proc3, job3, _ = _run_job(
        "phoebe",
        py,
        tmp_path / "b3",
        {},
        _defaults("phoebe", eccentricity=0.85, omega_deg=0.0, sma_rsun=30.0, inclination_deg=88.0, n_phases=201, ntriangles=200, figure=False),
    )
    assert proc3.returncode == 0, proc3.stderr
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["primary_eclipse_depth"] > 0.2
    assert res3["secondary_eclipse_depth"] > 0.2

    # semi_detached and contact morphologies run cleanly end-to-end
    proc4, job4, _ = _run_job(
        "phoebe",
        py,
        tmp_path / "b4",
        {},
        _defaults("phoebe", morphology="semi_detached", n_phases=41, ntriangles=250, figure=False),
    )
    assert proc4.returncode == 0, proc4.stderr
    res4 = json.loads((job4 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res4["morphology"] == "semi_detached"
    assert res4["primary_eclipse_depth"] > 0.1

    proc5, job5, _ = _run_job(
        "phoebe",
        py,
        tmp_path / "b5",
        {},
        _defaults("phoebe", morphology="contact", period_days=0.4, sma_rsun=3.0, n_phases=41, ntriangles=250, figure=False),
    )
    assert proc5.returncode == 0, proc5.stderr
    res5 = json.loads((job5 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res5["morphology"] == "contact"
    assert res5["primary_eclipse_depth"] > 0.1
