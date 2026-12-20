"""Manifest schema, static-import hygiene, input validation, path confinement,
explicit galapy-download-database preflight, offline stub, and real managed uv env tests
for toolkits/{galapy, galax, halox, pianistpy, pyigm}/.
"""

from __future__ import annotations

import ast
import dataclasses
import importlib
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
    "galapy": {
        "env": "sed",
        "package": "galapy-fit",
        "import": "galapy",
        "tested_version": "0.6.3",
        "licence": "GPL-3.0-or-later",
        "redistributable": True,
        "action": "synthesize",
        "demo": ROOT / "toolkits" / "galapy" / "examples" / "demo_galapy_photometry.csv",
        "input_slot": "observations",
    },
    "galax": {
        "env": "jax",
        "package": "galax",
        "import": "galax",
        "tested_version": "0.1.0",
        "licence": "MIT",
        "redistributable": True,
        "action": "integrate",
        "demo": ROOT / "toolkits" / "galax" / "examples" / "demo_orbits_ic.csv",
        "input_slot": "initial_conditions",
    },
    "halox": {
        "env": "jax",
        "package": "halox",
        "import": "halox",
        "tested_version": "2.1.1",
        "licence": "MIT",
        "redistributable": True,
        "action": "analyze",
        "demo": ROOT / "toolkits" / "halox" / "examples" / "demo_halo_catalog.csv",
        "input_slot": "halo_catalog",
    },
    "pianistpy": {
        "env": "jax",
        "package": "pianistpy",
        "import": "pianistpy",
        "tested_version": "0.9.0",
        "licence": "MIT",
        "redistributable": True,
        "action": "sample",
        "demo": ROOT / "toolkits" / "pianistpy" / "examples" / "demo_halo_kinematics.csv",
        "input_slot": "kinematics_table",
    },
    "pyigm": {
        "env": "cgm",
        "package": "pyigm",
        "import": "pyigm",
        "tested_version": "0.1.dev0",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "analyze",
        "demo": ROOT / "toolkits" / "pyigm" / "examples" / "demo_igm_absorbers.csv",
        "input_slot": "absorber_catalog",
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
    spec = importlib.util.spec_from_file_location(f"{lab_id.replace('-', '_')}_lab_adapter_w14", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_runtime():
    spec = importlib.util.spec_from_file_location("halosight_lab_run_test_w14", RUNTIME)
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


def _run_job(lab_id: str, py: Path, tmp_path: Path, inputs: dict, options: dict, env: dict | None = None):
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
        cwd=str(job),
        capture_output=True,
        text=True,
        env=env,
        timeout=420,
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

    if lab_id == "galapy":
        assert "galapy-download-database" in manifest["summary"]

    # Validate option defaults, bounds, and conditional references
    opt_ids = {o["id"] for o in manifest["options"]}
    for opt in manifest["options"]:
        assert opt["type"] in ("float", "int", "bool", "enum", "string")
        if opt["type"] == "enum":
            assert opt["default"] in opt["choices"]
        if opt["type"] in ("float", "int"):
            if "min" in opt:
                assert opt["default"] >= opt["min"]
            if "max" in opt:
                assert opt["default"] <= opt["max"]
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
    script = mod.run_script(
        spec["action"],
        {spec["input_slot"]: f"inputs/{spec['input_slot']}__demo{spec['demo'].suffix}"},
        _defaults(lab_id),
    )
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
    assert "ImportError" in proc.stderr and (spec["import"] in proc.stderr or spec["package"] in proc.stderr)
    assert "needs " in proc.stderr and "not installed" in proc.stderr
    if lab_id == "pyigm":
        assert "fef47716146bdafbf073c43603a5e24511ff3e38" in proc.stderr


# ---------------------------------------------------------------------------
# 2. Offline stubs for each of the 5 upstream packages
# ---------------------------------------------------------------------------


def _install_stub_galapy(monkeypatch, *, gxy_missing_db: bool = False, rc_datapaths: list[str] | None = None):
    galapy_pkg = types.ModuleType("galapy")
    galapy_pkg.__version__ = "0.6.3-stub"
    if rc_datapaths is not None:
        galapy_pkg.rcParams = {"datapath": list(rc_datapaths)}
    galaxy_mod = types.ModuleType("galapy.Galaxy")
    cosmo_mod = types.ModuleType("galapy.Cosmology")
    sfh_mod = types.ModuleType("galapy.StarFormationHistory")
    calls = {"gxy": 0, "csm": 0, "sfh": 0, "sfh_params": []}

    class _FakeGXY:
        def __init__(self, age: float, redshift: float, sfh=None):
            if gxy_missing_db:
                raise FileNotFoundError("SSP table not downloaded (~/.galapy)")
            calls["gxy"] += 1
            self.age = age
            self.redshift = redshift
            self.sfh = sfh

        def set_parameters(self, **kwargs):
            self.params = kwargs

        def wl(self, obs: bool = True):
            assert obs is True
            return np.geomspace(1000.0, 1.0e7, 48)

        def get_SED(self):
            w_um = self.wl(obs=True) / 1.0e4
            return 0.05 * (w_um / 1.0) ** 0.7

    class _FakeCSM:
        def __init__(self, name: str = "Planck18"):
            calls["csm"] += 1
            self.name = name

        def DL(self, z: float) -> float:
            return 15500.0 * (z / 2.0)

    class _FakeSFH:
        def __init__(self, model: str = "insitu"):
            calls["sfh"] += 1
            self.model = model
            self.params = {
                "psi_max": 100.0,
                "psi_norm": 1.0 if model == "delayedexp" else 100.0,
                "tau_star": 1.0e8 if model == "delayedexp" else 3.0e8,
            }

        def set_parameters(self, **kwargs):
            self.params.update(kwargs)
            calls["sfh_params"].append(dict(kwargs))

        def __call__(self, age_yr: float) -> float:
            amp_key = "psi_max" if self.model == "insitu" else "psi_norm"
            amp = float(self.params[amp_key])
            tau = max(float(self.params["tau_star"]), 1.0)
            return amp * max(0.05, float(np.exp(-age_yr / tau)))

    galaxy_mod.GXY = _FakeGXY
    cosmo_mod.CSM = _FakeCSM
    sfh_mod.SFH = _FakeSFH
    galapy_pkg.Galaxy = galaxy_mod
    galapy_pkg.Cosmology = cosmo_mod
    galapy_pkg.StarFormationHistory = sfh_mod

    monkeypatch.setitem(sys.modules, "galapy", galapy_pkg)
    monkeypatch.setitem(sys.modules, "galapy.Galaxy", galaxy_mod)
    monkeypatch.setitem(sys.modules, "galapy.Cosmology", cosmo_mod)
    monkeypatch.setitem(sys.modules, "galapy.StarFormationHistory", sfh_mod)
    return calls


def _install_stub_jax_base(monkeypatch):
    jax_mod = types.ModuleType("jax")
    jax_mod.__version__ = "0.4.35-stub"
    jax_mod.config = types.SimpleNamespace(update=lambda _k, _v: None)
    jax_mod.device_get = lambda x: np.asarray(x)
    jax_mod.jit = lambda fn: fn

    def _jacfwd(fn, argnums=(0, 1)):
        def _wrapped(a, b):
            eps = 1.0e-4
            f0 = np.asarray(fn(a, b), dtype=float)
            da = (np.asarray(fn(a + eps, b), dtype=float) - f0) / eps
            db = (np.asarray(fn(a, b + eps), dtype=float) - f0) / eps
            return da, db

        return _wrapped

    jax_mod.jacfwd = _jacfwd

    jnp_mod = types.ModuleType("jax.numpy")
    jnp_mod.asarray = np.asarray
    jnp_mod.zeros = np.zeros
    jnp_mod.linspace = np.linspace
    jnp_mod.stack = np.stack
    jnp_mod.log = np.log
    jnp_mod.maximum = np.maximum
    jax_mod.numpy = jnp_mod

    monkeypatch.setitem(sys.modules, "jax", jax_mod)
    monkeypatch.setitem(sys.modules, "jax.numpy", jnp_mod)
    return jax_mod, jnp_mod


def _install_stub_galax(monkeypatch):
    _install_stub_jax_base(monkeypatch)
    galax_pkg = types.ModuleType("galax")
    galax_pkg.__version__ = "0.1.0-stub"
    gp_mod = types.ModuleType("galax.potential")
    gc_mod = types.ModuleType("galax.coordinates")
    gd_mod = types.ModuleType("galax.dynamics")
    unxt_mod = types.ModuleType("unxt")
    eqx_mod = types.ModuleType("equinox")
    xmm_mod = types.ModuleType("xmmutablemap")
    calls = {"orbits": 0, "potentials": [], "compat_composite": 0}

    class _Quantity:
        def __init__(self, value, unit: str = ""):
            self.value = np.asarray(value, dtype=float)
            self.unit = unit

        def ustrip(self, _unit: str):
            return self.value

    unxt_mod.Quantity = _Quantity
    unxt_mod.ustrip = lambda _unit, q: np.asarray(getattr(q, "value", q), dtype=float)
    eqx_mod.field = (
        lambda *, static=False, default_factory=None: (
            dataclasses.field(default_factory=default_factory) if default_factory is not None else dataclasses.field()
        )
    )
    xmm_mod.ImmutableMap = dict

    class _Pot:
        def __init__(self, kind: str, **kwargs):
            self.kind = kind
            self.kwargs = kwargs
            self.units = "galactic"
            self.constants = {}
            calls["potentials"].append(kind)

        def potential(self, q, _t):
            arr = np.asarray(q.value, dtype=float)
            r = np.linalg.norm(arr, axis=-1) if arr.ndim >= 2 else np.linalg.norm(arr)
            return _Quantity(-4.3e4 / np.maximum(r, 0.5), "km2 / s2")

        def acceleration(self, q, _t):
            arr = np.asarray(q.value, dtype=float)
            r = np.maximum(arr[:, 0], 0.5) if arr.ndim == 2 else np.maximum(arr[0], 0.5)
            acc = np.zeros_like(arr, dtype=float)
            if arr.ndim == 2:
                acc[:, 0] = -(220.0 ** 2) / r
            else:
                acc[0] = -(220.0 ** 2) / r
            return _Quantity(acc, "km2 / (s2 * kpc)")

        def density(self, q, _t):
            arr = np.asarray(q.value, dtype=float)
            r = np.linalg.norm(arr, axis=-1)
            return _Quantity(1.0e7 / np.maximum(r, 0.5) ** 2, "Msun / kpc3")

    class _AbstractComposite(_Pot):
        def __init_subclass__(cls, **kwargs):
            super().__init_subclass__(**kwargs)
            dataclasses.dataclass(cls)

        def __post_init__(self):
            calls["compat_composite"] += 1
            self.kind = "composite"
            self.kwargs = self._data
            calls["potentials"].append("composite")

    def _composite_typeerror(**_comps):
        raise TypeError("object.__init__() takes exactly one argument (the instance to initialize)")

    gp_mod.HernquistPotential = lambda **kw: _Pot("hernquist", **kw)
    gp_mod.MiyamotoNagaiPotential = lambda **kw: _Pot("miyamoto_nagai", **kw)
    gp_mod.NFWPotential = lambda **kw: _Pot("nfw", **kw)
    gp_mod.CompositePotential = _composite_typeerror
    gp_mod.AbstractCompositePotential = _AbstractComposite
    gp_mod.default_constants = {}

    class _Coord:
        def __init__(self, q, p, t=None):
            self.q = q
            self.p = p
            self.t = t

    gc_mod.PhaseSpaceCoordinate = _Coord

    def _eval_orbit(_pot, w0, ts):
        calls["orbits"] += 1
        t_arr = np.asarray(ts.value, dtype=float)
        q0 = np.asarray(w0.q.value, dtype=float)
        p0 = np.asarray(w0.p.value, dtype=float)
        ang = 2.5 * t_arr
        r0 = max(float(np.linalg.norm(q0[:2])), 2.0)
        x = q0[0] * np.cos(ang) - q0[1] * np.sin(ang)
        y = q0[0] * np.sin(ang) + q0[1] * np.cos(ang)
        z = q0[2] * np.cos(3.5 * t_arr)
        vx = p0[0] * np.cos(ang)
        vy = p0[1] * np.cos(ang) + 0.1 * r0 * np.sin(ang)
        vz = p0[2] * np.cos(3.5 * t_arr)
        q_out = _Quantity(np.stack([x, y, z], axis=-1), "kpc")
        q_out.x = _Quantity(x, "kpc")
        q_out.y = _Quantity(y, "kpc")
        q_out.z = _Quantity(z, "kpc")
        p_out = _Quantity(np.stack([vx, vy, vz], axis=-1), "km/s")
        p_out.x = _Quantity(vx, "km/s")
        p_out.y = _Quantity(vy, "km/s")
        p_out.z = _Quantity(vz, "km/s")
        return types.SimpleNamespace(q=q_out, p=p_out)

    gd_mod.evaluate_orbit = _eval_orbit
    galax_pkg.potential = gp_mod
    galax_pkg.coordinates = gc_mod
    galax_pkg.dynamics = gd_mod

    monkeypatch.setitem(sys.modules, "galax", galax_pkg)
    monkeypatch.setitem(sys.modules, "galax.potential", gp_mod)
    monkeypatch.setitem(sys.modules, "galax.coordinates", gc_mod)
    monkeypatch.setitem(sys.modules, "galax.dynamics", gd_mod)
    monkeypatch.setitem(sys.modules, "unxt", unxt_mod)
    monkeypatch.setitem(sys.modules, "equinox", eqx_mod)
    monkeypatch.setitem(sys.modules, "xmmutablemap", xmm_mod)
    return calls


def _install_stub_halox(monkeypatch):
    _install_stub_jax_base(monkeypatch)
    jc_mod = types.ModuleType("jax_cosmo")
    jc_mod.Cosmology = lambda **kw: types.SimpleNamespace(**kw)
    jc_mod.background = types.SimpleNamespace(Omega_m_a=lambda cosmo, a: cosmo.Omega_c + cosmo.Omega_b)

    hx_pkg = types.ModuleType("halox")
    hx_pkg.__version__ = "2.1.1-stub"
    hmf_mod = types.ModuleType("halox.hmf")
    lss_mod = types.ModuleType("halox.lss")
    bias_mod = types.ModuleType("halox.bias")
    cm_mod = types.ModuleType("halox.cm")
    calls = {"hmf": 0, "sigma": 0, "bias": 0, "cm": 0}

    def _tinker08(m_arr, z, cosmo, delta_c=200.0, n_k_int=256):
        calls["hmf"] += 1
        m = np.asarray(m_arr, dtype=float)
        s8 = getattr(cosmo, "sigma8", 0.81)
        return (1.0e-3 * (m / 1.0e12) ** -1.9) * (s8 / 0.81) ** 2 / (1.0 + 0.1 * z)

    def _sigma_m(m_arr, z, cosmo, n_k_int=256):
        calls["sigma"] += 1
        m = np.asarray(m_arr, dtype=float)
        return 1.8 * (m / 1.0e12) ** -0.25 / (1.0 + 0.3 * z)

    def _tinker10(m_arr, z, cosmo, delta_c=200.0, n_k_int=256):
        calls["bias"] += 1
        m = np.asarray(m_arr, dtype=float)
        return 0.9 + 0.5 * (m / 1.0e12) ** 0.35

    def _duffy08():
        def _eval(m_arr, z):
            calls["cm"] += 1
            m = np.asarray(m_arr, dtype=float)
            return 6.5 * (m / 1.0e12) ** -0.084 / (1.0 + z) ** 0.47

        return _eval

    hmf_mod.tinker08_mass_function = _tinker08
    lss_mod.sigma_M = _sigma_m
    lss_mod.overdensity_m_to_c = lambda delta_m, z, cosmo: delta_m * (cosmo.Omega_c + cosmo.Omega_b)
    bias_mod.tinker10_bias = _tinker10
    cm_mod.duffy08 = _duffy08

    hx_pkg.hmf = hmf_mod
    hx_pkg.lss = lss_mod
    hx_pkg.bias = bias_mod
    hx_pkg.cm = cm_mod

    monkeypatch.setitem(sys.modules, "jax_cosmo", jc_mod)
    monkeypatch.setitem(sys.modules, "halox", hx_pkg)
    monkeypatch.setitem(sys.modules, "halox.hmf", hmf_mod)
    monkeypatch.setitem(sys.modules, "halox.lss", lss_mod)
    monkeypatch.setitem(sys.modules, "halox.bias", bias_mod)
    monkeypatch.setitem(sys.modules, "halox.cm", cm_mod)
    return calls


def _install_stub_pianistpy(monkeypatch):
    _install_stub_jax_base(monkeypatch)
    pp_mod = types.ModuleType("pianistpy")
    pp_mod.__version__ = "0.9.0-stub"
    calls = {"solve": 0, "sample": 0}

    class _Profile:
        def __init__(self, kind: str, gamma: float = 1.0):
            self.kind = kind
            self.gamma = gamma
            self.mass_total = 1.0

        def mass(self, r: float) -> float:
            return float(np.log(1.0 + r) - r / (1.0 + r))

    class _DoublePowerLaw:
        def __init__(self, rho_alpha: float = 1.0, rho_beta: float = 4.0, rho_gamma: float = 1.0):
            self.kind = "dehnen"
            self.gamma = rho_gamma
            self.mass_total = 1.0

        @staticmethod
        def nfw():
            return _Profile("nfw")

        @staticmethod
        def hernquist():
            return _Profile("hernquist")

        @staticmethod
        def plummer():
            return _Profile("plummer")

    class _Anisotropy:
        def __init__(self, beta_c: float = 0.0, r_a: float | None = None, kind: str = "I"):
            self.beta_c = beta_c
            self.r_a = r_a
            self.kind = kind

    class _Component:
        def __init__(self, profile, anisotropy):
            self.profile = profile
            self.anisotropy = anisotropy

    class _Truncation:
        def __init__(self, r_t: float):
            self.r_t = r_t

    class _Sampler:
        def __init__(self, model):
            self.model = model

        def sample(self, n: int, seed: int = 42):
            calls["sample"] += 1
            rng = np.random.default_rng(seed)
            return types.SimpleNamespace(
                position=rng.normal(0.0, 1.5, size=(n, 3)),
                velocity=rng.normal(0.0, 0.55, size=(n, 3)),
                mass=np.full(n, 1.0 / n, dtype=float),
            )

    def _solve(comp, trunc):
        calls["solve"] += 1
        return types.SimpleNamespace(component=comp, truncation=trunc, validation=types.SimpleNamespace(tier="A"))

    pp_mod.DoublePowerLaw = _DoublePowerLaw
    pp_mod.Anisotropy = _Anisotropy
    pp_mod.Component = _Component
    pp_mod.Truncation = _Truncation
    pp_mod.solve = _solve
    pp_mod.Sampler = _Sampler

    monkeypatch.setitem(sys.modules, "pianistpy", pp_mod)
    return calls


def _install_stub_pyigm(monkeypatch):
    pyigm_mod = types.ModuleType("pyigm")
    pyigm_mod.__version__ = "0.1.dev0"
    fn_pkg = types.ModuleType("pyigm.fN")
    fnmodel_mod = types.ModuleType("pyigm.fN.fnmodel")
    calls = {"eval": 0, "lox": 0}

    class _FakeFNModel:
        def __init__(self, model_type: str = "Hspline", cosmo=None):
            if model_type not in ("Hspline", "Gamma", "PowerLaw"):
                raise OSError("Invalid mtype")
            self.mtype = model_type
            self.model_type = model_type
            self.cosmo = cosmo
            self.zmnx = (0.0, 10.0) if model_type == "Gamma" else (0.5, 3.0)

        @classmethod
        def default_model(cls, use_mcmc: bool = False):
            return cls("Hspline")

        def evaluate(self, logN, z: float):
            calls["eval"] += 1
            if self.mtype == "Gamma" and float(z) <= 0.0:
                raise ValueError(f"z={z} must be > 0 for Gamma")
            if not self.zmnx[0] <= z <= self.zmnx[1]:
                raise ValueError(f"z={z} outside zmnx (would trigger pdb.set_trace)")
            arr = np.asarray(logN, dtype=float)
            slope = -1.65 if self.mtype == "Gamma" else -1.50
            vals = -18.30 + slope * (arr - 17.2) + 0.5 * np.log10((1.0 + z) / 3.4)
            return vals.reshape(-1, 1)

        def calculate_lox(
            self, z: float, logNmin: float, NHI_max: float | None = None, neval: int = 10000
        ) -> float:
            calls["lox"] += 1
            hi = 23.0 if NHI_max is None else float(NHI_max)
            if self.mtype == "Gamma" and float(z) <= 0.0:
                raise ValueError(f"z={z} must be > 0 for Gamma")
            if not self.zmnx[0] <= z <= self.zmnx[1]:
                raise ValueError(f"z={z} outside zmnx")
            g = np.linspace(logNmin, hi, 41)
            lf = self.evaluate(g, z).ravel()
            trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
            return float(trapz(np.log(10.0) * (10.0 ** (lf + g)), g))

    fnmodel_mod.FNModel = _FakeFNModel
    pyigm_mod.fN = fn_pkg
    fn_pkg.fnmodel = fnmodel_mod

    monkeypatch.setitem(sys.modules, "pyigm", pyigm_mod)
    monkeypatch.setitem(sys.modules, "pyigm.fN", fn_pkg)
    monkeypatch.setitem(sys.modules, "pyigm.fN.fnmodel", fnmodel_mod)
    return calls


# ---------------------------------------------------------------------------
# 3. Validation, confinement, explicit DB note, and offline job runs
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("lab_id", sorted(LAB_SPECS))
def test_path_confinement_rejects_traversal_symlink_and_bad_ext(
    lab_id: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    if lab_id == "galapy":
        _install_stub_galapy(monkeypatch)
    elif lab_id == "galax":
        _install_stub_galax(monkeypatch)
    elif lab_id == "halox":
        _install_stub_halox(monkeypatch)
    elif lab_id == "pianistpy":
        _install_stub_pianistpy(monkeypatch)
    else:
        _install_stub_pyigm(monkeypatch)

    mod = _load_adapter(lab_id)
    slot = LAB_SPECS[lab_id]["input_slot"]
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside = tmp_path / "secret.csv"
    outside.write_text("x,y\n1,2\n", encoding="utf-8")

    # Traversal outside allowed_roots
    with pytest.raises(ValueError, match="outside allowed"):
        mod.compute({slot: str(outside)}, _defaults(lab_id, allowed_roots=[str(allowed_dir)], figure=False))

    # Leaf symlink rejected by O_NOFOLLOW
    link = allowed_dir / "escape.csv"
    link.symlink_to(outside)
    with pytest.raises(ValueError, match="could not be opened"):
        mod.compute({slot: str(link)}, _defaults(lab_id, allowed_roots=[str(allowed_dir)], figure=False))

    # Parent directory symlink escaping allowed root
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    (outside_dir / "secret2.csv").write_text("x,y\n1,2\n", encoding="utf-8")
    link_dir = allowed_dir / "escape_dir"
    link_dir.symlink_to(outside_dir)
    with pytest.raises(ValueError, match="outside allowed"):
        mod.compute({slot: str(link_dir / "secret2.csv")}, _defaults(lab_id, allowed_roots=[str(allowed_dir)], figure=False))

    # Wrong file extension
    bad_ext = allowed_dir / "bad.fits"
    bad_ext.write_text("x,y\n1,2\n", encoding="utf-8")
    with pytest.raises(ValueError, match="extension"):
        mod.compute({slot: str(bad_ext)}, _defaults(lab_id, allowed_roots=[str(allowed_dir)], figure=False))

    # Empty file
    empty_file = allowed_dir / "empty.csv"
    empty_file.write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="empty"):
        mod.compute({slot: str(empty_file)}, _defaults(lab_id, allowed_roots=[str(allowed_dir)], figure=False))


def _assert_run_py_offline_parity(
    lab_id: str,
    mod,
    job: Path,
    slot: str,
    demo_path: Path,
    opts: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rel_in = f"inputs/{slot}__{demo_path.name}"
    in_file = job / rel_in
    in_file.parent.mkdir(parents=True, exist_ok=True)
    in_file.write_bytes(demo_path.read_bytes())
    script = mod.run_script(LAB_SPECS[lab_id]["action"], {slot: rel_in}, opts)
    run_py = job / "run.py"
    run_py.write_text(script, encoding="utf-8")
    monkeypatch.chdir(job)
    spec = importlib.util.spec_from_file_location(f"{lab_id}_run_py_offline", run_py)
    assert spec is not None and spec.loader is not None
    run_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(run_mod)
    run_res = json.loads(json.dumps(run_mod.compute(run_mod.INPUTS, run_mod.OPTIONS), allow_nan=False))
    art_res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert run_res == art_res


def test_galapy_database_preflight_and_offline(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    mod = _load_adapter("galapy")
    rt = _load_runtime()

    # 1. Missing or wrong-extension GALAPY_DB directory fails explicitly mentioning galapy-download-database
    _install_stub_galapy(monkeypatch, gxy_missing_db=False, rc_datapaths=[])
    monkeypatch.setenv("GALAPY_DB", str(tmp_path / "missing_galapy_db"))
    with pytest.raises(FileNotFoundError, match="galapy-download-database"):
        mod.compute({}, _defaults("galapy", mode="sed", figure=False))

    bad_ext_db = tmp_path / "hdf5_only_db"
    bad_ext_db.mkdir()
    (bad_ext_db / "dummy.hdf5").write_bytes(b"h5")
    monkeypatch.setenv("GALAPY_DB", str(bad_ext_db))
    with pytest.raises(FileNotFoundError, match="galapy-download-database"):
        mod.compute({}, _defaults("galapy", mode="sed", figure=False))

    # Real galapy_database/SSP/*.dat layout passes preflight and wires galapy.rcParams["datapath"]
    valid_root = tmp_path / "galapy_home"
    ssp_file = valid_root / "galapy_database" / "SSP" / "parsec22" / "NT.dat"
    ssp_file.parent.mkdir(parents=True)
    ssp_file.write_text("# dat\n", encoding="utf-8")
    monkeypatch.setenv("GALAPY_DB", str(valid_root / "galapy_database"))
    pre_ok = mod.preflight_galapy(require_db=True)
    assert pre_ok["env_has_files"] is True
    assert str(valid_root) in sys.modules["galapy"].rcParams["datapath"]
    monkeypatch.delenv("GALAPY_DB", raising=False)

    # 2. Missing rcParams SSP tables in mode='sed' raises FileNotFoundError; mode='auto' falls back cleanly
    _install_stub_galapy(monkeypatch, gxy_missing_db=False, rc_datapaths=[str(tmp_path / "empty_rc_dir")])
    with pytest.raises(FileNotFoundError, match="galapy-download-database"):
        mod.compute({}, _defaults("galapy", mode="sed", figure=False))
    res_rc_auto = mod.compute({}, _defaults("galapy", mode="auto", figure=False))
    assert res_rc_auto["upstream_scope"] == "cosmology_sfh"
    assert res_rc_auto["database_available"] is False
    assert "galapy-download-database" in res_rc_auto["database_note"]

    # 2b. Missing GXY database in mode='sed' raises FileNotFoundError mentioning galapy-download-database
    _install_stub_galapy(monkeypatch, gxy_missing_db=True)
    with pytest.raises(FileNotFoundError, match="galapy-download-database"):
        mod.compute({}, _defaults("galapy", mode="sed", figure=False))

    # 3. Missing GXY database in mode='auto' falls back to CSM + SFH and surfaces galapy-download-database note
    res_auto = mod.compute({}, _defaults("galapy", mode="auto", figure=False))
    assert res_auto["upstream_scope"] == "cosmology_sfh"
    assert res_auto["database_available"] is False
    assert "galapy-download-database" in res_auto["database_note"]
    assert res_auto["luminosity_distance_mpc"] > 0.0
    assert res_auto["sfr_msun_yr"] > 0.0

    # 3b. Diagnostic SFH respects both psi_max_msun_yr and tau_star_gyr
    res_sfh_a = mod.compute(
        {},
        _defaults("galapy", mode="cosmology_sfh", sfh_kind="delayed_exponential", psi_max_msun_yr=50.0, tau_star_gyr=0.3, figure=False),
    )
    res_sfh_b = mod.compute(
        {},
        _defaults("galapy", mode="cosmology_sfh", sfh_kind="delayed_exponential", psi_max_msun_yr=500.0, tau_star_gyr=0.3, figure=False),
    )
    res_sfh_c = mod.compute(
        {},
        _defaults("galapy", mode="cosmology_sfh", sfh_kind="delayed_exponential", psi_max_msun_yr=50.0, tau_star_gyr=1.5, figure=False),
    )
    assert res_sfh_b["sfr_msun_yr"] > res_sfh_a["sfr_msun_yr"] * 5.0
    assert res_sfh_c["sfr_msun_yr"] > res_sfh_a["sfr_msun_yr"]
    assert res_sfh_b["sfh_curve"] != res_sfh_a["sfh_curve"]
    assert res_sfh_c["sfh_curve"] != res_sfh_a["sfh_curve"]

    # 4. Full GXY panchromatic SED + uploaded photometry + artifacts
    calls = _install_stub_galapy(monkeypatch, gxy_missing_db=False)
    job = tmp_path / "galapy_job"
    job.mkdir()
    monkeypatch.chdir(job)
    in_gp = job / "inputs" / f"observations__{LAB_SPECS['galapy']['demo'].name}"
    in_gp.parent.mkdir(parents=True, exist_ok=True)
    in_gp.write_bytes(LAB_SPECS["galapy"]["demo"].read_bytes())
    ctx = rt.LabContext(job)
    try:
        summary = mod.synthesize(
            ctx,
            {"observations": str(in_gp)},
            _defaults("galapy", mode="sed", figure=True),
        )
    finally:
        ctx.close()
    assert calls["gxy"] == 1 and calls["csm"] == 1 and calls["sfh"] == 1
    assert summary["upstream_scope"] == "gxy_sed"
    assert summary["database_available"] is True
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "sed.json").is_file()
    assert (job / "artifacts" / "photometry.json").is_file()
    assert (job / "artifacts" / "galapy.png").is_file()
    _assert_run_py_offline_parity(
        "galapy",
        mod,
        job,
        "observations",
        LAB_SPECS["galapy"]["demo"],
        _defaults("galapy", mode="sed", figure=True),
        monkeypatch,
    )


def test_galax_validation_and_offline(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = _install_stub_galax(monkeypatch)
    mod = _load_adapter("galax")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="workflow"):
        mod.compute({}, _defaults("galax", workflow="stream", figure=False))
    with pytest.raises(ValueError, match="At least one potential component"):
        mod.compute(
            {},
            _defaults("galax", bulge_mass_1e10=0.0, disk_mass_1e10=0.0, halo_mvir_1e12=0.0, figure=False),
        )

    job = tmp_path / "galax_job"
    job.mkdir()
    monkeypatch.chdir(job)
    in_gx = job / "inputs" / f"initial_conditions__{LAB_SPECS['galax']['demo'].name}"
    in_gx.parent.mkdir(parents=True, exist_ok=True)
    in_gx.write_bytes(LAB_SPECS["galax"]["demo"].read_bytes())
    ctx = rt.LabContext(job)
    try:
        summary = mod.integrate(
            ctx,
            {"initial_conditions": str(in_gx)},
            _defaults("galax", figure=True),
        )
    finally:
        ctx.close()
    assert calls["orbits"] == 3
    assert calls["compat_composite"] == 1
    assert summary["n_orbits"] == 3
    assert (job / "artifacts" / "orbits.json").is_file()
    assert (job / "artifacts" / "rotation_curve.json").is_file()
    assert (job / "artifacts" / "galax.png").is_file()
    _assert_run_py_offline_parity(
        "galax",
        mod,
        job,
        "initial_conditions",
        LAB_SPECS["galax"]["demo"],
        _defaults("galax", figure=True),
        monkeypatch,
    )


def test_halox_validation_and_offline(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = _install_stub_halox(monkeypatch)
    mod = _load_adapter("halox")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="omega_b"):
        mod.compute({}, _defaults("halox", omega_m=0.10, omega_b=0.12, figure=False))
    with pytest.raises(ValueError, match="log10_m_max"):
        mod.compute({}, _defaults("halox", log10_m_min=13.0, log10_m_max=13.1, figure=False))

    job = tmp_path / "halox_job"
    job.mkdir()
    monkeypatch.chdir(job)
    in_hx = job / "inputs" / f"halo_catalog__{LAB_SPECS['halox']['demo'].name}"
    in_hx.parent.mkdir(parents=True, exist_ok=True)
    in_hx.write_bytes(LAB_SPECS["halox"]["demo"].read_bytes())
    ctx = rt.LabContext(job)
    try:
        summary = mod.analyze(
            ctx,
            {"halo_catalog": str(in_hx)},
            _defaults("halox", mdef="vir", figure=True),
        )
    finally:
        ctx.close()
    assert calls["hmf"] >= 1 and calls["bias"] >= 1 and calls["cm"] >= 1
    assert summary["autodiff_computed"] is True
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "hmf.json").is_file()
    assert (job / "artifacts" / "catalog.json").is_file()
    assert (job / "artifacts" / "halox.png").is_file()
    _assert_run_py_offline_parity(
        "halox",
        mod,
        job,
        "halo_catalog",
        LAB_SPECS["halox"]["demo"],
        _defaults("halox", mdef="vir", figure=True),
        monkeypatch,
    )


def test_pianistpy_validation_and_offline(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = _install_stub_pianistpy(monkeypatch)
    mod = _load_adapter("pianistpy")
    rt = _load_runtime()

    with pytest.raises(ValueError, match="r_t_kpc"):
        mod.compute({}, _defaults("pianistpy", r_s_kpc=30.0, r_t_kpc=20.0, figure=False))
    with pytest.raises(ValueError, match="Cuddeford"):
        mod.compute({}, _defaults("pianistpy", profile="plummer", anisotropy="cuddeford", beta_0=0.4, figure=False))

    job = tmp_path / "pianistpy_job"
    job.mkdir()
    monkeypatch.chdir(job)
    in_pp = job / "inputs" / f"kinematics_table__{LAB_SPECS['pianistpy']['demo'].name}"
    in_pp.parent.mkdir(parents=True, exist_ok=True)
    in_pp.write_bytes(LAB_SPECS["pianistpy"]["demo"].read_bytes())
    ctx = rt.LabContext(job)
    try:
        summary = mod.sample(
            ctx,
            {"kinematics_table": str(in_pp)},
            _defaults("pianistpy", n_particles=128, figure=True),
        )
    finally:
        ctx.close()
    assert calls["solve"] == 1 and calls["sample"] == 1
    assert summary["n_particles"] == 128
    assert summary["virial_ratio_2t_over_w"] > 0.0
    # Isotropic Gaussian velocity samples must yield beta near 0 (not ~0.785 from std(v_t))
    res_iso = mod.compute({}, _defaults("pianistpy", anisotropy="isotropic", n_particles=2000, figure=False))
    mean_beta = float(np.mean([s["beta_anisotropy"] for s in res_iso["shells"]]))
    assert abs(mean_beta) < 0.15, f"expected isotropic beta ~ 0, got {mean_beta}"
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "shells.json").is_file()
    assert (job / "artifacts" / "particles.json").is_file()
    assert (job / "artifacts" / "pianistpy.png").is_file()
    _assert_run_py_offline_parity(
        "pianistpy",
        mod,
        job,
        "kinematics_table",
        LAB_SPECS["pianistpy"]["demo"],
        _defaults("pianistpy", n_particles=128, figure=True),
        monkeypatch,
    )


def test_pyigm_imp_shim_z_clamp_and_offline(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    mod = _load_adapter("pyigm")
    rt = _load_runtime()

    # Python 3.12 imp shim test
    monkeypatch.delitem(sys.modules, "imp", raising=False)
    try:
        mod._install_imp_shim()
        imp_mod = importlib.import_module("imp")

        path = imp_mod.find_module("numpy")[1]
        assert Path(path).is_dir() and (Path(path) / "__init__.py").is_file()
        with pytest.raises(ImportError):
            imp_mod.find_module("definitely_nonexistent_mod_xyz")
    finally:
        if getattr(sys.modules.get("imp"), "__file__", None) is None:
            sys.modules.pop("imp", None)

    calls = _install_stub_pyigm(monkeypatch)
    with pytest.raises(ValueError, match="dpl_beta_2"):
        mod.compute({}, _defaults("pyigm", dpl_beta_1=2.5, dpl_beta_2=2.0, figure=False))

    job = tmp_path / "pyigm_job"
    job.mkdir()
    monkeypatch.chdir(job)
    in_ig = job / "inputs" / f"absorber_catalog__{LAB_SPECS['pyigm']['demo'].name}"
    in_ig.parent.mkdir(parents=True, exist_ok=True)
    in_ig.write_bytes(LAB_SPECS["pyigm"]["demo"].read_bytes())
    ctx = rt.LabContext(job)
    try:
        summary = mod.analyze(
            ctx,
            {"absorber_catalog": str(in_ig)},
            _defaults("pyigm", z_min=0.0, z_max=5.5, n_z_bins=12, figure=True),
        )
    finally:
        ctx.close()
    assert calls["eval"] >= 1
    assert calls["lox"] >= 1
    assert summary["l_z_lls"] > 0.0
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["cddf_provenance"] == "upstream_pyigm"
    assert res["fn_valid_z_range"] == [0.5, 3.0]
    assert res["z_clamped_to_fn_range"] is True
    assert res["catalog_evaluated"] == 4
    sum_table = json.loads((job / "artifacts" / "summary.json").read_text(encoding="utf-8"))
    sum_metrics = {row[0]: row[1] for row in sum_table["rows"]}
    assert sum_metrics["z clamped to FNModel range"] == "true"
    assert sum_metrics["FNModel valid z range"] == "[0.5, 3.0]"
    assert sum_metrics["CDDF provenance"] == "upstream_pyigm"

    res_i14 = mod.compute({}, _defaults("pyigm", cddf_model="inoue2014", z_min=0.0, z_max=5.5, n_z_bins=8, figure=False))
    assert res_i14["upstream_model"] == "FNModel('Gamma')"
    assert res_i14["cddf_provenance"] == "upstream_pyigm"
    assert res_i14["z_clamped_to_fn_range"] is True

    res_dpl = mod.compute({}, _defaults("pyigm", cddf_model="double_power_law", n_z_bins=8, figure=False))
    assert res_dpl["cddf_provenance"] == "analytic_approximation"
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "cddf.json").is_file()
    assert (job / "artifacts" / "incidence.json").is_file()
    assert (job / "artifacts" / "catalog.json").is_file()
    assert (job / "artifacts" / "pyigm.png").is_file()
    _assert_run_py_offline_parity(
        "pyigm",
        mod,
        job,
        "absorber_catalog",
        LAB_SPECS["pyigm"]["demo"],
        _defaults("pyigm", z_min=0.0, z_max=5.5, n_z_bins=12, figure=True),
        monkeypatch,
    )


# ---------------------------------------------------------------------------
# 4. Real managed uv env tests (runs wherever managed envs or packages exist)
# ---------------------------------------------------------------------------


def test_real_upstream_galapy_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("sed", "galapy")
    if py is None:
        pytest.skip("galapy not installed and managed sed env unavailable")

    opts = _defaults("galapy", mode="auto", figure=True)
    proc, job, ev = _run_job("galapy", py, tmp_path / "gp1", {}, opts)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert any(e["t"] == "engine" and e["package"] == "galapy-fit" for e in ev)
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["galapy_version"].startswith("0.6.")
    assert res["luminosity_distance_mpc"] > 0.0
    assert (job / "artifacts" / "galapy.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_galax_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("jax", "galax")
    if py is None:
        pytest.skip("galax not installed and managed jax env unavailable")

    opts = _defaults("galax", n_steps=64, figure=True)
    proc, job, ev = _run_job(
        "galax", py, tmp_path / "gx1", {"initial_conditions": str(LAB_SPECS["galax"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert any(e["t"] == "engine" and e["package"] == "galax" for e in ev)
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["galax_version"].startswith("0.1.")
    assert res["n_orbits"] == 3
    assert (job / "artifacts" / "galax.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_halox_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("jax", "halox")
    if py is None:
        pytest.skip("halox not installed and managed jax env unavailable")

    opts = _defaults("halox", n_mass_bins=16, figure=True)
    proc, job, ev = _run_job(
        "halox", py, tmp_path / "hx1", {"halo_catalog": str(LAB_SPECS["halox"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert any(e["t"] == "engine" and e["package"] == "halox" for e in ev)
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["halox_version"].startswith(("2.1.", "1.2."))
    assert res["catalog_evaluated"] == 4
    assert (job / "artifacts" / "halox.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_pianistpy_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("jax", "pianistpy")
    if py is None:
        pytest.skip("pianistpy not installed and managed jax env unavailable")

    opts = _defaults("pianistpy", n_particles=128, figure=True)
    proc, job, ev = _run_job(
        "pianistpy", py, tmp_path / "pp1", {"kinematics_table": str(LAB_SPECS["pianistpy"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert any(e["t"] == "engine" and e["package"] == "pianistpy" for e in ev)
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["pianistpy_version"].startswith(("0.9.", "1."))
    assert res["n_particles"] == 128
    assert (job / "artifacts" / "pianistpy.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=360)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_pyigm_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("cgm", "pyigm")
    if py is None:
        pytest.skip("pyigm not installed and managed cgm env unavailable")

    opts = _defaults("pyigm", n_z_bins=12, figure=True)
    proc, job, ev = _run_job(
        "pyigm", py, tmp_path / "ig1", {"absorber_catalog": str(LAB_SPECS["pyigm"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert any(e["t"] == "engine" and e["package"] == "pyigm" for e in ev)
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["pyigm_version"].startswith("0.1")
    assert res["catalog_evaluated"] == 4
    assert (job / "artifacts" / "pyigm.png").is_file()

    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
