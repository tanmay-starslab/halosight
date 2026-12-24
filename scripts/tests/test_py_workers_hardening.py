"""Cycle 2 hardening tests for Python upstream workers and backend probe (#2011).

Covers:
  1. Stdout isolation (redirect_stdout(sys.stderr)) when upstream packages print on import or execution.
  2. Strict RFC 8259 JSON emission (allow_nan=False) and NaN/Inf/overflow sanitization.
  3. Package name vs PyPI mismatches across cgs_backends_probe.py, upstream_rt_worker.py, and upstream_sed_worker.py.
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import textwrap
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def _reject_nonfinite(token: str) -> Any:
    raise AssertionError(f"Non-standard JSON constant emitted: {token!r}")


def _strict_loads(raw: str) -> Any:
    text = raw.strip()
    assert text, "Expected non-empty JSON output"
    data = json.loads(text, parse_constant=_reject_nonfinite)
    json.dumps(data, allow_nan=False)
    return data


def _run_with_pythonpath_stubs(
    script_name: str,
    args: list[str],
    payload: dict[str, Any] | None,
    stubs: dict[str, str],
    tmp_path: Path,
) -> subprocess.CompletedProcess[str]:
    stub_dir = tmp_path / "stubs"
    stub_dir.mkdir(parents=True, exist_ok=True)
    for rel_path, content in stubs.items():
        target = stub_dir / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(textwrap.dedent(content), encoding="utf-8")

    env = dict(os.environ)
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{stub_dir}{os.pathsep}{existing_pp}" if existing_pp else str(stub_dir)
    stdin_text = json.dumps(payload) if payload is not None else ""
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / script_name), *args],
        input=stdin_text,
        text=True,
        capture_output=True,
        env=env,
        timeout=600,
        check=False,
    )


# ---------------------------------------------------------------------------
# 1. Stdout isolation + NaN/Inf sanitization across all 8/7 affected workers
# ---------------------------------------------------------------------------


def test_wave3d_worker_isolates_stdout_and_sanitizes_nan(tmp_path: Path) -> None:
    stubs = {
        "yt.py": """
            import numpy as np
            print("CHATTY_YT_IMPORT")
            __version__ = "4.4.0-stub"
            def set_log_level(_lvl):
                print("CHATTY_YT_SET_LOG")
            class _Arr:
                def __init__(self, vals):
                    self._vals = np.asarray(vals, dtype=float)
                    self.value = self._vals
                def in_units(self, _u):
                    return self
                def __sub__(self, other):
                    ov = other._vals if isinstance(other, _Arr) else np.asarray(other, dtype=float)
                    return _Arr(self._vals - ov)
                def __len__(self):
                    return len(self._vals)
                def __getitem__(self, idx):
                    return self._vals[idx]
                def __array__(self, dtype=None):
                    return np.asarray(self._vals, dtype=dtype or float)
            class _Ray:
                def __init__(self):
                    self.start_point = _Arr([0.0, 0.0, 0.0])
                    self.end_point = _Arr([100.0, 0.0, 0.0])
                def __getitem__(self, key):
                    if key == ("gas", "dl"):
                        return _Arr([1.0e21, 1.0e21, float("nan")])
                    if key == ("gas", "density"):
                        return _Arr([1.0e-26, float("nan"), 2.0e-26])
                    if key == ("gas", "temperature"):
                        return _Arr([1.0e5, float("nan"), float("inf")])
                    if key == "t":
                        return _Arr([0.0, 0.5, 1.0])
                    raise KeyError(key)
            class _Dataset:
                domain_left_edge = np.array([0.0, 0.0, 0.0])
                domain_right_edge = np.array([100.0, 100.0, 100.0])
                domain_width = np.array([100.0, 100.0, 100.0])
                domain_dimensions = [4, 4, 4]
                derived_field_list = [("gas", "dl"), ("gas", "density"), ("gas", "temperature"), ("gas", "H_p0_number_density")]
                field_list = [("gas", "H_p0_number_density")]
                def ray(self, _p0, _p1):
                    print("CHATTY_YT_RAY")
                    return _Ray()
            def load_uniform_grid(*_a, **_kw):
                print("CHATTY_YT_LOAD_GRID")
                return _Dataset()
        """,
        "trident.py": """
            import numpy as np
            print("CHATTY_TRIDENT_IMPORT")
            __version__ = "1.3.0-stub"
            class LineDatabase:
                def __init__(self, *_a, **_kw): pass
                def add_line(self, *_a, **kw): print("ADDED", kw["identifier"])
                def select_lines(self, *_a, **_kw): return []
            def make_simple_ray(*_a, **_kw):
                print("CHATTY_TRIDENT_RAY")
                return object()
            class SpectrumGenerator:
                def __init__(self, *_a, **_kw):
                    self.lambda_field = np.array([1215.0, float("nan"), 1216.0])
                    self.flux_field = np.array([1.0, float("nan"), 0.5])
                    self.tau_field = np.array([0.0, float("inf"), 0.7])
                def make_spectrum(self, *_a, **_kw):
                    print("CHATTY_TRIDENT_SPECTRUM")
                def apply_lsf(self, *_a, **_kw): pass
                def add_gaussian_noise(self, *_a, **_kw): pass
        """,
    }
    # Probe mode
    proc_probe = _run_with_pythonpath_stubs(
        "upstream_wave3d_worker.py", ["--mode", "probe", "--toolkit", "trident-yt"], {}, stubs, tmp_path
    )
    assert proc_probe.returncode == 0, proc_probe.stderr
    assert "CHATTY_YT_IMPORT" not in proc_probe.stdout
    assert "CHATTY_YT_IMPORT" in proc_probe.stderr
    probe_data = _strict_loads(proc_probe.stdout)
    assert probe_data["upstream_available"] is True

    # Run mode with chatty yt+trident and NaN/Inf fields
    proc_run = _run_with_pythonpath_stubs(
        "upstream_wave3d_worker.py",
        ["--mode", "run", "--toolkit", "trident-yt"],
        {"params": {"ions": ["H I"]}},
        stubs,
        tmp_path,
    )
    assert proc_run.returncode == 0, proc_run.stderr
    assert "CHATTY_" not in proc_run.stdout
    assert "CHATTY_YT_RAY" in proc_run.stderr
    assert "CHATTY_TRIDENT_SPECTRUM" in proc_run.stderr
    run_data = _strict_loads(proc_run.stdout)
    assert run_data["engine_mode"] == "upstream"
    assert run_data["result"]["mean_temperature_k"] is not None
    assert run_data["result"]["spectrum"]["max_tau"] == pytest.approx(0.7)

    # Mg II 2796 is added when the line list lacks it, and not a second time when the list has it.
    for found, added in (("[]", True), ("[object()]", False)):
        stubs["trident.py"] = stubs["trident.py"].replace("return []", f"return {found}")
        proc = _run_with_pythonpath_stubs(
            "upstream_wave3d_worker.py",
            ["--mode", "run", "--toolkit", "trident-yt"],
            {"params": {"ions": ["Mg II"]}},
            stubs,
            tmp_path,
        )
        assert proc.returncode == 0, proc.stderr
        assert ("ADDED Mg II 2796" in proc.stderr) is added, proc.stderr


def test_radex_worker_isolates_stdout_and_sanitizes_nan(tmp_path: Path) -> None:
    stubs = {
        "pythonradex/__init__.py": """
            print("CHATTY_PYTHONRADEX_IMPORT")
            __version__ = "2.0.0-stub"
        """,
        "pythonradex/helpers.py": """
            def B_nu(nu, T):
                return 1e-12
        """,
        "pythonradex/radiative_transfer.py": """
            print("CHATTY_RADEX_RT_IMPORT")
            class _Level:
                def __init__(self, idx, g, E):
                    self.index = idx
                    self.g = g
                    self.E = E
            class _Trans:
                def __init__(self, idx, nu0, a21, up, low):
                    self.nu0 = nu0
                    self.A21 = a21
                    self.up = up
                    self.low = low
            class Source:
                def __init__(self, **_kw):
                    print("CHATTY_RADEX_SOURCE_INIT")
                    levels = [_Level(i, 2 * i + 1, i * 5.5 * 1.380649e-23) for i in range(4)]
                    rad = [
                        _Trans(0, 115.27e9, 7.2e-8, levels[1], levels[0]),
                        _Trans(1, 230.54e9, 6.9e-7, levels[2], levels[1]),
                        _Trans(2, 345.80e9, 2.5e-6, levels[3], levels[2]),
                    ]
                    self.emitting_molecule = type("Mol", (), {"coll_transitions": {"H2": []}, "rad_transitions": rad})()
                def update_parameters(self, **_kw): pass
                def solve_radiative_transfer(self):
                    print("CHATTY_RADEX_SOLVE")
                    self.level_pop = [0.6, 0.3, float("nan"), 0.1]
                    self.tau_nu0_individual_transitions = [0.5, float("inf"), float("nan")]
                    self.Tex = [15.0, float("nan"), 20.0]
        """,
    }
    proc = _run_with_pythonpath_stubs(
        "upstream_radex_worker.py",
        ["--mode", "run"],
        {"molecule": "co", "geometry": "lvg", "t_kin_k": 50.0, "log_n_h2": 3.5, "log_col_density": 17.0},
        stubs,
        tmp_path,
    )
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_" not in proc.stdout
    assert "CHATTY_PYTHONRADEX_IMPORT" in proc.stderr
    assert "CHATTY_RADEX_SOLVE" in proc.stderr
    data = _strict_loads(proc.stdout)
    assert data["engine_mode"] == "upstream"
    assert len(data["transitions"]) == 3


def test_phoebe_worker_isolates_stdout_and_sanitizes_nan(tmp_path: Path) -> None:
    stubs = {
        "phoebe.py": """
            import numpy as np
            print("CHATTY_PHOEBE_IMPORT")
            __version__ = "2.5.9-stub"
            class _Bundle:
                def __init__(self): self.times = None
                def set_value(self, *_a, **_kw): pass
                def add_dataset(self, *_a, compute_times=None, **_kw): self.times = compute_times
                def run_compute(self, **_kw): print("CHATTY_PHOEBE_COMPUTE")
                def get_value(self, q):
                    n = len(self.times)
                    if q.startswith("fluxes@"):
                        arr = np.ones(n, dtype=float)
                        arr[0] = float("nan")
                        arr[-1] = float("inf")
                        return arr
                    if q.startswith("rvs@primary"):
                        arr = np.zeros(n, dtype=float)
                        arr[1] = float("nan")
                        return arr
                    arr = np.zeros(n, dtype=float)
                    arr[2] = float("-inf")
                    return arr
            def default_binary(**_kw):
                print("CHATTY_PHOEBE_BUNDLE")
                return _Bundle()
        """,
    }
    payload = {
        "config": {
            "morphology": "detached", "passband": "kepler", "period_days": 2.0,
            "mass_ratio_q": 0.8, "inclination_deg": 88.0, "eccentricity": 0.0,
            "omega_deg": 90.0, "gamma_kms": 0.0, "teff1_k": 6000.0, "teff2_k": 5500.0,
            "ld1_u1": 0.3, "ld1_u2": 0.2, "ld2_u1": 0.3, "ld2_u2": 0.2,
            "albedo1": 0.5, "albedo2": 0.5, "third_light": 0.0,
        },
        "roche": {"r1_eff_rsun": 1.2, "r2_eff_rsun": 1.0, "fillout_factor": 0.0},
        "derived": {"semi_major_axis_rsun": 10.0, "secondary_eclipse_phase": 0.5},
        "phases": [-0.5, -0.25, 0.0, 0.25, 0.5],
    }
    proc = _run_with_pythonpath_stubs("upstream_phoebe_worker.py", ["--mode", "run"], payload, stubs, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_" not in proc.stdout
    assert "CHATTY_PHOEBE_IMPORT" in proc.stderr
    assert "CHATTY_PHOEBE_COMPUTE" in proc.stderr
    data = _strict_loads(proc.stdout)
    assert data["engine_mode"] == "upstream"
    assert data["engine_used"] == "upstream_phoebe"
    assert all(isinstance(v, float) for v in data["flux_norm"])
    assert all(isinstance(v, float) for v in data["rv1_kms"])
    assert all(isinstance(v, float) for v in data["rv2_kms"])


def test_mesa_worker_isolates_stdout_and_prevents_pow10_overflow(tmp_path: Path) -> None:
    stubs = {
        "mesa_reader.py": """
            print("CHATTY_MESA_IMPORT")
            class MesaData:
                def __init__(self, _path):
                    print("CHATTY_MESA_PARSE")
                    self.bulk_names = ["model_number", "star_age", "star_mass", "log_L", "log_Teff", "log_R"]
                    self._cols = {
                        "model_number": [1, 2],
                        "star_age": [1e6, float("nan")],
                        "star_mass": [1.0, 1.0],
                        "log_L": [0.0, float("inf")],
                        "log_Teff": [3.76, 400.0],
                        "log_R": [0.0, 500.0],
                    }
                def data(self, name):
                    return self._cols[name]
        """,
    }
    proc = _run_with_pythonpath_stubs(
        "upstream_mesa_worker.py",
        [],
        {"filename": "history.data", "content": "1 2\nlog_L log_Teff\n0.0 3.76\n"},
        stubs,
        tmp_path,
    )
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_" not in proc.stdout
    assert "CHATTY_MESA_IMPORT" in proc.stderr
    assert "CHATTY_MESA_PARSE" in proc.stderr
    data = _strict_loads(proc.stdout)
    assert data["kind"] == "mesa_history"
    assert np.isfinite(data["summary"]["max_radius_rsun"])


def test_ppxf_worker_isolates_stdout_and_sanitizes_nan(tmp_path: Path) -> None:
    stubs = {
        "ppxf/__init__.py": """
            print("CHATTY_PPXF_IMPORT")
            __version__ = "9.1.0-stub"
        """,
        "ppxf/ppxf_util.py": """
            import numpy as np
            def log_rebin(lam, spec, velscale=65.0):
                print("CHATTY_PPXF_LOG_REBIN")
                ln_lam = np.linspace(np.log(lam[0]), np.log(lam[-1]), len(spec))
                return np.asarray(spec, dtype=float), ln_lam, float(velscale)
            def emission_lines(_ln, _range, _fwhm):
                return np.empty((0, 0)), np.array([]), np.array([])
        """,
        "ppxf/ppxf.py": """
            import numpy as np
            class ppxf:
                def __init__(self, templates, galaxy, noise, velscale, start, **_kw):
                    print("CHATTY_PPXF_SOLVE")
                    n = len(galaxy)
                    self.chi2 = float("nan")
                    self.sol = np.array([10.0, float("nan"), 0.0, 0.0])
                    self.error = np.array([float("inf"), 1.0, 0.0, 0.0])
                    self.bestfit = np.where(np.arange(n) == 0, float("nan"), galaxy)
                    self.gas_bestfit = None
                    self.weights = np.array([1.0, float("nan"), 0.5])
                    self.nfev = 5
                    self.status = 1
        """,
    }
    wave = np.linspace(4000.0, 5000.0, 40).tolist()
    payload = {
        "wavelength_a": wave,
        "flux": [1.0] * 40,
        "flux_err": [0.1] * 40,
        "fit_gas": False,
    }
    proc = _run_with_pythonpath_stubs("upstream_ppxf_worker.py", [], payload, stubs, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_" not in proc.stdout
    assert "CHATTY_PPXF_IMPORT" in proc.stderr
    assert "CHATTY_PPXF_LOG_REBIN" in proc.stderr
    assert "CHATTY_PPXF_SOLVE" in proc.stderr
    data = _strict_loads(proc.stdout)
    assert data["engine_mode"] == "upstream"
    assert all(isinstance(v, float) for v in data["best_fit"])


def test_lenstronomy_worker_isolates_stdout_and_sanitizes_uploads_and_run(tmp_path: Path) -> None:
    # 1. CSV upload with NaN coordinate row and NaN optional fields
    csv_text = "label,x_arcsec,y_arcsec,flux_ratio,time_delay_days\nA,-1.2,0.5,nan,inf\nB,nan,0.3,1.0,5.0\n"
    proc_csv = _run_with_pythonpath_stubs(
        "upstream_lenstronomy_worker.py",
        ["--mode", "load-data"],
        {"filename": "obs.csv", "content_base64": base64.b64encode(csv_text.encode()).decode()},
        {},
        tmp_path,
    )
    assert proc_csv.returncode == 0, proc_csv.stderr
    csv_data = _strict_loads(proc_csv.stdout)
    assert len(csv_data["observed_images"]) == 1
    assert "flux_ratio" not in csv_data["observed_images"][0]
    assert "time_delay_days" not in csv_data["observed_images"][0]

    # 2. JSON upload rejects non-finite coordinates
    json_bad = json.dumps({"images": [{"x_arcsec": 1e400, "y_arcsec": 0.1}]})
    # Build raw text with NaN literal directly since json.dumps(1e400) emits Infinity
    proc_json = _run_with_pythonpath_stubs(
        "upstream_lenstronomy_worker.py",
        ["--mode", "load-data"],
        {"filename": "obs.json", "content_base64": base64.b64encode(b'{"images":[{"x_arcsec":NaN,"y_arcsec":0.1}]}').decode()},
        {},
        tmp_path,
    )
    assert proc_json.returncode != 0
    assert json_bad  # keep static lint happy

    # 3. Chatty lenstronomy import + NaN scalars in run mode
    stubs = {
        "lenstronomy/__init__.py": """
            print("CHATTY_LENSTRONOMY_IMPORT")
            __version__ = "1.11.0-stub"
        """,
        "lenstronomy/Cosmo/__init__.py": "",
        "lenstronomy/Cosmo/lens_cosmo.py": """
            class LensCosmo:
                def __init__(self, **_kw):
                    self.ddt = float("nan")
                    self.sigma_crit = float("inf")
                def nfw_physical2angle(self, **_kw):
                    return float("nan"), float("inf")
        """,
        "lenstronomy/LensModel/__init__.py": "",
        "lenstronomy/LensModel/lens_model.py": """
            import numpy as np
            class LensModel:
                def __init__(self, **_kw): pass
                def ray_shooting(self, x, y, _kw): return np.asarray(x), np.asarray(y)
                def kappa(self, x, _y, _kw): return np.zeros_like(x)
                def gamma(self, x, _y, _kw): return np.zeros_like(x), np.zeros_like(x)
                def magnification(self, x, _y, _kw): return np.ones_like(x)
                def fermat_potential(self, x, _y, _kw, **_k): return np.zeros_like(x)
                def arrival_time(self, x, _y, _kw): return np.zeros_like(x)
                def alpha(self, x, _y, _kw): return np.zeros_like(x), np.zeros_like(x)
        """,
        "lenstronomy/LensModel/Solver/__init__.py": "",
        "lenstronomy/LensModel/Solver/lens_equation_solver.py": """
            import numpy as np
            class LensEquationSolver:
                def __init__(self, _lm): pass
                def image_position_from_source(self, *_a, **_kw): return np.array([1.0]), np.array([0.0])
        """,
        "lenstronomy/LightModel/__init__.py": "",
        "lenstronomy/LightModel/light_model.py": """
            import numpy as np
            class LightModel:
                def __init__(self, *_a, **_kw): pass
                def surface_brightness(self, x, _y, _kw): return np.ones_like(x)
        """,
        "lenstronomy/Util/__init__.py": "",
        "lenstronomy/Util/param_util.py": """
            def phi_q2_ellipticity(phi, q): return 0.0, 0.0
            def shear_polar2cartesian(phi, gamma): return 0.0, 0.0
        """,
    }
    run_payload = {
        "z_lens": 0.3, "z_source": 0.7, "h0_kms_mpc": 70.0, "omega_m": 0.3,
        "theta_e_arcsec": 1.2, "axis_ratio_q": 0.8, "lens_pa_deg": 0.0,
        "gamma_ext": 0.05, "gamma_ext_pa_deg": 0.0, "source_x_arcsec": 0.1,
        "source_y_arcsec": 0.1, "source_r_eff_arcsec": 0.2, "source_sersic_n": 1.0,
        "source_axis_ratio": 0.8, "source_pa_deg": 0.0, "fov_half_arcsec": 3.0, "grid_size": 16,
    }
    proc_run = _run_with_pythonpath_stubs("upstream_lenstronomy_worker.py", ["--mode", "run"], run_payload, stubs, tmp_path)
    assert proc_run.returncode == 0, proc_run.stderr
    assert "CHATTY_LENSTRONOMY_IMPORT" not in proc_run.stdout
    assert "CHATTY_LENSTRONOMY_IMPORT" in proc_run.stderr
    run_data = _strict_loads(proc_run.stdout)
    assert run_data["engine_mode"] == "upstream"


def test_rebound_worker_emits_strict_json_with_nan_upstream_fields(tmp_path: Path) -> None:
    stubs = {
        "rebound.py": """
            print("CHATTY_REBOUND_IMPORT")
            __version__ = "4.4.0-stub"
            class _Particle:
                def __init__(self, x=0.0, y=0.0, z=0.0):
                    self.x, self.y, self.z = x, y, z
            class _Orbit:
                a = float("nan")
                e = float("inf")
                inc = 0.1
                omega = float("nan")
                Omega = 0.0
            class Simulation:
                def __init__(self):
                    self.t = 0.0
                    self.steps_done = 10
                    self.particles = [_Particle(0.0, 0.0, 0.0), _Particle(float("nan"), 1.0, 0.0)]
                def add(self, **_kw): pass
                def move_to_com(self): pass
                def init_megno(self): pass
                def energy(self): return float("nan")
                def angular_momentum(self): return [0.0, 0.0, float("inf")]
                def megno(self): return float("nan")
                def orbits(self, **_kw): return [_Orbit()]
                def integrate(self, t, **_kw): self.t = t
        """,
    }
    payload = {
        "bodies": [{"mass": 1.0}, {"mass": 1e-3, "x": 1.0, "vy": 1.0}],
        "integrator": "whfast",
        "t_end_code": 6.28,
        "dt_code": 0.1,
        "n_samples": 4,
    }
    proc = _run_with_pythonpath_stubs("upstream_rebound_worker.py", [], payload, stubs, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_REBOUND_IMPORT" not in proc.stdout
    assert "CHATTY_REBOUND_IMPORT" in proc.stderr
    data = _strict_loads(proc.stdout)
    assert data["diagnostics"]["tracked_body_name"] == "Body 1"


def test_sed_worker_isolates_stdout_on_status_and_imports(tmp_path: Path) -> None:
    stubs = {
        "emcee.py": """
            print("CHATTY_EMCEE_IMPORT")
            __version__ = "3.1.4-stub"
        """,
        "prospector/__init__.py": """
            print("UNRELATED_PROSPECTOR_LINTER")
            __version__ = "1.10.0-linter"
        """,
    }
    proc = _run_with_pythonpath_stubs("upstream_sed_worker.py", ["--mode", "status"], None, stubs, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "CHATTY_EMCEE_IMPORT" not in proc.stdout
    assert "CHATTY_EMCEE_IMPORT" in proc.stderr
    assert "UNRELATED_PROSPECTOR_LINTER" not in proc.stdout
    data = _strict_loads(proc.stdout)
    prospect_pkg = next(p for p in data["packages"] if p["name"] == "prospect")
    # Unrelated PyPI 'prospector' linter must NOT satisfy SED Prospector ('prospect')!
    assert prospect_pkg["installed"] is False


def test_spec_worker_aodm_isolates_rb_spec_import_stdout(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    import upstream_spec_worker as spec_worker

    fake_rbcodes = types.ModuleType("rbcodes")
    fake_guis = types.ModuleType("rbcodes.GUIs")
    fake_rb_spec_mod = types.ModuleType("rbcodes.GUIs.rb_spec")

    class _FakeRbSpec:
        @classmethod
        def from_data(cls, *_a, **_kw):
            print("CHATTY_RB_SPEC_FROM_DATA")
            obj = cls()
            obj.flux_slice = np.ones(16)
            obj.error_slice = np.full(16, 0.05)
            obj.trans_wave = 1215.67
            obj.W = 0.25
            obj.W_e = 0.03
            return obj

        def shift_spec(self, *_a, **_kw): pass
        def slice_spec(self, *_a, **_kw): pass
        def compute_EW(self, *_a, **_kw): pass

    fake_rb_spec_mod.rb_spec = _FakeRbSpec  # type: ignore[attr-defined]
    fake_guis.rb_spec = fake_rb_spec_mod  # type: ignore[attr-defined]
    fake_rbcodes.GUIs = fake_guis  # type: ignore[attr-defined]

    # Simulate chatty import of rbcodes.GUIs.rb_spec via a module __getattr__ / custom finder
    class _ChattyRbSpecLoader(types.ModuleType):
        def __getattribute__(self, name: str) -> Any:
            if name == "rb_spec":
                print("CHATTY_RB_SPEC_IMPORT")
            return super().__getattribute__(name)

    chatty_mod = _ChattyRbSpecLoader("rbcodes.GUIs.rb_spec")
    chatty_mod.rb_spec = _FakeRbSpec  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "rbcodes", fake_rbcodes)
    monkeypatch.setitem(sys.modules, "rbcodes.GUIs", fake_guis)
    monkeypatch.setitem(sys.modules, "rbcodes.GUIs.rb_spec", chatty_mod)
    monkeypatch.setattr(spec_worker, "_probe_module", lambda imp, _dist: (imp == "rbcodes", "0.1-stub" if imp == "rbcodes" else None))

    wave = np.linspace(1210.0, 1222.0, 120)
    flux = 1.0 - 0.3 * np.exp(-0.5 * ((wave - 1215.67) / 0.3) ** 2)
    err = np.full_like(wave, 0.02)
    spec_worker._step_aodm(
        {
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "continuum": np.ones_like(wave).tolist(),
            "z_abs": 0.0,
            "rest_wave_a": 1215.67,
            "f_osc": 0.4164,
            "v_min_kms": -200.0,
            "v_max_kms": 200.0,
        }
    )
    captured = capsys.readouterr()
    assert "CHATTY_RB_SPEC_IMPORT" not in captured.out
    assert "CHATTY_RB_SPEC_FROM_DATA" not in captured.out


# ---------------------------------------------------------------------------
# 2. PyPI package mismatch fixes
# ---------------------------------------------------------------------------


def test_rt_worker_radmc3d_hint_and_thor_binary_only_probe(monkeypatch: pytest.MonkeyPatch) -> None:
    import upstream_rt_worker as rt

    hint = rt.ENGINE_METADATA["radmc3d"]["install_hint"]
    assert "pip install radmc3dPy" not in hint
    assert "conda-forge" in hint or "source" in hint

    # Even if an unrelated 'thor' PyPI module is importable, THOR binary is absent -> available=False
    monkeypatch.setattr(rt, "_find_binary", lambda *_a, **_k: (False, None, None))
    monkeypatch.setattr(rt, "_pkg_version", lambda name, *_a, **_k: (name == "thor", "1.0-unrelated" if name == "thor" else None))
    st = rt.probe_status()
    thor_eng = next(e for e in st["engines"] if e["id"] == "thor")
    assert thor_eng["available"] is False
    assert thor_eng["version"] is None


def test_backends_probe_binary_specs_ignore_unrelated_pypi_packages(monkeypatch: pytest.MonkeyPatch) -> None:
    import cgs_backends_probe as probe

    monkeypatch.setattr(probe.shutil, "which", lambda _name: None)
    monkeypatch.delenv("THOR_EXE", raising=False)
    monkeypatch.setattr(
        probe.importlib.util,
        "find_spec",
        lambda name: object() if name in {"cloudy", "thor", "rockstar"} else None,
    )
    monkeypatch.setattr(
        probe.importlib_metadata,
        "version",
        lambda name: "9.9.9-unrelated" if name in {"cloudy", "thor", "rockstar"} else (_ for _ in ()).throw(
            probe.importlib_metadata.PackageNotFoundError(name)
        ),
    )

    for pkg_id in ("cloudy", "thor", "rockstar"):
        spec = next(s for s in probe.BACKEND_CATALOG if s.id == pkg_id)
        res = probe.probe_spec(spec)
        assert res["installed"] is False, f"{pkg_id} falsely probed as installed via PyPI collision"
        assert res["version"] is None

    smart_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "smart")
    assert smart_spec.pip_package != "smart-astro"
    assert "smart-astro" not in smart_spec.dist_names
