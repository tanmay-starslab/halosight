#!/usr/bin/env python3
"""Bounded upload inspector and real upstream worker for Wave 3d toolkits.

Toolkits:
  - galpy      (managed env group: dyn  -> galpy, gala)
  - pyneb      (managed env group: cgm  -> pyneb)
  - linetools  (managed env group: cgm  -> linetools, specutils)
  - pynbody    (managed env group: cgm  -> pynbody, tangos)
  - trident-yt (managed env group: cgm  -> yt, trident)

Contract:
  - Never fabricates fake upstream outputs when the real upstream package is
    absent; returns ``engine_mode: "analytical_preview"`` and
    ``upstream_available: false`` with explicit package probe metadata.
  - Reads JSON payload from stdin, writes a single JSON object to stdout.
"""

from __future__ import annotations

import argparse
import csv
import importlib
import importlib.metadata
import importlib.util
import json
import math
import os
import sys
from pathlib import Path
from typing import Any

TOOLKIT_SPECS: dict[str, dict[str, Any]] = {
    "galpy": {
        "env_group": "dyn",
        "packages": [("galpy", "galpy"), ("gala", "gala")],
        "required": "galpy",
    },
    "pyneb": {
        "env_group": "cgm",
        "packages": [("pyneb", "PyNeb")],
        "required": "pyneb",
    },
    "linetools": {
        "env_group": "cgm",
        "packages": [("linetools", "linetools"), ("specutils", "specutils")],
        "required": "linetools",
    },
    "pynbody": {
        "env_group": "cgm",
        "packages": [("pynbody", "pynbody"), ("tangos", "tangos")],
        "required": "pynbody",
    },
    "trident-yt": {
        "env_group": "cgm",
        "packages": [("yt", "yt"), ("trident", "trident")],
        "required": "yt",
    },
}


def probe_package(import_name: str, dist_name: str) -> dict[str, Any]:
    """Check whether a package is importable (or installed by metadata for trident)."""
    version: str | None = None
    installed = False
    try:
        version = importlib.metadata.version(dist_name)
    except Exception:
        version = None

    if import_name == "trident":
        # Avoid triggering interactive ion-table download prompts during probe.
        spec = importlib.util.find_spec("trident")
        installed = spec is not None or version is not None
        return {"name": import_name, "installed": installed, "version": version}

    try:
        mod = importlib.import_module(import_name)
        installed = True
        if version is None:
            v = getattr(mod, "__version__", None)
            if isinstance(v, str):
                version = v
    except Exception:
        installed = False
    return {"name": import_name, "installed": installed, "version": version}


def probe_toolkit(toolkit: str) -> tuple[str | None, list[dict[str, Any]], bool]:
    spec = TOOLKIT_SPECS.get(toolkit)
    if not spec:
        return None, [], False
    probes = [probe_package(imp, dist) for imp, dist in spec["packages"]]
    req = spec["required"]
    available = any(p["name"] == req and p["installed"] for p in probes)
    return spec["env_group"], probes, available


def _safe_float(val: Any, default: float) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default


def _safe_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
        return max(lo, min(hi, n))
    except Exception:
        return default


def _read_tabular_rows(file_path: str, max_rows: int = 2048) -> tuple[list[str], list[dict[str, str]], str]:
    ext = Path(file_path).suffix.lower()
    if ext == ".json":
        with open(file_path, "r", encoding="utf-8", errors="replace") as fh:
            data = json.load(fh)
        if isinstance(data, list) and data and isinstance(data[0], dict):
            cols = list(data[0].keys())[:64]
            rows = [
                {k: str(r.get(k, "")) for k in cols}
                for r in data[:max_rows]
                if isinstance(r, dict)
            ]
            return cols, rows, "json"
        if isinstance(data, dict):
            cols = list(data.keys())[:64]
            rows = [{k: str(v)[:120] for k, v in list(data.items())[:64]}]
            return cols, rows, "json"
        return [], [], "json"

    with open(file_path, "r", encoding="utf-8", errors="replace") as fh:
        raw_lines = [ln.strip() for ln in fh if ln.strip() and not ln.lstrip().startswith("#")]
    if not raw_lines:
        return [], [], "csv"

    first_line = raw_lines[0]
    if "\t" in first_line:
        delim = "\t"
        fmt = "tsv"
    elif "," in first_line:
        delim = ","
        fmt = "csv"
    else:
        delim = " "
        fmt = "ascii"

    def split_line(line: str) -> list[str]:
        if delim == " ":
            return line.split()
        return next(csv.reader([line], delimiter=delim))

    header_tokens = [c.strip() for c in split_line(first_line)]
    has_header = any(not _is_number(tok) for tok in header_tokens)
    if has_header:
        cols = header_tokens
        data_lines = raw_lines[1:]
    else:
        cols = [f"col_{i}" for i in range(len(header_tokens))]
        data_lines = raw_lines

    rows: list[dict[str, str]] = []
    for line in data_lines[:max_rows]:
        cells = [c.strip() for c in split_line(line)]
        rows.append({cols[i]: (cells[i] if i < len(cells) else "") for i in range(len(cols))})
    return cols, rows, fmt


