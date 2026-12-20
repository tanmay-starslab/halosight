"""Lab contract and preflight tests for toolkits/enzo-grackle/."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tomllib
import types
from pathlib import Path
from unittest import mock

import h5py
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "enzo-grackle"
DEMO_PARAM = LAB_DIR / "examples" / "demo_cgm_hm2012.param"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _load_adapter():
    spec = importlib.util.spec_from_file_location("enzo_grackle_lab_adapter", LAB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _make_fake_grackle_modules(pkg_name: str, base_dir: Path, recorded: dict) -> dict[str, types.ModuleType]:
    class FakeChem:
        SolarMetalFractionByMass = 0.01295

        def __init__(self):
            self.use_grackle = 0
            self.with_radiative_cooling = 0
            self.primordial_chemistry = 0
            self.metal_cooling = 0
            self.UVbackground = 0
            self.grackle_data_file = b""
            self.LWbackground_intensity = 0.0
            self.H2_self_shielding = 0
            self.comoving_coordinates = 0
            self.a_units = 1.0
            self.a_value = 1.0
            self.density_units = 1.0
            self.length_units = 1.0
            self.time_units = 1.0

        def set_velocity_units(self):
            recorded["set_velocity_units"] = True

        def initialize(self):
            recorded["initialized"] = True
            recorded["grackle_data_file"] = self.grackle_data_file
            recorded["UVbackground"] = self.UVbackground
            recorded["metal_cooling"] = self.metal_cooling
            recorded["primordial_chemistry"] = self.primordial_chemistry
            recorded["LWbackground_intensity"] = self.LWbackground_intensity
            return 1

    class FakeFluidContainer(dict):
        def calculate_cooling_time(self):
            recorded["calc_tcool"] = True
            n = len(self["temperature"])
            self["cooling_time"] = np.linspace(-2.0, -0.25, n, dtype=float)

        def calculate_temperature(self):
            recorded["calc_temp"] = True

        def calculate_mean_molecular_weight(self):
            recorded["calc_mu"] = True
            n = len(self["temperature"])
            self["mean_molecular_weight"] = np.linspace(1.22, 0.60, n, dtype=float)

    def fake_setup_fc(chem, density, temperature, metal_mass_fraction=0.0, converge=True):
        recorded["fc_len"] = len(temperature)
        recorded["fc_converge"] = converge
        recorded["metal_mass_fraction"] = float(metal_mass_fraction)
        fc = FakeFluidContainer()
        fc["temperature"] = temperature
        fc["density"] = density
        return fc

    pkg_mod = types.ModuleType(pkg_name)
    pkg_mod.__file__ = str(base_dir / pkg_name / "__init__.py")
    pkg_mod.__version__ = "1.2"
    pkg_mod.chemistry_data = FakeChem  # type: ignore[attr-defined]
    pkg_mod.setup_fluid_container = fake_setup_fc  # type: ignore[attr-defined]

    utils_mod = types.ModuleType(f"{pkg_name}.utilities")
    consts_mod = types.ModuleType(f"{pkg_name}.utilities.physical_constants")
    consts_mod.mass_hydrogen_cgs = 1.6726219e-24  # type: ignore[attr-defined]
    consts_mod.sec_per_Myr = 3.15576e13  # type: ignore[attr-defined]

    return {
        pkg_name: pkg_mod,
        f"{pkg_name}.utilities": utils_mod,
        f"{pkg_name}.utilities.physical_constants": consts_mod,
    }


def _write_fake_pkg_tree(root: Path, pkg_name: str) -> Path:
    """Write an importable fake gracklepy/pygrackle package on disk for isolated subprocess runs."""
    pkg_dir = root / pkg_name
    (pkg_dir / "utilities").mkdir(parents=True, exist_ok=True)
    (pkg_dir / "__init__.py").write_text(
        '__version__ = "1.2"\n'
        "from .utilities.convenience import setup_fluid_container\n"
        "\n"
        "class chemistry_data:\n"
        "    SolarMetalFractionByMass = 0.01295\n"
        "    def __init__(self):\n"
        "        self.use_grackle = 0\n"
        "        self.with_radiative_cooling = 0\n"
        "        self.primordial_chemistry = 0\n"
        "        self.metal_cooling = 0\n"
        "        self.UVbackground = 0\n"
        "        self.grackle_data_file = b''\n"
        "        self.LWbackground_intensity = 0.0\n"
        "        self.H2_self_shielding = 0\n"
        "        self.comoving_coordinates = 0\n"
        "        self.a_units = 1.0\n"
        "        self.a_value = 1.0\n"
        "        self.density_units = 1.0\n"
        "        self.length_units = 1.0\n"
        "        self.time_units = 1.0\n"
        "    def set_velocity_units(self):\n"
        "        pass\n"
        "    def initialize(self):\n"
        "        return 1\n",
        encoding="utf-8",
    )
    (pkg_dir / "utilities" / "__init__.py").write_text("", encoding="utf-8")
    (pkg_dir / "utilities" / "physical_constants.py").write_text(
        "mass_hydrogen_cgs = 1.6726219e-24\nsec_per_Myr = 3.15576e13\n",
        encoding="utf-8",
    )
    (pkg_dir / "utilities" / "convenience.py").write_text(
        "import numpy as np\n"
        "class _FC(dict):\n"
        "    def calculate_cooling_time(self):\n"
        "        self['cooling_time'] = np.linspace(-2.0, -0.25, len(self['temperature']))\n"
        "    def calculate_temperature(self):\n"
        "        pass\n"
        "    def calculate_mean_molecular_weight(self):\n"
        "        self['mean_molecular_weight'] = np.linspace(1.22, 0.60, len(self['temperature']))\n"
        "def setup_fluid_container(chem, density, temperature, metal_mass_fraction=0.0, converge=True):\n"
        "    fc = _FC()\n"
        "    fc['temperature'] = temperature\n"
        "    fc['density'] = density\n"
        "    return fc\n",
        encoding="utf-8",
    )
    return pkg_dir


def _write_valid_cooling_table(path: Path) -> Path:
    with h5py.File(path, "w") as h5:
        grp = h5.create_group("CoolingRates")
        grp.create_dataset("Primordial", data=np.zeros((2, 2), dtype=float))
        uvb = h5.create_group("UVBRates")
        uvb.create_dataset("z", data=np.array([0.0, 2.0], dtype=float))
    return path


def _run_job(py: Path, tmp_path: Path, inputs: dict, options: dict, env: dict | None = None):
    job = tmp_path / "job"
    job.mkdir()
    action = MANIFEST["actions"][0]
    (job / "request.json").write_text(
        json.dumps({
            "toolkit": MANIFEST["id"],
            "action": action["id"],
            "entry": action["entry"],
            "toolkit_dir": str(LAB_DIR),
            "inputs": inputs,
            "options": options,
        }),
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


def test_manifest_contract_and_demo_param():
    assert MANIFEST["id"] == "enzo-grackle"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["native_fallback"] == "enzo-grackle"
    assert MANIFEST["upstream"]["package"] == "gracklepy"
    assert MANIFEST["upstream"]["import"] == "gracklepy"
    assert MANIFEST["upstream"]["tested_version"] == "1.2"
    assert MANIFEST["actions"][0]["entry"] == "adapter.py:run_cooling"
    assert DEMO_PARAM.is_file()
    param_text = DEMO_PARAM.read_text(encoding="utf-8")
    assert "CloudyData_UVB=HM2012.h5" in param_text
    assert "UVbackground" in param_text
    assert _defaults()["uv_background"] is True
    assert _defaults()["metal_cooling"] is True


@pytest.mark.parametrize(
    ("system_name", "machine_name", "expected_ok", "expected_key"),
    [
        ("Linux", "x86_64", True, "linux-x86_64"),
        ("Linux", "AMD64", True, "linux-x86_64"),
        ("Darwin", "x86_64", True, "macos-x86_64"),
        ("Darwin", "arm64", True, "macos-arm64"),
        ("Windows", "AMD64", False, "windows"),
        ("Windows", "ARM64", False, "windows"),
        ("Linux", "aarch64", False, "linux-aarch64"),
        ("Linux", "arm64", False, "linux-aarch64"),
    ],
)
def test_platform_wheel_matrix(system_name, machine_name, expected_ok, expected_key):
    ad = _load_adapter()
    ok, key, detail = ad.check_platform_wheel(system_name, machine_name)
    assert ok is expected_ok
    assert key == expected_key
    assert "gracklepy==1.2" in detail
    if not expected_ok:
        assert "no" in detail.lower()
        assert "linux-x86_64" in detail and "macOS" in detail


@pytest.mark.parametrize(
    ("system_name", "machine_name", "expected_key"),
    [
        ("Windows", "AMD64", "windows"),
        ("Linux", "aarch64", "linux-aarch64"),
    ],
)
def test_platform_wheel_preflight_honest_error_on_unsupported_hosts(
    tmp_path, system_name, machine_name, expected_key
):
    # Block both gracklepy and pygrackle so even a host that happens to have one behaves cleanly.
    (tmp_path / "gracklepy.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    (tmp_path / "pygrackle.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    code = (
        f"import platform, sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"platform.system = lambda: {system_name!r}; "
        f"platform.machine = lambda: {machine_name!r}; "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "ImportError" in proc.stderr
    assert expected_key in proc.stderr
    assert "gracklepy==1.2" in proc.stderr
    assert "no " in proc.stderr.lower()


def test_missing_package_preflight_on_supported_platform(tmp_path):
    (tmp_path / "gracklepy.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    (tmp_path / "pygrackle.py").write_text("raise ImportError('blocked')\n", encoding="utf-8")
    code = (
        f"import platform, sys; sys.path.insert(0, {str(tmp_path)!r}); "
        "platform.system = lambda: 'Linux'; "
        "platform.machine = lambda: 'x86_64'; "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{'param_file': {str(DEMO_PARAM)!r}}}, {_defaults(figure=False)!r})"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert proc.returncode != 0
    assert "gracklepy" in proc.stderr
    assert "pygrackle" in proc.stderr
    assert "cgm" in proc.stderr


def test_missing_and_invalid_cooling_table_preflight(tmp_path):
    ad = _load_adapter()
    recorded: dict = {}
    fake_mods = _make_fake_grackle_modules("gracklepy", tmp_path, recorded)

    clean_env = {k: v for k, v in os.environ.items() if k not in ("GRACKLE_DATA_FILE", "GRACKLE_INPUT_DATA_DIR")}
    with (
        mock.patch.dict(sys.modules, fake_mods),
        mock.patch.dict(os.environ, clean_env, clear=True),
    ):
        # 1. Missing cooling table with UVbackground=True / metal_cooling=True fails loudly
        with pytest.raises(FileNotFoundError, match=r"\.h5 cooling table"):
            ad.compute({}, _defaults(figure=False))

        # 2. Missing cooling table with demo .param deck fails loudly
        with pytest.raises(FileNotFoundError, match="CloudyData_UVB=HM2012.h5"):
            ad.compute({"param_file": str(DEMO_PARAM)}, _defaults(figure=False))

        # 3. Nonexistent explicit cooling_table path fails loudly
        with pytest.raises(FileNotFoundError, match="not found"):
            ad.compute({"cooling_table": str(tmp_path / "missing.h5")}, _defaults(figure=False))

        # 4. Non-HDF5 cooling_table fails loudly
        bad_h5 = tmp_path / "bad_table.h5"
        bad_h5.write_text("not an hdf5 file\n", encoding="utf-8")
        with pytest.raises(ValueError, match="HDF5 magic bytes"):
            ad.compute({"cooling_table": str(bad_h5)}, _defaults(figure=False))

        # 5. Empty HDF5 cooling_table fails loudly
        empty_h5 = tmp_path / "empty_table.h5"
        with h5py.File(empty_h5, "w"):
            pass
        with pytest.raises(ValueError, match="empty HDF5 cooling table"):
            ad.compute({"cooling_table": str(empty_h5)}, _defaults(figure=False))

        # 6. Path traversal in .param grackle_data_file is rejected
        bad_param = tmp_path / "unsafe.param"
        bad_param.write_text("grackle_data_file = ../../secret.h5\n", encoding="utf-8")
        with pytest.raises(ValueError, match="Unsafe or invalid grackle_data_file"):
            ad.compute({"param_file": str(bad_param)}, _defaults(figure=False))


@pytest.mark.parametrize("pkg_name", ["gracklepy", "pygrackle"])
def test_gracklepy_and_legacy_pygrackle_fallback_compute(tmp_path, pkg_name):
    ad = _load_adapter()
    recorded: dict = {}
    fake_mods = _make_fake_grackle_modules(pkg_name, tmp_path, recorded)
    table = _write_valid_cooling_table(tmp_path / "CloudyData_UVB=HM2012.h5")

    if pkg_name == "pygrackle":
        # Ensure gracklepy import raises ImportError so fallback to pygrackle is exercised.
        fake_mods["gracklepy"] = None  # type: ignore[assignment]

    with mock.patch.dict(sys.modules, fake_mods):
        res = ad.compute(
            {"cooling_table": str(table), "param_file": str(DEMO_PARAM)},
            _defaults(n_temp=16, figure=False),
            log=lambda _: None,
        )

    assert res["package"] == pkg_name
    assert res["grackle_initialized"] is True
    assert res["grackle_data_file"] == "CloudyData_UVB=HM2012.h5"
    assert res["param_file"] == DEMO_PARAM.name
    assert len(res["cooling_curve"]) == 16
    assert res["min_cooling_time_myr"] == pytest.approx(0.25)
    assert res["median_mu"] == pytest.approx(0.91)
    assert recorded["initialized"] is True
    assert recorded["UVbackground"] == 1
    assert recorded["metal_cooling"] == 1
    assert recorded["primordial_chemistry"] == 2


@pytest.mark.parametrize("pkg_name", ["gracklepy", "pygrackle"])
def test_lab_runtime_and_run_py_parity_with_package_fallback(tmp_path, pkg_name):
    pkg_root = tmp_path / "fake_site"
    _write_fake_pkg_tree(pkg_root, pkg_name)
    table = _write_valid_cooling_table(tmp_path / "CloudyData_UVB=HM2012.h5")

    # Create a tiny python wrapper or PYTHONPATH? Note runtime uses `python -I`, which ignores PYTHONPATH.
    # Instead verify via sitecustomize-free helper inside job or venv-like pth? No: create a tiny venv/symlink
    # or test run_cooling directly with LabContext + run_script subprocess under fake_site!
    ad = _load_adapter()
    spec_rt = importlib.util.spec_from_file_location("halosight_lab_run_mod", RUNTIME)
    rt_mod = importlib.util.module_from_spec(spec_rt)
    spec_rt.loader.exec_module(rt_mod)

    job = tmp_path / "job"
    inputs_dir = job / "inputs"
    inputs_dir.mkdir(parents=True)
    dst_table = inputs_dir / "cooling_table__CloudyData_UVB=HM2012.h5"
    dst_table.write_bytes(table.read_bytes())
    dst_param = inputs_dir / f"param_file__{DEMO_PARAM.name}"
    dst_param.write_text(DEMO_PARAM.read_text(encoding="utf-8"), encoding="utf-8")

    ctx = rt_mod.LabContext(job)
    fake_mods = _make_fake_grackle_modules(pkg_name, tmp_path, {})
    if pkg_name == "pygrackle":
        fake_mods["gracklepy"] = None  # type: ignore[assignment]

    opts = _defaults(n_temp=12, figure=True)
    try:
        with mock.patch.dict(sys.modules, fake_mods):
            summary = ad.run_cooling(
                ctx,
                {"cooling_table": str(dst_table), "param_file": str(dst_param)},
                opts,
            )
    finally:
        ctx.close()

    assert summary["package"] == pkg_name
    assert ctx.engines and ctx.engines[0]["package"] == pkg_name
    assert (job / "artifacts" / "summary.json").is_file()
    assert (job / "artifacts" / "results.json").is_file()
    assert (job / "artifacts" / "cooling.png").is_file()

    rel_inputs = {
        "cooling_table": f"inputs/{dst_table.name}",
        "param_file": f"inputs/{dst_param.name}",
    }
    run_py_text = ad.run_script("cool", rel_inputs, opts)
    (job / "run.py").write_text(run_py_text, encoding="utf-8")
    assert "halosight" not in run_py_text.lower().split('"""', 2)[-1]

    # Execute exported run.py in an isolated subprocess with fake_site on sys.path (without HaloSight)
    runner = (
        f"import runpy, sys; sys.path.insert(0, {str(pkg_root)!r}); "
        "runpy.run_path('run.py', run_name='__main__')"
    )
    proc = subprocess.run(
        [sys.executable, "-c", runner],
        cwd=job,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    expected_res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    actual_res = json.loads((job / "run_py_results.json").read_text(encoding="utf-8"))
    assert actual_res == expected_res


def test_no_table_run_decodes_bytes_grackle_data_file_to_none(tmp_path):
    ad = _load_adapter()
    recorded: dict = {}
    fake_mods = _make_fake_grackle_modules("gracklepy", tmp_path, recorded)

    clean_env = {k: v for k, v in os.environ.items() if k not in ("GRACKLE_DATA_FILE", "GRACKLE_INPUT_DATA_DIR")}
    with (
        mock.patch.dict(sys.modules, fake_mods),
        mock.patch.dict(os.environ, clean_env, clear=True),
    ):
        res = ad.compute(
            {},
            _defaults(uv_background=False, metal_cooling=False, primordial_chemistry=1, n_temp=10, figure=False),
            log=lambda _: None,
        )

    assert res["grackle_initialized"] is True
    assert res["uv_background"] is False
    assert res["metal_cooling"] is False
    assert res["primordial_chemistry"] == 1
    assert res["grackle_data_file"] is None
    assert recorded["grackle_data_file"] == b""

    # Verify non-empty bytes grackle_data_file and HydrogenFractionByMass on chem are handled cleanly.
    spec_rt = importlib.util.spec_from_file_location("halosight_lab_run_mod", RUNTIME)
    rt_mod = importlib.util.module_from_spec(spec_rt)
    spec_rt.loader.exec_module(rt_mod)

    job = tmp_path / "job_no_table"
    job.mkdir(parents=True)
    ctx = rt_mod.LabContext(job)
    try:
        with (
            mock.patch.dict(sys.modules, fake_mods),
            mock.patch.dict(os.environ, clean_env, clear=True),
        ):
            summary = ad.run_cooling(
                ctx,
                {},
                _defaults(uv_background=False, metal_cooling=False, primordial_chemistry=1, n_temp=10, figure=False),
            )
    finally:
        ctx.close()

    assert summary["grackle_data_file"] is None
    results_json = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    summary_json = json.loads((job / "artifacts" / "summary.json").read_text(encoding="utf-8"))
    assert results_json["grackle_data_file"] is None
    col_idx = [c["id"] for c in summary_json["columns"]].index("grackle_data_file")
    assert summary_json["rows"][0][col_idx] is None

    # Non-empty bytes grackle_data_file (set internally by gracklepy) decodes to its basename.
    orig_init = fake_mods["gracklepy"].chemistry_data.initialize

    def init_with_bytes_table(self):
        self.grackle_data_file = b"/opt/grackle/input/CloudyData_bytes.h5"
        return orig_init(self)

    fake_mods["gracklepy"].chemistry_data.initialize = init_with_bytes_table  # type: ignore[method-assign]
    with (
        mock.patch.dict(sys.modules, fake_mods),
        mock.patch.dict(os.environ, clean_env, clear=True),
    ):
        res_bytes = ad.compute(
            {},
            _defaults(uv_background=False, metal_cooling=False, primordial_chemistry=1, n_temp=10, figure=False),
            log=lambda _: None,
        )
    assert res_bytes["grackle_data_file"] == "CloudyData_bytes.h5"


def test_hydrogen_fraction_by_mass_uses_chem_attribute_when_present(tmp_path):
    ad = _load_adapter()
    recorded: dict = {}
    fake_mods = _make_fake_grackle_modules("gracklepy", tmp_path, recorded)
    fake_mods["gracklepy"].chemistry_data.HydrogenFractionByMass = 0.715768377353088514  # type: ignore[attr-defined]
    orig_setup = fake_mods["gracklepy"].setup_fluid_container

    def capture_setup(chem, density, temperature, metal_mass_fraction=0.0, converge=True):
        recorded["density_0"] = float(density[0])
        return orig_setup(chem, density, temperature, metal_mass_fraction=metal_mass_fraction, converge=converge)

    fake_mods["gracklepy"].setup_fluid_container = capture_setup  # type: ignore[attr-defined]
    table = _write_valid_cooling_table(tmp_path / "CloudyData_UVB=HM2012.h5")

    with mock.patch.dict(sys.modules, fake_mods):
        ad.compute(
            {"cooling_table": str(table)},
            _defaults(primordial_chemistry=0, log10_nh_cm3=0.0, n_temp=8, figure=False),
            log=lambda _: None,
        )

    expected_density = 1.6726219e-24 / 0.715768377353088514
    assert recorded["density_0"] == pytest.approx(expected_density)


def test_runtime_subprocess_reports_missing_package_honestly(tmp_path):
    has_any = (
        subprocess.run(
            [sys.executable, "-I", "-c", "import importlib.util; raise SystemExit(0 if (importlib.util.find_spec('gracklepy') or importlib.util.find_spec('pygrackle')) else 1)"],
            capture_output=True,
        ).returncode
        == 0
    )
    if has_any:
        pytest.skip("gracklepy/pygrackle is installed in sys.executable; missing-package runtime test covered by isolated test")

    proc, _, ev = _run_job(
        Path(sys.executable),
        tmp_path,
        {"param_file": str(DEMO_PARAM)},
        _defaults(figure=False),
    )
    assert proc.returncode == 1
    assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False
    assert "ImportError" in ev[-1]["error"]
    assert "gracklepy" in ev[-1]["error"]

