#!/usr/bin/env python3
"""
HaloSight — Zero-Copy Multi-File / Multi-Format Simulation Bridge (CGS1 v2).

Supports native astrophysical snapshots & archives from:
  - AREPO / IllustrisTNG / TNG-Cluster
  - GIZMO-MFM / FIRE-2 (single-file & multi-file snapdir_* shards)
  - SIMBA / MUFASA (including 31+ GB 127M-cell snapshots via strided/bbox slab streaming)
  - EAGLE / SWIFT / Gadget-4 / Athena++ / Generic HDF5
  - Native RAMSES `output_XXXXX/` and Enzo `DDxxxx` AMR outputs (leaf cells via yt)
  - Any other 3D Cartesian output `yt.load` reads (FLASH, Gadget binary, AMReX, Tipsy, ...):
    grid leaf cells or SPH gas particles via yt
  - NumPy `.npz` and `.npy` archives (`--inspect` fast header-only inspection)

Modes:
  1. `--inspect <path>`: Fast header-only inspection (< 100 ms even on 31 GB SIMBA or
     multi-file FIRE-2 snapdirs). Reads ONLY HDF5 Header attributes & dataset metadata
     (ZERO particle data loaded) and prints JSON to stdout.
  2. Default streaming mode: Streams a compact little-endian CGS1 v2 binary buffer to
     stdout (or a Unix domain socket) so `cgs-core` loads native single-file and
     multi-file HDF5 snapshots without requiring compile-time `libhdf5-dev`.
     Supports `--max-cells N` strided subsampling and `--bbox xmin,ymin,zmin,xmax,ymax,zmax`
     spatial frustum cropping so 58M–136M+ cell snapshots never OOM.
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import ctypes
import gc
import io
import json
import math
import os
import re
import socket
import struct
import sys
import time
import zipfile
from typing import Any, Optional

# Physical constants (CGS)
PROTON_MASS_G = 1.67262192369e-24
BOLTZMANN_K_ERG = 1.380649e-16
GAMMA_MINUS_1 = 2.0 / 3.0
XH_DEFAULT = 0.76
Z_SOLAR = 0.0127
MSUN_G = 1.988409870698051e33        # exact IAU 2015 nominal solar mass in g (matches universal_import.rs)
UNIT_MASS_G = 1.0e10 * MSUN_G        # 10^10 Msun in g
UNIT_LENGTH_CM = 3.0856775814913673e21  # 1 kpc in cm (exact IAU 2012, matches universal_import.rs)
LENGTH_UNIT_ROUNDING = 2.0e-4  # 3.086e21 for a kpc is 1.04e-4 off
UNIT_VEL_CMS = 1.0e5                 # 1 km/s in cm/s
YR_TO_S = 3.15576e7
# Tiny positive guard so degenerate/coincident cells never yield 0.0 kpc metadata,
# while preserving sub-kpc ISM boxes (e.g. 0.01-0.5 kpc = 10-500 pc).
MIN_POSITIVE_EXTENT_KPC = 1.0e-6
# Floor of the stored size of a grid cell, and that size (sphere of equal volume) per cell side.
MIN_CELL_HSML_KPC = 1.0e-3
SPHERE_DIAMETER_PER_SIDE = (6.0 / math.pi) ** (1.0 / 3.0)

# CGS1 v4 optional block bitmask (matches crates/cgs-core/src/snapshot.rs)
CGS1_VERSION = 4
CGS1_FLAG_BFIELD = 1 << 0
CGS1_FLAG_NE = 1 << 1
CGS1_FLAG_SFR = 1 << 2
CGS1_FLAG_DUST = 1 << 3
CGS1_FLAG_STAR_KINEMATICS = 1 << 4
CGS1_FLAG_BLACK_HOLES = 1 << 5
CGS1_FLAG_ELEMENT_ABUNDANCES = 1 << 6
# Per-cell hydrogen mass fraction X_H (the one n_H was built with), so n_X / n_H = (X_el / X_H)(m_H / m_X)
# is exact downstream (#1448). Written right after the element block; readers without it use 0.76.
CGS1_FLAG_H_MASS_FRACTION = 1 << 7
CGS1_FLAG_PERIODIC = 1 << 8
CGS1_FLAG_COSMOLOGY = 1 << 9
CGS1_FLAG_VSYS = 1 << 10
CGS1_FLAG_FILE_BASIS = 1 << 11
CGS1_FLAG_PERIODIC_ORIGIN = 1 << 12
CGS1_FLAG_CROP_RADIUS = 1 << 13
CGS1_FLAG_GAS_KERNEL = 1 << 14
CGS1_FLAG_STAR_AGES_ASSUMED = 1 << 15

EAGLE_ELEMENT_NAMES = ("Carbon", "Nitrogen", "Oxygen", "Neon", "Magnesium", "Silicon", "Iron")
CGS1_ELEMENT_KEYS = (
    "elem_c_frac",
    "elem_n_frac",
    "elem_o_frac",
    "elem_ne_frac",
    "elem_mg_frac",
    "elem_si_frac",
    "elem_fe_frac",
)

SLAB_ROWS = 524_288
# f4 columns `write_cgs1` writes per star with kinematics.
STAR_COLUMNS = 13
# Gas fields written only by SIMBA/MUFASA-style GIZMO runs (Grackle, dust, decoupled winds, H2 SF).
SIMBA_GAS_FIELDS = frozenset({"GrackleHI", "Dust_Masses", "NWindLaunches", "FractionH2", "DelayTime"})
SHARD_RE = re.compile(r"^(?P<prefix>.+)\.(?P<idx>\d+)\.(?P<ext>hdf5|h5)$", re.IGNORECASE)
ENZO_GRID_RE = re.compile(r"^Grid\d+$")
FIRE_NAME_RE = re.compile(r"\bfire\b")


def _open_h5(path: str):
    """Open an HDF5 file read-only with locking disabled for fast Lustre/GPFS access."""
    import h5py

    try:
        return h5py.File(path, "r", locking=False, rdcc_nbytes=0, rdcc_nslots=1)
    except TypeError:
        try:
            return h5py.File(path, "r", locking=False)
        except TypeError:
            return h5py.File(path, "r")


try:
    from _hdf5_common import _attr_float, _attr_str, _sanitize_json
except ImportError:
    try:
        from scripts._hdf5_common import _attr_float, _attr_str, _sanitize_json
    except ImportError:
        _script_dir = os.path.dirname(os.path.abspath(__file__))
        if _script_dir not in sys.path:
            sys.path.insert(0, _script_dir)
        try:
            from _hdf5_common import _attr_float, _attr_str, _sanitize_json
        except ImportError:
            # Standalone single-file fallback for external `CGS_HDF5_BRIDGE` deployments.
            def _decode_scalar_str(val: Any, *, errors: str = "ignore") -> str:
                if isinstance(val, (bytes, bytearray)):
                    return val.decode("utf-8", errors=errors)
                if hasattr(val, "item") and not isinstance(val, (str, bytes, bytearray)):
                    try:
                        item = val.item()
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
                    or not hasattr(val_or_attrs, "__contains__")
                    or key not in val_or_attrs
                ):
                    return default
                try:
                    return _decode_scalar_str(val_or_attrs[key], errors="replace").strip()
                except Exception:
                    return default

            def _parse_finite_float(val: Any, default: float | None) -> float | None:
                try:
                    if hasattr(val, "ravel") and callable(val.ravel):
                        flat = val.ravel()
                        if len(flat) == 0:
                            return default
                        val = flat[0]
                    elif hasattr(val, "__len__") and not isinstance(val, (str, bytes, bytearray)):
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
                    if (
                        val_or_attrs is None
                        or not hasattr(val_or_attrs, "__contains__")
                        or key_or_default not in val_or_attrs
                    ):
                        return default
                    return _parse_finite_float(val_or_attrs[key_or_default], default)
                return _parse_finite_float(val_or_attrs, key_or_default)

            def _sanitize_json(obj: Any) -> Any:
                if obj is None or isinstance(obj, (bool, int, str)):
                    return obj
                if isinstance(obj, (bytes, bytearray)):
                    return obj.decode("utf-8", errors="replace")
                if isinstance(obj, float):
                    return obj if math.isfinite(obj) else None
                if isinstance(obj, dict):
                    return {str(k): _sanitize_json(v) for k, v in obj.items()}
                if isinstance(obj, (list, tuple)):
                    return [_sanitize_json(item) for item in obj]
                if hasattr(obj, "tolist") and not isinstance(obj, (bytes, bytearray)):
                    return _sanitize_json(obj.tolist())
                if hasattr(obj, "item") and callable(obj.item):
                    return _sanitize_json(obj.item())
                return obj


try:
    import athena_units as _athena_units_mod
except ImportError:
    try:
        from scripts import athena_units as _athena_units_mod
    except ImportError:
        _athena_script_dir = os.path.dirname(os.path.abspath(__file__))
        if _athena_script_dir not in sys.path:
            sys.path.insert(0, _athena_script_dir)
        try:
            import athena_units as _athena_units_mod
        except ImportError:
            _athena_units_mod = None


def _attr_int_list(val: Any) -> list[int]:
    try:
        if hasattr(val, "__iter__") and not isinstance(val, (str, bytes)):
            return [int(x) for x in val]
        return [int(val)]
    except Exception:
        return []


def _positive_unit(val: Any, name: str) -> float:
    """A code-unit attribute that is present must be finite and > 0; anything else is a broken file."""
    v = _attr_float(val, None)
    if v is None or v <= 0.0:
        raise ValueError(f"Snapshot unit attribute {name!r} must be a finite positive number, got {val!r}")
    return v


# SWIFT kernel_gamma = H/h for 3D runs, from SWIFT src/kernel_hydro.h (keyed by its kernel_name).
# SWIFT writes SmoothingLengths as h ("FWHM of the kernel", SPHENIX hydro_io.h); the support radius
# is H = kernel_gamma * h, written to /HydroScheme "Kernel gamma" (src/hydro_properties.c).
SWIFT_KERNEL_GAMMA_3D = {
    "Cubic spline (M4)": math.sqrt(10.0 / 3.0),
    "Quartic spline (M5)": math.sqrt(375.0 / 92.0),
    "Quintic spline (M6)": math.sqrt(135.0 / 28.0),
    "Wendland C2": math.sqrt(15.0 / 4.0),
    "Wendland C4": math.sqrt(39.0 / 8.0),
    "Wendland C6": math.sqrt(6.0),
}
# SWIFT configure.ac: --with-kernel default is cubic-spline.
SWIFT_DEFAULT_KERNEL = "Cubic spline (M4)"


def _swift_kernel_gamma(f, warn) -> float:
    """H/h for a SWIFT snapshot: /HydroScheme "Kernel gamma", else the "Kernel function" name, else
    SWIFT's default cubic spline (with a warning)."""
    hs = f["HydroScheme"].attrs if "HydroScheme" in f else {}
    g = _attr_float(hs, "Kernel gamma", None)
    if g is not None and g > 1.0:
        return g
    name = _attr_str(hs, "Kernel function", "")
    if name in SWIFT_KERNEL_GAMMA_3D:
        return SWIFT_KERNEL_GAMMA_3D[name]
    warn(
        "SWIFT HydroScheme Kernel gamma not found; SmoothingLengths scaled to support radius "
        f"assuming SWIFT's default {SWIFT_DEFAULT_KERNEL} kernel"
    )
    return SWIFT_KERNEL_GAMMA_3D[SWIFT_DEFAULT_KERNEL]


# Kernel names of cgs-core (SmoothingKernel) for the names SWIFT writes.
SWIFT_KERNEL_IDS = {
    "Cubic spline (M4)": "cubic_spline",
    "Quartic spline (M5)": "quartic_spline",
    "Quintic spline (M6)": "quintic_spline",
    "Wendland C2": "wendland_c2",
    "Wendland C4": "wendland_c4",
    "Wendland C6": "wendland_c6",
}
# GIZMO KERNEL_FUNCTION numbers (Header "Kernel_Function_ID"; GIZMO src/mesh/kernel.h): 3 is the default.
GIZMO_KERNEL_IDS = {
    3: "cubic_spline", 4: "quartic_spline", 5: "quintic_spline", 6: "wendland_c2", 7: "wendland_c4", 9: "wendland_c6",
}


def _gas_kernel_record(f, sim_code: str, code_type: int) -> Optional[dict]:
    """How the gas elements of a particle code are smoothed (cgs-core GasKernel), or None for
    moving-mesh and grid codes and for files that do not identify their code or hold no
    SmoothingLength. `hsml_kpc` is the kernel support radius for every code listed here."""
    if "PartType0" not in f or _first_present(f["PartType0"], ("SmoothingLength", "SmoothingLengths")) is None:
        return None
    # AREPO inherits Gadget's SmoothingLength field; its Config group says it is a mesh (yt's test too).
    if "Config" in f and {"VORONOI", "AMR"} & set(f["Config"].attrs):
        return None

    def record(code: str, kernel: Optional[str], source: str) -> dict:
        if kernel is None:
            return {"code": code, "kernel": "cubic_spline", "radius": "unknown", "source": source}
        return {"code": code, "kernel": kernel, "radius": "stored", "source": source}

    header = f["Header"].attrs if "Header" in f else {}
    names = " ".join(_attr_str(header, k, "") for k in ("SimulationName", "ReadMe", "RunLabel")).lower() + " " + _cutout_source(f)
    assumed = "SmoothingLength of the snapshot; the file does not name its kernel, "
    if code_type in (2, 3):  # GIZMO (FIRE-2, STARFORGE, SIMBA)
        number = _attr_float(header, "Kernel_Function_ID", None)
        # The field names that mark GIZMO files also occur in Gadget-3 ones.
        named = number is not None or "GIZMO_version" in header or "starforge" in names or FIRE_NAME_RE.search(names) or "feedback in realistic environments" in names
        code = "SIMBA (GIZMO MFM)" if code_type == 3 else sim_code if named else "GIZMO or Gadget"
        if number is None:
            return record(code, "cubic_spline", assumed + "cubic spline assumed: the default of GIZMO (Hopkins 2015) and Gadget (Springel 2005)")
        return record(
            code,
            GIZMO_KERNEL_IDS.get(int(number)),
            f"SmoothingLength and Kernel_Function_ID = {int(number)} of the snapshot",
        )
    if code_type == 4:  # EAGLE, and older Gadget-3 runs with the same element tables (OWLS, GIMIC)
        if "eagle" in names or ("RuntimePars" in f and "HashTable" in f):
            return record("EAGLE (Gadget-3, ANARCHY)", "wendland_c2", "SmoothingLength of the snapshot; C2 kernel of Schaye et al. (2015), Appendix A")
        return record("Gadget-3 (OWLS element tables)", "cubic_spline", assumed + "cubic spline assumed: Gadget's default (Springel 2005)")
    if code_type == 13:  # SWIFT
        hs = f["HydroScheme"].attrs if "HydroScheme" in f else {}
        name = _attr_str(hs, "Kernel function", "")
        if not name:
            return record("SWIFT", SWIFT_KERNEL_IDS[SWIFT_DEFAULT_KERNEL], "SmoothingLengths of the snapshot; no kernel name, SWIFT's default assumed")
        return record("SWIFT", SWIFT_KERNEL_IDS.get(name), f"SmoothingLengths and HydroScheme 'Kernel function' = {name} of the snapshot")
    if code_type == 1 and sim_code == "Gadget-4":
        config = {str(k).upper() for k in f["Config"].attrs} if "Config" in f else set()
        kernel = next((k.lower() for k in ("WENDLAND_C2", "WENDLAND_C4", "WENDLAND_C6") if f"{k}_KERNEL" in config), "cubic_spline")
        return record("Gadget", kernel, "SmoothingLength of the snapshot; cubic spline assumed unless Config names a Wendland kernel")
    return None


def _yt_gas_kernel_record(ds) -> Optional[dict]:
    """[`_gas_kernel_record`] for the particle formats only yt reads. AREPO files opened by yt also have a
    `smoothing_length`, one yt makes up from the cell volume, so formats not listed here get no record."""
    dtype = str(getattr(ds, "dataset_type", "") or "")
    kernel = str(getattr(ds, "kernel_name", "") or "")
    if kernel != "cubic":
        return None
    if dtype == "tipsy":
        n = int(getattr(ds, "num_neighbors", 32))
        source = (
            f"Tipsy files hold no smoothing length: the support radius is the distance to neighbour {n} computed by yt, "
            "not the simulation's own; cubic spline kernel (Wadsley et al. 2004)"
        )
        return {"code": "Gasoline or ChaNGa (Tipsy)", "kernel": "cubic_spline", "radius": "stored", "source": source}
    if dtype == "gadget_binary" and ("Gas", "SmoothingLength") in (getattr(ds, "field_list", ()) or ()):
        source = "SmoothingLength of the snapshot; cubic spline is Gadget's kernel (Springel 2005)"
        return {"code": "Gadget (binary)", "kernel": "cubic_spline", "radius": "stored", "source": source}
    return None


def _yt_grid_record(ds, side_kpc, center_kpc) -> dict:
    """The leaf cells of a grid code as cubes (cgs-core `GasKernel`, kernel `cube`), so sightlines
    cross each cell's own box. `side_kpc` holds the cube roots of the cell volumes. A grid whose
    cells are not known cubes gets radius `unknown` and the reason."""
    import numpy as np

    root = ds.domain_width.to("kpc").d / np.asarray(ds.domain_dimensions, dtype=np.float64)
    n = np.maximum(np.rint(root[0] / side_kpc), 1.0)
    record = {"code": type(ds).__name__.replace("Dataset", ""), "kernel": "cube", "radius": "unknown"}
    if not np.allclose(root, root[0], rtol=1e-6, atol=0.0):
        record["source"] = "the sides of a cell differ in length"
    elif np.any(np.abs(root[0] / n / side_kpc - 1.0) > 1e-5):
        record["source"] = "cell sizes are not whole fractions of the root cell"
    elif SPHERE_DIAMETER_PER_SIDE * float(side_kpc.min()) <= MIN_CELL_HSML_KPC:
        record["source"] = f"cells are smaller than the {MIN_CELL_HSML_KPC:g} kpc floor of the stored size"
    else:
        origin = ds.domain_left_edge.to("kpc").d - center_kpc
        record.update(
            radius="cell_sphere",
            lattice={"at": {"origin_kpc": [float(v) for v in origin], "unit_kpc": float(root[0])}},
            source=f"leaf cells and root grid read by yt ({type(ds).__name__})",
        )
    return record


def _ensure_entry_inside_dir(real_dir: str, candidate: str) -> None:
    """Reject symlinks inside a snapshot directory whose resolved target escapes `real_dir`."""
    if not os.path.islink(candidate):
        return
    real_cand = os.path.realpath(candidate)
    try:
        in_dir = os.path.commonpath([real_dir, real_cand]) == real_dir
    except ValueError:
        in_dir = False
    if not in_dir:
        raise PermissionError(
            f"Refusing symlink escaping snapshot directory: {os.path.basename(candidate)}"
        )


def _is_confined_regular_file(real_dir: str, entry: os.DirEntry) -> bool:
    """Return True if `entry` is a regular file, or a symlink to a regular file confined inside `real_dir`."""
    try:
        if entry.is_symlink():
            real_ep = os.path.realpath(entry.path)
            if os.path.commonpath([real_dir, real_ep]) != real_dir:
                return False
            return os.path.isfile(real_ep)
        return entry.is_file(follow_symlinks=False)
    except (OSError, ValueError):
        return False


def _validate_shard_indices(prefix: str, ordered: list[tuple[int, str, int]]) -> None:
    """Enforce the same completeness invariants as `SnapshotShardSet::incomplete_reason` in Rust."""
    if len(ordered) < 2:
        return
    indices = [idx for idx, _, _ in ordered]
    for i in range(len(indices) - 1):
        if indices[i] == indices[i + 1]:
            raise ValueError(
                f"multi-file snapshot '{prefix}' has two files for shard {indices[i]} "
                "(e.g. .1 and .01); keep one"
            )
    missing: list[int] = []
    nxt = 0
    for idx in indices:
        while nxt < idx and len(missing) < 16:
            missing.append(nxt)
            nxt += 1
        if len(missing) >= 16:
            break
        nxt = max(nxt, idx + 1)
    if missing:
        raise ValueError(
            f"multi-file snapshot '{prefix}' is missing shard(s) {missing}; "
            "loading it would leave holes in the volume"
        )


def discover_hdf5_shards(path: str) -> tuple[list[str], int]:
    """
    Auto-discover all sibling HDF5 shards when given either:
      - a `snapdir_*` directory (or any directory containing HDF5 files), OR
      - a shard file such as `snap_099.0.hdf5` / `snapshot_600.0.hdf5`, OR
      - a single standalone `.hdf5` / `.h5` file.
    Returns `(sorted_shard_paths, total_bytes)`.
    """
    abs_path = os.path.abspath(path)
    if os.path.isdir(abs_path):
        real_dir = os.path.realpath(abs_path)
        groups: dict[str, list[tuple[int, str, int]]] = {}
        singles: list[tuple[str, int]] = []
        with os.scandir(abs_path) as it:
            for entry in it:
                name = entry.name
                if name.startswith("."):
                    continue
                low = name.lower()
                if not (low.endswith(".hdf5") or low.endswith(".h5")):
                    continue
                if not _is_confined_regular_file(real_dir, entry):
                    continue
                try:
                    sz = entry.stat().st_size
                except OSError:
                    continue
                m = SHARD_RE.match(name)
                if m:
                    # Group by prefix alone so mixed `.hdf5`/`.h5` shard sets are not split.
                    key = m.group("prefix")
                    groups.setdefault(key, []).append((int(m.group("idx")), entry.path, sz))
                else:
                    singles.append((entry.path, sz))

        # Same rule as resolve_directory_shards in crates/cgs-core/src/io/multifile.rs:
        # largest group of >= 2 shards, ties to the lexicographically first prefix.
        multi = {k: v for k, v in groups.items() if len(v) >= 2}
        if multi:
            best_key = min(multi.keys(), key=lambda k: (-len(multi[k]), k))
            ordered = sorted(multi[best_key], key=lambda item: (item[0], item[1]))
            _validate_shard_indices(best_key, ordered)
            shards = [p for _, p, _ in ordered]
            total_bytes = sum(sz for _, _, sz in ordered)
            return shards, total_bytes

        singles += [(p, sz) for v in groups.values() for _, p, sz in v]
        if len(singles) > 1:
            names = sorted(os.path.basename(p) for p, _ in singles)
            raise ValueError(f"{abs_path} holds several snapshots, pick one file: {names}")
        if singles:
            return [singles[0][0]], singles[0][1]

        return [], 0

    # File path: check if it belongs to a multi-file shard series
    parent = os.path.dirname(abs_path)
    base = os.path.basename(abs_path)
    real_parent = os.path.realpath(parent) if parent else os.path.realpath(".")
    _ensure_entry_inside_dir(real_parent, abs_path)
    m = SHARD_RE.match(base) if not base.startswith(".") else None
    if m and parent and os.path.isdir(parent):
        real_parent = os.path.realpath(parent)
        target_prefix = m.group("prefix")
        matches: list[tuple[int, str, int]] = []
        with os.scandir(parent) as it:
            for entry in it:
                if entry.name.startswith("."):
                    continue
                em = SHARD_RE.match(entry.name)
                if not em:
                    continue
                if em.group("prefix") == target_prefix:
                    if not _is_confined_regular_file(real_parent, entry):
                        continue
                    try:
                        sz = entry.stat().st_size
                    except OSError:
                        continue
                    matches.append((int(em.group("idx")), entry.path, sz))
        if len(matches) >= 2:
            matches.sort(key=lambda item: (item[0], item[1]))
            _validate_shard_indices(target_prefix, matches)
            return [p for _, p, _ in matches], sum(sz for _, _, sz in matches)

    try:
        sz = os.path.getsize(abs_path)
    except OSError:
        sz = 0
    return [abs_path], sz


def detect_sim_code(f, path: str = "") -> tuple[str, int]:
    """
    Identify simulation code & CGS1 code_type_id from HDF5 metadata ONLY (zero data read).
    Returns `(sim_code_name, cgs1_code_type_id)`:
      0 = ArepoTng, 1 = Gadget4/Generic, 2 = GizmoFire, 3 = Simba,
      4 = Eagle, 5 = AthenaPP, 6 = Ramses, 10 = Enzo, 13 = Swift
    """
    header_obj = f["Header"] if "Header" in f else None
    raw_header = getattr(header_obj, "attrs", None) if header_obj is not None else None
    header = raw_header if (raw_header is not None and hasattr(raw_header, "keys")) else {}
    h_keys = set(header.keys())
    pt0_obj = f["PartType0"] if "PartType0" in f else None
    pt0_keys = set(pt0_obj.keys()) if pt0_obj is not None and hasattr(pt0_obj, "keys") else set()

    # SWIFT check
    if "Code" in f:
        try:
            code_attrs = f["Code"].attrs
            if "Code" in code_attrs and "swift" in _attr_str(code_attrs["Code"]).lower():
                return "SWIFT", 13
        except Exception:
            pass
    if (
        ("Cosmology" in f and "Units" in f and "SmoothingLengths" in pt0_keys)
        or ("Densities" in pt0_keys and "SmoothingLengths" in pt0_keys)
        or bool(
            {
                "InternalEnergies",
                "MetalMassFractions",
                "SmoothedMetalMassFractions",
                "ElementMassFractions",
                "SmoothedElementMassFractions",
            }
            & pt0_keys
        )
    ):
        return "SWIFT", 13

    sim_name = _attr_str(header.get("SimulationName", "")).lower()
    readme = _attr_str(header.get("ReadMe", "")).lower()
    run_label = _attr_str(header.get("RunLabel", "")).lower()
    base_lower = os.path.basename(path).lower()
    # Slimmed cutouts rename every code's fields to the TNG schema (GFM_*), so the run name they
    # keep in CutoutInfo.Selection["source"] is the only record of the code that made them.
    source = _cutout_source(f)

    # SIMBA / MUFASA: two or more of the SIMBA-specific gas fields (same rule as Rust
    # SimCodeKind::detect_from_hdf5_schema, pinned by scripts/tests/simba_detection_cases.json),
    # or the run name in the header. AGS-Softening alone is generic GIZMO, not SIMBA.
    if (
        len(SIMBA_GAS_FIELDS & pt0_keys) >= 2
        or any(tok in sim_name or tok in readme or tok in source for tok in ("simba", "mufasa"))
    ):
        return "SIMBA", 3

    # EAGLE check
    if (
        "eagle" in run_label
        or "eagle" in sim_name
        or "eagle" in readme
        or "SmoothedElementAbundance" in pt0_keys
        or "ElementAbundance" in pt0_keys
    ):
        return "EAGLE", 4

    # Filename hint only after the field- and header-based rules, and never over TNG/EAGLE fields.
    if any(tok in base_lower for tok in ("simba", "mufasa")) and not (
        {"GFM_Metallicity", "GFM_Metals"} & pt0_keys
    ):
        return "SIMBA", 3

    # FIRE-2 provenance (CutoutInfo.Selection["source"] / Header SimulationName / ReadMe),
    # checked before AREPO/TNG because slimmed FIRE-2 cutouts carry TNG field names.
    if (
        "feedback in realistic environments" in readme
        or FIRE_NAME_RE.search(readme) is not None
        or FIRE_NAME_RE.search(sim_name) is not None
        or FIRE_NAME_RE.search(source) is not None
        or "Compactify_Version" in h_keys
    ):
        return "GIZMO/FIRE-2", 2

    # AREPO / IllustrisTNG explicit provenance or GFM_* schema
    if (
        "tng" in sim_name
        or "tng" in readme
        or "tng" in source
        or "illustris" in sim_name
        or "illustris" in readme
        or "illustris" in source
        or "GFM_Metallicity" in pt0_keys
        or "GFM_Metals" in pt0_keys
        or "GFM_CoolingRate" in pt0_keys
        or "GFM_AGNRadiation" in pt0_keys
    ):
        return "AREPO/TNG", 0

    # GIZMO / STARFORGE (Sub-pc GMC) check before generic GIZMO/FIRE-2 field check
    pt5_keys = (
        set(f["PartType5"].keys())
        if "PartType5" in f and hasattr(f["PartType5"], "keys")
        else set()
    )
    all_gizmo_keys = pt0_keys | pt5_keys
    if (
        "starforge" in sim_name
        or "starforge" in readme
        or "starforge" in source
        or "ProtoStellarStage" in all_gizmo_keys
        or "ProtoStellarRadius_inSolar" in all_gizmo_keys
        or "MolecularMassFraction" in all_gizmo_keys
        or (
            "PartType5" in f
            and "SmoothingLength" in pt0_keys
            and (
                "BH_Mass" in all_gizmo_keys
                or "StarFormationTime" in all_gizmo_keys
                or "Dust_Temperature" in all_gizmo_keys
            )
        )
    ):
        return "GIZMO/STARFORGE", 2

    # AREPO writes its compile options to /Config; VORONOI is the moving mesh, which Gadget-4 does not have.
    if "PartType0" in f and "Config" in f and "VORONOI" in f["Config"].attrs:
        return "AREPO/TNG", 0

    # Explicit Gadget-4 layout: /Parameters or /Config top-level groups (unless 11-col FIRE Metallicity or RAMSES /hydro)
    is_fire_11col = False
    if "Metallicity" in pt0_keys:
        try:
            z_ds = f["PartType0"]["Metallicity"]
            is_fire_11col = getattr(z_ds, "ndim", 0) == 2 and z_ds.shape[1] >= 11
        except Exception:
            pass
    if (
        "PartType0" in f
        and ("Parameters" in f or "Config" in f)
        and not is_fire_11col
        and "hydro" not in f
    ):
        return "Gadget-4", 1

    # GIZMO / FIRE-2 field check (matches schema.rs: SmoothingLength + Metallicity/Potential/Flag_Sfr/Flag_Metals)
    if (
        "SmoothingLength" in pt0_keys
        and (
            "Metallicity" in pt0_keys
            or "Potential" in pt0_keys
            or "Flag_Sfr" in h_keys
            or "Flag_Metals" in h_keys
        )
    ):
        return "GIZMO/FIRE-2", 2

    # AREPO / IllustrisTNG moving-mesh fallback: ElectronAbundance without SPH SmoothingLength
    if "PartType0" in f and "ElectronAbundance" in pt0_keys and "SmoothingLength" not in pt0_keys:
        return "AREPO/TNG", 0

    # Grid / AMR codes. Athena++ .athdf files carry these root attributes (outputs/athena_hdf5.cpp).
    f_attrs = getattr(f, "attrs", None)
    if f_attrs is not None and hasattr(f_attrs, "keys") and ATHENA_ROOT_ATTRS <= set(f_attrs.keys()):
        return "Athena++", 5
    if "hydro" in f:
        return "RAMSES", 6
    if any(ENZO_GRID_RE.match(str(k)) for k in f.keys()):
        return "Enzo", 10

    # Gadget-4 check
    if "PartType0" in f and (
        "Parameters" in f or "Config" in f or "Git_commit" in h_keys or "HubbleParam" in h_keys
    ):
        return "Gadget-4", 1

    return "Generic", 1


def _cutout_source(f) -> str:
    """Lower-case CutoutInfo.Selection["source"] ("fire-2 m12i_res7100 snapshot 600"), or ""."""
    try:
        sel = json.loads(_attr_str(f["CutoutInfo"].attrs["Selection"]))
        return str(sel.get("source", "")).lower() if isinstance(sel, dict) else ""
    except Exception:
        return ""


ATHENA_ROOT_ATTRS = frozenset({"RootGridX1", "RootGridSize", "MeshBlockSize", "DatasetNames", "VariableNames"})

MAX_NPY_HEADER_BYTES = 65536


def _read_npy_header_only(stream) -> dict[str, Any]:
    """Read ONLY the NPY v1/v2/v3 header (dtype, shape, fortran_order) without reading payload."""
    magic = stream.read(6)
    if magic != b"\x93NUMPY":
        raise ValueError("Invalid NPY magic bytes")
    ver = stream.read(2)
    if len(ver) < 2:
        raise ValueError("Truncated NPY version")
    major = ver[0]
    if major == 1:
        raw_hlen = stream.read(2)
        if len(raw_hlen) < 2:
            raise ValueError("Truncated NPY v1 header length")
        hlen = struct.unpack("<H", raw_hlen)[0]
    elif major in (2, 3):
        raw_hlen = stream.read(4)
        if len(raw_hlen) < 4:
            raise ValueError("Truncated NPY v2/v3 header length")
        hlen = struct.unpack("<I", raw_hlen)[0]
    else:
        raise ValueError(f"Unsupported NPY version {major}")
    if hlen > MAX_NPY_HEADER_BYTES:
        raise ValueError(
            f"NPY header length {hlen} exceeds MAX_NPY_HEADER_BYTES ({MAX_NPY_HEADER_BYTES})"
        )
    raw_hdr_bytes = stream.read(hlen)
    if len(raw_hdr_bytes) < hlen:
        raise ValueError("Truncated NPY header payload")
    raw_hdr = raw_hdr_bytes.decode("latin1").strip()
    meta = ast.literal_eval(raw_hdr)
    if not isinstance(meta, dict):
        raise ValueError("Invalid NPY header: expected dict literal")
    shape = list(meta.get("shape", ()))
    dtype = str(meta.get("descr", "unknown"))
    return {
        "shape": [int(x) for x in shape],
        "dtype": dtype,
        "fortran_order": bool(meta.get("fortran_order", False)),
    }


def inspect_npz_or_npy(path: str, t0: float) -> dict[str, Any]:
    """Fast header-only inspection of `.npz` or `.npy` files (ZERO array data loaded)."""
    abs_path = os.path.abspath(path)
    total_bytes = os.path.getsize(abs_path)
    lower = abs_path.lower()
    arrays_meta: dict[str, dict[str, Any]] = {}

    if lower.endswith(".npz"):
        fmt = "npz"
        sim_code = "NumPy/NPZ"
        with zipfile.ZipFile(abs_path, "r") as zf:
            for info in zf.infolist():
                key = info.filename
                if key.endswith(".npy"):
                    clean_key = key[:-4]
                    try:
                        with zf.open(info, "r") as member:
                            hdr = _read_npy_header_only(member)
                            hdr["compressed_bytes"] = int(info.compress_size)
                            hdr["uncompressed_bytes"] = int(info.file_size)
                            arrays_meta[clean_key] = hdr
                    except Exception as exc:
                        arrays_meta[clean_key] = {"error": str(exc)}
                else:
                    arrays_meta[key] = {
                        "shape": [],
                        "dtype": "raw",
                        "uncompressed_bytes": int(info.file_size),
                    }
    else:
        fmt = "npy"
        sim_code = "NumPy/NPY"
        stem = os.path.splitext(os.path.basename(abs_path))[0]
        with open(abs_path, "rb") as fh:
            arrays_meta[stem] = _read_npy_header_only(fh)

    # Infer gas particle count if standard coordinate keys exist
    gas_count = 0
    for candidate in ("Coordinates", "pos", "positions", "x_kpc", "x", "Density", "nH", "nh_cm3"):
        if candidate in arrays_meta and arrays_meta[candidate].get("shape"):
            shape = arrays_meta[candidate]["shape"]
            if candidate in ("Coordinates", "pos", "positions") and len(shape) == 2:
                if shape[1] == 3:
                    gas_count = int(shape[0])
                elif shape[0] == 3:
                    gas_count = int(shape[1])
                else:
                    gas_count = int(shape[0])
            else:
                gas_count = int(shape[0])
            break
    if gas_count == 0 and len(arrays_meta) == 1:
        only = next(iter(arrays_meta.values()))
        if only.get("shape"):
            gas_count = int(only["shape"][0])

    fields = sorted(arrays_meta.keys())
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "path": path,
        "resolved_path": abs_path,
        "format": fmt,
        "sim_code": sim_code,
        "code_type_id": 8,
        "shard_count": 1,
        "shards": [abs_path],
        "total_bytes": int(total_bytes),
        "redshift": None,
        "box_size_kpc": None,
        "hubble": None,
        "is_cutout": False,
        "part_counts": {
            "PartType0": gas_count,
            "PartType1": 0,
            "PartType2": 0,
            "PartType3": 0,
            "PartType4": 0,
            "PartType5": 0,
        },
        "gas_count": gas_count,
        "dm_count": 0,
        "stars_count": 0,
        "bh_count": 0,
        "total_particles": gas_count,
        "gas_fields": fields,
        "star_fields": [],
        "dm_fields": [],
        "bh_fields": [],
        "arrays": arrays_meta,
        "inspect_ms": round(elapsed_ms, 3),
    }


def _dataset_cgs_factor(dset, a: float, h: float) -> Optional[float]:
    """Honor EAGLE (`CGSConversionFactor`, `aexp-scale-exponent`, `h-scale-exponent`) and
    SWIFT (`Conversion factor to CGS (not including cosmological corrections)`, `a-scale exponent`,
    `h-scale exponent`) per-dataset unit conversion attributes."""
    if dset is None or not hasattr(dset, "attrs"):
        return None
    attrs = dset.attrs
    if attrs is None or not hasattr(attrs, "__contains__"):
        return None

    def _first_finite_attr(keys: tuple[str, ...], default: float = 0.0) -> float:
        for k in keys:
            if k in attrs:
                try:
                    val = _attr_float(attrs[k], None)
                except Exception:
                    continue
                if val is not None:
                    return val
        return default

    if "CGSConversionFactor" in attrs:
        try:
            cgs = _attr_float(attrs["CGSConversionFactor"], 0.0)
        except Exception:
            return None
    elif "Conversion factor to CGS (not including cosmological corrections)" in attrs:
        try:
            cgs = _attr_float(
                attrs["Conversion factor to CGS (not including cosmological corrections)"],
                0.0,
            )
        except Exception:
            return None
    else:
        return None
    if cgs is None or cgs <= 0.0:
        return None
    cgs = _exact_length_unit(cgs)
    aexp = _first_finite_attr(("aexp-scale-exponent", "a_scale_exponent", "a-scale exponent"), 0.0)
    hexp = _first_finite_attr(("h-scale-exponent", "h_scale_exponent", "h-scale exponent"), 0.0)
    if isinstance(a, bool) or isinstance(h, bool):
        return None
    try:
        a_f = float(a)
        h_f = float(h)
    except (TypeError, ValueError):
        return None
    if aexp != 0.0 and (not math.isfinite(a_f) or a_f <= 0.0):
        return None
    if hexp != 0.0 and (not math.isfinite(h_f) or h_f <= 0.0):
        return None
    try:
        a_term = (a_f ** aexp) if aexp != 0.0 else 1.0
        h_term = (h_f ** hexp) if hexp != 0.0 else 1.0
        factor = cgs * a_term * h_term
    except (OverflowError, ZeroDivisionError, ValueError):
        return None
    if not isinstance(factor, float) or not math.isfinite(factor) or factor <= 0.0:
        return None
    return factor