def _is_number(s: str) -> bool:
    try:
        float(s)
        return True
    except Exception:
        return False


def inspect_upload(payload: dict[str, Any]) -> dict[str, Any]:
    file_path = str(payload.get("file_path") or "")
    filename = str(payload.get("filename") or os.path.basename(file_path) or "upload")
    max_rows = _safe_int(payload.get("max_rows"), 8, 1, 32)
    byte_size = os.path.getsize(file_path) if os.path.isfile(file_path) else 0
    ext = Path(filename).suffix.lower()
    warnings: list[str] = []

    if ext in (".fits", ".fit"):
        try:
            from astropy.io import fits  # type: ignore

            with fits.open(file_path, memmap=False) as hdul:
                hdu_names = [f"{i}:{h.name or 'PRIMARY'}" for i, h in enumerate(hdul[:16])]
                header_cards: dict[str, str] = {}
                for key in list(hdul[0].header.keys())[:24]:
                    if key and key not in ("COMMENT", "HISTORY"):
                        header_cards[str(key)] = str(hdul[0].header[key])[:120]
                shape: list[int] | None = None
                columns: list[str] = []
                preview_rows: list[dict[str, str]] = []
                row_count = 0
                for hdu in hdul:
                    if getattr(hdu, "columns", None) is not None:
                        columns = [c.name for c in hdu.columns][:64]
                        data = hdu.data
                        row_count = len(data) if data is not None else 0
                        for row in (data[:max_rows] if data is not None else []):
                            preview_rows.append({c: str(row[c])[:80] for c in columns})
                        break
                    if getattr(hdu, "data", None) is not None and shape is None:
                        shape = [int(d) for d in hdu.data.shape]
                return {
                    "format": "fits",
                    "filename": filename,
                    "byte_size": byte_size,
                    "columns": columns,
                    "row_count": row_count,
                    "shape": shape,
                    "hdu_names": hdu_names,
                    "header_cards": header_cards,
                    "preview_rows": preview_rows,
                    "warnings": warnings,
                }
        except Exception as exc:
            warnings.append(f"FITS inspection via astropy failed ({exc}); returning raw metadata.")
            return {
                "format": "fits",
                "filename": filename,
                "byte_size": byte_size,
                "columns": [],
                "row_count": 0,
                "preview_rows": [],
                "warnings": warnings,
            }

    if ext in (".hdf5", ".h5"):
        try:
            import h5py  # type: ignore

            groups: list[str] = []
            columns: list[str] = []
            shape = None
            row_count = 0
            with h5py.File(file_path, "r") as hf:
                for k in list(hf.keys())[:32]:
                    groups.append(str(k))
                    obj = hf[k]
                    if isinstance(obj, h5py.Dataset):
                        if shape is None:
                            shape = [int(d) for d in obj.shape]
                        if obj.shape:
                            row_count = max(row_count, int(obj.shape[0]))
                    elif isinstance(obj, h5py.Group):
                        for sub in list(obj.keys())[:16]:
                            columns.append(f"{k}/{sub}")
            return {
                "format": "hdf5",
                "filename": filename,
                "byte_size": byte_size,
                "columns": columns[:64],
                "row_count": row_count,
                "shape": shape,
                "hdf5_groups": groups,
                "preview_rows": [],
                "warnings": warnings,
            }
        except Exception as exc:
            warnings.append(f"HDF5 inspection via h5py failed ({exc}); returning raw metadata.")
            return {
                "format": "hdf5",
                "filename": filename,
                "byte_size": byte_size,
                "columns": [],
                "row_count": 0,
                "preview_rows": [],
                "warnings": warnings,
            }

    if ext in (".csv", ".tsv", ".txt", ".dat", ".ecsv", ".json"):
        cols, rows, fmt = _read_tabular_rows(file_path, max_rows=max_rows)
        # Re-count total rows cleanly for CSV/TSV/ASCII
        total_rows = len(rows)
        if fmt != "json":
            with open(file_path, "r", encoding="utf-8", errors="replace") as fh:
                n_nonempty = sum(1 for ln in fh if ln.strip() and not ln.lstrip().startswith("#"))
            total_rows = max(0, n_nonempty - 1) if cols and not cols[0].startswith("col_") else n_nonempty
        return {
            "format": fmt,
            "filename": filename,
            "byte_size": byte_size,
            "columns": cols,
            "row_count": total_rows,
            "preview_rows": rows[:max_rows],
            "warnings": warnings,
        }

    return {
        "format": ext.lstrip(".") or "binary",
        "filename": filename,
        "byte_size": byte_size,
        "columns": [],
        "row_count": 0,
        "preview_rows": [],
        "warnings": [f"Binary snapshot format ({ext or 'unknown'}) staged for upstream reader."],
    }


