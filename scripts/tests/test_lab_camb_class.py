"""Lab contract, offline validation, and real-upstream tests for toolkits/camb-class/."""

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
LAB_DIR = ROOT / "toolkits" / "camb-class"
DEMO = LAB_DIR / "examples" / "demo_planck_tt_sample.csv"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("camb_class_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import camb, classy"],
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


def _install_stub_camb(monkeypatch):
    """Install lightweight offline camb and classy stubs in sys.modules for unit tests."""
    camb_mod = types.ModuleType("camb")
    camb_mod.__version__ = "2.0.5-stub"
    model_mod = types.ModuleType("camb.model")
    model_mod.NonLinear_none = 0
    model_mod.NonLinear_both = 3
    camb_mod.model = model_mod

    class _FakeInitPower:
        def set_params(self, **kwargs):
            pass

    class _FakeNL:
        def set_params(self, **kwargs):
            pass

    class _FakeParams:
        def __init__(self):
            self.InitPower = _FakeInitPower()
            self.NonLinearModel = _FakeNL()
            self.WantTensors = False
            self.NonLinear = 0

        def set_cosmology(self, **kwargs):
            self.h0 = kwargs["H0"]

        def set_dark_energy(self, **kwargs):
            pass

        def set_for_lmax(self, lmax, **kwargs):
            self.lmax = lmax

        def set_matter_power(self, redshifts=None, kmax=10.0):
            self.redshifts = list(redshifts or [0.0])
            self.kmax = kmax

    camb_captured = {"cmb_params": [], "kmax": None}

    class _FakeResults:
        def __init__(self, pars):
            self.pars = pars

        def get_derived_params(self):
            return {"rdrag": 147.09, "thetastar": 1.0411, "age": 13.80}

        def get_sigma8_0(self):
            return 0.811

        def get_cmb_power_spectra(self, params=None, CMB_unit="muK"):
            camb_captured["cmb_params"].append(params)
            ell = np.arange(self.pars.lmax + 1, dtype=float)
            tt = 5750.0 * np.exp(-((ell - 220.0) / 140.0) ** 2) + 200.0
            ee = 42.0 * np.exp(-((ell - 400.0) / 220.0) ** 2) + 1.0
            bb = 0.05 * np.ones_like(ell)
            te = 110.0 * np.sin(ell / 90.0) * np.exp(-ell / 1400.0)
            tot = np.column_stack([tt, ee, bb, te])
            return {"total": tot, "lensed_scalar": tot, "tensor": tot * 0.0, "lens_potential": np.ones((len(ell), 1)) * 1e-7}

        def get_linear_matter_power_spectrum(
            self,
            var1=None,
            var2=None,
            hubble_units=True,
            k_hunit=True,
            have_power_spectra=True,
            params=None,
            nonlinear=False,
        ):
            kh = np.geomspace(1e-5, 16.0, 200)
            zs = np.asarray(self.pars.redshifts, dtype=float)
            pk = np.tile(2.5e4 * (kh / 0.02) / (1.0 + (kh / 0.02) ** 3.2), (len(zs), 1))
            if nonlinear and self.pars.NonLinear != 0:
                pk = pk * (1.0 + 0.5 * kh[None, :])
            return kh, zs, pk

        def get_nonlinear_matter_power_spectrum(
            self,
            var1=None,
            var2=None,
            hubble_units=True,
            k_hunit=True,
            have_power_spectra=True,
            params=None,
        ):
            return self.get_linear_matter_power_spectrum(
                var1=var1,
                var2=var2,
                hubble_units=hubble_units,
                k_hunit=k_hunit,
                have_power_spectra=have_power_spectra,
                params=params,
                nonlinear=True,
            )

        def get_matter_power_spectrum(self, minkh=1e-4, maxkh=10.0, npoints=120):
            kh = np.geomspace(minkh, maxkh, npoints)
            zs = np.asarray(self.pars.redshifts, dtype=float)
            pk = np.tile(2.5e4 * (kh / 0.02) / (1.0 + (kh / 0.02) ** 3.2), (len(zs), 1))
            if self.pars.NonLinear != 0:
                pk = pk * (1.0 + 0.5 * kh[None, :])
            return kh, zs, pk

    def _make_results(pars):
        camb_captured["kmax"] = getattr(pars, "kmax", None)
        return _FakeResults(pars)

    camb_mod.CAMBparams = _FakeParams
    camb_mod.get_results = _make_results
    monkeypatch.setitem(sys.modules, "camb", camb_mod)
    monkeypatch.setitem(sys.modules, "camb.model", model_mod)

    classy_mod = types.ModuleType("classy")
    classy_mod.__version__ = "3.4.4.0-stub"
    captured = {"cleaned": False, "emptied": False, "params": None, "camb": camb_captured}

    class _FakeClass:
        def set(self, params):
            captured["params"] = dict(params)
            self.lmax = int(params["l_max_scalars"])

        def compute(self):
            pass

        def sigma8(self):
            return 0.812

        def rs_drag(self):
            return 147.18

        def theta_s_100(self):
            return 1.0412

        def age(self):
            return 13.81

        def Omega_m(self):
            return 0.315

        def lensed_cl(self, lmax):
            ell = np.arange(lmax + 1, dtype=float)
            fac = np.maximum(ell * (ell + 1.0) / (2.0 * math.pi) * (2.7255e6 ** 2), 1.0)
            return {
                "ell": ell,
                "tt": 1000.0 / fac,
                "te": 50.0 / fac,
                "ee": 20.0 / fac,
                "bb": 0.05 / fac,
                "pp": np.full_like(ell, 1e-12),
            }

        def raw_cl(self, lmax):
            ell = np.arange(lmax + 1, dtype=float)
            return {"ell": ell, "bb": np.zeros_like(ell)}

        def pk(self, k_mpc, z):
            return 1.2e4 / (1.0 + (k_mpc / 0.02) ** 2.2)

        def pk_lin(self, k_mpc, z):
            return 1.0e4 / (1.0 + (k_mpc / 0.02) ** 2.2)

        def struct_cleanup(self):
            captured["cleaned"] = True

        def empty(self):
            captured["emptied"] = True

    classy_mod.Class = _FakeClass
    monkeypatch.setitem(sys.modules, "classy", classy_mod)
    return captured


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "camb-class"
    assert MANIFEST["env"] == "dyn"
    assert MANIFEST["upstream"]["package"] == "camb"
    assert MANIFEST["upstream"]["backend_id"] == "camb-class"
    assert DEMO.is_file()
    obs_input = next(i for i in MANIFEST["inputs"] if i["id"] == "observations")
    assert obs_input["required"] is False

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
    for inp in ({}, {"observations": "inputs/observations__demo.csv"}):
        script = mod.run_script("compute_spectra", inp, _defaults())
        ast.parse(script)
        assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block camb in an isolated subprocess so missing-env error is verified even when dyn env exists
    blocker = tmp_path / "camb.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute(None, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "dyn" in proc.stderr and "camb" in proc.stderr


