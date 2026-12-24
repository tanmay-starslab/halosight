"""Lab contract, offline validation, and real-upstream tests for toolkits/trident-yt/."""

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

import h5py
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "trident-yt"
DEMO = LAB_DIR / "examples" / "demo_cgm_halo.hdf5"
SWIFT_DEMO = ROOT / "toolkits" / "swift" / "examples" / "demo_swift_snap.hdf5"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("trident_yt_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import yt, trident, h5py"],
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


def _install_stub_yt_trident(
    monkeypatch,
    *,
    fail_yt_load: Exception | None = None,
    has_gas_density: bool = True,
    has_temp: bool = True,
    has_vel: bool = True,
    ds_redshift: float = 0.2,
    non_detection: bool = False,
):
    """Install minimal offline yt + trident stubs in sys.modules for unit tests."""
    calls = {"load": [], "load_uniform_grid": [], "make_simple_ray": [], "make_spectrum": [], "add_line": []}

    yt_mod = types.ModuleType("yt")
    yt_mod.__version__ = "4.4.4-stub"
    yt_mod.set_log_level = lambda _lvl: None

    class _FakeArr:
        def __init__(self, val, unit=""):
            self.value = np.asarray(val, dtype=float)
            self._unit = unit

        def to(self, _unit):
            return self

        def __len__(self):
            return len(self.value)

        def __sub__(self, other):
            return _FakeArr(self.value - other.value, self._unit)

    class _FakeRay:
        def __init__(self, p0, p1, has_ions=True):
            self.start_point = p0
            self.end_point = p1
            self.n = 16
            self._has_ions = has_ions

        def __getitem__(self, key):
            if key == ("gas", "density"):
                return _FakeArr(np.full(self.n, 1.0e-27), "g/cm**3")
            if key == ("gas", "temperature"):
                return _FakeArr(np.full(self.n, 3.0e5), "K")
            if key == ("gas", "dl"):
                return _FakeArr(np.full(self.n, 5.0e21), "cm")
            if key == "t":
                return np.linspace(0.0, 1.0, self.n)
            if key == "dts":
                return np.full(self.n, 1.0 / self.n)
            return _FakeArr(np.full(self.n, 1.0e-6), "1/cm**3")

    class _FakeDataset:
        def __init__(self, is_uniform=True):
            self.domain_left_edge = _FakeArr([-150.0, -150.0, -150.0], "kpc")
            self.domain_right_edge = _FakeArr([150.0, 150.0, 150.0], "kpc")
            self.domain_width = _FakeArr([300.0, 300.0, 300.0], "kpc")
            self.current_redshift = ds_redshift
            self.field_list = [("gas", "density")] if has_gas_density else [("other", "blob")]
            if has_gas_density:
                derived = [("gas", "density"), ("gas", "dl")]
                if has_temp:
                    derived.append(("gas", "temperature"))
                if has_vel:
                    derived.extend([("gas", "velocity_x"), ("gas", "velocity_y"), ("gas", "velocity_z")])
                self.derived_field_list = derived
            else:
                self.derived_field_list = [("other", "blob")]
            if is_uniform and has_gas_density:
                self.derived_field_list.extend([("gas", "O_p5_number_density"), ("gas", "H_p0_number_density")])

        def arr(self, val, unit=""):
            return _FakeArr(val, unit)

        def add_field(self, key, function=None, sampling_type=None, units=None):
            if key not in self.derived_field_list:
                self.derived_field_list.append(key)

        def ray(self, p0, p1):
            return _FakeRay(p0, p1)

        def all_data(self):
            return _FakeRay(self.domain_left_edge, self.domain_right_edge)

    def fake_load(path):
        calls["load"].append(path)
        if fail_yt_load is not None:
            raise fail_yt_load
        return _FakeDataset(is_uniform=False)

    def fake_load_uniform_grid(data, shape, length_unit="kpc", bbox=None):
        calls["load_uniform_grid"].append((shape, length_unit))
        ds = _FakeDataset(is_uniform=True)
        ds.derived_field_list.extend(("gas", name) for name in data)
        return ds

    yt_mod.load = fake_load
    yt_mod.load_uniform_grid = fake_load_uniform_grid

    trident_mod = types.ModuleType("trident")
    trident_mod.__version__ = "1.4.2-stub"
    trident_mod.config = types.SimpleNamespace(ion_table_filepath="")

    def fake_add_ion_fields(ds, ions=None, ionization_table=None, ftype="gas"):
        ds.derived_field_list.append((ftype, "O_p5_number_density"))

    def fake_make_simple_ray(ds, start_position=None, end_position=None, data_filename=None, fields=None, ftype="gas", redshift=0.0):
        calls["make_simple_ray"].append(data_filename)
        r = _FakeRay(start_position, end_position)
        return types.SimpleNamespace(r=r)

    class _FakeLineDatabase:
        """The lines of Trident 1.4.2's own lines.txt that the adapter asks for: no Mg II 2796, no Si IV 1394."""

        stock = {"H I 1216", "O VI 1032", "C IV 1548", "Si III 1206", "N V 1239", "Ne VIII 770"}

        def __init__(self, path):
            self.path = path

        def select_lines(self, element, ion_state, wavelength):
            name = f"{element} {ion_state} {wavelength}"
            return [name] if name in self.stock else []

        def add_line(self, element, ion_state, wavelength, gamma, f_value, field=None, identifier=None):
            calls["add_line"].append((identifier, wavelength, gamma, f_value))

    class _FakeSpectrumGenerator:
        def __init__(self, lambda_min=1000.0, lambda_max=1100.0, dlambda=0.01, line_database=None):
            n = 120
            self.lambda_field = np.linspace(lambda_min, lambda_max, n)
            self.flux_field = np.ones(n, dtype=float)
            self.tau_field = np.zeros(n, dtype=float)

        def make_spectrum(self, ray, lines=None, ly_continuum=False):
            calls["make_spectrum"].append(list(lines or []))
            if non_detection:
                self.tau_field[:] = 0.0
            else:
                mid = len(self.lambda_field) // 2
                self.tau_field[mid - 4 : mid + 5] = 0.8
            self.flux_field = np.exp(-self.tau_field)

        def apply_lsf(self, function="gaussian", width=1):
            w = max(1, int(width))
            k = np.exp(-0.5 * (np.arange(-3 * w, 3 * w + 1) / w) ** 2)
            k /= np.sum(k)
            self.flux_field = np.convolve(self.flux_field, k, mode="same")

        def add_gaussian_noise(self, snr):
            self.flux_field = self.flux_field + 0.01

    trident_mod.add_ion_fields = fake_add_ion_fields
    trident_mod.make_simple_ray = fake_make_simple_ray
    trident_mod.LineDatabase = _FakeLineDatabase
    trident_mod.SpectrumGenerator = _FakeSpectrumGenerator

    monkeypatch.setitem(sys.modules, "yt", yt_mod)
    monkeypatch.setitem(sys.modules, "trident", trident_mod)
    return calls


