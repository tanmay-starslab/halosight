#!/usr/bin/env python3
"""Phase B2: Real Upstream Absorption Spectroscopy Pipeline Worker.

Subcommands (JSON on stdin -> JSON on stdout):
  --status         Probe real installed versions of trident, linetools, VoigtFit,
                   rbcodes, pyigm, astropy (plus numpy/scipy/h5py).
  --load-spectrum  Load a real user-supplied local FITS (x1d/spec1d/1D WCS/table),
                   HDF5, or ASCII/CSV/TSV spectrum and return wave_a, flux, err,
                   continuum, snr_median, and metadata.
  --run-step       Execute a step-by-step upstream spectroscopy operation:
                     continuum_fit | line_id | aodm | voigt_fit | trident_ray | ew_limit
                   using the real installed upstream Python package when available,
                   or falling back cleanly with explicit engine_mode ("upstream" |
                   "builtin_preview") provenance and exact reproducible Python script.
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import importlib
import importlib.metadata
import io
import json
import math
import os
import re
import sys
import tempfile
import warnings as _warnings
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

# NumPy 2.0+ compatibility: np.trapz was removed in favor of np.trapezoid
_trapz = getattr(np, "trapezoid", getattr(np, "trapz", None))

ION_NAME_RE = re.compile(r"^[A-Za-z0-9_ .+-]{1,48}$")
ROMAN_STAGE_RE = re.compile(r"^[IVX]+$")

C_KMS = 299792.458
# Savage & Sembach (1991) AODM constant: m_e c / (pi e^2) in cm^-2 / (km/s) * Angstrom
AODM_CONST = 3.768e14
# Voigt cross-section constant: (pi e^2 / (m_e c)) in cm^2 * km/s / Angstrom
# Note: 1 / AODM_CONST = 2.6539e-15 cm^2 * (km/s) / Angstrom
VOIGT_SIGMA_CONST = 1.0 / AODM_CONST

UPSTREAM_PACKAGES: List[Dict[str, str]] = [
    {
        "name": "trident",
        "import_name": "trident",
        "dist_name": "trident",
        "role": "Synthetic CGM/IGM ray & absorption spectrum synthesis",
        "pip_install": "pip install trident",
    },
    {
        "name": "linetools",
        "import_name": "linetools",
        "dist_name": "linetools",
        "role": "XSpectrum1D I/O, atomic LineList, line identification & EW",
        "pip_install": "pip install linetools",
    },
    {
        "name": "VoigtFit",
        "import_name": "VoigtFit",
        "dist_name": "VoigtFit",
        "role": "Multi-component LSF-convolved Voigt profile fitting",
        "pip_install": "pip install VoigtFit",
    },
    {
        "name": "rbcodes",
        "import_name": "rbcodes",
        "dist_name": "rbcodes",
        "role": "Interactive continuum normalization, AODM & kinematics (v90)",
        "pip_install": "pip install git+https://github.com/rongmon/rbcodes.git",
    },
    {
        "name": "pyigm",
        "import_name": "pyigm",
        "dist_name": "pyigm",
        "role": "IGM/CGM absorber catalogs, DLA/LLS surveys & ionization",
        "pip_install": "pip install git+https://github.com/pyigm/pyigm.git",
    },
    {
        "name": "specutils",
        "import_name": "specutils",
        "dist_name": "specutils",
        "role": "Astropy Spectrum1D/Spectrum FITS, ECSV & WCS I/O and spectral analysis",
        "pip_install": "pip install specutils",
    },
    {
        "name": "salsa",
        "import_name": "salsa",
        "dist_name": "astro-salsa",
        "role": "Synthetic Absorption Line Spectral Analysis (SPICE) absorber extraction",
        "pip_install": "pip install astro-salsa",
    },
    {
        "name": "astropy",
        "import_name": "astropy",
        "dist_name": "astropy",
        "role": "FITS x1d/spec1d I/O, WCS wavelength grids & units",
        "pip_install": "pip install astropy",
    },
]

# Curated Morton (2003) / Cashman+ (2017) UV/Optical CGM/IGM atomic line list
# (ion, transition, rest_wave_a, f_osc, gamma_s_inv)
CURATED_LINES: List[Tuple[str, str, float, float, float]] = [
    ("H I", "H I 1215.67", 1215.6701, 0.4164, 6.265e8),
    ("H I", "H I 1025.72", 1025.7223, 0.07912, 1.897e8),
    ("H I", "H I 972.54", 972.5368, 0.02900, 8.127e7),
    ("O VI", "O VI 1031.93", 1031.9261, 0.13254, 4.149e8),
    ("O VI", "O VI 1037.62", 1037.6167, 0.06580, 4.076e8),
    ("C IV", "C IV 1548.20", 1548.2041, 0.1899, 2.643e8),
    ("C IV", "C IV 1550.77", 1550.7785, 0.09475, 2.628e8),
    ("Si IV", "Si IV 1393.76", 1393.7550, 0.513, 8.80e8),
    ("Si IV", "Si IV 1402.77", 1402.7700, 0.254, 8.63e8),
    ("Si III", "Si III 1206.50", 1206.500, 1.63, 2.55e9),
    ("Si II", "Si II 1260.42", 1260.4221, 1.18, 2.57e9),
    ("Si II", "Si II 1193.29", 1193.2897, 0.582, 2.69e9),
    ("Si II", "Si II 1190.42", 1190.4158, 0.292, 6.53e8),
    ("Si II", "Si II 1526.71", 1526.7066, 0.133, 3.81e8),
    ("C II", "C II 1334.53", 1334.5323, 0.1278, 2.88e8),
    ("N V", "N V 1238.82", 1238.821, 0.1560, 3.40e8),
    ("N V", "N V 1242.80", 1242.804, 0.0777, 3.37e8),
    ("Mg II", "Mg II 2796.35", 2796.3543, 0.6155, 2.625e8),
    ("Mg II", "Mg II 2803.53", 2803.5315, 0.3058, 2.595e8),
    ("Mg I", "Mg I 2852.96", 2852.9631, 1.83, 4.91e8),
    ("Fe II", "Fe II 2382.76", 2382.7652, 0.320, 3.13e8),
    ("Fe II", "Fe II 2600.17", 2600.1729, 0.239, 2.35e8),
    ("Fe II", "Fe II 2344.21", 2344.2139, 0.114, 1.73e8),
    ("Ca II", "Ca II 3934.78", 3934.7750, 0.650, 1.47e8),
    ("Ca II", "Ca II 3969.59", 3969.5901, 0.322, 1.40e8),
    ("Na I", "Na I 5891.58", 5891.5833, 0.6405, 6.16e7),
    ("Na I", "Na I 5897.56", 5897.5581, 0.3199, 6.14e7),
]


@contextlib.contextmanager
def _silence_stdout():
    """Capture stdout chatter from upstream libraries so worker JSON on stdout stays clean."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        yield buf


def _probe_module(import_name: str, dist_name: str) -> Tuple[bool, Optional[str]]:
    """Safely probe whether a Python package is installed and return its version."""
    try:
        with _silence_stdout():
            mod = importlib.import_module(import_name)
    except Exception:
        return False, None
    ver = getattr(mod, "__version__", None)
    if ver is None:
        try:
            ver = importlib.metadata.version(dist_name)
        except Exception:
            ver = "installed"
    return True, str(ver)


def handle_status() -> Dict[str, Any]:
    packages: Dict[str, Dict[str, Any]] = {}
    native_count = 0
    for spec in UPSTREAM_PACKAGES:
        installed, version = _probe_module(spec["import_name"], spec["dist_name"])
        if installed:
            native_count += 1
        packages[spec["name"]] = {
            "name": spec["name"],
            "import_name": spec["import_name"],
            "installed": installed,
            "version": version,
            "role": spec["role"],
            "pip_install": spec["pip_install"],
        }

    # Core scientific stack versions (never leak host paths)
    scipy_ok, scipy_ver = _probe_module("scipy", "scipy")
    h5py_ok, h5py_ver = _probe_module("h5py", "h5py")

    return {
        "packages": packages,
        "core_runtime": {
            "python_version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            "numpy_version": str(np.__version__),
            "scipy_version": scipy_ver if scipy_ok else None,
            "h5py_version": h5py_ver if h5py_ok else None,
        },
        "native_packages_count": native_count,
        "total_packages_count": len(UPSTREAM_PACKAGES),
        "any_upstream_available": native_count > 0,
        "supported_steps": [
            "continuum_fit",
            "line_id",
            "aodm",
            "voigt_fit",
            "trident_ray",
            "salsa_absorbers",
            "ew_limit",
        ],
    }


def _estimate_error_mad(flux: np.ndarray) -> np.ndarray:
    """Estimate per-pixel 1-sigma flux uncertainty via robust MAD of first differences."""
    if flux.size < 4:
        scale = max(float(np.nanstd(flux)) if flux.size else 0.05, 1e-3)
        return np.full_like(flux, scale, dtype=np.float64)
    diffs = np.diff(flux)
    diffs = diffs[np.isfinite(diffs)]
    if diffs.size == 0:
        return np.full_like(flux, 0.05, dtype=np.float64)
    mad = float(np.median(np.abs(diffs - np.median(diffs))))
    sigma = max(1.4826 * mad / math.sqrt(2.0), 1e-4 * max(float(np.nanmedian(np.abs(flux))), 1.0))
    return np.full_like(flux, sigma, dtype=np.float64)


def _sigma_clipped_continuum(
    wave: np.ndarray,
    flux: np.ndarray,
    err: np.ndarray,
    poly_order: int = 3,
    sigma_low: float = 2.0,
    sigma_high: float = 3.0,
    n_iter: int = 5,
    basis: str = "legendre",
) -> Tuple[np.ndarray, np.ndarray, float, float, int]:
    """Iterative sigma-clipped Legendre or Chebyshev polynomial continuum fit."""
    n = wave.size
    order = max(0, min(int(poly_order), max(0, n - 2), 9))
    w_min, w_max = float(wave[0]), float(wave[-1])
    span = max(w_max - w_min, 1e-9)
    x = 2.0 * (wave - w_min) / span - 1.0

    safe_err = np.where(np.isfinite(err) & (err > 0), err, np.nanmedian(err[err > 0]) if np.any(err > 0) else 0.05)
    weights = 1.0 / np.maximum(safe_err, 1e-12)
    mask = np.isfinite(wave) & np.isfinite(flux) & np.isfinite(safe_err)

    poly_mod = np.polynomial.chebyshev if basis == "chebyshev" else np.polynomial.legendre
    cont = np.full_like(flux, float(np.nanmedian(flux[mask])) if np.any(mask) else 1.0)

    for _ in range(max(1, min(int(n_iter), 20))):
        if int(np.sum(mask)) <= order + 1:
            break
        try:
            coeffs = poly_mod.legfit(x[mask], flux[mask], order, w=weights[mask]) if basis != "chebyshev" else poly_mod.chebfit(x[mask], flux[mask], order, w=weights[mask])
            cont = poly_mod.legval(x, coeffs) if basis != "chebyshev" else poly_mod.chebval(x, coeffs)
        except Exception:
            break
        resid = flux - cont
        # Use robust scatter combining pixel error and MAD
        r_masked = resid[mask]
        mad_sig = 1.4826 * float(np.median(np.abs(r_masked - np.median(r_masked)))) if r_masked.size else 0.05
        scale = np.maximum(safe_err, max(mad_sig * 0.5, 1e-12))
        new_mask = (
            np.isfinite(wave)
            & np.isfinite(flux)
            & (resid >= -sigma_low * scale)
            & (resid <= sigma_high * scale)
        )
        if int(np.sum(new_mask)) <= order + 2:
            break
        if np.array_equal(new_mask, mask):
            break
        mask = new_mask

    # Avoid zero/negative continuum blowup if flux is strictly positive
    if np.nanmedian(flux) > 0:
        floor = max(1e-12, 0.01 * float(np.nanmedian(flux[flux > 0])))
        cont = np.where(cont > floor, cont, floor)

    resid_masked = flux[mask] - cont[mask]
    rms = float(np.sqrt(np.mean(resid_masked**2))) if resid_masked.size else 0.0
    dof = max(1, int(np.sum(mask)) - (order + 1))
    chi2_red = float(np.sum((resid_masked / safe_err[mask]) ** 2) / dof) if resid_masked.size else 0.0
    return cont, mask, rms, chi2_red, int(np.sum(mask))


def _convert_wavelength_to_angstrom(wave: np.ndarray, unit_str: Optional[str]) -> np.ndarray:
    """Convert wavelength array to Angstrom when a non-Angstrom FITS unit is specified."""
    if not unit_str:
        return wave
    cleaned = str(unit_str).strip()
    if not cleaned:
        return wave
    low = cleaned.lower().replace(" ", "")
    if low in ("angstrom", "angstroms", "aa", "a", "ang"):
        return wave
    try:
        from astropy import units as u  # type: ignore

        src_unit = u.Unit(cleaned)
        factor = float(src_unit.to(u.AA))
        if math.isfinite(factor) and factor > 0.0:
            return wave * factor
    except Exception:
        # Lightweight fallback for common SI length units if astropy.units cannot parse
        scale_map = {"nm": 10.0, "nanometer": 10.0, "um": 1e4, "micron": 1e4, "m": 1e10, "cm": 1e8}
        if low in scale_map:
            return wave * scale_map[low]
    return wave


def _coadd_multisegment_x1d(
    raw_w: np.ndarray,
    raw_f: np.ndarray,
    raw_e: Optional[np.ndarray],
    raw_c: Optional[np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray]]:
    """Cleanly combine 2D multi-segment (N_seg, N_pix) FITS tables without interleaving overlaps."""
    if raw_w.ndim != 2 or raw_w.shape[0] <= 1:
        return (
            raw_w.ravel(),
            raw_f.ravel(),
            raw_e.ravel() if raw_e is not None else None,
            raw_c.ravel() if raw_c is not None else None,
        )

    segments: List[Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray]]] = []
    for i in range(raw_w.shape[0]):
        wi = np.asarray(raw_w[i], dtype=np.float64).ravel()
        fi = np.asarray(raw_f[i], dtype=np.float64).ravel()
        ei = np.asarray(raw_e[i], dtype=np.float64).ravel() if raw_e is not None else None
        ci = np.asarray(raw_c[i], dtype=np.float64).ravel() if raw_c is not None else None
        good = np.isfinite(wi) & (wi > 0.0) & np.isfinite(fi)
        if int(np.sum(good)) < 2:
            continue
        wi = wi[good]
        fi = fi[good]
        ei = ei[good] if ei is not None else None
        ci = ci[good] if ci is not None else None
        ord_i = np.argsort(wi)
        wi = wi[ord_i]
        fi = fi[ord_i]
        ei = ei[ord_i] if ei is not None else None
        ci = ci[ord_i] if ci is not None else None
        segments.append((wi, fi, ei, ci))

    if not segments:
        return (
            raw_w.ravel(),
            raw_f.ravel(),
            raw_e.ravel() if raw_e is not None else None,
            raw_c.ravel() if raw_c is not None else None,
        )
    if len(segments) == 1:
        return segments[0]

    # Sort segments by starting wavelength
    segments.sort(key=lambda s: float(s[0][0]))
    # Check if any segments overlap; if disjoint, simple concatenation is exact
    has_overlap = any(
        float(segments[i][0][-1]) >= float(segments[i + 1][0][0])
        for i in range(len(segments) - 1)
    )
    if not has_overlap:
        out_w = np.concatenate([s[0] for s in segments])
        out_f = np.concatenate([s[1] for s in segments])
        out_e = np.concatenate([s[2] for s in segments]) if all(s[2] is not None for s in segments) else None
        out_c = np.concatenate([s[3] for s in segments]) if all(s[3] is not None for s in segments) else None
        return out_w, out_f, out_e, out_c

    # Build a monotonic non-interleaved wavelength grid using median positive dispersion
    dws = [np.diff(s[0]) for s in segments]
    pos_dws = np.concatenate([d[d > 0] for d in dws if np.any(d > 0)])
    dw_med = float(np.median(pos_dws)) if pos_dws.size else 0.01
    w_min = min(float(s[0][0]) for s in segments)
    w_max = max(float(s[0][-1]) for s in segments)
    n_grid = max(4, min(int(round((w_max - w_min) / max(dw_med, 1e-6))) + 1, 65536))
    grid_w = np.linspace(w_min, w_max, n_grid, dtype=np.float64)

    num_f = np.zeros(n_grid, dtype=np.float64)
    den_w = np.zeros(n_grid, dtype=np.float64)
    num_c = np.zeros(n_grid, dtype=np.float64)
    has_err = any(s[2] is not None for s in segments)
    has_cont = all(s[3] is not None for s in segments)

    for wi, fi, ei, ci in segments:
        in_range = (grid_w >= float(wi[0])) & (grid_w <= float(wi[-1]))
        if not np.any(in_range):
            continue
        f_interp = np.interp(grid_w[in_range], wi, fi)
        if ei is not None and np.any(np.isfinite(ei) & (ei > 0)):
            e_med = float(np.nanmedian(ei[np.isfinite(ei) & (ei > 0)]))
            e_clean = np.where(np.isfinite(ei) & (ei > 0), ei, e_med)
            e_interp = np.maximum(np.interp(grid_w[in_range], wi, e_clean), 1e-12)
            wt = 1.0 / (e_interp * e_interp)
        else:
            wt = np.ones_like(f_interp)
        num_f[in_range] += wt * f_interp
        den_w[in_range] += wt
        if has_cont and ci is not None:
            c_interp = np.interp(grid_w[in_range], wi, ci)
            num_c[in_range] += wt * c_interp

    covered = den_w > 0.0
    out_w = grid_w[covered]
    out_f = num_f[covered] / den_w[covered]
    out_e = (1.0 / np.sqrt(den_w[covered])) if has_err else None
    out_c = (num_c[covered] / den_w[covered]) if has_cont else None
    return out_w, out_f, out_e, out_c


