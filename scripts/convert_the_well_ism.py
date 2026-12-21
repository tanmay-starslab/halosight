#!/usr/bin/env python3
"""Convert one 3D timestep from The Well (`polymathic-ai/supernova_explosion_64`, CC-BY-4.0)
HDF5 archive into a HaloSight CGS1 v4 real-cell `gas.cgs1` bundle + `manifest.json`.

Usage:
    python scripts/convert_the_well_ism.py INPUT.hdf5 OUT_DIR [--traj 0] [--timestep 29]

Citations & License (`CC-BY-4.0`):
  - Dataset license: Creative Commons Attribution 4.0 International (`CC-BY-4.0`,
    declared in Hugging Face dataset-card YAML and `arXiv:2412.00568` Q43).
  - Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., & Makino, J. (2023),
    "3D-Spatiotemporal forecasting the expansion of supernova shells using deep learning
    towards high-resolution galaxy simulations", MNRAS 526:4054 (pp. 4054-4066),
    doi:10.1093/mnras/stad2864 (arXiv:2302.00026).
  - Hirashima, K. et al. (2023), "Surrogate Modeling for Computationally Expensive Simulations
    of Supernovae in High-Resolution Galaxy Simulations", arXiv:2311.08460.
  - Ohana, R. et al. (2024), "The Well: a Large-Scale Collection of Diverse Physics Simulations
    for Machine Learning", NeurIPS 37, arXiv:2412.00568.

Units & Physical Calibration:
  - Spatial domain: L_box = 60.0 pc = 0.060 kpc (half_kpc = 0.030 kpc), uniform cubic Cartesian
    grid (64^3 in `supernova_explosion_64`). HDF5 `dimensions/{x,y,z}` are endpoint-inclusive
    samples in [-1.0, +1.0], mapped to N uniform voxel centers `-half_kpc + (i + 0.5) * dx_kpc`
    (`dx_kpc = 0.060 / N`) so cubes tile `[-0.030, +0.030]^3` kpc without gaps or overhang.
  - ASURA-FDPS code units: M_u = 1e6 Msun, L_u = 60 pc, G = 1:
      rho_u = M_u / L_u^3 = 4.62963 Msun/pc^3 = 3.13329e-22 g/cm^3 (187.33 m_H/cm^3)
      v_u   = sqrt(G * M_u / L_u) = 8.46652 km/s
      (Independently verified against HDF5 P/(rho*T) ~ 1.868e-4 for mu ~ 0.616.)

Honest Field Provenance & Derived Caveats:
  - `x_kpc`, `y_kpc`, `z_kpc`: uniform voxel centers `-0.030 + (i + 0.5) * dx_kpc` derived from
    validated uniform `dimensions/{x,y,z}` axes.
  - `vx_kms`, `vy_kms`, `vz_kms`: native `t1_fields/velocity` multiplied by `v_u = 8.46652 km/s`.
  - `temp_k`: native `t0_fields/temperature` directly in Kelvin [K] (floored at 1.0 K).
  - `nh_cm3`: DERIVED from `t0_fields/density * rho_u * X_H / m_H` assuming constant primordial/
    solar hydrogen mass fraction `X_H = 0.76` (per-cell species fractions are absent in HDF5;
    negative densities are rejected and zero density is floored at `1e-30`).
  - `mass_msun`: DERIVED per uniform voxel as `t0_fields/density * (M_u / N^3)`.
  - `hsml_kpc`: DERIVED constant uniform voxel width `dx_kpc = 0.060 / N` (`0.0009375 kpc` at 64^3).
    For `N >= 60` (`dx_kpc <= 1.001e-3`), `crates/cgs-core/src/volume.rs` uses the exact
    `mass_msun / nh_cm3` = `dx^3` fallback; for low-`N` (`N < 60`), `volume.rs` treats
    `hsml > 1.001e-3` as sphere-equivalent diameter `(6/pi)^(1/3) * dx` (`(pi/6) * dx^3`).
  - `z_zsun`: UNIFORM scalar broadcast of `scalars/Z` (typically `1.0 Zsun`); no spatially resolved
    metallicity or supernova ejecta enrichment is stored in The Well HDF5.
  - `x_hi`: MISSING in HDF5; written as `0.0` so HaloSight `cgs-core` resolves H I via CLOUDY
    ionization equilibrium (`hi_source = "cloudy_table"`) instead of falsely claiming tracked H I.
  - Optional CGS1 blocks omitted (`element_abundances`, `ne_cm3`, `bfield`, `sfr`, `dust`, `stars`,
    `black_holes`): absent in pure-hydro HDF5, so `abundance_source = "solar_scaled_Z"`.
  - `code_id = 5` (`SimFormat::AthenaPP`): used because `SfGasModel::None` disables TNG/SH03 eEOS
    cold-phase clamping and `is_cartesian_grid = true` marks uniform Cartesian voxels.
  - Resolution caveat: The Well resamples DISPH SPH outputs onto a 64^3 (~0.94 pc) Eulerian grid,
    smoothing shock-shell substructure below ~1 pc.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import stat
import sys
import tempfile
from pathlib import Path

import h5py
import numpy as np

try:
    import hdf5_mmap_bridge as _bridge
except ImportError:  # pragma: no cover - depends on invocation cwd/sys.path
    _scripts_dir = Path(__file__).resolve().parent
    if str(_scripts_dir) not in sys.path:
        sys.path.insert(0, str(_scripts_dir))
    import hdf5_mmap_bridge as _bridge

# Physical constants (reused from HaloSight hdf5_mmap_bridge.py)
PROTON_MASS_G = _bridge.PROTON_MASS_G
MSUN_G = _bridge.MSUN_G
PC_CM = _bridge.UNIT_LENGTH_CM / 1.0e3
G_CGS = 6.67430e-8
XH_DEFAULT = _bridge.XH_DEFAULT

# Dataset physical scales (Hirashima+2023 / The Well supernova_explosion_64)
BOX_SIZE_PC = 60.0
BOX_SIZE_KPC = BOX_SIZE_PC * 1.0e-3
HALF_KPC = 0.5 * BOX_SIZE_KPC
M_UNIT_MSUN = 1.0e6
L_UNIT_PC = 60.0

M_UNIT_G = M_UNIT_MSUN * MSUN_G
L_UNIT_CM = L_UNIT_PC * PC_CM
RHO_UNIT_CGS = M_UNIT_G / (L_UNIT_CM ** 3)
V_UNIT_KMS = math.sqrt(G_CGS * M_UNIT_G / L_UNIT_CM) / 1.0e5
NH_PER_RHO_SIM = RHO_UNIT_CGS * XH_DEFAULT / PROTON_MASS_G

# SimFormat::AthenaPP (code_id = 5): SfGasModel::None & is_cartesian_grid = true (crates/cgs-core/src/snapshot.rs)
SIMFORMAT_ATHENA_PP = 5
MAX_GRID_DIM = 512


def _check_path(path: Path | str, name: str) -> Path:
    raw = str(path)
    if not raw.strip() or "\x00" in raw:
        raise ValueError(f"Invalid {name} path: {path!r}")
    return Path(raw)


def _atomic_write(path: Path, write_fn) -> None:
    """Write ``path`` atomically via a sibling temporary file + fsync, cleaning up on error."""
    out_path = _check_path(path, "output")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=out_path.parent, prefix=f".{out_path.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            write_fn(fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, out_path)
    except Exception:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def _reject_external_link(
    f: h5py.File,
    path: str,
    _visited: frozenset[tuple[str, tuple[str, ...]]] = frozenset(),
) -> None:
    """Reject HDF5 external/unsupported links and external-targeting or cyclic soft links along ``path``."""
    parts = [p for p in path.split("/") if p and p != "."]
    if not parts:
        raise ValueError(f"Invalid HDF5 path {path!r}")
    prefix = ""
    for idx, part in enumerate(parts):
        prefix = f"{prefix}/{part}"
        try:
            link = f.get(prefix, getlink=True)
        except KeyError:
            return
        if link is None:
            return
        if isinstance(link, h5py.ExternalLink):
            raise ValueError(f"Refusing HDF5 external link at {prefix!r}")
        if isinstance(link, h5py.SoftLink):
            remaining = tuple(parts[idx + 1:])
            state = (prefix, remaining)
            if state in _visited or len(_visited) >= 32:
                raise ValueError(f"Refusing cyclic or overly deep HDF5 soft link at {prefix!r}")
            link_parts = [p for p in link.path.split("/") if p and p != "."]
            base_parts = link_parts if link.path.startswith("/") else parts[:idx] + link_parts
            target_parts = [*base_parts, *remaining]
            if not target_parts:
                raise ValueError(f"Invalid HDF5 soft link target at {prefix!r}: {link.path!r}")
            target = "/" + "/".join(target_parts)
            _reject_external_link(f, target, _visited | {state})
            return
        if not isinstance(link, h5py.HardLink):
            raise ValueError(f"Refusing unsupported HDF5 link at {prefix!r}: {type(link).__name__}")


def _validate_hdf5_dataset(
    obj: object,
    path: str,
    f: h5py.File,
    label: str = "HDF5 path",
) -> h5py.Dataset:
    if not isinstance(obj, h5py.Dataset):
        raise ValueError(f"{label} {path!r} is not a dataset")
    if obj.file.id != f.id:
        raise ValueError(f"Refusing HDF5 dataset resolving to external file at {path!r}")
    if obj.is_virtual:
        raise ValueError(f"Refusing HDF5 virtual dataset at {path!r}")
    if getattr(obj, "external", None):
        raise ValueError(f"Refusing HDF5 external-storage dataset at {path!r}")
    return obj


def _require_dataset(f: h5py.File, path: str) -> h5py.Dataset:
    _reject_external_link(f, path)
    if path not in f:
        raise ValueError(f"Missing required HDF5 dataset {path!r}")
    return _validate_hdf5_dataset(f[path], path, f)


def sha256_file(path: Path) -> str:
    """Compute lowercase SHA-256 hex digest of a file in 4 MiB chunks."""
    file_path = _check_path(path, "input")
    if not stat.S_ISREG(file_path.stat().st_mode):
        raise ValueError(f"Expected a regular file for hashing: {file_path}")
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f"Expected a regular file for hashing: {file_path}")
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def _read_scalar_float(f: h5py.File, path: str, attr_name: str, default: float) -> float:
    """Read a scalar simulation parameter from `scalars/<name>` or root attrs."""
    _reject_external_link(f, path)
    if path in f:
        obj = _validate_hdf5_dataset(f[path], path, f, label="HDF5 scalar path")
        if obj.size == 0:
            raise ValueError(f"Empty scalar dataset {path!r}")
        raw = obj[()] if obj.ndim == 0 else obj[(0,) * obj.ndim]
    else:
        raw = f.attrs.get(attr_name, default)
    if isinstance(raw, (bool, np.bool_)):
        raise ValueError(f"Scalar parameter {path} must be numeric, got {raw!r}")
    arr = np.asarray(raw)
    if arr.dtype.kind not in ("i", "u", "f"):
        raise ValueError(f"Scalar parameter {path} must be real numeric, got dtype={arr.dtype}")
    if arr.size == 0:
        raise ValueError(f"Empty scalar parameter {path!r}")
    val = float(arr.reshape(-1)[0])
    if not math.isfinite(val):
        raise ValueError(f"Non-finite scalar parameter {path} ({val!r})")
    return val


def _require_finite(name: str, arr: np.ndarray) -> np.ndarray:
    """Ensure array contains only finite real numeric values."""
    arr = np.asarray(arr)
    if arr.dtype.kind not in ("i", "u", "f"):
        raise ValueError(f"Input field {name!r} must be real numeric, got dtype={arr.dtype}")
    if not np.isfinite(arr).all():
        raise ValueError(f"Input field {name!r} contains non-finite values")
    return arr


def _axis_to_cell_centers_kpc(name: str, axis: np.ndarray) -> np.ndarray:
    """Map a normalized uniform 1D axis in `[-1, 1]` or `[-1+1/N, 1-1/N]` to cell centers in kpc."""
    axis = np.asarray(axis)
    if axis.dtype.kind not in ("i", "u", "f"):
        raise ValueError(f"Axis {name!r} must be real numeric, got dtype={axis.dtype}")
    axis = axis.astype(np.float64, copy=False)
    if axis.ndim != 1 or len(axis) == 0:
        raise ValueError(f"Expected non-empty 1D axis for {name!r}, got shape {axis.shape}")
    if not np.isfinite(axis).all():
        raise ValueError(f"Axis {name!r} contains non-finite values")
    n = len(axis)
    if n == 1:
        if abs(float(axis[0])) > 1.0 + 1.0e-5:
            raise ValueError(f"Single-cell axis {name!r} center {axis[0]} outside [-1, 1]")
        return np.array([0.0], dtype=np.float64)

    with np.errstate(over="ignore", invalid="ignore"):
        diffs = np.diff(axis)
    if (
        not np.isfinite(diffs).all()
        or not np.all(diffs > 0.0)
        or not np.allclose(diffs, diffs[0], rtol=1.0e-4, atol=1.0e-6)
    ):
        raise ValueError(f"Expected uniformly spaced increasing axis {name!r}")

    dx_kpc = BOX_SIZE_KPC / float(n)
    half_step = 1.0 / float(n)
    if np.isclose(axis[0], -1.0, atol=1.0e-5) and np.isclose(axis[-1], 1.0, atol=1.0e-5):
        return -HALF_KPC + (np.arange(n, dtype=np.float64) + 0.5) * dx_kpc
    if np.isclose(axis[0], -1.0 + half_step, atol=1.0e-5) and np.isclose(axis[-1], 1.0 - half_step, atol=1.0e-5):
        return axis * HALF_KPC
    raise ValueError(
        f"Axis {name!r} spans [{axis[0]}, {axis[-1]}]; expected [-1, 1] or cell-centered [-1+1/N, 1-1/N]"
    )


def convert_snapshot(
    input_hdf5: Path,
    out_dir: Path,
    traj: int = 0,
    timestep: int = 29,
) -> dict:
    """Convert one `(traj, timestep)` 3D volume from a Well `supernova_explosion_64` HDF5 file
    into `<out_dir>/gas.cgs1`, `<out_dir>/gas.cgs1.sha256`, and `<out_dir>/manifest.json`.
    """
    input_hdf5 = _check_path(input_hdf5, "input_hdf5")
    out_dir = _check_path(out_dir, "out_dir")
    if isinstance(traj, bool) or not isinstance(traj, int):
        raise ValueError(f"traj must be an integer, got {traj!r}")
    if isinstance(timestep, bool) or not isinstance(timestep, int):
        raise ValueError(f"timestep must be an integer, got {timestep!r}")

    st = input_hdf5.stat()
    if not stat.S_ISREG(st.st_mode):
        raise ValueError(f"Input HDF5 path is not a regular file: {input_hdf5}")
    source_sha256 = sha256_file(input_hdf5)
    source_bytes = st.st_size

    with h5py.File(input_hdf5, "r") as f:
        time_ds = _require_dataset(f, "dimensions/time")
        x_ds = _require_dataset(f, "dimensions/x")
        y_ds = _require_dataset(f, "dimensions/y")
        z_ds = _require_dataset(f, "dimensions/z")
        rho_ds = _require_dataset(f, "t0_fields/density")
        temp_ds = _require_dataset(f, "t0_fields/temperature")
        press_ds = _require_dataset(f, "t0_fields/pressure")
        vel_ds = _require_dataset(f, "t1_fields/velocity")

        if time_ds.ndim != 1 or time_ds.shape[0] == 0:
            raise ValueError(f"Expected non-empty 1D 'dimensions/time', got shape {time_ds.shape}")
        if x_ds.ndim != 1 or y_ds.ndim != 1 or z_ds.ndim != 1:
            raise ValueError("Expected 1D coordinate axes in dimensions/{x,y,z}")
        nx, ny, nz = int(x_ds.shape[0]), int(y_ds.shape[0]), int(z_ds.shape[0])
        if nx == 0 or not (nx == ny == nz):
            raise ValueError(f"Expected non-empty cubic grid, got {(nx, ny, nz)}")
        if nx > MAX_GRID_DIM:
            raise ValueError(f"Grid dimension {nx} exceeds safety limit MAX_GRID_DIM={MAX_GRID_DIM}")

        if rho_ds.ndim != 5 or temp_ds.ndim != 5 or press_ds.ndim != 5 or vel_ds.ndim != 6:
            raise ValueError(
                "Expected 5D scalar fields and 6D velocity field "
                f"(got rho={rho_ds.shape}, T={temp_ds.shape}, P={press_ds.shape}, vel={vel_ds.shape})"
            )
        ds_n_traj = int(rho_ds.shape[0])
        n_steps = int(time_ds.shape[0])
        if "n_trajectories" in f.attrs:
            raw_ntraj = f.attrs["n_trajectories"]
            if isinstance(raw_ntraj, (bool, np.bool_)) or not isinstance(raw_ntraj, (int, np.integer)):
                raise ValueError(f"Invalid n_trajectories attribute: {raw_ntraj!r}")
            attr_ntraj = int(raw_ntraj)
            if attr_ntraj <= 0:
                raise ValueError(f"n_trajectories attribute must be positive, got {attr_ntraj}")
            n_traj = min(attr_ntraj, ds_n_traj)
        else:
            n_traj = ds_n_traj
        if not (0 <= traj < n_traj):
            raise ValueError(f"traj={traj} out of range [0, {n_traj})")
        if not (0 <= timestep < n_steps):
            raise ValueError(f"timestep={timestep} out of range [0, {n_steps})")

        expected_scalar_shape = (nx, ny, nz)
        expected_vec_shape = (nx, ny, nz, 3)
        for field_name, ds, tail_shape in (
            ("t0_fields/density", rho_ds, expected_scalar_shape),
            ("t0_fields/temperature", temp_ds, expected_scalar_shape),
            ("t0_fields/pressure", press_ds, expected_scalar_shape),
            ("t1_fields/velocity", vel_ds, expected_vec_shape),
        ):
            if ds.shape[0] != ds_n_traj or ds.shape[1] != n_steps or ds.shape[2:] != tail_shape:
                raise ValueError(
                    f"Field {field_name!r} has shape {ds.shape}, "
                    f"expected ({ds_n_traj}, {n_steps}, {', '.join(map(str, tail_shape))})"
                )

        x_axis = _require_finite("dimensions/x", x_ds[...]).astype(np.float64, copy=False)
        y_axis = _require_finite("dimensions/y", y_ds[...]).astype(np.float64, copy=False)
        z_axis = _require_finite("dimensions/z", z_ds[...]).astype(np.float64, copy=False)
        time_raw = _require_finite("dimensions/time", np.asarray(time_ds[timestep]))
        time_myr = float(time_raw)

        rho_sim = _require_finite("t0_fields/density", rho_ds[traj, timestep]).astype(np.float64, copy=False)
        temp_k_3d = _require_finite("t0_fields/temperature", temp_ds[traj, timestep]).astype(np.float64, copy=False)
        press_sim = _require_finite("t0_fields/pressure", press_ds[traj, timestep]).astype(np.float64, copy=False)
        vel_sim = _require_finite("t1_fields/velocity", vel_ds[traj, timestep]).astype(np.float64, copy=False)

        scalar_z = _read_scalar_float(f, "scalars/Z", "Z", 1.0)
        scalar_msun = _read_scalar_float(f, "scalars/Msun", "Msun", 0.1)
        scalar_rho0 = _read_scalar_float(f, "scalars/rho0", "rho0", 44.5)
        scalar_t0 = _read_scalar_float(f, "scalars/T0", "T0", 100.0)
        for sname, sval in (
            ("scalars/Z", scalar_z),
            ("scalars/Msun", scalar_msun),
            ("scalars/rho0", scalar_rho0),
            ("scalars/T0", scalar_t0),
        ):
            if sval < 0.0:
                raise ValueError(f"Scalar parameter {sname} must be non-negative, got {sval!r}")

    if (rho_sim < 0.0).any():
        raise ValueError("Input field 't0_fields/density' contains negative values")

    # Build 3D cell-centered coordinate grids tiling [-HALF_KPC, +HALF_KPC]^3 in physical kpc
    x_centers_kpc = _axis_to_cell_centers_kpc("dimensions/x", x_axis)
    y_centers_kpc = _axis_to_cell_centers_kpc("dimensions/y", y_axis)
    z_centers_kpc = _axis_to_cell_centers_kpc("dimensions/z", z_axis)
    xg, yg, zg = np.meshgrid(x_centers_kpc, y_centers_kpc, z_centers_kpc, indexing="ij")
    num_cells = nx * ny * nz
    dx_kpc = BOX_SIZE_KPC / float(nx)
    cell_mass_scale_msun = M_UNIT_MSUN / float(num_cells)

    rho_flat = np.maximum(rho_sim.reshape(-1), 1.0e-30)
    with np.errstate(over="ignore"):
        vx_kms = np.ascontiguousarray((vel_sim[..., 0] * V_UNIT_KMS).reshape(-1), dtype="<f4")
        vy_kms = np.ascontiguousarray((vel_sim[..., 1] * V_UNIT_KMS).reshape(-1), dtype="<f4")
        vz_kms = np.ascontiguousarray((vel_sim[..., 2] * V_UNIT_KMS).reshape(-1), dtype="<f4")
        nh_cm3 = np.ascontiguousarray(rho_flat * NH_PER_RHO_SIM, dtype="<f4")
        temp_k = np.ascontiguousarray(np.maximum(temp_k_3d.reshape(-1), 1.0), dtype="<f4")
        mass_msun = np.ascontiguousarray(rho_flat * cell_mass_scale_msun, dtype="<f4")

    arrays = {
        "x_kpc": np.ascontiguousarray(xg.reshape(-1), dtype="<f4"),
        "y_kpc": np.ascontiguousarray(yg.reshape(-1), dtype="<f4"),
        "z_kpc": np.ascontiguousarray(zg.reshape(-1), dtype="<f4"),
        "vx_kms": vx_kms,
        "vy_kms": vy_kms,
        "vz_kms": vz_kms,
        "nh_cm3": nh_cm3,
        "temp_k": temp_k,
        "z_zsun": np.full(num_cells, scalar_z, dtype="<f4"),
        "hsml_kpc": np.full(num_cells, dx_kpc, dtype="<f4"),
        "mass_msun": mass_msun,
        # x_hi is NOT stored in The Well dataset; 0.0 triggers HaloSight CLOUDY equilibrium lookup cleanly.
        "x_hi": np.zeros(num_cells, dtype="<f4"),
    }
    for name, arr in arrays.items():
        if len(arr) != num_cells or not np.isfinite(arr).all():
            raise ValueError(f"Output array {name!r} invalid length or contains non-finite values")

    flags = _bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS
    meta = {
        "num_cells": num_cells,
        "redshift": 0.0,
        "box_size_kpc": BOX_SIZE_KPC,
        "center_kpc": (0.0, 0.0, 0.0),
        "rvir_kpc": HALF_KPC,
        "code_type": SIMFORMAT_ATHENA_PP,
        "periodic": False,
        "cosmology": None,
        "xhat": (1.0, 0.0, 0.0),
        "yhat": (0.0, 1.0, 0.0),
        "lhat": (0.0, 0.0, 1.0),
        "vsys_kms": (0.0, 0.0, 0.0),
        "file_to_local_basis": (
            (1.0, 0.0, 0.0),
            (0.0, 1.0, 0.0),
            (0.0, 0.0, 1.0),
        ),
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    cgs1_path = out_dir / "gas.cgs1"
    _atomic_write(cgs1_path, lambda out: _bridge.write_cgs1(out, meta, arrays))

    bundle_bytes = cgs1_path.stat().st_size
    bundle_sha256 = sha256_file(cgs1_path)
    sha_bytes = f"{bundle_sha256}  gas.cgs1\n".encode("utf-8")
    _atomic_write(out_dir / "gas.cgs1.sha256", lambda out: out.write(sha_bytes))

    object_id = f"SN64_Msun{scalar_msun}_t{timestep:02d}"
    source_rel = (
        f"data/test/{input_hdf5.name}"
        if input_hdf5.name.startswith("supernova_explosion_")
        else input_hdf5.name
    )
    speed_kms = np.sqrt(vx_kms.astype(np.float64) ** 2 + vy_kms.astype(np.float64) ** 2 + vz_kms.astype(np.float64) ** 2)

    manifest = {
        "schema": "halosight.cgs1_bundle/1",
        "dataset": "polymathic-ai/supernova_explosion_64",
        "source_collection": "The Well (Polymathic AI, Ohana et al. 2024, arXiv:2412.00568)",
        "license": "CC-BY-4.0",
        "changes_made": (
            f"Extracted traj={traj}, timestep={timestep}; mapped normalized [-1, 1] grid axes to "
            f"cell-centered [-0.030 + dx/2, +0.030 - dx/2] kpc coordinates (dx={dx_kpc:.7f} kpc); "
            f"converted ASURA-FDPS code units to physical CGS1 v4 (X_H={XH_DEFAULT}, "
            "hsml_kpc=dx_kpc, x_hi=0.0 for CLOUDY ionization equilibrium); omitted optional MHD/particle blocks."
        ),
        "source_repo_url": "https://huggingface.co/datasets/polymathic-ai/supernova_explosion_64",
        "source_file_url": (
            f"https://huggingface.co/datasets/polymathic-ai/supernova_explosion_64/resolve/main/{source_rel}"
        ),
        "source_file": input_hdf5.name,
        "source_bytes": source_bytes,
        "source_sha256": source_sha256,
        "papers": [
            {
                "title": (
                    "3D-Spatiotemporal forecasting the expansion of supernova shells using deep learning "
                    "towards high-resolution galaxy simulations"
                ),
                "authors": "Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., & Makino, J.",
                "journal": "MNRAS",
                "volume": 526,
                "issue": 3,
                "pages": "4054-4066",
                "year": 2023,
                "doi": "10.1093/mnras/stad2864",
                "arxiv": "2302.00026",
            },
            {
                "title": (
                    "Surrogate Modeling for Computationally Expensive Simulations of Supernovae "
                    "in High-Resolution Galaxy Simulations"
                ),
                "authors": "Hirashima, K. et al.",
                "year": 2023,
                "arxiv": "2311.08460",
            },
            {
                "title": "The Well: a Large-Scale Collection of Diverse Physics Simulations for Machine Learning",
                "authors": "Ohana, R. et al.",
                "year": 2024,
                "arxiv": "2412.00568",
            },
        ],
        "selection": {
            "trajectory_index": traj,
            "timestep_index": timestep,
            "time_myr": time_myr,
            "grid_shape": [nx, ny, nz],
            "boundary_conditions": "OPEN",
            "simulation_scalars": {
                "Msun_sph_particle_mass": scalar_msun,
                "rho0_initial_cm3": scalar_rho0,
                "T0_initial_K": scalar_t0,
                "Z_zsun": scalar_z,
            },
        },
        "cgs1": {
            "file": "gas.cgs1",
            "version": _bridge.CGS1_VERSION,
            "bytes": bundle_bytes,
            "sha256": bundle_sha256,
            "num_cells": num_cells,
            "code_id": SIMFORMAT_ATHENA_PP,
            "code_name": "AthenaPP (uniform Cartesian grid; sf_gas_model=None, is_cartesian_grid=true)",
            "flags": flags,
            "flag_names": ["VSYS", "FILE_BASIS"],
            "box_size_kpc": BOX_SIZE_KPC,
            "half_kpc": HALF_KPC,
            "rvir_kpc": HALF_KPC,
            "center_kpc": [0.0, 0.0, 0.0],
            "redshift": 0.0,
            "periodic": False,
        },
        "physics_and_units": {
            "box_size_pc": BOX_SIZE_PC,
            "dx_pc": BOX_SIZE_PC / float(nx),
            "hsml_kpc": dx_kpc,
            "m_unit_msun": M_UNIT_MSUN,
            "l_unit_pc": L_UNIT_PC,
            "v_unit_kms": V_UNIT_KMS,
            "rho_unit_cgs": RHO_UNIT_CGS,
            "x_h_assumed": XH_DEFAULT,
            "nh_per_rho_sim_cm3": NH_PER_RHO_SIM,
            "cell_mass_msun_per_rho_sim": cell_mass_scale_msun,
            "gamma_eos": 5.0 / 3.0,
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": (
                "cell_centered_from_native_grid: uniform HDF5 dimensions/{x,y,z} in [-1, 1] mapped to "
                "voxel centers -0.030 + (i + 0.5) * dx_kpc so voxels tile [-0.030, +0.030]^3 kpc (60 pc box)"
            ),
            "vx_kms, vy_kms, vz_kms": (
                f"native_hdf5_unit_converted: t1_fields/velocity * v_u ({V_UNIT_KMS:.5f} km/s "
                "from G=1, M_u=1e6 Msun, L_u=60 pc)"
            ),
            "temp_k": "native_hdf5: t0_fields/temperature directly in Kelvin [K] (floored at 1.0 K)",
            "nh_cm3": (
                f"derived_from_native_density: max(t0_fields/density, 1e-30) * rho_u * X_H / m_H "
                f"with assumed X_H = {XH_DEFAULT}"
            ),
            "mass_msun": f"derived_from_native_density: max(t0_fields/density, 1e-30) * (1e6 Msun / {num_cells})",
            "hsml_kpc": (
                f"derived_uniform_grid_voxel_width: dx = 0.060 / {nx} = {dx_kpc:.7f} kpc ({BOX_SIZE_PC / nx:.4f} pc); "
                "N>=60 uses volume.rs dx^3 fallback while N<60 uses (pi/6)*hsml^3 branch"
            ),
            "z_zsun": f"uniform_scalar_broadcast: HDF5 scalars/Z = {scalar_z} Zsun (no per-cell chemical tracking)",
            "x_hi": "missing_in_hdf5: written as 0.0 so cgs-core computes HI via CLOUDY equilibrium (hi_source='cloudy_table')",
            "element_abundances": (
                "missing_in_hdf5: flag unset; cgs-core uses solar-scaled abundances (abundance_source='solar_scaled_Z')"
            ),
            "ne_cm3, bfield_ug, sfr_msun_yr, dust_msun, stars, black_holes": (
                "absent_in_hdf5: pure-hydro grid without MHD/SF/dust/particles; optional blocks omitted"
            ),
        },
        "summary_stats": {
            "total_mass_msun": float(mass_msun.astype(np.float64).sum()),
            "nh_cm3": {"min": float(nh_cm3.min()), "median": float(np.median(nh_cm3)), "max": float(nh_cm3.max())},
            "temp_k": {"min": float(temp_k.min()), "median": float(np.median(temp_k)), "max": float(temp_k.max())},
            "pressure_sim": {
                "min": float(press_sim.min()),
                "median": float(np.median(press_sim)),
                "max": float(press_sim.max()),
            },
            "speed_kms": {
                "median": float(np.median(speed_kms)),
                "max": float(speed_kms.max()),
            },
        },
        "galaxy_compat": {
            "sim": "TheWell-ASURA-FDPS",
            "snapshot": timestep,
            "redshift": 0.0,
            "subhalo_id": object_id,
            "center_kpc": [0.0, 0.0, 0.0],
            "R200c_kpc": HALF_KPC,
            "xhat": [1.0, 0.0, 0.0],
            "yhat": [0.0, 1.0, 0.0],
            "Lhat": [0.0, 0.0, 1.0],
            "SubhaloVel_kms": [0.0, 0.0, 0.0],
        },
    }
    manifest_path = out_dir / "manifest.json"
    manifest_bytes = (
        json.dumps(_bridge._sanitize_json(manifest), indent=2, allow_nan=False) + "\n"
    ).encode("utf-8")
    _atomic_write(manifest_path, lambda out: out.write(manifest_bytes))
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input_hdf5", type=Path, help="Path to The Well supernova_explosion_64 HDF5 file")
    ap.add_argument("out_dir", type=Path, help="Output directory for gas.cgs1, gas.cgs1.sha256, and manifest.json")
    ap.add_argument("--traj", type=int, default=0, help="Trajectory index (default: 0)")
    ap.add_argument("--timestep", type=int, default=29, help="Timestep index (default: 29)")
    args = ap.parse_args(argv)
    try:
        manifest = convert_snapshot(args.input_hdf5, args.out_dir, traj=args.traj, timestep=args.timestep)
    except (ValueError, OSError, KeyError, TypeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(
        json.dumps(
            {
                "cgs1": str(args.out_dir / "gas.cgs1"),
                "manifest": str(args.out_dir / "manifest.json"),
                "num_cells": manifest["cgs1"]["num_cells"],
                "bytes": manifest["cgs1"]["bytes"],
                "sha256": manifest["cgs1"]["sha256"],
                "time_myr": manifest["selection"]["time_myr"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
