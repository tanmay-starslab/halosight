#!/usr/bin/env python3
"""Zero-C-dependency HDF5 Catalog Bridge for HaloSight (`cgs-server`).

Inspects and extracts IllustrisTNG supplementary catalogs (`stellar_circs`, `hih2_galaxy`,
`stellar_assembly`, `sfr_catalog`, `morphs_kinematic`, `morphs_deeplearn`, `sdss_photometry`,
`skirt_morphs`, `disperse`, `halo_structure`, `aperture_masses`, `tng_cluster_coolcore`,
`tng_cluster_relaxedness`, `blackhole_*`, `fof_subhalo_tab_*`), CAESAR/SIMBA HDF5 catalogs
(`galaxy_data`, `halo_data`), FIRE-2 HDF5, and EAGLE Subfind catalogs into clean JSON on stdout.

Usage:
  python3 scripts/tng_catalog_bridge.py --inspect <path_or_dir>
  python3 scripts/tng_catalog_bridge.py --extract <path> [--snapshot 99] [--group Subhalo] [--max-rows 100000]
  python3 scripts/tng_catalog_bridge.py --extract-tree <path> [--bh-mergers <path>] [--bh-details <path>] [--subhalo-id <id>]
  python3 scripts/tng_catalog_bridge.py --generate-demo-tng-bundle <out_dir>
"""

from __future__ import annotations

import argparse
from collections import deque
from contextlib import contextmanager
import json
import math
import os
import re
import stat
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Iterator

import h5py
import numpy as np


CATALOG_EXTENSIONS = {".hdf5", ".h5"}
# Wiersma et al. (2009) / IllustrisTNG solar metal mass fraction Z_sun = 0.0127
_Z_SUN_MASS_FRAC = 0.0127
_TNG_METALLICITY_MASS_FRAC_COLS = frozenset(
    {
        "subhalogasmetallicity",
        "subhalogasmetallicityhalfrad",
        "subhalogasmetallicitymaxrad",
        "subhalogasmetallicitysfr",
        "subhalogasmetallicitysfrweighted",
        "subhalostarmetallicity",
        "subhalostarmetallicityhalfrad",
        "subhalostarmetallicitymaxrad",
        "groupgasmetallicity",
        "groupstarmetallicity",
    }
)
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
    segs_list: list[list[str]] = []
    leaves: list[str] = []
    for p in dataset_paths:
        segs = [s for s in p.lower().split("/") if s]
        if segs:
            segs_list.append(segs)
            leaves.append(segs[-1])

    def has_exact(needle: str) -> bool:
        return any(leaf == needle or needle in segs for segs, leaf in zip(segs_list, leaves))

    def has_prefix(prefix: str) -> bool:
        return any(leaf.startswith(prefix) for leaf in leaves)

    if has_prefix("circabove07") or has_prefix("circtwicebelow0") or "stellar_circs" in fname:
        return "TngStellarCircs"
    if (
        has_prefix("m_h2_")
        or has_exact("m_hi")
        or has_prefix("m_hi_")
        or has_exact("m_neutral_h")
        or has_prefix("m_neutral_h_")
        or "hih2" in fname
    ):
        return "TngHiH2"
    if (
        has_exact("stellarmassexsitu")
        or has_exact("stellarmassinsitu")
        or has_exact("nummajormergerstotal")
        or "stellar_assembly" in fname
    ):
        return "TngStellarAssembly"
    if has_prefix("sfr_msunperyrs_in_rad") or "sfr_catalog" in fname or "sfr_cat" in fname:
        return "TngSfrCatalog"
    if (
        has_exact("f_cold_disk")
        or has_exact("kappa_rot")
        or "morphs_kinematic" in fname
        or "kinematic_decomp" in fname
    ):
        return "TngMorphsKinematic"
    if (
        has_exact("p_late")
        or has_exact("t_type")
        or "morphs_deeplearn" in fname
        or "deeplearn" in fname
    ):
        return "TngMorphsDeepLearn"
    if has_prefix("subhalo_stellarphot") or "sdss_phot" in fname or "photometry" in fname:
        return "TngSdssPhotometry"
    if (
        ((has_exact("gini") or has_prefix("gini_")) and (has_exact("m20") or has_prefix("m20_")))
        or has_exact("sersic_n")
        or has_prefix("sersic_n_")
        or "skirt" in fname
    ):
        return "TngSkirtMorphs"
    if has_exact("d_skel") or has_prefix("d_saddle") or has_exact("d_minima") or "disperse" in fname:
        return "TngDisperse"
    if (
        has_exact("t_cool_0")
        or has_prefix("t_cool_0_")
        or has_exact("tcool_0")
        or has_prefix("tcool_0_")
        or has_exact("k_0")
        or has_exact("k0")
        or has_prefix("k0_kev")
        or has_exact("c_sb")
        or "coolcore" in fname
        or "cool_core" in fname
    ):
        return "TngClusterCoolCore"
    if (
        has_exact("f_sub")
        or has_exact("offset_com")
        or has_exact("virial_ratio")
        or "relaxedness" in fname
        or "relaxed" in fname
    ):
        return "TngClusterRelaxedness"
    if has_exact("c200c") or has_exact("spin_bullock") or "halo_structure" in fname:
        return "TngHaloStructure"
    if has_exact("m_star_30kpc") or has_exact("m_tot_30kpc") or "aperture_mass" in fname:
        return "TngApertureMasses"
    if (
        has_prefix("bh_cumegy")
        or has_exact("id_out")
        or has_exact("lambda_edd")
        or "blackhole" in fname
        or "bh_summary" in fname
    ):
        return "TngBlackholeSummary"
    if (
        has_exact("galaxy_data")
        or has_exact("halo_data")
        or has_exact("caesar_galaxy_index")
        or "caesar" in fname
        or "simba" in fname
    ):
        return "CaesarSimba"
    if (
        "eagle" in fname
        or (has_exact("subfind") and has_exact("aperture"))
        or has_exact("groupnumber")
    ):
        return "EagleSubfind"
    if (
        "fire" in fname
        or "m12i" in fname
        or "m12f" in fname
        or "m12m" in fname
        or has_exact("formed_mass_msun")
        or has_exact("mean_sfr_msun_per_yr")
    ):
        return "Fire2Catalog"
    if (
        "fof_subhalo_tab" in fname
        or "groups_" in fname
        or has_exact("subhalomasstype")
        or has_exact("group_m_crit200")
        or has_exact("subhalosfr")
        or has_exact("subhalogasmetallicity")
    ):
        return "TngGroupCatalog"
    if (
        "camels" in fname
        or (has_exact("a_sn1") and has_exact("a_agn1"))
        or has_exact("camels_suite")
    ):
        return "CamelsCatalog"
    return "GenericTabular"


def _safe_group_get(grp: h5py.Group, key: str) -> Any | None:
    try:
        return grp[key]
    except (KeyError, OSError):
        return None


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


