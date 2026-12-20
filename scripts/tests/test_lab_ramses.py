"""Lab contract and upstream tests for toolkits/ramses/."""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
LAB_DIR = ROOT / "toolkits" / "ramses"
DEMO = LAB_DIR / "examples" / "output_00001"
MANIFEST = tomllib.loads((LAB_DIR / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import osyris"], capture_output=True
        ).returncode
        == 0
        or subprocess.run(
            [sys.executable, "-I", "-c", "import yt"], capture_output=True
        ).returncode
        == 0
    ):
        return Path(sys.executable)
    rel_py = (
        Path("venv") / "Scripts" / "python.exe"
        if os.name == "nt"
        else Path("venv") / "bin" / "python"
    )
    for var in ("CGS_TEST_ENVS_ROOT", "CGS_ENVS_DIR"):
        root = os.environ.get(var)
        if not root:
            continue
        cur = Path(root) / "envs" / "cgm" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _has_pkg(py: Path, pkg: str) -> bool:
    return (
        subprocess.run(
            [str(py), "-I", "-c", f"import {pkg}"], capture_output=True
        ).returncode
        == 0
    )


def _run_job(
    py: Path,
    tmp_path: Path,
    inputs: dict,
    options: dict,
    *,
    allow_dir: bool = True,
    max_bytes: int = 256_000_000,
):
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
                "input_limits": {
                    "snapshot": {
                        "allow_dir": allow_dir,
                        "max_bytes": max_bytes,
                        "max_entries": 65_536,
                    }
                },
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
    events = [
        json.loads(line)
        for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()
    ]
    return proc, job, events


def test_manifest_and_missing_env_preflight(tmp_path):
    assert MANIFEST["id"] == "ramses"
    assert MANIFEST["env"] == "cgm"
    assert MANIFEST["native_fallback"] == "ramses"
    assert MANIFEST["upstream"]["package"] == "osyris"
    assert MANIFEST["upstream"]["import"] == "osyris"
    assert MANIFEST["inputs"][0]["input_kind"] == "directory"
    assert MANIFEST["inputs"][0]["accepts_directory"] is True
    assert DEMO.is_dir()
    assert (DEMO / "info_00001.txt").is_file()
    assert (DEMO / "amr_00001.out00001").is_file()
    assert (DEMO / "hydro_00001.out00001").is_file()

    (tmp_path / "osyris.py").write_text("raise ImportError('blocked osyris')\n", encoding="utf-8")
    (tmp_path / "yt.py").write_text("raise ImportError('blocked yt')\n", encoding="utf-8")

    for reader, must_mention in (
        ("auto", ("cgm", "osyris", "yt")),
        ("osyris", ("cgm", "osyris")),
        ("yt", ("cgm", "yt")),
    ):
        code = (
            f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
            f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
            "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            f"m.compute({str(DEMO)!r}, {_defaults(reader=reader, figure=False)!r})"
        )
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
        assert proc.returncode != 0
        for tok in must_mention:
            assert tok in proc.stderr, f"reader={reader} missing {tok!r} in stderr: {proc.stderr}"


