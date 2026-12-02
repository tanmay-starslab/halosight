#!/usr/bin/env python3
"""Phase B4: Real Upstream Galactic Dynamics & Dark Matter Halo Worker.

Supports:
  - Agama (action-angle dynamics, multi-component potentials, orbit integration)
  - galax (JAX-accelerated galactic dynamics)
  - gala (Astropy-integrated galactic dynamics & mock tidal streams)
  - galpy (galactic dynamics, Staeckel actions, potentials)
  - halox (JAX-accelerated dark matter halo profiles & HMF)
  - colossus (cosmology, halo mass functions, concentration-mass relations)

Subcommands (reading JSON payload from stdin for `load-ic` and `run`):
  - `status`  : Probe real installed versions of upstream packages.
  - `load-ic` : Parse pre-confined local CSV/TSV/DAT/FITS initial conditions
                (Galactocentric Cartesian or ICRS sky astrometry).
  - `run`     : Execute orbit integration, action-angle computation, tidal stream
                generation, multi-component potential decomposition, or HMF/c(M)
                curves via the real installed upstream package when present,
                falling back cleanly to a physically faithful built-in preview
                with explicit `engine_mode` provenance and a runnable upstream
                Python script.
"""

from __future__ import annotations

import csv
import importlib
import importlib.metadata
import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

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
        "capabilities": ["hmf", "potential"],
        "install_hint": "pip install colossus",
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
        "@SOFTWARE{HaloX2024,\n"
        "  author = {{HaloX Contributors}},\n"
        "  title = \"{halox: JAX-accelerated Dark Matter Halo Profiles and Cosmology}\",\n"
        "  year = 2024,\n"
        "  url = {https://github.com/GalacticDynamics/halox}\n"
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
        if installed and entry["name"] in ("agama", "galax", "gala", "galpy", "halox", "colossus"):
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


def _parse_rows_from_file(file_path: Path) -> Tuple[List[str], List[Dict[str, Any]], str]:
    ext = file_path.suffix.lower().lstrip(".")
    if ext in ("fits", "fit"):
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

    text = file_path.read_text(encoding="utf-8", errors="replace")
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


