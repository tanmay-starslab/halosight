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

try:
    from _hdf5_common import _attr_float, _attr_str, _sanitize_json
except ImportError:
    try:
        from scripts._hdf5_common import _attr_float, _attr_str, _sanitize_json
    except ImportError:
        _script_dir = str(Path(__file__).resolve().parent)
        if _script_dir not in sys.path:
            sys.path.insert(0, _script_dir)
        try:
            from _hdf5_common import _attr_float, _attr_str, _sanitize_json
        except ImportError:
            # Standalone single-file fallback when deployed without sibling `_hdf5_common.py`.
            def _decode_scalar_str(val: Any, *, errors: str = "ignore") -> str:
                if isinstance(val, (bytes, bytearray)):
                    return val.decode("utf-8", errors=errors)
                if not isinstance(val, (str, bytes, bytearray)):
                    try:
                        item_fn = getattr(val, "item", None)
                    except Exception:
                        item_fn = None
                    if callable(item_fn):
                        try:
                            item = item_fn()
                            if isinstance(item, (bytes, bytearray)):
                                return item.decode("utf-8", errors=errors)
                            return str(item)
                        except Exception:
                            pass
                return str(val)

            def _attr_str(val_or_attrs: Any, key: str | None = None, default: str = "") -> str:
                if key is None:
                    return _decode_scalar_str(val_or_attrs, errors="ignore")
                if (
                    val_or_attrs is None
                    or isinstance(val_or_attrs, (str, bytes, bytearray))
                    or not hasattr(val_or_attrs, "__contains__")
                ):
                    return default
                try:
                    if key not in val_or_attrs:
                        return default
                    return _decode_scalar_str(val_or_attrs[key], errors="replace").strip()
                except Exception:
                    return default

            def _parse_finite_float(val: Any, default: float | None) -> float | None:
                try:
                    if isinstance(val, (dict, set, frozenset)):
                        return default
                    ravel_fn = getattr(val, "ravel", None)
                    if callable(ravel_fn):
                        flat = ravel_fn()
                        if len(flat) == 0:
                            return default
                        val = flat[0]
                    elif hasattr(val, "__len__") and not (
                        isinstance(val, (str, bytes, bytearray))
                        or (isinstance(val, memoryview) and val.format in ("B", "b", "c"))
                    ):
                        if len(val) == 0:
                            return default
                        val = val[0]
                    f = float(val)
                    return f if math.isfinite(f) else default
                except Exception:
                    return default

            def _attr_float(
                val_or_attrs: Any,
                key_or_default: Any = None,
                default: float | None = None,
            ) -> float | None:
                if isinstance(key_or_default, str):
                    key = key_or_default
                    if (
                        val_or_attrs is None
                        or isinstance(val_or_attrs, (str, bytes, bytearray))
                        or not hasattr(val_or_attrs, "__contains__")
                    ):
                        return default
                    try:
                        if key not in val_or_attrs:
                            return default
                        val = val_or_attrs[key]
                    except Exception:
                        return default
                    return _parse_finite_float(val, default)
                return _parse_finite_float(val_or_attrs, key_or_default)

            _MAX_JSON_DEPTH = 64

            def _sanitize_json_inner(obj: Any, seen: set[int], depth: int) -> Any:
                if depth > _MAX_JSON_DEPTH:
                    return None
                if obj is None or isinstance(obj, (bool, int, str)):
                    return obj
                if isinstance(obj, (bytes, bytearray)):
                    return obj.decode("utf-8", errors="replace")
                if isinstance(obj, float):
                    return obj if math.isfinite(obj) else None
                if isinstance(obj, dict):
                    obj_id = id(obj)
                    if obj_id in seen:
                        return None
                    seen.add(obj_id)
                    try:
                        return {str(k): _sanitize_json_inner(v, seen, depth + 1) for k, v in obj.items()}
                    finally:
                        seen.discard(obj_id)
                if isinstance(obj, (list, tuple)):
                    obj_id = id(obj)
                    if obj_id in seen:
                        return None
                    seen.add(obj_id)
                    try:
                        return [_sanitize_json_inner(item, seen, depth + 1) for item in obj]
                    finally:
                        seen.discard(obj_id)
                try:
                    tolist_fn = getattr(obj, "tolist", None)
                except AttributeError:
                    tolist_fn = None
                except Exception:
                    return None
                if callable(tolist_fn) and not isinstance(obj, (bytes, bytearray)):
                    try:
                        converted = tolist_fn()
                    except Exception:
                        return None
                    if converted is obj:
                        return None
                    return _sanitize_json_inner(converted, seen, depth + 1)
                try:
                    item_fn = getattr(obj, "item", None)
                except AttributeError:
                    item_fn = None
                except Exception:
                    return None
                if callable(item_fn):
                    try:
                        converted = item_fn()
                    except Exception:
                        return None
                    if converted is obj:
                        return None
                    return _sanitize_json_inner(converted, seen, depth + 1)
                return obj

            def _sanitize_json(obj: Any) -> Any:
                return _sanitize_json_inner(obj, set(), 0)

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
    if isinstance(val, (bytes, bytearray, np.bytes_)):
        return val.decode("utf-8", errors="replace").strip()
    if isinstance(val, np.ndarray) and val.ndim == 0:
        return _decode_str(val.item())
    return str(val).strip()