def test_invalid_directory_inputs_rejected_cleanly(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("neither osyris nor yt installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    # 1. File instead of directory
    not_a_dir = tmp_path / "info_00001.txt"
    not_a_dir.write_text("ncpu = 1\n", encoding="utf-8")
    sub_file = tmp_path / "case_file"
    sub_file.mkdir()
    proc, _, ev = _run_job(py, sub_file, {"snapshot": str(not_a_dir)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "output_XXXXX directory" in ev[-1]["error"]

    # 2. Empty directory (missing info_XXXXX.txt)
    empty_dir = tmp_path / "output_00002"
    empty_dir.mkdir()
    sub_empty = tmp_path / "case_empty"
    sub_empty.mkdir()
    proc, _, ev = _run_job(py, sub_empty, {"snapshot": str(empty_dir)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "info_XXXXX.txt" in ev[-1]["error"]

    # 3. Missing amr_XXXXX.out*
    no_amr = tmp_path / "output_00003"
    no_amr.mkdir()
    (no_amr / "info_00003.txt").write_text("ncpu = 1\nndim = 3\nlevelmin = 3\nlevelmax = 3\n", encoding="utf-8")
    sub_no_amr = tmp_path / "case_no_amr"
    sub_no_amr.mkdir()
    proc, _, ev = _run_job(py, sub_no_amr, {"snapshot": str(no_amr)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "amr_00003.out*" in ev[-1]["error"]

    # 4. Missing hydro_XXXXX.out* and part_XXXXX.out*
    no_hydro = tmp_path / "output_00004"
    no_hydro.mkdir()
    (no_hydro / "info_00004.txt").write_text("ncpu = 1\nndim = 3\nlevelmin = 3\nlevelmax = 3\n", encoding="utf-8")
    (no_hydro / "amr_00004.out00001").write_bytes(b"AMR")
    sub_no_hydro = tmp_path / "case_no_hydro"
    sub_no_hydro.mkdir()
    proc, _, ev = _run_job(py, sub_no_hydro, {"snapshot": str(no_hydro)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "hydro_00004.out*" in ev[-1]["error"]

    # 5. info_XXXXX.txt missing required RAMSES metadata
    bad_info = tmp_path / "output_00005"
    bad_info.mkdir()
    (bad_info / "info_00005.txt").write_text("boxlen = 1.0\n", encoding="utf-8")
    (bad_info / "amr_00005.out00001").write_bytes(b"AMR")
    (bad_info / "hydro_00005.out00001").write_bytes(b"HYDRO")
    sub_bad_info = tmp_path / "case_bad_info"
    sub_bad_info.mkdir()
    proc, _, ev = _run_job(py, sub_bad_info, {"snapshot": str(bad_info)}, _defaults(figure=False))
    assert proc.returncode == 1
    assert "missing required RAMSES metadata" in ev[-1]["error"]


def test_runtime_confinement_rejects_disallowed_dir_and_escaping_symlink(tmp_path):
    # Without allow_dir=True, runtime rejects directory input
    sub1 = tmp_path / "no_allow"
    sub1.mkdir()
    proc, _, ev = _run_job(
        sys.executable, sub1, {"snapshot": str(DEMO)}, _defaults(figure=False), allow_dir=False
    )
    assert proc.returncode == 1
    assert "does not accept directories" in ev[-1]["error"]

    # Escaping symlink inside directory is rejected by _copy_dir_confined
    if hasattr(os, "symlink"):
        outside = tmp_path / "secret.txt"
        outside.write_text("top-secret", encoding="utf-8")
        bad_dir = tmp_path / "output_00009"
        shutil.copytree(DEMO, bad_dir)
        (bad_dir / "leak.txt").symlink_to(outside)
        sub2 = tmp_path / "esc"
        sub2.mkdir()
        proc2, _, ev2 = _run_job(
            sys.executable, sub2, {"snapshot": str(bad_dir)}, _defaults(figure=False), allow_dir=True
        )
        assert proc2.returncode == 1
        assert "escapes" in ev2[-1]["error"]


def test_real_upstream_execution_and_run_py_parity(tmp_path):
    py = _upstream_python()
    if py is None:
        pytest.skip("neither osyris nor yt installed and CGS_TEST_ENVS_ROOT cgm env unavailable")

    proc, job, ev = _run_job(py, tmp_path, {"snapshot": str(DEMO)}, _defaults(figure=True))
    assert proc.returncode == 0, proc.stdout + proc.stderr
    eng = [e for e in ev if e["t"] == "engine"]
    assert eng and eng[0]["package"] in ("osyris", "yt")

    prov = json.loads((job / "provenance.json").read_text(encoding="utf-8"))
    assert prov["inputs"]["snapshot"]["kind"] == "directory"
    assert len(prov["inputs"]["snapshot"]["sha256"]) == 64
    assert (job / "inputs" / "snapshot__output_00001" / "info_00001.txt").is_file()

    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine_package"] in ("osyris", "yt")
    assert res["nout"] == 1
    assert res["levelmin"] == 3
    assert res["levelmax"] == 3
    assert res["n_cells"] == 512
    assert res["redshift"] == pytest.approx(1.0, rel=1e-6)
    assert res["box_size_kpc"] == pytest.approx(80.0, rel=1e-4)
    assert res["gas_mass_total_msun"] > 0.0
    expected_log_nh = float(
        np.median(np.log10(np.linspace(0.6, 1.8, 8) * 1.0e-26 * 0.76 / 1.67262192369e-24))
    )
    assert res["median_log_nh_cm3"] == pytest.approx(expected_log_nh, abs=1e-4)
    assert res["hot_gas_fraction"] == pytest.approx(0.5, rel=1e-5)
    assert res["cool_gas_fraction"] == pytest.approx(0.5, rel=1e-5)
    assert res["mean_metallicity"] == pytest.approx(0.5 * 0.0127, rel=1e-4)
    assert (job / "artifacts" / "amr_overview.png").is_file()

    # Spy check proving real upstream reader was called (not mocked/analytical fallback)
    pkg = res["engine_package"]
    if pkg == "osyris":
        spy_code = (
            "import importlib.util, osyris; "
            f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
            "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            "calls = []; orig = osyris.RamsesDataset; "
            "osyris.RamsesDataset = lambda *a, **k: (calls.append(a[0]), orig(*a, **k))[1]; "
            f"m.compute({str(DEMO)!r}, {_defaults(reader='osyris', figure=False)!r}, log=lambda _: None); "
            "assert calls == [1], calls"
        )
    else:
        spy_code = (
            "import importlib.util, yt; "
            f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
            "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            "calls = []; orig = yt.load; "
            "yt.load = lambda *a, **k: (calls.append(a[0]), orig(*a, **k))[1]; "
            f"m.compute({str(DEMO)!r}, {_defaults(reader='yt', figure=False)!r}, log=lambda _: None); "
            "assert len(calls) == 1 and 'info_00001.txt' in calls[0], calls"
        )
    spy_proc = subprocess.run([str(py), "-I", "-c", spy_code], capture_output=True, text=True, timeout=120)
    assert spy_proc.returncode == 0, spy_proc.stderr

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_osyris_staging_and_auto_fallback_to_yt(tmp_path):
    py = _upstream_python()
    if py is None or not _has_pkg(py, "yt"):
        pytest.skip("yt not installed for fallback verification")

    # 1. If osyris is also installed, check osyris vs yt consistency; otherwise test osyris staging contract
    if _has_pkg(py, "osyris"):
        sub_o = tmp_path / "osyris_run"
        sub_y = tmp_path / "yt_run"
        sub_o.mkdir()
        sub_y.mkdir()
        proc_o, job_o, _ = _run_job(py, sub_o, {"snapshot": str(DEMO)}, _defaults(reader="osyris", figure=False))
        proc_y, job_y, _ = _run_job(py, sub_y, {"snapshot": str(DEMO)}, _defaults(reader="yt", figure=False))
        assert proc_o.returncode == 0, proc_o.stdout + proc_o.stderr
        assert proc_y.returncode == 0, proc_y.stdout + proc_y.stderr
        res_o = json.loads((job_o / "artifacts" / "results.json").read_text(encoding="utf-8"))
        res_y = json.loads((job_y / "artifacts" / "results.json").read_text(encoding="utf-8"))
        assert res_o["engine_package"] == "osyris"
        assert res_y["engine_package"] == "yt"
        assert res_o["n_cells"] == res_y["n_cells"] == 512
        assert res_o["redshift"] == pytest.approx(res_y["redshift"], rel=1e-6)
        assert res_o["box_size_kpc"] == pytest.approx(res_y["box_size_kpc"], rel=1e-4)
        assert res_o["gas_mass_total_msun"] == pytest.approx(res_y["gas_mass_total_msun"], rel=1e-3)
        assert res_o["median_log_nh_cm3"] == pytest.approx(res_y["median_log_nh_cm3"], abs=1e-4)
        assert res_o["median_log_t_k"] == pytest.approx(res_y["median_log_t_k"], abs=5e-4)
        assert res_o["hot_gas_fraction"] == pytest.approx(res_y["hot_gas_fraction"], rel=1e-4)
        assert res_o["cool_gas_fraction"] == pytest.approx(res_y["cool_gas_fraction"], rel=1e-4)
        assert res_o["mean_metallicity"] == pytest.approx(res_y["mean_metallicity"], rel=1e-4)
    else:
        # Exercise osyris staging (snapshot__output_00001 -> output_00001) and auto fallback to yt
        stub_dir = tmp_path / "stub_osyris"
        stub_dir.mkdir()
        (stub_dir / "osyris.py").write_text(
            "from pathlib import Path\n"
            "import numpy as np\n"
            "__version__ = '3.2.1-stub'\n"
            "class _Arr:\n"
            "    def __init__(self, vals): self.values = np.asarray(vals, dtype=float)\n"
            "    def to(self, _u): return self\n"
            "class _Ds:\n"
            "    def __init__(self, nout, path=''):\n"
            "        self.expected = Path(path) / f'output_{nout:05d}'\n"
            "        assert self.expected.is_dir(), f'missing staged dir {self.expected}'\n"
            "        assert (self.expected / 'info_00001.txt').is_file()\n"
            "        self.meta = {'ncpu': 1, 'ndim': 3, 'levelmin': 3, 'levelmax': 3, 'aexp': 0.5, 'boxlen': 1.0, 'unit_l': 2.468542065193093e23, 'nparticles': 0}\n"
            "    def load(self, verbose=False):\n"
            "        return {\n"
            "            'mesh': {\n"
            "                'density': _Arr([1.2e-26, 1.2e-26]),\n"
            "                'mass': _Arr([4.5e10, 4.5e10]),\n"
            "                'pressure': _Arr([1.2e-26 * 5e4 * 1.380649e-16 / 1.67262192369e-24, 1.2e-26 * 2e5 * 1.380649e-16 / 1.67262192369e-24]),\n"
            "                'metallicity': _Arr([0.00635, 0.00635]),\n"
            "            }\n"
            "        }\n"
            "def RamsesDataset(nout, path=''): return _Ds(nout, path=path)\n",
            encoding="utf-8",
        )
        prefixed_copy = tmp_path / "snapshot__output_00001"
        shutil.copytree(DEMO, prefixed_copy)
        code = (
            f"import json, sys; sys.path.insert(0, {str(stub_dir)!r}); "
            f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
            "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            f"res = m.compute({str(prefixed_copy)!r}, {_defaults(reader='osyris', figure=False)!r}, log=lambda _: None); "
            "print(json.dumps(res))"
        )
        proc = subprocess.run([str(py), "-c", code], capture_output=True, text=True, timeout=60)
        assert proc.returncode == 0, proc.stderr
        res_stub = json.loads(proc.stdout)
        assert res_stub["engine_package"] == "osyris"
        assert res_stub["n_cells"] == 2
        assert res_stub["hot_gas_fraction"] == pytest.approx(0.5)

    # 2. Force osyris failure in reader="auto" -> must fall back cleanly to yt
    fail_stub = tmp_path / "fail_osyris"
    fail_stub.mkdir()
    (fail_stub / "osyris.py").write_text(
        "__version__ = '3.2.1-broken'\n"
        "def RamsesDataset(nout, path=''): raise RuntimeError('legacy descriptor')\n",
        encoding="utf-8",
    )
    code_fb = (
        f"import json, sys; sys.path.insert(0, {str(fail_stub)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"res = m.compute({str(DEMO)!r}, {_defaults(reader='auto', figure=False)!r}, log=lambda _: None); "
        "print(json.dumps(res))"
    )
    proc_fb = subprocess.run([str(py), "-c", code_fb], capture_output=True, text=True, timeout=120)
    assert proc_fb.returncode == 0, proc_fb.stderr
    res_fb = json.loads(proc_fb.stdout)
    assert res_fb["engine_package"] == "yt"
    assert res_fb["n_cells"] == 512
    assert any("osyris fallback to yt" in w for w in res_fb["warnings"])


def test_projection_bounds_mass_conservation_and_nh_abundance(tmp_path):
    spec = importlib.util.spec_from_file_location("ramses_adapter", LAB_DIR / "adapter.py")
    adapter = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(adapter)

    # 1. Refined AMR footprint projection conserves mass and spreads coarse cells across pixels
    pos_kpc = np.array([
        [20.0, 20.0, 40.0],  # coarse cell covering [0, 40] x [0, 40]
        [45.0, 5.0, 40.0],   # fine cell covering [40, 50] x [0, 10]
        [75.0, 75.0, 40.0],  # fine cell covering [70, 80] x [70, 80]
    ])
    dx_kpc = np.array([40.0, 10.0, 10.0])
    mass_msun = np.array([16.0, 2.0, 4.0])
    sigma, xedges, yedges = adapter._project_surface_density(
        pos_kpc, dx_kpc, mass_msun, 0, 1, domain_bounds_kpc=((0.0, 80.0), (0.0, 80.0), (0.0, 80.0))
    )
    assert xedges[0] == pytest.approx(0.0)
    assert xedges[-1] == pytest.approx(80.0)
    assert yedges[0] == pytest.approx(0.0)
    assert yedges[-1] == pytest.approx(80.0)
    px = float(xedges[1] - xedges[0])
    py = float(yedges[1] - yedges[0])
    assert px == pytest.approx(10.0)
    assert py == pytest.approx(10.0)
    assert float(np.sum(sigma) * px * py) == pytest.approx(float(np.sum(mass_msun)), rel=1e-12)
    # Coarse cell (mass 16 over 4x4=16 pixels of 10x10 kpc) -> 0.01 Msun/kpc^2 per pixel
    assert np.allclose(sigma[:4, :4], 16.0 / 1600.0)
    assert sigma[4, 0] == pytest.approx(2.0 / 100.0)
    assert sigma[7, 7] == pytest.approx(4.0 / 100.0)

    # 2. Upstream DEMO projection bounds (0..80 kpc) and mass conservation for available readers
    py = _upstream_python()
    if py is not None:
        readers = [r for r in ("osyris", "yt") if _has_pkg(py, r)]
        for reader in readers:
            code = (
                f"import json, importlib.util, numpy as np; "
                f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
                "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
                f"res = m.compute({str(DEMO)!r}, {_defaults(reader=reader, figure=False)!r}, log=lambda _: None); "
                f"pos, dx, mass, nh, temp, dom = m._load_plot_arrays({str(DEMO)!r}, {_defaults(reader=reader)!r}, {reader!r}); "
                "sig, xe, ye = m._project_surface_density(pos, dx, mass, 0, 1, domain_bounds_kpc=dom); "
                "proj_mass = float(np.sum(sig) * (xe[1] - xe[0]) * (ye[1] - ye[0])); "
                "print(json.dumps({"
                "'x0': float(xe[0]), 'x1': float(xe[-1]), 'y0': float(ye[0]), 'y1': float(ye[-1]), "
                "'proj_mass': proj_mass, 'total_mass': float(np.sum(mass)), "
                "'med_log_nh_plot': float(np.median(np.log10(nh))), 'med_log_nh_res': res['median_log_nh_cm3']"
                "}))"
            )
            proc = subprocess.run([str(py), "-I", "-c", code], capture_output=True, text=True, timeout=120)
            assert proc.returncode == 0, proc.stderr
            out = json.loads(proc.stdout)
            assert out["x0"] == pytest.approx(0.0, abs=1e-6)
            assert out["x1"] == pytest.approx(80.0, rel=1e-4)
            assert out["y0"] == pytest.approx(0.0, abs=1e-6)
            assert out["y1"] == pytest.approx(80.0, rel=1e-4)
            assert out["proj_mass"] == pytest.approx(out["total_mass"], rel=1e-10)
            assert out["med_log_nh_plot"] == pytest.approx(out["med_log_nh_res"], abs=1e-6)

    # 3. Reader-provided H_fraction and _load_plot_arrays dx->mass fallback
    stub_dir = tmp_path / "stub_xh_osyris"
    stub_dir.mkdir()
    (stub_dir / "osyris.py").write_text(
        "import numpy as np\n"
        "__version__ = '3.2.1-xh'\n"
        "class _Arr:\n"
        "    def __init__(self, vals): self.values = np.asarray(vals, dtype=float)\n"
        "    def __len__(self): return len(self.values)\n"
        "    def to(self, _u): return self\n"
        "class _Pos:\n"
        "    def __init__(self, x, y, z): self.x, self.y, self.z = _Arr(x), _Arr(y), _Arr(z)\n"
        "class _Ds:\n"
        "    def __init__(self, nout, path=''):\n"
        "        self.meta = {'ncpu': 1, 'ndim': 3, 'levelmin': 3, 'levelmax': 3, 'aexp': 0.5, 'boxlen': 1.0, 'unit_l': 2.468542065193093e23}\n"
        "    def load(self, verbose=False):\n"
        "        return {\n"
        "            'mesh': {\n"
        "                'position': _Pos([5.0, 15.0], [5.0, 15.0], [5.0, 15.0]),\n"
        "                'dx': _Arr([3.085677581491367e22, 3.085677581491367e22]),\n"
        "                'density': _Arr([1.0e-26, 1.0e-26]),\n"
        "                'H_fraction': _Arr([0.70, 0.70]),\n"
        "                'temperature': _Arr([5.0e4, 2.0e5]),\n"
        "            }\n"
        "        }\n"
        "def RamsesDataset(nout, path=''): return _Ds(nout, path=path)\n",
        encoding="utf-8",
    )
    stub_code = (
        f"import json, sys, importlib.util, numpy as np; sys.path.insert(0, {str(stub_dir)!r}); "
        f"s = importlib.util.spec_from_file_location('ad', {str(LAB_DIR / 'adapter.py')!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"res = m.compute({str(DEMO)!r}, {_defaults(reader='osyris', figure=False)!r}, log=lambda _: None); "
        f"pos, dx, mass, nh, temp, dom = m._load_plot_arrays({str(DEMO)!r}, {_defaults(reader='osyris')!r}, 'osyris'); "
        "print(json.dumps({'res_nh': res['median_log_nh_cm3'], 'plot_nh': float(np.median(np.log10(nh))), 'mass': float(mass[0])}))"
    )
    proc_stub = subprocess.run([sys.executable, "-c", stub_code], capture_output=True, text=True, timeout=60)
    assert proc_stub.returncode == 0, proc_stub.stderr
    out_stub = json.loads(proc_stub.stdout)
    expected_xh70 = float(np.log10(1.0e-26 * 0.70 / 1.67262192369e-24))
    assert out_stub["res_nh"] == pytest.approx(expected_xh70, abs=1e-6)
    assert out_stub["plot_nh"] == pytest.approx(expected_xh70, abs=1e-6)
    assert out_stub["mass"] > 0.0
