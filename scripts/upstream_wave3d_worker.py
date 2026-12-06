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
import contextlib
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
        with contextlib.redirect_stdout(sys.stderr):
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


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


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
            # Support columnar JSON spectrum objects (e.g. HaloSight ObservedSpectrum1D or
            # {"spectrum": {"wavelength_obs_a": [...], "flux": [...], "error": [...]}})
            source_obj = data.get("spectrum") if isinstance(data.get("spectrum"), dict) else data
            list_cols = [
                k for k, v in list(source_obj.items())[:64]
                if isinstance(v, list) and len(v) >= 2 and not isinstance(v[0], (dict, list))
            ]
            if len(list_cols) >= 2:
                n_rows = min(min(len(source_obj[k]) for k in list_cols), max_rows)
                rows = [
                    {k: str(source_obj[k][i]) for k in list_cols}
                    for i in range(n_rows)
                ]
                return list_cols, rows, "json"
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


def _cartesian_to_cylindrical_ic(
    xk: float, yk: float, vxk: float, vyk: float
) -> tuple[float, float, float, float]:
    """Convert Galactocentric Cartesian (x, y, vx, vy) to cylindrical (R, phi_deg, vR, vT).

    Preserves transverse velocity on the R=0 polar axis by aligning azimuth with (vx, vy).
    """
    r_raw = math.hypot(xk, yk)
    if r_raw <= 1e-6:
        rk = 1e-4
        phi_deg = math.degrees(math.atan2(vyk, vxk)) if (vxk != 0.0 or vyk != 0.0) else 0.0
        vr_kms = math.hypot(vxk, vyk)
        vt_kms = 0.0
    else:
        rk = r_raw
        phi_deg = math.degrees(math.atan2(yk, xk))
        vr_kms = (xk * vxk + yk * vyk) / r_raw
        vt_kms = (xk * vyk - yk * vxk) / r_raw
    return rk, phi_deg, vr_kms, vt_kms