def test_manifest_hygiene_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "trident-yt"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["native_fallback"] == "trident-yt"
    assert MANIFEST["upstream"]["package"] == "trident"
    assert MANIFEST["upstream"]["import"] == "trident"
    assert MANIFEST["upstream"]["backend_id"] == "trident"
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
    script = mod.run_script("synthesize", {"dataset": "inputs/dataset__demo.hdf5"}, _defaults())
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Block yt in a clean subprocess so missing-env error is verified even on SOL
    (tmp_path / "yt.py").write_text("raise ImportError('blocked for test')\n", encoding="utf-8")
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "cgm" in proc.stderr and "yt" in proc.stderr


def test_path_confinement_and_hdf5_yt_validation(tmp_path, monkeypatch):
    _install_stub_yt_trident(monkeypatch)
    mod = _load_adapter()

    # Option validation
    with pytest.raises(ValueError, match="Unsupported ion"):
        mod.compute({}, _defaults(ions="FeXCIX"))
    with pytest.raises(ValueError, match="Unsupported instrument"):
        mod.compute({}, _defaults(instrument="NONEXISTENT"))
    with pytest.raises(ValueError, match="redshift"):
        mod.compute({}, _defaults(redshift=-1.0))

    # 1. NUL byte / directory / missing file / non-.h5 extension
    with pytest.raises(ValueError, match="valid file path"):
        mod.compute({"dataset": "bad\x00.h5"}, _defaults())

    d = tmp_path / "subdir.h5"
    d.mkdir()
    with pytest.raises(ValueError, match="regular file"):
        mod.compute({"dataset": str(d)}, _defaults())

    txt_file = tmp_path / "notes.txt"
    txt_file.write_text("hello\n", encoding="utf-8")
    with pytest.raises(ValueError, match=r"\.h5 or \.hdf5"):
        mod.compute({"dataset": str(txt_file)}, _defaults())

    # 2. Path confinement via allowed_roots / CGS_LAB_INPUT_ROOT and escaping symlinks
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside_h5 = tmp_path / "outside.hdf5"
    with h5py.File(outside_h5, "w") as h5:
        h5.create_group("Header")

    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute({"dataset": str(outside_h5)}, _defaults(allowed_roots=[str(allowed_dir)]))

    if hasattr(os, "symlink"):
        escape_link = allowed_dir / "escape.hdf5"
        escape_link.symlink_to(outside_h5)
        with pytest.raises(ValueError, match="outside allowed input roots"):
            mod.compute({"dataset": str(escape_link)}, _defaults(allowed_roots=[str(allowed_dir)]))
        with pytest.raises(ValueError, match="escapes its parent directory"):
            mod.compute({"dataset": str(escape_link)}, _defaults())

    # Relative traversal escaping cwd
    monkeypatch.chdir(allowed_dir)
    with pytest.raises(ValueError, match="escapes working directory"):
        mod.compute({"dataset": "../outside.hdf5"}, _defaults())

    # 3. Invalid HDF5 magic bytes and empty HDF5 file
    fake_h5 = allowed_dir / "fake.hdf5"
    fake_h5.write_text("not an hdf5 file\n", encoding="utf-8")
    with pytest.raises(ValueError, match="magic bytes"):
        mod.compute({"dataset": str(fake_h5)}, _defaults(allowed_roots=[str(allowed_dir)]))

    empty_h5 = allowed_dir / "empty.hdf5"
    with h5py.File(empty_h5, "w"):
        pass
    with pytest.raises(ValueError, match="empty HDF5"):
        mod.compute({"dataset": str(empty_h5)}, _defaults(allowed_roots=[str(allowed_dir)]))

    # 4. yt.load failure and missing ('gas', 'density') field
    _install_stub_yt_trident(monkeypatch, fail_yt_load=RuntimeError("unidentified data type"))
    with pytest.raises(ValueError, match="yt.load failed"):
        mod.compute({"dataset": str(outside_h5)}, _defaults())

    _install_stub_yt_trident(monkeypatch, has_gas_density=False)
    with pytest.raises(ValueError, match=r"lacks \('gas', 'density'\)"):
        mod.compute({"dataset": str(outside_h5)}, _defaults())