@contextmanager
def _atomic_hdf5_file(final_path: Path) -> Iterator[h5py.File]:
    if final_path.is_symlink():
        raise ValueError(f"Refusing to write through symlink: {final_path}")
    target_mode = _target_file_mode(final_path)
    final_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=final_path.parent,
            prefix=f".{final_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = fh.name
        with h5py.File(tmp_path, "w") as h5f:
            yield h5f
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, final_path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _collect_group_datasets(grp: h5py.Group, prefix: str = "", depth: int = 0) -> list[tuple[str, h5py.Dataset]]:
    out: list[tuple[str, h5py.Dataset]] = []
    if depth > 3:
        return out
    for key in grp.keys():
        obj = _safe_group_get(grp, key)
        if obj is None:
            continue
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
        target = _safe_group_get(f, clean) if clean else None
        if not isinstance(target, h5py.Group):
            avail = [f"/{k}" for k in top_keys if isinstance(_safe_group_get(f, k), h5py.Group)]
            raise ValueError(
                f"Requested group '/{clean}' not found in HDF5 file (available groups: {avail})"
            )
        snap_m = re.search(r"(\d+)", clean)
        snap_n = int(snap_m.group(1)) if snap_m and "snap" in clean.lower() else snapshot
        return f"/{clean}", target, snap_n

    # Snapshot_XXX groups (TNG supplementary catalogs)
    snap_groups: list[tuple[int, str]] = []
    for k in top_keys:
        m = re.match(r"^Snapshot_(\d+)$", k, re.IGNORECASE)
        if m and isinstance(_safe_group_get(f, k), h5py.Group):
            snap_groups.append((int(m.group(1)), k))

    if snap_groups:
        snap_groups.sort(key=lambda pair: pair[0])
        if snapshot is not None:
            for num, k in snap_groups:
                if num == snapshot:
                    return f"/{k}", f[k], num
            avail_snaps = [num for num, _ in snap_groups]
            raise ValueError(
                f"Requested snapshot {snapshot} not found in HDF5 file (available snapshots: {avail_snaps})"
            )
        # Default to highest snapshot (usually z=0 Snapshot_99)
        num, k = snap_groups[-1]
        return f"/{k}", f[k], num

    # Preferred catalog groups in order
    for pref in ("Subhalo", "galaxy_data", "Group", "halo_data"):
        if pref in f:
            pref_obj = _safe_group_get(f, pref)
            if isinstance(pref_obj, h5py.Group):
                return f"/{pref}", pref_obj, snapshot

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
            obj = _safe_group_get(f, k)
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
    h = float(header["HubbleParam"]) if "HubbleParam" in header else None
    a = float(header["Time"]) if "Time" in header else None
    h_ok = h is not None and math.isfinite(h) and h > 0.1
    a_ok = a is not None and math.isfinite(a) and a > 0.0
    is_tng_mass_fam = family in ("TngGroupCatalog", "TngStellarAssembly")
    mass_scale = (1e10 / h) if (h_ok and is_tng_mass_fam) else None
    len_scale = (a / h) if (h_ok and a_ok and family == "TngGroupCatalog") else None
    tng_mass_fallback_unit = "1e10 Msun/h" if is_tng_mass_fam else None
    tng_len_fallback_unit = "ckpc/h" if family == "TngGroupCatalog" else None

    if raw.ndim == 1:
        arr = np.asarray(raw, dtype=np.float64)
        unit = None
        if is_tng_mass_fam and lower in (
            "group_m_crit200",
            "group_m_crit500",
            "group_m_mean200",
            "group_m_tophat200",
            "subhalomass",
            "subhalomassstellar",
            "subhalobhmass",
            "subhalomassinrad",
            "subhalomassinhalfrad",
            "subhalomassinmaxrad",
            "stellarmassinsitu",
            "stellarmassexsitu",
            "stellarmassfromcompletedmergers",
            "stellarmassfromongoingmergers",
        ):
            if mass_scale is not None:
                arr = arr * mass_scale
                unit = "Msun"
            else:
                unit = tng_mass_fallback_unit
        elif family == "TngGroupCatalog" and lower in (
            "group_r_crit200",
            "group_r_crit500",
            "group_r_mean200",
            "group_r_tophat200",
            "subhalohalfmassrad",
            "subhalohalfmassradstars",
            "subhalovmaxrad",
        ):
            if len_scale is not None:
                arr = arr * len_scale
                unit = "kpc"
            else:
                unit = tng_len_fallback_unit
        elif family == "TngGroupCatalog" and lower == "subhalobhmdot":
            # TNG internal BHMdot: (1e10 Msun/h) / (0.9778 Gyr/h) = 10.2271216505 Msun/yr (h cancels)
            arr = arr * 10.2271216505
            unit = "Msun/yr"
        elif family == "TngGroupCatalog" and lower in _TNG_METALLICITY_MASS_FRAC_COLS:
            # IllustrisTNG fof_subhalo_tab metallicity datasets are dimensionless metal mass
            # fractions (Z_sun = 0.0127, Wiersma+09); normalize to solar units to match
            # cgs-core catalog metadata and demo bundle conventions.
            arr = arr / _Z_SUN_MASS_FRAC
            unit = "Z_sun"
        # Clean CAESAR nested keys like dicts/masses.stellar -> masses_stellar
        clean_key = rel_name.replace("dicts/", "").replace("/", "_").replace(".", "_")
        return [(clean_key, arr, unit)]

    if raw.ndim == 2:
        ncols = int(raw.shape[1])
        if lower in ("subhalomasstype", "groupmasstype") and ncols >= 6:
            scale = mass_scale if mass_scale is not None else 1.0
            unit = "Msun" if mass_scale is not None else tng_mass_fallback_unit
            return [
                ("M_gas", np.asarray(raw[:, 0], dtype=np.float64) * scale, unit),
                ("M_dm", np.asarray(raw[:, 1], dtype=np.float64) * scale, unit),
                ("M_star", np.asarray(raw[:, 4], dtype=np.float64) * scale, unit),
                ("M_bh", np.asarray(raw[:, 5], dtype=np.float64) * scale, unit),
            ]
        if lower in ("subhalomassinradtype", "subhalomassinhalfradtype", "subhalomassinmaxradtype") and ncols >= 6:
            suffix = {
                "subhalomassinradtype": "in_rad",
                "subhalomassinhalfradtype": "in_halfrad",
                "subhalomassinmaxradtype": "in_maxrad",
            }[lower]
            scale = mass_scale if mass_scale is not None else 1.0
            unit = "Msun" if mass_scale is not None else tng_mass_fallback_unit
            return [
                (f"M_gas_{suffix}", np.asarray(raw[:, 0], dtype=np.float64) * scale, unit),
                (f"M_dm_{suffix}", np.asarray(raw[:, 1], dtype=np.float64) * scale, unit),
                (f"M_star_{suffix}", np.asarray(raw[:, 4], dtype=np.float64) * scale, unit),
                (f"M_bh_{suffix}", np.asarray(raw[:, 5], dtype=np.float64) * scale, unit),
            ]
        if lower == "subhalohalfmassradtype" and ncols >= 5:
            scale = len_scale if len_scale is not None else 1.0
            unit = "kpc" if len_scale is not None else tng_len_fallback_unit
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
            cols.append(("g_minus_r", np.asarray(raw[:, 4], dtype=np.float64) - np.asarray(raw[:, 5], dtype=np.float64), "mag"))
            return cols
        if "stellarphot" in lower and ncols >= 5:
            bands = ("u", "g", "r", "i", "z", "U", "V", "J")
            cols = [
                (f"mag_{bands[idx]}", np.asarray(raw[:, idx], dtype=np.float64), "mag")
                for idx in range(min(ncols, len(bands)))
            ]
            if ncols >= 3:
                cols.append(("g_minus_r", np.asarray(raw[:, 1], dtype=np.float64) - np.asarray(raw[:, 2], dtype=np.float64), "mag"))
            return cols
        if lower == "masstensoreigenvals" and ncols == 3:
            a_v = np.asarray(raw[:, 0], dtype=np.float64)
            b_v = np.asarray(raw[:, 1], dtype=np.float64)
            c_v = np.asarray(raw[:, 2], dtype=np.float64)
            # Sort eigenvalues per row descending a >= b >= c
            stacked = np.sort(np.stack([a_v, b_v, c_v], axis=1), axis=1)[:, ::-1]
            ea, eb, ec = stacked[:, 0], stacked[:, 1], stacked[:, 2]
            with np.errstate(divide="ignore", invalid="ignore"):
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