def _find_col(cols: list[str], candidates: list[str]) -> str | None:
    lower_map = {c.lower().strip(): c for c in cols}
    for cand in candidates:
        if cand in lower_map:
            return lower_map[cand]
    return None


def _load_uploaded_table(file_path: str, max_rows: int = 2048) -> tuple[list[str], list[dict[str, str]], str]:
    """Load rows from CSV/TSV/ECSV/JSON or FITS table if astropy is available."""
    ext = Path(file_path).suffix.lower()
    if ext in (".fits", ".fit"):
        try:
            from astropy.table import Table  # type: ignore

            tbl = Table.read(file_path)
            cols = [str(c) for c in tbl.colnames][:64]
            rows: list[dict[str, str]] = []
            for r in tbl[:max_rows]:
                rows.append({c: str(r[c]) for c in cols})
            return cols, rows, "fits"
        except Exception:
            return [], [], "fits"
    return _read_tabular_rows(file_path, max_rows=max_rows)


def _run_galpy(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import numpy as np  # type: ignore
    from galpy.orbit import Orbit  # type: ignore
    from galpy.potential import DehnenBarPotential, MWPotential2014, vcirc  # type: ignore

    ro = _safe_float(params.get("ro_kpc"), 8.0)
    vo = _safe_float(params.get("vo_kms"), 220.0)
    t_max_gyr = max(0.05, min(10.0, _safe_float(params.get("t_max_gyr"), 1.0)))
    n_steps = _safe_int(params.get("n_steps"), 256, 32, 2000)
    include_bar = bool(params.get("include_bar", False))
    bar_omega = _safe_float(params.get("bar_omega_kms_kpc"), 41.0)

    ic = params.get("ic") if isinstance(params.get("ic"), dict) else {}
    r_kpc = _safe_float(ic.get("r_kpc", params.get("r_kpc")), 8.2)
    vr_kms = _safe_float(ic.get("vr_kms", params.get("vr_kms")), -11.1)
    vt_kms = _safe_float(ic.get("vt_kms", params.get("vt_kms")), 232.24)
    z_kpc = _safe_float(ic.get("z_kpc", params.get("z_kpc")), 0.025)
    vz_kms = _safe_float(ic.get("vz_kms", params.get("vz_kms")), 7.25)
    phi_deg = _safe_float(ic.get("phi_deg", params.get("phi_deg")), 0.0)

    if ic.get("x_kpc") is not None and ic.get("y_kpc") is not None and ic.get("r_kpc") is None:
        xk = _safe_float(ic.get("x_kpc"), -8.2)
        yk = _safe_float(ic.get("y_kpc"), 0.0)
        vxk = _safe_float(ic.get("vx_kms"), 0.0)
        vyk = _safe_float(ic.get("vy_kms"), 232.24)
        rk = max(0.1, math.hypot(xk, yk))
        r_kpc = rk
        phi_deg = math.degrees(math.atan2(yk, xk))
        vr_kms = (xk * vxk + yk * vyk) / rk
        vt_kms = (xk * vyk - yk * vxk) / rk

    uploaded_orbits = 0
    source = "parameters"
    if file_path and os.path.isfile(file_path):
        cols, rows, _ = _load_uploaded_table(file_path, max_rows=32)
        if rows:
            row0 = rows[0]
            c_r = _find_col(cols, ["r_kpc", "r", "r_gal"])
            c_vr = _find_col(cols, ["vr_kms", "vr", "v_r"])
            c_vt = _find_col(cols, ["vt_kms", "vt", "v_t", "vphi", "v_phi"])
            c_z = _find_col(cols, ["z_kpc", "z"])
            c_vz = _find_col(cols, ["vz_kms", "vz", "v_z"])
            c_phi = _find_col(cols, ["phi_deg", "phi"])
            c_x = _find_col(cols, ["x_kpc", "x"])
            c_y = _find_col(cols, ["y_kpc", "y"])
            c_vx = _find_col(cols, ["vx_kms", "vx"])
            c_vy = _find_col(cols, ["vy_kms", "vy"])

            if c_r:
                r_kpc = max(0.1, _safe_float(row0.get(c_r), r_kpc))
                if c_vr:
                    vr_kms = _safe_float(row0.get(c_vr), vr_kms)
                if c_vt:
                    vt_kms = _safe_float(row0.get(c_vt), vt_kms)
                if c_phi:
                    phi_deg = _safe_float(row0.get(c_phi), phi_deg)
            elif c_x and c_y:
                xk = _safe_float(row0.get(c_x), -8.2)
                yk = _safe_float(row0.get(c_y), 0.0)
                vxk = _safe_float(row0.get(c_vx), 0.0) if c_vx else 0.0
                vyk = _safe_float(row0.get(c_vy), 220.0) if c_vy else 220.0
                rk = max(0.1, math.hypot(xk, yk))
                r_kpc = rk
                phi_deg = math.degrees(math.atan2(yk, xk))
                vr_kms = (xk * vxk + yk * vyk) / rk
                vt_kms = (xk * vyk - yk * vxk) / rk
            if c_z:
                z_kpc = _safe_float(row0.get(c_z), z_kpc)
            if c_vz:
                vz_kms = _safe_float(row0.get(c_vz), vz_kms)
            uploaded_orbits = len(rows)
            source = "uploaded_table"

    pot: Any = MWPotential2014
    pot_label = "MWPotential2014"
    if include_bar:
        # Bar pattern speed in galpy natural units: omegab = bar_omega / (vo / ro)
        omegab_nat = bar_omega / (vo / ro)
        pot = [*MWPotential2014, DehnenBarPotential(omegab=omegab_nat)]
        pot_label = f"MWPotential2014+DehnenBar({bar_omega:.1f} km/s/kpc)"

    o = Orbit(
        [r_kpc / ro, vr_kms / vo, vt_kms / vo, z_kpc / ro, vz_kms / vo, math.radians(phi_deg)],
        ro=ro,
        vo=vo,
    )
    # 1 Gyr in galpy natural time units (ro / vo)
    t_unit_gyr = (ro * 3.08567758e16) / (vo * 3.15576e16)
    ts = np.linspace(0.0, t_max_gyr / t_unit_gyr, n_steps)
    o.integrate(ts, pot)

    r_arr = np.asarray(o.R(ts, use_physical=True), dtype=float)
    z_arr = np.asarray(o.z(ts, use_physical=True), dtype=float)
    x_arr = np.asarray(o.x(ts, use_physical=True), dtype=float)
    y_arr = np.asarray(o.y(ts, use_physical=True), dtype=float)
    r_peri = float(np.min(r_arr))
    r_apo = float(np.max(r_arr))
    z_max = float(np.max(np.abs(z_arr)))
    ecc = (r_apo - r_peri) / (r_apo + r_peri) if (r_apo + r_peri) > 0 else 0.0
    energy = float(o.E(pot=pot, use_physical=True))
    lz = float(o.Lz(use_physical=True))
    vc_r0 = float(vcirc(MWPotential2014, r_kpc / ro, ro=ro, vo=vo, use_physical=True))

    gala_probe = probe_package("gala", "gala")
    sample_idx = np.linspace(0, n_steps - 1, min(32, n_steps), dtype=int)
    orbit_samples = [
        {
            "t_gyr": round(float(ts[i] * t_unit_gyr), 5),
            "x_kpc": round(float(x_arr[i]), 5),
            "y_kpc": round(float(y_arr[i]), 5),
            "r_kpc": round(float(r_arr[i]), 5),
            "z_kpc": round(float(z_arr[i]), 5),
        }
        for i in sample_idx
    ]
    return {
        "engine": "galpy+gala" if gala_probe["installed"] else "galpy",
        "potential": pot_label,
        "input_source": source,
        "uploaded_rows": uploaded_orbits,
        "r_peri_kpc": round(r_peri, 4),
        "r_apo_kpc": round(r_apo, 4),
        "z_max_kpc": round(z_max, 4),
        "eccentricity": round(ecc, 5),
        "energy_kms2": round(energy, 3),
        "lz_kpc_kms": round(lz, 3),
        "vcirc_at_r0_kms": round(vc_r0, 3),
        "orbit_samples": orbit_samples,
    }


def _run_pyneb(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import pyneb as pn  # type: ignore

    o3_ratio = _safe_float(params.get("o3_4363_5007"), 0.0085)
    s2_ratio = _safe_float(params.get("s2_6731_6716"), 0.85)
    n2_ratio = _safe_float(params.get("ratio_n2_5755_6584"), 0.015)
    o2_ratio = _safe_float(params.get("ratio_o2_3729_3726"), 1.0)
    temp_diag_id = str(params.get("primary_temp_diag") or "oiii4363_5007")
    dens_diag_id = str(params.get("primary_density_diag") or "sii6716_6731")
    source = "parameters"
    uploaded_rows = 0

    if file_path and os.path.isfile(file_path):
        cols, rows, _ = _load_uploaded_table(file_path, max_rows=64)
        if rows:
            uploaded_rows = len(rows)
            source = "uploaded_table"
            c_o3 = _find_col(cols, ["o3_4363_5007", "oiii_4363_5007", "r_o3", "o3_ratio"])
            c_s2 = _find_col(cols, ["s2_6731_6716", "sii_6731_6716", "r_s2", "s2_ratio"])
            c_s2_inv = _find_col(cols, ["s2_6716_6731", "sii_6716_6731"])
            c_n2 = _find_col(cols, ["n2_5755_6584", "nii_5755_6584", "ratio_n2_5755_6584"])
            c_o2 = _find_col(cols, ["o2_3729_3726", "oii_3729_3726", "ratio_o2_3729_3726"])
            if c_o3:
                o3_ratio = max(1e-5, _safe_float(rows[0].get(c_o3), o3_ratio))
            if c_s2:
                s2_ratio = max(0.3, _safe_float(rows[0].get(c_s2), s2_ratio))
            elif c_s2_inv:
                inv = max(0.3, _safe_float(rows[0].get(c_s2_inv), 1.18))
                s2_ratio = 1.0 / inv
            if c_n2:
                n2_ratio = max(1e-5, _safe_float(rows[0].get(c_n2), n2_ratio))
            if c_o2:
                o2_ratio = max(0.2, _safe_float(rows[0].get(c_o2), o2_ratio))

    t_diag_name = "[NII] 5755/6584" if temp_diag_id == "nii5755_6584" else "[OIII] 4363/5007"
    t_val = n2_ratio if temp_diag_id == "nii5755_6584" else o3_ratio
    d_diag_name = "[OII] 3729/3726" if dens_diag_id == "oii3729_3726" else "[SII] 6731/6716"
    d_val = o2_ratio if dens_diag_id == "oii3729_3726" else s2_ratio

    diags = pn.Diagnostics()
    tem, den = diags.getCrossTemDen(t_diag_name, d_diag_name, t_val, d_val)
    tem_f = _safe_float(tem, 10000.0)
    den_f = _safe_float(den, 100.0)

    o3 = pn.Atom("O", 3)
    s2 = pn.Atom("S", 2)
    em_5007 = float(o3.getEmissivity(tem=tem_f, den=den_f, wave=5007))
    em_4363 = float(o3.getEmissivity(tem=tem_f, den=den_f, wave=4363))
    em_6716 = float(s2.getEmissivity(tem=tem_f, den=den_f, wave=6716))
    em_6731 = float(s2.getEmissivity(tem=tem_f, den=den_f, wave=6731))

    return {
        "engine": "pyneb",
        "input_source": source,
        "uploaded_rows": uploaded_rows,
        "temp_diagnostic": t_diag_name,
        "dens_diagnostic": d_diag_name,
        "o3_4363_5007_in": round(o3_ratio, 6),
        "s2_6731_6716_in": round(s2_ratio, 6),
        "te_k": round(tem_f, 2),
        "ne_cm3": round(den_f, 3),
        "emissivity_oiii_5007": em_5007,
        "emissivity_oiii_4363": em_4363,
        "emissivity_sii_6716": em_6716,
        "emissivity_sii_6731": em_6731,
    }


def _run_linetools(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import astropy.units as u  # type: ignore
    import numpy as np  # type: ignore
    from linetools.spectra.xspectrum1d import XSpectrum1D  # type: ignore
    from linetools.spectralline import AbsLine  # type: ignore

    z_abs = _safe_float(params.get("z_abs", params.get("redshift")), 0.25)
    v_min = _safe_float(params.get("v_min_kms", params.get("vmin")), -150.0)
    v_max = _safe_float(params.get("v_max_kms", params.get("vmax")), 150.0)
    wrest = _safe_float(params.get("wrest_angstrom"), 1215.6701)

    source = "synthetic_line_test"
    wave_arr = None
    flux_arr = None
    sig_arr = None
    spec = None

    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".fits", ".fit"):
            try:
                spec = XSpectrum1D.from_file(file_path)
                source = "uploaded_fits"
            except Exception:
                cols, rows, _ = _load_uploaded_table(file_path, max_rows=20000)
                c_w = _find_col(cols, ["wavelength", "wave", "lambda", "wave_angstrom", "lam"])
                c_f = _find_col(cols, ["flux", "norm_flux", "flam", "intensity"])
                c_s = _find_col(cols, ["sigma", "err", "error", "flux_err", "sig"])
                if c_w and c_f and len(rows) >= 5:
                    wave_arr = np.array([_safe_float(r.get(c_w), float("nan")) for r in rows], dtype=float)
                    flux_arr = np.array([_safe_float(r.get(c_f), float("nan")) for r in rows], dtype=float)
                    sig_arr = (
                        np.array([_safe_float(r.get(c_s), 0.05) for r in rows], dtype=float)
                        if c_s
                        else np.full_like(flux_arr, 0.05)
                    )
                    mask = np.isfinite(wave_arr) & np.isfinite(flux_arr) & np.isfinite(sig_arr)
                    wave_arr, flux_arr, sig_arr = wave_arr[mask], flux_arr[mask], np.maximum(sig_arr[mask], 1e-4)
                    spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))
                    source = "uploaded_fits_table"
        else:
            cols, rows, _ = _read_tabular_rows(file_path, max_rows=20000)
            c_w = _find_col(cols, ["wavelength", "wave", "lambda", "wave_angstrom", "lam"])
            c_f = _find_col(cols, ["flux", "norm_flux", "flam", "intensity"])
            c_s = _find_col(cols, ["sigma", "err", "error", "flux_err", "sig"])
            if c_w and c_f and len(rows) >= 5:
                wave_arr = np.array([_safe_float(r.get(c_w), float("nan")) for r in rows], dtype=float)
                flux_arr = np.array([_safe_float(r.get(c_f), float("nan")) for r in rows], dtype=float)
                if c_s:
                    sig_arr = np.array([_safe_float(r.get(c_s), 0.05) for r in rows], dtype=float)
                else:
                    sig_arr = np.full_like(flux_arr, 0.05)
                mask = np.isfinite(wave_arr) & np.isfinite(flux_arr) & np.isfinite(sig_arr)
                wave_arr, flux_arr, sig_arr = wave_arr[mask], flux_arr[mask], np.maximum(sig_arr[mask], 1e-4)
                spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))
                source = "uploaded_table"

    if spec is None:
        wobs = wrest * (1.0 + z_abs)
        wave_arr = np.linspace(wobs - 15.0, wobs + 15.0, 601)
        vel = 299792.458 * (wave_arr / wobs - 1.0)
        tau = 1.2 * np.exp(-0.5 * (vel / 35.0) ** 2)
        flux_arr = np.exp(-tau)
        sig_arr = np.full_like(flux_arr, 0.03)
        spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))

    abslin = AbsLine(wrest * u.AA, z=z_abs)
    abslin.analy["spec"] = spec
    abslin.limits.set([v_min, v_max] * u.km / u.s)
    abslin.measure_restew()
    abslin.measure_aodm()

    ew = float(abslin.attrib["EW"].to(u.AA).value)
    sig_ew = float(abslin.attrib["sig_EW"].to(u.AA).value)
    log_n = float(abslin.attrib["logN"])
    sig_log_n = float(abslin.attrib["sig_logN"])

    return {
        "engine": "linetools",
        "input_source": source,
        "transition": str(abslin.name),
        "wrest_angstrom": round(float(abslin.wrest.to(u.AA).value), 4),
        "z_abs": round(z_abs, 6),
        "v_window_kms": [v_min, v_max],
        "rest_ew_angstrom": round(ew, 5),
        "rest_ew_err_angstrom": round(sig_ew, 5),
        "log_n_aodm": round(log_n, 4) if math.isfinite(log_n) else None,
        "log_n_err": round(sig_log_n, 4) if math.isfinite(sig_log_n) else None,
        "n_pixels": int(len(spec.wavelength)),
    }


