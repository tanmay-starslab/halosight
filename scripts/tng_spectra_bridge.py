#!/usr/bin/env python3
"""Zero-C-dependency HDF5 Bridge for IllustrisTNG SALSA Synthetic Absorption Spectra (`temet`).

Inspects, spatially matches, and slices IllustrisTNG SALSA spectra catalogs
(`abs_spectra_*.hdf5` / `spectra_*_combined.hdf5`) and line-of-sight integral catalogs
(`integral_*_{dm|frm}.hdf5`) without ever loading multi-GB 2D flux/tau cubes into RAM.

Usage:
  python3 scripts/tng_spectra_bridge.py --inspect <file.hdf5>
  python3 scripts/tng_spectra_bridge.py --match-subhalo <file.hdf5> --pos x,y,z [--box-size L] [--max-b-kpc B] [--limit K]
  python3 scripts/tng_spectra_bridge.py --extract <file.hdf5> --index N
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import h5py
import numpy as np

TNG_DEFAULT_LITTLE_H = 0.6774

SIM_DEFAULT_BOX_CKPC_H: dict[str, tuple[float, float]] = {
    "tng50-1": (35_000.0, 0.6774),
    "tng100-1": (75_000.0, 0.6774),
    "tng300-1": (205_000.0, 0.6774),
    "eagle100-1": (67_770.0, 0.6777),
    "simba100-1": (100_000.0, 0.68),
    "tng-cluster": (680_000.0, 0.6774),
}


def _decode_str(val: Any) -> str:
    if isinstance(val, (bytes, np.bytes_)):
        return val.decode("utf-8", errors="replace").strip()
    if isinstance(val, np.ndarray) and val.ndim == 0:
        return _decode_str(val.item())
    return str(val).strip()


def _decode_str_list(val: Any) -> list[str]:
    if val is None:
        return []
    if isinstance(val, (str, bytes, np.bytes_)):
        s = _decode_str(val)
        return [s] if s else []
    arr = np.asarray(val).ravel()
    out: list[str] = []
    for item in arr:
        s = _decode_str(item)
        if s:
            out.append(s)
    return out


def _attr_float(attrs: Any, key: str, default: float | None = None) -> float | None:
    if key not in attrs:
        return default
    try:
        arr = np.asarray(attrs[key]).ravel()
        if arr.size == 0:
            return default
        v = float(arr[0])
        return v if math.isfinite(v) else default
    except Exception:
        return default


def _attr_int(attrs: Any, key: str, default: int | None = None) -> int | None:
    if key not in attrs:
        return default
    try:
        arr = np.asarray(attrs[key]).ravel()
        if arr.size == 0:
            return default
        return int(arr[0])
    except Exception:
        return default


def _attr_str(attrs: Any, key: str, default: str = "") -> str:
    if key not in attrs:
        return default
    try:
        return _decode_str(attrs[key])
    except Exception:
        return default


def _normalize_dir3(raw_dir: np.ndarray | None) -> np.ndarray:
    if raw_dir is None:
        return np.array([0.0, 0.0, 1.0], dtype=np.float64)
    vec = np.asarray(raw_dir, dtype=np.float64).ravel()
    if vec.size != 3 or not np.all(np.isfinite(vec)):
        return np.array([0.0, 0.0, 1.0], dtype=np.float64)
    norm = float(np.linalg.norm(vec))
    if not math.isfinite(norm) or norm <= 1e-15:
        return np.array([0.0, 0.0, 1.0], dtype=np.float64)
    return vec / norm


def _read_ray_dir_at(f: h5py.File, index: int) -> np.ndarray | None:
    if "ray_dir" not in f:
        return None
    ds = f["ray_dir"]
    if ds.ndim == 1 and ds.shape[0] == 3:
        return _normalize_dir3(ds[...])
    if ds.ndim == 2 and ds.shape[1] == 3:
        if ds.shape[0] == 0:
            return None
        if ds.shape[0] == 1:
            return _normalize_dir3(ds[0, :])
        if 0 <= index < ds.shape[0]:
            return _normalize_dir3(ds[index, :])
    return None


def _read_ray_dirs(f: h5py.File, n_rays: int) -> np.ndarray:
    default = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    if n_rays <= 0:
        return np.zeros((0, 3), dtype=np.float64)
    if "ray_dir" not in f:
        return np.broadcast_to(default, (n_rays, 3)).copy()
    ds = f["ray_dir"]
    if ds.ndim == 1 and ds.shape[0] == 3:
        d = _normalize_dir3(ds[...])
        return np.broadcast_to(d, (n_rays, 3)).copy()
    if ds.ndim == 2 and ds.shape[1] == 3:
        if ds.shape[0] == 0:
            return np.broadcast_to(default, (n_rays, 3)).copy()
        if ds.shape[0] == 1:
            d = _normalize_dir3(ds[0, :])
            return np.broadcast_to(d, (n_rays, 3)).copy()
        if ds.shape[0] < n_rays:
            raise ValueError(
                f"Expected `ray_dir` length {n_rays} (or 1), got {ds.shape[0]}"
            )
        raw = np.asarray(ds[:n_rays, :], dtype=np.float64)
        norms = np.linalg.norm(raw, axis=1)
        valid = np.all(np.isfinite(raw), axis=1) & np.isfinite(norms) & (norms > 1e-15)
        out = np.broadcast_to(default, (n_rays, 3)).copy()
        out[valid] = raw[valid] / norms[valid, None]
        return out
    return np.broadcast_to(default, (n_rays, 3)).copy()


def _read_ray_dir(f: h5py.File) -> np.ndarray | None:
    return _read_ray_dir_at(f, 0)


def _read_ray_total_dl_at(f: h5py.File, index: int) -> float | None:
    if "ray_total_dl" not in f:
        return None
    ds = f["ray_total_dl"]
    if ds.ndim == 0:
        val = float(ds[()])
        return val if math.isfinite(val) else None
    if ds.size == 0:
        return None
    if ds.size == 1:
        val = float(np.asarray(ds[...], dtype=np.float64).ravel()[0])
        return val if math.isfinite(val) else None
    if ds.ndim == 1:
        if 0 <= index < ds.shape[0]:
            val = float(ds[index])
            return val if math.isfinite(val) else None
        return None
    if ds.ndim == 2 and ds.shape[1] == 1:
        if 0 <= index < ds.shape[0]:
            val = float(ds[index, 0])
            return val if math.isfinite(val) else None
        return None
    arr = np.asarray(ds[...], dtype=np.float64).ravel()
    if 0 <= index < arr.size:
        val = float(arr[index])
        return val if math.isfinite(val) else None
    return None


def _read_ray_total_dls(f: h5py.File, n_rays: int) -> np.ndarray | None:
    if "ray_total_dl" not in f:
        return None
    ds = f["ray_total_dl"]
    arr = np.asarray(ds[...], dtype=np.float64).ravel()
    if arr.size == 0:
        return None
    if n_rays <= 0:
        return np.zeros((0,), dtype=np.float64)
    if arr.size == 1:
        val = float(arr[0])
        return np.full(
            n_rays, val if math.isfinite(val) else np.nan, dtype=np.float64
        )
    if arr.size < n_rays:
        raise ValueError(
            f"Expected `ray_total_dl` length {n_rays} (or 1), got {arr.size}"
        )
    out = arr[:n_rays].astype(np.float64, copy=True)
    out[~np.isfinite(out)] = np.nan
    return out


def _read_ray_total_dl(f: h5py.File) -> float | None:
    return _read_ray_total_dl_at(f, 0)


def _detect_file_kind(f: h5py.File) -> str:
    keys = set(f.keys())
    if "wave" in keys and "flux" in keys:
        return "abs_spectra"
    if "result" in keys and ("ray_pos" in keys or "field" in f.attrs):
        return "los_integral"
    raise ValueError(
        f"Unrecognized SALSA HDF5 layout; root datasets={sorted(keys)}"
    )


def _discover_lines(f: h5py.File) -> tuple[list[str], list[str], list[str], list[str], list[str]]:
    tau_lines: list[str] = []
    ew_lines: list[str] = []
    n_lines: list[str] = []
    v90_lines: list[str] = []
    for k in sorted(f.keys()):
        if k.startswith("tau_"):
            tau_lines.append(k[4:])
        elif k.startswith("EW_"):
            ew_lines.append(k[3:])
        elif k.startswith("N_"):
            n_lines.append(k[2:])
        elif k.startswith("v90_"):
            v90_lines.append(k[4:])

    line_names = [
        ln.replace(" ", "_") for ln in _decode_str_list(f.attrs.get("lineNames"))
    ]
    if not line_names:
        seen: list[str] = []
        for group in (tau_lines, ew_lines, n_lines, v90_lines):
            for ln in group:
                if ln not in seen:
                    seen.append(ln)
        line_names = seen

    return line_names, tau_lines, ew_lines, n_lines, v90_lines


def _infer_box_and_h(
    f: h5py.File, box_size: float | None, little_h: float | None
) -> tuple[float, float]:
    sim_key = _attr_str(f.attrs, "simName", "").lower()
    default_box, default_h = SIM_DEFAULT_BOX_CKPC_H.get(
        sim_key, (0.0, TNG_DEFAULT_LITTLE_H)
    )

    h = little_h if (little_h is not None and little_h > 0.0) else default_h
    if box_size is not None and box_size > 0.0:
        L = box_size
    else:
        attr_box = _attr_float(f.attrs, "BoxSize")
        if attr_box is not None and attr_box > 0.0:
            L = attr_box
        elif default_box > 0.0:
            L = default_box
        else:
            dl = _read_ray_total_dl(f)
            L = dl if (dl is not None and dl > 0.0) else 0.0
    return float(L), float(h)


def inspect_file(path: Path) -> dict[str, Any]:
    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = _attr_float(f.attrs, "redshift", 0.0)
        snapshot = _attr_int(f.attrs, "snapshot")
        ray_dir = _read_ray_dir(f)
        ray_total_dl = _read_ray_total_dl(f)
        has_ray_geom = "ray_pos" in f

        if kind == "los_integral":
            res_ds = f["result"]
            count = _attr_int(f.attrs, "count", int(res_ds.shape[0]))
            field = _attr_str(f.attrs, "field", "")
            units = _attr_str(
                f.attrs,
                "units",
                "pc cm^-3" if field.lower() == "dm" else "rad m^-2" if field.lower() == "frm" else "",
            )
            return {
                "file_kind": "los_integral",
                "path": str(path),
                "sim_name": sim_name,
                "redshift": redshift,
                "snapshot": snapshot,
                "field": field,
                "units": units,
                "count": count,
                "has_ray_geometry": has_ray_geom,
                "ray_dir": ray_dir.tolist() if ray_dir is not None else None,
                "ray_total_dl": ray_total_dl,
            }

        wave_ds = f["wave"]
        flux_ds = f["flux"]
        n_wave = int(wave_ds.shape[0])
        n_spec = int(flux_ds.shape[0]) if flux_ds.ndim >= 2 else 1
        count = _attr_int(f.attrs, "count", n_spec)
        instrument = _attr_str(f.attrs, "instrument", "idealized")
        line_names, tau_lines, ew_lines, n_lines, v90_lines = _discover_lines(f)

        wave_min_a = float(wave_ds[0]) if n_wave > 0 else None
        wave_max_a = float(wave_ds[-1]) if n_wave > 0 else None

        return {
            "file_kind": "abs_spectra",
            "path": str(path),
            "sim_name": sim_name,
            "redshift": redshift,
            "snapshot": snapshot,
            "instrument": instrument,
            "count": count,
            "n_spec": n_spec,
            "n_wave": n_wave,
            "wave_min_a": wave_min_a,
            "wave_max_a": wave_max_a,
            "line_names": line_names,
            "available_tau_lines": tau_lines,
            "available_ew_lines": ew_lines,
            "available_n_lines": n_lines,
            "available_v90_lines": v90_lines,
            "has_column_density": len(n_lines) > 0,
            "has_v90": len(v90_lines) > 0,
            "has_ray_geometry": has_ray_geom,
            "ray_dir": ray_dir.tolist() if ray_dir is not None else None,
            "ray_total_dl": ray_total_dl,
        }


def _periodic_min_image_vec(delta: np.ndarray, box_size: float) -> np.ndarray:
    if box_size <= 0.0 or not math.isfinite(box_size):
        return delta
    return np.mod(delta + 0.5 * box_size, box_size) - 0.5 * box_size


def match_subhalo(
    path: Path,
    pos_ckpc_h: tuple[float, float, float],
    box_size: float | None,
    max_b_kpc: float,
    limit: int,
    little_h: float | None,
    cutout_half_kpc: float,
) -> dict[str, Any]:
    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        if "ray_pos" not in f:
            raise ValueError("HDF5 file is missing required `ray_pos` dataset for subhalo matching")

        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = float(_attr_float(f.attrs, "redshift", 0.0) or 0.0)
        snapshot = _attr_int(f.attrs, "snapshot")
        L, h = _infer_box_and_h(f, box_size, little_h)
        scale_phys = 1.0 / ((1.0 + redshift) * h)

        # Vectorized 2D/3D periodic impact parameter calculation (never reads 2D flux/tau!)
        ray_pos = np.asarray(f["ray_pos"][...], dtype=np.float64)
        if ray_pos.ndim != 2 or ray_pos.shape[1] != 3:
            raise ValueError(f"Expected `ray_pos` shape (N, 3), got {ray_pos.shape}")
        n_rays = int(ray_pos.shape[0])

        d_hats = _read_ray_dirs(f, n_rays)
        ray_total_dls = _read_ray_total_dls(f, n_rays)

        sub = np.array(pos_ckpc_h, dtype=np.float64)
        delta_ckpc_h = _periodic_min_image_vec(ray_pos - sub[None, :], L)
        delta_phys = delta_ckpc_h * scale_phys

        proj = np.sum(delta_phys * d_hats, axis=1)
        perp = delta_phys - proj[:, None] * d_hats
        b_kpc = np.sqrt(np.sum(perp * perp, axis=1))

        mask = b_kpc <= (max_b_kpc + 1e-12)
        cand_indices = np.flatnonzero(mask)
        if cand_indices.size > 0:
            cand_b = b_kpc[cand_indices]
            order = np.lexsort((cand_indices, cand_b))
            if limit > 0 and order.size > limit:
                order = order[:limit]
            sel_indices = cand_indices[order]
        else:
            sel_indices = np.array([], dtype=np.int64)

        def _ray_endpoints(idx: int) -> tuple[np.ndarray, float | None, list[float], list[float], float]:
            d_hat = d_hats[idx]
            ray_dl: float | None = None
            if ray_total_dls is not None:
                v = float(ray_total_dls[idx])
                if math.isfinite(v):
                    ray_dl = v
            full_len_kpc = (ray_dl * scale_phys) if (ray_dl is not None and ray_dl > 0.0) else 0.0
            half_len = min(cutout_half_kpc, 0.5 * full_len_kpc) if full_len_kpc > 0.0 else cutout_half_kpc
            p = perp[idx]
            p0 = (p - half_len * d_hat).tolist()
            p1 = (p + half_len * d_hat).tolist()
            az = float(math.degrees(math.atan2(p[1], p[0])) % 360.0)
            return d_hat, ray_dl, p0, p1, az

        matches: list[dict[str, Any]] = []
        if kind == "los_integral":
            res_ds = f["result"]
            field = _attr_str(f.attrs, "field", "")
            units = _attr_str(
                f.attrs,
                "units",
                "pc cm^-3" if field.lower() == "dm" else "rad m^-2" if field.lower() == "frm" else "",
            )
            for idx_np in sel_indices:
                idx = int(idx_np)
                d_hat, ray_dl, p0, p1, az = _ray_endpoints(idx)
                matches.append(
                    {
                        "ray_index": idx,
                        "b_kpc": float(b_kpc[idx]),
                        "azimuth_deg": az,
                        "ray_pos_ckpc_h": ray_pos[idx].tolist(),
                        "ray_dir": d_hat.tolist(),
                        "ray_total_dl": ray_dl,
                        "p0_kpc": p0,
                        "p1_kpc": p1,
                        "value": float(res_ds[idx]),
                    }
                )
            return {
                "file_kind": "los_integral",
                "sim_name": sim_name,
                "redshift": redshift,
                "snapshot": snapshot,
                "field": field,
                "units": units,
                "box_size_ckpc_h": L,
                "little_h": h,
                "subhalo_pos_ckpc_h": list(pos_ckpc_h),
                "max_b_kpc": max_b_kpc,
                "total_candidates": int(cand_indices.size),
                "matches": matches,
            }

        instrument = _attr_str(f.attrs, "instrument", "idealized")
        line_names, _, ew_lines, n_lines, v90_lines = _discover_lines(f)
        ew_set = set(ew_lines)
        n_set = set(n_lines)
        v90_set = set(v90_lines)

        for idx_np in sel_indices:
            idx = int(idx_np)
            d_hat, ray_dl, p0, p1, az = _ray_endpoints(idx)

            line_metrics: dict[str, dict[str, float | None]] = {}
            for ln in line_names:
                ew_obs = float(f[f"EW_{ln}"][idx]) if ln in ew_set else None
                ew_rest = (ew_obs / (1.0 + redshift)) if (ew_obs is not None and math.isfinite(ew_obs)) else None
                n_val = float(f[f"N_{ln}"][idx]) if ln in n_set else None
                if n_val is not None and math.isfinite(n_val) and n_val > 0.0:
                    log10_n = math.log10(n_val) if n_val > 30.0 else n_val
                else:
                    log10_n = None
                v90 = float(f[f"v90_{ln}"][idx]) if ln in v90_set else None
                if v90 is not None and not math.isfinite(v90):
                    v90 = None
                line_metrics[ln] = {
                    "ew_obs_a": ew_obs,
                    "ew_rest_a": ew_rest,
                    "n_cm2": n_val,
                    "log10_n_cm2": log10_n,
                    "v90_kms": v90,
                }

            matches.append(
                {
                    "ray_index": idx,
                    "b_kpc": float(b_kpc[idx]),
                    "azimuth_deg": az,
                    "ray_pos_ckpc_h": ray_pos[idx].tolist(),
                    "ray_dir": d_hat.tolist(),
                    "ray_total_dl": ray_dl,
                    "p0_kpc": p0,
                    "p1_kpc": p1,
                    "lines": line_metrics,
                }
            )

        return {
            "file_kind": "abs_spectra",
            "sim_name": sim_name,
            "redshift": redshift,
            "snapshot": snapshot,
            "instrument": instrument,
            "line_names": line_names,
            "has_column_density": len(n_lines) > 0,
            "has_v90": len(v90_lines) > 0,
            "box_size_ckpc_h": L,
            "little_h": h,
            "subhalo_pos_ckpc_h": list(pos_ckpc_h),
            "max_b_kpc": max_b_kpc,
            "total_candidates": int(cand_indices.size),
            "matches": matches,
        }


def extract_spectrum(path: Path, index: int) -> dict[str, Any]:
    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = float(_attr_float(f.attrs, "redshift", 0.0) or 0.0)
        snapshot = _attr_int(f.attrs, "snapshot")

        if kind == "los_integral":
            res_ds = f["result"]
            n_spec = int(res_ds.shape[0])
            if index < 0 or index >= n_spec:
                raise IndexError(f"ray index {index} out of bounds for count={n_spec}")
            ray_dir = _read_ray_dir_at(f, index)
            ray_total_dl = _read_ray_total_dl_at(f, index)
            field = _attr_str(f.attrs, "field", "")
            units = _attr_str(
                f.attrs,
                "units",
                "pc cm^-3" if field.lower() == "dm" else "rad m^-2" if field.lower() == "frm" else "",
            )
            ray_pos = (
                np.asarray(f["ray_pos"][index], dtype=np.float64).tolist()
                if "ray_pos" in f
                else None
            )
            return {
                "file_kind": "los_integral",
                "sim_name": sim_name,
                "redshift": redshift,
                "snapshot": snapshot,
                "field": field,
                "units": units,
                "count": _attr_int(f.attrs, "count", n_spec),
                "ray_index": index,
                "value": float(res_ds[index]),
                "ray_pos": ray_pos,
                "ray_dir": ray_dir.tolist() if ray_dir is not None else None,
                "ray_total_dl": ray_total_dl,
            }

        flux_ds = f["flux"]
        n_spec = int(flux_ds.shape[0]) if flux_ds.ndim >= 2 else 1
        if index < 0 or index >= n_spec:
            raise IndexError(f"ray index {index} out of bounds for count={n_spec}")

        ray_dir = _read_ray_dir_at(f, index)
        ray_total_dl = _read_ray_total_dl_at(f, index)

        wave = np.asarray(f["wave"][...], dtype=np.float64).tolist()
        flux_row = (
            np.asarray(flux_ds[index, :], dtype=np.float64).tolist()
            if flux_ds.ndim >= 2
            else np.asarray(flux_ds[...], dtype=np.float64).tolist()
        )
        instrument = _attr_str(f.attrs, "instrument", "idealized")
        line_names, tau_lines, ew_lines, n_lines, v90_lines = _discover_lines(f)
        tau_set = set(tau_lines)
        ew_set = set(ew_lines)
        n_set = set(n_lines)
        v90_set = set(v90_lines)

        lines_out: dict[str, dict[str, Any]] = {}
        for ln in line_names:
            tau_vec: list[float] | None = None
            if ln in tau_set:
                tds = f[f"tau_{ln}"]
                tau_vec = (
                    np.asarray(tds[index, :], dtype=np.float64).tolist()
                    if tds.ndim >= 2
                    else np.asarray(tds[...], dtype=np.float64).tolist()
                )
            ew_obs = float(f[f"EW_{ln}"][index]) if ln in ew_set else None
            ew_rest = (ew_obs / (1.0 + redshift)) if (ew_obs is not None and math.isfinite(ew_obs)) else None
            n_val = float(f[f"N_{ln}"][index]) if ln in n_set else None
            if n_val is not None and math.isfinite(n_val) and n_val > 0.0:
                log10_n = math.log10(n_val) if n_val > 30.0 else n_val
            else:
                log10_n = None
            v90 = float(f[f"v90_{ln}"][index]) if ln in v90_set else None
            if v90 is not None and not math.isfinite(v90):
                v90 = None

            lines_out[ln] = {
                "tau": tau_vec,
                "ew_obs_a": ew_obs,
                "ew_rest_a": ew_rest,
                "n_cm2": n_val,
                "log10_n_cm2": log10_n,
                "v90_kms": v90,
            }

        ray_pos = (
            np.asarray(f["ray_pos"][index], dtype=np.float64).tolist()
            if "ray_pos" in f
            else None
        )

        return {
            "file_kind": "abs_spectra",
            "sim_name": sim_name,
            "redshift": redshift,
            "snapshot": snapshot,
            "instrument": instrument,
            "count": _attr_int(f.attrs, "count", n_spec),
            "ray_index": index,
            "line_names": line_names,
            "wave": wave,
            "flux": flux_row,
            "lines": lines_out,
            "ray_pos": ray_pos,
            "ray_dir": ray_dir.tolist() if ray_dir is not None else None,
            "ray_total_dl": ray_total_dl,
        }


def _sanitize_json(obj: Any) -> Any:
    """Recursively sanitize floats and NumPy values so strict JSON (`allow_nan=False`) always succeeds.

    Non-finite float scalars (`NaN`, `+Inf`, `-Inf`) are converted to `None` (`null` in JSON);
    NumPy scalars/arrays are converted to native Python types with non-finite entries sanitized.
    """
    if obj is None or isinstance(obj, (bool, int, str)):
        return obj
    if isinstance(obj, (float, np.floating)):
        v = float(obj)
        return v if math.isfinite(v) else None
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.ndarray):
        if np.issubdtype(obj.dtype, np.floating):
            return [float(x) if math.isfinite(float(x)) else None for x in obj.tolist()] if obj.ndim == 1 else _sanitize_json(obj.tolist())
        return _sanitize_json(obj.tolist())
    if isinstance(obj, dict):
        return {str(k): _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(item) for item in obj]
    return obj


def _parse_pos3(raw: str) -> tuple[float, float, float]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 3:
        raise ValueError(f"Expected 3 comma-separated coordinates x,y,z, got: {raw!r}")
    vals = tuple(float(p) for p in parts)
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"Coordinates must be finite numbers, got: {raw!r}")
    return vals  # type: ignore[return-value]


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="IllustrisTNG SALSA Synthetic Absorption Spectra HDF5 Bridge"
    )
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--inspect", metavar="HDF5_PATH", help="Header/schema inspection (fast, no 2D reads)")
    mode.add_argument("--match-subhalo", metavar="HDF5_PATH", help="Vectorized 2D periodic subhalo sightline matcher")
    mode.add_argument("--extract", metavar="HDF5_PATH", help="Extract a single spectrum or LOS integral by index")

    parser.add_argument("--pos", "--center", dest="pos", help="Subhalo position x,y,z in ckpc/h")
    parser.add_argument("--box-size", type=float, default=None, help="Simulation BoxSize in ckpc/h")
    parser.add_argument("--max-b-kpc", "--radius-kpc", dest="max_b_kpc", type=float, default=250.0, help="Max impact parameter in physical kpc")
    parser.add_argument("--limit", "--max-rays", dest="limit", type=int, default=64, help="Maximum matched sightlines to return")
    parser.add_argument("--little-h", type=float, default=None, help="Dimensionless Hubble parameter h (default inferred from sim)")
    parser.add_argument("--cutout-half-kpc", type=float, default=250.0, help="Half-length for cutout-clipped p0/p1 [physical kpc]")
    parser.add_argument("--index", type=int, default=None, help="Zero-based sightline index for --extract")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    try:
        if args.inspect:
            path = Path(args.inspect)
            if not path.is_file():
                raise FileNotFoundError(f"HDF5 file not found: {path}")
            payload = inspect_file(path)
        elif args.match_subhalo:
            path = Path(args.match_subhalo)
            if not path.is_file():
                raise FileNotFoundError(f"HDF5 file not found: {path}")
            if not args.pos:
                raise ValueError("--match-subhalo requires --pos x,y,z")
            pos = _parse_pos3(args.pos)
            payload = match_subhalo(
                path=path,
                pos_ckpc_h=pos,
                box_size=args.box_size,
                max_b_kpc=args.max_b_kpc,
                limit=args.limit,
                little_h=args.little_h,
                cutout_half_kpc=args.cutout_half_kpc,
            )
        else:
            path = Path(args.extract)
            if not path.is_file():
                raise FileNotFoundError(f"HDF5 file not found: {path}")
            if args.index is None:
                raise ValueError("--extract requires --index N")
            payload = extract_spectrum(path=path, index=args.index)

        serialized = json.dumps(_sanitize_json(payload), allow_nan=False)
        sys.stdout.write(serialized + "\n")
        return 0
    except Exception as exc:
        sys.stderr.write(json.dumps({"error": str(exc)}, allow_nan=False) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
