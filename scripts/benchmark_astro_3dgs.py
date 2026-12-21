#!/usr/bin/env python3
"""Reproducible Astro-3DGS vs. Grid/SPH Benchmark Harness (Wave 94E).

Zero-external-dependency (Python stdlib + NumPy) scientific benchmark evaluating
HaloSight's **Training-Free Moment-Conserving Hierarchical 3D Gaussian Splatting**
(Astro-3DGS) for 3D and 2D astrophysical rendering.

Scientific Boundary:
  Astro-3DGS is strictly **training-free** and strictly scoped to **3D & 2D
  rendering** (column density, surface brightness, dust-attenuated multi-phase
  visualization). All 1D synthetic absorption spectroscopy and QSO sightline
  raycasting remain 100% on native simulation particles / Voronoi cells.

Benchmarks evaluated across multi-phase disk + filament + clump galaxy particle
distributions (e.g. 10k -> 100k particles) and octree LOD compression ratios
(1x, 4x, 16x, 64x):
  1. Exact 0th (mass), 1st (center of mass), and 2nd (anisotropic covariance)
     moment conservation error (< 1e-12 relative in float64), plus serialized
     CGSSPLT1 64-byte round-trip moment validation (f64 mass < 1e-12; f32
     positions/scales/quaternions < 1e-5).
  2. 2D projected column-density accuracy (relative L2 error and PSNR in dB)
     against full-particle (1x) exact analytical EWA Gaussian projection.
  3. Memory footprint (MB) in the CGSSPLT1 binary format (40 B header + 64 B /
     splat) and compression ratio vs. uniform 256^3 float32 (64 MB) and uint8
     (16 MB) voxel grids.
  4. CPU build time (ms) and throughput verifying zero-training O(N log N)
     Morton-ordered hierarchy construction with O(N) moment accumulation.

Usage:
  python3 scripts/benchmark_astro_3dgs.py
  python3 scripts/benchmark_astro_3dgs.py --counts 10000 30000 100000 --ratios 1 4 16 64
  python3 scripts/benchmark_astro_3dgs.py --hdf5 snap_600.hdf5 --ratios 1 4 16 64
  python3 scripts/benchmark_astro_3dgs.py --json-out bench.json --md-out bench.md
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import stat
import statistics
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import numpy as np

# Exact CGSSPLT1 binary format sizes from crates/cgs-core/src/gaussian_splat.rs
SPLAT_PACK_HEADER_BYTES = 40
SPLAT_RECORD_BYTES = 64

# Reference uniform 256^3 voxel grid baselines
VOXEL_GRID_SIDE = 256
VOXEL_GRID_CELLS = VOXEL_GRID_SIDE ** 3
GRID_256_F32_BYTES = VOXEL_GRID_CELLS * 4  # 67,108,864 B = 64.00 MiB
GRID_256_U8_BYTES = VOXEL_GRID_CELLS * 1   # 16,777,216 B = 16.00 MiB
BYTES_PER_MB = 1024 * 1024

DEFAULT_COUNTS = (10_000, 30_000, 100_000)
DEFAULT_RATIOS = (1, 4, 16, 64)
DEFAULT_GRID_SIZE = 128
DEFAULT_FOV_KPC = 70.0
DEFAULT_SEED = 42
DEFAULT_WARMUP = 1
DEFAULT_REPEATS = 3
DEFAULT_OCTREE_MAX_DEPTH = 10
MIN_SIGMA_KPC = 1.0e-12
MIN_VARIANCE_KPC2 = MIN_SIGMA_KPC * MIN_SIGMA_KPC
CGSSPLT1_F32_MOMENT_TOL = 1.0e-5

# Physical & default Gadget/GIZMO/Arepo code-unit constants
KPC_IN_CM = 3.085677581491367e21
MSUN_IN_G = 1.98847e33
DEFAULT_UNIT_LENGTH_IN_CM = KPC_IN_CM            # 1 kpc/h
DEFAULT_UNIT_MASS_IN_G = 1.0e10 * MSUN_IN_G      # 1e10 Msun/h
DEFAULT_HSML_TO_SIGMA = 0.5                      # Matches crates/cgs-core/src/gaussian_splat.rs


class H5pyUnavailableError(RuntimeError):
    """Raised when --hdf5 mode is requested but optional dependency h5py is absent."""


@dataclass(frozen=True)
class Hdf5SnapshotMetadata:
    """Physical metadata and unit-scaling provenance for an HDF5 gas snapshot."""

    path: str
    sim_code: str
    radius_source: str
    total_gas_particles: int
    loaded_particles: int
    box_size_kpc: float | None
    hubble_param: float
    redshift: float
    scale_factor: float
    unit_length_in_cm: float
    unit_mass_in_g: float
    length_scale_kpc: float
    mass_scale_msun: float
    hsml_to_sigma: float
    original_com_kpc: tuple[float, float, float]

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "sim_code": self.sim_code,
            "radius_source": self.radius_source,
            "total_gas_particles": self.total_gas_particles,
            "loaded_particles": self.loaded_particles,
            "box_size_kpc": self.box_size_kpc,
            "hubble_param": self.hubble_param,
            "redshift": self.redshift,
            "scale_factor": self.scale_factor,
            "unit_length_in_cm": self.unit_length_in_cm,
            "unit_mass_in_g": self.unit_mass_in_g,
            "length_scale_kpc": self.length_scale_kpc,
            "mass_scale_msun": self.mass_scale_msun,
            "hsml_to_sigma": self.hsml_to_sigma,
            "original_com_kpc": list(self.original_com_kpc),
        }


@dataclass(frozen=True)
class ParticleEnsemble:
    """Multi-phase 3D astrophysical particle distribution with SPD covariances."""

    positions_kpc: np.ndarray    # (N, 3) float64
    weights_msun: np.ndarray     # (N,) float64, strictly positive
    covariances_kpc2: np.ndarray # (N, 3, 3) float64, symmetric positive definite
    phases: np.ndarray           # (N,) uint8: 0=disk, 1=filament, 2=clump

    @property
    def count(self) -> int:
        return int(self.positions_kpc.shape[0])


@dataclass(frozen=True)
class GlobalMoments:
    """Exact global 0th, 1st, and 2nd moments of a 3D Gaussian mixture."""

    total_mass: float
    center_of_mass: np.ndarray  # (3,) float64
    covariance: np.ndarray      # (3, 3) float64
    rms_radius_kpc: float


@dataclass(frozen=True)
class SplatHierarchyLevel:
    """Moment-conserving octree LOD level of anisotropic 3D Gaussians."""

    positions_kpc: np.ndarray    # (M, 3) float64
    weights_msun: np.ndarray     # (M,) float64
    covariances_kpc2: np.ndarray # (M, 3, 3) float64
    target_ratio: float
    achieved_ratio: float
    octree_base_depth: int
    build_time_ms: float

    @property
    def count(self) -> int:
        return int(self.positions_kpc.shape[0])


def _orthonormal_frames_from_tangents(tangents: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Construct right-handed orthonormal bases (e1, e2, e3) with e1 along tangent."""
    norms = np.linalg.norm(tangents, axis=1, keepdims=True)
    e1 = tangents / np.maximum(norms, 1.0e-12)
    ref = np.zeros_like(e1)
    use_x = np.abs(e1[:, 2]) > 0.9
    ref[~use_x, 2] = 1.0
    ref[use_x, 0] = 1.0
    e2 = np.cross(ref, e1)
    e2 /= np.maximum(np.linalg.norm(e2, axis=1, keepdims=True), 1.0e-12)
    e3 = np.cross(e1, e2)
    return e1, e2, e3


def _build_anisotropic_covariances(
    e1: np.ndarray,
    e2: np.ndarray,
    e3: np.ndarray,
    sig1: np.ndarray,
    sig2: np.ndarray,
    sig3: np.ndarray,
) -> np.ndarray:
    """Build (N, 3, 3) SPD covariance matrices sum_a sig_a^2 * (e_a e_a^T)."""
    v1 = np.maximum(sig1, 1.0e-6) ** 2
    v2 = np.maximum(sig2, 1.0e-6) ** 2
    v3 = np.maximum(sig3, 1.0e-6) ** 2
    cov = (
        v1[:, None, None] * (e1[:, :, None] * e1[:, None, :])
        + v2[:, None, None] * (e2[:, :, None] * e2[:, None, :])
        + v3[:, None, None] * (e3[:, :, None] * e3[:, None, :])
    )
    return 0.5 * (cov + np.swapaxes(cov, 1, 2))


