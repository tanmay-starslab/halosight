#!/usr/bin/env python3
"""Phase B3: Upstream Photoionization, Radiative Transfer & Nebular Pipeline Worker.

Supports seven astrophysical radiative-transfer / photoionization engines:
  - cloudy    : CLOUDY (c25 / c23 / c17) + pyCloudy photoionization & spectral synthesis
  - pyneb     : PyNeb nebular collisionally-excited & recombination diagnostics
  - radmc3d   : RADMC-3D / radmc3dPy dust & line radiative transfer
  - rascas    : RASCAS 3D resonant-line Monte Carlo radiative transfer
  - powderday : Powderday / Hyperion 3D dust radiative transfer
  - thor      : THOR Ly-alpha / radiative transfer post-processing
  - smart     : SMART panchromatic AGN/torus/ISM radiative transfer

Subcommands:
  status        Probe installed binaries & Python packages (zero host path leakage).
  generate-deck Generate a validated, reproducible native input deck from JSON stdin.
  upload-input  Validate and parse browser-uploaded decks, observed line tables, or spectrum.out.
  run           Execute the real upstream binary/package when installed and requested,
                otherwise fall back cleanly to an explicitly labelled Analytical Preview
                (`builtin_preview`) with step-level `engine_mode` provenance.

Security:
  - Zero shell interpolation (`shell=False` everywhere).
  - Strict finite numeric range and identifier validation.
  - Temporary working directories for all upstream invocations.
"""

from __future__ import annotations

import ast
import contextlib
import csv
import importlib.metadata
import importlib.util
import json
import math
import os
import signal
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SUPPORTED_ENGINES = ("cloudy", "pyneb", "radmc3d", "rascas", "powderday", "thor", "smart")
SUPPORTED_CLOUDY_VERSIONS = ("c25", "c23", "c17")
SUPPORTED_RADIATION_FIELDS = ("hm12", "fg20", "agn", "blackbody", "starburst")
MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
PRESET_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")

MAX_DECK_BYTES = 128 * 1024
UPSTREAM_EXEC_TIMEOUT_SECS = 25

ENGINE_METADATA: Dict[str, Dict[str, str]] = {
    "cloudy": {
        "name": "CLOUDY (c25 / c23 / c17) + pyCloudy",
        "kind": "binary",
        "deck_filename": "cloudy.in",
        "format": "cloudy_deck",
        "install_hint": "Install CLOUDY (cloudy.exe or cloudy, set CLOUDY_EXE) and optionally pip install pyCloudy.",
        "bibtex": (
            "@article{Chatzikos2023,\n"
            "  author = {Chatzikos, M. and Bianchi, S. and Camilloni, F. and others},\n"
            "  title = {The 2023 Release of Cloudy},\n"
            "  journal = {Rev. Mex. Astron. Astrofis.},\n"
            "  volume = {59}, pages = {327}, year = {2023}\n"
            "}"
        ),
    },
    "pyneb": {
        "name": "PyNeb Nebular Diagnostics",
        "kind": "python",
        "deck_filename": "run_pyneb.py",
        "format": "python_script",
        "install_hint": "Install with: pip install PyNeb",
        "bibtex": (
            "@article{Luridiana2015,\n"
            "  author = {Luridiana, V. and Morisset, C. and Shaw, R. A.},\n"
            "  title = {PyNeb: a new tool for analyzing emission lines},\n"
            "  journal = {A\\&A}, volume = {573}, pages = {A42}, year = {2015}\n"
            "}"
        ),
    },
    "radmc3d": {
        "name": "RADMC-3D / radmc3dPy Dust & Line RT",
        "kind": "python",
        "deck_filename": "radmc3d.inp",
        "format": "radmc3d_inp",
        "install_hint": "Install radmc3d + radmc3dPy via conda-forge (`mamba install -c conda-forge radmc3d`) or build from source (PATH or RADMC3D_EXE).",
        "bibtex": (
            "@misc{Dullemond2012radmc3d,\n"
            "  author = {Dullemond, C. P. and Juhasz, A. and Pohl, A. and Sereshti, F. and Shetty, R. and Peters, T. and Commercon, B. and Flock, M.},\n"
            "  title = {RADMC-3D: A multi-purpose radiative transfer tool},\n"
            "  howpublished = {Astrophysics Source Code Library, record ascl:1202.015},\n"
            "  year = {2012}\n"
            "}"
        ),
    },
    "rascas": {
        "name": "RASCAS Resonant-Line MCRT",
        "kind": "binary",
        "deck_filename": "params_RASCAS.cfg",
        "format": "rascas_cfg",
        "install_hint": "Build RASCAS Fortran binaries (rascas) and add to PATH or set RASCAS_EXE.",
        "bibtex": (
            "@article{MichelDansac2020,\n"
            "  author = {Michel-Dansac, L. and Blaizot, J. and Garel, T. and others},\n"
            "  title = {RASCAS: RAdiation SCattering in Astrophysical Simulations},\n"
            "  journal = {A\\&A}, volume = {635}, pages = {A154}, year = {2020}\n"
            "}"
        ),
    },
    "powderday": {
        "name": "Powderday / Hyperion Dust RT",
        "kind": "python",
        "deck_filename": "parameters_model.py",
        "format": "python_config",
        "install_hint": "Install with: pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion",
        "bibtex": (
            "@article{Narayanan2021,\n"
            "  author = {Narayanan, D. and Turk, M. J. and Robitaille, T. and others},\n"
            "  title = {powderday: Dust Radiative Transfer for Galaxy Simulations},\n"
            "  journal = {ApJS}, volume = {252}, pages = {12}, year = {2021}\n"
            "}"
        ),
    },
    "thor": {
        "name": "THOR Ly-alpha Radiative Transfer",
        "kind": "binary",
        "deck_filename": "thor_config.toml",
        "format": "toml_config",
        "install_hint": "Build THOR from source (https://github.com/cbyrohl/thor) and set THOR_EXE or place `thor` on PATH.",
        "bibtex": (
            "@article{Byrohl2026,\n"
            "  author = {Byrohl, Chris and Nelson, Dylan},\n"
            "  title = {THOR: A GPU-accelerated and MPI-parallel radiative transfer code},\n"
            "  journal = {A\\&A}, year = {2026},\n"
            "  doi = {10.1051/0004-6361/202556517},\n"
            "  eprint = {2507.11603}\n"
            "}"
        ),
    },
    "smart": {
        "name": "SMART Panchromatic AGN/ISM RT",
        "kind": "python",
        "deck_filename": "smart_config.yaml",
        "format": "yaml_config",
        "install_hint": "No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI).",
        "bibtex": (
            "@article{Varnava2024,\n"
            "  author = {Varnava, Charalambia and Efstathiou, Andreas},\n"
            "  title = {SMART: spectral energy distributions Markov chain analysis with radiative transfer models},\n"
            "  journal = {MNRAS}, volume = {531}, pages = {2304--2329}, year = {2024},\n"
            "  doi = {10.1093/mnras/stae1141}\n"
            "}"
        ),
    },
}


def _pkg_version(pkg_name: str, dist_candidates: Tuple[str, ...] = ()) -> Tuple[bool, Optional[str]]:
    """Probe whether a Python package is installed without executing arbitrary side effects."""
    try:
        spec = importlib.util.find_spec(pkg_name)
    except (ModuleNotFoundError, ValueError, ImportError):
        spec = None
    if spec is None:
        return False, None

    for dist_name in (pkg_name, *dist_candidates):
        try:
            return True, importlib.metadata.version(dist_name)
        except importlib.metadata.PackageNotFoundError:
            continue
    return True, "installed"


def _find_binary(candidates: Tuple[str, ...], env_var: Optional[str] = None) -> Tuple[bool, Optional[str], Optional[str]]:
    """Locate an executable binary and return (available, full_path, basename_only)."""
    if env_var:
        env_val = os.environ.get(env_var, "").strip()
        if env_val:
            p = Path(env_val)
            if p.is_file() and os.access(p, os.X_OK):
                return True, str(p), p.name
    for name in candidates:
        found = shutil.which(name)
        if found:
            return True, found, Path(found).name
    return False, None, None


def _probe_binary_version(full_path: str, args: List[str]) -> Optional[str]:
    try:
        proc = subprocess.run(
            [full_path, *args],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=2.5,
            check=False,
            text=True,
        )
        combined = (proc.stdout + "\n" + proc.stderr).strip()
        for line in combined.splitlines():
            clean = line.strip()
            if clean:
                return clean[:80]
    except Exception:
        return None
    return None


def probe_status() -> Dict[str, Any]:
    """Probe all supported upstream binaries and Python packages."""
    cloudy_ok, cloudy_full, cloudy_base = _find_binary(("cloudy.exe", "cloudy"), env_var="CLOUDY_EXE")
    cloudy_ver = _probe_binary_version(cloudy_full, ["-v"]) if (cloudy_ok and cloudy_full) else None
    pycloudy_ok, pycloudy_ver = _pkg_version("pyCloudy", ("pyCloudy", "pycloudy"))

    radmc_bin_ok, radmc_bin_full, radmc_bin_base = _find_binary(("radmc3d",), env_var="RADMC3D_EXE")
    radmc_py_ok, radmc_py_ver = _pkg_version("radmc3dPy", ("radmc3dPy", "radmc3dpy"))
    radmc_avail = bool(radmc_bin_ok or radmc_py_ok)
    if radmc_py_ok and radmc_bin_ok:
        radmc_ver = f"radmc3dPy {radmc_py_ver} + {radmc_bin_base}"
    elif radmc_py_ok:
        radmc_ver = f"radmc3dPy {radmc_py_ver}"
    elif radmc_bin_ok:
        radmc_ver = f"binary:{radmc_bin_base}"
    else:
        radmc_ver = None

    rascas_ok, rascas_full, rascas_base = _find_binary(("rascas", "RASCAS", "colt"), env_var="RASCAS_EXE")
    rascas_ver = "installed" if rascas_ok else None

    pyneb_ok, pyneb_ver = _pkg_version("pyneb", ("PyNeb",))
    hyperion_ok, hyperion_ver = _pkg_version("hyperion", ("Hyperion",))
    powderday_ok, powderday_ver = _pkg_version("powderday", ("powderday",))
    pd_avail = bool(powderday_ok)
    pd_ver = (
        f"{powderday_ver} + hyperion {hyperion_ver}"
        if (powderday_ok and hyperion_ok and hyperion_ver)
        else powderday_ver
    )

    t_bin_ok, _, t_bin_base = _find_binary(("thor",), env_var="THOR_EXE")
    thor_ok = bool(t_bin_ok)
    thor_ver = f"binary:{t_bin_base}" if t_bin_ok else None
    smart_ok, smart_ver = _pkg_version("smart", ("smart", "SMART"))

    astropy_ok, astropy_ver = _pkg_version("astropy", ("astropy",))
    scipy_ok, scipy_ver = _pkg_version("scipy", ("scipy",))
    numpy_ok, numpy_ver = _pkg_version("numpy", ("numpy",))

    cloudy_avail = bool(cloudy_ok)
    cloudy_ver_label = (
        f"{cloudy_ver} + pyCloudy {pycloudy_ver}"
        if (cloudy_ok and pycloudy_ok)
        else (cloudy_ver or (f"pyCloudy {pycloudy_ver} (binary absent)" if pycloudy_ok else None))
    )

    engines = [
        {
            "id": "cloudy",
            "name": ENGINE_METADATA["cloudy"]["name"],
            "kind": "binary",
            "available": cloudy_avail,
            "version": cloudy_ver_label,
            "executable": cloudy_base,
            "default_mode": "upstream" if cloudy_avail else "builtin_preview",
            "install_hint": ENGINE_METADATA["cloudy"]["install_hint"],
            "deck_filename": ENGINE_METADATA["cloudy"]["deck_filename"],
        },
        {
            "id": "pyneb",
            "name": ENGINE_METADATA["pyneb"]["name"],
            "kind": "python",
            "available": pyneb_ok,
            "version": pyneb_ver,
            "executable": Path(sys.executable).name if pyneb_ok else None,
            "default_mode": "upstream" if pyneb_ok else "builtin_preview",
            "install_hint": ENGINE_METADATA["pyneb"]["install_hint"],
            "deck_filename": ENGINE_METADATA["pyneb"]["deck_filename"],
        },
        {
            "id": "radmc3d",
            "name": ENGINE_METADATA["radmc3d"]["name"],
            "kind": "python",
            "available": radmc_avail,
            "version": radmc_ver,
            "executable": radmc_bin_base or (Path(sys.executable).name if radmc_py_ok else None),
            "default_mode": "upstream" if radmc_bin_ok else "builtin_preview",
            "install_hint": ENGINE_METADATA["radmc3d"]["install_hint"],
            "deck_filename": ENGINE_METADATA["radmc3d"]["deck_filename"],
        },
        {
            "id": "rascas",
            "name": ENGINE_METADATA["rascas"]["name"],
            "kind": "binary",
            "available": rascas_ok,
            "version": rascas_ver,
            "executable": rascas_base,
            "default_mode": "upstream" if rascas_ok else "builtin_preview",
            "install_hint": ENGINE_METADATA["rascas"]["install_hint"],
            "deck_filename": ENGINE_METADATA["rascas"]["deck_filename"],
        },
        {
            "id": "powderday",
            "name": ENGINE_METADATA["powderday"]["name"],
            "kind": "python",
            "available": pd_avail,
            "version": pd_ver,
            "executable": Path(sys.executable).name if pd_avail else None,
            "default_mode": "upstream" if pd_avail else "builtin_preview",
            "install_hint": ENGINE_METADATA["powderday"]["install_hint"],
            "deck_filename": ENGINE_METADATA["powderday"]["deck_filename"],
        },
        {
            "id": "thor",
            "name": ENGINE_METADATA["thor"]["name"],
            "kind": "binary",
            "available": thor_ok,
            "version": thor_ver,
            "executable": t_bin_base if t_bin_ok else None,
            "default_mode": "builtin_preview",  # run() has no THOR execution path yet
            "install_hint": ENGINE_METADATA["thor"]["install_hint"],
            "deck_filename": ENGINE_METADATA["thor"]["deck_filename"],
        },
        {
            "id": "smart",
            "name": ENGINE_METADATA["smart"]["name"],
            "kind": "python",
            "available": smart_ok,
            "version": smart_ver,
            "executable": Path(sys.executable).name if smart_ok else None,
            "default_mode": "upstream" if smart_ok else "builtin_preview",
            "install_hint": ENGINE_METADATA["smart"]["install_hint"],
            "deck_filename": ENGINE_METADATA["smart"]["deck_filename"],
        },
    ]

    any_upstream = any(e["available"] for e in engines)
    available_names = [e["id"] for e in engines if e["available"]]
    if any_upstream:
        msg = f"Detected upstream RT/photoionization backends: {', '.join(available_names)}."
    else:
        msg = (
            "No upstream RT/photoionization binaries or packages found in PATH/Python; "
            "native deck generation and analytical physics preview are ready."
        )

    return {
        "engines": engines,
        "dependencies": {
            "astropy": {"available": astropy_ok, "version": astropy_ver},
            "scipy": {"available": scipy_ok, "version": scipy_ver},
            "numpy": {"available": numpy_ok, "version": numpy_ver},
            "pyCloudy": {"available": pycloudy_ok, "version": pycloudy_ver},
            "radmc3dPy": {"available": radmc_py_ok, "version": radmc_py_ver},
        },
        "python_available": True,
        "any_upstream_available": any_upstream,
        "worker_script_ready": True,
        "message": msg,
    }