def _run_pynbody(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import numpy as np  # type: ignore
    import pynbody  # type: ignore

    align_mode = str(params.get("alignment") or "face_on")
    n_bins = _safe_int(params.get("n_bins"), 16, 6, 48)
    source = "generated_simsnap"
    snap = None
    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".hdf5", ".h5", ".std", ".bin", ".00000", ".tipsy"):
            snap = pynbody.load(file_path)
            snap.physical_units()
            source = "uploaded_snapshot"
        else:
            cols, rows, _ = _read_tabular_rows(file_path, max_rows=50000)
            c_x = _find_col(cols, ["x", "x_kpc"])
            c_y = _find_col(cols, ["y", "y_kpc"])
            c_z = _find_col(cols, ["z", "z_kpc"])
            c_m = _find_col(cols, ["mass", "m", "mass_msun"])
            if c_x and c_y and c_z and len(rows) >= 16:
                snap = pynbody.new(dm=len(rows))
                snap["pos"] = np.column_stack(
                    [
                        [_safe_float(r.get(c_x), 0.0) for r in rows],
                        [_safe_float(r.get(c_y), 0.0) for r in rows],
                        [_safe_float(r.get(c_z), 0.0) for r in rows],
                    ]
                )
                snap["pos"].units = "kpc"
                masses = [_safe_float(r.get(c_m), 1e7) for r in rows] if c_m else [1e7] * len(rows)
                snap["mass"] = np.asarray(masses, dtype=float)
                snap["mass"].units = "Msol"
                source = "uploaded_table"

    if snap is None:
        n_part = _safe_int(params.get("n_particles"), 2000, 128, 20000)
        r_vir = _safe_float(params.get("r200_kpc", params.get("rvir_kpc")), 200.0)
        log_m = _safe_float(params.get("log10_m200", params.get("log_mhalo")), 12.0)
        rng = np.random.default_rng(42)
        radii = r_vir * (rng.uniform(0.02, 1.0, size=n_part) ** 1.5)
        cos_t = rng.uniform(-1.0, 1.0, size=n_part)
        sin_t = np.sqrt(1.0 - cos_t ** 2)
        phi = rng.uniform(0.0, 2.0 * math.pi, size=n_part)
        snap = pynbody.new(dm=n_part)
        snap["pos"] = np.column_stack([radii * sin_t * np.cos(phi), radii * sin_t * np.sin(phi), radii * cos_t])
        snap["pos"].units = "kpc"
        snap["mass"] = np.full(n_part, (10.0 ** log_m) / n_part, dtype=float)
        snap["mass"].units = "Msol"

    prof = pynbody.analysis.profile.Profile(snap, ndim=3, type="log", nbins=n_bins)
    r_bins = [round(float(x), 4) for x in prof["rbins"].in_units("kpc")]
    dens = [float(x) for x in prof["density"].in_units("Msol kpc**-3")]
    mass_enc = [float(x) for x in prof["mass_enc"].in_units("Msol")]

    return {
        "engine": "pynbody",
        "alignment": align_mode,
        "input_source": source,
        "n_particles": int(len(snap)),
        "families": [str(f.name) for f in snap.families()],
        "total_mass_msun": float(np.sum(snap["mass"].in_units("Msol"))),
        "profile_bins": [
            {"r_kpc": r_bins[i], "density_msun_kpc3": dens[i], "mass_enc_msun": mass_enc[i]}
            for i in range(len(r_bins))
        ],
    }