def test_offline_validation_and_stub_compute(tmp_path, monkeypatch):
    classy_cap = _install_stub_camb(monkeypatch)
    mod = _load_adapter()

    # Non-physical inputs must be rejected honestly (#2935: H0 = -5)
    with pytest.raises(ValueError, match="Hubble constant"):
        mod.compute(None, _defaults(h0=-5.0))
    with pytest.raises(ValueError, match="closure bound"):
        mod.compute(None, _defaults(h0=30.0, omega_c_h2=0.25))
    with pytest.raises(ValueError, match="early matter domination"):
        mod.compute(None, _defaults(w0=0.0, wa=0.0))
    with pytest.raises(ValueError, match="Unsupported Boltzmann code_target"):
        mod.compute(None, _defaults(code_target="invalid"))
    with pytest.raises(ValueError, match="Unsupported nonlinear_model"):
        mod.compute(None, _defaults(nonlinear_model="invalid"))
    with pytest.raises(ValueError, match="must be finite"):
        mod.compute(None, _defaults(h0=float("nan")))

    bad_obs = tmp_path / "bad_obs.csv"
    bad_obs.write_text("foo,bar\n1.0,2.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Observations table must contain"):
        mod.compute(str(bad_obs), _defaults(figure=False))

    # Substring-collision columns ("cell", "scatter", "trunc") must not falsely match ell/tt/unc
    collide_obs = tmp_path / "collide_obs.csv"
    collide_obs.write_text("cell,scatter,trunc\n100.0,2500.0,50.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Observations table must contain"):
        mod.compute(str(collide_obs), _defaults(figure=False))

    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_cc", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)

    job1 = tmp_path / "offline_camb"
    job1.mkdir()
    ctx1 = rt_mod.LabContext(job1)
    try:
        s1 = mod.compute_spectra(ctx1, {"observations": str(DEMO)}, _defaults(figure=False))
    finally:
        ctx1.close()
    assert s1["code_target"] == "camb"
    assert math.isfinite(s1["uploaded_reduced_chi2"])
    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["matter_pk"][-1]["nl_boost_ratio"] > 1.5
    assert classy_cap["camb"]["cmb_params"][-1] is None
    assert (job1 / "artifacts" / "derived.json").is_file()
    assert (job1 / "artifacts" / "cmb.json").is_file()
    assert (job1 / "artifacts" / "matter_pk.json").is_file()
    assert (job1 / "artifacts" / "results.json").is_file()

    # Out-of-range multipole exclusion (l_max=500 excludes rows 540..1450 of DEMO)
    res_500 = mod.compute(str(DEMO), _defaults(l_max=500, figure=False), log=lambda _: None)
    assert res_500["uploaded_evaluation"]["n_points"] == 4
    assert res_500["uploaded_evaluation"]["n_excluded_out_of_range"] == 4
    all_high_cmb = tmp_path / "high_ell.csv"
    all_high_cmb.write_text("ell,d_tt_uk2,err\n900,2000.0,50.0\n1200,1000.0,40.0\n", encoding="utf-8")
    with pytest.raises(ValueError, match="excluded 2 out-of-range"):
        mod.compute(str(all_high_cmb), _defaults(l_max=500, figure=False), log=lambda _: None)

    # C_ell conversion, synthesized uncertainty flagging, and row truncation reporting
    cl_obs = tmp_path / "cl_trunc_obs.csv"
    cl_rows = ["ell,cl_tt"] + [f"{100 + i},{2000.0 / ((100 + i) * (101 + i) / (2.0 * math.pi))}" for i in range(260)]
    cl_obs.write_text("\n".join(cl_rows) + "\n", encoding="utf-8")
    res_cl = mod.compute(str(cl_obs), _defaults(l_max=1000, figure=False), log=lambda _: None)
    ev_cl = res_cl["uploaded_evaluation"]
    assert ev_cl["converted_from_cl"] is True
    assert ev_cl["n_points"] == 250
    assert ev_cl["n_total_rows"] == 260
    assert ev_cl["n_truncated_rows"] == 10
    assert ev_cl["n_synthesized_err"] == 250

    # P(k) out-of-range exclusion + k_mpc conversion + high H0 kmax bound
    pk_obs = tmp_path / "pk_obs.csv"
    pk_obs.write_text("k_mpc,p_nl_mpc3_h3,err\n1e-6,100.0,5.0\n0.1,5000.0,250.0\n50.0,1.0,0.5\n", encoding="utf-8")
    res_pk = mod.compute(str(pk_obs), _defaults(h0=140.0, omega_c_h2=0.05, figure=False), log=lambda _: None)
    assert classy_cap["camb"]["kmax"] >= 10.5 * 1.4
    ev_pk = res_pk["uploaded_evaluation"]
    assert ev_pk["kind"] == "pk"
    assert ev_pk["k_unit_converted_from_mpc"] is True
    assert ev_pk["n_points"] == 1
    assert ev_pk["n_excluded_out_of_range"] == 2
    assert abs(ev_pk["points"][0]["x"] - (0.1 / 1.4)) < 1e-6

    job2 = tmp_path / "offline_class"
    job2.mkdir()
    ctx2 = rt_mod.LabContext(job2)
    try:
        s2 = mod.compute_spectra(ctx2, {}, _defaults(code_target="class", nonlinear_model="hmcode2020", figure=False))
    finally:
        ctx2.close()
    assert s2["code_target"] == "class"
    assert classy_cap["params"]["non linear"] == "hmcode"
    assert classy_cap["params"]["hmcode_version"] == "2020"
    assert classy_cap["cleaned"] is True and classy_cap["emptied"] is True