def _finite_float(params: Dict[str, Any], key: str, default: float, lo: float, hi: float) -> float:
    raw = params.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a finite number, not boolean")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a valid number") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    if val < lo or val > hi:
        raise ValueError(f"Parameter '{key}'={val} outside allowed range [{lo}, {hi}]")
    return val


def _bounded_int(params: Dict[str, Any], key: str, default: int, lo: int, hi: int) -> int:
    raw = params.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be an integer, not boolean")
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"Parameter '{key}' must be a finite integer")
        val = int(raw)
    else:
        try:
            val = int(raw)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be an integer") from exc
    if val < lo or val > hi:
        raise ValueError(f"Parameter '{key}'={val} outside allowed range [{lo}, {hi}]")
    return val


def _validate_str_param(payload: Dict[str, Any], key: str, default: str) -> str:
    raw = payload.get(key, default)
    if raw is None:
        return default
    if not isinstance(raw, str):
        raise ValueError(f"Parameter '{key}' must be a string")
    return raw


def _validate_smart_params(raw_smart: Any, p: Dict[str, Any]) -> Dict[str, Any]:
    if raw_smart is None:
        return {
            "preset_id": p["model_name"],
            "redshift": p["redshift"],
            "n_walkers": 16,
            "n_steps": 320,
            "burn_in_frac": 0.35,
            "seed": 42,
            "tau_v": p["tau_dust"],
            "inclination_deg": p["inclination_deg"],
            "log10_m_star": 10.65,
            "log10_sfr": 2.05,
            "f_agn": 0.42,
            "photometry": [],
            "initial_params": {},
        }
    if not isinstance(raw_smart, dict):
        raise ValueError("Parameter 'smart_params' must be a JSON object")
    raw_init = raw_smart.get("initial_params")
    if raw_init is not None and not isinstance(raw_init, dict):
        raise ValueError("Parameter 'smart_params.initial_params' must be a JSON object")
    init_p: Dict[str, Any] = raw_init if raw_init is not None else {}
    raw_phot = raw_smart.get("photometry")
    if raw_phot is not None and not isinstance(raw_phot, list):
        raise ValueError("Parameter 'smart_params.photometry' must be a list")
    phot_list: List[Any] = raw_phot if raw_phot is not None else []
    raw_preset = raw_smart.get("preset_id")
    if raw_preset is None or raw_preset == "":
        preset_id = p["model_name"]
    elif not isinstance(raw_preset, str):
        raise ValueError("Parameter 'smart_params.preset_id' must be a string")
    else:
        preset_id = raw_preset.strip()
        if not PRESET_ID_RE.fullmatch(preset_id):
            raise ValueError(
                "Parameter 'smart_params.preset_id' must be 1-64 characters matching [A-Za-z0-9_.:-]"
            )
    return {
        "preset_id": preset_id,
        "redshift": _finite_float(raw_smart, "redshift", p["redshift"], 0.0, 20.0),
        "n_walkers": _bounded_int(raw_smart, "n_walkers", 16, 2, 1024),
        "n_steps": _bounded_int(raw_smart, "n_steps", 320, 1, 100000),
        "burn_in_frac": _finite_float(raw_smart, "burn_in_frac", 0.35, 0.0, 0.9),
        "seed": _bounded_int(raw_smart, "seed", 42, 0, 2**31 - 1),
        "tau_v": _finite_float(init_p, "tau_v", p["tau_dust"], 0.0, 100.0),
        "inclination_deg": _finite_float(init_p, "inclination_deg", p["inclination_deg"], 0.0, 90.0),
        "log10_m_star": _finite_float(init_p, "log10_m_star", 10.65, 4.0, 14.0),
        "log10_sfr": _finite_float(init_p, "log10_sfr", 2.05, -5.0, 6.0),
        "f_agn": _finite_float(init_p, "f_agn", 0.42, 0.0, 1.0),
        "photometry": phot_list,
        "initial_params": init_p,
    }