def _run_trident_yt(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import numpy as np  # type: ignore
    import yt  # type: ignore

    yt.set_log_level(40)
    source = "yt_uniform_grid"
    ds = None
    ray_start = params.get("ray_start")
    ray_end = params.get("ray_end")
    uploaded_rows = 0

    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".hdf5", ".h5"):
            ds = yt.load(file_path)
            source = "uploaded_hdf5_dataset"
        else:
            cols, rows, _ = _load_uploaded_table(file_path, max_rows=4096)
            c_dens = _find_col(cols, ["density", "rho", "rho_g_cm3", "n_h_cm3", "nh"])
            c_temp = _find_col(cols, ["temperature", "temp", "t_k", "temp_k"])
            if c_dens and len(rows) >= 2:
                uploaded_rows = len(rows)
                n_cells = len(rows)
                dens_vals = np.array([max(1e-32, _safe_float(r.get(c_dens), 1e-27)) for r in rows], dtype=float)
                if "nh" in c_dens.lower():
                    dens_vals = dens_vals * 1.6726219e-24
                temp_vals = (
                    np.array([max(10.0, _safe_float(r.get(c_temp), 1e5)) for r in rows], dtype=float)
                    if c_temp
                    else np.full(n_cells, 10.0 ** _safe_float(params.get("log_t_k"), 5.5))
                )
                dens_3d = np.broadcast_to(dens_vals[:, None, None], (n_cells, 2, 2)).copy()
                temp_3d = np.broadcast_to(temp_vals[:, None, None], (n_cells, 2, 2)).copy()
                box_kpc = _safe_float(params.get("box_kpc"), 300.0)
                bbox = np.array([[-0.5 * box_kpc, 0.5 * box_kpc], [-5.0, 5.0], [-5.0, 5.0]])
                ds = yt.load_uniform_grid(
                    {"density": (dens_3d, "g/cm**3"), "temperature": (temp_3d, "K")},
                    dens_3d.shape,
                    length_unit="kpc",
                    bbox=bbox,
                )
                source = "uploaded_sightline_table"

    if ds is None:
        n_grid = 24
        box_kpc = _safe_float(params.get("box_kpc"), 300.0)
        log_nh = _safe_float(params.get("log_nh_cm3"), -3.5)
        log_t = _safe_float(params.get("log_t_k"), 5.5)
        grid = np.linspace(-0.5, 0.5, n_grid)
        xx, yy, zz = np.meshgrid(grid, grid, grid, indexing="ij")
        rr = np.sqrt(xx ** 2 + yy ** 2 + zz ** 2) + 0.05
        dens_g_cm3 = (10.0 ** log_nh) * 1.6726219e-24 / (rr ** 1.5)
        temp_k = np.full_like(dens_g_cm3, 10.0 ** log_t)
        data = {
            "density": (dens_g_cm3, "g/cm**3"),
            "temperature": (temp_k, "K"),
        }
        bbox = np.array([[-0.5 * box_kpc, 0.5 * box_kpc]] * 3)
        ds = yt.load_uniform_grid(data, dens_g_cm3.shape, length_unit="kpc", bbox=bbox)

    if source == "uploaded_sightline_table":
        left = ds.domain_left_edge
        width = ds.domain_width
        p0 = left + np.array([0.01, 0.5, 0.5]) * width
        p1 = left + np.array([0.99, 0.5, 0.5]) * width
        ray = ds.ray(p0, p1)
    elif (
        isinstance(ray_start, list)
        and isinstance(ray_end, list)
        and len(ray_start) == 3
        and len(ray_end) == 3
    ):
        left = ds.domain_left_edge
        width = ds.domain_width
        p0 = left + np.array([max(0.0, min(1.0, _safe_float(v, 0.1))) for v in ray_start]) * width
        p1 = left + np.array([max(0.0, min(1.0, _safe_float(v, 0.9))) for v in ray_end]) * width
        ray = ds.ray(p0, p1)
    else:
        ray = ds.ray(ds.domain_left_edge, ds.domain_right_edge)

    if ("gas", "dl") in ds.derived_field_list:
        dl_cm = np.asarray(ray[("gas", "dl")].in_units("cm"), dtype=float)
    else:
        try:
            ray_len_cm = float(np.linalg.norm((ray.end_point - ray.start_point).in_units("cm").value))
            dl_cm = np.asarray(ray["dts"], dtype=float) * ray_len_cm
        except Exception:
            dl_cm = None
    dens = np.asarray(ray[("gas", "density")].in_units("g/cm**3"), dtype=float) if ("gas", "density") in ds.derived_field_list else None
    temp = np.asarray(ray[("gas", "temperature")].in_units("K"), dtype=float) if ("gas", "temperature") in ds.derived_field_list else None

    mean_temp = float(np.mean(temp)) if temp is not None and len(temp) > 0 else None
    col_dens = (
        float(np.sum((dens / 1.6726219e-24) * dl_cm))
        if (dens is not None and dl_cm is not None and len(dens) > 0)
        else None
    )
    ray_len_kpc = float(np.linalg.norm((ray.end_point - ray.start_point).in_units("kpc").value))
    try:
        ray_n_cells = int(len(ray["t"]))
    except Exception:
        ray_n_cells = int(len(dens)) if dens is not None else 0
    trident_probe = probe_package("trident", "trident")

    return {
        "engine": "yt+trident" if trident_probe["installed"] else "yt",
        "input_source": source,
        "uploaded_rows": uploaded_rows,
        "yt_version": getattr(yt, "__version__", None),
        "trident_installed": trident_probe["installed"],
        "trident_version": trident_probe["version"],
        "domain_dimensions": [int(d) for d in ds.domain_dimensions],
        "ray_n_cells": ray_n_cells,
        "ray_length_kpc": round(ray_len_kpc, 3),
        "mean_temperature_k": round(mean_temp, 2) if mean_temp is not None else None,
        "log10_h_col_dens_cm2": round(math.log10(col_dens), 4) if (col_dens is not None and col_dens > 0) else None,
    }


