"""Lab contract, offline validation, and real-upstream tests for toolkits/bagpipes/."""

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
LAB_DIR = ROOT / "toolkits" / "bagpipes"
DEMO = LAB_DIR / "examples" / "demo_gal_photometry.csv"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("bagpipes_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import bagpipes"],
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


def test_the_job_seed_reaches_the_nautilus_sampler(monkeypatch):
    """bagpipes builds its sampler without a seed, so an exported run.py gave another ln Z than the job."""
    _install_stub_bagpipes(monkeypatch)
    seeds = []
    fit_mod = types.ModuleType("bagpipes.fitting.fit")
    fit_mod.Sampler = lambda *a, seed=None, **k: seeds.append(seed)
    monkeypatch.setitem(sys.modules, "bagpipes.fitting.fit", fit_mod)
    _load_adapter().compute({}, _defaults(mode="forward_model", seed=7, figure=False))
    fit_mod.Sampler("prior", "likelihood")
    assert seeds == [7]


def _install_stub_bagpipes(monkeypatch):
    """Install minimal offline bagpipes stub in sys.modules for unit tests."""
    bp_mod = types.ModuleType("bagpipes")
    bp_mod.__version__ = "1.4.1-stub"
    calls = {"model_galaxy": [], "galaxy": [], "fit": []}

    class _FakeCosmo:
        def age(self, z):
            return 13.7 / (1.0 + 0.65 * float(z))

    utils_mod = types.ModuleType("bagpipes.utils")
    utils_mod.cosmo = _FakeCosmo()
    utils_mod.working_dir = os.getcwd()

    class _FakeSFH:
        def __init__(self, comp):
            sfh_d = comp.get("dblplaw") or comp.get("delayed") or comp.get("exponential") or {}
            mform = float(sfh_d.get("massformed", 10.8))
            self.formed_mass = mform
            self.stellar_mass = mform - 0.25
            self.sfr = 2.5 if "nebular" in comp else 0.1
            self.mass_weighted_age = float(sfh_d.get("tau", 2.0))

    class _FakeModelGalaxy:
        def __init__(self, model_components, filt_list=None, spec_wavs=None, phot_units="ergscma"):
            calls["model_galaxy"].append((model_components, len(filt_list or [])))
            self.sfh = _FakeSFH(model_components)
            if filt_list:
                self.photometry = np.geomspace(0.01, 8.0, len(filt_list))
            else:
                self.photometry = None
            if spec_wavs is not None:
                wavs = np.asarray(spec_wavs, dtype=float)
                self.spectrum = np.column_stack([wavs, np.full_like(wavs, 1.0e-18)])
            else:
                self.spectrum = None

    class _FakeGalaxy:
        def __init__(self, obj_id, load_data=None, filt_list=None, spectrum_exists=True, photometry_exists=True, phot_units="mujy"):
            calls["galaxy"].append((obj_id, spectrum_exists, photometry_exists, len(filt_list or [])))
            self.data = load_data(obj_id)

    class _FakeFit:
        def __init__(self, galaxy, fit_instructions, run=".", n_posterior=500):
            self.sfh_key = next(k for k in ("dblplaw", "delayed", "exponential") if k in fit_instructions)
            rng = np.random.default_rng(1)
            n = 40
            self.posterior = types.SimpleNamespace(
                samples={
                    "redshift": rng.normal(1.15, 0.03, n),
                    f"{self.sfh_key}:massformed": rng.normal(10.8, 0.05, n),
                    f"{self.sfh_key}:metallicity": rng.normal(1.0, 0.05, n),
                    f"{self.sfh_key}:tau": rng.normal(2.0, 0.1, n),
                    f"{self.sfh_key}:age": rng.normal(2.5, 0.1, n),
                    "dust:Av": np.clip(rng.normal(0.35, 0.05, n), 0.0, 3.0),
                    "stellar_mass": rng.normal(10.55, 0.05, n),
                    "sfr": np.clip(rng.normal(1.2, 0.2, n), 0.0, 50.0),
                    "mass_weighted_age": rng.normal(2.1, 0.1, n),
                }
            )
            self.results = {"lnz": (340.5, 0.2)}

        def fit(self, verbose=False, sampler="nautilus", n_live=400, use_MPI=True, n_eff=0):
            calls["fit"].append({"sampler": sampler, "n_live": n_live, "use_MPI": use_MPI})

    bp_mod.utils = utils_mod
    bp_mod.model_galaxy = _FakeModelGalaxy
    bp_mod.galaxy = _FakeGalaxy
    bp_mod.fit = _FakeFit
    monkeypatch.setitem(sys.modules, "bagpipes", bp_mod)
    monkeypatch.setitem(sys.modules, "bagpipes.utils", utils_mod)
    return calls


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "bagpipes"
    assert MANIFEST["env"] == "sed"
    assert MANIFEST["upstream"]["package"] == "bagpipes"
    assert MANIFEST["upstream"]["backend_id"] == "bagpipes"
    assert MANIFEST["upstream"]["licence"] == "GPL-3.0"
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
    script = mod.run_script("fit", {"observations": "inputs/observations__demo.csv"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block bagpipes in a clean subprocess so missing-env error is verified even on SOL
    blocker = tmp_path / "bagpipes.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(mode='forward_model', figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "sed" in proc.stderr and "bagpipes" in proc.stderr


def test_offline_validation_and_stub_execution(tmp_path, monkeypatch):
    calls = _install_stub_bagpipes(monkeypatch)
    mod = _load_adapter()

    # Invalid options fail loudly
    with pytest.raises(ValueError, match="redshift"):
        mod.compute({}, _defaults(mode="forward_model", redshift=12.0))
    with pytest.raises(ValueError, match="redshift"):
        mod.compute({}, _defaults(mode="forward_model", redshift=-0.2))
    with pytest.raises(ValueError, match="dust_law"):
        mod.compute({}, _defaults(mode="forward_model", dust_law="UnknownLaw"))
    with pytest.raises(ValueError, match="sfh_model"):
        mod.compute({}, _defaults(mode="forward_model", sfh_model="burst"))
    with pytest.raises(ValueError, match="must be less than cosmic age"):
        mod.compute({}, _defaults(mode="forward_model", redshift=4.0, tau_gyr=8.0))
    with pytest.raises(ValueError, match="requires an observations table"):
        mod.compute({}, _defaults(mode="fit"))

    # Invalid observation tables fail loudly
    empty_csv = tmp_path / "empty.csv"
    empty_csv.write_text("band,wave_um,flux_ujy,err_ujy\n", encoding="utf-8")
    with pytest.raises(ValueError, match="zero numeric data rows"):
        mod.compute({"observations": str(empty_csv)}, _defaults())

    neg_err = tmp_path / "neg_err.csv"
    neg_err.write_text("band,wave_um,flux_ujy,err_ujy\nu,0.35,0.1,0.0\ng,0.48,0.2,0.01\n", encoding="utf-8")
    with pytest.raises(ValueError, match="non-positive error"):
        mod.compute({"observations": str(neg_err)}, _defaults())

    one_band = tmp_path / "one.csv"
    one_band.write_text("band,wave_um,flux_ujy,err_ujy\nu,0.35,0.1,0.01\n", encoding="utf-8")
    with pytest.raises(ValueError, match="at least 2 bands"):
        mod.compute({"observations": str(one_band)}, _defaults())

    # 1. Forward model with no upload
    res_fwd = mod.compute({}, _defaults(mode="auto", figure=False))
    assert res_fwd["execution_mode"] == "forward_model"
    assert res_fwd["data_kind"] == "none"
    assert len(res_fwd["photometry"]) == 10
    assert len(res_fwd["spectrum"]) == 200
    assert len(calls["fit"]) == 0

    # 2. Fit mode with demo photometry via LabContext
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_bp", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)
    job = tmp_path / "offline_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.run_bagpipes(ctx, {"observations": str(DEMO)}, _defaults(figure=False))
    finally:
        ctx.close()
    assert summary["execution_mode"] == "fit"
    assert len(calls["fit"]) == 1
    assert calls["fit"][0]["sampler"] == "nautilus"
    assert calls["fit"][0]["use_MPI"] is False
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "photometry.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()

    # 3. Spectrum upload mode
    spec_file = tmp_path / "spec.dat"
    spec_file.write_text(
        "\n".join(f"{4000.0 + i * 20.0:.1f} {1.0 + 0.01 * i:.4f} 0.05" for i in range(30)) + "\n",
        encoding="utf-8",
    )
    res_spec = mod.compute({"observations": str(spec_file)}, _defaults(mode="forward_model", figure=False))
    assert res_spec["data_kind"] == "spectrum"
    assert res_spec["chi2"] is not None

    # 4. Headerless >=25-band photometry ([band, wave, flux, err]) stays photometry under data_kind='auto'
    hl_phot = tmp_path / "headerless_26_bands.dat"
    hl_lines = [
        f"filt_{i:02d} {2.5 - 0.05 * i if i % 2 else 0.35 + 0.05 * i:.4f} {0.5 + 0.1 * i:.4f} 0.05"
        for i in range(26)
    ]
    hl_phot.write_text("\n".join(hl_lines) + "\n", encoding="utf-8")
    res_hl_phot = mod.compute({"observations": str(hl_phot)}, _defaults(mode="forward_model", figure=False))
    assert res_hl_phot["data_kind"] == "photometry"
    assert res_hl_phot["n_observations"] == 26
    assert len(res_hl_phot["photometry"]) == 26

    # Headered table with fwhm_a (and no band col) >=25 rows stays photometry, and unitless wave > 100 infers Angstrom
    fwhm_a_csv = tmp_path / "fwhm_a_26.csv"
    fwhm_a_csv.write_text(
        "wave,fwhm_a,flux_ujy,err_ujy\n"
        + "\n".join(f"{3500.0 + 100.0 * i:.1f},200.0,1.0,0.05" for i in range(26))
        + "\n",
        encoding="utf-8",
    )
    res_fwhm_a = mod.compute({"observations": str(fwhm_a_csv)}, _defaults(mode="forward_model", figure=False))
    assert res_fwhm_a["data_kind"] == "photometry"
    assert res_fwhm_a["photometry"][0]["wave_um"] == pytest.approx(0.35, abs=1e-5)

    # 5. Zero-valued posterior median (dust:Av == 0.0) must not be clobbered by av_mag fallback
    import bagpipes as bp_stub

    orig_fit_cls = bp_stub.fit

    class _ZeroAvFit(orig_fit_cls):
        def __init__(self, galaxy, fit_instructions, run=".", n_posterior=500):
            super().__init__(galaxy, fit_instructions, run=run, n_posterior=n_posterior)
            self.posterior.samples["dust:Av"] = np.zeros(40, dtype=float)

    monkeypatch.setattr(bp_stub, "fit", _ZeroAvFit)
    calls["model_galaxy"].clear()
    res_zero_av = mod.compute({"observations": str(DEMO)}, _defaults(mode="fit", av_mag=0.75, figure=False))
    assert calls["model_galaxy"][-1][0]["dust"]["Av"] == 0.0
    av_rec = next(r for r in res_zero_av["posterior_summary"] if r["key"] == "dust:Av")
    assert av_rec["median"] == 0.0

    # 6. Exact chi2_red dof across SFH / fixed-z modes and nonpositive dof handling
    monkeypatch.setattr(bp_stub, "fit", orig_fit_cls)
    res_dbl_free = mod.compute({"observations": str(DEMO)}, _defaults(mode="fit", sfh_model="dblplaw", redshift_window=0.35, figure=False))
    assert res_dbl_free["chi2_red"] == pytest.approx(res_dbl_free["chi2"] / (8 - 5), rel=1e-12)

    res_dbl_fixed_z = mod.compute({"observations": str(DEMO)}, _defaults(mode="fit", sfh_model="dblplaw", redshift_window=0.0, figure=False))
    assert res_dbl_fixed_z["chi2_red"] == pytest.approx(res_dbl_fixed_z["chi2"] / (8 - 4), rel=1e-12)

    res_del_free = mod.compute({"observations": str(DEMO)}, _defaults(mode="fit", sfh_model="delayed", redshift_window=0.35, figure=False))
    assert res_del_free["chi2_red"] == pytest.approx(res_del_free["chi2"] / (8 - 6), rel=1e-12)

    # Nonpositive dof (4 bands < 5 free params) returns finite chi2 and chi2_red=None
    four_bands = tmp_path / "four_bands.csv"
    four_bands.write_text(
        "band,wave_um,flux_ujy,err_ujy\nu,0.35,0.1,0.01\ng,0.48,0.2,0.01\nr,0.62,0.3,0.01\ni,0.76,0.4,0.01\n",
        encoding="utf-8",
    )
    res_nonpos_dof = mod.compute({"observations": str(four_bands)}, _defaults(mode="fit", sfh_model="dblplaw", redshift_window=0.35, figure=False))
    assert res_nonpos_dof["chi2"] is not None
    assert res_nonpos_dof["chi2_red"] is None

    # Spectrum fit also subtracts actual free params (30 - 5 = 25)
    res_spec_fit = mod.compute({"observations": str(spec_file)}, _defaults(mode="fit", sfh_model="dblplaw", redshift_window=0.35, figure=False))
    assert res_spec_fit["chi2_red"] == pytest.approx(res_spec_fit["chi2"] / (30 - 5), rel=1e-12)

    # 7. Unrounded residual chi2 on faint fluxes (where rounded err_obs_ujy == 0.0) in both photometry and spectrum
    orig_model_galaxy = bp_stub.model_galaxy

    class _FaintModelGalaxy:
        def __init__(self, model_components, filt_list=None, spec_wavs=None, phot_units="ergscma"):
            self.sfh = types.SimpleNamespace(formed_mass=10.8, stellar_mass=10.55, sfr=1.0, mass_weighted_age=2.0)
            self.photometry = np.full(len(filt_list), 1.0e-6, dtype=float) if filt_list else None
            if spec_wavs is not None:
                wavs = np.asarray(spec_wavs, dtype=float)
                c_ang_s = 2.99792458e18
                # f_lam corresponding to 1.0e-6 uJy at each wavelength
                flam = 1.0e-6 * 1.0e-29 * c_ang_s / (wavs ** 2)
                self.spectrum = np.column_stack([wavs, flam])
            else:
                self.spectrum = None

    monkeypatch.setattr(bp_stub, "model_galaxy", _FaintModelGalaxy)
    faint_phot = tmp_path / "faint_phot.csv"
    faint_phot.write_text(
        "band,wave_um,flux_ujy,err_ujy\nb1,0.45,1.2e-6,1.0e-7\nb2,0.85,1.2e-6,1.0e-7\n",
        encoding="utf-8",
    )
    res_faint_phot = mod.compute({"observations": str(faint_phot)}, _defaults(mode="forward_model", figure=False))
    assert res_faint_phot["photometry"][0]["err_obs_ujy"] == 0.0
    assert res_faint_phot["chi2"] == pytest.approx(8.0, rel=1e-9)
    assert res_faint_phot["chi2_red"] == pytest.approx(4.0, rel=1e-9)

    faint_spec = tmp_path / "faint_spec.dat"
    faint_spec.write_text(
        "\n".join(f"{4000.0 + i * 20.0:.1f} 1.2e-6 1.0e-7" for i in range(30)) + "\n",
        encoding="utf-8",
    )
    res_faint_spec = mod.compute({"observations": str(faint_spec)}, _defaults(mode="forward_model", figure=False))
    assert res_faint_spec["data_kind"] == "spectrum"
    assert res_faint_spec["spectrum"][0]["err_obs_ujy"] == 0.0
    assert res_faint_spec["chi2"] == pytest.approx(120.0, rel=1e-9)
    assert res_faint_spec["chi2_red"] == pytest.approx(4.0, rel=1e-9)
    monkeypatch.setattr(bp_stub, "model_galaxy", orig_model_galaxy)


def test_real_upstream_bagpipes_forward_and_fit(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("bagpipes not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR sed env unavailable")

    # 1. Forward model_galaxy job + run.py bit-for-bit parity + input variation check
    job1_dir = tmp_path / "fwd_z1"
    job1_dir.mkdir()
    opts1 = _defaults(mode="forward_model", redshift=1.15, log10_mass_formed=10.8, figure=True)
    proc1, job1, ev1 = _run_job(py, job1_dir, {}, opts1)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "bagpipes"
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["execution_mode"] == "forward_model"
    assert res1["log10_stellar_mass"] == pytest.approx(10.517, abs=0.2)
    assert (job1 / "artifacts" / "sed.png").is_file()

    # Run exported run.py and verify exact equality with artifacts/results.json
    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=180)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # Varying mass changes outputs
    job2_dir = tmp_path / "fwd_z2"
    job2_dir.mkdir()
    opts2 = _defaults(mode="forward_model", redshift=1.15, log10_mass_formed=11.5, figure=False)
    proc2, job2, _ = _run_job(py, job2_dir, {}, opts2)
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["log10_stellar_mass"] > res1["log10_stellar_mass"] + 0.5

    # 2. Full Nautilus Bayesian fit on demo_gal_photometry.csv via halosight_lab_run.py
    job3_dir = tmp_path / "fit_demo"
    job3_dir.mkdir()
    opts_fit = _defaults(
        mode="fit",
        redshift=1.15,
        redshift_window=0.35,
        n_live=40,
        figure=True,
    )
    proc3, job3, ev3 = _run_job(py, job3_dir, {"observations": str(DEMO)}, opts_fit)
    assert proc3.returncode == 0, proc3.stdout + proc3.stderr
    eng3 = [e for e in ev3 if e["t"] == "engine"]
    assert eng3 and eng3[0]["package"] == "bagpipes"
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["execution_mode"] == "fit"
    assert res3["data_kind"] == "photometry"
    assert res3["n_observations"] == 8
    assert res3["ln_z"] is not None and np.isfinite(res3["ln_z"])
    assert 10.0 < res3["log10_formed_mass"] < 11.5
    assert (job3 / "artifacts" / "sed.png").is_file()
    assert (job3 / "run.py").is_file()