def _exact_length_unit(cm: float) -> float:
    """A file's length unit [cm], exact when the file wrote a rounded pc, kpc or Mpc.

    TNG writes 3.085678e21 for its kpc, 1.36e-7 too long. Taken literally, that moves cells at 50 Mpc from the box
    corner by 7 pc against a centre given in ckpc/h or kpc."""
    for exact in (1.0e-3 * UNIT_LENGTH_CM, UNIT_LENGTH_CM, 1.0e3 * UNIT_LENGTH_CM):
        if abs(cm / exact - 1.0) <= LENGTH_UNIT_ROUNDING:
            return exact
    return cm


def _local_scale(dset, a: float, h: float, denom: float, fallback: float) -> float:
    """Resolve per-dataset CGS conversion divided by `denom`, falling back to `fallback`."""
    cgs_f = _dataset_cgs_factor(dset, a, h) if dset is not None else None
    if cgs_f is None or isinstance(denom, bool):
        return fallback
    try:
        denom_f = float(denom)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(denom_f) or denom_f <= 0.0:
        return fallback
    scaled = cgs_f / denom_f
    return scaled if (math.isfinite(scaled) and scaled > 0.0) else fallback


def _find_eagle_element_group(pt0):
    """Return EAGLE's nested `SmoothedElementAbundance` or `ElementAbundance` HDF5 group if present.

    Prefers a non-empty group when `SmoothedElementAbundance` exists but is empty while
    `ElementAbundance` holds element datasets.
    """
    if pt0 is None or not hasattr(pt0, "__contains__"):
        return None
    fallback = None
    for grp_name in ("SmoothedElementAbundance", "ElementAbundance"):
        if grp_name in pt0:
            try:
                obj = pt0[grp_name]
            except (KeyError, TypeError, OSError):
                continue
            if obj is not None and hasattr(obj, "keys"):
                if fallback is None:
                    fallback = obj
                try:
                    if len(obj.keys()) > 0:
                        return obj
                except Exception:
                    return obj
    return fallback


def _is_cutout_file(f, header, path: str) -> bool:
    """Return True if the HDF5 file/header/filename identifies a subhalo/region cutout."""
    return (
        ("CutoutInfo" in f)
        or ("CutoutID" in header)
        or ("CutoutType" in header)
        or ("cutout" in os.path.basename(path).lower())
    )


def _detection_shard(shards: list[str]) -> str:
    """First shard holding non-empty PartType0 (multi-file shard 0 can be header-only or empty), else shards[0]."""
    fallback_with_pt0: Optional[str] = None
    for sp in shards:
        try:
            with _open_h5(sp) as f:
                if "PartType0" in f:
                    if fallback_with_pt0 is None:
                        fallback_with_pt0 = sp
                    pt0 = f["PartType0"]
                    if "Coordinates" in pt0 and int(pt0["Coordinates"].shape[0]) > 0:
                        return sp
        except OSError:
            continue
    return fallback_with_pt0 if fallback_with_pt0 is not None else shards[0]


def _eagle_element_dset(pt0, element: str):
    """Return `(dataset, group_name)` for one EAGLE element, smoothed group first, else `(None, None)`."""
    if pt0 is None or not element or not hasattr(pt0, "__contains__"):
        return None, None
    for grp_name in ("SmoothedElementAbundance", "ElementAbundance"):
        if grp_name not in pt0:
            continue
        try:
            grp = pt0[grp_name]
        except (KeyError, TypeError, OSError):
            continue
        if (
            grp is not None
            and hasattr(grp, "keys")
            and hasattr(grp, "__contains__")
            and element in grp
        ):
            try:
                obj = grp[element]
            except (KeyError, TypeError, OSError):
                continue
            if obj is not None and (hasattr(obj, "shape") or not hasattr(obj, "keys")):
                return obj, grp_name
    return None, None


def _resolve_units_and_cosmology(f, sim_code: str) -> dict[str, Any]:
    """Code units, h, z, a and the comoving flag, looked up in Header, then the GADGET-4
    `Parameters` group, then the EAGLE/SWIFT `Units` group, then GIZMO aliases
    (SWIFT: `Unit length in cgs (U_L)`, U_V = U_L / U_t).
    Every fallback to a default is recorded in `warnings`, except the GIZMO defaults on SIMBA
    files, which go to `notes` (SIMBA writes no Unit* attributes and is always a cosmological run)."""
    header = f["Header"].attrs if "Header" in f else {}
    params = f["Parameters"].attrs if "Parameters" in f else {}
    units_grp = f["Units"].attrs if "Units" in f else {}
    cosmo = f["Cosmology"].attrs if "Cosmology" in f else {}
    hydro_attrs = f["hydro"].attrs if (sim_code == "RAMSES" and "hydro" in f) else {}
    warnings: list[str] = []
    notes: list[str] = []
    # GIZMO User Guide, "Snapshot & Initial Condition Files > Units": params.txt defaults are
    # 1 h^-1 kpc, 10^10 h^-1 Msun and 1 km/s, i.e. UNIT_LENGTH_CM, UNIT_MASS_G, UNIT_VEL_CMS.
    gizmo_default = notes if sim_code == "SIMBA" else warnings

    def lookup(*keys):
        for grp in (header, params, units_grp):
            for k in keys:
                if k in grp:
                    return grp[k]
        return None

    def unit(keys, default, label):
        v = lookup(*keys)
        if v is None:
            gizmo_default.append(f"{keys[0]} not found, assuming {label}")
            return default
        return _positive_unit(v, keys[0])

    has_gadget_units = lookup("UnitLength_in_cm", "UnitLength_In_CGS") is not None
    units_from_hydro = (
        sim_code == "RAMSES"
        and bool(hydro_attrs)
        and not has_gadget_units
        and any(k in hydro_attrs for k in ("unit_l", "unit_d", "unit_t"))
    )

    unit_temp_k = 1.0
    if sim_code == "SWIFT":
        has_units = "Units" in f
        u_attrs = f["Units"].attrs if has_units else {}
        if not has_units:
            warnings.append(
                "Units group not found in SWIFT snapshot; assuming Mpc, 1e10 Msun, km/s"
            )

        def swift_unit(key, default, label):
            if key not in u_attrs:
                if default is not None and has_units:
                    warnings.append(f"{key} not found, assuming {label}")
                return default
            return _positive_unit(u_attrs[key], key)

        unit_len_cm = swift_unit("Unit length in cgs (U_L)", 1000.0 * UNIT_LENGTH_CM, "Mpc")
        unit_mass_g = swift_unit("Unit mass in cgs (U_M)", UNIT_MASS_G, "1e10 Msun")
        unit_time_s = swift_unit("Unit time in cgs (U_t)", None, "") or 0.0
        if unit_time_s > 0.0:
            unit_vel_cms = unit_len_cm / unit_time_s
        elif "Unit velocity in cgs (U_V)" in u_attrs:
            unit_vel_cms = _positive_unit(u_attrs["Unit velocity in cgs (U_V)"], "Unit velocity in cgs (U_V)")
            unit_time_s = unit_len_cm / unit_vel_cms
        else:
            unit_vel_cms = UNIT_VEL_CMS
            unit_time_s = unit_len_cm / unit_vel_cms
            if has_units:
                warnings.append("Unit time in cgs (U_t) not found, assuming km/s velocities")
        if "Unit temperature in cgs (U_T)" in u_attrs:
            unit_temp_k = _positive_unit(u_attrs["Unit temperature in cgs (U_T)"], "Unit temperature in cgs (U_T)")
    elif units_from_hydro:
        def hydro_unit(key, default, label):
            if key not in hydro_attrs:
                warnings.append(f"hydro/{key} not found, assuming {label}")
                return default
            return _positive_unit(hydro_attrs[key], f"hydro/{key}")

        unit_len_cm = hydro_unit("unit_l", UNIT_LENGTH_CM, "kpc")
        unit_d_cgs = hydro_unit("unit_d", UNIT_MASS_G / (unit_len_cm ** 3), "1e10 Msun / U_L^3")
        unit_t_s = hydro_unit("unit_t", unit_len_cm / UNIT_VEL_CMS, "U_L / (km/s)")
        unit_mass_g = unit_d_cgs * (unit_len_cm ** 3)
        unit_vel_cms = unit_len_cm / unit_t_s
        unit_time_s = unit_t_s
    else:
        unit_len_cm = unit(("UnitLength_in_cm", "UnitLength_In_CGS"), UNIT_LENGTH_CM, "kpc/h")
        unit_mass_g = unit(("UnitMass_in_g", "UnitMass_In_CGS"), UNIT_MASS_G, "1e10 Msun/h")
        unit_vel_cms = unit(("UnitVelocity_in_cm_per_s", "UnitVelocity_In_CGS"), UNIT_VEL_CMS, "km/s")
        unit_time_s = unit_len_cm / max(unit_vel_cms, 1.0)
    if not units_from_hydro:  # RAMSES unit_l is a true physical length, never a rounded kpc
        unit_len_cm = _exact_length_unit(unit_len_cm)

    h_raw = lookup("HubbleParam")
    if h_raw is None:
        h_raw = cosmo.get("h")
    h_from_hydro_h0 = False
    if h_raw is None and units_from_hydro and "H0" in hydro_attrs:
        h_raw = hydro_attrs["H0"]
        h_from_hydro_h0 = True
    if h_raw is None:
        warnings.append("HubbleParam not found, assuming h = 0.6774")
    h = _attr_float(h_raw if h_raw is not None else 0.6774, 0.6774)
    if h_from_hydro_h0 and h > 5.0:
        h = h / 100.0
    h_from_header = h_raw is not None and h > 0.0
    if h <= 0.0:
        h = 0.6774
    z_raw = None
    if "Redshift" in header:
        z_raw = _attr_float(header["Redshift"], None)
    elif "Redshift" in cosmo:
        z_raw = _attr_float(cosmo["Redshift"], None)
    explicit_z = z_raw
    if explicit_z is not None and abs(explicit_z) < 1e-12:
        explicit_z = 0.0

    explicit_a = None
    a_sources = [
        (cosmo, "Scale-factor"),
        (cosmo, "ScaleFactor"),
        (header, "Scale-factor"),
        (header, "ScaleFactor"),
        (header, "ExpansionFactor"),
    ]
    if units_from_hydro:
        a_sources.append((hydro_attrs, "aexp"))
    for src_grp, key in a_sources:
        if key in src_grp:
            cand = _attr_float(src_grp[key], None)
            if cand is not None and cand > 0.0:
                explicit_a = cand
                break

    flag = lookup("ComovingIntegrationOn")
    if flag is None:
        flag = cosmo.get("Cosmological run")
    if flag is not None:
        comoving = bool(_attr_float(flag, 1.0))
    else:
        omega0_raw = lookup("Omega0")
        if omega0_raw is None:
            omega0_raw = cosmo.get("Omega_m")
        if omega0_raw is None and units_from_hydro:
            omega0_raw = hydro_attrs.get("omega_m")
        omega_l_raw = lookup("OmegaLambda")
        if omega_l_raw is None:
            omega_l_raw = cosmo.get("Omega_lambda")
        if omega_l_raw is None and units_from_hydro:
            omega_l_raw = hydro_attrs.get("omega_l")
        has_nonzero_omega = (
            (omega0_raw is not None and _attr_float(omega0_raw, 0.0) > 0.0)
            or (omega_l_raw is not None and _attr_float(omega_l_raw, 0.0) > 0.0)
        )
        has_cosmo_group = "Cosmology" in f
        has_cosmo_scale = explicit_a is not None and abs(explicit_a - 1.0) > 1e-6
        if has_nonzero_omega or (explicit_z is not None and explicit_z > 0.0) or has_cosmo_scale:
            comoving = True
            if not has_cosmo_group and not units_from_hydro:
                gizmo_default.append(
                    "ComovingIntegrationOn not found; assuming comoving units from header cosmology "
                    "(set ComovingIntegrationOn=0 for isolated runs)"
                )
        else:
            comoving = False
            warnings.append(
                "ComovingIntegrationOn not found and no positive Omega0/OmegaLambda or Cosmology redshift; "
                "assuming physical units"
            )

    if comoving:
        if explicit_a is not None:
            a = explicit_a
        elif explicit_z is not None and explicit_z >= 0.0:
            a = 1.0 / (1.0 + explicit_z)
        else:
            time_cand = _attr_float(header.get("Time"), None) if "Time" in header else None
            a = time_cand if (time_cand is not None and time_cand > 0.0) else 1.0
        z = explicit_z if explicit_z is not None else max(1.0 / max(a, 1e-4) - 1.0, 0.0)
        if abs(z) < 1e-12:
            z = 0.0
    else:
        a = 1.0
        z = explicit_z if (explicit_z is not None and explicit_z >= 0.0) else 0.0

    return {
        "h": h, "h_from_header": h_from_header, "z": z, "a": a, "comoving": comoving,
        "units_from_hydro": units_from_hydro,
        "unit_len_cm": unit_len_cm, "unit_mass_g": unit_mass_g, "unit_vel_cms": unit_vel_cms,
        "unit_time_s": unit_time_s, "unit_temp_k": unit_temp_k,
        "time": _attr_float(header.get("Time", hydro_attrs.get("time", 0.0)), 0.0),
        "warnings": warnings,
        "notes": notes,
    }


def _flat_cosmology_tuple(
    hubble_h: Optional[float],
    omega_m: Optional[float],
    omega_lambda: Optional[float],
) -> Optional[tuple[float, float, float]]:
    """Return `(H0_kms_Mpc, omega_m, omega_l)` matching Rust `FlatLcdmCosmology::from_header`."""
    if hubble_h is None or omega_m is None or omega_lambda is None:
        return None
    try:
        h = float(hubble_h)
        om = float(omega_m)
        ol = float(omega_lambda)
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(h) and math.isfinite(om) and math.isfinite(ol)):
        return None
    if not (0.0 < h < 2.0 and 0.0 < om <= 1.0 and ol >= 0.0):
        return None
    if abs(om + ol - 1.0) > 1.0e-3:
        return None
    return (100.0 * h, om, 1.0 - om)


def _validate_non_negative_box_attr(raw_val: Any, name: str) -> float:
    """Validate a raw BoxSize / boxlen HDF5 attribute as finite and non-negative."""
    if hasattr(raw_val, "ravel") and callable(raw_val.ravel):
        vals = raw_val.ravel().tolist()
    elif hasattr(raw_val, "__len__") and not isinstance(raw_val, (str, bytes, bytearray)):
        vals = list(raw_val)
    else:
        vals = [raw_val]
    if not vals:
        raise ValueError(f"{name} must be finite and non-negative, got {raw_val!r}")
    parsed: list[float] = []
    for item in vals:
        if isinstance(item, bool):
            raise ValueError(f"{name} must be finite and non-negative, got {raw_val!r}")
        try:
            f = float(item)
        except (TypeError, ValueError) as exc:
            raise ValueError(
                f"{name} must be finite and non-negative, got {raw_val!r}"
            ) from exc
        if not math.isfinite(f) or f < 0.0:
            raise ValueError(f"{name} must be finite and non-negative, got {raw_val!r}")
        parsed.append(f)
    return parsed[0]


def _extract_cosmology_and_box(
    f,
    sim_code: str,
    units: Optional[dict[str, Any]] = None,
) -> tuple[float, float, float, float, Optional[float], Optional[float]]:
    """Return `(redshift, a, hubble, box_size_kpc, omega_m, omega_lambda)` from HDF5 Header/Parameters/Cosmology/hydro."""
    header = f["Header"].attrs if "Header" in f else {}
    params = f["Parameters"].attrs if "Parameters" in f else {}
    cosmo = f["Cosmology"].attrs if "Cosmology" in f else {}
    hydro_attrs = f["hydro"].attrs if (sim_code == "RAMSES" and "hydro" in f) else {}
    if units is None:
        units = _resolve_units_and_cosmology(f, sim_code)
    z, a, h = units["z"], units["a"], units["h"]
    # Non-comoving (isolated) runs and RAMSES physical CGS /hydro runs use no a or 1/h length scaling.
    a_s, h_s = (a, h) if (units["comoving"] and not units.get("units_from_hydro")) else (1.0, 1.0)

    def _first_finite(*candidates: tuple[Any, str]) -> Optional[float]:
        for grp, key in candidates:
            if key in grp:
                val = _attr_float(grp[key], None)
                if val is not None:
                    return val
        return None

    om_cands: list[tuple[Any, str]] = [
        (header, "Omega0"),
        (params, "Omega0"),
        (cosmo, "Omega_m"),
    ]
    ol_cands: list[tuple[Any, str]] = [
        (header, "OmegaLambda"),
        (params, "OmegaLambda"),
        (cosmo, "Omega_lambda"),
    ]
    if hydro_attrs:
        om_cands.append((hydro_attrs, "omega_m"))
        ol_cands.append((hydro_attrs, "omega_l"))
    omega_m = _first_finite(*om_cands)
    omega_lambda = _first_finite(*ol_cands)

    if "BoxSize" in header:
        box_raw = _validate_non_negative_box_attr(header["BoxSize"], "Header BoxSize")
    elif units.get("units_from_hydro") and "boxlen" in hydro_attrs:
        box_raw = _validate_non_negative_box_attr(hydro_attrs["boxlen"], "hydro boxlen")
    else:
        box_raw = 1000.0
    unit_len_cm = units["unit_len_cm"]
    unit_kpc = unit_len_cm / UNIT_LENGTH_CM if unit_len_cm > 0 else 1.0
    if sim_code == "SWIFT":
        # SWIFT BoxSize is comoving without 1/h
        box_size_kpc = box_raw * unit_kpc * a_s
    else:
        box_size_kpc = box_raw * unit_kpc * a_s / h_s

    return z, a, h, box_size_kpc, omega_m, omega_lambda


def _as_athena_seq(attrs: dict, key: str, basename: str, *, allow_empty: bool = False) -> list[Any]:
    if key not in attrs:
        raise ValueError(f"Athena++ dump {basename} is missing required attribute {key!r}")
    raw = attrs[key]
    if isinstance(raw, (str, bytes, bytearray)) or not hasattr(raw, "__iter__"):
        raise ValueError(f"Athena++ dump {basename} attribute {key!r} must be a sequence, got {raw!r}")
    seq = list(raw)
    if not allow_empty and not seq:
        raise ValueError(f"Athena++ dump {basename} attribute {key!r} must not be empty")
    return seq


def _as_athena_int(val: Any, name: str, basename: str, *, min_value: int = 0) -> int:
    scalar = val.item() if (hasattr(val, "item") and callable(val.item)) else val
    if isinstance(scalar, (bool, float, str, bytes, bytearray)):
        raise ValueError(
            f"Athena++ dump {basename} {name} must be an integer >= {min_value}, got {val!r}"
        )
    try:
        ival = int(scalar)
        if ival != scalar:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError(
            f"Athena++ dump {basename} {name} must be an integer >= {min_value}, got {val!r}"
        ) from None
    if ival < min_value:
        raise ValueError(f"Athena++ dump {basename} {name} must be >= {min_value}, got {ival}")
    return ival


def inspect_athena_pp(path: str, attrs: dict, t0: float) -> dict[str, Any]:
    """Header-only manifest of an Athena++ dump: code-unit domain, mesh and variables.

    No cosmology: Athena++ runs carry none, so redshift, hubble and the Omegas are null. The box
    size in kpc is reported only when units are known (`_athena_options`).
    """
    basename = os.path.basename(path)
    if attrs is None or not hasattr(attrs, "__contains__"):
        raise ValueError(f"Athena++ dump {basename} has no readable root attributes")
    required = ATHENA_ROOT_ATTRS | {"RootGridX2", "RootGridX3"}
    missing = sorted(k for k in required if k not in attrs)
    if missing:
        raise ValueError(
            f"Athena++ dump {basename} is missing required root attribute(s): {', '.join(missing)}"
        )

    lo: list[float] = []
    hi: list[float] = []
    ratio: list[float] = []
    for d in (1, 2, 3):
        key = f"RootGridX{d}"
        rg = _as_athena_seq(attrs, key, basename)
        if len(rg) < 3:
            raise ValueError(f"Athena++ dump {basename} attribute {key!r} needs 3 entries, got {len(rg)}")
        parsed: list[float] = []
        for entry in rg[:3]:
            fval = _attr_float(entry, None)
            if fval is None:
                raise ValueError(
                    f"Athena++ dump {basename} attribute {key!r} must contain finite numbers, got {rg!r}"
                )
            parsed.append(fval)
        lo.append(parsed[0])
        hi.append(parsed[1])
        ratio.append(parsed[2])

    raw_mb = _as_athena_seq(attrs, "MeshBlockSize", basename)
    if len(raw_mb) != 3:
        raise ValueError(
            f"Athena++ dump {basename} attribute 'MeshBlockSize' needs 3 entries, got {len(raw_mb)}"
        )
    mb = [_as_athena_int(v, "MeshBlockSize", basename, min_value=1) for v in raw_mb]

    raw_rgs = _as_athena_seq(attrs, "RootGridSize", basename)
    if len(raw_rgs) != 3:
        raise ValueError(
            f"Athena++ dump {basename} attribute 'RootGridSize' needs 3 entries, got {len(raw_rgs)}"
        )
    root_grid_size = [_as_athena_int(v, "RootGridSize", basename, min_value=1) for v in raw_rgs]

    nblocks = _as_athena_int(attrs.get("NumMeshBlocks", 0), "NumMeshBlocks", basename, min_value=0)
    variables = [_attr_str(v).strip() for v in _as_athena_seq(attrs, "VariableNames", basename)]
    variables = [v for v in variables if v]
    if not variables:
        raise ValueError(f"Athena++ dump {basename} attribute 'VariableNames' contains no field names")
    datasets = [_attr_str(v).strip() for v in _as_athena_seq(attrs, "DatasetNames", basename)]
    datasets = [v for v in datasets if v]
    if not datasets:
        raise ValueError(f"Athena++ dump {basename} attribute 'DatasetNames' contains no dataset names")

    box_size_kpc = units = None
    units_error = None
    try:
        opts = _athena_options(path)
        units = {k: list(v) for k, v in opts["units_override"].items()}
        num, unit = opts["units_override"]["length_unit"]
        try:
            import unyt

            box_size_kpc = float(max(h - l for l, h in zip(lo, hi)) * unyt.unyt_quantity(num, unit).to("kpc").v)
        except ImportError:
            pass
    except ValueError as exc:
        units_error = str(exc)
    time_code = _attr_float(attrs, "Time", 0.0)
    cycle = int(_attr_float(attrs, "NumCycles", 0.0) or 0)
    max_level = int(_attr_float(attrs, "MaxLevel", 0.0) or 0)
    return {
        "path": path,
        "resolved_path": os.path.abspath(path),
        "format": "athdf",
        "sim_code": "Athena++",
        "code_type_id": 5,
        "shard_count": 1,
        "num_files_header": 1,
        "shards": [os.path.abspath(path)],
        "total_bytes": int(os.path.getsize(path)),
        "redshift": None,
        "box_size_kpc": box_size_kpc,
        "hubble": None,
        "omega_m": None,
        "omega_lambda": None,
        "is_cutout": False,
        "coordinates": _attr_str(attrs, "Coordinates", ""),
        "time_code": 0.0 if time_code is None else float(time_code),
        "cycle": cycle,
        "domain_left_code": lo,
        "domain_right_code": hi,
        "root_grid_size": root_grid_size,
        "root_grid_ratio": ratio,
        "meshblock_size": mb,
        "num_meshblocks": nblocks,
        "max_level": max_level,
        "datasets": datasets,
        "gas_fields": variables,
        "code_units": units,
        "units_error": units_error,
        "top_groups": [],
        "header_attrs": sorted(str(k) for k in attrs),
        "part_types_present": [],
        "part_counts": {},
        # Athena++ writes leaf MeshBlocks only, so every cell in the file is a leaf cell.
        "gas_count": nblocks * mb[0] * mb[1] * mb[2],
        "dm_count": 0,
        "stars_count": 0,
        "bh_count": 0,
        "total_particles": 0,
        "star_fields": [],
        "dm_fields": [],
        "bh_fields": [],
        "inspect_ms": round((time.perf_counter() - t0) * 1000.0, 3),
        "total_wall_ms": round((time.perf_counter() - t0) * 1000.0, 3),
    }


def _build_inspect_manifest(
    *,
    path: str,
    resolved_path: str,
    fmt: str,
    sim_code: str,
    code_type_id: int,
    shards: list[str],
    total_bytes: int,
    t0: float,
    t_h5: Optional[float] = None,
    num_files_header: Optional[int] = None,
    redshift: Optional[float] = None,
    box_size_kpc: Optional[float] = None,
    hubble: Optional[float] = None,
    omega_m: Optional[float] = None,
    omega_lambda: Optional[float] = None,
    gas_count: int = 0,
    dm_count: int = 0,
    stars_count: int = 0,
    bh_count: int = 0,
    gas_fields: Optional[list[str]] = None,
    star_fields: Optional[list[str]] = None,
    dm_fields: Optional[list[str]] = None,
    bh_fields: Optional[list[str]] = None,
    top_groups: Optional[list[str]] = None,
    header_attrs: Optional[list[str]] = None,
    part_types_present: Optional[list[str]] = None,
    part_counts: Optional[dict[str, int]] = None,
) -> dict[str, Any]:
    now = time.perf_counter()
    return {
        "path": path,
        "resolved_path": resolved_path,
        "format": fmt,
        "sim_code": sim_code,
        "code_type_id": code_type_id,
        "cutout_source": "",
        "simulation_name": "",
        "shard_count": len(shards),
        "num_files_header": len(shards) if num_files_header is None else int(num_files_header),
        "shards": shards,
        "total_bytes": int(total_bytes),
        "redshift": None if redshift is None else round(float(redshift), 6),
        "box_size_kpc": None if box_size_kpc is None else round(float(box_size_kpc), 6),
        "hubble": None if hubble is None else round(float(hubble), 6),
        "omega_m": None if omega_m is None else round(float(omega_m), 6),
        "omega_lambda": None if omega_lambda is None else round(float(omega_lambda), 6),
        "is_cutout": False,
        "top_groups": top_groups or [],
        "header_attrs": header_attrs or [],
        "part_types_present": part_types_present or [],
        "part_counts": part_counts if part_counts is not None else {},
        "gas_count": int(gas_count),
        "dm_count": int(dm_count),
        "stars_count": int(stars_count),
        "bh_count": int(bh_count),
        "total_particles": int(gas_count + dm_count + stars_count + bh_count),
        "gas_fields": gas_fields or [],
        "star_fields": star_fields or [],
        "dm_fields": dm_fields or [],
        "bh_fields": bh_fields or [],
        "inspect_ms": round((now - (t_h5 if t_h5 is not None else t0)) * 1000.0, 3),
        "total_wall_ms": round((now - t0) * 1000.0, 3),
    }