def _decode_str_list(val: Any) -> list[str]:
    if val is None or isinstance(val, (dict, set, frozenset)):
        return []
    if isinstance(val, (str, bytes, bytearray, np.bytes_)):
        s = _decode_str(val)
        return [s] if s else []
    arr = np.asarray(val).ravel()
    out: list[str] = []
    for item in arr:
        s = _decode_str(item)
        if s:
            out.append(s)
    return out


def _attr_int(attrs: Any, key: str, default: int | None = None) -> int | None:
    if key not in attrs:
        return default
    try:
        arr = np.asarray(attrs[key]).ravel()
        if arr.size == 0 or np.issubdtype(arr.dtype, np.bool_) or np.issubdtype(arr.dtype, np.complexfloating):
            return default
        return int(arr[0])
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


def _get_dataset(f: h5py.File, key: str) -> h5py.Dataset | None:
    if key not in f:
        return None
    try:
        obj = f[key]
    except (KeyError, OSError):
        return None
    return obj if isinstance(obj, h5py.Dataset) else None


def _read_ray_dir_at(f: h5py.File, index: int) -> np.ndarray | None:
    ds = _get_dataset(f, "ray_dir")
    if ds is None:
        return None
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
    ds = _get_dataset(f, "ray_dir")
    if ds is None:
        return np.broadcast_to(default, (n_rays, 3)).copy()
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


def _inspect_ray_dir_summary(f: h5py.File) -> tuple[np.ndarray | None, bool]:
    """Return `(shared_or_uniform_dir, is_per_ray)` without collapsing non-uniform `(N, 3)` datasets."""
    ds = _get_dataset(f, "ray_dir")
    if ds is None:
        return None, False
    if ds.ndim == 1 and ds.shape[0] == 3:
        return _normalize_dir3(ds[...]), False
    if ds.ndim == 2 and ds.shape[1] == 3:
        if ds.shape[0] == 0:
            return None, False
        if ds.shape[0] == 1:
            return _normalize_dir3(ds[0, :]), False
        # Multi-row (N, 3) dataset: per-ray metadata.
        first = _normalize_dir3(ds[0, :])
        last = _normalize_dir3(ds[-1, :])
        if not np.allclose(first, last, atol=1e-9, rtol=0.0):
            return None, True
        raw = np.asarray(ds[...], dtype=np.float64)
        norms = np.linalg.norm(raw, axis=1)
        valid = np.all(np.isfinite(raw), axis=1) & np.isfinite(norms) & (norms > 1e-15)
        if not np.all(valid):
            return None, True
        normed = raw / norms[:, None]
        if np.allclose(normed, first[None, :], atol=1e-9, rtol=0.0):
            return first, True
        return None, True
    return None, False


