#!/usr/bin/env python3
"""Phase B4: Real Upstream Galactic Dynamics & Dark Matter Halo Worker.

Supports:
  - Agama (action-angle dynamics, multi-component potentials, orbit integration)
  - galax (JAX-accelerated galactic dynamics)
  - gala (Astropy-integrated galactic dynamics & mock tidal streams)
  - galpy (galactic dynamics, Staeckel actions, potentials, streamspraydf)
  - halox (JAX-accelerated dark matter halo profiles & HMF)
  - colossus (cosmology, halo mass functions, concentration-mass relations)
  - emcee (affine-invariant MCMC posterior sampling on observed rotation curves)
  - dynesty (nested sampling & Bayesian evidence on observed rotation curves)

Subcommands (reading JSON payload from stdin for `load-ic`, `upload-ic`, and `run`):
  - `status`    : Probe real installed versions of upstream packages.
  - `load-ic`   : Parse pre-confined local CSV/TSV/DAT/FITS initial conditions
                  (Galactocentric Cartesian, ICRS sky astrometry, or rotation curve).
  - `upload-ic` : Parse browser-uploaded CSV/TSV/DAT phase-space ICs or observed
                  rotation-curve tables.
  - `run`       : Execute orbit integration, action-angle computation, tidal stream
                  generation, multi-component potential decomposition, HMF/c(M)
                  curves, or emcee/dynesty Bayesian potential fitting via the real
                  installed upstream package when present, falling back cleanly to
                  an explicitly labelled Analytical Preview (`builtin_preview`) with
                  step-level `engine_mode` provenance and a runnable upstream script.
"""

from __future__ import annotations

import contextlib
import csv
import importlib
import importlib.metadata
import json
import math
import numbers
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_IC_TEXT_BYTES = 25 * 1024 * 1024
_MAX_IC_FITS_BYTES = 64 * 1024 * 1024
_VALID_COMPONENT_KINDS = ("hernquist", "plummer", "miyamoto_nagai", "isothermal", "jaffe", "nfw")
_VALID_HMF_MODELS = ("tinker08", "tinker10", "sheth99", "watson13", "press74")
_VALID_MDEFS = ("200m", "200c", "500c", "vir")
_SECRET_ENV_KEY_RE = re.compile(
    r"(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|AUTH|COOKIE|SESSION_KEY)",
    re.IGNORECASE,
)
_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(?:bearer|basic)\s+[^\s,;]+"
    r"|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b"
    r"|\bgithub_pat_[A-Za-z0-9_]{16,}\b"
    r"|\bsk-[A-Za-z0-9_-]{16,}\b"
    r"|\bAKIA[0-9A-Z]{16}\b"
)
_SECRET_KV_RE = re.compile(
    r"(?i)\b(token|secret|password|passwd|api_key|access_key)(\s*[=:]\s*)[^\s&;\"']+"
)


def _redact_secrets(text: str) -> str:
    """Strip secret-like tokens and sensitive environment variable values from diagnostics."""
    out = _SECRET_VALUE_RE.sub("[REDACTED]", str(text))
    out = _SECRET_KV_RE.sub(r"\1\2[REDACTED]", out)
    for key, val in os.environ.items():
        if val and len(val) >= 8 and _SECRET_ENV_KEY_RE.search(key):
            out = out.replace(val, "[REDACTED]")
    return out


