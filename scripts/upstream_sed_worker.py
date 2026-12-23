#!/usr/bin/env python3
"""Phase B5: Upstream JWST Spectroscopy, Broadband SED & Cosmology Worker.

Invoked by `crates/cgs-server/src/upstream_sed_api.rs` in one of three modes:
  --mode status           Probe real installed versions of upstream JWST/SED/MCMC packages.
  --mode load-photometry  Load a path-confined local CSV/TSV/ASCII or FITS photometry
                          table or JWST 1D spectrum into normalized JSON.
  --mode run              Execute SED/JWST fitting and Bayesian posterior sampling using
                          installed upstream packages (msaexp, bagpipes, prospector, dsps,
                          galapy) when available, falling back cleanly with explicit
                          `engine_mode` provenance (`upstream` | `analytical_preview`).
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import functools
import importlib
import importlib.metadata
import io
import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import numpy as np
except Exception:  # pragma: no cover
    np = None  # type: ignore[assignment]


PROBED_PACKAGES: List[Dict[str, Any]] = [
    {
        "name": "msaexp",
        "import_names": ["msaexp"],
        "display_name": "msaexp (JWST NIRSpec)",
        "category": "jwst_spectroscopy",
        "install_command": "pip install msaexp",
    },
    {
        "name": "grizli",
        "import_names": ["grizli"],
        "display_name": "grizli (JWST/HST Grism)",
        "category": "jwst_spectroscopy",
        "install_command": "pip install grizli",
    },
    {
        "name": "galapy",
        "import_names": ["galapy"],
        "display_name": "GalaPy (Panchromatic SED)",
        "category": "sed_modeling",
        "install_command": "pip install galapy-fit",
    },
    {
        "name": "dsps",
        "import_names": ["dsps"],
        "display_name": "DSPS (Differentiable SPS)",
        "category": "sed_modeling",
        "install_command": "pip install dsps",
    },
    {
        "name": "prospect",
        "import_names": ["prospect"],
        "display_name": "Prospector (Bayesian SED)",
        "category": "sed_modeling",
        "install_command": "pip install astro-prospector",
    },
    {
        "name": "bagpipes",
        "import_names": ["bagpipes"],
        "display_name": "Bagpipes (Bayesian SED)",
        "category": "sed_modeling",
        "install_command": "pip install bagpipes",
    },
    {
        "name": "ppxf",
        "import_names": ["ppxf"],
        "display_name": "pPXF (Full-Spectrum Fitting)",
        "category": "spectroscopy",
        "install_command": "pip install ppxf",
    },
    {
        "name": "emcee",
        "import_names": ["emcee"],
        "display_name": "emcee (Affine-Invariant MCMC)",
        "category": "sampler",
        "install_command": "pip install emcee",
    },
    {
        "name": "dynesty",
        "import_names": ["dynesty"],
        "display_name": "dynesty (Nested Sampling)",
        "category": "sampler",
        "install_command": "pip install dynesty",
    },
    {
        "name": "nautilus",
        "import_names": ["nautilus"],
        "display_name": "nautilus (Neural Nested Sampling)",
        "category": "sampler",
        "install_command": "pip install nautilus-sampler",
    },
    {
        "name": "astropy",
        "import_names": ["astropy"],
        "display_name": "Astropy (FITS & Cosmology)",
        "category": "core_io",
        "install_command": "pip install astropy",
    },
]

# Effective pivot wavelengths in microns for common JWST, HST, SDSS, and Spitzer filters.
FILTER_WAVELENGTH_UM: Dict[str, float] = {
    "f435w": 0.4328,
    "f606w": 0.5921,
    "f775w": 0.7693,
    "f814w": 0.8057,
    "f850lp": 0.9033,
    "f105w": 1.0552,
    "f125w": 1.2486,
    "f140w": 1.3923,
    "f160w": 1.5369,
    "f070w": 0.704,
    "f090w": 0.902,
    "f115w": 1.154,
    "f150w": 1.501,
    "f200w": 1.989,
    "f277w": 2.762,
    "f335m": 3.362,
    "f356w": 3.568,
    "f410m": 4.082,
    "f444w": 4.421,
    "f560w": 5.60,
    "f770w": 7.70,
    "f1000w": 10.0,
    "f1280w": 12.8,
    "f1500w": 15.0,
    "f1800w": 18.0,
    "f2100w": 21.0,
    "irac1": 3.55,
    "irac2": 4.49,
    "irac3": 5.73,
    "irac4": 7.87,
    "u": 0.3551,
    "g": 0.4686,
    "r": 0.6166,
    "i": 0.7480,
    "z": 0.8932,
    "y": 1.021,
    "j": 1.250,
    "h": 1.650,
    "k": 2.150,
    "ks": 2.159,
}

ENGINE_ALIASES: Dict[str, str] = {
    "msaexp": "msaexp",
    "grizli": "grizli",
    "galapy": "galapy",
    "dsps": "dsps",
    "prospect": "prospector",
    "prospector": "prospector",
    "bagpipes": "bagpipes",
    "ppxf": "ppxf",
}

ENGINE_TO_PROBE_NAME: Dict[str, str] = {
    "msaexp": "msaexp",
    "grizli": "grizli",
    "galapy": "galapy",
    "dsps": "dsps",
    "prospector": "prospect",
    "bagpipes": "bagpipes",
    "ppxf": "ppxf",
}

MAX_SPECTRUM_POINTS = 4096


def probe_package(import_names: Sequence[str]) -> Tuple[bool, Optional[str]]:
    """Probe whether any of `import_names` is installed and return (installed, version)."""
    for mod_name in import_names:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                mod = importlib.import_module(mod_name)
            version = getattr(mod, "__version__", None)
            if not version:
                try:
                    version = importlib.metadata.version(mod_name)
                except Exception:
                    version = "installed"
            return True, str(version)
        except (Exception, SystemExit):  # pymultinest exits when libmultinest is missing
            continue
    return False, None


def handle_status() -> Dict[str, Any]:
    packages: List[Dict[str, Any]] = []
    upstream_engines_available: List[str] = []
    samplers_available: List[str] = []

    for spec in PROBED_PACKAGES:
        installed, version = probe_package(spec["import_names"])
        entry = {
            "name": spec["name"],
            "display_name": spec["display_name"],
            "category": spec["category"],
            "installed": installed,
            "version": version,
            "install_command": spec["install_command"],
        }
        packages.append(entry)
        if installed:
            if spec["category"] in (
                "jwst_spectroscopy",
                "sed_modeling",
                "spectroscopy",
                "cosmology_lensing",
            ):
                upstream_engines_available.append(spec["name"])
            elif spec["category"] == "sampler":
                samplers_available.append(spec["name"])

    installed_count = sum(1 for p in packages if p["installed"])
    return {
        "python_version": sys.version.split()[0],
        "packages": packages,
        "installed_count": installed_count,
        "total_count": len(packages),
        "upstream_engines_available": upstream_engines_available,
        "samplers_available": samplers_available,
    }


def _resolve_filter_wavelength_um(band: str) -> Optional[float]:
    key = band.strip().lower().replace("nircam_", "").replace("miri_", "").replace("hst_", "")
    if key in FILTER_WAVELENGTH_UM:
        return FILTER_WAVELENGTH_UM[key]
    for suffix in ("_f", "-"):
        if suffix in key:
            tail = key.split(suffix)[-1]
            if tail in FILTER_WAVELENGTH_UM:
                return FILTER_WAVELENGTH_UM[tail]
    return None


def _parse_float(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    try:
        val = float(raw)
        if math.isfinite(val):
            return val
    except Exception:
        return None
    return None


def _downsample_points(points: List[Dict[str, Any]], max_pts: int) -> List[Dict[str, Any]]:
    if len(points) <= max_pts:
        return points
    stride = max(1, math.ceil(len(points) / max_pts))
    return points[::stride][:max_pts]


def _parse_fits_unit(unit_str: Optional[str], u_mod: Any) -> Any:
    """Parse a FITS TUNIT string into an astropy Unit, normalizing common aliases."""
    if unit_str is None:
        return None
    cleaned = str(unit_str).strip()
    if not cleaned:
        return None
    aliases = {
        "microjy": "uJy",
        "microjansky": "uJy",
        "microjanskys": "uJy",
        "ujy": "uJy",
        "mjy": "mJy",
        "njy": "nJy",
        "jy": "Jy",
        "angstrom": "Angstrom",
        "angstroms": "Angstrom",
        "aa": "Angstrom",
        "micron": "um",
        "microns": "um",
    }
    normalized = aliases.get(cleaned.lower(), cleaned)
    try:
        return u_mod.Unit(normalized)
    except Exception as exc:
        raise ValueError(f"Unrecognized FITS column unit '{cleaned}': {exc}") from exc


def _load_fits_table(path: Path) -> Tuple[str, List[Dict[str, Any]], str]:
    try:
        from astropy import units as u  # type: ignore[import-not-found]
        from astropy.io import fits  # type: ignore[import-not-found]
    except Exception as exc:
        raise RuntimeError(f"Astropy is required to read FITS files: {exc}") from exc

    points: List[Dict[str, Any]] = []
    data_kind = "spectrum_1d"
    with fits.open(str(path), memmap=False) as hdul:
        table_hdu = None
        for hdu in hdul:
            if getattr(hdu, "data", None) is not None and hasattr(hdu.data, "names") and hdu.data.names:
                table_hdu = hdu
                break
        if table_hdu is None:
            raise ValueError("No readable binary/ASCII table HDU found in FITS file")

        names_lower = {name.lower(): name for name in table_hdu.data.names}
        band_col = next((names_lower[k] for k in ("band", "filter", "filter_name") if k in names_lower), None)
        wave_col = next(
            (
                names_lower[k]
                for k in ("wave_um", "wavelength_um", "wavelength", "wave", "lam_um", "wave_angstrom")
                if k in names_lower
            ),
            None,
        )
        flux_col = next(
            (names_lower[k] for k in ("flux_ujy", "flux", "f_nu", "fnu", "flam") if k in names_lower),
            None,
        )
        err_col = next(
            (
                names_lower[k]
                for k in ("err_ujy", "flux_err", "flux_error", "err", "error", "sigma")
                if k in names_lower
            ),
            None,
        )

        if flux_col is None:
            raise ValueError("FITS table missing required flux column (flux_ujy / flux)")

        columns = getattr(table_hdu, "columns", None)
        wave_unit_raw = columns[wave_col].unit if (columns is not None and wave_col is not None) else None
        flux_unit_raw = columns[flux_col].unit if columns is not None else None
        err_unit_raw = columns[err_col].unit if (columns is not None and err_col is not None) else None

        wave_unit = _parse_fits_unit(wave_unit_raw, u)
        if wave_unit is not None and not wave_unit.is_equivalent(u.um):
            raise ValueError(f"Unsupported FITS wavelength unit '{wave_unit_raw}'; expected length unit convertible to um")

        flux_unit = _parse_fits_unit(flux_unit_raw, u)
        if flux_unit is None:
            if flux_col.lower() == "flux_ujy":
                flux_unit = u.uJy
            else:
                raise ValueError(
                    f"FITS flux column '{flux_col}' is missing a TUNIT header; "
                    f"specify a flux density unit convertible to uJy (e.g., uJy, mJy, Jy, or erg / (s cm2 Angstrom)) "
                    f"or name the column 'flux_ujy'"
                )
        if not flux_unit.is_equivalent(u.uJy, equivalencies=u.spectral_density(1.0 * u.um)):
            raise ValueError(
                f"Incompatible FITS flux unit '{flux_unit_raw}' for column '{flux_col}': "
                f"cannot convert to microjanskys (uJy)"
            )

        err_unit = _parse_fits_unit(err_unit_raw, u) if err_col is not None else None
        if err_unit is None:
            err_unit = flux_unit
        elif not err_unit.is_equivalent(u.uJy, equivalencies=u.spectral_density(1.0 * u.um)):
            raise ValueError(
                f"Incompatible FITS error unit '{err_unit_raw}' for column '{err_col}': "
                f"cannot convert to microjanskys (uJy)"
            )

        data_kind = "photometry" if band_col is not None else "spectrum_1d"
        wave_is_angstrom = wave_col is not None and (
            "angstrom" in wave_col.lower() or wave_col.lower().endswith("_aa")
        )

        rows = table_hdu.data
        for idx in range(len(rows)):
            row = rows[idx]
            raw_flux = _parse_float(row[flux_col])
            if raw_flux is None:
                continue

            label = str(row[band_col]).strip() if band_col is not None else f"ch_{idx + 1}"
            wave_um = _parse_float(row[wave_col]) if wave_col is not None else None
            if wave_um is not None:
                if wave_unit is not None:
                    wave_um = float((wave_um * wave_unit).to_value(u.um))
                elif wave_is_angstrom:
                    wave_um = wave_um / 1e4
            if wave_um is None and band_col is not None:
                wave_um = _resolve_filter_wavelength_um(label)
            if wave_um is None or wave_um <= 0.0:
                continue

            equiv = u.spectral_density(wave_um * u.um)
            flux = float((raw_flux * flux_unit).to_value(u.uJy, equivalencies=equiv))
            if not math.isfinite(flux):
                continue

            raw_err = _parse_float(row[err_col]) if err_col is not None else None
            err: Optional[float] = None
            if raw_err is not None and raw_err > 0.0:
                err_conv = float((raw_err * err_unit).to_value(u.uJy, equivalencies=equiv))
                if math.isfinite(err_conv) and err_conv > 0.0:
                    err = err_conv
            if err is None or err <= 0.0:
                err = max(abs(flux) * 0.1, 1e-4)

            points.append(
                {
                    "label": label,
                    "wave_um": round(wave_um, 6),
                    "flux_ujy": round(flux, 6),
                    "err_ujy": round(err, 6),
                    "snr": round(flux / err, 3) if err > 0 else 0.0,
                }
            )

    if not points:
        raise ValueError("FITS table contained zero valid wavelength/flux rows")
    points.sort(key=lambda p: p["wave_um"])
    points = _downsample_points(points, MAX_SPECTRUM_POINTS)
    return data_kind, points, "fits"


def _load_delimited_table(path: Path) -> Tuple[str, List[Dict[str, Any]], str]:
    raw_text = path.read_text(encoding="utf-8", errors="replace")
    lines = [ln for ln in raw_text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if len(lines) < 2:
        raise ValueError("Table must contain a header row and at least one data row")

    delimiter = "\t" if "\t" in lines[0] else ("," if "," in lines[0] else None)
    if delimiter is None:
        # Whitespace-delimited table
        headers = [h.strip().lower() for h in lines[0].split()]
        raw_rows = [dict(zip(headers, ln.split())) for ln in lines[1:]]
        source_format = "ascii"
    else:
        reader = csv.DictReader(lines, delimiter=delimiter)
        headers = [h.strip().lower() for h in (reader.fieldnames or [])]
        raw_rows = [
            {(k.strip().lower() if k else ""): (v.strip() if isinstance(v, str) else v) for k, v in r.items()}
            for r in reader
        ]
        source_format = "tsv" if delimiter == "\t" else "csv"

    band_col = next((k for k in ("band", "filter", "filter_name") if k in headers), None)
    wave_col = next(
        (
            k
            for k in ("wave_um", "wavelength_um", "wavelength", "wave", "lam_um", "wave_angstrom")
            if k in headers
        ),
        None,
    )
    flux_col = next((k for k in ("flux_ujy", "flux", "f_nu", "fnu") if k in headers), None)
    err_col = next(
        (k for k in ("err_ujy", "flux_err", "flux_error", "err", "error", "sigma") if k in headers),
        None,
    )

    if flux_col is None:
        raise ValueError("Input table missing required flux column (flux_ujy or flux)")

    data_kind = "photometry" if band_col is not None else "spectrum_1d"
    wave_is_angstrom = wave_col is not None and (
        "angstrom" in wave_col or wave_col.endswith("_aa")
    )

    points: List[Dict[str, Any]] = []
    for idx, row in enumerate(raw_rows):
        flux = _parse_float(row.get(flux_col))
        if flux is None:
            continue
        err = _parse_float(row.get(err_col)) if err_col else None
        if err is None or err <= 0.0:
            err = max(abs(flux) * 0.1, 1e-4)

        label = str(row.get(band_col, "")).strip() if band_col else f"ch_{idx + 1}"
        wave_um = _parse_float(row.get(wave_col)) if wave_col else None
        if wave_um is not None and wave_is_angstrom:
            wave_um = wave_um / 1e4
        if wave_um is None and band_col:
            wave_um = _resolve_filter_wavelength_um(label)
        if wave_um is None or wave_um <= 0.0:
            continue

        points.append(
            {
                "label": label or f"pt_{idx + 1}",
                "wave_um": round(wave_um, 6),
                "flux_ujy": round(flux, 6),
                "err_ujy": round(err, 6),
                "snr": round(flux / err, 3) if err > 0 else 0.0,
            }
        )

    if not points:
        raise ValueError("Table contained zero valid wavelength/flux rows")
    points.sort(key=lambda p: p["wave_um"])
    points = _downsample_points(points, MAX_SPECTRUM_POINTS)
    return data_kind, points, source_format


def _validate_confined_path(
    raw_path: str, allowed_roots: Optional[Sequence[str]] = None
) -> Path:
    """Defense-in-depth path confinement against allowed_roots or CGS_DATA_ROOTS."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise ValueError("Missing required 'path' field")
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
        raise FileNotFoundError(f"File '{p.name}' does not exist")
    canonical = p.resolve(strict=True)

    roots: List[Path] = []
    confinement_requested = False
    if allowed_roots is not None:
        confinement_requested = True
        for r in allowed_roots:
            try:
                rc = Path(os.path.expanduser(str(r))).resolve(strict=True)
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
            raise ValueError(f"Photometry path '{p.name}' is outside allowed data roots")

    return canonical