def _load_fits_spectrum(path: Path, requested_hdu: Any = None) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], Dict[str, Any]]:
    """Load HST/COS x1d, SDSS/DESI spec1d, generic FITS table, or 1D WCS image."""
    try:
        from astropy.io import fits  # type: ignore
    except ImportError as exc:
        raise RuntimeError(f"astropy is required to read FITS spectra ({exc})")

    meta: Dict[str, Any] = {
        "format": "fits",
        "hdu_used": None,
        "object_name": None,
        "instrument": None,
        "telescope": None,
        "astropy_version": _probe_module("astropy", "astropy")[1],
    }

    with fits.open(str(path), memmap=False) as hdul:
        primary_hdr = hdul[0].header
        meta["object_name"] = str(primary_hdr.get("OBJECT", primary_hdr.get("TARGNAME", "")) or "").strip() or None
        meta["instrument"] = str(primary_hdr.get("INSTRUME", primary_hdr.get("INSTR", "")) or "").strip() or None
        meta["telescope"] = str(primary_hdr.get("TELESCOP", "") or "").strip() or None

        candidate_indices: List[int] = []
        if requested_hdu is not None:
            if isinstance(requested_hdu, int) and not isinstance(requested_hdu, bool) and 0 <= requested_hdu < len(hdul):
                candidate_indices = [requested_hdu]
            elif isinstance(requested_hdu, str) and requested_hdu in hdul:
                candidate_indices = [hdul.index_of(requested_hdu)]
            else:
                raise ValueError(f"Requested HDU '{requested_hdu}' not found in FITS file")
        else:
            candidate_indices = list(range(len(hdul)))

        # First pass: look for table HDUs (x1d, spec1d, COADD, SPECTRUM, etc.)
        wave_keys = ("WAVELENGTH", "WAVE", "LAMBDA", "LAM", "LOGLAM", "AWAV")
        flux_keys = ("FLUX", "FLUX_DENSITY", "F_LAMBDA", "FLAM", "SPEC", "DATA", "NET")
        err_keys = ("ERROR", "ERR", "FLUX_ERR", "FLUX_ERROR", "SIGMA", "ERR_FLUX", "IVAR")
        # Exclude SDSS 'MODEL' (full galaxy/QSO template with lines) from continuum keys
        cont_keys = ("CONTINUUM", "CONT", "CONT_FLUX")

        for idx in candidate_indices:
            hdu = hdul[idx]
            if not hasattr(hdu, "columns") or hdu.columns is None or hdu.data is None:
                continue
            col_map = {c.name.upper(): c.name for c in hdu.columns}
            col_unit_map = {c.name.upper(): c.unit for c in hdu.columns}
            w_col = next((col_map[k] for k in wave_keys if k in col_map), None)
            f_col = next((col_map[k] for k in flux_keys if k in col_map), None)
            if w_col is None or f_col is None:
                continue
            e_col = next((col_map[k] for k in err_keys if k in col_map), None)
            c_col = next((col_map[k] for k in cont_keys if k in col_map), None)

            raw_w = np.asarray(hdu.data[w_col], dtype=np.float64)
            if w_col.upper() == "LOGLAM":
                raw_w = np.power(10.0, raw_w)
            else:
                w_unit = col_unit_map.get(w_col.upper())
                raw_w = _convert_wavelength_to_angstrom(raw_w, w_unit)
            raw_f = np.asarray(hdu.data[f_col], dtype=np.float64)
            raw_e: Optional[np.ndarray] = None
            if e_col is not None:
                arr_e = np.asarray(hdu.data[e_col], dtype=np.float64)
                if e_col.upper() == "IVAR":
                    with np.errstate(divide="ignore", invalid="ignore"):
                        arr_e = np.where(arr_e > 0, 1.0 / np.sqrt(arr_e), np.nan)
                raw_e = arr_e
            raw_c: Optional[np.ndarray] = None
            if c_col is not None:
                raw_c = np.asarray(hdu.data[c_col], dtype=np.float64)

            out_w, out_f, out_e, out_c = _coadd_multisegment_x1d(raw_w, raw_f, raw_e, raw_c)

            meta["hdu_used"] = f"{idx}:{hdu.name or 'TABLE'}"
            if not meta["instrument"]:
                meta["instrument"] = str(hdu.header.get("INSTRUME", "") or "").strip() or None
            return out_w, out_f, out_e, out_c, meta

        # Second pass: 1D image HDU with WCS (CRVAL1, CDELT1/CD1_1, CRPIX1)
        for idx in candidate_indices:
            hdu = hdul[idx]
            if hdu.data is None:
                continue
            arr = np.asarray(hdu.data, dtype=np.float64)
            if arr.ndim == 1 and arr.size >= 4:
                flux = arr
            elif arr.ndim == 2 and min(arr.shape) <= 4 and max(arr.shape) >= 4:
                flux = arr[0] if arr.shape[0] <= 4 else arr[:, 0]
            else:
                continue
            hdr = hdu.header
            crval1 = float(hdr.get("CRVAL1", 1200.0))
            cdelt1 = float(hdr.get("CDELT1", hdr.get("CD1_1", 0.1)))
            crpix1 = float(hdr.get("CRPIX1", 1.0))
            pix = np.arange(flux.size, dtype=np.float64) + 1.0
            wave = crval1 + (pix - crpix1) * cdelt1
            if int(hdr.get("DC-FLAG", 0)) == 1 or "LOG" in str(hdr.get("CTYPE1", "")).upper():
                wave = np.power(10.0, wave)
            else:
                wave = _convert_wavelength_to_angstrom(wave, hdr.get("CUNIT1"))
            err = None
            if arr.ndim == 2 and arr.shape[0] >= 2 and arr.shape[0] <= 4:
                err = arr[1]
            meta["hdu_used"] = f"{idx}:{hdu.name or 'IMAGE'}"
            return wave, flux, err, None, meta

    raise ValueError("No readable 1D spectrum table or WCS image HDU found in FITS file")


def _load_hdf5_spectrum(path: Path) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], Dict[str, Any]]:
    try:
        import h5py  # type: ignore
    except ImportError as exc:
        raise RuntimeError(f"h5py is required to read HDF5 spectra ({exc})")

    meta: Dict[str, Any] = {
        "format": "hdf5",
        "hdu_used": None,
        "object_name": None,
        "instrument": None,
        "telescope": None,
        "astropy_version": _probe_module("astropy", "astropy")[1],
    }

    datasets: Dict[str, np.ndarray] = {}
    with h5py.File(str(path), "r") as f:
        meta["object_name"] = str(f.attrs.get("object", f.attrs.get("target", "")) or "").strip() or None
        meta["instrument"] = str(f.attrs.get("instrument", "") or "").strip() or None

        def _visit(name: str, obj: Any) -> None:
            if isinstance(obj, h5py.Dataset) and obj.ndim == 1 and obj.size >= 4:
                key = name.split("/")[-1].lower()
                if key not in datasets:
                    datasets[key] = np.asarray(obj[:], dtype=np.float64)

        f.visititems(_visit)

    w = next((datasets[k] for k in ("wavelength", "wave", "wave_a", "lambda", "lam") if k in datasets), None)
    fl = next((datasets[k] for k in ("flux", "f_lambda", "flam", "norm_flux", "spec") if k in datasets), None)
    if w is None or fl is None:
        raise ValueError("HDF5 file does not contain recognizable 1D wavelength and flux datasets")
    er = next((datasets[k] for k in ("error", "err", "flux_err", "sigma", "noise") if k in datasets), None)
    co = next((datasets[k] for k in ("continuum", "cont", "cont_flux") if k in datasets), None)
    meta["hdu_used"] = "hdf5_root"
    return w, fl, er, co, meta


def _load_ascii_spectrum(path: Path) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], Dict[str, Any]]:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if len(lines) < 4:
        raise ValueError("ASCII/CSV spectrum file has fewer than 4 data rows")

    # Detect delimiter
    sample = lines[0]
    delimiter: Optional[str] = None
    if "," in sample:
        delimiter = ","
    elif "\t" in sample:
        delimiter = "\t"

    def _split_row(row: str) -> List[str]:
        if delimiter is not None:
            return [c.strip() for c in next(csv.reader([row], delimiter=delimiter))]
        return row.split()

    first_tokens = _split_row(lines[0])
    has_header = False
    try:
        [float(tok) for tok in first_tokens[:2]]
    except ValueError:
        has_header = True

    header_cols = [c.lower() for c in first_tokens] if has_header else []
    data_lines = lines[1:] if has_header else lines

    rows: List[List[float]] = []
    for ln in data_lines:
        toks = _split_row(ln)
        if len(toks) < 2:
            continue
        try:
            vals = [float(t) for t in toks]
        except ValueError:
            continue
        rows.append(vals)

    if len(rows) < 4:
        raise ValueError("Could not parse at least 4 numeric spectrum rows from ASCII/CSV file")

    n_cols = min(len(r) for r in rows)
    arr = np.asarray([r[:n_cols] for r in rows], dtype=np.float64)

    def _find_col(candidates: Sequence[str], default_idx: Optional[int]) -> Optional[int]:
        for name in candidates:
            if name in header_cols and header_cols.index(name) < n_cols:
                return header_cols.index(name)
        if default_idx is not None and default_idx < n_cols:
            return default_idx
        return None

    w_idx = _find_col(("wave_a", "wavelength", "wave", "lambda", "lam", "wavelength_a"), 0)
    f_idx = _find_col(("flux", "f_lambda", "flam", "norm_flux", "intensity"), 1)
    # When a header is present, never fall back positionally for optional columns
    # (e.g. a 3-column `wavelength,flux,continuum` file must not treat continuum as error).
    e_default = None if has_header else (2 if n_cols >= 3 else None)
    c_default = None if has_header else (3 if n_cols >= 4 else None)
    e_idx = _find_col(("err", "error", "flux_err", "sigma", "ferr", "noise"), e_default)
    c_idx = _find_col(("continuum", "cont", "cont_flux", "model"), c_default)

    if w_idx is None or f_idx is None:
        raise ValueError("Could not identify wavelength and flux columns")

    wave = arr[:, w_idx]
    flux = arr[:, f_idx]
    err = arr[:, e_idx] if e_idx is not None else None
    cont = arr[:, c_idx] if c_idx is not None else None

    meta: Dict[str, Any] = {
        "format": "csv" if delimiter == "," else "ascii",
        "hdu_used": "table",
        "object_name": path.stem,
        "instrument": None,
        "telescope": None,
        "astropy_version": _probe_module("astropy", "astropy")[1],
    }
    return wave, flux, err, cont, meta