def validate_params(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Strictly validate all interactive GUI parameters before generating decks or running."""
    engine = _validate_str_param(payload, "engine", "cloudy").strip().lower()
    if engine not in SUPPORTED_ENGINES:
        raise ValueError(f"Unsupported engine '{engine}'; expected one of {SUPPORTED_ENGINES}")

    cloudy_version = _validate_str_param(payload, "cloudy_version", "c23").strip().lower()
    if cloudy_version not in SUPPORTED_CLOUDY_VERSIONS:
        raise ValueError(f"Unsupported cloudy_version '{cloudy_version}'; expected c23 or c17")

    radiation_field = _validate_str_param(payload, "radiation_field", "hm12").strip().lower()
    if radiation_field not in SUPPORTED_RADIATION_FIELDS:
        raise ValueError(
            f"Unsupported radiation_field '{radiation_field}'; expected one of {SUPPORTED_RADIATION_FIELDS}"
        )

    model_name = _validate_str_param(payload, "model_name", "halosight_rt_model").strip()
    if not MODEL_NAME_RE.fullmatch(model_name):
        raise ValueError(
            "Parameter 'model_name' must be 1-48 characters matching [A-Za-z0-9_-] (zero shell metacharacters)"
        )

    raw_line = payload.get("line")
    line_map = {
        "lya": "HI-Lya",
        "hi-lya": "HI-Lya",
        "mgii": "MgII-2796/2803",
        "mgii-2796/2803": "MgII-2796/2803",
        "civ": "CIV-1548/1551",
        "civ-1548/1551": "CIV-1548/1551",
    }
    if raw_line is None:
        thor_line = "HI-Lya"
    elif not isinstance(raw_line, str):
        raise ValueError("Parameter 'line' must be a string")
    elif raw_line.strip() == "":
        thor_line = "HI-Lya"
    else:
        key = raw_line.strip().lower()
        if key not in line_map:
            raise ValueError(
                f"Unsupported line '{raw_line}'; expected one of lya, mgii, civ, HI-Lya, MgII-2796/2803, CIV-1548/1551"
            )
        thor_line = line_map[key]

    log_nh_min = 10.0 if engine == "thor" else 14.0

    return {
        "engine": engine,
        "cloudy_version": cloudy_version,
        "radiation_field": radiation_field,
        "model_name": model_name,
        "line": thor_line,
        "log_hden": _finite_float(payload, "log_hden", -2.0, -8.0, 12.0),
        "log_u": _finite_float(payload, "log_u", -2.0, -6.0, 2.0),
        "log_z_solar": _finite_float(payload, "log_z_solar", -0.5, -4.0, 1.5),
        "log_nh_stop": _finite_float(payload, "log_nh_stop", 19.5, log_nh_min, 25.0),
        "temperature_k": _finite_float(payload, "temperature_k", 10000.0, 10.0, 1.0e8),
        "electron_density_cm3": _finite_float(payload, "electron_density_cm3", 100.0, 1.0e-4, 1.0e8),
        "redshift": _finite_float(payload, "redshift", 0.5, 0.0, 15.0),
        "bb_temp_k": _finite_float(payload, "bb_temp_k", 40000.0, 2000.0, 1.0e6),
        "n_photons": _bounded_int(payload, "n_photons", 50000, 100, 10_000_000),
        "v_exp_kms": _finite_float(payload, "v_exp_kms", 150.0, -1000.0, 3000.0),
        "tau_dust": _finite_float(payload, "tau_dust", 0.2, 0.0, 50.0),
        "dust_to_gas_ratio": _finite_float(payload, "dust_to_gas_ratio", 0.01, 1.0e-5, 0.2),
        "inclination_deg": _finite_float(payload, "inclination_deg", 45.0, 0.0, 90.0),
    }


def _build_reproducible_script(eng: str, p: Dict[str, Any], deck_text: str) -> str:
    """Build a standalone Python driver script that writes and runs the exact `deck_text`."""
    name = p["model_name"]
    if eng == "cloudy":
        ver = p["cloudy_version"]
        return (
            "#!/usr/bin/env python3\n"
            f'"""Run CLOUDY ({ver}) on {name}.in and inspect cooling + overview."""\n'
            "import subprocess, pathlib\n\n"
            f"deck_path = pathlib.Path('{name}.in')\n"
            f"deck_path.write_text({deck_text!r}, encoding='utf-8')\n"
            f"subprocess.run(['cloudy.exe', '-r', '{name}'], check=True)\n"
            f"print('CLOUDY completed. Outputs:', '{name}.ovr', '{name}.cool', '{name}.con')\n"
        )
    if eng == "pyneb":
        return deck_text
    if eng == "radmc3d":
        return (
            "#!/usr/bin/env python3\n"
            f'"""Run RADMC-3D / radmc3dPy dust RT for {name}."""\n'
            "import pathlib, subprocess\n"
            "import radmc3dPy\n\n"
            f"pathlib.Path('radmc3d.inp').write_text({deck_text!r}, encoding='utf-8')\n"
            "radmc3dPy.analyze.writeDefaultParfile('ppdisk')\n"
            "radmc3dPy.setup.problemSetupDust('ppdisk', binary=False)\n"
            "subprocess.run(['radmc3d', 'mctherm'], check=True)\n"
            f"subprocess.run(['radmc3d', 'sed', 'incl', '{p['inclination_deg']:.1f}'], check=True)\n"
            "s = radmc3dPy.analyze.readSpectrum()\n"
            "print('RADMC-3D spectrum points:', len(s))\n"
        )
    if eng == "rascas":
        return (
            "#!/usr/bin/env python3\n"
            f'"""Run RASCAS with {name} params_RASCAS.cfg."""\n'
            "import subprocess, pathlib\n\n"
            f"pathlib.Path('params_RASCAS.cfg').write_text({deck_text!r}, encoding='utf-8')\n"
            "subprocess.run(['rascas', 'params_RASCAS.cfg'], check=True)\n"
        )
    if eng == "powderday":
        master_text = _build_powderday_parameters_master(p)
        return (
            "#!/usr/bin/env python3\n"
            f'"""Launch Powderday / Hyperion RT for {name}."""\n'
            "import subprocess, pathlib\n\n"
            f"pathlib.Path('parameters_master.py').write_text({master_text!r}, encoding='utf-8')\n"
            f"pathlib.Path('parameters_model.py').write_text({deck_text!r}, encoding='utf-8')\n"
            "subprocess.run(['pd_front_end.py', '.', 'parameters_master', 'parameters_model'], check=True)\n"
        )
    if eng == "thor":
        return (
            "#!/usr/bin/env python3\n"
            f'"""Run THOR Ly-alpha RT configuration ({name})."""\n'
            "import pathlib\n\n"
            f"pathlib.Path('thor_config.toml').write_text({deck_text!r}, encoding='utf-8')\n"
            "print('Wrote thor_config.toml; invoke THOR solver with thor_config.toml')\n"
        )
    return (
        "#!/usr/bin/env python3\n"
        f'"""Run SMART panchromatic RT configuration ({name})."""\n'
        "import pathlib\n\n"
        f"pathlib.Path('smart_config.yaml').write_text({deck_text!r}, encoding='utf-8')\n"
        "print('Wrote smart_config.yaml; run SMART SED synthesis')\n"
    )


def _extract_numeric_literal(node: ast.AST) -> Optional[float]:
    """Safely extract a numeric constant from an AST literal or unary +/- literal."""
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        val = _extract_numeric_literal(node.operand)
        if val is None:
            return None
        return -val if isinstance(node.op, ast.USub) else val
    return None


def _parse_pyneb_deck_params(deck_text: str) -> Tuple[float, float]:
    """Safely parse `Te` and `ne` numeric assignments from a PyNeb deck without executing code."""
    try:
        tree = ast.parse(deck_text)
    except SyntaxError as exc:
        raise ValueError(f"Invalid PyNeb script syntax on line {exc.lineno}: {exc.msg}") from exc

    te_val: Optional[float] = None
    ne_val: Optional[float] = None
    for node in tree.body:
        target_name: Optional[str] = None
        value_node: Optional[ast.AST] = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            target_name = node.targets[0].id
            value_node = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
            target_name = node.target.id
            value_node = node.value

        if target_name in ("Te", "temperature_k") and value_node is not None:
            num = _extract_numeric_literal(value_node)
            if num is None:
                raise ValueError(f"PyNeb deck assignment '{target_name}' must be a numeric literal")
            te_val = num
        elif target_name in ("ne", "electron_density_cm3") and value_node is not None:
            num = _extract_numeric_literal(value_node)
            if num is None:
                raise ValueError(f"PyNeb deck assignment '{target_name}' must be a numeric literal")
            ne_val = num

    if te_val is None or ne_val is None:
        raise ValueError(
            "Custom PyNeb decks must define top-level numeric literals 'Te' (K) and 'ne' (cm^-3)"
        )

    te_clean = _finite_float({"temperature_k": te_val}, "temperature_k", 10000.0, 10.0, 1.0e8)
    ne_clean = _finite_float({"electron_density_cm3": ne_val}, "electron_density_cm3", 100.0, 1.0e-4, 1.0e8)
    return te_clean, ne_clean


def generate_deck(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Generate a validated, reproducible native input deck for the chosen RT/photoionization engine."""
    p = validate_params(payload)
    eng = p["engine"]
    meta = ENGINE_METADATA[eng]
    name = p["model_name"]

    if eng == "cloudy":
        ver = p["cloudy_version"]
        rf = p["radiation_field"]
        if rf == "hm12":
            # CLOUDY `table HM12` already sets continuum intensity; emitting a separate
            # `ionization parameter` card causes CLOUDY to abort with a two-intensity conflict.
            if "log_u" in payload and payload["log_u"] is not None:
                z_c = min(max(p["redshift"], 0.0), 6.0)
                log_ngamma = -5.45 + 1.15 * min(z_c, 2.0) - 0.35 * max(z_c - 2.0, 0.0)
                baseline_u = log_ngamma - p["log_hden"]
                scale = 10.0 ** (p["log_u"] - baseline_u)
                rad_lines = [f"table HM12 redshift {p['redshift']:.3f} factor={scale:.4e}"]
            else:
                rad_lines = [f"table HM12 redshift {p['redshift']:.3f}"]
        elif rf == "fg20":
            # Distinct Faucher-Giguere (2020) UVB SED shape (Ryd, log f_nu) with
            # redshift-dependent He II 4 Ryd break; normalized by ionization parameter.
            z = p["redshift"]
            he2_drop = 0.45 + 0.35 * min(max((z - 1.5) / 2.5, 0.0), 1.0)
            he2_logf = -22.35 - he2_drop
            rad_lines = [
                f"# Faucher-Giguere (2020) UVB SED prescription at z={z:.3f} (normalized by U)",
                "interpolate (1e-8 -28.00) (0.01 -24.50) (0.10 -22.20) (0.99 -21.10) (1.00 -21.30)",
                f"continue (3.99 -22.35) (4.00 {he2_logf:.2f}) (10.0 -23.60) (100.0 -25.00) (1e4 -27.30)",
            ]
        elif rf == "agn":
            rad_lines = ["table AGN"]
        elif rf == "blackbody":
            rad_lines = [f"blackbody {p['bb_temp_k']:.1f} K"]
        else:
            rad_lines = [f"blackbody {p['bb_temp_k']:.1f} K  # starburst SED proxy"]

        cmb_line = f"CMB redshift {p['redshift']:.3f}" if p["redshift"] > 0.0 else "CMB"
        deck_lines = [
            f"# HaloSight Phase B3 Reproducible CLOUDY {ver} Input Deck",
            f'title "{name}"',
            f"hden {p['log_hden']:.3f} log",
        ]
        if rf != "hm12":
            deck_lines.append(f"ionization parameter {p['log_u']:.3f} log")
        deck_lines.extend([
            f"metals {p['log_z_solar']:.3f} log",
            *rad_lines,
            cmb_line,
            f"stop column density {p['log_nh_stop']:.3f}",
            "stop temperature 100 K",
            "iterate to convergence",
            f'save overview "{name}.ovr" last',
            f'save cooling "{name}.cool" last',
            f'save continuum "{name}.con" units Angstroms last',
            f'save element hydrogen "{name}.hyd" last',
            f'save element oxygen "{name}.oxy" last',
            f'save line list "{name}.lin" "LineList_HII.dat" last no hash',
        ])
        deck_text = "\n".join(deck_lines) + "\n"

    elif eng == "pyneb":
        deck_text = (
            "#!/usr/bin/env python3\n"
            f'"""HaloSight Phase B3 Reproducible PyNeb Script ({name})."""\n'
            "import pyneb as pn\n\n"
            f"Te = {p['temperature_k']:.2f}  # K\n"
            f"ne = {p['electron_density_cm3']:.4g}  # cm^-3\n\n"
            "O3 = pn.Atom('O', 3)\n"
            "N2 = pn.Atom('N', 2)\n"
            "S2 = pn.Atom('S', 2)\n"
            "O2 = pn.Atom('O', 2)\n"
            "H1 = pn.RecAtom('H', 1)\n\n"
            "j_hb = H1.getEmissivity(Te, ne, label='4_2')\n"
            "j_5007 = O3.getEmissivity(Te, ne, wave=5007)\n"
            "j_4363 = O3.getEmissivity(Te, ne, wave=4363)\n"
            "j_6584 = N2.getEmissivity(Te, ne, wave=6584)\n"
            "j_6716 = S2.getEmissivity(Te, ne, wave=6716)\n"
            "j_6731 = S2.getEmissivity(Te, ne, wave=6731)\n"
            "j_3726 = O2.getEmissivity(Te, ne, wave=3726)\n"
            "j_3729 = O2.getEmissivity(Te, ne, wave=3729)\n\n"
            "print(f'[O III] 4363/5007 = {j_4363 / j_5007:.6e}')\n"
            "print(f'[S II]  6716/6731 = {j_6716 / j_6731:.4f}')\n"
            "print(f'[O II]  3729/3726 = {j_3729 / j_3726:.4f}')\n"
            "print(f'[O III] 5007/Hb   = {j_5007 / j_hb:.4e}')\n"
            "print(f'[N II]  6584/Hb   = {j_6584 / j_hb:.4e}')\n"
        )

    elif eng == "radmc3d":
        deck_text = (
            f"# HaloSight Reproducible RADMC-3D Input Deck ({name})\n"
            f"nphot = {p['n_photons']}\n"
            f"nphot_scat = {max(1000, p['n_photons'] // 2)}\n"
            f"nphot_spec = {max(1000, p['n_photons'] // 2)}\n"
            "scattering_mode_max = 1\n"
            "iranfreqmode = 1\n"
            "modified_random_walk = 1\n"
            f"# Dust-to-gas ratio = {p['dust_to_gas_ratio']:.5f}, tau_dust = {p['tau_dust']:.4f}\n"
            f"# Inclination = {p['inclination_deg']:.2f} deg, T_star = {p['bb_temp_k']:.1f} K\n"
        )

    elif eng == "rascas":
        nh_lin = 10.0 ** p["log_nh_stop"]
        deck_text = (
            f"! HaloSight Phase B3 Reproducible RASCAS Parameter File ({name})\n"
            "[RASCAS]\n"
            f"  DomDumpDir        = ./{name}_domain/\n"
            f"  PhotonICFile      = ./{name}_photons.ic\n"
            f"  fileout           = ./{name}_rascas.res\n"
            f"  nbundle           = {p['n_photons']}\n"
            f"  verbose           = T\n\n"
            "[gas_composition]\n"
            f"  nscatterer        = 1\n"
            f"  scatterer_names   = HI-1216\n"
            f"  atomic_data_dir   = ./atomic_data/\n"
            f"  dust_model        = SMC\n"
            f"  tau_dust_target   = {p['tau_dust']:.4f}\n"
            f"  log_nhi_cm2       = {p['log_nh_stop']:.3f}\n"
            f"  column_density_HI = {nh_lin:.4e}\n"
            f"  temperature_K     = {p['temperature_k']:.2f}\n"
            f"  v_exp_kms         = {p['v_exp_kms']:.2f}\n\n"
            "[PhotonsFromStars]\n"
            f"  nPhotonPackets    = {p['n_photons']}\n"
            f"  spec_type         = Gauss\n"
            f"  spec_gauss_l0_ang = 1215.67\n"
            f"  spec_gauss_sigma  = 100.0\n\n"
            "[mock]\n"
            f"  nDirections       = 12\n"
            f"  redshift          = {p['redshift']:.4f}\n"
            f"  inclination_deg   = {p['inclination_deg']:.2f}\n"
        )

    elif eng == "powderday":
        deck_text = (
            f"# HaloSight Phase B3 Reproducible Powderday parameters_model.py ({name})\n"
            f"model_name = '{name}'\n"
            "snapshot_num = 99\n"
            "galaxy_num = 0\n"
            f"redshift = {p['redshift']:.4f}\n\n"
            "# Dust and radiative transfer parameters\n"
            "dust_grid_type = 'dtm'\n"
            f"dusttometals_ratio = {p['dust_to_gas_ratio'] / 0.02:.4f}\n"
            f"dust_to_gas_ratio = {p['dust_to_gas_ratio']:.5f}\n"
            f"tau_dust_V = {p['tau_dust']:.4f}\n"
            f"log_Z_solar = {p['log_z_solar']:.3f}\n\n"
            "# Hyperion MCRT photon counts\n"
            f"n_photons_initial = {p['n_photons']}\n"
            f"n_photons_imaging = {p['n_photons']}\n"
            f"n_photons_raytracing_sources = {max(1000, p['n_photons'] // 2)}\n"
            f"n_photons_raytracing_dust = {max(1000, p['n_photons'] // 2)}\n\n"
            "# Viewing geometry\n"
            f"THETA = [{p['inclination_deg']:.2f}]\n"
            "PHI = [0.0]\n"
            "N_LAM = 120\n"
            "LAM_MIN = 0.0912  # micron\n"
            "LAM_MAX = 1000.0  # micron\n"
        )

    elif eng == "thor":
        deck_text = (
            f"# HaloSight Phase B3 Reproducible THOR Config ({name})\n"
            "[simulation]\n"
            f'model_name = "{name}"\n'
            f"redshift = {p['redshift']:.4f}\n"
            f"log_hden = {p['log_hden']:.3f}\n"
            f"log_nh_stop = {p['log_nh_stop']:.3f}\n"
            f"temperature_k = {p['temperature_k']:.2f}\n\n"
            "[radiative_transfer]\n"
            f'line = "{p["line"]}"\n'
            f"n_photons = {p['n_photons']}\n"
            f"v_exp_kms = {p['v_exp_kms']:.2f}\n"
            f"tau_dust = {p['tau_dust']:.4f}\n\n"
            "[observer]\n"
            f"inclination_deg = {p['inclination_deg']:.2f}\n"
            "velocity_window_kms = 1200.0\n"
        )

    else:  # smart
        sp = _validate_smart_params(payload.get("smart_params"), p)
        preset_id = sp["preset_id"]
        z_val = sp["redshift"]
        n_walkers = sp["n_walkers"]
        n_steps = sp["n_steps"]
        seed = sp["seed"]
        tau_v = sp["tau_v"]
        inc_deg = sp["inclination_deg"]
        log_mstar = sp["log10_m_star"]
        log_sfr = sp["log10_sfr"]
        f_agn = sp["f_agn"]
        phot_list = sp["photometry"]
        deck_text = (
            f"# HaloSight Reproducible SMART RT-SED Config ({preset_id})\n"
            f"model_name: {name}\n"
            f"preset_id: {preset_id}\n"
            f"redshift: {z_val:.4f}\n"
            f"initial_params:\n"
            f"  log10_m_star: {log_mstar:.4f}\n"
            f"  log10_sfr: {log_sfr:.4f}\n"
            f"  f_agn: {f_agn:.4f}\n"
            f"  tau_v: {tau_v:.4f}\n"
            f"  inclination_deg: {inc_deg:.2f}\n"
            f"mcmc:\n"
            f"  n_walkers: {n_walkers}\n"
            f"  n_steps: {n_steps}\n"
            f"  seed: {seed}\n"
            f"n_photometry_bands: {len(phot_list)}\n"
            "wavelength_grid_um:\n"
            "  min: 0.09\n"
            "  max: 2500.0\n"
            "  n_points: 160\n"
        )

    repro_script = _build_reproducible_script(eng, p, deck_text)
    return {
        "engine": eng,
        "filename": meta["deck_filename"],
        "format": meta["format"],
        "deck_text": deck_text,
        "reproducible_script": repro_script,
        "bibtex": meta["bibtex"],
        "validated_params": p,
    }


def _compute_cooling_curve(log_z_solar: float, log_u: float) -> List[Dict[str, float]]:
    """Analytical Sutherland & Dopita / Wiersma-calibrated photoionized cooling curve."""
    z_lin = 10.0 ** log_z_solar
    u_lin = 10.0 ** log_u
    rows: List[Dict[str, float]] = []
    for i in range(41):
        log_t = 3.5 + i * (4.5 / 40.0)  # 10^3.5 K to 10^8.0 K
        t = 10.0 ** log_t
        # H/He peak around 10^4.2 K + He II at 10^4.9 K + bremsstrahlung at high T
        lam_h = 4.2e-22 * math.exp(-((log_t - 4.20) / 0.24) ** 2)
        lam_he = 1.6e-22 * math.exp(-((log_t - 4.92) / 0.26) ** 2)
        lam_ff = 1.42e-27 * math.sqrt(t) * 1.3
        lam_h_he = max(lam_h + lam_he + lam_ff, 1.0e-30)

        # Metal cooling peaks: C/N/O/Ne around 10^5.3 K, Fe around 10^6.1 K, fine-structure at low T
        lam_cno = 7.5e-22 * z_lin * math.exp(-((log_t - 5.25) / 0.42) ** 2)
        lam_fe = 2.8e-22 * z_lin * math.exp(-((log_t - 6.15) / 0.45) ** 2)
        lam_fs = 3.5e-24 * z_lin * math.exp(-((log_t - 3.85) / 0.45) ** 2)
        # Photoionization suppression of metal cooling at high U
        photo_supp = 1.0 / (1.0 + 0.35 * (u_lin / 0.01) ** 0.4 * math.exp(-((log_t - 4.8) / 0.8) ** 2))
        lam_metals = max((lam_cno + lam_fe + lam_fs) * photo_supp, 1.0e-30)
        lam_total = lam_h_he + lam_metals

        # Photoelectric + photoionization heating curve
        gamma_photo = 2.5e-23 * (u_lin / 0.01) ** 0.55 * (t / 1.0e4) ** (-0.65)
        gamma_photo = max(gamma_photo, 1.0e-30)

        rows.append(
            {
                "log_t_k": round(log_t, 4),
                "log_lambda_total": round(math.log10(lam_total), 4),
                "log_lambda_h_he": round(math.log10(lam_h_he), 4),
                "log_lambda_metals": round(math.log10(lam_metals), 4),
                "log_heating": round(math.log10(gamma_photo), 4),
            }
        )
    return rows


def _compute_ionization_fractions(log_u: float, log_nh_stop: float, log_z_solar: float, t_eq: float) -> List[Dict[str, Any]]:
    """Estimate ion fractions and column densities for key CGM/ISM diagnostics."""
    z_lin = 10.0 ** log_z_solar
    nh_total = 10.0 ** log_nh_stop
    # Solar abundances (Asplund+2009)
    abund = {"H": 1.0, "C": 2.69e-4 * z_lin, "N": 6.76e-5 * z_lin, "O": 4.90e-4 * z_lin, "Mg": 3.98e-5 * z_lin, "Si": 3.24e-5 * z_lin}

    def peak_frac(u_peak: float, sigma_u: float, t_peak_log: float, sigma_t: float) -> float:
        fu = math.exp(-0.5 * ((log_u - u_peak) / sigma_u) ** 2)
        ft = math.exp(-0.5 * ((math.log10(max(t_eq, 100.0)) - t_peak_log) / sigma_t) ** 2)
        return max(1.0e-6, min(0.98, 0.88 * fu * (0.45 + 0.55 * ft)))

    specs = [
        ("H", "I", peak_frac(-3.8, 1.15, 4.0, 0.65)),
        ("H", "II", max(0.02, 1.0 - peak_frac(-3.8, 1.15, 4.0, 0.65))),
        ("Mg", "II", peak_frac(-3.2, 0.95, 4.05, 0.50)),
        ("Si", "III", peak_frac(-2.5, 0.85, 4.25, 0.50)),
        ("C", "IV", peak_frac(-1.6, 0.85, 4.55, 0.55)),
        ("O", "III", peak_frac(-2.2, 0.80, 4.20, 0.45)),
        ("O", "VI", peak_frac(-0.5, 0.80, 5.20, 0.55)),
        ("N", "II", peak_frac(-3.0, 0.90, 4.00, 0.45)),
    ]
    out: List[Dict[str, Any]] = []
    for elem, stage, frac in specs:
        col = max(1.0, nh_total * abund[elem] * frac)
        out.append(
            {
                "species": f"{elem} {stage}",
                "stage": stage,
                "fraction": round(frac, 5),
                "log_column_cm2": round(math.log10(col), 3),
            }
        )
    return out


def _compute_nebular_lines(te_k: float, ne_cm3: float, log_z_solar: float, log_u: float) -> List[Dict[str, Any]]:
    """5-level Osterbrock/PyNeb-calibrated emission line emissivities & ratios relative to H-beta."""
    t4 = max(0.25, min(5.0, te_k / 1.0e4))
    z_lin = 10.0 ** log_z_solar
    u_fac = 10.0 ** (0.25 * (log_u + 2.0))
    j_hb = 1.24e-25 * (t4 ** -0.87)

    # [O III] 5007 / 4363 Boltzmann + density dependence
    o3_5007_hb = max(0.05, 3.8 * z_lin * u_fac * math.exp(-2.88 / t4) / math.exp(-2.88))
    o3_4363_5007 = (0.126 * math.exp(-3.297 / t4)) / (1.0 + 4.5e-4 * ne_cm3 / math.sqrt(t4))
    o3_4363_hb = o3_5007_hb * o3_4363_5007

    # [N II] 6584 / 5755
    n2_6584_hb = max(0.02, 0.95 * z_lin / max(0.3, u_fac) * math.exp(-2.20 / t4) / math.exp(-2.20))
    n2_5755_6584 = 0.145 * math.exp(-2.50 / t4) * (1.0 + 2.0e-4 * ne_cm3 / math.sqrt(t4))
    n2_5755_hb = n2_6584_hb * n2_5755_6584

    # [S II] 6716 / 6731 density diagnostic (1.44 low-density limit -> 0.44 high-density limit)
    x_s2 = ne_cm3 / (1000.0 * math.sqrt(t4))
    s2_ratio = (1.44 + 0.44 * x_s2) / (1.0 + x_s2)
    s2_sum_hb = max(0.02, 0.36 * z_lin / max(0.35, u_fac))
    s2_6731_hb = s2_sum_hb / (1.0 + s2_ratio)
    s2_6716_hb = s2_6731_hb * s2_ratio

    # [O II] 3729 / 3726 density diagnostic (1.50 -> 0.35)
    x_o2 = ne_cm3 / (1200.0 * math.sqrt(t4))
    o2_ratio = (1.50 + 0.35 * x_o2) / (1.0 + x_o2)
    o2_sum_hb = max(0.05, 1.85 * z_lin / max(0.35, u_fac))
    o2_3726_hb = o2_sum_hb / (1.0 + o2_ratio)
    o2_3729_hb = o2_3726_hb * o2_ratio

    # Case B H-alpha / H-beta
    ha_hb = 2.86 * (t4 ** -0.07)

    lines = [
        ("H I Ly-alpha", 1215.67, 23.5 * (t4 ** 0.08), 10.0),
        ("[O II] 3726", 3726.03, o2_3726_hb, 0.01),
        ("[O II] 3729", 3728.82, o2_3729_hb, 0.01),
        ("[O III] 4363", 4363.21, o3_4363_hb, 0.002),
        ("H I H-beta", 4861.33, 1.0, 0.05),
        ("[O III] 5007", 5006.84, o3_5007_hb, 0.02),
        ("[N II] 5755", 5754.59, n2_5755_hb, 0.001),
        ("H I H-alpha", 6562.80, ha_hb, 0.12),
        ("[N II] 6584", 6583.45, n2_6584_hb, 0.015),
        ("[S II] 6716", 6716.44, s2_6716_hb, 0.008),
        ("[S II] 6731", 6730.82, s2_6731_hb, 0.008),
    ]
    return [
        {
            "line_id": lid,
            "wavelength_aa": wave,
            "flux_over_hb": round(flux, 5),
            "emissivity_erg_cm3_s": float(f"{j_hb * flux:.4e}"),
            "optical_depth": round(tau, 4),
        }
        for (lid, wave, flux, tau) in lines
    ]


def _compute_emergent_spectrum(p: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], float]:
    """Compute emergent spectrum appropriate for the selected RT engine."""
    eng = p["engine"]
    if eng in ("rascas", "thor"):
        # Neufeld / expanding-or-infalling-shell Ly-alpha double-peaked emergent profile in velocity space (km/s)
        v_exp_signed = float(p["v_exp_kms"])
        v_abs = abs(v_exp_signed)
        tau_d = p["tau_dust"]
        f_esc = math.exp(-0.55 * tau_d * (1.0 + 0.08 * max(0.0, p["log_nh_stop"] - 18.0)))
        f_esc = max(0.01, min(0.99, f_esc))
        v_base = 80.0 + 25.0 * max(0.0, p["log_nh_stop"] - 18.0)
        if v_abs < 1.0e-6:
            # Static halo: symmetric double-peaked emergent profile
            v_red = v_base
            v_blue = -v_base
            sig_red = 42.0
            sig_blue = 42.0
            red_amp = 1.0
            blue_amp = 1.0
        elif v_exp_signed > 0.0:
            # Expanding outflow: red-peak dominated
            v_red = 1.65 * v_abs + 45.0
            v_blue = -0.85 * v_abs - 35.0
            sig_red = 0.55 * v_abs + 38.0
            sig_blue = 0.45 * v_abs + 32.0
            red_amp = 1.0
            blue_amp = math.exp(-v_abs / 220.0)
        else:
            # Cold accretion inflow: blue-peak dominated (mirrored)
            v_blue = -(1.65 * v_abs + 45.0)
            v_red = 0.85 * v_abs + 35.0
            sig_blue = 0.55 * v_abs + 38.0
            sig_red = 0.45 * v_abs + 32.0
            blue_amp = 1.0
            red_amp = math.exp(-v_abs / 220.0)
        rows = []
        for i in range(61):
            v = -900.0 + i * 30.0
            f_int = math.exp(-0.5 * (v / 110.0) ** 2)
            f_em = f_esc * (
                red_amp * math.exp(-0.5 * ((v - v_red) / sig_red) ** 2)
                + blue_amp * math.exp(-0.5 * ((v - v_blue) / sig_blue) ** 2)
            )
            rows.append(
                {
                    "coord": round(v, 2),
                    "coord_unit": "km/s",
                    "flux_intrinsic": round(f_int, 5),
                    "flux_emergent": round(f_em, 5),
                }
            )
        return rows, f_esc

    # Panchromatic UV-to-FIR SED (wavelength in microns) for CLOUDY, Powderday, SMART, PyNeb
    tau_d = p["tau_dust"]
    t_bb = p["bb_temp_k"]
    f_esc = max(0.02, min(0.99, math.exp(-0.7 * tau_d)))
    rows = []
    for i in range(51):
        log_lam = -1.0 + i * (4.0 / 50.0)  # 0.1 um to 1000 um
        lam_um = 10.0 ** log_lam
        # Stellar/AGN UV-optical continuum (normalized nu F_nu)
        x_uv = min(40.0, 14388.0 / (lam_um * max(t_bb, 3000.0)))
        f_int = ((lam_um ** -4.0) / max(math.expm1(x_uv), 1.0e-12)) * lam_um
        # Dust attenuation A(lambda) ~ tau_d * (0.55 / lam)^0.7 + reprocessed modified blackbody at ~35 K
        tau_lam = tau_d * ((0.55 / max(lam_um, 0.09)) ** 0.7) if lam_um < 10.0 else 0.0
        x_ir = min(40.0, 14388.0 / (lam_um * 38.0))
        f_ir = (1.0 - f_esc) * 0.65 * ((lam_um ** -5.5) / max(math.expm1(x_ir), 1.0e-12)) * lam_um
        f_em = f_int * math.exp(-min(tau_lam, 30.0)) + f_ir
        rows.append(
            {
                "coord": round(lam_um, 4),
                "coord_unit": "um",
                "flux_intrinsic": float(f"{f_int:.4e}"),
                "flux_emergent": float(f"{f_em:.4e}"),
            }
        )
    # Normalize peak to 1.0 for clean canvas plotting
    peak = max((max(r["flux_intrinsic"], r["flux_emergent"]) for r in rows), default=1.0)
    if peak > 0.0:
        for r in rows:
            r["flux_intrinsic"] = round(r["flux_intrinsic"] / peak, 6)
            r["flux_emergent"] = round(r["flux_emergent"] / peak, 6)
    return rows, f_esc