def handle_load_photometry(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_path = str(payload.get("path", "")).strip()
    if not raw_path:
        raise ValueError("Missing required 'path' field")
    allowed_roots = payload.get("allowed_roots")
    if allowed_roots is not None and not isinstance(allowed_roots, list):
        raise ValueError("'allowed_roots' must be a list of directory paths")
    path = _validate_confined_path(raw_path, allowed_roots=allowed_roots)

    ext = path.suffix.lower()
    if ext in (".fits", ".fit"):
        data_kind, points, source_format = _load_fits_table(path)
    else:
        data_kind, points, source_format = _load_delimited_table(path)

    waves = [p["wave_um"] for p in points]
    snrs = sorted(p["snr"] for p in points)
    median_snr = snrs[len(snrs) // 2] if snrs else 0.0
    return {
        "file_name": path.name,
        "source_format": source_format,
        "data_kind": data_kind,
        "n_points": len(points),
        "wave_min_um": min(waves),
        "wave_max_um": max(waves),
        "median_snr": round(median_snr, 3),
        "points": points,
        "summary": (
            f"Loaded {len(points)} {'photometric bands' if data_kind == 'photometry' else '1D spectral channels'} "
            f"({min(waves):.2f} to {max(waves):.2f} um, median S/N {median_snr:.1f}) from {path.name}"
        ),
    }


def _age_of_universe_gyr(z: float) -> float:
    """Exact flat LambdaCDM age of the Universe in Gyr (Planck18: H0=67.4, Om=0.315, Ol=0.685)."""
    z_clamped = max(0.0, float(z))
    h0 = 67.4
    om = 0.315
    ol = 1.0 - om
    # 1 / H0 in Gyr: 977.7922216731284 / H0
    t_h_gyr = 977.7922216731284 / h0
    x = math.sqrt(ol / (om * ((1.0 + z_clamped) ** 3)))
    return (2.0 * t_h_gyr / (3.0 * math.sqrt(ol))) * math.asinh(x)


def _luminosity_distance_mpc(z: float) -> float:
    """Flat LambdaCDM luminosity distance in Mpc (Planck18: H0=67.4, Om=0.315)."""
    if z <= 1e-6:
        return 1e-3
    h0 = 67.4
    om = 0.315
    ol = 1.0 - om
    c_kms = 299792.458
    n_steps = 32
    dz = z / n_steps
    acc = 0.0
    for i in range(n_steps):
        zi = (i + 0.5) * dz
        ez = math.sqrt(om * (1.0 + zi) ** 3 + ol)
        acc += dz / ez
    return (c_kms / h0) * (1.0 + z) * acc


def _calzetti_k(wave_rest_um: float) -> float:
    """Calzetti et al. (2000) dust attenuation curve k'(lambda)."""
    rv = 4.05
    lam = max(0.09, min(2.2, wave_rest_um))
    if lam < 0.63:
        k_val = 2.659 * (-2.156 + 1.509 / lam - 0.198 / (lam ** 2) + 0.011 / (lam ** 3)) + rv
    else:
        k_val = 2.659 * (-1.857 + 1.040 / lam) + rv
    return max(0.0, k_val)


def _madau_igm_transmission(wave_rest_um: float, z: float) -> float:
    """Approximate Madau (1995) IGM attenuation shortward of rest-frame Ly-alpha."""
    if wave_rest_um >= 0.121567:
        return 1.0
    if wave_rest_um < 0.0912:
        return math.exp(-3.5 * (1.0 + z) ** 0.5)
    tau_eff = 0.0036 * (1.0 + z) ** 3.46
    return max(1e-4, math.exp(-min(tau_eff, 15.0)))


def _eval_sed_flux_ujy(
    wave_obs_um: float,
    z: float,
    log_mstar: float,
    av_mag: float,
    log_age_gyr: float,
    log_z_zsun: float,
    include_lines: bool = True,
    spectral_r: float = 100.0,
) -> Tuple[float, float]:
    """Physically motivated broadband + nebular SED forward model in microJanskys.

    Returns (total_flux_ujy, continuum_flux_ujy).
    """
    one_plus_z = 1.0 + max(0.0, z)
    wave_rest = wave_obs_um / one_plus_z
    age_gyr = 10.0 ** log_age_gyr
    z_lin = 10.0 ** log_z_zsun

    # Young OB continuum + evolved stellar population with Balmer / 4000 A break
    young_weight = 1.0 / (1.0 + (age_gyr / 0.25) ** 1.35)
    old_weight = 1.0 - young_weight

    # UV/optical slope in F_nu
    f_young = young_weight * (wave_rest / 0.15) ** 0.25 * math.exp(-0.08 / max(wave_rest, 0.05))
    # Evolved population peaks in rest-frame NIR ~1.6 um (H- bump)
    x_nir = math.log(max(wave_rest, 0.05) / 1.55)
    f_old = old_weight * 2.4 * math.exp(-0.5 * (x_nir / 0.85) ** 2) * (1.0 + 0.18 * z_lin)

    # Balmer / 4000 A break factor
    break_strength = 1.0 + 1.35 * old_weight * (1.0 + 0.25 * max(0.0, log_z_zsun + 1.0))
    if wave_rest < 0.375:
        break_factor = 1.0 / break_strength
    elif wave_rest < 0.41:
        frac = (wave_rest - 0.375) / 0.035
        break_factor = (1.0 / break_strength) * (1.0 - frac) + frac
    else:
        break_factor = 1.0

    # Dust attenuation (Calzetti 2000)
    k_lam = _calzetti_k(wave_rest)
    dust_atten = 10.0 ** (-0.4 * av_mag * (k_lam / 4.05))

    # IGM attenuation (Madau 1995)
    igm_trans = _madau_igm_transmission(wave_rest, z)

    # Mass-to-light scaling and cosmological dimming
    dl_mpc = _luminosity_distance_mpc(z)
    mstar_1e9 = 10.0 ** (log_mstar - 9.0)
    # Calibrated so a 1e9 M_sun star-forming galaxy at z~6 has ~0.15 - 0.5 uJy in NIRCam
    norm = 4.2e6 * mstar_1e9 * one_plus_z / (dl_mpc ** 2)

    continuum = norm * (f_young + f_old) * break_factor * dust_atten * igm_trans

    # Nebular emission lines (Ly-alpha, [O II], H-beta, [O III], H-alpha).
    # IGM attenuation is already applied once via `continuum` above, so Ly-alpha is not
    # multiplied by `igm_trans` a second time. Line width scales with spectral resolution R.
    line_boost = 0.0
    if include_lines and young_weight > 0.05:
        line_specs = (
            (0.12157, 0.45),
            (0.37270, 0.28),
            (0.48613, 0.35),
            (0.49589, 0.55),
            (0.50068, 1.55),
            (0.65628, 1.15),
        )
        r_eff = max(float(spectral_r), 10.0)
        for lam0, amp in line_specs:
            sigma_rest = lam0 / (2.354820045 * r_eff)
            dw = (wave_rest - lam0) / sigma_rest
            if abs(dw) < 4.5:
                line_boost += amp * young_weight * math.exp(-0.5 * dw * dw)

    total = continuum * (1.0 + line_boost)
    return max(total, 1e-8), max(continuum, 1e-8)


def _default_benchmark_data(data_kind: str) -> List[Dict[str, Any]]:
    """Built-in JWST JADES z=7.3 galaxy photometry or NIRSpec PRISM 1D spectrum."""
    true_params = (7.28, 9.35, 0.35, -0.85, -0.70)
    if data_kind == "spectrum_1d":
        pts: List[Dict[str, Any]] = []
        n_chan = 80
        for i in range(n_chan):
            w = 0.70 + (5.20 - 0.70) * (i / (n_chan - 1))
            f_mod, _ = _eval_sed_flux_ujy(w, *true_params, include_lines=True)
            err = max(0.06 * f_mod, 0.015)
            # Deterministic small perturbation
            noise = err * 0.45 * math.sin(13.7 * i + 0.5)
            f_obs = max(0.005, f_mod + noise)
            pts.append(
                {
                    "label": f"prism_{i + 1}",
                    "wave_um": round(w, 4),
                    "flux_ujy": round(f_obs, 5),
                    "err_ujy": round(err, 5),
                    "snr": round(f_obs / err, 2),
                }
            )
        return pts

    bands = [
        ("F090W", 0.902),
        ("F115W", 1.154),
        ("F150W", 1.501),
        ("F200W", 1.989),
        ("F277W", 2.762),
        ("F335M", 3.362),
        ("F356W", 3.568),
        ("F410M", 4.082),
        ("F444W", 4.421),
        ("F770W", 7.700),
    ]
    pts = []
    for idx, (name, w) in enumerate(bands):
        f_mod, _ = _eval_sed_flux_ujy(w, *true_params, include_lines=True)
        err = max(0.07 * f_mod, 0.012)
        noise = err * 0.38 * math.cos(5.3 * idx + 0.9)
        f_obs = max(0.002, f_mod + noise)
        pts.append(
            {
                "label": name,
                "wave_um": w,
                "flux_ujy": round(f_obs, 5),
                "err_ujy": round(err, 5),
                "snr": round(f_obs / err, 2),
            }
        )
    return pts


def _run_affine_mcmc_numpy(
    log_prob_fn: Any,
    bounds: List[Tuple[float, float]],
    init_theta: Sequence[float],
    n_walkers: int,
    n_steps: int,
    seed: int,
    use_emcee: bool,
) -> Tuple[List[List[float]], List[float], str]:
    """Run affine-invariant MCMC using real `emcee` if installed, else built-in Goodman-Weare stretch move."""
    assert np is not None
    rng = np.random.default_rng(seed)
    ndim = len(bounds)
    lows = np.array([b[0] for b in bounds], dtype=float)
    highs = np.array([b[1] for b in bounds], dtype=float)
    spans = np.maximum(highs - lows, 1e-6)
    center = np.clip(np.array(init_theta, dtype=float), lows + 1e-4 * spans, highs - 1e-4 * spans)

    # Initialize walkers in a compact ball around initial optimum, keeping every walker inside
    # the physically allowed prior support (finite log_prob).
    p0 = center[None, :] + rng.normal(0.0, 0.03, size=(n_walkers, ndim)) * spans[None, :]
    p0 = np.clip(p0, lows + 1e-5 * spans, highs - 1e-5 * spans)
    for i in range(n_walkers):
        if not math.isfinite(log_prob_fn(p0[i])):
            # Clamp log_age_gyr (index 3) below age of Universe at walker's redshift (index 0)
            if ndim >= 4:
                max_age_log = math.log10(max(_age_of_universe_gyr(float(p0[i, 0])), 1e-3)) - 1e-3
                p0[i, 3] = min(float(p0[i, 3]), max(lows[3] + 1e-5 * spans[3], max_age_log))
            if not math.isfinite(log_prob_fn(p0[i])):
                p0[i] = center.copy()

    if use_emcee:
        import emcee  # type: ignore[import-not-found]

        sampler = emcee.EnsembleSampler(n_walkers, ndim, log_prob_fn)
        sampler.run_mcmc(p0, n_steps, progress=False)
        burn = max(1, n_steps // 3)
        chain = sampler.get_chain(discard=burn, flat=True)
        logp = sampler.get_log_prob(discard=burn, flat=True)
        return chain.tolist(), logp.tolist(), "emcee"

    # Built-in Goodman & Weare (2010) stretch-move ensemble sampler
    a_scale = 2.0
    pos = p0.copy()
    lp = np.array([log_prob_fn(pos[i]) for i in range(n_walkers)], dtype=float)
    burn = max(1, n_steps // 3)
    kept_samples: List[np.ndarray] = []
    kept_lp: List[np.ndarray] = []

    half = n_walkers // 2
    for step in range(n_steps):
        for group_idx in (0, 1):
            if group_idx == 0:
                active = np.arange(0, half)
                comp = np.arange(half, n_walkers)
            else:
                active = np.arange(half, n_walkers)
                comp = np.arange(0, half)
            partners = comp[rng.integers(0, len(comp), size=len(active))]
            u = rng.random(len(active))
            zz = ((a_scale - 1.0) * u + 1.0) ** 2 / a_scale
            for idx_local, w_i in enumerate(active):
                partner = pos[partners[idx_local]]
                z_val = zz[idx_local]
                prop = partner + z_val * (pos[w_i] - partner)
                if np.any(prop < lows) or np.any(prop > highs):
                    continue
                prop_lp = log_prob_fn(prop)
                if not math.isfinite(prop_lp):
                    continue
                log_acc = (ndim - 1) * math.log(z_val) + (prop_lp - lp[w_i])
                if log_acc >= 0.0 or math.log(max(rng.random(), 1e-300)) < log_acc:
                    pos[w_i] = prop
                    lp[w_i] = prop_lp
        if step >= burn:
            kept_samples.append(pos.copy())
            kept_lp.append(lp.copy())

    chain_arr = np.vstack(kept_samples)
    lp_arr = np.concatenate(kept_lp)
    return chain_arr.tolist(), lp_arr.tolist(), "builtin_affine_mcmc"


def _build_corner_marginals(
    samples: List[List[float]],
    param_names: List[str],
    n_bins_1d: int = 18,
    n_bins_2d: int = 14,
) -> Dict[str, Any]:
    assert np is not None
    arr = np.array(samples, dtype=float)
    hist_1d: Dict[str, Any] = {}
    for idx, name in enumerate(param_names):
        col = arr[:, idx]
        lo = float(np.percentile(col, 1))
        hi = float(np.percentile(col, 99))
        if hi <= lo:
            hi = lo + 1e-3
        counts, edges = np.histogram(col, bins=n_bins_1d, range=(lo, hi), density=True)
        centers = 0.5 * (edges[:-1] + edges[1:])
        hist_1d[name] = {
            "centers": [round(float(v), 5) for v in centers],
            "density": [round(float(v), 5) for v in counts],
        }

    # Include lower-triangle 2D marginals for first 4 primary parameters
    corner_params = param_names[:4]
    pairs_2d: List[Dict[str, Any]] = []
    for yi in range(1, len(corner_params)):
        for xi in range(yi):
            x_name = corner_params[xi]
            y_name = corner_params[yi]
            x_col = arr[:, xi]
            y_col = arr[:, yi]
            x_lo, x_hi = float(np.percentile(x_col, 1)), float(np.percentile(x_col, 99))
            y_lo, y_hi = float(np.percentile(y_col, 1)), float(np.percentile(y_col, 99))
            if x_hi <= x_lo:
                x_hi = x_lo + 1e-3
            if y_hi <= y_lo:
                y_hi = y_lo + 1e-3
            h2d, x_edges, y_edges = np.histogram2d(
                x_col, y_col, bins=n_bins_2d, range=[[x_lo, x_hi], [y_lo, y_hi]]
            )
            max_c = float(h2d.max()) if h2d.size > 0 else 1.0
            norm_grid = (h2d / max(max_c, 1e-9)).T  # [row=y][col=x]
            pairs_2d.append(
                {
                    "x_param": x_name,
                    "y_param": y_name,
                    "x_edges": [round(float(v), 5) for v in x_edges],
                    "y_edges": [round(float(v), 5) for v in y_edges],
                    "grid": [[round(float(cell), 4) for cell in row] for row in norm_grid],
                    "levels": [0.135, 0.606],
                }
            )
    return {
        "params": corner_params,
        "hist_1d": hist_1d,
        "pairs_2d": pairs_2d,
    }


def _generate_reproducible_script(
    engine: str,
    sampler: str,
    data_kind: str,
    best_fit: Dict[str, float],
    priors: Dict[str, List[float]],
    n_walkers: int,
    n_steps: int,
) -> str:
    z0 = best_fit["z"]
    m0 = best_fit["log_mstar"]
    av0 = best_fit["av_mag"]
    age0 = best_fit["log_age_gyr"]
    met0 = best_fit["log_z_zsun"]

    header = (
        f'"""Reproducible HaloSight Phase B5 {engine} + {sampler} Workbench Script."""\n'
        f"import numpy as np\n\n"
        f"BEST_FIT = {{\n"
        f"    'z': {z0:.4f},\n"
        f"    'log_mstar': {m0:.4f},\n"
        f"    'av_mag': {av0:.4f},\n"
        f"    'log_age_gyr': {age0:.4f},\n"
        f"    'log_z_zsun': {met0:.4f},\n"
        f"}}\n"
        f"PRIORS = {json.dumps(priors, indent=2)}\n\n"
    )

    if engine == "msaexp":
        body = (
            "import msaexp.spectrum\n\n"
            "# msaexp SPEC1D file (*.spec.fits); fit_redshift returns (Figure, Table, dict)\n"
            "fig, sp, data = msaexp.spectrum.fit_redshift(\n"
            "    'halosight.spec.fits',\n"
            f"    z0=[{priors['z'][0]:.3f}, {priors['z'][1]:.3f}],\n"
            "    scale_disp=1.3,\n"
            ")\n"
            "print('Best-fit z:', data['z'])\n"
        )
    elif engine == "grizli":
        # grizli fits slitless grism beams, not photometry: this is an export for real beams
        # (grizli 1.14.3 API: fit_redshift returns (fit_data, fig) and the key is 'zbest').
        body = (
            "from grizli import multifit, utils\n\n"
            "# Fit JWST NIRISS / NIRCam / HST WFC3 slitless grism beams\n"
            "mb = multifit.MultiBeam('beams.fits', fcontam=0.2, psf=True)\n"
            "t0 = utils.load_templates(fwhm=1200, line_complexes=True, stars=False)\n"
            f"fit, fig = mb.fit_redshift(zr=[{priors['z'][0]:.3f}, {priors['z'][1]:.3f}], dz=[0.004, 0.0005], templates=t0)\n"
            "print('Best-fit grism z:', fit['zbest'])\n"
        )
    elif engine == "bagpipes":
        body = (
            "import bagpipes as pipes\n\n"
            "exp_sfh = {\n"
            f"    'age': (10**{priors['log_age_gyr'][0]:.2f}, 10**{priors['log_age_gyr'][1]:.2f}),\n"
            "    'tau': (0.1, 10.0),\n"
            f"    'massformed': ({priors['log_mstar'][0]:.2f}, {priors['log_mstar'][1]:.2f}),\n"
            f"    'metallicity': (10**{priors['log_z_zsun'][0]:.2f}, 10**{priors['log_z_zsun'][1]:.2f}),\n"
            "}\n"
            f"dust = {{'type': 'Calzetti', 'Av': ({priors['av_mag'][0]:.2f}, {priors['av_mag'][1]:.2f})}}\n"
            f"fit_instructions = {{'redshift': ({priors['z'][0]:.3f}, {priors['z'][1]:.3f}), 'exponential': exp_sfh, 'dust': dust}}\n"
            "print('Configured Bagpipes fit_instructions:', fit_instructions)\n"
        )
    elif engine == "prospector":
        body = (
            "from prospect.models import SpecModel\n"
            "from prospect.models.templates import TemplateLibrary\n\n"
            "model_params = TemplateLibrary['parametric_sfh']\n"
            f"model_params['zred']['init'] = {z0:.4f}\n"
            f"model_params['mass']['init'] = 10**{m0:.4f}\n"
            f"model_params['dust2']['init'] = {av0 / 1.086:.4f}\n"
            "model = SpecModel(model_params)\n"
            f"print('Prospector model ready with {n_walkers} walkers / {n_steps} steps')\n"
        )
    elif engine == "dsps":
        body = (
            "import jax.numpy as jnp\n"
            "from dsps import calc_rest_sed_sfh_table_lognormal_mdf\n\n"
            f"# Differentiable SPS evaluation at z={z0:.4f}, logM*={m0:.3f}\n"
            "print('DSPS differentiable SPS configured for HaloSight SED workbench')\n"
        )
    elif engine == "galapy":
        body = (
            "from galapy.Galaxy import GXY\n\n"
            f"gxy = GXY(age=10**{age0:.3f} * 1e9, redshift={z0:.4f})\n"
            "print('GalaPy panchromatic galaxy model initialized:', gxy)\n"
        )
    elif engine == "ppxf":
        body = (
            "import numpy as np\n"
            "from ppxf.ppxf import ppxf\n"
            "from ppxf import ppxf_util\n\n"
            f"# Full-spectrum penalized pixel fitting initialized near z={z0:.4f}\n"
            "def run_ppxf_example(wave_a, flux, flux_err, templates, velscale=65.0):\n"
            "    galaxy, ln_lam, velscale = ppxf_util.log_rebin(wave_a, flux, velscale=velscale)\n"
            "    scale = np.median(galaxy[galaxy > 0])\n"
            "    pp = ppxf(templates, galaxy / scale, flux_err / scale, velscale, start=[0.0, 150.0], degree=2, mdegree=2)\n"
            "    return pp\n"
        )
    else:
        raise ValueError(f"Unsupported SED engine for script generation: {engine!r}")

    sampler_note = (
        f"\n# Posterior sampler: {sampler} (data_kind={data_kind}, n_walkers={n_walkers}, n_steps={n_steps})\n"
    )
    return header + body + sampler_note


def _generate_bibtex(engine: str, sampler: str) -> str:
    entries: Dict[str, str] = {
        "msaexp": "@software{Brammer2023msaexp,\n  author = {Brammer, Gabriel},\n  title = {msaexp: NIRSpec MSA data reduction and analysis},\n  year = {2023},\n  doi = {10.5281/zenodo.7299500}\n}",
        "grizli": "@software{Brammer2019grizli,\n  author = {Brammer, Gabriel},\n  title = {Grizli: Grism redshift and line analysis software},\n  year = {2019},\n  doi = {10.5281/zenodo.1146904}\n}",
        "galapy": "@article{Ronconi2024galapy,\n  author = {Ronconi, T. and others},\n  title = {GalaPy: A highly optimised C++/Python spectral modelling tool for galaxies},\n  journal = {A\\&A},\n  volume = {685},\n  pages = {A161},\n  year = {2024},\n  doi = {10.1051/0004-6361/202346978}\n}",
        "dsps": "@article{Hearin2023DSPS,\n  author  = {{Hearin}, Andrew P. and {Chaves-Montero}, Jon{\\'a}s and {Alarcon}, Alex and {Becker}, Matthew R. and {Benson}, Andrew},\n  title   = \"{Differentiable stellar population synthesis with DSPS}\",\n  journal = {\\mnras},\n  year    = 2023,\n  volume  = {521},\n  number  = {2},\n  pages   = {1741-1756},\n  doi     = {10.1093/mnras/stad456}\n}",
        "prospector": "@article{Johnson2021prospector,\n  author = {Johnson, Benjamin D. and Leja, Joel and Conroy, Charlie and Speagle, Joshua S.},\n  title = {Stellar Population Inference with Prospector},\n  journal = {ApJS},\n  volume = {254},\n  pages = {22},\n  year = {2021}\n}",
        "bagpipes": "@article{Carnall2018bagpipes,\n  author = {Carnall, A. C. and McLure, R. J. and Dunlop, J. S. and Dav{\\'e}, R.},\n  title = {Inferring the star formation histories of massive quiescent galaxies with BAGPIPES},\n  journal = {MNRAS},\n  volume = {480},\n  pages = {4379},\n  year = {2018}\n}",
        "ppxf": (
            "@ARTICLE{Cappellari2023MNRAS.526.3273C,\n"
            "  author = {{Cappellari}, Michele},\n"
            "  title = \"{Full spectrum fitting with photometry in PPXF: stellar population versus dynamical masses, non-parametric star formation history and metallicity for 3200 LEGA-C galaxies at redshift z = 0.8}\",\n"
            "  journal = {\\mnras},\n"
            "  year = 2023,\n"
            "  volume = {526},\n"
            "  number = {3},\n"
            "  pages = {3273-3300},\n"
            "  doi = {10.1093/mnras/stad2597},\n"
            "  adsurl = {https://ui.adsabs.harvard.edu/abs/2023MNRAS.526.3273C}\n"
            "}\n\n"
            "@ARTICLE{Cappellari2017MNRAS.466..798C,\n"
            "  author = {{Cappellari}, Michele},\n"
            "  title = \"{Improving the full spectrum fitting method: accurate convolution with Gauss-Hermite functions}\",\n"
            "  journal = {\\mnras},\n"
            "  year = 2017,\n"
            "  volume = {466},\n"
            "  number = {1},\n"
            "  pages = {798-811},\n"
            "  doi = {10.1093/mnras/stw3020},\n"
            "  adsurl = {https://ui.adsabs.harvard.edu/abs/2017MNRAS.466..798C}\n"
            "}"
        ),
        "emcee": "@article{ForemanMackey2013emcee,\n  author = {Foreman-Mackey, Daniel and Hogg, David W. and Lang, Dustin and Goodman, Jonathan},\n  title = {emcee: The MCMC Hammer},\n  journal = {PASP},\n  volume = {125},\n  pages = {306},\n  year = {2013}\n}",
        "dynesty": "@article{Speagle2020dynesty,\n  author = {Speagle, Joshua S.},\n  title = {dynesty: a dynamic nested sampling package for estimating Bayesian posteriors and evidences},\n  journal = {MNRAS},\n  volume = {493},\n  pages = {3132},\n  year = {2020}\n}",
    }
    blocks = [entries.get(engine, entries["prospector"])]
    if sampler in entries and sampler != engine:
        blocks.append(entries[sampler])
    elif "emcee" in entries:
        blocks.append(entries["emcee"])
    return "\n\n".join(blocks)


def _resample_weighted_posterior(
    samples_raw: Any,
    logwt: Any,
    logz_final: Optional[float],
    rng: Any,
) -> List[List[float]]:
    """Convert nonuniform nested-sampling draws into equal-weight posterior draws via systematic resampling."""
    arr = np.asarray(samples_raw, dtype=float)
    n_pts = len(arr)
    if n_pts == 0:
        return []
    lw = np.asarray(logwt, dtype=float)
    if len(lw) != n_pts:
        return arr.tolist()
    if logz_final is not None and math.isfinite(float(logz_final)):
        lw = lw - float(logz_final)
    finite_mask = np.isfinite(lw)
    if not np.any(finite_mask):
        return arr.tolist()
    max_lw = float(np.max(lw[finite_mask]))
    weights = np.where(finite_mask, np.exp(np.clip(lw - max_lw, -700.0, 0.0)), 0.0)
    w_sum = float(np.sum(weights))
    if not (w_sum > 0.0 and math.isfinite(w_sum)):
        return arr.tolist()
    weights = weights / w_sum
    cdf = np.cumsum(weights)
    cdf[-1] = 1.0
    u = (np.arange(n_pts, dtype=float) + float(rng.random())) / float(n_pts)
    indices = np.searchsorted(cdf, u, side="right")
    indices = np.clip(indices, 0, n_pts - 1)
    return arr[indices].tolist()


# NIRSpec disperser -> (GRATING, FILTER) header values read by msaexp's resolution curves.
MSAEXP_GRATINGS: Dict[str, Tuple[str, str]] = {
    "prism": ("PRISM", "CLEAR"),
    "g140m": ("G140M", "F100LP"),
    "g235m": ("G235M", "F170LP"),
    "g395m": ("G395M", "F290LP"),
}


def _normalize_msaexp_grating(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    key = str(raw).strip().lower().split("/")[0].split("_")[0].split("-")[0]
    return key if key in MSAEXP_GRATINGS else None


def infer_nirspec_grating(waves: Sequence[float]) -> str:
    """Pick the disperser from sampling and coverage when the caller did not give one.

    PRISM pixels sample lambda/dlambda of ~60-600; the M gratings ~2000-6000, so the
    median sampling separates them. Gratings are then chosen by which nominal
    coverage (JDox: G140M/F100LP 0.97-1.89, G235M/F170LP 1.66-3.17, G395M/F290LP
    2.87-5.27 um) holds the most pixels.
    """
    w = sorted(float(x) for x in waves)
    ratios = [w[i] / (w[i + 1] - w[i]) for i in range(len(w) - 1) if w[i + 1] > w[i]]
    ratios.sort()
    if not ratios or ratios[len(ratios) // 2] < 1000.0:
        return "prism"
    cover = {"g140m": (0.97, 1.89), "g235m": (1.66, 3.17), "g395m": (2.87, 5.27)}
    return max(cover, key=lambda g: sum(1 for x in w if cover[g][0] <= x <= cover[g][1]))


def write_msaexp_spec1d(
    path: str,
    wave_um: Sequence[float],
    flux_ujy: Sequence[float],
    err_ujy: Sequence[float],
    grating: str,
) -> str:
    """Write a minimal msaexp SPEC1D FITS file (wave [um], flux and err [uJy])."""
    from astropy.io import fits
    from astropy.table import Table
    import astropy.units as u

    key = _normalize_msaexp_grating(grating)
    if key is None:
        raise ValueError(f"Unsupported NIRSpec grating '{grating}'")
    grating_hdr, filter_hdr = MSAEXP_GRATINGS[key]
    tab = Table()
    tab["wave"] = np.asarray(wave_um, dtype=float) * u.micron
    tab["flux"] = np.asarray(flux_ujy, dtype=float) * u.microJansky
    tab["err"] = np.asarray(err_ujy, dtype=float) * u.microJansky
    hdu = fits.BinTableHDU(tab, name="SPEC1D")
    for k, v in (
        ("GRATING", grating_hdr),
        ("FILTER", filter_hdr),
        ("SRCRA", 0.0),
        ("SRCDEC", 0.0),
        ("SRCNAME", "halosight"),
    ):
        hdu.header[k] = v
    fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(path, overwrite=True)
    return path


class MsaexpSamplingError(ValueError):
    """The spectrum cannot constrain msaexp fit_redshift (too coarse or too few pixels)."""


def _msaexp_pixels_per_resel(spec_path: str) -> float:
    """Median pixels per resolution element, lambda / (R dlambda), using msaexp's own R(lambda)."""
    import msaexp.spectrum

    spec = msaexp.spectrum.SpectrumSampler(spec_path).spec
    wave = np.asarray(spec["wave"], dtype=float)
    res = np.asarray(spec["R"], dtype=float)
    return float(np.median(wave / (res * np.gradient(wave))))


def _pz_quantiles(zg: Sequence[float], chi2: Sequence[float]) -> Tuple[float, float, float, Any, Any]:
    """16/50/84th percentiles of p(z) ~ exp(-chi2/2), plus the sorted z grid and normalized pdf."""
    z = np.asarray(zg, dtype=float)
    c = np.asarray(chi2, dtype=float)
    order = np.argsort(z)
    z, c = z[order], c[order]
    good = np.isfinite(c)
    z, c = z[good], c[good]
    pdf = np.exp(-0.5 * (c - c.min()))
    cdf = np.concatenate([[0.0], np.cumsum(0.5 * np.diff(z) * (pdf[1:] + pdf[:-1]))])
    if cdf[-1] <= 0:
        zb = float(z[np.argmin(c)])
        return zb, zb, zb, z, pdf * 0
    cdf /= cdf[-1]
    q16, q50, q84 = (float(np.interp(q, cdf, z)) for q in (0.158655, 0.5, 0.841345))
    area = float(np.sum(0.5 * np.diff(z) * (pdf[1:] + pdf[:-1])))
    return q16, q50, q84, z, (pdf / area if area > 0 else pdf)


def run_msaexp_upstream(
    clean_pts: List[Dict[str, Any]],
    z_prior: Sequence[float],
    grating: Optional[str],
    engine_version: Optional[str],
) -> Dict[str, Any]:
    """Run gbrammer/msaexp `spectrum.fit_redshift` on a temporary SPEC1D file.

    Only the redshift and the spline + emission-line model are fitted; msaexp does not
    fit stellar mass, age, metallicity or SFR, so those are returned as null.
    """
    import contextlib
    import io
    import tempfile

    os.environ.setdefault("MPLBACKEND", "Agg")
    # msaexp prints import notices, its line table and tqdm bars; stdout carries this
    # worker's JSON, so all of that is captured (errors still propagate as exceptions).
    quiet = io.StringIO()
    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        import msaexp.spectrum
    import yaml

    gkey = _normalize_msaexp_grating(grating)
    inferred = gkey is None
    if inferred:
        gkey = infer_nirspec_grating([p["wave_um"] for p in clean_pts])
    is_prism = gkey == "prism"
    z_lo, z_hi = float(z_prior[0]), float(z_prior[1])

    with tempfile.TemporaryDirectory(prefix="cgs-msaexp-") as tmp:
        spec_path = os.path.join(tmp, "halosight.spec.fits")
        write_msaexp_spec1d(
            spec_path,
            [p["wave_um"] for p in clean_pts],
            [p["flux_ujy"] for p in clean_pts],
            [p["err_ujy"] for p in clean_pts],
            gkey,
        )
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            pix_per_resel = _msaexp_pixels_per_resel(spec_path)
        # Below one pixel per resolution element an emission line can fall between pixels,
        # and msaexp returns a confident but wrong z (the 42/80-channel Workbench presets do).
        if not pix_per_resel >= 1.0:
            raise MsaexpSamplingError(
                f"{len(clean_pts)} pixels give a median {pix_per_resel:.2f} pixels per "
                f"{'/'.join(MSAEXP_GRATINGS[gkey])} resolution element (msaexp R(lambda)); "
                "fit_redshift needs at least 1"
            )
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            _fig, _sp, data = msaexp.spectrum.fit_redshift(
                spec_path, z0=[z_lo, z_hi], is_prism=is_prism
            )
        with open(os.path.join(tmp, "halosight.zfit.yaml")) as fp:
            zfit = yaml.safe_load(fp)

    zg = list(zfit.get("zg0", [])) + list(zfit.get("zg1", []))
    chi = list(zfit.get("chi0", [])) + list(zfit.get("chi1", []))
    # Fine-grid posterior around the best solution (zg1/chi1) gives the redshift width.
    q16, q50, q84, _, _ = _pz_quantiles(zfit.get("zg1") or zg, zfit.get("chi1") or chi)
    _, _, _, z_all, pdf_all = _pz_quantiles(zg, chi)
    z_best = float(data["z"])

    wave = np.asarray(data["wave"], dtype=float)
    model = np.asarray(data["model"], dtype=float)
    mline = np.asarray(data["mline"], dtype=float)
    ok = np.isfinite(wave) & np.isfinite(model)
    sed_curve = [
        {
            "wave_um": round(float(w), 5),
            "model_ujy": round(float(m), 6),
            "continuum_ujy": round(float(m - ml), 6),
        }
        for w, m, ml in zip(wave[ok], model[ok], np.nan_to_num(mline[ok]))
    ]
    model_at = lambda w: float(np.interp(w, wave[ok], model[ok]))  # noqa: E731
    obs_residuals = [
        {
            "label": pt["label"],
            "wave_um": round(pt["wave_um"], 5),
            "obs_ujy": round(pt["flux_ujy"], 6),
            "err_ujy": round(pt["err_ujy"], 6),
            "model_ujy": round(model_at(pt["wave_um"]), 6),
            "residual_sigma": round((pt["flux_ujy"] - model_at(pt["wave_um"])) / pt["err_ujy"], 4),
        }
        for pt in clean_pts
    ]
    chi2 = float(data["fullchi2"])
    n_par = len(data.get("coeffs") or {})
    dof = max(1, int(data["dof"]) - n_par)
    n_fit = int(data["dof"])
    if n_par >= n_fit:
        raise MsaexpSamplingError(f"{n_par} fitted coefficients for {n_fit} pixels")
    step = max(1, len(z_all) // 200)
    grating_hdr = "/".join(MSAEXP_GRATINGS[gkey])
    note = (
        f"Executed upstream msaexp {engine_version} spectrum.fit_redshift on a temporary "
        f"{grating_hdr} SPEC1D file over z = {z_lo:g}..{z_hi:g}: {len(clean_pts)} pixels, "
        f"{n_par} fitted coefficients (msaexp defaults to 41 continuum splines for PRISM and 23 "
        f"for gratings, sized for native NIRSpec sampling)."
    )
    if inferred:
        note += f" Disperser {grating_hdr} inferred from the pixel sampling and coverage."
    return {
        "engine": "msaexp",
        "engine_mode": "upstream",
        "engine_version": engine_version,
        "sampler_used": "msaexp_chi2_grid",
        "sampler_version": engine_version,
        "provenance_note": note,
        "fallback_reason": None,
        "data_kind": "spectrum_1d",
        "n_points": len(clean_pts),
        "n_samples": 0,
        "chi2": round(chi2, 4),
        "reduced_chi2": round(chi2 / dof, 4),
        "dof": dof,
        "bic": round(chi2 + n_par * math.log(max(n_fit, 1)), 4),
        "log_evidence": None,
        "best_fit": {
            "z": round(z_best, 6),
            "log_mstar": None,
            "av_mag": None,
            "log_age_gyr": None,
            "log_z_zsun": None,
            "sfr_msun_yr": None,
            "m_uv": None,
        },
        "sed_curve": sed_curve,
        "obs_residuals": obs_residuals,
        "posterior_summary": [
            {
                "name": "z",
                "label": "Redshift z",
                "unit": "",
                "p16": round(q16, 6),
                "p50": round(q50, 6),
                "p84": round(q84, 6),
                "best_fit": round(z_best, 6),
                "prior_min": round(z_lo, 4),
                "prior_max": round(z_hi, 4),
            }
        ],
        "corner_marginals": {
            "params": ["z"],
            "hist_1d": {
                "z": {
                    "centers": [round(float(v), 6) for v in z_all[::step]],
                    "density": [round(float(v), 6) for v in pdf_all[::step]],
                }
            },
            "pairs_2d": [],
        },
        "reproducible_script": _msaexp_upstream_script(gkey, z_lo, z_hi),
        "bibtex": _generate_bibtex("msaexp", "msaexp_chi2_grid"),
    }


def _msaexp_upstream_script(gkey: str, z_lo: float, z_hi: float) -> str:
    return (
        "#!/usr/bin/env python3\n"
        '"""Reproduce the HaloSight upstream msaexp run (gbrammer/msaexp)."""\n'
        "import matplotlib\n"
        'matplotlib.use("Agg")\n'
        "import msaexp.spectrum\n\n"
        "# msaexp SPEC1D file: columns wave [um], flux and err [uJy]\n"
        'SPECTRUM_FILE = "halosight.spec.fits"\n\n'
        "fig, sp, data = msaexp.spectrum.fit_redshift(\n"
        "    SPECTRUM_FILE,\n"
        f"    z0=[{z_lo:.4f}, {z_hi:.4f}],\n"
        f"    is_prism={gkey == 'prism'},\n"
        ")\n"
        'print(f"z = {data[\'z\']:.5f}")\n'
    )


class UpstreamEngineUnavailableError(RuntimeError):
    """Raised when an installed upstream SED engine lacks required data assets or preconditions."""


_C_ANGSTROM_PER_S = 2.99792458e18
_UJY_TO_MAGGIES = 1e-6 / 3631.0
_LSUN_ERG_S = 3.828e33
_MPC_CM = 3.0856775814913673e24

_SEDPY_FILTER_ALIASES: Dict[str, str] = {
    "f070w": "jwst_f070w",
    "f090w": "jwst_f090w",
    "f115w": "jwst_f115w",
    "f150w": "jwst_f150w",
    "f200w": "jwst_f200w",
    "f277w": "jwst_f277w",
    "f335m": "jwst_f335m",
    "f356w": "jwst_f356w",
    "f410m": "jwst_f410m",
    "f444w": "jwst_f444w",
    "f560w": "jwst_f560w",
    "f770w": "jwst_f770w",
    "f1000w": "jwst_f1000w",
    "f1280w": "jwst_f1280w",
    "f1500w": "jwst_f1500w",
    "f1800w": "jwst_f1800w",
    "f2100w": "jwst_f2100w",
    "f435w": "acs_wfc_f435w",
    "f606w": "acs_wfc_f606w",
    "f775w": "acs_wfc_f775w",
    "f814w": "acs_wfc_f814w",
    "f850lp": "acs_wfc_f850lp",
    "f105w": "wfc3_ir_f105w",
    "f125w": "wfc3_ir_f125w",
    "f140w": "wfc3_ir_f140w",
    "f160w": "wfc3_ir_f160w",
    "irac1": "spitzer_irac_ch1",
    "irac2": "spitzer_irac_ch2",
    "irac3": "spitzer_irac_ch3",
    "irac4": "spitzer_irac_ch4",
    "u": "sdss_u0",
    "g": "sdss_g0",
    "r": "sdss_r0",
    "i": "sdss_i0",
    "z": "sdss_z0",
    "j": "twomass_J",
    "h": "twomass_H",
    "k": "twomass_Ks",
    "ks": "twomass_Ks",
}


def _ujy_to_flam(flux_ujy: Any, wave_angstrom: Any) -> Any:
    """Convert F_nu [uJy] to F_lambda [erg s^-1 cm^-2 Angstrom^-1]."""
    w = np.maximum(np.asarray(wave_angstrom, dtype=float), 1.0)
    return np.asarray(flux_ujy, dtype=float) * 1e-29 * _C_ANGSTROM_PER_S / (w * w)


def _flam_to_ujy(flam: Any, wave_angstrom: Any) -> Any:
    """Convert F_lambda [erg s^-1 cm^-2 Angstrom^-1] to F_nu [uJy]."""
    w = np.maximum(np.asarray(wave_angstrom, dtype=float), 1.0)
    return np.asarray(flam, dtype=float) * (w * w) / (1e-29 * _C_ANGSTROM_PER_S)


def _resolve_sedpy_filter_name(band: str) -> Optional[str]:
    key = band.strip().lower().replace("nircam_", "").replace("miri_", "").replace("hst_", "")
    if key in _SEDPY_FILTER_ALIASES:
        return _SEDPY_FILTER_ALIASES[key]
    for sep in ("_", "-"):
        if sep in key:
            tail = key.split(sep)[-1]
            if tail in _SEDPY_FILTER_ALIASES:
                return _SEDPY_FILTER_ALIASES[tail]
    return None


def _build_bandpass_curve(wave_um: float, frac_width: float = 0.14) -> Tuple[Any, Any]:
    """Build a smooth top-hat bandpass curve (wavelength_A, transmission) around wave_um."""
    w_c = max(float(wave_um), 1e-3) * 1e4
    half_w = max(w_c * frac_width * 0.5, 25.0)
    w_grid = np.linspace(max(10.0, w_c - 1.6 * half_w), w_c + 1.6 * half_w, 41)
    edge = np.abs(w_grid - w_c)
    trans = np.where(
        edge <= 0.85 * half_w,
        1.0,
        np.where(edge <= 1.25 * half_w, np.maximum(0.0, 1.0 - (edge - 0.85 * half_w) / (0.4 * half_w)), 0.0),
    )
    trans[0] = 0.0
    trans[-1] = 0.0
    return w_grid, trans


def _write_bagpipes_filter_curves(tmp_dir: str, clean_pts: List[Dict[str, Any]]) -> List[str]:
    """Write filter transmission files for BAGPIPES, preferring real sedpy curves when available."""
    sedpy_obs = None
    try:
        import sedpy.observate as sedpy_obs  # type: ignore[import-not-found]
    except Exception:
        sedpy_obs = None

    filt_paths: List[str] = []
    for idx, pt in enumerate(clean_pts):
        w_grid = None
        trans = None
        if sedpy_obs is not None:
            fname = _resolve_sedpy_filter_name(pt["label"])
            if fname:
                try:
                    flt = sedpy_obs.load_filters([fname])[0]
                    w_grid = np.asarray(flt.wavelength, dtype=float)
                    trans = np.asarray(flt.transmission, dtype=float)
                except Exception:
                    w_grid, trans = None, None
        if w_grid is None or trans is None or len(w_grid) < 3:
            w_grid, trans = _build_bandpass_curve(pt["wave_um"])
        fpath = os.path.join(tmp_dir, f"filt_{idx:03d}.txt")
        np.savetxt(fpath, np.column_stack([w_grid, trans]), fmt="%.4f %.6e")
        filt_paths.append(fpath)
    return filt_paths


def _effective_z_upper(z_lo: float, z_hi: float, age_lo: float) -> float:
    """Compute effective upper redshift where t_universe(z) >= 10**age_lo."""
    max_t_u_gyr = _age_of_universe_gyr(z_lo)
    min_age_gyr = 10.0 ** age_lo
    if min_age_gyr >= max_t_u_gyr:
        raise ValueError(
            f"No physical support in joint (z, log_age_gyr) prior: minimum stellar age "
            f"({min_age_gyr:.4g} Gyr) exceeds age of the Universe at z_min={z_lo:.3g} "
            f"({max_t_u_gyr:.4g} Gyr)."
        )
    if _age_of_universe_gyr(z_hi) >= min_age_gyr:
        return z_hi
    lo_b, hi_b = z_lo, z_hi
    for _ in range(48):
        mid_b = 0.5 * (lo_b + hi_b)
        if _age_of_universe_gyr(mid_b) >= min_age_gyr:
            lo_b = mid_b
        else:
            hi_b = mid_b
    return lo_b


def _run_posterior_sampler(
    log_likelihood_fn: Any,
    log_prob_fn: Any,
    priors: Dict[str, List[float]],
    param_order: List[str],
    init_theta: Sequence[float],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Tuple[List[List[float]], List[float], float, List[float], float, str, Optional[str]]:
    """Run dynesty, nautilus, emcee, or built-in affine MCMC and return posterior draws + MAP + evidence."""
    bounds = [(priors[k][0], priors[k][1]) for k in param_order]
    z_lo, z_hi = priors["z"]
    age_lo = priors["log_age_gyr"][0]
    z_eff_hi = _effective_z_upper(z_lo, z_hi, age_lo)

    use_emcee = emcee_installed and sampler_req in ("auto", "emcee")
    use_dynesty = (not use_emcee) and dynesty_installed and sampler_req in ("auto", "dynesty")
    use_nautilus = (
        (not use_emcee)
        and (not use_dynesty)
        and nautilus_installed
        and sampler_req in ("auto", "nautilus")
    )

    if use_nautilus:
        import nautilus  # type: ignore[import-not-found]

        if hasattr(nautilus, "Prior") and hasattr(nautilus, "Sampler"):
            prior = nautilus.Prior()
            for idx, k in enumerate(param_order):
                lo_k = z_lo if k == "z" else bounds[idx][0]
                hi_k = z_eff_hi if k == "z" else bounds[idx][1]
                prior.add_parameter(k, dist=(float(lo_k), float(hi_k)))

            def _nautilus_logl(param_dict: Dict[str, float]) -> float:
                theta = [float(param_dict[k]) for k in param_order]
                if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
                    return -1e30
                val = float(log_likelihood_fn(theta))
                return val if math.isfinite(val) else -1e30

            n_live = min(120, max(50, n_walkers * 2))
            nsampler = nautilus.Sampler(prior, _nautilus_logl, n_live=n_live, seed=seed)
            nsampler.run(verbose=False)
            raw_samples, raw_logw, raw_logl = nsampler.posterior(equal_weight=False)
            raw_samples = np.asarray(raw_samples, dtype=float)
            raw_logw = np.asarray(raw_logw, dtype=float)
            raw_logl = np.asarray(raw_logl, dtype=float)
            best_raw_idx = int(np.argmax(raw_logl))
            best_theta = raw_samples[best_raw_idx].tolist()
            best_logp = float(raw_logl[best_raw_idx])
            logz_final = float(getattr(nsampler, "log_z", best_logp))
            rng_naut = np.random.default_rng(seed)
            samples = _resample_weighted_posterior(raw_samples, raw_logw, logz_final, rng_naut)
            return samples, raw_logl.tolist(), best_logp, best_theta, logz_final, "nautilus", nautilus_version

    if use_dynesty:
        import dynesty  # type: ignore[import-not-found]

        def prior_transform(u: Sequence[float]) -> List[float]:
            z_val = z_lo + float(u[0]) * (z_eff_hi - z_lo)
            m_val = bounds[1][0] + float(u[1]) * (bounds[1][1] - bounds[1][0])
            av_val = bounds[2][0] + float(u[2]) * (bounds[2][1] - bounds[2][0])
            t_u_log = math.log10(max(_age_of_universe_gyr(z_val), 1e-6))
            age_hi_eff = max(bounds[3][0], min(bounds[3][1], t_u_log))
            age_val = bounds[3][0] + float(u[3]) * (age_hi_eff - bounds[3][0])
            met_val = bounds[4][0] + float(u[4]) * (bounds[4][1] - bounds[4][0])
            return [z_val, m_val, av_val, age_val, met_val]

        rng_dyn = np.random.default_rng(seed)
        dsampler = dynesty.NestedSampler(
            log_likelihood_fn,
            prior_transform,
            ndim=len(bounds),
            nlive=min(120, max(50, n_walkers * 2)),
            rstate=rng_dyn,
        )
        dsampler.run_nested(
            dlogz=0.5,
            maxiter=max(2500, n_steps * 20),
            print_progress=False,
        )
        dres = dsampler.results
        raw_samples = np.asarray(dres.samples, dtype=float)
        raw_logl = np.asarray(dres.logl, dtype=float)
        best_raw_idx = int(np.argmax(raw_logl))
        best_theta = raw_samples[best_raw_idx].tolist()
        best_logp = float(raw_logl[best_raw_idx])
        logz_final = float(dres.logz[-1]) if len(dres.logz) > 0 else best_logp
        samples = _resample_weighted_posterior(raw_samples, dres.logwt, logz_final, rng_dyn)
        return samples, raw_logl.tolist(), best_logp, best_theta, logz_final, "dynesty", dynesty_version

    samples, logp_samples, sampler_used = _run_affine_mcmc_numpy(
        log_prob_fn=log_prob_fn,
        bounds=bounds,
        init_theta=init_theta,
        n_walkers=n_walkers,
        n_steps=n_steps,
        seed=seed,
        use_emcee=use_emcee,
    )
    sampler_version = emcee_version if sampler_used == "emcee" else None
    arr_tmp = np.array(samples, dtype=float)
    best_idx = int(np.argmax(logp_samples))
    best_theta = arr_tmp[best_idx].tolist()
    best_logp = float(logp_samples[best_idx])
    cov = np.cov(arr_tmp, rowvar=False)
    sign, logdet = np.linalg.slogdet(cov + 1e-9 * np.eye(len(bounds)))
    prior_vol = sum(math.log(max(hi - lo, 1e-6)) for lo, hi in bounds)
    log_evidence = (
        best_logp
        + 0.5 * len(bounds) * math.log(2.0 * math.pi)
        + 0.5 * (logdet if sign > 0 else -10.0)
        - prior_vol
    )
    return samples, logp_samples, best_logp, best_theta, log_evidence, sampler_used, sampler_version


def _assemble_5param_sed_response(
    *,
    engine: str,
    engine_mode: str,
    engine_version: Optional[str],
    sampler_used: str,
    sampler_version: Optional[str],
    provenance_note: str,
    fallback_reason: Optional[str],
    data_kind: str,
    clean_pts: List[Dict[str, Any]],
    samples: List[List[float]],
    best_theta: List[float],
    best_chi2: float,
    log_evidence: Optional[float],
    priors: Dict[str, List[float]],
    sed_curve: List[Dict[str, Any]],
    obs_residuals: List[Dict[str, Any]],
    sfr_msun_yr: Optional[float],
    m_uv: Optional[float],
    reproducible_script: str,
    bibtex: str,
) -> Dict[str, Any]:
    """Assemble standardized 5-parameter SED fit response payload."""
    param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
    param_meta = [
        ("z", "Redshift z", ""),
        ("log_mstar", "Stellar Mass log10(M*/Msun)", "dex"),
        ("av_mag", "Dust Attenuation Av", "mag"),
        ("log_age_gyr", "Stellar Age log10(Age/Gyr)", "dex"),
        ("log_z_zsun", "Metallicity log10(Z/Zsun)", "dex"),
    ]
    samples_arr = np.asarray(samples, dtype=float)
    dof = max(1, len(clean_pts) - len(param_order))
    reduced_chi2 = best_chi2 / dof
    bic = best_chi2 + len(param_order) * math.log(max(len(clean_pts), 2))
    z_best, log_m_best, av_best, log_age_best, log_z_best = best_theta

    best_fit_dict = {
        "z": round(float(z_best), 4),
        "log_mstar": round(float(log_m_best), 4),
        "av_mag": round(float(av_best), 4),
        "log_age_gyr": round(float(log_age_best), 4),
        "log_z_zsun": round(float(log_z_best), 4),
        "sfr_msun_yr": round(float(sfr_msun_yr), 4) if sfr_msun_yr is not None and math.isfinite(sfr_msun_yr) else None,
        "m_uv": round(float(m_uv), 3) if m_uv is not None and math.isfinite(m_uv) else None,
    }

    posterior_summary: List[Dict[str, Any]] = []
    for idx, (pname, label, unit) in enumerate(param_meta):
        col = samples_arr[:, idx]
        p16, p50, p84 = np.percentile(col, [16, 50, 84])
        posterior_summary.append(
            {
                "name": pname,
                "label": label,
                "unit": unit,
                "p16": round(float(p16), 4),
                "p50": round(float(p50), 4),
                "p84": round(float(p84), 4),
                "best_fit": round(float(best_theta[idx]), 4),
                "prior_min": round(float(priors[pname][0]), 4),
                "prior_max": round(float(priors[pname][1]), 4),
            }
        )

    corner_marginals = _build_corner_marginals(samples, param_order)
    resp: Dict[str, Any] = {
        "engine": engine,
        "engine_mode": engine_mode,
        "engine_version": engine_version,
        "sampler_used": sampler_used,
        "sampler_version": sampler_version,
        "provenance_note": provenance_note,
        "fallback_reason": fallback_reason,
        "data_kind": data_kind,
        "n_points": len(clean_pts),
        "n_samples": len(samples),
        "chi2": round(float(best_chi2), 4),
        "reduced_chi2": round(float(reduced_chi2), 4),
        "dof": dof,
        "bic": round(float(bic), 4),
        "log_evidence": round(float(log_evidence), 4) if log_evidence is not None and math.isfinite(log_evidence) else None,
        "best_fit": best_fit_dict,
        "sed_curve": sed_curve,
        "obs_residuals": obs_residuals,
        "posterior_summary": posterior_summary,
        "corner_marginals": corner_marginals,
        "reproducible_script": reproducible_script,
        "bibtex": bibtex,
    }
    return resp


def _compute_muv_from_curve(z: float, sed_curve: List[Dict[str, Any]]) -> Optional[float]:
    if not sed_curve:
        return None
    w_arr = np.array([p["wave_um"] for p in sed_curve], dtype=float)
    f_arr = np.array([p["model_ujy"] for p in sed_curve], dtype=float)
    w_1500 = 0.15 * (1.0 + max(0.0, z))
    if w_1500 < w_arr[0] * 0.5 or w_1500 > w_arr[-1] * 2.0:
        return None
    f1500 = float(np.interp(w_1500, w_arr, f_arr))
    if not (math.isfinite(f1500) and f1500 > 0.0):
        return None
    dl_pc = _luminosity_distance_mpc(z) * 1e6
    m_ab = -2.5 * math.log10(max(f1500 * 1e-6, 1e-30) / 3631.0)
    return m_ab - 5.0 * (math.log10(max(dl_pc, 10.0)) - 1.0) + 2.5 * math.log10(1.0 + max(0.0, z))


def _bagpipes_upstream_script(
    data_kind: str,
    priors: Dict[str, List[float]],
    sfh_model: str,
    dust_law: str,
) -> str:
    sfh_key = "delayed" if sfh_model == "delayed" else "exponential"
    return (
        "#!/usr/bin/env python3\n"
        '"""Reproduce the HaloSight upstream BAGPIPES run (Carnall et al. 2018)."""\n'
        "import numpy as np\n"
        "import bagpipes as pipes\n\n"
        f"# Input mode: {data_kind}\n"
        "def load_data(obj_id):\n"
        "    # Replace with your observed photometry (flux_uJy, err_uJy) or 1D spectrum (wave_A, flam, err)\n"
        "    tbl = np.loadtxt('halosight_input.dat')\n"
        "    return tbl\n\n"
        f"sfh_comp = {{\n"
        f"    'age': ({10.0**priors['log_age_gyr'][0]:.4f}, {10.0**priors['log_age_gyr'][1]:.4f}),\n"
        f"    'tau': (0.1, 10.0),\n"
        f"    'massformed': ({priors['log_mstar'][0]:.3f}, {priors['log_mstar'][1]:.3f}),\n"
        f"    'metallicity': ({10.0**priors['log_z_zsun'][0]:.4f}, {10.0**priors['log_z_zsun'][1]:.4f}),\n"
        f"}}\n"
        f"dust = {{'type': {dust_law!r}, 'Av': ({priors['av_mag'][0]:.3f}, {priors['av_mag'][1]:.3f})}}\n"
        f"fit_instructions = {{\n"
        f"    'redshift': ({priors['z'][0]:.4f}, {priors['z'][1]:.4f}),\n"
        f"    {sfh_key!r}: sfh_comp,\n"
        f"    'dust': dust,\n"
        f"    'nebular': {{'logU': -2.5}},\n"
        f"}}\n"
        "filt_list = ['filt_000.txt']  # replace with your filter transmission files\n"
        f"galaxy = pipes.galaxy('halosight', load_data, filt_list=filt_list, "
        f"photometry_exists={data_kind == 'photometry'}, spectrum_exists={data_kind == 'spectrum_1d'}, phot_units='mujy')\n"
        "fit = pipes.fit(galaxy, fit_instructions, run='halosight_bagpipes')\n"
        "fit.fit(verbose=False)\n"
        "print('Median redshift:', np.median(fit.posterior.samples['redshift']))\n"
    )


def run_bagpipes_upstream(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    engine_version: Optional[str],
    sfh_model: str = "exponential",
    dust_law: str = "Calzetti",
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute real upstream BAGPIPES (BC03 + Cloudy SPS) on user photometry or 1D spectrum."""
    import contextlib
    import io
    import tempfile

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import bagpipes as pipes  # type: ignore[import-not-found]
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"Failed to import bagpipes: {exc}") from exc

    nautilus_installed, nautilus_version = probe_package(["nautilus"])
    pymultinest_installed, _ = probe_package(["pymultinest"])

    waves_um = np.array([p["wave_um"] for p in clean_pts], dtype=float)
    fluxes_ujy = np.array([p["flux_ujy"] for p in clean_pts], dtype=float)
    errs_ujy = np.array([p["err_ujy"] for p in clean_pts], dtype=float)
    waves_a = waves_um * 1e4

    sfh_key = "delayed" if sfh_model.strip().lower() in ("delayed", "delayed_tau") else "exponential"
    dust_law_map = {
        "calzetti": "Calzetti",
        "cardelli": "Cardelli",
        "cf00": "CF00",
        "salim": "Salim",
    }
    dust_type = dust_law_map.get(dust_law.strip().lower(), "Calzetti")
    z_lo, z_hi = priors["z"]
    age_lo, age_hi = priors["log_age_gyr"]
    z_eff_hi = _effective_z_upper(z_lo, z_hi, age_lo)

    with tempfile.TemporaryDirectory(prefix="cgs-bagpipes-") as tmp:
        filt_list = _write_bagpipes_filter_curves(tmp, clean_pts) if data_kind == "photometry" else None
        spec_wavs = waves_a if data_kind == "spectrum_1d" else None

        # Canonical bagpipes.galaxy + bagpipes.fit when nautilus/pymultinest is available
        if (nautilus_installed or pymultinest_installed) and sampler_req in ("auto", "nautilus"):
            sampler_arg = "nautilus" if nautilus_installed else "multinest"
            sampler_name = "nautilus" if nautilus_installed else "multinest"
            sampler_ver = nautilus_version if nautilus_installed else None

            def load_data(_obj_id: str) -> Any:
                if data_kind == "spectrum_1d":
                    flam = _ujy_to_flam(fluxes_ujy, waves_a)
                    eflam = _ujy_to_flam(errs_ujy, waves_a)
                    return np.column_stack([waves_a, flam, eflam])
                return np.column_stack([fluxes_ujy, errs_ujy])

            fit_instructions: Dict[str, Any] = {
                "redshift": (float(z_lo), float(z_eff_hi)),
                sfh_key: {
                    "age": (float(10.0 ** age_lo), float(10.0 ** age_hi)),
                    "tau": (0.1, 10.0),
                    "massformed": (float(priors["log_mstar"][0]), float(priors["log_mstar"][1])),
                    "metallicity": (
                        float(10.0 ** priors["log_z_zsun"][0]),
                        float(10.0 ** priors["log_z_zsun"][1]),
                    ),
                },
                "dust": {
                    "type": dust_type,
                    "Av": (float(priors["av_mag"][0]), float(priors["av_mag"][1])),
                },
                "nebular": {"logU": -2.5},
            }

            old_cwd = os.getcwd()
            # bagpipes writes under the folder it was imported in, and builds its sampler without a seed.
            bp_utils = getattr(pipes, "utils", None)
            old_wd = getattr(bp_utils, "working_dir", None)
            bp_fit = sys.modules.get("bagpipes.fitting.fit")
            if getattr(bp_fit, "Sampler", None) is not None:
                bp_fit.Sampler = functools.partial(bp_fit.Sampler, seed=seed)
            np.random.seed(seed % 2**32)
            try:
                if old_wd is not None:
                    bp_utils.working_dir = tmp
                os.chdir(tmp)
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    galaxy = pipes.galaxy(
                        "halosight",
                        load_data,
                        filt_list=filt_list,
                        spectrum_exists=(data_kind == "spectrum_1d"),
                        photometry_exists=(data_kind == "photometry"),
                        phot_units="mujy",
                    )
                    fit = pipes.fit(galaxy, fit_instructions, run="halosight_run")
                    fit.fit(verbose=False, sampler=sampler_arg, n_live=max(50, min(200, n_walkers * 4)))
            except Exception as exc:
                raise UpstreamEngineUnavailableError(f"BAGPIPES fit execution failed: {exc}") from exc
            finally:
                if old_wd is not None:
                    bp_utils.working_dir = old_wd
                os.chdir(old_cwd)

            post = fit.posterior.samples
            z_s = np.asarray(post["redshift"], dtype=float)
            m_s = np.asarray(post.get("stellar_mass", post[f"{sfh_key}:massformed"]), dtype=float)
            av_s = np.asarray(post["dust:Av"], dtype=float)
            age_s = np.log10(np.maximum(np.asarray(post[f"{sfh_key}:age"], dtype=float), 1e-4))
            met_s = np.log10(np.maximum(np.asarray(post[f"{sfh_key}:metallicity"], dtype=float), 1e-4))
            samples_arr = np.column_stack([z_s, m_s, av_s, age_s, met_s])
            # Best model: the posterior draw of highest likelihood. Medians taken one parameter at a time
            # are not a draw, and for correlated age, tau and mass they fit far worse.
            lnlike = np.asarray(fit.results.get("lnlike", []), dtype=float)
            indices = getattr(fit.posterior, "indices", None)
            lnlike = lnlike[indices] if indices is not None and lnlike.size else lnlike
            if lnlike.shape == z_s.shape:
                best_idx = int(np.argmax(lnlike))
                best_theta = samples_arr[best_idx].tolist()
                tau_formed = [float(np.asarray(post[k], dtype=float)[best_idx]) for k in (f"{sfh_key}:tau", f"{sfh_key}:massformed")]
            else:
                best_theta = [float(np.median(samples_arr[:, i])) for i in range(5)]
                tau_formed = [float(np.median(np.asarray(post[k], dtype=float))) for k in (f"{sfh_key}:tau", f"{sfh_key}:massformed")]
            lnz_val = None
            try:
                lnz_raw = fit.results.get("lnz")
                if lnz_raw is not None:
                    lnz_val = float(lnz_raw[0] if isinstance(lnz_raw, (list, tuple, np.ndarray)) else lnz_raw)
            except Exception:
                lnz_val = None
            sfr_val = float(np.median(post["sfr"])) if "sfr" in post else None

            best_comp = {
                "redshift": best_theta[0],
                sfh_key: {
                    # tau is fitted too, and best_theta[1] is the surviving mass, not the mass formed.
                    "age": 10.0 ** best_theta[3],
                    "tau": tau_formed[0],
                    "massformed": tau_formed[1],
                    "metallicity": 10.0 ** best_theta[4],
                },
                "dust": {"type": dust_type, "Av": best_theta[2]},
                "nebular": {"logU": -2.5},
            }
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                best_mod = pipes.model_galaxy(best_comp, filt_list=filt_list, spec_wavs=spec_wavs)
            sed_curve, obs_residuals, best_chi2 = _extract_bagpipes_model_outputs(
                best_mod, clean_pts, data_kind, best_theta[0]
            )
            note = (
                f"Executed real upstream BAGPIPES {engine_version} (bagpipes.galaxy + bagpipes.fit, "
                f"SFH={sfh_key}, dust={dust_type}, sampler={sampler_name}) on {len(clean_pts)} {data_kind} points."
            )
            return _assemble_5param_sed_response(
                engine="bagpipes",
                engine_mode="upstream",
                engine_version=engine_version,
                sampler_used=sampler_name,
                sampler_version=sampler_ver,
                provenance_note=note,
                fallback_reason=None,
                data_kind=data_kind,
                clean_pts=clean_pts,
                samples=samples_arr.tolist(),
                best_theta=best_theta,
                best_chi2=best_chi2,
                log_evidence=lnz_val,
                priors=priors,
                sed_curve=sed_curve,
                obs_residuals=obs_residuals,
                sfr_msun_yr=sfr_val,
                m_uv=_compute_muv_from_curve(best_theta[0], sed_curve),
                reproducible_script=_bagpipes_upstream_script(data_kind, priors, sfh_key, dust_type),
                bibtex=_generate_bibtex("bagpipes", sampler_name),
            )

        # Path 2: Real bagpipes.model_galaxy BC03+Cloudy SPS forward model + emcee/dynesty/affine MCMC
        def _eval_bagpipes_model(theta: Sequence[float]) -> Tuple[Any, Any]:
            z_v, lm_v, av_v, lage_v, lmet_v = [float(x) for x in theta]
            comp = {
                "redshift": z_v,
                sfh_key: {
                    "age": 10.0 ** lage_v,
                    "tau": 1.0,
                    "massformed": lm_v,
                    "metallicity": 10.0 ** lmet_v,
                },
                "dust": {"type": dust_type, "Av": av_v},
                "nebular": {"logU": -2.5},
            }
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                mg = pipes.model_galaxy(comp, filt_list=filt_list, spec_wavs=spec_wavs)
            if data_kind == "spectrum_1d":
                mod_ujy = _flam_to_ujy(mg.spectrum[:, 1], mg.spectrum[:, 0])
            else:
                # bagpipes.model_galaxy.photometry is in erg/s/cm^2/A unless phot_units='mujy'
                mod_ujy = _flam_to_ujy(mg.photometry, waves_a)
            return mg, np.asarray(mod_ujy, dtype=float)

        # Smoke-test one real bagpipes.model_galaxy evaluation before sampling
        mid_z = 0.5 * (z_lo + z_eff_hi)
        t_u_log = math.log10(max(_age_of_universe_gyr(mid_z), 1e-6)) - 0.05
        init_theta = [
            mid_z,
            0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]),
            0.5 * (priors["av_mag"][0] + priors["av_mag"][1]),
            max(age_lo, min(age_hi, t_u_log, 0.5 * (age_lo + age_hi))),
            0.5 * (priors["log_z_zsun"][0] + priors["log_z_zsun"][1]),
        ]
        try:
            _eval_bagpipes_model(init_theta)
        except Exception as exc:
            raise UpstreamEngineUnavailableError(f"BAGPIPES model_galaxy evaluation failed: {exc}") from exc

        param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
        bounds = [(priors[k][0], priors[k][1]) for k in param_order]

        def log_likelihood(theta: Sequence[float]) -> float:
            try:
                _, pred_ujy = _eval_bagpipes_model(theta)
                if not np.all(np.isfinite(pred_ujy)):
                    return -1e30
                diff = (fluxes_ujy - pred_ujy) / errs_ujy
                return -0.5 * float(np.sum(diff * diff))
            except Exception:
                return -1e30

        def log_prob(theta: Sequence[float]) -> float:
            for val, (lo, hi) in zip(theta, bounds):
                if not math.isfinite(val) or val < lo or val > hi:
                    return -math.inf
            if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
                return -math.inf
            return log_likelihood(theta)

        samples, _lps, best_logp, best_theta, log_evidence, sampler_used, sampler_ver = _run_posterior_sampler(
            log_likelihood,
            log_prob,
            priors,
            param_order,
            init_theta,
            sampler_req,
            emcee_installed,
            emcee_version,
            dynesty_installed,
            dynesty_version,
            n_walkers,
            n_steps,
            seed,
            nautilus_installed=nautilus_installed,
            nautilus_version=nautilus_version,
        )
        best_mod, _ = _eval_bagpipes_model(best_theta)
        sed_curve, obs_residuals, best_chi2 = _extract_bagpipes_model_outputs(
            best_mod, clean_pts, data_kind, best_theta[0]
        )
        age_yr = (10.0 ** best_theta[3]) * 1e9
        sfr_val = (10.0 ** best_theta[1]) / max(age_yr, 1e7) * 0.65
        note = (
            f"Executed real upstream BAGPIPES {engine_version} (bagpipes.model_galaxy BC03+Cloudy SPS, "
            f"SFH={sfh_key}, dust={dust_type}) with {sampler_used} posterior sampling on {len(clean_pts)} {data_kind} points."
        )
        return _assemble_5param_sed_response(
            engine="bagpipes",
            engine_mode="upstream",
            engine_version=engine_version,
            sampler_used=sampler_used,
            sampler_version=sampler_ver,
            provenance_note=note,
            fallback_reason=None,
            data_kind=data_kind,
            clean_pts=clean_pts,
            samples=samples,
            best_theta=best_theta,
            best_chi2=best_chi2,
            log_evidence=log_evidence,
            priors=priors,
            sed_curve=sed_curve,
            obs_residuals=obs_residuals,
            sfr_msun_yr=sfr_val,
            m_uv=_compute_muv_from_curve(best_theta[0], sed_curve),
            reproducible_script=_bagpipes_upstream_script(data_kind, priors, sfh_key, dust_type),
            bibtex=_generate_bibtex("bagpipes", sampler_used),
        )


def _extract_bagpipes_model_outputs(
    best_mod: Any,
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    z_best: float,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], float]:
    """Extract normalized SED curve (uJy), observed residuals, and chi2 from a bagpipes.model_galaxy."""
    waves_um = np.array([p["wave_um"] for p in clean_pts], dtype=float)
    w_min = max(0.15, float(waves_um.min()) * 0.75)
    w_max = float(waves_um.max()) * 1.2

    if getattr(best_mod, "spectrum_full", None) is not None and getattr(best_mod, "wavelengths", None) is not None:
        w_obs_a = np.asarray(best_mod.wavelengths, dtype=float) * (1.0 + max(0.0, z_best))
        w_obs_um = w_obs_a / 1e4
        f_obs_ujy = _flam_to_ujy(np.asarray(best_mod.spectrum_full, dtype=float), w_obs_a)
        mask = np.isfinite(w_obs_um) & np.isfinite(f_obs_ujy) & (w_obs_um >= w_min) & (w_obs_um <= w_max)
        if np.count_nonzero(mask) >= 10:
            w_sub = w_obs_um[mask]
            f_sub = np.maximum(f_obs_ujy[mask], 1e-8)
            grid_w = np.geomspace(max(w_min, float(w_sub[0])), min(w_max, float(w_sub[-1])), 140)
            grid_f = np.interp(grid_w, w_sub, f_sub)
        else:
            grid_w = np.geomspace(w_min, w_max, 140)
            grid_f = np.full_like(grid_w, max(float(np.median([p["flux_ujy"] for p in clean_pts])), 1e-6))
    elif getattr(best_mod, "spectrum", None) is not None:
        spec = np.asarray(best_mod.spectrum, dtype=float)
        grid_w = spec[:, 0] / 1e4
        grid_f = np.maximum(_flam_to_ujy(spec[:, 1], spec[:, 0]), 1e-8)
    else:
        grid_w = np.geomspace(w_min, w_max, 140)
        grid_f = np.full_like(grid_w, max(float(np.median([p["flux_ujy"] for p in clean_pts])), 1e-6))

    sed_curve = [
        {"wave_um": round(float(w), 5), "model_ujy": round(float(f), 6), "continuum_ujy": round(float(f), 6)}
        for w, f in zip(grid_w, grid_f)
    ]

    if data_kind == "spectrum_1d" and getattr(best_mod, "spectrum", None) is not None:
        spec = np.asarray(best_mod.spectrum, dtype=float)
        pred_ujy = _flam_to_ujy(spec[:, 1], spec[:, 0])
    elif getattr(best_mod, "photometry", None) is not None:
        pred_ujy = _flam_to_ujy(best_mod.photometry, waves_um * 1e4)
    else:
        pred_ujy = np.interp(waves_um, grid_w, grid_f)

    obs_residuals: List[Dict[str, Any]] = []
    chi2 = 0.0
    for pt, f_m in zip(clean_pts, pred_ujy):
        fm = float(f_m) if math.isfinite(float(f_m)) else 1e-8
        rs = (pt["flux_ujy"] - fm) / pt["err_ujy"]
        chi2 += rs * rs
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(pt["wave_um"], 5),
                "obs_ujy": round(pt["flux_ujy"], 6),
                "err_ujy": round(pt["err_ujy"], 6),
                "model_ujy": round(fm, 6),
                "residual_sigma": round(float(rs), 4),
            }
        )
    return sed_curve, obs_residuals, float(chi2)


def _prospector_upstream_script(
    data_kind: str,
    priors: Dict[str, List[float]],
    best_theta: Sequence[float],
    sampler_used: str,
    n_walkers: int,
    n_steps: int,
) -> str:
    z0, m0, av0, age0, met0 = [float(x) for x in best_theta]
    return (
        "#!/usr/bin/env python3\n"
        '"""Reproduce the HaloSight upstream Prospector run (Johnson et al. 2021)."""\n'
        "import numpy as np\n"
        "from prospect.models import SpecModel, priors as ppriors\n"
        "from prospect.models.templates import TemplateLibrary\n"
        "from prospect.sources import CSPSpecBasis\n"
        "from prospect.fitting import fit_model\n\n"
        "sps = CSPSpecBasis(zcontinuous=1)\n"
        "model_params = TemplateLibrary['parametric_sfh']\n"
        f"model_params['zred']['isfree'] = True\n"
        f"model_params['zred']['init'] = {z0:.4f}\n"
        f"model_params['zred']['prior'] = ppriors.TopHat(mini={priors['z'][0]:.4f}, maxi={priors['z'][1]:.4f})\n"
        f"model_params['mass']['init'] = 10**{m0:.4f}\n"
        f"model_params['mass']['prior'] = ppriors.LogUniform(mini=10**{priors['log_mstar'][0]:.3f}, maxi=10**{priors['log_mstar'][1]:.3f})\n"
        f"model_params['dust2']['init'] = {av0 / 1.086:.4f}\n"
        f"model_params['dust2']['prior'] = ppriors.TopHat(mini={priors['av_mag'][0] / 1.086:.4f}, maxi={priors['av_mag'][1] / 1.086:.4f})\n"
        f"model_params['tage']['init'] = {10.0**age0:.4f}\n"
        f"model_params['logzsol']['init'] = {met0:.4f}\n"
        "model = SpecModel(model_params)\n"
        f"# Provide your real obs dict ({data_kind}) and run fit_model(obs, model, sps, ...)\n"
        f"# Sampler: {sampler_used} (n_walkers={n_walkers}, n_steps={n_steps})\n"
        "print('Prospector SpecModel ready:', model.free_params)\n"
    )


def run_prospector_upstream(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    engine_version: Optional[str],
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute real upstream Prospector (prospect + fsps + sedpy) on user photometry or 1D spectrum."""
    import contextlib
    import io

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            from prospect.models import SpecModel  # type: ignore[import-not-found]
            from prospect.models import priors as ppriors  # type: ignore[import-not-found]
            from prospect.models.templates import TemplateLibrary  # type: ignore[import-not-found]
            from prospect.sources import CSPSpecBasis  # type: ignore[import-not-found]
            import sedpy.observate as sedpy_obs  # type: ignore[import-not-found]
    except Exception as exc:
        raise UpstreamEngineUnavailableError(
            f"Prospector requires astro-prospector, fsps, and astro-sedpy: {exc}"
        ) from exc

    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            sps = CSPSpecBasis(zcontinuous=1)
    except Exception as exc:
        sps_home = os.environ.get("SPS_HOME", "")
        if not os.path.exists(os.path.join(sps_home, "data", "emlines_info.dat")):
            raise UpstreamEngineUnavailableError(
                "Prospector needs the FSPS data files (about 2.5 GB, not bundled). "
                "Run: git clone --depth 1 https://github.com/cconroy20/fsps ~/fsps and set SPS_HOME=~/fsps, then restart HaloSight."
            ) from exc
        raise UpstreamEngineUnavailableError(
            f"FSPS stellar library unavailable (check SPS_HOME data directory): {exc}"
        ) from exc

    waves_um = np.array([p["wave_um"] for p in clean_pts], dtype=float)
    fluxes_ujy = np.array([p["flux_ujy"] for p in clean_pts], dtype=float)
    errs_ujy = np.array([p["err_ujy"] for p in clean_pts], dtype=float)
    maggies = fluxes_ujy * _UJY_TO_MAGGIES
    maggies_unc = errs_ujy * _UJY_TO_MAGGIES

    obs: Dict[str, Any]
    if data_kind == "photometry":
        filters = []
        for pt in clean_pts:
            fname = _resolve_sedpy_filter_name(pt["label"])
            flt = None
            if fname:
                try:
                    flt = sedpy_obs.load_filters([fname])[0]
                except Exception:
                    flt = None
            if flt is None:
                w_a, tr = _build_bandpass_curve(pt["wave_um"])
                flt = sedpy_obs.Filter(data=(w_a, tr), nick=pt["label"])
            filters.append(flt)
        obs = {
            "filters": filters,
            "maggies": maggies,
            "maggies_unc": maggies_unc,
            "phot_mask": np.ones(len(clean_pts), dtype=bool),
            "wavelength": None,
            "spectrum": None,
            "unc": None,
            "mask": None,
        }
    else:
        obs = {
            "filters": None,
            "maggies": None,
            "maggies_unc": None,
            "phot_mask": None,
            "wavelength": waves_um * 1e4,
            "spectrum": maggies,
            "unc": maggies_unc,
            "mask": np.ones(len(clean_pts), dtype=bool),
        }

    z_lo, z_hi = priors["z"]
    age_lo, age_hi = priors["log_age_gyr"]
    z_eff_hi = _effective_z_upper(z_lo, z_hi, age_lo)

    model_params = TemplateLibrary["parametric_sfh"]
    model_params["zred"]["isfree"] = True
    model_params["zred"]["init"] = 0.5 * (z_lo + z_eff_hi)
    model_params["zred"]["prior"] = ppriors.TopHat(mini=z_lo, maxi=z_eff_hi)
    model_params["mass"]["isfree"] = True
    model_params["mass"]["init"] = 10.0 ** (0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]))
    model_params["mass"]["prior"] = ppriors.LogUniform(
        mini=10.0 ** priors["log_mstar"][0], maxi=10.0 ** priors["log_mstar"][1]
    )
    model_params["dust2"]["isfree"] = True
    model_params["dust2"]["init"] = 0.5 * (priors["av_mag"][0] + priors["av_mag"][1]) / 1.086
    model_params["dust2"]["prior"] = ppriors.TopHat(
        mini=priors["av_mag"][0] / 1.086, maxi=priors["av_mag"][1] / 1.086
    )
    model_params["tage"]["isfree"] = True
    model_params["tage"]["init"] = min(10.0 ** age_hi, max(10.0 ** age_lo, 0.5 * _age_of_universe_gyr(model_params["zred"]["init"])))
    model_params["tage"]["prior"] = ppriors.TopHat(mini=10.0 ** age_lo, maxi=10.0 ** age_hi)
    model_params["logzsol"]["isfree"] = True
    model_params["logzsol"]["init"] = 0.5 * (priors["log_z_zsun"][0] + priors["log_z_zsun"][1])
    model_params["logzsol"]["prior"] = ppriors.TopHat(mini=priors["log_z_zsun"][0], maxi=priors["log_z_zsun"][1])
    if "tau" in model_params:
        model_params["tau"]["isfree"] = False
        model_params["tau"]["init"] = 1.0

    model = SpecModel(model_params)
    free_names = list(model.free_params)

    def _theta_to_prospect_vec(theta: Sequence[float]) -> np.ndarray:
        z_v, lm_v, av_v, lage_v, lmet_v = [float(x) for x in theta]
        mapping = {
            "zred": z_v,
            "mass": 10.0 ** lm_v,
            "dust2": av_v / 1.086,
            "tage": 10.0 ** lage_v,
            "logzsol": lmet_v,
        }
        return np.array([mapping[name] for name in free_names], dtype=float)

    def _predict_ujy(theta: Sequence[float]) -> Tuple[Any, Any, Any]:
        pvec = _theta_to_prospect_vec(theta)
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            spec, phot, mfrac = model.predict(pvec, obs=obs, sps=sps)
        if data_kind == "photometry":
            pred_ujy = np.asarray(phot, dtype=float) / _UJY_TO_MAGGIES
        else:
            pred_ujy = np.asarray(spec, dtype=float) / _UJY_TO_MAGGIES
        return spec, pred_ujy, mfrac

    init_theta = [
        model_params["zred"]["init"],
        0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]),
        0.5 * (priors["av_mag"][0] + priors["av_mag"][1]),
        math.log10(max(model_params["tage"]["init"], 1e-4)),
        model_params["logzsol"]["init"],
    ]
    try:
        _predict_ujy(init_theta)
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"Prospector model.predict failed: {exc}") from exc

    param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
    bounds = [(priors[k][0], priors[k][1]) for k in param_order]

    def log_likelihood(theta: Sequence[float]) -> float:
        try:
            _, pred_ujy, _ = _predict_ujy(theta)
            if not np.all(np.isfinite(pred_ujy)):
                return -1e30
            diff = (fluxes_ujy - pred_ujy) / errs_ujy
            return -0.5 * float(np.sum(diff * diff))
        except Exception:
            return -1e30

    def log_prob(theta: Sequence[float]) -> float:
        for val, (lo, hi) in zip(theta, bounds):
            if not math.isfinite(val) or val < lo or val > hi:
                return -math.inf
        if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
            return -math.inf
        return log_likelihood(theta)

    samples, _lps, best_logp, best_theta, log_evidence, sampler_used, sampler_ver = _run_posterior_sampler(
        log_likelihood,
        log_prob,
        priors,
        param_order,
        init_theta,
        sampler_req,
        emcee_installed,
        emcee_version,
        dynesty_installed,
        dynesty_version,
        n_walkers,
        n_steps,
        seed,
        nautilus_installed=nautilus_installed,
        nautilus_version=nautilus_version,
    )

    spec_best, pred_best_ujy, _mfrac = _predict_ujy(best_theta)
    w_min = max(0.15, float(waves_um.min()) * 0.75)
    w_max = float(waves_um.max()) * 1.2
    sps_wave_a = getattr(sps, "wavelengths", None)
    if sps_wave_a is not None and spec_best is not None and len(sps_wave_a) == len(spec_best):
        w_obs_um = np.asarray(sps_wave_a, dtype=float) * (1.0 + max(0.0, best_theta[0])) / 1e4
        f_obs_ujy = np.maximum(np.asarray(spec_best, dtype=float) / _UJY_TO_MAGGIES, 1e-8)
        mask = np.isfinite(w_obs_um) & np.isfinite(f_obs_ujy) & (w_obs_um >= w_min) & (w_obs_um <= w_max)
        if np.count_nonzero(mask) >= 10:
            grid_w = np.geomspace(max(w_min, float(w_obs_um[mask][0])), min(w_max, float(w_obs_um[mask][-1])), 140)
            grid_f = np.interp(grid_w, w_obs_um[mask], f_obs_ujy[mask])
        else:
            grid_w = np.geomspace(w_min, w_max, 140)
            grid_f = np.interp(grid_w, waves_um, np.maximum(pred_best_ujy, 1e-8))
    else:
        grid_w = np.geomspace(w_min, w_max, 140)
        grid_f = np.interp(grid_w, waves_um, np.maximum(pred_best_ujy, 1e-8))

    sed_curve = [
        {"wave_um": round(float(w), 5), "model_ujy": round(float(f), 6), "continuum_ujy": round(float(f), 6)}
        for w, f in zip(grid_w, grid_f)
    ]
    obs_residuals = []
    best_chi2 = 0.0
    for pt, fm_raw in zip(clean_pts, pred_best_ujy):
        fm = float(fm_raw) if math.isfinite(float(fm_raw)) else 1e-8
        rs = (pt["flux_ujy"] - fm) / pt["err_ujy"]
        best_chi2 += rs * rs
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(pt["wave_um"], 5),
                "obs_ujy": round(pt["flux_ujy"], 6),
                "err_ujy": round(pt["err_ujy"], 6),
                "model_ujy": round(fm, 6),
                "residual_sigma": round(float(rs), 4),
            }
        )
    age_yr = (10.0 ** best_theta[3]) * 1e9
    sfr_val = (10.0 ** best_theta[1]) / max(age_yr, 1e7) * 0.65
    note = (
        f"Executed real upstream Prospector {engine_version} (CSPSpecBasis + SpecModel + sedpy) "
        f"with {sampler_used} posterior sampling on {len(clean_pts)} {data_kind} points."
    )
    return _assemble_5param_sed_response(
        engine="prospector",
        engine_mode="upstream",
        engine_version=engine_version,
        sampler_used=sampler_used,
        sampler_version=sampler_ver,
        provenance_note=note,
        fallback_reason=None,
        data_kind=data_kind,
        clean_pts=clean_pts,
        samples=samples,
        best_theta=best_theta,
        best_chi2=best_chi2,
        log_evidence=log_evidence,
        priors=priors,
        sed_curve=sed_curve,
        obs_residuals=obs_residuals,
        sfr_msun_yr=sfr_val,
        m_uv=_compute_muv_from_curve(best_theta[0], sed_curve),
        reproducible_script=_prospector_upstream_script(
            data_kind, priors, best_theta, sampler_used, n_walkers, n_steps
        ),
        bibtex=_generate_bibtex("prospector", sampler_used),
    )


def _dsps_upstream_script(
    ssp_file: str,
    best_theta: Sequence[float],
    priors: Dict[str, List[float]],
) -> str:
    z0, m0, av0, age0, met0 = [float(x) for x in best_theta]
    return (
        "#!/usr/bin/env python3\n"
        '"""Reproduce the HaloSight upstream DSPS run (Hearin et al. 2023)."""\n'
        "import jax.numpy as jnp\n"
        "from dsps import load_ssp_templates, calc_rest_sed_sfh_table_lognormal_mdf\n"
        "from dsps.dust.att_curves import calzetti00_k_lambda\n\n"
        f"ssp_data = load_ssp_templates({ssp_file!r})\n"
        f"z_obs = {z0:.4f}\n"
        f"log_mstar = {m0:.4f}\n"
        f"av_mag = {av0:.4f}\n"
        f"age_gyr = {10.0**age0:.4f}\n"
        f"lgmet = {met0:.4f}\n"
        "t_table = jnp.linspace(0.01, max(age_gyr, 0.05), 40)\n"
        "sfr_table = (10.0 ** log_mstar) / (age_gyr * 1e9) * jnp.ones_like(t_table)\n"
        "sed_info = calc_rest_sed_sfh_table_lognormal_mdf(\n"
        "    t_table, sfr_table, lgmet, 0.2,\n"
        "    ssp_data.ssp_lgmet, ssp_data.ssp_lg_age_gyr, ssp_data.ssp_flux, age_gyr,\n"
        ")\n"
        "print('DSPS rest-frame SED shape:', sed_info.rest_sed.shape)\n"
    )


def run_dsps_upstream(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    engine_version: Optional[str],
    ssp_file: Optional[str] = None,
    allowed_roots: Optional[Sequence[str]] = None,
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute real upstream DSPS + JAX differentiable SPS on user photometry or 1D spectrum."""
    with contextlib.redirect_stdout(sys.stderr):
        return _run_dsps_upstream_inner(
            clean_pts=clean_pts,
            data_kind=data_kind,
            priors=priors,
            sampler_req=sampler_req,
            emcee_installed=emcee_installed,
            emcee_version=emcee_version,
            dynesty_installed=dynesty_installed,
            dynesty_version=dynesty_version,
            n_walkers=n_walkers,
            n_steps=n_steps,
            seed=seed,
            engine_version=engine_version,
            ssp_file=ssp_file,
            allowed_roots=allowed_roots,
            nautilus_installed=nautilus_installed,
            nautilus_version=nautilus_version,
        )


def _run_dsps_upstream_inner(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    engine_version: Optional[str],
    ssp_file: Optional[str] = None,
    allowed_roots: Optional[Sequence[str]] = None,
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        import jax.numpy as jnp  # type: ignore[import-not-found]
        import dsps  # type: ignore[import-not-found]
        from dsps.dust.att_curves import calzetti00_k_lambda  # type: ignore[import-not-found]
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"DSPS requires dsps and jax: {exc}") from exc

    resolved_ssp: Optional[Path] = None
    candidate = (ssp_file or "").strip()
    if candidate:
        resolved_ssp = _validate_confined_path(candidate, allowed_roots=allowed_roots)
    else:
        for env_key in ("CGS_DSPS_SSP_FILE", "DSPS_SSP_FILE"):
            env_val = os.environ.get(env_key, "").strip()
            if env_val and Path(env_val).is_file():
                resolved_ssp = Path(env_val).resolve()
                break

    if resolved_ssp is None:
        drn_file = Path(os.environ.get("DSPS_DRN", "")) / "ssp_data_fsps_v3.2_lgmet_age.h5"
        if os.environ.get("DSPS_DRN") and drn_file.is_file():
            resolved_ssp = drn_file.resolve()

    if resolved_ssp is None:
        raise UpstreamEngineUnavailableError(
            "DSPS is installed, but no SSP template HDF5 file was provided (pass ssp_file or set CGS_DSPS_SSP_FILE or DSPS_DRN)"
        )

    try:
        ssp_data = dsps.load_ssp_templates(str(resolved_ssp))
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"Failed to load DSPS SSP templates from {resolved_ssp.name}: {exc}") from exc

    ssp_wave_um = np.asarray(ssp_data.ssp_wave, dtype=float) / 1e4
    waves_um = np.array([p["wave_um"] for p in clean_pts], dtype=float)
    fluxes_ujy = np.array([p["flux_ujy"] for p in clean_pts], dtype=float)
    errs_ujy = np.array([p["err_ujy"] for p in clean_pts], dtype=float)

    def _eval_dsps_sed(theta: Sequence[float]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        z_v, lm_v, av_v, lage_v, lmet_v = [float(x) for x in theta]
        age_gyr = max(10.0 ** lage_v, 0.01)
        t_table = jnp.linspace(0.005, age_gyr, 32)
        # Constant/declining SFH normalized to 10**lm_v M_sun formed over age_gyr
        weights = jnp.exp(-t_table / max(age_gyr * 0.8, 0.05))
        norm = jnp.trapezoid(weights, t_table * 1e9) if hasattr(jnp, "trapezoid") else jnp.trapz(weights, t_table * 1e9)
        sfr_table = weights * ((10.0 ** lm_v) / jnp.maximum(norm, 1.0))
        sed_info = dsps.calc_rest_sed_sfh_table_lognormal_mdf(
            t_table,
            sfr_table,
            lmet_v,
            0.2,
            ssp_data.ssp_lgmet,
            ssp_data.ssp_lg_age_gyr,
            ssp_data.ssp_flux,
            age_gyr,
        )
        rest_lnu_lsun_hz = np.asarray(sed_info.rest_sed, dtype=float)
        k_lam = np.asarray(calzetti00_k_lambda(ssp_wave_um), dtype=float)
        dust_atten = 10.0 ** (-0.4 * av_v * (k_lam / 4.05))
        igm = np.array([_madau_igm_transmission(float(w), z_v) for w in ssp_wave_um], dtype=float)
        dl_cm = _luminosity_distance_mpc(z_v) * _MPC_CM
        # F_nu [erg s^-1 cm^-2 Hz^-1] = (1+z) * L_nu / (4 pi d_L^2); 1 uJy = 1e-29 erg s^-1 cm^-2 Hz^-1
        scale = (1.0 + max(0.0, z_v)) * _LSUN_ERG_S / (4.0 * math.pi * dl_cm * dl_cm * 1e-29)
        obs_wave_um = ssp_wave_um * (1.0 + max(0.0, z_v))
        obs_fnu_ujy = np.maximum(rest_lnu_lsun_hz * dust_atten * igm * scale, 1e-8)
        pred_at_obs = np.interp(waves_um, obs_wave_um, obs_fnu_ujy)
        return obs_wave_um, obs_fnu_ujy, pred_at_obs

    z_lo, z_hi = priors["z"]
    age_lo, age_hi = priors["log_age_gyr"]
    z_eff_hi = _effective_z_upper(z_lo, z_hi, age_lo)
    mid_z = 0.5 * (z_lo + z_eff_hi)
    t_u_log = math.log10(max(_age_of_universe_gyr(mid_z), 1e-6)) - 0.05
    init_theta = [
        mid_z,
        0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]),
        0.5 * (priors["av_mag"][0] + priors["av_mag"][1]),
        max(age_lo, min(age_hi, t_u_log, 0.5 * (age_lo + age_hi))),
        0.5 * (priors["log_z_zsun"][0] + priors["log_z_zsun"][1]),
    ]
    try:
        _eval_dsps_sed(init_theta)
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"DSPS forward SED evaluation failed: {exc}") from exc

    param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
    bounds = [(priors[k][0], priors[k][1]) for k in param_order]

    def log_likelihood(theta: Sequence[float]) -> float:
        try:
            _, _, pred_ujy = _eval_dsps_sed(theta)
            if not np.all(np.isfinite(pred_ujy)):
                return -1e30
            diff = (fluxes_ujy - pred_ujy) / errs_ujy
            return -0.5 * float(np.sum(diff * diff))
        except Exception:
            return -1e30

    def log_prob(theta: Sequence[float]) -> float:
        for val, (lo, hi) in zip(theta, bounds):
            if not math.isfinite(val) or val < lo or val > hi:
                return -math.inf
        if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
            return -math.inf
        return log_likelihood(theta)

    samples, _lps, best_logp, best_theta, log_evidence, sampler_used, sampler_ver = _run_posterior_sampler(
        log_likelihood,
        log_prob,
        priors,
        param_order,
        init_theta,
        sampler_req,
        emcee_installed,
        emcee_version,
        dynesty_installed,
        dynesty_version,
        n_walkers,
        n_steps,
        seed,
        nautilus_installed=nautilus_installed,
        nautilus_version=nautilus_version,
    )

    obs_w, obs_f, pred_best = _eval_dsps_sed(best_theta)
    w_min = max(0.15, float(waves_um.min()) * 0.75)
    w_max = float(waves_um.max()) * 1.2
    grid_w = np.geomspace(w_min, w_max, 140)
    grid_f = np.interp(grid_w, obs_w, obs_f)
    sed_curve = [
        {"wave_um": round(float(w), 5), "model_ujy": round(float(f), 6), "continuum_ujy": round(float(f), 6)}
        for w, f in zip(grid_w, grid_f)
    ]
    obs_residuals = []
    best_chi2 = 0.0
    for pt, fm_raw in zip(clean_pts, pred_best):
        fm = float(fm_raw) if math.isfinite(float(fm_raw)) else 1e-8
        rs = (pt["flux_ujy"] - fm) / pt["err_ujy"]
        best_chi2 += rs * rs
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(pt["wave_um"], 5),
                "obs_ujy": round(pt["flux_ujy"], 6),
                "err_ujy": round(pt["err_ujy"], 6),
                "model_ujy": round(fm, 6),
                "residual_sigma": round(float(rs), 4),
            }
        )
    age_yr = (10.0 ** best_theta[3]) * 1e9
    sfr_val = (10.0 ** best_theta[1]) / max(age_yr, 1e7) * 0.65
    note = (
        f"Executed real upstream DSPS {engine_version} (calc_rest_sed_sfh_table_lognormal_mdf + "
        f"calzetti00_k_lambda, templates={resolved_ssp.name}) with {sampler_used} posterior sampling "
        f"on {len(clean_pts)} {data_kind} points."
    )
    return _assemble_5param_sed_response(
        engine="dsps",
        engine_mode="upstream",
        engine_version=engine_version,
        sampler_used=sampler_used,
        sampler_version=sampler_ver,
        provenance_note=note,
        fallback_reason=None,
        data_kind=data_kind,
        clean_pts=clean_pts,
        samples=samples,
        best_theta=best_theta,
        best_chi2=best_chi2,
        log_evidence=log_evidence,
        priors=priors,
        sed_curve=sed_curve,
        obs_residuals=obs_residuals,
        sfr_msun_yr=sfr_val,
        m_uv=_compute_muv_from_curve(best_theta[0], sed_curve),
        reproducible_script=_dsps_upstream_script(str(resolved_ssp), best_theta, priors),
        bibtex=_generate_bibtex("dsps", sampler_used),
    )


def _galapy_upstream_script(best_theta: Sequence[float], priors: Dict[str, List[float]]) -> str:
    z0, m0, av0, age0, met0 = [float(x) for x in best_theta]
    return (
        "#!/usr/bin/env python3\n"
        '"""Reproduce the HaloSight upstream GalaPy run (Ronconi et al. 2024)."""\n'
        "import numpy as np\n"
        "from galapy.Galaxy import GXY\n\n"
        f"age_yr, z, log_mstar = {10.0**age0 * 1e9:.4e}, {z0:.4f}, {m0:.4f}\n"
        "gxy = GXY(age=age_yr, redshift=z)\n"
        "gxy.set_parameters(sfh={'psi_max': 1.0})\n"
        "t = np.linspace(0.0, age_yr, 400)\n"
        "formed = getattr(np, \"trapezoid\", None) or np.trapz\n"
        "formed = formed(gxy.sfh(t), t)\n"
        "gxy.set_parameters(sfh={'psi_max': 10.0 ** log_mstar / formed})\n"
        "wl_um = gxy.wl(obs=True) / 1e4\n"
        "fnu_ujy = gxy.get_SED() * 1e3\n"
        "print('GalaPy panchromatic SED points:', len(wl_um))\n"
    )


def run_galapy_upstream(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    sampler_req: str,
    emcee_installed: bool,
    emcee_version: Optional[str],
    dynesty_installed: bool,
    dynesty_version: Optional[str],
    n_walkers: int,
    n_steps: int,
    seed: int,
    engine_version: Optional[str],
    nautilus_installed: bool = False,
    nautilus_version: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute real upstream GalaPy (galapy.Galaxy.GXY) on user photometry or 1D spectrum."""
    import contextlib
    import io

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            from galapy.Galaxy import GXY  # type: ignore[import-not-found]
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"Failed to import galapy.Galaxy.GXY: {exc}") from exc

    z_lo, z_hi = priors["z"]
    age_lo, age_hi = priors["log_age_gyr"]
    z_eff_hi = _effective_z_upper(z_lo, z_hi, age_lo)
    mid_z = 0.5 * (z_lo + z_eff_hi)
    t_u_log = math.log10(max(_age_of_universe_gyr(mid_z), 1e-6)) - 0.05
    init_theta = [
        mid_z,
        0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]),
        0.5 * (priors["av_mag"][0] + priors["av_mag"][1]),
        max(age_lo, min(age_hi, t_u_log, 0.5 * (age_lo + age_hi))),
        0.5 * (priors["log_z_zsun"][0] + priors["log_z_zsun"][1]),
    ]

    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            gxy = GXY(age=(10.0 ** init_theta[3]) * 1e9, redshift=init_theta[0])
    except Exception as exc:
        raise UpstreamEngineUnavailableError(
            f"GalaPy GXY initialization failed (ensure GalaPy SSP database is downloaded): {exc}"
        ) from exc

    waves_um = np.array([p["wave_um"] for p in clean_pts], dtype=float)
    fluxes_ujy = np.array([p["flux_ujy"] for p in clean_pts], dtype=float)
    errs_ujy = np.array([p["err_ujy"] for p in clean_pts], dtype=float)

    def _eval_galapy_sed(theta: Sequence[float]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        z_v, lm_v, _av_v, lage_v, _lmet_v = [float(x) for x in theta]
        age_yr = max((10.0 ** lage_v) * 1e9, 1e6)
        # galapy-fit takes component dicts. The SFH is linear in psi_max, so scale it so the
        # integrated SFR over [0, age] equals 10**log_mstar (mass formed, no return fraction).
        # A_V and stellar Z are not GalaPy parameters (its dust is the MC + DD ISM model), so
        # they stay at GalaPy defaults and their posterior is the prior.
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            gxy.set_parameters(age=age_yr, redshift=max(z_v, 1e-4), sfh={"psi_max": 1.0})
            t_grid = np.linspace(0.0, age_yr, 400)
            formed_per_unit = float((getattr(np, "trapezoid", None) or np.trapz)(np.asarray(gxy.sfh(t_grid), dtype=float), t_grid))
            psi_max = (10.0 ** lm_v) / max(formed_per_unit, 1.0)
            gxy.set_parameters(sfh={"psi_max": psi_max})
            wl_obs_a = np.asarray(gxy.wl(obs=True), dtype=float)
            sed_mjy = np.asarray(gxy.get_SED(), dtype=float)
        wl_obs_um = wl_obs_a / 1e4
        order = np.argsort(wl_obs_um)
        wl_obs_um = wl_obs_um[order]
        sed_ujy = np.maximum(sed_mjy[order] * 1e3, 1e-8)
        pred_ujy = np.interp(waves_um, wl_obs_um, sed_ujy)
        return wl_obs_um, sed_ujy, pred_ujy

    try:
        _eval_galapy_sed(init_theta)
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"GalaPy SED evaluation failed: {exc}") from exc

    param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
    bounds = [(priors[k][0], priors[k][1]) for k in param_order]

    def log_likelihood(theta: Sequence[float]) -> float:
        try:
            _, _, pred_ujy = _eval_galapy_sed(theta)
            if not np.all(np.isfinite(pred_ujy)):
                return -1e30
            diff = (fluxes_ujy - pred_ujy) / errs_ujy
            return -0.5 * float(np.sum(diff * diff))
        except Exception:
            return -1e30

    def log_prob(theta: Sequence[float]) -> float:
        for val, (lo, hi) in zip(theta, bounds):
            if not math.isfinite(val) or val < lo or val > hi:
                return -math.inf
        if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
            return -math.inf
        return log_likelihood(theta)

    samples, _lps, best_logp, best_theta, log_evidence, sampler_used, sampler_ver = _run_posterior_sampler(
        log_likelihood,
        log_prob,
        priors,
        param_order,
        init_theta,
        sampler_req,
        emcee_installed,
        emcee_version,
        dynesty_installed,
        dynesty_version,
        n_walkers,
        n_steps,
        seed,
        nautilus_installed=nautilus_installed,
        nautilus_version=nautilus_version,
    )

    obs_w, obs_f, pred_best = _eval_galapy_sed(best_theta)
    w_min = max(0.15, float(waves_um.min()) * 0.75)
    w_max = float(waves_um.max()) * 1.2
    grid_w = np.geomspace(w_min, w_max, 140)
    grid_f = np.interp(grid_w, obs_w, obs_f)
    sed_curve = [
        {"wave_um": round(float(w), 5), "model_ujy": round(float(f), 6), "continuum_ujy": round(float(f), 6)}
        for w, f in zip(grid_w, grid_f)
    ]
    obs_residuals = []
    best_chi2 = 0.0
    for pt, fm_raw in zip(clean_pts, pred_best):
        fm = float(fm_raw) if math.isfinite(float(fm_raw)) else 1e-8
        rs = (pt["flux_ujy"] - fm) / pt["err_ujy"]
        best_chi2 += rs * rs
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(pt["wave_um"], 5),
                "obs_ujy": round(pt["flux_ujy"], 6),
                "err_ujy": round(pt["err_ujy"], 6),
                "model_ujy": round(fm, 6),
                "residual_sigma": round(float(rs), 4),
            }
        )
    age_yr = (10.0 ** best_theta[3]) * 1e9
    sfr_val = (10.0 ** best_theta[1]) / max(age_yr, 1e7)  # mean SFR over the age
    note = (
        f"Executed real upstream GalaPy {engine_version} (galapy.Galaxy.GXY) "
        f"with {sampler_used} posterior sampling on {len(clean_pts)} {data_kind} points. "
        "A_V and stellar Z are not GalaPy parameters and stay at GalaPy defaults."
    )
    return _assemble_5param_sed_response(
        engine="galapy",
        engine_mode="upstream",
        engine_version=engine_version,
        sampler_used=sampler_used,
        sampler_version=sampler_ver,
        provenance_note=note,
        fallback_reason=None,
        data_kind=data_kind,
        clean_pts=clean_pts,
        samples=samples,
        best_theta=best_theta,
        best_chi2=best_chi2,
        log_evidence=log_evidence,
        priors=priors,
        sed_curve=sed_curve,
        obs_residuals=obs_residuals,
        sfr_msun_yr=sfr_val,
        m_uv=_compute_muv_from_curve(best_theta[0], sed_curve),
        reproducible_script=_galapy_upstream_script(best_theta, priors),
        bibtex=_generate_bibtex("galapy", sampler_used),
    )