def _parse_id_dataset_rows(id_name: str, id_ds: h5py.Dataset, n_rows: int) -> list[int]:
    raw_ids = np.asarray(id_ds[:n_rows])
    if np.issubdtype(raw_ids.dtype, np.bool_) or np.issubdtype(raw_ids.dtype, np.complexfloating) or not np.issubdtype(raw_ids.dtype, np.number):
        raise ValueError(f"ID dataset '{id_name}' has unsupported non-integer dtype '{raw_ids.dtype}'")
    if np.issubdtype(raw_ids.dtype, np.floating):
        if not bool(np.all(np.isfinite(raw_ids))):
            raise ValueError(f"ID dataset '{id_name}' contains NaN or Inf values")
        if not bool(np.all(np.floor(raw_ids) == raw_ids)):
            raise ValueError(f"ID dataset '{id_name}' contains non-integral fractional values")
        if not bool(np.all((raw_ids >= -9223372036854775808.0) & (raw_ids < 9223372036854775808.0))):
            raise ValueError(f"ID dataset '{id_name}' contains values outside signed 64-bit integer range")
        return [int(v) for v in raw_ids.astype(np.int64).tolist()]
    if np.issubdtype(raw_ids.dtype, np.unsignedinteger):
        if not bool(np.all(raw_ids <= np.iinfo(np.int64).max)):
            raise ValueError(f"ID dataset '{id_name}' contains unsigned integers exceeding int64 max")
    return [int(v) for v in raw_ids.astype(np.int64).tolist()]


def _resolve_fallback_row_ids(
    path: Path,
    chosen_path: str,
    family: str,
    n_rows: int,
) -> tuple[str, list[int]]:
    shard_m = re.match(r"^(.*)\.(\d+)\.(hdf5|h5)$", path.name, re.IGNORECASE)
    if shard_m and int(shard_m.group(2)) > 0:
        stem_prefix, shard_str, ext = shard_m.group(1), shard_m.group(2), shard_m.group(3)
        shard_idx = int(shard_str)
        offset = 0
        grp_key = chosen_path.strip("/")
        for prev_i in range(shard_idx):
            prev_path = path.parent / f"{stem_prefix}.{prev_i}.{ext}"
            if not prev_path.is_file():
                raise ValueError(
                    f"Shard '{path.name}' has no explicit ID dataset and preceding shard "
                    f"'{prev_path.name}' is missing; cannot compute unique global IDs without colliding with shard 0"
                )
            with h5py.File(prev_path, "r") as pf:
                if grp_key:
                    target = _safe_group_get(pf, grp_key)
                    if not isinstance(target, h5py.Group):
                        raise ValueError(
                            f"Preceding shard '{prev_path.name}' is missing group '/{grp_key}'"
                        )
                else:
                    target = pf
                prev_ds = _collect_group_datasets(target)
                prev_rows = 0
                for _, ds in prev_ds:
                    if ds.ndim >= 1 and ds.shape[0] > 0:
                        prev_rows = int(ds.shape[0])
                        break
                offset += prev_rows
        id_label = (
            "SubfindID"
            if family == "TngGroupCatalog" and grp_key.lower() == "subhalo"
            else ("GroupID" if family == "TngGroupCatalog" and grp_key.lower() == "group" else "row_index")
        )
        return id_label, list(range(offset, offset + n_rows))
    return "row_index", list(range(n_rows))


def extract_hdf5_catalog(
    raw_path: str,
    snapshot: int | None = None,
    group_name: str | None = None,
    max_rows: int = 100_000,
) -> dict[str, Any]:
    path = Path(raw_path)
    if not path.is_file():
        raise FileNotFoundError(f"HDF5 catalog file not found: {raw_path}")
    if isinstance(max_rows, bool) or not isinstance(max_rows, int) or max_rows <= 0:
        raise ValueError(f"max_rows must be >= 1, got {max_rows}")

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
            id_col_name = id_name.split("/")[-1] if id_name else "SubfindID"
            row_ids = _parse_id_dataset_rows(id_col_name, id_ds, n_rows)
        else:
            total_rows = 0
            for _, ds in datasets:
                if ds.ndim >= 1 and ds.shape[0] > 0:
                    total_rows = int(ds.shape[0])
                    break
            n_rows = min(total_rows, max_rows)
            id_col_name, row_ids = _resolve_fallback_row_ids(path, chosen_path, family, n_rows)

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
        if "m_hi" in col_map and "m_h2_GK11" in col_map and (
            "log_mh2_mhi" not in seen_keys or "f_h2" not in seen_keys
        ):
            hi = np.array([v if v is not None else np.nan for v in col_map["m_hi"]], dtype=np.float64)
            h2 = np.array([v if v is not None else np.nan for v in col_map["m_h2_GK11"]], dtype=np.float64)
            with np.errstate(divide="ignore", invalid="ignore"):
                if "log_mh2_mhi" not in seen_keys:
                    ratio = np.where((hi > 0) & (h2 > 0), np.log10(h2 / hi), np.nan)
                    seen_keys.add("log_mh2_mhi")
                    columns_out.append({"key": "log_mh2_mhi", "unit": "dex", "values": _to_json_float_list(ratio)})
                if "f_h2" not in seen_keys:
                    fh2 = np.where((hi >= 0) & (h2 >= 0) & ((hi + h2) > 0), h2 / (hi + h2), np.nan)
                    seen_keys.add("f_h2")
                    columns_out.append({"key": "f_h2", "unit": "fraction", "values": _to_json_float_list(fh2)})
        if (
            "StellarMassInSitu" in col_map
            and "StellarMassExSitu" in col_map
            and "ExSituFrac" not in seen_keys
        ):
            ins = np.array([v if v is not None else np.nan for v in col_map["StellarMassInSitu"]], dtype=np.float64)
            exs = np.array([v if v is not None else np.nan for v in col_map["StellarMassExSitu"]], dtype=np.float64)
            with np.errstate(divide="ignore", invalid="ignore"):
                fex = np.where((ins >= 0) & (exs >= 0) & ((ins + exs) > 0), exs / (ins + exs), np.nan)
            seen_keys.add("ExSituFrac")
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
    with _atomic_hdf5_file(fof_path) as f:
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
    with _atomic_hdf5_file(circs_path) as f:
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
    with _atomic_hdf5_file(hih2_path) as f:
        f.create_dataset("id_subhalo", data=sub_ids)
        mhi = 10.0 ** rng.uniform(8.2, 10.4, n)
        mh2 = mhi * (10.0 ** rng.uniform(-1.1, 0.4, n))
        f.create_dataset("m_hi", data=mhi.astype(np.float64))
        f.create_dataset("m_h2_GK11", data=mh2.astype(np.float64))
        f.create_dataset("m_neutral_H", data=(mhi + mh2).astype(np.float64))
        f.create_dataset("r_hi", data=rng.uniform(4.0, 45.0, n).astype(np.float32))

    # 4. stellar_assembly.hdf5
    asm_path = root / "stellar_assembly.hdf5"
    with _atomic_hdf5_file(asm_path) as f:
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
    with _atomic_hdf5_file(disp_path) as f:
        f.create_dataset("subhalo_ID", data=sub_ids)
        f.create_dataset("d_skel", data=rng.lognormal(0.0, 0.8, n).astype(np.float32))
        f.create_dataset("d_node", data=rng.lognormal(0.8, 0.6, n).astype(np.float32))
        f.create_dataset("d_saddle_1", data=rng.lognormal(0.4, 0.7, n).astype(np.float32))
        f.create_dataset("d_minima", data=rng.uniform(1.0, 10.0, n).astype(np.float32))

    # 6. caesar_simba_demo.hdf5
    caesar_path = root / "caesar_simba_demo.hdf5"
    with _atomic_hdf5_file(caesar_path) as f:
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