def generate_multiphase_galaxy(n_particles: int, seed: int = DEFAULT_SEED) -> ParticleEnsemble:
    """Generate a realistic deterministic multi-phase disk + filament + clump galaxy.

    Components:
      - 50% exponential spiral disk (tangentially elongated SPH kernels)
      - 30% cosmic-web CGM filaments (strongly anisotropic along filament tangent)
      - 20% compact cold ISM/CGM clumps (mildly triaxial compact clouds)
    """
    if n_particles < 16:
        raise ValueError(f"n_particles must be >= 16, got {n_particles}")

    rng = np.random.default_rng(seed)
    n_disk = int(round(0.50 * n_particles))
    n_fil = int(round(0.30 * n_particles))
    n_clump = n_particles - n_disk - n_fil

    # --- 1. Exponential Spiral Disk ---
    r_scale = 5.5
    r_disk = np.clip(rng.gamma(shape=2.0, scale=r_scale, size=n_disk), 0.15, 28.0)
    arm_idx = rng.integers(0, 2, size=n_disk)
    pitch = 0.35
    arm_theta = arm_idx * math.pi + np.log(r_disk / 1.5 + 1.0) / pitch
    theta_disk = arm_theta + rng.normal(0.0, 0.42, size=n_disk)
    x_d = r_disk * np.cos(theta_disk)
    y_d = r_disk * np.sin(theta_disk)
    h_z = 0.35 + 0.025 * r_disk
    z_d = rng.normal(0.0, h_z)
    pos_disk = np.column_stack((x_d, y_d, z_d))

    # Tangential elongation along spiral arms, thin vertically
    tang_disk = np.column_stack((-np.sin(theta_disk), np.cos(theta_disk), np.zeros(n_disk)))
    e1_d, e2_d, e3_d = _orthonormal_frames_from_tangents(tang_disk)
    h_base_d = 0.22 + 0.03 * r_disk
    cov_disk = _build_anisotropic_covariances(
        e1_d, e2_d, e3_d,
        sig1=1.8 * h_base_d,
        sig2=0.9 * h_base_d,
        sig3=0.45 * h_base_d,
    )
    w_disk = rng.lognormal(mean=0.0, sigma=0.35, size=n_disk) * (1.0e5 / (1.0 + 0.08 * r_disk))
    phase_disk = np.zeros(n_disk, dtype=np.uint8)

    # --- 2. Anisotropic Cosmic-Web CGM Filaments ---
    fil_dirs = np.array(
        [
            [0.82, 0.42, 0.39],
            [-0.74, 0.58, -0.34],
            [-0.18, -0.86, 0.48],
        ],
        dtype=np.float64,
    )
    fil_dirs /= np.linalg.norm(fil_dirs, axis=1, keepdims=True)
    fil_choice = rng.integers(0, len(fil_dirs), size=n_fil)
    t_param = rng.uniform(0.08, 1.0, size=n_fil)
    length_kpc = 32.0
    s_along = t_param * length_kpc
    base_dir = fil_dirs[fil_choice]

    # Gentle helical bend along each filament
    e1_f0, e2_f0, e3_f0 = _orthonormal_frames_from_tangents(base_dir)
    bend_amp = 2.4
    bend_phase = 2.2 * t_param + fil_choice * 1.7
    spine = (
        s_along[:, None] * base_dir
        + (bend_amp * np.sin(bend_phase))[:, None] * e2_f0
        + (bend_amp * 0.5 * np.cos(bend_phase))[:, None] * e3_f0
    )
    # Analytical tangent along curved spine
    ds_dt = length_kpc
    tang_fil = (
        ds_dt * base_dir
        + (bend_amp * 2.2 * np.cos(bend_phase))[:, None] * e2_f0
        - (bend_amp * 0.5 * 2.2 * np.sin(bend_phase))[:, None] * e3_f0
    )
    e1_f, e2_f, e3_f = _orthonormal_frames_from_tangents(tang_fil)
    sigma_perp = 0.75 + 0.65 * t_param
    offset_2 = rng.normal(0.0, sigma_perp)
    offset_3 = rng.normal(0.0, sigma_perp)
    pos_fil = spine + offset_2[:, None] * e2_f + offset_3[:, None] * e3_f

    h_fil = 0.35 + 0.35 * t_param
    cov_fil = _build_anisotropic_covariances(
        e1_f, e2_f, e3_f,
        sig1=3.2 * h_fil,
        sig2=0.75 * h_fil,
        sig3=0.75 * h_fil,
    )
    w_fil = rng.lognormal(mean=0.0, sigma=0.4, size=n_fil) * (6.0e4 / (0.4 + t_param))
    phase_fil = np.ones(n_fil, dtype=np.uint8)

    # --- 3. Compact Cold ISM/CGM Clumps ---
    n_clump_centers = 16
    c_r = rng.uniform(3.0, 26.0, size=n_clump_centers)
    c_theta = rng.uniform(0.0, 2.0 * math.pi, size=n_clump_centers)
    c_phi = np.arccos(rng.uniform(-0.85, 0.85, size=n_clump_centers))
    centers = np.column_stack(
        (
            c_r * np.sin(c_phi) * np.cos(c_theta),
            c_r * np.sin(c_phi) * np.sin(c_theta),
            c_r * np.cos(c_phi),
        )
    )
    clump_radii = rng.uniform(0.45, 1.35, size=n_clump_centers)
    c_idx = rng.integers(0, n_clump_centers, size=n_clump)
    pos_clump = centers[c_idx] + rng.normal(0.0, 1.0, size=(n_clump, 3)) * clump_radii[c_idx, None]

    rand_axes = rng.normal(0.0, 1.0, size=(n_clump, 3))
    e1_c, e2_c, e3_c = _orthonormal_frames_from_tangents(rand_axes)
    h_clump = 0.25 * clump_radii[c_idx]
    cov_clump = _build_anisotropic_covariances(
        e1_c, e2_c, e3_c,
        sig1=1.25 * h_clump,
        sig2=1.00 * h_clump,
        sig3=0.80 * h_clump,
    )
    w_clump = rng.lognormal(mean=0.2, sigma=0.35, size=n_clump) * 1.4e5
    phase_clump = np.full(n_clump, 2, dtype=np.uint8)

    positions = np.vstack((pos_disk, pos_fil, pos_clump)).astype(np.float64, copy=False)
    weights = np.concatenate((w_disk, w_fil, w_clump)).astype(np.float64, copy=False)
    covariances = np.concatenate((cov_disk, cov_fil, cov_clump), axis=0).astype(np.float64, copy=False)
    phases = np.concatenate((phase_disk, phase_fil, phase_clump))

    # Normalize total mass to a canonical 1.0e10 Msun galaxy gas budget
    weights *= 1.0e10 / float(np.sum(weights))

    return ParticleEnsemble(
        positions_kpc=positions,
        weights_msun=weights,
        covariances_kpc2=covariances,
        phases=phases,
    )


def _import_h5py() -> Any:
    """Lazily import optional h5py dependency with a clear error if absent."""
    try:
        import h5py  # type: ignore[import-not-found]
    except ImportError as exc:
        raise H5pyUnavailableError(
            "Optional dependency 'h5py' is required for --hdf5 snapshot mode. "
            "Install it with: pip install h5py"
        ) from exc
    return h5py