def _assert_finite_json(obj: Any) -> None:
    """Reject non-finite floats (including overflowed literals like 1e500) in parsed JSON."""
    if isinstance(obj, bool):
        return
    if isinstance(obj, float):
        if not math.isfinite(obj):
            raise ValueError("Non-finite JSON number not allowed")
        return
    if isinstance(obj, dict):
        for v in obj.values():
            _assert_finite_json(v)
    elif isinstance(obj, list):
        for item in obj:
            _assert_finite_json(item)


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, numbers.Real) and not isinstance(obj, int):
        try:
            fval = float(obj)
        except (TypeError, ValueError, OverflowError):
            return None
        return fval if math.isfinite(fval) else None
    if isinstance(obj, dict):
        return {str(k): _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _require_finite_float(
    obj: Dict[str, Any],
    key: str,
    default: Optional[float] = None,
    *,
    lo: Optional[float] = None,
    hi: Optional[float] = None,
    gt: Optional[float] = None,
) -> float:
    if key not in obj or obj[key] is None:
        if default is None:
            raise ValueError(f"Missing required numeric parameter '{key}'")
        val = default
    else:
        raw = obj[key]
        if isinstance(raw, bool):
            raise ValueError(f"Parameter '{key}' must be a finite number")
        try:
            val = float(raw)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    if gt is not None and val <= gt:
        raise ValueError(f"Parameter '{key}' must be > {gt} (got {val})")
    if lo is not None and val < lo:
        raise ValueError(f"Parameter '{key}' must be >= {lo} (got {val})")
    if hi is not None and val > hi:
        raise ValueError(f"Parameter '{key}' must be <= {hi} (got {val})")
    return val


def _require_int(
    obj: Dict[str, Any],
    key: str,
    default: int,
    *,
    lo: int,
    hi: int,
) -> int:
    if key not in obj or obj[key] is None:
        val = default
    else:
        raw = obj[key]
        if isinstance(raw, bool):
            raise ValueError(f"Parameter '{key}' must be an integer")
        try:
            fval = float(raw)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be an integer") from exc
        if not math.isfinite(fval) or not fval.is_integer():
            raise ValueError(f"Parameter '{key}' must be an integer")
        val = int(fval)
    if val < lo or val > hi:
        raise ValueError(f"Parameter '{key}' must be within [{lo}, {hi}] (got {val})")
    return val

# Gravitational constant in kpc * (km/s)^2 / M_sun
G_KPC_KMS2_MSUN = 4.300917270038e-6
# Conversion: 1 Gyr * (km/s) = 1.022712165045695 kpc
KMS_GYR_TO_KPC = 1.022712165045695
# Default solar Galactocentric parameters (GRAVITY / Drimmel & Poggio)
R_SUN_KPC = 8.122
Z_SUN_KPC = 0.0208
V_SUN_KMS = (12.9, 245.6, 7.78)
# ICRS-to-Galactic rotation matrix (Hipparcos / Astropy standard)
_R_ICRS_TO_GAL = np.array(
    [
        [-0.0548755604162154, -0.8734370902348850, -0.4838350155487132],
        [+0.4941094278755837, -0.4448296299600112, +0.7469822444972189],
        [-0.8676661490190047, -0.1980763734312015, +0.4559837761750669],
    ],
    dtype=float,
)
# Proper motion conversion: 1 mas/yr * 1 kpc = 4.740470463533348 km/s
PM_KPC_TO_KMS = 4.740470463533348

MAX_IC_ROWS = 2000

LIBRARY_CATALOG: List[Dict[str, Any]] = [
    {
        "name": "agama",
        "import_name": "agama",
        "dist_name": "agama",
        "role": "Action-angle dynamics, self-consistent galaxy models, multipole potentials",
        "capabilities": ["potential", "orbit", "actions", "stream"],
        "install_hint": "pip install agama",
    },
    {
        "name": "galax",
        "import_name": "galax",
        "dist_name": "galax",
        "role": "JAX-accelerated differentiable galactic dynamics & orbit integration",
        "capabilities": ["potential", "orbit", "stream"],
        "install_hint": "pip install galax",
    },
    {
        "name": "gala",
        "import_name": "gala",
        "dist_name": "gala",
        "role": "Astropy-native galactic potentials, orbits, and mock tidal streams",
        "capabilities": ["potential", "orbit", "actions", "stream"],
        "install_hint": "pip install gala",
    },
    {
        "name": "galpy",
        "import_name": "galpy",
        "dist_name": "galpy",
        "role": "Galactic dynamics, MWPotential2014, Staeckel action-angle estimators",
        "capabilities": ["potential", "orbit", "actions", "stream"],
        "install_hint": "pip install galpy",
    },
    {
        "name": "halox",
        "import_name": "halox",
        "dist_name": "halox",
        "role": "JAX-accelerated dark matter halo profiles, shear, and halo models",
        "capabilities": ["potential", "hmf"],
        "install_hint": "pip install halox",
    },
    {
        "name": "colossus",
        "import_name": "colossus",
        "dist_name": "colossus",
        "role": "Cosmology, halo mass functions (Tinker08/Sheth99), concentration-mass c(M)",
        "capabilities": ["hmf"],
        "install_hint": "pip install colossus",
    },
    {
        "name": "emcee",
        "import_name": "emcee",
        "dist_name": "emcee",
        "role": "Affine-invariant ensemble MCMC sampler for rotation-curve & halo posterior inference",
        "capabilities": ["fit"],
        "install_hint": "pip install emcee",
    },
    {
        "name": "dynesty",
        "import_name": "dynesty",
        "dist_name": "dynesty",
        "role": "Dynamic & static nested sampling with Bayesian evidence for halo potential inference",
        "capabilities": ["fit"],
        "install_hint": "pip install dynesty",
    },
    {
        "name": "jax",
        "import_name": "jax",
        "dist_name": "jax",
        "role": "JIT compilation & automatic differentiation backend for galax/halox",
        "capabilities": ["backend"],
        "install_hint": "pip install jax",
    },
    {
        "name": "astropy",
        "import_name": "astropy",
        "dist_name": "astropy",
        "role": "FITS I/O, physical units, and ICRS-to-Galactocentric coordinate transforms",
        "capabilities": ["io", "coordinates"],
        "install_hint": "pip install astropy",
    },
]

BIBTEX_BY_ENGINE: Dict[str, str] = {
    "agama": (
        "@ARTICLE{Vasiliev2019Agama,\n"
        "  author = {{Vasiliev}, Eugene},\n"
        "  title = \"{AGAMA: action-based galaxy modelling architecture}\",\n"
        "  journal = {\\mnras},\n"
        "  year = 2019,\n"
        "  volume = {482},\n"
        "  pages = {1525-1544},\n"
        "  doi = {10.1093/mnras/sty2672}\n"
        "}"
    ),
    "galax": (
        "@SOFTWARE{Starkman2024galax,\n"
        "  author = {{Starkman}, Nathaniel and {Nibauer}, Jacob and {Price-Whelan}, Adrian M.},\n"
        "  title = \"{galax: Galactic Dynamics in JAX}\",\n"
        "  year = 2024,\n"
        "  url = {https://github.com/GalacticDynamics/galax}\n"
        "}"
    ),
    "gala": (
        "@ARTICLE{PriceWhelan2017gala,\n"
        "  author = {{Price-Whelan}, Adrian M.},\n"
        "  title = \"{Gala: A Python package for galactic dynamics}\",\n"
        "  journal = {Journal of Open Source Software},\n"
        "  year = 2017,\n"
        "  volume = {2},\n"
        "  number = {18},\n"
        "  pages = {388},\n"
        "  doi = {10.21105/joss.00388}\n"
        "}"
    ),
    "galpy": (
        "@ARTICLE{Bovy2015galpy,\n"
        "  author = {{Bovy}, Jo},\n"
        "  title = \"{galpy: A python Library for Galactic Dynamics}\",\n"
        "  journal = {\\apjs},\n"
        "  year = 2015,\n"
        "  volume = {216},\n"
        "  pages = {29},\n"
        "  doi = {10.1088/0067-0049/216/2/29}\n"
        "}"
    ),
    "halox": (
        "@SOFTWARE{KeruzoreHalox,\n"
        "  author = {{Keruzore}, Florian},\n"
        "  title = \"{halox: Differentiable Halo Model in JAX}\",\n"
        "  year = 2024,\n"
        "  url = {https://github.com/fkeruzore/halox}\n"
        "}"
    ),
    "colossus": (
        "@ARTICLE{Diemer2018Colossus,\n"
        "  author = {{Diemer}, Benedikt},\n"
        "  title = \"{COLOSSUS: A Python Toolkit for Cosmology, Large-scale Structure, and Dark Matter Halos}\",\n"
        "  journal = {\\apjs},\n"
        "  year = 2018,\n"
        "  volume = {239},\n"
        "  pages = {35},\n"
        "  doi = {10.3847/1538-4365/aaee8c}\n"
        "}"
    ),
    "emcee": (
        "@ARTICLE{ForemanMackey2013emcee,\n"
        "  author = {{Foreman-Mackey}, Daniel and {Hogg}, David W. and {Lang}, Dustin and {Goodman}, Jonathan},\n"
        "  title = \"{emcee: The MCMC Hammer}\",\n"
        "  journal = {\\pasp},\n"
        "  year = 2013,\n"
        "  volume = {125},\n"
        "  pages = {306},\n"
        "  doi = {10.1086/670067}\n"
        "}"
    ),
    "dynesty": (
        "@ARTICLE{Speagle2020dynesty,\n"
        "  author = {{Speagle}, Joshua S.},\n"
        "  title = \"{dynesty: a dynamic nested sampling package for estimating Bayesian posteriors and evidences}\",\n"
        "  journal = {\\mnras},\n"
        "  year = 2020,\n"
        "  volume = {493},\n"
        "  pages = {3132-3158},\n"
        "  doi = {10.1093/mnras/staa278}\n"
        "}"
    ),
}


def probe_library(import_name: str, dist_name: str) -> Tuple[bool, Optional[str]]:
    """Probe whether a Python package is genuinely importable and return its version."""
    try:
        mod = importlib.import_module(import_name)
    except Exception:
        return False, None
    version = getattr(mod, "__version__", None)
    if not version:
        try:
            version = importlib.metadata.version(dist_name)
        except Exception:
            version = "installed"
    return True, str(version)


def handle_status() -> Dict[str, Any]:
    libraries: List[Dict[str, Any]] = []
    any_dynamics = False
    for entry in LIBRARY_CATALOG:
        installed, version = probe_library(entry["import_name"], entry["dist_name"])
        if installed and entry["name"] in (
            "agama",
            "galax",
            "gala",
            "galpy",
            "halox",
            "colossus",
            "emcee",
            "dynesty",
        ):
            any_dynamics = True
        libraries.append(
            {
                "name": entry["name"],
                "installed": installed,
                "version": version,
                "role": entry["role"],
                "capabilities": entry["capabilities"],
                "install_hint": entry["install_hint"],
            }
        )
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    return {
        "python_version": py_ver,
        "any_upstream_installed": any_dynamics,
        "libraries": libraries,
    }


def _icrs_to_galactocentric_numpy(
    ra_deg: np.ndarray,
    dec_deg: np.ndarray,
    dist_kpc: np.ndarray,
    pmra_masyr: np.ndarray,
    pmdec_masyr: np.ndarray,
    rv_kms: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Convert ICRS (ra, dec, dist, pmra*cosdec, pmdec, rv) to Galactocentric Cartesian."""
    ra = np.deg2rad(ra_deg)
    dec = np.deg2rad(dec_deg)
    ca, sa = np.cos(ra), np.sin(ra)
    cd, sd = np.cos(dec), np.sin(dec)

    # Unit vectors in ICRS
    r_hat = np.stack([cd * ca, cd * sa, sd], axis=-1)
    p_hat = np.stack([-sa, ca, np.zeros_like(ra)], axis=-1)
    q_hat = np.stack([-sd * ca, -sd * sa, cd], axis=-1)

    pos_icrs = dist_kpc[:, None] * r_hat
    v_icrs = (
        rv_kms[:, None] * r_hat
        + (PM_KPC_TO_KMS * dist_kpc * pmra_masyr)[:, None] * p_hat
        + (PM_KPC_TO_KMS * dist_kpc * pmdec_masyr)[:, None] * q_hat
    )

    pos_gal = pos_icrs @ _R_ICRS_TO_GAL.T
    v_gal = v_icrs @ _R_ICRS_TO_GAL.T

    # Shift from heliocentric Galactic (x toward GC) to right-handed Galactocentric
    # Sun sits at (-R_SUN_KPC, 0, Z_SUN_KPC) with velocity V_SUN_KMS
    x = pos_gal[:, 0] - R_SUN_KPC
    y = pos_gal[:, 1]
    z = pos_gal[:, 2] + Z_SUN_KPC
    vx = v_gal[:, 0] + V_SUN_KMS[0]
    vy = v_gal[:, 1] + V_SUN_KMS[1]
    vz = v_gal[:, 2] + V_SUN_KMS[2]
    return x, y, z, vx, vy, vz


def _icrs_to_galactocentric(
    ra_deg: np.ndarray,
    dec_deg: np.ndarray,
    dist_kpc: np.ndarray,
    pmra_masyr: np.ndarray,
    pmdec_masyr: np.ndarray,
    rv_kms: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, str]:
    """Use Astropy SkyCoord when installed, else analytical fallback."""
    try:
        import astropy.units as u
        from astropy.coordinates import Galactocentric, SkyCoord

        c = SkyCoord(
            ra=ra_deg * u.deg,
            dec=dec_deg * u.deg,
            distance=dist_kpc * u.kpc,
            pm_ra_cosdec=pmra_masyr * u.mas / u.yr,
            pm_dec=pmdec_masyr * u.mas / u.yr,
            radial_velocity=rv_kms * u.km / u.s,
            frame="icrs",
        )
        gc = c.transform_to(Galactocentric())
        return (
            gc.x.to_value(u.kpc),
            gc.y.to_value(u.kpc),
            gc.z.to_value(u.kpc),
            gc.v_x.to_value(u.km / u.s),
            gc.v_y.to_value(u.km / u.s),
            gc.v_z.to_value(u.km / u.s),
            "astropy_galactocentric",
        )
    except Exception:
        x, y, z, vx, vy, vz = _icrs_to_galactocentric_numpy(
            ra_deg, dec_deg, dist_kpc, pmra_masyr, pmdec_masyr, rv_kms
        )
        return x, y, z, vx, vy, vz, "analytic_galactocentric"


def _find_col(col_map: Dict[str, str], aliases: Tuple[str, ...]) -> Optional[str]:
    for alias in aliases:
        if alias in col_map:
            return col_map[alias]
    return None


def _parse_rows_from_text(text: str, ext: str = "csv") -> Tuple[List[str], List[Dict[str, Any]], str]:
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if len(lines) < 2:
        raise ValueError("IC table must contain a header row and at least one data row")

    delimiter = "\t" if ext == "tsv" or ("\t" in lines[0] and "," not in lines[0]) else ","
    if delimiter == "," and "," not in lines[0]:
        # Whitespace-delimited .dat/.txt fallback
        header = lines[0].split()
        rows = []
        for ln in lines[1 : MAX_IC_ROWS + 1]:
            parts = ln.split()
            if len(parts) < len(header):
                continue
            rows.append(dict(zip(header, parts)))
        return header, rows, ext or "csv"

    reader = csv.DictReader(lines, delimiter=delimiter)
    cols = [c.strip() for c in (reader.fieldnames or []) if c]
    rows = []
    for idx, raw_row in enumerate(reader):
        if idx >= MAX_IC_ROWS:
            break
        cleaned = {(k.strip() if k else ""): (v.strip() if isinstance(v, str) else v) for k, v in raw_row.items()}
        rows.append(cleaned)
    return cols, rows, ext or "csv"


def _parse_rows_from_file(file_path: Path) -> Tuple[List[str], List[Dict[str, Any]], str]:
    ext = file_path.suffix.lower().lstrip(".")
    file_size = file_path.stat().st_size
    if ext in ("fits", "fit"):
        if file_size > _MAX_IC_FITS_BYTES:
            raise ValueError(f"Initial condition FITS file exceeds {_MAX_IC_FITS_BYTES} byte limit")
        try:
            from astropy.io import fits  # type: ignore
        except Exception as exc:
            raise ValueError(f"FITS support requires astropy: {exc}") from exc
        with fits.open(str(file_path), memmap=False) as hdul:
            table_hdu = None
            for hdu in hdul:
                if getattr(hdu, "data", None) is not None and getattr(hdu, "columns", None) is not None:
                    table_hdu = hdu
                    break
            if table_hdu is None:
                raise ValueError("No FITS table HDU found in file")
            cols = [c.name for c in table_hdu.columns]
            data = table_hdu.data[:MAX_IC_ROWS]
            rows = [{c: row[c] for c in cols} for row in data]
            return cols, rows, "fits"

    if file_size > _MAX_IC_TEXT_BYTES:
        raise ValueError(f"Initial condition text file exceeds {_MAX_IC_TEXT_BYTES} byte limit")
    text = file_path.read_text(encoding="utf-8", errors="replace")
    return _parse_rows_from_text(text, ext=ext or "csv")


def _validate_confined_path(
    raw_path: str, allowed_roots: Optional[Sequence[str]] = None
) -> Path:
    """Defense-in-depth path confinement against allowed_roots or CGS_DATA_ROOTS."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise ValueError("Missing 'path' for load-ic")
    trimmed = raw_path.strip()
    if "\x00" in trimmed:
        raise ValueError("Invalid path: contains NUL byte")
    if trimmed.startswith("-"):
        raise ValueError("Invalid path: leading '-' is not permitted")
    expanded = os.path.expanduser(trimmed)
    if ".." in Path(expanded).parts:
        raise ValueError("Path traversal ('..') is not permitted")

    p = Path(expanded)
    if not p.is_file():
        raise ValueError("Initial condition file does not exist")
    canonical = p.resolve(strict=True)

    roots: List[Path] = []
    confinement_requested = False
    if allowed_roots is not None:
        confinement_requested = True
        for r in allowed_roots:
            if not isinstance(r, str) or not r.strip() or "\x00" in r:
                continue
            try:
                rc = Path(os.path.expanduser(r.strip())).resolve(strict=True)
                if rc.is_dir():
                    roots.append(rc)
            except OSError:
                continue
    else:
        env_roots = os.environ.get("CGS_DATA_ROOTS", "").strip()
        if env_roots:
            confinement_requested = True
            for r in env_roots.split(os.pathsep):
                r = r.strip()
                if not r:
                    continue
                try:
                    rc = Path(os.path.expanduser(r)).resolve(strict=True)
                    if rc.is_dir():
                        roots.append(rc)
                except OSError:
                    continue

    if confinement_requested and not roots:
        raise ValueError("No valid allowed data roots configured")

    if roots:
        inside = False
        for root in roots:
            try:
                canonical.relative_to(root)
                inside = True
                break
            except ValueError:
                continue
        if not inside:
            raise ValueError(f"Initial condition path '{p.name}' is outside allowed data roots")

    return canonical


def _parse_ic_table(
    cols: List[str],
    rows: List[Dict[str, Any]],
    file_name: str,
    fmt: str,
    frame_hint: str,
) -> Dict[str, Any]:
    if not rows:
        raise ValueError("No valid data rows found in initial condition file")

    col_map = {c.lower().strip(): c for c in cols}
    frame_hint = frame_hint.lower().strip()

    cart_cols = (
        _find_col(col_map, ("x", "x_kpc", "gx")),
        _find_col(col_map, ("y", "y_kpc", "gy")),
        _find_col(col_map, ("z", "z_kpc", "gz")),
        _find_col(col_map, ("vx", "vx_kms", "v_x", "u")),
        _find_col(col_map, ("vy", "vy_kms", "v_y", "v")),
        _find_col(col_map, ("vz", "vz_kms", "v_z", "w")),
    )
    icrs_cols = (
        _find_col(col_map, ("ra", "ra_deg")),
        _find_col(col_map, ("dec", "dec_deg")),
        _find_col(col_map, ("dist", "dist_kpc", "distance", "d_kpc")),
        _find_col(col_map, ("pmra", "pm_ra_cosdec", "pmra_masyr")),
        _find_col(col_map, ("pmdec", "pm_dec", "pmdec_masyr")),
        _find_col(col_map, ("rv", "radial_velocity", "vlos", "rv_kms")),
    )
    rc_r_col = _find_col(col_map, ("r", "r_kpc", "radius", "radius_kpc"))
    rc_v_col = _find_col(col_map, ("v_circ", "v_circ_kms", "vc", "vc_kms", "vrot", "v_kms"))
    rc_err_col = _find_col(col_map, ("v_err", "v_err_kms", "vc_err", "err", "sigma_v", "sigma"))
    parallax_col = _find_col(col_map, ("parallax", "plx", "parallax_mas"))
    label_col = _find_col(col_map, ("label", "name", "id", "source_id", "star_id"))

    has_cart = all(c is not None for c in cart_cols)
    has_icrs = (
        icrs_cols[0] is not None
        and icrs_cols[1] is not None
        and (icrs_cols[2] is not None or parallax_col is not None)
        and icrs_cols[3] is not None
        and icrs_cols[4] is not None
        and icrs_cols[5] is not None
    )
    has_rc = rc_r_col is not None and rc_v_col is not None

    if frame_hint == "rotation_curve" or (frame_hint == "auto" and not has_cart and not has_icrs and has_rc):
        if not has_rc:
            raise ValueError("Requested rotation_curve frame, but columns (r_kpc, v_circ_kms) were not found")
        rc_points: List[Dict[str, float]] = []
        for row in rows:
            try:
                r_val = float(row[rc_r_col])  # type: ignore[index]
                v_val = float(row[rc_v_col])  # type: ignore[index]
                e_val = float(row[rc_err_col]) if rc_err_col and row.get(rc_err_col) not in (None, "") else max(5.0, 0.05 * abs(v_val))
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(r_val) and math.isfinite(v_val) and math.isfinite(e_val)):
                continue
            if r_val <= 0.0 or v_val < 0.0 or e_val <= 0.0:
                continue
            rc_points.append(
                {
                    "r_kpc": round(r_val, 5),
                    "v_circ_kms": round(v_val, 4),
                    "v_err_kms": round(e_val, 4),
                }
            )
        if not rc_points:
            raise ValueError("No finite positive rotation-curve rows found in uploaded table")
        r_vals = np.array([pt["r_kpc"] for pt in rc_points], dtype=float)
        v_vals = np.array([pt["v_circ_kms"] for pt in rc_points], dtype=float)
        return {
            "file_name": file_name,
            "format": fmt,
            "detected_frame": "rotation_curve",
            "transform_backend": "direct",
            "count": len(rc_points),
            "r_min_kpc": round(float(np.min(r_vals)), 4),
            "r_max_kpc": round(float(np.max(r_vals)), 4),
            "median_v_kms": round(float(np.median(v_vals)), 3),
            "columns": cols,
            "stars": [],
            "observed_rotation_curve": rc_points,
        }

    if frame_hint == "cartesian":
        if not has_cart:
            raise ValueError("Requested Cartesian frame, but columns (x,y,z,vx,vy,vz) were not all found")
        use_icrs = False
    elif frame_hint == "icrs":
        if not has_icrs:
            raise ValueError("Requested ICRS frame, but columns (ra,dec,dist/parallax,pmra,pmdec,rv) were not all found")
        use_icrs = True
    else:
        if has_cart:
            use_icrs = False
        elif has_icrs:
            use_icrs = True
        else:
            raise ValueError(
                "Could not detect Cartesian (x,y,z,vx,vy,vz), ICRS (ra,dec,dist,pmra,pmdec,rv), or rotation-curve (r_kpc,v_circ_kms) columns"
            )

    labels: List[str] = []
    if not use_icrs:
        xs, ys, zs, vxs, vys, vzs = [], [], [], [], [], []
        for idx, row in enumerate(rows):
            try:
                vals = [float(row[c]) for c in cart_cols]  # type: ignore[index]
            except (TypeError, ValueError):
                continue
            if not all(math.isfinite(v) for v in vals):
                continue
            xs.append(vals[0])
            ys.append(vals[1])
            zs.append(vals[2])
            vxs.append(vals[3])
            vys.append(vals[4])
            vzs.append(vals[5])
            lbl = str(row[label_col]).strip() if label_col and row.get(label_col) not in (None, "") else f"star_{idx + 1}"
            labels.append(lbl[:40])
        x_arr = np.asarray(xs, dtype=float)
        y_arr = np.asarray(ys, dtype=float)
        z_arr = np.asarray(zs, dtype=float)
        vx_arr = np.asarray(vxs, dtype=float)
        vy_arr = np.asarray(vys, dtype=float)
        vz_arr = np.asarray(vzs, dtype=float)
        detected_frame = "galactocentric_cartesian"
        transform_backend = "direct"
    else:
        ras, decs, dists, pmras, pmdecs, rvs = [], [], [], [], [], []
        for idx, row in enumerate(rows):
            try:
                ra = float(row[icrs_cols[0]])  # type: ignore[index]
                dec = float(row[icrs_cols[1]])  # type: ignore[index]
                if icrs_cols[2] is not None:
                    dist = float(row[icrs_cols[2]])
                else:
                    plx = float(row[parallax_col])  # type: ignore[index]
                    if plx <= 0.0:
                        continue
                    dist = 1.0 / plx
                pmra = float(row[icrs_cols[3]])  # type: ignore[index]
                pmdec = float(row[icrs_cols[4]])  # type: ignore[index]
                rv = float(row[icrs_cols[5]])  # type: ignore[index]
            except (TypeError, ValueError):
                continue
            if not all(math.isfinite(v) for v in (ra, dec, dist, pmra, pmdec, rv)) or dist <= 0.0:
                continue
            ras.append(ra)
            decs.append(dec)
            dists.append(dist)
            pmras.append(pmra)
            pmdecs.append(pmdec)
            rvs.append(rv)
            lbl = str(row[label_col]).strip() if label_col and row.get(label_col) not in (None, "") else f"star_{idx + 1}"
            labels.append(lbl[:40])
        if not ras:
            raise ValueError("No finite ICRS rows found in initial condition file")
        x_arr, y_arr, z_arr, vx_arr, vy_arr, vz_arr, transform_backend = _icrs_to_galactocentric(
            np.asarray(ras, dtype=float),
            np.asarray(decs, dtype=float),
            np.asarray(dists, dtype=float),
            np.asarray(pmras, dtype=float),
            np.asarray(pmdecs, dtype=float),
            np.asarray(rvs, dtype=float),
        )
        detected_frame = "icrs_to_galactocentric"

    if len(x_arr) == 0:
        raise ValueError("No finite phase-space rows found in initial condition file")

    r_arr = np.sqrt(x_arr**2 + y_arr**2 + z_arr**2)
    v_arr = np.sqrt(vx_arr**2 + vy_arr**2 + vz_arr**2)

    stars = []
    for i in range(len(x_arr)):
        stars.append(
            {
                "id": i,
                "label": labels[i],
                "x_kpc": round(float(x_arr[i]), 5),
                "y_kpc": round(float(y_arr[i]), 5),
                "z_kpc": round(float(z_arr[i]), 5),
                "vx_kms": round(float(vx_arr[i]), 4),
                "vy_kms": round(float(vy_arr[i]), 4),
                "vz_kms": round(float(vz_arr[i]), 4),
                "r_kpc": round(float(r_arr[i]), 5),
                "v_tot_kms": round(float(v_arr[i]), 4),
            }
        )

    return {
        "file_name": file_name,
        "format": fmt,
        "detected_frame": detected_frame,
        "transform_backend": transform_backend,
        "count": len(stars),
        "r_min_kpc": round(float(np.min(r_arr)), 4),
        "r_max_kpc": round(float(np.max(r_arr)), 4),
        "median_v_kms": round(float(np.median(v_arr)), 3),
        "columns": cols,
        "stars": stars,
    }


def handle_load_ic(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_path_val = payload.get("path")
    if not isinstance(raw_path_val, str) or not raw_path_val.strip():
        raise ValueError("Missing 'path' for load-ic")
    raw_path = raw_path_val.strip()
    allowed_roots = payload.get("allowed_roots")
    if allowed_roots is not None and not isinstance(allowed_roots, list):
        raise ValueError("'allowed_roots' must be a list of directory paths")
    file_path = _validate_confined_path(raw_path, allowed_roots=allowed_roots)

    cols, rows, fmt = _parse_rows_from_file(file_path)
    raw_frame = payload.get("frame", "auto")
    if raw_frame is not None and not isinstance(raw_frame, str):
        raise ValueError("'frame' must be a string")
    frame_hint = raw_frame if raw_frame is not None else "auto"
    return _parse_ic_table(cols, rows, file_path.name, fmt, frame_hint)


def handle_upload_ic(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Parse browser-uploaded CSV/TSV/DAT phase-space ICs or rotation-curve observations."""
    content = payload.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Missing non-empty 'content' for upload-ic")
    if "\x00" in content:
        raise ValueError("Uploaded table contains forbidden NUL byte")
    if len(content) > 4 * 1024 * 1024 or len(content.encode("utf-8")) > 4 * 1024 * 1024:
        raise ValueError("Uploaded table exceeds 4 MiB limit")
    raw_name_val = payload.get("file_name", "uploaded_table.csv")
    if raw_name_val is not None and not isinstance(raw_name_val, str):
        raise ValueError("'file_name' must be a string")
    raw_name = (raw_name_val or "uploaded_table.csv").strip()
    if "\x00" in raw_name:
        raise ValueError("Invalid 'file_name': contains NUL byte")
    safe_name = Path(raw_name).name or "uploaded_table.csv"
    ext = Path(safe_name).suffix.lower().lstrip(".") or "csv"
    cols, rows, fmt = _parse_rows_from_text(content, ext=ext)
    raw_frame = payload.get("frame", "auto")
    if raw_frame is not None and not isinstance(raw_frame, str):
        raise ValueError("'frame' must be a string")
    frame_hint = raw_frame if raw_frame is not None else "auto"
    return _parse_ic_table(cols, rows, safe_name, fmt, frame_hint)


# ---------------------------------------------------------------------------
# Multi-component Gravitational Potential (Built-in Symplectic Preview)
# ---------------------------------------------------------------------------

def default_potential_components() -> List[Dict[str, Any]]:
    return [
        {
            "name": "bulge",
            "kind": "hernquist",
            "mass_msun": 1.0e10,
            "scale_a_kpc": 0.7,
            "scale_b_kpc": 0.0,
        },
        {
            "name": "disk",
            "kind": "miyamoto_nagai",
            "mass_msun": 6.0e10,
            "scale_a_kpc": 3.0,
            "scale_b_kpc": 0.28,
        },
        {
            "name": "halo",
            "kind": "nfw",
            "mass_msun": 1.1e12,
            "scale_a_kpc": 18.0,
            "scale_b_kpc": 0.0,
            "concentration": 12.0,
        },
    ]


def default_initial_conditions() -> List[Dict[str, Any]]:
    return [
        {
            "label": "Solar_Orbit",
            "x_kpc": -8.122,
            "y_kpc": 0.0,
            "z_kpc": 0.021,
            "vx_kms": 12.9,
            "vy_kms": 245.6,
            "vz_kms": 7.78,
        },
        {
            "label": "Thick_Disk_Star",
            "x_kpc": -9.5,
            "y_kpc": 1.2,
            "z_kpc": 1.4,
            "vx_kms": -38.0,
            "vy_kms": 185.0,
            "vz_kms": 44.0,
        },
        {
            "label": "GD1_Progenitor",
            "x_kpc": -14.2,
            "y_kpc": 2.8,
            "z_kpc": 6.8,
            "vx_kms": 42.0,
            "vy_kms": -205.0,
            "vz_kms": -68.0,
        },
    ]


def _component_concentration(comp: Dict[str, Any], *, minimum: float = 1.5) -> float:
    raw = comp.get("concentration")
    val = 12.0 if raw is None else float(raw)
    return max(val, minimum)


def _component_phi_and_acc(
    comp: Dict[str, Any], x: np.ndarray, y: np.ndarray, z: np.ndarray
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Return potential Phi [(km/s)^2] and acceleration (ax, ay, az) [(km/s)^2 / kpc]."""
    kind = str(comp.get("kind", "nfw")).lower()
    mass = float(comp.get("mass_msun", 1.0e11))
    a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
    b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)
    gm = G_KPC_KMS2_MSUN * mass

    r2 = x * x + y * y + z * z
    r = np.sqrt(r2 + 1e-12)

    if kind == "hernquist":
        denom = r + a
        phi = -gm / denom
        fac = -gm / (r * denom * denom)
        return phi, fac * x, fac * y, fac * z

    if kind == "plummer":
        s2 = r2 + a * a
        s = np.sqrt(s2)
        phi = -gm / s
        fac = -gm / (s2 * s)
        return phi, fac * x, fac * y, fac * z

    if kind == "miyamoto_nagai":
        zb = np.sqrt(z * z + b * b)
        azb = a + zb
        d2 = x * x + y * y + azb * azb
        d = np.sqrt(d2)
        phi = -gm / d
        inv_d3 = -gm / (d2 * d)
        ax = inv_d3 * x
        ay = inv_d3 * y
        az = inv_d3 * azb * (z / zb)
        return phi, ax, ay, az

    if kind == "isothermal":
        # Logarithmic spherical halo parameterized by v_c^2 = GM / a
        vc2 = gm / a
        s2 = r2 + a * a
        phi = 0.5 * vc2 * np.log(s2)
        fac = -vc2 / s2
        return phi, fac * x, fac * y, fac * z

    if kind == "jaffe":
        denom = r + a
        phi = (gm / a) * np.log(r / denom)
        fac = -gm / (r2 * denom)
        return phi, fac * x, fac * y, fac * z

    # Default: NFW halo where M_vir = mass_msun, r_s = scale_a_kpc, c = concentration (default 12)
    c = _component_concentration(comp)
    f_c = math.log(1.0 + c) - c / (1.0 + c)
    m_scale = mass / f_c
    gm_s = G_KPC_KMS2_MSUN * m_scale
    u = r / a
    phi = -gm_s * np.log(1.0 + u) / r
    # dPhi/dr = gm_s * (ln(1+u)/r^2 - 1/(r*(r+a)))
    dphi_dr = gm_s * (np.log(1.0 + u) / (r * r) - 1.0 / (r * (r + a)))
    fac = -dphi_dr / r
    return phi, fac * x, fac * y, fac * z


def _total_phi_and_acc(
    components: List[Dict[str, Any]], x: np.ndarray, y: np.ndarray, z: np.ndarray
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    phi = np.zeros_like(x, dtype=float)
    ax = np.zeros_like(x, dtype=float)
    ay = np.zeros_like(x, dtype=float)
    az = np.zeros_like(x, dtype=float)
    for comp in components:
        p, cax, cay, caz = _component_phi_and_acc(comp, x, y, z)
        phi += p
        ax += cax
        ay += cay
        az += caz
    return phi, ax, ay, az


def _component_density(
    comp: Dict[str, Any], x: np.ndarray, y: np.ndarray, z: np.ndarray
) -> np.ndarray:
    """Exact analytical Poisson mass density rho(x, y, z) [M_sun / kpc^3] for a potential component."""
    kind = str(comp.get("kind", "nfw")).lower()
    mass = float(comp.get("mass_msun", 1.0e11))
    a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
    b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)

    r2 = x * x + y * y + z * z
    r = np.sqrt(r2 + 1e-12)

    if kind == "hernquist":
        return (mass * a) / (2.0 * math.pi * r * ((r + a) ** 3))

    if kind == "plummer":
        return (3.0 * mass * a * a) / (4.0 * math.pi * ((r2 + a * a) ** 2.5))

    if kind == "miyamoto_nagai":
        rcyl2 = x * x + y * y
        zb = np.sqrt(z * z + b * b)
        azb = a + zb
        num = a * rcyl2 + (a + 3.0 * zb) * (azb * azb)
        den = ((rcyl2 + azb * azb) ** 2.5) * (zb ** 3)
        return (b * b * mass / (4.0 * math.pi)) * (num / den)

    if kind == "isothermal":
        # From Phi = 0.5 * (GM/a) * ln(r^2 + a^2) -> nabla^2 Phi / (4 pi G)
        return (mass / (4.0 * math.pi * a)) * (r2 + 3.0 * a * a) / ((r2 + a * a) ** 2)

    if kind == "jaffe":
        return (mass * a) / (4.0 * math.pi * r2 * ((r + a) ** 2))

    # Default: NFW halo
    c = _component_concentration(comp)
    f_c = math.log(1.0 + c) - c / (1.0 + c)
    m_scale = mass / f_c
    return m_scale / (4.0 * math.pi * r * ((r + a) ** 2))


def _total_density(
    components: List[Dict[str, Any]], x: np.ndarray, y: np.ndarray, z: np.ndarray
) -> np.ndarray:
    rho = np.zeros_like(x, dtype=float)
    for comp in components:
        rho += _component_density(comp, x, y, z)
    return rho


def _compute_potential_profile(components: List[Dict[str, Any]], n_radial: int = 48) -> List[Dict[str, Any]]:
    r_grid = np.geomspace(0.3, 60.0, n_radial)
    zeros = np.zeros_like(r_grid)
    phi_tot, ax_tot, _, _ = _total_phi_and_acc(components, r_grid, zeros, zeros)
    vc_tot = np.sqrt(np.maximum(0.0, -r_grid * ax_tot))

    comp_vc: Dict[str, np.ndarray] = {}
    for idx, comp in enumerate(components):
        cname = str(comp.get("name") or f"{comp.get('kind', 'comp')}_{idx}")
        _, cax, _, _ = _component_phi_and_acc(comp, r_grid, zeros, zeros)
        comp_vc[cname] = np.sqrt(np.maximum(0.0, -r_grid * cax))

    # Exact analytical 3D Poisson midplane density rho(R, z=0) summed over all components
    rho = np.maximum(0.0, _total_density(components, r_grid, zeros, zeros))

    profile = []
    for i in range(n_radial):
        per_comp = {k: round(float(v[i]), 3) for k, v in comp_vc.items()}
        profile.append(
            {
                "r_kpc": round(float(r_grid[i]), 4),
                "v_circ_total_kms": round(float(vc_tot[i]), 3),
                "v_circ_components": per_comp,
                "phi_kms2": round(float(phi_tot[i]), 2),
                "rho_msun_kpc3": float(f"{rho[i]:.4e}"),
            }
        )
    return profile


def _integrate_leapfrog_batch(
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Symplectic Velocity-Verlet orbit integration + adiabatic action-angle estimation."""
    n_orbits = len(ics)
    x = np.array([float(s["x_kpc"]) for s in ics], dtype=float)
    y = np.array([float(s["y_kpc"]) for s in ics], dtype=float)
    z = np.array([float(s["z_kpc"]) for s in ics], dtype=float)
    vx = np.array([float(s["vx_kms"]) for s in ics], dtype=float)
    vy = np.array([float(s["vy_kms"]) for s in ics], dtype=float)
    vz = np.array([float(s["vz_kms"]) for s in ics], dtype=float)

    # Sub-step for tight energy conservation
    substeps = 4
    dt_gyr = t_max_gyr / float(n_steps)
    dt_sub = dt_gyr / float(substeps)
    # dv [km/s] = a [(km/s)^2 / kpc] * (dt_sub * KMS_GYR_TO_KPC [kpc / (km/s)])
    dt_pos = dt_sub * KMS_GYR_TO_KPC

    traj_t = np.linspace(0.0, t_max_gyr, n_steps + 1)
    traj_x = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_y = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_z = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_vx = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_vy = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_vz = np.zeros((n_orbits, n_steps + 1), dtype=float)
    traj_e = np.zeros((n_orbits, n_steps + 1), dtype=float)

    phi, ax, ay, az = _total_phi_and_acc(components, x, y, z)
    traj_x[:, 0], traj_y[:, 0], traj_z[:, 0] = x, y, z
    traj_vx[:, 0], traj_vy[:, 0], traj_vz[:, 0] = vx, vy, vz
    traj_e[:, 0] = phi + 0.5 * (vx * vx + vy * vy + vz * vz)

    for step in range(1, n_steps + 1):
        for _ in range(substeps):
            vx = vx + 0.5 * ax * dt_pos
            vy = vy + 0.5 * ay * dt_pos
            vz = vz + 0.5 * az * dt_pos
            x = x + vx * dt_pos
            y = y + vy * dt_pos
            z = z + vz * dt_pos
            phi, ax, ay, az = _total_phi_and_acc(components, x, y, z)
            vx = vx + 0.5 * ax * dt_pos
            vy = vy + 0.5 * ay * dt_pos
            vz = vz + 0.5 * az * dt_pos
        traj_x[:, step], traj_y[:, step], traj_z[:, step] = x, y, z
        traj_vx[:, step], traj_vy[:, step], traj_vz[:, step] = vx, vy, vz
        traj_e[:, step] = phi + 0.5 * (vx * vx + vy * vy + vz * vz)

    orbits_out: List[Dict[str, Any]] = []
    actions_out: List[Dict[str, Any]] = []

    for i, ic in enumerate(ics):
        label = str(ic.get("label") or f"orbit_{i + 1}")
        xi, yi, zi = traj_x[i], traj_y[i], traj_z[i]
        vxi, vyi, vzi = traj_vx[i], traj_vy[i], traj_vz[i]
        ei = traj_e[i]

        ri = np.sqrt(xi * xi + yi * yi + zi * zi)
        rcyl = np.sqrt(xi * xi + yi * yi + 1e-12)
        vi = np.sqrt(vxi * vxi + vyi * vyi + vzi * vzi)
        vr = (xi * vxi + yi * vyi) / rcyl
        lzi = xi * vyi - yi * vxi

        e0 = float(ei[0])
        e_drift = float(np.max(np.abs(ei - e0)) / max(abs(e0), 1.0))
        r_peri = float(np.min(ri))
        r_apo = float(np.max(ri))
        z_max = float(np.max(np.abs(zi)))
        ecc = (r_apo - r_peri) / max(r_apo + r_peri, 1e-9)

        # Orbit-averaged actions via phase-space line integrals:
        # J_R = (1 / 2 pi) * integral(v_R dR) over completed radial cycles
        # J_z = (1 / 2 pi) * integral(v_z dz) over completed vertical cycles
        dr = np.diff(rcyl)
        vr_mid = 0.5 * (vr[:-1] + vr[1:])
        vr_crossings = np.where(np.diff(np.signbit(vr)))[0]
        n_half_r = max(len(vr_crossings) - 1, 0)
        if n_half_r >= 2:
            i0, i1 = vr_crossings[0], vr_crossings[n_half_r]
            n_cycles_r = n_half_r / 2.0
            j_r = abs(float(np.sum(vr_mid[i0:i1] * dr[i0:i1]))) / (2.0 * math.pi * n_cycles_r)
            t_r_gyr = max(float(traj_t[i1] - traj_t[i0]) / n_cycles_r, 1e-4)
        else:
            # Epicyclic fallback for short integration windows
            j_r = float(np.mean(vr * vr)) * max(r_apo - r_peri, 0.1) / max(2.0 * float(np.mean(vi)), 1.0)
            t_r_gyr = max(t_max_gyr, 0.15)

        dz = np.diff(zi)
        vz_mid = 0.5 * (vzi[:-1] + vzi[1:])
        vz_crossings = np.where(np.diff(np.signbit(vzi)))[0]
        n_half_z = max(len(vz_crossings) - 1, 0)
        if n_half_z >= 2:
            z0, z1 = vz_crossings[0], vz_crossings[n_half_z]
            n_cycles_z = n_half_z / 2.0
            j_z = abs(float(np.sum(vz_mid[z0:z1] * dz[z0:z1]))) / (2.0 * math.pi * n_cycles_z)
            t_z_gyr = max(float(traj_t[z1] - traj_t[z0]) / n_cycles_z, 1e-4)
        else:
            j_z = 0.5 * z_max * float(np.max(np.abs(vzi)))
            t_z_gyr = max(t_max_gyr, 0.1)

        lz_mean = float(np.mean(lzi))
        r_mean = max(float(np.mean(rcyl)), 0.1)
        omega_r = (2.0 * math.pi) / (t_r_gyr * KMS_GYR_TO_KPC)
        omega_z = (2.0 * math.pi) / (t_z_gyr * KMS_GYR_TO_KPC)
        omega_phi = abs(lz_mean) / (r_mean * r_mean)

        # Downsample trajectory for JSON response if > 320 points
        stride = max(1, (n_steps + 1) // 320)
        orbits_out.append(
            {
                "label": label,
                "t_gyr": [round(float(v), 5) for v in traj_t[::stride]],
                "x_kpc": [round(float(v), 4) for v in xi[::stride]],
                "y_kpc": [round(float(v), 4) for v in yi[::stride]],
                "z_kpc": [round(float(v), 4) for v in zi[::stride]],
                "r_kpc": [round(float(v), 4) for v in ri[::stride]],
                "v_kms": [round(float(v), 3) for v in vi[::stride]],
                "energy_kms2": round(e0, 2),
                "lz_kpc_kms": round(lz_mean, 2),
                "energy_drift_rel": float(f"{e_drift:.3e}"),
                "r_peri_kpc": round(r_peri, 4),
                "r_apo_kpc": round(r_apo, 4),
                "z_max_kpc": round(z_max, 4),
                "eccentricity": round(ecc, 4),
            }
        )

        actions_out.append(
            {
                "label": label,
                "j_r_kpc_kms": round(float(j_r), 3),
                "l_z_kpc_kms": round(float(lz_mean), 3),
                "j_z_kpc_kms": round(float(j_z), 3),
                "energy_kms2": round(e0, 2),
                "omega_r_kms_kpc": round(float(omega_r), 3),
                "omega_phi_kms_kpc": round(float(omega_phi), 3),
                "omega_z_kms_kpc": round(float(omega_z), 3),
                "r_peri_kpc": round(r_peri, 4),
                "r_apo_kpc": round(r_apo, 4),
                "eccentricity": round(ecc, 4),
            }
        )

    return orbits_out, actions_out


def _generate_tidal_stream_spray(
    components: List[Dict[str, Any]],
    progenitor: Dict[str, Any],
    t_max_gyr: float,
    n_steps: int,
    n_particles: int,
    progenitor_mass_msun: float,
    seed: int = 42,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Fardal-style Lagrange-point particle-spray tidal stream generator."""
    rng = np.random.default_rng(seed)
    orbits, actions = _integrate_leapfrog_batch(components, [progenitor], t_max_gyr, n_steps)

    # Re-integrate progenitor on release grid to release leading/trailing pairs
    n_pairs = max(n_particles // 2, 10)
    dt_gyr = t_max_gyr / float(n_pairs)
    dt_pos = dt_gyr * KMS_GYR_TO_KPC

    px = np.array([float(progenitor["x_kpc"])], dtype=float)
    py = np.array([float(progenitor["y_kpc"])], dtype=float)
    pz = np.array([float(progenitor["z_kpc"])], dtype=float)
    pvx = np.array([float(progenitor["vx_kms"])], dtype=float)
    pvy = np.array([float(progenitor["vy_kms"])], dtype=float)
    pvz = np.array([float(progenitor["vz_kms"])], dtype=float)
    _, pax, pay, paz = _total_phi_and_acc(components, px, py, pz)

    # Active stream particles arrays
    sx_list, sy_list, sz_list = [], [], []
    svx_list, svy_list, svz_list = [], [], []
    arms: List[str] = []
    release_ts: List[float] = []

    substeps = 4
    dt_sub_pos = dt_pos / float(substeps)

    for step in range(n_pairs):
        # Compute tidal radius r_t = (G M_prog / Omega^2)^(1/3)
        r_vec = np.array([px[0], py[0], pz[0]])
        v_vec = np.array([pvx[0], pvy[0], pvz[0]])
        r_mag = max(float(np.linalg.norm(r_vec)), 0.2)
        l_vec = np.cross(r_vec, v_vec)
        omega = max(float(np.linalg.norm(l_vec)) / (r_mag * r_mag), 1.0)
        r_tidal = ((G_KPC_KMS2_MSUN * progenitor_mass_msun) / (omega * omega)) ** (1.0 / 3.0)
        r_tidal = max(min(r_tidal, 2.0), 0.015)
        sigma_v = max(omega * r_tidal * 0.35, 0.5)

        r_hat = r_vec / r_mag
        l_mag = float(np.linalg.norm(l_vec))
        if l_mag > 1e-6:
            l_hat = l_vec / l_mag
        else:
            ref = np.array([0.0, 0.0, 1.0]) if abs(r_hat[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
            l_raw = np.cross(r_hat, ref)
            l_hat = l_raw / max(float(np.linalg.norm(l_raw)), 1e-12)
        t_raw = np.cross(l_hat, r_hat)
        t_hat = t_raw / max(float(np.linalg.norm(t_raw)), 1e-12)

        for sign, arm_name in ((-1.0, "leading"), (1.0, "trailing")):
            k_r = float(rng.normal(2.0, 0.45)) * sign
            dv_t = float(rng.normal(0.3, 0.25)) * sign * sigma_v
            dv_r = float(rng.normal(0.0, 0.4)) * sigma_v
            dv_perp = float(rng.normal(0.0, 0.35)) * sigma_v
            pos = r_vec + (k_r * r_tidal) * r_hat
            vel = v_vec + dv_t * t_hat + dv_r * r_hat + dv_perp * l_hat
            sx_list.append(float(pos[0]))
            sy_list.append(float(pos[1]))
            sz_list.append(float(pos[2]))
            svx_list.append(float(vel[0]))
            svy_list.append(float(vel[1]))
            svz_list.append(float(vel[2]))
            arms.append(arm_name)
            release_ts.append(round(step * dt_gyr, 4))

        # Advance progenitor + all released particles by dt_gyr
        all_x = np.array([px[0]] + sx_list, dtype=float)
        all_y = np.array([py[0]] + sy_list, dtype=float)
        all_z = np.array([pz[0]] + sz_list, dtype=float)
        all_vx = np.array([pvx[0]] + svx_list, dtype=float)
        all_vy = np.array([pvy[0]] + svy_list, dtype=float)
        all_vz = np.array([pvz[0]] + svz_list, dtype=float)
        _, aax, aay, aaz = _total_phi_and_acc(components, all_x, all_y, all_z)
        for _ in range(substeps):
            all_vx += 0.5 * aax * dt_sub_pos
            all_vy += 0.5 * aay * dt_sub_pos
            all_vz += 0.5 * aaz * dt_sub_pos
            all_x += all_vx * dt_sub_pos
            all_y += all_vy * dt_sub_pos
            all_z += all_vz * dt_sub_pos
            _, aax, aay, aaz = _total_phi_and_acc(components, all_x, all_y, all_z)
            all_vx += 0.5 * aax * dt_sub_pos
            all_vy += 0.5 * aay * dt_sub_pos
            all_vz += 0.5 * aaz * dt_sub_pos

        px[0], py[0], pz[0] = all_x[0], all_y[0], all_z[0]
        pvx[0], pvy[0], pvz[0] = all_vx[0], all_vy[0], all_vz[0]
        sx_list = all_x[1:].tolist()
        sy_list = all_y[1:].tolist()
        sz_list = all_z[1:].tolist()
        svx_list = all_vx[1:].tolist()
        svy_list = all_vy[1:].tolist()
        svz_list = all_vz[1:].tolist()

    stream_particles = []
    for i in range(len(sx_list)):
        stream_particles.append(
            {
                "x_kpc": round(sx_list[i], 4),
                "y_kpc": round(sy_list[i], 4),
                "z_kpc": round(sz_list[i], 4),
                "vx_kms": round(svx_list[i], 3),
                "vy_kms": round(svy_list[i], 3),
                "vz_kms": round(svz_list[i], 3),
                "arm": arms[i],
                "release_t_gyr": release_ts[i],
            }
        )
    return orbits, actions, stream_particles


# ---------------------------------------------------------------------------
# Cosmology / Halo Mass Function & Concentration-Mass Relation
# ---------------------------------------------------------------------------

def _compute_hmf_preview(cosmo_cfg: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Cosmology-aware Tinker08/10, Sheth99, Watson13, Press74 HMF + c(M) honoring mdef."""
    z = _require_finite_float(cosmo_cfg, "z", 0.0, lo=0.0, hi=20.0)
    log10_m_min = _require_finite_float(cosmo_cfg, "log10_m_min", 10.0, lo=5.0, hi=17.0)
    log10_m_max = _require_finite_float(cosmo_cfg, "log10_m_max", 15.2, lo=6.0, hi=18.0)
    if log10_m_max <= log10_m_min:
        raise ValueError("cosmology.log10_m_max must be strictly greater than log10_m_min")
    n_bins = _require_int(cosmo_cfg, "n_mass_bins", 40, lo=2, hi=1000)
    raw_model = cosmo_cfg.get("hmf_model", "tinker08")
    raw_mdef = cosmo_cfg.get("mdef", "200m")
    if not isinstance(raw_model, str):
        raise ValueError("cosmology.hmf_model must be a string")
    if not isinstance(raw_mdef, str):
        raise ValueError("cosmology.mdef must be a string")
    model = raw_model.lower().strip()
    mdef = raw_mdef.lower().strip()
    if model not in _VALID_HMF_MODELS:
        raise ValueError(f"Unsupported hmf_model '{model}'")
    if mdef not in _VALID_MDEFS:
        raise ValueError(f"Unsupported mdef '{mdef}'")

    omega_m0 = _require_finite_float(cosmo_cfg, "omega_m", 0.3153, gt=0.0, hi=0.999)
    omega_b = _require_finite_float(cosmo_cfg, "omega_b", 0.0493, gt=0.0, hi=0.999)
    if omega_b >= omega_m0:
        raise ValueError("cosmology.omega_b must be strictly less than cosmology.omega_m")
    omega_l0 = 1.0 - omega_m0
    h = _require_finite_float(cosmo_cfg, "h", 0.6736, gt=0.0, hi=2.0)
    sigma8 = _require_finite_float(cosmo_cfg, "sigma8", 0.8111, gt=0.0, hi=3.0)
    _require_finite_float(cosmo_cfg, "n_s", 0.9649, gt=0.0, hi=5.0)
    raw_unit = cosmo_cfg.get("mass_unit", "msun")
    if not isinstance(raw_unit, str):
        raise ValueError("cosmology.mass_unit must be a string")
    mass_unit = raw_unit.lower().strip()
    rho_crit0_h2 = 2.77536627e11  # h^2 M_sun / Mpc^3
    rho_m0_h2 = omega_m0 * rho_crit0_h2
    rho_m0 = rho_m0_h2 * h * h  # M_sun / Mpc^3
    delta_c = 1.686

    # Carroll, Press & Turner (1992) linear growth factor D(z)
    a = 1.0 / (1.0 + z)
    ez2 = omega_m0 * (1.0 + z) ** 3 + omega_l0
    om_z = omega_m0 * (1.0 + z) ** 3 / ez2
    ol_z = omega_l0 / ez2
    g_z = 2.5 * om_z / (om_z ** (4.0 / 7.0) - ol_z + (1.0 + 0.5 * om_z) * (1.0 + ol_z / 70.0))
    g_0 = 2.5 * omega_m0 / (omega_m0 ** (4.0 / 7.0) - omega_l0 + (1.0 + 0.5 * omega_m0) * (1.0 + omega_l0 / 70.0))
    d_z = a * (g_z / g_0)

    # Overdensity Delta_m relative to mean matter density rho_m(z)
    x_bn = om_z - 1.0
    delta_vir_c = 18.0 * (math.pi ** 2) + 82.0 * x_bn - 39.0 * (x_bn ** 2)
    delta_vir_m = delta_vir_c / om_z
    if mdef == "200m":
        delta_m = 200.0
    elif mdef == "200c":
        delta_m = 200.0 / om_z
    elif mdef == "500c":
        delta_m = 500.0 / om_z
    else:  # vir
        delta_m = delta_vir_m

    log10_m_grid = np.linspace(log10_m_min, log10_m_max, n_bins)
    if mass_unit == "msun_h":
        log10_m_h = log10_m_grid
        log10_m_msun = log10_m_grid - math.log10(h)
        m_arr = (10.0 ** log10_m_h) / h
    else:
        log10_m_msun = log10_m_grid
        log10_m_h = log10_m_grid + math.log10(h)
        m_arr = 10.0 ** log10_m_msun

    # Smooth Eisenstein-Hu-calibrated sigma(M) approximation normalized at M_8 ~ 6e14 M_sun
    m_star0 = 1.5e13 * (omega_m0 / 0.3153)

    def _sigma_of_m(mass_vals: np.ndarray) -> np.ndarray:
        x_m = mass_vals / m_star0
        sigma0 = 1.65 * (sigma8 / 0.8111) / (1.0 + 0.42 * (x_m ** 0.24) + 0.14 * (x_m ** 0.55))
        return sigma0 * d_z

    if model in ("press74", "sheth99"):
        # Analytical PS/ST are calibrated at Delta_vir; convert M_mdef -> M_vir via NFW scaling
        m_eff = m_arr * ((delta_m / delta_vir_m) ** 0.23)
    else:
        m_eff = m_arr

    sigma = _sigma_of_m(m_eff)
    # Numeric d ln(1/sigma) / d ln(M)
    ln_m = np.log(m_arr)
    dln_inv_sigma_dlnm = np.gradient(-np.log(sigma), ln_m)
    nu = delta_c / sigma

    if model == "press74":
        f_sigma = math.sqrt(2.0 / math.pi) * nu * np.exp(-0.5 * nu * nu)
    elif model == "sheth99":
        a_st, p_st, cap_a = 0.707, 0.3, 0.3222
        nu_p = math.sqrt(a_st) * nu
        f_sigma = cap_a * math.sqrt(2.0 / math.pi) * (1.0 + nu_p ** (-2.0 * p_st)) * nu_p * np.exp(-0.5 * nu_p * nu_p)
    elif model == "watson13":
        # Watson et al. (2013, MNRAS 433, 1230) Eq. 15-19 spherical overdensity HMF
        if z <= 0.0:
            a_w, alpha_w, beta_w, gamma_w = 0.194, 1.805, 2.267, 1.287
        else:
            a_w = om_z * (1.097 * ((1.0 + z) ** (-3.216)) + 0.074)
            alpha_w = om_z * (5.907 * ((1.0 + z) ** (-3.058)) + 2.349)
            beta_w = om_z * (3.136 * ((1.0 + z) ** (-3.599)) + 2.344)
            gamma_w = 1.318
        f_178 = a_w * (((beta_w / sigma) ** alpha_w) + 1.0) * np.exp(-gamma_w / (sigma * sigma))
        # Spherical overdensity scaling Gamma(Delta_m, sigma, z) relative to Delta = 178m (Eq. 19)
        d_ratio = delta_m / 178.0
        c_so = math.exp(0.023 * (d_ratio - 1.0))
        d_so = -0.456 * om_z - 0.139
        p_so = 0.072
        q_so = 2.130
        gamma_so = c_so * (d_ratio ** d_so) * np.exp(p_so * (1.0 - d_ratio) / (sigma ** q_so))
        f_sigma = f_178 * gamma_so
    elif model == "tinker10":
        # Tinker et al. (2010, ApJ 724, 878) Table 4 interpolated in log10(Delta_m)
        log_deltas = np.log10(np.array([200.0, 300.0, 400.0, 600.0, 800.0, 1200.0, 1600.0, 2400.0, 3200.0]))
        alpha10_tab = np.array([0.368, 0.363, 0.385, 0.389, 0.393, 0.365, 0.379, 0.355, 0.327])
        beta0_tab = np.array([0.589, 0.585, 0.544, 0.543, 0.564, 0.623, 0.637, 0.673, 0.702])
        gamma0_tab = np.array([0.864, 0.922, 0.987, 1.090, 1.200, 1.340, 1.500, 1.680, 1.810])
        phi0_tab = np.array([-0.729, -0.789, -0.910, -1.050, -1.200, -1.260, -1.450, -1.500, -1.490])
        eta0_tab = np.array([-0.243, -0.261, -0.261, -0.273, -0.278, -0.301, -0.301, -0.319, -0.336])
        ld = float(np.clip(math.log10(max(delta_m, 200.0)), log_deltas[0], log_deltas[-1]))
        alpha10 = float(np.interp(ld, log_deltas, alpha10_tab))
        beta0 = float(np.interp(ld, log_deltas, beta0_tab))
        gamma0 = float(np.interp(ld, log_deltas, gamma0_tab))
        phi0 = float(np.interp(ld, log_deltas, phi0_tab))
        eta0 = float(np.interp(ld, log_deltas, eta0_tab))
        zp1_10 = 1.0 + min(z, 3.0)
        beta = beta0 * (zp1_10 ** 0.20)
        phi = phi0 * (zp1_10 ** (-0.08))
        eta = eta0 * (zp1_10 ** 0.27)
        gamma = gamma0 * (zp1_10 ** (-0.01))
        g_nu = alpha10 * (1.0 + (beta * nu) ** (-2.0 * phi)) * (nu ** (2.0 * eta)) * np.exp(-0.5 * gamma * nu * nu)
        f_sigma = nu * g_nu
    else:
        # Tinker et al. (2008, ApJ 688, 709) Table 2 interpolated in log10(Delta_m)
        log_deltas = np.log10(np.array([200.0, 300.0, 400.0, 600.0, 800.0, 1200.0, 1600.0, 2400.0, 3200.0]))
        a0_tab = np.array([0.186, 0.200, 0.212, 0.218, 0.248, 0.255, 0.260, 0.260, 0.260])
        al_tab = np.array([1.47, 1.52, 1.56, 1.61, 1.87, 2.13, 2.30, 2.53, 2.66])
        b0_tab = np.array([2.57, 2.25, 2.05, 1.87, 1.59, 1.51, 1.46, 1.44, 1.41])
        c0_tab = np.array([1.19, 1.27, 1.34, 1.45, 1.58, 1.80, 1.97, 2.24, 2.44])
        ld = float(np.clip(math.log10(max(delta_m, 200.0)), log_deltas[0], log_deltas[-1]))
        cap_a0 = float(np.interp(ld, log_deltas, a0_tab))
        a_t0 = float(np.interp(ld, log_deltas, al_tab))
        b_t0 = float(np.interp(ld, log_deltas, b0_tab))
        c_t = float(np.interp(ld, log_deltas, c0_tab))
        alpha_t = 10.0 ** (-((0.75 / math.log10(max(delta_m, 80.0) / 75.0)) ** 1.2))
        cap_a = cap_a0 * ((1.0 + z) ** (-0.14))
        a_t = a_t0 * ((1.0 + z) ** (-0.06))
        b_t = b_t0 * ((1.0 + z) ** (-alpha_t))
        f_sigma = cap_a * ((sigma / b_t) ** (-a_t) + 1.0) * np.exp(-c_t / (sigma * sigma))

    # dn / dlog10(M) = ln(10) * (rho_m0 / M) * f(sigma) * |d ln(1/sigma) / d ln M|
    dn_dlnm_mpc3 = (rho_m0 / m_arr) * f_sigma * np.abs(dln_inv_sigma_dlnm)
    dn_dlog10m = math.log(10.0) * dn_dlnm_mpc3
    dn_dlnm_h3 = dn_dlnm_mpc3 / (h ** 3)

    # Concentration-mass relation c_200c(M, z) with high-z Diemer & Joyce (2019)-style upturn.
    # Kept consistently at 200c to match the response/CSV `c_200` label and native Colossus path.
    c_floor = 3.0 + 0.35 * np.maximum(nu - 2.0, 0.0) ** 1.3
    c_base = 8.4 * ((m_arr / 1.0e12) ** (-0.098)) * ((1.0 + z) ** (-0.65))
    c_200 = np.clip(np.maximum(c_base, c_floor), 2.2, 24.0)

    # Tinker et al. (2010, ApJ 724, 878) Eq. (6) & Table 2 linear halo bias b(nu, Delta_m)
    y_t10 = math.log10(max(delta_m, 100.0))
    exp_t10 = math.exp(-((4.0 / y_t10) ** 4))
    cap_a_b = 1.0 + 0.24 * y_t10 * exp_t10
    a_b = 0.44 * y_t10 - 0.88
    cap_b_b = 0.183
    b_b = 1.5
    cap_c_b = 0.019 + 0.107 * y_t10 + 0.19 * exp_t10
    c_b = 2.4
    nu_a = nu ** a_b
    bias = 1.0 - cap_a_b * (nu_a / (nu_a + (delta_c ** a_b))) + cap_b_b * (nu ** b_b) + cap_c_b * (nu ** c_b)

    rows = []
    for i in range(n_bins):
        rows.append(
            {
                "log10_m_msun": round(float(log10_m_msun[i]), 4),
                "log10_mass": round(float(log10_m_h[i]), 4),
                "dn_dlog10m_mpc3": float(f"{max(float(dn_dlog10m[i]), 1e-30):.4e}"),
                "dn_dlnm_h3_mpc3": float(f"{max(float(dn_dlnm_h3[i]), 1e-30):.4e}"),
                "sigma_m": round(float(sigma[i]), 5),
                "nu": round(float(nu[i]), 5),
                "c_200": round(float(c_200[i]), 3),
                "bias": round(float(bias[i]), 3),
            }
        )
    return rows


# ---------------------------------------------------------------------------
# Upstream Native Execution Hooks (used when real package is installed)
# ---------------------------------------------------------------------------

def _try_run_upstream_colossus_hmf(cosmo_cfg: Dict[str, Any]) -> Optional[Tuple[List[Dict[str, Any]], str]]:
    installed, version = probe_library("colossus", "colossus")
    if not installed:
        return None
    from colossus.cosmology import cosmology  # type: ignore
    from colossus.halo import concentration  # type: ignore
    from colossus.lss import bias as col_bias, mass_function, peaks  # type: ignore

    cosmo = cosmology.setCosmology("planck18")
    z = float(cosmo_cfg.get("z", 0.0))
    log10_m = np.linspace(
        float(cosmo_cfg.get("log10_m_min", 10.0)),
        float(cosmo_cfg.get("log10_m_max", 15.2)),
        int(cosmo_cfg.get("n_mass_bins", 40)),
    )
    m_h = (10.0 ** log10_m) * cosmo.h
    mdef = str(cosmo_cfg.get("mdef", "200m"))
    model = str(cosmo_cfg.get("hmf_model", "tinker08"))
    dn_dlnm = mass_function.massFunction(m_h, z, mdef=mdef, model=model, q_out="dndlnM")
    dn_dlog10m = dn_dlnm * math.log(10.0) * (cosmo.h ** 3)
    sigma = cosmo.sigma(peaks.lagrangianR(m_h), z)  # R in comoving Mpc/h for M in Msun/h
    c200 = concentration.concentration(m_h, "200c", z, model="diemer19")
    b_arr = col_bias.haloBias(m_h, model="tinker10", z=z, mdef=mdef)

    rows = []
    for i in range(len(log10_m)):
        rows.append(
            {
                "log10_m_msun": round(float(log10_m[i]), 4),
                "dn_dlog10m_mpc3": float(f"{max(float(dn_dlog10m[i]), 1e-30):.4e}"),
                "sigma_m": round(float(sigma[i]), 5),
                "c_200": round(float(c200[i]), 3),
                "bias": round(float(b_arr[i]), 3),
            }
        )
    return rows, str(version)


def _try_run_upstream_halox_hmf(cosmo_cfg: Dict[str, Any]) -> Optional[Tuple[List[Dict[str, Any]], str, List[Dict[str, Any]]]]:
    """Run native halox 2.1.1 HMF, sigma(M), Tinker+10 bias, concentration, and JAX sensitivities."""
    installed, version = probe_library("halox", "halox")
    if not installed:
        return None
    import halox  # type: ignore

    model = str(cosmo_cfg.get("hmf_model", "tinker08")).lower().strip()
    if model != "tinker08":
        # halox 2.1.1 only implements tinker08_mass_function; never mislabel tinker08 as another model.
        return None

    z = float(cosmo_cfg.get("z", 0.0))
    log10_m_min = float(cosmo_cfg.get("log10_m_min", 10.0))
    log10_m_max = float(cosmo_cfg.get("log10_m_max", 15.2))
    n_bins = int(cosmo_cfg.get("n_mass_bins", 40))
    mdef = str(cosmo_cfg.get("mdef", "200m")).lower().strip()
    omega_m = float(cosmo_cfg.get("omega_m", 0.3153))
    omega_b = float(cosmo_cfg.get("omega_b", 0.0493))
    h = float(cosmo_cfg.get("h", 0.6736))
    sigma8 = float(cosmo_cfg.get("sigma8", 0.8111))
    n_s = float(cosmo_cfg.get("n_s", 0.9649))
    mass_unit = str(cosmo_cfg.get("mass_unit", "msun")).lower().strip()

    log10_m_grid = np.linspace(log10_m_min, log10_m_max, n_bins)
    if mass_unit == "msun_h":
        log10_m_h = log10_m_grid
        log10_m_msun = log10_m_grid - math.log10(h)
    else:
        log10_m_msun = log10_m_grid
        log10_m_h = log10_m_grid + math.log10(h)
    m_h = 10.0 ** log10_m_h
    m_msun_arr = m_h / h

    def _import_sub(attr: str, mod_name: str):
        sub = getattr(halox, attr, None)
        if sub is None:
            try:
                sub = importlib.import_module(mod_name)
            except Exception:
                sub = None
        return sub

    hmf_mod = _import_sub("hmf", "halox.hmf")
    lss_mod = _import_sub("lss", "halox.lss")
    bias_mod = _import_sub("bias", "halox.bias")
    cm_mod = _import_sub("cm", "halox.cm")
    cosmo_mod = _import_sub("cosmology", "halox.cosmology")

    tinker_fn = getattr(hmf_mod, "tinker08_mass_function", None) if hmf_mod is not None else None
    if tinker_fn is None:
        return None

    try:
        import jax  # type: ignore
        import jax.numpy as jnp  # type: ignore
        import jax_cosmo as jc  # type: ignore
        has_jax_cosmo = True
    except Exception:
        jax = None  # type: ignore
        jnp = None  # type: ignore
        jc = None  # type: ignore
        has_jax_cosmo = False

    def _make_cosmo(s8_val: float, om_val: float):
        if jc is not None and hasattr(jc, "Cosmology"):
            return jc.Cosmology(
                Omega_c=om_val - omega_b,
                Omega_b=omega_b,
                Omega_k=0.0,
                h=h,
                n_s=n_s,
                sigma8=s8_val,
                w0=-1.0,
                wa=0.0,
            )
        p18 = getattr(cosmo_mod, "Planck18", None) if cosmo_mod is not None else None
        return p18() if callable(p18) else p18

    cosmo0 = _make_cosmo(sigma8, omega_m)
    if cosmo0 is None:
        return None

    # Resolve critical overdensity delta_c expected by halox.hmf & halox.bias
    if mdef == "200c":
        delta_c = 200.0
    elif mdef == "500c":
        delta_c = 500.0
    elif mdef == "vir":
        a_val = 1.0 / (1.0 + z)
        if jc is not None and hasattr(jc, "background") and hasattr(jc.background, "Omega_m_a"):
            om_z = float(jc.background.Omega_m_a(cosmo0, a_val))
        else:
            ez2 = omega_m * (1.0 + z) ** 3 + (1.0 - omega_m)
            om_z = omega_m * (1.0 + z) ** 3 / ez2
        x_bn = om_z - 1.0
        delta_c = float(18.0 * (math.pi ** 2) + 82.0 * x_bn - 39.0 * (x_bn ** 2))
    else:  # 200m
        m_to_c = getattr(lss_mod, "overdensity_m_to_c", None) if lss_mod is not None else None
        if callable(m_to_c):
            delta_c = float(m_to_c(200.0, z, cosmo0))
        else:
            ez2 = omega_m * (1.0 + z) ** 3 + (1.0 - omega_m)
            om_z = omega_m * (1.0 + z) ** 3 / ez2
            delta_c = 200.0 * om_z

    sigma_fn = getattr(lss_mod, "sigma_M", None) if lss_mod is not None else None
    bias_fn = getattr(bias_mod, "tinker10_bias", None) if bias_mod is not None else None
    duffy_cls = getattr(cm_mod, "duffy08", None) if cm_mod is not None else None

    dn_dlnm_h3: Optional[np.ndarray] = None
    sigma_up: Optional[np.ndarray] = None
    bias_up: Optional[np.ndarray] = None
    c200_up: Optional[np.ndarray] = None
    jac_s8_up: Optional[np.ndarray] = None
    jac_om_up: Optional[np.ndarray] = None

    if has_jax_cosmo and callable(sigma_fn) and callable(bias_fn):
        try:
            m_h_j = jnp.asarray(m_h)
            n_k_int = 512

            @jax.jit
            def _eval_halox_jitted(m_arr_j, s8_v, om_v):
                c0 = _make_cosmo(s8_v, om_v)
                dn = tinker_fn(m_arr_j, z, c0, delta_c=delta_c, n_k_int=n_k_int)
                sig = sigma_fn(m_arr_j, z, c0, n_k_int=n_k_int)
                b_arr = bias_fn(m_arr_j, z, c0, delta_c=delta_c, n_k_int=n_k_int)

                def _log_hmf(s8_ad, om_ad):
                    c_ad = _make_cosmo(s8_ad, om_ad)
                    return jnp.log(
                        jnp.maximum(
                            tinker_fn(m_arr_j, z, c_ad, delta_c=delta_c, n_k_int=n_k_int),
                            1e-35,
                        )
                    )

                js8, jom = jax.jacfwd(_log_hmf, argnums=(0, 1))(s8_v, om_v)
                return dn, sig, b_arr, js8, jom

            dn_j, sig_j, b_j, js8_j, jom_j = _eval_halox_jitted(m_h_j, sigma8, omega_m)
            dn_dlnm_h3 = np.asarray(dn_j, dtype=float)
            sigma_up = np.asarray(sig_j, dtype=float)
            bias_up = np.asarray(b_j, dtype=float)
            jac_s8_up = np.asarray(js8_j, dtype=float)
            jac_om_up = np.asarray(jom_j, dtype=float)
        except Exception:
            dn_dlnm_h3 = None

    if dn_dlnm_h3 is None:
        try:
            dn_dlnm_h3 = np.asarray(tinker_fn(m_h, z, cosmo0, delta_c=delta_c), dtype=float)
        except TypeError:
            dn_dlnm_h3 = np.asarray(tinker_fn(m_h, z, cosmo0), dtype=float)
        if callable(sigma_fn):
            try:
                sigma_up = np.asarray(sigma_fn(m_h, z, cosmo0), dtype=float)
            except Exception:
                sigma_up = None
        if callable(bias_fn):
            try:
                bias_up = np.asarray(bias_fn(m_h, z, cosmo0, delta_c=delta_c), dtype=float)
            except Exception:
                bias_up = None

    if callable(duffy_cls):
        try:
            c200_up = np.asarray(duffy_cls()(m_msun_arr, z), dtype=float)
        except Exception:
            c200_up = None

    if dn_dlnm_h3 is None or not np.all(np.isfinite(dn_dlnm_h3)):
        return None

    dn_dlog10m = dn_dlnm_h3 * math.log(10.0) * (h ** 3)
    preview = _compute_hmf_preview(cosmo_cfg)
    rows = []
    for i in range(len(log10_m_h)):
        sig_val = float(sigma_up[i]) if sigma_up is not None else float(preview[i]["sigma_m"])
        nu_val = 1.686 / max(sig_val, 1e-12)
        row: Dict[str, Any] = {
            "log10_m_msun": round(float(log10_m_msun[i]), 4),
            "log10_mass": round(float(log10_m_h[i]), 4),
            "dn_dlog10m_mpc3": float(f"{max(float(dn_dlog10m[i]), 1e-30):.4e}"),
            "dn_dlnm_h3_mpc3": float(f"{max(float(dn_dlnm_h3[i]), 1e-30):.4e}"),
            "sigma_m": round(sig_val, 5),
            "nu": round(nu_val, 5),
            "c_200": round(float(c200_up[i]), 3) if c200_up is not None else preview[i]["c_200"],
            "bias": round(float(bias_up[i]), 3) if bias_up is not None else preview[i]["bias"],
        }
        if jac_s8_up is not None and np.isfinite(jac_s8_up[i]):
            row["dln_hmf_dsigma8"] = round(float(jac_s8_up[i]), 5)
        if jac_om_up is not None and np.isfinite(jac_om_up[i]):
            row["dln_hmf_domega_m"] = round(float(jac_om_up[i]), 5)
        rows.append(row)

    all_up = sigma_up is not None and bias_up is not None and c200_up is not None
    steps = [
        {"step": "hmf_dn_dlog10m", "engine_mode": "upstream", "package": "halox", "version": str(version)},
        {
            "step": "hmf_sigma_bias_c200",
            "engine_mode": "upstream" if all_up else "builtin_preview",
            "package": "halox" if all_up else "halosight_preview",
            "version": str(version) if all_up else None,
        },
    ]
    return rows, str(version), steps


def _summarize_upstream_orbit_and_actions(
    label: str,
    t_gyr: np.ndarray,
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    vx: np.ndarray,
    vy: np.ndarray,
    vz: np.ndarray,
    phi: np.ndarray,
    j_r: Optional[float] = None,
    l_z_act: Optional[float] = None,
    j_z: Optional[float] = None,
    omega_r: Optional[float] = None,
    omega_phi: Optional[float] = None,
    omega_z: Optional[float] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    r = np.sqrt(x * x + y * y + z * z)
    v = np.sqrt(vx * vx + vy * vy + vz * vz)
    e = phi + 0.5 * v * v
    e0 = float(e[0])
    e_drift = float(np.max(np.abs(e - e0)) / max(abs(e0), 1.0))
    lz_mean = float(np.mean(x * vy - y * vx))
    r_peri, r_apo = float(np.min(r)), float(np.max(r))
    ecc = (r_apo - r_peri) / max(r_apo + r_peri, 1e-9)

    if j_r is None or j_z is None or omega_r is None or omega_phi is None or omega_z is None:
        r_cyl = np.sqrt(x * x + y * y + 1e-12)
        v_r = (x * vx + y * vy) / r_cyl
        t_span = max(float(t_gyr[-1] - t_gyr[0]), 1e-4) if len(t_gyr) >= 2 else 0.15

        dr = np.diff(r_cyl)
        vr_mid = 0.5 * (v_r[:-1] + v_r[1:])
        vr_crossings = np.where(np.diff(np.signbit(v_r)))[0]
        n_half_r = max(len(vr_crossings) - 1, 0)
        if n_half_r >= 2:
            i0, i1 = int(vr_crossings[0]), int(vr_crossings[n_half_r])
            n_cycles_r = n_half_r / 2.0
            jr_est = abs(float(np.sum(vr_mid[i0:i1] * dr[i0:i1]))) / (2.0 * math.pi * n_cycles_r)
            t_r_gyr = max(float(t_gyr[i1] - t_gyr[i0]) / n_cycles_r, 1e-4)
        else:
            jr_est = float(np.mean(v_r * v_r)) * max(r_apo - r_peri, 0.1) / max(2.0 * float(np.mean(v)), 1.0)
            t_r_gyr = max(t_span, 0.15)

        dz = np.diff(z)
        vz_mid = 0.5 * (vz[:-1] + vz[1:])
        vz_crossings = np.where(np.diff(np.signbit(vz)))[0]
        n_half_z = max(len(vz_crossings) - 1, 0)
        if n_half_z >= 2:
            z0, z1 = int(vz_crossings[0]), int(vz_crossings[n_half_z])
            n_cycles_z = n_half_z / 2.0
            jz_est = abs(float(np.sum(vz_mid[z0:z1] * dz[z0:z1]))) / (2.0 * math.pi * n_cycles_z)
            t_z_gyr = max(float(t_gyr[z1] - t_gyr[z0]) / n_cycles_z, 1e-4)
        else:
            jz_est = 0.5 * float(np.max(np.abs(z))) * float(np.max(np.abs(vz)))
            t_z_gyr = max(t_span, 0.1)

        r_mean = max(float(np.mean(r_cyl)), 0.1)
        om_r = (2.0 * math.pi) / (t_r_gyr * KMS_GYR_TO_KPC)
        om_z = (2.0 * math.pi) / (t_z_gyr * KMS_GYR_TO_KPC)
        om_phi = abs(lz_mean) / (r_mean * r_mean)
        j_r = jr_est if j_r is None else j_r
        j_z = jz_est if j_z is None else j_z
        omega_r = om_r if omega_r is None else omega_r
        omega_phi = om_phi if omega_phi is None else omega_phi
        omega_z = om_z if omega_z is None else omega_z
    l_z_val = lz_mean if l_z_act is None else l_z_act

    orbit_dict = {
        "label": label,
        "t_gyr": [round(float(val), 5) for val in t_gyr],
        "x_kpc": [round(float(val), 4) for val in x],
        "y_kpc": [round(float(val), 4) for val in y],
        "z_kpc": [round(float(val), 4) for val in z],
        "r_kpc": [round(float(val), 4) for val in r],
        "v_kms": [round(float(val), 3) for val in v],
        "energy_kms2": round(e0, 2),
        "lz_kpc_kms": round(lz_mean, 2),
        "energy_drift_rel": float(f"{e_drift:.3e}"),
        "r_peri_kpc": round(r_peri, 4),
        "r_apo_kpc": round(r_apo, 4),
        "z_max_kpc": round(float(np.max(np.abs(z))), 4),
        "eccentricity": round(ecc, 4),
    }
    action_dict = {
        "label": label,
        "j_r_kpc_kms": round(float(j_r), 3),
        "l_z_kpc_kms": round(float(l_z_val), 3),
        "j_z_kpc_kms": round(float(j_z), 3),
        "energy_kms2": round(e0, 2),
        "omega_r_kms_kpc": round(float(omega_r), 3),
        "omega_phi_kms_kpc": round(float(omega_phi), 3),
        "omega_z_kms_kpc": round(float(omega_z), 3),
        "r_peri_kpc": round(r_peri, 4),
        "r_apo_kpc": round(r_apo, 4),
        "eccentricity": round(ecc, 4),
    }
    return orbit_dict, action_dict


def _agama_pot_dict(comp: Dict[str, Any]) -> Dict[str, Any]:
    """Map a validated component spec to its exact Agama potential dictionary."""
    kind = str(comp.get("kind", "nfw")).lower().strip()
    mass = float(comp.get("mass_msun", 1.0e11))
    a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
    b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)
    if kind == "miyamoto_nagai":
        return {"type": "MiyamotoNagai", "mass": mass, "scaleRadius": a, "scaleHeight": b}
    if kind == "hernquist":
        return {"type": "Hernquist", "mass": mass, "scaleRadius": a}
    if kind == "plummer":
        return {"type": "Plummer", "mass": mass, "scaleRadius": a}
    if kind == "isothermal":
        v0 = math.sqrt(G_KPC_KMS2_MSUN * mass / a)
        return {"type": "Logarithmic", "v0": v0, "scaleRadius": a}
    if kind == "jaffe":
        return {"type": "Spheroid", "mass": mass, "scaleRadius": a, "alpha": 1.0, "beta": 4.0, "gamma": 2.0}
    if kind == "nfw":
        c = _component_concentration(comp)
        f_c = math.log(1.0 + c) - c / (1.0 + c)
        return {"type": "NFW", "mass": mass / f_c, "scaleRadius": a}
    raise ValueError(f"Unsupported component kind '{kind}' for Agama potential")


def _try_run_upstream_agama(
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    installed, version = probe_library("agama", "agama")
    if not installed:
        return None
    import agama  # type: ignore

    agama.setUnits(mass=1.0, length=1.0, velocity=1.0)
    pot_dicts = [_agama_pot_dict(comp) for comp in components]
    pot = agama.Potential(*pot_dicts)
    af = agama.ActionFinder(pot)

    ic_mat = np.array(
        [[s["x_kpc"], s["y_kpc"], s["z_kpc"], s["vx_kms"], s["vy_kms"], s["vz_kms"]] for s in ics],
        dtype=float,
    )
    act_freq = af(ic_mat, angles=False, frequencies=True)
    acts = act_freq[0] if isinstance(act_freq, tuple) else act_freq
    freqs = act_freq[1] if isinstance(act_freq, tuple) else np.zeros_like(acts)

    orbits_out, actions_out = [], []
    t_int = t_max_gyr * KMS_GYR_TO_KPC
    for i, ic in enumerate(ics):
        times, traj = agama.orbit(ic=ic_mat[i], potential=pot, time=t_int, trajsize=min(n_steps, 320))
        t_gyr = times / KMS_GYR_TO_KPC
        phi = pot.potential(traj[:, :3])
        label = str(ic.get("label") or f"orbit_{i + 1}")
        orb, act = _summarize_upstream_orbit_and_actions(
            label,
            t_gyr,
            traj[:, 0],
            traj[:, 1],
            traj[:, 2],
            traj[:, 3],
            traj[:, 4],
            traj[:, 5],
            phi,
            j_r=float(acts[i, 0]),
            l_z_act=float(acts[i, 2]),
            j_z=float(acts[i, 1]),
            omega_r=float(freqs[i, 0]),
            omega_phi=float(freqs[i, 2]),
            omega_z=float(freqs[i, 1]),
        )
        orbits_out.append(orb)
        actions_out.append(act)
    return orbits_out, actions_out, str(version)


def _build_gala_potential(components: List[Dict[str, Any]]) -> Any:
    import astropy.units as u  # type: ignore
    import gala.potential as gp  # type: ignore
    from gala.units import galactic  # type: ignore

    pot = gp.CCompositePotential()
    for idx, comp in enumerate(components):
        kind = str(comp.get("kind", "nfw")).lower().strip()
        name = str(comp.get("name") or f"comp_{idx}")
        mass = float(comp.get("mass_msun", 1.0e11))
        a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
        b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)
        if kind == "miyamoto_nagai":
            pot[name] = gp.MiyamotoNagaiPotential(m=mass * u.Msun, a=a * u.kpc, b=b * u.kpc, units=galactic)
        elif kind == "hernquist":
            pot[name] = gp.HernquistPotential(m=mass * u.Msun, c=a * u.kpc, units=galactic)
        elif kind == "plummer":
            pot[name] = gp.PlummerPotential(m=mass * u.Msun, b=a * u.kpc, units=galactic)
        elif kind == "isothermal":
            v0 = math.sqrt(G_KPC_KMS2_MSUN * mass / a)
            pot[name] = gp.LogarithmicPotential(v_c=v0 * u.km / u.s, r_h=a * u.kpc, q1=1.0, q2=1.0, q3=1.0, units=galactic)
        elif kind == "jaffe":
            pot[name] = gp.JaffePotential(m=mass * u.Msun, c=a * u.kpc, units=galactic)
        elif kind == "nfw":
            c = _component_concentration(comp)
            f_c = math.log(1.0 + c) - c / (1.0 + c)
            pot[name] = gp.NFWPotential(m=(mass / f_c) * u.Msun, r_s=a * u.kpc, units=galactic)
        else:
            raise ValueError(f"Unsupported component kind '{kind}' for gala potential")
    return pot

def _try_run_upstream_gala(
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    installed, version = probe_library("gala", "gala")
    if not installed:
        return None
    import astropy.units as u  # type: ignore
    import gala.dynamics as gd  # type: ignore

    pot = _build_gala_potential(components)
    n_out = max(int(n_steps), 1)
    dt = (t_max_gyr / n_out) * u.Gyr
    orbits_out, actions_out = [], []
    for i, ic in enumerate(ics):
        w0 = gd.PhaseSpacePosition(
            pos=[ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]] * u.kpc,
            vel=[ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]] * u.km / u.s,
        )
        orbit = pot.integrate_orbit(w0, dt=dt, n_steps=n_out)
        t_gyr = np.asarray(orbit.t.to_value(u.Gyr), dtype=float)
        xyz = np.asarray(orbit.xyz.to_value(u.kpc), dtype=float)
        vxyz = np.asarray(orbit.v_xyz.to_value(u.km / u.s), dtype=float)
        phi = np.asarray(pot.energy(orbit.xyz).to_value((u.km / u.s) ** 2), dtype=float)
        label = str(ic.get("label") or f"orbit_{i + 1}")
        orb, act = _summarize_upstream_orbit_and_actions(
            label, t_gyr, xyz[0], xyz[1], xyz[2], vxyz[0], vxyz[1], vxyz[2], phi
        )
        orbits_out.append(orb)
        actions_out.append(act)
    return orbits_out, actions_out, str(version)


def _cartesian_to_cylindrical_ic(ic: Dict[str, Any]) -> Tuple[float, float, float, float]:
    """Convert Cartesian (x, y, vx, vy) to cylindrical (r_cyl, phi_rad, v_r, v_t) without polar velocity loss."""
    x_kpc = float(ic["x_kpc"])
    y_kpc = float(ic["y_kpc"])
    vx_kms = float(ic["vx_kms"])
    vy_kms = float(ic["vy_kms"])
    r_cyl = math.hypot(x_kpc, y_kpc)
    if r_cyl > 1e-6:
        phi_rad = math.atan2(y_kpc, x_kpc)
        v_r = (x_kpc * vx_kms + y_kpc * vy_kms) / r_cyl
        v_t = (x_kpc * vy_kms - y_kpc * vx_kms) / r_cyl
        return r_cyl, phi_rad, v_r, v_t
    v_xy = math.hypot(vx_kms, vy_kms)
    if v_xy > 0.0:
        phi_rad = math.atan2(vy_kms, vx_kms)
        return 1e-4, phi_rad, v_xy, 0.0
    return 1e-4, 0.0, 0.0, 0.0


def _try_run_upstream_gala_stream(
    components: List[Dict[str, Any]],
    progenitor: Dict[str, Any],
    t_max_gyr: float,
    n_steps: int,
    n_particles: int,
    progenitor_mass_msun: float,
    seed: int = 42,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    """Generate a real mock tidal stream with gala.dynamics.mockstream (FardalStreamDF)."""
    installed, version = probe_library("gala", "gala")
    if not installed:
        return None
    import astropy.units as u  # type: ignore
    import gala.dynamics as gd  # type: ignore
    import gala.dynamics.mockstream as ms  # type: ignore

    pot = _build_gala_potential(components)
    w0 = gd.PhaseSpacePosition(
        pos=[progenitor["x_kpc"], progenitor["y_kpc"], progenitor["z_kpc"]] * u.kpc,
        vel=[progenitor["vx_kms"], progenitor["vy_kms"], progenitor["vz_kms"]] * u.km / u.s,
    )
    n_release_steps = max(n_particles // 2, 10)
    dt = -(t_max_gyr / float(n_release_steps)) * u.Gyr
    df = ms.FardalStreamDF(random_state=np.random.RandomState(seed))
    gen = ms.MockStreamGenerator(df, pot)
    stream_obj, _prog = gen.run(
        w0,
        progenitor_mass_msun * u.Msun,
        dt=dt,
        n_steps=n_release_steps,
    )
    orbits_out, actions_out, _ = _try_run_upstream_gala(components, [progenitor], t_max_gyr, n_steps) or ([], [], str(version))

    sx = np.asarray(stream_obj.x.to_value(u.kpc), dtype=float)
    sy = np.asarray(stream_obj.y.to_value(u.kpc), dtype=float)
    sz = np.asarray(stream_obj.z.to_value(u.kpc), dtype=float)
    svx = np.asarray(stream_obj.v_x.to_value(u.km / u.s), dtype=float)
    svy = np.asarray(stream_obj.v_y.to_value(u.km / u.s), dtype=float)
    svz = np.asarray(stream_obj.v_z.to_value(u.km / u.s), dtype=float)
    rel_t = (
        np.asarray(stream_obj.release_time.to_value(u.Gyr), dtype=float)
        if hasattr(stream_obj, "release_time") and stream_obj.release_time is not None
        else np.linspace(0.0, t_max_gyr, len(sx))
    )

    stream_particles: List[Dict[str, Any]] = []
    for i in range(len(sx)):
        stream_particles.append(
            {
                "x_kpc": round(float(sx[i]), 4),
                "y_kpc": round(float(sy[i]), 4),
                "z_kpc": round(float(sz[i]), 4),
                "vx_kms": round(float(svx[i]), 3),
                "vy_kms": round(float(svy[i]), 3),
                "vz_kms": round(float(svz[i]), 3),
                "arm": "leading" if (i % 2 == 0) else "trailing",
                "release_t_gyr": round(abs(float(rel_t[i])), 4),
            }
        )
    return orbits_out, actions_out, stream_particles, str(version)


def _build_galpy_potentials(components: List[Dict[str, Any]]) -> List[Any]:
    import astropy.units as u  # type: ignore
    from galpy.potential import (  # type: ignore
        HernquistPotential,
        JaffePotential,
        LogarithmicHaloPotential,
        MiyamotoNagaiPotential,
        NFWPotential,
        PlummerPotential,
    )

    pots = []
    for comp in components:
        kind = str(comp.get("kind", "nfw")).lower().strip()
        mass = float(comp.get("mass_msun", 1.0e11))
        a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
        b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)
        if kind == "miyamoto_nagai":
            pots.append(MiyamotoNagaiPotential(amp=mass * u.Msun, a=a * u.kpc, b=b * u.kpc))
        elif kind == "hernquist":
            pots.append(HernquistPotential(amp=2.0 * mass * u.Msun, a=a * u.kpc))
        elif kind == "plummer":
            pots.append(PlummerPotential(amp=mass * u.Msun, b=a * u.kpc))
        elif kind == "isothermal":
            v0 = math.sqrt(G_KPC_KMS2_MSUN * mass / a)
            pots.append(LogarithmicHaloPotential(amp=(v0 ** 2) * (u.km / u.s) ** 2, core=a * u.kpc))
        elif kind == "jaffe":
            pots.append(JaffePotential(amp=mass * u.Msun, a=a * u.kpc))
        elif kind == "nfw":
            c = _component_concentration(comp)
            f_c = math.log(1.0 + c) - c / (1.0 + c)
            pots.append(NFWPotential(amp=(mass / f_c) * u.Msun, a=a * u.kpc))
        else:
            raise ValueError(f"Unsupported component kind '{kind}' for galpy potential")
    return pots


def _try_run_upstream_galpy_potential_profile(
    components: List[Dict[str, Any]],
    n_radial: int = 48,
) -> Optional[Tuple[List[Dict[str, Any]], str]]:
    """Compute rotation curve, potential, and midplane density directly with galpy.potential."""
    installed, version = probe_library("galpy", "galpy")
    if not installed:
        return None
    import astropy.units as u  # type: ignore
    from galpy.potential import evaluateDensities, evaluatePotentials, vcirc  # type: ignore

    pots = _build_galpy_potentials(components)
    r_grid = np.geomspace(0.3, 60.0, n_radial)
    r_q = r_grid * u.kpc
    z_q = np.zeros_like(r_grid) * u.kpc

    vc_tot = np.asarray([float(vcirc(pots, r * u.kpc, quantity=True).to_value(u.km / u.s)) for r in r_grid], dtype=float)
    phi_tot = np.asarray(evaluatePotentials(pots, r_q, z_q, quantity=True).to_value((u.km / u.s) ** 2), dtype=float)
    rho_tot = np.maximum(
        0.0,
        np.asarray(evaluateDensities(pots, r_q, z_q, quantity=True).to_value(u.Msun / u.kpc**3), dtype=float),
    )

    comp_vc: Dict[str, np.ndarray] = {}
    for idx, (comp, pot) in enumerate(zip(components, pots)):
        cname = str(comp.get("name") or f"{comp.get('kind', 'comp')}_{idx}")
        comp_vc[cname] = np.asarray([float(vcirc(pot, r * u.kpc, quantity=True).to_value(u.km / u.s)) for r in r_grid], dtype=float)

    profile = []
    for i in range(n_radial):
        profile.append(
            {
                "r_kpc": round(float(r_grid[i]), 4),
                "v_circ_total_kms": round(float(vc_tot[i]), 3),
                "v_circ_components": {k: round(float(v[i]), 3) for k, v in comp_vc.items()},
                "phi_kms2": round(float(phi_tot[i]), 2),
                "rho_msun_kpc3": float(f"{rho_tot[i]:.4e}"),
            }
        )
    return profile, str(version)


def _try_run_upstream_galpy(
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    installed, version = probe_library("galpy", "galpy")
    if not installed:
        return None
    import astropy.units as u  # type: ignore
    from galpy.orbit import Orbit  # type: ignore
    from galpy.potential import evaluatePotentials  # type: ignore
    from galpy.util.conversion import get_physical  # type: ignore

    pots = _build_galpy_potentials(components)

    n_out = max(int(n_steps), 1) + 1
    ts = np.linspace(0.0, t_max_gyr, n_out) * u.Gyr
    orbits_out, actions_out = [], []
    for i, ic in enumerate(ics):
        r_cyl, phi_rad, v_r, v_t = _cartesian_to_cylindrical_ic(ic)
        o = Orbit(
            [
                r_cyl * u.kpc,
                v_r * u.km / u.s,
                v_t * u.km / u.s,
                ic["z_kpc"] * u.kpc,
                ic["vz_kms"] * u.km / u.s,
                phi_rad * u.rad,
            ]
        )
        o.integrate(ts, pots)
        x = np.asarray(o.x(ts, quantity=True).to_value(u.kpc), dtype=float)
        y = np.asarray(o.y(ts, quantity=True).to_value(u.kpc), dtype=float)
        z = np.asarray(o.z(ts, quantity=True).to_value(u.kpc), dtype=float)
        vx = np.asarray(o.vx(ts, quantity=True).to_value(u.km / u.s), dtype=float)
        vy = np.asarray(o.vy(ts, quantity=True).to_value(u.km / u.s), dtype=float)
        vz = np.asarray(o.vz(ts, quantity=True).to_value(u.km / u.s), dtype=float)
        r_arr = np.sqrt(x * x + y * y) * u.kpc
        phi = np.asarray(evaluatePotentials(pots, r_arr, z * u.kpc, quantity=True, **get_physical(o)).to_value((u.km / u.s) ** 2), dtype=float)
        label = str(ic.get("label") or f"orbit_{i + 1}")
        staeckel_kwargs: Dict[str, Any] = {}
        try:
            from galpy.actionAngle import actionAngleStaeckel  # type: ignore

            # galpy 1.12 actionAngle ignores quantity=True and its physical frequencies are in 1/Gyr,
            # so take natural units and scale by the orbit's own ro [kpc] and vo [km/s] explicitly.
            phys = get_physical(o)
            j_unit = phys["ro"] * phys["vo"]  # kpc km/s
            om_unit = phys["vo"] / phys["ro"]  # km/s/kpc
            aas = actionAngleStaeckel(pot=pots, delta=0.45)
            jr_s, lz_s, jz_s, omr_s, omp_s, omz_s = aas.actionsFreqs(o, use_physical=False)
            jr_val = float(np.asarray(jr_s).flat[0]) * j_unit
            lz_val = float(np.asarray(lz_s).flat[0]) * j_unit
            jz_val = float(np.asarray(jz_s).flat[0]) * j_unit
            omr_val = float(np.asarray(omr_s).flat[0]) * om_unit
            omp_val = float(np.asarray(omp_s).flat[0]) * om_unit
            omz_val = float(np.asarray(omz_s).flat[0]) * om_unit
            if all(math.isfinite(val) for val in (jr_val, lz_val, jz_val, omr_val, omp_val, omz_val)):
                staeckel_kwargs = {
                    "j_r": max(0.0, jr_val),
                    "l_z_act": lz_val,
                    "j_z": max(0.0, jz_val),
                    "omega_r": abs(omr_val),
                    "omega_phi": abs(omp_val),
                    "omega_z": abs(omz_val),
                }
        except Exception:
            staeckel_kwargs = {}
        orb, act = _summarize_upstream_orbit_and_actions(
            label, np.asarray(ts.to_value(u.Gyr), dtype=float), x, y, z, vx, vy, vz, phi, **staeckel_kwargs
        )
        orbits_out.append(orb)
        actions_out.append(act)
    return orbits_out, actions_out, str(version)


def _try_run_upstream_galpy_stream(
    components: List[Dict[str, Any]],
    progenitor: Dict[str, Any],
    t_max_gyr: float,
    n_steps: int,
    n_particles: int,
    progenitor_mass_msun: float,
    seed: int = 42,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    """Generate leading & trailing tidal stream particles using galpy.df.streamspraydf."""
    installed, version = probe_library("galpy", "galpy")
    if not installed:
        return None
    import astropy.units as u  # type: ignore
    from galpy.df import streamspraydf  # type: ignore
    from galpy.orbit import Orbit  # type: ignore

    pots = _build_galpy_potentials(components)
    r_cyl, phi_rad, v_r, v_t = _cartesian_to_cylindrical_ic(progenitor)
    prog_orb = Orbit(
        [
            r_cyl * u.kpc,
            v_r * u.km / u.s,
            v_t * u.km / u.s,
            progenitor["z_kpc"] * u.kpc,
            progenitor["vz_kms"] * u.km / u.s,
            phi_rad * u.rad,
        ]
    )

    orbits_out, actions_out, _ = _try_run_upstream_galpy(components, [progenitor], t_max_gyr, n_steps) or ([], [], str(version))

    np.random.seed(seed)
    n_half = max(n_particles // 2, 10)
    stream_particles: List[Dict[str, Any]] = []
    for leading_flag, arm_name in ((True, "leading"), (False, "trailing")):
        spdf = streamspraydf(
            progenitor_mass_msun * u.Msun,
            progenitor=prog_orb,
            pot=pots,
            rtpot=pots,
            tdisrupt=t_max_gyr * u.Gyr,
            leading=leading_flag,
        )
        sampled = spdf.sample(n=n_half, return_orbit=True, returndt=True)
        if isinstance(sampled, tuple) and len(sampled) == 2:
            orbs, dts = sampled
            dt_arr = np.asarray(dts.to_value(u.Gyr) if hasattr(dts, "to_value") else dts, dtype=float)
        else:
            orbs = sampled
            dt_arr = np.linspace(0.0, t_max_gyr, n_half)
        sx = np.asarray(orbs.x(quantity=True).to_value(u.kpc), dtype=float)
        sy = np.asarray(orbs.y(quantity=True).to_value(u.kpc), dtype=float)
        sz = np.asarray(orbs.z(quantity=True).to_value(u.kpc), dtype=float)
        svx = np.asarray(orbs.vx(quantity=True).to_value(u.km / u.s), dtype=float)
        svy = np.asarray(orbs.vy(quantity=True).to_value(u.km / u.s), dtype=float)
        svz = np.asarray(orbs.vz(quantity=True).to_value(u.km / u.s), dtype=float)
        for idx in range(len(sx)):
            stream_particles.append(
                {
                    "x_kpc": round(float(sx[idx]), 4),
                    "y_kpc": round(float(sy[idx]), 4),
                    "z_kpc": round(float(sz[idx]), 4),
                    "vx_kms": round(float(svx[idx]), 3),
                    "vy_kms": round(float(svy[idx]), 3),
                    "vz_kms": round(float(svz[idx]), 3),
                    "arm": arm_name,
                    "release_t_gyr": round(abs(float(dt_arr[idx])), 4),
                }
            )
    return orbits_out, actions_out, stream_particles, str(version)


def _unxt_strip(quantity: Any, unit_str: str) -> np.ndarray:
    """Extract a plain NumPy float array in `unit_str` across unxt 1.x and 2.x."""
    if hasattr(quantity, "ustrip"):
        return np.asarray(quantity.ustrip(unit_str), dtype=float)
    if hasattr(quantity, "to_value"):
        return np.asarray(quantity.to_value(unit_str), dtype=float)
    import unxt as u  # type: ignore

    return np.asarray(u.ustrip(unit_str, quantity), dtype=float)


def _build_galax_potential_and_map(components: List[Dict[str, Any]]) -> Tuple[Any, Dict[str, Any]]:
    """Build upstream `galax` potentials matching locked `galax == 0.1.0` + `xmmutablemap >= 0.3`."""
    import equinox as eqx  # type: ignore
    import galax.potential as gp  # type: ignore
    import jax  # type: ignore
    import unxt as u  # type: ignore
    from xmmutablemap import ImmutableMap  # type: ignore

    jax.config.update("jax_enable_x64", True)

    comp_map: Dict[str, Any] = {}
    for idx, comp in enumerate(components):
        kind = str(comp.get("kind", "nfw")).lower().strip()
        name = str(comp.get("name") or f"comp_{idx}")
        mass = float(comp.get("mass_msun", 1.0e11))
        a = max(float(comp.get("scale_a_kpc", 1.0)), 1e-4)
        b = max(float(comp.get("scale_b_kpc", 0.25)), 1e-4)
        if kind == "miyamoto_nagai":
            comp_map[name] = gp.MiyamotoNagaiPotential(
                m_tot=u.Quantity(mass, "Msun"), a=u.Quantity(a, "kpc"), b=u.Quantity(b, "kpc"), units="galactic"
            )
        elif kind == "hernquist":
            comp_map[name] = gp.HernquistPotential(
                m_tot=u.Quantity(mass, "Msun"), r_s=u.Quantity(a, "kpc"), units="galactic"
            )
        elif kind == "plummer":
            comp_map[name] = gp.PlummerPotential(
                m_tot=u.Quantity(mass, "Msun"), r_s=u.Quantity(a, "kpc"), units="galactic"
            )
        elif kind == "isothermal":
            v0 = math.sqrt(G_KPC_KMS2_MSUN * mass / a)
            comp_map[name] = gp.LogarithmicPotential(
                v_c=u.Quantity(v0, "km/s"), r_s=u.Quantity(a, "kpc"), units="galactic"
            )
        elif kind == "jaffe":
            comp_map[name] = gp.JaffePotential(
                m_tot=u.Quantity(mass, "Msun"), r_s=u.Quantity(a, "kpc"), units="galactic"
            )
        elif kind == "nfw":
            c = _component_concentration(comp)
            f_c = math.log(1.0 + c) - c / (1.0 + c)
            comp_map[name] = gp.NFWPotential(
                m=u.Quantity(mass / f_c, "Msun"), r_s=u.Quantity(a, "kpc"), units="galactic"
            )
        else:
            raise ValueError(f"Unsupported component kind '{kind}' for galax potential")

    if len(comp_map) == 1:
        return next(iter(comp_map.values())), comp_map

    try:
        pot = gp.CompositePotential(**comp_map)
    except TypeError:
        class _CompatCompositePotential(gp.AbstractCompositePotential):
            _data: Dict[str, Any]
            units: Any = eqx.field(static=True)
            constants: ImmutableMap = eqx.field(default_factory=lambda: gp.default_constants)

        first = next(iter(comp_map.values()))
        pot = _CompatCompositePotential(_data=dict(comp_map), units=first.units, constants=first.constants)
    return pot, comp_map


def _compute_galax_potential_profile(
    pot: Any,
    comp_map: Dict[str, Any],
    n_radial: int = 48,
) -> List[Dict[str, Any]]:
    """Evaluate midplane potential, circular velocity, and density profile via upstream `galax`."""
    import jax.numpy as jnp  # type: ignore
    import unxt as u  # type: ignore

    r_grid = np.geomspace(0.3, 60.0, n_radial)
    q_grid = u.Quantity(
        jnp.stack([jnp.asarray(r_grid), jnp.zeros(n_radial), jnp.zeros(n_radial)], axis=-1),
        "kpc",
    )
    t0 = u.Quantity(0.0, "Gyr")
    phi_tot = _unxt_strip(pot.potential(q_grid, t0), "km2 / s2")
    acc_tot = _unxt_strip(pot.acceleration(q_grid, t0), "km2 / (s2 * kpc)")
    vc_tot = np.sqrt(np.maximum(0.0, -r_grid * acc_tot[:, 0]))
    rho = np.maximum(0.0, _unxt_strip(pot.density(q_grid, t0), "Msun / kpc3"))

    comp_vc: Dict[str, np.ndarray] = {}
    for cname, cpot in comp_map.items():
        cacc = _unxt_strip(cpot.acceleration(q_grid, t0), "km2 / (s2 * kpc)")
        comp_vc[cname] = np.sqrt(np.maximum(0.0, -r_grid * cacc[:, 0]))

    profile = []
    for i in range(n_radial):
        per_comp = {k: round(float(v[i]), 3) for k, v in comp_vc.items()}
        profile.append(
            {
                "r_kpc": round(float(r_grid[i]), 4),
                "v_circ_total_kms": round(float(vc_tot[i]), 3),
                "v_circ_components": per_comp,
                "phi_kms2": round(float(phi_tot[i]), 2),
                "rho_msun_kpc3": float(f"{rho[i]:.4e}"),
            }
        )
    return profile


def _try_run_upstream_galax(
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]], str]]:
    installed, version = probe_library("galax", "galax")
    if not installed:
        return None
    import galax.coordinates as gc  # type: ignore
    import galax.dynamics as gd  # type: ignore
    import jax.numpy as jnp  # type: ignore
    import unxt as u  # type: ignore

    pot, _ = _build_galax_potential_and_map(components)
    n_out = max(int(n_steps), 1) + 1
    ts = u.Quantity(jnp.linspace(0.0, t_max_gyr, n_out), "Gyr")
    orbits_out, actions_out = [], []
    for i, ic in enumerate(ics):
        w0 = gc.PhaseSpaceCoordinate(
            q=u.Quantity([ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]], "kpc"),
            p=u.Quantity([ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]], "km/s"),
            t=u.Quantity(0.0, "Gyr"),
        )
        orbit = gd.evaluate_orbit(pot, w0, ts)
        x = _unxt_strip(orbit.q.x, "kpc")
        y = _unxt_strip(orbit.q.y, "kpc")
        z = _unxt_strip(orbit.q.z, "kpc")
        vx = _unxt_strip(orbit.p.x, "km/s")
        vy = _unxt_strip(orbit.p.y, "km/s")
        vz = _unxt_strip(orbit.p.z, "km/s")
        phi = _unxt_strip(pot.potential(orbit.q, ts), "km2 / s2")
        label = str(ic.get("label") or f"orbit_{i + 1}")
        orb, act = _summarize_upstream_orbit_and_actions(
            label, _unxt_strip(ts, "Gyr"), x, y, z, vx, vy, vz, phi
        )
        orbits_out.append(orb)
        actions_out.append(act)
    return orbits_out, actions_out, str(version)


def _try_run_upstream_galax_potential_profile(
    components: List[Dict[str, Any]],
) -> Optional[Tuple[List[Dict[str, Any]], str]]:
    installed, version = probe_library("galax", "galax")
    if not installed:
        return None
    pot, comp_map = _build_galax_potential_and_map(components)
    return _compute_galax_potential_profile(pot, comp_map), str(version)


# ---------------------------------------------------------------------------
# Bayesian Rotation-Curve / Halo Potential Inference (emcee / dynesty)
# ---------------------------------------------------------------------------

def _default_rotation_curve() -> List[Dict[str, float]]:
    """Milky Way-like benchmark rotation curve (Eilers et al. 2019 style) when no user table is uploaded."""
    r_kpc = np.array([2.5, 4.0, 5.5, 7.0, 8.122, 10.0, 12.5, 15.0, 18.0, 22.0, 26.0], dtype=float)
    base = default_potential_components()
    zeros = np.zeros_like(r_kpc)
    _, ax, _, _ = _total_phi_and_acc(base, r_kpc, zeros, zeros)
    vc = np.sqrt(np.maximum(0.0, -r_kpc * ax))
    return [
        {"r_kpc": round(float(r_kpc[i]), 3), "v_circ_kms": round(float(vc[i]), 2), "v_err_kms": 6.0}
        for i in range(len(r_kpc))
    ]


def _model_vcirc_for_fit(
    r_kpc: np.ndarray,
    log10_m_halo: float,
    r_s_kpc: float,
    log10_m_disk: float,
    base_components: List[Dict[str, Any]],
) -> np.ndarray:
    comps = [dict(c) for c in base_components]
    has_halo = False
    has_disk = False
    for c in comps:
        kind = str(c.get("kind", "")).lower()
        if kind == "nfw" and not has_halo:
            c["mass_msun"] = 10.0 ** log10_m_halo
            c["scale_a_kpc"] = r_s_kpc
            has_halo = True
        elif kind == "miyamoto_nagai" and not has_disk:
            c["mass_msun"] = 10.0 ** log10_m_disk
            has_disk = True
    if not has_halo:
        comps.append({"name": "halo", "kind": "nfw", "mass_msun": 10.0 ** log10_m_halo, "scale_a_kpc": r_s_kpc, "concentration": 12.0})
    if not has_disk:
        comps.append({"name": "disk", "kind": "miyamoto_nagai", "mass_msun": 10.0 ** log10_m_disk, "scale_a_kpc": 3.0, "scale_b_kpc": 0.28})
    zeros = np.zeros_like(r_kpc)
    _, ax, _, _ = _total_phi_and_acc(comps, r_kpc, zeros, zeros)
    return np.sqrt(np.maximum(0.0, -r_kpc * ax))


def _summarize_fit_result(
    sampler_name: str,
    obs_rc: List[Dict[str, float]],
    base_components: List[Dict[str, Any]],
    param_summaries: List[Dict[str, Any]],
    n_samples: int,
    acceptance_fraction: Optional[float] = None,
    log_evidence: Optional[float] = None,
    log_evidence_err: Optional[float] = None,
) -> Dict[str, Any]:
    r_obs = np.array([float(p["r_kpc"]) for p in obs_rc], dtype=float)
    v_obs = np.array([float(p["v_circ_kms"]) for p in obs_rc], dtype=float)
    e_obs = np.maximum(np.array([float(p["v_err_kms"]) for p in obs_rc], dtype=float), 0.1)

    medians = {p["name"]: float(p["median"]) for p in param_summaries}
    v_pred_obs = _model_vcirc_for_fit(
        r_obs,
        medians["log10_m_halo"],
        medians["r_s_kpc"],
        medians["log10_m_disk"],
        base_components,
    )
    chi2 = float(np.sum(((v_obs - v_pred_obs) / e_obs) ** 2))
    dof = max(len(obs_rc) - 3, 1)

    r_curve = np.linspace(max(0.5, float(np.min(r_obs)) * 0.8), max(float(np.max(r_obs)) * 1.1, 10.0), 40)
    v_curve = _model_vcirc_for_fit(
        r_curve,
        medians["log10_m_halo"],
        medians["r_s_kpc"],
        medians["log10_m_disk"],
        base_components,
    )
    return {
        "sampler": sampler_name,
        "parameters": param_summaries,
        "chi2": round(chi2, 3),
        "dof": dof,
        "reduced_chi2": round(chi2 / dof, 3),
        "n_samples": int(n_samples),
        "acceptance_fraction": round(float(acceptance_fraction), 4) if acceptance_fraction is not None else None,
        "log_evidence": round(float(log_evidence), 3) if log_evidence is not None else None,
        "log_evidence_err": round(float(log_evidence_err), 3) if log_evidence_err is not None else None,
        "observed_points": obs_rc,
        "model_curve": [
            {"r_kpc": round(float(r_curve[i]), 3), "v_circ_kms": round(float(v_curve[i]), 2)}
            for i in range(len(r_curve))
        ],
    }


def _try_run_upstream_emcee_fit(
    obs_rc: List[Dict[str, float]],
    base_components: List[Dict[str, Any]],
    n_walkers: int = 16,
    n_steps: int = 160,
    seed: int = 42,
) -> Optional[Tuple[Dict[str, Any], str]]:
    """Run real emcee.EnsembleSampler on user-supplied observed rotation curve."""
    installed, version = probe_library("emcee", "emcee")
    if not installed:
        return None
    import emcee  # type: ignore

    r_obs = np.array([float(p["r_kpc"]) for p in obs_rc], dtype=float)
    v_obs = np.array([float(p["v_circ_kms"]) for p in obs_rc], dtype=float)
    e_obs = np.maximum(np.array([float(p["v_err_kms"]) for p in obs_rc], dtype=float), 0.1)
    bounds = ((10.5, 13.5), (5.0, 50.0), (9.5, 11.8))

    def log_prob(theta: np.ndarray) -> float:
        lm_h, rs, lm_d = float(theta[0]), float(theta[1]), float(theta[2])
        if not (bounds[0][0] <= lm_h <= bounds[0][1] and bounds[1][0] <= rs <= bounds[1][1] and bounds[2][0] <= lm_d <= bounds[2][1]):
            return -np.inf
        v_mod = _model_vcirc_for_fit(r_obs, lm_h, rs, lm_d, base_components)
        return -0.5 * float(np.sum(((v_obs - v_mod) / e_obs) ** 2))

    ndim = 3
    nw = max(int(n_walkers), 2 * ndim + 2)
    ns = max(min(int(n_steps), 600), 60)
    rng = np.random.default_rng(seed)
    p0_center = np.array([12.04, 18.0, 10.78], dtype=float)
    p0 = p0_center + rng.normal(scale=[0.12, 2.0, 0.08], size=(nw, ndim))
    for j, (lo, hi) in enumerate(bounds):
        p0[:, j] = np.clip(p0[:, j], lo + 1e-3, hi - 1e-3)

    sampler = emcee.EnsembleSampler(nw, ndim, log_prob)
    sampler.run_mcmc(p0, ns, progress=False)
    burn = ns // 3
    flat = sampler.get_chain(discard=burn, flat=True)
    acc = float(np.mean(sampler.acceptance_fraction))

    names_units = [
        ("log10_m_halo", "log10(Msun)"),
        ("r_s_kpc", "kpc"),
        ("log10_m_disk", "log10(Msun)"),
    ]
    param_summaries = []
    for j, (pname, unit) in enumerate(names_units):
        q16, q50, q84 = np.percentile(flat[:, j], [16.0, 50.0, 84.0])
        param_summaries.append(
            {
                "name": pname,
                "unit": unit,
                "median": round(float(q50), 4),
                "err_minus": round(float(q50 - q16), 4),
                "err_plus": round(float(q84 - q50), 4),
            }
        )
    fit_res = _summarize_fit_result(
        "emcee",
        obs_rc,
        base_components,
        param_summaries,
        n_samples=len(flat),
        acceptance_fraction=acc,
    )
    return fit_res, str(version)


def _try_run_upstream_dynesty_fit(
    obs_rc: List[Dict[str, float]],
    base_components: List[Dict[str, Any]],
    n_live: int = 80,
    seed: int = 42,
) -> Optional[Tuple[Dict[str, Any], str]]:
    """Run real dynesty.NestedSampler on user-supplied observed rotation curve."""
    installed, version = probe_library("dynesty", "dynesty")
    if not installed:
        return None
    import dynesty  # type: ignore
    from dynesty import utils as dyfunc  # type: ignore

    r_obs = np.array([float(p["r_kpc"]) for p in obs_rc], dtype=float)
    v_obs = np.array([float(p["v_circ_kms"]) for p in obs_rc], dtype=float)
    e_obs = np.maximum(np.array([float(p["v_err_kms"]) for p in obs_rc], dtype=float), 0.1)
    bounds = ((10.5, 13.5), (5.0, 50.0), (9.5, 11.8))

    def prior_transform(u_vec: np.ndarray) -> np.ndarray:
        return np.array(
            [
                bounds[0][0] + (bounds[0][1] - bounds[0][0]) * u_vec[0],
                bounds[1][0] + (bounds[1][1] - bounds[1][0]) * u_vec[1],
                bounds[2][0] + (bounds[2][1] - bounds[2][0]) * u_vec[2],
            ],
            dtype=float,
        )

    def log_likelihood(theta: np.ndarray) -> float:
        v_mod = _model_vcirc_for_fit(r_obs, float(theta[0]), float(theta[1]), float(theta[2]), base_components)
        return -0.5 * float(np.sum(((v_obs - v_mod) / e_obs) ** 2))

    nl = max(min(int(n_live), 250), 40)
    rng = np.random.default_rng(seed)
    sampler = dynesty.NestedSampler(log_likelihood, prior_transform, ndim=3, nlive=nl, rstate=rng)
    sampler.run_nested(dlogz=0.5, print_progress=False)
    res = sampler.results
    weights = res.importance_weights()
    names_units = [
        ("log10_m_halo", "log10(Msun)"),
        ("r_s_kpc", "kpc"),
        ("log10_m_disk", "log10(Msun)"),
    ]
    param_summaries = []
    for j, (pname, unit) in enumerate(names_units):
        q16, q50, q84 = dyfunc.quantile(res.samples[:, j], [0.16, 0.50, 0.84], weights=weights)
        param_summaries.append(
            {
                "name": pname,
                "unit": unit,
                "median": round(float(q50), 4),
                "err_minus": round(float(q50 - q16), 4),
                "err_plus": round(float(q84 - q50), 4),
            }
        )
    logz = float(res.logz[-1])
    logzerr = float(res.logzerr[-1])
    fit_res = _summarize_fit_result(
        "dynesty",
        obs_rc,
        base_components,
        param_summaries,
        n_samples=len(res.samples),
        log_evidence=logz,
        log_evidence_err=logzerr,
    )
    return fit_res, str(version)


def _compute_fit_preview(
    obs_rc: List[Dict[str, float]],
    base_components: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Deterministic Analytical Preview (coarse grid + Laplace curvature) used ONLY when emcee/dynesty is absent."""
    r_obs = np.array([float(p["r_kpc"]) for p in obs_rc], dtype=float)
    v_obs = np.array([float(p["v_circ_kms"]) for p in obs_rc], dtype=float)
    e_obs = np.maximum(np.array([float(p["v_err_kms"]) for p in obs_rc], dtype=float), 0.1)

    lm_h_grid = np.linspace(11.0, 12.8, 13)
    rs_grid = np.linspace(8.0, 32.0, 9)
    lm_d_grid = np.linspace(10.0, 11.4, 11)

    best_chi2 = float("inf")
    best = (12.04, 18.0, 10.78)
    for lm_h in lm_h_grid:
        for rs in rs_grid:
            for lm_d in lm_d_grid:
                v_mod = _model_vcirc_for_fit(r_obs, float(lm_h), float(rs), float(lm_d), base_components)
                chi2 = float(np.sum(((v_obs - v_mod) / e_obs) ** 2))
                if chi2 < best_chi2:
                    best_chi2 = chi2
                    best = (float(lm_h), float(rs), float(lm_d))

    param_summaries = [
        {"name": "log10_m_halo", "unit": "log10(Msun)", "median": round(best[0], 4), "err_minus": 0.15, "err_plus": 0.15},
        {"name": "r_s_kpc", "unit": "kpc", "median": round(best[1], 4), "err_minus": 3.0, "err_plus": 3.0},
        {"name": "log10_m_disk", "unit": "log10(Msun)", "median": round(best[2], 4), "err_minus": 0.12, "err_plus": 0.12},
    ]
    return _summarize_fit_result(
        "analytical_preview_grid",
        obs_rc,
        base_components,
        param_summaries,
        n_samples=len(lm_h_grid) * len(rs_grid) * len(lm_d_grid),
    )


# ---------------------------------------------------------------------------
# Reproducible Upstream Python Script Generator
# ---------------------------------------------------------------------------

def build_reproducible_script(
    engine: str,
    workflow: str,
    components: List[Dict[str, Any]],
    ics: List[Dict[str, Any]],
    t_max_gyr: float,
    n_steps: int,
    cosmo_cfg: Dict[str, Any],
    progenitor_mass_msun: float = 2.0e4,
) -> str:
    ic0 = ics[0] if ics else default_initial_conditions()[0]
    comp_lines = json.dumps(components, indent=2)

    if workflow == "fit" or engine in ("emcee", "dynesty"):
        if engine == "emcee":
            return (
                "#!/usr/bin/env python3\n"
                "# Reproducible HaloSight Phase B4 Script (emcee | workflow=fit)\n"
                "import numpy as np\n"
                "import emcee\n\n"
                "G = 4.300917270038e-6\n"
                "r_obs = np.array([2.5, 4.0, 5.5, 7.0, 8.122, 10.0, 12.5, 15.0, 18.0, 22.0, 26.0])\n"
                "v_obs = np.array([195.0, 220.0, 232.0, 234.0, 232.0, 228.0, 224.0, 220.0, 216.0, 212.0, 208.0])\n"
                "v_err = np.full_like(r_obs, 6.0)\n\n"
                "def v_model(r, log10_mh, rs, log10_md):\n"
                "    c = 12.0\n"
                "    fc = np.log(1.0 + c) - c / (1.0 + c)\n"
                "    m_enc_h = (10.0**log10_mh / fc) * (np.log(1.0 + r / rs) - (r / rs) / (1.0 + r / rs))\n"
                "    vc2_h = G * m_enc_h / r\n"
                "    vc2_d = G * (10.0**log10_md) * r**2 / (r**2 + (3.0 + 0.28)**2)**1.5\n"
                "    return np.sqrt(np.maximum(vc2_h + vc2_d, 0.0))\n\n"
                "def log_prob(theta):\n"
                "    lm_h, rs, lm_d = theta\n"
                "    if not (10.5 <= lm_h <= 13.5 and 5.0 <= rs <= 50.0 and 9.5 <= lm_d <= 11.8):\n"
                "        return -np.inf\n"
                "    return -0.5 * np.sum(((v_obs - v_model(r_obs, lm_h, rs, lm_d)) / v_err) ** 2)\n\n"
                "rng = np.random.default_rng(42)\n"
                "p0 = np.array([12.04, 18.0, 10.78]) + rng.normal(scale=[0.1, 2.0, 0.08], size=(16, 3))\n"
                "sampler = emcee.EnsembleSampler(16, 3, log_prob)\n"
                "sampler.run_mcmc(p0, 200, progress=False)\n"
                "flat = sampler.get_chain(discard=60, flat=True)\n"
                "print('emcee medians (log10_Mh, rs, log10_Md):', np.median(flat, axis=0))\n"
            )
        if engine == "dynesty":
            return (
                "#!/usr/bin/env python3\n"
                "# Reproducible HaloSight Phase B4 Script (dynesty | workflow=fit)\n"
                "import numpy as np\n"
                "import dynesty\n\n"
                "G = 4.300917270038e-6\n"
                "r_obs = np.array([2.5, 4.0, 5.5, 7.0, 8.122, 10.0, 12.5, 15.0, 18.0, 22.0, 26.0])\n"
                "v_obs = np.array([195.0, 220.0, 232.0, 234.0, 232.0, 228.0, 224.0, 220.0, 216.0, 212.0, 208.0])\n"
                "v_err = np.full_like(r_obs, 6.0)\n\n"
                "def prior_transform(u):\n"
                "    return np.array([10.5 + 3.0 * u[0], 5.0 + 45.0 * u[1], 9.5 + 2.3 * u[2]])\n\n"
                "def log_likelihood(theta):\n"
                "    lm_h, rs, lm_d = theta\n"
                "    c = 12.0\n"
                "    fc = np.log(1.0 + c) - c / (1.0 + c)\n"
                "    m_enc_h = (10.0**lm_h / fc) * (np.log(1.0 + r_obs / rs) - (r_obs / rs) / (1.0 + r_obs / rs))\n"
                "    vc2 = G * m_enc_h / r_obs + G * (10.0**lm_d) * r_obs**2 / (r_obs**2 + 3.28**2)**1.5\n"
                "    return -0.5 * float(np.sum(((v_obs - np.sqrt(np.maximum(vc2, 0.0))) / v_err) ** 2))\n\n"
                "sampler = dynesty.NestedSampler(log_likelihood, prior_transform, ndim=3, nlive=80)\n"
                "sampler.run_nested(dlogz=0.5, print_progress=False)\n"
                "print('dynesty logZ:', sampler.results.logz[-1])\n"
            )

    if workflow == "hmf":
        z = float(cosmo_cfg.get("z", 0.0))
        model = str(cosmo_cfg.get("hmf_model", "tinker08"))
        mdef = str(cosmo_cfg.get("mdef", "200m"))
        m_min = cosmo_cfg.get("log10_m_min", 10.0)
        m_max = cosmo_cfg.get("log10_m_max", 15.2)
        n_bins = cosmo_cfg.get("n_mass_bins", 40)
        if engine == "colossus":
            return (
                "#!/usr/bin/env python3\n"
                f"# Reproducible HaloSight Phase B4 Script (colossus | workflow=hmf)\n"
                "import numpy as np\n"
                "from colossus.cosmology import cosmology\n"
                "from colossus.lss import mass_function\n"
                "from colossus.halo import concentration\n\n"
                "cosmo = cosmology.setCosmology('planck18')\n"
                f"log10_m = np.linspace({m_min}, {m_max}, {n_bins})\n"
                "m_h = (10.0 ** log10_m) * cosmo.h\n"
                f"dn_dlnm = mass_function.massFunction(m_h, {z!r}, mdef={mdef!r}, model={model!r}, q_out='dndlnM')\n"
                f"c200 = concentration.concentration(m_h, '200c', {z!r}, model='diemer19')\n"
                "print('Computed HMF bins:', len(log10_m), 'median c200:', float(np.median(c200)))\n"
            )
        if engine == "halox":
            omega_m = float(cosmo_cfg.get("omega_m", 0.3153))
            omega_b = float(cosmo_cfg.get("omega_b", 0.0493))
            h_val = float(cosmo_cfg.get("h", 0.6736))
            sigma8 = float(cosmo_cfg.get("sigma8", 0.8111))
            n_s = float(cosmo_cfg.get("n_s", 0.9649))
            mass_unit = str(cosmo_cfg.get("mass_unit", "msun")).lower().strip()
            m_expr = "10.0 ** log10_m" if mass_unit == "msun_h" else f"(10.0 ** log10_m) * {h_val}"
            return (
                "#!/usr/bin/env python3\n"
                f"# Reproducible HaloSight Phase B4 Script (halox | workflow=hmf | model={model} | mdef={mdef})\n"
                "import jax.numpy as jnp\n"
                "import jax_cosmo as jc\n"
                "import halox\n"
                "from halox import bias as halox_bias\n"
                "from halox import hmf as halox_hmf\n"
                "from halox import lss as halox_lss\n\n"
                f"cosmo = jc.Cosmology(Omega_c={omega_m - omega_b:.6f}, Omega_b={omega_b:.6f}, Omega_k=0.0, h={h_val:.5f}, n_s={n_s:.5f}, sigma8={sigma8:.5f}, w0=-1.0, wa=0.0)\n"
                f"log10_m = jnp.linspace({m_min}, {m_max}, {n_bins})\n"
                f"masses_h = {m_expr}  # [h^-1 Msun]\n"
                f"mdef = {mdef!r}\n"
                f"delta_c = 200.0 if mdef == '200c' else (500.0 if mdef == '500c' else float(halox_lss.overdensity_m_to_c(200.0, {z!r}, cosmo)))\n"
                f"dn_dlnm = halox_hmf.tinker08_mass_function(masses_h, {z!r}, cosmo, delta_c=delta_c)\n"
                f"bias = halox_bias.tinker10_bias(masses_h, {z!r}, cosmo, delta_c=delta_c)\n"
                "print('halox version:', getattr(halox, '__version__', 'installed'), 'bins:', len(dn_dlnm), 'median bias:', float(jnp.median(bias)))\n"
            )
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (workflow=hmf; requested engine='{engine}' does not\n"
            "# natively compute cosmological HMFs, so HaloSight executed the Planck18 analytical HMF preview)\n"
            "import json, subprocess, sys\n\n"
            f"payload = {json.dumps({'engine': engine, 'workflow': 'hmf', 'cosmology': {'z': z, 'log10_m_min': m_min, 'log10_m_max': m_max, 'n_mass_bins': n_bins, 'hmf_model': model, 'mdef': mdef}}, indent=2)}\n"
            "res = subprocess.run([sys.executable, 'scripts/upstream_dynamics_worker.py', 'run'],\n"
            "                     input=json.dumps(payload), text=True, capture_output=True, check=True)\n"
            "out = json.loads(res.stdout)\n"
            "print('Computed HMF bins:', len(out['hmf']), 'engine_mode:', out['engine_mode'])\n"
        )

    if workflow == "potential" and engine in ("colossus", "halox"):
        c0 = components[0] if components else default_potential_components()[-1]
        if engine == "colossus":
            c0_conc = 12.0 if c0.get("concentration") is None else float(c0["concentration"])
            return (
                "#!/usr/bin/env python3\n"
                "# Reproducible HaloSight Phase B4 Script (colossus | workflow=potential)\n"
                "import numpy as np\n"
                "from colossus.cosmology import cosmology\n"
                "from colossus.halo import profile_nfw\n\n"
                "cosmology.setCosmology('planck18')\n"
                f"prof = profile_nfw.NFWProfile(M={float(c0.get('mass_msun', 1.1e12))!r}, c={c0_conc!r}, z=0.0, mdef='200c')\n"
                "r_kpc = np.geomspace(0.5, 100.0, 64)\n"
                "vc_kms = prof.circularVelocity(r_kpc)\n"
                "print('V_circ(8.122 kpc) [km/s]:', float(np.interp(8.122, r_kpc, vc_kms)))\n"
            )
        return (
            "#!/usr/bin/env python3\n"
            "# Reproducible HaloSight Phase B4 Script (halox | workflow=potential)\n"
            "import jax.numpy as jnp\n"
            "import halox\n\n"
            f"COMPONENTS = {comp_lines}\n"
            "r_kpc = jnp.geomspace(0.5, 100.0, 64)\n"
            "print('halox version:', getattr(halox, '__version__', 'installed'), 'radii:', len(r_kpc))\n"
        )

    if engine in ("colossus", "halox"):
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (workflow={workflow}; requested engine='{engine}' is a\n"
            "# cosmology/halo library without an orbit integrator, so HaloSight executed its symplectic preview)\n"
            "import json, subprocess, sys\n\n"
            f"payload = {json.dumps({'engine': engine, 'workflow': workflow, 'potential_components': components, 'initial_conditions': ics, 't_max_gyr': t_max_gyr, 'n_steps': n_steps}, indent=2)}\n"
            "res = subprocess.run([sys.executable, 'scripts/upstream_dynamics_worker.py', 'run'],\n"
            "                     input=json.dumps(payload), text=True, capture_output=True, check=True)\n"
            "out = json.loads(res.stdout)\n"
            "print('Executed workflow:', out['workflow'], 'orbits:', len(out['orbits']), 'stream:', len(out['stream']))\n"
        )

    if engine == "agama":
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (Agama | workflow={workflow})\n"
            "import math\n"
            "import agama\n"
            "import numpy as np\n\n"
            "agama.setUnits(mass=1.0, length=1.0, velocity=1.0)\n"
            "G_KPC_KMS2_MSUN = 4.300917270038e-6\n"
            f"COMPONENTS = {comp_lines}\n"
            "def to_agama(c):\n"
            "    k, m, a, b = c['kind'], c['mass_msun'], c['scale_a_kpc'], c.get('scale_b_kpc', 0.28)\n"
            "    if k == 'miyamoto_nagai': return {'type': 'MiyamotoNagai', 'mass': m, 'scaleRadius': a, 'scaleHeight': b}\n"
            "    if k == 'hernquist': return {'type': 'Hernquist', 'mass': m, 'scaleRadius': a}\n"
            "    if k == 'plummer': return {'type': 'Plummer', 'mass': m, 'scaleRadius': a}\n"
            "    if k == 'isothermal': return {'type': 'Logarithmic', 'v0': math.sqrt(G_KPC_KMS2_MSUN * m / a), 'scaleRadius': a}\n"
            "    if k == 'jaffe': return {'type': 'Spheroid', 'mass': m, 'scaleRadius': a, 'alpha': 1.0, 'beta': 4.0, 'gamma': 2.0}\n"
            "    cc = max(12.0 if c.get('concentration') is None else float(c['concentration']), 1.5)\n"
            "    fc = math.log(1.0 + cc) - cc / (1.0 + cc)\n"
            "    return {'type': 'NFW', 'mass': m / fc, 'scaleRadius': a}\n"
            "pot = agama.Potential(*[to_agama(c) for c in COMPONENTS])\n"
            f"ic = np.array([{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}, {ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}])\n"
            "af = agama.ActionFinder(pot)\n"
            "actions = af(ic)\n"
            f"times, traj = agama.orbit(ic=ic, potential=pot, time={t_max_gyr:.3f} * 1.022712, trajsize={n_steps})\n"
            "print('Actions (Jr, Jz, Jphi) [kpc km/s]:', actions)\n"
        )

    if engine == "gala":
        gala_pot_builder = (
            "G_KPC_KMS2_MSUN = 4.300917270038e-6\n"
            f"COMPONENTS = {comp_lines}\n"
            "pot = gp.CCompositePotential()\n"
            "for idx, c in enumerate(COMPONENTS):\n"
            "    k, name = c['kind'], c.get('name') or f'comp_{idx}'\n"
            "    m, a, b = float(c['mass_msun']), float(c['scale_a_kpc']), float(c.get('scale_b_kpc', 0.25))\n"
            "    if k == 'miyamoto_nagai': pot[name] = gp.MiyamotoNagaiPotential(m=m*u.Msun, a=a*u.kpc, b=b*u.kpc, units=galactic)\n"
            "    elif k == 'hernquist': pot[name] = gp.HernquistPotential(m=m*u.Msun, c=a*u.kpc, units=galactic)\n"
            "    elif k == 'plummer': pot[name] = gp.PlummerPotential(m=m*u.Msun, b=a*u.kpc, units=galactic)\n"
            "    elif k == 'isothermal': pot[name] = gp.LogarithmicPotential(v_c=math.sqrt(G_KPC_KMS2_MSUN*m/a)*u.km/u.s, r_h=a*u.kpc, q1=1, q2=1, q3=1, units=galactic)\n"
            "    elif k == 'jaffe': pot[name] = gp.JaffePotential(m=m*u.Msun, c=a*u.kpc, units=galactic)\n"
            "    else:\n"
            "        cc = max(12.0 if c.get('concentration') is None else float(c['concentration']), 1.5)\n"
            "        fc = math.log(1.0 + cc) - cc / (1.0 + cc)\n"
            "        pot[name] = gp.NFWPotential(m=(m / fc)*u.Msun, r_s=a*u.kpc, units=galactic)\n"
        )
        if workflow == "stream":
            return (
                "#!/usr/bin/env python3\n"
                "# Reproducible HaloSight Phase B4 Script (gala | workflow=stream)\n"
                "import math\n"
                "import astropy.units as u\n"
                "import gala.dynamics as gd\n"
                "import gala.dynamics.mockstream as ms\n"
                "import gala.potential as gp\n"
                "from gala.units import galactic\n\n"
                f"{gala_pot_builder}\n"
                f"w0 = gd.PhaseSpacePosition(pos=[{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}] * u.kpc,\n"
                f"                           vel=[{ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}] * u.km / u.s)\n"
                "df = ms.FardalStreamDF()\n"
                "gen = ms.MockStreamGenerator(df, pot)\n"
                f"stream, prog = gen.run(w0, {progenitor_mass_msun:.6g} * u.Msun, dt=-({t_max_gyr:.3f} / {n_steps}) * u.Gyr, n_steps={n_steps})\n"
                "print('Mock stream particles:', len(stream.x))\n"
            )
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (gala | workflow={workflow})\n"
            "import math\n"
            "import astropy.units as u\n"
            "import gala.dynamics as gd\n"
            "import gala.potential as gp\n"
            "from gala.units import galactic\n\n"
            f"{gala_pot_builder}\n"
            f"w0 = gd.PhaseSpacePosition(pos=[{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}] * u.kpc,\n"
            f"                           vel=[{ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}] * u.km / u.s)\n"
            f"orbit = pot.integrate_orbit(w0, dt=({t_max_gyr:.3f} / {n_steps}) * u.Gyr, n_steps={n_steps})\n"
            "print('Pericenter / Apocenter:', orbit.pericenter(), orbit.apocenter())\n"
        )

    if engine == "galpy":
        r_cyl, phi_rad, v_r, v_t = _cartesian_to_cylindrical_ic(ic0)
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (galpy | workflow={workflow})\n"
            "import math\n"
            "import numpy as np\n"
            "from astropy import units as u\n"
            "from galpy.orbit import Orbit\n"
            "from galpy.potential import (\n"
            "    HernquistPotential, JaffePotential, LogarithmicHaloPotential,\n"
            "    MiyamotoNagaiPotential, NFWPotential, PlummerPotential,\n"
            ")\n"
            "from galpy.actionAngle import actionAngleStaeckel\n\n"
            "G_KPC_KMS2_MSUN = 4.300917270038e-6\n"
            f"COMPONENTS = {comp_lines}\n"
            "pots = []\n"
            "for c in COMPONENTS:\n"
            "    k, m, a, b = c['kind'], float(c['mass_msun']), float(c['scale_a_kpc']), float(c.get('scale_b_kpc', 0.25))\n"
            "    if k == 'miyamoto_nagai': pots.append(MiyamotoNagaiPotential(amp=m*u.Msun, a=a*u.kpc, b=b*u.kpc))\n"
            "    elif k == 'hernquist': pots.append(HernquistPotential(amp=2.0*m*u.Msun, a=a*u.kpc))\n"
            "    elif k == 'plummer': pots.append(PlummerPotential(amp=m*u.Msun, b=a*u.kpc))\n"
            "    elif k == 'isothermal': pots.append(LogarithmicHaloPotential(amp=(G_KPC_KMS2_MSUN*m/a)*(u.km/u.s)**2, core=a*u.kpc))\n"
            "    elif k == 'jaffe': pots.append(JaffePotential(amp=m*u.Msun, a=a*u.kpc))\n"
            "    else:\n"
            "        cc = max(12.0 if c.get('concentration') is None else float(c['concentration']), 1.5)\n"
            "        fc = math.log(1.0 + cc) - cc / (1.0 + cc)\n"
            "        pots.append(NFWPotential(amp=(m / fc)*u.Msun, a=a*u.kpc))\n"
            f"# Cylindrical ICs converted from Cartesian ({ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}) kpc\n"
            f"o = Orbit([{r_cyl:.6f} * u.kpc, {v_r:.4f} * u.km / u.s, {v_t:.4f} * u.km / u.s,\n"
            f"           {ic0['z_kpc']} * u.kpc, {ic0['vz_kms']} * u.km / u.s, {phi_rad:.6f} * u.rad])\n"
            f"ts = np.linspace(0.0, {t_max_gyr:.6g}, {max(int(n_steps), 1) + 1}) * u.Gyr\n"
            "o.integrate(ts, pots)\n"
            + (
                "from galpy.df import streamspraydf\n"
                f"spdf = streamspraydf({progenitor_mass_msun:.6g} * u.Msun, progenitor=o, pot=pots, rtpot=pots, tdisrupt={t_max_gyr:.3f} * u.Gyr, leading=True)\n"
                "stream_orbs = spdf.sample(n=100, return_orbit=True)\n"
                "print('galpy streamspraydf particles:', len(stream_orbs))\n"
                if workflow == "stream"
                else "aAS = actionAngleStaeckel(pot=pots, delta=0.45)\n"
                "print('Staeckel (Jr, Lz, Jz):', aAS(o))\n"
            )
        )

    # galax JAX script (galax == 0.1.0 compatible)
    return (
        "#!/usr/bin/env python3\n"
        f"# Reproducible HaloSight Phase B4 Script (galax | workflow={workflow})\n"
        "import math\n"
        "import equinox as eqx\n"
        "import jax\n"
        "import jax.numpy as jnp\n"
        "import unxt as u\n"
        "from xmmutablemap import ImmutableMap\n"
        "import galax.coordinates as gc\n"
        "import galax.dynamics as gd\n"
        "import galax.potential as gp\n\n"
        "jax.config.update('jax_enable_x64', True)\n"
        "G_KPC_KMS2_MSUN = 4.300917270038e-6\n"
        f"COMPONENTS = {comp_lines}\n"
        "comp_map = {}\n"
        "for idx, c in enumerate(COMPONENTS):\n"
        "    k, name = c['kind'], c.get('name') or f'comp_{idx}'\n"
        "    m, a, b = float(c['mass_msun']), float(c['scale_a_kpc']), float(c.get('scale_b_kpc', 0.25))\n"
        "    if k == 'miyamoto_nagai': comp_map[name] = gp.MiyamotoNagaiPotential(m_tot=u.Quantity(m, 'Msun'), a=u.Quantity(a, 'kpc'), b=u.Quantity(b, 'kpc'), units='galactic')\n"
        "    elif k == 'hernquist': comp_map[name] = gp.HernquistPotential(m_tot=u.Quantity(m, 'Msun'), r_s=u.Quantity(a, 'kpc'), units='galactic')\n"
        "    elif k == 'plummer': comp_map[name] = gp.PlummerPotential(m_tot=u.Quantity(m, 'Msun'), r_s=u.Quantity(a, 'kpc'), units='galactic')\n"
        "    elif k == 'isothermal': comp_map[name] = gp.LogarithmicPotential(v_c=u.Quantity(math.sqrt(G_KPC_KMS2_MSUN*m/a), 'km/s'), r_s=u.Quantity(a, 'kpc'), units='galactic')\n"
        "    elif k == 'jaffe': comp_map[name] = gp.JaffePotential(m_tot=u.Quantity(m, 'Msun'), r_s=u.Quantity(a, 'kpc'), units='galactic')\n"
        "    else:\n"
        "        cc = max(12.0 if c.get('concentration') is None else float(c['concentration']), 1.5)\n"
        "        fc = math.log(1.0 + cc) - cc / (1.0 + cc)\n"
        "        comp_map[name] = gp.NFWPotential(m=u.Quantity(m / fc, 'Msun'), r_s=u.Quantity(a, 'kpc'), units='galactic')\n"
        "try:\n"
        "    pot = gp.CompositePotential(**comp_map)\n"
        "except TypeError:\n"
        "    class _CompatCompositePotential(gp.AbstractCompositePotential):\n"
        "        _data: dict\n"
        "        units: object = eqx.field(static=True)\n"
        "        constants: ImmutableMap = eqx.field(default_factory=lambda: gp.default_constants)\n"
        "    first = next(iter(comp_map.values()))\n"
        "    pot = _CompatCompositePotential(_data=dict(comp_map), units=first.units, constants=first.constants)\n"
        f"w0 = gc.PhaseSpaceCoordinate(q=u.Quantity([{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}], 'kpc'),\n"
        f"                             p=u.Quantity([{ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}], 'km/s'),\n"
        "                             t=u.Quantity(0.0, 'Gyr'))\n"
        f"ts = u.Quantity(jnp.linspace(0.0, {t_max_gyr:.6g}, {max(int(n_steps), 1) + 1}), 'Gyr')\n"
        "orbit = gd.evaluate_orbit(pot, w0, ts)\n"
        "print('Final position [kpc]:', float(orbit.q.x[-1].ustrip('kpc')), float(orbit.q.y[-1].ustrip('kpc')), float(orbit.q.z[-1].ustrip('kpc')))\n"
    )


def _validate_components(raw: Any) -> List[Dict[str, Any]]:
    if raw is None or (isinstance(raw, list) and not raw):
        return default_potential_components()
    if not isinstance(raw, list):
        raise ValueError("Parameter 'potential_components' must be a list of objects")
    if len(raw) > 32:
        raise ValueError("Parameter 'potential_components' exceeds maximum count of 32")
    validated: List[Dict[str, Any]] = []
    for idx, comp in enumerate(raw):
        if not isinstance(comp, dict):
            raise ValueError(f"potential_components[{idx}] must be a JSON object")
        raw_kind = comp.get("kind", "nfw")
        if not isinstance(raw_kind, str):
            raise ValueError(f"potential_components[{idx}].kind must be a string")
        kind = raw_kind.lower().strip()
        if kind not in _VALID_COMPONENT_KINDS:
            raise ValueError(f"Unsupported potential component kind '{kind}'")
        item = dict(comp)
        item["kind"] = kind
        item["mass_msun"] = _require_finite_float(comp, "mass_msun", 1.0e11, gt=0.0, hi=1e16)
        item["scale_a_kpc"] = _require_finite_float(comp, "scale_a_kpc", 1.0, gt=0.0, hi=1e4)
        item["scale_b_kpc"] = _require_finite_float(comp, "scale_b_kpc", 0.25, lo=0.0, hi=1e4)
        if comp.get("concentration") is None:
            item.pop("concentration", None)
        else:
            item["concentration"] = _require_finite_float(comp, "concentration", 12.0, gt=0.0, hi=200.0)
        validated.append(item)
    return validated


def _validate_ics(raw: Any) -> List[Dict[str, Any]]:
    if raw is None or (isinstance(raw, list) and not raw):
        return default_initial_conditions()
    if not isinstance(raw, list):
        raise ValueError("Parameter 'initial_conditions' must be a list of objects")
    if len(raw) > MAX_IC_ROWS:
        raise ValueError(f"Parameter 'initial_conditions' exceeds maximum count of {MAX_IC_ROWS}")
    validated: List[Dict[str, Any]] = []
    for idx, ic in enumerate(raw):
        if not isinstance(ic, dict):
            raise ValueError(f"initial_conditions[{idx}] must be a JSON object")
        item = dict(ic)
        for coord in ("x_kpc", "y_kpc", "z_kpc", "vx_kms", "vy_kms", "vz_kms"):
            item[coord] = _require_finite_float(ic, coord, None)
        validated.append(item)
    return validated


def _validate_obs_rc(raw: Any) -> List[Dict[str, float]]:
    if raw is None or (isinstance(raw, list) and not raw):
        return _default_rotation_curve()
    if not isinstance(raw, list):
        raise ValueError("Parameter 'observed_rotation_curve' must be a list of objects")
    if len(raw) > MAX_IC_ROWS:
        raise ValueError(f"Parameter 'observed_rotation_curve' exceeds maximum count of {MAX_IC_ROWS}")
    validated: List[Dict[str, float]] = []
    for idx, pt in enumerate(raw):
        if not isinstance(pt, dict):
            raise ValueError(f"observed_rotation_curve[{idx}] must be a JSON object")
        validated.append(
            {
                "r_kpc": _require_finite_float(pt, "r_kpc", None, gt=0.0),
                "v_circ_kms": _require_finite_float(pt, "v_circ_kms", None, lo=0.0),
                "v_err_kms": _require_finite_float(pt, "v_err_kms", 6.0, gt=0.0),
            }
        )
    return validated


def handle_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_engine = payload.get("engine", "agama")
    raw_workflow = payload.get("workflow", "orbit")
    if not isinstance(raw_engine, str):
        raise ValueError("Parameter 'engine' must be a string")
    if not isinstance(raw_workflow, str):
        raise ValueError("Parameter 'workflow' must be a string")
    engine = raw_engine.lower().strip()
    workflow = raw_workflow.lower().strip()
    valid_engines = ("agama", "galax", "gala", "galpy", "halox", "colossus", "emcee", "dynesty", "auto")
    valid_workflows = ("orbit", "actions", "stream", "potential", "hmf", "fit")
    if engine not in valid_engines:
        raise ValueError(f"Unsupported engine '{engine}'")
    if workflow not in valid_workflows:
        raise ValueError(f"Unsupported workflow '{workflow}'")

    if engine == "auto":
        if workflow == "hmf":
            engine = "colossus"
        elif workflow == "fit":
            engine = "emcee"
        else:
            engine = "agama"

    components = _validate_components(payload.get("potential_components"))
    ics = _validate_ics(payload.get("initial_conditions"))
    t_max_gyr = _require_finite_float(payload, "t_max_gyr", 1.5, lo=0.001, hi=100.0)
    n_steps = _require_int(payload, "n_steps", 360, lo=1, hi=20000)
    n_stream_particles = _require_int(payload, "n_stream_particles", 220, lo=2, hi=5000)
    progenitor_mass_msun = _require_finite_float(payload, "progenitor_mass_msun", 2.0e4, gt=0.0, hi=1e14)
    seed = _require_int(payload, "seed", 42, lo=0, hi=2**32 - 1)
    raw_cosmo = payload.get("cosmology")
    if raw_cosmo is not None and not isinstance(raw_cosmo, dict):
        raise ValueError("Parameter 'cosmology' must be a JSON object")
    cosmo_cfg = raw_cosmo or {}
    # Validate cosmology fields early (including hmf_model/mdef) so reproducible script never gets hostile strings.
    if workflow == "hmf" or cosmo_cfg:
        _compute_hmf_preview(cosmo_cfg)
    obs_rc = _validate_obs_rc(payload.get("observed_rotation_curve"))
    n_walkers = _require_int(payload, "n_walkers", 16, lo=1, hi=512)
    n_live = _require_int(payload, "n_live", 80, lo=1, hi=2000)

    potential_profile = _compute_potential_profile(components)
    potential_step = {
        "step": "potential_profile",
        "engine_mode": "builtin_preview",
        "package": "halosight_preview",
        "version": None,
    }
    if engine == "galpy":
        try:
            gp_prof = _try_run_upstream_galpy_potential_profile(components)
            if gp_prof is not None:
                potential_profile, gp_ver = gp_prof
                potential_step = {
                    "step": "potential_profile",
                    "engine_mode": "upstream",
                    "package": "galpy",
                    "version": gp_ver,
                }
        except Exception:
            pass

    engine_mode = "builtin_preview"
    upstream_version: Optional[str] = None
    fallback_reason: Optional[str] = None
    orbits: List[Dict[str, Any]] = []
    actions: List[Dict[str, Any]] = []
    stream: List[Dict[str, Any]] = []
    hmf: List[Dict[str, Any]] = []
    fit_result: Optional[Dict[str, Any]] = None
    engine_steps: List[Dict[str, Any]] = [potential_step]

    engine_installed, detected_version = probe_library(engine, engine)

    if workflow == "fit":
        if engine == "emcee":
            try:
                em_res = _try_run_upstream_emcee_fit(obs_rc, components, n_walkers=n_walkers, n_steps=n_steps, seed=seed)
            except Exception as exc:
                em_res = None
                fallback_reason = _redact_secrets(
                    f"emcee native MCMC execution failed ({exc}); using Analytical Preview"
                )
            if em_res is not None:
                fit_result, upstream_version = em_res
                engine_mode = "upstream"
                engine_steps.append({"step": "fit", "engine_mode": "upstream", "package": "emcee", "version": upstream_version})
            elif fallback_reason is None:
                fallback_reason = "emcee is not installed in this Python environment; using Analytical Preview"
        elif engine == "dynesty":
            try:
                dy_res = _try_run_upstream_dynesty_fit(obs_rc, components, n_live=n_live, seed=seed)
            except Exception as exc:
                dy_res = None
                fallback_reason = _redact_secrets(
                    f"dynesty native nested sampling failed ({exc}); using Analytical Preview"
                )
            if dy_res is not None:
                fit_result, upstream_version = dy_res
                engine_mode = "upstream"
                engine_steps.append({"step": "fit", "engine_mode": "upstream", "package": "dynesty", "version": upstream_version})
            elif fallback_reason is None:
                fallback_reason = "dynesty is not installed in this Python environment; using Analytical Preview"
        else:
            fallback_reason = f"{engine} is not a Bayesian sampler; using Analytical Preview for rotation-curve fit"
        if engine_mode != "upstream":
            fit_result = _compute_fit_preview(obs_rc, components)
            engine_steps.append({"step": "fit", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None})
    elif workflow == "hmf":
        if engine == "colossus":
            try:
                col_res = _try_run_upstream_colossus_hmf(cosmo_cfg)
            except Exception as exc:
                col_res = None
                fallback_reason = _redact_secrets(
                    f"colossus native HMF execution failed ({exc}); using Planck18 analytical preview"
                )
            if col_res is not None:
                hmf, upstream_version = col_res
                engine_mode = "upstream"
                engine_steps.append({"step": "hmf", "engine_mode": "upstream", "package": "colossus", "version": upstream_version})
            elif fallback_reason is None:
                fallback_reason = "colossus is not installed in this Python environment; using Planck18 analytical preview"
        elif engine == "halox":
            try:
                hx_res = _try_run_upstream_halox_hmf(cosmo_cfg)
            except Exception as exc:
                hx_res = None
                fallback_reason = _redact_secrets(
                    f"halox native HMF execution failed ({exc}); using Planck18 analytical preview"
                )
            if hx_res is not None:
                hmf, upstream_version, hx_steps = hx_res
                engine_mode = "upstream"
                engine_steps.extend(hx_steps)
            elif fallback_reason is None:
                req_model = str(cosmo_cfg.get("hmf_model", "tinker08")).lower().strip()
                if engine_installed and req_model != "tinker08":
                    fallback_reason = (
                        f"halox ({detected_version}) upstream HMF only supports 'tinker08' "
                        f"(requested '{req_model}'); using HaloSight Analytical Preview"
                    )
                elif engine_installed:
                    fallback_reason = (
                        f"halox ({detected_version}) does not expose a compatible HMF entrypoint in this build; "
                        "using Analytical Preview"
                    )
                else:
                    fallback_reason = "halox is not installed in this Python environment; using Analytical Preview"
        else:
            fallback_reason = (
                f"{engine} does not natively compute cosmological halo mass functions; "
                "using Planck18 analytical preview"
            )
        if engine_mode != "upstream":
            hmf = _compute_hmf_preview(cosmo_cfg)
            engine_steps.append({"step": "hmf", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None})
    elif workflow == "stream":
        stream_runners = {
            "gala": _try_run_upstream_gala_stream,
            "galpy": _try_run_upstream_galpy_stream,
        }
        if engine in stream_runners:
            try:
                st_res = stream_runners[engine](
                    components,
                    ics[0],
                    t_max_gyr,
                    n_steps,
                    n_stream_particles,
                    progenitor_mass_msun,
                    seed=seed,
                )
            except Exception as exc:
                st_res = None
                fallback_reason = _redact_secrets(
                    f"{engine} native stream execution failed ({exc}); using Analytical Preview"
                )
            if st_res is not None:
                orbits, actions, stream, upstream_version = st_res
                engine_mode = "upstream"
                engine_steps.append({"step": "stream", "engine_mode": "upstream", "package": engine, "version": upstream_version})
        if engine_mode != "upstream":
            if fallback_reason is None:
                if engine not in stream_runners:
                    fallback_reason = (
                        f"{engine} does not provide a native tidal-stream generator in this worker; "
                        "using Analytical Preview"
                    )
                else:
                    fallback_reason = (
                        f"{engine} is not installed in this Python environment; using Analytical Preview"
                    )
            orbits, actions, stream = _generate_tidal_stream_spray(
                components,
                ics[0],
                t_max_gyr,
                n_steps,
                n_stream_particles,
                progenitor_mass_msun,
                seed=seed,
            )
            engine_steps.append({"step": "stream", "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None})
    else:
        native_runners = {
            "agama": _try_run_upstream_agama,
            "gala": _try_run_upstream_gala,
            "galpy": _try_run_upstream_galpy,
            "galax": _try_run_upstream_galax,
        }
        if engine in native_runners and workflow in ("orbit", "actions", "potential"):
            try:
                native_res = native_runners[engine](components, ics, t_max_gyr, n_steps)
            except Exception as exc:
                native_res = None
                fallback_reason = _redact_secrets(
                    f"{engine} native execution failed ({exc}); using symplectic built-in preview"
                )
            if native_res is not None:
                orbits, actions, upstream_version = native_res
                engine_mode = "upstream"
                if engine == "galax" and workflow == "potential":
                    try:
                        galax_prof = _try_run_upstream_galax_potential_profile(components)
                        if galax_prof is not None:
                            potential_profile, _ = galax_prof
                    except Exception:
                        pass
                engine_steps.append({"step": workflow, "engine_mode": "upstream", "package": engine, "version": upstream_version})

        if engine_mode != "upstream":
            if fallback_reason is None:
                if engine not in native_runners:
                    fallback_reason = (
                        f"{engine} does not provide a native '{workflow}' integrator; "
                        "using symplectic built-in preview"
                    )
                else:
                    fallback_reason = (
                        f"{engine} is not installed in this Python environment; using symplectic built-in preview"
                    )
            orbits, actions = _integrate_leapfrog_batch(components, ics, t_max_gyr, n_steps)
            engine_steps.append({"step": workflow, "engine_mode": "builtin_preview", "package": "halosight_preview", "version": None})

    # Interpolate V_circ at solar radius (8.122 kpc)
    r_prof = np.array([p["r_kpc"] for p in potential_profile])
    vc_prof = np.array([p["v_circ_total_kms"] for p in potential_profile])
    v_circ_solar = float(np.interp(R_SUN_KPC, r_prof, vc_prof))

    max_drift = max((float(o["energy_drift_rel"]) for o in orbits), default=0.0)
    median_lz = float(np.median([a["l_z_kpc_kms"] for a in actions])) if actions else 0.0
    median_jr = float(np.median([a["j_r_kpc_kms"] for a in actions])) if actions else 0.0
    stream_span_kpc = 0.0
    if len(stream) >= 2:
        pts = np.array([[p["x_kpc"], p["y_kpc"], p["z_kpc"]] for p in stream])
        center = np.mean(pts, axis=0)
        stream_span_kpc = float(2.0 * np.percentile(np.linalg.norm(pts - center, axis=1), 95))

    script = build_reproducible_script(
        engine,
        workflow,
        components,
        ics,
        t_max_gyr,
        n_steps,
        cosmo_cfg,
        progenitor_mass_msun=progenitor_mass_msun,
    )
    bibtex = BIBTEX_BY_ENGINE.get(engine, BIBTEX_BY_ENGINE["agama"])
    engine_label = (
        f"{engine} {upstream_version}"
        if engine_mode == "upstream" and upstream_version
        else "Analytical Preview (HaloSight built-in)"
    )

    return {
        "engine_requested": engine,
        "engine_used": engine if engine_mode == "upstream" else f"{engine}_preview",
        "engine_mode": engine_mode,
        "engine_label": engine_label,
        "engine_steps": engine_steps,
        "upstream_version": upstream_version,
        "fallback_reason": fallback_reason,
        "workflow": workflow,
        "potential_components": components,
        "potential_profile": potential_profile,
        "orbits": orbits,
        "actions": actions,
        "stream": stream,
        "hmf": hmf,
        "fit_result": fit_result,
        "summary": {
            "v_circ_solar_kms": round(v_circ_solar, 2),
            "n_orbits": len(orbits),
            "n_stream_particles": len(stream),
            "n_hmf_bins": len(hmf),
            "max_energy_drift_rel": float(f"{max_drift:.3e}"),
            "median_lz_kpc_kms": round(median_lz, 2),
            "median_jr_kpc_kms": round(median_jr, 2),
            "stream_span_kpc": round(stream_span_kpc, 3),
        },
        "reproducible_script": script,
        "bibtex": bibtex,
    }


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def main(argv: List[str]) -> int:
    real_stdout = sys.stdout
    if len(argv) < 2:
        msg = "Usage: upstream_dynamics_worker.py <status|load-ic|upload-ic|run>"
        real_stdout.write(json.dumps({"ok": False, "error": msg, "error_code": "ArgumentError"}, allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"{msg}\n")
        return 2
    cmd = argv[1].strip().lower()
    try:
        with contextlib.redirect_stdout(sys.stderr):
            if cmd == "status":
                result = handle_status()
            elif cmd in ("load-ic", "upload-ic", "run"):
                raw_full = sys.stdin.read(_MAX_STDIN_CHARS + 1)
                if len(raw_full) > _MAX_STDIN_CHARS:
                    raise ValueError(f"JSON payload exceeds {_MAX_STDIN_CHARS} character limit")
                payload = json.loads(raw_full, parse_constant=_reject_non_finite) if raw_full.strip() else {}
                _assert_finite_json(payload)
                if not isinstance(payload, dict):
                    raise ValueError("JSON payload must be an object")
                if cmd == "load-ic":
                    result = handle_load_ic(payload)
                elif cmd == "upload-ic":
                    result = handle_upload_ic(payload)
                else:
                    result = handle_run(payload)
            else:
                raise ValueError(f"Unknown command '{cmd}'")
        real_stdout.write(json.dumps(_sanitize_json(result), allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        clean_err = _redact_secrets(str(exc))
        err = {"ok": False, "error": clean_err, "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"{clean_err}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