def _snap_to_redshift_tng(snap_num: int) -> float:
    """Canonical 100-snapshot IllustrisTNG redshift lookup table."""
    table = (
        20.0465, 14.9892, 11.9802, 10.9756, 9.9966, 9.3888, 9.0023, 8.4495, 8.0122, 7.5951,
        7.2363, 7.0054, 6.4916, 6.0108, 5.8466, 5.5298, 5.2276, 4.9959, 4.6645, 4.4280,
        4.1768, 4.0079, 3.7088, 3.4909, 3.2830, 3.0081, 2.8958, 2.7331, 2.5773, 2.4442,
        2.3161, 2.2079, 2.1033, 2.0020, 1.9041, 1.8227, 1.7436, 1.6669, 1.6042, 1.5312,
        1.4955, 1.4141, 1.3576, 1.3024, 1.2485, 1.2063, 1.1546, 1.1142, 1.0745, 1.0355,
        0.9973, 0.9505, 0.9230, 0.8869, 0.8515, 0.8167, 0.7911, 0.7574, 0.7326, 0.7001,
        0.6761, 0.6446, 0.6214, 0.5985, 0.5760, 0.5464, 0.5246, 0.5030, 0.4818, 0.4609,
        0.4403, 0.4200, 0.3999, 0.3802, 0.3607, 0.3479, 0.3288, 0.3100, 0.2977, 0.2734,
        0.2613, 0.2435, 0.2260, 0.2144, 0.1973, 0.1804, 0.1693, 0.1527, 0.1419, 0.1258,
        0.1150, 0.0994, 0.0890, 0.0737, 0.0585, 0.0485, 0.0337, 0.0240, 0.0095, 0.0000,
    )
    if snap_num <= 0:
        return table[0]
    if snap_num >= len(table):
        return table[-1]
    return table[snap_num]


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default


def _read_optional_bh_details(bh_details_path: str | None) -> dict[int, tuple[float, float]]:
    """Optional TNG blackhole_details.hdf5 reader returning {snap_num: (cum_egy_therm, cum_egy_kin)}."""
    if not bh_details_path:
        return {}
    p = Path(bh_details_path)
    if not p.is_file():
        return {}
    out: dict[int, tuple[float, float]] = {}
    try:
        with h5py.File(p, "r") as bf:
            grp = bf["BlackholeDetails"] if "BlackholeDetails" in bf else bf
            if not isinstance(grp, h5py.Group):
                return {}
            keys = {
                k.lower(): k
                for k in grp.keys()
                if isinstance(_safe_group_get(grp, k), h5py.Dataset)
            }
            snap_k = keys.get("snapnum") or keys.get("snap_num")
            therm_k = keys.get("bh_cumegyinjection_qm") or keys.get("cum_egy_therm") or keys.get("egy_therm")
            kin_k = keys.get("bh_cumegyinjection_rm") or keys.get("cum_egy_kin") or keys.get("egy_kin")
            if snap_k and (therm_k or kin_k):
                snaps = np.asarray(grp[snap_k][:], dtype=np.int64).ravel()
                therms = (
                    np.asarray(grp[therm_k][:], dtype=np.float64).ravel()
                    if therm_k
                    else np.zeros_like(snaps, dtype=np.float64)
                )
                kins = (
                    np.asarray(grp[kin_k][:], dtype=np.float64).ravel()
                    if kin_k
                    else np.zeros_like(snaps, dtype=np.float64)
                )
                for s, et, ek in zip(snaps.tolist(), therms.tolist(), kins.tolist()):
                    out[int(s)] = (_safe_float(et), _safe_float(ek))
    except Exception:
        return {}
    return out


def _read_optional_bh_mergers(bh_mergers_path: str | None) -> list[dict[str, Any]]:
    """Optional TNG blackhole_mergers.hdf5 reader."""
    if not bh_mergers_path:
        return []
    p = Path(bh_mergers_path)
    if not p.is_file():
        return []
    events: list[dict[str, Any]] = []
    try:
        with h5py.File(p, "r") as bf:
            keys = {
                k.lower(): k
                for k in bf.keys()
                if isinstance(_safe_group_get(bf, k), h5py.Dataset)
            }
            time_k = keys.get("time") or keys.get("scale_factor")
            m_in_k = keys.get("mass_in")
            m_out_k = keys.get("mass_out")
            if time_k and m_in_k and m_out_k:
                def _read_capped(ds: h5py.Dataset) -> np.ndarray:
                    raw = ds[:500] if ds.ndim == 1 else ds[...]
                    return np.asarray(raw, dtype=np.float64).ravel()[:500]

                times = _read_capped(bf[time_k])
                m_in = _read_capped(bf[m_in_k])
                m_out = _read_capped(bf[m_out_k])
                for a, mi, mo in zip(times.tolist(), m_in.tolist(), m_out.tolist()):
                    if math.isfinite(a) and a > 0:
                        events.append(
                            {
                                "scale_factor": _safe_float(a, 1.0),
                                "redshift": _safe_float((1.0 / a) - 1.0, 0.0),
                                "mass_in_msun": _safe_float(mi * 1e10 / 0.6774),
                                "mass_out_msun": _safe_float(mo * 1e10 / 0.6774),
                            }
                        )
    except Exception:
        return []
    return events


