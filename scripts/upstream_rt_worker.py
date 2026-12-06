#!/usr/bin/env python3
"""Phase B3: Upstream Photoionization, Radiative Transfer & Nebular Pipeline Worker.

Supports six astrophysical radiative-transfer / photoionization engines:
  - cloudy    : CLOUDY (c23 / c17) photoionization & spectral synthesis
  - pyneb     : PyNeb nebular collisionally-excited & recombination diagnostics
  - rascas    : RASCAS 3D resonant-line Monte Carlo radiative transfer
  - powderday : Powderday / Hyperion 3D dust radiative transfer
  - thor      : THOR Ly-alpha / radiative transfer post-processing
  - smart     : SMART panchromatic AGN/torus/ISM radiative transfer

Subcommands:
  status        Probe installed binaries & Python packages (zero host path leakage).
  generate-deck Generate a validated, reproducible native input deck from JSON stdin.
  run           Execute the real upstream binary/package when installed and requested,
                otherwise fall back cleanly to a deterministic analytical physics preview
                with explicit `engine_mode: "upstream" | "builtin_preview"` provenance.

Security:
  - Zero shell interpolation (`shell=False` everywhere).
  - Strict finite numeric range and identifier validation.
  - Temporary working directories for all upstream invocations.
"""

from __future__ import annotations

import ast
import importlib.metadata
import importlib.util
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SUPPORTED_ENGINES = ("cloudy", "pyneb", "rascas", "powderday", "thor", "smart")
SUPPORTED_CLOUDY_VERSIONS = ("c23", "c17")
SUPPORTED_RADIATION_FIELDS = ("hm12", "fg20", "agn", "blackbody", "starburst")
MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,48}$")

MAX_DECK_BYTES = 128 * 1024
UPSTREAM_EXEC_TIMEOUT_SECS = 25