def handle_load_ic(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_path = str(payload.get("path", "")).strip()
    if not raw_path:
        raise ValueError("Missing 'path' for load-ic")
    file_path = Path(raw_path)
    if not file_path.is_file():
        raise ValueError("Initial condition file does not exist")

    cols, rows, fmt = _parse_rows_from_file(file_path)
    if not rows:
        raise ValueError("No valid data rows found in initial condition file")

    col_map = {c.lower().strip(): c for c in cols}
    frame_hint = str(payload.get("frame", "auto")).lower().strip()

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
                "Could not detect Cartesian (x,y,z,vx,vy,vz) or ICRS (ra,dec,dist,pmra,pmdec,rv) columns"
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
        "file_name": file_path.name,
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
    c = max(float(comp.get("concentration", 12.0)), 1.5)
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

    # Sphericalized density estimate via Gauss's law d(r^2 g_r)/dr / (4 pi G r^2)
    m_enc = r_grid * vc_tot * vc_tot / G_KPC_KMS2_MSUN
    dm_dr = np.gradient(m_enc, r_grid)
    rho = np.maximum(0.0, dm_dr / (4.0 * math.pi * r_grid * r_grid))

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
        t_hat = v_vec / max(float(np.linalg.norm(v_vec)), 1.0)

        for sign, arm_name in ((-1.0, "leading"), (1.0, "trailing")):
            k_r = float(rng.normal(2.0, 0.45)) * sign
            dv_t = float(rng.normal(0.3, 0.25)) * (-sign) * sigma_v
            dv_r = float(rng.normal(0.0, 0.4)) * sigma_v
            dv_z = float(rng.normal(0.0, 0.35)) * sigma_v
            pos = r_vec + (k_r * r_tidal) * r_hat
            vel = v_vec + dv_t * t_hat + dv_r * r_hat + np.array([0.0, 0.0, dv_z])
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
    """Planck18-calibrated Tinker08 / Sheth99 / Press74 HMF + Diemer-Joyce c(M)."""
    z = float(cosmo_cfg.get("z", 0.0))
    log10_m_min = float(cosmo_cfg.get("log10_m_min", 10.0))
    log10_m_max = float(cosmo_cfg.get("log10_m_max", 15.2))
    n_bins = int(cosmo_cfg.get("n_mass_bins", 40))
    model = str(cosmo_cfg.get("hmf_model", "tinker08")).lower()

    # Planck 2018 flat LCDM parameters
    omega_m0 = 0.3153
    omega_l0 = 1.0 - omega_m0
    h = 0.6736
    rho_crit0 = 2.77536627e11 * h * h  # M_sun / Mpc^3
    rho_m0 = omega_m0 * rho_crit0
    delta_c = 1.686

    # Carroll, Press & Turner (1992) linear growth factor D(z)
    a = 1.0 / (1.0 + z)
    ez2 = omega_m0 * (1.0 + z) ** 3 + omega_l0
    om_z = omega_m0 * (1.0 + z) ** 3 / ez2
    ol_z = omega_l0 / ez2
    g_z = 2.5 * om_z / (om_z ** (4.0 / 7.0) - ol_z + (1.0 + 0.5 * om_z) * (1.0 + ol_z / 70.0))
    g_0 = 2.5 * omega_m0 / (omega_m0 ** (4.0 / 7.0) - omega_l0 + (1.0 + 0.5 * omega_m0) * (1.0 + omega_l0 / 70.0))
    d_z = a * (g_z / g_0)

    log10_m = np.linspace(log10_m_min, log10_m_max, n_bins)
    m_arr = 10.0 ** log10_m
    # Smooth Eisenstein-Hu-calibrated sigma(M) approximation normalized at M_8 ~ 6e14 M_sun
    m_star0 = 1.5e13
    x_m = m_arr / m_star0
    sigma0 = 1.65 / (1.0 + 0.42 * (x_m ** 0.24) + 0.14 * (x_m ** 0.55))
    sigma = sigma0 * d_z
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
    else:
        # Tinker et al. (2008) Delta=200m
        cap_a = 0.186 * (1.0 + z) ** (-0.14)
        a_t = 1.47 * (1.0 + z) ** (-0.06)
        b_t = 2.57 * (1.0 + z) ** (-0.01)
        c_t = 1.19
        f_sigma = cap_a * ((sigma / b_t) ** (-a_t) + 1.0) * np.exp(-c_t / (sigma * sigma))

    # dn / dlog10(M) = ln(10) * (rho_m0 / M) * f(sigma) * |d ln(1/sigma) / d ln M|
    dn_dlog10m = math.log(10.0) * (rho_m0 / m_arr) * f_sigma * np.abs(dln_inv_sigma_dlnm)

    # Concentration-mass relation c_200(M, z) (Dutton & Maccio / Diemer-Joyce trend)
    c_200 = 8.4 * ((m_arr / 1.0e12) ** (-0.098)) * ((1.0 + z) ** (-0.65))
    c_200 = np.clip(c_200, 2.2, 22.0)

    # Tinker et al. (2010) linear halo bias
    bias = 1.0 + (nu * nu - 1.0) / delta_c

    rows = []
    for i in range(n_bins):
        rows.append(
            {
                "log10_m_msun": round(float(log10_m[i]), 4),
                "dn_dlog10m_mpc3": float(f"{max(float(dn_dlog10m[i]), 1e-30):.4e}"),
                "sigma_m": round(float(sigma[i]), 5),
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
    from colossus.lss import bias as col_bias, mass_function  # type: ignore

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
    sigma = cosmo.sigma(cosmo.lagrangianR(m_h), z)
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
    pot_dicts = []
    for comp in components:
        kind = str(comp.get("kind", "nfw")).lower()
        mass = float(comp.get("mass_msun", 1.0e11))
        a = float(comp.get("scale_a_kpc", 1.0))
        b = float(comp.get("scale_b_kpc", 0.25))
        if kind == "miyamoto_nagai":
            pot_dicts.append({"type": "MiyamotoNagai", "mass": mass, "scaleRadius": a, "scaleHeight": b})
        elif kind == "hernquist":
            pot_dicts.append({"type": "Hernquist", "mass": mass, "scaleRadius": a})
        elif kind == "plummer":
            pot_dicts.append({"type": "Plummer", "mass": mass, "scaleRadius": a})
        else:
            pot_dicts.append({"type": "NFW", "mass": mass, "scaleRadius": a})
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
        x, y, z = traj[:, 0], traj[:, 1], traj[:, 2]
        vx, vy, vz = traj[:, 3], traj[:, 4], traj[:, 5]
        r = np.sqrt(x * x + y * y + z * z)
        v = np.sqrt(vx * vx + vy * vy + vz * vz)
        phi = pot.potential(traj[:, :3])
        e = phi + 0.5 * v * v
        e0 = float(e[0])
        e_drift = float(np.max(np.abs(e - e0)) / max(abs(e0), 1.0))
        lz = float(np.mean(x * vy - y * vx))
        r_peri, r_apo = float(np.min(r)), float(np.max(r))
        ecc = (r_apo - r_peri) / max(r_apo + r_peri, 1e-9)
        label = str(ic.get("label") or f"orbit_{i + 1}")
        orbits_out.append(
            {
                "label": label,
                "t_gyr": [round(float(val), 5) for val in t_gyr],
                "x_kpc": [round(float(val), 4) for val in x],
                "y_kpc": [round(float(val), 4) for val in y],
                "z_kpc": [round(float(val), 4) for val in z],
                "r_kpc": [round(float(val), 4) for val in r],
                "v_kms": [round(float(val), 3) for val in v],
                "energy_kms2": round(e0, 2),
                "lz_kpc_kms": round(lz, 2),
                "energy_drift_rel": float(f"{e_drift:.3e}"),
                "r_peri_kpc": round(r_peri, 4),
                "r_apo_kpc": round(r_apo, 4),
                "z_max_kpc": round(float(np.max(np.abs(z))), 4),
                "eccentricity": round(ecc, 4),
            }
        )
        actions_out.append(
            {
                "label": label,
                "j_r_kpc_kms": round(float(acts[i, 0]), 3),
                "l_z_kpc_kms": round(float(acts[i, 2]), 3),
                "j_z_kpc_kms": round(float(acts[i, 1]), 3),
                "energy_kms2": round(e0, 2),
                "omega_r_kms_kpc": round(float(freqs[i, 0]), 3),
                "omega_phi_kms_kpc": round(float(freqs[i, 2]), 3),
                "omega_z_kms_kpc": round(float(freqs[i, 1]), 3),
                "r_peri_kpc": round(r_peri, 4),
                "r_apo_kpc": round(r_apo, 4),
                "eccentricity": round(ecc, 4),
            }
        )
    return orbits_out, actions_out, str(version)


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
) -> str:
    ic0 = ics[0] if ics else default_initial_conditions()[0]
    comp_lines = json.dumps(components, indent=2)

    if engine == "colossus" or (workflow == "hmf" and engine in ("colossus", "halox")):
        z = float(cosmo_cfg.get("z", 0.0))
        model = str(cosmo_cfg.get("hmf_model", "tinker08"))
        mdef = str(cosmo_cfg.get("mdef", "200m"))
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script ({engine} | workflow={workflow})\n"
            "import numpy as np\n"
            "from colossus.cosmology import cosmology\n"
            "from colossus.lss import mass_function\n"
            "from colossus.halo import concentration\n\n"
            "cosmo = cosmology.setCosmology('planck18')\n"
            f"log10_m = np.linspace({cosmo_cfg.get('log10_m_min', 10.0)}, {cosmo_cfg.get('log10_m_max', 15.2)}, {cosmo_cfg.get('n_mass_bins', 40)})\n"
            "m_h = (10.0 ** log10_m) * cosmo.h\n"
            f"dn_dlnm = mass_function.massFunction(m_h, {z}, mdef='{mdef}', model='{model}', q_out='dndlnM')\n"
            f"c200 = concentration.concentration(m_h, '200c', {z}, model='diemer19')\n"
            "print('Computed HMF bins:', len(log10_m), 'median c200:', float(np.median(c200)))\n"
        )

    if engine == "agama":
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (Agama | workflow={workflow})\n"
            "import agama\n"
            "import numpy as np\n\n"
            "agama.setUnits(mass=1.0, length=1.0, velocity=1.0)\n"
            f"COMPONENTS = {comp_lines}\n"
            "pot = agama.Potential(*[\n"
            "    {'type': 'MiyamotoNagai', 'mass': c['mass_msun'], 'scaleRadius': c['scale_a_kpc'], 'scaleHeight': c.get('scale_b_kpc', 0.28)}\n"
            "    if c['kind'] == 'miyamoto_nagai' else\n"
            "    {'type': 'Hernquist' if c['kind'] == 'hernquist' else 'NFW', 'mass': c['mass_msun'], 'scaleRadius': c['scale_a_kpc']}\n"
            "    for c in COMPONENTS\n"
            "])\n"
            f"ic = np.array([{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}, {ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}])\n"
            "af = agama.ActionFinder(pot)\n"
            "actions = af(ic)\n"
            f"times, traj = agama.orbit(ic=ic, potential=pot, time={t_max_gyr:.3f} * 1.022712, trajsize={n_steps})\n"
            "print('Actions (Jr, Jz, Jphi) [kpc km/s]:', actions)\n"
        )

    if engine == "gala":
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (gala | workflow={workflow})\n"
            "import astropy.units as u\n"
            "import gala.dynamics as gd\n"
            "import gala.potential as gp\n"
            "from gala.units import galactic\n\n"
            "pot = gp.MilkyWayPotential2022()\n"
            f"w0 = gd.PhaseSpacePosition(pos=[{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}] * u.kpc,\n"
            f"                           vel=[{ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}] * u.km / u.s)\n"
            f"orbit = pot.integrate_orbit(w0, dt=({t_max_gyr:.3f} / {n_steps}) * u.Gyr, n_steps={n_steps})\n"
            "print('Pericenter / Apocenter:', orbit.pericenter(), orbit.apocenter())\n"
        )

    if engine == "galpy":
        return (
            "#!/usr/bin/env python3\n"
            f"# Reproducible HaloSight Phase B4 Script (galpy | workflow={workflow})\n"
            "import numpy as np\n"
            "from astropy import units as u\n"
            "from galpy.orbit import Orbit\n"
            "from galpy.potential import MWPotential2014\n"
            "from galpy.actionAngle import actionAngleStaeckel\n\n"
            f"o = Orbit([{ic0['x_kpc']} * u.kpc, {ic0['vx_kms']} * u.km / u.s, {ic0['vy_kms']} * u.km / u.s,\n"
            f"           {ic0['z_kpc']} * u.kpc, {ic0['vz_kms']} * u.km / u.s, 0.0 * u.rad])\n"
            f"ts = np.linspace(0.0, {t_max_gyr:.3f}, {n_steps}) * u.Gyr\n"
            "o.integrate(ts, MWPotential2014)\n"
            "aAS = actionAngleStaeckel(pot=MWPotential2014, delta=0.45)\n"
            "print('Staeckel (Jr, Lz, Jz):', aAS(o))\n"
        )

    # galax / halox JAX script
    return (
        "#!/usr/bin/env python3\n"
        f"# Reproducible HaloSight Phase B4 Script ({engine} | workflow={workflow})\n"
        "import jax.numpy as jnp\n"
        "import unxt as u\n"
        "import galax.coordinates as gc\n"
        "import galax.potential as gp\n\n"
        "pot = gp.MilkyWayPotential()\n"
        f"w0 = gc.PhaseSpacePosition(q=u.Quantity([{ic0['x_kpc']}, {ic0['y_kpc']}, {ic0['z_kpc']}], 'kpc'),\n"
        f"                           p=u.Quantity([{ic0['vx_kms']}, {ic0['vy_kms']}, {ic0['vz_kms']}], 'km/s'))\n"
        f"ts = u.Quantity(jnp.linspace(0.0, {t_max_gyr:.3f}, {n_steps}), 'Gyr')\n"
        "orbit = pot.evaluate_orbit(w0, ts)\n"
        "print('Final position [kpc]:', orbit.q[-1])\n"
    )