def extract_merger_tree(
    raw_path: str,
    bh_mergers_path: str | None = None,
    bh_details_path: str | None = None,
    subhalo_id: int | None = None,
    max_nodes: int = 8000,
) -> dict[str, Any]:
    """Extract SubLink (`mpb.hdf5`, `tree_extended.*.hdf5`), LHaloTree, or CAESAR tree_data
    into normalized physical units (Msun, kpc, Msun/yr, Zsun) for `cgs-core::merger_tree`."""
    path = Path(raw_path)
    if not path.is_file():
        raise FileNotFoundError(f"Merger tree HDF5 file not found: {raw_path}")
    if isinstance(max_nodes, bool) or not isinstance(max_nodes, int) or max_nodes <= 0:
        raise ValueError(f"max_nodes must be >= 1, got {max_nodes}")

    bh_egy_by_snap = _read_optional_bh_details(bh_details_path)
    bh_mergers = _read_optional_bh_mergers(bh_mergers_path)

    with h5py.File(path, "r") as f:
        header = _read_header_meta(f)
        h = float(header.get("HubbleParam", 0.6774))
        if not (math.isfinite(h) and 0.3 <= h <= 1.2):
            h = 0.6774
        mass_to_msun = 1e10 / h
        # TNG internal BHMdot: (1e10 Msun/h) / (0.9778 Gyr/h) = 10.227 Msun/yr
        bh_mdot_to_msun_yr = 10.2271216505

        top_keys = list(f.keys())
        source_kind = "sublink"
        grp: Any = f

        # Detect LHaloTree (`Tree0`, `Tree1`, ...) or CAESAR (`tree_data`)
        tree_groups = [
            k
            for k in top_keys
            if re.match(r"^Tree\d+$", k) and isinstance(_safe_group_get(f, k), h5py.Group)
        ]
        if "tree_data" in f and isinstance(_safe_group_get(f, "tree_data"), h5py.Group):
            grp = f["tree_data"]
            source_kind = "caesar_tree"
        elif tree_groups and "SnapNum" not in f:
            grp = f[sorted(tree_groups, key=lambda s: int(s[4:]))[0]]
            source_kind = "lhalotree"
        elif "SubLink" in f and isinstance(_safe_group_get(f, "SubLink"), h5py.Group):
            grp = f["SubLink"]
            source_kind = "sublink"
        elif "mpb" in path.name.lower():
            source_kind = "sublink_mpb"

        ds_map = {
            k.lower(): k
            for k in grp.keys()
            if isinstance(_safe_group_get(grp, k), h5py.Dataset)
        }

        def _parse_int_array(ds_name: str, ds: h5py.Dataset) -> np.ndarray:
            raw = np.asarray(ds[:]).ravel()
            if (
                np.issubdtype(raw.dtype, np.bool_)
                or np.issubdtype(raw.dtype, np.complexfloating)
                or not np.issubdtype(raw.dtype, np.number)
            ):
                raise ValueError(f"Merger tree dataset '{ds_name}' has non-integer dtype '{raw.dtype}'")
            if np.issubdtype(raw.dtype, np.floating):
                if not bool(np.all(np.isfinite(raw))):
                    raise ValueError(f"Merger tree dataset '{ds_name}' contains NaN or Inf values")
                if not bool(np.all(np.floor(raw) == raw)):
                    raise ValueError(f"Merger tree dataset '{ds_name}' contains non-integral values")
                if not bool(np.all((raw >= -9223372036854775808.0) & (raw < 9223372036854775808.0))):
                    raise ValueError(f"Merger tree dataset '{ds_name}' exceeds signed 64-bit integer range")
            elif np.issubdtype(raw.dtype, np.unsignedinteger):
                if not bool(np.all(raw <= np.iinfo(np.int64).max)):
                    raise ValueError(f"Merger tree dataset '{ds_name}' exceeds signed 64-bit integer range")
            return raw.astype(np.int64)

        def read_1d_i64(candidates: tuple[str, ...], n: int, default: int = -1) -> np.ndarray:
            for c in candidates:
                k = ds_map.get(c.lower())
                if k is not None:
                    arr = _parse_int_array(k, grp[k])
                    if arr.size >= n:
                        return arr[:n]
            return np.full(n, default, dtype=np.int64)

        def read_1d_f64(candidates: tuple[str, ...], n: int, default: float = 0.0) -> np.ndarray:
            for c in candidates:
                k = ds_map.get(c.lower())
                if k is not None:
                    ds = grp[k]
                    if (
                        np.issubdtype(ds.dtype, np.bool_)
                        or np.issubdtype(ds.dtype, np.complexfloating)
                        or not np.issubdtype(ds.dtype, np.number)
                    ):
                        raise ValueError(f"Merger tree dataset '{k}' has non-numeric dtype '{ds.dtype}'")
                    arr = np.asarray(ds[:], dtype=np.float64).ravel()
                    if arr.size >= n:
                        return arr[:n]
            return np.full(n, default, dtype=np.float64)

        # Determine number of tree entries
        snap_key = ds_map.get("snapnum") or ds_map.get("snap_num") or ds_map.get("snapshot")
        if snap_key is None:
            raise ValueError(
                f"Merger tree file '{path.name}' is missing a 'SnapNum' dataset (keys: {list(grp.keys())[:12]})"
            )
        snap_all = _parse_int_array(snap_key, grp[snap_key])
        total_n = int(snap_all.size)
        if total_n == 0:
            raise ValueError(f"Merger tree file '{path.name}' contains zero snapshot entries")

        # SubhaloID / FirstProgenitorID / NextProgenitorID / DescendantID
        subhalo_ids_all = read_1d_i64(("SubhaloID", "subhalo_id", "SubhaloNumber", "node_id"), total_n, -1)
        if bool(np.all(subhalo_ids_all < 0)):
            subhalo_ids_all = np.arange(total_n, dtype=np.int64)

        subfind_ids_all = read_1d_i64(("SubfindID", "subfind_id", "SubhaloNumber", "GroupID"), total_n, -1)
        if bool(np.all(subfind_ids_all < 0)):
            subfind_ids_all = subhalo_ids_all.copy()

        fp_all = read_1d_i64(("FirstProgenitorID", "FirstProgenitor", "first_progenitor_id"), total_n, -1)
        np_all = read_1d_i64(("NextProgenitorID", "NextProgenitor", "next_progenitor_id"), total_n, -1)
        desc_all = read_1d_i64(("DescendantID", "Descendant", "descendant_id"), total_n, -1)

        # If a specific subhalo_id is requested inside a multi-tree SubLink file, slice its exact subtree
        # using RootDescendantID / LastProgenitorID or BFS from root!
        selected_indices: np.ndarray
        root_subhalo_id: int | None = None
        root_subfind_id: int | None = None
        root_snap: int | None = None

        max_snap = int(np.max(snap_all))
        root_idx = 0
        if subhalo_id is not None:
            # Match by SubfindID at highest snapshot first, then by SubhaloID
            cand = np.where((subfind_ids_all == subhalo_id) & (snap_all == max_snap))[0]
            if cand.size == 0:
                cand = np.where(subfind_ids_all == subhalo_id)[0]
            if cand.size == 0:
                cand = np.where(subhalo_ids_all == subhalo_id)[0]
            if cand.size > 0:
                root_idx = int(cand[0])
        else:
            # Pick highest-snapshot entry with DescendantID < 0 (or row 0 for mpb.hdf5)
            roots = np.where((snap_all == max_snap) & (desc_all < 0))[0]
            if roots.size > 0:
                root_idx = int(roots[0])
            else:
                roots = np.where(snap_all == max_snap)[0]
                root_idx = int(roots[0]) if roots.size > 0 else 0

        root_subhalo_id = int(subhalo_ids_all[root_idx])
        root_subfind_id = int(subfind_ids_all[root_idx])
        root_snap = int(snap_all[root_idx])

        # Slice subtree if file is large (> max_nodes)
        if total_n <= max_nodes:
            selected_indices = np.arange(total_n, dtype=np.int64)
        else:
            id_to_row = {int(sid): idx for idx, sid in enumerate(subhalo_ids_all.tolist())}
            visited: list[int] = []
            seen_ids: set[int] = set()
            queue: deque[int] = deque([root_subhalo_id])
            while queue and len(visited) < max_nodes:
                cid = queue.popleft()
                if cid < 0 or cid in seen_ids:
                    continue
                row = id_to_row.get(cid)
                if row is None:
                    continue
                seen_ids.add(cid)
                visited.append(row)
                fp = int(fp_all[row])
                if fp >= 0 and fp not in seen_ids:
                    queue.append(fp)
                    # Enqueue siblings via NextProgenitorID
                    cur_np = int(np_all[id_to_row[fp]]) if fp in id_to_row else -1
                    guard = 0
                    while cur_np >= 0 and guard < 64:
                        guard += 1
                        if cur_np not in seen_ids:
                            queue.append(cur_np)
                        cur_np = int(np_all[id_to_row[cur_np]]) if cur_np in id_to_row else -1
            selected_indices = np.array(visited, dtype=np.int64)

        sel = selected_indices
        n_sel = int(sel.size)

        # Read physical arrays (only indexing selected rows)
        snaps = snap_all[sel]
        subhalo_ids = subhalo_ids_all[sel]
        subfind_ids = subfind_ids_all[sel]
        fps = fp_all[sel]
        nps = np_all[sel]
        descs = desc_all[sel]

        # Redshift (explicit if present, otherwise canonical TNG table)
        z_key = ds_map.get("redshift")
        if z_key is not None:
            z_all = np.asarray(grp[z_key][:], dtype=np.float64).ravel()
            if z_all.size < total_n:
                raise ValueError(
                    f"Merger tree dataset '{z_key}' length {z_all.size} is shorter than SnapNum length {total_n}"
                )
            z_arr = z_all[sel]
        else:
            z_arr = np.array([_snap_to_redshift_tng(int(s)) for s in snaps.tolist()], dtype=np.float64)

        # SubhaloMassType (N, 6) or scalar columns
        mstar_arr = np.zeros(n_sel, dtype=np.float64)
        mgas_arr = np.zeros(n_sel, dtype=np.float64)
        mbh_arr = np.zeros(n_sel, dtype=np.float64)

        mtype_key = ds_map.get("subhalomasstype")
        if mtype_key is not None and grp[mtype_key].ndim == 2 and grp[mtype_key].shape[1] >= 6:
            if grp[mtype_key].shape[0] < total_n:
                raise ValueError(
                    f"Merger tree dataset '{mtype_key}' rows {grp[mtype_key].shape[0]} < SnapNum length {total_n}"
                )
            mtype = np.asarray(grp[mtype_key][:], dtype=np.float64)[sel]
            mgas_arr = mtype[:, 0] * mass_to_msun
            mstar_arr = mtype[:, 4] * mass_to_msun
            mbh_arr = mtype[:, 5] * mass_to_msun
        else:
            mstar_raw = read_1d_f64(("SubhaloMassStellar", "M_star", "mstar_msun", "mass_stars"), total_n)[sel]
            mgas_raw = read_1d_f64(("SubhaloMassGas", "M_gas", "mgas_msun", "mass_gas"), total_n)[sel]
            # Heuristic: TNG units are ~1e-4..1e4 (1e10 Msun/h), physical Msun are > 1e5
            mstar_arr = np.where(mstar_raw > 1e5, mstar_raw, mstar_raw * mass_to_msun)
            mgas_arr = np.where(mgas_raw > 1e5, mgas_raw, mgas_raw * mass_to_msun)

        bhmass_key = ds_map.get("subhalobhmass") or ds_map.get("mbh_msun")
        if bhmass_key is not None:
            bh_all = np.asarray(grp[bhmass_key][:], dtype=np.float64).ravel()
            if bh_all.size < total_n:
                raise ValueError(
                    f"Merger tree dataset '{bhmass_key}' length {bh_all.size} is shorter than SnapNum length {total_n}"
                )
            bh_raw = bh_all[sel]
            mbh_arr = np.where(bh_raw > 1e4, bh_raw, bh_raw * mass_to_msun)

        m200_raw = read_1d_f64(("Group_M_Crit200", "M_Crit200", "m200c_msun", "SubhaloMass"), total_n)[sel]
        m200_arr = np.where(m200_raw > 1e6, m200_raw, m200_raw * mass_to_msun)

        sfr_arr = read_1d_f64(("SubhaloSFR", "SubhaloSFRinRad", "sfr", "sfr_msun_yr"), total_n)[sel]
        zgas_raw = read_1d_f64(("SubhaloGasMetallicity", "SubhaloGasMetallicityHalfRad", "z_gas"), total_n)[sel]
        # Convert mass fraction (Z_sun = 0.0127) if values are small mass fractions (< 0.2)
        zgas_zsun = np.where(zgas_raw < 0.2, zgas_raw / _Z_SUN_MASS_FRAC, zgas_raw)

        rhalf_arr = np.zeros(n_sel, dtype=np.float64)
        rht_key = ds_map.get("subhalohalfmassradtype")
        if rht_key is not None and grp[rht_key].ndim == 2 and grp[rht_key].shape[1] >= 5:
            if grp[rht_key].shape[0] < total_n:
                raise ValueError(
                    f"Merger tree dataset '{rht_key}' rows {grp[rht_key].shape[0]} < SnapNum length {total_n}"
                )
            rht = np.asarray(grp[rht_key][:], dtype=np.float64)[sel, 4]
            a_arr = 1.0 / (1.0 + np.maximum(z_arr, 0.0))
            rhalf_arr = rht * a_arr / h
        else:
            rh_raw = read_1d_f64(("SubhaloHalfmassRad", "rhalf_star_kpc"), total_n)[sel]
            a_arr = 1.0 / (1.0 + np.maximum(z_arr, 0.0))
            rhalf_arr = rh_raw * a_arr / h

        bhmdot_raw = read_1d_f64(("SubhaloBHMdot", "mdot_bh_msun_yr"), total_n)[sel]
        bhmdot_arr = bhmdot_raw * bh_mdot_to_msun_yr

        # Infer simulation name from parent directories or filename
        sim_name = "TNG50-1"
        path_str = str(path)
        for cand_sim in ("TNG-Cluster", "TNG50-1", "TNG50-2", "TNG100-1", "TNG300-1", "SIMBA", "FIRE-2", "EAGLE"):
            if cand_sim.lower() in path_str.lower():
                sim_name = cand_sim
                break

        nodes_out: list[dict[str, Any]] = []
        for i in range(n_sel):
            s_num = int(snaps[i])
            et, ek = bh_egy_by_snap.get(s_num, (None, None))
            node_dict: dict[str, Any] = {
                "subhalo_id": int(subhalo_ids[i]),
                "subfind_id": int(subfind_ids[i]),
                "snap_num": s_num,
                "redshift": _safe_float(z_arr[i], _snap_to_redshift_tng(s_num)),
                "first_progenitor_id": int(fps[i]),
                "next_progenitor_id": int(nps[i]),
                "descendant_id": int(descs[i]),
                "m200c_msun": _safe_float(m200_arr[i]),
                "mstar_msun": _safe_float(mstar_arr[i]),
                "mgas_msun": _safe_float(mgas_arr[i]),
                "sfr_msun_yr": _safe_float(sfr_arr[i]),
                "z_gas_zsun": _safe_float(zgas_zsun[i]),
                "rhalf_star_kpc": _safe_float(rhalf_arr[i]),
                "mbh_msun": _safe_float(mbh_arr[i]),
                "mdot_bh_msun_yr": _safe_float(bhmdot_arr[i]),
            }
            if et is not None:
                node_dict["cum_egy_therm_erg"] = et
            if ek is not None:
                node_dict["cum_egy_kin_erg"] = ek
            nodes_out.append(node_dict)

    return {
        "source_kind": source_kind,
        "sim_name": sim_name,
        "root_subhalo_id": root_subhalo_id,
        "root_subfind_id": root_subfind_id,
        "root_snap": root_snap,
        "nodes": nodes_out,
        "bh_mergers": bh_mergers,
    }