def _run_galpy(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import numpy as np  # type: ignore
    from galpy.orbit import Orbit  # type: ignore
    from galpy.potential import DehnenBarPotential, MWPotential2014, vcirc  # type: ignore

    ro = _safe_float(params.get("ro_kpc"), 8.0)
    vo = _safe_float(params.get("vo_kms"), 220.0)
    t_max_gyr = max(0.05, min(10.0, _safe_float(params.get("t_max_gyr"), 1.0)))
    n_steps = _safe_int(params.get("n_steps"), 256, 32, 2000)
    pot_cfg = params.get("potential") if isinstance(params.get("potential"), dict) else {}
    include_bar = bool(pot_cfg.get("include_bar", params.get("include_bar", False)))
    bar_omega = _safe_float(
        pot_cfg.get("bar_pattern_speed_kms_kpc", params.get("bar_omega_kms_kpc")),
        41.0,
    )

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
        r_kpc, phi_deg, vr_kms, vt_kms = _cartesian_to_cylindrical_ic(xk, yk, vxk, vyk)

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
                r_kpc = max(1e-4, _safe_float(row0.get(c_r), r_kpc))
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
                r_kpc, phi_deg, vr_kms, vt_kms = _cartesian_to_cylindrical_ic(xk, yk, vxk, vyk)
            if c_z:
                z_kpc = _safe_float(row0.get(c_z), z_kpc)
            if c_vz:
                vz_kms = _safe_float(row0.get(c_vz), vz_kms)
            uploaded_orbits = len(rows)
            source = "uploaded_table"

    pot: Any = MWPotential2014
    axi_pot: Any = MWPotential2014
    pot_label = "MWPotential2014"
    if pot_cfg:
        try:
            import astropy.units as u  # type: ignore
            from galpy.potential import (  # type: ignore
                HernquistPotential,
                MiyamotoNagaiPotential,
                NFWPotential,
                SoftenedNeedleBarPotential,
                TriaxialNFWPotential,
            )

            bulge_m = max(0.0, _safe_float(pot_cfg.get("bulge_mass_1e10"), 0.5)) * 1.0e10 * u.Msun
            bulge_a = max(0.05, _safe_float(pot_cfg.get("bulge_a_kpc"), 0.6)) * u.kpc
            disk_m = max(0.0, _safe_float(pot_cfg.get("disk_mass_1e10"), 6.8)) * 1.0e10 * u.Msun
            disk_a = max(0.1, _safe_float(pot_cfg.get("disk_a_kpc"), 3.0)) * u.kpc
            disk_b = max(0.02, _safe_float(pot_cfg.get("disk_b_kpc"), 0.28)) * u.kpc
            halo_m = max(0.0, _safe_float(pot_cfg.get("halo_mass_1e10"), 44.14)) * 1.0e10 * u.Msun
            halo_rs = max(1.0, _safe_float(pot_cfg.get("halo_rs_kpc"), 16.0)) * u.kpc
            halo_qy = _safe_float(pot_cfg.get("halo_qy"), 1.0)
            halo_qz = _safe_float(pot_cfg.get("halo_qz"), 1.0)

            bulge_pot = HernquistPotential(amp=2.0 * bulge_m, a=bulge_a, ro=ro, vo=vo)
            disk_pot = MiyamotoNagaiPotential(amp=disk_m, a=disk_a, b=disk_b, ro=ro, vo=vo)
            axi_pot = [bulge_pot, disk_pot, NFWPotential(amp=halo_m, a=halo_rs, ro=ro, vo=vo)]
            if abs(halo_qy - 1.0) > 1e-6 or abs(halo_qz - 1.0) > 1e-6:
                halo_pot = TriaxialNFWPotential(
                    amp=halo_m, a=halo_rs, b=halo_qy, c=halo_qz, ro=ro, vo=vo
                )
                pot_label = f"CustomMW+TriaxialNFW(qy={halo_qy:.2f},qz={halo_qz:.2f})"
            else:
                halo_pot = axi_pot[2]
                pot_label = "CustomMWPotential"
            pot = [bulge_pot, disk_pot, halo_pot]
            if include_bar:
                bar_m = max(0.0, _safe_float(pot_cfg.get("bar_mass_1e10"), 1.0)) * 1.0e10 * u.Msun
                bar_a = max(0.2, _safe_float(pot_cfg.get("bar_a_kpc"), 3.5)) * u.kpc
                bar_b = max(0.1, _safe_float(pot_cfg.get("bar_b_kpc"), 1.0)) * u.kpc
                bar_c = max(0.05, _safe_float(pot_cfg.get("bar_c_kpc"), 0.4)) * u.kpc
                bar_pa = _safe_float(pot_cfg.get("bar_angle_deg"), 25.0) * u.deg
                pot.append(
                    SoftenedNeedleBarPotential(
                        amp=bar_m,
                        a=bar_a,
                        b=bar_b,
                        c=bar_c,
                        omegab=bar_omega * (u.km / u.s / u.kpc),
                        pa=bar_pa,
                        ro=ro,
                        vo=vo,
                    )
                )
                pot_label = f"{pot_label}+SoftenedNeedleBar({bar_omega:.1f} km/s/kpc)"
        except Exception:
            pot = MWPotential2014
            axi_pot = MWPotential2014
            pot_label = "MWPotential2014"
            if include_bar:
                omegab_nat = bar_omega / (vo / ro)
                pot = [*MWPotential2014, DehnenBarPotential(omegab=omegab_nat)]
                pot_label = f"MWPotential2014+DehnenBar({bar_omega:.1f} km/s/kpc)"
    elif include_bar:
        # Bar pattern speed in galpy natural units: omegab = bar_omega / (vo / ro)
        omegab_nat = bar_omega / (vo / ro)
        pot = [*MWPotential2014, DehnenBarPotential(omegab=omegab_nat)]
        pot_label = f"MWPotential2014+DehnenBar({bar_omega:.1f} km/s/kpc)"

    integrator_req = str(params.get("integrator", "leapfrog")).strip().lower()
    galpy_method = "rk4_c" if integrator_req == "rk4" else "leapfrog"

    o = Orbit(
        [r_kpc / ro, vr_kms / vo, vt_kms / vo, z_kpc / ro, vz_kms / vo, math.radians(phi_deg)],
        ro=ro,
        vo=vo,
    )
    # 1 Gyr in galpy natural time units (ro / vo)
    t_unit_gyr = (ro * 3.08567758e16) / (vo * 3.15576e16)
    ts = np.linspace(0.0, t_max_gyr / t_unit_gyr, n_steps)
    o.integrate(ts, pot, method=galpy_method)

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
    vc_r0 = float(vcirc(axi_pot, r_kpc / ro, ro=ro, vo=vo, use_physical=True))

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
        "engine": "galpy",
        "potential": pot_label,
        "input_source": source,
        "uploaded_rows": uploaded_orbits,
        "initial_cylindrical": {
            "r_kpc": round(r_kpc, 5),
            "phi_deg": round(phi_deg, 5),
            "vr_kms": round(vr_kms, 5),
            "vt_kms": round(vt_kms, 5),
            "z_kpc": round(z_kpc, 5),
            "vz_kms": round(vz_kms, 5),
        },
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
    ar4_ratio = _safe_float(
        params.get("ratio_ar4_4711_4740", params.get("ar4_4711_4740")), 1.15
    )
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
            c_o2_inv = _find_col(cols, ["o2_3726_3729", "oii_3726_3729"])
            c_ar4 = _find_col(cols, ["ar4_4711_4740", "ariv_4711_4740", "ratio_ar4_4711_4740"])
            c_ar4_inv = _find_col(cols, ["ar4_4740_4711", "ariv_4740_4711"])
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
                o2_ratio = max(0.1, _safe_float(rows[0].get(c_o2), o2_ratio))
            elif c_o2_inv:
                inv_o2 = max(0.1, _safe_float(rows[0].get(c_o2_inv), 1.0))
                o2_ratio = 1.0 / inv_o2
            if c_ar4:
                ar4_ratio = max(0.05, _safe_float(rows[0].get(c_ar4), ar4_ratio))
            elif c_ar4_inv:
                inv_ar4 = max(0.05, _safe_float(rows[0].get(c_ar4_inv), 1.0 / max(ar4_ratio, 0.05)))
                ar4_ratio = 1.0 / inv_ar4

    if temp_diag_id == "nii5755_6584":
        t_diag_name = "[NII] 5755/6584"
        t_val = max(1e-5, n2_ratio)
        t_in_key = "n2_5755_6584_in"
    else:
        t_diag_name = "[OIII] 4363/5007"
        t_val = max(1e-5, o3_ratio)
        t_in_key = "o3_4363_5007_in"

    # PyNeb's canonical density keys in pn.diags_dict are 6731/6716, 3726/3729, and 4740/4711.
    if dens_diag_id == "oii3729_3726":
        d_diag_name = "[OII] 3726/3729"
        d_val = 1.0 / max(o2_ratio, 1e-6)
        d_in_key = "o2_3726_3729_in"
    elif dens_diag_id == "ariv4711_4740":
        d_diag_name = "[ArIV] 4740/4711"
        d_val = 1.0 / max(ar4_ratio, 1e-6)
        d_in_key = "ar4_4740_4711_in"
    else:
        d_diag_name = "[SII] 6731/6716"
        d_val = max(1e-6, s2_ratio)
        d_in_key = "s2_6731_6716_in"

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

    result: dict[str, Any] = {
        "engine": "pyneb",
        "input_source": source,
        "uploaded_rows": uploaded_rows,
        "temp_diagnostic": t_diag_name,
        "dens_diagnostic": d_diag_name,
        "temp_ratio_in": round(t_val, 6),
        "dens_ratio_in": round(d_val, 6),
        t_in_key: round(t_val, 6),
        d_in_key: round(d_val, 6),
        "te_k": round(tem_f, 2),
        "ne_cm3": round(den_f, 3),
        "emissivity_oiii_5007": em_5007,
        "emissivity_oiii_4363": em_4363,
        "emissivity_sii_6716": em_6716,
        "emissivity_sii_6731": em_6731,
    }
    if temp_diag_id == "nii5755_6584":
        n2 = pn.Atom("N", 2)
        result["emissivity_nii_5755"] = float(n2.getEmissivity(tem=tem_f, den=den_f, wave=5755))
        result["emissivity_nii_6584"] = float(n2.getEmissivity(tem=tem_f, den=den_f, wave=6584))
    if dens_diag_id == "oii3729_3726":
        o2 = pn.Atom("O", 2)
        result["emissivity_oii_3726"] = float(o2.getEmissivity(tem=tem_f, den=den_f, wave=3726))
        result["emissivity_oii_3729"] = float(o2.getEmissivity(tem=tem_f, den=den_f, wave=3729))
    elif dens_diag_id == "ariv4711_4740":
        ar4 = pn.Atom("Ar", 4)
        result["emissivity_ariv_4711"] = float(ar4.getEmissivity(tem=tem_f, den=den_f, wave=4711))
        result["emissivity_ariv_4740"] = float(ar4.getEmissivity(tem=tem_f, den=den_f, wave=4740))
    return result


_LINETOOLS_WAVE_COLS = [
    "wavelength",
    "wave",
    "lambda",
    "wave_angstrom",
    "lam",
    "lambda_obs_a",
    "wavelength_obs_a",
    "wave_a",
    "lambda_a",
    "wl",
    "wavelength_a",
]
_LINETOOLS_FLUX_COLS = [
    "flux",
    "norm_flux",
    "normalized_flux",
    "flam",
    "f_lambda",
    "intensity",
]
_LINETOOLS_ERR_COLS = [
    "sigma",
    "err",
    "error",
    "flux_err",
    "flux_error",
    "err_flux",
    "error_flux",
    "sig",
]
_LINETOOLS_CONT_COLS = ["continuum", "cont", "co", "cont_flux"]

# Rest wavelengths (Angstrom), oscillator strengths, and ion keys for curated CGM transitions
# used when synthesizing preset spectra for upstream linetools AbsLine measurement.
_LINETOOLS_CURATED_TRANSITIONS: dict[str, tuple[float, float, str]] = {
    "HI 1215": (1215.6701, 0.4164, "HI"),
    "HI 1025": (1025.7223, 0.07912, "HI"),
    "HI 972": (972.5368, 0.02900, "HI"),
    "CII 1334": (1334.5323, 0.1278, "CII"),
    "CIII 977": (977.0201, 0.7570, "CIII"),
    "CIV 1548": (1548.2040, 0.1899, "CIV"),
    "CIV 1550": (1550.7780, 0.09475, "CIV"),
    "NV 1238": (1238.8210, 0.1560, "NV"),
    "NV 1242": (1242.8040, 0.07770, "NV"),
    "OVI 1031": (1031.9261, 0.1325, "OVI"),
    "OVI 1037": (1037.6167, 0.06580, "OVI"),
    "NeVIII 770": (770.4089, 0.1030, "NeVIII"),
    "NeVIII 780": (780.3240, 0.05050, "NeVIII"),
    "MgI 2852": (2852.9631, 1.830, "MgI"),
    "MgII 2796": (2796.3543, 0.6155, "MgII"),
    "MgII 2803": (2803.5315, 0.3058, "MgII"),
    "SiII 1260": (1260.4221, 1.180, "SiII"),
    "SiII 1304": (1304.3702, 0.0863, "SiII"),
    "SiII 1526": (1526.7070, 0.1270, "SiII"),
    "SiIII 1206": (1206.5000, 1.630, "SiIII"),
    "SiIV 1393": (1393.7602, 0.5130, "SiIV"),
    "SiIV 1402": (1402.7729, 0.2540, "SiIV"),
    "SII 1259": (1259.5180, 0.0166, "SII"),
    "FeII 1608": (1608.4508, 0.0577, "FeII"),
    "FeII 2382": (2382.7642, 0.3200, "FeII"),
    "FeII 2586": (2586.6496, 0.0691, "FeII"),
    "FeII 2600": (2600.1725, 0.2394, "FeII"),
    "NaI 5891": (5891.5833, 0.6410, "NaI"),
    "NaI 5897": (5897.5581, 0.3200, "NaI"),
}

_LINETOOLS_PRESET_COMPONENTS: dict[str, list[dict[str, Any]]] = {
    "dla_metal_rich": [
        {"v_offset_kms": -32.0, "b_kms": 14.0, "log_n_by_ion": {"SiII": 14.60, "SII": 14.80, "FeII": 14.40, "CIV": 13.70}},
        {"v_offset_kms": 12.0, "b_kms": 18.0, "log_n_by_ion": {"SiII": 15.10, "SII": 15.15, "FeII": 14.85, "CIV": 13.95}},
        {"v_offset_kms": 56.0, "b_kms": 12.0, "log_n_by_ion": {"SiII": 14.10, "SII": 14.30, "FeII": 13.90, "CIV": 13.45}},
    ],
    "high_ion_warm_hot": [
        {"v_offset_kms": -45.0, "b_kms": 34.0, "log_n_by_ion": {"OVI": 14.35, "NeVIII": 13.95, "CIV": 13.60, "NV": 13.40}},
        {"v_offset_kms": 28.0, "b_kms": 42.0, "log_n_by_ion": {"OVI": 14.55, "NeVIII": 14.10, "CIV": 13.85, "NV": 13.65}},
    ],
    "mgii_outflow_doublet": [
        {"v_offset_kms": -85.0, "b_kms": 16.0, "log_n_by_ion": {"MgII": 13.35, "FeII": 13.10, "MgI": 11.70}},
        {"v_offset_kms": -12.0, "b_kms": 19.0, "log_n_by_ion": {"MgII": 13.85, "FeII": 13.55, "MgI": 12.20}},
        {"v_offset_kms": 64.0, "b_kms": 14.0, "log_n_by_ion": {"MgII": 13.05, "FeII": 12.85, "MgI": 11.40}},
    ],
    "weak_igm_lyman_forest": [
        {"v_offset_kms": 4.0, "b_kms": 24.0, "log_n_by_ion": {"HI": 13.45, "CIII": 12.85, "SiIII": 12.30, "OVI": 13.35}},
    ],
    "cos_halos_lstar": [
        {"v_offset_kms": -48.0, "b_kms": 18.0, "log_n_by_ion": {"HI": 14.55, "SiII": 13.15, "SiIII": 13.40, "CIV": 13.75, "OVI": 14.05}},
        {"v_offset_kms": 26.0, "b_kms": 24.0, "log_n_by_ion": {"HI": 14.85, "SiII": 12.90, "SiIII": 13.10, "CIV": 13.95, "OVI": 14.32}},
    ],
}


def _extract_linetools_arrays_from_rows(
    cols: list[str],
    rows: list[dict[str, str]],
) -> tuple[Any, Any, Any] | None:
    import numpy as np  # type: ignore

    c_w = _find_col(cols, _LINETOOLS_WAVE_COLS)
    c_f = _find_col(cols, _LINETOOLS_FLUX_COLS)
    c_s = _find_col(cols, _LINETOOLS_ERR_COLS)
    c_c = _find_col(cols, _LINETOOLS_CONT_COLS)
    if not c_w or not c_f or len(rows) < 5:
        return None
    wave_arr = np.array([_safe_float(r.get(c_w), float("nan")) for r in rows], dtype=float)
    flux_arr = np.array([_safe_float(r.get(c_f), float("nan")) for r in rows], dtype=float)
    if c_s:
        sig_arr = np.array([_safe_float(r.get(c_s), 0.05) for r in rows], dtype=float)
    else:
        sig_arr = np.full_like(flux_arr, 0.05)
    if c_c:
        cont_arr = np.array([_safe_float(r.get(c_c), 1.0) for r in rows], dtype=float)
        valid_c = np.isfinite(cont_arr) & (cont_arr > 0.0)
        flux_arr = np.where(valid_c, flux_arr / cont_arr, float("nan"))
        sig_arr = np.where(valid_c, sig_arr / cont_arr, float("nan"))
    mask = np.isfinite(wave_arr) & np.isfinite(flux_arr) & np.isfinite(sig_arr) & (wave_arr > 0.0)
    wave_arr = wave_arr[mask]
    flux_arr = flux_arr[mask]
    sig_arr = np.maximum(sig_arr[mask], 1e-4)
    if wave_arr.size < 5:
        return None
    order = np.argsort(wave_arr)
    wave_arr, flux_arr, sig_arr = wave_arr[order], flux_arr[order], sig_arr[order]
    keep = np.concatenate(([True], np.diff(wave_arr) > 1e-7))
    wave_arr, flux_arr, sig_arr = wave_arr[keep], flux_arr[keep], sig_arr[keep]
    if wave_arr.size < 5:
        return None
    return wave_arr, flux_arr, sig_arr


def _load_linetools_uploaded_arrays(file_path: str) -> tuple[Any, Any, Any, str]:
    ext = Path(file_path).suffix.lower()
    if ext in (".fits", ".fit"):
        cols, rows, _ = _load_uploaded_table(file_path, max_rows=20000)
        extracted = _extract_linetools_arrays_from_rows(cols, rows)
        if extracted is None:
            raise ValueError(
                f"Uploaded FITS file '{Path(file_path).name}' lacks recognizable wavelength/flux columns "
                f"(found columns: {cols[:12]})."
            )
        return extracted[0], extracted[1], extracted[2], "uploaded_fits_table"

    cols, rows, fmt = _read_tabular_rows(file_path, max_rows=20000)
    extracted = _extract_linetools_arrays_from_rows(cols, rows)
    if extracted is None:
        raise ValueError(
            f"Uploaded {fmt.upper()} file '{Path(file_path).name}' lacks recognizable wavelength/flux columns "
            f"(expected e.g. wavelength/lambda_obs_A and flux; found columns: {cols[:12]} with {len(rows)} rows)."
        )
    return extracted[0], extracted[1], extracted[2], f"uploaded_{fmt}"


def _synthesize_linetools_preset_spectrum(
    transitions_meta: list[tuple[str, float, float, str]],
    z_abs: float,
    v_window_kms: float,
    resolving_power: float,
    snr: float,
    seed: int,
    components: list[dict[str, Any]],
) -> tuple[Any, Any, Any]:
    import numpy as np  # type: ignore

    c_kms = 299792.458
    aodm_prefactor = 3.768e14
    fwhm_kms = c_kms / max(resolving_power, 1000.0)
    sigma_lsf_kms = fwhm_kms / 2.354820045
    dv_target = max(1.5, min(8.0, fwhm_kms / 3.0))

    def lam_from_v(v_kms: float, wrest_a: float) -> float:
        beta = max(-0.99, min(0.99, v_kms / c_kms))
        return wrest_a * (1.0 + z_abs) * math.sqrt((1.0 + beta) / (1.0 - beta))

    raw_intervals: list[tuple[float, float, int]] = []
    for idx, (_tid, wrest_a, _fosc, _ion) in enumerate(transitions_meta):
        lo = lam_from_v(-v_window_kms, wrest_a)
        hi = lam_from_v(v_window_kms, wrest_a)
        raw_intervals.append((min(lo, hi), max(lo, hi), idx))
    raw_intervals.sort(key=lambda item: item[0])

    merged: list[tuple[float, float, list[int]]] = []
    for lo, hi, idx in raw_intervals:
        if merged and lo <= merged[-1][1] + 1e-6:
            prev_lo, prev_hi, prev_idxs = merged[-1]
            merged[-1] = (prev_lo, max(prev_hi, hi), prev_idxs + [idx])
        else:
            merged.append((lo, hi, [idx]))

    rng = np.random.default_rng(int(seed) & 0xFFFFFFFF)
    wave_parts = []
    flux_parts = []
    sig_parts = []
    for lo, hi, idxs in merged:
        w_mid = 0.5 * (lo + hi)
        d_lam_target = (dv_target / c_kms) * w_mid
        n_pix = max(81, min(4096, int(round((hi - lo) / max(d_lam_target, 1e-6)))))
        wave = np.linspace(lo, hi, n_pix, dtype=float)
        tau_total = np.zeros_like(wave)
        for idx in idxs:
            _tid, wrest_a, f_osc, ion_key = transitions_meta[idx]
            w_obs = wrest_a * (1.0 + z_abs)
            r = wave / w_obs
            vel = c_kms * (r * r - 1.0) / (r * r + 1.0)
            matched_any = False
            for comp in components:
                log_n_map = comp.get("log_n_by_ion") or {}
                if ion_key in log_n_map:
                    matched_any = True
                    n_col = 10.0 ** float(log_n_map[ion_key])
                    b_kms = max(1.0, float(comp.get("b_kms", 20.0)))
                    v_off = float(comp.get("v_offset_kms", 0.0))
                    tau_0 = (n_col * f_osc * wrest_a) / (aodm_prefactor * b_kms * math.sqrt(math.pi))
                    tau_total += tau_0 * np.exp(-(((vel - v_off) / b_kms) ** 2))
            if not matched_any and not components:
                tau_total += 1.2 * np.exp(-0.5 * ((vel / 35.0) ** 2))

        flux_intr = np.exp(-np.minimum(tau_total, 80.0))
        d_lam = float(wave[1] - wave[0]) if wave.size > 1 else d_lam_target
        sigma_lam = (sigma_lsf_kms / c_kms) * w_mid
        half_k = max(1, min(512, int(math.ceil(4.0 * sigma_lam / max(d_lam, 1e-9)))))
        kx = np.arange(-half_k, half_k + 1, dtype=float) * d_lam
        kernel = np.exp(-0.5 * ((kx / max(sigma_lam, 1e-9)) ** 2))
        kernel /= np.sum(kernel)
        padded = np.pad(flux_intr, half_k, mode="edge")
        flux_conv = np.convolve(padded, kernel, mode="valid")
        inv_snr = 1.0 / max(snr, 3.0)
        sig = np.maximum(inv_snr * np.sqrt(0.35 + 0.65 * np.clip(flux_conv, 0.0, 1.5)), 1e-4)
        flux_obs = np.clip(flux_conv + sig * rng.standard_normal(n_pix), -0.25, 1.6)
        wave_parts.append(wave)
        flux_parts.append(flux_obs)
        sig_parts.append(sig)

    return np.concatenate(wave_parts), np.concatenate(flux_parts), np.concatenate(sig_parts)


def _run_linetools(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import astropy.units as u  # type: ignore
    from linetools.lists.linelist import LineList  # type: ignore
    from linetools.spectra.xspectrum1d import XSpectrum1D  # type: ignore
    from linetools.spectralline import AbsLine  # type: ignore

    preset_id = str(params.get("preset_id") or "cos_halos_lstar")
    z_abs = _safe_float(params.get("z_abs", params.get("redshift")), 0.226)
    v_min = _safe_float(params.get("v_min_kms", params.get("vmin")), -150.0)
    v_max = _safe_float(params.get("v_max_kms", params.get("vmax")), 150.0)
    v_window = max(abs(v_min), abs(v_max), _safe_float(params.get("v_window_kms"), 350.0))
    resolving_power = _safe_float(params.get("resolving_power"), 18000.0)
    snr = _safe_float(params.get("snr"), 24.0)
    seed = _safe_int(params.get("seed"), 226, 0, 2**31 - 1)
    wrest = _safe_float(params.get("wrest_angstrom"), 1215.6701)

    raw_transitions = params.get("transitions")
    transitions_meta: list[tuple[str, float, float, str]] = []
    if isinstance(raw_transitions, list) and raw_transitions:
        seen: set[str] = set()
        for item in raw_transitions[:24]:
            tid = str(item).strip()
            if not tid or tid in seen:
                continue
            seen.add(tid)
            if tid in _LINETOOLS_CURATED_TRANSITIONS:
                w0, f0, ion0 = _LINETOOLS_CURATED_TRANSITIONS[tid]
                transitions_meta.append((tid, w0, f0, ion0))
            else:
                try:
                    al_probe = AbsLine(tid, z=z_abs)
                    w0 = float(al_probe.wrest.to(u.AA).value)
                    f0 = float(al_probe.data.get("f", 0.1))
                    ion0 = tid.split()[0]
                    transitions_meta.append((tid, w0, f0, ion0))
                except Exception:
                    continue
    if not transitions_meta:
        transitions_meta = [(f"{wrest:.4f}", wrest, 0.4164, "HI")]

    source = f"preset_synthetic:{preset_id}"
    spec = None

    if file_path and os.path.isfile(file_path):
        ext = Path(file_path).suffix.lower()
        if ext in (".fits", ".fit"):
            try:
                spec = XSpectrum1D.from_file(file_path)
                source = "uploaded_fits"
            except Exception:
                wave_arr, flux_arr, sig_arr, source = _load_linetools_uploaded_arrays(file_path)
                spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))
        else:
            wave_arr, flux_arr, sig_arr, source = _load_linetools_uploaded_arrays(file_path)
            spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))

    if spec is None:
        raw_comps = params.get("synthetic_components")
        components = (
            raw_comps
            if isinstance(raw_comps, list) and raw_comps
            else _LINETOOLS_PRESET_COMPONENTS.get(preset_id, [])
        )
        wave_arr, flux_arr, sig_arr = _synthesize_linetools_preset_spectrum(
            transitions_meta=transitions_meta,
            z_abs=z_abs,
            v_window_kms=v_window,
            resolving_power=resolving_power,
            snr=snr,
            seed=seed,
            components=components,
        )
        spec = XSpectrum1D.from_tuple((wave_arr * u.AA, flux_arr, sig_arr))

    ism_ll = LineList("ISM")
    measured_lines: list[dict[str, Any]] = []
    skipped_lines: list[str] = []
    for tid, w0, _f0, _ion0 in transitions_meta:
        try:
            abslin = AbsLine(w0 * u.AA, z=z_abs, linelist=ism_ll)
            abslin.analy["spec"] = spec
            abslin.limits.set([v_min, v_max] * u.km / u.s)
            abslin.measure_restew()
            abslin.measure_aodm()

            ew = float(abslin.attrib["EW"].to(u.AA).value)
            sig_ew = float(abslin.attrib["sig_EW"].to(u.AA).value)
            log_n = float(abslin.attrib["logN"])
            sig_log_n = float(abslin.attrib["sig_logN"])
            flag_n = int(abslin.attrib.get("flag_N", 1))
            measured_lines.append(
                {
                    "id": tid,
                    "transition": str(abslin.name),
                    "wrest_angstrom": round(float(abslin.wrest.to(u.AA).value), 4),
                    "z_abs": round(z_abs, 6),
                    "rest_ew_angstrom": round(ew, 5) if math.isfinite(ew) else 0.0,
                    "rest_ew_err_angstrom": round(sig_ew, 5) if math.isfinite(sig_ew) else 0.0,
                    "ew_rest_ma": round(ew * 1000.0, 2) if math.isfinite(ew) else 0.0,
                    "sigma_ew_rest_ma": round(sig_ew * 1000.0, 2) if math.isfinite(sig_ew) else 0.0,
                    "log_n_aodm": round(log_n, 4) if math.isfinite(log_n) else None,
                    "log_n_err": round(sig_log_n, 4) if math.isfinite(sig_log_n) else None,
                    "flag_n": flag_n,
                }
            )
        except Exception:
            skipped_lines.append(tid)

    if not measured_lines:
        raise ValueError(
            f"linetools could not measure any requested transitions ({[t[0] for t in transitions_meta]}) "
            f"in the spectrum at z_abs={z_abs:.5f} (wavelength range "
            f"[{float(spec.wvmin.to(u.AA).value):.2f}, {float(spec.wvmax.to(u.AA).value):.2f}] A)."
        )

    primary = measured_lines[0]
    return {
        "engine": "linetools",
        "input_source": source,
        "preset_id": preset_id,
        "transition": primary["transition"],
        "wrest_angstrom": primary["wrest_angstrom"],
        "z_abs": round(z_abs, 6),
        "v_window_kms": [v_min, v_max],
        "rest_ew_angstrom": primary["rest_ew_angstrom"],
        "rest_ew_err_angstrom": primary["rest_ew_err_angstrom"],
        "log_n_aodm": primary["log_n_aodm"],
        "log_n_err": primary["log_n_err"],
        "n_pixels": int(len(spec.wavelength)),
        "transitions": measured_lines,
        "skipped_transitions": skipped_lines,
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


_TRIDENT_ION_CATALOG: dict[str, dict[str, Any]] = {
    "H I": {
        "element": "H",
        "ion_state": "I",
        "field": "H_p0_number_density",
        "line": "H I 1216",
        "rest_wave_a": 1215.6701,
        "f_osc": 0.4164,
        "gamma": 6.265e8,
        "log_t_peak": 4.15,
        "sigma_log_t": 0.45,
        "solar_abund_dex": 0.0,
        "max_ion_frac": 0.035,
        "custom_line": False,
    },
    "Mg II": {
        "element": "Mg",
        "ion_state": "II",
        "field": "Mg_p1_number_density",
        "line": "Mg II 2796",
        "rest_wave_a": 2796.3543,
        "f_osc": 0.6155,
        "gamma": 2.625e8,
        "log_t_peak": 4.20,
        "sigma_log_t": 0.30,
        "solar_abund_dex": -4.40,
        "max_ion_frac": 0.55,
        "custom_line": True,
    },
    "Si II": {
        "element": "Si",
        "ion_state": "II",
        "field": "Si_p1_number_density",
        "line": "Si II 1260",
        "rest_wave_a": 1260.4221,
        "f_osc": 1.180,
        "gamma": 2.95e9,
        "log_t_peak": 4.20,
        "sigma_log_t": 0.32,
        "solar_abund_dex": -4.49,
        "max_ion_frac": 0.60,
        "custom_line": False,
    },
    "Si III": {
        "element": "Si",
        "ion_state": "III",
        "field": "Si_p2_number_density",
        "line": "Si III 1206",
        "rest_wave_a": 1206.500,
        "f_osc": 1.630,
        "gamma": 2.48e9,
        "log_t_peak": 4.55,
        "sigma_log_t": 0.32,
        "solar_abund_dex": -4.49,
        "max_ion_frac": 0.50,
        "custom_line": False,
    },
    "C IV": {
        "element": "C",
        "ion_state": "IV",
        "field": "C_p3_number_density",
        "line": "C IV 1548",
        "rest_wave_a": 1548.204,
        "f_osc": 0.1899,
        "gamma": 2.643e8,
        "log_t_peak": 5.05,
        "sigma_log_t": 0.32,
        "solar_abund_dex": -3.57,
        "max_ion_frac": 0.32,
        "custom_line": False,
    },
    "O VI": {
        "element": "O",
        "ion_state": "VI",
        "field": "O_p5_number_density",
        "line": "O VI 1032",
        "rest_wave_a": 1031.9261,
        "f_osc": 0.1325,
        "gamma": 4.149e8,
        "log_t_peak": 5.48,
        "sigma_log_t": 0.28,
        "solar_abund_dex": -3.31,
        "max_ion_frac": 0.22,
        "custom_line": False,
    },
    "Ne VIII": {
        "element": "Ne",
        "ion_state": "VIII",
        "field": "Ne_p7_number_density",
        "line": "Ne VIII 770",
        "rest_wave_a": 770.409,
        "f_osc": 0.1030,
        "gamma": 5.790e8,
        "log_t_peak": 5.82,
        "sigma_log_t": 0.28,
        "solar_abund_dex": -4.07,
        "max_ion_frac": 0.24,
        "custom_line": False,
    },
    "O VII": {
        "element": "O",
        "ion_state": "VII",
        "field": "O_p6_number_density",
        "line": "O VII 21.6",
        "rest_wave_a": 21.6019,
        "f_osc": 0.696,
        "gamma": 3.310e12,
        "log_t_peak": 6.15,
        "sigma_log_t": 0.38,
        "solar_abund_dex": -3.31,
        "max_ion_frac": 0.78,
        "custom_line": True,
    },
    "O VIII": {
        "element": "O",
        "ion_state": "VIII",
        "field": "O_p7_number_density",
        "line": "O VIII 18.97",
        "rest_wave_a": 18.9689,
        "f_osc": 0.416,
        "gamma": 2.570e12,
        "log_t_peak": 6.42,
        "sigma_log_t": 0.35,
        "solar_abund_dex": -3.31,
        "max_ion_frac": 0.45,
        "custom_line": True,
    },
}

_TRIDENT_INSTRUMENTS: dict[str, tuple[float, float]] = {
    # (dlambda_angstrom, lsf_fwhm_kms)
    "COS-G130M": (0.00997, 16.7),
    "COS-G160M": (0.01223, 15.8),
    "HIRES": (0.025, 6.7),
    "UVES": (0.022, 6.0),
    "MUSE": (1.25, 100.0),
    "X-IFU": (0.015, 120.0),
}


def _resolve_trident_ion(name: str) -> tuple[str, dict[str, Any]] | None:
    norm = str(name).strip().lower().replace("_", " ")
    compact = norm.replace(" ", "")
    for key, meta in _TRIDENT_ION_CATALOG.items():
        if key.lower() == norm or key.lower().replace(" ", "") == compact:
            return key, meta
    return None


def _attach_uniform_grid_ion_fields(
    data: dict[str, Any],
    dens_3d: Any,
    temp_3d: Any,
    metallicity_zsun: float,
    ion_keys: list[str],
) -> None:
    import numpy as np  # type: ignore

    zeros = np.zeros_like(dens_3d, dtype=float)
    data.setdefault("velocity_x", (zeros, "cm/s"))
    data.setdefault("velocity_y", (zeros, "cm/s"))
    data.setdefault("velocity_z", (zeros, "cm/s"))
    data.setdefault("metallicity", (np.full_like(dens_3d, metallicity_zsun, dtype=float), "Zsun"))
    n_h = np.maximum(dens_3d / 1.6726219e-24, 1e-18)
    log_t = np.log10(np.maximum(temp_3d, 10.0))
    for key in ion_keys:
        meta = _TRIDENT_ION_CATALOG.get(key)
        if not meta:
            continue
        dt = (log_t - meta["log_t_peak"]) / meta["sigma_log_t"]
        ion_f = meta["max_ion_frac"] * np.exp(-0.5 * dt * dt)
        z_scale = 1.0 if key == "H I" else metallicity_zsun
        n_ion = np.maximum(n_h * (10.0 ** meta["solar_abund_dex"]) * z_scale * ion_f, 1e-24)
        data[meta["field"]] = (n_ion, "1/cm**3")


def _run_trident_yt(params: dict[str, Any], file_path: str | None) -> dict[str, Any]:
    import tempfile
    import numpy as np  # type: ignore
    import yt  # type: ignore

    yt.set_log_level(40)
    source = "yt_uniform_grid"
    ds = None
    ray_start = params.get("ray_start")
    ray_end = params.get("ray_end")
    redshift = max(0.0, min(10.0, _safe_float(params.get("redshift"), 0.2)))
    snr = max(1.0, min(500.0, _safe_float(params.get("snr"), 20.0)))
    instrument = str(params.get("instrument") or "COS-G130M")
    dlambda_a, lsf_fwhm_kms = _TRIDENT_INSTRUMENTS.get(instrument, (0.015, 16.7))

    raw_ions = params.get("ions")
    resolved_ions: list[tuple[str, dict[str, Any]]] = []
    if isinstance(raw_ions, list):
        for item in raw_ions[:8]:
            hit = _resolve_trident_ion(str(item))
            if hit and all(hit[0] != existing[0] for existing in resolved_ions):
                resolved_ions.append(hit)
    if not resolved_ions:
        resolved_ions = [("H I", _TRIDENT_ION_CATALOG["H I"])]
    ion_keys = [k for k, _ in resolved_ions]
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
                data = {"density": (dens_3d, "g/cm**3"), "temperature": (temp_3d, "K")}
                _attach_uniform_grid_ion_fields(data, dens_3d, temp_3d, 0.3, ion_keys)
                ds = yt.load_uniform_grid(
                    data,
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
        _attach_uniform_grid_ion_fields(data, dens_g_cm3, temp_k, 0.3, ion_keys)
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
        p0 = ds.domain_left_edge
        p1 = ds.domain_right_edge
        ray = ds.ray(p0, p1)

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

    if temp is not None and len(temp) > 0:
        finite_temp = temp[np.isfinite(temp)]
        mean_temp_raw = float(np.mean(finite_temp)) if finite_temp.size > 0 else None
        mean_temp = mean_temp_raw if (mean_temp_raw is not None and math.isfinite(mean_temp_raw)) else None
    else:
        mean_temp = None
    if dens is not None and dl_cm is not None and len(dens) > 0:
        col_arr = (dens / 1.6726219e-24) * dl_cm
        finite_col = col_arr[np.isfinite(col_arr)]
        col_dens_raw = float(np.sum(finite_col)) if finite_col.size > 0 else None
        col_dens = col_dens_raw if (col_dens_raw is not None and math.isfinite(col_dens_raw)) else None
    else:
        col_dens = None
    ray_len_kpc = _safe_float(np.linalg.norm((ray.end_point - ray.start_point).in_units("kpc").value), 0.0)
    try:
        ray_t_vals = np.asarray(ray["t"], dtype=float)
        ray_n_cells = int(len(ray_t_vals))
    except Exception:
        ray_t_vals = None
        ray_n_cells = int(len(dens)) if dens is not None else 0

    ray_profile: list[dict[str, float]] = []
    if dens is not None and temp is not None and len(dens) > 0:
        n_pts = len(dens)
        step = max(1, n_pts // 128)
        for i in range(0, n_pts, step):
            frac = _safe_float(ray_t_vals[i], i / max(1, n_pts - 1)) if (ray_t_vals is not None and i < len(ray_t_vals)) else (i / max(1, n_pts - 1))
            l_kpc = _safe_float((frac - 0.5) * ray_len_kpc, 0.0)
            nh_val = max(_safe_float(dens[i], 1e-42) / 1.6726219e-24, 1e-18)
            t_val = max(_safe_float(temp[i], 10.0), 10.0)
            ray_profile.append({
                "l_kpc": round(l_kpc, 3),
                "log_nh_cm3": round(math.log10(nh_val), 4),
                "log_t_k": round(math.log10(t_val), 4),
            })

    trident_probe = probe_package("trident", "trident")
    trident_executed = False
    trident_spectrum: dict[str, Any] | None = None
    trident_warning: str | None = None

    if trident_probe["installed"]:
        try:
            import trident  # type: ignore

            primary_ion_name, primary_meta = resolved_ions[0]
            ldb = trident.LineDatabase("lines.txt")
            for _k, meta in resolved_ions:
                if meta["custom_line"]:
                    ldb.add_line(
                        meta["element"],
                        meta["ion_state"],
                        meta["rest_wave_a"],
                        meta["gamma"],
                        meta["f_osc"],
                        field=meta["field"],
                        identifier=meta["line"],
                    )

            field_name = primary_meta["field"]
            field_tuple = ("gas", field_name)
            stream_tuple = ("stream", field_name)
            if field_tuple not in ds.derived_field_list and stream_tuple in ds.field_list:
                def _make_alias(st: tuple[str, str]):
                    def _alias(field: Any, data: Any) -> Any:
                        return data[st]
                    return _alias
                ds.add_field(
                    field_tuple,
                    function=_make_alias(stream_tuple),
                    sampling_type="cell",
                    units="cm**-3",
                )
            if field_tuple not in ds.derived_field_list and field_tuple not in ds.field_list:
                # Only invoke add_ion_fields if an ionization table file is configured on disk.
                ion_table = None
                try:
                    cfg_tbl = trident.config.tri_cfg.get("Trident", "ion_table_filepath", fallback=None)
                    if cfg_tbl and os.path.isfile(cfg_tbl):
                        ion_table = cfg_tbl
                except Exception:
                    ion_table = None
                if ion_table is not None:
                    trident.add_ion_fields(ds, ions=[primary_ion_name], ionization_table=ion_table, ftype="gas")

            if field_tuple in ds.derived_field_list or field_tuple in ds.field_list:
                c_kms = 299792.458
                rest_wave = float(primary_meta["rest_wave_a"])
                obs_wave = rest_wave * (1.0 + redshift)
                w_lo = max(1.0, obs_wave * (1.0 - 450.0 / c_kms))
                w_hi = obs_wave * (1.0 + 450.0 / c_kms)
                # Ensure bounded, well-sampled pixel grid (80..600 bins) for responsive real-time synthesis
                span_a = max(1e-4, w_hi - w_lo)
                eff_dlambda = max(min(dlambda_a, span_a / 80.0), span_a / 600.0)
                if w_hi <= w_lo + 4.0 * eff_dlambda:
                    w_hi = w_lo + 20.0 * eff_dlambda

                with tempfile.TemporaryDirectory() as tmpdir:
                    ray_h5 = str(Path(tmpdir) / "trident_ray.h5")
                    req_fields = [("gas", "density"), ("gas", "temperature"), field_tuple]
                    tray = trident.make_simple_ray(
                        ds,
                        start_position=p0,
                        end_position=p1,
                        data_filename=ray_h5,
                        fields=req_fields,
                        ftype="gas",
                        redshift=redshift,
                    )
                    sg = trident.SpectrumGenerator(
                        lambda_min=w_lo,
                        lambda_max=w_hi,
                        dlambda=eff_dlambda,
                        line_database=ldb,
                    )
                    sg.make_spectrum(tray, lines=[primary_meta["line"]], ly_continuum=False)
                    sigma_pix = max(1, int(round((obs_wave * lsf_fwhm_kms / c_kms) / (2.354820045 * eff_dlambda))))
                    sg.apply_lsf(function="gaussian", width=sigma_pix)
                    flux_conv = np.asarray(sg.flux_field, dtype=float).copy()
                    sg.add_gaussian_noise(snr)
                    wave_arr = np.asarray(sg.lambda_field, dtype=float)
                    flux_noisy = np.asarray(sg.flux_field, dtype=float)
                    tau_arr = np.asarray(sg.tau_field, dtype=float)
                    vel_arr = c_kms * (wave_arr - obs_wave) / obs_wave
                    ew_raw = (
                        float(np.trapezoid(np.maximum(0.0, 1.0 - np.where(np.isfinite(flux_conv), flux_conv, 1.0)), wave_arr) / (1.0 + redshift) * 1000.0)
                        if hasattr(np, "trapezoid")
                        else float(np.trapz(np.maximum(0.0, 1.0 - np.where(np.isfinite(flux_conv), flux_conv, 1.0)), wave_arr) / (1.0 + redshift) * 1000.0)
                    )
                    ew_rest_ma = _safe_float(ew_raw, 0.0)
                    finite_tau = tau_arr[np.isfinite(tau_arr)]
                    max_tau = float(np.max(finite_tau)) if finite_tau.size else 0.0
                    trident_spectrum = {
                        "ion": primary_ion_name,
                        "trident_line": primary_meta["line"],
                        "rest_wave_angstrom": _safe_float(rest_wave, 0.0),
                        "obs_wave_angstrom": round(_safe_float(obs_wave, 0.0), 4),
                        "instrument": instrument,
                        "lsf_fwhm_kms": _safe_float(lsf_fwhm_kms, 0.0),
                        "lsf_sigma_bins": sigma_pix,
                        "snr": _safe_float(snr, 0.0),
                        "ew_rest_ma": round(ew_rest_ma, 3),
                        "max_tau": round(_safe_float(max_tau, 0.0), 5),
                        "n_pixels": int(wave_arr.size),
                        "velocity_kms": [round(_safe_float(v, 0.0), 2) for v in vel_arr],
                        "wavelength_a": [round(_safe_float(w, 0.0), 4) for w in wave_arr],
                        "flux_convolved": [round(float(f), 5) for f in np.where(np.isfinite(flux_conv), flux_conv, 1.0)],
                        "flux_noisy": [round(float(f), 5) for f in np.where(np.isfinite(flux_noisy), flux_noisy, 1.0)],
                        "tau": [round(float(t), 5) for t in np.where(np.isfinite(tau_arr), tau_arr, 0.0)],
                    }
                    trident_executed = True
            else:
                trident_warning = (
                    f"Dataset lacks field '{primary_meta['field']}' and no local Trident ionization table "
                    f"was configured; executed yt ray extraction only."
                )
        except Exception as exc:
            trident_warning = f"Trident spectrum synthesis skipped ({exc}); executed yt ray extraction only."

    result_payload: dict[str, Any] = {
        "engine": "yt+trident" if trident_executed else "yt",
        "input_source": source,
        "uploaded_rows": uploaded_rows,
        "yt_version": getattr(yt, "__version__", None),
        "trident_installed": trident_probe["installed"],
        "trident_executed": trident_executed,
        "trident_version": trident_probe["version"],
        "domain_dimensions": [int(d) for d in ds.domain_dimensions],
        "ray_n_cells": ray_n_cells,
        "ray_length_kpc": round(ray_len_kpc, 3),
        "mean_temperature_k": round(mean_temp, 2) if (mean_temp is not None and math.isfinite(mean_temp)) else None,
        "log10_h_col_dens_cm2": round(math.log10(col_dens), 4) if (col_dens is not None and math.isfinite(col_dens) and col_dens > 0) else None,
        "ray_samples": ray_profile,
        "spectrum": trident_spectrum,
    }
    if trident_warning:
        result_payload["trident_warning"] = trident_warning
    return result_payload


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
        with contextlib.redirect_stdout(sys.stderr):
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

    real_stdout = sys.stdout
    raw = sys.stdin.read().strip()
    payload = json.loads(raw) if raw else {}
    if not isinstance(payload, dict):
        payload = {}

    with contextlib.redirect_stdout(sys.stderr):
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

    real_stdout.write(json.dumps(_sanitize_json(out), allow_nan=False))
    real_stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