RUNNERS = {
    "galpy": _run_galpy,
    "pyneb": _run_pyneb,
    "linetools": _run_linetools,
    "pynbody": _run_pynbody,
    "trident-yt": _run_trident_yt,
}


def run_upstream(toolkit: str, payload: dict[str, Any]) -> dict[str, Any]:
    env_group, probes, available = probe_toolkit(toolkit)
    if not available:
        req = TOOLKIT_SPECS[toolkit]["required"]
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": env_group,
            "packages": probes,
            "warnings": [
                f"Upstream package '{req}' is not installed in the active Python environment. "
                f"Install the managed '{env_group}' uv environment to run real upstream execution."
            ],
            "result": None,
        }

    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    file_path = payload.get("file_path")
    file_path_str = str(file_path) if isinstance(file_path, str) and file_path else None

    try:
        res = RUNNERS[toolkit](params, file_path_str)
        return {
            "engine_mode": "upstream",
            "upstream_available": True,
            "env_group": env_group,
            "packages": probes,
            "warnings": [],
            "result": res,
        }
    except Exception as exc:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": env_group,
            "packages": probes,
            "warnings": [f"Upstream {toolkit} execution failed: {exc}"],
            "result": None,
        }


def main() -> int:
    parser = argparse.ArgumentParser(description="HaloSight Wave 3d upstream worker")
    parser.add_argument("--mode", choices=["inspect", "run", "probe"], required=True)
    parser.add_argument("--toolkit", choices=sorted(TOOLKIT_SPECS.keys()), required=True)
    args = parser.parse_args()

    raw = sys.stdin.read().strip()
    payload = json.loads(raw) if raw else {}
    if not isinstance(payload, dict):
        payload = {}

    if args.mode == "probe":
        env_group, probes, available = probe_toolkit(args.toolkit)
        out = {
            "toolkit": args.toolkit,
            "env_group": env_group,
            "upstream_available": available,
            "packages": probes,
        }
    elif args.mode == "inspect":
        out = inspect_upload(payload)
    else:
        out = run_upstream(args.toolkit, payload)

    sys.stdout.write(json.dumps(out))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