_TRIDENT_ION_PATTERN = re.compile(
    r"^(?:[A-Z][a-z]?_p\d+_number_density|HI|OI|MgII|FeII|SiII|CII|SiIII|CIII|SiIV|CIV|NV|OVI|NeVIII|OVII|OVIII|FeXVII)$"
)
_KPC_TO_CM = 3.085677581491367e21
_MPC_TO_KPC = 1000.0
_MP_G = 1.67262192369e-24
_X_H_COSMIC = 0.76


def _read_units_attr(ds: Any) -> str:
    for key in ("units", "Units", "unit", "cgs_unit", "Unit"):
        if key in ds.attrs:
            raw = ds.attrs[key]
            if isinstance(raw, bytes):
                return raw.decode("utf-8", errors="ignore").strip()
            return str(raw).strip()
    return ""


def _normalize_length_kpc(arr: np.ndarray, unit_str: str, code_len_cm: float | None) -> np.ndarray:
    u = unit_str.lower().replace(" ", "")
    vals = np.asarray(arr, dtype=np.float64).ravel()
    if "mpc" in u:
        return vals * _MPC_TO_KPC
    if "kpc" in u:
        return vals
    if "pc" in u and "kpc" not in u and "mpc" not in u:
        return vals * 1e-3
    if u in ("cm", "centimeter", "centimeters"):
        return vals / _KPC_TO_CM
    if "code_length" in u and code_len_cm and code_len_cm > 0:
        return vals * (code_len_cm / _KPC_TO_CM)
    # Heuristic fallback when units attr is missing: cm values are >> 1e12, kpc are ~1e-3..1e4
    finite = np.isfinite(vals)
    med = float(np.nanmedian(np.abs(vals[finite]))) if np.any(finite) else 0.0
    if med > 1e12:
        return vals / _KPC_TO_CM
    return vals