def test_nonphysical_inputs_fail_loudly_upstream(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("camb/classy not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR dyn env unavailable")

    bad_obs = tmp_path / "bad_obs.csv"
    bad_obs.write_text("col1,col2\n10,20\n", encoding="utf-8")
    for idx, (inp, opts, expected_msg) in enumerate([
        ({}, _defaults(h0=-5.0, figure=False), "Hubble constant"),
        ({}, _defaults(h0=30.0, omega_c_h2=0.25, figure=False), "closure bound"),
        ({}, _defaults(w0=0.0, wa=0.0, figure=False), "early matter domination"),
        ({"observations": str(bad_obs)}, _defaults(figure=False), "Observations table must contain"),
    ]):
        sub = tmp_path / f"err_{idx}"
        sub.mkdir()
        proc, _, ev = _run_job(py, sub, inp, opts)
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
        assert expected_msg in ev[-1]["error"], ev[-1]


def test_real_upstream_camb_class_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("camb/classy not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR dyn env unavailable")

    # 1. Real CAMB with uploaded Planck-like TT sample + figure + run.py parity
    job_camb_parent = tmp_path / "camb_run"
    job_camb_parent.mkdir()
    proc, job, ev = _run_job(
        py,
        job_camb_parent,
        {"observations": str(DEMO)},
        _defaults(code_target="camb", l_max=1500, num_k=64, figure=True),
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "camb" and eng[0]["version"] == "2.0.5"
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert 0.75 < res["derived"]["sigma_8_z0"] < 0.88
    assert 140.0 < res["derived"]["r_d_mpc"] < 155.0
    assert res["matter_pk"][-1]["nl_boost_ratio"] > 1.5
    assert res["uploaded_evaluation"] is not None and res["uploaded_evaluation"]["n_points"] == 8
    assert res["uploaded_evaluation"]["n_excluded_out_of_range"] == 0
    assert (job / "artifacts" / "spectra.png").is_file()

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res

    # 2. Real CLASS (classy) without upload + figure + run.py parity
    job_class_parent = tmp_path / "class_run"
    job_class_parent.mkdir()
    proc_c, job_c, ev_c = _run_job(
        py,
        job_class_parent,
        {},
        _defaults(code_target="class", nonlinear_model="hmcode2020", l_max=1500, num_k=64, figure=True),
    )
    assert proc_c.returncode == 0, proc_c.stdout + proc_c.stderr
    eng_c = [e for e in ev_c if e["t"] == "engine"]
    assert eng_c and eng_c[0]["package"] == "classy" and eng_c[0]["version"].startswith("3.4")
    res_c = json.loads((job_c / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert abs(res_c["derived"]["sigma_8_z0"] - res["derived"]["sigma_8_z0"]) < 0.02
    assert abs(res_c["derived"]["r_d_mpc"] - res["derived"]["r_d_mpc"]) < 1.5
    assert res_c["matter_pk"][-1]["nl_boost_ratio"] > 1.5
    assert (job_c / "artifacts" / "spectra.png").is_file()

    out_c = subprocess.run([str(py), "-I", "run.py"], cwd=job_c, capture_output=True, text=True, timeout=120)
    assert out_c.returncode == 0, out_c.stderr
    assert json.loads((job_c / "run_py_results.json").read_text(encoding="utf-8")) == res_c

    # 3. Single-call spy & out-of-range + P(k) upload checks on real CAMB
    pk_csv = tmp_path / "real_pk.csv"
    pk_csv.write_text("k_h_mpc,p_nl_mpc3_h3,err\n0.05,12000.0,1000.0\n0.2,1800.0,200.0\n50.0,0.1,0.05\n", encoding="utf-8")
    spy_code = "\n".join([
        "import importlib.util, tempfile, camb, camb.results",
        "from pathlib import Path",
        f"rt_s = importlib.util.spec_from_file_location('rt', {str(RUNTIME)!r})",
        "rt_m = importlib.util.module_from_spec(rt_s); rt_s.loader.exec_module(rt_m)",
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r})",
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m)",
        f"r_500 = m.compute({str(DEMO)!r}, {_defaults(l_max=500, num_k=32, figure=False)!r}, log=lambda _: None)",
        "assert r_500['uploaded_evaluation']['n_points'] == 4 and r_500['uploaded_evaluation']['n_excluded_out_of_range'] == 4",
        f"r_pk = m.compute({str(pk_csv)!r}, {_defaults(l_max=800, num_k=32, figure=False)!r}, log=lambda _: None)",
        "assert r_pk['uploaded_evaluation']['kind'] == 'pk' and r_pk['uploaded_evaluation']['n_points'] == 2",
        "assert r_pk['uploaded_evaluation']['n_excluded_out_of_range'] == 1",
        "calls = []; calc_calls = []; orig = camb.get_results; orig_calc = camb.results.CAMBdata.calc_power_spectra",
        "camb.get_results = lambda *a, **k: (calls.append(1), orig(*a, **k))[1]",
        "camb.results.CAMBdata.calc_power_spectra = lambda self, *a, **k: (calc_calls.append(1), orig_calc(self, *a, **k))[1]",
        "with tempfile.TemporaryDirectory() as d:",
        "    ctx = rt_m.LabContext(Path(d))",
        f"    m.compute_spectra(ctx, {{}}, {_defaults(l_max=1000, num_k=32, figure=True)!r})",
        "    ctx.close()",
        "assert len(calls) == 1 and len(calc_calls) == 1, (calls, calc_calls)",
    ])
    spy = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy.returncode == 0, spy.stderr