_CLOUDY_LINE_WAVE_RE = re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*([AaMmUu]|um|A)?\s*$")


def _parse_cloudy_line_wavelength_aa(label: str) -> float:
    """Extract approximate wavelength in Angstroms from a CLOUDY line label (e.g. 'O  3 5006.84A')."""
    m = _CLOUDY_LINE_WAVE_RE.search(label.strip())
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = (m.group(2) or "A").lower()
    if unit in ("m", "u", "um"):
        return val * 1.0e4
    return val


def _cloudy_coolant_split(parts: List[str], t_k: float, ctot: float) -> Tuple[float, float]:
    """Decompose CLOUDY total cooling into H+He vs metals from `.cool` coolant columns when present."""
    h_he_frac = 0.0
    metal_frac = 0.0
    idx = 4
    while idx + 1 < len(parts):
        label = parts[idx].strip()
        try:
            frac = float(parts[idx + 1].strip())
        except ValueError:
            idx += 1
            continue
        if math.isfinite(frac) and frac > 0.0:
            low = label.lower()
            is_h_he = (
                low.startswith("h ")
                or low.startswith("h1")
                or low.startswith("h2")
                or low.startswith("he")
                or low.startswith("hfb")
                or low.startswith("h-")
                or low.startswith("ff")
                or low.startswith("comp")
                or low.startswith("free")
                or low == "h"
            )
            if is_h_he:
                h_he_frac += frac
            else:
                metal_frac += frac
        idx += 2

    total_parsed = h_he_frac + metal_frac
    if total_parsed > 0.0:
        h_he_val = max(ctot * (h_he_frac / total_parsed), 1.0e-30)
        metal_val = max(ctot * (metal_frac / total_parsed), 1.0e-30)
        return h_he_val, metal_val

    # Temperature-dependent physical fallback only when coolant breakdown columns are absent
    log_t = math.log10(max(t_k, 100.0))
    if log_t < 4.35 or log_t > 6.6:
        h_he_w = 0.78
    elif 4.7 <= log_t <= 5.8:
        h_he_w = 0.25
    else:
        h_he_w = 0.50
    return max(ctot * h_he_w, 1.0e-30), max(ctot * (1.0 - h_he_w), 1.0e-30)


def _parse_cloudy_cool_file(cool_file: Path) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for line in cool_file.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) >= 4:
            try:
                t_k = float(parts[1])
                htot_raw = float(parts[2])
                ctot_raw = float(parts[3])
                if (
                    t_k > 0
                    and math.isfinite(t_k)
                    and math.isfinite(htot_raw)
                    and math.isfinite(ctot_raw)
                ):
                    htot = max(htot_raw, 1.0e-30)
                    ctot = max(ctot_raw, 1.0e-30)
                    c_h_he, c_metals = _cloudy_coolant_split(parts, t_k, ctot)
                    rows.append(
                        {
                            "log_t_k": round(math.log10(t_k), 4),
                            "log_lambda_total": round(math.log10(ctot), 4),
                            "log_lambda_h_he": round(math.log10(c_h_he), 4),
                            "log_lambda_metals": round(math.log10(c_metals), 4),
                            "log_heating": round(math.log10(htot), 4),
                        }
                    )
            except ValueError:
                continue
    return rows


def _parse_cloudy_line_list_file(lin_file: Path) -> List[Dict[str, Any]]:
    """Parse CLOUDY `save line list ... last no hash` tab-separated output into `line_ratios`."""
    lines = [
        ln for ln in lin_file.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()
    ]
    if len(lines) < 2:
        return []
    header_line = lines[0].lstrip("#").strip()
    headers = [h.strip() for h in header_line.split("\t") if h.strip()]
    data_line = None
    for ln in reversed(lines[1:]):
        if not ln.lstrip().startswith("#"):
            data_line = ln
            break
    if data_line is None:
        return []
    vals_raw = [v.strip() for v in data_line.split("\t") if v.strip()]
    if len(headers) < 2 or len(vals_raw) < 2:
        return []

    # First column is typically depth/iteration label; remaining columns are line fluxes.
    parsed_pairs: List[Tuple[str, float, float]] = []
    start_idx = 1 if headers[0].lower().startswith(("depth", "iter", "#depth")) else 0
    for lbl, val_s in zip(headers[start_idx:], vals_raw[start_idx:]):
        try:
            flux = float(val_s)
        except ValueError:
            continue
        if not math.isfinite(flux) or flux <= 0.0:
            continue
        wave_aa = _parse_cloudy_line_wavelength_aa(lbl)
        parsed_pairs.append((lbl, wave_aa, flux))

    if not parsed_pairs:
        return []

    hb_flux = next(
        (fl for lbl, w, fl in parsed_pairs if (4855.0 <= w <= 4868.0) or "4861" in lbl),
        parsed_pairs[0][2],
    )
    hb_flux = max(hb_flux, 1.0e-30)
    rows: List[Dict[str, Any]] = []
    for lbl, wave_aa, flux in parsed_pairs:
        rows.append(
            {
                "line_id": lbl,
                "wavelength_aa": round(wave_aa, 2),
                "flux_over_hb": round(flux / hb_flux, 5),
                "emissivity_erg_cm3_s": float(f"{flux:.4e}"),
                "optical_depth": 0.0,
            }
        )
    return rows