def test_offline_stub_execution_and_lab_context(tmp_path, monkeypatch):
    calls = _install_stub_yt_trident(monkeypatch)
    monkeypatch.setenv("HOME", str(tmp_path))
    mod = _load_adapter()

    # 1. Synthetic CGM halo via LabContext (writes tables, results.json, spectrum.png)
    rt_spec = importlib.util.spec_from_file_location("halosight_lab_run_tyt", RUNTIME)
    rt_mod = importlib.util.module_from_spec(rt_spec)
    rt_spec.loader.exec_module(rt_mod)

    job = tmp_path / "offline_job"
    job.mkdir()
    ctx = rt_mod.LabContext(job)
    try:
        summary = mod.synthesize(ctx, {}, _defaults(figure=True))
    finally:
        ctx.close()
    assert summary["engine"] == "yt+trident"
    assert summary["trident_executed"] is True
    assert len(calls["make_simple_ray"]) == 1
    assert len(calls["make_spectrum"]) == 1
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "lines.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()
    assert (job / "artifacts" / "spectrum.png").is_file()

    # 2. Uploaded HDF5 without ion table honestly skips Trident spectrum synthesis
    res_no_tbl = mod.compute({"dataset": str(DEMO)}, _defaults(figure=False))
    assert res_no_tbl["engine"] == "yt"
    assert res_no_tbl["trident_executed"] is False
    assert any("ionization table" in w for w in res_no_tbl["warnings"])

    # 3. Missing temperature/velocity & redshift override emit explicit warnings; non-detection LSF yields EW=0
    _install_stub_yt_trident(monkeypatch, has_temp=False, has_vel=False, ds_redshift=0.45, non_detection=True)
    res_warn = mod.compute({"dataset": str(DEMO), "ion_table": str(DEMO)}, _defaults(instrument="MUSE", redshift=0.2, figure=False))
    assert any("temperature" in w for w in res_warn["warnings"])
    assert any("zero-velocity" in w for w in res_warn["warnings"])
    assert any("overrides requested redshift" in w for w in res_warn["warnings"])
    assert any("dlambda" in w for w in res_warn["warnings"])
    assert res_warn["spectrum"]["max_tau"] == 0.0
    assert res_warn["spectrum"]["ew_rest_ma"] == 0.0

    # 4. X-IFU on UV line warns
    _install_stub_yt_trident(monkeypatch)
    res_xifu = mod.compute({}, _defaults(instrument="X-IFU", figure=False))
    assert any("X-IFU" in w for w in res_xifu["warnings"])