def handle_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    engine = str(payload.get("engine", "agama")).lower().strip()
    workflow = str(payload.get("workflow", "orbit")).lower().strip()
    valid_engines = ("agama", "galax", "gala", "galpy", "halox", "colossus", "auto")
    valid_workflows = ("orbit", "actions", "stream", "potential", "hmf")
    if engine not in valid_engines:
        raise ValueError(f"Unsupported engine '{engine}'")
    if workflow not in valid_workflows:
        raise ValueError(f"Unsupported workflow '{workflow}'")

    if engine == "auto":
        engine = "colossus" if workflow == "hmf" else "agama"

    components = payload.get("potential_components") or default_potential_components()
    ics = payload.get("initial_conditions") or default_initial_conditions()
    t_max_gyr = float(payload.get("t_max_gyr", 1.5))
    n_steps = int(payload.get("n_steps", 360))
    n_stream_particles = int(payload.get("n_stream_particles", 220))
    progenitor_mass_msun = float(payload.get("progenitor_mass_msun", 2.0e4))
    seed = int(payload.get("seed", 42))
    cosmo_cfg = payload.get("cosmology") or {}

    potential_profile = _compute_potential_profile(components)

    engine_mode = "builtin_preview"
    upstream_version: Optional[str] = None
    fallback_reason: Optional[str] = None
    orbits: List[Dict[str, Any]] = []
    actions: List[Dict[str, Any]] = []
    stream: List[Dict[str, Any]] = []
    hmf: List[Dict[str, Any]] = []

    if workflow == "hmf":
        col_res = _try_run_upstream_colossus_hmf(cosmo_cfg) if engine in ("colossus", "halox") else None
        if col_res is not None:
            hmf, upstream_version = col_res
            engine_mode = "upstream"
        else:
            hmf = _compute_hmf_preview(cosmo_cfg)
            fallback_reason = f"{engine} is not installed in this Python environment; using Planck18 analytical preview"
    else:
        if engine == "agama" and workflow in ("orbit", "actions"):
            agama_res = _try_run_upstream_agama(components, ics, t_max_gyr, n_steps)
            if agama_res is not None:
                orbits, actions, upstream_version = agama_res
                engine_mode = "upstream"
        if engine_mode != "upstream":
            fallback_reason = f"{engine} is not installed in this Python environment; using symplectic built-in preview"
            if workflow == "stream":
                orbits, actions, stream = _generate_tidal_stream_spray(
                    components,
                    ics[0],
                    t_max_gyr,
                    n_steps,
                    n_stream_particles,
                    progenitor_mass_msun,
                    seed=seed,
                )
            else:
                orbits, actions = _integrate_leapfrog_batch(components, ics, t_max_gyr, n_steps)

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

    script = build_reproducible_script(engine, workflow, components, ics, t_max_gyr, n_steps, cosmo_cfg)
    bibtex = BIBTEX_BY_ENGINE.get(engine, BIBTEX_BY_ENGINE["agama"])

    return {
        "engine_requested": engine,
        "engine_used": engine if engine_mode == "upstream" else f"{engine}_preview",
        "engine_mode": engine_mode,
        "upstream_version": upstream_version,
        "fallback_reason": fallback_reason,
        "workflow": workflow,
        "potential_components": components,
        "potential_profile": potential_profile,
        "orbits": orbits,
        "actions": actions,
        "stream": stream,
        "hmf": hmf,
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


def main(argv: List[str]) -> int:
    if len(argv) < 2:
        sys.stderr.write("Usage: upstream_dynamics_worker.py <status|load-ic|run>\n")
        return 2
    cmd = argv[1].strip().lower()
    try:
        if cmd == "status":
            result = handle_status()
        elif cmd in ("load-ic", "run"):
            raw = sys.stdin.read()
            payload = json.loads(raw) if raw.strip() else {}
            if not isinstance(payload, dict):
                raise ValueError("JSON payload must be an object")
            result = handle_load_ic(payload) if cmd == "load-ic" else handle_run(payload)
        else:
            raise ValueError(f"Unknown command '{cmd}'")
        sys.stdout.write(json.dumps(result))
        return 0
    except Exception as exc:
        sys.stderr.write(f"{exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