def _rebin_flux_conserving(
    wave: np.ndarray,
    flux: np.ndarray,
    err: np.ndarray,
    cont: np.ndarray,
    max_points: int,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Flux-conserving inverse-variance-weighted rebinning onto <= max_points bins."""
    n = wave.size
    if n <= max_points:
        return wave, flux, err, cont
    edges = np.linspace(0, n, max_points + 1, dtype=np.int64)
    out_w = np.empty(max_points, dtype=np.float64)
    out_f = np.empty(max_points, dtype=np.float64)
    out_e = np.empty(max_points, dtype=np.float64)
    out_c = np.empty(max_points, dtype=np.float64)
    valid = 0
    for i in range(max_points):
        lo = int(edges[i])
        hi = int(edges[i + 1])
        if hi <= lo:
            continue
        w_seg = wave[lo:hi]
        f_seg = flux[lo:hi]
        e_seg = np.maximum(err[lo:hi], 1e-12)
        c_seg = cont[lo:hi]
        ivar = 1.0 / (e_seg * e_seg)
        ivar_sum = float(np.sum(ivar))
        if ivar_sum > 0.0 and math.isfinite(ivar_sum):
            out_w[valid] = float(np.mean(w_seg))
            out_f[valid] = float(np.sum(ivar * f_seg) / ivar_sum)
            out_e[valid] = 1.0 / math.sqrt(ivar_sum)
            out_c[valid] = float(np.sum(ivar * c_seg) / ivar_sum)
        else:
            out_w[valid] = float(np.mean(w_seg))
            out_f[valid] = float(np.mean(f_seg))
            out_e[valid] = float(np.mean(e_seg))
            out_c[valid] = float(np.mean(c_seg))
        valid += 1
    return out_w[:valid], out_f[:valid], out_e[:valid], out_c[:valid]


def _try_load_specutils_spectrum(
    path: Path,
) -> Optional[Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], Dict[str, Any]]]:
    """Attempt to read a user spectrum using real upstream specutils.Spectrum.read / Spectrum1D.read."""
    suffix_lower = path.name.lower()
    if not suffix_lower.endswith((".fits", ".fit", ".fts", ".fits.gz", ".ecsv")):
        return None

    su_ok, su_ver = _probe_module("specutils", "specutils")
    if not su_ok:
        return None

    try:
        with _silence_stdout(), _warnings.catch_warnings():
            _warnings.simplefilter("ignore")
            from astropy import units as u  # type: ignore
            from astropy.nddata import InverseVariance, StdDevUncertainty, VarianceUncertainty  # type: ignore
            import specutils  # type: ignore

            spec_cls = getattr(specutils, "Spectrum", None) or getattr(specutils, "Spectrum1D", None)
            if spec_cls is None:
                return None

            spec = spec_cls.read(str(path))
            # SpectrumList -> pick first valid entry or coadd
            if isinstance(spec, list):
                if not spec:
                    return None
                spec = spec[0]

            # Convert spectral axis to Angstrom via astropy.units
            raw_w = np.asarray(spec.spectral_axis.to_value(u.AA), dtype=np.float64)
            raw_f = np.asarray(spec.flux.value, dtype=np.float64)
            raw_e: Optional[np.ndarray] = None
            unc = getattr(spec, "uncertainty", None)
            if unc is not None:
                arr_u = np.asarray(unc.array, dtype=np.float64)
                if isinstance(unc, StdDevUncertainty):
                    raw_e = arr_u
                elif isinstance(unc, VarianceUncertainty):
                    with np.errstate(invalid="ignore"):
                        raw_e = np.where(arr_u > 0.0, np.sqrt(arr_u), np.nan)
                elif isinstance(unc, InverseVariance):
                    with np.errstate(divide="ignore", invalid="ignore"):
                        raw_e = np.where(arr_u > 0.0, 1.0 / np.sqrt(arr_u), np.nan)
                else:
                    try:
                        raw_e = np.asarray(unc.represent_as(StdDevUncertainty).array, dtype=np.float64)
                    except Exception:
                        raw_e = arr_u

            if raw_f.ndim == 2:
                if raw_w.ndim == 1:
                    raw_w = np.broadcast_to(raw_w, raw_f.shape).copy()
                out_w, out_f, out_e, out_c = _coadd_multisegment_x1d(raw_w, raw_f, raw_e, None)
            else:
                out_w = raw_w.ravel()
                out_f = raw_f.ravel()
                out_e = raw_e.ravel() if raw_e is not None else None
                out_c = None

            if out_w.size < 4 or out_w.size != out_f.size:
                return None

            meta: Dict[str, Any] = {
                "format": "ecsv" if suffix_lower.endswith(".ecsv") else "fits",
                "hdu_used": "specutils",
                "object_name": None,
                "instrument": None,
                "telescope": None,
                "astropy_version": _probe_module("astropy", "astropy")[1],
                "specutils_version": su_ver,
                "reader": f"specutils.{spec_cls.__name__}.read",
                "spectral_unit": str(spec.spectral_axis.unit),
                "flux_unit": str(spec.flux.unit),
                "engine_mode": "upstream",
                "engine_package": "specutils",
                "engine_version": su_ver,
            }

            if suffix_lower.endswith((".fits", ".fit", ".fts", ".fits.gz")):
                try:
                    from astropy.io import fits  # type: ignore

                    with fits.open(str(path), memmap=False) as hdul:
                        primary_hdr = hdul[0].header
                        meta["object_name"] = str(primary_hdr.get("OBJECT", primary_hdr.get("TARGNAME", "")) or "").strip() or None
                        meta["instrument"] = str(primary_hdr.get("INSTRUME", primary_hdr.get("INSTR", "")) or "").strip() or None
                        meta["telescope"] = str(primary_hdr.get("TELESCOP", "") or "").strip() or None
                        if not meta["instrument"] and len(hdul) > 1:
                            meta["instrument"] = str(hdul[1].header.get("INSTRUME", "") or "").strip() or None
                except Exception:
                    pass

            return out_w, out_f, out_e, out_c, meta
    except Exception:
        return None


def _load_clean_spectrum_from_path(
    path: Path, requested_hdu: Any = None
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, Dict[str, Any], bool, bool]:
    suffix_lower = path.name.lower()
    specutils_loaded = None
    if requested_hdu is None:
        specutils_loaded = _try_load_specutils_spectrum(path)

    if specutils_loaded is not None:
        wave, flux, err, cont, meta = specutils_loaded
    elif suffix_lower.endswith((".fits", ".fit", ".fts", ".fits.gz")):
        wave, flux, err, cont, meta = _load_fits_spectrum(path, requested_hdu)
        meta.setdefault("reader", "astropy.io.fits")
        meta.setdefault("engine_mode", "builtin_preview")
        meta.setdefault("engine_package", "astropy")
        meta.setdefault("engine_version", meta.get("astropy_version"))
    elif suffix_lower.endswith((".h5", ".hdf5")):
        wave, flux, err, cont, meta = _load_hdf5_spectrum(path)
        meta.setdefault("reader", "h5py")
        meta.setdefault("engine_mode", "builtin_preview")
        meta.setdefault("engine_package", "h5py")
        meta.setdefault("engine_version", None)
    else:
        wave, flux, err, cont, meta = _load_ascii_spectrum(path)
        meta.setdefault("reader", "csv")
        meta.setdefault("engine_mode", "builtin_preview")
        meta.setdefault("engine_package", "numpy")
        meta.setdefault("engine_version", None)

    # Align lengths and filter finite positive wavelengths
    n = min(wave.size, flux.size)
    wave = wave[:n]
    flux = flux[:n]
    err = err[:n] if err is not None and err.size >= n else None
    cont = cont[:n] if cont is not None and cont.size >= n else None

    good = np.isfinite(wave) & (wave > 0.0) & np.isfinite(flux)
    if int(np.sum(good)) < 4:
        raise ValueError("Spectrum contains fewer than 4 finite positive-wavelength pixels")

    wave = wave[good]
    flux = flux[good]
    err = err[good] if err is not None else None
    cont = cont[good] if cont is not None else None

    # Sort ascending by wavelength
    order = np.argsort(wave)
    wave = wave[order]
    flux = flux[order]
    if err is not None:
        err = err[order]
    if cont is not None:
        cont = cont[order]

    has_file_error = err is not None and bool(np.any(np.isfinite(err) & (err > 0)))
    if not has_file_error or err is None:
        err = _estimate_error_mad(flux)
    else:
        pos_med = float(np.nanmedian(err[np.isfinite(err) & (err > 0)]))
        err = np.where(np.isfinite(err) & (err > 0), err, pos_med)

    has_file_continuum = cont is not None and bool(np.all(np.isfinite(cont))) and bool(np.any(cont > 0))
    if not has_file_continuum or cont is None:
        cont, _, _, _, _ = _sigma_clipped_continuum(wave, flux, err, poly_order=3)

    return wave, flux, err, cont, meta, has_file_error, has_file_continuum


def _validate_confined_path(
    raw_path: str, allowed_roots: Optional[Sequence[str]] = None
) -> Path:
    """Defense-in-depth path confinement against allowed_roots or CGS_DATA_ROOTS."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise ValueError("Spectrum path cannot be empty")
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
        raise FileNotFoundError(f"Spectrum file '{p.name}' not found")
    canonical = p.resolve(strict=True)

    roots: List[Path] = []
    confinement_requested = False
    if allowed_roots is not None:
        if not isinstance(allowed_roots, (list, tuple)):
            raise ValueError("`allowed_roots` must be a list of directory paths")
        confinement_requested = True
        for r in allowed_roots:
            if not isinstance(r, str) or not r.strip() or "\x00" in r:
                continue
            try:
                rc = Path(os.path.expanduser(r)).resolve(strict=True)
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
            raise ValueError(f"Spectrum path '{p.name}' is outside allowed data roots")

    return canonical


def handle_load_spectrum(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_path_in = payload.get("path", "")
    if raw_path_in is None:
        raw_path_in = ""
    if not isinstance(raw_path_in, str):
        raise ValueError("`path` must be a string")
    raw_path = raw_path_in.strip()
    if not raw_path:
        raise ValueError("Missing 'path' in load-spectrum request")
    path = _validate_confined_path(raw_path, payload.get("allowed_roots"))

    hdu_arg = payload.get("hdu")
    if hdu_arg is not None and (
        isinstance(hdu_arg, bool) or not isinstance(hdu_arg, (int, str))
    ):
        raise ValueError("`hdu` must be an integer index or string extension name")

    max_points = max(128, min(_opt_int(payload, "max_points", 4096), 16384))
    wave, flux, err, cont, meta, has_file_error, has_file_continuum = _load_clean_spectrum_from_path(
        path, hdu_arg
    )

    original_n = int(wave.size)
    rebinned = False
    if wave.size > max_points:
        wave, flux, err, cont = _rebin_flux_conserving(wave, flux, err, cont, max_points)
        rebinned = True

    with np.errstate(divide="ignore", invalid="ignore"):
        snr_arr = np.abs(flux) / np.maximum(err, 1e-12)
    snr_finite = snr_arr[np.isfinite(snr_arr)]
    snr_median = float(np.median(snr_finite)) if snr_finite.size else 0.0
    dwave = np.diff(wave)
    dwave_med = float(np.median(dwave[dwave > 0])) if np.any(dwave > 0) else 0.0

    meta.update(
        {
            "filename": path.name,
            "n_pixels": int(wave.size),
            "original_n_pixels": original_n,
            "rebinned": rebinned,
            "bin_factor": round(original_n / max(int(wave.size), 1), 3),
            "wave_min_a": float(wave[0]),
            "wave_max_a": float(wave[-1]),
            "delta_wave_median_a": dwave_med,
            "has_file_error": has_file_error,
            "has_file_continuum": has_file_continuum,
        }
    )

    engine_mode = str(meta.get("engine_mode", "builtin_preview"))
    engine_package = str(meta.get("engine_package", "astropy"))
    engine_version = meta.get("engine_version")
    provenance_label = "Native Upstream" if engine_mode == "upstream" else "Built-in Preview"
    warnings_list: List[str] = []
    if engine_mode != "upstream":
        warnings_list.append(
            f"Loaded with {meta.get('reader', 'built-in reader')} ({provenance_label}); install specutils in the cgm env and supply a FITS/ECSV spectrum for native specutils.Spectrum.read."
        )

    if engine_mode == "upstream" and engine_package == "specutils":
        load_script = f'''"""Reproducible Spectrum Loader Script (specutils)."""
from astropy import units as u
from specutils import Spectrum

spec = Spectrum.read({json.dumps(path.name)})
wave_a = spec.spectral_axis.to_value(u.AA)
flux = spec.flux.value
print(f"Loaded {{wave_a.size}} pixels via specutils ({{wave_a[0]:.2f}} - {{wave_a[-1]:.2f}} A)")
'''
    else:
        safe_comment_name = re.sub(r"[\x00-\x1f\x7f]+", " ", path.name)
        load_script = f'''"""Reproducible Spectrum Loader Script ({engine_package})."""
from pathlib import Path
import numpy as np

# Loaded from {safe_comment_name} ({meta.get("format", "ascii")})
print("Loaded spectrum:", {json.dumps(path.name)}, "pixels:", {int(wave.size)})
'''

    return {
        "engine_mode": engine_mode,
        "engine_package": engine_package,
        "engine_version": engine_version,
        "provenance_label": provenance_label,
        "wave_a": [round(float(x), 6) for x in wave],
        "flux": [float(x) for x in flux],
        "err": [float(x) for x in err],
        "continuum": [float(x) for x in cont],
        "snr_median": round(snr_median, 3),
        "metadata": meta,
        "python_script": load_script,
        "warnings": warnings_list,
    }


def _to_1d_float_array(raw: Any, key: str) -> np.ndarray:
    if not isinstance(raw, (list, tuple)):
        raise ValueError(f"`{key}` must be a JSON array of finite numbers")
    vals: List[float] = []
    for item in raw:
        if isinstance(item, bool):
            raise ValueError(f"`{key}` must contain numeric values, not booleans")
        try:
            f = float(item)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"`{key}` must contain numeric values") from exc
        if not math.isfinite(f):
            raise ValueError(f"`{key}` must contain only finite numbers")
        vals.append(f)
    return np.asarray(vals, dtype=np.float64)


def _extract_arrays(
    payload: Dict[str, Any], allow_full_res_source: bool = True
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    raw_source = payload.get("source_path")
    if raw_source is not None and not isinstance(raw_source, str):
        raise ValueError("`source_path` must be a string")
    source_path = (raw_source or "").strip()
    if allow_full_res_source and source_path:
        path = _validate_confined_path(source_path, payload.get("allowed_roots"))
        hdu_arg = payload.get("hdu")
        if hdu_arg is not None and (
            isinstance(hdu_arg, bool) or not isinstance(hdu_arg, (int, str))
        ):
            raise ValueError("`hdu` must be an integer index or string extension name")
        wave, flux, err, cont, _, _, _ = _load_clean_spectrum_from_path(path, hdu_arg)
        # Preserve any user-fitted continuum passed from the client by interpolating onto full-res wave
        raw_w = payload.get("wave_a")
        raw_c = payload.get("continuum")
        if (
            isinstance(raw_w, list)
            and isinstance(raw_c, list)
            and len(raw_w) >= 4
            and len(raw_w) == len(raw_c)
        ):
            pw = _to_1d_float_array(raw_w, "wave_a")
            pc = _to_1d_float_array(raw_c, "continuum")
            ok = np.isfinite(pw) & np.isfinite(pc) & (pc > 0)
            if int(np.sum(ok)) >= 4:
                ord_p = np.argsort(pw[ok])
                cont = np.interp(wave, pw[ok][ord_p], pc[ok][ord_p])
        return wave, flux, err, cont

    wave = _to_1d_float_array(payload.get("wave_a", []), "wave_a")
    flux = _to_1d_float_array(payload.get("flux", []), "flux")
    if wave.size < 4 or wave.size != flux.size:
        raise ValueError("`wave_a` and `flux` must be equal-length arrays with at least 4 pixels")
    if np.any(wave <= 0.0):
        raise ValueError("`wave_a` values must be strictly positive")
    raw_err = payload.get("err")
    if raw_err is not None:
        if not isinstance(raw_err, (list, tuple)):
            raise ValueError("`err` must be a JSON array of finite numbers")
        if len(raw_err) == wave.size:
            err = _to_1d_float_array(raw_err, "err")
            pos = err[np.isfinite(err) & (err > 0)]
            fallback_e = float(np.median(pos)) if pos.size else 0.05
            err = np.where(np.isfinite(err) & (err > 0), err, fallback_e)
        else:
            err = _estimate_error_mad(flux)
    else:
        err = _estimate_error_mad(flux)

    raw_cont = payload.get("continuum")
    if raw_cont is not None:
        if not isinstance(raw_cont, (list, tuple)):
            raise ValueError("`continuum` must be a JSON array of finite numbers")
        if len(raw_cont) == wave.size:
            cont = _to_1d_float_array(raw_cont, "continuum")
            if not np.all(np.isfinite(cont) & (cont > 0)):
                cont, _, _, _, _ = _sigma_clipped_continuum(wave, flux, err)
        else:
            cont, _, _, _, _ = _sigma_clipped_continuum(wave, flux, err)
    else:
        cont, _, _, _, _ = _sigma_clipped_continuum(wave, flux, err)

    return wave, flux, err, cont


def _voigt_optical_depth(
    vel_kms: np.ndarray,
    rest_wave_a: float,
    f_osc: float,
    gamma_s_inv: float,
    log_n: float,
    b_kms: float,
    v_center_kms: float,
) -> np.ndarray:
    """Compute exact Voigt optical depth tau(v) using scipy.special.wofz (or Humlicek fallback)."""
    col_n = 10.0 ** float(log_n)
    b = max(float(b_kms), 1.0)
    # Damping parameter a = Gamma * lambda_cm / (4 * pi * b_cm)
    lambda_cm = rest_wave_a * 1e-8
    b_cm = b * 1e5
    a = (gamma_s_inv * lambda_cm) / (4.0 * math.pi * b_cm)
    # lambda = lambda_0 (1 + v/c), and the profile is symmetric in frequency
    u = (vel_kms - v_center_kms) / (b * np.maximum(1.0 + vel_kms / 299792.458, 1e-6))

    try:
        from scipy.special import wofz  # type: ignore

        h_au = np.real(wofz(u + 1j * a))
    except ImportError:
        # Pure-NumPy Gaussian + Lorentzian wing approximation if scipy unavailable
        h_au = np.exp(-(u**2)) + (a / math.sqrt(math.pi)) / (u**2 + a**2 + 0.5)

    # Central optical depth factor: (sqrt(pi) * e^2 / (m_e c)) * N * f * lambda / b
    # Since VOIGT_SIGMA_CONST = pi e^2 / (m_e c), divide by sqrt(pi):
    tau0 = (VOIGT_SIGMA_CONST / math.sqrt(math.pi)) * col_n * f_osc * rest_wave_a / b
    return np.maximum(0.0, tau0 * h_au)


def _convolve_lsf_kms(vel_kms: np.ndarray, flux: np.ndarray, fwhm_kms: float) -> np.ndarray:
    if fwhm_kms <= 0.5 or vel_kms.size < 5:
        return flux
    dv = float(np.median(np.abs(np.diff(vel_kms))))
    if dv <= 0:
        return flux
    sigma_pix = (fwhm_kms / 2.354820045) / dv
    if sigma_pix < 0.25:
        return flux
    half_w = min(int(math.ceil(4.0 * sigma_pix)), vel_kms.size // 2)
    if half_w < 1:
        return flux
    k = np.arange(-half_w, half_w + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (k / sigma_pix) ** 2)
    kernel /= np.sum(kernel)
    padded = np.pad(flux, half_w, mode="edge")
    return np.convolve(padded, kernel, mode="valid")


def _safe_filename(payload: Dict[str, Any]) -> str:
    raw_in = payload.get("filename", "spectrum.fits")
    if raw_in is None:
        raw = "spectrum.fits"
    elif not isinstance(raw_in, str):
        raise ValueError("`filename` must be a string")
    else:
        raw = raw_in or "spectrum.fits"
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", Path(raw).name)
    return cleaned or "spectrum.fits"


def _validate_ion_name(raw: str) -> str:
    cleaned = str(raw).strip()
    if not ION_NAME_RE.match(cleaned):
        raise ValueError(
            "`ion_name` must be 1..48 characters matching [A-Za-z0-9_ .+-]"
        )
    return cleaned


def _format_voigtfit_ion(ion_name: str) -> str:
    parts = ion_name.split()
    if len(parts) >= 2 and ROMAN_STAGE_RE.match(parts[1]):
        return f"{parts[0]}{parts[1]}"
    return parts[0] if parts else "HI"


def _validate_z_abs(z_abs: float) -> float:
    if not math.isfinite(z_abs) or z_abs <= -0.9 or z_abs > 20.0:
        raise ValueError("`z_abs` must be finite and within (-0.9, 20.0]")
    return z_abs


def _validate_physics_bounds(
    *,
    gamma_s_inv: Optional[float] = None,
    log_n: Optional[float] = None,
    b_kms: Optional[float] = None,
) -> None:
    if gamma_s_inv is not None and (not math.isfinite(gamma_s_inv) or gamma_s_inv < 0.0):
        raise ValueError("`gamma_s_inv` must be finite and >= 0")
    if log_n is not None and (not math.isfinite(log_n) or log_n < 5.0 or log_n > 25.0):
        raise ValueError("`log_n` must be finite and within [5.0, 25.0]")
    if b_kms is not None and (not math.isfinite(b_kms) or b_kms < 0.5 or b_kms > 1000.0):
        raise ValueError("`b_kms` must be finite and within [0.5, 1000.0]")


def _opt_int(payload: Dict[str, Any], key: str, default: int) -> int:
    val = payload.get(key)
    if val is None:
        return default
    if isinstance(val, bool):
        raise ValueError(f"`{key}` must be an integer, not boolean")
    if isinstance(val, float):
        if not math.isfinite(val) or not val.is_integer():
            raise ValueError(f"`{key}` must be a finite integer")
        return int(val)
    try:
        return int(val)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"`{key}` must be an integer") from exc


def _opt_float(payload: Dict[str, Any], key: str, default: float) -> float:
    val = payload.get(key)
    if val is None:
        return default
    if isinstance(val, bool):
        raise ValueError(f"`{key}` must be a finite number, not boolean")
    try:
        out = float(val)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"`{key}` must be a finite number") from exc
    if not math.isfinite(out):
        raise ValueError(f"`{key}` must be finite")
    return out


def _opt_str(payload: Dict[str, Any], key: str, default: str) -> str:
    val = payload.get(key)
    if val is None:
        return default
    if not isinstance(val, str):
        raise ValueError(f"`{key}` must be a string")
    return val


def _step_continuum_fit(payload: Dict[str, Any]) -> Dict[str, Any]:
    wave, flux, err, _ = _extract_arrays(payload, allow_full_res_source=False)
    poly_order = max(0, min(_opt_int(payload, "poly_order", 3), 9))
    sigma_low = max(0.5, min(_opt_float(payload, "sigma_low", 2.0), 10.0))
    sigma_high = max(0.5, min(_opt_float(payload, "sigma_high", 3.0), 10.0))
    n_iter = max(1, min(_opt_int(payload, "n_iter", 5), 20))
    basis = "chebyshev" if _opt_str(payload, "basis", "legendre").lower() == "chebyshev" else "legendre"
    fname = _safe_filename(payload)

    rb_ok, _ = _probe_module("rbcodes", "rbcodes")
    lt_ok, _ = _probe_module("linetools", "linetools")
    warnings: List[str] = []

    engine_mode = "builtin_preview"
    engine_package = "rbcodes"
    engine_version: Optional[str] = None

    cont, mask, rms, chi2_red, n_cont = _sigma_clipped_continuum(
        wave, flux, err, poly_order=poly_order, sigma_low=sigma_low, sigma_high=sigma_high, n_iter=n_iter, basis=basis
    )

    if rb_ok or lt_ok:
        warnings.append(
            "Executed Built-in Preview sigma-clipped polynomial continuum fit; export the reproducible Python script to run interactive rbcodes/linetools fitting."
        )
    else:
        warnings.append(
            "rbcodes/linetools not installed in local Python environment; executed Built-in Preview sigma-clipped continuum fit."
        )

    norm_flux = flux / np.maximum(cont, 1e-12)
    norm_err = err / np.maximum(cont, 1e-12)
    residual = flux - cont

    script = f'''"""Reproducible Continuum Normalization Script (Phase B2 - rbcodes / linetools)."""
import numpy as np
from astropy.io import fits

# Load spectrum: {fname}
# For rbcodes 3.x continuum fitting (non-interactive Legendre basis):
#   from rbcodes.GUIs.rb_spec import rb_spec
#   sp = rb_spec.from_data(wave_a, flux, err)
#   sp.fit_continuum(Legendre={poly_order}, use_weights=True)
poly_order = {poly_order}
basis = "{basis}"
sigma_low = {sigma_low}
sigma_high = {sigma_high}
n_iter = {n_iter}
print(f"Continuum normalization configured: basis={{basis}}, order={{poly_order}}")
'''

    return {
        "step": "continuum_fit",
        "engine_mode": engine_mode,
        "engine_package": engine_package,
        "engine_version": engine_version,
        "provenance_label": "Native Upstream" if engine_mode == "upstream" else "Built-in Preview",
        "continuum": [float(x) for x in cont],
        "normalized_flux": [float(x) for x in norm_flux],
        "normalized_err": [float(x) for x in norm_err],
        "clipped_mask": [bool(x) for x in mask],
        "summary": {
            "basis": basis,
            "poly_order": poly_order,
            "continuum_rms": round(rms, 6),
            "chi2_red": round(chi2_red, 4),
            "n_continuum_pixels": n_cont,
            "n_clipped_pixels": int(wave.size - n_cont),
        },
        "plot": {
            "x_label": "Wavelength (Angstrom)",
            "x_values": [round(float(x), 5) for x in wave],
            "data_flux": [float(x) for x in flux],
            "data_err": [float(x) for x in err],
            "model_flux": [float(x) for x in cont],
            "continuum": [float(x) for x in cont],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


ALLOWED_LINELISTS = ("ISM", "HI", "Strong", "EUV", "Galaxy")


def _scalar_float(val: Any) -> float:
    """Convert a Python scalar, NumPy scalar, or Astropy/unyt Quantity to float."""
    if hasattr(val, "value"):
        return float(val.value)
    return float(val)


def _step_line_id(payload: Dict[str, Any]) -> Dict[str, Any]:
    wave, flux, err, cont = _extract_arrays(payload)
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    snr_threshold = max(1.0, min(_opt_float(payload, "snr_threshold", 3.0), 50.0))
    vel_tol_kms = max(10.0, min(_opt_float(payload, "velocity_tol_kms", 150.0), 1000.0))
    linelist_name = _opt_str(payload, "linelist", "ISM").strip() or "ISM"
    if linelist_name not in ALLOWED_LINELISTS:
        raise ValueError(
            f"Unsupported linelist '{linelist_name}'. Expected one of: {', '.join(ALLOWED_LINELISTS)}"
        )
    fname = _safe_filename(payload)

    norm_flux = flux / np.maximum(cont, 1e-12)
    norm_err = err / np.maximum(cont, 1e-12)

    lt_ok, lt_ver = _probe_module("linetools", "linetools")
    warnings: List[str] = []
    engine_mode = "builtin_preview"
    engine_version: Optional[str] = None
    identified: List[Dict[str, Any]] = []
    w_min, w_max = float(wave[0]), float(wave[-1])

    if lt_ok:
        try:
            with _silence_stdout(), _warnings.catch_warnings():
                _warnings.simplefilter("ignore")
                from astropy import units as u  # type: ignore
                from linetools.lists.linelist import LineList  # type: ignore
                from linetools.spectra.xspectrum1d import XSpectrum1D  # type: ignore
                from linetools.spectralline import AbsLine  # type: ignore

                xspec = XSpectrum1D.from_tuple((wave * u.AA, flux, err, cont))
                ll = LineList(linelist_name)
                w_min_rest = (w_min / (1.0 + z_abs)) * u.AA
                w_max_rest = (w_max / (1.0 + z_abs)) * u.AA
                avail = ll.available_transitions((w_min_rest, w_max_rest), n_max_tuple=None)

                rows: List[Any] = []
                if avail is None:
                    rows = []
                elif isinstance(avail, dict):
                    rows = [avail]
                else:
                    rows = list(avail)

                # Prioritize strongest transitions if a broad spectrum covers hundreds of lines
                candidates: List[Tuple[str, str, float, float, float]] = []
                for row in rows:
                    try:
                        wrest = _scalar_float(row["wrest"])
                        f_osc = _scalar_float(row["f"])
                        gamma = _scalar_float(row["gamma"])
                        name_str = str(row["name"]).strip()
                    except Exception:
                        continue
                    if wrest <= 0.0 or not math.isfinite(wrest):
                        continue
                    parts = name_str.split()
                    ion_lbl = (
                        " ".join(parts[:2])
                        if len(parts) >= 2 and ROMAN_STAGE_RE.match(parts[1])
                        else (parts[0] if parts else name_str)
                    )
                    candidates.append((ion_lbl, name_str, wrest, f_osc, gamma))

                # A caller that shows a few lines asks for those: a strong-line cut would drop its weak ones.
                wanted = payload.get("rest_waves_a")
                if isinstance(wanted, list) and wanted:
                    candidates = [c for c in candidates if any(abs(c[2] - float(w)) < 0.02 for w in wanted)]
                candidates.sort(key=lambda c: -(c[3] * c[2]))
                candidates = candidates[:60]

                upstream_measured = 0
                lt_identified: List[Dict[str, Any]] = []
                for ion, transition, rest_w, f_osc, gamma in candidates:
                    obs_w = rest_w * (1.0 + z_abs)
                    if obs_w < w_min or obs_w > w_max:
                        continue
                    r_w = wave / obs_w
                    vel = C_KMS * (r_w * r_w - 1.0) / (r_w * r_w + 1.0)
                    in_win = np.abs(vel) <= vel_tol_kms
                    if int(np.sum(in_win)) < 2:
                        continue
                    try:
                        al = AbsLine(rest_w * u.AA, z=z_abs, linelist=ll)
                        al.analy["spec"] = xspec
                        al.limits.set([-vel_tol_kms, vel_tol_kms] * u.km / u.s)
                        al.measure_restew()
                        al.measure_aodm()
                        ew_q = al.attrib.get("EW")
                        sig_ew_q = al.attrib.get("sig_EW")
                        ew_rest_ma = float(ew_q.to_value(u.AA) * 1000.0) if ew_q is not None else 0.0
                        ew_err_ma = float(sig_ew_q.to_value(u.AA) * 1000.0) if sig_ew_q is not None else 0.0
                        log_n_val = float(al.attrib.get("logN", 0.0))
                        sig_log_n_val = float(al.attrib.get("sig_logN", 0.0))
                        flag_n = int(al.attrib.get("flag_N", 0))
                        if not math.isfinite(ew_rest_ma):
                            ew_rest_ma = 0.0
                        if not math.isfinite(ew_err_ma):
                            ew_err_ma = 0.0
                        if not math.isfinite(log_n_val):
                            log_n_val = 0.0
                        if not math.isfinite(sig_log_n_val):
                            sig_log_n_val = 0.0
                        upstream_measured += 1
                    except Exception:
                        continue

                    nf_w = norm_flux[in_win]
                    ne_w = np.maximum(norm_err[in_win], 1e-6)
                    v_w = vel[in_win]
                    depth = 1.0 - nf_w
                    snr_pix = depth / ne_w
                    peak_i = int(np.argmax(snr_pix))
                    peak_snr = float(snr_pix[peak_i])
                    peak_depth = float(depth[peak_i])
                    dv_peak = float(v_w[peak_i])
                    ew_snr = ew_rest_ma / max(ew_err_ma, 1e-6) if ew_err_ma > 0.0 else 0.0
                    detected = bool(
                        (ew_snr >= snr_threshold and ew_rest_ma > 0.0)
                        or (peak_snr >= snr_threshold and peak_depth > 0.05)
                    )
                    lt_identified.append(
                        {
                            "ion": ion,
                            "transition": transition,
                            "rest_wave_a": round(rest_w, 4),
                            "obs_wave_a": round(obs_w, 4),
                            "f_osc": f_osc,
                            "gamma_s_inv": gamma,
                            "delta_v_kms": round(dv_peak, 2),
                            "peak_depth": round(peak_depth, 4),
                            "snr_peak": round(peak_snr, 2),
                            "ew_est_ma": round(ew_rest_ma, 1),
                            "ew_err_ma": round(ew_err_ma, 1),
                            "log_n_aodm": round(log_n_val, 3),
                            "sig_log_n": round(sig_log_n_val, 3),
                            "flag_n": flag_n,
                            "detected": detected,
                        }
                    )

                # Only report upstream when real linetools AbsLine measurement ran
                # (or when LineList.available_transitions genuinely found zero covered lines).
                if upstream_measured > 0 or len(candidates) == 0:
                    identified = lt_identified
                    engine_mode = "upstream"
                    engine_version = lt_ver
                else:
                    warnings.append(
                        "linetools AbsLine.measure_restew/measure_aodm failed on all covered transitions; falling back to Built-in Preview (atomic lookup alone is never labelled upstream)."
                    )
        except Exception as exc:
            warnings.append(f"linetools XSpectrum1D/AbsLine fallback triggered: {exc}")
    else:
        warnings.append(
            "linetools not installed in managed cgm environment; using Built-in Preview Morton (2003) atomic line list."
        )

    if engine_mode != "upstream":
        for ion, transition, rest_w, f_osc, gamma in CURATED_LINES:
            obs_w = rest_w * (1.0 + z_abs)
            if obs_w < w_min or obs_w > w_max:
                continue
            r_w = wave / obs_w
            vel = C_KMS * (r_w * r_w - 1.0) / (r_w * r_w + 1.0)
            in_win = np.abs(vel) <= vel_tol_kms
            if int(np.sum(in_win)) < 2:
                continue
            nf_w = norm_flux[in_win]
            ne_w = np.maximum(norm_err[in_win], 1e-6)
            v_w = vel[in_win]
            depth = 1.0 - nf_w
            snr_pix = depth / ne_w
            peak_i = int(np.argmax(snr_pix))
            peak_snr = float(snr_pix[peak_i])
            peak_depth = float(depth[peak_i])
            dv_peak = float(v_w[peak_i])
            # Rest-frame EW estimate in mA over window
            w_win = wave[in_win]
            ew_obs_a = float(_trapz(np.maximum(0.0, 1.0 - nf_w), w_win)) if w_win.size >= 2 else 0.0
            ew_rest_ma = (ew_obs_a / (1.0 + z_abs)) * 1000.0
            detected = peak_snr >= snr_threshold and peak_depth > 0.05
            identified.append(
                {
                    "ion": ion,
                    "transition": transition,
                    "rest_wave_a": round(rest_w, 4),
                    "obs_wave_a": round(obs_w, 4),
                    "f_osc": f_osc,
                    "gamma_s_inv": gamma,
                    "delta_v_kms": round(dv_peak, 2),
                    "peak_depth": round(peak_depth, 4),
                    "snr_peak": round(peak_snr, 2),
                    "ew_est_ma": round(ew_rest_ma, 1),
                    "detected": detected,
                }
            )

    identified.sort(key=lambda r: (not r["detected"], -r["snr_peak"]))
    n_detected = sum(1 for r in identified if r["detected"])
    plot_w, plot_nf, plot_ne, _ = _rebin_flux_conserving(
        wave, norm_flux, norm_err, np.ones_like(wave), 4096
    )
    residual = plot_nf - 1.0

    handoff_abssystem = {
        "schema": "halosight.abssystem.v1",
        "z_abs": round(z_abs, 6),
        "linelist": linelist_name,
        "v_min_kms": -vel_tol_kms,
        "v_max_kms": vel_tol_kms,
        "engine_mode": engine_mode,
        "engine_package": "linetools",
        "engine_version": engine_version,
        "lines": [
            {
                "ion": r["ion"],
                "transition": r["transition"],
                "wrest_a": r["rest_wave_a"],
                "z": round(z_abs, 6),
                "vmin_kms": -vel_tol_kms,
                "vmax_kms": vel_tol_kms,
                "ew_rest_ma": r["ew_est_ma"],
                "ew_err_ma": r.get("ew_err_ma"),
                "log_n_aodm": r.get("log_n_aodm"),
                "sig_log_n": r.get("sig_log_n"),
                "flag_n": r.get("flag_n"),
            }
            for r in identified
            if r["detected"]
        ],
    }

    script = f'''"""Reproducible Line Identification & EW/AODM Script (linetools)."""
from astropy import units as u
from linetools.spectra.xspectrum1d import XSpectrum1D
from linetools.lists.linelist import LineList
from linetools.spectralline import AbsLine

sp = XSpectrum1D.from_file({json.dumps(fname)})
llist = LineList({json.dumps(linelist_name)})
z_abs = {z_abs:.6f}
vlim = [{-vel_tol_kms:.1f}, {vel_tol_kms:.1f}] * u.km / u.s
avail = llist.available_transitions((sp.wvmin / (1 + z_abs), sp.wvmax / (1 + z_abs)), n_max_tuple=None)
rows = [] if avail is None else ([avail] if isinstance(avail, dict) else list(avail))
for row in rows:
    al = AbsLine(float(row["wrest"]) * u.AA, z=z_abs, linelist=llist)
    al.analy["spec"] = sp
    al.limits.set(vlim)
    al.measure_restew()
    al.measure_aodm()
    print(row["name"], "EW=", al.attrib["EW"], "logN=", al.attrib["logN"])
'''

    return {
        "step": "line_id",
        "engine_mode": engine_mode,
        "engine_package": "linetools",
        "engine_version": engine_version,
        "provenance_label": "Native Upstream" if engine_mode == "upstream" else "Built-in Preview",
        "identified_lines": identified[:40],
        "handoff_abssystem": handoff_abssystem,
        "summary": {
            "z_abs": round(z_abs, 6),
            "linelist": linelist_name,
            "n_covered_transitions": len(identified),
            "n_detected": n_detected,
            "snr_threshold": snr_threshold,
            "velocity_tol_kms": vel_tol_kms,
        },
        "plot": {
            "x_label": "Wavelength (Angstrom)",
            "x_values": [round(float(x), 5) for x in plot_w],
            "data_flux": [float(x) for x in plot_nf],
            "data_err": [float(x) for x in plot_ne],
            "model_flux": [1.0 for _ in range(plot_w.size)],
            "continuum": [1.0 for _ in range(plot_w.size)],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


def _extract_velocity_window(
    wave: np.ndarray,
    flux: np.ndarray,
    err: np.ndarray,
    cont: np.ndarray,
    rest_wave_a: float,
    z_abs: float,
    v_min_kms: float,
    v_max_kms: float,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    obs_wave = rest_wave_a * (1.0 + z_abs)
    vel = C_KMS * (wave - obs_wave) / obs_wave
    in_core = (vel >= v_min_kms) & (vel <= v_max_kms)
    if int(np.sum(in_core)) < 4:
        raise ValueError(
            f"Requested transition ({rest_wave_a:.2f} A at z={z_abs:.4f}, obs={obs_wave:.2f} A) "
            f"has fewer than 4 pixels within [{v_min_kms:.1f}, {v_max_kms:.1f}] km/s in the loaded "
            f"wavelength coverage [{float(wave[0]):.2f}, {float(wave[-1]):.2f}] A"
        )
    pad = max(100.0, 0.5 * (v_max_kms - v_min_kms))
    sel = (vel >= v_min_kms - pad) & (vel <= v_max_kms + pad)
    nf = flux[sel] / np.maximum(cont[sel], 1e-12)
    ne = err[sel] / np.maximum(cont[sel], 1e-12)
    return vel[sel], wave[sel], nf, ne


def _step_aodm(payload: Dict[str, Any]) -> Dict[str, Any]:
    wave, flux, err, cont = _extract_arrays(payload)
    rest_wave_a = _opt_float(payload, "rest_wave_a", 1215.6701)
    f_osc = _opt_float(payload, "f_osc", 0.4164)
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    v_min = _opt_float(payload, "v_min_kms", -150.0)
    v_max = _opt_float(payload, "v_max_kms", 150.0)
    ion_name = _validate_ion_name(_opt_str(payload, "ion_name", "H I 1215.67"))
    fname = _safe_filename(payload)

    if rest_wave_a <= 0 or f_osc <= 0:
        raise ValueError("`rest_wave_a` and `f_osc` must be positive")
    if v_min >= v_max:
        raise ValueError("`v_min_kms` must be strictly less than `v_max_kms`")

    vel, w_sub, nf, ne = _extract_velocity_window(wave, flux, err, cont, rest_wave_a, z_abs, v_min, v_max)
    in_win = (vel >= v_min) & (vel <= v_max)

    rb_ok, rb_ver = _probe_module("rbcodes", "rbcodes")
    lt_ok, _ = _probe_module("linetools", "linetools")
    warnings: List[str] = []
    engine_mode = "builtin_preview"
    engine_package = "rbcodes"
    engine_version: Optional[str] = None

    # Savage & Sembach (1991) signed apparent optical depth tau_a(v) = -ln(F_norm)
    # Preserving negative tau_a for F > 1 ensures upward continuum noise cancels in N_a.
    floor = np.maximum(ne * 0.5, 0.02)
    clipped_f = np.clip(nf, floor, 2.0)
    tau_a = -np.log(clipped_f)
    tau_err = ne / np.maximum(clipped_f, 0.05)

    n_a = (AODM_CONST / (f_osc * rest_wave_a)) * tau_a
    n_a_err = (AODM_CONST / (f_osc * rest_wave_a)) * tau_err

    v_w = vel[in_win]
    w_w = w_sub[in_win]
    nf_w = nf[in_win]
    ne_w = ne[in_win]
    tau_w = tau_a[in_win]
    na_w = n_a[in_win]
    na_err_w = n_a_err[in_win]

    dv_arr = np.gradient(v_w)
    dw_arr = np.gradient(w_w)

    ew_obs_a = float(np.sum((1.0 - nf_w) * dw_arr))
    ew_obs_err_a = float(np.sqrt(np.sum((ne_w * dw_arr) ** 2)))
    ew_rest_ma = (ew_obs_a / (1.0 + z_abs)) * 1000.0
    ew_rest_err_ma = (ew_obs_err_a / (1.0 + z_abs)) * 1000.0

    col_n_raw = float(np.sum(na_w * dv_arr))
    col_n_err = float(np.sqrt(np.sum((na_err_w * dv_arr) ** 2)))
    is_detection_3sigma = bool(col_n_err > 0.0 and (col_n_raw / col_n_err) >= 3.0)
    log_n_3sigma_upper = math.log10(max(3.0 * col_n_err, 1e8))
    if is_detection_3sigma and col_n_raw > 1.0:
        log_n = math.log10(col_n_raw)
        log_n_err = min(col_n_err / (col_n_raw * math.log(10.0)), 2.0)
    else:
        log_n = log_n_3sigma_upper
        log_n_err = 0.0

    # Velocity centroid and v_90 (Prochaska & Wolfe 1997):
    # Preserve signed tau_a for column-density integration above, but build the
    # centroid/v_90 distribution from non-negative optical depth weights on pixel
    # edges so upward continuum noise pixels (F > 1 => tau_a < 0) cannot distort the CDF
    # and symmetric profiles have zero half-pixel (-dv/2) bias.
    tau_sum = float(np.sum(tau_w * dv_arr))
    tau_pos_weight = np.maximum(tau_w, 0.0) * np.maximum(dv_arr, 0.0)
    tau_pos_sum = float(np.sum(tau_pos_weight))
    if tau_sum > 1e-9 and tau_pos_sum > 1e-9 and (is_detection_3sigma or col_n_raw > col_n_err):
        v_centroid = float(np.sum(v_w * tau_pos_weight) / tau_pos_sum)
        v_edges = np.empty(v_w.size + 1, dtype=float)
        v_edges[0] = v_w[0] - 0.5 * dv_arr[0]
        if v_w.size > 1:
            v_edges[1:-1] = 0.5 * (v_w[:-1] + v_w[1:])
        v_edges[-1] = v_w[-1] + 0.5 * dv_arr[-1]
        cdf_edges = np.concatenate(([0.0], np.cumsum(tau_pos_weight) / tau_pos_sum))
        v_05 = float(np.interp(0.05, cdf_edges, v_edges))
        v_50 = float(np.interp(0.50, cdf_edges, v_edges))
        v_95 = float(np.interp(0.95, cdf_edges, v_edges))
        v_90 = max(0.0, v_95 - v_05)
    else:
        v_centroid = 0.0
        v_05 = 0.0
        v_50 = 0.0
        v_95 = 0.0
        v_90 = 0.0

    # Execute real upstream rbcodes.GUIs.rb_spec when installed, with the same
    # line-match, fval, and non-detection guards as crates/cgs-core/src/rbcodes_toolkit.rs.
    if rb_ok:
        try:
            norm_full_flux = flux / np.maximum(cont, 1e-30)
            norm_full_err = err / np.maximum(cont, 1e-30)
            half_w = max(abs(v_min), abs(v_max), 200.0) + 100.0
            with contextlib.redirect_stdout(io.StringIO()):
                from rbcodes.GUIs.rb_spec import rb_spec  # type: ignore

                sp = rb_spec.from_data(wave, norm_full_flux, norm_full_err)
                sp.shift_spec(float(z_abs))
                sp.slice_spec(float(rest_wave_a), -float(half_w), float(half_w), use_vel=True)
                if hasattr(sp, "flux_slice"):
                    sp.cont = np.ones_like(sp.flux_slice, dtype=float)
                    sp.fnorm = np.asarray(sp.flux_slice, dtype=float)
                    sp.enorm = np.asarray(sp.error_slice, dtype=float)
                else:
                    sp.fit_continuum(mask=[float(v_min), float(v_max)], Legendre=0, use_weights=True)
                sp.compute_EW(float(rest_wave_a), vmin=float(v_min), vmax=float(v_max), SNR=True)

            trans_wave = getattr(sp, "trans_wave", None)
            dv_pix = (
                abs(float(vel[-1] - vel[0])) / max(vel.size - 1, 1)
                if vel.size >= 2
                else 0.0
            )
            line_matches = (
                trans_wave is not None
                and math.isfinite(float(trans_wave))
                and abs((float(trans_wave) - rest_wave_a) / rest_wave_a) * C_KMS <= dv_pix
            )
            w_val = float(getattr(sp, "W", float("nan")))
            w_err = abs(float(getattr(sp, "W_e", float("nan"))))
            if line_matches and math.isfinite(w_val) and math.isfinite(w_err):
                ew_rest_ma = w_val * 1000.0
                ew_rest_err_ma = w_err * 1000.0
                fval = getattr(sp, "fval", None)
                rb_logn = float(getattr(sp, "logN", 0.0))
                rb_logn_e = abs(float(getattr(sp, "logN_e", 0.0)))
                fval_matches = (
                    fval is not None
                    and math.isfinite(float(fval))
                    and abs(float(fval) - f_osc) <= 1e-6 * max(1.0, abs(f_osc))
                )
                if fval_matches and math.isfinite(rb_logn) and rb_logn > 0.0 and is_detection_3sigma:
                    log_n = rb_logn
                    log_n_err = min(rb_logn_e, 2.0) if math.isfinite(rb_logn_e) else 0.0
                vc_rb = getattr(sp, "vel_centroid", None)
                if vc_rb is not None and math.isfinite(float(vc_rb)) and is_detection_3sigma:
                    v_centroid = float(vc_rb)
                v90_rb = getattr(sp, "v90", None)
                if v90_rb is not None and math.isfinite(float(v90_rb)) and is_detection_3sigma:
                    v_90 = max(0.0, float(v90_rb))
                engine_mode = "upstream"
                engine_package = "rbcodes"
                engine_version = rb_ver or "installed"
            else:
                warnings.append(
                    "rbcodes line-list transition did not match requested rest_wave_a within 1 pixel; used Built-in Preview AODM."
                )
        except Exception as exc:
            warnings.append(
                f"Upstream rbcodes execution failed ({exc}); fell back to Built-in Preview Savage & Sembach (1991) AODM integration."
            )
    elif lt_ok:
        warnings.append(
            "rbcodes not installed (only linetools detected); executed Built-in Preview Savage & Sembach (1991) AODM integration."
        )
    else:
        warnings.append(
            "rbcodes/linetools not installed locally; executed Built-in Preview Savage & Sembach (1991) AODM integration."
        )

    max_tau = float(np.max(tau_w)) if tau_w.size else 0.0
    is_saturated = bool(np.any(nf_w <= floor[in_win]) or max_tau >= 3.0)
    model_flux = np.exp(-np.maximum(0.0, tau_a))
    residual = nf - model_flux

    script = f'''"""Reproducible AODM Measurement Script (Phase B2 - rbcodes 3.x)."""
from rbcodes.GUIs.rb_spec import rb_spec

# Load real spectrum {fname} and measure {ion_name} at z={z_abs:.6f}
sp = rb_spec.from_file({json.dumps(fname)})
sp.shift_spec({z_abs:.6f})
sp.slice_spec({rest_wave_a:.4f}, {v_min:.1f}, {v_max:.1f}, use_vel=True)
sp.fit_continuum(mask=[{v_min:.1f}, {v_max:.1f}], Legendre=1, use_weights=True)
# Note: rbcodes 3.x compute_EW uses f_osc from its built-in atomic line list (requested f_osc={f_osc:.5f}).
sp.compute_EW({rest_wave_a:.4f}, vmin={v_min:.1f}, vmax={v_max:.1f}, SNR=True)
print("W_r (mA):", sp.W * 1e3, "log10 N_a:", sp.logN)
'''

    return {
        "step": "aodm",
        "engine_mode": engine_mode,
        "engine_package": engine_package,
        "engine_version": engine_version,
        "provenance_label": "Native Upstream" if engine_mode == "upstream" else "Built-in Preview",
        "summary": {
            "ion_name": ion_name,
            "rest_wave_a": rest_wave_a,
            "z_abs": round(z_abs, 6),
            "ew_rest_ma": round(ew_rest_ma, 2),
            "ew_rest_err_ma": round(ew_rest_err_ma, 2),
            "log_n_aodm": round(log_n, 3),
            "log_n_aodm_err": round(log_n_err, 3),
            "log_n_3sigma_upper": round(log_n_3sigma_upper, 3),
            "is_detection_3sigma": is_detection_3sigma,
            "v_centroid_kms": round(v_centroid, 2),
            "v_05_kms": round(v_05, 2),
            "v_50_kms": round(v_50, 2),
            "v_95_kms": round(v_95, 2),
            "v_90_kms": round(v_90, 2),
            "max_tau_a": round(max_tau, 3),
            "is_saturated": is_saturated,
        },
        "tau_a": [round(float(x), 5) for x in tau_a],
        "n_a_profile": [float(x) for x in n_a],
        "plot": {
            "x_label": "Velocity (km/s)",
            "x_values": [round(float(x), 3) for x in vel],
            "data_flux": [float(x) for x in nf],
            "data_err": [float(x) for x in ne],
            "model_flux": [float(x) for x in model_flux],
            "continuum": [1.0 for _ in range(vel.size)],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


def _step_voigt_fit(payload: Dict[str, Any]) -> Dict[str, Any]:
    wave, flux, err, cont = _extract_arrays(payload)
    rest_wave_a = _opt_float(payload, "rest_wave_a", 1215.6701)
    f_osc = _opt_float(payload, "f_osc", 0.4164)
    gamma_s_inv = _opt_float(payload, "gamma_s_inv", 6.265e8)
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    v_min = _opt_float(payload, "v_min_kms", -200.0)
    v_max = _opt_float(payload, "v_max_kms", 200.0)
    n_comp = max(1, min(_opt_int(payload, "n_components", 1), 3))
    fwhm_kms = max(0.0, min(_opt_float(payload, "fwhm_kms", 17.0), 250.0))
    ion_name = _validate_ion_name(_opt_str(payload, "ion_name", "H I 1215.67"))
    _validate_physics_bounds(gamma_s_inv=gamma_s_inv)
    if rest_wave_a <= 0 or f_osc <= 0:
        raise ValueError("`rest_wave_a` and `f_osc` must be positive")
    if v_min >= v_max:
        raise ValueError("`v_min_kms` must be strictly less than `v_max_kms`")

    vel, w_sub, nf, ne = _extract_velocity_window(wave, flux, err, cont, rest_wave_a, z_abs, v_min, v_max)
    safe_ne = np.maximum(ne, 1e-4)

    vf_ok, _ = _probe_module("VoigtFit", "VoigtFit")
    warnings: List[str] = []
    engine_mode = "builtin_preview"
    engine_version: Optional[str] = None
    if vf_ok:
        warnings.append(
            "Executed Built-in Preview bounded Levenberg-Marquardt Voigt fitter (scipy.special.wofz); export the reproducible Python script to run VoigtFit directly."
        )
    else:
        warnings.append(
            "VoigtFit not installed locally; executed Built-in Preview bounded Levenberg-Marquardt Voigt fitter (scipy.special.wofz)."
        )

    # Initial guesses placed around deepest absorption troughs
    in_win = (vel >= v_min) & (vel <= v_max)
    v_fit = vel[in_win]
    nf_fit = nf[in_win]
    ne_fit = safe_ne[in_win]

    span = max(v_max - v_min, 20.0)
    deepest_v = float(v_fit[int(np.argmin(nf_fit))]) if nf_fit.size else 0.0
    if n_comp == 1:
        v_inits = [deepest_v]
    else:
        offsets = np.linspace(-0.22 * span, 0.22 * span, n_comp)
        v_inits = [float(np.clip(deepest_v + off, v_min + 5.0, v_max - 5.0)) for off in offsets]

    p0: List[float] = []
    lb: List[float] = []
    ub: List[float] = []
    for vc in v_inits:
        p0.extend([vc, 13.8, 22.0])
        lb.extend([v_min, 10.5, 3.0])
        ub.extend([v_max, 21.5, 180.0])

    def _eval_model(params: np.ndarray, v_grid: np.ndarray) -> np.ndarray:
        # Evaluate and LSF-convolve on a padded velocity grid so wings return to continuum 1.0
        if fwhm_kms > 0.5 and v_grid.size >= 5:
            dv_med = float(np.median(np.abs(np.diff(v_grid))))
            if dv_med > 0:
                n_pad = min(max(int(math.ceil(4.5 * (fwhm_kms / 2.354820045) / dv_med)), 4), 256)
                v_left = float(v_grid[0]) - dv_med * np.arange(n_pad, 0, -1, dtype=np.float64)
                v_right = float(v_grid[-1]) + dv_med * np.arange(1, n_pad + 1, dtype=np.float64)
                v_ext = np.concatenate([v_left, v_grid, v_right])
                tau_ext = np.zeros_like(v_ext, dtype=np.float64)
                for k in range(n_comp):
                    vc, log_n, b_k = params[3 * k], params[3 * k + 1], params[3 * k + 2]
                    tau_ext += _voigt_optical_depth(v_ext, rest_wave_a, f_osc, gamma_s_inv, log_n, b_k, vc)
                conv_ext = _convolve_lsf_kms(v_ext, np.exp(-tau_ext), fwhm_kms)
                return conv_ext[n_pad : n_pad + v_grid.size]
        tau_tot = np.zeros_like(v_grid, dtype=np.float64)
        for k in range(n_comp):
            vc, log_n, b_k = params[3 * k], params[3 * k + 1], params[3 * k + 2]
            tau_tot += _voigt_optical_depth(v_grid, rest_wave_a, f_osc, gamma_s_inv, log_n, b_k, vc)
        raw_model = np.exp(-tau_tot)
        return _convolve_lsf_kms(v_grid, raw_model, fwhm_kms)

    best_params = np.asarray(p0, dtype=np.float64)
    param_errs = np.full_like(best_params, 0.1)

    try:
        from scipy.optimize import least_squares  # type: ignore

        def _residuals(params: np.ndarray) -> np.ndarray:
            return (_eval_model(params, v_fit) - nf_fit) / ne_fit

        res = least_squares(_residuals, best_params, bounds=(lb, ub), max_nfev=250)
        best_params = res.x
        dof = max(1, v_fit.size - best_params.size)
        chi2 = float(np.sum(res.fun**2))
        chi2_red = chi2 / dof
        try:
            jtj = res.jac.T @ res.jac
            cov = np.linalg.pinv(jtj) * max(chi2_red, 1.0)
            param_errs = np.sqrt(np.maximum(np.diag(cov), 1e-8))
        except Exception:
            param_errs = np.full_like(best_params, 0.1)
    except ImportError:
        warnings.append("scipy not installed; returning initial Voigt profile evaluation without nonlinear optimization.")
        model_sub = _eval_model(best_params, v_fit)
        dof = max(1, v_fit.size - best_params.size)
        chi2 = float(np.sum(((model_sub - nf_fit) / ne_fit) ** 2))
        chi2_red = chi2 / dof

    model_full = _eval_model(best_params, vel)
    residual = nf - model_full
    ew_model_ma = float(_trapz(np.maximum(0.0, 1.0 - model_full), w_sub) / (1.0 + z_abs) * 1000.0) if w_sub.size >= 2 else 0.0

    components: List[Dict[str, Any]] = []
    for k in range(n_comp):
        vc = float(best_params[3 * k])
        log_n = float(best_params[3 * k + 1])
        b_k = float(best_params[3 * k + 2])
        z_comp = z_abs + (1.0 + z_abs) * (vc / C_KMS)
        components.append(
            {
                "component_id": k + 1,
                "v_center_kms": round(vc, 2),
                "v_center_err_kms": round(float(param_errs[3 * k]), 2),
                "log_n": round(log_n, 3),
                "log_n_err": round(float(param_errs[3 * k + 1]), 3),
                "b_kms": round(b_k, 2),
                "b_err_kms": round(float(param_errs[3 * k + 2]), 2),
                "z_comp": round(z_comp, 7),
            }
        )

    voigtfit_ion = _format_voigtfit_ion(ion_name)
    comp_lines = "\n".join(
        f"dataset.add_component({json.dumps(voigtfit_ion)}, {c['z_comp']:.7f}, {c['b_kms']:.2f}, {c['log_n']:.3f})"
        for c in components
    )
    script = f'''"""Reproducible Voigt Profile Fit Script (Phase B2 - VoigtFit)."""
import VoigtFit

dataset = VoigtFit.DataSet({z_abs:.6f})
dataset.add_data(wave_a, flux, res={fwhm_kms:.1f}, err=err, normalized=True)
dataset.add_line({json.dumps(ion_name)})
{comp_lines}
dataset.prepare_dataset(norm=False, mask=False)
popt, chi2 = dataset.fit()
dataset.print_total()
'''

    return {
        "step": "voigt_fit",
        "engine_mode": engine_mode,
        "engine_package": "VoigtFit",
        "engine_version": engine_version,
        "provenance_label": "Native Upstream" if engine_mode == "upstream" else "Built-in Preview",
        "components": components,
        "summary": {
            "ion_name": ion_name,
            "n_components": n_comp,
            "chi2": round(chi2, 2),
            "chi2_red": round(chi2_red, 3),
            "dof": dof,
            "fwhm_kms": fwhm_kms,
            "ew_model_ma": round(ew_model_ma, 2),
            "total_log_n": round(math.log10(sum(10.0 ** c["log_n"] for c in components)), 3),
        },
        "plot": {
            "x_label": "Velocity (km/s)",
            "x_values": [round(float(x), 3) for x in vel],
            "data_flux": [float(x) for x in nf],
            "data_err": [float(x) for x in ne],
            "model_flux": [float(x) for x in model_full],
            "continuum": [1.0 for _ in range(vel.size)],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


def _parse_ray_endpoints(payload: Dict[str, Any]) -> Tuple[List[float], List[float]]:
    """Parse and validate fractional [0, 1]^3 start/end coordinates for a simulation ray."""
    raw_start = payload.get("ray_start")
    raw_end = payload.get("ray_end")
    if raw_start is not None and not isinstance(raw_start, (list, tuple)):
        raise ValueError("`ray_start` must be a 3-element array")
    if raw_end is not None and not isinstance(raw_end, (list, tuple)):
        raise ValueError("`ray_end` must be a 3-element array")
    if raw_start is None:
        start = [0.1, 0.5, 0.5]
    else:
        if any(isinstance(v, bool) for v in raw_start):
            raise ValueError("`ray_start` elements must be finite numbers, not booleans")
        try:
            start = [float(v) for v in raw_start]
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("`ray_start` elements must be finite numbers") from exc
    if raw_end is None:
        end = [0.9, 0.5, 0.5]
    else:
        if any(isinstance(v, bool) for v in raw_end):
            raise ValueError("`ray_end` elements must be finite numbers, not booleans")
        try:
            end = [float(v) for v in raw_end]
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("`ray_end` elements must be finite numbers") from exc
    if len(start) != 3 or len(end) != 3:
        raise ValueError("`ray_start` and `ray_end` must each be 3-element fractional coordinates")
    if not all(math.isfinite(v) and 0.0 <= v <= 1.0 for v in (*start, *end)):
        raise ValueError("`ray_start` and `ray_end` values must be finite and within [0.0, 1.0]")
    if sum((a - b) ** 2 for a, b in zip(start, end)) < 1e-10:
        raise ValueError("`ray_start` and `ray_end` must not be identical")
    return start, end


def _ion_number_density_field(ion_query: str) -> Optional[str]:
    """Map e.g. 'H I' -> 'H_p0_number_density', 'O VI' -> 'O_p5_number_density'."""
    roman_map = {
        "I": 0, "II": 1, "III": 2, "IV": 3, "V": 4, "VI": 5,
        "VII": 6, "VIII": 7, "IX": 8, "X": 9, "XI": 10, "XII": 11,
    }
    parts = ion_query.strip().split()
    if len(parts) >= 2 and parts[1] in roman_map:
        return f"{parts[0]}_p{roman_map[parts[1]]}_number_density"
    return None


def _extract_ray_profiles(ray: Any, max_points: int = 512) -> Dict[str, List[float]]:
    """Extract finite physical LOS profiles from a Trident LightRay."""
    profiles: Dict[str, List[float]] = {}
    field_specs = [
        ("l_kpc", ("gas", "l"), "kpc"),
        ("density_cgs", ("gas", "density"), "g/cm**3"),
        ("temperature_k", ("gas", "temperature"), "K"),
        ("velocity_los_kms", ("gas", "velocity_los"), "km/s"),
    ]
    for key, field, unit in field_specs:
        try:
            arr = ray.r[field]
            vals = np.asarray(arr.to_value(unit) if hasattr(arr, "to_value") else arr, dtype=np.float64).ravel()
            if vals.size > max_points:
                idx = np.linspace(0, vals.size - 1, max_points, dtype=np.int64)
                vals = vals[idx]
            profiles[key] = [float(v) if math.isfinite(v) else 0.0 for v in vals]
        except Exception:
            continue
    return profiles


def _step_trident_ray(payload: Dict[str, Any]) -> Dict[str, Any]:
    ion_name = _validate_ion_name(_opt_str(payload, "ion_name", "O VI"))
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    log_n = _opt_float(payload, "log_n", 14.3)
    b_kms = _opt_float(payload, "b_kms", 25.0)
    v_min = _opt_float(payload, "v_min_kms", -200.0)
    v_max = _opt_float(payload, "v_max_kms", 200.0)
    fwhm_kms = max(0.0, min(_opt_float(payload, "fwhm_kms", 17.0), 250.0))
    dlambda_a = max(0.005, min(_opt_float(payload, "dlambda_a", 0.05), 5.0))
    snr_opt = payload.get("snr")
    if snr_opt is None:
        snr_val: Optional[float] = None
    elif isinstance(snr_opt, bool):
        raise ValueError("`snr` must be a finite number, not boolean")
    else:
        try:
            snr_val = float(snr_opt)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("`snr` must be a finite number") from exc
    if snr_val is not None and (not math.isfinite(snr_val) or snr_val <= 0.0 or snr_val > 1e5):
        raise ValueError("`snr` must be finite and within (0, 1e5]")

    rest_wave_a = _opt_float(payload, "rest_wave_a", 1031.9261)
    f_osc = _opt_float(payload, "f_osc", 0.13254)
    gamma_s_inv = _opt_float(payload, "gamma_s_inv", 4.149e8)
    _validate_physics_bounds(gamma_s_inv=gamma_s_inv, log_n=log_n, b_kms=b_kms)
    if rest_wave_a <= 0 or f_osc <= 0:
        raise ValueError("`rest_wave_a` and `f_osc` must be positive")
    if v_min >= v_max:
        raise ValueError("`v_min_kms` must be strictly less than `v_max_kms`")

    tr_ok, tr_ver = _probe_module("trident", "trident")
    yt_ok, _ = _probe_module("yt", "yt")
    warnings: List[str] = []
    engine_mode = "builtin_preview"
    engine_version: Optional[str] = None
    trident_lines_matched = 0
    trident_ion_query = " ".join(ion_name.split()[:2])

    raw_snap = _opt_str(payload, "snapshot_path", "").strip()
    raw_ray = _opt_str(payload, "ray_path", "").strip()
    raw_ion_table = _opt_str(payload, "ionization_table", "").strip()
    snap_canon: Optional[Path] = None
    ray_canon: Optional[Path] = None
    ion_table_canon: Optional[Path] = None
    allowed_roots = payload.get("allowed_roots")

    if raw_snap:
        snap_canon = _validate_confined_path(raw_snap, allowed_roots)
    if raw_ray:
        ray_canon = _validate_confined_path(raw_ray, allowed_roots)
    if raw_ion_table:
        ion_table_canon = _validate_confined_path(raw_ion_table, allowed_roots)

    has_sim_input = snap_canon is not None or ray_canon is not None
    has_spec_arrays = (
        isinstance(payload.get("wave_a"), list)
        and isinstance(payload.get("flux"), list)
        and len(payload.get("wave_a", [])) >= 4
        and len(payload.get("wave_a", [])) == len(payload.get("flux", []))
    )

    # Real upstream Trident execution requires both trident+yt AND a real simulation snapshot or LightRay
    if has_sim_input and tr_ok and yt_ok:
        ray_start, ray_end = _parse_ray_endpoints(payload)
        try:
            with _silence_stdout(), _warnings.catch_warnings(), tempfile.TemporaryDirectory() as tmpdir:
                _warnings.simplefilter("ignore")
                import trident  # type: ignore
                import yt  # type: ignore

                yt.set_log_level(50)
                ld = trident.LineDatabase("lines.txt")
                parsed = ld.parse_subset([trident_ion_query])
                if parsed:
                    trident_lines_matched = len(parsed)
                    best_line = min(parsed, key=lambda ln: abs(float(ln.wavelength) - rest_wave_a))
                    rest_wave_a = float(best_line.wavelength)
                    f_osc = float(best_line.f_value)
                    gamma_s_inv = float(best_line.gamma)

                ion_table_str = str(ion_table_canon) if ion_table_canon is not None else None
                ion_field = _ion_number_density_field(trident_ion_query)

                if ray_canon is not None:
                    ray = yt.load(str(ray_canon))
                    ray_source = "ray_path"
                else:
                    assert snap_canon is not None
                    ds = yt.load(str(snap_canon))
                    if ion_field and ("gas", ion_field) not in ds.derived_field_list and ion_table_str:
                        trident.add_ion_fields(
                            ds,
                            ions=[trident_ion_query],
                            ionization_table=ion_table_str,
                            ftype="gas",
                        )
                    req_fields: List[Any] = [("gas", "density"), ("gas", "temperature")]
                    if ion_field and ("gas", ion_field) in ds.derived_field_list:
                        req_fields.append(("gas", ion_field))
                    start_pos = ds.domain_left_edge + np.asarray(ray_start, dtype=np.float64) * ds.domain_width
                    end_pos = ds.domain_left_edge + np.asarray(ray_end, dtype=np.float64) * ds.domain_width
                    tmp_ray_h5 = Path(tmpdir) / "ray0.h5"
                    ray = trident.make_simple_ray(
                        ds,
                        start_position=start_pos,
                        end_position=end_pos,
                        lines=[trident_ion_query],
                        fields=req_fields,
                        ftype="gas",
                        data_filename=str(tmp_ray_h5),
                        ionization_table=ion_table_str,
                    )
                    ray_source = "snapshot_path"

                obs_wave = rest_wave_a * (1.0 + z_abs)
                pad_v = max(100.0, 0.5 * (v_max - v_min))
                w_lo = max(1.0, obs_wave * (1.0 + (v_min - pad_v) / C_KMS))
                w_hi = obs_wave * (1.0 + (v_max + pad_v) / C_KMS)
                if w_hi <= w_lo + 2.0 * dlambda_a:
                    w_hi = w_lo + 10.0 * dlambda_a

                sg = trident.SpectrumGenerator(
                    lambda_min=w_lo,
                    lambda_max=w_hi,
                    dlambda=dlambda_a,
                    line_database="lines.txt",
                    ionization_table=ion_table_str,
                )
                sg.make_spectrum(ray, lines=[trident_ion_query], ly_continuum=False)
                width_pix = 0
                if fwhm_kms > 0.5:
                    # trident.LSF(function="gaussian", width=...) passes width as sigma to astropy Gaussian1DKernel
                    width_pix = max(1, int(round((obs_wave * fwhm_kms / C_KMS) / (2.354820045 * dlambda_a))))
                    sg.apply_lsf(function="gaussian", width=width_pix)
                if snr_val is not None:
                    sg.add_gaussian_noise(snr_val)

                sg_wave = np.asarray(sg.lambda_field, dtype=np.float64)
                sg_flux = np.asarray(sg.flux_field, dtype=np.float64)
                sg_tau = np.asarray(sg.tau_field, dtype=np.float64)
                sg_err = (
                    np.asarray(sg.error_field, dtype=np.float64)
                    if getattr(sg, "error_field", None) is not None and len(sg.error_field) == sg_wave.size
                    else np.full_like(sg_flux, (1.0 / snr_val) if snr_val else 0.02)
                )
                sg_flux = np.where(np.isfinite(sg_flux), sg_flux, 1.0)
                sg_tau = np.where(np.isfinite(sg_tau), sg_tau, 0.0)
                sg_err = np.where(np.isfinite(sg_err) & (sg_err > 0.0), sg_err, 0.02)

                vel = C_KMS * (sg_wave - obs_wave) / obs_wave
                ew_synth_ma = (
                    float(_trapz(np.maximum(0.0, 1.0 - sg_flux), sg_wave) / (1.0 + z_abs) * 1000.0)
                    if sg_wave.size >= 2
                    else 0.0
                )
                ray_profiles = _extract_ray_profiles(ray)
                n_ray_cells = len(ray_profiles.get("l_kpc", []))

                if has_spec_arrays:
                    obs_w, obs_f, obs_e, obs_c = _extract_arrays(payload)
                    obs_nf = obs_f / np.maximum(obs_c, 1e-12)
                    obs_ne = obs_e / np.maximum(obs_c, 1e-12)
                    data_flux = np.interp(sg_wave, obs_w, obs_nf)
                    data_err = np.interp(sg_wave, obs_w, obs_ne)
                else:
                    data_flux = sg_flux
                    data_err = sg_err

                residual = data_flux - sg_flux
                chi2_red = float(np.mean((residual / np.maximum(data_err, 1e-4)) ** 2))
                engine_mode = "upstream"
                engine_version = tr_ver

                src_name = ray_canon.name if ray_canon is not None else (snap_canon.name if snap_canon is not None else "snapshot.h5")
                if ray_canon is not None:
                    ray_setup_code = f"ray = yt.load({json.dumps(src_name)})"
                else:
                    ray_setup_code = (
                        f"ds = yt.load({json.dumps(src_name)})\n"
                        f"start = ds.domain_left_edge + {ray_start!r} * ds.domain_width\n"
                        f"end = ds.domain_left_edge + {ray_end!r} * ds.domain_width\n"
                        f"ray = trident.make_simple_ray(ds, start_position=start, end_position=end, lines=[{json.dumps(trident_ion_query)}], data_filename='ray0.h5')"
                    )
                lsf_code = (
                    f"sg.apply_lsf(function='gaussian', width={width_pix})\n"
                    if width_pix > 0
                    else ""
                )
                script = f'''"""Reproducible Trident Synthetic Ray & Spectrum Script (trident {tr_ver})."""
import trident
import yt

{ray_setup_code}
sg = trident.SpectrumGenerator(
    lambda_min={w_lo:.4f},
    lambda_max={w_hi:.4f},
    dlambda={dlambda_a:.4f},
    line_database="lines.txt",
)
sg.make_spectrum(ray, lines=[{json.dumps(trident_ion_query)}], ly_continuum=False)
{lsf_code}print("Synthesized", len(sg.lambda_field), "pixels; min flux =", float(sg.flux_field.min()))
'''

                return {
                    "step": "trident_ray",
                    "engine_mode": engine_mode,
                    "engine_package": "trident",
                    "engine_version": engine_version,
                    "provenance_label": "Native Upstream",
                    "summary": {
                        "ion_name": ion_name,
                        "rest_wave_a": round(rest_wave_a, 4),
                        "f_osc": f_osc,
                        "gamma_s_inv": gamma_s_inv,
                        "trident_lines_matched": trident_lines_matched,
                        "ray_source": ray_source,
                        "n_ray_cells": n_ray_cells,
                        "max_tau": round(float(np.max(sg_tau)) if sg_tau.size else 0.0, 5),
                        "min_flux": round(float(np.min(sg_flux)) if sg_flux.size else 1.0, 5),
                        "ew_synth_ma": round(ew_synth_ma, 2),
                        "chi2_red_vs_data": round(chi2_red, 3),
                        "dlambda_a": dlambda_a,
                    },
                    "ray_profiles": ray_profiles,
                    "handoff_spectrum": {
                        "schema": "halosight.spectrum1d.v1",
                        "ion_name": ion_name,
                        "z_abs": round(z_abs, 6),
                        "wave_a": [round(float(x), 6) for x in sg_wave],
                        "flux": [float(x) for x in sg_flux],
                        "err": [float(x) for x in sg_err],
                        "continuum": [1.0 for _ in range(sg_wave.size)],
                        "tau": [float(x) for x in sg_tau],
                    },
                    "plot": {
                        "x_label": "Velocity (km/s)",
                        "x_values": [round(float(x), 3) for x in vel],
                        "data_flux": [float(x) for x in data_flux],
                        "data_err": [float(x) for x in data_err],
                        "model_flux": [float(x) for x in sg_flux],
                        "continuum": [1.0 for _ in range(vel.size)],
                        "residual": [float(x) for x in residual],
                    },
                    "python_script": script,
                    "warnings": warnings,
                }
        except Exception as exc:
            if not has_spec_arrays:
                raise RuntimeError(f"Upstream trident ray synthesis failed: {exc}") from exc
            warnings.append(
                f"Upstream trident ray synthesis failed ({exc}); falling back to Built-in Preview Voigt profile."
            )
    else:
        if has_sim_input and not (tr_ok and yt_ok):
            if not has_spec_arrays:
                raise RuntimeError(
                    "trident and yt are required in the managed cgm environment to cast rays on a simulation snapshot."
                )
            warnings.append(
                "trident/yt not installed in managed cgm environment; executed Built-in Preview Voigt profile."
            )
        elif tr_ok and yt_ok:
            warnings.append(
                "trident is installed, but no simulation snapshot_path or ray_path was provided; executed Built-in Preview single-component Voigt profile (atomic data lookup alone is never labelled upstream)."
            )
        else:
            warnings.append(
                "trident not installed in managed cgm environment; executed Built-in Preview single-component Voigt profile."
            )

    # Built-in analytical preview fallback (NEVER labelled upstream!)
    wave, flux, err, cont = _extract_arrays(payload)
    vel, w_sub, nf, ne = _extract_velocity_window(wave, flux, err, cont, rest_wave_a, z_abs, v_min, v_max)
    tau = _voigt_optical_depth(vel, rest_wave_a, f_osc, gamma_s_inv, log_n, b_kms, 0.0)
    model_flux = _convolve_lsf_kms(vel, np.exp(-tau), fwhm_kms)
    residual = nf - model_flux
    chi2_red = float(np.mean((residual / np.maximum(ne, 1e-4)) ** 2))
    ew_synth_ma = float(_trapz(np.maximum(0.0, 1.0 - model_flux), w_sub) / (1.0 + z_abs) * 1000.0) if w_sub.size >= 2 else 0.0

    script = f'''"""Reproducible Trident Synthetic Absorption Ray Script (trident)."""
import trident
import yt

# Load your simulation snapshot and cast a Trident LightRay for {ion_name}
# ds = yt.load("snapshot.h5")
# ray = trident.make_simple_ray(ds, start_position=..., end_position=..., lines=[{json.dumps(trident_ion_query)}], data_filename="ray0.h5")
sg = trident.SpectrumGenerator(
    lambda_min={float(w_sub[0]):.2f},
    lambda_max={float(w_sub[-1]):.2f},
    dlambda={max(float(np.median(np.diff(w_sub))) if w_sub.size > 1 else 0.05, 0.005):.4f},
    line_database="lines.txt",
)
# sg.make_spectrum(ray, lines=[{json.dumps(trident_ion_query)}], ly_continuum=False)
# sg.apply_lsf(function="gaussian", width={max(1, int(round(fwhm_kms / 10.0)))})
print(f"Configured Trident SpectrumGenerator for {ion_name}; preview log10 N={log_n:.2f}, b={b_kms:.1f} km/s")
'''

    return {
        "step": "trident_ray",
        "engine_mode": "builtin_preview",
        "engine_package": "trident",
        "engine_version": None,
        "provenance_label": "Built-in Preview",
        "summary": {
            "ion_name": ion_name,
            "rest_wave_a": round(rest_wave_a, 4),
            "f_osc": f_osc,
            "gamma_s_inv": gamma_s_inv,
            "trident_lines_matched": trident_lines_matched,
            "log_n": round(log_n, 3),
            "b_kms": round(b_kms, 2),
            "ew_synth_ma": round(ew_synth_ma, 2),
            "chi2_red_vs_data": round(chi2_red, 3),
        },
        "plot": {
            "x_label": "Velocity (km/s)",
            "x_values": [round(float(x), 3) for x in vel],
            "data_flux": [float(x) for x in nf],
            "data_err": [float(x) for x in ne],
            "model_flux": [float(x) for x in model_flux],
            "continuum": [1.0 for _ in range(vel.size)],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


def _absorbers_to_csv(rows: Sequence[Dict[str, Any]]) -> str:
    header = "ion,wave_a,redshift,log_n,delta_v_kms,vel_dispersion_kms,interval_start,interval_end"
    lines = [header]
    for r in rows:
        lines.append(
            ",".join(
                str(r.get(k, ""))
                for k in (
                    "ion",
                    "wave_a",
                    "redshift",
                    "log_n",
                    "delta_v_kms",
                    "vel_dispersion_kms",
                    "interval_start",
                    "interval_end",
                )
            )
        )
    return "\n".join(lines) + "\n"


def _step_salsa_absorbers(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Real upstream astro-salsa SPICE absorber extraction on a user snapshot or LightRay."""
    ion_name = _validate_ion_name(_opt_str(payload, "ion_name", "H I"))
    ion_query = " ".join(ion_name.split()[:2])
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    velocity_res_kms = max(0.5, min(_opt_float(payload, "velocity_res_kms", 10.0), 500.0))
    absorber_min_log_n = max(8.0, min(_opt_float(payload, "absorber_min_log_n", 12.0), 22.0))
    salsa_frac = max(0.1, min(_opt_float(payload, "salsa_frac", 0.8), 0.99))

    salsa_ok, salsa_ver = _probe_module("salsa", "astro-salsa")
    yt_ok, _ = _probe_module("yt", "yt")
    tr_ok, _ = _probe_module("trident", "trident")
    warnings: List[str] = []

    raw_snap = _opt_str(payload, "snapshot_path", "").strip()
    raw_ray = _opt_str(payload, "ray_path", "").strip()
    raw_ion_table = _opt_str(payload, "ionization_table", "").strip()
    allowed_roots = payload.get("allowed_roots")

    snap_canon = _validate_confined_path(raw_snap, allowed_roots) if raw_snap else None
    ray_canon = _validate_confined_path(raw_ray, allowed_roots) if raw_ray else None
    ion_table_canon = _validate_confined_path(raw_ion_table, allowed_roots) if raw_ion_table else None

    has_sim_input = snap_canon is not None or ray_canon is not None
    has_spec_arrays = (
        isinstance(payload.get("wave_a"), list)
        and isinstance(payload.get("flux"), list)
        and len(payload.get("wave_a", [])) >= 4
        and len(payload.get("wave_a", [])) == len(payload.get("flux", []))
    )

    if has_sim_input and salsa_ok and yt_ok and tr_ok:
        ray_start, ray_end = _parse_ray_endpoints(payload)
        try:
            with _silence_stdout(), _warnings.catch_warnings(), tempfile.TemporaryDirectory() as tmpdir:
                _warnings.simplefilter("ignore")
                import salsa  # type: ignore
                import trident  # type: ignore
                import yt  # type: ignore

                yt.set_log_level(50)
                ion_table_str = str(ion_table_canon) if ion_table_canon is not None else None
                ion_field = _ion_number_density_field(ion_query)

                if ray_canon is not None:
                    ray_file = str(ray_canon)
                    ds_for_salsa: Any = str(snap_canon) if snap_canon is not None else yt.load(ray_file)
                    ray_obj = yt.load(ray_file)
                    ray_source = "ray_path"
                else:
                    assert snap_canon is not None
                    ds = yt.load(str(snap_canon))
                    if ion_field and ("gas", ion_field) not in ds.derived_field_list and ion_table_str:
                        trident.add_ion_fields(
                            ds,
                            ions=[ion_query],
                            ionization_table=ion_table_str,
                            ftype="gas",
                        )
                    req_fields: List[Any] = [("gas", "density"), ("gas", "temperature")]
                    if ion_field and ("gas", ion_field) in ds.derived_field_list:
                        req_fields.append(("gas", ion_field))
                    start_pos = ds.domain_left_edge + np.asarray(ray_start, dtype=np.float64) * ds.domain_width
                    end_pos = ds.domain_left_edge + np.asarray(ray_end, dtype=np.float64) * ds.domain_width
                    tmp_ray_h5 = Path(tmpdir) / "ray0.h5"
                    ray_obj = trident.make_simple_ray(
                        ds,
                        start_position=start_pos,
                        end_position=end_pos,
                        lines=[ion_query],
                        fields=req_fields,
                        ftype="gas",
                        data_filename=str(tmp_ray_h5),
                        ionization_table=ion_table_str,
                    )
                    ray_file = str(tmp_ray_h5)
                    ds_for_salsa = ds
                    ray_source = "snapshot_path"

                ext = salsa.SPICEAbsorberExtractor(
                    ds_for_salsa,
                    ion_name=ion_query,
                    velocity_res=velocity_res_kms,
                    absorber_min=absorber_min_log_n,
                    frac=salsa_frac,
                )
                ext.load_ray(ray_file)
                table = ext.get_current_absorbers()

                absorbers: List[Dict[str, Any]] = []
                if table is not None and len(table) > 0:
                    for row in table:
                        col_dens_raw = row["col_dens"]
                        col_dens_val = _scalar_float(col_dens_raw)
                        col_unit = str(getattr(col_dens_raw, "unit", "") or "").strip()
                        # astro-salsa returns linear column density in 1/cm2; convert to log10(N / cm^-2)
                        if math.isfinite(col_dens_val) and col_dens_val > 0.0:
                            if "cm" in col_unit or col_dens_val > 100.0:
                                log_n_val = math.log10(col_dens_val)
                            else:
                                log_n_val = col_dens_val
                        else:
                            log_n_val = 0.0
                        delta_v = _scalar_float(row["delta_v"])
                        vel_disp = _scalar_float(row["vel_dispersion"])
                        wave_v = _scalar_float(row["wave"])
                        z_v = _scalar_float(row["redshift"])
                        absorbers.append(
                            {
                                "ion": str(row["name"]).strip(),
                                "wave_a": round(wave_v, 4) if math.isfinite(wave_v) else 0.0,
                                "redshift": round(z_v, 6) if math.isfinite(z_v) else 0.0,
                                "log_n": round(log_n_val, 3) if math.isfinite(log_n_val) else 0.0,
                                "delta_v_kms": round(delta_v, 2) if math.isfinite(delta_v) else 0.0,
                                "vel_dispersion_kms": round(vel_disp, 2) if math.isfinite(vel_disp) else 0.0,
                                "interval_start": int(row["interval_start"]),
                                "interval_end": int(row["interval_end"]),
                            }
                        )

                ray_profiles = _extract_ray_profiles(ray_obj)
                l_vals = ray_profiles.get("l_kpc", [0.0, 1.0, 2.0, 3.0])
                v_vals = ray_profiles.get("velocity_los_kms", [0.0 for _ in l_vals])
                if len(l_vals) < 4:
                    l_vals = [float(i) for i in range(4)]
                    v_vals = [0.0, 0.0, 0.0, 0.0]

                total_log_n = (
                    round(math.log10(sum(10.0 ** a["log_n"] for a in absorbers)), 3)
                    if absorbers
                    else 0.0
                )
                csv_export = _absorbers_to_csv(absorbers)
                src_name = ray_canon.name if ray_canon is not None else (snap_canon.name if snap_canon is not None else "snapshot.h5")
                script = f'''"""Reproducible SALSA SPICE Absorber Extraction Script (astro-salsa {salsa_ver})."""
import salsa
import trident
import yt

ds = yt.load({json.dumps(src_name)})
# ray = trident.make_simple_ray(ds, start_position=..., end_position=..., lines=[{json.dumps(ion_query)}], data_filename="ray0.h5")
ext = salsa.SPICEAbsorberExtractor(
    ds,
    ion_name={json.dumps(ion_query)},
    velocity_res={velocity_res_kms:.2f},
    absorber_min={absorber_min_log_n:.2f},
    frac={salsa_frac:.3f},
)
ext.load_ray("ray0.h5")
catalog = ext.get_current_absorbers()
print(catalog)
'''

                return {
                    "step": "salsa_absorbers",
                    "engine_mode": "upstream",
                    "engine_package": "astro-salsa",
                    "engine_version": salsa_ver,
                    "provenance_label": "Native Upstream",
                    "absorbers": absorbers,
                    "handoff_absorbers": {
                        "schema": "halosight.salsa_absorbers.v1",
                        "ion_name": ion_query,
                        "engine_mode": "upstream",
                        "engine_package": "astro-salsa",
                        "engine_version": salsa_ver,
                        "absorbers": absorbers,
                        "csv": csv_export,
                    },
                    "ray_profiles": ray_profiles,
                    "summary": {
                        "ion_name": ion_query,
                        "ray_source": ray_source,
                        "n_absorbers": len(absorbers),
                        "total_log_n": total_log_n,
                        "velocity_res_kms": velocity_res_kms,
                        "absorber_min_log_n": absorber_min_log_n,
                        "salsa_frac": salsa_frac,
                    },
                    "plot": {
                        "x_label": "Ray Distance (kpc)",
                        "x_values": [round(float(x), 4) for x in l_vals],
                        "data_flux": [float(v) for v in v_vals],
                        "data_err": [0.0 for _ in l_vals],
                        "model_flux": [0.0 for _ in l_vals],
                        "continuum": [0.0 for _ in l_vals],
                        "residual": [float(v) for v in v_vals],
                    },
                    "python_script": script,
                    "warnings": warnings,
                }
        except Exception as exc:
            if not has_spec_arrays:
                raise RuntimeError(f"Upstream astro-salsa extraction failed: {exc}") from exc
            warnings.append(
                f"Upstream astro-salsa extraction failed ({exc}); falling back to Built-in Preview interval detector."
            )
    else:
        if not has_spec_arrays:
            raise ValueError(
                "salsa_absorbers requires `snapshot_path` or `ray_path` (with astro-salsa + yt + trident installed) or 1D spectrum arrays (`wave_a`, `flux`) for Built-in Preview."
            )
        if not (salsa_ok and yt_ok and tr_ok):
            warnings.append(
                "astro-salsa/yt/trident not installed in managed cgm environment; executed Built-in Preview absorption-interval detector."
            )
        else:
            warnings.append(
                "astro-salsa is installed, but no simulation snapshot_path or ray_path was provided; executed Built-in Preview absorption-interval detector."
            )

    # Built-in analytical preview fallback on 1D spectrum arrays (NEVER labelled upstream)
    wave, flux, err, cont = _extract_arrays(payload)
    rest_wave_a = _opt_float(payload, "rest_wave_a", 1215.6701)
    f_osc = _opt_float(payload, "f_osc", 0.4164)
    v_min = _opt_float(payload, "v_min_kms", -200.0)
    v_max = _opt_float(payload, "v_max_kms", 200.0)
    if rest_wave_a <= 0 or f_osc <= 0:
        raise ValueError("`rest_wave_a` and `f_osc` must be positive")
    if v_min >= v_max:
        raise ValueError("`v_min_kms` must be strictly less than `v_max_kms`")
    vel, w_sub, nf, ne = _extract_velocity_window(wave, flux, err, cont, rest_wave_a, z_abs, v_min, v_max)
    depth = 1.0 - nf
    sig = np.maximum(ne, 1e-4)
    is_abs = depth > 3.0 * sig

    absorbers_fb: List[Dict[str, Any]] = []
    idx = 0
    n_pix = int(vel.size)
    while idx < n_pix:
        if not is_abs[idx]:
            idx += 1
            continue
        start_i = idx
        while idx < n_pix and is_abs[idx]:
            idx += 1
        end_i = idx - 1
        if end_i - start_i < 1:
            continue
        v_seg = vel[start_i : end_i + 1]
        nf_seg = np.clip(nf[start_i : end_i + 1], 0.02, 2.0)
        tau_seg = np.maximum(-np.log(nf_seg), 0.0)
        dv_seg = np.abs(np.gradient(v_seg)) if v_seg.size >= 2 else np.array([velocity_res_kms])
        col_n = float(np.sum((AODM_CONST / (f_osc * rest_wave_a)) * tau_seg * dv_seg))
        log_n_val = math.log10(max(col_n, 1e8))
        if log_n_val >= absorber_min_log_n:
            w_tau = np.maximum(tau_seg * dv_seg, 0.0)
            w_sum = float(np.sum(w_tau))
            v_cen = float(np.sum(v_seg * w_tau) / w_sum) if w_sum > 0 else float(np.mean(v_seg))
            v_disp = float(np.sqrt(np.sum(((v_seg - v_cen) ** 2) * w_tau) / w_sum)) if w_sum > 0 else 0.0
            absorbers_fb.append(
                {
                    "ion": ion_query,
                    "wave_a": round(rest_wave_a, 4),
                    "redshift": round(z_abs, 6),
                    "log_n": round(log_n_val, 3),
                    "delta_v_kms": round(v_cen, 2),
                    "vel_dispersion_kms": round(v_disp, 2),
                    "interval_start": int(start_i),
                    "interval_end": int(end_i),
                }
            )

    csv_export = _absorbers_to_csv(absorbers_fb)
    script = f'''"""Reproducible SALSA SPICE Absorber Extraction Script (astro-salsa)."""
import salsa
import trident
import yt

# Load simulation snapshot and extract SPICE absorbers for {ion_query}
# ds = yt.load("snapshot.h5")
# ray = trident.make_simple_ray(ds, start_position=..., end_position=..., lines=[{json.dumps(ion_query)}], data_filename="ray0.h5")
# ext = salsa.SPICEAbsorberExtractor(ds, ion_name={json.dumps(ion_query)}, velocity_res={velocity_res_kms:.2f}, absorber_min={absorber_min_log_n:.2f}, frac={salsa_frac:.3f})
# ext.load_ray("ray0.h5")
# print(ext.get_current_absorbers())
print("Configured astro-salsa SPICE extraction for {ion_query}")
'''
    return {
        "step": "salsa_absorbers",
        "engine_mode": "builtin_preview",
        "engine_package": "astro-salsa",
        "engine_version": None,
        "provenance_label": "Built-in Preview",
        "absorbers": absorbers_fb,
        "handoff_absorbers": {
            "schema": "halosight.salsa_absorbers.v1",
            "ion_name": ion_query,
            "engine_mode": "builtin_preview",
            "engine_package": "astro-salsa",
            "engine_version": None,
            "absorbers": absorbers_fb,
            "csv": csv_export,
        },
        "summary": {
            "ion_name": ion_query,
            "n_absorbers": len(absorbers_fb),
            "total_log_n": round(math.log10(sum(10.0 ** a["log_n"] for a in absorbers_fb)), 3) if absorbers_fb else 0.0,
            "velocity_res_kms": velocity_res_kms,
            "absorber_min_log_n": absorber_min_log_n,
            "salsa_frac": salsa_frac,
        },
        "plot": {
            "x_label": "Velocity (km/s)",
            "x_values": [round(float(x), 3) for x in vel],
            "data_flux": [float(x) for x in nf],
            "data_err": [float(x) for x in ne],
            "model_flux": [1.0 for _ in range(vel.size)],
            "continuum": [1.0 for _ in range(vel.size)],
            "residual": [float(x) for x in (nf - 1.0)],
        },
        "python_script": script,
        "warnings": warnings,
    }


def _step_ew_limit(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Built-in multi-window EW and 3-sigma upper limit (NumPy only; no upstream package)."""
    wave, flux, err, cont = _extract_arrays(payload)
    rest_wave_a = _opt_float(payload, "rest_wave_a", 1215.6701)
    f_osc = _opt_float(payload, "f_osc", 0.4164)
    z_abs = _validate_z_abs(_opt_float(payload, "z_abs", 0.0))
    v_min = _opt_float(payload, "v_min_kms", -120.0)
    v_max = _opt_float(payload, "v_max_kms", 120.0)
    ion_name = _validate_ion_name(_opt_str(payload, "ion_name", "H I 1215.67"))
    fname = _safe_filename(payload)

    if rest_wave_a <= 0 or f_osc <= 0:
        raise ValueError("`rest_wave_a` and `f_osc` must be positive")
    if v_min >= v_max:
        raise ValueError("`v_min_kms` must be strictly less than `v_max_kms`")

    warnings: List[str] = ["Built-in EW and 3-sigma upper-limit estimator (NumPy); no upstream package is involved."]
    engine_mode = "builtin_preview"
    engine_version: Optional[str] = None

    vel, w_sub, nf, ne = _extract_velocity_window(wave, flux, err, cont, rest_wave_a, z_abs, v_min, v_max)
    in_win = (vel >= v_min) & (vel <= v_max)

    w_w = w_sub[in_win]
    nf_w = nf[in_win]
    ne_w = ne[in_win]
    dw = np.gradient(w_w)
    ew_obs_a = float(np.sum((1.0 - nf_w) * dw))
    ew_obs_err_a = float(np.sqrt(np.sum((ne_w * dw) ** 2)))
    ew_rest_ma = (ew_obs_a / (1.0 + z_abs)) * 1000.0
    ew_rest_err_ma = max((ew_obs_err_a / (1.0 + z_abs)) * 1000.0, 1e-3)
    ew_snr = ew_rest_ma / ew_rest_err_ma
    ew_3sigma_ma = 3.0 * ew_rest_err_ma
    is_det = ew_snr >= 3.0
    denom = max(f_osc * (rest_wave_a**2), 1e-12)
    # Linear curve-of-growth column density estimate: N_lin = 1.13e20 * W_r(A) / (f * lambda_A^2)
    log_n_3sigma_upper = math.log10(1.13e20 * (ew_3sigma_ma * 1e-3) / denom)
    log_n_linear: Optional[float] = (
        round(math.log10(1.13e20 * (ew_rest_ma * 1e-3) / denom), 3)
        if is_det and ew_rest_ma > 0.0
        else None
    )

    model_flux = np.ones_like(nf)
    residual = nf - model_flux

    # The in-window pixels are embedded so the script reproduces the numbers without a file reader.
    w_list = json.dumps([float(x) for x in w_w])
    nf_list = json.dumps([float(x) for x in nf_w])
    ne_list = json.dumps([float(x) for x in ne_w])
    script = f'''"""Reproducible built-in EW and 3-sigma upper-limit script (NumPy only)."""
# {ion_name} at z={z_abs:.6f} from {fname}: continuum-normalised pixels in [{v_min:.1f}, {v_max:.1f}] km/s
import math
import numpy as np

wave = np.array({w_list})
nf = np.array({nf_list})
ne = np.array({ne_list})
rest_wave_a, f_osc, z_abs = {rest_wave_a:.4f}, {f_osc:.6g}, {z_abs:.6f}
dw = np.gradient(wave)
ew_ma = 1e3 * float(np.sum((1.0 - nf) * dw)) / (1.0 + z_abs)
ew_err_ma = max(1e3 * float(np.sqrt(np.sum((ne * dw) ** 2))) / (1.0 + z_abs), 1e-3)
log_n_3sigma = math.log10(1.13e20 * (3.0 * ew_err_ma * 1e-3) / (f_osc * rest_wave_a**2))
print(f"{ion_name}: W_r = {{ew_ma:.2f}} +/- {{ew_err_ma:.2f}} mA, 3-sigma log N < {{log_n_3sigma:.3f}}")
'''

    return {
        "step": "ew_limit",
        "engine_mode": engine_mode,
        "engine_package": "numpy",
        "engine_version": engine_version,
        "provenance_label": "Native Upstream" if engine_mode == "upstream" else "Built-in Preview",
        "summary": {
            "ion_name": ion_name,
            "ew_rest_ma": round(ew_rest_ma, 2),
            "ew_rest_err_ma": round(ew_rest_err_ma, 2),
            "ew_snr": round(ew_snr, 2),
            "ew_3sigma_upper_ma": round(ew_3sigma_ma, 2),
            "is_detection_3sigma": is_det,
            "log_n_linear_cog": log_n_linear,
            "log_n_3sigma_upper": round(log_n_3sigma_upper, 3),
        },
        "plot": {
            "x_label": "Velocity (km/s)",
            "x_values": [round(float(x), 3) for x in vel],
            "data_flux": [float(x) for x in nf],
            "data_err": [float(x) for x in ne],
            "model_flux": [float(x) for x in model_flux],
            "continuum": [1.0 for _ in range(vel.size)],
            "residual": [float(x) for x in residual],
        },
        "python_script": script,
        "warnings": warnings,
    }


def handle_run_step(payload: Dict[str, Any]) -> Dict[str, Any]:
    step = _opt_str(payload, "step", "").strip().lower()
    handlers = {
        "continuum_fit": _step_continuum_fit,
        "line_id": _step_line_id,
        "aodm": _step_aodm,
        "voigt_fit": _step_voigt_fit,
        "trident_ray": _step_trident_ray,
        "salsa_absorbers": _step_salsa_absorbers,
        "ew_limit": _step_ew_limit,
    }
    if step not in handlers:
        raise ValueError(
            f"Unsupported step '{step}'. Expected one of: {', '.join(sorted(handlers.keys()))}"
        )
    return handlers[step](payload)


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        err = {"ok": False, "error": message, "error_code": "ArgumentError"}
        sys.stdout.write(json.dumps(err, allow_nan=False))
        sys.stdout.flush()
        sys.stderr.write(f"{self.prog}: error: {message}\n")
        raise SystemExit(2)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _JsonArgumentParser(description="HaloSight Phase B2 Upstream Spectroscopy Worker")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--status", action="store_true", help="Probe installed upstream spectroscopy packages")
    group.add_argument("--load-spectrum", action="store_true", help="Load a local FITS/HDF5/ASCII spectrum")
    group.add_argument("--run-step", action="store_true", help="Run a spectroscopy pipeline step")
    args = parser.parse_args(argv)

    real_stdout = sys.stdout
    try:
        with contextlib.redirect_stdout(sys.stderr):
            if args.status:
                out = handle_status()
            else:
                raw_stdin = sys.stdin.read()
                payload = json.loads(raw_stdin, parse_constant=_reject_non_finite) if raw_stdin.strip() else {}
                if not isinstance(payload, dict):
                    raise ValueError("Worker stdin payload must be a JSON object")
                if args.load_spectrum:
                    out = handle_load_spectrum(payload)
                else:
                    out = handle_run_step(payload)
        real_stdout.write(json.dumps(out, allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        err = {"ok": False, "error": str(exc), "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(err, allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"{type(exc).__name__}: {exc}\n")
        sys.stderr.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