def run_ppxf_upstream(
    clean_pts: List[Dict[str, Any]],
    data_kind: str,
    priors: Dict[str, List[float]],
    engine_version: Optional[str],
) -> Dict[str, Any]:
    """Execute real upstream pPXF (Cappellari 2017, 2023) full-spectrum fitting on a 1D spectrum."""
    if data_kind != "spectrum_1d":
        raise UpstreamEngineUnavailableError(
            "Upstream pPXF requires a 1D spectrum (spectrum_1d); broadband photometry uses Analytical Preview."
        )
    if len(clean_pts) < 16:
        raise UpstreamEngineUnavailableError(
            f"Upstream pPXF requires at least 16 spectral channels (got {len(clean_pts)})."
        )

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            from ppxf.ppxf import ppxf as ppxf_cls  # type: ignore[import-not-found]
            import ppxf.ppxf_util as ppxf_util  # type: ignore[import-not-found]
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"Failed to import ppxf: {exc}") from exc

    pts_sorted = sorted(clean_pts, key=lambda p: p["wave_um"])
    waves_um = np.asarray([p["wave_um"] for p in pts_sorted], dtype=float)
    flux_ujy = np.asarray([p["flux_ujy"] for p in pts_sorted], dtype=float)
    err_ujy = np.maximum(np.asarray([p["err_ujy"] for p in pts_sorted], dtype=float), 1e-6)
    z_lo, z_hi = float(priors["z"][0]), float(priors["z"][1])
    z_init = max(z_lo, min(z_hi, 0.5 * (z_lo + z_hi)))

    # Log-rebin observed wavelength grid (in Angstroms)
    lam_aa = waves_um * 1.0e4
    lam_range = [float(lam_aa[0]), float(lam_aa[-1])]
    if lam_range[1] <= lam_range[0]:
        raise UpstreamEngineUnavailableError("pPXF requires strictly increasing wavelengths.")

    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            galaxy, log_lam, velscale = ppxf_util.log_rebin(lam_range, flux_ujy)
            noise_rebin, _, _ = ppxf_util.log_rebin(lam_range, err_ujy)
            noise_rebin = np.maximum(np.abs(noise_rebin), float(np.median(err_ujy)) * 0.05 + 1e-6)
            lam_rebin_um = np.exp(log_lam) / 1.0e4

            # Construct a compact physical basis of stellar continuum + nebular emission templates
            # on the same log-rebinned wavelength grid at z_init.
            templates_cols = []
            for log_age in (-1.2, -0.5, 0.2):
                for av_val in (0.1, 0.8):
                    col = np.array(
                        [
                            _eval_sed_flux_ujy(
                                float(w), z_init, 9.5, av_val, log_age, -0.3, include_lines=True
                            )[0]
                            for w in lam_rebin_um
                        ],
                        dtype=float,
                    )
                    norm = float(np.median(np.abs(col))) or 1.0
                    templates_cols.append(col / norm)
            templates = np.column_stack(templates_cols)
            start = [0.0, 150.0]  # [dv (km/s), sigma (km/s)] relative to z_init
            pp = ppxf_cls(
                templates,
                galaxy,
                noise_rebin,
                float(velscale),
                start,
                degree=2,
                quiet=True,
            )
    except Exception as exc:
        raise UpstreamEngineUnavailableError(f"pPXF execution failed: {exc}") from exc

    c_kms = 299792.458
    dv_kms = float(pp.sol[0]) if hasattr(pp, "sol") and len(pp.sol) >= 1 else 0.0
    sigma_kms = float(pp.sol[1]) if hasattr(pp, "sol") and len(pp.sol) >= 2 else 150.0
    z_best = (1.0 + z_init) * math.exp(dv_kms / c_kms) - 1.0
    z_best = max(z_lo, min(z_hi, z_best))
    dv_err = float(pp.error[0]) if hasattr(pp, "error") and len(pp.error) >= 1 else 50.0
    z_err = max(1e-4, abs((1.0 + z_best) * (dv_err / c_kms)))

    bestfit_rebin = np.asarray(pp.bestfit, dtype=float)
    bestfit_obs = np.interp(waves_um, lam_rebin_um, bestfit_rebin)

    sed_curve = [
        {
            "wave_um": round(float(w), 5),
            "model_ujy": round(float(f), 6),
            "continuum_ujy": round(float(f), 6),
        }
        for w, f in zip(lam_rebin_um.tolist(), bestfit_rebin.tolist())
    ]
    obs_residuals = []
    chi2_sum = 0.0
    for pt, f_mod in zip(pts_sorted, bestfit_obs.tolist()):
        res_sigma = (pt["flux_ujy"] - f_mod) / max(pt["err_ujy"], 1e-6)
        chi2_sum += res_sigma * res_sigma
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(float(pt["wave_um"]), 5),
                "obs_ujy": round(float(pt["flux_ujy"]), 6),
                "err_ujy": round(float(pt["err_ujy"]), 6),
                "model_ujy": round(float(f_mod), 6),
                "residual_sigma": round(float(res_sigma), 3),
            }
        )

    dof = max(1, len(pts_sorted) - 2)
    red_chi2 = float(getattr(pp, "chi2", chi2_sum / dof))
    if not math.isfinite(red_chi2) or red_chi2 <= 0.0:
        red_chi2 = chi2_sum / dof
    bic = chi2_sum + 2.0 * math.log(max(len(pts_sorted), 2))
    m_uv = _compute_muv_from_curve(z_best, sed_curve)

    z_p16 = max(z_lo, z_best - z_err)
    z_p84 = min(z_hi, z_best + z_err)
    posterior_summary = [
        {
            "name": "z",
            "p16": round(z_p16, 4),
            "p50": round(z_best, 4),
            "p84": round(z_p84, 4),
            "best_fit": round(z_best, 4),
            "prior_min": round(z_lo, 4),
            "prior_max": round(z_hi, 4),
        }
    ]
    note = (
        f"Executed real upstream pPXF {engine_version or 'installed'} "
        f"(ppxf.ppxf + ppxf_util.log_rebin, velscale={velscale:.1f} km/s, "
        f"sigma={sigma_kms:.1f} km/s) on {len(pts_sorted)} 1D spectral channels."
    )
    script = (
        "# Reproducible upstream pPXF 1D full-spectrum fit\n"
        "import numpy as np\n"
        "from ppxf.ppxf import ppxf\n"
        "import ppxf.ppxf_util as util\n\n"
        f"# Best-fit redshift z = {z_best:.4f} +/- {z_err:.4f}, sigma = {sigma_kms:.1f} km/s\n"
    )
    return {
        "engine": "ppxf",
        "engine_mode": "upstream",
        "engine_version": engine_version,
        "sampler_used": "ppxf_bounded_least_squares",
        "sampler_version": engine_version,
        "provenance_note": note,
        "fallback_reason": None,
        "data_kind": data_kind,
        "n_points": len(pts_sorted),
        "n_samples": 1,
        "chi2": round(float(chi2_sum), 3),
        "dof": dof,
        "reduced_chi2": round(float(red_chi2), 3),
        "bic": round(float(bic), 3),
        "log_evidence": None,
        "best_fit": {
            "z": round(z_best, 4),
            "log_mstar": None,
            "av_mag": None,
            "log_age_gyr": None,
            "log_z_zsun": None,
            "sfr_msun_yr": None,
            "m_uv": round(m_uv, 3) if m_uv is not None else None,
        },
        "posterior_summary": posterior_summary,
        "corner_samples": [],
        "sed_curve": sed_curve,
        "obs_residuals": obs_residuals,
        "reproducible_script": script,
        "bibtex": _generate_bibtex("ppxf", "ppxf"),
    }