def _normalize_velocity_kms(arr: np.ndarray, unit_str: str) -> np.ndarray:
    u = unit_str.lower().replace(" ", "")
    vals = np.asarray(arr, dtype=np.float64).ravel()
    if "cm/s" in u or "cm*s**-1" in u or "cms**-1" in u or "cm/sec" in u:
        return vals * 1e-5
    if "m/s" in u and "km/s" not in u:
        return vals * 1e-3
    if "km/s" in u or "km*s**-1" in u:
        return vals
    # Heuristic fallback: cm/s velocities are typically > 1e5
    finite = np.isfinite(vals)
    p90 = float(np.nanpercentile(np.abs(vals[finite]), 90)) if np.any(finite) else 0.0
    if p90 > 2.0e4:
        return vals * 1e-5
    return vals


def _normalize_nh_cm3(arr: np.ndarray, unit_str: str, is_mass_density: bool) -> np.ndarray:
    u = unit_str.lower().replace(" ", "")
    vals = np.asarray(arr, dtype=np.float64).ravel()
    if "cm**-3" in u or "cm^-3" in u or "1/cm**3" in u or "/cm**3" in u:
        if "g" not in u:
            return np.maximum(vals, 0.0)
    if "g/cm" in u or "g*cm**-3" in u or is_mass_density:
        # Check whether values already look like g/cm^3 (<< 1e-18) vs number density cm^-3
        pos_finite = vals[np.isfinite(vals) & (vals > 0)]
        med = float(np.nanmedian(pos_finite)) if pos_finite.size > 0 else 0.0
        if "g" in u or med < 1e-14:
            return np.maximum(vals * (_X_H_COSMIC / _MP_G), 0.0)
    return np.maximum(vals, 0.0)


def _normalize_metallicity_zsun(arr: np.ndarray, unit_str: str) -> np.ndarray:
    u = unit_str.lower().replace(" ", "")
    vals = np.asarray(arr, dtype=np.float64).ravel()
    if "zsun" in u or "z_sun" in u or "solar" in u:
        return np.maximum(vals, 0.0)
    # Mass fraction Z in yt/Trident is typically 1e-5 .. 0.06; Z_sun = 0.0127
    p90 = float(np.nanpercentile(vals[np.isfinite(vals)], 90)) if np.any(np.isfinite(vals)) else 0.0
    if p90 > 0.0 and p90 < 0.08:
        return np.maximum(vals / _Z_SUN_MASS_FRAC, 0.0)
    return np.maximum(vals, 0.0)