def _inspect_ramses_output(info_path: str, orig_path: str, t0: float) -> dict[str, Any]:
    """Header-only inspection of a RAMSES `output_XXXXX/info_XXXXX.txt`."""
    kv: dict[str, str] = {}
    with open(info_path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if "=" in line:
                k, v = line.split("=", 1)
                kv[k.strip().lower()] = v.strip()
    folder = os.path.dirname(os.path.abspath(info_path))
    m_out = re.fullmatch(r"info_(\d+)\.txt", os.path.basename(info_path))
    out_tag = m_out.group(1) if m_out else None
    files: list[str] = []
    total_bytes = 0
    for name in sorted(os.listdir(folder)):
        p = os.path.join(folder, name)
        if not os.path.isfile(p):
            continue
        if out_tag is None or out_tag in name or name == "hydro_file_descriptor.txt":
            files.append(p)
            with contextlib.suppress(OSError):
                total_bytes += os.path.getsize(p)

    def _f(key: str) -> Optional[float]:
        try:
            v = float(kv[key])
            return v if math.isfinite(v) else None
        except (KeyError, ValueError):
            return None

    boxlen = _f("boxlen")
    unit_l = _f("unit_l")
    box_size_kpc = (boxlen * unit_l / UNIT_LENGTH_CM) if (boxlen and unit_l and boxlen > 0 and unit_l > 0) else None
    aexp = _f("aexp")
    h0 = _f("h0")
    is_cosmo = h0 is not None and h0 > 0.0 and aexp is not None and aexp > 0.0
    redshift = max(1.0 / aexp - 1.0, 0.0) if is_cosmo and aexp else None
    hubble = (h0 / 100.0) if is_cosmo and h0 else None
    omega_m = _f("omega_m") if is_cosmo else None
    omega_lambda = _f("omega_l") if is_cosmo else None

    gas_fields: list[str] = []
    desc_path = os.path.join(folder, "hydro_file_descriptor.txt")
    if os.path.isfile(desc_path):
        with open(desc_path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                m_var = re.match(r"^\s*variable\s+#\s*\d+\s*:\s*(\S+)", line)
                if m_var:
                    gas_fields.append(m_var.group(1))
    if not gas_fields and out_tag:
        hydro0 = os.path.join(folder, f"hydro_{out_tag}.out00001")
        if os.path.isfile(hydro0):
            with contextlib.suppress(OSError, struct.error):
                with open(hydro0, "rb") as hf:
                    # Fortran unformatted records: ncpu (i4), nvar (i4)
                    rec1 = hf.read(12)
                    rec2 = hf.read(12)
                    if len(rec1) == 12 and len(rec2) == 12:
                        nvar = struct.unpack("<i", rec2[4:8])[0]
                        if nvar >= 5:
                            gas_fields = ["Density", "x-velocity", "y-velocity", "z-velocity", "Pressure"]
                            if 5 < nvar < 11:
                                gas_fields.append("Metallicity")

    return _build_inspect_manifest(
        path=orig_path,
        resolved_path=os.path.abspath(info_path),
        fmt="ramses",
        sim_code="RAMSES",
        code_type_id=6,
        shards=files or [os.path.abspath(info_path)],
        num_files_header=int(float(kv["ncpu"])) if "ncpu" in kv else len(files),
        total_bytes=total_bytes,
        t0=t0,
        redshift=redshift,
        box_size_kpc=box_size_kpc,
        hubble=hubble,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
        gas_fields=gas_fields,
        header_attrs=sorted(kv.keys()),
    )


def _inspect_enzo_param(param_path: str, orig_path: str, t0: float) -> dict[str, Any]:
    """Header-only inspection of an Enzo parameter file + `.hierarchy`."""
    kv: dict[str, str] = {}
    labels: list[tuple[int, str]] = []
    with open(param_path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if "=" not in line:
                continue
            k, v = (t.strip() for t in line.split("=", 1))
            kv[k] = v
            m_lbl = re.fullmatch(r"DataLabel\[(\d+)\]", k)
            if m_lbl:
                labels.append((int(m_lbl.group(1)), v))
    labels.sort()
    gas_fields = [name for _, name in labels]

    def _f(key: str) -> Optional[float]:
        try:
            v = float(kv[key])
            return v if math.isfinite(v) else None
        except (KeyError, ValueError):
            return None

    length_cm = _f("LengthUnits")
    box_size_kpc = None
    if length_cm and length_cm > 0.0:
        try:
            le = [float(x) for x in kv.get("DomainLeftEdge", "0 0 0").split()]
            re_ = [float(x) for x in kv.get("DomainRightEdge", "1 1 1").split()]
            span_code = max(r - l for l, r in zip(le, re_))
            box_size_kpc = span_code * length_cm / UNIT_LENGTH_CM
        except ValueError:
            box_size_kpc = None

    is_cosmo = kv.get("ComovingCoordinates", "0").strip() == "1"
    redshift = _f("CosmologyCurrentRedshift") if is_cosmo else None
    hubble = _f("CosmologyHubbleConstantNow") if is_cosmo else None
    omega_m = _f("CosmologyOmegaMatterNow") if is_cosmo else None
    omega_lambda = _f("CosmologyOmegaLambdaNow") if is_cosmo else None

    gas_count = 0
    hier_path = param_path + ".hierarchy"
    if os.path.isfile(hier_path):
        dims: Optional[list[int]] = None
        starts: Optional[list[int]] = None
        ends: Optional[list[int]] = None
        with open(hier_path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("GridStartIndex"):
                    starts = [int(x) for x in line.split("=", 1)[1].split()]
                elif line.startswith("GridEndIndex"):
                    ends = [int(x) for x in line.split("=", 1)[1].split()]
                elif line.startswith("GridDimension"):
                    dims = [int(x) for x in line.split("=", 1)[1].split()]
                if starts is not None and ends is not None:
                    gas_count += int(math.prod(max(0, e - s + 1) for s, e in zip(starts, ends)))
                    dims = starts = ends = None
                elif line.strip() == "" and dims is not None:
                    gas_count += int(math.prod(dims))
                    dims = None
        if starts is not None and ends is not None:
            gas_count += int(math.prod(max(0, e - s + 1) for s, e in zip(starts, ends)))
        elif dims is not None:
            gas_count += int(math.prod(dims))
    if gas_count == 0 and "TopGridDimensions" in kv:
        with contextlib.suppress(ValueError):
            gas_count = int(math.prod(int(x) for x in kv["TopGridDimensions"].split()))

    abs_param = os.path.abspath(param_path)
    folder = os.path.dirname(abs_param)
    stem = os.path.basename(abs_param)
    shards = [
        os.path.join(folder, name)
        for name in sorted(os.listdir(folder))
        if (name == stem or name.startswith(stem + ".")) and os.path.isfile(os.path.join(folder, name))
    ]
    total_bytes = sum(os.path.getsize(s) for s in shards)
    return _build_inspect_manifest(
        path=orig_path,
        resolved_path=abs_param,
        fmt="enzo",
        sim_code="Enzo",
        code_type_id=10,
        shards=shards or [abs_param],
        total_bytes=total_bytes,
        t0=t0,
        redshift=redshift,
        box_size_kpc=box_size_kpc,
        hubble=hubble,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
        gas_count=gas_count,
        gas_fields=gas_fields,
        header_attrs=sorted(kv.keys()),
    )


def _inspect_amrex_plotfile(plt_dir: str, orig_path: str, t0: float) -> dict[str, Any]:
    """Header-only inspection of an AMReX/BoxLib plotfile directory (`Header` + `Level_0`)."""
    abs_dir = os.path.abspath(plt_dir)
    header_path = os.path.join(abs_dir, "Header")
    with open(header_path, encoding="utf-8", errors="replace") as fh:
        lines = [ln.strip() for ln in fh]
    idx = 0
    _version = lines[idx] if idx < len(lines) else ""
    idx += 1
    n_fields = int(lines[idx]) if idx < len(lines) and lines[idx].isdigit() else 0
    idx += 1
    gas_fields = lines[idx : idx + n_fields]
    idx += n_fields
    dim = int(lines[idx]) if idx < len(lines) else 3
    idx += 1
    _time = lines[idx] if idx < len(lines) else "0"
    idx += 1
    _finest_level = int(lines[idx]) if idx < len(lines) else 0
    idx += 1
    prob_lo = [float(x) for x in lines[idx].split()] if idx < len(lines) else []
    idx += 1
    prob_hi = [float(x) for x in lines[idx].split()] if idx < len(lines) else []
    idx += 1

    box_size_kpc = None
    if len(prob_lo) == dim and len(prob_hi) == dim:
        span_raw = max(hi - lo for lo, hi in zip(prob_lo, prob_hi))
        # BoxLib / Castro / HyperCLaw headers store prob_lo/prob_hi in CGS cm (~1e18-1e25).
        if span_raw >= 1e15:
            box_size_kpc = span_raw / UNIT_LENGTH_CM

    gas_count = 0
    for ln in lines[idx:]:
        m_box = re.search(r"\(\((\-?\d+),(\-?\d+),(\-?\d+)\)\s+\((\-?\d+),(\-?\d+),(\-?\d+)\)", ln)
        if m_box:
            coords = [int(m_box.group(i)) for i in range(1, 7)]
            gas_count = (coords[3] - coords[0] + 1) * (coords[4] - coords[1] + 1) * (coords[5] - coords[2] + 1)
            break

    shards: list[str] = []
    total_bytes = 0
    for root, _, fnames in os.walk(abs_dir):
        for fn in sorted(fnames):
            fp = os.path.join(root, fn)
            shards.append(fp)
            with contextlib.suppress(OSError):
                total_bytes += os.path.getsize(fp)

    return _build_inspect_manifest(
        path=orig_path,
        resolved_path=abs_dir,
        fmt="boxlib_native",
        sim_code="AMReX/BoxLib",
        code_type_id=YT_GENERIC_CODE_TYPE,
        shards=shards or [header_path],
        total_bytes=total_bytes,
        t0=t0,
        box_size_kpc=box_size_kpc,
        gas_count=gas_count,
        gas_fields=sorted(gas_fields),
    )


def _read_gadget_binary_header(path: str) -> Optional[tuple[str, tuple]]:
    """Read a Gadget-1 or Gadget-2 binary 256-byte header, else return None."""
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "rb") as fh:
            head = fh.read(280)
    except OSError:
        return None
    if len(head) < 264:
        return None
    for endian in ("<", ">"):
        rec0 = struct.unpack(f"{endian}i", head[0:4])[0]
        offset = 0
        if rec0 == 8 and len(head) >= 280 and head[4:8] == b"HEAD":
            # Gadget-2 format-2 tag block (16 bytes) precedes the 256-byte header record.
            rec1 = struct.unpack(f"{endian}i", head[12:16])[0]
            if rec1 == 8:
                offset = 16
        if len(head) < offset + 264:
            continue
        b0 = struct.unpack(f"{endian}i", head[offset : offset + 4])[0]
        b1 = struct.unpack(f"{endian}i", head[offset + 260 : offset + 264])[0]
        if b0 == 256 and b1 == 256:
            fields = struct.unpack(f"{endian}6i6dddii6iiidddd", head[offset + 4 : offset + 4 + 160])
            return endian, fields
    return None


def _inspect_gadget_binary(path: str, t0: float) -> Optional[dict[str, Any]]:
    """Header-only inspection of a Gadget format-1/2 binary snapshot or shard directory."""
    target = path
    shards: list[str] = []
    if os.path.isdir(path):
        candidates = sorted(
            os.path.join(path, name)
            for name in os.listdir(path)
            if os.path.isfile(os.path.join(path, name)) and _read_gadget_binary_header(os.path.join(path, name)) is not None
        )
        if not candidates:
            return None
        shards = candidates
        target = candidates[0]
    else:
        if _read_gadget_binary_header(path) is None:
            return None
        abs_p = os.path.abspath(path)
        parent = os.path.dirname(abs_p)
        base = os.path.basename(abs_p)
        m_num = re.fullmatch(r"(.+\.)(\d+)", base)
        if m_num:
            prefix = m_num.group(1)
            siblings = [
                (int(fn[len(prefix) :]), os.path.join(parent, fn))
                for fn in os.listdir(parent)
                if fn.startswith(prefix) and fn[len(prefix) :].isdigit() and os.path.isfile(os.path.join(parent, fn))
            ]
            siblings.sort()
            shards = [p for _, p in siblings] or [abs_p]
        else:
            shards = [abs_p]

    parsed = _read_gadget_binary_header(target)
    if parsed is None:
        return None
    _, fields = parsed
    npart = fields[0:6]
    time_a = float(fields[12])
    redshift = float(fields[13])
    nall = fields[16:22]
    num_files = int(fields[23]) if fields[23] > 0 else len(shards)
    boxsize = float(fields[24])
    omega0 = float(fields[25])
    omega_lambda = float(fields[26])
    hubble_param = float(fields[27])

    counts = list(nall) if sum(nall) > 0 else list(npart)
    if sum(nall) == 0 and len(shards) > 1:
        counts = [0] * 6
        for sp in shards:
            sp_parsed = _read_gadget_binary_header(sp)
            if sp_parsed is not None:
                for i in range(6):
                    counts[i] += int(sp_parsed[1][i])

    is_cosmo = omega0 > 0.0 or omega_lambda > 0.0
    box_size_kpc = None
    if math.isfinite(boxsize) and boxsize > 0.0:
        if is_cosmo and hubble_param > 0.0 and time_a > 0.0:
            box_size_kpc = boxsize * time_a / hubble_param
        else:
            box_size_kpc = boxsize

    part_counts = {f"PartType{i}": int(counts[i]) for i in range(6)}
    part_types_present = [f"PartType{i}" for i in range(6) if counts[i] > 0]
    total_bytes = sum(os.path.getsize(s) for s in shards if os.path.isfile(s))
    return _build_inspect_manifest(
        path=path,
        resolved_path=os.path.abspath(target),
        fmt="gadget_binary",
        sim_code="Gadget-binary",
        code_type_id=YT_GENERIC_CODE_TYPE,
        shards=shards,
        num_files_header=num_files,
        total_bytes=total_bytes,
        t0=t0,
        redshift=redshift if math.isfinite(redshift) else None,
        box_size_kpc=box_size_kpc,
        hubble=hubble_param if (is_cosmo and math.isfinite(hubble_param) and hubble_param > 0) else None,
        omega_m=omega0 if is_cosmo else None,
        omega_lambda=omega_lambda if is_cosmo else None,
        gas_count=counts[0],
        dm_count=counts[1],
        stars_count=counts[4],
        bh_count=counts[5],
        part_types_present=part_types_present,
        part_counts=part_counts,
    )


def _inspect_via_yt(target: str, orig_path: str, t0: float) -> Optional[dict[str, Any]]:
    """Lightweight yt metadata inspection fallback for non-HDF5/non-PartType0 yt targets."""
    try:
        import yt
    except ImportError:
        return None
    yt.set_log_level(40)
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            ds = yt.load(target)
            _ = ds.field_list
    except Exception:
        return None
    dtype = str(getattr(ds, "dataset_type", "yt") or "yt")
    code_type_id = _amr_code_type_from_yt_dataset(ds)
    box_size_kpc = None
    with contextlib.suppress(Exception):
        box_size_kpc = float(ds.domain_width.to("kpc").d.max())
    is_cosmo = bool(getattr(ds, "cosmological_simulation", False))
    redshift = None
    with contextlib.suppress(Exception):
        z = getattr(ds, "current_redshift", None)
        if z is not None and math.isfinite(float(z)):
            redshift = float(z)
    hubble = float(ds.hubble_constant) if is_cosmo and hasattr(ds, "hubble_constant") else None
    omega_m = float(ds.omega_matter) if is_cosmo and hasattr(ds, "omega_matter") else None
    omega_lambda = float(ds.omega_lambda) if is_cosmo and hasattr(ds, "omega_lambda") else None
    gas_fields = sorted({fn for ft, fn in getattr(ds, "field_list", []) if ft in ("gas", "Gas", "stream", dtype)})
    if not gas_fields:
        gas_fields = sorted({fn for _, fn in getattr(ds, "field_list", [])})
    total_bytes = os.path.getsize(target) if os.path.isfile(target) else 0
    return _build_inspect_manifest(
        path=orig_path,
        resolved_path=os.path.abspath(target),
        fmt=dtype,
        sim_code=dtype,
        code_type_id=code_type_id,
        shards=[os.path.abspath(target)],
        total_bytes=total_bytes,
        t0=t0,
        redshift=redshift,
        box_size_kpc=box_size_kpc,
        hubble=hubble,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
        gas_fields=gas_fields,
    )


def _inspect_non_parttype0_hdf5(
    f,
    path: str,
    primary: str,
    shards: list[str],
    total_bytes: int,
    t0: float,
    t_h5: float,
) -> dict[str, Any]:
    """Header-only inspection for FLASH, Cholla, ytdata, and other non-PartType0 HDF5 datasets."""
    top_groups = sorted(str(k) for k in f.keys())
    header_attrs = sorted(str(k) for k in f.attrs.keys())

    # 1. FLASH HDF5 checkpoint / plotfile
    if "sim info" in f or ("real runtime parameters" in f and "bounding box" in f):
        def _flash_table(dset_name: str) -> dict[str, Any]:
            out: dict[str, Any] = {}
            if dset_name not in f:
                return out
            for row in f[dset_name][...]:
                name = row["name"].decode("utf-8", errors="ignore").strip()
                out[name] = row["value"]
            return out

        iscal = _flash_table("integer scalars")
        rscal = _flash_table("real scalars")
        rpar = _flash_table("real runtime parameters")
        lpar = _flash_table("logical runtime parameters")

        nxb = int(iscal.get("nxb", 0))
        nyb = int(iscal.get("nyb", 0))
        nzb = int(iscal.get("nzb", 0))
        if "node type" in f:
            import numpy as np

            n_leaf = int(np.count_nonzero(np.asarray(f["node type"]) == 1))
        else:
            n_leaf = int(iscal.get("globalnumblocks", 0))
        gas_count = max(0, n_leaf * nxb * nyb * nzb)

        box_size_kpc = None
        if all(k in rpar for k in ("xmin", "xmax", "ymin", "ymax", "zmin", "zmax")):
            spans = [
                float(rpar["xmax"] - rpar["xmin"]),
                float(rpar["ymax"] - rpar["ymin"]),
                float(rpar["zmax"] - rpar["zmin"]),
            ]
            box_size_kpc = max(spans) / UNIT_LENGTH_CM

        gas_fields: list[str] = []
        if "unknown names" in f:
            for item in f["unknown names"][...]:
                raw = item.flat[0] if hasattr(item, "flat") else item
                val = raw.decode("utf-8", errors="ignore").strip() if isinstance(raw, (bytes, bytearray)) else str(raw).strip()
                if val:
                    gas_fields.append(val)

        use_cosmo = bool(lpar.get("usecosmology", 0))
        redshift = float(rscal["redshift"]) if "redshift" in rscal and math.isfinite(float(rscal["redshift"])) else None
        hubble = float(rpar["hubbleconstant"]) / 100.0 if (use_cosmo and "hubbleconstant" in rpar) else None
        omega_m = float(rpar["omegamatter"]) if (use_cosmo and "omegamatter" in rpar) else None
        omega_lambda = float(rpar["omegalambda"]) if (use_cosmo and "omegalambda" in rpar) else None
        return _build_inspect_manifest(
            path=path,
            resolved_path=primary,
            fmt="flash_hdf5",
            sim_code="FLASH",
            code_type_id=YT_GENERIC_CODE_TYPE,
            shards=shards,
            total_bytes=total_bytes,
            t0=t0,
            t_h5=t_h5,
            redshift=redshift,
            box_size_kpc=box_size_kpc,
            hubble=hubble,
            omega_m=omega_m,
            omega_lambda=omega_lambda,
            gas_count=gas_count,
            gas_fields=sorted(gas_fields),
            top_groups=top_groups,
            header_attrs=header_attrs,
        )

    # 2. Cholla HDF5 grid
    if "dims" in f.attrs and "domain" in f.attrs and "bounds" in f.attrs:
        dims = [int(x) for x in f.attrs["dims"]]
        gas_count = int(math.prod(dims))
        domain = [float(x) for x in f.attrs["domain"]]
        box_size_kpc = None
        if "length_unit" in f.attrs:
            lu = float(f.attrs["length_unit"][0] if hasattr(f.attrs["length_unit"], "__len__") else f.attrs["length_unit"])
            if math.isfinite(lu) and lu > 0.0:
                box_size_kpc = max(domain) * lu / UNIT_LENGTH_CM
        gas_fields = sorted(
            str(k) for k in top_groups if hasattr(f[k], "shape") and len(f[k].shape) == 3
        )
        return _build_inspect_manifest(
            path=path,
            resolved_path=primary,
            fmt="cholla",
            sim_code="Cholla",
            code_type_id=YT_GENERIC_CODE_TYPE,
            shards=shards,
            total_bytes=total_bytes,
            t0=t0,
            t_h5=t_h5,
            box_size_kpc=box_size_kpc,
            gas_count=gas_count,
            gas_fields=gas_fields,
            top_groups=top_groups,
            header_attrs=header_attrs,
        )

    # 3. ytdata HDF5 container / grid
    data_type_attr = _attr_str(f.attrs.get("data_type", ""))
    if data_type_attr.startswith("yt_"):
        gas_fields = []
        for grp_name in ("grid", "data"):
            if grp_name in f and hasattr(f[grp_name], "keys"):
                gas_fields = sorted(str(k) for k in f[grp_name].keys())
                break
        gas_count = 0
        if "domain_dimensions" in f.attrs:
            gas_count = int(math.prod(int(x) for x in f.attrs["domain_dimensions"]))
        box_size_kpc = None
        if "domain_left_edge" in f.attrs and "domain_right_edge" in f.attrs:
            span = max(float(r - l) for l, r in zip(f.attrs["domain_left_edge"], f.attrs["domain_right_edge"]))
            le_u = _attr_str(f.attrs.get("domain_left_edge_units", "code_length"))
            lu_val = float(f.attrs.get("length_unit", 1.0))
            lu_u = _attr_str(f.attrs.get("length_unit_units", "cm"))
            unit_to_kpc = {"kpc": 1.0, "Mpc": 1e3, "pc": 1e-3, "cm": 1.0 / UNIT_LENGTH_CM, "m": 100.0 / UNIT_LENGTH_CM}
            if le_u in unit_to_kpc:
                box_size_kpc = span * unit_to_kpc[le_u]
            elif le_u == "code_length" and lu_u in unit_to_kpc:
                box_size_kpc = span * lu_val * unit_to_kpc[lu_u]
        is_cosmo = bool(int(f.attrs.get("cosmological_simulation", 0)))
        redshift = _attr_float(f.attrs.get("current_redshift"), None) if "current_redshift" in f.attrs else None
        hubble = _attr_float(f.attrs.get("hubble_constant"), None) if is_cosmo else None
        omega_m = _attr_float(f.attrs.get("omega_matter"), None) if is_cosmo else None
        omega_lambda = _attr_float(f.attrs.get("omega_lambda"), None) if is_cosmo else None
        return _build_inspect_manifest(
            path=path,
            resolved_path=primary,
            fmt="ytdata",
            sim_code="ytdata",
            code_type_id=YT_GENERIC_CODE_TYPE,
            shards=shards,
            total_bytes=total_bytes,
            t0=t0,
            t_h5=t_h5,
            redshift=redshift,
            box_size_kpc=box_size_kpc,
            hubble=hubble,
            omega_m=omega_m,
            omega_lambda=omega_lambda,
            gas_count=gas_count,
            gas_fields=gas_fields,
            top_groups=top_groups,
            header_attrs=header_attrs,
        )

    yt_fallback = _inspect_via_yt(primary, path, t0)
    if yt_fallback is not None:
        return yt_fallback

    return _build_inspect_manifest(
        path=path,
        resolved_path=primary,
        fmt="hdf5",
        sim_code="yt",
        code_type_id=YT_GENERIC_CODE_TYPE,
        shards=shards,
        total_bytes=total_bytes,
        t0=t0,
        t_h5=t_h5,
        top_groups=top_groups,
        header_attrs=header_attrs,
    )


def inspect_path(path: str, primary_only: bool = False) -> dict[str, Any]:
    """
    Fast header-only inspection for HDF5 single files, multi-file shards, `snapdir_*`
    directories, `.npz`, `.npy`, and yt-backed AMR/particle formats. Loads ZERO bulk arrays.
    """
    t0 = time.perf_counter()
    if not os.path.exists(path):
        raise FileNotFoundError(f"Path not found: {path}")

    lower = path.lower()
    if os.path.isfile(path) and (lower.endswith(".npz") or lower.endswith(".npy")):
        return inspect_npz_or_npy(path, t0)

    amr_target = _find_amr_output(path)
    if amr_target is not None:
        if re.fullmatch(r"info_\d+\.txt", os.path.basename(amr_target)):
            return _inspect_ramses_output(amr_target, path, t0)
        return _inspect_enzo_param(amr_target, path, t0)

    if os.path.isdir(path):
        if os.path.isfile(os.path.join(path, "Header")) and os.path.isdir(os.path.join(path, "Level_0")):
            return _inspect_amrex_plotfile(path, path, t0)
        path = _latest_athena_dump(path) or path
    athena = _athena_root_attrs(path)
    if athena is not None:
        return inspect_athena_pp(path, athena, t0)

    gadget_bin = _inspect_gadget_binary(path, t0)
    if gadget_bin is not None:
        return gadget_bin

    if primary_only and os.path.isfile(path):
        abs_p = os.path.abspath(path)
        shards = [abs_p]
        try:
            total_bytes = os.path.getsize(abs_p)
        except OSError:
            total_bytes = 0
    else:
        shards, total_bytes = discover_hdf5_shards(path)
    if not shards:
        yt_fallback = _inspect_via_yt(path, path, t0)
        if yt_fallback is not None:
            return yt_fallback
        raise FileNotFoundError(f"No HDF5 snapshot files found in: {path}")

    primary = shards[0]
    try:
        with open(primary, "rb") as _hdr:
            is_h5 = _hdr.read(8) == b"\x89HDF\r\n\x1a\n"
    except OSError:
        is_h5 = False
    if not is_h5:
        yt_fallback = _inspect_via_yt(path, path, t0)
        if yt_fallback is not None:
            return yt_fallback
    import h5py  # noqa: F401 - ensure module import is outside pure HDF5 header timing
    t_h5 = time.perf_counter()
    det_shard = _detection_shard(shards) if len(shards) > 1 else primary
    if det_shard != primary:
        with _open_h5(det_shard) as fd:
            sim_code, code_type_id = detect_sim_code(fd, det_shard)
    with _open_h5(primary) as f:
        if det_shard == primary:
            sim_code, code_type_id = detect_sim_code(f, primary)
        if sim_code == "Enzo" and "PartType0" not in f:
            top_groups = sorted(str(k) for k in f.keys())
            grid_groups = [k for k in top_groups if ENZO_GRID_RE.match(k)]
            grid_fields: set[str] = set()
            gas_count = 0
            for gname in grid_groups:
                grp = f[gname]
                if not hasattr(grp, "keys"):
                    continue
                cell_shape = None
                for ds_name in grp.keys():
                    obj = grp[ds_name]
                    shape = getattr(obj, "shape", None)
                    if shape is not None and len(shape) == 3:
                        grid_fields.add(str(ds_name))
                        if cell_shape is None:
                            cell_shape = shape
                if cell_shape is not None:
                    gas_count += int(math.prod(cell_shape))
            h5_inspect_ms = (time.perf_counter() - t_h5) * 1000.0
            total_ms = (time.perf_counter() - t0) * 1000.0
            return {
                "path": path,
                "resolved_path": primary,
                "format": "hdf5",
                "sim_code": "Enzo",
                "code_type_id": 10,
                "cutout_source": "",
                "simulation_name": "",
                "shard_count": len(shards),
                "num_files_header": len(shards),
                "shards": shards,
                "total_bytes": int(total_bytes),
                "redshift": None,
                "box_size_kpc": None,
                "hubble": None,
                "omega_m": None,
                "omega_lambda": None,
                "is_cutout": False,
                "top_groups": top_groups,
                "header_attrs": [],
                "part_types_present": [],
                "part_counts": {},
                "gas_count": gas_count,
                "dm_count": 0,
                "stars_count": 0,
                "bh_count": 0,
                "total_particles": 0,
                "gas_fields": sorted(grid_fields),
                "star_fields": [],
                "dm_fields": [],
                "bh_fields": [],
                "inspect_ms": round(h5_inspect_ms, 3),
                "total_wall_ms": round(total_ms, 3),
            }
        if "PartType0" not in f and not (
            "Header" in f
            and any(k in f["Header"].attrs for k in ("NumPart_Total", "NumPart_ThisFile"))
        ):
            return _inspect_non_parttype0_hdf5(
                f, path, primary, shards, total_bytes, t0, t_h5
            )
        header = f["Header"].attrs if "Header" in f else {}
        z, _a, h, box_size_kpc, omega_m, omega_lambda = _extract_cosmology_and_box(f, sim_code)

        num_files_hdr = int(_attr_float(header.get("NumFilesPerSnapshot", len(shards)), len(shards)))
        is_cutout = _is_cutout_file(f, header, primary)

        # Compute exact PartType counts purely from Header attributes (zero particle reads!)
        n_total = _attr_int_list(header.get("NumPart_Total", []))
        n_high = _attr_int_list(header.get("NumPart_Total_HighWord", []))
        n_this = _attr_int_list(header.get("NumPart_ThisFile", []))

        top_set: set[str] = set(str(k) for k in f.keys())
        counts_arr: list[int] = [0] * 6
        counts_from_header = False
        if n_total and sum(n_total) > 0:
            counts_from_header = True
            for i in range(min(6, len(n_total))):
                hi = n_high[i] if i < len(n_high) else 0
                counts_arr[i] = int(n_total[i]) + (int(hi) << 32)
        elif n_this and sum(n_this) > 0 and len(shards) == 1:
            counts_from_header = True
            for i in range(min(6, len(n_this))):
                counts_arr[i] = int(n_this[i])
        else:
            # Multi-file without NumPart_Total: prefer NumPart_ThisFile consistently on shard 0
            # and shards 1..N, falling back to dataset shape[0] when absent/zero.
            if n_this and sum(n_this) > 0:
                for i in range(min(6, len(n_this))):
                    counts_arr[i] += int(n_this[i])
            else:
                for pt_idx in range(6):
                    pt_name = f"PartType{pt_idx}"
                    if pt_name in f and "Coordinates" in f[pt_name]:
                        counts_arr[pt_idx] = int(f[pt_name]["Coordinates"].shape[0])
            if len(shards) > 1:
                for shard_path in shards[1:]:
                    with _open_h5(shard_path) as sf:
                        for k in sf.keys():
                            top_set.add(str(k))
                        sh = sf["Header"].attrs if "Header" in sf else {}
                        sthis = _attr_int_list(sh.get("NumPart_ThisFile", []))
                        if sthis and sum(sthis) > 0:
                            for i in range(min(6, len(sthis))):
                                counts_arr[i] += int(sthis[i])
                        else:
                            for pt_idx in range(6):
                                pt_name = f"PartType{pt_idx}"
                                if pt_name in sf and "Coordinates" in sf[pt_name]:
                                    counts_arr[pt_idx] += int(sf[pt_name]["Coordinates"].shape[0])

        part_counts = {f"PartType{i}": int(counts_arr[i]) for i in range(6)}

        top_groups = sorted(top_set)
        part_types_present = [k for k in top_groups if k.startswith("PartType")]

        def list_group_fields(h5f, group_name: str) -> list[str]:
            if group_name not in h5f:
                return []
            grp = h5f[group_name]
            if not hasattr(grp, "keys"):
                return []
            return sorted(str(k) for k in grp.keys())

        gas_fields = list_group_fields(f, "PartType0")
        dm_fields = list_group_fields(f, "PartType1")
        part2_fields = list_group_fields(f, "PartType2")
        part3_fields = list_group_fields(f, "PartType3")
        star_fields = list_group_fields(f, "PartType4")
        bh_fields = list_group_fields(f, "PartType5")

        def _missing_part_types() -> bool:
            return any(counts_arr[i] > 0 and f"PartType{i}" not in top_set for i in range(6))

        need_more_fields = (
            (not gas_fields and (counts_arr[0] > 0 or det_shard != primary))
            or (not dm_fields and counts_arr[1] > 0)
            or (not part2_fields and counts_arr[2] > 0)
            or (not part3_fields and counts_arr[3] > 0)
            or (not star_fields and counts_arr[4] > 0)
            or (not bh_fields and counts_arr[5] > 0)
            or _missing_part_types()
        )
        if len(shards) > 1 and need_more_fields:
            scan_shards = [det_shard] if det_shard != primary else []
            scan_shards.extend(sp for sp in shards[1:] if sp != det_shard)
            for sp in scan_shards:
                with _open_h5(sp) as fd:
                    if not gas_fields:
                        gas_fields = list_group_fields(fd, "PartType0")
                    if not dm_fields:
                        dm_fields = list_group_fields(fd, "PartType1")
                    if not part2_fields:
                        part2_fields = list_group_fields(fd, "PartType2")
                    if not part3_fields:
                        part3_fields = list_group_fields(fd, "PartType3")
                    if not star_fields:
                        star_fields = list_group_fields(fd, "PartType4")
                    if not bh_fields:
                        bh_fields = list_group_fields(fd, "PartType5")
                    for k in fd.keys():
                        top_set.add(str(k))
                still_missing = (
                    (not gas_fields and counts_arr[0] > 0)
                    or (not dm_fields and counts_arr[1] > 0)
                    or (not part2_fields and counts_arr[2] > 0)
                    or (not part3_fields and counts_arr[3] > 0)
                    or (not star_fields and counts_arr[4] > 0)
                    or (not bh_fields and counts_arr[5] > 0)
                    or _missing_part_types()
                )
                if not still_missing:
                    break
            top_groups = sorted(top_set)
            part_types_present = [k for k in top_groups if k.startswith("PartType")]
        if (
            sim_code == "GIZMO/FIRE-2"
            and (
                "ProtoStellarStage" in bh_fields
                or "ProtoStellarRadius_inSolar" in bh_fields
                or "MolecularMassFraction" in gas_fields
                or "MolecularMassFraction" in bh_fields
            )
        ):
            sim_code = "GIZMO/STARFORGE"
        header_attrs = sorted(str(k) for k in header.keys())
        cutout_source = _cutout_source(f)
        simulation_name = _attr_str(header, "SimulationName", "")
        code_name = _attr_str(f["Code"].attrs, "Code", "") if "Code" in f else ""

    h5_inspect_ms = (time.perf_counter() - t_h5) * 1000.0
    total_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "path": path,
        "resolved_path": primary,
        "format": "hdf5",
        "sim_code": sim_code,
        "code_type_id": code_type_id,
        "code_name": code_name,
        "cutout_source": cutout_source,
        "simulation_name": simulation_name,
        "shard_count": len(shards),
        "num_files_header": num_files_hdr,
        "shards": shards,
        "total_bytes": int(total_bytes),
        "redshift": round(z, 6),
        "box_size_kpc": round(box_size_kpc, 6),
        "hubble": round(h, 6),
        "omega_m": round(omega_m, 6) if omega_m is not None else None,
        "omega_lambda": round(omega_lambda, 6) if omega_lambda is not None else None,
        "is_cutout": is_cutout,
        "top_groups": top_groups,
        "header_attrs": header_attrs,
        "counts_from_header": counts_from_header,
        "part_types_present": part_types_present,
        "part_counts": part_counts,
        "gas_count": part_counts["PartType0"],
        "dm_count": part_counts["PartType1"],
        "low_res_dm_count": part_counts["PartType2"] + part_counts["PartType3"],
        "stars_count": part_counts["PartType4"],
        "bh_count": part_counts["PartType5"],
        "total_particles": sum(part_counts.values()),
        "gas_fields": gas_fields,
        "star_fields": star_fields,
        "dm_fields": dm_fields,
        "part2_fields": part2_fields,
        "part3_fields": part3_fields,
        "low_res_dm_fields": sorted(set(part2_fields) | set(part3_fields)),
        "bh_fields": bh_fields,
        "inspect_ms": round(h5_inspect_ms, 3),
        "total_wall_ms": round(total_ms, 3),
    }


def parse_cutout_info(f, a: float, h: float):
    """Extract (center_phys_kpc, half_width_phys_kpc) from CutoutInfo.Selection if present."""
    import numpy as np

    if "CutoutInfo" not in f:
        return None, None
    attrs = f["CutoutInfo"].attrs
    sel_raw = attrs.get("Selection")
    if sel_raw is None:
        return None, None
    try:
        if isinstance(sel_raw, bytes):
            sel_raw = sel_raw.decode("utf-8", errors="ignore")
        sel = json.loads(str(sel_raw))
        center = None
        if "center_ckpc_h" in sel and len(sel["center_ckpc_h"]) == 3:
            center = np.asarray(sel["center_ckpc_h"], dtype=np.float64) * (a / h)
        elif "center_kpc" in sel and len(sel["center_kpc"]) == 3:
            center = np.asarray(sel["center_kpc"], dtype=np.float64)
        half_w = None
        if "half_width_ckpc" in sel:
            half_w = float(sel["half_width_ckpc"]) * a
        elif "half_width_kpc" in sel:
            half_w = float(sel["half_width_kpc"])
        return center, half_w
    except Exception:
        return None, None


def build_disk_frame(lhat):
    """Construct right-handed orthonormal basis (xhat, yhat, lhat) with z_d along lhat."""
    import numpy as np

    norm = float(np.linalg.norm(lhat))
    if not np.isfinite(norm) or norm < 1e-12:
        return (
            np.array([1.0, 0.0, 0.0], dtype=np.float64),
            np.array([0.0, 1.0, 0.0], dtype=np.float64),
            np.array([0.0, 0.0, 1.0], dtype=np.float64),
        )
    lz = lhat / norm
    ref = np.array([0.0, 0.0, 1.0], dtype=np.float64) if abs(lz[2]) < 0.9 else np.array([1.0, 0.0, 0.0], dtype=np.float64)
    xhat = np.cross(ref, lz)
    xhat /= float(np.linalg.norm(xhat))
    yhat = np.cross(lz, xhat)
    yhat /= float(np.linalg.norm(yhat))
    return xhat, yhat, lz


def _first_present(grp, candidates: tuple[str, ...]) -> Optional[str]:
    for name in candidates:
        if name in grp:
            return name
    return None


def _missing_gas(what: str) -> str:
    return f"The gas in this file has no {what}, and HaloSight does not make it up. Open a file that has it"


def _parse_bbox(raw: Optional[str]) -> Optional[tuple[float, float, float, float, float, float]]:
    if not raw:
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    if len(parts) != 6:
        raise ValueError(f"--bbox requires 6 comma-separated floats (xmin,ymin,zmin,xmax,ymax,zmax), got: {raw}")
    vals = tuple(float(p) for p in parts)
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"--bbox coordinates must be finite, got: {vals}")
    return vals  # type: ignore[return-value]


def _parse_center(raw: Optional[str]) -> Optional[tuple[float, float, float]]:
    if not raw:
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    if len(parts) != 3:
        raise ValueError(f"--center requires 3 comma-separated floats (x,y,z), got: {raw}")
    vals = (float(parts[0]), float(parts[1]), float(parts[2]))
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"--center coordinates must be finite, got: {vals}")
    return vals


def _validate_center_kpc(center_kpc: Optional[tuple[float, float, float]]) -> Optional[tuple[float, float, float]]:
    """Validate optional 3D crop center [kpc]; reject non-finite coordinates."""
    if center_kpc is None:
        return None
    if len(center_kpc) != 3:
        raise ValueError(f"center_kpc must have 3 coordinates, got {center_kpc!r}")
    vals = (float(center_kpc[0]), float(center_kpc[1]), float(center_kpc[2]))
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"center_kpc coordinates must be finite, got {center_kpc!r}")
    return vals


def _validate_radius_kpc(radius_kpc: Optional[float]) -> Optional[float]:
    """Validate optional spherical crop radius [kpc]; reject <= 0 or non-finite values."""
    if radius_kpc is None:
        return None
    if isinstance(radius_kpc, bool):
        raise ValueError(f"radius_kpc must be a finite positive number, got {radius_kpc!r}")
    r = float(radius_kpc)
    if not math.isfinite(r) or r <= 0.0:
        raise ValueError(f"radius_kpc must be a finite positive number, got {radius_kpc!r}")
    return r


EXTENSIVE_GAS_KEYS = ("mass_msun", "sfr_msun_yr", "dust_msun")


def _rescale_extensive(arrays: dict, stride_factor: float) -> bool:
    """Multiply the extensive gas fields by the stride so their totals are those of the full set.

    Every kept cell stands for `stride_factor` cells. Intensive fields (n_H, T, Z, velocity,
    smoothing length, fractions) are left alone.
    """
    import numpy as np

    if not (math.isfinite(stride_factor) and stride_factor > 1.0):
        return False
    for key in EXTENSIVE_GAS_KEYS:
        if key in arrays:
            arrays[key] = np.ascontiguousarray(arrays[key].astype(np.float64) * stride_factor, dtype="<f4")
    return True


def _stride_rescale_warning(stride_factor: float) -> str:
    return (
        f"Subsampled by max_cells budget (stride_factor={stride_factor:.2f}x): mass, SFR and dust "
        f"of each kept cell are multiplied by the stride, so totals are conserved; maps are noisier "
        f"than a full load"
    )


def _validate_max_cells(max_cells: Optional[int], name: str = "max_cells") -> Optional[int]:
    """Validate optional cell/star cap; reject bool, non-integer, zero, or negative values."""
    if max_cells is None:
        return None
    scalar = max_cells.item() if (hasattr(max_cells, "item") and callable(max_cells.item)) else max_cells
    if isinstance(scalar, (bool, float, str, bytes, bytearray)):
        raise ValueError(f"{name} must be a positive integer, got {max_cells!r}")
    if isinstance(scalar, int):
        val = scalar
    else:
        try:
            val = int(scalar)
            if val != scalar:
                raise TypeError
        except Exception:
            raise ValueError(f"{name} must be a positive integer, got {max_cells!r}") from None
    if val <= 0:
        raise ValueError(f"{name} must be a positive integer, got {max_cells!r}")
    return val


def _validate_bbox_extent_kpc(bbox_span) -> float:
    """Return max axis span [kpc] for a bbox; reject negative, non-finite, or all-zero extents."""
    if len(bbox_span) != 3:
        raise ValueError(f"Invalid bbox: expected 3 axis spans, got {len(bbox_span)}")
    spans = [float(v) for v in bbox_span]
    if any(not math.isfinite(s) or s < 0.0 for s in spans) or max(spans) <= 0.0:
        raise ValueError(
            f"Invalid bbox: extent must be finite and positive, got {spans}"
        )
    return max(spans)


def _resolve_view_extent_kpc(box_size_kpc: float, crop_radius_kpc: Optional[float]) -> float:
    """Return active view extent [kpc] without a 1.0 kpc floor (preserves sub-kpc ISM boxes)."""
    extent = 2.0 * crop_radius_kpc if crop_radius_kpc is not None else float(box_size_kpc)
    if not math.isfinite(extent) or extent <= 0.0:
        raise ValueError(f"view_extent_kpc must be a finite positive number, got {extent!r}")
    return extent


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


def _parse_shards(raw: Optional[str]) -> Optional[set[int]]:
    if not raw:
        return None
    out: set[int] = set()
    for tok in raw.split(","):
        tok = tok.strip()
        if tok:
            out.add(int(tok))
    return out


def _parse_brick_ranges(raw: Optional[str]) -> Optional[dict[int, list[tuple[int, int]]]]:
    if not raw:
        return None
    out: dict[int, list[tuple[int, int]]] = {}
    for tok in raw.replace("\n", ",").replace(" ", ",").split(","):
        tok = tok.strip()
        if not tok:
            continue
        parts = tok.split(":")
        if len(parts) != 3:
            raise ValueError(f"Invalid --brick-ranges entry '{tok}', expected shard:offset:count")
        sh_idx, off, cnt = int(parts[0]), int(parts[1]), int(parts[2])
        if cnt > 0:
            out.setdefault(sh_idx, []).append((off, off + cnt))
    for sh_idx, spans in out.items():
        spans.sort()
        merged: list[tuple[int, int]] = []
        for s0, s1 in spans:
            if merged and s0 <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], s1))
            else:
                merged.append((s0, s1))
        out[sh_idx] = merged
    return out


def _load_brick_ranges_arg(
    inline: Optional[str], file_path: Optional[str]
) -> Optional[dict[int, list[tuple[int, int]]]]:
    if file_path:
        with open(file_path, "r", encoding="utf-8") as fh:
            return _parse_brick_ranges(fh.read())
    return _parse_brick_ranges(inline)


def _periodic_diff(coords, center, periodic_box: float):
    import numpy as np

    d = coords - center
    if periodic_box > 0.0:
        half_box = 0.5 * periodic_box
        d = np.remainder(d + half_box, periodic_box) - half_box
    return d


def _bbox_center_and_extent(bbox, periodic_box: float):
    """Return `(centre, half_extent, span)` for `bbox = (xmin,ymin,zmin,xmax,ymax,zmax)`.

    When `periodic_box > 0`, wrapped intervals with `min > max` are interpreted modulo
    `periodic_box` as `[min, L) U [0, max]`. When `periodic_box <= 0`, `min > max` is rejected.
    """
    import numpy as np

    if len(bbox) != 6:
        raise ValueError(
            f"Invalid bbox: expected 6 coordinates (xmin,ymin,zmin,xmax,ymax,zmax), got {len(bbox)}"
        )
    if not math.isfinite(periodic_box):
        raise ValueError(f"Invalid periodic_box: must be finite, got {periodic_box!r}")
    lo = np.asarray(bbox[:3], dtype=np.float64)
    hi = np.asarray(bbox[3:], dtype=np.float64)
    if not (np.all(np.isfinite(lo)) and np.all(np.isfinite(hi))):
        raise ValueError("Invalid bbox: coordinates must be finite")
    if periodic_box <= 0.0:
        if np.any(lo > hi):
            raise ValueError(
                f"Invalid non-periodic bbox: min ({lo.tolist()}) > max ({hi.tolist()})"
            )
        span = hi - lo
        centre = 0.5 * (lo + hi)
        return centre, 0.5 * span, span
    wrapped = lo > hi
    span = np.where(wrapped, np.remainder(hi - lo, periodic_box), hi - lo)
    centre = np.remainder(lo + 0.5 * span, periodic_box)
    return centre, 0.5 * span, span


def _bbox_mask(coords, bbox, periodic_box: float):
    """Rows of `coords` inside `bbox` (xmin,ymin,zmin,xmax,ymax,zmax), wrapping across the
    periodic box edges so a box that crosses an edge (including `xmin > xmax`) keeps its
    wrapped part."""
    import numpy as np

    lo = np.asarray(bbox[:3], dtype=np.float64)
    hi = np.asarray(bbox[3:], dtype=np.float64)
    centre, half, span = _bbox_center_and_extent(bbox, periodic_box)
    if periodic_box <= 0.0:
        return np.all((coords >= lo) & (coords <= hi), axis=1)
    d = _periodic_diff(coords, centre, periodic_box)
    full_axis = span >= periodic_box
    axis_ok = full_axis[None, :] | (np.abs(d) <= half[None, :])
    return np.all(axis_ok, axis=1)