def handle_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    if np is None:
        raise RuntimeError("NumPy is required for upstream SED fitting")

    raw_engine = str(payload.get("engine", "prospector")).strip().lower()
    if raw_engine not in ENGINE_ALIASES:
        raise ValueError(f"Unsupported engine '{raw_engine}'")
    engine = ENGINE_ALIASES[raw_engine]

    sampler_req = str(payload.get("sampler", "auto")).strip().lower()
    if sampler_req not in ("auto", "emcee", "dynesty", "nautilus", "builtin_affine_mcmc"):
        raise ValueError(f"Unsupported sampler '{sampler_req}'")

    force_analytical_preview = bool(payload.get("force_analytical_preview", False))
    strict_upstream = bool(payload.get("strict_upstream", False))
    raw_engine_mode = str(payload.get("engine_mode") or "").strip().lower()
    raw_prefer_upstream = payload.get("prefer_upstream")
    if force_analytical_preview:
        strict_upstream = False
    elif raw_engine_mode in (
        "preview",
        "native_rust",
        "native_rust_rbcodes",
        "analytical_preview",
        "native_analytical_preview",
    ):
        force_analytical_preview = True
        strict_upstream = False
    elif raw_engine_mode == "upstream":
        strict_upstream = True
    elif raw_prefer_upstream is False:
        force_analytical_preview = True
        strict_upstream = False
    sfh_model = str(payload.get("sfh_model") or "exponential").strip()
    dust_law = str(payload.get("dust_law") or "Calzetti").strip()
    ssp_file = payload.get("ssp_file")
    allowed_roots = payload.get("allowed_roots")

    data_kind = str(payload.get("data_kind", "photometry")).strip().lower()
    if data_kind not in ("photometry", "spectrum_1d"):
        data_kind = "photometry"

    points = payload.get("points")
    if not isinstance(points, list) or len(points) == 0:
        points = _default_benchmark_data(data_kind)

    # Validate & normalize input points
    clean_pts: List[Dict[str, Any]] = []
    for idx, pt in enumerate(points[:MAX_SPECTRUM_POINTS]):
        w = _parse_float(pt.get("wave_um"))
        f = _parse_float(pt.get("flux_ujy"))
        e = _parse_float(pt.get("err_ujy"))
        if w is None or f is None or w <= 0.0:
            continue
        if e is None or e <= 0.0:
            e = max(abs(f) * 0.1, 1e-4)
        clean_pts.append(
            {
                "label": str(pt.get("label") or pt.get("band") or f"pt_{idx + 1}"),
                "wave_um": w,
                "flux_ujy": f,
                "err_ujy": e,
            }
        )
    if len(clean_pts) < 2:
        raise ValueError("At least 2 valid photometry/spectrum points are required")

    default_priors: Dict[str, List[float]] = {
        "z": [0.1, 12.0],
        "log_mstar": [7.0, 12.0],
        "av_mag": [0.0, 3.5],
        "log_age_gyr": [-2.0, 0.8],
        "log_z_zsun": [-2.0, 0.4],
    }
    raw_priors = payload.get("priors") or {}
    priors: Dict[str, List[float]] = {}
    for key, dflt in default_priors.items():
        pair = raw_priors.get(key, dflt)
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            pair = dflt
        lo = float(pair[0])
        hi = float(pair[1])
        if not (math.isfinite(lo) and math.isfinite(hi)) or hi <= lo:
            raise ValueError(f"Invalid prior bounds for '{key}': [{lo}, {hi}]")
        priors[key] = [lo, hi]

    n_walkers = max(10, min(64, int(payload.get("n_walkers", 20))))
    if n_walkers % 2 == 1:
        n_walkers += 1
    n_steps = max(40, min(600, int(payload.get("n_steps", 120))))
    seed = int(payload.get("seed", 42))

    # Probe real upstream engine & sampler availability
    probe_name = ENGINE_TO_PROBE_NAME[engine]
    spec_entry = next(p for p in PROBED_PACKAGES if p["name"] == probe_name)
    engine_installed, engine_version = probe_package(spec_entry["import_names"])
    emcee_installed, emcee_version = probe_package(["emcee"])
    dynesty_installed, dynesty_version = probe_package(["dynesty"])
    nautilus_installed, nautilus_version = probe_package(["nautilus"])

    # Dispatch to real upstream Python execution whenever the package is installed and
    # analytical preview was not explicitly forced.
    upstream_skip_note = ""
    fallback_reason: Optional[str] = None
    if force_analytical_preview:
        fallback_reason = "Analytical Preview explicitly requested by caller."
    elif engine_installed:
        try:
            if engine == "msaexp":
                if data_kind != "spectrum_1d":
                    raise UpstreamEngineUnavailableError(
                        "Upstream msaexp redshift fitting requires a 1D spectrum (spectrum_1d); "
                        "broadband photometry uses Analytical Preview."
                    )
                return run_msaexp_upstream(clean_pts, priors["z"], payload.get("grating"), engine_version)
            if engine == "ppxf":
                return run_ppxf_upstream(clean_pts, data_kind, priors, engine_version)
            if engine == "grizli":
                raise UpstreamEngineUnavailableError(
                    "Upstream grizli grism extraction requires 2D dispersed FLT/beam FITS exposures; "
                    "falling back to Analytical Preview on 1D/broadband inputs."
                )
            if engine == "bagpipes":
                return run_bagpipes_upstream(
                    clean_pts=clean_pts,
                    data_kind=data_kind,
                    priors=priors,
                    sampler_req=sampler_req,
                    emcee_installed=emcee_installed,
                    emcee_version=emcee_version,
                    dynesty_installed=dynesty_installed,
                    dynesty_version=dynesty_version,
                    n_walkers=n_walkers,
                    n_steps=n_steps,
                    seed=seed,
                    engine_version=engine_version,
                    sfh_model=sfh_model,
                    dust_law=dust_law,
                    nautilus_installed=nautilus_installed,
                    nautilus_version=nautilus_version,
                )
            if engine == "prospector":
                return run_prospector_upstream(
                    clean_pts=clean_pts,
                    data_kind=data_kind,
                    priors=priors,
                    sampler_req=sampler_req,
                    emcee_installed=emcee_installed,
                    emcee_version=emcee_version,
                    dynesty_installed=dynesty_installed,
                    dynesty_version=dynesty_version,
                    n_walkers=n_walkers,
                    n_steps=n_steps,
                    seed=seed,
                    engine_version=engine_version,
                    nautilus_installed=nautilus_installed,
                    nautilus_version=nautilus_version,
                )
            if engine == "dsps":
                return run_dsps_upstream(
                    clean_pts=clean_pts,
                    data_kind=data_kind,
                    priors=priors,
                    sampler_req=sampler_req,
                    emcee_installed=emcee_installed,
                    emcee_version=emcee_version,
                    dynesty_installed=dynesty_installed,
                    dynesty_version=dynesty_version,
                    n_walkers=n_walkers,
                    n_steps=n_steps,
                    seed=seed,
                    engine_version=engine_version,
                    ssp_file=str(ssp_file) if ssp_file is not None else None,
                    allowed_roots=allowed_roots if isinstance(allowed_roots, list) else None,
                    nautilus_installed=nautilus_installed,
                    nautilus_version=nautilus_version,
                )
            if engine == "galapy":
                return run_galapy_upstream(
                    clean_pts=clean_pts,
                    data_kind=data_kind,
                    priors=priors,
                    sampler_req=sampler_req,
                    emcee_installed=emcee_installed,
                    emcee_version=emcee_version,
                    dynesty_installed=dynesty_installed,
                    dynesty_version=dynesty_version,
                    n_walkers=n_walkers,
                    n_steps=n_steps,
                    seed=seed,
                    engine_version=engine_version,
                    nautilus_installed=nautilus_installed,
                    nautilus_version=nautilus_version,
                )
        except MsaexpSamplingError as exc:
            upstream_skip_note = f" Upstream msaexp fit_redshift not run: {exc}."
            fallback_reason = str(exc)
        except UpstreamEngineUnavailableError as exc:
            upstream_skip_note = f" Upstream {engine} execution unavailable: {exc}."
            fallback_reason = str(exc)
    else:
        fallback_reason = f"Upstream package '{engine}' is not installed in this Python environment."

    if strict_upstream:
        return {
            "ok": False,
            "engine": engine,
            "engine_mode": "analytical_preview",
            "fallback_reason": fallback_reason,
            "error": fallback_reason,
        }

    # Explicit Analytical Preview fallback (never labelled upstream).
    engine_mode = "analytical_preview"

    waves = [p["wave_um"] for p in clean_pts]
    fluxes = [p["flux_ujy"] for p in clean_pts]
    errs = [p["err_ujy"] for p in clean_pts]

    param_order = ["z", "log_mstar", "av_mag", "log_age_gyr", "log_z_zsun"]
    bounds = [(priors[k][0], priors[k][1]) for k in param_order]

    def log_likelihood(theta: Sequence[float]) -> float:
        z, log_m, av, log_age, log_z = theta
        chi2 = 0.0
        for w, f_obs, e_obs in zip(waves, fluxes, errs):
            f_mod, _ = _eval_sed_flux_ujy(w, z, log_m, av, log_age, log_z, include_lines=True)
            diff = (f_obs - f_mod) / e_obs
            chi2 += diff * diff
        return -0.5 * chi2

    def log_prob(theta: Sequence[float]) -> float:
        for val, (lo, hi) in zip(theta, bounds):
            if not math.isfinite(val) or val < lo or val > hi:
                return -math.inf
        # Physical cosmology constraint: stellar age cannot exceed age of the Universe at z
        if (10.0 ** float(theta[3])) > _age_of_universe_gyr(float(theta[0])):
            return -math.inf
        return log_likelihood(theta)

    age_lo, age_hi = priors["log_age_gyr"]
    z_lo, z_hi = priors["z"]
    max_t_u_gyr = _age_of_universe_gyr(z_lo)
    min_age_gyr = 10.0 ** age_lo
    if min_age_gyr >= max_t_u_gyr:
        raise ValueError(
            f"No physical support in joint (z, log_age_gyr) prior: minimum stellar age "
            f"({min_age_gyr:.4g} Gyr) exceeds age of the Universe at z_min={z_lo:.3g} "
            f"({max_t_u_gyr:.4g} Gyr)."
        )

    # Restrict effective upper redshift to the region where t_universe(z) >= 10**age_lo
    if _age_of_universe_gyr(z_hi) >= min_age_gyr:
        z_eff_hi = z_hi
    else:
        lo_b, hi_b = z_lo, z_hi
        for _ in range(48):
            mid_b = 0.5 * (lo_b + hi_b)
            if _age_of_universe_gyr(mid_b) >= min_age_gyr:
                lo_b = mid_b
            else:
                hi_b = mid_b
        z_eff_hi = lo_b

    # Coarse grid search for redshift, stellar mass, and dust to avoid low-z/high-z Balmer-Lyman degeneracy
    z_grid = np.linspace(z_lo, z_eff_hi, 36)
    m_grid = np.linspace(priors["log_mstar"][0], priors["log_mstar"][1], 12)
    av_lo, av_hi = priors["av_mag"]
    av_grid = [
        av_lo + 0.12 * (av_hi - av_lo),
        av_lo + 0.45 * (av_hi - av_lo),
        av_lo + 0.80 * (av_hi - av_lo),
    ]
    met_mid = 0.5 * (priors["log_z_zsun"][0] + priors["log_z_zsun"][1])

    def _safe_age_for_z(zv: float) -> float:
        t_u_log = math.log10(max(_age_of_universe_gyr(zv), 1e-6))
        hi_eff = min(age_hi, t_u_log - 1e-4)
        if hi_eff < age_lo:
            return age_lo
        return 0.5 * (age_lo + hi_eff)

    z_mid = 0.5 * (z_lo + z_eff_hi)
    best_lp = -math.inf
    best_init = [
        z_mid,
        0.5 * (priors["log_mstar"][0] + priors["log_mstar"][1]),
        av_grid[0],
        _safe_age_for_z(z_mid),
        met_mid,
    ]
    for zv in z_grid:
        age_for_z = _safe_age_for_z(float(zv))
        for mv in m_grid:
            for avv in av_grid:
                cand = [float(zv), float(mv), float(avv), age_for_z, met_mid]
                lp_val = log_prob(cand)
                if lp_val > best_lp:
                    best_lp = lp_val
                    best_init = cand

    # Local Powell/Nelder-Mead refinement with scipy if available
    try:
        from scipy.optimize import minimize  # type: ignore[import-not-found]

        def _neg_log_prob_finite(x: Sequence[float]) -> float:
            val = log_prob(x)
            return 1e30 if not math.isfinite(val) else -val

        res = minimize(
            _neg_log_prob_finite,
            x0=np.array(best_init, dtype=float),
            method="Nelder-Mead",
            options={"maxiter": 180, "xatol": 1e-3, "fatol": 1e-2},
        )
        if res.success or -float(res.fun) > best_lp:
            cand = [
                float(np.clip(res.x[i], bounds[i][0] + 1e-5, bounds[i][1] - 1e-5))
                for i in range(len(bounds))
            ]
            max_age_log = math.log10(max(_age_of_universe_gyr(cand[0]), 1e-6)) - 1e-4
            cand[3] = min(cand[3], max_age_log)
            if cand[3] >= bounds[3][0] and log_prob(cand) > best_lp:
                best_init = cand
    except Exception:
        pass

    (
        samples,
        _logp_samples,
        best_logp,
        best_theta,
        log_evidence,
        sampler_used,
        sampler_version,
    ) = _run_posterior_sampler(
        log_likelihood,
        log_prob,
        priors,
        param_order,
        best_init,
        sampler_req,
        emcee_installed,
        emcee_version,
        dynesty_installed,
        dynesty_version,
        n_walkers,
        n_steps,
        seed,
        nautilus_installed=nautilus_installed,
        nautilus_version=nautilus_version,
    )

    samples_arr = np.array(samples, dtype=float)
    best_chi2 = -2.0 * best_logp
    dof = max(1, len(clean_pts) - len(param_order))
    reduced_chi2 = best_chi2 / dof
    bic = best_chi2 + len(param_order) * math.log(max(len(clean_pts), 2))

    # Derive SFR and M_UV from best-fit parameters
    z_best, log_m_best, av_best, log_age_best, log_z_best = best_theta
    age_yr = (10.0 ** log_age_best) * 1e9
    sfr_msun_yr = (10.0 ** log_m_best) / max(age_yr, 1e7) * 0.65
    f1500_ujy, _ = _eval_sed_flux_ujy(0.15 * (1.0 + z_best), z_best, log_m_best, av_best, log_age_best, log_z_best, include_lines=False)
    dl_pc = _luminosity_distance_mpc(z_best) * 1e6
    m_ab_uv = -2.5 * math.log10(max(f1500_ujy * 1e-6, 1e-30) / 3631.0)
    m_uv = m_ab_uv - 5.0 * (math.log10(max(dl_pc, 10.0)) - 1.0) + 2.5 * math.log10(1.0 + z_best)

    best_fit_dict = {
        "z": round(float(z_best), 4),
        "log_mstar": round(float(log_m_best), 4),
        "av_mag": round(float(av_best), 4),
        "log_age_gyr": round(float(log_age_best), 4),
        "log_z_zsun": round(float(log_z_best), 4),
        "sfr_msun_yr": round(float(sfr_msun_yr), 4),
        "m_uv": round(float(m_uv), 3),
    }

    # Build smooth SED curve spanning observed wavelength range
    w_min = max(0.25, min(waves) * 0.8)
    w_max = max(waves) * 1.15
    curve_waves = np.geomspace(w_min, w_max, 140)
    sed_curve: List[Dict[str, Any]] = []
    for w in curve_waves:
        f_tot, f_cont = _eval_sed_flux_ujy(float(w), *best_theta, include_lines=True)
        sed_curve.append(
            {
                "wave_um": round(float(w), 5),
                "model_ujy": round(float(f_tot), 6),
                "continuum_ujy": round(float(f_cont), 6),
            }
        )

    obs_residuals: List[Dict[str, Any]] = []
    for pt in clean_pts:
        f_mod, _ = _eval_sed_flux_ujy(pt["wave_um"], *best_theta, include_lines=True)
        resid_sigma = (pt["flux_ujy"] - f_mod) / pt["err_ujy"]
        obs_residuals.append(
            {
                "label": pt["label"],
                "wave_um": round(pt["wave_um"], 5),
                "obs_ujy": round(pt["flux_ujy"], 6),
                "err_ujy": round(pt["err_ujy"], 6),
                "model_ujy": round(float(f_mod), 6),
                "residual_sigma": round(float(resid_sigma), 4),
            }
        )

    param_meta = [
        ("z", "Redshift z", ""),
        ("log_mstar", "Stellar Mass log10(M*/Msun)", "dex"),
        ("av_mag", "Dust Attenuation Av", "mag"),
        ("log_age_gyr", "Stellar Age log10(Age/Gyr)", "dex"),
        ("log_z_zsun", "Metallicity log10(Z/Zsun)", "dex"),
    ]
    posterior_summary: List[Dict[str, Any]] = []
    for idx, (pname, label, unit) in enumerate(param_meta):
        col = samples_arr[:, idx]
        p16, p50, p84 = np.percentile(col, [16, 50, 84])
        posterior_summary.append(
            {
                "name": pname,
                "label": label,
                "unit": unit,
                "p16": round(float(p16), 4),
                "p50": round(float(p50), 4),
                "p84": round(float(p84), 4),
                "best_fit": round(float(best_theta[idx]), 4),
                "prior_min": round(float(priors[pname][0]), 4),
                "prior_max": round(float(priors[pname][1]), 4),
            }
        )

    corner_marginals = _build_corner_marginals(samples, param_order)

    if engine == "grizli":
        fallback_reason = fallback_reason or "grizli fits slitless grism beams (*.beams.fits), not broadband photometry."
        provenance_note = (
            "Analytical Preview fallback (not grizli): grizli fits slitless grism beams, not photometry, "
            f"so this run is HaloSight's analytical photometric SED preview with the {sampler_used} sampler. "
            "The exported grizli script is for real *.beams.fits files and was not executed."
        )
    elif force_analytical_preview:
        provenance_note = (
            f"Analytical Preview fallback (not {engine}): explicitly requested analytical preview "
            f"with {sampler_used} sampler and exported a reproducible {engine} Python script."
        )
    elif engine_installed:
        fallback_reason = fallback_reason or f"Upstream {engine} route not applicable for data_kind={data_kind}."
        provenance_note = (
            f"Analytical Preview fallback (not {engine}): {engine} ({engine_version}) is installed, "
            f"but upstream execution did not run for this request; executed HaloSight's analytical "
            f"SED/JWST preview with {sampler_used} sampler and exported a reproducible {engine} script."
        )
    else:
        provenance_note = (
            f"Analytical Preview fallback (not {engine}): upstream package '{engine}' is not installed "
            f"in this Python environment; executed HaloSight's analytical SED/JWST preview with "
            f"{sampler_used} sampler and exported a reproducible {engine} Python script."
        )
    provenance_note += upstream_skip_note
    if sampler_req in ("emcee", "dynesty", "nautilus") and sampler_used != sampler_req:
        # A managed env may lack the sampler the server's own interpreter has: say so.
        provenance_note += (
            f" Requested sampler '{sampler_req}' is not installed in this Python environment; "
            f"used {sampler_used} instead."
        )

    return {
        "engine": engine,
        "engine_mode": engine_mode,
        "engine_version": engine_version,
        "sampler_used": sampler_used,
        "sampler_version": sampler_version,
        "provenance_note": provenance_note,
        "fallback_reason": fallback_reason,
        "data_kind": data_kind,
        "n_points": len(clean_pts),
        "n_samples": len(samples),
        "chi2": round(float(best_chi2), 4),
        "reduced_chi2": round(float(reduced_chi2), 4),
        "dof": dof,
        "bic": round(float(bic), 4),
        "log_evidence": round(float(log_evidence), 4),
        "best_fit": best_fit_dict,
        "sed_curve": sed_curve,
        "obs_residuals": obs_residuals,
        "posterior_summary": posterior_summary,
        "corner_marginals": corner_marginals,
        "reproducible_script": _generate_reproducible_script(
            engine=engine,
            sampler=sampler_used,
            data_kind=data_kind,
            best_fit=best_fit_dict,
            priors=priors,
            n_walkers=n_walkers,
            n_steps=n_steps,
        ),
        "bibtex": _generate_bibtex(engine, sampler_used),
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="HaloSight Phase B5 Upstream JWST/SED Worker")
    parser.add_argument(
        "--mode",
        required=True,
        choices=("status", "load-photometry", "run"),
        help="Worker execution mode",
    )
    args = parser.parse_args(argv)

    real_stdout = sys.stdout
    try:
        with contextlib.redirect_stdout(sys.stderr):
            if args.mode == "status":
                result = handle_status()
            else:
                raw = sys.stdin.read().strip()
                payload = json.loads(raw) if raw else {}
                if not isinstance(payload, dict):
                    raise ValueError("Input JSON payload must be an object")
                if args.mode == "load-photometry":
                    result = handle_load_photometry(payload)
                else:
                    result = handle_run(payload)
        real_stdout.write(json.dumps(result, allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        sys.stderr.write(f"{exc}\n")
        sys.stderr.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
