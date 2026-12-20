"""Lab contract, offline validation, and real-upstream tests for toolkits/galpy-gala/."""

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
LAB_DIR = ROOT / "toolkits" / "galpy-gala"
DEMO = LAB_DIR / "examples" / "demo_orbits_ic.csv"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("galpy_gala_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import galpy, gala"],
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
        cur = base / "envs" / "dyn" / "current"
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


def _install_stub_galpy(monkeypatch):
    """Install minimal offline astropy + galpy stubs in sys.modules for unit tests."""

    class _FakeQuantity:
        __array_ufunc__ = None

        def __init__(self, value):
            self.value = value

        def to_value(self, _unit):
            return self.value

        def __rmul__(self, other):
            return _FakeQuantity(other)

        def __mul__(self, other):
            return _FakeQuantity(self.value)

        def __truediv__(self, _other):
            return self

    class _FakeUnit:
        __array_ufunc__ = None

        def __rmul__(self, other):
            return _FakeQuantity(other)

        def __mul__(self, other):
            return self

        def __truediv__(self, _other):
            return self

        def __pow__(self, _p):
            return self

    astropy_mod = types.ModuleType("astropy")
    units_mod = types.ModuleType("astropy.units")
    units_mod.kpc = _FakeUnit()
    units_mod.km = _FakeUnit()
    units_mod.s = _FakeUnit()
    units_mod.Msun = _FakeUnit()
    units_mod.Gyr = _FakeUnit()
    units_mod.rad = _FakeUnit()
    units_mod.deg = _FakeUnit()
    units_mod.mas = _FakeUnit()
    units_mod.yr = _FakeUnit()
    astropy_mod.units = units_mod

    galpy_mod = types.ModuleType("galpy")
    galpy_mod.__version__ = "1.12.2-stub"
    pot_mod = types.ModuleType("galpy.potential")
    orb_mod = types.ModuleType("galpy.orbit")
    aa_mod = types.ModuleType("galpy.actionAngle")
    df_mod = types.ModuleType("galpy.df")
    util_mod = types.ModuleType("galpy.util")
    conv_mod = types.ModuleType("galpy.util.conversion")

    class _FakePot:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

    pot_mod.HernquistPotential = _FakePot
    pot_mod.MiyamotoNagaiPotential = _FakePot
    pot_mod.NFWPotential = _FakePot
    pot_mod.vcirc = lambda pot, r, quantity=True, **kw: _FakeQuantity(220.0)
    pot_mod.evaluatePotentials = lambda pot, r, z, quantity=True, **kw: _FakeQuantity(
        np.full_like(np.asarray(r.value, dtype=float), -1.2e5)
        if np.ndim(r.value) > 0
        else -1.2e5
    )

    class _FakeOrbit:
        def __init__(self, vxvv):
            self._r0 = float(vxvv[0].value)

        def integrate(self, ts, pot):
            self._n = len(ts.value) if hasattr(ts, "value") else len(ts)

        def x(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(self._r0 * np.cos(np.linspace(0.0, 2.0, n)))

        def y(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(self._r0 * np.sin(np.linspace(0.0, 2.0, n)))

        def z(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(0.05 * np.sin(np.linspace(0.0, 4.0, n)))

        def vx(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(-220.0 * np.sin(np.linspace(0.0, 2.0, n)))

        def vy(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(220.0 * np.cos(np.linspace(0.0, 2.0, n)))

        def vz(self, ts=None, quantity=True):
            n = getattr(self, "_n", 10)
            return _FakeQuantity(10.0 * np.cos(np.linspace(0.0, 4.0, n)))

    class _FakeAA:
        def __init__(self, pot=None, delta=0.45):
            pass

        def actionsFreqs(self, o, use_physical=False):
            return (0.02, 1.0, 0.003, 1.3, 1.0, 2.4)

    class _FakeStream:
        def __init__(self, *a, **k):
            assert k.get("tail") in ("leading", "trailing"), k

        def sample(self, n=10, return_orbit=True, returndt=True):
            o = _FakeOrbit([_FakeQuantity(8.0)])
            o._n = n
            return o, _FakeQuantity(np.linspace(0.0, 1.0, n))

    orb_mod.Orbit = _FakeOrbit
    aa_mod.actionAngleStaeckel = _FakeAA
    aa_mod.estimateDeltaStaeckel = lambda pot, r, z: 0.45
    df_mod.streamspraydf = _FakeStream
    df_mod.fardal15spraydf = _FakeStream
    conv_mod.get_physical = lambda o: {"ro": 8.0, "vo": 220.0}

    monkeypatch.setitem(sys.modules, "astropy", astropy_mod)
    monkeypatch.setitem(sys.modules, "astropy.units", units_mod)
    monkeypatch.setitem(sys.modules, "galpy", galpy_mod)
    monkeypatch.setitem(sys.modules, "galpy.potential", pot_mod)
    monkeypatch.setitem(sys.modules, "galpy.orbit", orb_mod)
    monkeypatch.setitem(sys.modules, "galpy.actionAngle", aa_mod)
    monkeypatch.setitem(sys.modules, "galpy.df", df_mod)
    monkeypatch.setitem(sys.modules, "galpy.util", util_mod)
    monkeypatch.setitem(sys.modules, "galpy.util.conversion", conv_mod)
    return _FakeQuantity


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "galpy-gala"
    assert MANIFEST["env"] == "dyn"
    assert MANIFEST["upstream"]["package"] == "galpy"
    assert MANIFEST["upstream"]["backend_id"] == "galpy"
    assert DEMO.is_file()
    ic_input = next(i for i in MANIFEST["inputs"] if i["id"] == "initial_conditions")
    assert ic_input["required"] is False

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
    for inp in ({}, {"initial_conditions": "inputs/initial_conditions__demo.csv"}):
        script = mod.run_script("integrate", inp, _defaults())
        ast.parse(script)
        assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block galpy in an isolated subprocess so missing-env error is verified even when dyn env exists
    blocker = tmp_path / "galpy.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute(None, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "dyn" in proc.stderr and "galpy" in proc.stderr


def test_offline_validation_and_stub_integrate(tmp_path, monkeypatch):
    _FakeQuantity = _install_stub_galpy(monkeypatch)
    mod = _load_adapter()

    with pytest.raises(ValueError, match="Unsupported dynamics engine"):
        mod.compute(None, _defaults(engine="agama"))
    with pytest.raises(ValueError, match="Unsupported workflow"):
        mod.compute(None, _defaults(workflow="bad_wf"))
    with pytest.raises(ValueError, match="t_total_gyr"):
        mod.compute(None, _defaults(t_total_gyr=-1.0))
    with pytest.raises(ValueError, match="At least one Galactic potential component"):
        mod.compute(None, _defaults(bulge_mass_1e10=0.0, disk_mass_1e10=0.0, halo_mass_1e10=0.0))
    with pytest.raises(ValueError, match="must be finite"):
        mod.compute(None, _defaults(halo_rs_kpc=float("nan")))
    with pytest.raises(ValueError, match="must be > 0"):
        mod.compute(None, _defaults(x_kpc=0.0, y_kpc=0.0, z_kpc=0.0))

    bad_csv = tmp_path / "bad_ic.csv"
    bad_csv.write_text("col_a,col_b\n1.0,2.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Cartesian"):
        mod.compute(str(bad_csv), _defaults(figure=False))

    # Run via LabContext with demo CSV and no-input mode
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_gg", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)

    job1 = tmp_path / "offline_no_input"
    job1.mkdir()
    ctx1 = rt_mod.LabContext(job1)
    try:
        s1 = mod.integrate(ctx1, {}, _defaults(figure=False))
    finally:
        ctx1.close()
    assert s1["n_orbits"] == 1
    assert (job1 / "artifacts" / "orbits.json").is_file()
    assert (job1 / "artifacts" / "rotation_curve.json").is_file()
    assert (job1 / "artifacts" / "results.json").is_file()

    job2 = tmp_path / "offline_csv"
    job2.mkdir()
    ctx2 = rt_mod.LabContext(job2)
    np.random.seed(12345)
    expected_next = float(np.random.random())
    np.random.seed(12345)
    try:
        s2 = mod.integrate(ctx2, {"initial_conditions": str(DEMO)}, _defaults(workflow="stream", figure=False))
    finally:
        ctx2.close()
    assert s2["n_orbits"] == 3
    # Global RNG state must not be mutated by galpy stream sampling
    assert float(np.random.random()) == expected_next

    # TSV input + >64 rows truncation reporting
    tsv_path = tmp_path / "many.tsv"
    tsv_lines = ["label\tx\ty\tz\tvx\tvy\tvz"] + [
        f"s{i}\t8.1\t0.0\t0.1\t10.0\t220.0\t5.0" for i in range(70)
    ]
    tsv_path.write_text("\n".join(tsv_lines) + "\n", encoding="utf-8")
    logs = []
    res_trunc = mod.compute(str(tsv_path), _defaults(workflow="orbit", figure=False), log=logs.append)
    assert res_trunc["n_orbits"] == 64
    assert res_trunc["ic_metadata"]["n_input_rows"] == 70
    assert res_trunc["ic_metadata"]["n_truncated_rows"] == 6
    assert any("truncated" in m for m in logs)

    # Offline stubbed gala: verify lead_trail mapping ('t' first -> trailing, 'l' -> leading) and NaN action guard
    gala_mod = types.ModuleType("gala")
    gala_mod.__version__ = "1.13.0-stub"
    gd_mod = types.ModuleType("gala.dynamics")
    gaa_mod = types.ModuleType("gala.dynamics.actionangle")
    ms_mod = types.ModuleType("gala.dynamics.mockstream")
    gp_mod = types.ModuleType("gala.potential")
    gu_mod = types.ModuleType("gala.units")
    gu_mod.galactic = object()

    class _FakeGalaPot(dict):
        def circular_velocity(self, xyz):
            arr = np.asarray(xyz.value, dtype=float)
            return _FakeQuantity(np.full(arr.shape[1] if arr.ndim > 1 else 1, 220.0))

        def energy(self, xyz):
            arr = np.asarray(xyz.value, dtype=float)
            return _FakeQuantity(np.full(arr.shape[1] if arr.ndim > 1 else 1, -1.2e5))

    class _FakeGalaOrb:
        def __init__(self, n):
            self.t = _FakeQuantity(np.linspace(0.0, 1.0, n))
            self.xyz = _FakeQuantity(np.vstack([8.0 * np.cos(np.linspace(0.0, 1.0, n)), 8.0 * np.sin(np.linspace(0.0, 1.0, n)), np.zeros(n)]))
            self.v_xyz = _FakeQuantity(np.vstack([-220.0 * np.sin(np.linspace(0.0, 1.0, n)), 220.0 * np.cos(np.linspace(0.0, 1.0, n)), np.zeros(n)]))

    _FakeGalaPot.HernquistPotential = lambda *a, **k: _FakeGalaPot()
    _FakeGalaPot.MiyamotoNagaiPotential = lambda *a, **k: _FakeGalaPot()
    _FakeGalaPot.NFWPotential = lambda *a, **k: _FakeGalaPot()
    _FakeGalaPot.CCompositePotential = _FakeGalaPot
    _FakeGalaPot.integrate_orbit = lambda self, w0, dt=None, n_steps=10: _FakeGalaOrb(n_steps + 1)

    class _FakePSP:
        def __init__(self, pos=None, vel=None):
            pass

    class _FakeStreamObj:
        def __init__(self):
            self.x = _FakeQuantity(np.array([8.0, 8.1, 8.2, 8.3]))
            self.y = _FakeQuantity(np.array([-0.5, 0.5, -0.6, 0.6]))
            self.z = _FakeQuantity(np.zeros(4))
            self.lead_trail = np.array(["t", "l", "t", "l"])

    class _FakeGen:
        def __init__(self, df, pot):
            pass

        def run(self, w0, m, dt=None, n_steps=1):
            return _FakeStreamObj(), None

    gp_mod.HernquistPotential = _FakeGalaPot.HernquistPotential
    gp_mod.MiyamotoNagaiPotential = _FakeGalaPot.MiyamotoNagaiPotential
    gp_mod.NFWPotential = _FakeGalaPot.NFWPotential
    gp_mod.CCompositePotential = _FakeGalaPot
    gd_mod.PhaseSpacePosition = _FakePSP
    gaa_mod.find_actions_staeckel_fudge = lambda pot, orb: {
        "actions": _FakeQuantity(np.array([float("nan"), 1800.0, 0.4])),
        "freqs": _FakeQuantity(np.array([26.0, 20.0, float("nan")])),
    }
    ms_mod.FardalStreamDF = lambda **k: object()
    ms_mod.MockStreamGenerator = _FakeGen
    gd_mod.actionangle = gaa_mod
    gd_mod.mockstream = ms_mod
    gala_mod.dynamics = gd_mod
    gala_mod.potential = gp_mod
    gala_mod.units = gu_mod

    monkeypatch.setitem(sys.modules, "gala", gala_mod)
    monkeypatch.setitem(sys.modules, "gala.dynamics", gd_mod)
    monkeypatch.setitem(sys.modules, "gala.dynamics.actionangle", gaa_mod)
    monkeypatch.setitem(sys.modules, "gala.dynamics.mockstream", ms_mod)
    monkeypatch.setitem(sys.modules, "gala.potential", gp_mod)
    monkeypatch.setitem(sys.modules, "gala.units", gu_mod)

    nan_logs = []
    res_g_nan = mod.compute(None, _defaults(engine="gala", workflow="actions", n_steps=50, figure=False), log=nan_logs.append)
    assert res_g_nan["orbits"][0]["j_r_kpc_kms"] is None
    assert res_g_nan["orbits"][0]["j_z_kpc_kms"] == 0.4
    assert res_g_nan["orbits"][0]["omega_r_gyr_inv"] == 26.0
    assert any("non-finite actions" in m for m in nan_logs), nan_logs

    res_g_st = mod.compute(None, _defaults(engine="gala", workflow="stream", n_steps=50, n_stream_particles=10, figure=False), log=lambda _: None)
    assert [p["arm"] for p in res_g_st["stream_particles"]] == ["trailing", "leading", "trailing", "leading"]


def test_invalid_inputs_fail_loudly_upstream(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("galpy/gala not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR dyn env unavailable")

    bad_csv = tmp_path / "bad_cols.csv"
    bad_csv.write_text("a,b,c\n1,2,3\n", encoding="utf-8")
    for idx, (inp, opts, expected_msg) in enumerate([
        ({"initial_conditions": str(bad_csv)}, _defaults(figure=False), "Cartesian"),
        ({}, _defaults(figure=False, x_kpc=0.0, y_kpc=0.0, z_kpc=0.0), "must be > 0"),
        ({}, _defaults(figure=False, bulge_mass_1e10=0.0, disk_mass_1e10=0.0, halo_mass_1e10=0.0), "positive mass"),
    ]):
        sub = tmp_path / f"err_{idx}"
        sub.mkdir()
        proc, _, ev = _run_job(py, sub, inp, opts)
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
        assert expected_msg in ev[-1]["error"], ev[-1]


def test_real_upstream_galpy_gala_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("galpy/gala not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR dyn env unavailable")

    # 1. galpy actions with demo CSV + figure + run.py parity
    job_galpy_parent = tmp_path / "galpy_csv"
    job_galpy_parent.mkdir()
    proc, job, ev = _run_job(
        py,
        job_galpy_parent,
        {"initial_conditions": str(DEMO)},
        _defaults(engine="galpy", workflow="actions", n_steps=300, figure=True),
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "galpy" and eng[0]["version"] == "1.12.2"
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["n_orbits"] == 3
    assert 190.0 < res["v_circ_solar_kms"] < 260.0
    assert res["orbits"][0]["max_rel_energy_drift"] < 1e-4
    assert res["orbits"][0]["j_r_kpc_kms"] is not None
    assert (job / "artifacts" / "orbit.png").is_file()

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res

    # 2. gala actions without file + stream workflow
    job_gala_parent = tmp_path / "gala_default"
    job_gala_parent.mkdir()
    proc_g, job_g, ev_g = _run_job(
        py,
        job_gala_parent,
        {},
        _defaults(engine="gala", workflow="actions", n_steps=300, figure=True),
    )
    assert proc_g.returncode == 0, proc_g.stdout + proc_g.stderr
    eng_g = [e for e in ev_g if e["t"] == "engine"]
    assert eng_g and eng_g[0]["package"] == "gala" and eng_g[0]["version"].startswith("1.13")
    res_g = json.loads((job_g / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_g["n_orbits"] == 1
    assert abs(res_g["v_circ_solar_kms"] - res["v_circ_solar_kms"]) < 2.0
    assert res_g["orbits"][0]["max_rel_energy_drift"] < 1e-3
    assert res_g["orbits"][0]["j_r_kpc_kms"] is not None
    assert res_g["orbits"][0]["j_z_kpc_kms"] is not None
    assert (job_g / "artifacts" / "orbit.png").is_file()

    out_g = subprocess.run([str(py), "-I", "run.py"], cwd=job_g, capture_output=True, text=True, timeout=120)
    assert out_g.returncode == 0, out_g.stderr
    assert json.loads((job_g / "run_py_results.json").read_text(encoding="utf-8")) == res_g

    # 3. gala stream + galpy stream + physical arm labels + ICRS/parallax/TSV/FITS inputs + single-call spy
    icrs_csv = tmp_path / "icrs.csv"
    icrs_csv.write_text("label,ra,dec,dist_kpc,pmra,pmdec,rv\nGD1,148.5,36.2,8.4,-4.2,-12.5,-24.0\n", encoding="utf-8")
    plx_tsv = tmp_path / "icrs_plx.tsv"
    plx_tsv.write_text("label\tra\tdec\tparallax\tpmra\tpmdec\trv\nGD1_plx\t148.5\t36.2\t0.1190476\t-4.2\t-12.5\t-24.0\n", encoding="utf-8")
    fits_ic = tmp_path / "ic_cart.fits"
    check_code = "\n".join([
        "import importlib.util, math, tempfile",
        "from pathlib import Path",
        "import numpy as np",
        "from astropy.io import fits",
        "import galpy.orbit, gala.potential",
        f"rt_s = importlib.util.spec_from_file_location('rt', {str(RUNTIME)!r})",
        "rt_m = importlib.util.module_from_spec(rt_s); rt_s.loader.exec_module(rt_m)",
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r})",
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m)",
        "cols = fits.ColDefs([",
        "    fits.Column(name='label', format='16A', array=np.array(['FITS_Sun'])),",
        "    fits.Column(name='x', format='D', array=np.array([8.122])),",
        "    fits.Column(name='y', format='D', array=np.array([0.0])),",
        "    fits.Column(name='z', format='D', array=np.array([0.025])),",
        "    fits.Column(name='vx', format='D', array=np.array([11.1])),",
        "    fits.Column(name='vy', format='D', array=np.array([232.24])),",
        "    fits.Column(name='vz', format='D', array=np.array([7.25])),",
        "])",
        f"fits.BinTableHDU.from_columns(cols).writeto({str(fits_ic)!r}, overwrite=True)",
        f"r_fits = m.compute({str(fits_ic)!r}, {_defaults(engine='galpy', workflow='orbit', n_steps=100, figure=False)!r}, log=lambda _: None)",
        "assert r_fits['n_orbits'] == 1 and r_fits['orbits'][0]['label'] == 'FITS_Sun'",
        f"r_icrs = m.compute({str(icrs_csv)!r}, {_defaults(engine='galpy', workflow='orbit', n_steps=100, figure=False)!r}, log=lambda _: None)",
        "assert r_icrs['n_orbits'] == 1 and r_icrs['orbits'][0]['label'] == 'GD1'",
        "assert r_icrs['ic_metadata']['coord_frame'] == 'icrs_to_astropy_galactocentric_right_handed'",
        f"r_plx = m.compute({str(plx_tsv)!r}, {_defaults(engine='galpy', workflow='orbit', n_steps=100, figure=False)!r}, log=lambda _: None)",
        "assert r_plx['n_orbits'] == 1 and r_plx['orbits'][0]['label'] == 'GD1_plx'",
        "assert abs(r_plx['orbits'][0]['r_init_kpc'] - r_icrs['orbits'][0]['r_init_kpc']) < 0.01",
        f"r_gs = m.compute(None, {_defaults(engine='gala', workflow='stream', n_steps=100, n_stream_particles=40, figure=False)!r}, log=lambda _: None)",
        "assert r_gs['n_stream_particles'] == 40",
        "gs_lead = [math.atan2(p['y_kpc'], p['x_kpc']) for p in r_gs['stream_particles'] if p['arm'] == 'leading']",
        "gs_trail = [math.atan2(p['y_kpc'], p['x_kpc']) for p in r_gs['stream_particles'] if p['arm'] == 'trailing']",
        "assert gs_lead and gs_trail and (sum(gs_lead)/len(gs_lead)) > 0.05 and (sum(gs_trail)/len(gs_trail)) < -0.05",
        "np.random.seed(999); exp_rng = float(np.random.random()); np.random.seed(999)",
        f"r_ps = m.compute(None, {_defaults(engine='galpy', workflow='stream', n_steps=100, n_stream_particles=40, figure=False)!r}, log=lambda _: None)",
        "assert float(np.random.random()) == exp_rng",
        "assert r_ps['n_stream_particles'] == 40",
        "ps_lead = [math.atan2(p['y_kpc'], p['x_kpc']) for p in r_ps['stream_particles'] if p['arm'] == 'leading']",
        "ps_trail = [math.atan2(p['y_kpc'], p['x_kpc']) for p in r_ps['stream_particles'] if p['arm'] == 'trailing']",
        "assert ps_lead and ps_trail and (sum(ps_lead)/len(ps_lead)) > 0.05 and (sum(ps_trail)/len(ps_trail)) < -0.05",
        "calls = []; orig_int = galpy.orbit.Orbit.integrate",
        "galpy.orbit.Orbit.integrate = lambda self, *a, **k: (calls.append(1), orig_int(self, *a, **k))[1]",
        "with tempfile.TemporaryDirectory() as d:",
        "    ctx = rt_m.LabContext(Path(d))",
        f"    m.integrate(ctx, {{}}, {_defaults(engine='galpy', workflow='orbit', n_steps=100, figure=True)!r})",
        "    ctx.close()",
        "assert len(calls) == 1, calls",
    ])
    chk = subprocess.run([str(py), "-I", "-c", check_code], capture_output=True, text=True, timeout=180)
    assert chk.returncode == 0, chk.stderr