def _estimate_r200c_kpc(
    r_gas_kpc,
    m_gas_msun,
    gas_stride_scale: float,
    shards: list[str],
    active_shard_indices: list[int],
    coord_scale: float,
    mass_scale_msun: float,
    center,
    periodic_box: Optional[float],
    a: float,
    h: float,
    omega_m: Optional[float],
    omega_lambda: Optional[float],
    r_max_kpc: float,
    max_dm_samples: int = 150_000,
    warn: Optional[Any] = None,
    r_min_kpc: Optional[float] = None,
) -> tuple[Optional[float], bool]:
    """Estimate spherical-overdensity R200c [kpc] around `center` from gas + DM (PartType1/2/3).

    Returns `(r200c_kpc, used_dm)`. When `PartType1`/`2`/`3` dark matter is present, R200c is
    computed from total (gas + DM) enclosed mass vs `200 * rho_crit(z)`. When no DM is
    present, falls back to gas mass scaled by the cosmic baryon fraction `f_b = 0.157`.
    Defaults missing `omega_m`/`omega_lambda` to Planck 2018 `(0.3089, 0.6911)`.
    """
    import numpy as np

    if r_gas_kpc.size == 0 or r_max_kpc <= 1.0:
        return None, False
    if a is None or h is None:
        return None, False
    if omega_m is None or omega_lambda is None:
        if warn is not None:
            warn(
                "Header Omega0/OmegaLambda not found; assuming Planck 2018 "
                "(Omega_m=0.3089, Omega_lambda=0.6911) for R200c estimate"
            )
    om_val = 0.3089 if omega_m is None else float(omega_m)
    ol_val = 0.6911 if omega_lambda is None else float(omega_lambda)
    a_safe = max(float(a), 1e-4)
    h_safe = max(float(h), 0.1)
    ez2 = max(om_val / (a_safe ** 3) + ol_val, 1e-6)
    # H(z) in km/s/kpc = 0.1 * h * E(z); G = 4.30091e-6 kpc (km/s)^2 / Msun
    h_kpc = 0.1 * h_safe * (ez2 ** 0.5)
    rho_crit = (3.0 * h_kpc * h_kpc) / (8.0 * np.pi * 4.30091e-6)
    if not (np.isfinite(rho_crit) and rho_crit > 0.0):
        return None, False

    dm_r_parts: list[np.ndarray] = []
    dm_m_parts: list[np.ndarray] = []
    # Count total DM particles (PartType1 + PartType2/3 zoom-in boundary DM) across active shards
    # so we pick a single uniform stride.
    total_dm = 0
    shard_dm_counts: list[tuple[str, int, int]] = []
    for s_idx in active_shard_indices:
        sp = shards[s_idx]
        try:
            with _open_h5(sp) as f:
                for pt_idx in (1, 2, 3):
                    pt_name = f"PartType{pt_idx}"
                    if pt_name in f and "Coordinates" in f[pt_name]:
                        cnt = int(f[pt_name]["Coordinates"].shape[0])
                        if cnt > 0:
                            total_dm += cnt
                            shard_dm_counts.append((sp, pt_idx, cnt))
        except Exception:
            continue

    used_dm = False
    if total_dm > 0:
        s1 = max(1, total_dm // max_dm_samples)
        window = -(-SLAB_ROWS // s1) * s1
        for sp, pt_idx, cnt in shard_dm_counts:
            pt_name = f"PartType{pt_idx}"
            try:
                with _open_h5(sp) as f:
                    pt = f[pt_name]
                    local_coord_scale = _local_scale(pt["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
                    has_masses = "Masses" in pt
                    local_mass_scale = (
                        _local_scale(pt["Masses"], a, h, MSUN_G, mass_scale_msun)
                        if has_masses
                        else mass_scale_msun
                    )
                    m_part = 0.0
                    if not has_masses:
                        mt = f["Header"].attrs.get("MassTable")
                        m_part = float(mt[pt_idx]) if mt is not None and len(mt) > pt_idx else 0.0
                        if m_part <= 0.0:
                            continue
                    for row0 in range(0, cnt, window):
                        row1 = min(cnt, row0 + window)
                        c_pt = np.asarray(pt["Coordinates"][row0:row1], dtype=np.float64)[::s1] * local_coord_scale
                        if c_pt.size == 0:
                            continue
                        if has_masses:
                            m_pt = np.asarray(pt["Masses"][row0:row1], dtype=np.float64)[::s1] * local_mass_scale * s1
                        else:
                            m_pt = np.full(c_pt.shape[0], m_part * mass_scale_msun * s1, dtype=np.float64)
                        r_pt = np.linalg.norm(_periodic_diff(c_pt, center, periodic_box), axis=1)
                        dm_r_parts.append(r_pt)
                        dm_m_parts.append(m_pt)
            except Exception:
                continue
        if dm_r_parts:
            used_dm = True

    if used_dm:
        r_comb = np.concatenate([r_gas_kpc] + dm_r_parts)
        m_comb = np.concatenate([m_gas_msun * max(gas_stride_scale, 1.0)] + dm_m_parts)
    else:
        r_comb = r_gas_kpc
        # Cosmic baryon fraction proxy (Planck 2018: Omega_b / Omega_m ~ 0.157)
        m_comb = m_gas_msun * (max(gas_stride_scale, 1.0) / 0.157)

    order = np.argsort(r_comb)
    r_sorted = r_comb[order]
    m_cum = np.cumsum(m_comb[order])

    r_lo = r_min_kpc or max(2.0, float(np.percentile(r_gas_kpc, 1.0)))
    r_hi = max(r_max_kpc, r_lo * 2.0)
    radii = np.geomspace(r_lo, r_hi, 128)
    idx = np.searchsorted(r_sorted, radii, side="right")
    m_enc = np.where(idx > 0, m_cum[np.clip(idx - 1, 0, m_cum.size - 1)], 0.0)
    delta = (m_enc / ((4.0 / 3.0) * np.pi * (radii ** 3))) / rho_crit

    above = np.nonzero(delta >= 200.0)[0]
    if above.size == 0:
        return None, used_dm
    last = int(above[-1])
    if last + 1 < radii.size and delta[last] > 0.0 and delta[last + 1] > 0.0:
        # Log-linear interpolation between the bracketing shells
        ld0 = np.log10(delta[last])
        ld1 = np.log10(delta[last + 1])
        if ld0 > ld1:
            t = (np.log10(200.0) - ld0) / (ld1 - ld0)
            r200 = float(radii[last] * ((radii[last + 1] / radii[last]) ** np.clip(t, 0.0, 1.0)))
            return r200, used_dm
    return float(radii[last]), used_dm


def _check_lowres_dm_contamination(
    shards: list[str],
    active_shard_indices: list[int],
    coord_scale: float,
    center,
    periodic_box: float,
    rvir_kpc: float,
    warn,
) -> None:
    """Warn if low-resolution zoom boundary DM particles (PartType2/3) lie within `rvir_kpc`."""
    import numpy as np

    if rvir_kpc <= 0.0:
        return
    rvir_sq = float(rvir_kpc) * float(rvir_kpc)
    intruding = 0
    min_r_sq = float("inf")
    for s_idx in active_shard_indices:
        sp = shards[s_idx]
        try:
            with _open_h5(sp) as f:
                for pt_name in ("PartType2", "PartType3"):
                    if pt_name not in f or "Coordinates" not in f[pt_name]:
                        continue
                    dset = f[pt_name]["Coordinates"]
                    cnt = int(dset.shape[0])
                    if cnt == 0:
                        continue
                    for s0 in range(0, cnt, SLAB_ROWS):
                        s1 = min(cnt, s0 + SLAB_ROWS)
                        c_pt = np.asarray(dset[s0:s1], dtype=np.float64) * coord_scale
                        d_vec = _periodic_diff(c_pt, center, periodic_box)
                        r_sq = (
                            d_vec[:, 0] * d_vec[:, 0]
                            + d_vec[:, 1] * d_vec[:, 1]
                            + d_vec[:, 2] * d_vec[:, 2]
                        )
                        hits = r_sq <= rvir_sq
                        n_hits = int(np.count_nonzero(hits))
                        if n_hits > 0:
                            intruding += n_hits
                            min_r_sq = min(min_r_sq, float(np.min(r_sq[hits])))
        except Exception:
            continue
    if intruding > 0:
        min_r = math.sqrt(max(min_r_sq, 0.0))
        warn(
            f"Zoom-in contamination: {intruding} low-resolution DM (PartType2/3) "
            f"particle(s) found inside R_vir ({rvir_kpc:.1f} kpc; min_r={min_r:.2f} kpc)"
        )


def _periodic_median_center(coords, masses, periodic_box: float):
    """Median center for sparse (`n < 100`) cutouts, using circular-mean anchoring when periodic."""
    import numpy as np

    if periodic_box <= 0.0:
        return np.median(coords, axis=0)
    theta = (2.0 * np.pi / periodic_box) * np.remainder(coords, periodic_box)
    sin_m = np.mean(np.sin(theta), axis=0)
    cos_m = np.mean(np.cos(theta), axis=0)
    anchor = np.remainder(
        np.arctan2(sin_m, cos_m) * (periodic_box / (2.0 * np.pi)),
        periodic_box,
    )
    fallback_pt = np.remainder(coords[int(np.argmax(masses))], periodic_box)
    anchor = np.where(np.hypot(sin_m, cos_m) < 1e-6, fallback_pt, anchor)
    return np.remainder(
        anchor + np.median(_periodic_diff(coords, anchor, periodic_box), axis=0),
        periodic_box,
    )


def _shrinking_sphere_center(coords, weights, start, periodic_box: float):
    """Shrinking-sphere centre (Power et al. 2003, MNRAS 338, 14): weighted mean of the
    points inside a sphere that shrinks by 2.5% per step, until fewer than min(1000, 1% of the
    input) points remain (at least 8). Distances are minimum-image around `start`, so a
    clump that straddles a periodic edge is not split, and the result is wrapped into the box."""
    import numpy as np

    start = np.asarray(start, dtype=np.float64)
    d = _periodic_diff(np.asarray(coords, dtype=np.float64), start, periodic_box)
    w_raw = np.asarray(weights, dtype=np.float64)
    w = np.where(np.isfinite(w_raw) & (w_raw > 0.0), w_raw, 0.0)
    n = d.shape[0]
    if n == 0 or not np.any(w > 0.0):
        return start
    stop_n = max(8, min(1000, n // 100))
    c = np.zeros(3, dtype=np.float64)
    r = float(np.sqrt(np.max(np.sum(d * d, axis=1)))) * 1.0001
    r_min = 1e-9 * max(r, 1e-30)
    while r > r_min:
        inside = np.sum((d - c) ** 2, axis=1) <= r * r
        wi = w[inside]
        if wi.size < stop_n or not np.any(wi > 0.0):
            break
        c = np.sum(d[inside] * wi[:, None], axis=0) / float(np.sum(wi))
        r *= 0.975
    out = start + c
    if periodic_box > 0.0:
        out = np.remainder(out, periodic_box)
    return out


def _loaded_gas_center(coords, nh_cm3, masses_msun, periodic_box: float):
    """Centre of a loaded gas set: shrinking sphere on the densest 0.5%, started at the peak (the
    rule of the radius-crop centre). Median when there are too few cells or no density contrast."""
    import numpy as np

    n = coords.shape[0]
    if n < 100:
        return _periodic_median_center(coords, masses_msun, periodic_box)
    finite_idx = np.flatnonzero(np.isfinite(nh_cm3))
    if finite_idx.size < 16:
        return np.median(coords[finite_idx] if finite_idx.size > 0 else coords, axis=0)
    nh_fin = nh_cm3[finite_idx]
    if not float(np.max(nh_fin)) > float(np.min(nh_fin)):
        # Uniform density has no peak; avoid arbitrary argpartition tie-breaking.
        return _periodic_median_center(coords[finite_idx], masses_msun[finite_idx], periodic_box)
    k_top = min(finite_idx.size, max(16, int(0.005 * n)))
    top_idx = finite_idx[np.argpartition(nh_fin, -k_top)[-k_top:]]
    peak = coords[top_idx[int(np.argmax(nh_cm3[top_idx]))]]
    return _shrinking_sphere_center(coords[top_idx], masses_msun[top_idx], peak, periodic_box)


def _estimate_dense_center(
    shards: list[str],
    active_shard_indices: list[int],
    shard_counts: list[int],
    coord_scale: float,
    mass_scale_msun: float,
    rho_to_cgs: float,
    m0_default: float,
    periodic_box: float = 0.0,
    a: float = 1.0,
    h: float = 1.0,
):
    """Densest-gas centre of a file: stream every active cell in bounded
    chunks, keep the densest 0.5% (at most 1,000,000), then run a periodic shrinking sphere on them,
    mass-weighted, from the global density peak. Reads Density for every cell, and Coordinates and
    Masses only for chunks that hold a candidate."""
    import numpy as np

    total_active = sum(shard_counts[i] for i in active_shard_indices)
    if total_active <= 0:
        return np.zeros(3, dtype=np.float64)
    k_top = int(min(1_000_000, max(16, int(0.005 * total_active))))
    chunk_rows = 1 << 21
    rho_min = np.inf
    rows_seen = 0
    cand_rho = np.empty(0, dtype=np.float64)
    cand_c = np.empty((0, 3), dtype=np.float64)
    cand_m = np.empty(0, dtype=np.float64)
    thresh = -np.inf
    for idx in active_shard_indices:
        n_sh = shard_counts[idx]
        if n_sh <= 0:
            continue
        with _open_h5(shards[idx]) as sf:
            pt0 = sf["PartType0"]
            rho_key = _first_present(pt0, ("Density", "Densities"))
            mass_key = _first_present(pt0, ("Masses", "Mass"))
            local_coord_scale = _local_scale(pt0["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
            local_rho_to_cgs = (
                _local_scale(pt0[rho_key], a, h, 1.0, rho_to_cgs)
                if rho_key is not None
                else rho_to_cgs
            )
            local_mass_scale = (
                _local_scale(pt0[mass_key], a, h, MSUN_G, mass_scale_msun)
                if mass_key is not None
                else mass_scale_msun
            )
            for s0 in range(0, n_sh, chunk_rows):
                s1 = min(n_sh, s0 + chunk_rows)
                _report_progress(rows_seen, 10 * total_active)  # the first tenth of the bar
                rows_seen += s1 - s0
                # Select first, convert to float64 after: a large file is 0.5% candidates.
                rho = np.asarray(pt0[rho_key][s0:s1]) if rho_key is not None else np.ones(s1 - s0)
                keep = np.flatnonzero(rho >= thresh / local_rho_to_cgs)
                rho_min = min(rho_min, float(np.nanmin(rho)) * local_rho_to_cgs)
                keep = keep[np.isfinite(rho[keep])]
                if keep.size == 0:
                    continue
                c = np.asarray(pt0["Coordinates"][s0:s1])[keep].astype(np.float64) * local_coord_scale
                m = (
                    np.asarray(pt0[mass_key][s0:s1])[keep].astype(np.float64) * local_mass_scale
                    if mass_key is not None
                    else np.full(keep.size, m0_default * local_mass_scale)
                )
                cand_rho = np.concatenate([cand_rho, rho[keep].astype(np.float64) * local_rho_to_cgs])
                cand_c = np.concatenate([cand_c, c])
                cand_m = np.concatenate([cand_m, m])
                if cand_rho.size > (2 * k_top if s1 < n_sh or idx != active_shard_indices[-1] else k_top):
                    top = np.argpartition(cand_rho, -k_top)[-k_top:]
                    cand_rho, cand_c, cand_m = cand_rho[top], cand_c[top], cand_m[top]
                    thresh = float(np.min(cand_rho))
    if cand_rho.size == 0:
        return np.zeros(3, dtype=np.float64)
    if total_active < 100 or float(np.max(cand_rho)) <= rho_min:
        # No density peak to start from: the median of the gas (every k-th cell of a large file).
        step = max(1, -(-total_active // 1_000_000))
        every = []
        for idx in active_shard_indices:
            with _open_h5(shards[idx]) as sf:
                if "PartType0" not in sf:
                    continue
                dset = sf["PartType0"]["Coordinates"]
                scale = _local_scale(dset, a, h, UNIT_LENGTH_CM, coord_scale)
                for s0 in range(0, int(dset.shape[0]), chunk_rows):
                    every.append(np.asarray(dset[s0:s0 + chunk_rows], dtype=np.float64)[::step] * scale)
        pos = np.concatenate(every)
        return _periodic_median_center(pos, np.ones(pos.shape[0]), periodic_box)
    peak = cand_c[int(np.argmax(cand_rho))]
    return _shrinking_sphere_center(cand_c, cand_m, peak, periodic_box)


MAIN_GALAXY_APERTURE_KPC = 30.0
NO_HALO_WARNING = "No halo found at the centre, so Rvir stands for the size of the box"


# Set by the worker: receives the percentage of the gas rows read so far.
_on_progress: Optional[Any] = None


def _report_progress(done: int, total: int) -> None:
    if _on_progress is not None and total > 0:
        _on_progress(min(99, int(100 * done / total)))


def _refuse_oversized_load(n_cells: int, n_columns: int, n_stars: int, max_payload_bytes: Optional[int], what: str) -> None:
    """Stop before the bulk read when the cells cannot fit in one worker reply."""
    if max_payload_bytes is None or 4 * (n_cells * n_columns + n_stars * STAR_COLUMNS) <= max_payload_bytes:
        return
    fits = max(max_payload_bytes // 4 - n_stars * STAR_COLUMNS, 0) // n_columns
    limit = f"at most {fits / 1e6:.0f} million fit" if fits >= 1_000_000 else "that does not fit"
    raise ValueError(
        f"{what} has {n_cells / 1e6:.1f} million gas cells and {n_stars / 1e6:.1f} million stars; {limit} in one load. "
        "Choose Auto, a cell budget or a smaller region"
    )


def _main_galaxy_center(shards, coord_scale, mass_scale_msun, periodic_box, a, h):
    """Centre [kpc] of the galaxy with the most stellar mass in the file, or None without stars.

    Stars (every k-th, at most 100,000) are binned in 100 kpc cubes; a shrinking sphere runs from each of
    the eight heaviest cubes, and the centre with the most mass within 30 kpc wins."""
    import numpy as np

    counts = []
    for sp in shards:
        with _open_h5(sp) as f:
            pt = f.get("PartType4")
            counts.append(int(pt["Coordinates"].shape[0]) if pt is not None and "Coordinates" in pt else 0)
    step = max(1, -(-sum(counts) // 100_000))
    if sum(counts) < 100:
        return None
    pos, mass = [], []
    for sp, n in zip(shards, counts):
        if n == 0:
            continue
        with _open_h5(sp) as f:
            pt = f["PartType4"]
            m_key = _first_present(pt, ("Masses", "Mass"))
            c_scale = _local_scale(pt["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
            m_scale = _local_scale(pt[m_key], a, h, MSUN_G, mass_scale_msun) if m_key is not None else 1.0
            for s0 in range(0, n, SLAB_ROWS):
                s1 = min(n, s0 + SLAB_ROWS)
                pos.append(np.asarray(pt["Coordinates"][s0:s1], dtype=np.float64)[::step] * c_scale)
                mass.append(
                    np.asarray(pt[m_key][s0:s1], dtype=np.float64)[::step] * m_scale
                    if m_key is not None
                    else np.ones(pos[-1].shape[0])
                )
    x, m = np.concatenate(pos), np.concatenate(mass)
    ok = np.all(np.isfinite(x), axis=1) & np.isfinite(m) & (m > 0.0)
    x, m = x[ok], m[ok]
    if x.shape[0] < 100:
        return None
    _, inv = np.unique(np.floor(x / 100.0).astype(np.int64), axis=0, return_inverse=True)
    inv = inv.ravel()
    cube_mass = np.bincount(inv, weights=m)
    best, best_mass, found = None, -1.0, []
    for i in np.argsort(-cube_mass)[:8]:
        start = np.mean(x[inv == i], axis=0)
        if any(np.linalg.norm(_periodic_diff(start, c, periodic_box)) < 100.0 for c in found):
            continue  # another cube of a galaxy already measured
        near = np.linalg.norm(_periodic_diff(x, start, periodic_box), axis=1) < 150.0
        c = _shrinking_sphere_center(x[near], m[near], start, periodic_box)
        found.append(c)
        inside = np.linalg.norm(_periodic_diff(x, c, periodic_box), axis=1) < MAIN_GALAXY_APERTURE_KPC
        if float(np.sum(m[inside])) > best_mass:
            best, best_mass = c, float(np.sum(m[inside]))
    return best


def _catalogue_main_center(files, coord_scale, z):
    """Position [kpc] of the most massive halo of a TNG-style group catalogue, or None."""
    import numpy as np

    pos, mass = [], []
    try:
        for path in files:
            with _open_h5(path) as f:
                if abs(float(f["Header"].attrs["Redshift"]) - z) > 1e-4 * max(1.0, abs(z)):
                    return None
                if "Group" in f and "GroupPos" in f["Group"]:
                    pos.append(np.asarray(f["Group/GroupPos"][()], dtype=np.float64))
                    mass.append(np.asarray(f["Group/GroupMass"][()], dtype=np.float64))
    except (OSError, KeyError, ValueError, TypeError):
        return None
    if not pos or sum(len(m) for m in mass) == 0:
        return None
    return np.concatenate(pos)[int(np.argmax(np.concatenate(mass)))] * coord_scale


def _inner_gas(shards, active, center, r_max, coord_scale, vel_scale, mass_scale_msun, rho_to_cgs, m0_default, periodic_box, a, h):
    """Every gas cell within `r_max` of `center`, thinned loads included: (offsets, velocities, masses, n_H)."""
    import numpy as np

    out = [[], [], [], []]
    for idx in active:
        with _open_h5(shards[idx]) as f:
            pt = f.get("PartType0")
            if pt is None or "Coordinates" not in pt:
                continue
            v_key = _first_present(pt, ("Velocities", "Velocity"))
            r_key = _first_present(pt, ("Density", "Densities"))
            m_key = _first_present(pt, ("Masses", "Mass"))
            c_scale = _local_scale(pt["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
            for s0 in range(0, int(pt["Coordinates"].shape[0]), SLAB_ROWS):
                raw = np.asarray(pt["Coordinates"][s0:s0 + SLAB_ROWS])
                # One axis rules out almost every cell of a large file.
                near = np.abs(_periodic_diff(raw[:, 0] * c_scale, center[0], periodic_box)) < 1.01 * r_max
                hit = np.flatnonzero(near)
                d = _periodic_diff(raw[hit].astype(np.float64) * c_scale, center, periodic_box)
                inside = np.sum(d * d, axis=1) < r_max * r_max
                hit, d = hit[inside], d[inside]
                if hit.size == 0:
                    continue
                lo, hi = s0 + int(hit[0]), s0 + int(hit[-1]) + 1
                rel = hit - int(hit[0])

                def col(key, unit_cgs, scale, default):
                    if key is None:
                        return default
                    return np.asarray(pt[key][lo:hi], dtype=np.float64)[rel] * _local_scale(pt[key], a, h, unit_cgs, scale)

                out[0].append(d)
                out[1].append(col(v_key, UNIT_VEL_CMS, vel_scale, np.zeros((hit.size, 3))))
                out[2].append(col(m_key, MSUN_G, mass_scale_msun, np.full(hit.size, m0_default * mass_scale_msun)))
                out[3].append(col(r_key, 1.0, rho_to_cgs, np.zeros(hit.size)) * XH_DEFAULT / PROTON_MASS_G)
    if not out[0]:
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0), np.zeros(0)
    return tuple(np.concatenate(v) for v in out)


def _plan_shard_slices(
    n_sh: int,
    target_for_shard: Optional[int],
    step: int,
    chunk_rows: int = SLAB_ROWS,
    ranges: Optional[list[tuple[int, int]]] = None,
    chunked: bool = True,
    phase: int = 0,
) -> list[tuple[int, int, int]]:
    """
    Plan memory-safe read slices `(start, end, local_stride)` for a shard; callers read the
    contiguous slab `dset[start:end]` and stride it in memory (`[::local_stride]`), which on
    Lustre is ~3x faster than an HDF5 strided hyperslab of the same rows.
    - When explicit `.cgs-idx` brick `ranges` are provided, only those intervals are chunked.
    - When `step > 16` on a chunked (usually gzip) dataset, sample up to 8 evenly spaced
      contiguous blocks so only a handful of chunks are decompressed. This is block sampling,
      not a stride: rows are usually space-ordered, so coverage is patchy (`sampling="blocks"`).
    - Otherwise (always for contiguous datasets) take a true stride over the whole shard, in
      slabs of about `chunk_rows` rows (a multiple of `step`, so the stride is unbroken),
      starting at local row `phase` so that one stride runs across all shards
      (pass `(-rows_before_this_shard) % step`).
    """
    if n_sh <= 0:
        return []
    if target_for_shard is not None and target_for_shard <= 0:
        return []
    chunk_rows = max(1024, int(chunk_rows))
    step = max(1, int(step))
    phase = int(phase)
    if ranges:
        out_r: list[tuple[int, int, int]] = []
        for r0, r1 in ranges:
            c0 = max(0, min(n_sh, int(r0)))
            c1 = max(c0, min(n_sh, int(r1)))
            for s0 in range(c0, c1, chunk_rows):
                out_r.append((s0, min(c1, s0 + chunk_rows), step))
        return out_r
    if chunked and target_for_shard is not None and step > 16 and target_for_shard < n_sh:
        n_blocks = min(8, max(1, target_for_shard // 256))
        block_len = max(1, (target_for_shard + n_blocks - 1) // n_blocks)
        if n_blocks == 1:
            mid = max(0, (n_sh - block_len) // 2)
            return [(mid, min(n_sh, mid + block_len), 1)]
        max_start = max(0, n_sh - block_len)
        out: list[tuple[int, int, int]] = []
        for bi in range(n_blocks):
            s0 = int(round(bi * max_start / (n_blocks - 1)))
            s1 = min(n_sh, s0 + block_len)
            if s1 > s0:
                out.append((s0, s1, 1))
        return out
    window = -(-chunk_rows // step) * step
    return [(s0, min(n_sh, s0 + window), step) for s0 in range(phase % step, n_sh, window)]


def _flat_lcdm_age_gyr(a_form, a_now: float, h: float, omega_m: float, omega_l: float):
    """Exact flat-LambdaCDM stellar age t(a_now) - t(a_form) in Gyr."""
    import numpy as np

    om = max(1e-4, float(omega_m) if omega_m is not None else 0.3089)
    ol = max(0.0, float(omega_l) if omega_l is not None else 0.6911)
    h0_gyr_inv = max(0.1, float(h)) * 0.1022712165  # 100 km/s/Mpc = 0.1022712 Gyr^-1
    a_cur = max(1e-6, float(a_now))
    a_f = np.clip(np.asarray(a_form, dtype=np.float64), 1e-6, a_cur)
    if ol <= 1e-8:
        # Exact Einstein-de Sitter (Omega_Lambda = 0) limit: t(a) = (2 / (3 H0 sqrt(Omega_m))) a^(3/2)
        pref = 2.0 / (3.0 * h0_gyr_inv * np.sqrt(om))
        t_now = pref * (a_cur ** 1.5)
        t_form = pref * np.power(a_f, 1.5)
        return np.maximum(0.0, t_now - t_form)
    pref = 2.0 / (3.0 * h0_gyr_inv * np.sqrt(ol))
    ratio = np.sqrt(ol / om)
    t_now = pref * np.arcsinh(ratio * (a_cur ** 1.5))
    t_form = pref * np.arcsinh(ratio * np.power(a_f, 1.5))
    return np.maximum(0.0, t_now - t_form)


# Largest star count the pure-NumPy exact 16-NN path takes when SciPy is missing: O(N^2) time,
# about 15 s at 10,000 stars and 5 min at 50,000 on one HPC core.
_NUMPY_KNN_MAX_STARS = 10_000


def _knn16_numpy_exact(coords_rel, k_eff):
    """Exact distance to the k_eff-th nearest other star, by chunked pairwise differences."""
    import numpy as np

    n = coords_rel.shape[0]
    out = np.empty(n, dtype=np.float64)
    rows = max(1, (1 << 22) // max(n, 1))  # bounds each (rows, n, 3) block to ~100 MB
    for s0 in range(0, n, rows):
        diff = coords_rel[s0:s0 + rows, None, :] - coords_rel[None, :, :]
        d2 = np.einsum("ijk,ijk->ij", diff, diff)
        out[s0:s0 + rows] = np.partition(d2, k_eff, axis=1)[:, k_eff]
    return np.sqrt(np.maximum(out, 0.0))


def _compute_adaptive_stellar_hsml(coords_rel):
    """
    Compute adaptive 16-NN stellar smoothing lengths [kpc] clamped to [0.02, 25.0] kpc
    when PartType4 lacks an explicit StellarHsml dataset: scipy.spatial.cKDTree, or the same
    exact distances from pairwise NumPy when SciPy is absent and N <= _NUMPY_KNN_MAX_STARS.
    Raises RuntimeError rather than approximating when SciPy is absent for larger N.
    """
    import numpy as np

    n_stars = int(coords_rel.shape[0])
    if n_stars <= 0:
        return np.empty(0, dtype=np.float64)
    if n_stars == 1:
        return np.full(1, 0.35, dtype=np.float64)

    coords_rel = np.asarray(coords_rel, dtype=np.float64)
    if n_stars >= 17:
        try:
            from scipy.spatial import cKDTree
        except ImportError:
            cKDTree = None
        if cKDTree is not None:
            tree = cKDTree(coords_rel)
            try:
                dists, _ = tree.query(coords_rel, k=17, workers=-1)
            except TypeError:
                # Older SciPy releases use n_jobs instead of workers
                dists, _ = tree.query(coords_rel, k=17, n_jobs=-1)
            return np.clip(np.asarray(dists[:, -1], dtype=np.float64), 0.02, 25.0)

    if n_stars > _NUMPY_KNN_MAX_STARS:
        raise RuntimeError(
            f"{n_stars} stars have no StellarHsml dataset and SciPy is not installed: "
            "16-NN smoothing lengths need scipy.spatial.cKDTree (pip install scipy)"
        )
    return np.clip(_knn16_numpy_exact(coords_rel, min(n_stars - 1, 16)), 0.02, 25.0)


def _load_stars_multifile(
    shards: list[str],
    a: float,
    h: float,
    coord_scale: float,
    mass_scale_msun: float,
    vel_scale: float,
    center,
    v_sys,
    rot_mat,
    omega_m: Optional[float] = None,
    omega_lambda: Optional[float] = None,
    max_stars: Optional[int] = None,
    bbox: Optional[tuple[float, float, float, float, float, float]] = None,
    radius_kpc: Optional[float] = None,
    periodic_box: float = 0.0,
    active_shard_indices: Optional[list[int]] = None,
    chunk_rows: int = SLAB_ROWS,
    code_age: Optional[tuple[float, float]] = None,
    defer_hsml_path: Optional[str] = None,
    warn=lambda _msg: None,
    note=lambda _msg: None,
) -> Optional[dict]:
    """Stream & stitch PartType4 stars (photometry + CGS1 v3 kinematics/masses/ages/Z) across 1..N shards.

    With `defer_hsml_path`, stars without an explicit smoothing length keep the 0.35 kpc
    placeholder and their f64 halo-relative coordinates are saved there (`.npy`), so
    `--star-hsml-from` can run the same 16-NN computation later, only when stars are rendered.
    """
    import numpy as np

    max_stars = _validate_max_cells(max_stars, "max_stars")
    indices = active_shard_indices if active_shard_indices is not None else list(range(len(shards)))
    shard_counts: list[int] = []
    for idx in indices:
        sp = shards[idx]
        with _open_h5(sp) as sf:
            if "PartType4" in sf and "Coordinates" in sf["PartType4"]:
                shard_counts.append(int(sf["PartType4"]["Coordinates"].shape[0]))
            else:
                shard_counts.append(0)
    total_raw = sum(shard_counts)
    if total_raw == 0:
        return None

    has_spatial_filter = bbox is not None or radius_kpc is not None
    step = (
        max(1, -(-total_raw // max_stars))  # ceil: the stride alone meets the budget
        if (max_stars is not None and not has_spatial_filter and total_raw > max_stars)
        else 1
    )
    radius_sq = (radius_kpc * radius_kpc) if radius_kpc is not None else None

    coords_chunks = []
    hsml_chunks = []
    lg_chunks = []
    lr_chunks = []
    li_chunks = []
    vels_chunks = []
    mass_chunks = []
    age_chunks = []
    met_chunks = []
    has_star_kinematics = False
    ages_assumed = False
    has_explicit_hsml = False
    retained_stars = 0
    # Budget thinning: each kept star stands for `w` stars. Weights grow at every thinning stage
    # and multiply mass and luminosities at the end, unless any shard was read in blocks.
    w_chunks = []
    star_blocks = False

    rows_before = 0
    for idx, n_sh in zip(indices, shard_counts):
        phase = -rows_before % step
        rows_before += n_sh
        if n_sh == 0:
            continue
        sp = shards[idx]
        target_sh = (
            max(1, int(round(max_stars * (n_sh / total_raw))))
            if (max_stars is not None and not has_spatial_filter and total_raw > max_stars)
            else None
        )
        with _open_h5(sp) as sf:
            pt4 = sf["PartType4"]
            plan = _plan_shard_slices(
                n_sh,
                target_sh,
                1 if has_spatial_filter else step,
                chunk_rows=chunk_rows,
                chunked=pt4["Coordinates"].chunks is not None,
                phase=0 if has_spatial_filter else phase,
            )
            if target_sh is not None and step > 16 and pt4["Coordinates"].chunks is not None:
                star_blocks = True
            sft_key = _first_present(pt4, ("GFM_StellarFormationTime", "StellarFormationTime", "BirthScaleFactors"))
            hsml_key = _first_present(pt4, ("StellarHsml", "SmoothingLength", "SmoothingLengths", "AGS-Softening"))
            phot_key = "GFM_StellarPhotometrics" if "GFM_StellarPhotometrics" in pt4 else None
            mass_key = _first_present(pt4, ("Masses", "Mass"))
            if mass_key is None:
                warn("Star Masses not found; the stars are not loaded")
                continue
            vel_key = _first_present(pt4, ("Velocities", "Velocity"))
            met_key = _first_present(
                pt4,
                (
                    "GFM_Metallicity",
                    "Metallicity",
                    "SmoothedMetallicity",
                    "SmoothedMetalMassFractions",
                    "MetalMassFractions",
                ),
            )
            if vel_key is not None or mass_key is not None or sft_key is not None or met_key is not None:
                has_star_kinematics = True
            if hsml_key is not None:
                has_explicit_hsml = True

            local_coord_scale = _local_scale(pt4["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
            local_hsml_scale = (
                _local_scale(pt4[hsml_key], a, h, UNIT_LENGTH_CM, local_coord_scale)
                if hsml_key is not None
                else local_coord_scale
            )
            local_mass_scale = (
                _local_scale(pt4[mass_key], a, h, MSUN_G, mass_scale_msun)
                if mass_key is not None
                else mass_scale_msun
            )
            local_vel_scale = (
                _local_scale(pt4[vel_key], a, h, UNIT_VEL_CMS, vel_scale)
                if vel_key is not None
                else vel_scale
            )

            for s0, s1, local_stride in plan:
                c_raw = np.asarray(pt4["Coordinates"][s0:s1], dtype=np.float64)[::local_stride]
                c_raw = c_raw * local_coord_scale
                if c_raw.shape[0] == 0:
                    continue

                mask = np.ones(c_raw.shape[0], dtype=bool)
                if bbox is not None:
                    mask &= _bbox_mask(c_raw, bbox, periodic_box)
                    if not np.any(mask):
                        continue

                if radius_sq is not None:
                    d_st = _periodic_diff(c_raw, center, periodic_box)
                    dist2 = d_st[:, 0] * d_st[:, 0] + d_st[:, 1] * d_st[:, 1] + d_st[:, 2] * d_st[:, 2]
                    mask &= dist2 <= radius_sq
                    if not np.any(mask):
                        continue

                sft_full = None
                if sft_key is not None:
                    sft_full = np.asarray(pt4[sft_key][s0:s1], dtype=np.float64)[::local_stride]
                    mask &= sft_full > 0.0
                    if not np.any(mask):
                        continue

                c_sel = c_raw[mask]
                ns = c_sel.shape[0]

                def read_star_field(key: Optional[str]):
                    if key is None:
                        return None
                    arr = np.asarray(pt4[key][s0:s1], dtype=np.float64)[::local_stride]
                    return arr[mask]

                hsml_raw = read_star_field(hsml_key)
                hsml_sel = (
                    hsml_raw * local_hsml_scale
                    if hsml_raw is not None
                    else np.full(ns, 0.35, dtype=np.float64)
                )
                phot_sel = read_star_field(phot_key)
                mass_raw = read_star_field(mass_key)
                mass_sel = mass_raw * local_mass_scale

                vel_raw = read_star_field(vel_key)
                vel_sel = (
                    vel_raw * local_vel_scale
                    if vel_raw is not None
                    else np.zeros((ns, 3), dtype=np.float64)
                )
                if sft_full is not None and code_age is not None:
                    # Non-comoving run: age = (Time - StellarFormationTime) * unit_time
                    age_sel = np.maximum(0.0, (code_age[0] - sft_full[mask]) * code_age[1])
                elif sft_full is not None:
                    om_val = 0.3089 if omega_m is None else float(omega_m)
                    ol_val = 0.6911 if omega_lambda is None else float(omega_lambda)
                    age_sel = _flat_lcdm_age_gyr(sft_full[mask], a, h, om_val, ol_val)
                else:
                    ages_assumed = True
                    warn("Star formation times not found; age 5 Gyr assumed for every star")
                    age_sel = np.full(ns, 5.0, dtype=np.float64)
                met_raw = read_star_field(met_key)
                if met_raw is not None:
                    if met_raw.ndim == 2:
                        met_raw = met_raw[:, 0]
                    met_sel = np.clip(met_raw / Z_SOLAR, 1e-6, 1e2)
                else:
                    warn("Star Metallicity not found; Z = 1 Zsun assumed for every star")
                    met_sel = np.full(ns, 1.0, dtype=np.float64)

                hsml_sel = np.clip(hsml_sel, 0.02, 25.0)
                if phot_sel is not None and phot_sel.ndim == 2 and phot_sel.shape[1] >= 7:
                    mg = np.clip(phot_sel[:, 4], -35.0, 30.0)
                    mr = np.clip(phot_sel[:, 5], -35.0, 30.0)
                    mi = np.clip(phot_sel[:, 6], -35.0, 30.0)
                    lum_g = np.power(10.0, -0.4 * mg)
                    lum_r = np.power(10.0, -0.4 * mr)
                    lum_i = np.power(10.0, -0.4 * mi)
                else:
                    note("No stellar photometry in the file; star g/r/i luminosities use fixed M/L ratios")
                    lum_g = mass_sel * (10.0 ** (-0.4 * 5.12))
                    lum_r = mass_sel * (10.0 ** (-0.4 * 4.65))
                    lum_i = mass_sel * (10.0 ** (-0.4 * 4.53))

                w_chunks.append(np.full(ns, 1.0 if has_spatial_filter else float(step)))
                coords_chunks.append(c_sel)
                hsml_chunks.append(hsml_sel)
                lg_chunks.append(lum_g)
                lr_chunks.append(lum_r)
                li_chunks.append(lum_i)
                vels_chunks.append(vel_sel)
                mass_chunks.append(mass_sel)
                age_chunks.append(age_sel)
                met_chunks.append(met_sel)
                retained_stars += ns

                if max_stars is not None and retained_stars >= max_stars * 2:
                    coords_all = np.concatenate(coords_chunks, axis=0)[::2]
                    hsml_all = np.concatenate(hsml_chunks, axis=0)[::2]
                    lg_all = np.concatenate(lg_chunks, axis=0)[::2]
                    lr_all = np.concatenate(lr_chunks, axis=0)[::2]
                    li_all = np.concatenate(li_chunks, axis=0)[::2]
                    vels_all = np.concatenate(vels_chunks, axis=0)[::2]
                    mass_all = np.concatenate(mass_chunks, axis=0)[::2]
                    age_all = np.concatenate(age_chunks, axis=0)[::2]
                    met_all = np.concatenate(met_chunks, axis=0)[::2]
                    coords_chunks = [coords_all]
                    hsml_chunks = [hsml_all]
                    lg_chunks = [lg_all]
                    lr_chunks = [lr_all]
                    li_chunks = [li_all]
                    vels_chunks = [vels_all]
                    mass_chunks = [mass_all]
                    w_chunks = [np.concatenate(w_chunks)[::2] * 2.0]
                    age_chunks = [age_all]
                    met_chunks = [met_all]
                    retained_stars = coords_all.shape[0]

    if not coords_chunks:
        return None

    coords_all = np.concatenate(coords_chunks, axis=0)
    hsml_all = np.concatenate(hsml_chunks, axis=0)
    lg_all = np.concatenate(lg_chunks, axis=0)
    lr_all = np.concatenate(lr_chunks, axis=0)
    li_all = np.concatenate(li_chunks, axis=0)
    vels_all = np.concatenate(vels_chunks, axis=0)
    mass_all = np.concatenate(mass_chunks, axis=0)
    w_all = np.concatenate(w_chunks)
    age_all = np.concatenate(age_chunks, axis=0)
    met_all = np.concatenate(met_chunks, axis=0)

    if max_stars is not None and coords_all.shape[0] > max_stars:
        sub = max(1, (coords_all.shape[0] + max_stars - 1) // max_stars)
        coords_all = coords_all[::sub]
        hsml_all = hsml_all[::sub]
        w_all = w_all[::sub] * float(sub)
        lg_all = lg_all[::sub]
        lr_all = lr_all[::sub]
        li_all = li_all[::sub]
        vels_all = vels_all[::sub]
        mass_all = mass_all[::sub]
        age_all = age_all[::sub]
        met_all = met_all[::sub]

    if not star_blocks:  # blocks cover patches: a global factor would be wrong, as for gas
        mass_all, lg_all, lr_all, li_all = (a * w_all for a in (mass_all, lg_all, lr_all, li_all))

    coords_rel = _periodic_diff(coords_all, center, periodic_box)
    hsml_deferred = False
    if not has_explicit_hsml and defer_hsml_path:
        np.save(defer_hsml_path, coords_rel, allow_pickle=False)
        hsml_all = np.clip(hsml_all, 0.02, 25.0)
        hsml_deferred = True
    elif not has_explicit_hsml:
        hsml_all = _compute_adaptive_stellar_hsml(coords_rel)
    else:
        hsml_all = np.clip(hsml_all, 0.02, 25.0)
    coords_rot = coords_rel @ rot_mat.T
    vels_rot = (vels_all - v_sys) @ rot_mat.T
    out = {
        "x_kpc": np.ascontiguousarray(coords_rot[:, 0], dtype="<f4"),
        "y_kpc": np.ascontiguousarray(coords_rot[:, 1], dtype="<f4"),
        "z_kpc": np.ascontiguousarray(coords_rot[:, 2], dtype="<f4"),
        "hsml_kpc": np.ascontiguousarray(hsml_all, dtype="<f4"),
        "lum_g": np.ascontiguousarray(lg_all, dtype="<f4"),
        "lum_r": np.ascontiguousarray(lr_all, dtype="<f4"),
        "lum_i": np.ascontiguousarray(li_all, dtype="<f4"),
        "has_kinematics": bool(has_star_kinematics),
        "ages_assumed": ages_assumed,
        "hsml_deferred": hsml_deferred,
    }
    kept = int(coords_rot.shape[0])
    accepted_equiv = float(np.sum(w_all))
    if kept > 0 and accepted_equiv > kept:
        out["stride_factor"] = accepted_equiv / kept
        out["sampling"] = "blocks" if star_blocks else "stride"
        if star_blocks:
            warn(
                f"NOT RESCALED: stars read as contiguous blocks (1 in {accepted_equiv / kept:.2f}); "
                f"star maps cover patches only and stellar mass and light are those of the loaded subset"
            )
        else:
            warn(
                f"Stars subsampled by the cell budget (stride_factor={accepted_equiv / kept:.2f}x): "
                f"mass and luminosity of each kept star are multiplied by the stride, so totals are conserved"
            )
    if has_star_kinematics:
        out.update({
            "vx_kms": np.ascontiguousarray(vels_rot[:, 0], dtype="<f4"),
            "vy_kms": np.ascontiguousarray(vels_rot[:, 1], dtype="<f4"),
            "vz_kms": np.ascontiguousarray(vels_rot[:, 2], dtype="<f4"),
            "mass_msun": np.ascontiguousarray(mass_all, dtype="<f4"),
            "age_gyr": np.ascontiguousarray(age_all, dtype="<f4"),
            "metallicity_zsun": np.ascontiguousarray(met_all, dtype="<f4"),
        })
    return out


def _load_black_holes_multifile(
    shards: list[str],
    coord_scale: float,
    mass_scale_msun: float,
    vel_scale: float,
    mdot_scale_msun_yr: float,
    egy_scale_erg: float,
    center,
    v_sys,
    rot_mat,
    bbox: Optional[tuple[float, float, float, float, float, float]] = None,
    radius_kpc: Optional[float] = None,
    periodic_box: float = 0.0,
    active_shard_indices: Optional[list[int]] = None,
    a: float = 1.0,
    h: float = 1.0,
    warn=lambda m: None,
) -> Optional[dict]:
    """Stream & stitch PartType5 supermassive black holes across 1..N shards."""
    import numpy as np

    indices = active_shard_indices if active_shard_indices is not None else list(range(len(shards)))
    radius_sq = (radius_kpc * radius_kpc) if radius_kpc is not None else None

    c_parts, v_parts, m_parts, mdot_parts, eth_parts, ekin_parts, edd_parts = (
        [], [], [], [], [], [], []
    )
    for idx in indices:
        with _open_h5(shards[idx]) as sf:
            if "PartType5" not in sf or "Coordinates" not in sf["PartType5"]:
                continue
            pt5 = sf["PartType5"]
            n_bh = int(pt5["Coordinates"].shape[0])
            if n_bh == 0:
                continue
            m_key = _first_present(pt5, ("BH_Mass", "SubgridMasses", "Masses", "Mass"))
            if m_key is None:
                warn("Black hole masses not found; the black holes are left out")
                continue
            local_coord_scale = _local_scale(pt5["Coordinates"], a, h, UNIT_LENGTH_CM, coord_scale)
            c_raw = np.asarray(pt5["Coordinates"][:], dtype=np.float64) * local_coord_scale
            mask = np.ones(n_bh, dtype=bool)
            if bbox is not None:
                mask &= _bbox_mask(c_raw, bbox, periodic_box)
            if radius_sq is not None:
                d_bh = _periodic_diff(c_raw, center, periodic_box)
                dist2 = d_bh[:, 0] * d_bh[:, 0] + d_bh[:, 1] * d_bh[:, 1] + d_bh[:, 2] * d_bh[:, 2]
                mask &= dist2 <= radius_sq
            if not np.any(mask):
                continue

            c_sel = c_raw[mask]
            nb = c_sel.shape[0]
            vel_key = _first_present(pt5, ("Velocities", "Velocity"))
            local_vel_scale = (
                _local_scale(pt5[vel_key], a, h, UNIT_VEL_CMS, vel_scale)
                if vel_key is not None
                else vel_scale
            )
            v_sel = (
                np.asarray(pt5[vel_key][:], dtype=np.float64)[mask] * local_vel_scale
                if vel_key is not None
                else np.zeros((nb, 3), dtype=np.float64)
            )
            local_mass_scale = _local_scale(pt5[m_key], a, h, MSUN_G, mass_scale_msun)
            m_sel = np.asarray(pt5[m_key][:], dtype=np.float64)[mask] * local_mass_scale
            mdot_key = _first_present(pt5, ("BH_Mdot", "AccretionRates"))
            local_mdot_scale = (
                _local_scale(pt5[mdot_key], a, h, MSUN_G / YR_TO_S, mdot_scale_msun_yr)
                if mdot_key is not None
                else mdot_scale_msun_yr
            )
            mdot_raw = (
                np.asarray(pt5[mdot_key][:], dtype=np.float64)[mask]
                if mdot_key is not None
                else np.zeros(nb, dtype=np.float64)
            )
            mdot_sel = np.maximum(mdot_raw * local_mdot_scale, 0.0)

            eth_key = _first_present(pt5, ("BH_CumEgyInjection_QM", "TotalAccretedEnergyThermal"))
            local_eth_scale = (
                _local_scale(pt5[eth_key], a, h, 1.0e53, egy_scale_erg)
                if eth_key is not None
                else egy_scale_erg
            )
            eth_sel = (
                np.maximum(np.asarray(pt5[eth_key][:], dtype=np.float64)[mask] * local_eth_scale, 0.0)
                if eth_key is not None
                else np.zeros(nb, dtype=np.float64)
            )
            ekin_key = _first_present(pt5, ("BH_CumEgyInjection_RM", "TotalAccretedEnergyKinetic"))
            local_ekin_scale = (
                _local_scale(pt5[ekin_key], a, h, 1.0e53, egy_scale_erg)
                if ekin_key is not None
                else egy_scale_erg
            )
            ekin_sel = (
                np.maximum(np.asarray(pt5[ekin_key][:], dtype=np.float64)[mask] * local_ekin_scale, 0.0)
                if ekin_key is not None
                else np.zeros(nb, dtype=np.float64)
            )
            edd_key = _first_present(pt5, ("BH_MdotEddington",))
            if edd_key is not None:
                local_edd_scale = _local_scale(
                    pt5[edd_key], a, h, MSUN_G / YR_TO_S, mdot_scale_msun_yr
                )
                mdot_edd = np.asarray(pt5[edd_key][:], dtype=np.float64)[mask]
                edd_sel = np.where(
                    mdot_edd > 0.0, mdot_sel / np.maximum(mdot_edd * local_edd_scale, 1e-30), 0.0
                )
            else:
                edd_sel = mdot_sel / np.maximum(2.2e-8 * m_sel, 1e-30)

            c_parts.append(c_sel)
            v_parts.append(v_sel)
            m_parts.append(m_sel)
            mdot_parts.append(mdot_sel)
            eth_parts.append(eth_sel)
            ekin_parts.append(ekin_sel)
            edd_parts.append(np.clip(edd_sel, 0.0, 1e4))

    if not c_parts:
        return None

    c_all = _periodic_diff(np.concatenate(c_parts, axis=0), center, periodic_box) @ rot_mat.T
    v_all = (np.concatenate(v_parts, axis=0) - v_sys) @ rot_mat.T
    return {
        "x_kpc": np.ascontiguousarray(c_all[:, 0], dtype="<f4"),
        "y_kpc": np.ascontiguousarray(c_all[:, 1], dtype="<f4"),
        "z_kpc": np.ascontiguousarray(c_all[:, 2], dtype="<f4"),
        "vx_kms": np.ascontiguousarray(v_all[:, 0], dtype="<f4"),
        "vy_kms": np.ascontiguousarray(v_all[:, 1], dtype="<f4"),
        "vz_kms": np.ascontiguousarray(v_all[:, 2], dtype="<f4"),
        "mass_msun": np.ascontiguousarray(np.concatenate(m_parts, axis=0), dtype="<f4"),
        "mdot_msun_yr": np.ascontiguousarray(np.concatenate(mdot_parts, axis=0), dtype="<f4"),
        "cum_egy_therm": np.ascontiguousarray(np.concatenate(eth_parts, axis=0), dtype="<f4"),
        "cum_egy_kin": np.ascontiguousarray(np.concatenate(ekin_parts, axis=0), dtype="<f4"),
        "eddington_ratio": np.ascontiguousarray(np.concatenate(edd_parts, axis=0), dtype="<f4"),
    }


def _group_catalogue_files(shard: str) -> list[str]:
    """`fof_subhalo_tab_NNN*.hdf5` of the snapshot `shard` belongs to (TNG layout: in `groups_NNN` or
    loose, beside the snapshot file or beside its `snapdir_NNN`), in file order; [] when there is none."""
    here = os.path.dirname(os.path.abspath(shard))
    num = re.search(r"(\d+)(?:\.\d+)?\.(?:hdf5|h5)$", os.path.basename(shard))
    if num is None:
        return []
    nnn = f"{int(num.group(1)):03d}"
    pat = re.compile(rf"fof_subhalo_tab_{nnn}(?:\.(\d+))?\.hdf5")
    # above the snapshot's folder only when that folder is a snapdir, never an unrelated parent such as /tmp
    for base in (here, os.path.dirname(here)) if os.path.basename(here).startswith("snapdir") else (here,):
        for folder in (os.path.join(base, f"groups_{nnn}"), base):
            try:
                real = os.path.realpath(folder)
                with os.scandir(folder) as it:
                    hits = [(int(m.group(1) or 0), e.path) for e in it
                            if (m := pat.fullmatch(e.name)) and _is_confined_regular_file(real, e)]
            except OSError:
                continue
            if hits:
                return [path for _, path in sorted(hits)]
    return []


def _halo_cell_ranges(files, rows, n_gas_total, center, coord_scale, periodic_box, z, warn) -> Optional[dict]:
    """Which loaded cells are in the FoF halo, and bound to the subhalo, at the view centre.

    TNG-style snapshots are group ordered: the gas of FoF halo g is one run of file rows, and inside it the
    gas of each of its subhalos is one run. `rows` are the file rows of the loaded cells, in order, so
    each set is one index range of the loaded cells. None (with a warning) when the catalogue cannot be trusted.
    """
    import numpy as np

    want = {"Group": ("GroupLenType",), "Subhalo": ("SubhaloLenType", "SubhaloGrNr", "SubhaloPos", "SubhaloHalfmassRad")}
    got: dict[str, list] = {k: [] for ks in want.values() for k in ks}
    off = "; FoF and subhalo cell sets are off"
    try:
        for path in files:
            with _open_h5(path) as f:
                hd = f["Header"].attrs
                n_grp, n_sub = int(hd["Ngroups_Total"]), int(hd["Nsubgroups_Total"])
                if abs(float(hd["Redshift"]) - z) > 1e-4 * max(1.0, abs(z)):
                    warn(f"Group catalogue is at redshift {float(hd['Redshift']):.4f}, the snapshot at {z:.4f}{off}")
                    return None
                for grp, keys in want.items():
                    for k in keys:
                        if grp in f and k in f[grp]:
                            got[k].append(np.asarray(f[grp][k][()]))
        glen = np.concatenate(got["GroupLenType"])[:, 0].astype(np.int64)
        slen = np.concatenate(got["SubhaloLenType"])[:, 0].astype(np.int64)
        grnr = np.concatenate(got["SubhaloGrNr"]).astype(np.int64)
        spos = np.concatenate(got["SubhaloPos"]).astype(np.float64) * coord_scale
        half = np.concatenate(got["SubhaloHalfmassRad"]).astype(np.float64) * coord_scale
    except (OSError, KeyError, ValueError, IndexError, TypeError) as exc:
        warn(f"Group catalogue could not be read ({type(exc).__name__}){off}")
        return None
    if len(glen) != n_grp or any(len(v) != n_sub for v in (slen, grnr, spos, half)):
        warn(f"Group catalogue is incomplete ({len(glen)} of {n_grp} haloes, {len(slen)} of {n_sub} subhalos){off}")
        return None
    in_group = np.bincount(grnr, weights=slen, minlength=n_grp) if n_sub and grnr.min() >= 0 else np.zeros(0)
    if (
        len(in_group) != n_grp
        or np.any(np.diff(grnr) < 0)
        or np.any(in_group > glen)
        or int(glen.sum()) > n_gas_total
        or np.any(np.diff(rows) <= 0)
    ):
        warn(f"Group catalogue does not describe this snapshot's cell order{off}")
        return None
    # The subhalo the centre sits deepest in: at its own centre the ratio is 0, so a satellite asked for by
    # position wins over its host, and a small clump near a roughly estimated centre does not.
    dist = np.linalg.norm(_periodic_diff(spos, np.asarray(center, dtype=np.float64), periodic_box), axis=1)
    depth = np.where(half > 0.0, dist / np.maximum(half, 1e-30), np.inf)
    s = int(np.argmin(depth))
    if not depth[s] < 1.0:
        warn(f"No subhalo of the group catalogue lies at the view centre{off}")
        return None
    g = int(grnr[s])
    g0 = int(glen[:g].sum())
    s0 = g0 + int(slen[int(np.searchsorted(grnr, g)):s].sum())

    def loaded(row0: int, count: int) -> dict:
        a, b = (int(v) for v in np.searchsorted(rows, (row0, row0 + count)))
        return {"range": [a, b], "complete": b - a == count}

    return {
        "group_id": g,
        "subhalo_id": s,
        "n_cells": int(len(rows)),
        "fof": loaded(g0, int(glen[g])),
        "subhalo": loaded(s0, int(slen[s])),
    }


def load_parttype0_multifile(
    path: str,
    max_cells: Optional[int] = None,
    bbox: Optional[tuple[float, float, float, float, float, float]] = None,
    center_kpc: Optional[tuple[float, float, float]] = None,
    radius_kpc: Optional[float] = None,
    selected_shards: Optional[set[int]] = None,
    brick_ranges: Optional[dict[int, list[tuple[int, int]]]] = None,
    chunk_rows: int = SLAB_ROWS,
    defer_star_hsml_path: Optional[str] = None,
    max_payload_bytes: Optional[int] = None,
) -> tuple[dict, dict, Optional[dict], dict]:
    """
    Memory-safe, schema-agnostic single-file & multi-file HDF5 subvolume streamer.
    Streams bounded chunks across selected shards with periodic box wrapping, spherical radius
    crop, `.cgs-idx` brick skipping, and in-place deterministic striding when `max_cells` is set
    so 58M–136M+ cell snapshots never OOM.
    """
    import numpy as np

    max_cells = _validate_max_cells(max_cells)
    radius_kpc = _validate_radius_kpc(radius_kpc)
    center_kpc = _validate_center_kpc(center_kpc)
    t_start = time.perf_counter()
    shards, _ = discover_hdf5_shards(path)
    if not shards:
        raise FileNotFoundError(f"No HDF5 snapshot files found at: {path}")

    shards_total = len(shards)
    primary = shards[0]
    det_shard = _detection_shard(shards) if shards_total > 1 else primary
    if det_shard != primary:
        with _open_h5(det_shard) as fd:
            sim_code, code_type = detect_sim_code(fd, det_shard)
    with _open_h5(primary) as f0:
        if det_shard == primary:
            sim_code, code_type = detect_sim_code(f0, primary)
        units_info = _resolve_units_and_cosmology(f0, sim_code)
        gas_kernel = _gas_kernel_record(f0, sim_code, code_type)
        z, a, h, header_box_kpc, omega_m, omega_lambda = _extract_cosmology_and_box(
            f0, sim_code, units=units_info
        )
        header0 = f0["Header"].attrs if "Header" in f0 else {}
        unit_len_cm = units_info["unit_len_cm"]
        unit_mass_g = units_info["unit_mass_g"]
        unit_vel_cms = units_info["unit_vel_cms"]
        star_code_age = None
        if not units_info["comoving"]:
            # Isolated runs: coordinates, masses and densities are physical (no a or 1/h), and
            # StellarFormationTime is a code time, not a scale factor.
            a, h = 1.0, 1.0
            unit_time_gyr = (unit_len_cm / max(unit_vel_cms, 1e-30)) / (YR_TO_S * 1.0e9)
            star_code_age = (units_info["time"], unit_time_gyr)
        m_tab = header0.get("MassTable", [0.0])
        m0_default = _attr_float(m_tab[0] if len(m_tab) > 0 else 0.0, 0.0)
        m0_from_table = m0_default > 0.0
        if not m0_from_table:
            m0_default = 1e-5

        vel_unit_kms = unit_vel_cms / UNIT_VEL_CMS
        b_unit_ug = np.sqrt(unit_mass_g / (unit_len_cm ** 3)) * unit_vel_cms * 1.0e6

        unit_temp_k = units_info.get("unit_temp_k", 1.0)
        if sim_code == "SWIFT":
            # SWIFT u is comoving with a-scale exponent -3(gamma-1) = -2: u_phys = a^-2 u.
            u_scale = (unit_vel_cms ** 2) / (a ** 2)
            coord_scale = (unit_len_cm / UNIT_LENGTH_CM) * a
            mass_scale_msun = unit_mass_g / MSUN_G
            rho_to_cgs = (unit_mass_g / (unit_len_cm ** 3)) / (a ** 3)
            ne_to_cgs = (1.0 / (unit_len_cm ** 3)) / (a ** 3)
            vel_scale = vel_unit_kms
            b_scale_ug = b_unit_ug / max(a * a, 1e-12)
            unit_time_yr = units_info.get("unit_time_s", unit_len_cm / max(unit_vel_cms, 1.0)) / YR_TO_S
            mdot_scale_msun_yr = mass_scale_msun / max(unit_time_yr, 1e-30)
            egy_scale_erg = (unit_mass_g * (unit_vel_cms ** 2)) / 1.0e53
        elif units_info.get("units_from_hydro"):
            # RAMSES /hydro unit_l, unit_d, unit_t are already physical CGS at aexp (no Gadget a/h rescaling).
            u_scale = unit_vel_cms ** 2
            coord_scale = unit_len_cm / UNIT_LENGTH_CM
            mass_scale_msun = unit_mass_g / MSUN_G
            rho_to_cgs = unit_mass_g / (unit_len_cm ** 3)
            ne_to_cgs = 1.0 / (unit_len_cm ** 3)
            vel_scale = vel_unit_kms
            b_scale_ug = b_unit_ug
            unit_time_yr = (unit_len_cm / max(unit_vel_cms, 1.0)) / YR_TO_S
            mdot_scale_msun_yr = mass_scale_msun / max(unit_time_yr, 1e-30)
            egy_scale_erg = (unit_mass_g * (unit_vel_cms ** 2)) / 1.0e53
        else:
            u_scale = unit_vel_cms ** 2
            coord_scale = (unit_len_cm / UNIT_LENGTH_CM) * (a / h)
            mass_scale_msun = (unit_mass_g / MSUN_G) / h
            rho_to_cgs = (unit_mass_g / (unit_len_cm ** 3)) * (h ** 2) / (a ** 3)
            ne_to_cgs = ((h / a) ** 3) / (unit_len_cm ** 3)
            vel_scale = np.sqrt(a) * vel_unit_kms
            # GIZMO/FIRE-2 MHD stores PartType0/MagneticField directly in physical Gauss (1 G = 1e6 uG).
            # AREPO/Gadget stores comoving code units -> physical uG via (h / a^2) * sqrt(U_M / U_L^3) * U_V * 1e6.
            if sim_code in ("GIZMO/FIRE-2", "GIZMO/STARFORGE"):
                b_scale_ug = 1.0e6
            else:
                b_scale_ug = (h / max(a * a, 1e-12)) * b_unit_ug
            unit_time_yr = (unit_len_cm / max(unit_vel_cms, 1.0)) / YR_TO_S
            mdot_scale_msun_yr = (unit_mass_g / MSUN_G) / max(unit_time_yr, 1e-30)
            # Units of 10^53 erg so f32 never overflows
            egy_scale_erg = ((unit_mass_g * (unit_vel_cms ** 2)) / h) / 1.0e53

        cutout_center, cutout_half_kpc = parse_cutout_info(f0, a, h)
        is_cutout_meta = _is_cutout_file(f0, header0, primary)
        hdr_num_files = int(_attr_float(header0.get("NumFilesPerSnapshot", 0), 0.0))
        primary_z_raw = _attr_float(header0, "Redshift", None)
        primary_box_raw = _attr_float(header0, "BoxSize", None)
        primary_h_raw = _attr_float(header0, "HubbleParam", None)
        hdr_n_gas = None
        nt = _attr_int_list(header0.get("NumPart_Total", []))
        if nt:
            nhw = _attr_int_list(header0.get("NumPart_Total_HighWord", []))
            hdr_n_gas = int(nt[0]) + ((int(nhw[0]) if nhw else 0) << 32)
        # SWIFT stores h; the deposit kernels take the support radius H = kernel_gamma * h.
        hsml_to_support = _swift_kernel_gamma(f0, units_info["warnings"].append) if sim_code == "SWIFT" else 1.0
        has_box_attr = ("BoxSize" in header0) or (
            bool(units_info.get("units_from_hydro"))
            and "hydro" in f0
            and "boxlen" in f0["hydro"].attrs
        )
        has_box_size = (
            has_box_attr
            and header_box_kpc is not None
            and math.isfinite(header_box_kpc)
            and header_box_kpc > 0.0
        )

    # Every fallback below is recorded once in stats["unit_warnings"] (the bridge's only warning channel).
    load_warnings = units_info["warnings"]

    def _warn_once(msg: str) -> None:
        if msg not in load_warnings:
            load_warnings.append(msg)

    # Cutouts can keep the parent snapshot's header totals, so skip the completeness checks for them.
    is_cutout = (cutout_center is not None) or is_cutout_meta
    if not is_cutout and hdr_num_files > 1 and hdr_num_files != shards_total:
        _warn_once(
            f"Header NumFilesPerSnapshot is {hdr_num_files} but {shards_total} shard file(s) were found; "
            "the snapshot may be incomplete"
        )

    if not has_box_size:
        _warn_once(
            "Header BoxSize is 0; periodic wrapping is off"
            if has_box_attr
            else "Header BoxSize not found; periodic wrapping is off"
        )
    periodic_box = header_box_kpc if (has_box_size and header_box_kpc is not None and header_box_kpc > 0.0) else 0.0
    bbox_center_pre = bbox_span_pre = None
    if bbox is not None:
        bbox_center_pre, _, bbox_span_pre = _bbox_center_and_extent(bbox, periodic_box)
        _validate_bbox_extent_kpc(bbox_span_pre)

    # Determine active shard indices (respecting .cgs-idx shard/brick culling before touching bulk files)
    active_shard_indices: list[int] = []
    for idx in range(shards_total):
        if selected_shards is not None and idx not in selected_shards:
            continue
        if brick_ranges is not None and idx not in brick_ranges:
            continue
        active_shard_indices.append(idx)

    # Metadata-only pass across active shards to read dataset lengths and optional-field presence
    shard_counts: list[int] = [0] * shards_total
    has_bfield = False
    has_ne = False
    has_sfr = False
    has_dust = False
    has_elem_abund = False
    has_lowres_dm = False
    n_stars_file = 0
    for idx in active_shard_indices:
        with _open_h5(shards[idx]) as sf:
            if "PartType4" in sf and "Coordinates" in sf["PartType4"]:
                n_stars_file += int(sf["PartType4"]["Coordinates"].shape[0])
            for pt_lr in ("PartType2", "PartType3"):
                if pt_lr in sf and "Coordinates" in sf[pt_lr] and int(sf[pt_lr]["Coordinates"].shape[0]) > 0:
                    has_lowres_dm = True
            if idx != 0 and "Header" in sf:
                sh = sf["Header"].attrs
                sh_name = os.path.basename(shards[idx])
                if hdr_num_files > 0 and "NumFilesPerSnapshot" in sh:
                    sf_nf = int(_attr_float(sh.get("NumFilesPerSnapshot", 0), 0.0))
                    if sf_nf > 0 and sf_nf != hdr_num_files:
                        raise ValueError(
                            f"Cross-shard Header mismatch in {sh_name}: "
                            f"NumFilesPerSnapshot={sf_nf} != shard 0 value {hdr_num_files}"
                        )
                if primary_z_raw is not None and "Redshift" in sh:
                    sf_z = _attr_float(sh, "Redshift", None)
                    if sf_z is not None and abs(sf_z - primary_z_raw) > 1e-4 * max(1.0, abs(primary_z_raw)):
                        raise ValueError(
                            f"Cross-shard Header mismatch in {sh_name}: "
                            f"Redshift={sf_z} != shard 0 value {primary_z_raw}"
                        )
                if primary_box_raw is not None and "BoxSize" in sh:
                    sf_box = _attr_float(sh, "BoxSize", None)
                    if sf_box is not None and abs(sf_box - primary_box_raw) > 1e-4 * max(1.0, abs(primary_box_raw)):
                        raise ValueError(
                            f"Cross-shard Header mismatch in {sh_name}: "
                            f"BoxSize={sf_box} != shard 0 value {primary_box_raw}"
                        )
                if primary_h_raw is not None and "HubbleParam" in sh:
                    sf_h = _attr_float(sh, "HubbleParam", None)
                    if sf_h is not None and abs(sf_h - primary_h_raw) > 1e-4 * max(1.0, abs(primary_h_raw)):
                        raise ValueError(
                            f"Cross-shard Header mismatch in {sh_name}: "
                            f"HubbleParam={sf_h} != shard 0 value {primary_h_raw}"
                        )
            if "PartType0" in sf and "Coordinates" in sf["PartType0"]:
                pt0_meta = sf["PartType0"]
                cnt = int(pt0_meta["Coordinates"].shape[0])
                shard_counts[idx] = cnt
                if cnt > 0:
                    if _first_present(pt0_meta, ("MagneticField", "MagneticFields", "BField")) is not None:
                        has_bfield = True
                    if _first_present(pt0_meta, ("ElectronAbundance", "ElectronNumberDensities")) is not None:
                        has_ne = True
                    if _first_present(pt0_meta, ("StarFormationRate", "StarFormationRates", "SFR")) is not None:
                        has_sfr = True
                    if _first_present(pt0_meta, ("Dust_Masses", "DustMasses", "DustMass")) is not None:
                        has_dust = True
                    for gfm_k in ("GFM_Metals", "SmoothedElementMassFractions", "ElementMassFractions"):
                        if gfm_k in pt0_meta and getattr(pt0_meta[gfm_k], "ndim", 0) == 2:
                            ncols = int(pt0_meta[gfm_k].shape[1])
                            if ncols >= 3:
                                has_elem_abund = True
                                if ncols < 9:
                                    _warn_once(
                                        f"{gfm_k} has {ncols} columns (< 9); "
                                        "omitted metal species default to 0.0"
                                    )
                                break
                    if not has_elem_abund and "Metallicity" in pt0_meta and getattr(pt0_meta["Metallicity"], "ndim", 0) == 2 and pt0_meta["Metallicity"].shape[1] >= 11:
                        has_elem_abund = True
                    elif not has_elem_abund and any(_eagle_element_dset(pt0_meta, el)[0] is not None for el in EAGLE_ELEMENT_NAMES):
                        has_elem_abund = True

    n_total = sum(shard_counts[idx] for idx in active_shard_indices)
    if n_total == 0:
        raise ValueError(f"No PartType0 gas cells found in active shards for: {path}")
    if not is_cutout and selected_shards is None and brick_ranges is None and hdr_n_gas and hdr_n_gas != n_total:
        _warn_once(
            f"Header NumPart_Total lists {hdr_n_gas} gas cells but the shards found hold {n_total}; "
            "the snapshot may be incomplete"
        )

    # x, v, n_H, T, Z, h, mass, x_HI, then the optional blocks (elements carry X_H as an eighth column).
    n_columns = 12 + 3 * has_bfield + has_ne + has_sfr + has_dust + 8 * has_elem_abund
    if max_cells is None and radius_kpc is None and bbox is None:
        _refuse_oversized_load(n_total, n_columns, n_stars_file, max_payload_bytes, "This file")

    # One centre per file, whatever the crop or cell budget: a typed centre, the cutout's own, the most
    # massive halo of the group catalogue, else the main galaxy.
    if center_kpc is not None:
        file_center, center_source = np.array(center_kpc, dtype=np.float64), "typed"
    elif cutout_center is not None:
        file_center, center_source = cutout_center, "cutout centre"
    elif bbox is not None and radius_kpc is None:
        file_center, center_source = bbox_center_pre, "middle of the box"
    else:
        cat_files = [] if is_cutout else _group_catalogue_files(primary)
        file_center = _catalogue_main_center(cat_files, coord_scale, z) if cat_files else None
        center_source = "most massive halo in the group catalogue"
        if file_center is None:
            file_center = _estimate_dense_center(
                shards,
                active_shard_indices,
                shard_counts,
                coord_scale,
                mass_scale_msun,
                rho_to_cgs,
                m0_default,
                periodic_box,
                a=a,
                h=h,
            )
            center_source = "densest gas"
            galaxy = _main_galaxy_center(shards, coord_scale, mass_scale_msun, periodic_box, a, h)
            if galaxy is not None:
                center_source = "galaxy with the most stars"
                # The gas centre is kept when it already lies in that galaxy.
                if np.linalg.norm(_periodic_diff(file_center, galaxy, periodic_box)) > MAIN_GALAXY_APERTURE_KPC:
                    file_center = galaxy
    sphere_center = file_center if radius_kpc is not None else None
    radius_sq = radius_kpc * radius_kpc if radius_kpc is not None else None

    # Group catalogue beside a full snapshot: remember each kept cell's file row (cutouts have other rows).
    catalogue = [] if is_cutout else _group_catalogue_files(primary)
    shard_row0: list[int] = []
    row_parts: list = []
    n_gas_file = 0
    if catalogue:
        for idx in range(shards_total):
            shard_row0.append(n_gas_file)
            if shard_counts[idx] == 0:
                with _open_h5(shards[idx]) as sf:
                    n_gas_file += int(sf["PartType0"]["Coordinates"].shape[0]) if "PartType0" in sf else 0
            else:
                n_gas_file += shard_counts[idx]
        if n_gas_file != hdr_n_gas:
            catalogue = []

    has_spatial_filter = bbox is not None or radius_sq is not None
    step = (
        max(1, -(-n_total // max_cells))  # ceil: the stride alone meets the budget
        if (max_cells is not None and not has_spatial_filter and n_total > max_cells)
        else 1
    )

    coords_parts = []
    vels_parts = []
    nh_parts = []
    temp_parts = []
    z_parts = []
    hsml_parts = []
    mass_parts = []
    xhi_parts = []
    b_parts = []
    ne_parts = []
    sfr_parts = []
    dust_parts = []
    elem_abund_parts = []

    shards_read = 0
    raw_cells_scanned = 0
    accepted_before_budget = 0
    retained_count = 0
    dynamic_stride = 1
    cropped_by_radius = False
    strided_by_budget = step > 1
    block_sampled = False

    rows_before = 0
    for idx in active_shard_indices:
        n_sh = shard_counts[idx]
        phase = -rows_before % step
        rows_before += n_sh
        if n_sh == 0:
            continue
        shards_read += 1
        sp = shards[idx]
        target_sh = (
            max(1, int(round(max_cells * (n_sh / n_total))))
            if (max_cells is not None and not has_spatial_filter and n_total > max_cells)
            else None
        )
        sh_ranges = brick_ranges.get(idx) if brick_ranges is not None else None
        with _open_h5(sp) as sf:
            pt0 = sf["PartType0"]
            shard_chunked = pt0["Coordinates"].chunks is not None
            plan = _plan_shard_slices(
                n_sh,
                target_sh,
                1 if has_spatial_filter else step,
                chunk_rows=chunk_rows,
                ranges=sh_ranges,
                chunked=shard_chunked,
                phase=phase,
            )
            if target_sh is not None and step > 16 and not sh_ranges and shard_chunked:
                block_sampled = True
            vel_key = _first_present(pt0, ("Velocities", "Velocity"))
            rho_key = _first_present(pt0, ("Density", "Densities"))
            mass_key = _first_present(pt0, ("Masses", "Mass"))
            temp_key = _first_present(pt0, ("Temperature", "Temperatures"))
            u_key = _first_present(pt0, ("InternalEnergy", "InternalEnergies"))
            xe_key = _first_present(pt0, ("ElectronAbundance",))
            ne_dens_key = _first_present(pt0, ("ElectronNumberDensities",))
            # Per-cell H mass fraction: TNG GFM_Metals[:,0]; SWIFT element fractions [:,0].
            xh_key = _first_present(
                pt0, ("GFM_Metals", "SmoothedElementMassFractions", "ElementMassFractions")
            )
            z_key = _first_present(
                pt0,
                (
                    "GFM_Metallicity",
                    "Metallicity",
                    "SmoothedMetallicity",
                    "SmoothedMetalMassFractions",
                    "MetalMassFractions",
                ),
            )
            if sim_code == "EAGLE" and "SmoothedMetallicity" in pt0:
                # Match SmoothedElementAbundance and schema.rs: EAGLE radiative rates use smoothed Z
                # (EAGLE team 2017, arXiv:1706.09899, Sec. 3.1.2).
                z_key = "SmoothedMetallicity"
            hsml_key = _first_present(pt0, ("SmoothingLength", "SmoothingLengths", "AGS-Softening"))
            xhi_key = _first_present(pt0, ("NeutralHydrogenAbundance", "GrackleHI"))
            bfield_key = _first_present(pt0, ("MagneticField", "MagneticFields", "BField"))
            sfr_key = _first_present(pt0, ("StarFormationRate", "StarFormationRates", "SFR"))
            dust_key = _first_present(pt0, ("Dust_Masses", "DustMasses", "DustMass"))
            eagle_elem: dict = {}
            if _find_eagle_element_group(pt0) is not None:
                for el_name in ("Hydrogen",) + EAGLE_ELEMENT_NAMES:
                    dset_el, grp_el = _eagle_element_dset(pt0, el_name)
                    if dset_el is None:
                        _warn_once(f"EAGLE {el_name} abundance not found in SmoothedElementAbundance or ElementAbundance")
                        continue
                    if grp_el != "SmoothedElementAbundance" and "SmoothedElementAbundance" in pt0:
                        sm_grp = pt0["SmoothedElementAbundance"]
                        if sm_grp is not None and hasattr(sm_grp, "keys"):
                            _warn_once(
                                f"EAGLE {el_name} read from ElementAbundance (missing in SmoothedElementAbundance)"
                            )
                    eagle_elem[el_name] = dset_el

            # Honor per-dataset EAGLE/SWIFT CGS conversion + a-scale/h-scale exponents when present
            c_cgs_f = _dataset_cgs_factor(pt0["Coordinates"], a, h)
            local_coord_scale = (c_cgs_f / UNIT_LENGTH_CM) if c_cgs_f is not None else coord_scale
            v_cgs_f = _dataset_cgs_factor(pt0[vel_key], a, h) if vel_key is not None else None
            local_vel_scale = (v_cgs_f / UNIT_VEL_CMS) if v_cgs_f is not None else vel_scale
            rho_cgs_f = _dataset_cgs_factor(pt0[rho_key], a, h) if rho_key is not None else None
            local_rho_to_cgs = rho_cgs_f if rho_cgs_f is not None else rho_to_cgs
            m_cgs_f = _dataset_cgs_factor(pt0[mass_key], a, h) if mass_key is not None else None
            local_mass_scale_msun = (m_cgs_f / MSUN_G) if m_cgs_f is not None else mass_scale_msun
            t_cgs_f = _dataset_cgs_factor(pt0[temp_key], a, h) if temp_key is not None else None
            local_temp_scale = t_cgs_f if t_cgs_f is not None else (unit_temp_k if sim_code == "SWIFT" else 1.0)
            u_cgs_f = _dataset_cgs_factor(pt0[u_key], a, h) if u_key is not None else None
            local_u_scale = u_cgs_f if u_cgs_f is not None else u_scale
            hsml_cgs_f = _dataset_cgs_factor(pt0[hsml_key], a, h) if hsml_key is not None else None
            local_hsml_scale = (hsml_cgs_f / UNIT_LENGTH_CM) if hsml_cgs_f is not None else local_coord_scale
            b_cgs_f = _dataset_cgs_factor(pt0[bfield_key], a, h) if bfield_key is not None else None
            b_scaled = (b_cgs_f * 1.0e6) if b_cgs_f is not None else None
            local_b_scale_ug = (
                b_scaled if (b_scaled is not None and math.isfinite(b_scaled) and b_scaled > 0.0) else b_scale_ug
            )
            dust_cgs_f = _dataset_cgs_factor(pt0[dust_key], a, h) if dust_key is not None else None
            local_dust_scale_msun = (dust_cgs_f / MSUN_G) if dust_cgs_f is not None else local_mass_scale_msun
            ne_dens_cgs_f = _dataset_cgs_factor(pt0[ne_dens_key], a, h) if ne_dens_key is not None else None
            local_ne_scale = ne_dens_cgs_f if ne_dens_cgs_f is not None else ne_to_cgs
            sfr_cgs_f = _dataset_cgs_factor(pt0[sfr_key], a, h) if sfr_key is not None else None
            sfr_scaled = (sfr_cgs_f * (YR_TO_S / MSUN_G)) if sfr_cgs_f is not None else None
            if sfr_scaled is not None and math.isfinite(sfr_scaled) and sfr_scaled > 0.0:
                local_sfr_scale = sfr_scaled
            elif sim_code == "SWIFT":
                local_sfr_scale = mdot_scale_msun_yr
            else:
                # EAGLE stores Msun/yr: yt sample snap_028_z000p000 has VarDescription "Gas star formation rate in
                # solar masses / yr" with CGSConversionFactor 6.304e25 = MSUN_G / YR_TO_S.
                local_sfr_scale = 1.0
                if sim_code == "EAGLE" and sfr_key is not None:
                    _warn_once("EAGLE StarFormationRate has no CGSConversionFactor, assuming Msun/yr")

            for s0, s1, local_stride in plan:
                c_raw = np.asarray(pt0["Coordinates"][s0:s1], dtype=np.float64)[::local_stride]
                if c_raw.shape[0] == 0:
                    continue
                raw_cells_scanned += int(c_raw.shape[0])
                _report_progress(n_total + 9 * (rows_before - n_sh + s1), 10 * n_total)
                c_raw = c_raw * local_coord_scale

                mask = None
                if bbox is not None:
                    mask = _bbox_mask(c_raw, bbox, periodic_box)
                    if not np.any(mask):
                        continue

                if radius_sq is not None and sphere_center is not None:
                    d_vec = _periodic_diff(c_raw, sphere_center, periodic_box)
                    dist2 = (
                        d_vec[:, 0] * d_vec[:, 0]
                        + d_vec[:, 1] * d_vec[:, 1]
                        + d_vec[:, 2] * d_vec[:, 2]
                    )
                    s_mask = dist2 <= radius_sq
                    if not np.all(s_mask):
                        cropped_by_radius = True
                    mask = s_mask if mask is None else (mask & s_mask)
                    if not np.any(mask):
                        continue

                # Sub-slice optimization: only read other datasets across the matching row span [lo, hi)
                if mask is not None:
                    nz = np.flatnonzero(mask)
                    accepted_before_budget += int(nz.shape[0])
                    lo = int(nz[0])
                    hi = int(nz[-1]) + 1
                    sub_mask = mask[lo:hi]
                    if dynamic_stride > 1:
                        # Apply bounded-RAM dynamic stride deterministically to incoming selected rows
                        nz_sel = nz[::dynamic_stride]
                        if nz_sel.shape[0] == 0:
                            continue
                        lo = int(nz_sel[0])
                        hi = int(nz_sel[-1]) + 1
                        sub_mask = np.zeros(hi - lo, dtype=bool)
                        sub_mask[nz_sel - lo] = True
                        strided_by_budget = True
                    c_sel = c_raw[lo:hi][sub_mask]
                    field_s0 = s0 + lo * local_stride
                    field_s1 = min(s1, s0 + (hi - 1) * local_stride + 1)
                else:
                    accepted_before_budget += int(c_raw.shape[0])
                    sub_mask = None
                    if dynamic_stride > 1:
                        c_sel = c_raw[::dynamic_stride]
                        strided_by_budget = True
                    else:
                        c_sel = c_raw
                    field_s0 = s0
                    field_s1 = s1

                ns = c_sel.shape[0]
                if ns == 0:
                    continue

                def read_dset(dset):
                    if dset is None:
                        return None
                    arr = np.asarray(dset[field_s0:field_s1], dtype=np.float64)[::local_stride]
                    if sub_mask is not None:
                        return arr[sub_mask]
                    if dynamic_stride > 1:
                        return arr[::dynamic_stride]
                    return arr

                def read_field(key: Optional[str]):
                    if key is None:
                        return None
                    return read_dset(pt0[key])

                v_sel = read_field(vel_key)
                if v_sel is not None:
                    v_sel = v_sel * local_vel_scale
                else:
                    _warn_once("Gas Velocities not found; velocities set to 0 km/s")
                    v_sel = np.zeros((ns, 3), dtype=np.float64)

                rho_raw = read_field(rho_key)
                if rho_raw is not None:
                    rho_cgs = rho_raw * local_rho_to_cgs
                else:
                    raise ValueError(_missing_gas("density"))
                xh_sel = None
                gfm_metals_sel = None
                gfm_xh_he_sel = None
                fire_metals_sel = None
                if xh_key is not None:
                    xh_raw = read_field(xh_key)
                    if xh_raw is not None and xh_raw.ndim == 2 and xh_raw.shape[1] >= 1:
                        xh_sel = xh_raw[:, 0]
                        if xh_key in ("GFM_Metals", "SmoothedElementMassFractions", "ElementMassFractions"):
                            if xh_raw.shape[1] >= 2:
                                gfm_xh_he_sel = xh_raw
                            if xh_raw.shape[1] >= 3:
                                gfm_metals_sel = xh_raw
                elif "Hydrogen" in eagle_elem:
                    xh_sel = read_dset(eagle_elem["Hydrogen"])
                elif z_key is not None and getattr(pt0[z_key], "ndim", 0) == 2 and pt0[z_key].shape[1] >= 11:
                    # FIRE: Metallicity[:,0] = Z, [:,1] = He, so X_H = 1 - Z - Y
                    fire_metals_sel = read_field(z_key)
                    zy = fire_metals_sel[:, :2]
                    # Y = 0 means the He species was not stored (gas is never He-free): fall back to XH_DEFAULT
                    xh_sel = np.where(zy[:, 1] > 0, 1.0 - zy[:, 0] - zy[:, 1], np.nan)
                if xh_sel is not None:
                    xh_sel = np.where(np.isfinite(xh_sel) & (xh_sel > 0.1) & (xh_sel <= 1.0), xh_sel, XH_DEFAULT)
                else:
                    xh_sel = XH_DEFAULT
                nh_sel = np.maximum(rho_cgs * xh_sel / PROTON_MASS_G, 1e-12)

                m_raw = read_field(mass_key)
                if m_raw is not None:
                    m_sel = m_raw * local_mass_scale_msun
                else:
                    if not m0_from_table:
                        raise ValueError(_missing_gas("mass"))
                    m_sel = np.full(ns, m0_default * local_mass_scale_msun, dtype=np.float64)

                xe_raw = read_field(xe_key)
                xe_clean = (
                    np.maximum(np.where(np.isfinite(xe_raw), xe_raw, 1.16), 0.0)
                    if xe_raw is not None
                    else None
                )
                t_raw = read_field(temp_key)
                if t_raw is not None:
                    t_sel = t_raw * local_temp_scale
                else:
                    u_raw = read_field(u_key)
                    if u_raw is not None:
                        u_int = u_raw * local_u_scale
                        if xe_clean is None:
                            _warn_once(
                                "Temperature and ElectronAbundance not found, T from InternalEnergy assumes "
                                "fully ionised gas (x_e = 1.16)"
                            )
                        xe = xe_clean if xe_clean is not None else np.full(ns, 1.16, dtype=np.float64)
                        mu = 4.0 / (1.0 + 3.0 * xh_sel + 4.0 * xh_sel * xe)
                        t_sel = GAMMA_MINUS_1 * u_int * mu * PROTON_MASS_G / BOLTZMANN_K_ERG
                    else:
                        raise ValueError(_missing_gas("temperature or internal energy"))
                t_sel = np.clip(t_sel, 10.0, 1e10)

                z_raw = fire_metals_sel if fire_metals_sel is not None else read_field(z_key)
                if z_raw is not None:
                    if z_raw.ndim == 2:
                        if fire_metals_sel is None and z_key == "Metallicity" and z_raw.shape[1] >= 11:
                            fire_metals_sel = z_raw
                        z_raw = z_raw[:, 0]
                    z_clean = np.where(np.isfinite(z_raw) & (z_raw >= 0.0), z_raw, 0.0)
                    z_sel = z_clean / Z_SOLAR
                elif gfm_xh_he_sel is not None:
                    if gfm_xh_he_sel.shape[1] >= 10 and np.any(np.isfinite(gfm_xh_he_sel[:, 9])):
                        z_mass = np.where(
                            np.isfinite(gfm_xh_he_sel[:, 9]) & (gfm_xh_he_sel[:, 9] >= 0.0),
                            gfm_xh_he_sel[:, 9],
                            0.0,
                        )
                        _warn_once(
                            f"Gas Metallicity not found; derived total Z from {xh_key}[:, 9]"
                        )
                    else:
                        h_col = gfm_xh_he_sel[:, 0]
                        he_col = gfm_xh_he_sel[:, 1]
                        n_metal_cols = min(9, gfm_xh_he_sel.shape[1]) - 2
                        if n_metal_cols > 0:
                            m_cols = gfm_xh_he_sel[:, 2:2 + n_metal_cols]
                            m_sum = np.sum(
                                np.where(np.isfinite(m_cols) & (m_cols >= 0.0), m_cols, 0.0),
                                axis=1,
                            )
                        else:
                            m_sum = np.zeros(ns, dtype=np.float64)
                        valid_h_he = (
                            np.isfinite(h_col)
                            & np.isfinite(he_col)
                            & (h_col >= 0.0)
                            & (he_col > 0.0)
                        )
                        z_mass = np.where(
                            valid_h_he,
                            np.maximum(1.0 - h_col - he_col, 0.0),
                            m_sum,
                        )
                        _warn_once(
                            f"Gas Metallicity not found; derived total Z from {xh_key} (1 - H - He)"
                        )
                    z_sel = z_mass / Z_SOLAR
                else:
                    _warn_once("Gas Metallicity not found; Z = 0.3 Zsun assumed for every cell")
                    z_sel = np.full(ns, 0.3, dtype=np.float64)
                z_sel = np.clip(z_sel, 1e-6, 1e2)

                h_raw = read_field(hsml_key)
                if h_raw is not None:
                    h_sel = np.maximum(h_raw * local_hsml_scale * hsml_to_support, 1e-3)
                else:
                    vol_cm3 = (m_sel * MSUN_G) / np.maximum(rho_cgs, 1e-40)
                    r_cm = (3.0 * vol_cm3 / (4.0 * np.pi)) ** (1.0 / 3.0)
                    h_sel = np.maximum(2.0 * r_cm / UNIT_LENGTH_CM, 1e-3)

                xhi_raw = read_field(xhi_key)
                xhi_sel = np.clip(xhi_raw, 0.0, 1.0) if xhi_raw is not None else np.zeros(ns, dtype=np.float64)

                if has_bfield:
                    b_raw = read_field(bfield_key)
                    if b_raw is not None and b_raw.ndim == 2 and b_raw.shape[1] >= 3:
                        b_sel = b_raw[:, :3] * local_b_scale_ug
                    else:
                        b_sel = np.zeros((ns, 3), dtype=np.float64)
                    b_parts.append(b_sel)
                if has_ne:
                    if xe_raw is not None:
                        ne_sel = np.maximum(np.where(np.isfinite(xe_raw), xe_raw, 0.0), 0.0) * nh_sel
                    else:
                        ne_dens_raw = read_field(ne_dens_key)
                        if ne_dens_raw is not None:
                            ne_sel = np.maximum(ne_dens_raw * local_ne_scale, 0.0)
                        else:
                            ne_sel = nh_sel * np.maximum(1.0 - xhi_sel, 1e-4) * 1.16
                    ne_parts.append(ne_sel)
                if has_sfr:
                    sfr_raw = read_field(sfr_key)
                    if sfr_raw is not None:
                        # SWIFT encodes non-SF gas that previously formed stars as -a_last_sf (< 0);
                        # treat all negative and non-finite entries cleanly as 0.0 Msun/yr.
                        sfr_sel = np.where(np.isfinite(sfr_raw) & (sfr_raw > 0.0), sfr_raw * local_sfr_scale, 0.0)
                    else:
                        sfr_sel = np.zeros(ns, dtype=np.float64)
                    sfr_parts.append(sfr_sel)
                if has_dust:
                    dust_raw = read_field(dust_key)
                    dust_sel = (
                        np.maximum(dust_raw * local_dust_scale_msun, 0.0)
                        if dust_raw is not None
                        else np.zeros(ns, dtype=np.float64)
                    )
                    dust_parts.append(dust_sel)
                if has_elem_abund:
                    # Extract [C, N, O, Ne, Mg, Si, Fe] mass fractions per cell, zeroing NaN/Inf.
                    def _clean_unit_frac(arr):
                        return np.where(np.isfinite(arr), np.clip(arr, 0.0, 1.0), 0.0)

                    elem_sel = np.zeros((ns, 7), dtype=np.float64)
                    if gfm_metals_sel is not None:
                        # TNG50 GFM_Metals: [H, He, C, N, O, Ne, Mg, Si, Fe, Total] (or partial prefix)
                        n_copy = min(7, max(0, gfm_metals_sel.shape[1] - 2))
                        if n_copy > 0:
                            elem_sel[:, :n_copy] = _clean_unit_frac(gfm_metals_sel[:, 2:2 + n_copy])
                    elif fire_metals_sel is not None:
                        # FIRE-2 Metallicity: [Z_tot, He, C, N, O, Ne, Mg, Si, S, Ca, Fe]
                        elem_sel = _clean_unit_frac(fire_metals_sel[:, [2, 3, 4, 5, 6, 7, 10]])
                    elif eagle_elem:
                        for j_el, el_name in enumerate(EAGLE_ELEMENT_NAMES):
                            if el_name in eagle_elem:
                                arr_el = read_dset(eagle_elem[el_name])
                                if arr_el is not None:
                                    elem_sel[:, j_el] = _clean_unit_frac(arr_el)
                    # 8th column: the X_H used for n_H above (per cell, or XH_DEFAULT)
                    elem_sel = np.column_stack([elem_sel, np.broadcast_to(xh_sel, (ns,))])
                    elem_abund_parts.append(elem_sel)

                if catalogue:
                    sel = np.arange(0, c_raw.shape[0], dynamic_stride) if mask is None else lo + np.flatnonzero(sub_mask)
                    row_parts.append(shard_row0[idx] + s0 + sel * local_stride)
                coords_parts.append(c_sel)
                vels_parts.append(v_sel)
                nh_parts.append(nh_sel)
                temp_parts.append(t_sel)
                z_parts.append(z_sel)
                hsml_parts.append(h_sel)
                mass_parts.append(m_sel)
                xhi_parts.append(xhi_sel)
                retained_count += ns
                if max_cells is None:
                    _refuse_oversized_load(retained_count, n_columns, 0, max_payload_bytes, "This region")

                # Bounded-RAM in-place compaction whenever retained cells reach 2 * max_cells
                if max_cells is not None and retained_count >= max(2, max_cells * 2):
                    coords_c = np.concatenate(coords_parts, axis=0)[::2]
                    vels_c = np.concatenate(vels_parts, axis=0)[::2]
                    nh_c = np.concatenate(nh_parts, axis=0)[::2]
                    temp_c = np.concatenate(temp_parts, axis=0)[::2]
                    z_c = np.concatenate(z_parts, axis=0)[::2]
                    hsml_c = np.concatenate(hsml_parts, axis=0)[::2]
                    mass_c = np.concatenate(mass_parts, axis=0)[::2]
                    xhi_c = np.concatenate(xhi_parts, axis=0)[::2]
                    coords_parts = [coords_c]
                    vels_parts = [vels_c]
                    nh_parts = [nh_c]
                    temp_parts = [temp_c]
                    z_parts = [z_c]
                    hsml_parts = [hsml_c]
                    mass_parts = [mass_c]
                    xhi_parts = [xhi_c]
                    if row_parts:
                        row_parts = [np.concatenate(row_parts)[::2]]
                    if b_parts:
                        b_parts = [np.concatenate(b_parts, axis=0)[::2]]
                    if ne_parts:
                        ne_parts = [np.concatenate(ne_parts, axis=0)[::2]]
                    if sfr_parts:
                        sfr_parts = [np.concatenate(sfr_parts, axis=0)[::2]]
                    if dust_parts:
                        dust_parts = [np.concatenate(dust_parts, axis=0)[::2]]
                    if elem_abund_parts:
                        elem_abund_parts = [np.concatenate(elem_abund_parts, axis=0)[::2]]
                    retained_count = int(coords_c.shape[0])
                    dynamic_stride *= 2
                    strided_by_budget = True

    if not coords_parts:
        raise ValueError(
            f"Zero gas cells selected (check --center={center_kpc}, --radius={radius_kpc}, --bbox={bbox} for {path})"
        )

    coords = np.concatenate(coords_parts, axis=0)
    vels = np.concatenate(vels_parts, axis=0)
    nh_cm3 = np.concatenate(nh_parts, axis=0)
    temp_k = np.concatenate(temp_parts, axis=0)
    z_zsun = np.concatenate(z_parts, axis=0)
    hsml_kpc = np.concatenate(hsml_parts, axis=0)
    masses_msun = np.concatenate(mass_parts, axis=0)
    x_hi = np.concatenate(xhi_parts, axis=0)
    bfield_ug = np.concatenate(b_parts, axis=0) if b_parts else None
    ne_cm3 = np.concatenate(ne_parts, axis=0) if ne_parts else None
    sfr_msun_yr = np.concatenate(sfr_parts, axis=0) if sfr_parts else None
    dust_msun = np.concatenate(dust_parts, axis=0) if dust_parts else None
    elem_abund = np.concatenate(elem_abund_parts, axis=0) if elem_abund_parts else None

    rows = np.concatenate(row_parts) if row_parts else None

    if max_cells is not None and coords.shape[0] > max_cells:
        sub = max(1, (coords.shape[0] + max_cells - 1) // max_cells)
        coords = coords[::sub]
        vels = vels[::sub]
        nh_cm3 = nh_cm3[::sub]
        temp_k = temp_k[::sub]
        z_zsun = z_zsun[::sub]
        hsml_kpc = hsml_kpc[::sub]
        masses_msun = masses_msun[::sub]
        x_hi = x_hi[::sub]
        if rows is not None:
            rows = rows[::sub]
        if bfield_ug is not None:
            bfield_ug = bfield_ug[::sub]
        if ne_cm3 is not None:
            ne_cm3 = ne_cm3[::sub]
        if sfr_msun_yr is not None:
            sfr_msun_yr = sfr_msun_yr[::sub]
        if dust_msun is not None:
            dust_msun = dust_msun[::sub]
        if elem_abund is not None:
            elem_abund = elem_abund[::sub]
        if coords.shape[0] > max_cells:
            coords = coords[:max_cells]
            vels = vels[:max_cells]
            nh_cm3 = nh_cm3[:max_cells]
            temp_k = temp_k[:max_cells]
            z_zsun = z_zsun[:max_cells]
            hsml_kpc = hsml_kpc[:max_cells]
            masses_msun = masses_msun[:max_cells]
            x_hi = x_hi[:max_cells]
            if rows is not None:
                rows = rows[:max_cells]
            if bfield_ug is not None:
                bfield_ug = bfield_ug[:max_cells]
            if ne_cm3 is not None:
                ne_cm3 = ne_cm3[:max_cells]
            if sfr_msun_yr is not None:
                sfr_msun_yr = sfr_msun_yr[:max_cells]
            if dust_msun is not None:
                dust_msun = dust_msun[:max_cells]
            if elem_abund is not None:
                elem_abund = elem_abund[:max_cells]
        strided_by_budget = True

    n = coords.shape[0]

    # Center & cutout extent
    bbox_span = None
    if bbox is not None and radius_kpc is None:
        center, center_source = bbox_center_pre, "middle of the box"
        bbox_span = bbox_span_pre
    else:
        center = file_center

    coords = _periodic_diff(coords, center, periodic_box)
    r_all = np.linalg.norm(coords, axis=1)
    finite_r = r_all[np.isfinite(r_all)] if n > 0 else r_all
    if not has_box_size:
        # No header box: size from the loaded cells, not the 1000-code-unit fallback.
        header_box_kpc = (
            max(2.0 * float(np.max(finite_r)), MIN_POSITIVE_EXTENT_KPC)
            if finite_r.size > 0
            else 1.0
        )
    r_p95 = float(np.percentile(finite_r, 95.0)) if finite_r.size > 0 else 100.0
    r_p90 = float(np.percentile(finite_r, 90.0)) if finite_r.size > 0 else 0.5 * header_box_kpc

    def estimate_r200(r_min_kpc: Optional[float] = None) -> tuple[Optional[float], bool]:
        total_gas_in_shards = sum(shard_counts[i] for i in active_shard_indices)
        return _estimate_r200c_kpc(
            r_gas_kpc=r_all,
            m_gas_msun=masses_msun,
            gas_stride_scale=max(float(total_gas_in_shards) / float(n), 1.0),
            shards=shards,
            active_shard_indices=active_shard_indices,
            coord_scale=coord_scale,
            mass_scale_msun=mass_scale_msun,
            center=center,
            periodic_box=periodic_box,
            a=a,
            h=h,
            omega_m=omega_m,
            omega_lambda=omega_lambda,
            r_max_kpc=min(max(r_p95, 1.0), 0.5 * header_box_kpc),
            warn=_warn_once,
            r_min_kpc=r_min_kpc,
        )

    full_box = False
    crop_radius_kpc: Optional[float] = None
    if radius_kpc is not None:
        crop_radius_kpc = radius_kpc
        box_size_kpc = header_box_kpc if has_box_size else 2.0 * crop_radius_kpc
        rvir_kpc = max(min(r_p90, crop_radius_kpc * 0.85), MIN_POSITIVE_EXTENT_KPC)
    elif bbox is not None:
        eff_extent = _validate_bbox_extent_kpc(bbox_span)
        crop_radius_kpc = 0.5 * eff_extent
        box_size_kpc = header_box_kpc if has_box_size else eff_extent
        rvir_kpc = max(min(r_p90, eff_extent * 0.35), MIN_POSITIVE_EXTENT_KPC)
    elif cutout_half_kpc is not None and math.isfinite(cutout_half_kpc) and cutout_half_kpc > 0.0:
        box_size_kpc = 2.0 * cutout_half_kpc
        rvir_kpc = max(min(r_p90, cutout_half_kpc * 0.62), MIN_POSITIVE_EXTENT_KPC)
    elif header_box_kpc > 2.2 * (2.0 * max(r_p95, 1.0)):
        # Subhalo cutout or cosmological zoom-in inside a much larger cosmological box.
        # For cosmological zoom-ins (e.g. FIRE-2 m11d), the high-resolution Lagrangian region
        # spans several Mpc (r_p90 ~ 1800 kpc) around a dwarf/MW halo with R200c ~ 100-250 kpc.
        # Estimate spherical-overdensity R200c from gas + PartType1 DM so the L0..L4 ladder
        # tracks the central halo rather than the multi-Mpc zoom-in padding.
        zoom_r200 = None
        if units_info["comoving"] and n >= 100:
            r200_est, used_dm = estimate_r200()
            if r200_est is not None and r200_est >= 10.0:
                if used_dm and r_p90 > 1.8 * r200_est:
                    zoom_r200 = r200_est
                elif (not used_dm) and r_p90 > 600.0 and r200_est < 0.35 * r_p90:
                    zoom_r200 = r200_est
        if zoom_r200 is not None:
            rvir_est = max(zoom_r200, 1.0)
            half_kpc = min(max(1.6 * rvir_est, 20.0), max(r_p95, 1.0), 0.5 * header_box_kpc)
            box_size_kpc = 2.0 * half_kpc
            rvir_kpc = min(rvir_est, half_kpc * 0.65)
        else:
            # Subhalo cutout: anchor L0 half-width to the dense halo extent (1.6 * R_vir,
            # floored by 95th-percentile gas radius and capped at 800 kpc for galaxy/group
            # cutouts) so stray outer gas cells never inflate L0..L4 by 2-3x.
            rvir_est = max(r_p90, 1.0)
            half_cap = max(800.0, 1.8 * rvir_est) if rvir_est > 500.0 else 800.0
            half_lo = min(max(r_p95, 1.0), half_cap)
            half_kpc = min(max(1.6 * rvir_est, half_lo), half_cap)
            box_size_kpc = 2.0 * half_kpc
            rvir_kpc = min(rvir_est, half_kpc * 0.65)
    else:
        box_size_kpc = header_box_kpc
        rvir_kpc = max(r_p90, MIN_POSITIVE_EXTENT_KPC)
        # Uncropped cosmological box: keep the simulation axes, since one galaxy's disk
        # must not set the frame of the whole volume. Isolated runs keep their disk frame.
        full_box = (
            units_info["comoving"] and center_kpc is None and cutout_center is None
            and selected_shards is None and brick_ranges is None
        )
        if full_box and n >= 100:
            # R200c of the halo in the middle; the 90th percentile radius is the size of the box, not of a halo.
            r200_box, _ = estimate_r200(r_min_kpc=10.0)
            if r200_box is not None and r200_box >= 10.0:
                rvir_kpc = r200_box
            else:
                _warn_once(NO_HALO_WARNING)

    if has_lowres_dm and n > 0:
        _check_lowres_dm_contamination(
            shards=shards,
            active_shard_indices=active_shard_indices,
            coord_scale=coord_scale,
            center=center,
            periodic_box=periodic_box,
            rvir_kpc=max(rvir_kpc, MIN_POSITIVE_EXTENT_KPC),
            warn=_warn_once,
        )

    # A whole box has no one halo at its centre.
    halo_cells = (
        _halo_cell_ranges(catalogue, rows, n_gas_file, center, coord_scale, periodic_box, z, _warn_once)
        if rows is not None and not full_box
        else None
    )

    # Subtract systemic velocity using inner galaxy gas
    view_extent_kpc = _resolve_view_extent_kpc(box_size_kpc, crop_radius_kpc)
    r_inner = min(30.0, 0.15 * view_extent_kpc * 0.5)
    if (strided_by_budget or block_sampled) and not full_box:
        # A thinned load must show the object from the same side as the full one.
        in_pos, in_vel, in_mass, in_nh = _inner_gas(
            shards, active_shard_indices, center, r_inner, coord_scale, vel_scale, mass_scale_msun,
            rho_to_cgs, m0_default, periodic_box, a, h,
        )
    else:
        inner_mask = r_all < r_inner
        in_pos, in_vel, in_mass, in_nh = coords[inner_mask], vels[inner_mask], masses_msun[inner_mask], nh_cm3[inner_mask]
    if in_mass.size >= 32:
        v_sys = np.sum(in_vel * in_mass[:, None], axis=0) / max(float(np.sum(in_mass)), 1e-30)
    elif n > 0:
        v_sys = np.sum(vels * masses_msun[:, None], axis=0) / max(float(np.sum(masses_msun)), 1e-30)
    else:
        v_sys = np.zeros(3, dtype=np.float64)
    vels = vels - v_sys

    # Compute disk angular momentum axis Lhat from inner dense gas & rotate into disk frame
    disk_mask = in_nh > 1e-3
    if int(np.count_nonzero(disk_mask)) < 32:
        disk_mask = np.ones(in_mass.size, dtype=bool)
    if full_box:
        xhat, yhat, lhat = build_disk_frame(np.zeros(3))
    elif int(np.count_nonzero(disk_mask)) >= 32:
        l_vec = np.sum(
            in_mass[disk_mask, None] * np.cross(in_pos[disk_mask], in_vel[disk_mask] - v_sys),
            axis=0,
        )
        xhat, yhat, lhat = build_disk_frame(l_vec)
    else:
        # Too few cells for an angular-momentum axis: keep the simulation axes (identity).
        xhat, yhat, lhat = build_disk_frame(np.zeros(3))

    rot_mat = np.vstack([xhat, yhat, lhat])
    coords = coords @ rot_mat.T
    vels = vels @ rot_mat.T
    if bfield_ug is not None:
        bfield_ug = bfield_ug @ rot_mat.T

    # `.cgs-idx` indexes PartType0 gas coordinates only; scan all shards for PartType4/PartType5
    # (which still apply bbox/radius spatial filtering) so stars and black holes residing in
    # non-gas-matching shards are never silently dropped.
    stars = _load_stars_multifile(
        shards=shards,
        a=a,
        h=h,
        coord_scale=coord_scale,
        mass_scale_msun=mass_scale_msun,
        vel_scale=vel_scale,
        center=center,
        v_sys=v_sys,
        rot_mat=rot_mat,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
        max_stars=max_cells,
        bbox=bbox,
        radius_kpc=radius_kpc,
        periodic_box=periodic_box,
        active_shard_indices=None,
        chunk_rows=chunk_rows,
        code_age=star_code_age,
        defer_hsml_path=defer_star_hsml_path,
        warn=_warn_once,
        note=lambda m: units_info["notes"].append(m) if m not in units_info["notes"] else None,
    )

    black_holes = _load_black_holes_multifile(
        shards=shards,
        coord_scale=coord_scale,
        mass_scale_msun=mass_scale_msun,
        vel_scale=vel_scale,
        mdot_scale_msun_yr=mdot_scale_msun_yr,
        egy_scale_erg=egy_scale_erg,
        center=center,
        v_sys=v_sys,
        rot_mat=rot_mat,
        bbox=bbox,
        radius_kpc=radius_kpc,
        periodic_box=periodic_box,
        active_shard_indices=None,
        a=a,
        h=h,
        warn=_warn_once,
    )

    # Particles (coords, vels, bfield, stars, black_holes) are already rotated by `rot_mat` into
    # the local disk frame (L along +z), so the current particle-space basis is I_3 while the
    # pre-rotation simulation-box basis is recorded in `file_to_local_basis` for provenance.
    file_to_local_basis = (
        (float(xhat[0]), float(xhat[1]), float(xhat[2])),
        (float(yhat[0]), float(yhat[1]), float(yhat[2])),
        (float(lhat[0]), float(lhat[1]), float(lhat[2])),
    )
    cosmology = (
        _flat_cosmology_tuple(h, omega_m, omega_lambda)
        if units_info["comoving"] and units_info["h_from_header"]
        else None
    )
    periodic_full_box = bool(full_box and periodic_box > 0.0)
    meta = {
        "num_cells": n,
        "redshift": z,
        "box_size_kpc": box_size_kpc,
        "crop_radius_kpc": crop_radius_kpc,
        "view_extent_kpc": view_extent_kpc,
        "center_kpc": (float(center[0]), float(center[1]), float(center[2])),
        "rvir_kpc": max(rvir_kpc, MIN_POSITIVE_EXTENT_KPC),
        "code_type": code_type,
        # Uncropped cosmological box in the file axes, wrapped onto [-L/2, L/2) about `center`.
        "periodic": periodic_full_box,
        "periodic_origin_kpc": (-0.5 * box_size_kpc,) * 3 if periodic_full_box else None,
        "xhat": (1.0, 0.0, 0.0),
        "yhat": (0.0, 1.0, 0.0),
        "lhat": (0.0, 0.0, 1.0),
        "cosmology": cosmology,
        "vsys_kms": (0.0, 0.0, 0.0),
        "file_to_local_basis": file_to_local_basis,
        # Box-frame systemic velocity already subtracted from the cells; not written to CGS1.
        "v_sys_box_kms": (float(v_sys[0]), float(v_sys[1]), float(v_sys[2])),
        "gas_kernel": gas_kernel,
    }
    arrays = {
        "x_kpc": np.ascontiguousarray(coords[:, 0], dtype="<f4"),
        "y_kpc": np.ascontiguousarray(coords[:, 1], dtype="<f4"),
        "z_kpc": np.ascontiguousarray(coords[:, 2], dtype="<f4"),
        "vx_kms": np.ascontiguousarray(vels[:, 0], dtype="<f4"),
        "vy_kms": np.ascontiguousarray(vels[:, 1], dtype="<f4"),
        "vz_kms": np.ascontiguousarray(vels[:, 2], dtype="<f4"),
        "nh_cm3": np.ascontiguousarray(nh_cm3, dtype="<f4"),
        "temp_k": np.ascontiguousarray(temp_k, dtype="<f4"),
        "z_zsun": np.ascontiguousarray(z_zsun, dtype="<f4"),
        "hsml_kpc": np.ascontiguousarray(hsml_kpc, dtype="<f4"),
        "mass_msun": np.ascontiguousarray(masses_msun, dtype="<f4"),
        "x_hi": np.ascontiguousarray(x_hi, dtype="<f4"),
    }
    if bfield_ug is not None:
        arrays["bx_ug"] = np.ascontiguousarray(bfield_ug[:, 0], dtype="<f4")
        arrays["by_ug"] = np.ascontiguousarray(bfield_ug[:, 1], dtype="<f4")
        arrays["bz_ug"] = np.ascontiguousarray(bfield_ug[:, 2], dtype="<f4")
    if ne_cm3 is not None:
        arrays["ne_cm3"] = np.ascontiguousarray(ne_cm3, dtype="<f4")
    if sfr_msun_yr is not None:
        arrays["sfr_msun_yr"] = np.ascontiguousarray(sfr_msun_yr, dtype="<f4")
    if dust_msun is not None:
        arrays["dust_msun"] = np.ascontiguousarray(dust_msun, dtype="<f4")
    if elem_abund is not None:
        for j_el, key_el in enumerate(CGS1_ELEMENT_KEYS):
            arrays[key_el] = np.ascontiguousarray(elem_abund[:, j_el], dtype="<f4")
        arrays["elem_h_frac"] = np.ascontiguousarray(elem_abund[:, 7], dtype="<f4")
    if black_holes is not None:
        arrays["_black_holes"] = black_holes

    achieved_stride = None
    extensive_rescaled = False
    if (strided_by_budget or block_sampled) and n > 0:
        denom_cells = accepted_before_budget if has_spatial_filter else n_total
        achieved_stride = max(float(denom_cells) / float(n), 1.0)
        if block_sampled:
            # Blocks cover patches of the volume, so a global factor would be wrong inside them.
            _warn_once(
                f"NOT RESCALED: contiguous block sampling used on chunked dataset (sampling=blocks, "
                f"stride_factor={achieved_stride:.2f}x); maps cover patches of the volume only and "
                f"masses, SFR and dust are those of the loaded subset. Load without a cell budget "
                f"for physical totals"
            )
        else:
            extensive_rescaled = _rescale_extensive(arrays, achieved_stride)
            if extensive_rescaled and gas_kernel is not None:
                gas_kernel["sampling_factor"] = achieved_stride
            _warn_once(_stride_rescale_warning(achieved_stride))

    stats = {
        "center_source": center_source,
        "shards_total": int(shards_total),
        "shards_read": int(shards_read),
        "shards_skipped": int(max(0, shards_total - shards_read)),
        "raw_cells_scanned": int(raw_cells_scanned),
        "cells_loaded": int(n),
        "cropped_by_radius": bool(cropped_by_radius),
        "strided_by_budget": bool(strided_by_budget),
        "stride_factor": achieved_stride,
        # "blocks": contiguous-block sample of a gzip-chunked file (patchy); "stride": every k-th row.
        "sampling": "blocks" if block_sampled else ("stride" if strided_by_budget else "full"),
        # True when mass, SFR and dust were multiplied by stride_factor (never for "blocks").
        "extensive_rescaled": extensive_rescaled,
        # Stars are thinned on their own: "stride" (mass and light rescaled) or "blocks" (not).
        "star_stride_factor": None if stars is None else stars.get("stride_factor"),
        "star_sampling": None if stars is None else stars.get("sampling"),
        "elapsed_ms": round((time.perf_counter() - t_start) * 1000.0, 3),
        "comoving": bool(units_info["comoving"]),
        # Header cosmology for z(s), dX and the Hubble flow (also encoded in the CGS1 v4 trailer).
        "hubble": float(h) if units_info["h_from_header"] else None,
        "omega_m": None if omega_m is None else float(omega_m),
        "omega_lambda": None if omega_lambda is None else float(omega_lambda),
        "unit_warnings": list(units_info["warnings"]),
        "unit_notes": list(units_info["notes"]),
        "halo_cells": halo_cells,
        "star_hsml_deferred": bool(stars is not None and stars.get("hsml_deferred")),
    }
    return meta, arrays, stars, stats


def _parse_enzo_initial_time(path: str) -> Optional[float]:
    try:
        with open(path, "rb") as f:
            raw = f.read(65536)
    except OSError:
        return None
    for line in raw.decode("utf-8", errors="ignore").splitlines():
        m = re.match(r"^\s*InitialTime\s*=\s*(\S+)", line)
        if m:
            try:
                val = float(m.group(1))
                if val == val and abs(val) != float("inf"):
                    return val
            except ValueError:
                return None
    return None


def _enzo_output_sort_key(path: str) -> tuple[int, int, str]:
    name = os.path.basename(path)
    m = re.fullmatch(r"(DD|RD)(\d+)", name)
    if m:
        rank = 2 if m.group(1) == "DD" else 1
        return (rank, int(m.group(2)), name)
    m_tail = re.search(r"(\d+)$", name)
    return (0, int(m_tail.group(1)) if m_tail else 0, name)


def _find_amr_output(path: str) -> Optional[str]:
    """yt-loadable file of a native RAMSES or Enzo output, else None.

    Mirrors `detect_amr_output` in crates/cgs-core/src/io/multifile.rs.
    """

    def is_ramses_info(p: str) -> bool:
        # info_00080.txt only; info_rt_00080.txt or info_notes.txt are not RAMSES headers.
        return os.path.isfile(p) and re.fullmatch(r"info_\d+\.txt", os.path.basename(p)) is not None

    def enzo_param(p: str) -> Optional[str]:
        if p.endswith(".hierarchy"):
            param = p[: -len(".hierarchy")]
            return param if os.path.isfile(param) else None
        return p if os.path.isfile(p) and os.path.isfile(p + ".hierarchy") else None

    if os.path.isdir(path):
        entries = sorted(os.path.join(path, name) for name in os.listdir(path))
        for p in entries:
            if is_ramses_info(p):
                return p
        candidates = [
            found
            for p in entries
            if not p.endswith(".hierarchy")
            for found in (enzo_param(p),)
            if found
        ]
        if not candidates:
            return None
        if len(candidates) == 1:
            return candidates[0]
        times = [_parse_enzo_initial_time(p) for p in candidates]
        if all(t is not None for t in times):
            return max(
                zip(candidates, times),
                key=lambda item: (item[1], _enzo_output_sort_key(item[0])),
            )[0]
        return max(candidates, key=_enzo_output_sort_key)
    if is_ramses_info(path):
        return path
    return enzo_param(path)


def _find_yt_output(path: str) -> Optional[str]:
    """Path to hand to `yt.load`, or None when the native HDF5/NPZ reader should open it.

    RAMSES/Enzo outputs resolve as in `_find_amr_output`. Everything the native reader cannot
    read goes to yt: HDF5 files without a `PartType0` group (FLASH, GAMER, Cholla, ytdata, ...),
    files without an HDF5/NPZ extension (Gadget binary, Tipsy, FLASH `*_chk_*`), and directories
    with no HDF5 shards (AMReX plotfiles). Mirrors the yt fallback in
    `resolve_snapshot_shards` (crates/cgs-core/src/io/multifile.rs).
    """
    amr = _find_amr_output(path)
    if amr:
        return amr
    if os.path.isdir(path):
        athena = _latest_athena_dump(path)
        if athena:
            return athena
    if path.lower().endswith((".npz", ".npy")):
        return None
    probe = path
    if os.path.isdir(path):
        shards, _ = discover_hdf5_shards(path)
        if not shards:
            return path
        probe = shards[0]
    if _athena_root_attrs(probe) is not None:
        return probe  # Athena++ under any name; the bridge opens it with AthenaPPDataset
    if not probe.lower().endswith((".hdf5", ".h5")):
        return probe
    try:
        with _open_h5(probe) as f:
            # A Gadget-family shard can hold no gas (no PartType0) while other shards do; its
            # Header still carries NumPart_*, so the set stays on the native multi-file reader.
            header = f.get("Header")
            native = "PartType0" in f or (
                header is not None and any(k in header.attrs for k in ("NumPart_Total", "NumPart_ThisFile"))
            )
            return None if native else probe
    except Exception:
        return None  # let the native reader report the HDF5 error


# CGS1 code_type ids (SimFormat in crates/cgs-core/src/snapshot.rs).
YT_GENERIC_CODE_TYPE = 11


def _amr_code_type_from_yt_dataset(ds) -> int:
    """Map a yt dataset's `dataset_type` to a CGS1 code_type_id.

    6=RAMSES, 10=Enzo, 5=Athena++, 11=any other code read through yt.
    """
    dtype = str(getattr(ds, "dataset_type", "") or "").lower()
    if dtype.startswith("ramses"):
        return 6
    if dtype.startswith("enzo") and not dtype.startswith("enzo_e"):  # Enzo-E is a separate code
        return 10
    if not dtype and "enzo" in getattr(ds, "fluid_types", ()):
        return 10
    if dtype.startswith("athena_pp"):
        return 5
    return YT_GENERIC_CODE_TYPE


# Athena++ (.athdf) ------------------------------------------------------------------------------
# .athdf files store code units only, no boundary conditions and no thermodynamics. These are
# taken from `--athena-units FILE`, else `athena_units.json` next to the dump, else (gamma and
# periodicity only) the single `athinput.*` file in the same directory.
ATHENA_UNITS_FILE = "athena_units.json"
ATHENA_UNIT_KEYS = ("length_unit", "mass_unit", "time_unit")
# Coordinates values Athena++ writes for Cartesian meshes (Minkowski is flat-space GR Cartesian).
ATHENA_CARTESIAN = ("cartesian", "minkowski")


def _athena_root_attrs(path: str) -> Optional[dict]:
    """Root attributes of an Athena++ .athdf file (any extension), else None."""
    if not os.path.isfile(path):
        return None
    try:
        import h5py

        try:
            with _open_h5(path) as f:
                attrs = dict(f.attrs)
        except OSError:
            # Already open in this process (e.g. by yt) with HDF5 file locking on.
            with h5py.File(path, "r") as f:
                attrs = dict(f.attrs)
    except Exception:
        return None
    return attrs if ATHENA_ROOT_ATTRS <= set(attrs) else None


def _parse_athinput(path: str) -> dict:
    """`<mesh>` boundary flags and `<hydro>` gamma from an Athena++ athinput file."""
    block, out = "", {}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.split("#", 1)[0].strip()
            if line.startswith("<") and line.endswith(">"):
                block = line[1:-1].strip()
            elif "=" in line:
                key, val = (t.strip() for t in line.split("=", 1))
                out[f"{block}/{key}"] = val
    res: dict[str, Any] = {}
    bcs = [(out.get(f"mesh/ix{d}_bc"), out.get(f"mesh/ox{d}_bc")) for d in (1, 2, 3)]
    if all(ix and ox for ix, ox in bcs):
        res["periodicity"] = [ix == "periodic" and ox == "periodic" for ix, ox in bcs]
    for key in ("gamma", "iso_sound_speed"):
        if f"hydro/{key}" in out:
            res[key] = float(out[f"hydro/{key}"])
    return res


def _athena_unit(value) -> tuple[float, str]:
    """`[1.0, "kpc"]` or `"1 kpc"` -> (1.0, "kpc")."""
    if isinstance(value, str):
        num, _, unit = value.strip().partition(" ")
        value = (num, unit.strip())
    try:
        num, unit = value
        num = float(num)
    except (TypeError, ValueError):
        raise ValueError(f"Athena++ unit must be [number, unit name], got {value!r}") from None
    if not (math.isfinite(num) and num > 0.0) or not unit:
        raise ValueError(f"Athena++ unit must be a positive number and a unit name, got {value!r}")
    return num, str(unit)


def _athena_options(
    path: str, units_file: Optional[str] = None, preset: Optional[str] = None
) -> dict:
    """Units, mu, gamma, X_H and periodicity for an Athena++ dump, with where each came from."""
    folder = os.path.dirname(os.path.abspath(path))
    real_folder = os.path.realpath(folder)
    opts: dict[str, Any] = {}
    src: dict[str, str] = {}
    inputs = sorted(n for n in os.listdir(folder) if n.startswith("athinput"))
    if len(inputs) == 1:
        inp_path = os.path.join(folder, inputs[0])
        _ensure_entry_inside_dir(real_folder, inp_path)
        for k, v in _parse_athinput(inp_path).items():
            opts[k], src[k] = v, inputs[0]

    side = units_file or os.path.join(folder, ATHENA_UNITS_FILE)
    if units_file is None:
        _ensure_entry_inside_dir(real_folder, side)
    else:
        _ensure_entry_inside_dir(os.path.realpath(os.path.dirname(os.path.abspath(units_file))), units_file)

    has_sidecar = bool(units_file or os.path.isfile(side))
    calibration_origin: Optional[str] = None
    x_h: Optional[float] = None
    units_override: Optional[dict[str, tuple[float, str]]] = None

    if has_sidecar:
        if _athena_units_mod is not None:
            side_allowed_root = real_folder if units_file is None else None
            loaded = _athena_units_mod.load_athena_units_file(
                side, preset=preset, allowed_root=side_allowed_root
            )
            units_override = dict(loaded["units_override"])
            for k, v in units_override.items():
                opts[k], src[k] = v, loaded["source"]
            for k, v in loaded["parameters"].items():
                opts[k], src[k] = v, loaded["source"]
            if loaded.get("X_H") is not None:
                x_h = float(loaded["X_H"])
                src["X_H"] = loaded["source"]
            calibration_origin = loaded.get("calibration_origin")
        else:
            if preset is not None:
                raise RuntimeError("athena_units helper module is required for --athena-preset")
            with open(side, encoding="utf-8") as fh:
                user = json.load(fh)
            unknown = set(user) - {*ATHENA_UNIT_KEYS, "mu", "gamma", "iso_sound_speed", "periodicity"}
            if unknown:
                raise ValueError(f"{os.path.basename(side)}: unknown keys {sorted(unknown)}")
            for k, v in user.items():
                opts[k], src[k] = v, os.path.basename(side)
    elif preset is not None:
        if _athena_units_mod is None:
            raise RuntimeError("athena_units helper module is required for --athena-preset")
        loaded = _athena_units_mod.load_athena_preset(preset)
        units_override = dict(loaded["units_override"])
        preset_src = f"preset:{preset}"
        for k, v in units_override.items():
            opts[k], src[k] = v, preset_src
        for k, v in loaded["parameters"].items():
            if k not in opts or k == "mu":
                opts[k], src[k] = v, preset_src
        if loaded.get("X_H") is not None:
            x_h = float(loaded["X_H"])
            src["X_H"] = preset_src
        calibration_origin = loaded.get("calibration_origin")

    missing = [k for k in ATHENA_UNIT_KEYS if k not in opts]
    if missing:
        raise ValueError(
            f"{os.path.basename(path)} is an Athena++ dump in code units and no {', '.join(missing)} "
            f"was given. Write {ATHENA_UNITS_FILE} next to it (or pass --athena-units FILE or "
            '--athena-preset NAME), e.g. {"length_unit": [1, "kpc"], "mass_unit": [1e6, "Msun"], '
            '"time_unit": [1, "Myr"]} (optional: mu, gamma, X_H, iso_sound_speed, periodicity)'
        )
    out: dict[str, Any] = {
        "units_override": units_override or {k: _athena_unit(opts[k]) for k in ATHENA_UNIT_KEYS},
        "parameters": {},
        "sources": src,
        "x_h": x_h,
        "calibration_origin": calibration_origin,
    }
    per = opts.get("periodicity")
    if per is None:
        per, src["periodicity"] = [False, False, False], "default (not periodic)"
    # Strict bools: bool("false") is True, so a quoted value would silently wrap the box.
    if not (isinstance(per, (list, tuple)) and len(per) == 3 and all(isinstance(p, bool) for p in per)):
        raise ValueError(f"periodicity needs 3 booleans, got {per!r}")
    out["parameters"]["periodicity"] = tuple(per)
    for k in ("mu", "gamma", "iso_sound_speed"):
        if k in opts:
            if isinstance(opts[k], bool):
                raise ValueError(f"Athena++ {k} must be positive, got {opts[k]!r}")
            val = float(opts[k])
            if not (math.isfinite(val) and val > 0.0):
                raise ValueError(f"Athena++ {k} must be positive, got {opts[k]!r}")
            out["parameters"][k] = val
    return out


def _latest_athena_dump(folder: str) -> Optional[str]:
    """Latest Athena++ dump (by Time, then NumCycles) among the .athdf files of a directory."""
    real_folder = os.path.realpath(folder)
    best = None
    for name in os.listdir(folder):
        if not name.lower().endswith(".athdf"):
            continue
        p = os.path.join(folder, name)
        _ensure_entry_inside_dir(real_folder, p)
        attrs = _athena_root_attrs(p)
        if attrs is not None:
            t_val = _attr_float(attrs, "Time", 0.0)
            cyc_val = _attr_float(attrs, "NumCycles", 0.0)
            key = (0.0 if t_val is None else t_val, 0 if cyc_val is None else int(cyc_val), name)
            best = max(best, (key, p)) if best else (key, p)
    return best[1] if best else None


def _open_athena_pp(
    path: str, attrs: dict, units_file: Optional[str], preset: Optional[str] = None
):
    """Open an Athena++ dump with explicit units; return (ds, notes, x_h)."""
    coords = _attr_str(attrs.get("Coordinates", b"")).lower()
    if coords not in ATHENA_CARTESIAN:
        raise ValueError(
            f"{os.path.basename(path)} uses Athena++ {coords or 'unknown'} coordinates; "
            "only cartesian and minkowski meshes are supported"
        )
    opts = _athena_options(path, units_file, preset=preset)
    from yt.frontends.athena_pp.api import AthenaPPDataset

    # Built directly, not through yt.load, so upper-case or renamed files open too (yt only
    # recognises a lower-case .athdf suffix). yt's default "gaussian" magnetic normalisation is
    # right here: Athena++ uses mu_0 = 1 with P* = P + B^2/2 (Stone et al. 2020, ApJS 249, 4,
    # Sec. 3.1), so B_G = sqrt(4 pi P_unit) B_code.
    ds = AthenaPPDataset(path, units_override=opts["units_override"], parameters=opts["parameters"])
    src = opts["sources"]
    iso = opts["parameters"].get("iso_sound_speed")
    iso_note = []
    if iso is not None and ("gas", "temperature") not in ds.derived_field_list:
        # Isothermal EOS P = rho c_s^2 (no pressure in the dump), so T = mu m_H c_s^2 / k_B.
        from yt.units import kboltz, mh

        t_iso = (ds.mu * mh * ds.quan(iso, "code_velocity") ** 2 / kboltz).to("K")
        ds.add_field(
            ("gas", "temperature"),
            function=lambda field, data: data["index", "ones"] * t_iso,
            sampling_type="cell",
            units="K",
            force_override=True,
        )
        iso_note = [f"Athena++ isothermal: c_s {iso:g} code units ({src['iso_sound_speed']}), T {float(t_iso):.4g} K"]
    units = ", ".join(f"{k.split('_')[0]} {v[0]:g} {v[1]}" for k, v in opts["units_override"].items())
    per = "".join(ax for ax, p in zip("xyz", ds.periodicity) if p) or "none"
    x_h = opts.get("x_h")
    notes = [
        f"Athena++ code units: {units} ({src['length_unit']})",
        f"Athena++ periodic axes: {per} ({src['periodicity']})",
        f"Athena++ mu {float(ds.mu):.4g} ({src.get('mu', 'yt default')}), "
        f"gamma {float(ds.gamma):.4g} ({src.get('gamma', 'yt default')})",
    ] + iso_note
    if x_h is not None:
        notes.append(f"Athena++ X_H {x_h:.4g} ({src.get('X_H', 'HaloSight default')})")
    if opts.get("calibration_origin"):
        notes.append(f"Athena++ calibration: {opts['calibration_origin']}")
    return ds, notes, x_h


def _load_athena_pp(path: str, attrs: dict, units_file: Optional[str]):
    """Open an Athena++ dump with explicit units; return (ds, notes for unit_warnings)."""
    ds, notes, _ = _open_athena_pp(path, attrs, units_file)
    return ds, notes


def load_amr_via_yt(
    path: str,
    athena_units: Optional[str] = None,
    athena_preset: Optional[str] = None,
    **kwargs,
) -> tuple[dict, dict, None, dict]:
    """Open any 3D Cartesian output yt reads and return its gas as CGS1.

    Grid and AMR codes give their leaf cells; particle codes give their SPH gas particles.
    Athena++ dumps need explicit units (`_athena_options`).
    """
    try:
        import yt
    except ImportError as exc:
        raise RuntimeError(
            f"{path} is not an HDF5 Gadget/AREPO/GIZMO/SWIFT, NPZ, FITS or CGS1 file; "
            "other simulation formats open through yt (pip install yt)"
        ) from exc
    from yt.utilities.exceptions import YTAmbiguousDataType, YTUnidentifiedDataType

    yt.set_log_level(40)
    athena = _athena_root_attrs(path)
    notes: list[str] = []
    athena_x_h: Optional[float] = None
    try:
        if athena is not None:
            ds, notes, athena_x_h = _open_athena_pp(path, athena, athena_units, preset=athena_preset)
        else:
            ds = yt.load(path)
            if str(getattr(ds, "dataset_type", "")).startswith("athena_pp"):
                # Root attributes unreadable, so yt would load it in its cgs default units.
                raise ValueError(f"cannot read the Athena++ root attributes of {path}; refusing cgs code units")
    except YTUnidentifiedDataType as exc:
        raise ValueError(f"yt {yt.__version__} does not recognise {path} as a format it can read") from exc
    except YTAmbiguousDataType as exc:
        raise ValueError(f"yt {yt.__version__} matches {path} to more than one format: {exc}") from exc
    _ = ds.index  # instantiate index first so EnzoDataset populates dataset_type
    dtype = str(getattr(ds, "dataset_type", "unknown") or "unknown")
    reader = f"yt {yt.__version__} ({dtype})"
    if int(getattr(ds, "dimensionality", 3)) != 3:
        raise ValueError(f"{reader} opened {path} as {ds.dimensionality}D data; the 3D view, maps and spectra need 3D")
    geometry = str(getattr(ds.geometry, "value", ds.geometry))
    if geometry != "cartesian":
        raise ValueError(f"{reader} opened {path} with {geometry} geometry; only Cartesian data is supported")

    from yt.geometry.particle_geometry_handler import ParticleIndex

    ptype = None
    if isinstance(ds.index, ParticleIndex):
        sph = tuple(getattr(ds, "_sph_ptypes", ()) or ())
        if not sph:
            ptypes_raw = tuple(getattr(ds, "particle_types_raw", ()) or ())
            ptypes_str = ", ".join(map(str, ptypes_raw)) if ptypes_raw else "none"
            raise ValueError(
                f"{reader} found no SPH gas particles in {path} (particle types: "
                f"{ptypes_str}); gas needs density and smoothing length"
            )
        ptype = sph[0]
    elif ("gas", "density") not in (getattr(ds, "derived_field_list", ()) or ()):
        disk_fields = list(getattr(ds, "field_list", ()) or ())[:12]
        on_disk = ", ".join(f"{t}/{n}" for t, n in disk_fields) if disk_fields else "none"
        raise ValueError(f"{reader} found no gas density in {path} (fields on disk: {on_disk})")
    if athena_x_h is not None and "x_h" not in kwargs:
        kwargs["x_h"] = athena_x_h
    meta, arrays, stars, stats = amr_cells_from_yt(
        ds, _amr_code_type_from_yt_dataset(ds), ptype=ptype, **kwargs
    )
    stats["reader"] = reader
    stats["unit_warnings"] = notes + stats.get("unit_warnings", [])
    return meta, arrays, stars, stats


def _yt_periodic_bbox_boxes(bbox, left_kpc, right_kpc, domain_kpc, per):
    """Decompose a raw-domain `bbox` into yt `ds.box` intervals + periodic center/span.

    Splits periodic axes crossing a box seam or with `xmin > xmax` into sub-intervals inside
    `[domain_left_edge, domain_right_edge]` so `ds.box` neither crashes nor clips negative coords.
    """
    import itertools
    import numpy as np

    if len(bbox) != 6:
        raise ValueError(
            f"Invalid bbox: expected 6 coordinates (xmin,ymin,zmin,xmax,ymax,zmax), got {len(bbox)}"
        )
    lo = np.asarray(bbox[:3], dtype=np.float64)
    hi = np.asarray(bbox[3:], dtype=np.float64)
    if lo.shape != (3,) or hi.shape != (3,) or not (np.all(np.isfinite(lo)) and np.all(np.isfinite(hi))):
        raise ValueError("Invalid bbox: coordinates must be finite")

    axis_intervals: list[list[tuple[float, float]]] = []
    bbox_center = np.zeros(3, dtype=np.float64)
    span = np.zeros(3, dtype=np.float64)
    for ax in range(3):
        a = float(lo[ax])
        b = float(hi[ax])
        if not bool(per[ax]):
            if a > b:
                raise ValueError(f"Invalid non-periodic bbox on axis {ax}: min ({a}) > max ({b})")
            axis_span = b - a
            span[ax] = axis_span
            bbox_center[ax] = 0.5 * (a + b)
            axis_intervals.append([(a, b)])
            continue

        L = float(domain_kpc[ax])
        dom_lo = float(left_kpc[ax])
        dom_hi = float(right_kpc[ax])
        if not math.isfinite(L) or L <= 0.0:
            if a > b:
                raise ValueError(f"Invalid bbox on axis {ax}: min ({a}) > max ({b})")
            span[ax] = b - a
            bbox_center[ax] = 0.5 * (a + b)
            axis_intervals.append([(a, b)])
            continue

        if a > b:
            axis_span = float((b - a) % L)
            u0 = dom_lo + float((a - dom_lo) % L)
        else:
            axis_span = b - a
            u0 = a
        span[ax] = axis_span
        bbox_center[ax] = dom_lo + float((u0 - dom_lo + 0.5 * axis_span) % L)
        if axis_span >= L:
            axis_intervals.append([(dom_lo, dom_hi)])
        elif axis_span <= 0.0:
            axis_intervals.append([(u0, u0)])
        else:
            k = math.floor((u0 - dom_lo) / L)
            s0 = u0 - k * L
            s1 = s0 + axis_span
            if s1 <= dom_hi:
                axis_intervals.append([(s0, s1)])
            else:
                axis_intervals.append([(s0, dom_hi), (dom_lo, dom_lo + (s1 - dom_hi))])

    boxes: list[tuple[list[float], list[float]]] = []
    for ix, iy, iz in itertools.product(*axis_intervals):
        boxes.append(([ix[0], iy[0], iz[0]], [ix[1], iy[1], iz[1]]))
    return boxes, bbox_center, span


def amr_cells_from_yt(
    ds,
    code_type: int,
    max_cells: Optional[int] = None,
    bbox: Optional[tuple[float, float, float, float, float, float]] = None,
    center_kpc: Optional[tuple[float, float, float]] = None,
    radius_kpc: Optional[float] = None,
    ptype: Optional[str] = None,
    x_h: Optional[float] = None,
    max_payload_bytes: Optional[int] = None,
) -> tuple[dict, dict, None, dict]:
    """Leaf cells of a yt grid dataset, or the `ptype` SPH particles of a yt particle dataset,
    in the same units and conventions as the HDF5 path."""
    import numpy as np

    max_cells = _validate_max_cells(max_cells)
    radius_kpc = _validate_radius_kpc(radius_kpc)
    center_kpc = _validate_center_kpc(center_kpc)
    t0 = time.perf_counter()
    per = np.asarray(ds.periodicity, dtype=bool)
    domain_kpc = ds.domain_width.to("kpc").d
    left_kpc = ds.domain_left_edge.to("kpc").d
    right_kpc = ds.domain_right_edge.to("kpc").d
    has_radius = radius_kpc is not None

    bbox_center = None
    bbox_span = None
    box_region = None
    if bbox is not None:
        boxes, bbox_center, bbox_span = _yt_periodic_bbox_boxes(
            bbox, left_kpc, right_kpc, domain_kpc, per
        )
        _validate_bbox_extent_kpc(bbox_span)
        yt_boxes = [
            ds.box(
                ds.arr(le, "kpc").to("code_length"),
                ds.arr(re_, "kpc").to("code_length"),
            )
            for le, re_ in boxes
        ]
        box_region = yt_boxes[0] if len(yt_boxes) == 1 else ds.union(yt_boxes)

    if center_kpc is not None:
        center, center_source = np.asarray(center_kpc, dtype=np.float64), "typed"
    elif bbox_center is not None:
        center, center_source = bbox_center, "middle of the box"
    elif ptype is None and getattr(ds, "cosmological_simulation", False):
        # The middle of a cosmological box is empty more often than not; whole box and crops share one centre.
        center = ds.find_max(("gas", "density"))[1].to("kpc").d.astype(np.float64)
        center_source = "densest gas"
    elif has_radius and ptype is not None and not np.any(per):
        # An isolated SPH run can sit anywhere in its domain: crop around the centre of its full load.
        center = np.asarray(amr_cells_from_yt(ds, code_type, 1_000_000, ptype=ptype, x_h=x_h)[0]["center_kpc"])
        center_source = "densest gas"
    else:
        center, center_source = ds.domain_center.to("kpc").d.astype(np.float64), "middle of the box"

    # For SPH particles yt's sphere and box keep every particle whose kernel overlaps the region.
    crop_radius_kpc: Optional[float] = None
    domain_max_kpc = float(np.max(domain_kpc))
    if has_radius:
        region = ds.sphere(
            ds.arr(center, "kpc").to("code_length"),
            ds.quan(radius_kpc, "kpc").to("code_length"),
        )
        if box_region is not None:
            region = ds.intersection([region, box_region])
        crop_radius_kpc = radius_kpc
        box_size_kpc = domain_max_kpc if domain_max_kpc > 0.0 else 2.0 * crop_radius_kpc
    elif box_region is not None:
        region = box_region
        eff_extent = _validate_bbox_extent_kpc(bbox_span)
        crop_radius_kpc = 0.5 * eff_extent
        box_size_kpc = domain_max_kpc if domain_max_kpc > 0.0 else eff_extent
    else:
        region = ds.all_data()
        box_size_kpc = domain_max_kpc

    # Bounded RAM: count cells from the index, then read each io chunk once and keep only every
    # step-th cell. yt drops a chunk's field data (and derived-field inputs) when the chunk ends.
    ones = ("index", "ones") if ptype is None else (ptype, "particle_ones")
    n_raw = sum(int(chunk[ones].size) for chunk in region.chunks([], "io"))
    if n_raw == 0:
        raise ValueError("yt dataset has no gas cells in the requested region")
    step = max(1, -(-n_raw // max_cells)) if max_cells else 1

    specs = {
        "density": ("g/cm**3", None),
        "x": ("kpc", None),
        "y": ("kpc", None),
        "z": ("kpc", None),
        "velocity_x": ("km/s", 0.0),
        "velocity_y": ("km/s", 0.0),
        "velocity_z": ("km/s", 0.0),
        "temperature": ("K", None),
        # Same solar scale and 0.3 Zsun default as the HDF5 path.
        "metallicity": ("dimensionless", 0.3 * Z_SOLAR),
        "cell_volume": ("kpc**3", None),
        "mass": ("Msun", None),
    }
    if ptype is None:
        names = {k: ("gas", k) for k in specs}
    else:
        # SPH particles: the kernel support radius replaces the cell volume.
        specs["cell_volume"] = ("kpc", None)
        names = {k: (ptype, k) for k in specs}
        names.update({ax: (ptype, f"particle_position_{ax}") for ax in "xyz"})
        names.update({f"velocity_{ax}": (ptype, f"particle_velocity_{ax}") for ax in "xyz"})
        names["mass"] = (ptype, "particle_mass")
        names["cell_volume"] = (ptype, "smoothing_length")
    fields = set(getattr(ds, "derived_field_list", ()) or ())
    mu_note = []
    if ptype is None and ("gas", "temperature") not in fields and {("gas", "pressure"), ("gas", "density")} <= fields:
        # yt gives a Cholla file without `mu` its pressure but no temperature
        from yt.units import kboltz, mh

        # fully ionized H and He, as for internal energies without ElectronAbundance in the HDF5 path
        xh = XH_DEFAULT if x_h is None else float(x_h)
        mu = 4.0 / (1.0 + 3.0 * xh + 4.0 * xh * 1.16)
        ds.add_field(
            ("gas", "temperature"),
            function=lambda field, data: mu * mh * data["gas", "pressure"] / data["gas", "density"] / kboltz,
            sampling_type="cell",
            units="K",
        )
        fields.add(("gas", "temperature"))
        mu_note = [f"Temperature from pressure and density with an assumed mean molecular weight {mu:.3f}"]
    missing = [names[k] for k, (_, d) in specs.items() if d is None and names[k] not in fields]
    if missing:
        hint = ""
        if code_type == 5 and names["temperature"] in missing:
            hint = ". For an isothermal Athena++ run, keep its athinput file with iso_sound_speed next to it"
        raise ValueError(f"yt dataset has no {', '.join('/'.join(f) for f in missing)} field{hint}")
    present = {k for k in specs if names[k] in fields}
    defaulted = [(k, d) for k, (_, d) in specs.items() if k not in present]
    # Preserve native neutral-hydrogen field when the dataset carries one (otherwise x_hi stays 0
    # and cgs-core computes H I from its CLOUDY table, matching the HDF5 path).
    hi_mode = None
    hi_candidates = (
        (("gas", "H_p0_number_density"), ("stream", "H_p0_number_density"))
        if ptype is None
        else ((ptype, "H_p0_number_density"),)
    )
    hi_frac_candidates = (
        (("gas", "H_p0_fraction"), ("stream", "H_p0_fraction"))
        if ptype is None
        else ((ptype, "H_p0_fraction"),)
    )
    hi_field = next((f for f in hi_candidates if f in fields), None)
    if hi_field is not None:
        hi_mode = "number_density"
        specs["hi_raw"] = ("1/cm**3", None)
        names["hi_raw"] = hi_field
        present.add("hi_raw")
    else:
        hi_field = next((f for f in hi_frac_candidates if f in fields), None)
        if hi_field is not None:
            hi_mode = "fraction"
            specs["hi_raw"] = ("dimensionless", None)
            names["hi_raw"] = hi_field
            present.add("hi_raw")
    # Cell-centred B in uG for Athena++ (code_type 5) and RAMSES MHD (code_type 6).
    bfield = code_type in (5, 6) and ptype is None and all(("gas", f"magnetic_field_{ax}") in fields for ax in "xyz")
    if bfield:
        for ax in "xyz":
            specs[f"magnetic_field_{ax}"] = ("uG", None)
            names[f"magnetic_field_{ax}"] = ("gas", f"magnetic_field_{ax}")
            present.add(f"magnetic_field_{ax}")
    if step == 1:
        what = "This region" if (has_radius or bbox is not None) else "This file"
        _refuse_oversized_load(n_raw, 12 + 3 * bfield, 0, max_payload_bytes, what)
    parts: dict[str, list] = {k: [] for k in specs}
    seen = 0
    for chunk in region.chunks([], "io"):
        m = int(chunk[ones].size)
        sel = slice((-seen) % step, m, step)  # global stride across chunks
        seen += m
        _report_progress(seen, n_raw)
        k_sel = len(range(m)[sel])
        if k_sel == 0:
            continue
        for name, (units, default) in specs.items():
            if name in present:
                parts[name].append(np.asarray(chunk[names[name]].to(units).d[sel], dtype=np.float64))
            else:
                parts[name].append(np.full(k_sel, default, dtype=np.float64))
    cols = {k: np.concatenate(v) if v else np.zeros(0) for k, v in parts.items()}
    if cols["density"].size == 0:
        raise ValueError("yt dataset has no gas cells in the requested region")

    rho = cols["density"]
    coords = np.stack([cols[ax] for ax in "xyz"], axis=1)
    vels = np.stack([cols[f"velocity_{ax}"] for ax in "xyz"], axis=1)
    x_h_val = XH_DEFAULT if x_h is None else float(x_h)
    nh_cm3 = np.maximum(rho * x_h_val / PROTON_MASS_G, 1e-12)
    n_tclip = int(np.count_nonzero((cols["temperature"] < 10.0) | (cols["temperature"] > 1e10)))
    temp_k = np.clip(cols["temperature"], 10.0, 1e10)
    z_zsun = np.clip(cols["metallicity"] / Z_SOLAR, 1e-6, 1e2)
    if ptype is None:
        vol_kpc3 = cols["cell_volume"]
        # Same volume-equivalent smoothing length as the HDF5 path's no-SmoothingLength fallback.
        hsml_kpc = np.maximum(2.0 * (3.0 * vol_kpc3 / (4.0 * np.pi)) ** (1.0 / 3.0), MIN_CELL_HSML_KPC)
    else:
        hsml_kpc = np.maximum(cols["cell_volume"], 1e-3)  # SmoothingLength, as in the HDF5 path
    masses_msun = cols["mass"]

    # An isolated SPH run (Tipsy, Gadget binary) can sit anywhere in its domain, so a full load is
    # centred on its gas as in the HDF5 path. Grids and periodic boxes keep the domain centre.
    if ptype is not None and center_kpc is None and bbox is None and not has_radius and not np.any(per):
        center = np.asarray(_loaded_gas_center(coords, nh_cm3, masses_msun, 0.0), dtype=np.float64)
        center_source = "densest gas"

    # Minimum-image recentring per periodic axis, so non-cubic domains wrap on their own widths.
    coords = coords - center
    coords[:, per] = np.remainder(coords[:, per] + 0.5 * domain_kpc[per], domain_kpc[per]) - 0.5 * domain_kpc[per]
    n = coords.shape[0]
    if hi_mode == "number_density":
        x_hi = np.clip(cols["hi_raw"] / nh_cm3, 0.0, 1.0)
    elif hi_mode == "fraction":
        x_hi = np.clip(cols["hi_raw"], 0.0, 1.0)
    else:
        x_hi = np.zeros(n, dtype=np.float64)
    view_extent_kpc = _resolve_view_extent_kpc(box_size_kpc, crop_radius_kpc)
    norms = np.linalg.norm(coords, axis=1)
    finite_norms = norms[np.isfinite(norms)]
    r_p90 = float(np.percentile(finite_norms, 90.0)) if finite_norms.size else 0.5 * view_extent_kpc
    if not math.isfinite(r_p90):
        r_p90 = 0.5 * view_extent_kpc
    rvir_kpc = min(r_p90, 0.5 * view_extent_kpc)
    no_halo = []
    if getattr(ds, "cosmological_simulation", False) and not has_radius and bbox is None:
        # R200c of the halo in the middle, from its gas and the cosmic baryon fraction.
        r200, _ = _estimate_r200c_kpc(
            r_gas_kpc=norms, m_gas_msun=masses_msun, gas_stride_scale=float(n_raw) / max(n, 1), shards=[],
            active_shard_indices=[], coord_scale=1.0, mass_scale_msun=1.0, center=center, periodic_box=None,
            a=1.0 / (1.0 + float(ds.current_redshift)), h=float(ds.hubble_constant), omega_m=float(ds.omega_matter),
            omega_lambda=float(ds.omega_lambda), r_max_kpc=0.5 * view_extent_kpc, r_min_kpc=10.0,
        )
        if r200 is not None:
            rvir_kpc = r200
        else:
            no_halo = [NO_HALO_WARNING]

    f4 = lambda a: np.ascontiguousarray(a, dtype="<f4")  # noqa: E731
    arrays = {
        "x_kpc": f4(coords[:, 0]),
        "y_kpc": f4(coords[:, 1]),
        "z_kpc": f4(coords[:, 2]),
        "vx_kms": f4(vels[:, 0]),
        "vy_kms": f4(vels[:, 1]),
        "vz_kms": f4(vels[:, 2]),
        "nh_cm3": f4(nh_cm3),
        "temp_k": f4(temp_k),
        "z_zsun": f4(z_zsun),
        "hsml_kpc": f4(hsml_kpc),
        "mass_msun": f4(masses_msun),
        "x_hi": f4(x_hi),
    }
    if bfield:
        for ax in "xyz":
            arrays[f"b{ax}_ug"] = f4(cols[f"magnetic_field_{ax}"])
    is_cubic_domain = bool(
        domain_kpc.size == 3
        and box_size_kpc > 0.0
        and np.allclose(domain_kpc, box_size_kpc, rtol=1e-3, atol=0.0)
    )
    is_periodic_full_box = bool(np.all(per)) and not has_radius and bbox is None
    periodic_origin_kpc = (
        (-0.5 * box_size_kpc, -0.5 * box_size_kpc, -0.5 * box_size_kpc)
        if (is_periodic_full_box and is_cubic_domain)
        else None
    )
    meta = {
        "num_cells": n,
        "redshift": float(getattr(ds, "current_redshift", 0.0) or 0.0),
        "box_size_kpc": box_size_kpc,
        "crop_radius_kpc": crop_radius_kpc,
        "view_extent_kpc": view_extent_kpc,
        "center_kpc": (float(center[0]), float(center[1]), float(center[2])),
        "rvir_kpc": max(rvir_kpc, MIN_POSITIVE_EXTENT_KPC),
        "code_type": code_type,
        "periodic": is_periodic_full_box,
        "periodic_origin_kpc": periodic_origin_kpc,
        "xhat": (1.0, 0.0, 0.0),
        "yhat": (0.0, 1.0, 0.0),
        "lhat": (0.0, 0.0, 1.0),
        # Cells are recentred on `center` and keep the file axes: the basis marks that local frame,
        # so readers take the origin, not `center_kpc` (a box coordinate), as the view centre.
        "file_to_local_basis": ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
    }
    achieved_stride = max(float(n_raw) / float(n), 1.0) if (step > 1 and n > 0) else None
    extensive_rescaled = achieved_stride is not None and _rescale_extensive(arrays, achieved_stride)
    gas_kernel = _yt_gas_kernel_record(ds) if ptype is not None else _yt_grid_record(ds, np.cbrt(vol_kpc3), center)
    if gas_kernel is not None:
        if extensive_rescaled:
            gas_kernel["sampling_factor"] = achieved_stride
        meta["gas_kernel"] = gas_kernel
    stride_warnings = [_stride_rescale_warning(achieved_stride)] if extensive_rescaled else []
    stats = {
        "center_source": center_source,
        "shards_total": 1,
        "shards_read": 1,
        "shards_skipped": 0,
        "raw_cells_scanned": int(n_raw),
        "cells_loaded": int(n),
        "cropped_by_radius": bool(has_radius or bbox is not None),
        "strided_by_budget": step > 1,
        "stride_factor": achieved_stride,
        "sampling": "stride" if step > 1 else "full",
        "extensive_rescaled": bool(extensive_rescaled),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 3),
        "periodicity": [bool(p) for p in per],
        # Fields the dataset lacks, filled with the HDF5 path's defaults (velocity km/s, T K, Z mass fraction).
        "unit_warnings": [
            f"no {k} field in the yt dataset, using {d:g} {specs[k][0].replace('dimensionless', '(mass fraction)')}"
            for k, d in defaulted
        ]
        + mu_note
        + ([f"{n_tclip} of {n} cells outside 10 K to 1e10 K, clipped to that range"] if n_tclip else [])
        + stride_warnings
        + no_halo,
    }
    if getattr(ds, "cosmological_simulation", False):
        # Snapshot cosmology for z(s) and the Hubble flow, as the HDF5 path reports it.
        h_yt = float(ds.hubble_constant)
        om_yt = float(ds.omega_matter)
        ol_yt = float(ds.omega_lambda)
        cosmo_yt = _flat_cosmology_tuple(h_yt, om_yt, ol_yt)
        if cosmo_yt is not None:
            meta["cosmology"] = cosmo_yt
        stats.update(
            comoving=True,
            hubble=h_yt,
            omega_m=om_yt,
            omega_lambda=ol_yt,
        )
    return meta, arrays, None, stats


def _extract_cgs1_cosmology(raw: Any) -> Optional[tuple[float, float, float]]:
    if raw is None:
        return None
    if isinstance(raw, dict):
        try:
            h0 = float(raw["h0_kms_mpc"])
            om = float(raw["omega_m"])
            ol = float(raw["omega_l"])
        except (KeyError, TypeError, ValueError):
            return None
        return _flat_cosmology_tuple(h0 / 100.0, om, ol)
    if isinstance(raw, (tuple, list)) and len(raw) == 3:
        try:
            h0, om, ol = float(raw[0]), float(raw[1]), float(raw[2])
        except (TypeError, ValueError):
            return None
        return _flat_cosmology_tuple(h0 / 100.0, om, ol)
    return None


def write_cgs1(
    stream,
    meta: dict,
    arrays: dict,
    stars: Optional[dict] = None,
    black_holes: Optional[dict] = None,
) -> None:
    if black_holes is None and "_black_holes" in arrays:
        black_holes = arrays["_black_holes"]

    flags = 0
    if "bx_ug" in arrays and "by_ug" in arrays and "bz_ug" in arrays:
        flags |= CGS1_FLAG_BFIELD
    if "ne_cm3" in arrays:
        flags |= CGS1_FLAG_NE
    if "sfr_msun_yr" in arrays:
        flags |= CGS1_FLAG_SFR
    if "dust_msun" in arrays:
        flags |= CGS1_FLAG_DUST
    if all(k in arrays for k in CGS1_ELEMENT_KEYS):
        flags |= CGS1_FLAG_ELEMENT_ABUNDANCES
        if "elem_h_frac" in arrays:
            flags |= CGS1_FLAG_H_MASS_FRACTION
    num_stars = int(stars["x_kpc"].shape[0]) if stars is not None else 0
    has_star_kin = bool(stars is not None and num_stars > 0 and stars.get("has_kinematics"))
    if has_star_kin:
        flags |= CGS1_FLAG_STAR_KINEMATICS
        if stars.get("ages_assumed"):
            flags |= CGS1_FLAG_STAR_AGES_ASSUMED
    num_bh = int(black_holes["x_kpc"].shape[0]) if black_holes is not None else 0
    if num_bh > 0:
        flags |= CGS1_FLAG_BLACK_HOLES
    if meta.get("periodic"):
        flags |= CGS1_FLAG_PERIODIC
    cosmology = _extract_cgs1_cosmology(meta.get("cosmology"))
    if cosmology is not None:
        flags |= CGS1_FLAG_COSMOLOGY
    if meta.get("vsys_kms") is not None:
        flags |= CGS1_FLAG_VSYS
    if meta.get("file_to_local_basis") is not None:
        flags |= CGS1_FLAG_FILE_BASIS
    periodic_origin = meta.get("periodic_origin_kpc")
    if (
        periodic_origin is not None
        and len(periodic_origin) == 3
        and all(math.isfinite(float(v)) for v in periodic_origin)
    ):
        flags |= CGS1_FLAG_PERIODIC_ORIGIN
    crop_radius = meta.get("crop_radius_kpc")
    if crop_radius is not None and math.isfinite(float(crop_radius)) and float(crop_radius) > 0.0:
        flags |= CGS1_FLAG_CROP_RADIUS
    gas_kernel = meta.get("gas_kernel")
    if gas_kernel is not None:
        flags |= CGS1_FLAG_GAS_KERNEL

    num_cells = int(meta["num_cells"])

    def _checked_bytes(name: str, arr, expected_len: int) -> bytes:
        if len(arr) != expected_len:
            raise ValueError(
                f"CGS1 array '{name}' length {len(arr)} does not match expected {expected_len}"
            )
        return memoryview(arr).tobytes()

    cx, cy, cz = meta["center_kpc"]
    header = struct.pack(
        "<4sIQddddddII",
        b"CGS1",
        CGS1_VERSION,
        num_cells,
        meta["redshift"],
        meta["box_size_kpc"],
        cx,
        cy,
        cz,
        meta["rvir_kpc"],
        meta["code_type"],
        flags,
    )
    stream.write(header)
    for key in (
        "x_kpc",
        "y_kpc",
        "z_kpc",
        "vx_kms",
        "vy_kms",
        "vz_kms",
        "nh_cm3",
        "temp_k",
        "z_zsun",
        "hsml_kpc",
        "mass_msun",
        "x_hi",
    ):
        stream.write(_checked_bytes(key, arrays[key], num_cells))

    # Optional CGS1 v3 gas multi-physics blocks
    if flags & CGS1_FLAG_BFIELD:
        for key in ("bx_ug", "by_ug", "bz_ug"):
            stream.write(_checked_bytes(key, arrays[key], num_cells))
    if flags & CGS1_FLAG_NE:
        stream.write(_checked_bytes("ne_cm3", arrays["ne_cm3"], num_cells))
    if flags & CGS1_FLAG_SFR:
        stream.write(_checked_bytes("sfr_msun_yr", arrays["sfr_msun_yr"], num_cells))
    if flags & CGS1_FLAG_DUST:
        stream.write(_checked_bytes("dust_msun", arrays["dust_msun"], num_cells))
    if flags & CGS1_FLAG_ELEMENT_ABUNDANCES:
        for key in CGS1_ELEMENT_KEYS:
            stream.write(_checked_bytes(key, arrays[key], num_cells))
        if flags & CGS1_FLAG_H_MASS_FRACTION:
            stream.write(_checked_bytes("elem_h_frac", arrays["elem_h_frac"], num_cells))

    # Disk frame (xhat, yhat, lhat) + optional PartType4 star particles
    xh = meta["xhat"]
    yh = meta["yhat"]
    lh = meta["lhat"]
    stream.write(
        struct.pack(
            "<9dQ",
            xh[0], xh[1], xh[2],
            yh[0], yh[1], yh[2],
            lh[0], lh[1], lh[2],
            num_stars,
        )
    )
    if stars is not None and num_stars > 0:
        for key in ("x_kpc", "y_kpc", "z_kpc", "hsml_kpc", "lum_g", "lum_r", "lum_i"):
            stream.write(memoryview(stars[key]).tobytes())
        if has_star_kin:
            for key in ("vx_kms", "vy_kms", "vz_kms", "mass_msun", "age_gyr", "metallicity_zsun"):
                stream.write(memoryview(stars[key]).tobytes())

    # Optional PartType5 SMBH block (v3)
    if flags & CGS1_FLAG_BLACK_HOLES:
        stream.write(struct.pack("<Q", num_bh))
        if black_holes is not None and num_bh > 0:
            for key in (
                "x_kpc", "y_kpc", "z_kpc",
                "vx_kms", "vy_kms", "vz_kms",
                "mass_msun", "mdot_msun_yr",
                "cum_egy_therm", "cum_egy_kin", "eddington_ratio",
            ):
                stream.write(memoryview(black_holes[key]).tobytes())

    # Optional CGS1 v4 metadata trailers (must match crates/cgs-core/src/snapshot.rs order)
    if flags & CGS1_FLAG_COSMOLOGY and cosmology is not None:
        stream.write(struct.pack("<3d", cosmology[0], cosmology[1], cosmology[2]))
    if flags & CGS1_FLAG_VSYS:
        vs = meta["vsys_kms"]
        stream.write(struct.pack("<3d", float(vs[0]), float(vs[1]), float(vs[2])))
    if flags & CGS1_FLAG_FILE_BASIS:
        fb = meta["file_to_local_basis"]
        stream.write(
            struct.pack(
                "<9d",
                float(fb[0][0]), float(fb[0][1]), float(fb[0][2]),
                float(fb[1][0]), float(fb[1][1]), float(fb[1][2]),
                float(fb[2][0]), float(fb[2][1]), float(fb[2][2]),
            )
        )
    if flags & CGS1_FLAG_PERIODIC_ORIGIN:
        po = meta["periodic_origin_kpc"]
        stream.write(struct.pack("<3d", float(po[0]), float(po[1]), float(po[2])))
    if flags & CGS1_FLAG_CROP_RADIUS:
        stream.write(struct.pack("<d", float(meta["crop_radius_kpc"])))
    if gas_kernel is not None:
        blob = json.dumps(gas_kernel, allow_nan=False).encode("utf-8")
        stream.write(struct.pack("<I", len(blob)) + blob)


def _describe_error(exc: Exception, target: str) -> str:
    """Turn the common bridge failures into an actionable one-line message."""
    msg = str(exc)
    if isinstance(exc, ImportError) and "h5py" in msg:
        if os.environ.get("CGS_PYTHON"):
            return f"CGS_PYTHON points to {sys.executable}, which has no h5py. Install h5py there or unset CGS_PYTHON"
        return f"h5py is not installed for {sys.executable}; pip install h5py or set CGS_PYTHON ({msg})"
    if isinstance(exc, KeyError) and "Header" in msg:
        return f"not a Gadget/Arepo/GIZMO/SWIFT snapshot (no Header group): {target}"
    if isinstance(exc, KeyError) and "PartType0" in msg:
        return f"no gas (PartType0) in {target}"
    return msg


def _dumps_strict_json(obj: Any) -> str:
    return json.dumps(_sanitize_json(obj), allow_nan=False)


BRIDGE_WORKER_CHUNK_MAX_BYTES = 16 * 1024 * 1024
# Same value as BRIDGE_WORKER_MAX_PAYLOAD_BYTES in crates/cgs-server/src/bridge_worker.rs.
BRIDGE_WORKER_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024 * 1024
BRIDGE_WORKER_DEFAULT_MAX_IDLE_RSS_MB = 256.0


def _current_rss_mb() -> Optional[float]:
    """Return current resident set size in MiB on Linux, or None when unavailable."""
    try:
        with open("/proc/self/statm", "r", encoding="utf-8") as fh:
            parts = fh.read().split()
        if len(parts) < 2:
            return None
        pages = int(parts[1])
        page_size = os.sysconf("SC_PAGE_SIZE")
        return (pages * page_size) / (1024.0 * 1024.0)
    except Exception:
        return None


def _trim_memory() -> None:
    """Reclaim Python objects and ask glibc to return free arenas to the OS."""
    gc.collect()
    if sys.platform.startswith("linux"):
        try:
            ctypes.CDLL("libc.so.6").malloc_trim(0)
        except Exception:
            pass


class _ChunkedFrameWriter:
    """Binary stream wrapper emitting `[u32 LE len][bytes]` chunks, terminated by `0u32`."""

    def __init__(self, stream: Any) -> None:
        self._stream = stream

    def write(self, data: bytes | bytearray | memoryview) -> int:
        mv = memoryview(data)
        total = len(mv)
        if total == 0:
            return 0
        offset = 0
        while offset < total:
            end = min(offset + BRIDGE_WORKER_CHUNK_MAX_BYTES, total)
            chunk = mv[offset:end]
            self._stream.write(struct.pack("<I", len(chunk)))
            self._stream.write(chunk)
            offset = end
        return total

    def flush(self) -> None:
        self._stream.flush()

    def finish(self) -> None:
        self._stream.write(struct.pack("<I", 0))


def _resolve_max_idle_rss_mb(cli_value: Optional[float]) -> float:
    if cli_value is not None:
        return max(0.0, float(cli_value))
    env_val = os.environ.get("CGS_BRIDGE_WORKER_MAX_IDLE_RSS_MB", "").strip()
    if env_val:
        try:
            return max(0.0, float(env_val))
        except ValueError:
            pass
    return BRIDGE_WORKER_DEFAULT_MAX_IDLE_RSS_MB


def _run_bridge_worker(max_idle_rss_mb: float) -> int:
    """Persistent stdin/stdout framed binary worker for HDF5 loads and deferred star hsml."""
    # Isolate binary framing on a duplicated fd so stray prints or C-library stdout logs
    # go to stderr instead of corrupting the chunked protocol.
    global _on_progress
    proto_fd = os.dup(1)
    os.dup2(2, 1)
    proto_out = os.fdopen(proto_fd, "wb", buffering=65536)
    sys.stdout = sys.stderr

    # Warm the heavy scientific imports once per worker lifetime.
    for mod_name in ("numpy", "h5py", "scipy.spatial"):
        try:
            __import__(mod_name)
        except Exception:
            pass

    def write_json_line(obj: dict[str, Any]) -> None:
        proto_out.write((_dumps_strict_json(obj) + "\n").encode("utf-8"))

    last_percent = -1

    def send_progress(percent: int) -> None:
        nonlocal last_percent
        if percent > last_percent:
            last_percent = percent
            write_json_line({"progress": percent})
            proto_out.flush()

    def post_request_cleanup() -> tuple[Optional[float], bool]:
        _trim_memory()
        rss_mb = _current_rss_mb()
        recycle = bool(
            max_idle_rss_mb > 0.0
            and rss_mb is not None
            and rss_mb > max_idle_rss_mb
        )
        return rss_mb, recycle

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:
                write_json_line({
                    "ok": False,
                    "error": f"invalid bridge worker request JSON: {exc}",
                    "rss_mb": _current_rss_mb(),
                    "recycle": False,
                })
                proto_out.flush()
                continue

            if not isinstance(req, dict):
                write_json_line({
                    "ok": False,
                    "error": "bridge worker request must be a JSON object",
                    "rss_mb": _current_rss_mb(),
                    "recycle": False,
                })
                proto_out.flush()
                continue

            op = str(req.get("op") or "")
            if op == "ping":
                write_json_line({"ok": True, "stream": "chunked"})
                proto_out.write(struct.pack("<I", 0))
                write_json_line({"ok": True, "rss_mb": _current_rss_mb(), "recycle": False})
                proto_out.flush()
                continue

            if op == "shutdown":
                write_json_line({"ok": True, "stream": "chunked"})
                proto_out.write(struct.pack("<I", 0))
                write_json_line({"ok": True, "rss_mb": _current_rss_mb(), "recycle": True})
                proto_out.flush()
                break

            if op == "star_hsml":
                npy_path = str(req.get("path") or "")
                coords_rel = None
                hsml = None
                try:
                    import numpy as np

                    coords_rel = np.load(npy_path, allow_pickle=False)
                    hsml = _compute_adaptive_stellar_hsml(coords_rel)
                except Exception as exc:
                    coords_rel = None
                    hsml = None
                    rss_mb, recycle = post_request_cleanup()
                    write_json_line({
                        "ok": False,
                        "error": f"ERROR: deferred star hsml failed for {npy_path}: {exc}",
                        "rss_mb": rss_mb,
                        "recycle": recycle,
                    })
                    proto_out.flush()
                    if recycle:
                        break
                    continue

                write_json_line({"ok": True, "stream": "chunked"})
                writer = _ChunkedFrameWriter(proto_out)
                writer.write(np.ascontiguousarray(hsml, dtype="<f4").tobytes())
                coords_rel = None
                hsml = None
                rss_mb, recycle = post_request_cleanup()
                writer.finish()
                write_json_line({"ok": True, "rss_mb": rss_mb, "recycle": recycle})
                proto_out.flush()
                if recycle:
                    break
                continue

            if op == "load":
                target = str(req.get("snapshot") or "")
                if not target:
                    write_json_line({
                        "ok": False,
                        "error": "ERROR: missing snapshot path",
                        "rss_mb": _current_rss_mb(),
                        "recycle": False,
                    })
                    proto_out.flush()
                    continue
                if not os.path.exists(target):
                    write_json_line({
                        "ok": False,
                        "error": f"ERROR: snapshot not found: {target}",
                        "rss_mb": _current_rss_mb(),
                        "recycle": False,
                    })
                    proto_out.flush()
                    continue

                meta = arrays = stars = stats = None
                last_percent = -1
                _on_progress = send_progress if req.get("progress") else None
                try:
                    max_cells = _validate_max_cells(req.get("max_cells"))
                    bbox = _parse_bbox(req.get("bbox"))
                    center_kpc = _parse_center(req.get("center"))
                    radius = req.get("radius")
                    if radius is not None:
                        radius = float(radius)
                    selected_shards = _parse_shards(req.get("shards"))
                    brick_ranges = _load_brick_ranges_arg(
                        req.get("brick_ranges"), req.get("brick_ranges_file")
                    )
                    chunk_rows_val = req.get("chunk_rows")
                    chunk_rows = int(chunk_rows_val) if chunk_rows_val is not None else SLAB_ROWS
                    emit_stats = bool(req.get("emit_stats", True))
                    defer_star_hsml = req.get("defer_star_hsml")
                    athena_units = req.get("athena_units")
                    athena_preset = req.get("athena_preset")

                    amr_target = _find_yt_output(target)
                    if amr_target:
                        meta, arrays, stars, stats = load_amr_via_yt(
                            amr_target,
                            athena_units=athena_units,
                            athena_preset=athena_preset,
                            max_cells=max_cells,
                            bbox=bbox,
                            center_kpc=center_kpc,
                            radius_kpc=radius,
                            max_payload_bytes=BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
                        )
                    else:
                        meta, arrays, stars, stats = load_parttype0_multifile(
                            target,
                            max_cells=max_cells,
                            bbox=bbox,
                            center_kpc=center_kpc,
                            radius_kpc=radius,
                            selected_shards=selected_shards,
                            brick_ranges=brick_ranges,
                            chunk_rows=chunk_rows,
                            defer_star_hsml_path=defer_star_hsml,
                            max_payload_bytes=BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
                        )
                except Exception as exc:
                    meta = arrays = stars = stats = None
                    rss_mb, recycle = post_request_cleanup()
                    write_json_line({
                        "ok": False,
                        "error": f"ERROR: failed to load snapshot {target}: {_describe_error(exc, target)}",
                        "rss_mb": rss_mb,
                        "recycle": recycle,
                    })
                    proto_out.flush()
                    if recycle:
                        break
                    continue

                header: dict[str, Any] = {"ok": True, "stream": "chunked"}
                if emit_stats:
                    header["stats"] = stats
                write_json_line(header)
                writer = _ChunkedFrameWriter(proto_out)
                write_cgs1(writer, meta, arrays, stars)
                meta = arrays = stars = stats = None
                rss_mb, recycle = post_request_cleanup()
                writer.finish()
                write_json_line({"ok": True, "rss_mb": rss_mb, "recycle": recycle})
                proto_out.flush()
                if recycle:
                    break
                continue

            write_json_line({
                "ok": False,
                "error": f"unknown bridge worker op: {op}",
                "rss_mb": _current_rss_mb(),
                "recycle": False,
            })
            proto_out.flush()
    except BrokenPipeError:
        return 0
    finally:
        try:
            proto_out.close()
        except Exception:
            pass
    return 0


def _split_by_3(a: int) -> int:
    x = a & 0x001F_FFFF
    x = (x | (x << 32)) & 0x001F_0000_0000_FFFF
    x = (x | (x << 16)) & 0x001F_0000_FF00_00FF
    x = (x | (x << 8)) & 0x100F_00F0_0F00_F00F
    x = (x | (x << 4)) & 0x10C3_0C30_C30C_30C3
    x = (x | (x << 2)) & 0x1249_2492_4924_9249
    return x


def _morton3_from_pos(
    pos: tuple[float, float, float],
    dmin: tuple[float, float, float],
    dmax: tuple[float, float, float],
) -> int:
    max_coord = (1 << 21) - 1

    def _q(p: float, lo: float, hi: float) -> int:
        span = max(hi - lo, 1e-12)
        t = min(max((p - lo) / span, 0.0), 1.0)
        return int(round(t * max_coord))

    return (
        _split_by_3(_q(pos[0], dmin[0], dmax[0]))
        | (_split_by_3(_q(pos[1], dmin[1], dmax[1])) << 1)
        | (_split_by_3(_q(pos[2], dmin[2], dmax[2])) << 2)
    )


def build_cgs_idx(path: str, output_path: str, brick_cells: int = 65536) -> dict[str, Any]:
    """Build a `.cgs-idx` v2 Morton brick directory sidecar out-of-core across all HDF5 shards."""
    import numpy as np

    brick_cells = max(1, int(brick_cells))
    shards, _ = discover_hdf5_shards(path)
    if not shards:
        raise FileNotFoundError(f"No HDF5 snapshot files found at: {path}")

    shards_total = len(shards)
    primary = shards[0]
    det_shard = _detection_shard(shards) if shards_total > 1 else primary
    if det_shard != primary:
        with _open_h5(det_shard) as fd:
            sim_code, _ = detect_sim_code(fd, det_shard)
    with _open_h5(primary) as f0:
        if det_shard == primary:
            sim_code, _ = detect_sim_code(f0, primary)
        units_info = _resolve_units_and_cosmology(f0, sim_code)
        _, a, h, _, _, _ = _extract_cosmology_and_box(f0, sim_code, units=units_info)
        unit_len_cm = units_info["unit_len_cm"]
        if not units_info["comoving"]:
            a, h = 1.0, 1.0
        if sim_code == "SWIFT":
            coord_scale = (unit_len_cm / UNIT_LENGTH_CM) * a
        else:
            coord_scale = (unit_len_cm / UNIT_LENGTH_CM) * (a / h)

    raw_bricks: list[tuple[int, int, int, tuple[float, float, float], tuple[float, float, float]]] = []
    domain_min = [float("inf"), float("inf"), float("inf")]
    domain_max = [float("-inf"), float("-inf"), float("-inf")]
    fingerprints: list[tuple[int, int]] = []
    total_cells = 0

    for sh_idx, sp in enumerate(shards):
        st = os.stat(sp)
        fingerprints.append((int(st.st_size), int(st.st_mtime_ns)))
        with _open_h5(sp) as sf:
            if "PartType0" not in sf or "Coordinates" not in sf["PartType0"]:
                continue
            dset = sf["PartType0"]["Coordinates"]
            local_coord_scale = _local_scale(dset, a, h, UNIT_LENGTH_CM, coord_scale)
            n_sh = int(dset.shape[0])
            for s0 in range(0, n_sh, brick_cells):
                s1 = min(n_sh, s0 + brick_cells)
                c = np.asarray(dset[s0:s1], dtype=np.float64) * local_coord_scale
                finite = np.all(np.isfinite(c), axis=1)
                if not np.any(finite):
                    continue
                cf = c[finite]
                bmin = tuple(float(v) for v in np.min(cf, axis=0))
                bmax = tuple(float(v) for v in np.max(cf, axis=0))
                for ax in range(3):
                    if bmin[ax] < domain_min[ax]:
                        domain_min[ax] = bmin[ax]
                    if bmax[ax] > domain_max[ax]:
                        domain_max[ax] = bmax[ax]
                cnt = s1 - s0
                total_cells += cnt
                raw_bricks.append((sh_idx, s0, cnt, bmin, bmax))

    if not raw_bricks:
        raise ValueError(f"No finite PartType0 coordinates found to index in: {path}")

    dmin_t = (float(domain_min[0]), float(domain_min[1]), float(domain_min[2]))
    dmax_t = (float(domain_max[0]), float(domain_max[1]), float(domain_max[2]))

    indexed: list[tuple[int, int, int, int, tuple[float, float, float], tuple[float, float, float]]] = []
    for sh_idx, offset, cnt, bmin, bmax in raw_bricks:
        center = (
            0.5 * (bmin[0] + bmax[0]),
            0.5 * (bmin[1] + bmax[1]),
            0.5 * (bmin[2] + bmax[2]),
        )
        key = _morton3_from_pos(center, dmin_t, dmax_t)
        indexed.append((key, sh_idx, offset, cnt, bmin, bmax))
    indexed.sort(key=lambda b: (b[0], b[1], b[2]))

    with open(output_path, "wb") as out:
        out.write(b"CGSI")
        out.write(struct.pack("<IIIQ", 2, shards_total, len(indexed), total_cells))
        out.write(struct.pack("<3f3f", *dmin_t, *dmax_t))
        for key, sh_idx, offset, cnt, bmin, bmax in indexed:
            out.write(struct.pack("<QIIQ3f3f", key, sh_idx, cnt, offset, *bmin, *bmax))
        out.write(struct.pack("<I", len(fingerprints)))
        for size_bytes, mtime_ns in fingerprints:
            out.write(struct.pack("<QQ", size_bytes, mtime_ns))

    return {
        "output_path": output_path,
        "shard_count": shards_total,
        "brick_count": len(indexed),
        "total_cells": total_cells,
        "domain_min": list(dmin_t),
        "domain_max": list(dmax_t),
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="HaloSight zero-copy multi-file HDF5/NPZ simulation bridge"
    )
    parser.add_argument(
        "snapshot",
        nargs="?",
        default=None,
        help="Path to HDF5 snapshot, snapdir_* directory, .npz, or .npy file",
    )
    parser.add_argument(
        "--inspect",
        nargs="?",
        const="__FLAG__",
        default=None,
        help="Fast header-only inspection mode (outputs JSON metadata, zero particle data read)",
    )
    parser.add_argument(
        "--primary-only",
        action="store_true",
        help="With --inspect on a single file, inspect only that file without scanning sibling shards",
    )
    parser.add_argument(
        "--inspect-daemon",
        action="store_true",
        help="Persistent line-delimited JSON-RPC stdin/stdout header inspection worker",
    )
    parser.add_argument(
        "--bridge-worker",
        action="store_true",
        help="Persistent framed binary stdin/stdout worker for HDF5 loads and deferred star hsml",
    )
    parser.add_argument(
        "--max-idle-rss-mb",
        type=float,
        default=None,
        help="Recycle --bridge-worker after a request if post-GC idle RSS exceeds this MiB ceiling (0 disables)",
    )
    parser.add_argument(
        "--max-cells",
        type=int,
        default=None,
        help="Optional strided cell cap for huge multi-file snapshots",
    )
    parser.add_argument(
        "--bbox",
        type=str,
        default=None,
        help="Optional spatial frustum crop 'xmin,ymin,zmin,xmax,ymax,zmax' in physical kpc",
    )
    parser.add_argument(
        "--center",
        type=str,
        default=None,
        help="Optional spherical crop center 'x,y,z' in physical kpc",
    )
    parser.add_argument(
        "--radius",
        type=float,
        default=None,
        help="Optional spherical crop radius in physical kpc",
    )
    parser.add_argument(
        "--shards",
        type=str,
        default=None,
        help="Optional comma-separated shard indices to read (skipping non-intersecting shards)",
    )
    parser.add_argument(
        "--brick-ranges",
        type=str,
        default=None,
        help="Optional comma-separated 'shard:offset:count' brick ranges from .cgs-idx",
    )
    parser.add_argument(
        "--brick-ranges-file",
        type=str,
        default=None,
        help="Optional file containing comma/newline-separated 'shard:offset:count' brick ranges",
    )
    parser.add_argument(
        "--build-index",
        type=str,
        default=None,
        metavar="OUT_CGS_IDX",
        help="Build a .cgs-idx v2 spatial brick sidecar for the snapshot and write it to OUT_CGS_IDX",
    )
    parser.add_argument(
        "--brick-cells",
        type=int,
        default=65536,
        help="Target gas cells per spatial brick when running --build-index (default: 65536)",
    )
    parser.add_argument(
        "--chunk-rows",
        type=int,
        default=SLAB_ROWS,
        help="Bounded streaming chunk size in gas cells (default: 524288)",
    )
    parser.add_argument(
        "--emit-stats",
        action="store_true",
        help="Emit CGS_STREAM_STATS JSON telemetry line to stderr",
    )
    parser.add_argument(
        "--defer-star-hsml",
        type=str,
        default=None,
        metavar="NPY",
        help="Skip the stellar 16-NN smoothing lengths (0.35 kpc placeholder) and save the star "
        "coordinates to NPY for a later --star-hsml-from call",
    )
    parser.add_argument(
        "--star-hsml-from",
        type=str,
        default=None,
        metavar="NPY",
        help="Compute the deferred stellar 16-NN smoothing lengths from NPY; writes little-endian "
        "float32 [kpc] to stdout",
    )
    parser.add_argument(
        "--athena-units",
        type=str,
        default=None,
        help=f"JSON file with Athena++ length_unit, mass_unit, time_unit (or CGS preset fields "
        f"L_box_pc, rho_unit, vel_unit, mu, X_H); default: {ATHENA_UNITS_FILE} next to the dump",
    )
    parser.add_argument(
        "--athena-preset",
        type=str,
        default=None,
        help=(
            "Named literature-cited ISM/molecular-cloud calibration preset from data/athena_units.json "
            "(user-supplied calibration preset, not intrinsic to dimensionless Athena++ dumps)"
        ),
    )
    parser.add_argument(
        "--unix-socket",
        type=str,
        default=None,
        help="Optional Unix domain socket path for binary CGS1 v2 streaming",
    )
    args = parser.parse_args(_attach_signed_lists(sys.argv[1:], ("--center", "--bbox")))

    if args.bridge_worker:
        return _run_bridge_worker(_resolve_max_idle_rss_mb(args.max_idle_rss_mb))

    if args.inspect_daemon:
        try:
            import h5py  # noqa: F401
        except Exception:
            pass
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_path = ""
            try:
                req = json.loads(line)
                if isinstance(req, dict):
                    req_path = req.get("path", "")
                    primary_only = bool(req.get("primary_only", False))
                else:
                    req_path = str(req)
                    primary_only = False
                if not req_path or not os.path.exists(req_path):
                    resp = {"ok": False, "error": f"snapshot not found: {req_path}"}
                else:
                    manifest = inspect_path(req_path, primary_only=primary_only)
                    resp = {"ok": True, "manifest": manifest}
            except Exception as exc:
                resp = {"ok": False, "error": _describe_error(exc, req_path)}
            sys.stdout.write(_dumps_strict_json(resp) + "\n")
            sys.stdout.flush()
        return 0

    if args.star_hsml_from:
        try:
            import numpy as np

            coords_rel = np.load(args.star_hsml_from, allow_pickle=False)
            hsml = _compute_adaptive_stellar_hsml(coords_rel)
        except Exception as exc:
            sys.stderr.write(f"ERROR: deferred star hsml failed for {args.star_hsml_from}: {exc}\n")
            return 1
        sys.stdout.buffer.write(np.ascontiguousarray(hsml, dtype="<f4").tobytes())
        sys.stdout.buffer.flush()
        return 0

    # Resolve target path (supports both `--inspect <path>` and `<path> --inspect`)
    is_inspect = args.inspect is not None
    if is_inspect and args.inspect != "__FLAG__" and args.snapshot is None:
        target = args.inspect
    else:
        target = args.snapshot

    if not target:
        sys.stderr.write("ERROR: missing snapshot path\n")
        return 2

    if not os.path.exists(target):
        sys.stderr.write(f"ERROR: snapshot not found: {target}\n")
        return 1

    if is_inspect:
        try:
            manifest = inspect_path(target, primary_only=bool(args.primary_only))
        except Exception as exc:
            sys.stderr.write(f"ERROR: inspect failed for {target}: {_describe_error(exc, target)}\n")
            return 1
        sys.stdout.write(_dumps_strict_json(manifest))
        sys.stdout.write("\n")
        sys.stdout.flush()
        return 0

    if args.build_index:
        try:
            summary = build_cgs_idx(target, args.build_index, brick_cells=args.brick_cells)
        except Exception as exc:
            sys.stderr.write(
                f"ERROR: failed to build .cgs-idx for {target}: {_describe_error(exc, target)}\n"
            )
            return 1
        sys.stdout.write(_dumps_strict_json(summary))
        sys.stdout.write("\n")
        sys.stdout.flush()
        return 0

    try:
        max_cells = _validate_max_cells(args.max_cells, "--max-cells")
        bbox = _parse_bbox(args.bbox)
        center_kpc = _parse_center(args.center)
        selected_shards = _parse_shards(args.shards)
        brick_ranges = _load_brick_ranges_arg(args.brick_ranges, args.brick_ranges_file)
        amr_target = _find_yt_output(target)
        if amr_target:
            meta, arrays, stars, stats = load_amr_via_yt(
                amr_target,
                athena_units=args.athena_units,
                athena_preset=args.athena_preset,
                max_cells=max_cells,
                bbox=bbox,
                center_kpc=center_kpc,
                radius_kpc=args.radius,
            )
        else:
            meta, arrays, stars, stats = load_parttype0_multifile(
                target,
                max_cells=max_cells,
                bbox=bbox,
                center_kpc=center_kpc,
                radius_kpc=args.radius,
                selected_shards=selected_shards,
                brick_ranges=brick_ranges,
                chunk_rows=args.chunk_rows,
                defer_star_hsml_path=args.defer_star_hsml,
            )
    except Exception as exc:
        sys.stderr.write(f"ERROR: failed to load snapshot {target}: {_describe_error(exc, target)}\n")
        return 1

    try:
        if args.emit_stats:
            sys.stderr.write(f"CGS_STREAM_STATS:{_dumps_strict_json(stats)}\n")
            sys.stderr.flush()

        if args.unix_socket:
            if not hasattr(socket, "AF_UNIX"):
                raise RuntimeError("Unix domain sockets (AF_UNIX) are not supported on this platform")
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.connect(args.unix_socket)
                with sock.makefile("wb") as wf:
                    write_cgs1(wf, meta, arrays, stars)
                    wf.flush()
        else:
            write_cgs1(sys.stdout.buffer, meta, arrays, stars)
            sys.stdout.buffer.flush()
    except Exception as exc:
        sys.stderr.write(
            f"ERROR: failed to write CGS1 output for {target}: {_describe_error(exc, target)}\n"
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