def _sky_plane_basis(d_hat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Construct a deterministic right-handed orthonormal basis `(e1, e2)` perpendicular to `d_hat`.

    Reduces to `e1 = (+1, 0, 0)`, `e2 = (0, +1, 0)` when `d_hat = (0, 0, +1)` so existing `+z`
    azimuth conventions are preserved.
    """
    d = _normalize_dir3(d_hat)
    ref = (
        np.array([1.0, 0.0, 0.0], dtype=np.float64)
        if abs(float(d[0])) < 0.9
        else np.array([0.0, 1.0, 0.0], dtype=np.float64)
    )
    e1 = ref - float(np.dot(ref, d)) * d
    e1 = e1 / float(np.linalg.norm(e1))
    e2 = np.cross(d, e1)
    return e1, e2


def _sky_plane_azimuth_deg(offset: np.ndarray, d_hat: np.ndarray) -> float:
    e1, e2 = _sky_plane_basis(d_hat)
    c1 = float(np.dot(offset, e1))
    c2 = float(np.dot(offset, e2))
    deg = float(math.degrees(math.atan2(c2, c1)) % 360.0)
    if not math.isfinite(deg) or deg >= 360.0:
        return 0.0
    return deg


def _read_ray_total_dl_at(f: h5py.File, index: int) -> float | None:
    ds = _get_dataset(f, "ray_total_dl")
    if ds is None:
        return None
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
    ds = _get_dataset(f, "ray_total_dl")
    if ds is None:
        return None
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


def _inspect_ray_total_dl_summary(f: h5py.File) -> tuple[float | None, bool]:
    """Return `(shared_or_uniform_dl, is_per_ray)` without collapsing non-uniform `(N,)` datasets."""
    ds = _get_dataset(f, "ray_total_dl")
    if ds is None:
        return None, False
    if ds.ndim == 0:
        val = float(ds[()])
        return (val if math.isfinite(val) else None), False
    if ds.size == 0:
        return None, False
    if ds.size == 1:
        val = float(np.asarray(ds[...], dtype=np.float64).ravel()[0])
        return (val if math.isfinite(val) else None), False
    # Multi-element dataset: per-ray metadata.
    first = _read_ray_total_dl_at(f, 0)
    last_idx = int(ds.shape[0] - 1) if ds.ndim >= 1 else int(ds.size - 1)
    last = _read_ray_total_dl_at(f, last_idx)
    if first is None or last is None or not math.isclose(first, last, rel_tol=1e-9, abs_tol=1e-12):
        return None, True
    arr = np.asarray(ds[...], dtype=np.float64).ravel()
    if not np.all(np.isfinite(arr)):
        return None, True
    if np.allclose(arr, first, rtol=1e-9, atol=1e-12):
        return first, True
    return None, True


def _detect_file_kind(f: h5py.File) -> str:
    keys = set(f.keys())
    if _get_dataset(f, "wave") is not None and _get_dataset(f, "flux") is not None:
        return "abs_spectra"
    if _get_dataset(f, "result") is not None and (_get_dataset(f, "ray_pos") is not None or "field" in f.attrs):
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
        if _get_dataset(f, k) is None:
            continue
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

    h = little_h if (little_h is not None and math.isfinite(little_h) and little_h > 0.0) else default_h
    if box_size is not None and math.isfinite(box_size) and box_size > 0.0:
        L = box_size
    else:
        attr_box = _attr_float(f.attrs, "BoxSize")
        if attr_box is not None and attr_box > 0.0:
            L = attr_box
        elif default_box > 0.0:
            L = default_box
        else:
            dl, _ = _inspect_ray_total_dl_summary(f)
            L = dl if (dl is not None and dl > 0.0) else 0.0
    return float(L), float(h)


def inspect_file(path: Path) -> dict[str, Any]:
    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = _attr_float(f.attrs, "redshift", 0.0)
        snapshot = _attr_int(f.attrs, "snapshot")
        ray_dir, ray_dir_per_ray = _inspect_ray_dir_summary(f)
        ray_total_dl, ray_total_dl_per_ray = _inspect_ray_total_dl_summary(f)
        has_ray_geom = _get_dataset(f, "ray_pos") is not None

        if kind == "los_integral":
            res_ds = f["result"]
            res_len = int(res_ds.shape[0]) if res_ds.ndim >= 1 else 0
            count = _attr_int(f.attrs, "count", res_len)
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
                "ray_dir_per_ray": ray_dir_per_ray,
                "ray_total_dl": ray_total_dl,
                "ray_total_dl_per_ray": ray_total_dl_per_ray,
            }

        wave_ds = f["wave"]
        flux_ds = f["flux"]
        n_wave = int(wave_ds.shape[0]) if wave_ds.ndim >= 1 else 0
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
            "ray_dir_per_ray": ray_dir_per_ray,
            "ray_total_dl": ray_total_dl,
            "ray_total_dl_per_ray": ray_total_dl_per_ray,
        }


def _periodic_min_image_vec(delta: np.ndarray, box_size: float) -> np.ndarray:
    if box_size <= 0.0 or not math.isfinite(box_size):
        return delta
    return np.mod(delta + 0.5 * box_size, box_size) - 0.5 * box_size


_NONZERO_PERIODIC_SHIFTS = tuple(
    (sx, sy, sz)
    for sx in (-1, 0, 1)
    for sy in (-1, 0, 1)
    for sz in (-1, 0, 1)
    if not (sx == 0 and sy == 0 and sz == 0)
)


def _require_finite_real(value: Any, name: str) -> float:
    if (
        isinstance(value, (bool, np.bool_))
        or not isinstance(value, (int, float, np.integer, np.floating))
    ):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    fval = float(value)
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return fval


def _require_int(value: Any, name: str) -> int:
    if isinstance(value, (bool, np.bool_)) or not isinstance(value, (int, np.integer)):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    return int(value)


def match_subhalo(
    path: Path,
    pos_ckpc_h: tuple[float, float, float],
    box_size: float | None,
    max_b_kpc: float,
    limit: int,
    little_h: float | None,
    cutout_half_kpc: float,
) -> dict[str, Any]:
    if (
        not isinstance(pos_ckpc_h, (tuple, list, np.ndarray))
        or (isinstance(pos_ckpc_h, np.ndarray) and pos_ckpc_h.ndim != 1)
        or len(pos_ckpc_h) != 3
    ):
        raise ValueError(f"Expected 3 finite coordinates x,y,z, got: {pos_ckpc_h!r}")
    pos_ckpc_h = (
        _require_finite_real(pos_ckpc_h[0], "pos_ckpc_h[0]"),
        _require_finite_real(pos_ckpc_h[1], "pos_ckpc_h[1]"),
        _require_finite_real(pos_ckpc_h[2], "pos_ckpc_h[2]"),
    )
    if box_size is not None:
        box_size = _require_finite_real(box_size, "box_size")
    if little_h is not None:
        little_h = _require_finite_real(little_h, "little_h")
    max_b_kpc = _require_finite_real(max_b_kpc, "max_b_kpc")
    if max_b_kpc < 0.0:
        raise ValueError(f"max_b_kpc must be a finite non-negative number, got {max_b_kpc!r}")
    cutout_half_kpc = _require_finite_real(cutout_half_kpc, "cutout_half_kpc")
    if cutout_half_kpc < 0.0:
        raise ValueError(f"cutout_half_kpc must be a finite non-negative number, got {cutout_half_kpc!r}")
    limit = _require_int(limit, "limit")
    if limit < 0:
        raise ValueError(f"limit must be a non-negative integer, got {limit!r}")

    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        ray_pos_ds = _get_dataset(f, "ray_pos")
        if ray_pos_ds is None:
            raise ValueError("HDF5 file is missing required `ray_pos` dataset for subhalo matching")

        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = float(_attr_float(f.attrs, "redshift", 0.0) or 0.0)
        if 1.0 + redshift <= 0.0:
            raise ValueError(f"Invalid redshift {redshift}; expected redshift > -1")
        snapshot = _attr_int(f.attrs, "snapshot")
        L, h = _infer_box_and_h(f, box_size, little_h)
        scale_phys = 1.0 / ((1.0 + redshift) * h)
        periodic = L > 0.0 and math.isfinite(L)

        # Vectorized 2D/3D periodic impact parameter calculation (never reads 2D flux/tau!)
        ray_pos = np.asarray(ray_pos_ds[...], dtype=np.float64)
        if ray_pos.ndim != 2 or ray_pos.shape[1] != 3:
            raise ValueError(f"Expected `ray_pos` shape (N, 3), got {ray_pos.shape}")
        n_rays = int(ray_pos.shape[0])

        d_hats = _read_ray_dirs(f, n_rays)
        ray_total_dls = _read_ray_total_dls(f, n_rays)

        sub = np.array(pos_ckpc_h, dtype=np.float64)

        if ray_total_dls is None:
            finite_mask = np.zeros(n_rays, dtype=bool)
        else:
            has_pos_dl = np.isfinite(ray_total_dls) & (ray_total_dls > 0.0)
            if periodic:
                finite_mask = has_pos_dl & (ray_total_dls < L - 1e-9 * L)
            else:
                finite_mask = has_pos_dl

        b_kpc = np.empty(n_rays, dtype=np.float64)
        closest_phys = np.empty((n_rays, 3), dtype=np.float64)

        # 1. Finite ray segments (0 < ray_total_dl < box_size, or non-periodic positive dl):
        #    clamp along-ray closest approach to [0, ray_total_dl] via segment midpoint.
        finite_idx = np.flatnonzero(finite_mask)
        finite_best_mid: np.ndarray | None = None
        finite_best_u: np.ndarray | None = None
        finite_pos_map: dict[int, int] = {}
        if finite_idx.size > 0:
            if ray_total_dls is None:
                raise ValueError("Missing `ray_total_dl` array for finite ray segment matching")
            d_f = d_hats[finite_idx]
            half_dl = 0.5 * ray_total_dls[finite_idx]
            mid_ckpc_h = ray_pos[finite_idx] + half_dl[:, None] * d_f
            base_mid = _periodic_min_image_vec(mid_ckpc_h - sub[None, :], L)

            best_u = np.clip(-np.sum(base_mid * d_f, axis=1), -half_dl, half_dl)
            best_closest = base_mid + best_u[:, None] * d_f
            best_d2 = np.sum(best_closest * best_closest, axis=1)
            best_mid = base_mid.copy()

            if periodic:
                for sx, sy, sz in _NONZERO_PERIODIC_SHIFTS:
                    shift_vec = np.array([sx * L, sy * L, sz * L], dtype=np.float64)
                    shifted_mid = base_mid + shift_vec[None, :]
                    u_s = np.clip(-np.sum(shifted_mid * d_f, axis=1), -half_dl, half_dl)
                    c_s = shifted_mid + u_s[:, None] * d_f
                    d2_s = np.sum(c_s * c_s, axis=1)
                    better = (d2_s + 1e-12 * best_d2) < best_d2
                    if np.any(better):
                        best_d2[better] = d2_s[better]
                        best_u[better] = u_s[better]
                        best_closest[better] = c_s[better]
                        best_mid[better] = shifted_mid[better]

            closest_phys[finite_idx] = best_closest * scale_phys
            b_kpc[finite_idx] = np.sqrt(best_d2) * scale_phys
            finite_best_mid = best_mid
            finite_best_u = best_u

        # 2. Full-box / infinite periodic lines: minimize oblique distance across {-1, 0, +1}^3.
        line_idx = np.flatnonzero(~finite_mask)
        if line_idx.size > 0:
            d_l = d_hats[line_idx]
            base_delta = _periodic_min_image_vec(ray_pos[line_idx] - sub[None, :], L)
            proj = np.sum(base_delta * d_l, axis=1)
            best_perp = base_delta - proj[:, None] * d_l
            best_d2 = np.sum(best_perp * best_perp, axis=1)

            if periodic:
                oblique = np.max(np.abs(d_l), axis=1) < (1.0 - 1e-12)
                if np.any(oblique):
                    ob_base = base_delta[oblique]
                    ob_d = d_l[oblique]
                    ob_best_perp = best_perp[oblique].copy()
                    ob_best_d2 = best_d2[oblique].copy()
                    for sx, sy, sz in _NONZERO_PERIODIC_SHIFTS:
                        shift_vec = np.array([sx * L, sy * L, sz * L], dtype=np.float64)
                        shifted = ob_base + shift_vec[None, :]
                        p_s = shifted - np.sum(shifted * ob_d, axis=1)[:, None] * ob_d
                        d2_s = np.sum(p_s * p_s, axis=1)
                        better = (d2_s + 1e-12 * ob_best_d2) < ob_best_d2
                        if np.any(better):
                            ob_best_d2[better] = d2_s[better]
                            ob_best_perp[better] = p_s[better]
                    best_perp[oblique] = ob_best_perp
                    best_d2[oblique] = ob_best_d2

            closest_phys[line_idx] = best_perp * scale_phys
            b_kpc[line_idx] = np.sqrt(best_d2) * scale_phys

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

        if finite_idx.size > 0 and sel_indices.size > 0:
            # Map only selected finite-segment indices to their slot in finite_best_mid/finite_best_u.
            sel_finite = sel_indices[finite_mask[sel_indices]]
            if sel_finite.size > 0:
                positions = np.searchsorted(finite_idx, sel_finite)
                for idx_val, pos_val in zip(sel_finite.tolist(), positions.tolist()):
                    finite_pos_map[int(idx_val)] = int(pos_val)

        def _ray_endpoints(idx: int) -> tuple[np.ndarray, float | None, list[float], list[float], float]:
            d_hat = d_hats[idx]
            ray_dl: float | None = None
            if ray_total_dls is not None:
                v = float(ray_total_dls[idx])
                if math.isfinite(v):
                    ray_dl = v
            p = closest_phys[idx]
            az = _sky_plane_azimuth_deg(p, d_hat)
            if finite_mask[idx] and finite_best_mid is not None and finite_best_u is not None:
                slot = finite_pos_map[idx]
                mid_p = finite_best_mid[slot] * scale_phys
                u_star = float(finite_best_u[slot] * scale_phys)
                half_seg = 0.5 * (ray_dl if ray_dl is not None else 0.0) * scale_phys
                if cutout_half_kpc > 0.0 and math.isfinite(cutout_half_kpc):
                    u0 = max(-half_seg, u_star - cutout_half_kpc)
                    u1 = min(half_seg, u_star + cutout_half_kpc)
                else:
                    u0 = -half_seg
                    u1 = half_seg
                p0 = (mid_p + u0 * d_hat).tolist()
                p1 = (mid_p + u1 * d_hat).tolist()
            else:
                full_len_kpc = (ray_dl * scale_phys) if (ray_dl is not None and ray_dl > 0.0) else 0.0
                if cutout_half_kpc > 0.0 and math.isfinite(cutout_half_kpc):
                    half_len = min(cutout_half_kpc, 0.5 * full_len_kpc) if full_len_kpc > 0.0 else cutout_half_kpc
                else:
                    half_len = 0.5 * full_len_kpc
                p0 = (p - half_len * d_hat).tolist()
                p1 = (p + half_len * d_hat).tolist()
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
    index = _require_int(index, "ray index")
    with h5py.File(path, "r") as f:
        kind = _detect_file_kind(f)
        sim_name = _attr_str(f.attrs, "simName", "")
        redshift = float(_attr_float(f.attrs, "redshift", 0.0) or 0.0)
        snapshot = _attr_int(f.attrs, "snapshot")
        ray_pos_ds = _get_dataset(f, "ray_pos")

        if kind == "los_integral":
            res_ds = f["result"]
            if res_ds.ndim < 1:
                raise ValueError("LOS integral `result` dataset must have at least 1 dimension")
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
                np.asarray(ray_pos_ds[index], dtype=np.float64).tolist()
                if ray_pos_ds is not None and ray_pos_ds.ndim >= 1 and 0 <= index < ray_pos_ds.shape[0]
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
            ew_rest = (
                (ew_obs / (1.0 + redshift))
                if (ew_obs is not None and math.isfinite(ew_obs) and (1.0 + redshift) > 0.0)
                else None
            )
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
            np.asarray(ray_pos_ds[index], dtype=np.float64).tolist()
            if ray_pos_ds is not None and ray_pos_ds.ndim >= 1 and 0 <= index < ray_pos_ds.shape[0]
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


def _parse_pos3(raw: str) -> tuple[float, float, float]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 3:
        raise ValueError(f"Expected 3 comma-separated coordinates x,y,z, got: {raw!r}")
    vals = tuple(float(p) for p in parts)
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"Coordinates must be finite numbers, got: {raw!r}")
    return vals  # type: ignore[return-value]


def _attach_signed_lists(argv: list[str], options: tuple[str, ...]) -> list[str]:
    """Rewrite `OPT -1,2,3` as `OPT=-1,2,3` for the given options (#1412).

    argparse only takes a separate token starting with `-` as a value when it is a single plain
    number (`-1`, `-0.5`), so a comma list with a negative first entry was read as an unknown flag.
    """
    out: list[str] = []
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "--":
            return out + argv[i:]
        nxt = argv[i + 1] if i + 1 < len(argv) else None
        if tok in options and nxt is not None and nxt.startswith("-"):
            try:
                [float(p) for p in nxt.split(",")]
            except ValueError:
                pass  # not a number list (e.g. the next option): leave it to argparse
            else:
                out.append(f"{tok}={nxt}")
                i += 2
                continue
        out.append(tok)
        i += 1
    return out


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
    argv = sys.argv[1:] if argv is None else argv
    args = parser.parse_args(_attach_signed_lists(argv, ("--pos", "--center")))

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
