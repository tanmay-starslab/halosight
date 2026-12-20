"""Lab contract, offline validation, and real-upstream tests for toolkits/voigtfit/."""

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

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "voigtfit"
DEMO = LAB_DIR / "examples" / "demo_cos_ovi_doublet.dat"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("voigtfit_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import VoigtFit"],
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


def _install_stub_voigtfit(monkeypatch):
    """Install a minimal offline VoigtFit stub in sys.modules for unit tests."""
    vf_mod = types.ModuleType("VoigtFit")
    vf_mod.__version__ = "3.22-stub"
    container_mod = types.ModuleType("VoigtFit.container")
    lines_mod = types.ModuleType("VoigtFit.container.lines")
    lines_mod.lineList = {"trans": ["OVI_1031", "OVI_1037", "HI_1215", "MgII_2796"]}
    funcs_mod = types.ModuleType("VoigtFit.funcs")
    voigt_mod = types.ModuleType("VoigtFit.funcs.voigt")
    voigt_mod.evaluate_continuum = lambda wl, pars, reg_idx: [1.0] * len(wl)

    class _Par:
        def __init__(self, value, stderr):
            self.value = value
            self.stderr = stderr

    class _FakeLine:
        def __init__(self, tag):
            self.tag = tag
            self.ion = tag.split("_")[0]
            self.l0 = 1031.9261 if tag == "OVI_1031" else 1037.6167

    class _FakeDataSet:
        def __init__(self, redshift):
            self.redshift = redshift
            self.verbose = True
            self.cheb_order = -1
            self.lines = {}
            self.components = {}
            self.ready2fit = False
            self.best_fit = {}
            self.regions = []

        def add_data(self, wl, flux, res, err=None, normalized=False):
            self._wl = wl

        def add_line(self, tag, velspan=None):
            if tag not in lines_mod.lineList["trans"]:
                return False
            self.lines[tag] = _FakeLine(tag)
            self.components.setdefault(self.lines[tag].ion, [])
            return None

        def add_component_velocity(self, ion, v, b, log_n):
            self.components.setdefault(ion, []).append((v, b, log_n))

        def prepare_dataset(self, norm=True, mask=False, verbose=True, check_lines=True):
            self.ready2fit = True

        def fit(self, verbose=True):
            self.best_fit = {}
            for ion, comps in self.components.items():
                for idx, (v, b, log_n) in enumerate(comps):
                    z_c = self.redshift + (1.0 + self.redshift) * (v / 299792.458)
                    self.best_fit[f"z{idx}_{ion}"] = _Par(z_c, 1e-5)
                    self.best_fit[f"b{idx}_{ion}"] = _Par(b, 0.5)
                    self.best_fit[f"logN{idx}_{ion}"] = _Par(log_n, 0.03)
            popt = types.SimpleNamespace(redchi=1.05, nfree=100, ndata=106, nvarys=6)
            return popt, 105.0

        def sum_components(self, ions, components=None, rejection=False):
            tot = {ion: 14.15 for ion in ions}
            err = {ion: 0.03 for ion in ions}
            return tot, err

    vf_mod.DataSet = _FakeDataSet
    monkeypatch.setitem(sys.modules, "VoigtFit", vf_mod)
    monkeypatch.setitem(sys.modules, "VoigtFit.container", container_mod)
    monkeypatch.setitem(sys.modules, "VoigtFit.container.lines", lines_mod)
    monkeypatch.setitem(sys.modules, "VoigtFit.funcs", funcs_mod)
    monkeypatch.setitem(sys.modules, "VoigtFit.funcs.voigt", voigt_mod)


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "voigtfit"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["upstream"]["package"] == "VoigtFit"
    assert MANIFEST["upstream"]["backend_id"] == "voigtfit"
    cheb_opt = next(o for o in MANIFEST["options"] if o["id"] == "cheb_order")
    assert cheb_opt["min"] == 0
    assert "-1 = disabled" not in cheb_opt.get("help", "")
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

    # run_script must produce valid standalone Python with no halosight imports
    mod = _load_adapter()
    script = mod.run_script("fit", {"spectrum": "inputs/spectrum__demo.dat"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block VoigtFit in a clean isolated subprocess so missing-env error is verified even on SOL
    blocker = tmp_path / "VoigtFit.py"
    blocker.write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({str(DEMO)!r}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "VoigtFit" in proc.stderr


def test_offline_validation_and_stub_fit(tmp_path, monkeypatch):
    _install_stub_voigtfit(monkeypatch)
    mod = _load_adapter()

    # Option and input validation checks
    with pytest.raises(ValueError, match="cheb_order"):
        mod.compute(str(DEMO), _defaults(normalized=False, cheb_order=-1))
    with pytest.raises(ValueError, match="res_kms"):
        mod.compute(str(DEMO), _defaults(res_kms=float("nan")))
    with pytest.raises(ValueError, match="velspan_kms"):
        mod.compute(str(DEMO), _defaults(velspan_kms=float("nan")))
    with pytest.raises(ValueError, match="line_tags"):
        mod.compute(str(DEMO), _defaults(line_tags="   "))
    with pytest.raises(ValueError, match="Duplicate"):
        mod.compute(str(DEMO), _defaults(line_tags="OVI_1031, OVI_1031"))
    with pytest.raises(ValueError, match="Unknown VoigtFit line tag"):
        mod.compute(str(DEMO), _defaults(line_tags="BAD_9999"))

    comma_file = tmp_path / "comma.csv"
    comma_file.write_text(
        "\n".join(f"{1261.0 + i * 0.5:.3f},1.0,0.05" for i in range(30)) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="at least 16 pixels"):
        mod.compute(str(comma_file), _defaults(delimiter="whitespace"))

    short = tmp_path / "short.dat"
    short.write_text("1265.0 1.0 0.05\n1265.1 0.9 0.05\n", encoding="utf-8")
    with pytest.raises(ValueError, match="at least 16 pixels"):
        mod.compute(str(short), _defaults())

    unsorted = tmp_path / "unsorted.dat"
    unsorted.write_text("\n".join(f"{1270.0 - i * 0.1:.3f} 1.0 0.05" for i in range(30)) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="strictly increasing"):
        mod.compute(str(unsorted), _defaults())

    neg_err = tmp_path / "neg_err.dat"
    neg_err.write_text("\n".join(f"{1261.0 + i * 0.5:.3f} 1.0 0.0" for i in range(30)) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="strictly positive"):
        mod.compute(str(neg_err), _defaults())

    # sum_components guard when a component has stderr=None
    orig_fit = sys.modules["VoigtFit"].DataSet.fit

    def _fit_none_stderr(self, verbose=True):
        popt, chi2 = orig_fit(self, verbose=verbose)
        self.best_fit["logN1_OVI"].stderr = None
        return popt, chi2

    monkeypatch.setattr(sys.modules["VoigtFit"].DataSet, "fit", _fit_none_stderr)
    res_none = mod.compute(str(DEMO), _defaults(figure=False))
    assert res_none["totals"][0]["log_n_total"] is not None
    monkeypatch.setattr(sys.modules["VoigtFit"].DataSet, "fit", orig_fit)

    # Full stubbed compute + action path via LabContext
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_vf", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)
    job = tmp_path / "offline_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.fit(ctx, {"spectrum": str(DEMO)}, _defaults(figure=False))
    finally:
        ctx.close()
    assert summary["n_components"] == 2
    assert (job / "artifacts" / "components.json").is_file()
    assert (job / "artifacts" / "totals.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()


def test_invalid_spectrum_inputs_fail_loudly_upstream(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("VoigtFit not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")

    bad_short = tmp_path / "short.dat"
    bad_short.write_text("1265.0 1.0 0.05\n1265.1 0.9 0.05\n", encoding="utf-8")
    bad_unsorted = tmp_path / "unsorted.dat"
    bad_unsorted.write_text("\n".join(f"{1270.0 - i * 0.1:.3f} 1.0 0.05" for i in range(30)) + "\n")
    bad_oob = tmp_path / "oob.dat"
    bad_oob.write_text("\n".join(f"{5000.0 + i * 0.1:.3f} 1.0 0.05" for i in range(40)) + "\n")

    for bad_file, opts, expected_msg in [
        (bad_short, _defaults(figure=False), "at least 16 pixels"),
        (bad_unsorted, _defaults(figure=False), "strictly increasing"),
        (bad_oob, _defaults(figure=False), "outside spectrum coverage"),
        (DEMO, _defaults(figure=False, line_tags="OVI_1031, OVI_1031"), "Duplicate VoigtFit line tag"),
        (DEMO, _defaults(figure=False, line_tags="NOPE_9999"), "Unknown VoigtFit line tag"),
    ]:
        sub = tmp_path / f"{bad_file.stem}_{expected_msg.replace(' ', '_')[:12]}"
        sub.mkdir()
        proc, _, ev = _run_job(py, sub, {"spectrum": str(bad_file)}, opts)
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
        assert expected_msg in ev[-1]["error"], ev[-1]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("VoigtFit not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")

    opts = _defaults(figure=True)
    proc, job, ev = _run_job(py, tmp_path, {"spectrum": str(DEMO)}, opts)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] == "VoigtFit" and eng[0]["version"].startswith("3.")

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["n_pixels"] == 320
    assert res["ions"] == ["OVI"]
    assert len(res["components"]) == 2
    assert res["chi2_red"] < 2.0
    assert 13.8 < res["totals"][0]["log_n_total"] < 14.5
    assert (job / "artifacts" / "fit.png").is_file()

    # Spy check: confirm VoigtFit.DataSet.fit runs ONCE even when figure=True
    spy_code = (
        "import importlib.util, tempfile, VoigtFit\n"
        "from pathlib import Path\n"
        f"rt_s = importlib.util.spec_from_file_location('rt', {str(RUNTIME)!r})\n"
        "rt_m = importlib.util.module_from_spec(rt_s); rt_s.loader.exec_module(rt_m)\n"
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r})\n"
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m)\n"
        "calls = []; orig = VoigtFit.DataSet.fit\n"
        "VoigtFit.DataSet.fit = lambda self, *a, **k: (calls.append(list(self.lines.keys())), orig(self, *a, **k))[1]\n"
        "with tempfile.TemporaryDirectory() as d:\n"
        "    ctx = rt_m.LabContext(Path(d))\n"
        f"    m.fit(ctx, {{'spectrum': {str(DEMO)!r}}}, {_defaults(figure=True)!r})\n"
        "    ctx.close()\n"
        "assert calls == [['OVI_1031', 'OVI_1037']], calls\n"
    )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    # Scaled 10x unnormalized spectrum: plotted data must NOT be double-normalized (median ~ 1.0, not ~ 0.1)
    scaled = tmp_path / "scaled_10x.dat"
    raw_lines = DEMO.read_text(encoding="utf-8").splitlines()
    scaled_lines = [raw_lines[0]]
    for ln in raw_lines[1:]:
        w, f, e = ln.split()
        scaled_lines.append(f"{w} {float(f) * 10.0:.6f} {float(e) * 10.0:.6f}")
    scaled.write_text("\n".join(scaled_lines) + "\n", encoding="utf-8")
    scale_code = (
        "import importlib.util, numpy as np, matplotlib.axes; "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        "plotted_y = []; orig_step = matplotlib.axes.Axes.step\n"
        "def spy_step(self, x, y, *a, **k):\n"
        "    plotted_y.append(np.asarray(y, dtype=float))\n"
        "    return orig_step(self, x, y, *a, **k)\n"
        "matplotlib.axes.Axes.step = spy_step\n"
        "pd = {}; "
        f"m.compute({str(scaled)!r}, {_defaults(normalized=False, cheb_order=1)!r}, log=lambda _: None, _plot_data=pd); "
        f"m._figure({str(scaled)!r}, {_defaults(normalized=False, cheb_order=1)!r}, {str(tmp_path / 'scaled.png')!r}, plot_data=pd); "
        "assert len(plotted_y) == 2 and all(0.85 < float(np.median(y)) < 1.15 for y in plotted_y), [float(np.median(y)) for y in plotted_y]"
    )
    scale_proc = subprocess.run([str(py), "-I", "-c", scale_code], capture_output=True, text=True, timeout=120)
    assert scale_proc.returncode == 0, scale_proc.stderr
    assert (tmp_path / "scaled.png").is_file()

    # FITS table input with ivar (including a masked 0.0 pixel) and figure=True
    fits_path = tmp_path / "demo_ivar.fits"
    fits_code = (
        "import numpy as np; from astropy.io import fits; "
        f"d = np.loadtxt({str(DEMO)!r}, skiprows=1); "
        "ivar = 1.0 / (d[:, 2] ** 2); ivar[0] = 0.0; "
        "cols = fits.ColDefs([fits.Column(name='WAVE', format='D', array=d[:, 0]), "
        "fits.Column(name='FLUX', format='D', array=d[:, 1]), "
        "fits.Column(name='IVAR', format='D', array=ivar)]); "
        f"fits.BinTableHDU.from_columns(cols).writeto({str(fits_path)!r}, overwrite=True)"
    )
    assert subprocess.run([str(py), "-I", "-c", fits_code], capture_output=True, text=True, timeout=60).returncode == 0
    fits_job_parent = tmp_path / "fits_run"
    fits_job_parent.mkdir()
    f_proc, f_job, _ = _run_job(py, fits_job_parent, {"spectrum": str(fits_path)}, _defaults(figure=True))
    assert f_proc.returncode == 0, f_proc.stdout + f_proc.stderr
    assert "RuntimeWarning" not in f_proc.stderr
    assert (f_job / "artifacts" / "fit.png").is_file()

    # Standalone run.py must reproduce artifacts/results.json bit-for-bit
    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text(encoding="utf-8").lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