def _parse_cloudy_outputs(tmp: Path, model_prefix: str = "model") -> Dict[str, Any]:
    """Parse real CLOUDY output files using pyCloudy.CloudyModel when installed, else direct parsers."""
    out: Dict[str, Any] = {
        "cooling_curve": [],
        "ionization_fractions": [],
        "line_ratios": [],
        "emergent_spectrum": [],
        "t_eq": None,
        "ne_cm3": None,
        "parser": "direct",
        "pycloudy_version": None,
    }

    # Prefer direct `.cool` parsing for accurate per-coolant H+He vs metals breakdown when available
    preferred_cool = tmp / f"{model_prefix}.cool"
    cool_candidates = [preferred_cool] if preferred_cool.is_file() else sorted(tmp.glob("*.cool"))
    for cool_file in cool_candidates:
        parsed_cool = _parse_cloudy_cool_file(cool_file)
        if parsed_cool:
            out["cooling_curve"] = parsed_cool
            break

    # 1. Try pyCloudy.CloudyModel first when pyCloudy is installed
    try:
        import pyCloudy as pc  # type: ignore

        cm = pc.CloudyModel(str(tmp / model_prefix), read_emis=True, read_cont=True)
        out["parser"] = "pyCloudy"
        out["pycloudy_version"] = str(getattr(pc, "__version__", "installed"))
        if hasattr(cm, "te") and cm.te is not None and len(cm.te) > 0:
            te_arr = [float(v) for v in cm.te if math.isfinite(float(v)) and float(v) > 0]
            if te_arr:
                out["t_eq"] = sum(te_arr) / len(te_arr)
        if hasattr(cm, "ne") and cm.ne is not None and len(cm.ne) > 0:
            ne_arr = [float(v) for v in cm.ne if math.isfinite(float(v)) and float(v) > 0]
            if ne_arr:
                out["ne_cm3"] = sum(ne_arr) / len(ne_arr)
        if not out["cooling_curve"] and hasattr(cm, "te") and hasattr(cm, "cool") and hasattr(cm, "heat"):
            for t_v, c_v, h_v in zip(cm.te, cm.cool, cm.heat):
                t_k, ctot, htot = float(t_v), max(float(c_v), 1.0e-30), max(float(h_v), 1.0e-30)
                if t_k > 0 and math.isfinite(t_k):
                    c_h_he, c_metals = _cloudy_coolant_split([], t_k, ctot)
                    out["cooling_curve"].append(
                        {
                            "log_t_k": round(math.log10(t_k), 4),
                            "log_lambda_total": round(math.log10(ctot), 4),
                            "log_lambda_h_he": round(math.log10(c_h_he), 4),
                            "log_lambda_metals": round(math.log10(c_metals), 4),
                            "log_heating": round(math.log10(htot), 4),
                        }
                    )
        if hasattr(cm, "get_ionic"):
            ion_specs = [("H", 0, "I"), ("H", 1, "II"), ("O", 2, "III"), ("O", 5, "VI")]
            for elem, stage_idx, roman in ion_specs:
                try:
                    frac_arr = cm.get_ionic(elem, stage_idx)
                    vals = [float(v) for v in frac_arr if math.isfinite(float(v))]
                    if vals:
                        frac = max(0.0, min(1.0, sum(vals) / len(vals)))
                        out["ionization_fractions"].append(
                            {
                                "species": f"{elem} {roman}",
                                "stage": roman,
                                "fraction": round(frac, 5),
                                "log_column_cm2": 0.0,
                            }
                        )
                except Exception:
                    continue
        if hasattr(cm, "emis_labels") and getattr(cm, "emis_labels", None):
            try:
                emis_pairs: List[Tuple[str, float, float]] = []
                for lbl in list(cm.emis_labels):
                    val = None
                    if hasattr(cm, "get_emis_vol"):
                        val = float(cm.get_emis_vol(lbl))
                    elif hasattr(cm, "get_emis"):
                        arr = [float(x) for x in cm.get_emis(lbl) if math.isfinite(float(x))]
                        val = sum(arr) / len(arr) if arr else None
                    if val is not None and math.isfinite(val) and val > 0.0:
                        emis_pairs.append((str(lbl), _parse_cloudy_line_wavelength_aa(str(lbl)), val))
                if emis_pairs:
                    hb_v = next(
                        (v for l, w, v in emis_pairs if (4855.0 <= w <= 4868.0) or "4861" in l),
                        emis_pairs[0][2],
                    )
                    hb_v = max(hb_v, 1.0e-30)
                    out["line_ratios"] = [
                        {
                            "line_id": l,
                            "wavelength_aa": round(w, 2),
                            "flux_over_hb": round(v / hb_v, 5),
                            "emissivity_erg_cm3_s": float(f"{v:.4e}"),
                            "optical_depth": 0.0,
                        }
                        for l, w, v in emis_pairs
                    ]
            except Exception:
                pass
        if hasattr(cm, "get_cont_x") and hasattr(cm, "get_cont_y"):
            try:
                xs = [float(v) for v in cm.get_cont_x(unit="mu")]
                ys = [float(v) for v in cm.get_cont_y(cont="total", unit="nuFnu")]
                yi = [float(v) for v in cm.get_cont_y(cont="incid", unit="nuFnu")]
                pairs = [
                    (x, max(i_v, 0.0), max(e_v, 0.0))
                    for x, i_v, e_v in zip(xs, yi, ys)
                    if 0.09 <= x <= 1000.0 and math.isfinite(x) and math.isfinite(e_v)
                ]
                if pairs:
                    stride = max(1, len(pairs) // 60)
                    sampled = pairs[::stride]
                    peak = max((max(iv, ev) for _, iv, ev in sampled), default=1.0) or 1.0
                    out["emergent_spectrum"] = [
                        {
                            "coord": round(x, 4),
                            "coord_unit": "um",
                            "flux_intrinsic": round(iv / peak, 6),
                            "flux_emergent": round(ev / peak, 6),
                        }
                        for x, iv, ev in sampled
                    ]
            except Exception:
                pass
    except Exception:
        pass

    # 2. Direct file parsers fill any products not yet populated by pyCloudy
    if not out["line_ratios"]:
        preferred_lin = tmp / f"{model_prefix}.lin"
        lin_candidates = [preferred_lin] if preferred_lin.is_file() else sorted(tmp.glob("*.lin"))
        for lin_file in lin_candidates:
            parsed_lines = _parse_cloudy_line_list_file(lin_file)
            if parsed_lines:
                out["line_ratios"] = parsed_lines
                break

    if not out["ionization_fractions"]:
        ion_rows: List[Dict[str, Any]] = []
        for ext, elem, stages in (
            (".hyd", "H", ((1, "I"), (2, "II"))),
            (".oxy", "O", ((3, "III"), (6, "VI"))),
        ):
            pref = tmp / f"{model_prefix}{ext}"
            cands = [pref] if pref.is_file() else sorted(tmp.glob(f"*{ext}"))
            for fpath in cands:
                stage_vals: Dict[str, List[float]] = {roman: [] for _, roman in stages}
                for line in fpath.read_text(encoding="utf-8", errors="replace").splitlines():
                    if not line.strip() or line.startswith("#"):
                        continue
                    parts = line.split("\t")
                    for col_idx, roman in stages:
                        if col_idx < len(parts):
                            try:
                                v = float(parts[col_idx])
                                if math.isfinite(v):
                                    stage_vals[roman].append(max(0.0, min(1.0, v)))
                            except ValueError:
                                pass
                for _, roman in stages:
                    vals = stage_vals[roman]
                    if vals:
                        ion_rows.append(
                            {
                                "species": f"{elem} {roman}",
                                "stage": roman,
                                "fraction": round(sum(vals) / len(vals), 5),
                                "log_column_cm2": 0.0,
                            }
                        )
                if ion_rows:
                    break
        if ion_rows:
            out["ionization_fractions"] = ion_rows

    if out["t_eq"] is None or out["ne_cm3"] is None:
        preferred_ovr = tmp / f"{model_prefix}.ovr"
        ovr_candidates = [preferred_ovr] if preferred_ovr.is_file() else sorted(tmp.glob("*.ovr"))
        for ovr_file in ovr_candidates:
            tes, nes = [], []
            for line in ovr_file.read_text(encoding="utf-8", errors="replace").splitlines():
                if not line.strip() or line.startswith("#"):
                    continue
                parts = line.split("\t")
                if len(parts) >= 5:
                    try:
                        te_v = float(parts[1])
                        ne_v = float(parts[4])
                        if te_v > 0 and ne_v > 0 and math.isfinite(te_v) and math.isfinite(ne_v):
                            tes.append(te_v)
                            nes.append(ne_v)
                    except ValueError:
                        continue
            if tes:
                out["t_eq"] = out["t_eq"] or (sum(tes) / len(tes))
                out["ne_cm3"] = out["ne_cm3"] or (sum(nes) / len(nes))
                break

    if not out["emergent_spectrum"]:
        preferred_con = tmp / f"{model_prefix}.con"
        con_candidates = [preferred_con] if preferred_con.is_file() else sorted(tmp.glob("*.con"))
        for con_file in con_candidates:
            pairs = []
            for line in con_file.read_text(encoding="utf-8", errors="replace").splitlines():
                if not line.strip() or line.startswith("#"):
                    continue
                parts = line.split("\t")
                if len(parts) >= 7:
                    try:
                        lam_aa = float(parts[0])
                        lam_um = lam_aa * 1.0e-4
                        inc_raw = float(parts[1])
                        tot_raw = float(parts[6])
                        if (
                            0.09 <= lam_um <= 1000.0
                            and math.isfinite(lam_um)
                            and math.isfinite(inc_raw)
                            and math.isfinite(tot_raw)
                        ):
                            pairs.append((lam_um, max(inc_raw, 0.0), max(tot_raw, 0.0)))
                    except ValueError:
                        continue
            if pairs:
                stride = max(1, len(pairs) // 60)
                sampled = pairs[::stride]
                peak = max((max(iv, ev) for _, iv, ev in sampled), default=1.0) or 1.0
                out["emergent_spectrum"] = [
                    {
                        "coord": round(x, 4),
                        "coord_unit": "um",
                        "flux_intrinsic": round(iv / peak, 6),
                        "flux_emergent": round(ev / peak, 6),
                    }
                    for x, iv, ev in sampled
                ]
                break

    return out


def _run_isolated_subprocess(
    cmd: List[str],
    cwd: str,
    timeout: float,
) -> Optional[Tuple[int, str, str]]:
    """Run an external binary in its own session/process group and kill the group on timeout."""
    kwargs: Dict[str, Any] = {
        "cwd": cwd,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
    }
    if os.name == "posix":
        kwargs["start_new_session"] = True
    proc = subprocess.Popen(cmd, **kwargs)
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
        return proc.returncode, stdout or "", stderr or ""
    except subprocess.TimeoutExpired:
        try:
            if os.name == "posix":
                os.killpg(proc.pid, signal.SIGKILL)
            else:
                proc.kill()
        except OSError:
            pass
        try:
            proc.communicate(timeout=2)
        except Exception:
            pass
        return None


def _try_run_real_cloudy(
    deck_text: str, cloudy_path: str, model_prefix: str = "model"
) -> Optional[Tuple[str, Dict[str, Any], str]]:
    """Execute real CLOUDY binary inside an isolated TemporaryDirectory and parse outputs (via pyCloudy if installed)."""
    safe_prefix = re.sub(r"[^A-Za-z0-9_.-]+", "_", model_prefix or "model").strip("._") or "model"
    with tempfile.TemporaryDirectory(prefix="halosight_cloudy_") as tmpdir:
        tmp = Path(tmpdir)
        in_file = tmp / f"{safe_prefix}.in"
        in_file.write_text(deck_text, encoding="utf-8")
        res = _run_isolated_subprocess(
            [cloudy_path, "-r", safe_prefix],
            cwd=tmpdir,
            timeout=UPSTREAM_EXEC_TIMEOUT_SECS,
        )
        if res is None:
            return None
        returncode, proc_stdout, proc_stderr = res
        stdout_tail = (proc_stdout + "\n" + proc_stderr)[-4096:]
        if returncode != 0:
            return None

        parsed = _parse_cloudy_outputs(tmp, model_prefix=safe_prefix)
        ver = _probe_binary_version(cloudy_path, ["-v"]) or "cloudy"
        if parsed.get("pycloudy_version"):
            ver = f"{ver} (pyCloudy {parsed['pycloudy_version']})"
        return ver, parsed, stdout_tail


def _extract_observed_ratio(
    observed_lines: List[Dict[str, Any]],
    num_wave: float,
    den_wave: float,
    tol_aa: float = 5.0,
) -> Optional[float]:
    num_f: Optional[float] = None
    den_f: Optional[float] = None
    for row in observed_lines:
        try:
            w = float(row.get("wavelength_aa", 0.0))
            f = float(row.get("flux", row.get("flux_over_hb", 0.0)))
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(w) and math.isfinite(f)) or f <= 0.0:
            continue
        if abs(w - num_wave) <= tol_aa:
            num_f = f
        elif abs(w - den_wave) <= tol_aa:
            den_f = f
    if num_f is not None and den_f is not None and den_f > 0.0:
        return num_f / den_f
    return None


def _try_run_real_pyneb(
    p: Dict[str, Any],
    observed_lines: Optional[List[Dict[str, Any]]] = None,
) -> Optional[Tuple[str, List[Dict[str, Any]], str, Dict[str, Any]]]:
    """Execute real installed PyNeb atomic emissivity & optional observed-line Te/ne diagnostics."""
    try:
        import pyneb as pn  # type: ignore
    except Exception:
        return None

    te = p["temperature_k"]
    ne = p["electron_density_cm3"]
    from_observed = False

    # If user supplied observed emission-line fluxes, solve (Te, ne) via real PyNeb Diagnostics
    if observed_lines:
        o3_ratio = _extract_observed_ratio(observed_lines, 4363.21, 5006.84)
        s2_ratio = _extract_observed_ratio(observed_lines, 6730.82, 6716.44)
        if o3_ratio is not None and s2_ratio is not None and hasattr(pn, "Diagnostics"):
            try:
                diags = pn.Diagnostics()
                te_sol, ne_sol = diags.getCrossTemDen(
                    "[OIII] 4363/5007", "[SII] 6731/6716", o3_ratio, s2_ratio
                )
                te_f, ne_f = float(te_sol), float(ne_sol)
                if math.isfinite(te_f) and math.isfinite(ne_f) and 500.0 <= te_f <= 1.0e6 and 1.0e-2 <= ne_f <= 1.0e7:
                    te, ne = te_f, ne_f
                    from_observed = True
            except Exception:
                pass

    o3 = pn.Atom("O", 3)
    n2 = pn.Atom("N", 2)
    s2 = pn.Atom("S", 2)
    o2 = pn.Atom("O", 2)
    h1 = pn.RecAtom("H", 1)

    j_hb = float(h1.getEmissivity(te, ne, label="4_2"))
    j_ha = float(h1.getEmissivity(te, ne, label="3_2"))
    j_5007 = float(o3.getEmissivity(te, ne, wave=5007))
    j_4363 = float(o3.getEmissivity(te, ne, wave=4363))
    j_6584 = float(n2.getEmissivity(te, ne, wave=6584))
    j_5755 = float(n2.getEmissivity(te, ne, wave=5755))
    j_6716 = float(s2.getEmissivity(te, ne, wave=6716))
    j_6731 = float(s2.getEmissivity(te, ne, wave=6731))
    j_3726 = float(o2.getEmissivity(te, ne, wave=3726))
    j_3729 = float(o2.getEmissivity(te, ne, wave=3729))

    denom = max(j_hb, 1.0e-35)
    # When no observed lines are supplied, apply solar-relative metallicity (log_z_solar)
    # and ionization-parameter (log_u) ionic-fraction weighting to the metal lines relative to H-beta.
    if not from_observed:
        z_scale = 10.0 ** float(p.get("log_z_solar", 0.0))
        log_u = float(p.get("log_u", -2.5))
        # High-ionization (O III) rises with log U while low-ionization (O II, N II, S II) decreases.
        f_high = 1.0 / (1.0 + 10.0 ** (-(log_u + 2.8)))
        f_low = max(0.05, 1.0 - f_high)
        # Solar number-density abundance proxies (Asplund+09) scaled by metallicity & ionic fraction.
        o_ab = 4.9e-4 * z_scale
        n_ab = 6.8e-5 * z_scale
        s_ab = 1.3e-5 * z_scale
        j_3726 *= o_ab * f_low
        j_3729 *= o_ab * f_low
        j_4363 *= o_ab * f_high
        j_5007 *= o_ab * f_high
        j_5755 *= n_ab * f_low
        j_6584 *= n_ab * f_low
        j_6716 *= s_ab * f_low
        j_6731 *= s_ab * f_low
    raw_lines = [
        ("[O II] 3726", 3726.03, j_3726, 0.01),
        ("[O II] 3729", 3728.82, j_3729, 0.01),
        ("[O III] 4363", 4363.21, j_4363, 0.002),
        ("H I H-beta", 4861.33, j_hb, 0.05),
        ("[O III] 5007", 5006.84, j_5007, 0.02),
        ("[N II] 5755", 5754.59, j_5755, 0.001),
        ("H I H-alpha", 6562.80, j_ha, 0.12),
        ("[N II] 6584", 6583.45, j_6584, 0.015),
        ("[S II] 6716", 6716.44, j_6716, 0.008),
        ("[S II] 6731", 6730.82, j_6731, 0.008),
    ]
    rows = [
        {
            "line_id": lid,
            "wavelength_aa": wave,
            "flux_over_hb": round(em / denom, 5),
            "emissivity_erg_cm3_s": float(f"{em:.4e}"),
            "optical_depth": tau,
        }
        for (lid, wave, em, tau) in raw_lines
    ]
    ver = getattr(pn, "__version__", "installed")
    diag_info = {
        "solved_te_k": round(te, 1),
        "solved_ne_cm3": float(f"{ne:.4g}"),
        "from_observed_lines": from_observed,
    }
    msg = (
        f"PyNeb {ver} solved Te={te:.1f} K, ne={ne:.2f} cm^-3 from observed lines and computed 10 nebular lines."
        if from_observed
        else f"PyNeb {ver} solved 10 nebular lines at Te={te:.1f} K, ne={ne:.2f} cm^-3."
    )
    return str(ver), rows, msg, diag_info


def _build_powderday_parameters_master(p: Dict[str, Any]) -> str:
    """Build a canonical Powderday parameters_master.py paired with parameters_model.py."""
    z = float(p.get("redshift", 0.5))
    dgr = float(p.get("dust_to_gas_ratio", 0.01))
    n_phot = int(p.get("n_photons", 50000))
    return (
        "# Generated by HaloSight Upstream RT Workbench (Powderday master parameters)\n"
        "SED = True\n"
        "IMAGING = False\n"
        "add_neb_emission = True\n"
        "add_agb_dust_model = True\n"
        f"dust_to_gas_ratio = {dgr:.6g}\n"
        f"n_photons_initial = {n_phot}\n"
        f"n_photons_imaging = {n_phot}\n"
        f"n_photons_raytracing_sources = {n_phot}\n"
        f"n_photons_raytracing_dust = {n_phot}\n"
        f"TCMB = {2.7255 * (1.0 + max(0.0, z)):.4f}\n"
    )


def _normalize_powderday_sed_rows(
    wavelengths_um: Any, fluxes: Any
) -> List[Dict[str, Any]]:
    """Convert wavelength [um] and SED flux/luminosity arrays into emergent_spectrum rows."""
    pairs: List[Tuple[float, float]] = []
    for lam_raw, flux_raw in zip(wavelengths_um, fluxes):
        if isinstance(lam_raw, bool) or isinstance(flux_raw, bool):
            continue
        try:
            lam = float(lam_raw)
            val = max(float(flux_raw), 0.0)
        except (TypeError, ValueError, OverflowError):
            continue
        if lam > 0.0 and math.isfinite(lam) and math.isfinite(val):
            pairs.append((lam, val))
    if not pairs:
        return []
    peak = max((v for _, v in pairs), default=1.0) or 1.0
    return [
        {
            "coord": round(lam, 5),
            "coord_unit": "um",
            "flux_intrinsic": round(val / peak, 6),
            "flux_emergent": round(val / peak, 6),
        }
        for lam, val in pairs
    ]


def _try_run_real_powderday(
    p: Dict[str, Any],
    deck_text: str,
    observed_spectrum_text: Optional[str] = None,
) -> Optional[Tuple[str, List[Dict[str, Any]], str, Dict[str, Any]]]:
    """Run real upstream Powderday / Hyperion when installed and executable."""
    powderday_ok, powderday_ver = _pkg_version("powderday", ("powderday",))
    if not powderday_ok:
        return None

    with tempfile.TemporaryDirectory(prefix="halosight_powderday_") as tmpdir:
        tmp = Path(tmpdir)
        master_path = tmp / "parameters_master.py"
        model_path = tmp / "parameters_model.py"
        master_path.write_text(_build_powderday_parameters_master(p), encoding="utf-8")
        model_path.write_text(deck_text, encoding="utf-8")

        # Case A: Direct Python callable exposed by powderday (e.g., run_sed / sed_gen)
        try:
            pd_mod = importlib.import_module("powderday")
            ver = str(getattr(pd_mod, "__version__", powderday_ver or "installed"))
            run_fn = getattr(pd_mod, "run_sed", None)
            if callable(run_fn):
                res = run_fn(
                    str(tmp),
                    master_file="parameters_master",
                    model_file="parameters_model",
                    params=p,
                )
                if isinstance(res, dict) and "wavelength_um" in res and "flux" in res:
                    rows = _normalize_powderday_sed_rows(res["wavelength_um"], res["flux"])
                    if rows:
                        diag = {
                            "n_sed_points": len(rows),
                            "dust_to_gas_ratio": p["dust_to_gas_ratio"],
                            "inclination_deg": p["inclination_deg"],
                            "redshift": p["redshift"],
                        }
                        return ver, rows, f"Powderday {ver} produced {len(rows)} SED points.", diag
        except Exception:
            pass

        # Case B: Invoke pd_front_end.py CLI when available on PATH and parse rtout.sed via hyperion
        pd_cli_ok, pd_cli_full, _ = _find_binary(("pd_front_end.py",), env_var="POWDERDAY_EXE")
        if pd_cli_ok and pd_cli_full:
            try:
                proc_res = _run_isolated_subprocess(
                    [sys.executable, pd_cli_full, ".", "parameters_master", "parameters_model"],
                    cwd=str(tmp),
                    timeout=18.0,
                )
                if proc_res is None:
                    return None
                returncode, proc_stdout, proc_stderr = proc_res
                sed_files = sorted(tmp.glob("*.sed")) + sorted(tmp.glob("rtout*.rtout"))
                if returncode == 0 and sed_files:
                    hyp_ok, _ = _pkg_version("hyperion", ("Hyperion",))
                    if hyp_ok:
                        hyp_model = importlib.import_module("hyperion.model")
                        mo = hyp_model.ModelOutput(str(sed_files[0]))
                        sed_obj = mo.get_sed(inclination=0, aperture=-1)
                        rows = _normalize_powderday_sed_rows(
                            getattr(sed_obj, "wav", []), getattr(sed_obj, "val", [])
                        )
                        if rows:
                            ver = str(powderday_ver or "installed")
                            diag = {
                                "n_sed_points": len(rows),
                                "dust_to_gas_ratio": p["dust_to_gas_ratio"],
                                "inclination_deg": p["inclination_deg"],
                                "redshift": p["redshift"],
                            }
                            tail = (proc_stdout + "\n" + proc_stderr).strip()[-400:]
                            return ver, rows, tail or f"pd_front_end.py produced {len(rows)} SED points.", diag
            except Exception:
                pass

    return None


def _parse_radmc3d_spectrum_rows(spec_arr: Any) -> List[Dict[str, Any]]:
    """Normalize radmc3dPy.analyze.readSpectrum array (shape [N, 2]: lam_um, f_nu) to emergent_spectrum rows."""
    pairs = []
    for row in spec_arr:
        lam_um = float(row[0])
        f_nu = max(float(row[1]), 0.0)
        if lam_um > 0.0 and math.isfinite(lam_um) and math.isfinite(f_nu):
            # Convert F_nu to nu*F_nu proxy (c / lam_um * f_nu) for consistent SED display
            nu_fnu = f_nu / lam_um
            pairs.append((lam_um, nu_fnu))
    if not pairs:
        return []
    peak = max((val for _, val in pairs), default=1.0) or 1.0
    return [
        {
            "coord": round(lam, 4),
            "coord_unit": "um",
            "flux_intrinsic": round(val / peak, 6),
            "flux_emergent": round(val / peak, 6),
        }
        for lam, val in pairs
    ]


def _write_minimal_radmc3d_inputs(tmp: Path, p: Dict[str, Any]) -> None:
    """Write minimal self-contained Cartesian RADMC-3D input files when radmc3dPy is unavailable."""
    n_lam = 24
    lam_min, lam_max = 0.1, 1000.0
    step = (math.log(lam_max) - math.log(lam_min)) / (n_lam - 1)
    lambdas = [math.exp(math.log(lam_min) + i * step) for i in range(n_lam)]

    (tmp / "wavelength_micron.inp").write_text(
        f"{n_lam}\n" + "".join(f"{val:.6e}\n" for val in lambdas),
        encoding="utf-8",
    )

    nx = ny = nz = 4
    half_cm = 4.0 * 3.08567758e21
    edges = [(-half_cm + 2.0 * half_cm * i / nx) for i in range(nx + 1)]
    grid_lines = [
        "1\n",
        "0\n",
        "0\n",
        "0\n",
        "1 1 1\n",
        f"{nx} {ny} {nz}\n",
    ]
    for _axis in range(3):
        grid_lines.extend(f"{e:.6e}\n" for e in edges)
    (tmp / "amr_grid.inp").write_text("".join(grid_lines), encoding="utf-8")

    n_cells = nx * ny * nz
    rho0 = 1.0e-25
    (tmp / "dust_density.inp").write_text(
        f"1\n{n_cells}\n1\n" + "".join(f"{rho0:.6e}\n" for _ in range(n_cells)),
        encoding="utf-8",
    )

    t_star = max(float(p.get("bb_temp_k", p.get("t_eff_k", 5800.0))), 1500.0)
    (tmp / "stars.inp").write_text(
        f"2\n1 {n_lam}\n"
        "6.96e10 1.98847e33 0.0 0.0 0.0\n"
        + "".join(f"{val:.6e}\n" for val in lambdas)
        + f"{-t_star:.1f}\n",
        encoding="utf-8",
    )

    (tmp / "dustopac.inp").write_text(
        "2\n1\n============================================================================\n"
        "1\n0\nhalosight\n----------------------------------------------------------------------------\n",
        encoding="utf-8",
    )

    opac_lines = ["3\n", f"{n_lam}\n"]
    for val in lambdas:
        k_ext = 3.2e4 * (0.55 / max(val, 0.05)) ** 1.15
        k_abs = max(k_ext * 0.5, 1e-6)
        k_sca = max(k_ext * 0.5, 1e-6)
        opac_lines.append(f"{val:.6e} {k_abs:.6e} {k_sca:.6e} 0.4500\n")
    (tmp / "dustkappa_halosight.inp").write_text("".join(opac_lines), encoding="utf-8")


def _try_run_real_radmc3d(
    p: Dict[str, Any],
    deck_text: str,
    observed_spectrum_text: Optional[str] = None,
) -> Optional[Tuple[str, List[Dict[str, Any]], str]]:
    """Run real radmc3dPy / radmc3d on user spectrum.out or via radmc3d binary MCRT."""
    radmc_py_ok, radmc_py_ver = _pkg_version("radmc3dPy", ("radmc3dPy", "radmc3dpy"))
    radmc_bin_ok, radmc_bin_full, _ = _find_binary(("radmc3d",), env_var="RADMC3D_EXE")

    if not radmc_py_ok and not radmc_bin_ok:
        return None

    if observed_spectrum_text is not None:
        if "\x00" in observed_spectrum_text:
            raise ValueError("Observed spectrum text contains forbidden NUL byte")
        if len(observed_spectrum_text.encode("utf-8")) > MAX_DECK_BYTES:
            raise ValueError(f"Observed spectrum text exceeds maximum size of {MAX_DECK_BYTES} bytes")

    with tempfile.TemporaryDirectory(prefix="halosight_radmc3d_") as tmpdir:
        tmp = Path(tmpdir)
        # Case A: User supplied a real RADMC-3D spectrum.out file -> parse with radmc3dPy.analyze.readSpectrum
        if observed_spectrum_text and observed_spectrum_text.strip() and radmc_py_ok:
            try:
                import radmc3dPy  # type: ignore

                spec_file = tmp / "spectrum.out"
                spec_file.write_text(observed_spectrum_text, encoding="utf-8")
                spec_arr = radmc3dPy.analyze.readSpectrum(fname=str(spec_file))
                rows = _parse_radmc3d_spectrum_rows(spec_arr)
                if rows:
                    ver = str(getattr(radmc3dPy, "__version__", radmc_py_ver or "installed"))
                    return (
                        f"radmc3dPy {ver}",
                        rows,
                        f"Parsed {len(rows)} wavelength points from user spectrum.out via radmc3dPy {ver}.",
                    )
            except Exception:
                pass

        # Case B: radmc3d binary is available -> run real radmc3d mctherm + sed in isolated TemporaryDirectory
        if radmc_bin_ok and radmc_bin_full:
            setup_done = False
            if radmc_py_ok:
                try:
                    import radmc3dPy  # type: ignore

                    old_cwd = os.getcwd()
                    try:
                        os.chdir(tmpdir)
                        radmc3dPy.analyze.writeDefaultParfile("ppdisk")
                        radmc3dPy.setup.problemSetupDust("ppdisk", binary=False)
                        setup_done = True
                    finally:
                        os.chdir(old_cwd)
                except Exception:
                    setup_done = False
            if not setup_done:
                _write_minimal_radmc3d_inputs(tmp, p)
            # Write the validated/edited radmc3d.inp AFTER problemSetupDust so it is never overwritten.
            (tmp / "radmc3d.inp").write_text(deck_text, encoding="utf-8")

            therm_res = _run_isolated_subprocess(
                [radmc_bin_full, "mctherm"],
                cwd=tmpdir,
                timeout=UPSTREAM_EXEC_TIMEOUT_SECS,
            )
            if therm_res is None or therm_res[0] != 0:
                return None

            res = _run_isolated_subprocess(
                [radmc_bin_full, "sed", "incl", f"{p['inclination_deg']:.1f}"],
                cwd=tmpdir,
                timeout=UPSTREAM_EXEC_TIMEOUT_SECS,
            )
            if res is None:
                return None
            returncode, proc_stdout, proc_stderr = res
            stdout_tail = (therm_res[1] + "\n" + proc_stdout + "\n" + proc_stderr)[-4096:]
            spec_file = tmp / "spectrum.out"
            if returncode == 0 and spec_file.is_file():
                if radmc_py_ok:
                    import radmc3dPy  # type: ignore

                    spec_arr = radmc3dPy.analyze.readSpectrum(fname=str(spec_file))
                    rows = _parse_radmc3d_spectrum_rows(spec_arr)
                else:
                    raw_lines = [ln.strip() for ln in spec_file.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
                    pts = []
                    for ln in raw_lines[2:]:
                        parts = ln.split()
                        if len(parts) >= 2:
                            try:
                                pts.append((float(parts[0]), float(parts[1])))
                            except ValueError:
                                continue
                    rows = _parse_radmc3d_spectrum_rows(pts)
                if rows:
                    ver = f"radmc3d + radmc3dPy {radmc_py_ver}" if radmc_py_ok else "radmc3d"
                    return ver, rows, stdout_tail

    return None


def _parse_rascas_velocity_spectrum(text: str) -> Tuple[List[Dict[str, Any]], Optional[float]]:
    """Parse velocity-space emergent spectrum rows (and optional f_esc) from RASCAS/COLT output."""
    pts: List[Tuple[float, float, Optional[float]]] = []
    f_esc_found: Optional[float] = None
    for raw in text.splitlines():
        ln = raw.strip()
        if not ln:
            continue
        if ln.startswith(("#", "!")):
            m = re.search(r"f_esc\s*[:=]\s*([0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)", ln, re.IGNORECASE)
            if m:
                try:
                    val = float(m.group(1))
                    if 0.0 < val <= 1.0:
                        f_esc_found = val
                except ValueError:
                    pass
            continue
        parts = ln.replace(",", " ").split()
        if len(parts) >= 2:
            try:
                v_kms = float(parts[0])
                f_em = float(parts[1])
                f_int = float(parts[2]) if len(parts) >= 3 else None
                if math.isfinite(v_kms) and math.isfinite(f_em):
                    pts.append((v_kms, max(0.0, f_em), max(0.0, f_int) if f_int is not None and math.isfinite(f_int) else None))
            except ValueError:
                continue
    if len(pts) < 5:
        return [], f_esc_found
    peak = max((p[1] for p in pts), default=1.0) or 1.0
    rows = [
        {
            "coord": round(v, 2),
            "coord_unit": "km/s",
            "flux_intrinsic": round((fi / peak) if fi is not None else math.exp(-0.5 * (v / 110.0) ** 2), 5),
            "flux_emergent": round(fe / peak, 5),
        }
        for v, fe, fi in pts
    ]
    return rows, f_esc_found


def _try_run_real_rascas(
    p: Dict[str, Any],
    deck_text: str,
) -> Optional[Tuple[str, List[Dict[str, Any]], Optional[float], str]]:
    """Execute a local RASCAS / COLT binary in an isolated TemporaryDirectory with params_RASCAS.cfg."""
    rascas_ok, rascas_full, rascas_base = _find_binary(("rascas", "RASCAS", "colt"), env_var="RASCAS_EXE")
    if not rascas_ok or not rascas_full:
        return None
    with tempfile.TemporaryDirectory(prefix="halosight_rascas_") as tmpdir:
        tmp = Path(tmpdir)
        cfg_file = tmp / "params_RASCAS.cfg"
        cfg_file.write_text(deck_text, encoding="utf-8")
        res = _run_isolated_subprocess(
            [rascas_full, str(cfg_file)],
            cwd=tmpdir,
            timeout=UPSTREAM_EXEC_TIMEOUT_SECS,
        )
        if res is None:
            return None
        returncode, proc_stdout, proc_stderr = res
        stdout_tail = (proc_stdout + "\n" + proc_stderr)[-4096:]
        if returncode != 0:
            return None
        for candidate in (
            tmp / "rascas_spectrum.dat",
            tmp / f"{p['model_name']}_rascas.res",
            tmp / "rascas_result.dat",
        ):
            if candidate.is_file():
                rows, f_esc_val = _parse_rascas_velocity_spectrum(
                    candidate.read_text(encoding="utf-8", errors="replace")
                )
                if rows:
                    return f"binary:{rascas_base or 'rascas'}", rows, f_esc_val, stdout_tail
        rows, f_esc_val = _parse_rascas_velocity_spectrum(proc_stdout)
        if rows:
            return f"binary:{rascas_base or 'rascas'}", rows, f_esc_val, stdout_tail
    return None


def handle_upload_input(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Validate and parse browser-uploaded decks, observed line-flux CSVs, or RADMC-3D spectrum.out."""
    content = payload.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Missing non-empty 'content' for upload-input")
    if "\x00" in content:
        raise ValueError("Uploaded file contains forbidden NUL byte")
    if len(content.encode("utf-8")) > MAX_DECK_BYTES:
        raise ValueError(f"Uploaded file exceeds maximum size of {MAX_DECK_BYTES} bytes")

    raw_name = _validate_str_param(payload, "file_name", "uploaded_input.txt").strip()
    raw_name = re.sub(r"[\x00-\x1f\x7f]+", "", raw_name)
    safe_name = Path(raw_name).name
    if not safe_name or safe_name in (".", ".."):
        safe_name = "uploaded_input.txt"
    kind = _validate_str_param(payload, "kind", "auto").strip().lower()
    ext = Path(safe_name).suffix.lower().lstrip(".")

    lines = [ln for ln in content.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if not lines:
        raise ValueError("Uploaded file contains no non-comment data lines")
    if kind == "observed_lines" or (kind == "auto" and ext in ("csv", "tsv")):
        delim = "\t" if ext == "tsv" or ("\t" in lines[0] and "," not in lines[0]) else ","
        reader = csv.DictReader(lines, delimiter=delim)
        cols = [c.strip().lower() for c in (reader.fieldnames or []) if c]
        if any(c in cols for c in ("wavelength_aa", "wavelength", "wave")) and any(
            c in cols for c in ("flux", "flux_over_hb", "intensity")
        ):
            parsed_lines: List[Dict[str, Any]] = []
            for row in reader:
                norm = {(k.strip().lower() if k else ""): (v.strip() if isinstance(v, str) else v) for k, v in row.items()}
                w_raw = norm.get("wavelength_aa") or norm.get("wavelength") or norm.get("wave")
                f_raw = norm.get("flux") or norm.get("flux_over_hb") or norm.get("intensity")
                lid = norm.get("line_id") or norm.get("line") or norm.get("name") or f"line_{len(parsed_lines) + 1}"
                try:
                    w_val = float(w_raw)  # type: ignore[arg-type]
                    f_val = float(f_raw)  # type: ignore[arg-type]
                except (TypeError, ValueError):
                    continue
                if math.isfinite(w_val) and math.isfinite(f_val) and w_val > 0.0 and f_val > 0.0:
                    parsed_lines.append({"line_id": str(lid)[:40], "wavelength_aa": w_val, "flux": f_val})
            if parsed_lines:
                return {
                    "file_name": safe_name,
                    "detected_kind": "observed_lines",
                    "count": len(parsed_lines),
                    "observed_lines": parsed_lines,
                    "deck_text": None,
                    "observed_spectrum_text": None,
                }

    if kind == "spectrum_out" or (kind == "auto" and safe_name.lower().endswith("spectrum.out")):
        if len(lines) >= 3:
            return {
                "file_name": safe_name,
                "detected_kind": "spectrum_out",
                "count": max(0, len(lines) - 2),
                "observed_lines": [],
                "deck_text": None,
                "observed_spectrum_text": content,
            }

    return {
        "file_name": safe_name,
        "detected_kind": "deck",
        "count": len(lines),
        "observed_lines": [],
        "deck_text": content,
        "observed_spectrum_text": None,
    }


def _run_upstream_smart(
    params: Dict[str, Any],
    smart_params: Optional[Dict[str, Any]],
    deck_text: str,
) -> Optional[Tuple[str, List[Dict[str, Any]], str, Dict[str, Any]]]:
    """Invoke locally installed ch-var/SMART package on validated SED/MCMC parameters."""
    smart_mod = None
    smart_ver = "installed"
    for mod_name in ("SMART", "smart"):
        ok, ver = _pkg_version(mod_name, ("smart", "SMART"))
        if ok:
            try:
                smart_mod = importlib.import_module(mod_name)
                smart_ver = str(getattr(smart_mod, "__version__", None) or ver or "installed")
                break
            except Exception:
                smart_mod = None
    if smart_mod is None:
        return None

    sp = _validate_smart_params(smart_params, params)
    cfg: Dict[str, Any] = {
        "preset_id": sp["preset_id"],
        "redshift": sp["redshift"],
        "initial_params": sp["initial_params"],
        "photometry": sp["photometry"],
        "n_walkers": sp["n_walkers"],
        "n_steps": sp["n_steps"],
        "burn_in_frac": sp["burn_in_frac"],
        "seed": sp["seed"],
        "deck_text": deck_text,
    }

    raw_out: Any = None
    for fn_name in ("run_sed_fit", "run_fit", "fit_sed", "fit", "run"):
        fn = getattr(smart_mod, fn_name, None)
        if callable(fn):
            raw_out = fn(cfg)
            break
    if raw_out is None:
        return None

    spectrum_pts: List[Dict[str, Any]] = []
    if isinstance(raw_out, dict):
        raw_spec = raw_out.get("sed_curve") or raw_out.get("emergent_spectrum") or raw_out.get("spectrum")
        if isinstance(raw_spec, list):
            for pt in raw_spec[:512]:
                if not isinstance(pt, dict):
                    continue
                coord = pt.get("wavelength_obs_um", pt.get("wavelength_um", pt.get("coord")))
                flux_em = pt.get("total_ujy", pt.get("flux_emergent", pt.get("flux_ujy")))
                flux_in = pt.get("flux_intrinsic", flux_em)
                if coord is None or flux_em is None:
                    continue
                if isinstance(coord, bool) or isinstance(flux_em, bool) or isinstance(flux_in, bool):
                    continue
                try:
                    cf = float(coord)
                    ef = float(flux_em)
                    inf = float(flux_in) if flux_in is not None else ef
                except (TypeError, ValueError, OverflowError):
                    continue
                if math.isfinite(cf) and math.isfinite(ef) and math.isfinite(inf):
                    spectrum_pts.append(
                        {
                            "coord": cf,
                            "coord_unit": "um",
                            "flux_intrinsic": inf,
                            "flux_emergent": ef,
                        }
                    )

    if not spectrum_pts:
        return None

    diag: Dict[str, Any] = {
        "engine": "smart",
        "upstream_version": smart_ver,
        "preset_id": cfg["preset_id"],
        "redshift": cfg["redshift"],
        "n_walkers": cfg["n_walkers"],
        "n_steps": cfg["n_steps"],
        "n_photometry_bands": len(cfg["photometry"]),
        "n_sed_points": len(spectrum_pts),
    }
    if isinstance(raw_out, dict):
        if isinstance(raw_out.get("best_fit"), dict):
            diag["best_fit"] = raw_out["best_fit"]
        if isinstance(raw_out.get("diagnostics"), dict):
            diag["upstream_diagnostics"] = raw_out["diagnostics"]

    stdout_tail = (
        f"Executed upstream SMART ({smart_ver}) for preset={cfg['preset_id']} "
        f"at z={cfg['redshift']:.4f} ({len(spectrum_pts)} SED points)."
    )
    return smart_ver, spectrum_pts, stdout_tail, diag


def run_pipeline(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Run upstream RT/photoionization engine or deterministic analytical preview."""
    t0 = time.monotonic()
    if "params" in payload and payload["params"] is not None and not isinstance(payload["params"], dict):
        raise ValueError("Parameter 'params' must be a JSON object")
    params_in = payload["params"] if isinstance(payload.get("params"), dict) else payload
    merged = dict(params_in)
    if "engine" in payload:
        merged["engine"] = payload["engine"]
    p = validate_params(merged)
    eng = p["engine"]
    raw_prefer = payload.get("prefer_upstream", True)
    if raw_prefer is None:
        prefer_upstream = True
    elif not isinstance(raw_prefer, bool):
        raise ValueError("Parameter 'prefer_upstream' must be a boolean")
    else:
        prefer_upstream = raw_prefer
    raw_obs_lines = payload.get("observed_lines")
    if raw_obs_lines is not None and not isinstance(raw_obs_lines, list):
        raise ValueError("Parameter 'observed_lines' must be a list")
    observed_lines = raw_obs_lines if isinstance(raw_obs_lines, list) else None
    raw_obs_spec = payload.get("observed_spectrum_text")
    if raw_obs_spec is not None and not isinstance(raw_obs_spec, str):
        raise ValueError("Parameter 'observed_spectrum_text' must be a string")
    if raw_obs_spec is not None:
        if "\x00" in raw_obs_spec:
            raise ValueError("Observed spectrum text contains forbidden NUL byte")
        if len(raw_obs_spec.encode("utf-8")) > MAX_DECK_BYTES:
            raise ValueError(f"Observed spectrum text exceeds maximum size of {MAX_DECK_BYTES} bytes")
    observed_spectrum_text = raw_obs_spec

    raw_smart = payload.get("smart_params")
    if raw_smart is not None and not isinstance(raw_smart, dict):
        raise ValueError("Parameter 'smart_params' must be a JSON object")
    smart_params = raw_smart if isinstance(raw_smart, dict) else None
    deck_input = dict(p)
    if smart_params is not None:
        deck_input["smart_params"] = smart_params
    deck_bundle = generate_deck(deck_input)
    deck_text = payload.get("deck_text")
    if deck_text is not None and not isinstance(deck_text, str):
        raise ValueError("Parameter 'deck_text' must be a string")
    custom_deck_provided = isinstance(deck_text, str) and bool(deck_text.strip())
    if custom_deck_provided:
        assert isinstance(deck_text, str)
        if len(deck_text.encode("utf-8")) > MAX_DECK_BYTES:
            raise ValueError(f"Deck exceeds maximum size of {MAX_DECK_BYTES} bytes")
        if "\x00" in deck_text:
            raise ValueError("Deck contains forbidden NUL byte")
        if eng == "pyneb":
            te_parsed, ne_parsed = _parse_pyneb_deck_params(deck_text)
            p["temperature_k"] = te_parsed
            p["electron_density_cm3"] = ne_parsed
    else:
        deck_text = deck_bundle["deck_text"]

    reproducible_script = _build_reproducible_script(eng, p, deck_text)

    # Baseline deterministic analytical products (fallback / preview)
    cooling_curve = _compute_cooling_curve(p["log_z_solar"], p["log_u"])
    best_row = min(cooling_curve, key=lambda r: abs(r["log_lambda_total"] - r["log_heating"]))
    t_eq = 10.0 ** best_row["log_t_k"] if eng == "cloudy" else p["temperature_k"]
    ne_cm3 = (10.0 ** p["log_hden"]) * 1.15 if eng == "cloudy" else p["electron_density_cm3"]
    ionization_fractions = _compute_ionization_fractions(p["log_u"], p["log_nh_stop"], p["log_z_solar"], t_eq)
    line_ratios = _compute_nebular_lines(t_eq, ne_cm3, p["log_z_solar"], p["log_u"])
    emergent_spectrum, f_esc = _compute_emergent_spectrum(p)

    engine_mode = "builtin_preview"
    upstream_version: Optional[str] = None
    diagnostics: Optional[Dict[str, Any]] = None
    engine_steps: List[Dict[str, Any]] = [
        {"step": "cooling_curve", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None},
        {"step": "ionization_fractions", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None},
        {"step": "line_ratios", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None},
        {"step": "emergent_spectrum", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None},
    ]

    def _set_step(step_name: str, pkg: str, ver: str) -> None:
        for s in engine_steps:
            if s["step"] == step_name:
                s["engine_mode"] = "upstream"
                s["package"] = pkg
                s["version"] = ver

    provenance_note = (
        f"Upstream {ENGINE_METADATA[eng]['name']} not installed or preview requested; "
        "executed Analytical Preview (HaloSight built-in)."
    )
    stdout_tail = f"Generated {deck_bundle['filename']} ({len(deck_text.splitlines())} lines) and computed Analytical Preview diagnostics."

    if prefer_upstream:
        if eng == "cloudy":
            c_ok, c_full, _ = _find_binary(("cloudy.exe", "cloudy"), env_var="CLOUDY_EXE")
            if c_ok and c_full:
                res = _try_run_real_cloudy(deck_text, c_full, model_prefix=p["model_name"])
                if res is not None:
                    upstream_version, parsed_out, stdout_tail = res
                    parsed_any = False
                    if parsed_out.get("cooling_curve"):
                        cooling_curve = parsed_out["cooling_curve"]
                        _set_step("cooling_curve", "cloudy", upstream_version)
                        parsed_any = True
                    if parsed_out.get("ionization_fractions"):
                        ionization_fractions = parsed_out["ionization_fractions"]
                        _set_step("ionization_fractions", "cloudy", upstream_version)
                        parsed_any = True
                    if parsed_out.get("line_ratios"):
                        line_ratios = parsed_out["line_ratios"]
                        _set_step("line_ratios", "cloudy", upstream_version)
                        parsed_any = True
                    if parsed_out.get("emergent_spectrum"):
                        emergent_spectrum = parsed_out["emergent_spectrum"]
                        _set_step("emergent_spectrum", "cloudy", upstream_version)
                        parsed_any = True
                    if parsed_out.get("t_eq") is not None:
                        t_eq = float(parsed_out["t_eq"])
                        parsed_any = True
                    if parsed_out.get("ne_cm3") is not None:
                        ne_cm3 = float(parsed_out["ne_cm3"])
                        parsed_any = True
                    if parsed_out.get("cooling_curve"):
                        target_log_t = math.log10(max(t_eq, 100.0))
                        best_row = min(
                            cooling_curve,
                            key=lambda r: abs(float(r["log_t_k"]) - target_log_t),
                        )
                    if parsed_any:
                        engine_mode = "upstream"
                        provenance_note = f"Executed local CLOUDY binary ({upstream_version}) on validated deck."
                    else:
                        provenance_note = (
                            f"Local CLOUDY binary ({upstream_version}) exited without parseable output files; "
                            "showing Analytical Preview (HaloSight built-in)."
                        )
        elif eng == "pyneb":
            res_pn = _try_run_real_pyneb(p, observed_lines=observed_lines)
            if res_pn is not None:
                upstream_version, pn_lines, stdout_tail, diagnostics = res_pn
                line_ratios = pn_lines
                t_eq = float(diagnostics["solved_te_k"])
                ne_cm3 = float(diagnostics["solved_ne_cm3"])
                _set_step("line_ratios", "pyneb", upstream_version)
                engine_mode = "upstream"
                provenance_note = (
                    f"Executed local PyNeb ({upstream_version}) on observed line-flux diagnostics."
                    if diagnostics.get("from_observed_lines")
                    else f"Executed local PyNeb ({upstream_version}) atomic emissivity solver."
                )
        elif eng == "radmc3d":
            res_r3d = _try_run_real_radmc3d(p, deck_text, observed_spectrum_text=observed_spectrum_text)
            if res_r3d is not None:
                upstream_version, r3d_spec, stdout_tail = res_r3d
                emergent_spectrum = r3d_spec
                _set_step("emergent_spectrum", "radmc3d", upstream_version)
                engine_mode = "upstream"
                provenance_note = f"Executed local RADMC-3D / radmc3dPy ({upstream_version}) on validated input."
            else:
                radmc_py_ok, radmc_py_ver = _pkg_version("radmc3dPy", ("radmc3dPy", "radmc3dpy"))
                if radmc_py_ok:
                    upstream_version = f"radmc3dPy {radmc_py_ver}"
                    provenance_note = (
                        f"Detected radmc3dPy ({radmc_py_ver}) without radmc3d binary or uploaded spectrum.out; "
                        "validated radmc3d.inp and executed Analytical Preview (HaloSight built-in)."
                    )
        elif eng == "rascas":
            res_rascas = _try_run_real_rascas(p, deck_text)
            if res_rascas is not None:
                upstream_version, rascas_spec, rascas_fesc, stdout_tail = res_rascas
                emergent_spectrum = rascas_spec
                if rascas_fesc is not None:
                    f_esc = rascas_fesc
                _set_step("emergent_spectrum", "rascas", upstream_version)
                engine_mode = "upstream"
                provenance_note = f"Executed local RASCAS/COLT ({upstream_version}) on params_RASCAS.cfg."
            else:
                st = probe_status()
                eng_st = next((e for e in st["engines"] if e["id"] == "rascas"), None)
                if eng_st and eng_st["available"]:
                    upstream_version = eng_st.get("version") or "installed"
                    provenance_note = (
                        f"Detected local {ENGINE_METADATA[eng]['name']} ({upstream_version}); "
                        "local binary returned no emergent spectrum without AMR domain dump; "
                        "computed Analytical Preview (HaloSight built-in)."
                    )
        elif eng == "powderday":
            res_pd = _try_run_real_powderday(p, deck_text, observed_spectrum_text=observed_spectrum_text)
            if res_pd is not None:
                upstream_version, pd_spec, stdout_tail, pd_diag = res_pd
                emergent_spectrum = pd_spec
                diagnostics = pd_diag
                _set_step("emergent_spectrum", "powderday", upstream_version)
                engine_mode = "upstream"
                provenance_note = (
                    f"Executed local Powderday ({upstream_version}) radiative transfer on validated "
                    "parameters_master.py and parameters_model.py."
                )
            else:
                pd_ok, pd_ver = _pkg_version("powderday", ("powderday",))
                if pd_ok:
                    upstream_version = pd_ver or "installed"
                    provenance_note = (
                        f"Detected local Powderday ({upstream_version}) without a runnable hydro snapshot / SED output; "
                        "validated parameters_master.py + parameters_model.py and computed Analytical Preview (HaloSight built-in)."
                    )
        elif eng == "smart":
            smart_res = None
            smart_err: Optional[str] = None
            try:
                smart_res = _run_upstream_smart(p, smart_params, deck_text)
            except Exception as exc:
                smart_err = str(exc)
            if smart_res is not None:
                upstream_version, smart_spec, stdout_tail, diagnostics = smart_res
                emergent_spectrum = smart_spec
                _set_step("emergent_spectrum", "smart", upstream_version)
                engine_mode = "upstream"
                provenance_note = f"Executed local SMART ({upstream_version}) on validated SED/MCMC parameters."
            else:
                st = probe_status()
                eng_st = next((e for e in st["engines"] if e["id"] == "smart"), None)
                if eng_st and eng_st["available"]:
                    upstream_version = eng_st.get("version") or "installed"
                    reason = (
                        f"upstream call raised: {smart_err}"
                        if smart_err
                        else "no compatible callable SED-fit entrypoint found in installed SMART module"
                    )
                    provenance_note = (
                        f"Detected local SMART ({upstream_version}) but {reason}; "
                        "fell back to Analytical Preview (HaloSight built-in)."
                    )
        elif eng == "thor":
            st = probe_status()
            eng_st = next((e for e in st["engines"] if e["id"] == eng), None)
            if eng_st and eng_st["available"]:
                upstream_version = eng_st.get("version") or "installed"
                provenance_note = (
                    f"Detected local {ENGINE_METADATA[eng]['name']} ({upstream_version}); "
                    "validated native deck and computed Analytical Preview (HaloSight built-in)."
                )

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    total_cool = 10.0 ** best_row["log_lambda_total"]
    line_lum = 1.0e41 * (10.0 ** (0.5 * (p["log_u"] + 2.0))) * f_esc
    engine_label = (
        f"{eng} {upstream_version}"
        if engine_mode == "upstream" and upstream_version
        else "Analytical Preview (HaloSight built-in)"
    )

    return {
        "engine": eng,
        "engine_mode": engine_mode,
        "engine_label": engine_label,
        "engine_steps": engine_steps,
        "upstream_version": upstream_version,
        "provenance_note": provenance_note,
        "diagnostics": diagnostics,
        "elapsed_ms": elapsed_ms,
        "deck_filename": deck_bundle["filename"],
        "deck_text": deck_text,
        "reproducible_script": reproducible_script,
        "bibtex": deck_bundle["bibtex"],
        "summary": {
            "equilibrium_temp_k": round(t_eq, 1),
            "electron_density_cm3": float(f"{ne_cm3:.4g}"),
            "ionization_param_log_u": round(p["log_u"], 3),
            "total_cooling_erg_cm3_s": float(f"{total_cool:.4e}"),
            "escape_fraction": round(f_esc, 4),
            "line_luminosity_erg_s": float(f"{line_lum:.4e}"),
            "notes": [
                provenance_note,
                f"Deck format: {deck_bundle['format']} ({deck_bundle['filename']})",
            ],
        },
        "cooling_curve": cooling_curve,
        "ionization_fractions": ionization_fractions,
        "line_ratios": line_ratios,
        "emergent_spectrum": emergent_spectrum,
        "stdout_tail": stdout_tail,
    }


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def main(argv: List[str]) -> int:
    real_stdout = sys.stdout
    if len(argv) < 2 or argv[1] not in ("status", "generate-deck", "upload-input", "run"):
        msg = "Usage: upstream_rt_worker.py <status|generate-deck|upload-input|run>"
        real_stdout.write(json.dumps({"ok": False, "error": msg, "error_code": "ArgumentError"}, allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"{msg}\n")
        return 2

    cmd = argv[1]
    try:
        with contextlib.redirect_stdout(sys.stderr):
            if cmd == "status":
                result = probe_status()
            else:
                raw_stdin = sys.stdin.read()
                payload = json.loads(raw_stdin, parse_constant=_reject_non_finite) if raw_stdin.strip() else {}
                if not isinstance(payload, dict):
                    raise ValueError("Request payload must be a JSON object")
                if cmd == "generate-deck":
                    result = generate_deck(payload)
                elif cmd == "upload-input":
                    result = handle_upload_input(payload)
                else:
                    result = run_pipeline(payload)
        real_stdout.write(json.dumps(result, allow_nan=False))
        real_stdout.flush()
        return 0
    except (ValueError, RecursionError, UnicodeDecodeError) as exc:
        err = {"ok": False, "error": str(exc), "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(err, allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"Validation error: {exc}\n")
        return 1
    except Exception as exc:
        err = {"ok": False, "error": str(exc), "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(err, allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"Worker error: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
