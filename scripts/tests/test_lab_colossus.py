"""Lab contract, offline validation, and real-upstream tests for toolkits/colossus/."""

from __future__ import annotations

import ast
import importlib.util
import json
import math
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
LAB_DIR = ROOT / "toolkits" / "colossus"
DEMO = LAB_DIR / "examples" / "demo_halo_catalog.csv"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("colossus_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import colossus"],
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


def _install_stub_colossus(monkeypatch):
    """Install minimal offline colossus stub in sys.modules for unit tests."""
    import warnings

    calls = {"setCosmology": [], "splashbackModel": [], "compositeProfile": []}

    col_mod = types.ModuleType("colossus")
    cosmo_pkg = types.ModuleType("colossus.cosmology")
    cosmology_mod = types.ModuleType("colossus.cosmology.cosmology")

    class _FakeCosmo:
        def __init__(self, name, params=None):
            p = params or {}
            self.name = name
            self.Om0 = float(p.get("Om0", 0.3111))
            self.Ob0 = float(p.get("Ob0", 0.0490))
            self.H0 = float(p.get("H0", 67.66))
            self.sigma8 = float(p.get("sigma8", 0.8102))
            self.ns = float(p.get("ns", 0.9665))

        def growthFactor(self, z, derivative=0):
            d = 1.0 / (1.0 + 0.55 * z)
            if derivative == 1:
                return -0.55 / ((1.0 + 0.55 * z) ** 2)
            return d

        def matterPowerSpectrum(self, k, model="eisenstein98"):
            arr = np.asarray(k, dtype=float)
            return 2.0e4 * (arr / 0.02) / ((1.0 + (arr / 0.02) ** 2) ** 1.45)

    def set_cosmo(name, params=None, persistence="rw"):
        calls["setCosmology"].append((name, params, persistence))
        return _FakeCosmo(name, params)

    cosmology_mod.setCosmology = set_cosmo
    cosmo_pkg.cosmology = cosmology_mod

    lss_pkg = types.ModuleType("colossus.lss")
    peaks_mod = types.ModuleType("colossus.lss.peaks")
    hmf_mod = types.ModuleType("colossus.lss.mass_function")
    peaks_mod.peakHeight = lambda m, z=0.0: 0.8 * ((np.asarray(m, dtype=float) / 1e12) ** 0.18) * (1.0 + 0.55 * z)
    hmf_mod.massFunction = lambda m, z, mdef="200m", model="tinker08", q_out="dndlnM": (
        1.0e-3 * ((np.asarray(m, dtype=float) / 1e13) ** (-0.95))
        if np.asarray(m).ndim > 0
        else 1.0e-3 * ((float(m) / 1e13) ** (-0.95))
    )

    halo_pkg = types.ModuleType("colossus.halo")
    conc_mod = types.ModuleType("colossus.halo.concentration")
    mass_adv_mod = types.ModuleType("colossus.halo.mass_adv")
    mass_defs_mod = types.ModuleType("colossus.halo.mass_defs")
    nfw_mod = types.ModuleType("colossus.halo.profile_nfw")
    ein_mod = types.ModuleType("colossus.halo.profile_einasto")
    comp_mod = types.ModuleType("colossus.halo.profile_composite")
    splash_mod = types.ModuleType("colossus.halo.splashback")

    def fake_conc(m, mdef, z, model="diemer19"):
        if model == "dutton14" and float(z) > 6.0:
            warnings.warn("Model dutton14 outside redshift validity range.", UserWarning)
        return (
            7.5 * ((np.asarray(m, dtype=float) / 1e14) ** (-0.09))
            if np.asarray(m).ndim > 0
            else 7.5 * ((float(m) / 1e14) ** (-0.09))
        )

    conc_mod.concentration = fake_conc
    mass_adv_mod.changeMassDefinitionCModel = lambda m, z, m_in, m_out, c_model="diemer19": (float(m) * 0.85, 950.0, 5.2)
    mass_defs_mod.changeMassDefinition = lambda m, c, z, m_in, m_out: (float(m), 1100.0, float(c) * 1.1)

    class _FakeProf:
        def density(self, r):
            arr = np.asarray(r, dtype=float)
            x = np.maximum(arr, 1.0) / 250.0
            return 1.0e7 / (x * ((1.0 + x) ** 2))

    nfw_mod.NFWProfile = lambda **kw: _FakeProf()
    ein_mod.EinastoProfile = lambda **kw: _FakeProf()

    def fake_comp(*args, **kwargs):
        calls["compositeProfile"].append((args, kwargs))
        return _FakeProf()

    comp_mod.compositeProfile = fake_comp

    def fake_splash(q_out, Gamma=2.0, nu200m=1.0, z=0.0, model="diemer20", statistic="median", rspdef=None):
        if rspdef is None or nu200m is None:
            raise ValueError("rspdef and nu200m are required in colossus >= 1.3")
        calls["splashbackModel"].append({"Gamma": Gamma, "nu200m": nu200m, "z": z, "rspdef": rspdef})
        if float(nu200m) > 5.0 or float(nu200m) < 0.0 or float(z) > 8.0 or float(z) < 0.0:
            warnings.warn("Found no input values within the limits of model diemer20.", UserWarning)
            return np.array([], dtype=float), np.array([False])
        return 0.54 * (1.0 + 0.53 * 0.31) * (1.0 + 1.36 * math.exp(-Gamma / 3.04)), np.array([True])

    splash_mod.splashbackModel = fake_splash

    for name, mod in (
        ("colossus", col_mod),
        ("colossus.cosmology", cosmo_pkg),
        ("colossus.cosmology.cosmology", cosmology_mod),
        ("colossus.lss", lss_pkg),
        ("colossus.lss.peaks", peaks_mod),
        ("colossus.lss.mass_function", hmf_mod),
        ("colossus.halo", halo_pkg),
        ("colossus.halo.concentration", conc_mod),
        ("colossus.halo.mass_adv", mass_adv_mod),
        ("colossus.halo.mass_defs", mass_defs_mod),
        ("colossus.halo.profile_nfw", nfw_mod),
        ("colossus.halo.profile_einasto", ein_mod),
        ("colossus.halo.profile_composite", comp_mod),
        ("colossus.halo.splashback", splash_mod),
    ):
        monkeypatch.setitem(sys.modules, name, mod)
    return calls


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "colossus"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "colossus"
    assert MANIFEST["upstream"]["backend_id"] == "colossus"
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
    script = mod.run_script("analyze", {"halo_catalog": "inputs/halo_catalog__demo.csv"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block colossus in a clean subprocess so missing-env error is verified even on SOL
    blocker = tmp_path / "colossus.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "colossus" in proc.stderr


def test_offline_validation_and_stub_analyze(tmp_path, monkeypatch):
    calls = _install_stub_colossus(monkeypatch)
    mod = _load_adapter()

    # Option validation checks
    with pytest.raises(ValueError, match="Unsupported cosmology"):
        mod.compute({}, _defaults(cosmology="bogus"))
    with pytest.raises(ValueError, match="strictly less than omega_m"):
        mod.compute({}, _defaults(cosmology="custom", omega_m=0.25, omega_b=0.30))
    with pytest.raises(ValueError, match="Unsupported mdef"):
        mod.compute({}, _defaults(mdef="500c"))
    with pytest.raises(ValueError, match="Unsupported rsp_definition"):
        mod.compute({}, _defaults(rsp_definition="bad-rsp"))
    with pytest.raises(ValueError, match="gamma_accretion"):
        mod.compute({}, _defaults(gamma_accretion=-1.0))

    # Catalog validation checks
    empty_cat = tmp_path / "empty.csv"
    empty_cat.write_text("halo_id,log10_mass,z\n", encoding="utf-8")
    with pytest.raises(ValueError, match="zero numeric rows"):
        mod.compute({"halo_catalog": str(empty_cat)}, _defaults())

    neg_mass = tmp_path / "neg.csv"
    neg_mass.write_text("halo_id,mass,z\nh1,-1e12,0.1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="non-positive mass"):
        mod.compute({"halo_catalog": str(neg_mass)}, _defaults())

    bad_z = tmp_path / "bad_z.csv"
    bad_z.write_text("halo_id,log10_mass,z\nh1,13.5,-0.5\n", encoding="utf-8")
    with pytest.raises(ValueError, match="redshift"):
        mod.compute({"halo_catalog": str(bad_z)}, _defaults())

    # Full stubbed action run with demo catalog via LabContext
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_col", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)
    job = tmp_path / "offline_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.analyze(ctx, {"halo_catalog": str(DEMO)}, _defaults(figure=False))
    finally:
        ctx.close()
    assert summary["n_catalog"] == 4
    assert calls["setCosmology"][0][0] == "planck18"
    assert calls["splashbackModel"][0]["rspdef"] == "sp-apr-mn"
    assert calls["compositeProfile"][0][1]["outer_names"] == ["mean", "pl"]
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "catalog.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()

    # Out-of-range diemer20 (z > 8 and nu200m > 5) + concentration warning surfacing
    res_highz = mod.compute({}, _defaults(redshift=10.0, conc_model="dutton14", figure=False))
    assert res_highz["r_sp_over_r200m"] is None
    assert res_highz["r_sp_kpc_h"] is None
    assert any("diemer20" in w for w in res_highz["warnings"])
    assert any("dutton14" in w for w in res_highz["warnings"])

    res_highm = mod.compute({}, _defaults(log10_halo_mass=16.0, redshift=1.0, figure=False))
    assert res_highm["nu200m"] > 5.0
    assert res_highm["r_sp_over_r200m"] is None
    assert res_highm["r_sp_kpc_h"] is None
    assert any("diemer20" in w for w in res_highm["warnings"])

    # Mixed catalog with one valid row and one out-of-range row, plus figure generation with r_sp=None
    mix_cat = tmp_path / "mix_cat.csv"
    mix_cat.write_text("halo_id,log10_mass,z\nin_bounds,13.5,0.5\nout_bounds,14.5,2.5\n", encoding="utf-8")
    job_oob = tmp_path / "offline_oob_job"
    job_oob.mkdir()
    ctx_oob = rt_mod.LabContext(job_oob)
    try:
        summary_oob = mod.analyze(ctx_oob, {"halo_catalog": str(mix_cat)}, _defaults(redshift=10.0, figure=True))
    finally:
        ctx_oob.close()
    assert summary_oob["r_sp_over_r200m"] is None
    res_oob = json.loads((job_oob / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_oob["catalog"][0]["r_sp_over_r200m"] is not None
    assert res_oob["catalog"][1]["r_sp_over_r200m"] is None
    assert res_oob["catalog"][1]["r_sp_kpc_h"] is None
    assert (job_oob / "artifacts" / "diagnostics.png").is_file()


def test_real_upstream_colossus_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("colossus not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")

    # 1. Real run with demo_halo_catalog.csv and figure
    job1_dir = tmp_path / "run_demo"
    job1_dir.mkdir()
    opts1 = _defaults(figure=True, grid_points=48)
    proc1, job1, ev1 = _run_job(py, job1_dir, {"halo_catalog": str(DEMO)}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "colossus"

    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["colossus_version"].startswith("1.4")
    assert res1["n_catalog"] == 4
    assert len(res1["catalog"]) == 4
    assert len(res1["power_spectrum"]) == 48
    assert len(res1["hmf_curve"]) == 48
    assert len(res1["profile_curve"]) == 48
    assert 0.5 < res1["r_sp_over_r200m"] < 2.0
    assert (job1 / "artifacts" / "diagnostics.png").is_file()

    # Exported run.py must reproduce artifacts/results.json bit-for-bit
    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=120)
    assert out_py.returncode == 0, out_py.stderr
    assert "halosight" not in (job1 / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # 2. Varying mdef & cosmology changes outputs (also verify non-200m mdef and custom cosmology)
    job2_dir = tmp_path / "run_custom"
    job2_dir.mkdir()
    opts2 = _defaults(
        cosmology="custom",
        omega_m=0.28,
        omega_b=0.045,
        h=0.70,
        sigma8=0.82,
        n_s=0.96,
        mdef="200c",
        gamma_accretion=3.5,
        rsp_definition="sp-apr-p75",
        figure=False,
        grid_points=32,
    )
    proc2, job2, _ = _run_job(py, job2_dir, {}, opts2)
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["n_catalog"] == 0
    assert len(res2["catalog"]) == 1
    assert res2["r_sp_over_r200m"] < res1["r_sp_over_r200m"]

    # 3. Real upstream diemer20 out-of-range (z=10.0, nu200m>5, and catalog row) returns None + warning cleanly
    oob_cat = tmp_path / "oob_cat.csv"
    oob_cat.write_text("halo_id,log10_mass,z\nlow_z,13.5,0.5\nhigh_nu,14.5,2.5\n", encoding="utf-8")
    job_oob_real = tmp_path / "run_oob_real"
    job_oob_real.mkdir()
    proc_oob, job_oob_r, _ = _run_job(
        py,
        job_oob_real,
        {"halo_catalog": str(oob_cat)},
        _defaults(redshift=10.0, figure=True, grid_points=24),
    )
    assert proc_oob.returncode == 0, proc_oob.stdout + proc_oob.stderr
    res_oob_r = json.loads((job_oob_r / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_oob_r["r_sp_over_r200m"] is None
    assert res_oob_r["r_sp_kpc_h"] is None
    assert res_oob_r["profile_curve"][0]["rho_dk14"] is None
    assert res_oob_r["catalog"][0]["r_sp_over_r200m"] is not None
    assert res_oob_r["catalog"][1]["r_sp_over_r200m"] is None
    assert any("diemer20" in w for w in res_oob_r["warnings"])
    assert any("DK14" in w for w in res_oob_r["warnings"])
    assert (job_oob_r / "artifacts" / "diagnostics.png").is_file()

    job_nu_real = tmp_path / "run_nu_real"
    job_nu_real.mkdir()
    proc_nu, job_nu_r, _ = _run_job(
        py,
        job_nu_real,
        {},
        _defaults(redshift=3.0, log10_halo_mass=14.0, conc_model="dutton14", figure=False, grid_points=24),
    )
    assert proc_nu.returncode == 0, proc_nu.stdout + proc_nu.stderr
    res_nu_r = json.loads((job_nu_r / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_nu_r["nu200m"] > 5.0
    assert res_nu_r["r_sp_over_r200m"] is None
    assert res_nu_r["profile_curve"][0]["rho_dk14"] is not None
    assert any("diemer20" in w for w in res_nu_r["warnings"])
    assert any("dutton14" in w or "redshift" in w.lower() for w in res_nu_r["warnings"])

    # 4. Invalid input fails loudly
    bad_cat = tmp_path / "bad_cat.csv"
    bad_cat.write_text("halo_id,log10_mass,z\nh1,25.0,0.0\n", encoding="utf-8")
    job3_dir = tmp_path / "bad_job"
    job3_dir.mkdir()
    proc3, _, ev3 = _run_job(py, job3_dir, {"halo_catalog": str(bad_cat)}, _defaults(figure=False))
    assert proc3.returncode == 1
    assert ev3[-1]["t"] == "done" and ev3[-1]["ok"] is False