def test_lines_missing_from_trident_list_are_added(monkeypatch):
    """Trident deposits nothing for a line its list lacks, which read as a non-detection."""
    spec = importlib.util.spec_from_file_location("trident_yt_adapter_lines", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    calls = _install_stub_yt_trident(monkeypatch)
    for ion in ("H I", "O VI", "C IV", "Mg II", "Si III", "Si IV", "N V", "Ne VIII"):
        assert mod.compute({}, _defaults(ions=ion, figure=False))["trident_executed"] is True, ion
    assert calls["add_line"] == [("Mg II 2796", 2796.3543, 2.625e8, 0.6155), ("Si IV 1394", 1393.7602, 8.81e8, 0.513)]

    # A line that is neither listed nor known is refused, not reported as tau = 0.
    monkeypatch.setattr(sys.modules["trident"].LineDatabase, "stock", set())
    res = mod.compute({}, _defaults(ions="O VI", figure=False))
    assert res["trident_executed"] is False and res["spectrum"] is None
    assert any("no O VI 1032" in w for w in res["warnings"])


def test_real_upstream_trident_yt_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("yt/trident not installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    # Isolated HOME with no ~/.trident/config.tri must import trident cleanly without EOFError!
    clean_home = tmp_path / "clean_home"
    clean_home.mkdir()
    clean_env = {k: v for k, v in os.environ.items() if k not in ("TRIDENT_ION_TABLE",)}
    clean_env["HOME"] = str(clean_home)

    # 1. Synthetic CGM halo run + run.py parity
    job1_dir = tmp_path / "synth_run"
    job1_dir.mkdir()
    opts1 = _defaults(ions="O VI, H I", instrument="COS-G130M", redshift=0.2, figure=True)
    proc1, job1, ev1 = _run_job(py, job1_dir, {}, opts1, env=clean_env)
    assert proc1.returncode == 0, proc1.stdout + proc1.stderr
    eng1 = [e for e in ev1 if e["t"] == "engine"]
    assert eng1 and eng1[0]["package"] == "trident"

    res1 = json.loads((job1 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res1["engine"] == "yt+trident"
    assert res1["trident_executed"] is True
    assert res1["yt_version"].startswith("4.4")
    assert res1["trident_version"].startswith("1.4")
    assert res1["ray_n_cells"] > 0
    assert res1["spectrum"]["max_tau"] > 0.0
    assert res1["spectrum"]["ew_rest_ma"] > 0.0
    assert (job1 / "artifacts" / "spectrum.png").is_file()

    # Exported run.py must reproduce artifacts/results.json bit-for-bit
    out_py = subprocess.run([str(py), "-I", "run.py"], cwd=job1, capture_output=True, text=True, timeout=180, env=clean_env)
    assert out_py.returncode == 0, out_py.stderr
    assert json.loads((job1 / "run_py_results.json").read_text(encoding="utf-8")) == res1

    # 2. Mg II 2796 and Si IV 1394 are not in Trident's own line list. Their optical depth must carry the
    # reported column whether or not the installed list has them: int tau dv = 2.654e-15 N f lambda.
    for ion, f_osc in (("Mg II", 0.6155), ("Si IV", 0.513)):
        job_line = tmp_path / f"synth_{ion.replace(' ', '')}"
        job_line.mkdir()
        proc_l, job_l_out, _ = _run_job(
            py, job_line, {}, _defaults(ions=ion, instrument="HIRES", redshift=0.2, figure=False), env=clean_env
        )
        assert proc_l.returncode == 0, proc_l.stdout + proc_l.stderr
        res_l = json.loads((job_l_out / "artifacts" / "results.json").read_text(encoding="utf-8"))
        spec_l = res_l["spectrum"]
        vel = spec_l["velocity_kms"]
        tau_dv = sum(spec_l["tau"]) * (vel[-1] - vel[0]) / (len(vel) - 1)
        column = 10 ** res_l["lines"][0]["log10_col_dens_cm2"]
        assert tau_dv == pytest.approx(2.654e-15 * column * f_osc * spec_l["rest_wave_a"], rel=0.02), ion

    # 3. A real non-detection (Mg II at 1e7.5 K) must yield max_tau=0.0 and ew_rest_ma=0.0 (no LSF boundary artifact)
    job_nd = tmp_path / "synth_nondetect"
    job_nd.mkdir()
    proc_nd, job_nd_out, _ = _run_job(
        py,
        job_nd,
        {},
        _defaults(ions="Mg II", instrument="MUSE", log_t_k=7.5, redshift=0.2, figure=False),
        env=clean_env,
    )
    assert proc_nd.returncode == 0, proc_nd.stdout + proc_nd.stderr
    res_nd = json.loads((job_nd_out / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_nd["spectrum"]["max_tau"] == 0.0
    assert res_nd["spectrum"]["ew_rest_ma"] == 0.0
    assert any("dlambda" in w for w in res_nd["warnings"])

    # 4. Broad LSF (MUSE) must conserve EW of O VI without +25% boundary inflation
    job_muse = tmp_path / "synth_muse"
    job_muse.mkdir()
    proc_m, job_m_out, _ = _run_job(
        py,
        job_muse,
        {},
        _defaults(ions="O VI", instrument="MUSE", redshift=0.2, figure=False),
        env=clean_env,
    )
    assert proc_m.returncode == 0, proc_m.stdout + proc_m.stderr
    res_m = json.loads((job_m_out / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_m["spectrum"]["ew_rest_ma"] == pytest.approx(res1["spectrum"]["ew_rest_ma"], rel=0.05)

    # 5. Input variation changes outputs
    job2_dir = tmp_path / "synth_civ"
    job2_dir.mkdir()
    opts2 = _defaults(ions="C IV", instrument="HIRES", log_nh_cm3=-2.5, redshift=0.5, figure=False)
    proc2, job2, _ = _run_job(py, job2_dir, {}, opts2, env=clean_env)
    assert proc2.returncode == 0, proc2.stderr
    res2 = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["spectrum"]["trident_line"] == "C IV 1548"
    assert res2["log10_h_col_dens_cm2"] > res1["log10_h_col_dens_cm2"] + 0.5

    # 6. Real HDF5 dataset (demo_cgm_halo.hdf5) via yt.load without ion table runs yt cleanly & honestly
    job3_dir = tmp_path / "hdf5_demo"
    job3_dir.mkdir()
    proc3, job3, _ = _run_job(py, job3_dir, {"dataset": str(DEMO)}, _defaults(redshift=0.5, figure=True), env=clean_env)
    assert proc3.returncode == 0, proc3.stdout + proc3.stderr
    res3 = json.loads((job3 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res3["input_source"] == "uploaded_hdf5_dataset"
    assert res3["dataset_type"] == "ArepoHDF5Dataset"
    assert res3["ray_n_cells"] > 0
    assert any("overrides requested redshift" in w for w in res3["warnings"])
    assert (job3 / "artifacts" / "spectrum.png").is_file()

    # 7. Incompatible HDF5 (demo_swift_snap.hdf5 fails yt.load) fails loudly with honest error
    if SWIFT_DEMO.is_file():
        job4_dir = tmp_path / "bad_swift"
        job4_dir.mkdir()
        proc4, _, ev4 = _run_job(py, job4_dir, {"dataset": str(SWIFT_DEMO)}, _defaults(figure=False), env=clean_env)
        assert proc4.returncode == 1
        assert ev4[-1]["t"] == "done" and ev4[-1]["ok"] is False
        assert "yt.load failed" in ev4[-1]["error"]