def extract_trident_lightray(path_str: str) -> dict[str, Any]:
    """Auto-detect yt/Trident LightRay HDF5 layout and emit normalized CGS LightRay JSON."""
    path = Path(path_str).expanduser().resolve()
    if not path.is_file():
        raise FileNotFoundError(f"LightRay file not found: {path}")

    with h5py.File(path, "r") as f:
        # Detect layout group: /grid, /all_data, /PartType0, /ray, or root
        layout = "root"
        grp: Any = f
        for candidate, label in (
            ("grid", "trident_grid"),
            ("all_data", "yt_all_data"),
            ("data", "yt_data"),
            ("PartType0", "parttype_ray"),
            ("ray", "ray_group"),
        ):
            if candidate in f and isinstance(f[candidate], h5py.Group):
                grp = f[candidate]
                layout = label
                break

        # Extract optional global redshift and code_length conversion
        redshift = 0.0
        for z_key in ("current_redshift", "redshift", "Redshift", "z"):
            val = _scalar_attr(f.attrs, z_key)
            if val is None and hasattr(grp, "attrs"):
                val = _scalar_attr(grp.attrs, z_key)
            if val is not None and math.isfinite(val) and val >= 0.0:
                redshift = val
                break

        code_len_cm = _scalar_attr(f.attrs, "length_unit") or _scalar_attr(f.attrs, "UnitLength_in_cm")

        # Map lowercase dataset names inside grp (and one level nested, e.g. /grid/gas/...)
        datasets: dict[str, Any] = {}
        for k in grp.keys():
            obj = _safe_group_get(grp, k)
            if obj is None:
                continue
            if isinstance(obj, h5py.Dataset):
                datasets[k] = obj
            elif isinstance(obj, h5py.Group):
                for sub_k in obj.keys():
                    sub_obj = _safe_group_get(obj, sub_k)
                    if isinstance(sub_obj, h5py.Dataset) and sub_k not in datasets:
                        datasets[sub_k] = sub_obj

        lower_map = {k.lower(): k for k in datasets}

        def find_ds(*names: str) -> tuple[str, Any] | None:
            for nm in names:
                if nm in datasets:
                    return nm, datasets[nm]
                hit = lower_map.get(nm.lower())
                if hit is not None:
                    return hit, datasets[hit]
            return None

        dl_hit = find_ds("dl", "dls", "dl_kpc", "path_length", "cell_dl")
        l_hit = find_ds("l", "s_kpc", "distance", "path_distance")
        if dl_hit is None and l_hit is None:
            raise ValueError(
                f"No LightRay path-length dataset ('dl' or 'l') found in {path.name} (layout={layout}, keys={sorted(datasets.keys())[:12]})"
            )

        if dl_hit is not None:
            dl_name, dl_ds = dl_hit
            dl_kpc = _normalize_length_kpc(dl_ds[...], _read_units_attr(dl_ds), code_len_cm)
        else:
            if l_hit is None:
                raise ValueError(f"No LightRay path-length dataset ('dl' or 'l') found in {path.name}")
            _, l_ds = l_hit
            l_tmp = _normalize_length_kpc(l_ds[...], _read_units_attr(l_ds), code_len_cm)
            if l_tmp.size > 1:
                diffs = np.diff(l_tmp)
                dl_kpc = np.concatenate([diffs, [diffs[-1]]])
            else:
                dl_kpc = np.ones_like(l_tmp)

        n = int(dl_kpc.size)
        if n == 0:
            raise ValueError(f"LightRay '{path.name}' contains 0 parcels")

        s_kpc: list[float] | None = None
        if l_hit is not None:
            _, l_ds = l_hit
            l_arr = _normalize_length_kpc(l_ds[...], _read_units_attr(l_ds), code_len_cm)
            if l_arr.size == n:
                s_kpc = [float(v) if math.isfinite(float(v)) else 0.0 for v in l_arr]

        # Hydrogen number density (prefer explicit H_nuclei_density / nH, fallback mass density)
        nh_hit = find_ds("H_nuclei_density", "H_number_density", "nh_cm3", "nH", "NumberDensity")
        dens_hit = find_ds("density", "Density", "gas_density")
        if nh_hit is not None:
            nh_name, nh_ds = nh_hit
            nh_cm3 = _normalize_nh_cm3(nh_ds[...], _read_units_attr(nh_ds), is_mass_density=False)
            if nh_cm3.size != n:
                raise ValueError(f"LightRay dataset '{nh_name}' length {nh_cm3.size} does not match dl length {n}")
        elif dens_hit is not None:
            dens_name, dens_ds = dens_hit
            nh_cm3 = _normalize_nh_cm3(dens_ds[...], _read_units_attr(dens_ds), is_mass_density=True)
            if nh_cm3.size != n:
                raise ValueError(f"LightRay dataset '{dens_name}' length {nh_cm3.size} does not match dl length {n}")
        else:
            raise ValueError(f"No density dataset ('density' or 'H_nuclei_density') found in {path.name}")

        t_hit = find_ds("temperature", "Temperature", "temp_k", "T")
        if t_hit is not None:
            t_name, t_ds = t_hit
            temp_k = np.maximum(np.asarray(t_ds[...], dtype=np.float64).ravel(), 10.0)
            if temp_k.size != n:
                raise ValueError(f"LightRay dataset '{t_name}' length {temp_k.size} does not match dl length {n}")
        else:
            temp_k = np.full(n, 1.0e5, dtype=np.float64)

        z_hit = find_ds("metallicity", "Metallicity", "z_zsun", "GFM_Metallicity")
        if z_hit is not None:
            z_name, z_ds = z_hit
            z_zsun = _normalize_metallicity_zsun(z_ds[...], _read_units_attr(z_ds))
            if z_zsun.size != n:
                raise ValueError(f"LightRay dataset '{z_name}' length {z_zsun.size} does not match dl length {n}")
        else:
            z_zsun = np.full(n, 0.3, dtype=np.float64)

        v_hit = find_ds("velocity_los", "los_velocity", "v_los_kms", "v_los", "radial_velocity")
        if v_hit is not None:
            v_name, v_ds = v_hit
            v_los_kms = _normalize_velocity_kms(v_ds[...], _read_units_attr(v_ds))
            if v_los_kms.size != n:
                raise ValueError(f"LightRay dataset '{v_name}' length {v_los_kms.size} does not match dl length {n}")
        else:
            v_los_kms = np.zeros(n, dtype=np.float64)

        # Optional per-parcel redshift -> take median if header had no redshift
        if redshift == 0.0:
            z_arr_hit = find_ds("redshift", "redshift_eff")
            if z_arr_hit is not None:
                z_vals = np.asarray(z_arr_hit[1][...], dtype=np.float64).ravel()
                finite_z = z_vals[np.isfinite(z_vals) & (z_vals >= 0.0)]
                if finite_z.size > 0:
                    redshift = float(np.median(finite_z))

        # Optional x_HI, n_e, B_los
        x_hi_out: list[float] | None = None
        xhi_hit = find_ds("x_hi", "NeutralHydrogenAbundance", "H_p0_fraction")
        if xhi_hit is not None:
            arr = np.asarray(xhi_hit[1][...], dtype=np.float64).ravel()
            if arr.size == n:
                x_hi_out = [float(np.clip(v, 0.0, 1.0)) if math.isfinite(float(v)) else 0.0 for v in arr]

        ne_out: list[float] | None = None
        ne_hit = find_ds("El_number_density", "ne_cm3", "electron_number_density")
        if ne_hit is not None:
            arr = np.asarray(ne_hit[1][...], dtype=np.float64).ravel()
            if arr.size == n:
                ne_out = [float(max(v, 0.0)) if math.isfinite(float(v)) else 0.0 for v in arr]

        b_los_out: list[float] | None = None
        b_hit = find_ds("magnetic_field_los", "B_los", "b_los_ug")
        if b_hit is not None:
            _, b_ds = b_hit
            arr = np.asarray(b_ds[...], dtype=np.float64).ravel()
            u_b = _read_units_attr(b_ds).lower()
            scale_ug = 1.0e6 if ("gauss" in u_b or u_b == "g") and "ug" not in u_b and "micro" not in u_b else 1.0
            if arr.size == n:
                b_los_out = [float(v * scale_ug) if math.isfinite(float(v)) else 0.0 for v in arr]

        # Collect any pre-computed Trident ion number density datasets
        precomputed_ions: dict[str, list[float]] = {}
        for ds_name, ds_obj in datasets.items():
            if _TRIDENT_ION_PATTERN.match(ds_name):
                if (
                    np.issubdtype(ds_obj.dtype, np.bool_)
                    or np.issubdtype(ds_obj.dtype, np.complexfloating)
                    or not np.issubdtype(ds_obj.dtype, np.number)
                ):
                    continue
                arr = np.asarray(ds_obj[...], dtype=np.float64).ravel()
                if arr.size == n:
                    precomputed_ions[ds_name] = [
                        float(max(v, 0.0)) if math.isfinite(float(v)) else 0.0 for v in arr
                    ]

        def clean_vec(arr: np.ndarray) -> list[float]:
            return [float(v) if math.isfinite(float(v)) else 0.0 for v in arr[:n]]

        dl_list = [max(0.0, v) for v in clean_vec(dl_kpc)]
        payload: dict[str, Any] = {
            "source_path": str(path),
            "layout": layout,
            "redshift": float(redshift),
            "total_length_kpc": float(sum(dl_list)),
            "dl_kpc": dl_list,
            "nh_cm3": clean_vec(nh_cm3),
            "temp_k": clean_vec(temp_k),
            "z_zsun": clean_vec(z_zsun),
            "v_los_kms": clean_vec(v_los_kms),
            "precomputed_ions": precomputed_ions,
        }
        if s_kpc is not None:
            payload["s_kpc"] = s_kpc
        if x_hi_out is not None:
            payload["x_hi"] = x_hi_out
        if ne_out is not None:
            payload["ne_cm3"] = ne_out
        if b_los_out is not None:
            payload["b_los_ug"] = b_los_out
        return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="HaloSight HDF5 Catalog Bridge")
    parser.add_argument("--inspect", metavar="PATH", help="Inspect an HDF5 catalog file or directory")
    parser.add_argument("--extract", metavar="PATH", help="Extract numeric columns from an HDF5 catalog")
    parser.add_argument(
        "--extract-tree",
        metavar="PATH",
        help="Extract SubLink / LHaloTree / CAESAR merger tree HDF5 into physical JSON",
    )
    parser.add_argument(
        "--extract-lightray",
        metavar="PATH",
        help="Extract yt / Trident LightRay .h5 sightline into normalized CGS JSON",
    )
    parser.add_argument("--bh-mergers", metavar="PATH", default=None, help="Optional blackhole_mergers.hdf5 path")
    parser.add_argument("--bh-details", metavar="PATH", default=None, help="Optional blackhole_details.hdf5 path")
    parser.add_argument("--subhalo-id", type=int, default=None, help="Target root SubfindID/SubhaloID in a multi-tree HDF5")
    parser.add_argument("--snapshot", type=int, default=None, help="Snapshot number (e.g. 99)")
    parser.add_argument("--group", default=None, help="Specific HDF5 group path (e.g. Subhalo, Snapshot_99)")
    parser.add_argument("--max-rows", type=int, default=100_000, help="Maximum rows to extract")
    parser.add_argument(
        "--generate-demo-tng-bundle",
        metavar="DIR",
        help="Generate synthetic TNG supplementary + CAESAR HDF5 files in DIR",
    )
    args = parser.parse_args()
    if args.max_rows <= 0:
        parser.error("--max-rows must be >= 1")
    if args.snapshot is not None and args.snapshot < 0:
        parser.error("--snapshot must be >= 0")

    try:
        if args.inspect:
            payload = inspect_target(args.inspect)
        elif args.extract:
            payload = extract_hdf5_catalog(
                args.extract,
                snapshot=args.snapshot,
                group_name=args.group,
                max_rows=args.max_rows,
            )
        elif args.extract_tree:
            payload = extract_merger_tree(
                args.extract_tree,
                bh_mergers_path=args.bh_mergers,
                bh_details_path=args.bh_details,
                subhalo_id=args.subhalo_id,
            )
        elif args.extract_lightray:
            payload = extract_trident_lightray(args.extract_lightray)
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