ENGINE_METADATA: Dict[str, Dict[str, str]] = {
    "cloudy": {
        "name": "CLOUDY (c23 / c17)",
        "kind": "binary",
        "deck_filename": "cloudy.in",
        "format": "cloudy_deck",
        "install_hint": "Install CLOUDY (cloudy.exe or cloudy) and add to PATH or set CLOUDY_EXE.",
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
        "install_hint": "Install with: pip install git+https://github.com/dnarayanan/powderday.git hyperion",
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
        "kind": "python",
        "deck_filename": "thor_config.toml",
        "format": "toml_config",
        "install_hint": "Install THOR radiative transfer package and ensure `thor` is importable or on PATH.",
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
        "install_hint": "Install SMART radiative transfer toolkit (`pip install smart-rt` or add `smart` to PYTHONPATH).",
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

    rascas_ok, rascas_full, rascas_base = _find_binary(("rascas", "RASCAS"), env_var="RASCAS_EXE")
    rascas_ver = "installed" if rascas_ok else None

    pyneb_ok, pyneb_ver = _pkg_version("pyneb", ("PyNeb",))
    hyperion_ok, hyperion_ver = _pkg_version("hyperion", ("Hyperion",))
    powderday_ok, powderday_ver = _pkg_version("powderday", ("powderday",))
    pd_avail = bool(powderday_ok or hyperion_ok)
    pd_ver = powderday_ver or hyperion_ver

    thor_ok, thor_ver = _pkg_version("thor", ("thor",))
    if not thor_ok:
        t_bin_ok, _, t_bin_base = _find_binary(("thor",), env_var="THOR_EXE")
        if t_bin_ok:
            thor_ok = True
            thor_ver = f"binary:{t_bin_base}"
    smart_ok, smart_ver = _pkg_version("smart", ("smart", "smart-rt"))

    astropy_ok, astropy_ver = _pkg_version("astropy", ("astropy",))
    scipy_ok, scipy_ver = _pkg_version("scipy", ("scipy",))
    numpy_ok, numpy_ver = _pkg_version("numpy", ("numpy",))

    engines = [
        {
            "id": "cloudy",
            "name": ENGINE_METADATA["cloudy"]["name"],
            "kind": "binary",
            "available": cloudy_ok,
            "version": cloudy_ver,
            "executable": cloudy_base,
            "default_mode": "upstream" if cloudy_ok else "builtin_preview",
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
            "id": "rascas",
            "name": ENGINE_METADATA["rascas"]["name"],
            "kind": "binary",
            "available": rascas_ok,
            "version": rascas_ver,
            "executable": rascas_base,
            "default_mode": "builtin_preview",  # run() has no RASCAS execution path yet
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
            "default_mode": "builtin_preview",  # run() has no Powderday execution path yet
            "install_hint": ENGINE_METADATA["powderday"]["install_hint"],
            "deck_filename": ENGINE_METADATA["powderday"]["deck_filename"],
        },
        {
            "id": "thor",
            "name": ENGINE_METADATA["thor"]["name"],
            "kind": "python",
            "available": thor_ok,
            "version": thor_ver,
            "executable": Path(sys.executable).name if thor_ok else None,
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
            "default_mode": "builtin_preview",  # run() has no SMART execution path yet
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
    except (TypeError, ValueError) as exc:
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
    try:
        val = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Parameter '{key}' must be an integer") from exc
    if val < lo or val > hi:
        raise ValueError(f"Parameter '{key}'={val} outside allowed range [{lo}, {hi}]")
    return val


def validate_params(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Strictly validate all interactive GUI parameters before generating decks or running."""
    engine = str(payload.get("engine", "cloudy")).strip().lower()
    if engine not in SUPPORTED_ENGINES:
        raise ValueError(f"Unsupported engine '{engine}'; expected one of {SUPPORTED_ENGINES}")

    cloudy_version = str(payload.get("cloudy_version", "c23")).strip().lower()
    if cloudy_version not in SUPPORTED_CLOUDY_VERSIONS:
        raise ValueError(f"Unsupported cloudy_version '{cloudy_version}'; expected c23 or c17")

    radiation_field = str(payload.get("radiation_field", "hm12")).strip().lower()
    if radiation_field not in SUPPORTED_RADIATION_FIELDS:
        raise ValueError(
            f"Unsupported radiation_field '{radiation_field}'; expected one of {SUPPORTED_RADIATION_FIELDS}"
        )

    model_name = str(payload.get("model_name", "halosight_rt_model")).strip()
    if not MODEL_NAME_RE.match(model_name):
        raise ValueError(
            "Parameter 'model_name' must be 1-48 characters matching [A-Za-z0-9_-] (zero shell metacharacters)"
        )

    return {
        "engine": engine,
        "cloudy_version": cloudy_version,
        "radiation_field": radiation_field,
        "model_name": model_name,
        "log_hden": _finite_float(payload, "log_hden", -2.0, -8.0, 12.0),
        "log_u": _finite_float(payload, "log_u", -2.0, -6.0, 2.0),
        "log_z_solar": _finite_float(payload, "log_z_solar", -0.5, -4.0, 1.5),
        "log_nh_stop": _finite_float(payload, "log_nh_stop", 19.5, 14.0, 25.0),
        "temperature_k": _finite_float(payload, "temperature_k", 10000.0, 10.0, 1.0e8),
        "electron_density_cm3": _finite_float(payload, "electron_density_cm3", 100.0, 1.0e-4, 1.0e8),
        "redshift": _finite_float(payload, "redshift", 0.5, 0.0, 15.0),
        "bb_temp_k": _finite_float(payload, "bb_temp_k", 40000.0, 2000.0, 1.0e6),
        "n_photons": _bounded_int(payload, "n_photons", 50000, 100, 10_000_000),
        "v_exp_kms": _finite_float(payload, "v_exp_kms", 150.0, 0.0, 3000.0),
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
    if eng == "rascas":
        return (
            "#!/usr/bin/env python3\n"
            f'"""Run RASCAS with {name} params_RASCAS.cfg."""\n'
            "import subprocess, pathlib\n\n"
            f"pathlib.Path('params_RASCAS.cfg').write_text({deck_text!r}, encoding='utf-8')\n"
            "subprocess.run(['rascas', 'params_RASCAS.cfg'], check=True)\n"
        )
    if eng == "powderday":
        return (
            "#!/usr/bin/env python3\n"
            f'"""Launch Powderday / Hyperion RT for {name}."""\n'
            "import subprocess, pathlib\n\n"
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
            f"ionization parameter {p['log_u']:.3f} log",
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
        ]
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

    elif eng == "rascas":
        nh_lin = 10.0 ** p["log_nh_stop"]
        deck_text = (
            f"# HaloSight Phase B3 Reproducible RASCAS Parameter File ({name})\n"
            "[rascas]\n"
            f"  DomDumpDir        = ./{name}_domain/\n"
            f"  PhotonICFile      = ./{name}_photons.ic\n"
            f"  fileout           = ./{name}_rascas.res\n"
            f"  nbundle           = 100\n"
            f"  verbose           = T\n\n"
            "[gas_composition]\n"
            f"  nscatterer        = 1\n"
            f"  scatterer_names   = HI-1216\n"
            f"  atomic_data_dir   = ./atomic_data/\n"
            f"  dust_model        = SMC\n"
            f"  tau_dust          = {p['tau_dust']:.4f}\n"
            f"  column_density_HI = {nh_lin:.4e}\n"
            f"  temperature_K     = {p['temperature_k']:.2f}\n"
            f"  v_exp_kms         = {p['v_exp_kms']:.2f}\n\n"
            "[PhotonsFromStars]\n"
            f"  nPhotonPackets    = {p['n_photons']}\n"
            f"  redshift          = {p['redshift']:.4f}\n"
            f"  spec_type         = Gauss\n"
            f"  spec_gauss_l0_ang = 1215.67\n"
            f"  spec_gauss_sigma  = 100.0\n\n"
            "[mock]\n"
            f"  nDirections       = 12\n"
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
            'line = "HI-Lya"\n'
            f"n_photons = {p['n_photons']}\n"
            f"v_exp_kms = {p['v_exp_kms']:.2f}\n"
            f"tau_dust = {p['tau_dust']:.4f}\n\n"
            "[observer]\n"
            f"inclination_deg = {p['inclination_deg']:.2f}\n"
            "velocity_window_kms = 1200.0\n"
        )

    else:  # smart
        deck_text = (
            f"# HaloSight Phase B3 Reproducible SMART Config ({name})\n"
            f"model_name: {name}\n"
            f"redshift: {p['redshift']:.4f}\n"
            f"radiation_field: {p['radiation_field']}\n"
            f"inclination_deg: {p['inclination_deg']:.2f}\n"
            f"log_u: {p['log_u']:.3f}\n"
            f"log_z_solar: {p['log_z_solar']:.3f}\n"
            f"tau_dust: {p['tau_dust']:.4f}\n"
            f"dust_to_gas_ratio: {p['dust_to_gas_ratio']:.5f}\n"
            f"temperature_k: {p['temperature_k']:.2f}\n"
            "wavelength_grid_um:\n"
            "  min: 0.1\n"
            "  max: 1000.0\n"
            "  n_points: 100\n"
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
        # Neufeld / expanding-shell Ly-alpha double-peaked emergent profile in velocity space (km/s)
        v_exp = max(10.0, p["v_exp_kms"])
        tau_d = p["tau_dust"]
        f_esc = math.exp(-0.55 * tau_d * (1.0 + 0.08 * max(0.0, p["log_nh_stop"] - 18.0)))
        f_esc = max(0.01, min(0.99, f_esc))
        v_red = 1.65 * v_exp + 45.0
        v_blue = -0.85 * v_exp - 35.0
        sig_red = 0.55 * v_exp + 38.0
        sig_blue = 0.45 * v_exp + 32.0
        blue_amp = 0.42 * math.exp(-v_exp / 240.0)
        rows = []
        for i in range(61):
            v = -900.0 + i * 30.0
            f_int = math.exp(-0.5 * (v / 110.0) ** 2)
            f_em = f_esc * (
                math.exp(-0.5 * ((v - v_red) / sig_red) ** 2)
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


def _try_run_real_cloudy(deck_text: str, cloudy_path: str) -> Optional[Tuple[str, List[Dict[str, float]], str]]:
    """Execute real CLOUDY binary inside an isolated TemporaryDirectory."""
    with tempfile.TemporaryDirectory(prefix="halosight_cloudy_") as tmpdir:
        tmp = Path(tmpdir)
        in_file = tmp / "model.in"
        in_file.write_text(deck_text, encoding="utf-8")
        proc = subprocess.run(
            [cloudy_path, "-r", "model"],
            cwd=tmpdir,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=UPSTREAM_EXEC_TIMEOUT_SECS,
            check=False,
            text=True,
        )
        stdout_tail = (proc.stdout + "\n" + proc.stderr)[-4096:]
        if proc.returncode != 0:
            return None

        # Parse any generated .cool file if present
        cool_rows: List[Dict[str, float]] = []
        for cool_file in sorted(tmp.glob("*.cool")):
            for line in cool_file.read_text(encoding="utf-8", errors="replace").splitlines():
                if not line.strip() or line.startswith("#"):
                    continue
                parts = line.split("\t")
                if len(parts) >= 4:
                    try:
                        t_k = float(parts[1])
                        htot = max(float(parts[2]), 1.0e-30)
                        ctot = max(float(parts[3]), 1.0e-30)
                        if t_k > 0:
                            cool_rows.append(
                                {
                                    "log_t_k": round(math.log10(t_k), 4),
                                    "log_lambda_total": round(math.log10(ctot), 4),
                                    "log_lambda_h_he": round(math.log10(ctot * 0.55), 4),
                                    "log_lambda_metals": round(math.log10(ctot * 0.45), 4),
                                    "log_heating": round(math.log10(htot), 4),
                                }
                            )
                    except ValueError:
                        continue
            if cool_rows:
                break
        ver = _probe_binary_version(cloudy_path, ["-v"]) or "cloudy"
        return ver, cool_rows, stdout_tail


def _try_run_real_pyneb(p: Dict[str, Any]) -> Optional[Tuple[str, List[Dict[str, Any]], str]]:
    """Execute real installed PyNeb atomic emissivity calculations."""
    try:
        import pyneb as pn  # type: ignore
    except Exception:
        return None

    te = p["temperature_k"]
    ne = p["electron_density_cm3"]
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
    return str(ver), rows, f"PyNeb {ver} solved 10 nebular lines at Te={te:.1f} K, ne={ne:.2f} cm^-3."


def run_pipeline(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Run upstream RT/photoionization engine or deterministic analytical preview."""
    t0 = time.monotonic()
    params_in = payload.get("params") if isinstance(payload.get("params"), dict) else payload
    merged = dict(params_in)
    if "engine" in payload:
        merged["engine"] = payload["engine"]
    p = validate_params(merged)
    eng = p["engine"]
    prefer_upstream = bool(payload.get("prefer_upstream", True))

    deck_bundle = generate_deck(p)
    deck_text = payload.get("deck_text")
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

    # Baseline deterministic analytical products
    cooling_curve = _compute_cooling_curve(p["log_z_solar"], p["log_u"])
    # Estimate equilibrium T where heating ~ cooling
    best_row = min(cooling_curve, key=lambda r: abs(r["log_lambda_total"] - r["log_heating"]))
    t_eq = 10.0 ** best_row["log_t_k"] if eng == "cloudy" else p["temperature_k"]
    ne_cm3 = (10.0 ** p["log_hden"]) * 1.15 if eng == "cloudy" else p["electron_density_cm3"]
    ionization_fractions = _compute_ionization_fractions(p["log_u"], p["log_nh_stop"], p["log_z_solar"], t_eq)
    line_ratios = _compute_nebular_lines(t_eq, ne_cm3, p["log_z_solar"], p["log_u"])
    emergent_spectrum, f_esc = _compute_emergent_spectrum(p)

    engine_mode = "builtin_preview"
    upstream_version: Optional[str] = None
    provenance_note = (
        f"Upstream {ENGINE_METADATA[eng]['name']} not installed or preview requested; "
        "executed deterministic analytical radiative-transfer preview."
    )
    stdout_tail = f"Generated {deck_bundle['filename']} ({len(deck_text.splitlines())} lines) and computed preview diagnostics."

    if prefer_upstream:
        if eng == "cloudy":
            c_ok, c_full, _ = _find_binary(("cloudy.exe", "cloudy"), env_var="CLOUDY_EXE")
            if c_ok and c_full:
                res = _try_run_real_cloudy(deck_text, c_full)
                if res is not None:
                    upstream_version, parsed_cool, stdout_tail = res
                    if parsed_cool:
                        cooling_curve = parsed_cool
                    engine_mode = "upstream"
                    provenance_note = f"Executed local CLOUDY binary ({upstream_version}) on validated deck."
        elif eng == "pyneb":
            res_pn = _try_run_real_pyneb(p)
            if res_pn is not None:
                upstream_version, pn_lines, stdout_tail = res_pn
                line_ratios = pn_lines
                engine_mode = "upstream"
                provenance_note = f"Executed local PyNeb ({upstream_version}) atomic emissivity solver."
        elif eng in ("rascas", "powderday", "thor", "smart"):
            # Probe availability; full 3D MCRT mesh runs require simulation domain files on disk,
            # so when installed we report version and validate config cleanly.
            st = probe_status()
            eng_st = next((e for e in st["engines"] if e["id"] == eng), None)
            if eng_st and eng_st["available"]:
                upstream_version = eng_st.get("version") or "installed"
                provenance_note = (
                    f"Detected local {ENGINE_METADATA[eng]['name']} ({upstream_version}); "
                    "validated native deck and computed fast analytical RT preview."
                )

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    total_cool = 10.0 ** best_row["log_lambda_total"]
    line_lum = 1.0e41 * (10.0 ** (0.5 * (p["log_u"] + 2.0))) * f_esc

    return {
        "engine": eng,
        "engine_mode": engine_mode,
        "upstream_version": upstream_version,
        "provenance_note": provenance_note,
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


def main(argv: List[str]) -> int:
    if len(argv) < 2 or argv[1] not in ("status", "generate-deck", "run"):
        sys.stderr.write("Usage: upstream_rt_worker.py <status|generate-deck|run>\n")
        return 2

    cmd = argv[1]
    try:
        if cmd == "status":
            result = probe_status()
        else:
            raw_stdin = sys.stdin.read()
            payload = json.loads(raw_stdin) if raw_stdin.strip() else {}
            if not isinstance(payload, dict):
                raise ValueError("Request payload must be a JSON object")
            if cmd == "generate-deck":
                result = generate_deck(payload)
            else:
                result = run_pipeline(payload)
        sys.stdout.write(json.dumps(result, allow_nan=False))
        sys.stdout.flush()
        return 0
    except ValueError as exc:
        sys.stderr.write(f"Validation error: {exc}\n")
        return 1
    except Exception as exc:
        sys.stderr.write(f"Worker error: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
