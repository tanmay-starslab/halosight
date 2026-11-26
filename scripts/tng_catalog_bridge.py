#!/usr/bin/env python3
"""Zero-C-dependency HDF5 Catalog Bridge for Cosmic Gas Studio (`cgs-server`).

Inspects and extracts IllustrisTNG supplementary catalogs (`stellar_circs`, `hih2_galaxy`,
`stellar_assembly`, `sfr_catalog`, `morphs_kinematic`, `morphs_deeplearn`, `sdss_photometry`,
`skirt_morphs`, `disperse`, `halo_structure`, `aperture_masses`, `tng_cluster_coolcore`,
`tng_cluster_relaxedness`, `blackhole_*`, `fof_subhalo_tab_*`), CAESAR/SIMBA HDF5 catalogs
(`galaxy_data`, `halo_data`), FIRE-2 HDF5, and EAGLE Subfind catalogs into clean JSON on stdout.

Usage:
  python3 scripts/tng_catalog_bridge.py --inspect <path_or_dir>
  python3 scripts/tng_catalog_bridge.py --extract <path> [--snapshot 99] [--group Subhalo] [--max-rows 100000]
  python3 scripts/tng_catalog_bridge.py --generate-demo-tng-bundle <out_dir>
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

import h5py
import numpy as np


CATALOG_EXTENSIONS = {".hdf5", ".h5"}
ID_DATASET_CANDIDATES = (
    "SubfindID",
    "subfind_id",
    "SubhaloID",
    "subhalo_id",
    "subhalo_ID",
    "id_subhalo",
    "GroupID",
    "group_ID",
    "group_id",
    "GroupNumber",
    "galaxy_id",
    "halo_id",
    "id",
    "ID",
)


def _scalar_attr(attrs: Any, key: str) -> float | None:
    if key not in attrs:
        return None
    val = attrs[key]
    try:
        arr = np.asarray(val).ravel()
        if arr.size == 0:
            return None
        f = float(arr[0])
        return f if math.isfinite(f) else None
    except Exception:
        return None


def _read_header_meta(f: h5py.File) -> dict[str, Any]:
    meta: dict[str, Any] = {}
    hdr = f.get("Header")
    if isinstance(hdr, h5py.Group):
        for k in ("HubbleParam", "BoxSize", "Redshift", "Time", "Omega0", "OmegaLambda"):
            v = _scalar_attr(hdr.attrs, k)
            if v is not None:
                meta[k] = v
    # Check CAESAR / root simulation_attributes
    sim_attrs = f.get("simulation_attributes")
    if isinstance(sim_attrs, h5py.Group):
        for k, out_k in (
            ("hubble_constant", "HubbleParam"),
            ("boxsize", "BoxSize"),
            ("redshift", "Redshift"),
            ("scale_factor", "Time"),
        ):
            if out_k not in meta:
                v = _scalar_attr(sim_attrs.attrs, k)
                if v is not None:
                    meta[out_k] = v
    for k in ("HubbleParam", "BoxSize", "Redshift", "Time"):
        if k not in meta:
            v = _scalar_attr(f.attrs, k)
            if v is not None:
                meta[k] = v
    return meta


def _detect_family(filename: str, dataset_paths: list[str]) -> str:
    fname = filename.lower()
    lower_cols = [p.lower() for p in dataset_paths]

    def has_col(needle: str) -> bool:
        return any(needle in c for c in lower_cols)

    if has_col("circabove07") or has_col("circtwicebelow0") or "stellar_circs" in fname:
        return "TngStellarCircs"
    if has_col("m_h2_") or has_col("m_hi") or has_col("m_neutral_h") or "hih2" in fname:
        return "TngHiH2"
    if (
        has_col("stellarmassexsitu")
        or has_col("stellarmassinsitu")
        or has_col("nummajormergerstotal")
        or "stellar_assembly" in fname
    ):
        return "TngStellarAssembly"
    if has_col("sfr_msunperyrs_in_rad") or "sfr_catalog" in fname:
        return "TngSfrCatalog"
    if has_col("f_cold_disk") or has_col("kappa_rot") or "morphs_kinematic" in fname:
        return "TngMorphsKinematic"
    if has_col("p_late") or has_col("t_type") or "morphs_deeplearn" in fname:
        return "TngMorphsDeepLearn"
    if has_col("subhalo_stellarphot") or "sdss_phot" in fname or "photometry" in fname:
        return "TngSdssPhotometry"
    if (has_col("gini") and has_col("m20")) or has_col("sersic_n") or "skirt" in fname:
        return "TngSkirtMorphs"
    if has_col("d_skel") or has_col("d_saddle") or has_col("d_minima") or "disperse" in fname:
        return "TngDisperse"
    if (
        has_col("t_cool_0")
        or has_col("tcool_0")
        or has_col("k0_kev")
        or has_col("c_sb")
        or "coolcore" in fname
        or "cool_core" in fname
    ):
        return "TngClusterCoolCore"
    if (
        has_col("f_sub")
        or has_col("offset_com")
        or has_col("virial_ratio")
        or "relaxedness" in fname
    ):
        return "TngClusterRelaxedness"
    if has_col("c200c") or has_col("spin_bullock") or "halo_structure" in fname:
        return "TngHaloStructure"
    if has_col("m_star_30kpc") or has_col("m_tot_30kpc") or "aperture_mass" in fname:
        return "TngApertureMasses"
    if (
        has_col("bh_cumegy")
        or has_col("id_out")
        or has_col("lambda_edd")
        or "blackhole" in fname
    ):
        return "TngBlackholeSummary"
    if (
        has_col("galaxy_data")
        or has_col("halo_data")
        or "caesar" in fname
        or "simba" in fname
    ):
        return "CaesarSimba"
    if "eagle" in fname or has_col("groupnumber"):
        return "EagleSubfind"
    if "fire" in fname or "m12i" in fname or "m12f" in fname:
        return "Fire2Catalog"
    if (
        "fof_subhalo_tab" in fname
        or "groups_" in fname
        or has_col("subhalomasstype")
        or has_col("group_m_crit200")
        or has_col("subhalosfr")
    ):
        return "TngGroupCatalog"
    return "GenericTabular"


def _collect_group_datasets(grp: h5py.Group, prefix: str = "", depth: int = 0) -> list[tuple[str, h5py.Dataset]]:
    out: list[tuple[str, h5py.Dataset]] = []
    if depth > 3:
        return out
    for key in grp.keys():
        obj = grp[key]
        rel = f"{prefix}/{key}" if prefix else key
        if isinstance(obj, h5py.Dataset):
            out.append((rel, obj))
        elif isinstance(obj, h5py.Group) and key not in ("Header", "Parameters", "Config", "simulation_attributes"):
            # Recurse into dicts (CAESAR galaxy_data/dicts) or small nested groups
            if key in ("dicts", "masses", "radii", "metallicities", "velocity_dispersions", "rotations"):
                out.extend(_collect_group_datasets(obj, rel, depth + 1))
    return out


def _choose_target_group(
    f: h5py.File, snapshot: int | None, group_name: str | None
) -> tuple[str, h5py.Group, int | None]:
    top_keys = list(f.keys())

    if group_name:
        clean = group_name.strip().lstrip("/")
        if clean in f and isinstance(f[clean], h5py.Group):
            snap_m = re.search(r"(\d+)", clean)
            snap_n = int(snap_m.group(1)) if snap_m and "snap" in clean.lower() else snapshot
            return f"/{clean}", f[clean], snap_n

    # Snapshot_XXX groups (TNG supplementary catalogs)
    snap_groups: list[tuple[int, str]] = []
    for k in top_keys:
        m = re.match(r"^Snapshot_(\d+)$", k, re.IGNORECASE)
        if m and isinstance(f[k], h5py.Group):
            snap_groups.append((int(m.group(1)), k))

    if snap_groups:
        snap_groups.sort(key=lambda pair: pair[0])
        if snapshot is not None:
            for num, k in snap_groups:
                if num == snapshot:
                    return f"/{k}", f[k], num
        # Default to highest snapshot (usually z=0 Snapshot_99)
        num, k = snap_groups[-1]
        return f"/{k}", f[k], num

    # Preferred catalog groups in order
    for pref in ("Subhalo", "galaxy_data", "Group", "halo_data"):
        if pref in f and isinstance(f[pref], h5py.Group):
            return f"/{pref}", f[pref], snapshot

    # Fallback: root datasets directly
    return "/", f, snapshot


def _find_id_dataset(datasets: list[tuple[str, h5py.Dataset]]) -> tuple[str | None, h5py.Dataset | None]:
    by_lower = {name.split("/")[-1].lower(): (name, ds) for name, ds in datasets}
    for cand in ID_DATASET_CANDIDATES:
        hit = by_lower.get(cand.lower())
        if hit is not None and hit[1].ndim == 1:
            return hit
    return None, None


def _inspect_single_hdf5(path: Path) -> dict[str, Any]:
    t0 = time.perf_counter()
    with h5py.File(path, "r") as f:
        header = _read_header_meta(f)
        top_keys = list(f.keys())

        available_groups: list[str] = []
        available_snapshots: list[int] = []
        all_paths: list[str] = []

        for k in top_keys:
            obj = f[k]
            if isinstance(obj, h5py.Group):
                if k not in ("Header", "Parameters", "Config", "simulation_attributes"):
                    available_groups.append(f"/{k}")
                m = re.match(r"^Snapshot_(\d+)$", k, re.IGNORECASE)
                if m:
                    available_snapshots.append(int(m.group(1)))
                for sub_k in list(obj.keys())[:48]:
                    all_paths.append(f"{k}/{sub_k}")
            elif isinstance(obj, h5py.Dataset):
                all_paths.append(k)

        available_snapshots.sort()
        chosen_path, chosen_grp, chosen_snap = _choose_target_group(f, None, None)
        datasets = _collect_group_datasets(chosen_grp)
        for rel, _ in datasets:
            all_paths.append(rel)

        family = _detect_family(path.name, all_paths)
        id_name, id_ds = _find_id_dataset(datasets)

        row_count = 0
        if id_ds is not None and id_ds.ndim >= 1:
            row_count = int(id_ds.shape[0])
        else:
            for _, ds in datasets:
                if ds.ndim >= 1 and ds.shape[0] > 0:
                    row_count = int(ds.shape[0])
                    break

        ds_info = []
        for rel, ds in datasets[:120]:
            ds_info.append(
                {
                    "name": rel,
                    "shape": [int(s) for s in ds.shape],
                    "dtype": str(ds.dtype),
                }
            )

        if chosen_snap is None:
            m = re.search(r"(?:snap|snapshot|tab)[_-]?(\d{2,4})", path.name, re.IGNORECASE)
            if m:
                chosen_snap = int(m.group(1))

    return {
        "path": str(path),
        "name": path.name,
        "format": "hdf5",
        "family": family,
        "default_group": chosen_path,
        "snapshot_num": chosen_snap,
        "available_snapshots": available_snapshots,
        "available_groups": available_groups,
        "id_dataset": id_name or "row_index",
        "row_count": row_count,
        "header": header,
        "datasets": ds_info,
        "size_bytes": path.stat().st_size,
        "inspect_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }


def inspect_target(raw_path: str) -> dict[str, Any]:
    path = Path(raw_path)
    if not path.exists():
        raise FileNotFoundError(f"Path does not exist: {raw_path}")

    if path.is_dir():
        t0 = time.perf_counter()
        entries = []
        for child in sorted(path.iterdir()):
            if child.is_file() and child.suffix.lower() in CATALOG_EXTENSIONS:
                try:
                    entries.append(_inspect_single_hdf5(child))
                except Exception as exc:
                    entries.append(
                        {
                            "path": str(child),
                            "name": child.name,
                            "format": "hdf5",
                            "error": str(exc),
                        }
                    )
                if len(entries) >= 64:
                    break
        return {
            "is_dir": True,
            "path": str(path),
            "file_count": len(entries),
            "files": entries,
            "inspect_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    return _inspect_single_hdf5(path)


def _to_json_float_list(arr: np.ndarray) -> list[float | None]:
    vals = np.asarray(arr, dtype=np.float64).ravel()
    finite = np.isfinite(vals)
    # Fast path when all finite
    if bool(np.all(finite)):
        return vals.tolist()
    out: list[float | None] = [None] * vals.size
    for i, (v, ok) in enumerate(zip(vals.tolist(), finite.tolist())):
        if ok:
            out[i] = v
    return out


def _flatten_and_normalize_dataset(
    rel_name: str,
    raw: np.ndarray,
    family: str,
    header: dict[str, Any],
) -> list[tuple[str, np.ndarray, str | None]]:
    """Flatten known 1D/2D astrophysical arrays and apply TNG/CAESAR physical units."""
    base = rel_name.split("/")[-1]
    lower = base.lower()
    h = float(header.get("HubbleParam", 0.6774)) if "HubbleParam" in header else None
    a = float(header.get("Time", 1.0)) if "Time" in header else None
    mass_scale = (1e10 / h) if (h and h > 0.1 and family in ("TngGroupCatalog", "TngStellarAssembly")) else None
    len_scale = (a / h) if (h and h > 0.1 and a and a > 0.0 and family == "TngGroupCatalog") else None

    if raw.ndim == 1:
        arr = np.asarray(raw, dtype=np.float64)
        unit = None
        if mass_scale is not None and (
            lower in (
                "group_m_crit200",
                "group_m_crit500",
                "group_m_mean200",
                "subhalomass",
                "subhalobhmass",
                "stellarmassinsitu",
                "stellarmassexsitu",
                "stellarmassfromcompletedmergers",
                "stellarmassfromongoingmergers",
            )
        ):
            arr = arr * mass_scale
            unit = "Msun"
        elif len_scale is not None and lower in ("group_r_crit200", "group_r_crit500", "subhalohalfmassrad"):
            arr = arr * len_scale
            unit = "kpc"
        # Clean CAESAR nested keys like dicts/masses.stellar -> masses_stellar
        clean_key = rel_name.replace("dicts/", "").replace("/", "_").replace(".", "_")
        return [(clean_key, arr, unit)]

    if raw.ndim == 2:
        ncols = int(raw.shape[1])
        if lower in ("subhalomasstype", "groupmasstype") and ncols >= 6:
            scale = mass_scale if mass_scale is not None else 1.0
            unit = "Msun" if mass_scale is not None else None
            return [
                ("M_gas", np.asarray(raw[:, 0], dtype=np.float64) * scale, unit),
                ("M_dm", np.asarray(raw[:, 1], dtype=np.float64) * scale, unit),
                ("M_star", np.asarray(raw[:, 4], dtype=np.float64) * scale, unit),
                ("M_bh", np.asarray(raw[:, 5], dtype=np.float64) * scale, unit),
            ]
        if lower == "subhalohalfmassradtype" and ncols >= 5:
            scale = len_scale if len_scale is not None else 1.0
            unit = "kpc" if len_scale is not None else None
            return [
                ("R_half_gas", np.asarray(raw[:, 0], dtype=np.float64) * scale, unit),
                ("R_half_dm", np.asarray(raw[:, 1], dtype=np.float64) * scale, unit),
                ("R_half_star", np.asarray(raw[:, 4], dtype=np.float64) * scale, unit),
            ]
        if lower == "subhalostellarphotometrics" and ncols >= 8:
            bands = ("U", "B", "V", "K", "g", "r", "i", "z")
            cols = [
                (f"Phot_{b}", np.asarray(raw[:, idx], dtype=np.float64), "mag")
                for idx, b in enumerate(bands)
            ]
            cols.append(("g_minus_r", np.asarray(raw[:, 4] - raw[:, 5], dtype=np.float64), "mag"))
            return cols
        if "stellarphot" in lower and ncols >= 5:
            bands = ("u", "g", "r", "i", "z", "U", "V", "J")
            cols = [
                (f"mag_{bands[idx]}", np.asarray(raw[:, idx], dtype=np.float64), "mag")
                for idx in range(min(ncols, len(bands)))
            ]
            if ncols >= 3:
                cols.append(("g_minus_r", np.asarray(raw[:, 1] - raw[:, 2], dtype=np.float64), "mag"))
            return cols
        if lower == "masstensoreigenvals" and ncols == 3:
            a_v = np.asarray(raw[:, 0], dtype=np.float64)
            b_v = np.asarray(raw[:, 1], dtype=np.float64)
            c_v = np.asarray(raw[:, 2], dtype=np.float64)
            # Sort eigenvalues per row descending a >= b >= c
            stacked = np.sort(np.stack([a_v, b_v, c_v], axis=1), axis=1)[:, ::-1]
            ea, eb, ec = stacked[:, 0], stacked[:, 1], stacked[:, 2]
            safe_a = np.where(ea > 0, ea, np.nan)
            ba = eb / safe_a
            ca = ec / safe_a
            denom = np.where((1.0 - ca * ca) > 1e-6, 1.0 - ca * ca, np.nan)
            triax = (1.0 - ba * ba) / denom
            return [
                ("eig_a", ea, None),
                ("eig_b", eb, None),
                ("eig_c", ec, None),
                ("AxisRatio_b_a", ba, "ratio"),
                ("AxisRatio_c_a", ca, "ratio"),
                ("Triaxiality", triax, "dimensionless"),
            ]
        if lower == "reducedinertiatensor" and ncols in (3, 6, 9):
            if ncols == 9:
                return [
                    ("I_xx", np.asarray(raw[:, 0], dtype=np.float64), None),
                    ("I_yy", np.asarray(raw[:, 4], dtype=np.float64), None),
                    ("I_zz", np.asarray(raw[:, 8], dtype=np.float64), None),
                ]
            return [
                (f"I_{idx}", np.asarray(raw[:, idx], dtype=np.float64), None)
                for idx in range(min(ncols, 3))
            ]
        if ncols <= 6:
            clean_key = rel_name.replace("dicts/", "").replace("/", "_").replace(".", "_")
            return [
                (f"{clean_key}_{idx}", np.asarray(raw[:, idx], dtype=np.float64), None)
                for idx in range(ncols)
            ]

    return []


def extract_hdf5_catalog(
    raw_path: str,
    snapshot: int | None = None,
    group_name: str | None = None,
    max_rows: int = 100_000,
) -> dict[str, Any]:
    path = Path(raw_path)
    if not path.is_file():
        raise FileNotFoundError(f"HDF5 catalog file not found: {raw_path}")

    with h5py.File(path, "r") as f:
        header = _read_header_meta(f)
        chosen_path, chosen_grp, chosen_snap = _choose_target_group(f, snapshot, group_name)
        datasets = _collect_group_datasets(chosen_grp)
        all_paths = [chosen_path.lstrip("/") + "/" + r for r, _ in datasets] + list(f.keys())
        family = _detect_family(path.name, all_paths)

        id_name, id_ds = _find_id_dataset(datasets)
        if id_ds is not None:
            total_rows = int(id_ds.shape[0])
            n_rows = min(total_rows, max_rows)
            row_ids = [int(v) for v in np.asarray(id_ds[:n_rows], dtype=np.int64).tolist()]
            id_col_name = id_name.split("/")[-1] if id_name else "SubfindID"
        else:
            total_rows = 0
            for _, ds in datasets:
                if ds.ndim >= 1 and ds.shape[0] > 0:
                    total_rows = int(ds.shape[0])
                    break
            n_rows = min(total_rows, max_rows)
            row_ids = list(range(n_rows))
            id_col_name = "row_index"

        if chosen_snap is None:
            m = re.search(r"(?:snap|snapshot|tab)[_-]?(\d{2,4})", path.name, re.IGNORECASE)
            if m:
                chosen_snap = int(m.group(1))

        columns_out: list[dict[str, Any]] = []
        seen_keys: set[str] = set()

        for rel, ds in datasets:
            if ds.ndim == 0 or ds.shape[0] != total_rows:
                continue
            if not (np.issubdtype(ds.dtype, np.number) or np.issubdtype(ds.dtype, np.bool_)):
                continue
            # Skip raw ID column duplication unless useful
            if id_name and rel == id_name:
                continue
            raw_slice = ds[:n_rows]
            flattened = _flatten_and_normalize_dataset(rel, np.asarray(raw_slice), family, header)
            for col_key, arr, unit in flattened:
                if col_key in seen_keys:
                    continue
                seen_keys.add(col_key)
                columns_out.append(
                    {
                        "key": col_key,
                        "unit": unit or "",
                        "values": _to_json_float_list(arr),
                    }
                )

        # Add derived convenience columns when canonical pairs exist
        col_map = {c["key"]: c["values"] for c in columns_out}
        if "m_hi" in col_map and "m_h2_GK11" in col_map and "log_mh2_mhi" not in seen_keys:
            hi = np.array([v if v is not None else np.nan for v in col_map["m_hi"]], dtype=np.float64)
            h2 = np.array([v if v is not None else np.nan for v in col_map["m_h2_GK11"]], dtype=np.float64)
            with np.errstate(divide="ignore", invalid="ignore"):
                ratio = np.where((hi > 0) & (h2 > 0), np.log10(h2 / hi), np.nan)
                fh2 = np.where((hi + h2) > 0, h2 / (hi + h2), np.nan)
            columns_out.append({"key": "log_mh2_mhi", "unit": "dex", "values": _to_json_float_list(ratio)})
            columns_out.append({"key": "f_h2", "unit": "fraction", "values": _to_json_float_list(fh2)})
        if (
            "StellarMassInSitu" in col_map
            and "StellarMassExSitu" in col_map
            and "ExSituFrac" not in seen_keys
        ):
            ins = np.array([v if v is not None else np.nan for v in col_map["StellarMassInSitu"]], dtype=np.float64)
            exs = np.array([v if v is not None else np.nan for v in col_map["StellarMassExSitu"]], dtype=np.float64)
            with np.errstate(divide="ignore", invalid="ignore"):
                fex = np.where((ins + exs) > 0, exs / (ins + exs), np.nan)
            columns_out.append({"key": "ExSituFrac", "unit": "fraction", "values": _to_json_float_list(fex)})

    return {
        "name": path.name,
        "path": str(path),
        "family": family,
        "group": chosen_path,
        "snapshot_num": chosen_snap,
        "id_column": id_col_name,
        "row_ids": row_ids,
        "row_count": len(row_ids),
        "total_rows": total_rows,
        "truncated": total_rows > len(row_ids),
        "header": header,
        "columns": columns_out,
    }


def generate_demo_tng_bundle(out_dir: str) -> dict[str, Any]:
    """Generate realistic mock IllustrisTNG supplementary + CAESAR HDF5 files for local testing."""
    root = Path(out_dir)
    root.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(42)
    n = 120
    sub_ids = np.array([488530, 342447, 358609, 372754, 372755, 388544] + list(range(500000, 500000 + n - 6)), dtype=np.int64)

    # 1. fof_subhalo_tab_099.0.hdf5
    fof_path = root / "fof_subhalo_tab_099.0.hdf5"
    with h5py.File(fof_path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["BoxSize"] = 35000.0
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=sub_ids)
        mtype = np.zeros((n, 6), dtype=np.float32)
        mtype[:, 0] = rng.lognormal(0.5, 0.8, n)
        mtype[:, 1] = rng.lognormal(4.0, 0.9, n)
        mtype[:, 4] = rng.lognormal(1.2, 0.7, n)
        mtype[:, 5] = rng.lognormal(-3.0, 0.9, n)
        sub.create_dataset("SubhaloMassType", data=mtype)
        sub.create_dataset("SubhaloSFR", data=rng.lognormal(0.3, 1.0, n).astype(np.float32))
        sub.create_dataset("SubhaloGasMetallicity", data=rng.uniform(0.005, 0.035, n).astype(np.float32))
        phot = rng.normal(-20.5, 1.1, (n, 8)).astype(np.float32)
        phot[:, 5] = phot[:, 4] - rng.uniform(0.25, 0.95, n)
        sub.create_dataset("SubhaloStellarPhotometrics", data=phot)

    # 2. stellar_circs.hdf5
    circs_path = root / "stellar_circs.hdf5"
    with h5py.File(circs_path, "w") as f:
        g = f.create_group("Snapshot_99")
        g.create_dataset("SubfindID", data=sub_ids)
        fdisk = rng.uniform(0.08, 0.82, n).astype(np.float32)
        g.create_dataset("CircAbove07Frac", data=fdisk)
        g.create_dataset("CircTwiceBelow0Frac", data=(1.0 - fdisk).astype(np.float32))
        g.create_dataset("SpecificAngMom", data=(10.0 ** rng.uniform(2.0, 3.6, n)).astype(np.float32))
        eigs = np.stack(
            [rng.uniform(1.0, 2.0, n), rng.uniform(0.6, 1.0, n), rng.uniform(0.25, 0.6, n)],
            axis=1,
        ).astype(np.float32)
        g.create_dataset("MassTensorEigenVals", data=eigs)

    # 3. hih2_galaxy_099.hdf5
    hih2_path = root / "hih2_galaxy_099.hdf5"
    with h5py.File(hih2_path, "w") as f:
        f.create_dataset("id_subhalo", data=sub_ids)
        mhi = 10.0 ** rng.uniform(8.2, 10.4, n)
        mh2 = mhi * (10.0 ** rng.uniform(-1.1, 0.4, n))
        f.create_dataset("m_hi", data=mhi.astype(np.float64))
        f.create_dataset("m_h2_GK11", data=mh2.astype(np.float64))
        f.create_dataset("m_neutral_H", data=(mhi + mh2).astype(np.float64))
        f.create_dataset("r_hi", data=rng.uniform(4.0, 45.0, n).astype(np.float32))

    # 4. stellar_assembly.hdf5
    asm_path = root / "stellar_assembly.hdf5"
    with h5py.File(asm_path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        g = f.create_group("Snapshot_99")
        g.create_dataset("SubfindID", data=sub_ids)
        mins = rng.lognormal(1.0, 0.6, n).astype(np.float32)
        mexs = mins * rng.uniform(0.05, 1.4, n).astype(np.float32)
        g.create_dataset("StellarMassInSitu", data=mins)
        g.create_dataset("StellarMassExSitu", data=mexs)
        g.create_dataset("NumMergersTotal", data=rng.integers(0, 18, n))
        g.create_dataset("NumMajorMergersTotal", data=rng.integers(0, 5, n))

    # 5. disperse_099.hdf5
    disp_path = root / "disperse_099.hdf5"
    with h5py.File(disp_path, "w") as f:
        f.create_dataset("subhalo_ID", data=sub_ids)
        f.create_dataset("d_skel", data=rng.lognormal(0.0, 0.8, n).astype(np.float32))
        f.create_dataset("d_node", data=rng.lognormal(0.8, 0.6, n).astype(np.float32))
        f.create_dataset("d_saddle_1", data=rng.lognormal(0.4, 0.7, n).astype(np.float32))
        f.create_dataset("d_minima", data=rng.uniform(1.0, 10.0, n).astype(np.float32))

    # 6. caesar_simba_demo.hdf5
    caesar_path = root / "caesar_simba_demo.hdf5"
    with h5py.File(caesar_path, "w") as f:
        sa = f.create_group("simulation_attributes")
        sa.attrs["hubble_constant"] = 0.68
        sa.attrs["redshift"] = 0.0
        gd = f.create_group("galaxy_data")
        gd.create_dataset("GroupID", data=np.arange(n, dtype=np.int64))
        gd.create_dataset("sfr", data=rng.lognormal(0.1, 0.9, n).astype(np.float32))
        gd.create_dataset("central", data=rng.integers(0, 2, n).astype(np.int8))
        dicts = gd.create_group("dicts")
        dicts.create_dataset("masses.stellar", data=(10.0 ** rng.uniform(9.5, 11.5, n)).astype(np.float64))
        dicts.create_dataset("masses.gas", data=(10.0 ** rng.uniform(9.0, 11.0, n)).astype(np.float64))

    return {
        "out_dir": str(root),
        "files": [
            str(fof_path),
            str(circs_path),
            str(hih2_path),
            str(asm_path),
            str(disp_path),
            str(caesar_path),
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Cosmic Gas Studio HDF5 Catalog Bridge")
    parser.add_argument("--inspect", metavar="PATH", help="Inspect an HDF5 catalog file or directory")
    parser.add_argument("--extract", metavar="PATH", help="Extract numeric columns from an HDF5 catalog")
    parser.add_argument("--snapshot", type=int, default=None, help="Snapshot number (e.g. 99)")
    parser.add_argument("--group", default=None, help="Specific HDF5 group path (e.g. Subhalo, Snapshot_99)")
    parser.add_argument("--max-rows", type=int, default=100_000, help="Maximum rows to extract")
    parser.add_argument(
        "--generate-demo-tng-bundle",
        metavar="DIR",
        help="Generate synthetic TNG supplementary + CAESAR HDF5 files in DIR",
    )
    args = parser.parse_args()

    try:
        if args.inspect:
            payload = inspect_target(args.inspect)
        elif args.extract:
            payload = extract_hdf5_catalog(
                args.extract,
                snapshot=args.snapshot,
                group_name=args.group,
                max_rows=max(1, args.max_rows),
            )
        elif args.generate_demo_tng_bundle:
            payload = generate_demo_tng_bundle(args.generate_demo_tng_bundle)
        else:
            parser.print_help(sys.stderr)
            return 2
        sys.stdout.write(json.dumps(payload, allow_nan=False))
        sys.stdout.write("\n")
        return 0
    except Exception as exc:
        sys.stderr.write(f"ERROR: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