def _atomic_write_text(path: Path, content: str) -> None:
    """Atomically write UTF-8 text to `path`, preserving existing file mode when present."""
    if path.is_symlink():
        raise ValueError(f"Refusing to write through symlink: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    existing_mode: int | None = None
    try:
        existing_mode = stat.S_IMODE(path.stat().st_mode)
    except OSError:
        existing_mode = None

    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        if existing_mode is not None:
            os.chmod(tmp_path, existing_mode)
        else:
            current_umask = os.umask(0)
            os.umask(current_umask)
            os.chmod(tmp_path, 0o666 & ~current_umask)
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def _read_scalar_attr(attrs_list: Sequence[Any], names: Sequence[str], default: float | None = None) -> float | None:
    """Read a scalar float attribute from the first matching HDF5 attribute mapping."""
    for attrs in attrs_list:
        for name in names:
            if name in attrs:
                raw = attrs[name]
                if isinstance(raw, (bool, complex)):
                    continue
                arr = np.asarray(raw)
                if arr.size == 0 or arr.dtype.kind in ("b", "c"):
                    continue
                try:
                    val = float(arr.flat[0])
                except (TypeError, ValueError):
                    continue
                if math.isfinite(val):
                    return val
    return default


def _detect_hdf5_sim_code(
    header_attrs: Any,
    part0_keys: set[str],
    root_keys: set[str],
) -> str:
    """Identify cosmological hydro simulation family from HDF5 schema & header attributes."""
    has_smoothing = ("SmoothingLength" in part0_keys) or ("SmoothingLengths" in part0_keys)
    header_text = " ".join(
        str(v) for v in header_attrs.values() if isinstance(v, (str, bytes))
    ).upper()

    # IllustrisTNG / Arepo: Voronoi mesh without SPH SmoothingLength, or GFM_* / SubfindHsml fields
    if (
        "GFM_Metallicity" in part0_keys
        or "GFM_InitialMass" in part0_keys
        or "SubfindHsml" in part0_keys
        or ("Git_commit" in header_attrs and not has_smoothing)
        or ("AREPO" in header_text or "ILLUSTRIS" in header_text or "TNG" in header_text)
        or ("Density" in part0_keys and not has_smoothing)
    ):
        return "IllustrisTNG / Arepo"

    # EAGLE / SIMBA (Gadget): Units group, SmoothingLengths, or explicit RunLabel/header tags
    if (
        "SmoothingLengths" in part0_keys
        or "Units" in root_keys
        or "RunLabel" in header_attrs
        or "EAGLE" in header_text
        or "SIMBA" in header_text
    ):
        return "EAGLE / SIMBA (Gadget)"

    # FIRE-2 / GIZMO: SmoothingLength + GIZMO/FIRE metadata or Metallicity
    if has_smoothing and (
        "CompactLevel" in header_attrs
        or "KernelEta" in header_attrs
        or "MaxHsml" in header_attrs
        or "Metallicity" in part0_keys
        or "GIZMO" in header_text
        or "FIRE" in header_text
    ):
        return "FIRE-2 / GIZMO"

    if has_smoothing:
        return "FIRE-2 / GIZMO (SPH)"
    return "Generic Gadget/HDF5"


def load_hdf5_gas_particles(
    hdf5_path: str | Path,
    *,
    max_particles: int | None = None,
    seed: int = DEFAULT_SEED,
    hsml_to_sigma: float = DEFAULT_HSML_TO_SIGMA,
    center: bool = False,
) -> tuple[ParticleEnsemble, Hdf5SnapshotMetadata]:
    """Load PartType0 gas particles from a FIRE-2/GIZMO, IllustrisTNG/Arepo, or EAGLE/SIMBA HDF5 snapshot.

    Reads:
      - `PartType0/Coordinates` (N, 3)
      - `PartType0/Masses` (N,) (or `Header.attrs["MassTable"][0]` fallback)
      - `PartType0/SmoothingLength` / `SmoothingLengths` (SPH) OR `PartType0/Density`
        converted to Voronoi effective cell radius `r_eff = (3 m / (4 pi rho))^(1/3)`

    Applies physical unit scaling using `Header` (and optional `Units`/`Parameters`)
    attributes (`UnitLength_in_cm`, `UnitMass_in_g`, `HubbleParam`, `Redshift`/`Time`,
    `BoxSize`) to convert coordinates and radii to physical kpc and masses to Msun.
    """
    if isinstance(hsml_to_sigma, (bool, np.bool_)) or not math.isfinite(hsml_to_sigma) or hsml_to_sigma <= 0.0:
        raise ValueError(f"hsml_to_sigma must be finite and > 0, got {hsml_to_sigma}")
    if max_particles is not None and (
        isinstance(max_particles, (bool, np.bool_))
        or not isinstance(max_particles, (int, np.integer))
        or int(max_particles) < 1
    ):
        raise ValueError(f"max_particles must be >= 1, got {max_particles}")

    h5py = _import_h5py()
    path = Path(hdf5_path)
    if not path.is_file():
        raise FileNotFoundError(f"HDF5 snapshot not found: {path}")

    with h5py.File(path, "r") as handle:
        root_keys = set(handle.keys())
        if "PartType0" not in handle:
            raise ValueError(f"HDF5 snapshot '{path}' does not contain a 'PartType0' gas group")

        header_attrs = handle["Header"].attrs if "Header" in handle else {}
        attr_sources: list[Any] = [header_attrs]
        if "Units" in handle:
            attr_sources.append(handle["Units"].attrs)
        if "Parameters" in handle:
            attr_sources.append(handle["Parameters"].attrs)

        hubble_param = _read_scalar_attr(attr_sources, ("HubbleParam", "h"), default=1.0)
        if hubble_param is None or not math.isfinite(hubble_param) or hubble_param <= 0.0:
            raise ValueError(f"HubbleParam must be strictly positive, got {hubble_param}")

        comoving_flag = _read_scalar_attr(attr_sources, ("ComovingIntegrationOn",), default=1.0)
        is_comoving = comoving_flag is None or comoving_flag != 0.0

        redshift_attr = _read_scalar_attr(attr_sources, ("Redshift",), default=None)
        time_attr = _read_scalar_attr(attr_sources, ("Time", "ExpansionFactor"), default=None)
        if not is_comoving:
            # Isolated / non-comoving snapshots are already in physical code units:
            # skip both expansion-factor (a) and little-h (1/h) scaling, and do not
            # misinterpret simulation time `Time` as a cosmological scale factor.
            redshift = redshift_attr if redshift_attr is not None else 0.0
            scale_factor = 1.0
        elif redshift_attr is not None:
            redshift = redshift_attr
            scale_factor = 1.0 / (1.0 + redshift) if (1.0 + redshift) > 0.0 else 1.0
        elif time_attr is not None and time_attr > 0.0:
            scale_factor = time_attr
            redshift = (1.0 / scale_factor) - 1.0
        else:
            redshift = 0.0
            scale_factor = 1.0

        effective_a = scale_factor if is_comoving else 1.0
        effective_h = hubble_param if is_comoving else 1.0

        unit_length_in_cm = _read_scalar_attr(
            attr_sources,
            ("UnitLength_in_cm", "UnitLength_In_CGS", "Unit length in cgs (U_L)"),
            default=DEFAULT_UNIT_LENGTH_IN_CM,
        )
        unit_mass_in_g = _read_scalar_attr(
            attr_sources,
            ("UnitMass_in_g", "UnitMass_In_CGS", "Unit mass in cgs (U_M)"),
            default=DEFAULT_UNIT_MASS_IN_G,
        )
        if (
            unit_length_in_cm is None
            or unit_mass_in_g is None
            or not math.isfinite(unit_length_in_cm)
            or not math.isfinite(unit_mass_in_g)
            or unit_length_in_cm <= 0.0
            or unit_mass_in_g <= 0.0
        ):
            raise ValueError("UnitLength_in_cm and UnitMass_in_g must be strictly positive")

        length_scale_kpc = (unit_length_in_cm / KPC_IN_CM) * (effective_a / effective_h)
        mass_scale_msun = (unit_mass_in_g / MSUN_IN_G) / effective_h

        box_size_code = _read_scalar_attr(attr_sources, ("BoxSize",), default=None)
        raw_box_size_kpc = (
            box_size_code * length_scale_kpc
            if (box_size_code is not None and box_size_code > 0.0)
            else None
        )
        box_size_kpc = raw_box_size_kpc if (raw_box_size_kpc is not None and math.isfinite(raw_box_size_kpc)) else None

        part0 = handle["PartType0"]
        part0_keys = set(part0.keys())
        if "Coordinates" not in part0:
            raise ValueError(f"HDF5 snapshot '{path}' is missing 'PartType0/Coordinates'")

        coords_code = np.asarray(part0["Coordinates"][:], dtype=np.float64)
        if coords_code.ndim != 2 or coords_code.shape[1] != 3:
            raise ValueError(
                f"PartType0/Coordinates must have shape (N, 3), got {coords_code.shape}"
            )
        n_raw = int(coords_code.shape[0])
        if n_raw == 0:
            raise ValueError(f"HDF5 snapshot '{path}' contains zero PartType0 gas particles")

        if "Masses" in part0:
            masses_code = np.asarray(part0["Masses"][:], dtype=np.float64).reshape(-1)
        elif "MassTable" in header_attrs and len(header_attrs["MassTable"]) > 0:
            mt0 = float(header_attrs["MassTable"][0])
            if not math.isfinite(mt0) or mt0 <= 0.0:
                raise ValueError(
                    f"HDF5 snapshot '{path}' has non-finite or non-positive Header MassTable[0]: {mt0!r}"
                )
            masses_code = np.full(n_raw, mt0, dtype=np.float64)
        else:
            raise ValueError(
                f"HDF5 snapshot '{path}' is missing 'PartType0/Masses' and positive Header MassTable[0]"
            )
        if masses_code.shape[0] != n_raw:
            raise ValueError(
                f"PartType0/Masses length ({masses_code.shape[0]}) != Coordinates length ({n_raw})"
            )

        if "SmoothingLength" in part0:
            radii_code = np.asarray(part0["SmoothingLength"][:], dtype=np.float64).reshape(-1)
            radius_source = "SmoothingLength"
        elif "SmoothingLengths" in part0:
            radii_code = np.asarray(part0["SmoothingLengths"][:], dtype=np.float64).reshape(-1)
            radius_source = "SmoothingLengths"
        elif "Density" in part0:
            density_code = np.asarray(part0["Density"][:], dtype=np.float64).reshape(-1)
            if density_code.shape[0] != n_raw:
                raise ValueError(
                    f"PartType0/Density length ({density_code.shape[0]}) != Coordinates length ({n_raw})"
                )
            with np.errstate(divide="ignore", invalid="ignore"):
                radii_code = np.cbrt(3.0 * masses_code / (4.0 * math.pi * density_code))
            radius_source = "Density (Voronoi effective radius)"
        else:
            raise ValueError(
                f"HDF5 snapshot '{path}' must provide 'PartType0/SmoothingLength', "
                "'PartType0/SmoothingLengths', or 'PartType0/Density'"
            )

        if radii_code.shape[0] != n_raw:
            raise ValueError(
                f"PartType0 radius array length ({radii_code.shape[0]}) != Coordinates length ({n_raw})"
            )

        sim_code = _detect_hdf5_sim_code(header_attrs, part0_keys, root_keys)

    valid_mask = (
        np.all(np.isfinite(coords_code), axis=1)
        & np.isfinite(masses_code)
        & (masses_code > 0.0)
        & np.isfinite(radii_code)
        & (radii_code > 0.0)
    )
    valid_indices = np.flatnonzero(valid_mask)
    total_valid = int(valid_indices.size)
    if total_valid == 0:
        raise ValueError(f"HDF5 snapshot '{path}' contains no valid positive-mass gas particles")

    if max_particles is not None and total_valid > max_particles:
        rng = np.random.default_rng(seed)
        chosen = np.sort(rng.choice(valid_indices, size=max_particles, replace=False))
    else:
        chosen = valid_indices

    with np.errstate(over="ignore"):
        positions_kpc = coords_code[chosen] * length_scale_kpc
        weights_msun = masses_code[chosen] * mass_scale_msun
        sigma_kpc = np.maximum(radii_code[chosen] * length_scale_kpc * hsml_to_sigma, MIN_SIGMA_KPC)

    if not (
        np.all(np.isfinite(positions_kpc))
        and np.all(np.isfinite(weights_msun))
        and np.all(np.isfinite(sigma_kpc))
    ):
        raise ValueError(f"HDF5 snapshot '{path}' overflowed to non-finite values after unit scaling")

    total_mass = float(np.sum(weights_msun))
    if not math.isfinite(total_mass) or total_mass <= 0.0:
        raise ValueError(f"HDF5 snapshot '{path}' total scaled mass must be finite and positive")
    com_kpc = np.einsum("i,ij->j", weights_msun, positions_kpc) / total_mass
    if center:
        positions_kpc = positions_kpc - com_kpc[None, :]

    n_loaded = int(positions_kpc.shape[0])
    covariances = np.zeros((n_loaded, 3, 3), dtype=np.float64)
    with np.errstate(over="ignore"):
        variances = sigma_kpc * sigma_kpc
    if not np.all(np.isfinite(variances)):
        raise ValueError(f"HDF5 snapshot '{path}' overflowed particle variances after unit scaling")
    covariances[:, 0, 0] = variances
    covariances[:, 1, 1] = variances
    covariances[:, 2, 2] = variances
    phases = np.zeros(n_loaded, dtype=np.uint8)

    ensemble = ParticleEnsemble(
        positions_kpc=positions_kpc,
        weights_msun=weights_msun,
        covariances_kpc2=covariances,
        phases=phases,
    )
    metadata = Hdf5SnapshotMetadata(
        path=str(path),
        sim_code=sim_code,
        radius_source=radius_source,
        total_gas_particles=total_valid,
        loaded_particles=n_loaded,
        box_size_kpc=box_size_kpc,
        hubble_param=float(hubble_param),
        redshift=float(redshift),
        scale_factor=float(scale_factor),
        unit_length_in_cm=float(unit_length_in_cm),
        unit_mass_in_g=float(unit_mass_in_g),
        length_scale_kpc=float(length_scale_kpc),
        mass_scale_msun=float(mass_scale_msun),
        hsml_to_sigma=float(hsml_to_sigma),
        original_com_kpc=(float(com_kpc[0]), float(com_kpc[1]), float(com_kpc[2])),
    )
    return ensemble, metadata


def compute_global_moments(
    positions: np.ndarray,
    weights: np.ndarray,
    covariances: np.ndarray,
) -> GlobalMoments:
    """Compute exact 0th, 1st, and 2nd global moments using centered two-pass accumulation."""
    w = np.asarray(weights, dtype=np.float64)
    pos = np.asarray(positions, dtype=np.float64)
    cov = np.asarray(covariances, dtype=np.float64)

    if w.ndim != 1 or w.size == 0:
        raise ValueError("weights must be a non-empty 1D array")
    n = w.shape[0]
    if pos.shape != (n, 3):
        raise ValueError(f"positions must have shape ({n}, 3), got {pos.shape}")
    if cov.shape != (n, 3, 3):
        raise ValueError(f"covariances must have shape ({n}, 3, 3), got {cov.shape}")
    if not (np.all(np.isfinite(w)) and np.all(np.isfinite(pos)) and np.all(np.isfinite(cov))):
        raise ValueError("positions, weights, and covariances must all be finite")
    if np.any(w < 0.0):
        raise ValueError("weights must be non-negative")

    total_mass = float(np.sum(w))
    if not math.isfinite(total_mass) or total_mass <= 0.0:
        raise ValueError("Total mass must be strictly positive")

    with np.errstate(over="ignore", invalid="ignore"):
        com = np.einsum("i,ij->j", w, pos) / total_mass
        dmu = pos - com[None, :]
        # Exact parallel-axis global covariance: (1/W) sum w_k (Sigma_k + dmu_k dmu_k^T)
        cov_sum = np.einsum("i,ijk->jk", w, cov) + np.einsum("i,ij,ik->jk", w, dmu, dmu)
        global_cov = 0.5 * (cov_sum + cov_sum.T) / total_mass
    if not (np.all(np.isfinite(com)) and np.all(np.isfinite(global_cov))):
        raise ValueError("Global moments overflowed to non-finite values")
    rms_radius = math.sqrt(max(float(np.trace(global_cov)), 0.0))
    return GlobalMoments(
        total_mass=total_mass,
        center_of_mass=com,
        covariance=global_cov,
        rms_radius_kpc=rms_radius,
    )


def _part1by2(n: np.ndarray) -> np.ndarray:
    """Spread 10-bit integers into every 3rd bit for 30-bit 3D Morton (Z-order) encoding."""
    x = n.astype(np.uint32, copy=False) & np.uint32(0x000003FF)
    x = (x | (x << np.uint32(16))) & np.uint32(0x030000FF)
    x = (x | (x << np.uint32(8))) & np.uint32(0x0300F00F)
    x = (x | (x << np.uint32(4))) & np.uint32(0x030C30C3)
    x = (x | (x << np.uint32(2))) & np.uint32(0x09249249)
    return x


def _compute_morton_codes(positions: np.ndarray, max_depth: int = DEFAULT_OCTREE_MAX_DEPTH) -> np.ndarray:
    """Compute vectorized 3D Morton codes at `max_depth` (up to 10 -> 30-bit codes)."""
    if (
        isinstance(max_depth, (bool, np.bool_))
        or not isinstance(max_depth, (int, np.integer))
        or not (1 <= int(max_depth) <= 10)
    ):
        raise ValueError(f"max_depth must be an integer in [1, 10], got {max_depth}")
    max_depth = int(max_depth)
    pos = np.asarray(positions, dtype=np.float64)
    if pos.ndim != 2 or pos.shape[1] != 3 or pos.shape[0] == 0:
        raise ValueError(f"positions must have shape (N, 3) with N >= 1, got {pos.shape}")
    if not np.all(np.isfinite(pos)):
        raise ValueError("positions must contain only finite values")
    pmin = np.min(pos, axis=0)
    pmax = np.max(pos, axis=0)
    with np.errstate(over="ignore"):
        span = np.maximum(pmax - pmin, 1.0e-9)
    # Cubic bounding box preserves isotropic octree cells
    max_span = float(np.max(span))
    if not math.isfinite(max_span) or max_span <= 0.0:
        raise ValueError("positions bounding span must be finite and positive")
    scale = float((1 << max_depth) - 1) / max_span
    coords = np.clip(np.floor((pos - pmin[None, :]) * scale), 0, (1 << max_depth) - 1).astype(np.uint32)
    return _part1by2(coords[:, 0]) | (_part1by2(coords[:, 1]) << np.uint32(1)) | (_part1by2(coords[:, 2]) << np.uint32(2))


def _unique_run_starts(sorted_ids: np.ndarray) -> np.ndarray:
    """Return start indices of contiguous identical runs in a sorted 1D array."""
    n = sorted_ids.shape[0]
    if n == 0:
        return np.empty(0, dtype=np.int64)
    diff = np.empty(n, dtype=bool)
    diff[0] = True
    diff[1:] = sorted_ids[1:] != sorted_ids[:-1]
    return np.flatnonzero(diff)


def _select_adaptive_octree_clusters(
    morton_sorted: np.ndarray,
    weights_sorted: np.ndarray,
    target_splats: int,
    max_depth: int = DEFAULT_OCTREE_MAX_DEPTH,
) -> tuple[np.ndarray, int]:
    """Select contiguous adaptive octree node slices in Morton order.

    Finds the coarsest octree depth `d` with <= `target_splats` non-empty cells,
    then splits the highest-mass depth-`d` cells into their depth-`d+1` octree
    children until the active leaf count closely matches `target_splats`.
    Cluster scans are vectorized O(N) over the Morton-sorted particle array
    with O(M log M) priority selection over the M <= target_splats coarse cells.
    """
    n = morton_sorted.shape[0]
    if target_splats >= n:
        return np.arange(n, dtype=np.int64), max_depth

    # Find coarsest depth d with count(d) <= target_splats < count(d+1)
    best_depth = 0
    best_starts = np.array([0], dtype=np.int64)
    for depth in range(1, max_depth + 1):
        shift = np.uint32(3 * (max_depth - depth))
        starts = _unique_run_starts(morton_sorted >> shift)
        if starts.shape[0] <= target_splats:
            best_depth = depth
            best_starts = starts
        else:
            break

    n_coarse = best_starts.shape[0]
    deficit = target_splats - n_coarse
    if deficit <= 0 or best_depth >= max_depth:
        return best_starts, best_depth

    # Compute child starts at best_depth + 1
    child_shift = np.uint32(3 * (max_depth - (best_depth + 1)))
    child_starts = _unique_run_starts(morton_sorted >> child_shift)

    # Map each child start to its parent coarse cell index via searchsorted
    parent_of_child = np.searchsorted(best_starts, child_starts, side="right") - 1
    children_per_parent = np.bincount(parent_of_child, minlength=n_coarse)
    gain_per_parent = np.maximum(children_per_parent - 1, 0)

    # Prioritize splitting highest-mass coarse cells that actually have >= 2 children
    parent_mass = np.add.reduceat(weights_sorted, best_starts)
    splittable = np.flatnonzero(gain_per_parent > 0)
    if splittable.size == 0:
        return best_starts, best_depth

    priority_order = splittable[np.argsort(-parent_mass[splittable], kind="mergesort")]
    cum_gain = np.cumsum(gain_per_parent[priority_order])
    n_split = int(np.searchsorted(cum_gain, deficit, side="right"))
    if n_split == 0 and deficit > 0:
        n_split = 1
    split_mask = np.zeros(n_coarse, dtype=bool)
    split_mask[priority_order[:n_split]] = True

    # Keep unsplit coarse starts + child starts belonging to split parents
    kept_coarse = best_starts[~split_mask]
    kept_children = child_starts[split_mask[parent_of_child]]
    merged_starts = np.sort(np.concatenate((kept_coarse, kept_children)))
    return merged_starts, best_depth


def merge_octree_lod(
    ensemble: ParticleEnsemble,
    target_ratio: float,
    max_depth: int = DEFAULT_OCTREE_MAX_DEPTH,
) -> SplatHierarchyLevel:
    """Build a training-free moment-conserving octree LOD level in O(N log N) CPU time.

    Uses O(N log N) Morton spatial ordering followed by O(N) vectorized
    parallel-axis moment accumulation.

    For each octree cluster c:
      - 0th moment: W_c = sum_{k in c} w_k
      - 1st moment: mu_c = (1 / W_c) sum_{k in c} w_k mu_k
      - 2nd moment: Sigma_c = (1 / W_c) sum_{k in c} w_k (Sigma_k + (mu_k - mu_c)(mu_k - mu_c)^T)
    """
    if isinstance(target_ratio, bool) or not math.isfinite(target_ratio) or target_ratio < 1.0:
        raise ValueError(f"target_ratio must be finite and >= 1.0, got {target_ratio}")

    t0 = time.perf_counter()
    n = ensemble.count
    if n == 0:
        raise ValueError("ParticleEnsemble must contain at least one particle")
    if not (
        np.all(np.isfinite(ensemble.positions_kpc))
        and np.all(np.isfinite(ensemble.weights_msun))
        and np.all(np.isfinite(ensemble.covariances_kpc2))
    ):
        raise ValueError("ParticleEnsemble arrays must contain only finite values")
    if np.any(ensemble.weights_msun <= 0.0):
        raise ValueError("ParticleEnsemble weights must be strictly positive")

    if target_ratio <= 1.0 + 1.0e-12:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return SplatHierarchyLevel(
            positions_kpc=ensemble.positions_kpc.copy(),
            weights_msun=ensemble.weights_msun.copy(),
            covariances_kpc2=ensemble.covariances_kpc2.copy(),
            target_ratio=1.0,
            achieved_ratio=1.0,
            octree_base_depth=max_depth,
            build_time_ms=elapsed_ms,
        )

    target_splats = max(1, int(round(n / target_ratio)))

    # Step 1: O(N) Morton encoding + O(N log N) stable spatial ordering
    morton = _compute_morton_codes(ensemble.positions_kpc, max_depth=max_depth)
    order = np.argsort(morton, kind="mergesort")
    morton_s = morton[order]
    pos_s = ensemble.positions_kpc[order]
    w_s = ensemble.weights_msun[order]
    cov_s = ensemble.covariances_kpc2[order]

    # Step 2: Adaptive octree cut
    starts, base_depth = _select_adaptive_octree_clusters(
        morton_s, w_s, target_splats=target_splats, max_depth=max_depth
    )
    m = starts.shape[0]
    counts = np.diff(np.append(starts, n))

    # Step 3: Exact vectorized 0th, 1st, 2nd moment accumulation via reduceat
    w_merged = np.add.reduceat(w_s, starts)
    if not np.all(np.isfinite(w_merged)) or np.any(w_merged <= 0.0):
        raise ValueError("Merged cluster weights must be finite and strictly positive")
    with np.errstate(over="ignore", invalid="ignore"):
        w_pos_sum = np.add.reduceat(pos_s * w_s[:, None], starts, axis=0)
        mu_merged = w_pos_sum / w_merged[:, None]
    if not np.all(np.isfinite(mu_merged)):
        raise ValueError("Merged cluster centers overflowed to non-finite values")

    # Repeat cluster COM to each member particle for centered two-pass covariance
    mu_expanded = np.repeat(mu_merged, counts, axis=0)
    dmu = pos_s - mu_expanded

    # Compute weighted (Sigma_k + dmu_k dmu_k^T) for the 6 unique symmetric entries
    w_s_col = w_s
    with np.errstate(over="ignore", invalid="ignore"):
        cxx = w_s_col * (cov_s[:, 0, 0] + dmu[:, 0] * dmu[:, 0])
        cyy = w_s_col * (cov_s[:, 1, 1] + dmu[:, 1] * dmu[:, 1])
        czz = w_s_col * (cov_s[:, 2, 2] + dmu[:, 2] * dmu[:, 2])
        cxy = w_s_col * (cov_s[:, 0, 1] + dmu[:, 0] * dmu[:, 1])
        cxz = w_s_col * (cov_s[:, 0, 2] + dmu[:, 0] * dmu[:, 2])
        cyz = w_s_col * (cov_s[:, 1, 2] + dmu[:, 1] * dmu[:, 2])

        inv_w = 1.0 / w_merged
        cov_merged = np.empty((m, 3, 3), dtype=np.float64)
        cov_merged[:, 0, 0] = np.add.reduceat(cxx, starts) * inv_w
        cov_merged[:, 1, 1] = np.add.reduceat(cyy, starts) * inv_w
        cov_merged[:, 2, 2] = np.add.reduceat(czz, starts) * inv_w
        cov_merged[:, 0, 1] = cov_merged[:, 1, 0] = np.add.reduceat(cxy, starts) * inv_w
        cov_merged[:, 0, 2] = cov_merged[:, 2, 0] = np.add.reduceat(cxz, starts) * inv_w
        cov_merged[:, 1, 2] = cov_merged[:, 2, 1] = np.add.reduceat(cyz, starts) * inv_w
    if not np.all(np.isfinite(cov_merged)):
        raise ValueError("Merged cluster covariances overflowed to non-finite values")

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return SplatHierarchyLevel(
        positions_kpc=mu_merged,
        weights_msun=w_merged,
        covariances_kpc2=cov_merged,
        target_ratio=float(target_ratio),
        achieved_ratio=float(n) / float(m),
        octree_base_depth=base_depth,
        build_time_ms=elapsed_ms,
    )


def _rotation_matrices_to_quats(rot: np.ndarray) -> np.ndarray:
    """Convert (M, 3, 3) proper rotation matrices to scalar-last [x, y, z, w] unit quaternions."""
    m = rot.shape[0]
    quats = np.empty((m, 4), dtype=np.float64)
    r00, r01, r02 = rot[:, 0, 0], rot[:, 0, 1], rot[:, 0, 2]
    r10, r11, r12 = rot[:, 1, 0], rot[:, 1, 1], rot[:, 1, 2]
    r20, r21, r22 = rot[:, 2, 0], rot[:, 2, 1], rot[:, 2, 2]
    trace = r00 + r11 + r22

    # Shepperd's method across 4 numerically stable branches
    b0 = trace > 0.0
    b1 = (~b0) & (r00 >= r11) & (r00 >= r22)
    b2 = (~b0) & (~b1) & (r11 >= r22)
    b3 = (~b0) & (~b1) & (~b2)

    if np.any(b0):
        s = 2.0 * np.sqrt(np.maximum(1.0 + trace[b0], 1.0e-30))
        quats[b0, 3] = 0.25 * s
        quats[b0, 0] = (r21[b0] - r12[b0]) / s
        quats[b0, 1] = (r02[b0] - r20[b0]) / s
        quats[b0, 2] = (r10[b0] - r01[b0]) / s

    if np.any(b1):
        s = 2.0 * np.sqrt(np.maximum(1.0 + r00[b1] - r11[b1] - r22[b1], 1.0e-30))
        quats[b1, 3] = (r21[b1] - r12[b1]) / s
        quats[b1, 0] = 0.25 * s
        quats[b1, 1] = (r01[b1] + r10[b1]) / s
        quats[b1, 2] = (r02[b1] + r20[b1]) / s

    if np.any(b2):
        s = 2.0 * np.sqrt(np.maximum(1.0 + r11[b2] - r00[b2] - r22[b2], 1.0e-30))
        quats[b2, 3] = (r02[b2] - r20[b2]) / s
        quats[b2, 0] = (r01[b2] + r10[b2]) / s
        quats[b2, 1] = 0.25 * s
        quats[b2, 2] = (r12[b2] + r21[b2]) / s

    if np.any(b3):
        s = 2.0 * np.sqrt(np.maximum(1.0 + r22[b3] - r00[b3] - r11[b3], 1.0e-30))
        quats[b3, 3] = (r10[b3] - r01[b3]) / s
        quats[b3, 0] = (r02[b3] + r20[b3]) / s
        quats[b3, 1] = (r12[b3] + r21[b3]) / s
        quats[b3, 2] = 0.25 * s

    norms = np.linalg.norm(quats, axis=1, keepdims=True)
    quats /= np.maximum(norms, 1.0e-30)
    return quats


def _quats_to_rotation_matrices(quats: np.ndarray) -> np.ndarray:
    """Convert scalar-last [x, y, z, w] quaternions to (M, 3, 3) rotation matrices.

    Matches `quat_to_rotation_matrix` in `crates/cgs-core/src/gaussian_splat.rs`.
    """
    q = np.asarray(quats, dtype=np.float64)
    norms = np.linalg.norm(q, axis=1, keepdims=True)
    q = q / np.maximum(norms, 1.0e-30)
    x, y, z, w = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z

    rot = np.empty((q.shape[0], 3, 3), dtype=np.float64)
    rot[:, 0, 0] = 1.0 - 2.0 * (yy + zz)
    rot[:, 0, 1] = 2.0 * (xy - wz)
    rot[:, 0, 2] = 2.0 * (xz + wy)
    rot[:, 1, 0] = 2.0 * (xy + wz)
    rot[:, 1, 1] = 1.0 - 2.0 * (xx + zz)
    rot[:, 1, 2] = 2.0 * (yz - wx)
    rot[:, 2, 0] = 2.0 * (xz - wy)
    rot[:, 2, 1] = 2.0 * (yz + wx)
    rot[:, 2, 2] = 1.0 - 2.0 * (xx + yy)
    return rot


def roundtrip_cgssplt1_quantization(
    positions: np.ndarray,
    weights: np.ndarray,
    covariances: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Apply exact CGSSPLT1 64-byte binary record quantization and reconstruct splats.

    Matches `encode_splat_record` / `decode_splat_record` in
    `crates/cgs-core/src/gaussian_splat.rs`:
      - `position_kpc`: `[f32; 3]`
      - `scale_kpc`:    `[f32; 3]` (principal 1-sigma semi-axes from eigendecomposition)
      - `quat`:         `[f32; 4]` (scalar-last `[x, y, z, w]` unit quaternion)
      - `weight`:       `f64`
    """
    pos_arr = np.asarray(positions, dtype=np.float64)
    w_arr = np.asarray(weights, dtype=np.float64)
    cov_arr = np.asarray(covariances, dtype=np.float64)
    if pos_arr.ndim != 2 or pos_arr.shape[1] != 3:
        raise ValueError(f"positions must have shape (N, 3), got {pos_arr.shape}")
    n = pos_arr.shape[0]
    if w_arr.shape != (n,):
        raise ValueError(f"weights must have shape ({n},), got {w_arr.shape}")
    if cov_arr.shape != (n, 3, 3):
        raise ValueError(f"covariances must have shape ({n}, 3, 3), got {cov_arr.shape}")
    if not (np.all(np.isfinite(pos_arr)) and np.all(np.isfinite(w_arr)) and np.all(np.isfinite(cov_arr))):
        raise ValueError("positions, weights, and covariances must all be finite")
    if n == 0:
        return (
            np.empty((0, 3), dtype=np.float64),
            np.empty((0,), dtype=np.float64),
            np.empty((0, 3, 3), dtype=np.float64),
        )

    with np.errstate(over="ignore"):
        pos_rt = pos_arr.astype(np.float32).astype(np.float64)
    if not np.all(np.isfinite(pos_rt)):
        raise ValueError("positions overflowed float32 CGSSPLT1 quantization")
    w_rt = w_arr.copy()

    cov_sym = 0.5 * (cov_arr + np.swapaxes(cov_arr, 1, 2))
    eigvals, eigvecs = np.linalg.eigh(cov_sym)
    scales_f32 = np.sqrt(np.maximum(eigvals, MIN_VARIANCE_KPC2)).astype(np.float32)

    # Ensure proper right-handed rotation matrices (det = +1)
    dets = np.linalg.det(eigvecs)
    neg = dets < 0.0
    if np.any(neg):
        eigvecs = eigvecs.copy()
        eigvecs[neg, :, 0] *= -1.0

    quats_f32 = _rotation_matrices_to_quats(eigvecs).astype(np.float32)
    rot_rt = _quats_to_rotation_matrices(quats_f32)
    var_rt = scales_f32.astype(np.float64) ** 2
    cov_rt = np.einsum("mik,mk,mjk->mij", rot_rt, var_rt, rot_rt)
    cov_rt = 0.5 * (cov_rt + np.swapaxes(cov_rt, 1, 2))
    return pos_rt, w_rt, cov_rt


def evaluate_moment_conservation(
    orig: GlobalMoments,
    merged: GlobalMoments,
) -> dict[str, float]:
    """Return exact relative conservation errors for 0th, 1st, and 2nd global moments."""
    if not (
        math.isfinite(orig.total_mass)
        and math.isfinite(merged.total_mass)
        and math.isfinite(orig.rms_radius_kpc)
        and np.all(np.isfinite(orig.center_of_mass))
        and np.all(np.isfinite(merged.center_of_mass))
        and np.all(np.isfinite(orig.covariance))
        and np.all(np.isfinite(merged.covariance))
    ):
        raise ValueError("Global moments must contain only finite values")
    mass_rel_err = abs(merged.total_mass - orig.total_mass) / max(1.0e-30, abs(orig.total_mass))
    scale_len = max(1.0e-30, orig.rms_radius_kpc, float(np.linalg.norm(orig.center_of_mass)))
    com_rel_err = float(np.linalg.norm(merged.center_of_mass - orig.center_of_mass)) / scale_len
    cov_norm = max(1.0e-30, float(np.linalg.norm(orig.covariance, ord="fro")))
    cov_rel_err = float(np.linalg.norm(merged.covariance - orig.covariance, ord="fro")) / cov_norm
    return {
        "mass_rel_err": mass_rel_err,
        "com_rel_err": com_rel_err,
        "cov_rel_err": cov_rel_err,
        "max_moment_rel_err": max(mass_rel_err, com_rel_err, cov_rel_err),
    }


def make_camera_rotation(inclination_deg: float = 35.0, azimuth_deg: float = 25.0) -> np.ndarray:
    """Construct an orthonormal 3x3 viewing rotation matrix R in SO(3)."""
    if not math.isfinite(inclination_deg) or not math.isfinite(azimuth_deg):
        raise ValueError(
            f"Camera angles must be finite, got inclination_deg={inclination_deg!r}, azimuth_deg={azimuth_deg!r}"
        )
    inc = math.radians(inclination_deg)
    az = math.radians(azimuth_deg)
    cz, sz = math.cos(az), math.sin(az)
    cx, sx = math.cos(inc), math.sin(inc)
    rz = np.array([[cz, -sz, 0.0], [sz, cz, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    rx = np.array([[1.0, 0.0, 0.0], [0.0, cx, -sx], [0.0, sx, cx]], dtype=np.float64)
    return rx @ rz


def project_gaussians_2d(
    positions: np.ndarray,
    weights: np.ndarray,
    covariances: np.ndarray,
    rotation: np.ndarray,
    grid_size: int = DEFAULT_GRID_SIZE,
    fov_kpc: float = DEFAULT_FOV_KPC,
    cutoff_sigma: float = 4.0,
    tile_size: int = 16,
) -> np.ndarray:
    """Exact analytical EWA 3D->2D Gaussian column-density projection on a 2D pixel grid.

    Under orthonormal camera rotation R, each 3D Gaussian integrates analytically
    along line-of-sight z to a 2D Gaussian with marginal covariance:
        Sigma_2D = (R Sigma_3D R^T)_{xy} + sigma_pix^2 I_2
    where sigma_pix = 0.5 * dx is the standard EWA pixel reconstruction filter
    that prevents sub-pixel aliasing while strictly conserving total integrated mass.
    """
    if isinstance(grid_size, bool) or int(grid_size) < 1:
        raise ValueError(f"grid_size must be >= 1, got {grid_size}")
    if isinstance(fov_kpc, bool) or not math.isfinite(fov_kpc) or fov_kpc <= 0.0:
        raise ValueError(f"fov_kpc must be finite and > 0, got {fov_kpc}")
    if isinstance(cutoff_sigma, bool) or not math.isfinite(cutoff_sigma) or cutoff_sigma <= 0.0:
        raise ValueError(f"cutoff_sigma must be finite and > 0, got {cutoff_sigma}")
    if isinstance(tile_size, bool) or int(tile_size) < 1:
        raise ValueError(f"tile_size must be >= 1, got {tile_size}")
    rot = np.asarray(rotation, dtype=np.float64)
    if rot.shape != (3, 3) or not np.all(np.isfinite(rot)):
        raise ValueError(f"rotation must be a finite (3, 3) array, got shape {rot.shape}")
    pos = np.asarray(positions, dtype=np.float64)
    w = np.asarray(weights, dtype=np.float64)
    cov = np.asarray(covariances, dtype=np.float64)
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError(f"positions must have shape (N, 3), got {pos.shape}")
    n = pos.shape[0]
    if w.shape != (n,) or cov.shape != (n, 3, 3):
        raise ValueError("positions, weights, and covariances must have compatible lengths")
    if n == 0:
        return np.zeros((int(grid_size), int(grid_size)), dtype=np.float64)
    if not (np.all(np.isfinite(pos)) and np.all(np.isfinite(w)) and np.all(np.isfinite(cov))):
        raise ValueError("positions, weights, and covariances must all be finite")

    half_fov = 0.5 * fov_kpc
    dx = fov_kpc / float(grid_size)
    pix_var = (0.5 * dx) ** 2

    # Rotate 3D centers and project to 2D (x, y)
    pos_cam = pos @ rot.T
    mux = pos_cam[:, 0]
    muy = pos_cam[:, 1]

    # Exact marginal 2D covariance: (R Sigma R^T)_{xy}
    r_xy = rot[:2, :]  # (2, 3)
    # cov_2d[i] = r_xy @ covariances[i] @ r_xy.T
    tmp = np.einsum("ab,ibc->iac", r_xy, cov)
    cov_2d = np.einsum("iac,dc->iad", tmp, r_xy)

    cxx = cov_2d[:, 0, 0] + pix_var
    cyy = cov_2d[:, 1, 1] + pix_var
    cxy = cov_2d[:, 0, 1]

    det = np.maximum(cxx * cyy - cxy * cxy, MIN_VARIANCE_KPC2 ** 2)
    inv_det = 1.0 / det
    inv_xx = cyy * inv_det
    inv_yy = cxx * inv_det
    inv_xy = -cxy * inv_det
    amp = w / (2.0 * math.pi * np.sqrt(det))

    # Conservative per-splat axis-aligned cutoff radius in kpc
    rx_cut = cutoff_sigma * np.sqrt(np.maximum(cxx, MIN_VARIANCE_KPC2))
    ry_cut = cutoff_sigma * np.sqrt(np.maximum(cyy, MIN_VARIANCE_KPC2))

    x_min_s = mux - rx_cut
    x_max_s = mux + rx_cut
    y_min_s = muy - ry_cut
    y_max_s = muy + ry_cut

    # Pixel center coordinates
    centers_1d = -half_fov + (np.arange(grid_size, dtype=np.float64) + 0.5) * dx
    image = np.zeros((grid_size, grid_size), dtype=np.float64)

    # Tiled vectorized evaluation: only splats overlapping each tile are evaluated
    chunk_limit = 2048
    for ty0 in range(0, grid_size, tile_size):
        ty1 = min(ty0 + tile_size, grid_size)
        tile_y_min = centers_1d[ty0]
        tile_y_max = centers_1d[ty1 - 1]
        y_overlap = (y_max_s >= tile_y_min) & (y_min_s <= tile_y_max)
        if not np.any(y_overlap):
            continue
        ys = centers_1d[ty0:ty1]

        for tx0 in range(0, grid_size, tile_size):
            tx1 = min(tx0 + tile_size, grid_size)
            tile_x_min = centers_1d[tx0]
            tile_x_max = centers_1d[tx1 - 1]
            idx = np.flatnonzero(y_overlap & (x_max_s >= tile_x_min) & (x_min_s <= tile_x_max))
            if idx.size == 0:
                continue

            xs = centers_1d[tx0:tx1]
            gx, gy = np.meshgrid(xs, ys)
            gx_flat = gx.ravel()[None, :]  # (1, P)
            gy_flat = gy.ravel()[None, :]  # (1, P)

            tile_acc = np.zeros(gx_flat.shape[1], dtype=np.float64)
            for c0 in range(0, idx.size, chunk_limit):
                sub = idx[c0 : c0 + chunk_limit]
                dx_g = gx_flat - mux[sub, None]
                dy_g = gy_flat - muy[sub, None]
                quad = (
                    inv_xx[sub, None] * (dx_g * dx_g)
                    + 2.0 * inv_xy[sub, None] * (dx_g * dy_g)
                    + inv_yy[sub, None] * (dy_g * dy_g)
                )
                tile_acc += np.sum(amp[sub, None] * np.exp(-0.5 * quad), axis=0)

            image[ty0:ty1, tx0:tx1] = tile_acc.reshape(ty1 - ty0, tx1 - tx0)

    return image


def compute_image_metrics(reference: np.ndarray, candidate: np.ndarray) -> dict[str, float | None]:
    """Compute 2D projected column-density relative L2 error, PSNR (dB), and flux parity."""
    ref = np.asarray(reference, dtype=np.float64)
    cand = np.asarray(candidate, dtype=np.float64)
    if ref.size == 0 or cand.size == 0:
        raise ValueError("reference and candidate images must be non-empty")
    if ref.shape != cand.shape:
        raise ValueError(f"reference shape {ref.shape} != candidate shape {cand.shape}")

    scale = max(float(np.max(np.abs(ref))), float(np.max(np.abs(cand))))
    peak = float(np.max(ref))
    if not math.isfinite(scale):
        diff = cand - ref
        ref_norm = float(np.linalg.norm(ref))
        rel_l2 = float(np.linalg.norm(diff)) / max(1.0e-30, ref_norm)
        ref_sum = float(np.sum(ref))
        cand_sum = float(np.sum(cand))
        return {
            "rel_l2": rel_l2,
            "psnr_db": None,
            "projected_flux_rel_err": abs(cand_sum - ref_sum) / max(1.0e-30, abs(ref_sum)),
        }

    if scale == 0.0:
        return {
            "rel_l2": 0.0,
            "psnr_db": None,
            "projected_flux_rel_err": 0.0,
        }

    ref_s = ref / scale
    cand_s = cand / scale
    diff_s = cand_s - ref_s
    diff_norm_s = float(np.linalg.norm(diff_s))
    ref_norm_s = float(np.linalg.norm(ref_s))

    log_scale = math.log10(scale)
    if ref_norm_s > 0.0 and (log_scale + math.log10(ref_norm_s)) >= -30.0:
        rel_l2 = diff_norm_s / ref_norm_s
    else:
        rel_l2 = (scale * diff_norm_s) / 1.0e-30

    mse_s = float(np.mean(diff_s * diff_s))
    if not math.isfinite(mse_s) or mse_s <= 0.0 or peak <= 0.0:
        psnr_db: float | None = None
    else:
        psnr_db = 20.0 * (math.log10(peak) - log_scale) - 10.0 * math.log10(mse_s)

    ref_sum_s = float(np.sum(ref_s))
    cand_sum_s = float(np.sum(cand_s))
    abs_ref_sum_s = abs(ref_sum_s)
    if abs_ref_sum_s > 0.0 and (log_scale + math.log10(abs_ref_sum_s)) >= -30.0:
        projected_flux_rel_err = abs(cand_sum_s - ref_sum_s) / abs_ref_sum_s
    else:
        projected_flux_rel_err = (scale * abs(cand_sum_s - ref_sum_s)) / 1.0e-30

    return {
        "rel_l2": rel_l2,
        "psnr_db": psnr_db,
        "projected_flux_rel_err": projected_flux_rel_err,
    }


def compute_memory_metrics(n_particles: int, n_splats: int) -> dict[str, float | int]:
    """Compute CGSSPLT1 binary footprint and compression ratios vs. 256^3 voxel grids."""
    if (
        isinstance(n_particles, (bool, np.bool_))
        or not isinstance(n_particles, (int, np.integer))
        or int(n_particles) < 0
    ):
        raise ValueError(f"n_particles must be an integer >= 0, got {n_particles}")
    if (
        isinstance(n_splats, (bool, np.bool_))
        or not isinstance(n_splats, (int, np.integer))
        or int(n_splats) < 0
    ):
        raise ValueError(f"n_splats must be an integer >= 0, got {n_splats}")
    splat_bytes = SPLAT_PACK_HEADER_BYTES + SPLAT_RECORD_BYTES * int(n_splats)
    splat_mb = splat_bytes / float(BYTES_PER_MB)
    grid_f32_mb = GRID_256_F32_BYTES / float(BYTES_PER_MB)
    grid_u8_mb = GRID_256_U8_BYTES / float(BYTES_PER_MB)
    return {
        "n_particles": int(n_particles),
        "n_splats": int(n_splats),
        "splat_bytes": int(splat_bytes),
        "splat_mb": splat_mb,
        "grid_256_f32_mb": grid_f32_mb,
        "grid_256_u8_mb": grid_u8_mb,
        "vs_grid_256_f32_ratio": GRID_256_F32_BYTES / float(splat_bytes),
        "vs_grid_256_u8_ratio": GRID_256_U8_BYTES / float(splat_bytes),
    }


def _read_cpu_model() -> str | None:
    """Best-effort CPU model lookup from /proc/cpuinfo (Linux) or platform.processor()."""
    cpuinfo = Path("/proc/cpuinfo")
    if cpuinfo.is_file():
        try:
            for line in cpuinfo.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.lower().startswith("model name") and ":" in line:
                    val = line.split(":", 1)[1].strip()
                    if val:
                        return val
        except OSError:
            pass
    proc = platform.processor().strip()
    return proc or None


def collect_environment_metadata() -> dict[str, Any]:
    """Collect hardware and software runtime provenance for reproducible benchmarks."""
    cpu_model = _read_cpu_model()
    return {
        "platform": platform.platform(),
        "system": platform.system(),
        "machine": platform.machine(),
        "processor": platform.processor() or platform.machine() or "unknown",
        "cpu_model": cpu_model or platform.processor() or platform.machine() or "unknown",
        "cpu_count": os.cpu_count(),
        "python_version": platform.python_version(),
        "numpy_version": str(np.__version__),
        "omp_num_threads": os.environ.get("OMP_NUM_THREADS"),
        "openblas_num_threads": os.environ.get("OPENBLAS_NUM_THREADS"),
        "mkl_num_threads": os.environ.get("MKL_NUM_THREADS"),
    }


def _format_ratio_value(val: float) -> str:
    """Format a compression ratio without rounding non-integral values to integers."""
    if abs(val - round(val)) < 1.0e-6:
        return str(int(round(val)))
    return f"{val:.3f}".rstrip("0").rstrip(".")


def _benchmark_ensemble(
    ensemble: ParticleEnsemble,
    ratios: Sequence[float],
    rotation: np.ndarray,
    grid_size: int,
    fov_kpc: float,
    warmup: int = DEFAULT_WARMUP,
    repeats: int = DEFAULT_REPEATS,
) -> list[dict[str, Any]]:
    """Run the moment-conserving LOD sweep for a single ParticleEnsemble."""
    if int(grid_size) < 1:
        raise ValueError(f"grid_size must be >= 1, got {grid_size}")
    if not math.isfinite(fov_kpc) or fov_kpc <= 0.0:
        raise ValueError(f"fov_kpc must be finite and > 0, got {fov_kpc}")
    if int(warmup) < 0:
        raise ValueError(f"warmup must be >= 0, got {warmup}")
    if int(repeats) < 1:
        raise ValueError(f"repeats must be >= 1, got {repeats}")
    if not ratios or any(isinstance(r, bool) or not math.isfinite(r) or r < 1.0 for r in ratios):
        raise ValueError("ratios must be a non-empty sequence of finite values >= 1.0")

    orig_moments = compute_global_moments(
        ensemble.positions_kpc, ensemble.weights_msun, ensemble.covariances_kpc2
    )
    ref_image = project_gaussians_2d(
        ensemble.positions_kpc,
        ensemble.weights_msun,
        ensemble.covariances_kpc2,
        rotation=rotation,
        grid_size=grid_size,
        fov_kpc=fov_kpc,
    )

    rows: list[dict[str, Any]] = []
    for ratio in ratios:
        for _ in range(int(warmup)):
            merge_octree_lod(ensemble, target_ratio=float(ratio))

        timings_ms: list[float] = []
        lod: SplatHierarchyLevel | None = None
        for _ in range(int(repeats)):
            lod = merge_octree_lod(ensemble, target_ratio=float(ratio))
            timings_ms.append(float(lod.build_time_ms))
        if lod is None:
            raise RuntimeError("merge_octree_lod returned no hierarchy level")
        median_build_ms = float(statistics.median(timings_ms))

        merged_moments = compute_global_moments(
            lod.positions_kpc, lod.weights_msun, lod.covariances_kpc2
        )
        moment_metrics = evaluate_moment_conservation(orig_moments, merged_moments)

        rt_pos, rt_w, rt_cov = roundtrip_cgssplt1_quantization(
            lod.positions_kpc, lod.weights_msun, lod.covariances_kpc2
        )
        rt_moments = compute_global_moments(rt_pos, rt_w, rt_cov)
        cgssplt1_moment_metrics = evaluate_moment_conservation(orig_moments, rt_moments)

        if float(ratio) <= 1.0 + 1.0e-12:
            lod_image = ref_image
        else:
            lod_image = project_gaussians_2d(
                lod.positions_kpc,
                lod.weights_msun,
                lod.covariances_kpc2,
                rotation=rotation,
                grid_size=grid_size,
                fov_kpc=fov_kpc,
            )

        image_metrics = compute_image_metrics(ref_image, lod_image)
        memory_metrics = compute_memory_metrics(ensemble.count, lod.count)
        throughput_k_per_s = (
            (ensemble.count / 1000.0) / max(median_build_ms / 1000.0, 1.0e-9)
        )

        rows.append(
            {
                "n_particles": int(ensemble.count),
                "target_ratio": float(ratio),
                "achieved_ratio": lod.achieved_ratio,
                "n_splats": lod.count,
                "octree_base_depth": lod.octree_base_depth,
                "build_time_ms": median_build_ms,
                "build_throughput_kparticles_per_s": throughput_k_per_s,
                "moments": moment_metrics,
                "cgssplt1_moments": cgssplt1_moment_metrics,
                "projection_2d": image_metrics,
                "memory": memory_metrics,
            }
        )
    return rows


def _summarize_results(results: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Build the standardized summary block across all benchmark rows."""
    if not results:
        raise ValueError("results must be non-empty")
    max_global_moment_err = max(r["moments"]["max_moment_rel_err"] for r in results)
    cgssplt1_max_mass_err = max(r["cgssplt1_moments"]["mass_rel_err"] for r in results)
    cgssplt1_max_f32_err = max(
        max(r["cgssplt1_moments"]["com_rel_err"], r["cgssplt1_moments"]["cov_rel_err"])
        for r in results
    )
    return {
        "max_moment_rel_err": max_global_moment_err,
        "moment_conservation_passed": bool(max_global_moment_err < 1.0e-12),
        "cgssplt1_max_mass_rel_err": cgssplt1_max_mass_err,
        "cgssplt1_max_f32_moment_rel_err": cgssplt1_max_f32_err,
        "cgssplt1_roundtrip_passed": bool(
            cgssplt1_max_mass_err < 1.0e-12 and cgssplt1_max_f32_err < CGSSPLT1_F32_MOMENT_TOL
        ),
        "total_cases": len(results),
    }


def run_benchmark(
    counts: Sequence[int] = DEFAULT_COUNTS,
    ratios: Sequence[float] = DEFAULT_RATIOS,
    grid_size: int = DEFAULT_GRID_SIZE,
    fov_kpc: float = DEFAULT_FOV_KPC,
    seed: int = DEFAULT_SEED,
    inclination_deg: float = 35.0,
    azimuth_deg: float = 25.0,
    warmup: int = DEFAULT_WARMUP,
    repeats: int = DEFAULT_REPEATS,
) -> dict[str, Any]:
    """Run the full reproducible Astro-3DGS moment-conserving LOD benchmark suite."""
    if int(grid_size) < 1:
        raise ValueError(f"grid_size must be >= 1, got {grid_size}")
    if not math.isfinite(fov_kpc) or fov_kpc <= 0.0:
        raise ValueError(f"fov_kpc must be finite and > 0, got {fov_kpc}")
    if int(warmup) < 0:
        raise ValueError(f"warmup must be >= 0, got {warmup}")
    if int(repeats) < 1:
        raise ValueError(f"repeats must be >= 1, got {repeats}")
    if not counts:
        raise ValueError("counts must be non-empty")
    if not ratios or any(isinstance(r, bool) or not math.isfinite(r) or r < 1.0 for r in ratios):
        raise ValueError("ratios must be a non-empty sequence of finite values >= 1.0")

    rotation = make_camera_rotation(inclination_deg=inclination_deg, azimuth_deg=azimuth_deg)
    results: list[dict[str, Any]] = []

    for n_particles in counts:
        ensemble = generate_multiphase_galaxy(int(n_particles), seed=seed)
        results.extend(
            _benchmark_ensemble(
                ensemble=ensemble,
                ratios=ratios,
                rotation=rotation,
                grid_size=grid_size,
                fov_kpc=fov_kpc,
                warmup=warmup,
                repeats=repeats,
            )
        )

    return {
        "schema_version": "astro-3dgs-bench-v1",
        "scientific_boundary": (
            "Training-free Astro-3DGS strictly for 3D & 2D rendering; "
            "1D synthetic absorption spectroscopy remains 100% on native particles/Voronoi cells."
        ),
        "environment": collect_environment_metadata(),
        "config": {
            "mode": "synthetic",
            "counts": [int(c) for c in counts],
            "ratios": [float(r) for r in ratios],
            "grid_size": int(grid_size),
            "fov_kpc": float(fov_kpc),
            "seed": int(seed),
            "inclination_deg": float(inclination_deg),
            "azimuth_deg": float(azimuth_deg),
            "warmup": int(warmup),
            "repeats": int(repeats),
            "splat_header_bytes": SPLAT_PACK_HEADER_BYTES,
            "splat_record_bytes": SPLAT_RECORD_BYTES,
            "grid_256_f32_mb": GRID_256_F32_BYTES / float(BYTES_PER_MB),
            "grid_256_u8_mb": GRID_256_U8_BYTES / float(BYTES_PER_MB),
        },
        "summary": _summarize_results(results),
        "results": results,
    }


def run_hdf5_benchmark(
    hdf5_path: str | Path,
    ratios: Sequence[float] = DEFAULT_RATIOS,
    grid_size: int = DEFAULT_GRID_SIZE,
    fov_kpc: float | None = None,
    seed: int = DEFAULT_SEED,
    inclination_deg: float = 35.0,
    azimuth_deg: float = 25.0,
    max_particles: int | None = None,
    hsml_to_sigma: float = DEFAULT_HSML_TO_SIGMA,
    center: bool = True,
    warmup: int = DEFAULT_WARMUP,
    repeats: int = DEFAULT_REPEATS,
) -> dict[str, Any]:
    """Run the Astro-3DGS LOD benchmark on real PartType0 gas particles from an HDF5 snapshot."""
    if int(grid_size) < 1:
        raise ValueError(f"grid_size must be >= 1, got {grid_size}")
    if fov_kpc is not None and (not math.isfinite(fov_kpc) or fov_kpc <= 0.0):
        raise ValueError(f"fov_kpc must be finite and > 0, got {fov_kpc}")
    if int(warmup) < 0:
        raise ValueError(f"warmup must be >= 0, got {warmup}")
    if int(repeats) < 1:
        raise ValueError(f"repeats must be >= 1, got {repeats}")
    if not ratios or any(isinstance(r, bool) or not math.isfinite(r) or r < 1.0 for r in ratios):
        raise ValueError("ratios must be a non-empty sequence of finite values >= 1.0")

    ensemble, metadata = load_hdf5_gas_particles(
        hdf5_path,
        max_particles=max_particles,
        seed=seed,
        hsml_to_sigma=hsml_to_sigma,
        center=center,
    )
    orig_moments = compute_global_moments(
        ensemble.positions_kpc, ensemble.weights_msun, ensemble.covariances_kpc2
    )
    effective_fov_kpc = (
        float(fov_kpc)
        if fov_kpc is not None
        else max(6.0 * orig_moments.rms_radius_kpc, 1.0e-3)
    )
    rotation = make_camera_rotation(inclination_deg=inclination_deg, azimuth_deg=azimuth_deg)
    results = _benchmark_ensemble(
        ensemble=ensemble,
        ratios=ratios,
        rotation=rotation,
        grid_size=grid_size,
        fov_kpc=effective_fov_kpc,
        warmup=warmup,
        repeats=repeats,
    )

    return {
        "schema_version": "astro-3dgs-bench-v1",
        "scientific_boundary": (
            "Training-free Astro-3DGS strictly for 3D & 2D rendering; "
            "1D synthetic absorption spectroscopy remains 100% on native particles/Voronoi cells."
        ),
        "environment": collect_environment_metadata(),
        "snapshot": metadata.to_dict(),
        "config": {
            "mode": "hdf5",
            "counts": [int(ensemble.count)],
            "ratios": [float(r) for r in ratios],
            "grid_size": int(grid_size),
            "fov_kpc": effective_fov_kpc,
            "seed": int(seed),
            "inclination_deg": float(inclination_deg),
            "azimuth_deg": float(azimuth_deg),
            "max_particles": int(max_particles) if max_particles is not None else None,
            "hsml_to_sigma": float(hsml_to_sigma),
            "center": bool(center),
            "warmup": int(warmup),
            "repeats": int(repeats),
            "splat_header_bytes": SPLAT_PACK_HEADER_BYTES,
            "splat_record_bytes": SPLAT_RECORD_BYTES,
            "grid_256_f32_mb": GRID_256_F32_BYTES / float(BYTES_PER_MB),
            "grid_256_u8_mb": GRID_256_U8_BYTES / float(BYTES_PER_MB),
        },
        "summary": _summarize_results(results),
        "results": results,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    """Render a deterministic publication-ready Markdown benchmark table."""
    cfg = report["config"]
    summary = report["summary"]
    lines = [
        "# Astro-3DGS Training-Free Moment-Conserving Hierarchical LOD Benchmark",
        "",
        f"> **Scientific Boundary:** {report['scientific_boundary']}",
        "",
    ]
    env = report.get("environment")
    if isinstance(env, dict):
        proc = env.get("cpu_model") or env.get("processor") or env.get("machine") or "unknown"
        cores = env.get("cpu_count")
        cores_str = f"{cores} cores" if cores is not None else "n/a cores"
        lines.append(
            f"- **Environment:** `{env.get('system', 'unknown')} {env.get('machine', 'unknown')}` "
            f"(`{proc}`, `{cores_str}`) | "
            f"**Python:** `{env.get('python_version', 'n/a')}` | "
            f"**NumPy:** `{env.get('numpy_version', 'n/a')}` | "
            f"**Threads:** `OMP={env.get('omp_num_threads') or 'unset'}`, "
            f"`OPENBLAS={env.get('openblas_num_threads') or 'unset'}`"
        )
    if "snapshot" in report:
        snap = report["snapshot"]
        box_str = f"{snap['box_size_kpc']:.1f} kpc" if snap.get("box_size_kpc") is not None else "n/a"
        lines.append(
            f"- **Snapshot:** `{Path(snap['path']).name}` ({snap['sim_code']}) | "
            f"**Radius:** `{snap['radius_source']}` | "
            f"**z:** `{snap['redshift']:.3f}` | **h:** `{snap['hubble_param']:.4f}` | "
            f"**BoxSize:** `{box_str}` | "
            f"**Gas Particles:** `{snap['loaded_particles']:,}` / `{snap['total_gas_particles']:,}`"
        )
    lines.extend(
        [
            (
                f"- **Seed:** `{cfg['seed']}` | **2D Projection Grid:** `{cfg['grid_size']}x{cfg['grid_size']}` "
                f"(`{cfg['fov_kpc']:.1f} kpc` FOV, inclination `{cfg['inclination_deg']:.1f} deg`) | "
                f"**Timing:** `warmup={cfg.get('warmup', 0)}`, `repeats={cfg.get('repeats', 1)}`"
            ),
            (
                f"- **Format:** `CGSSPLT1` (`{cfg['splat_header_bytes']} B` header + `{cfg['splat_record_bytes']} B/splat`) "
                f"vs. uniform `256^3` voxel grids (`{cfg['grid_256_f32_mb']:.1f} MB` float32 / "
                f"`{cfg['grid_256_u8_mb']:.1f} MB` uint8)"
            ),
            (
                f"- **Float64 Exact Moment Conservation (< 1e-12):** "
                f"`{'PASS' if summary['moment_conservation_passed'] else 'FAIL'}` "
                f"(worst relative error `{summary['max_moment_rel_err']:.2e}`)"
            ),
            (
                f"- **CGSSPLT1 64-Byte Quantized Round-Trip Moments (f64 mass < 1e-12; f32 pos/cov < 1e-5):** "
                f"`{'PASS' if summary['cgssplt1_roundtrip_passed'] else 'FAIL'}` "
                f"(worst f64 mass `{summary['cgssplt1_max_mass_rel_err']:.2e}`, "
                f"worst f32 pos/cov `{summary['cgssplt1_max_f32_moment_rel_err']:.2e}`)"
            ),
            "",
            (
                "| Particles | Target LOD | Splats | Achieved Ratio | "
                "0th Err (f64) | 1st Err (f64) | 2nd Err (f64) | CGSSPLT1 f32 Err | "
                "2D Rel L2 | 2D PSNR (dB) | "
                "Size (MB) | vs 256^3 f32 | vs 256^3 u8 | Build (ms) |"
            ),
            (
                "|---:|---:|---:|---:|"
                "---:|---:|---:|---:|"
                "---:|---:|"
                "---:|---:|---:|---:|"
            ),
        ]
    )

    for row in report["results"]:
        mom = row["moments"]
        rt_mom = row["cgssplt1_moments"]
        rt_f32_err = max(rt_mom["com_rel_err"], rt_mom["cov_rel_err"])
        proj = row["projection_2d"]
        mem = row["memory"]
        psnr_str = "inf" if proj["psnr_db"] is None else f"{proj['psnr_db']:.2f}"
        lines.append(
            f"| {row['n_particles']:,} "
            f"| {_format_ratio_value(float(row['target_ratio']))}x "
            f"| {row['n_splats']:,} "
            f"| {row['achieved_ratio']:.2f}x "
            f"| {mom['mass_rel_err']:.2e} "
            f"| {mom['com_rel_err']:.2e} "
            f"| {mom['cov_rel_err']:.2e} "
            f"| {rt_f32_err:.2e} "
            f"| {proj['rel_l2']:.4f} "
            f"| {psnr_str} "
            f"| {mem['splat_mb']:.3f} "
            f"| {mem['vs_grid_256_f32_ratio']:.1f}x "
            f"| {mem['vs_grid_256_u8_ratio']:.1f}x "
            f"| {row['build_time_ms']:.2f} |"
        )

    lines.append("")
    return "\n".join(lines)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Reproducible Training-Free Astro-3DGS vs. Grid/SPH Benchmark Harness"
    )
    parser.add_argument(
        "--hdf5",
        type=Path,
        default=None,
        help="Path to a real FIRE-2/GIZMO, IllustrisTNG/Arepo, or EAGLE/SIMBA HDF5 snapshot",
    )
    parser.add_argument(
        "--max-particles",
        type=int,
        default=None,
        help="Optional deterministic gas-particle subsample cap when using --hdf5",
    )
    parser.add_argument(
        "--hsml-to-sigma",
        type=float,
        default=DEFAULT_HSML_TO_SIGMA,
        help="Gaussian 1-sigma fraction of SPH SmoothingLength / Voronoi radius in --hdf5 mode (default: 0.5)",
    )
    parser.add_argument(
        "--counts",
        type=int,
        nargs="+",
        default=list(DEFAULT_COUNTS),
        help="Particle counts to benchmark in synthetic mode (default: 10000 30000 100000)",
    )
    parser.add_argument(
        "--ratios",
        type=float,
        nargs="+",
        default=list(DEFAULT_RATIOS),
        help="Octree LOD compression ratios (default: 1 4 16 64)",
    )
    parser.add_argument(
        "--grid-size",
        type=int,
        default=DEFAULT_GRID_SIZE,
        help="2D analytical column-density projection grid resolution (default: 128)",
    )
    parser.add_argument(
        "--fov-kpc",
        type=float,
        default=None,
        help="2D projection field-of-view in kpc (default: 70.0 synthetic; auto 6*R_rms for --hdf5)",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=DEFAULT_SEED,
        help="Deterministic RNG seed (default: 42)",
    )
    center_group = parser.add_mutually_exclusive_group()
    center_group.add_argument(
        "--center",
        dest="center",
        action="store_true",
        default=True,
        help="Center HDF5 gas coordinates on center of mass (default: enabled)",
    )
    center_group.add_argument(
        "--no-center",
        dest="center",
        action="store_false",
        help="Preserve raw HDF5 gas coordinates without center-of-mass subtraction",
    )
    parser.add_argument(
        "--warmup",
        type=int,
        default=DEFAULT_WARMUP,
        help=f"Number of un-timed warmup octree builds per LOD case (default: {DEFAULT_WARMUP})",
    )
    parser.add_argument(
        "--repeats",
        type=int,
        default=DEFAULT_REPEATS,
        help=f"Number of timed octree builds per LOD case; reports median latency (default: {DEFAULT_REPEATS})",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional output path for deterministic JSON report",
    )
    parser.add_argument(
        "--md-out",
        type=Path,
        default=None,
        help="Optional output path for Markdown benchmark table",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress printing Markdown table to stdout",
    )
    args = parser.parse_args(argv)
    if args.grid_size < 1:
        parser.error(f"--grid-size must be >= 1, got {args.grid_size}")
    if args.fov_kpc is not None and (not math.isfinite(args.fov_kpc) or args.fov_kpc <= 0.0):
        parser.error(f"--fov-kpc must be finite and > 0, got {args.fov_kpc}")
    if args.warmup < 0:
        parser.error(f"--warmup must be >= 0, got {args.warmup}")
    if args.repeats < 1:
        parser.error(f"--repeats must be >= 1, got {args.repeats}")
    if not math.isfinite(args.hsml_to_sigma) or args.hsml_to_sigma <= 0.0:
        parser.error(f"--hsml-to-sigma must be finite and > 0, got {args.hsml_to_sigma}")
    if args.max_particles is not None and args.max_particles < 1:
        parser.error(f"--max-particles must be >= 1, got {args.max_particles}")
    if any(c < 1 for c in args.counts):
        parser.error("--counts values must all be >= 1")
    if any((not math.isfinite(r) or r < 1.0) for r in args.ratios):
        parser.error("--ratios values must all be finite and >= 1.0")
    return args


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    if args.hdf5 is not None:
        try:
            report = run_hdf5_benchmark(
                hdf5_path=args.hdf5,
                ratios=args.ratios,
                grid_size=args.grid_size,
                fov_kpc=args.fov_kpc,
                seed=args.seed,
                max_particles=args.max_particles,
                hsml_to_sigma=args.hsml_to_sigma,
                center=args.center,
                warmup=args.warmup,
                repeats=args.repeats,
            )
        except H5pyUnavailableError as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 2
    else:
        report = run_benchmark(
            counts=args.counts,
            ratios=args.ratios,
            grid_size=args.grid_size,
            fov_kpc=DEFAULT_FOV_KPC if args.fov_kpc is None else args.fov_kpc,
            seed=args.seed,
            warmup=args.warmup,
            repeats=args.repeats,
        )
    md = render_markdown_report(report)

    if args.json_out is not None:
        _atomic_write_text(
            args.json_out,
            json.dumps(report, indent=2, sort_keys=False, allow_nan=False) + "\n",
        )

    if args.md_out is not None:
        _atomic_write_text(args.md_out, md)

    if not args.quiet:
        print(md)

    passed = (
        report["summary"]["moment_conservation_passed"]
        and report["summary"]["cgssplt1_roundtrip_passed"]
    )
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
