#!/usr/bin/env python3
"""Build, verify, and analytically sightline-sample Astro-3DGS CGSSPLT1 packs.

Pure-stdlib + NumPy CLI and library implementing:

1. **Particle & 3D Cube to ``CGSSPLT1`` Binary Pack Builder:**
   - Converts SPH/GIZMO/Voronoi particle arrays (``positions_kpc``,
     ``smoothing_h_kpc``, ``masses_msun``, ``temps_k``, ``metallicities_zsun``,
     plus optional local 3x3 covariance tensors or velocity-shear elongation)
     into mass-conserving anisotropic 3D Gaussians.
   - Converts 3D density/temperature/(optional metallicity) volume cubes into
     mass-conserving anisotropic 3D Gaussians.
   - Writes and verifies the canonical ``CGSSPLT1`` progressive binary pack
     format (100% wire-compatible with Rust ``cgs_core::gaussian_splat``):
       * 40-byte little-endian header: ``magic[8]=b"CGSSPLT1"``,
         ``version(u16=1)``, ``flags(u16=0)``, ``splat_count(u32)``,
         ``record_bytes(u32=64)``, ``payload_crc32(u32)``,
         ``total_weight(f64)``, ``bounding_radius_kpc(f32)``,
         ``header_crc32(u32)``
       * 64-byte little-endian splat records sorted by descending physical
         importance ``|weight| * (sx * sy * sz)^(2/3)`` for Google-Earth
         ``O(k)`` prefix streaming.
       * IEEE 802.3 CRC32 verification on both header and payload, plus
         strict rejection of truncation, trailing bytes, non-zero reserved
         bytes, and invalid physical parameters.

2. **Exact Analytical 1D Ray-Gaussian Sightline Extraction:**
   - Given a QSO sightline ``(origin_kpc, dir_unit)``, computes the exact
     closed-form 1D Gaussian density profile ``rho(s)`` along the ray and
     exact analytical integrated column density
     ``N = integral_{-inf}^{+inf} rho(s) ds`` through every intersected
     anisotropic 3D Gaussian without numerical quadrature error.
   - Conserves total mass identically under 2D transverse integration:
     ``iint N(x, y) dx dy == sum_i w_i == M_total``.
"""

from __future__ import annotations

import argparse
import dataclasses
import enum
import io
import json
import math
import struct
import sys
import zlib
from pathlib import Path
from typing import BinaryIO, Sequence

import numpy as np

# ---------------------------------------------------------------------------
# CGSSPLT1 Wire Format Constants (bit-for-bit parity with cgs-core Wave 91A)
# ---------------------------------------------------------------------------

SPLAT_PACK_MAGIC: bytes = b"CGSSPLT1"
SPLAT_PACK_VERSION: int = 1
SPLAT_PACK_HEADER_SIZE: int = 40
SPLAT_RECORD_BYTES: int = 64
DEFAULT_MAX_SPLAT_COUNT: int = 50_000_000
MIN_SCALE_KPC: float = 1.0e-12

# Header: magic(8s), version(H), flags(H), splat_count(I), record_bytes(I),
#         payload_crc32(I), total_weight(d), bounding_radius_kpc(f),
#         header_crc32(I)
_HEADER_BODY_STRUCT = struct.Struct("<8sHHIIIdf")  # 36 bytes
_HEADER_FULL_STRUCT = struct.Struct("<8sHHIIIdfI")  # 40 bytes

# Record: pos(3f), scale(3f), quat(4f), weight(d), temp(f), metal(f),
#         opacity(f), phase(B), reserved(3s)
_RECORD_STRUCT = struct.Struct("<3f3f4fdfffB3s")  # 64 bytes

assert _HEADER_BODY_STRUCT.size == 36
assert _HEADER_FULL_STRUCT.size == SPLAT_PACK_HEADER_SIZE
assert _RECORD_STRUCT.size == SPLAT_RECORD_BYTES

# Exact IAU 2015 / CODATA 2018 astrophysical constants for N_H conversion
MSUN_G: float = 1.988409870698051e33
KPC_CM: float = 3.0856775814913673e21
PROTON_MASS_G: float = 1.67262192369e-24
DEFAULT_HYDROGEN_MASS_FRACTION: float = 0.76
MSUN_PER_KPC2_TO_NH_CM2: float = (
    DEFAULT_HYDROGEN_MASS_FRACTION * MSUN_G / (PROTON_MASS_G * KPC_CM * KPC_CM)
)


# ---------------------------------------------------------------------------
# Errors & Data Types
# ---------------------------------------------------------------------------


class SplatPackError(ValueError):
    """Base error raised for invalid Astro-3DGS splats or CGSSPLT1 packs."""


class SplatFormatError(SplatPackError):
    """Raised when a CGSSPLT1 file violates structural or field invariants."""


class SplatCrcError(SplatPackError):
    """Raised when header or payload IEEE 802.3 CRC32 verification fails."""


class SplatPhase(enum.IntEnum):
    """Astrophysical component phase discriminant (matches cgs-core)."""

    GAS = 0
    STAR = 1
    DUST = 2
    FILAMENT = 3


@dataclasses.dataclass(frozen=True)
class SplatPackHeader:
    """Decoded 40-byte ``CGSSPLT1`` binary pack header."""

    version: int
    flags: int
    splat_count: int
    record_bytes: int
    payload_crc32: int
    total_weight: float
    bounding_radius_kpc: float
    header_crc32: int

    def to_dict(self) -> dict[str, object]:
        return {
            "magic": SPLAT_PACK_MAGIC.decode("ascii"),
            "version": self.version,
            "flags": self.flags,
            "splat_count": self.splat_count,
            "record_bytes": self.record_bytes,
            "payload_crc32": f"0x{self.payload_crc32:08x}",
            "total_weight": self.total_weight,
            "bounding_radius_kpc": self.bounding_radius_kpc,
            "header_crc32": f"0x{self.header_crc32:08x}",
        }


@dataclasses.dataclass(frozen=True)
class AstroGaussianSplat:
    """Scientifically exact anisotropic 3D Gaussian splat primitive.

    Quaternion ``quat`` uses scalar-last ``(x, y, z, w)`` convention
    (identity ``(0.0, 0.0, 0.0, 1.0)``), matching ``cgs-core`` and WebGL2.
    """

    position_kpc: tuple[float, float, float]
    scale_kpc: tuple[float, float, float]
    quat: tuple[float, float, float, float]
    weight: float
    temperature_k: float
    metallicity_zsun: float
    opacity_kappa: float = 0.0
    phase: SplatPhase = SplatPhase.GAS

    @classmethod
    def isotropic(
        cls,
        position_kpc: Sequence[float],
        sigma_kpc: float,
        weight: float,
        temperature_k: float,
        metallicity_zsun: float,
        opacity_kappa: float = 0.0,
        phase: SplatPhase = SplatPhase.GAS,
    ) -> AstroGaussianSplat:
        return cls(
            position_kpc=(
                float(position_kpc[0]),
                float(position_kpc[1]),
                float(position_kpc[2]),
            ),
            scale_kpc=(float(sigma_kpc), float(sigma_kpc), float(sigma_kpc)),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=float(weight),
            temperature_k=float(temperature_k),
            metallicity_zsun=float(metallicity_zsun),
            opacity_kappa=float(opacity_kappa),
            phase=SplatPhase(phase),
        )

    def validate(self) -> None:
        if len(self.position_kpc) != 3 or not all(
            math.isfinite(v) for v in self.position_kpc
        ):
            raise SplatFormatError("position_kpc must contain 3 finite values")
        if len(self.scale_kpc) != 3 or not all(
            math.isfinite(v) and v > 0.0 for v in self.scale_kpc
        ):
            raise SplatFormatError(
                "scale_kpc must contain 3 finite strictly positive values"
            )
        if len(self.quat) != 4 or not all(math.isfinite(v) for v in self.quat):
            raise SplatFormatError("quat must contain 4 finite values")
        q_norm_sq = sum(float(v) * float(v) for v in self.quat)
        if q_norm_sq <= 1.0e-20:
            raise SplatFormatError("quat must have non-zero norm")
        if not math.isfinite(self.weight):
            raise SplatFormatError("weight must be finite")
        if not math.isfinite(self.temperature_k) or self.temperature_k < 0.0:
            raise SplatFormatError("temperature_k must be finite and non-negative")
        if not math.isfinite(self.metallicity_zsun) or self.metallicity_zsun < 0.0:
            raise SplatFormatError("metallicity_zsun must be finite and non-negative")
        if not math.isfinite(self.opacity_kappa) or self.opacity_kappa < 0.0:
            raise SplatFormatError("opacity_kappa must be finite and non-negative")
        try:
            SplatPhase(self.phase)
        except ValueError as exc:
            raise SplatFormatError(f"invalid SplatPhase: {self.phase}") from exc

    def importance_score(self) -> float:
        """Rotation-invariant physical importance ``|w| * (sx * sy * sz)^(2/3)``."""
        sx = max(float(self.scale_kpc[0]), MIN_SCALE_KPC)
        sy = max(float(self.scale_kpc[1]), MIN_SCALE_KPC)
        sz = max(float(self.scale_kpc[2]), MIN_SCALE_KPC)
        return abs(float(self.weight)) * ((sx * sy * sz) ** (2.0 / 3.0))

    def covariance_3d(self) -> np.ndarray:
        """Exact 3x3 symmetric positive-definite covariance ``R diag(s^2) R^T``."""
        r = quat_to_rotation_matrix(self.quat)
        s = np.maximum(np.asarray(self.scale_kpc, dtype=np.float64), MIN_SCALE_KPC)
        return (r * (s * s)[np.newaxis, :]) @ r.T


@dataclasses.dataclass(frozen=True)
class SightlineGaussianComponent:
    """Exact 1D Gaussian contribution of one intersected 3D splat along a ray."""

    splat_index: int
    s0_kpc: float
    sigma_los_kpc: float
    column_msun_per_kpc2: float
    peak_rho_msun_per_kpc3: float
    q_min: float
    temperature_k: float
    metallicity_zsun: float
    phase: SplatPhase

    def to_dict(self) -> dict[str, object]:
        return {
            "splat_index": self.splat_index,
            "s0_kpc": self.s0_kpc,
            "sigma_los_kpc": self.sigma_los_kpc,
            "column_msun_per_kpc2": self.column_msun_per_kpc2,
            "peak_rho_msun_per_kpc3": self.peak_rho_msun_per_kpc3,
            "q_min": self.q_min,
            "temperature_k": self.temperature_k,
            "metallicity_zsun": self.metallicity_zsun,
            "phase": int(self.phase),
        }


@dataclasses.dataclass(frozen=True)
class AnalyticalSightlineResult:
    """Exact analytical 1D QSO sightline profile and integrated column density."""

    origin_kpc: np.ndarray
    dir_unit: np.ndarray
    s_kpc: np.ndarray
    rho_msun_per_kpc3: np.ndarray
    temperature_k: np.ndarray
    metallicity_zsun: np.ndarray
    total_column_msun_per_kpc2: float
    segment_column_msun_per_kpc2: float
    total_nh_cm2: float
    n_intersected_splats: int
    components: tuple[SightlineGaussianComponent, ...]

    def to_dict(self, include_profiles: bool = True) -> dict[str, object]:
        out: dict[str, object] = {
            "origin_kpc": [float(v) for v in self.origin_kpc],
            "dir_unit": [float(v) for v in self.dir_unit],
            "total_column_msun_per_kpc2": float(self.total_column_msun_per_kpc2),
            "segment_column_msun_per_kpc2": float(self.segment_column_msun_per_kpc2),
            "total_nh_cm2": float(self.total_nh_cm2),
            "n_intersected_splats": int(self.n_intersected_splats),
            "n_samples": int(self.s_kpc.size),
        }
        if include_profiles:
            out["s_kpc"] = [float(v) for v in self.s_kpc]
            out["rho_msun_per_kpc3"] = [float(v) for v in self.rho_msun_per_kpc3]
            out["temperature_k"] = [float(v) for v in self.temperature_k]
            out["metallicity_zsun"] = [float(v) for v in self.metallicity_zsun]
            out["components"] = [c.to_dict() for c in self.components]
        return out


# ---------------------------------------------------------------------------
# Quaternion & Rotation Utilities (exact parity with cgs-core Wave 91A)
# ---------------------------------------------------------------------------


def normalize_quat(q: Sequence[float]) -> tuple[float, float, float, float]:
    """Normalize a scalar-last quaternion ``[x, y, z, w]`` in float64."""
    x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
    norm_sq = x * x + y * y + z * z + w * w
    if not math.isfinite(norm_sq) or norm_sq <= 1.0e-30:
        return (0.0, 0.0, 0.0, 1.0)
    inv = 1.0 / math.sqrt(norm_sq)
    return (x * inv, y * inv, z * inv, w * inv)


def quat_from_axis_angle(
    axis: Sequence[float], angle_rad: float
) -> tuple[float, float, float, float]:
    """Build a unit scalar-last quaternion ``[x, y, z, w]`` from axis & angle."""
    ax, ay, az = float(axis[0]), float(axis[1]), float(axis[2])
    length = math.sqrt(ax * ax + ay * ay + az * az)
    if not math.isfinite(length) or length <= 1.0e-30 or not math.isfinite(angle_rad):
        return (0.0, 0.0, 0.0, 1.0)
    half = 0.5 * float(angle_rad)
    s = math.sin(half) / length
    c = math.cos(half)
    return normalize_quat((ax * s, ay * s, az * s, c))


def quat_align_x_to_dir(direction: Sequence[float]) -> tuple[float, float, float, float]:
    """Build a unit quaternion rotating local ``+x`` onto ``direction``."""
    dx, dy, dz = float(direction[0]), float(direction[1]), float(direction[2])
    length = math.sqrt(dx * dx + dy * dy + dz * dz)
    if not math.isfinite(length) or length <= 1.0e-12:
        return (0.0, 0.0, 0.0, 1.0)
    ux, uy, uz = dx / length, dy / length, dz / length
    dot = max(-1.0, min(1.0, ux))
    if dot > 1.0 - 1.0e-10:
        return (0.0, 0.0, 0.0, 1.0)
    if dot < -1.0 + 1.0e-10:
        return (0.0, 1.0, 0.0, 0.0)
    axis = (0.0, -uz, uy)
    return quat_from_axis_angle(axis, math.acos(dot))


def quat_to_rotation_matrix(q: Sequence[float]) -> np.ndarray:
    """Convert scalar-last quaternion ``[x, y, z, w]`` to orthonormal 3x3 ``R``."""
    x, y, z, w = normalize_quat(q)
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return np.array(
        [
            [1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)],
            [2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)],
            [2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy)],
        ],
        dtype=np.float64,
    )


def rotation_matrix_to_quat(r: np.ndarray) -> tuple[float, float, float, float]:
    """Convert a right-handed 3x3 rotation matrix ``R`` to scalar-last ``[x, y, z, w]``."""
    m = np.asarray(r, dtype=np.float64)
    if m.shape != (3, 3):
        raise SplatFormatError(f"Expected 3x3 rotation matrix, got shape {m.shape}")
    # Ensure det(R) = +1
    if np.linalg.det(m) < 0.0:
        m = m.copy()
        m[:, 2] *= -1.0

    tr = float(m[0, 0] + m[1, 1] + m[2, 2])
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (m[2, 1] - m[1, 2]) / s
        y = (m[0, 2] - m[2, 0]) / s
        z = (m[1, 0] - m[0, 1]) / s
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2.0
        w = (m[2, 1] - m[1, 2]) / s
        x = 0.25 * s
        y = (m[0, 1] + m[1, 0]) / s
        z = (m[0, 2] + m[2, 0]) / s
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2.0
        w = (m[0, 2] - m[2, 0]) / s
        x = (m[0, 1] + m[1, 0]) / s
        y = 0.25 * s
        z = (m[1, 2] + m[2, 1]) / s
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2.0
        w = (m[1, 0] - m[0, 1]) / s
        x = (m[0, 2] + m[2, 0]) / s
        y = (m[1, 2] + m[2, 1]) / s
        z = 0.25 * s
    return normalize_quat((x, y, z, w))


def quats_to_rotation_matrices_batch(quats: np.ndarray) -> np.ndarray:
    """Vectorized conversion of ``(N, 4)`` scalar-last quaternions to ``(N, 3, 3)``."""
    q = np.asarray(quats, dtype=np.float64)
    norms = np.linalg.norm(q, axis=1, keepdims=True)
    bad = (~np.isfinite(norms[:, 0])) | (norms[:, 0] <= 1.0e-15)
    safe_norms = np.where(bad[:, np.newaxis], 1.0, norms)
    qn = q / safe_norms
    if np.any(bad):
        qn[bad] = np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)

    x, y, z, w = qn[:, 0], qn[:, 1], qn[:, 2], qn[:, 3]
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


def covariance_to_scale_and_quat(
    cov: np.ndarray, min_scale_kpc: float = MIN_SCALE_KPC
) -> tuple[tuple[float, float, float], tuple[float, float, float, float]]:
    """Decompose a 3x3 symmetric covariance matrix into ``(scale_kpc, quat)``."""
    c = np.asarray(cov, dtype=np.float64)
    if c.shape != (3, 3) or not np.all(np.isfinite(c)):
        raise SplatFormatError("Covariance matrix must be finite with shape (3, 3)")
    c_sym = 0.5 * (c + c.T)
    eigvals, eigvecs = np.linalg.eigh(c_sym)
    # Sort eigenvalues descending so local +x is the major principal axis
    order = np.argsort(eigvals)[::-1]
    eigvals = eigvals[order]
    eigvecs = eigvecs[:, order]
    if np.linalg.det(eigvecs) < 0.0:
        eigvecs[:, 2] *= -1.0
    min_var = max(float(min_scale_kpc), MIN_SCALE_KPC) ** 2
    scales = np.sqrt(np.maximum(eigvals, min_var))
    quat = rotation_matrix_to_quat(eigvecs)
    return (float(scales[0]), float(scales[1]), float(scales[2])), quat


# ---------------------------------------------------------------------------
# Simulation Particle & 3D Cube Builders
# ---------------------------------------------------------------------------


def _broadcast_1d(
    values: np.ndarray | Sequence[float] | float, n: int, name: str
) -> np.ndarray:
    arr = np.asarray(values, dtype=np.float64)
    if arr.ndim == 0:
        return np.full(n, float(arr), dtype=np.float64)
    if arr.shape != (n,):
        raise SplatFormatError(f"{name} must be scalar or shape ({n},), got {arr.shape}")
    return arr


def splats_from_particles(
    positions_kpc: np.ndarray | Sequence[Sequence[float]],
    smoothing_h_kpc: np.ndarray | Sequence[float] | float,
    masses_msun: np.ndarray | Sequence[float],
    temps_k: np.ndarray | Sequence[float] | float,
    metallicities_zsun: np.ndarray | Sequence[float] | float,
    *,
    covariances_kpc2: np.ndarray | None = None,
    velocities_kms: np.ndarray | None = None,
    opacity_kappa: np.ndarray | Sequence[float] | float = 0.0,
    phases: np.ndarray | Sequence[int] | SplatPhase = SplatPhase.GAS,
    hsml_to_sigma: float = 0.5,
    min_scale_kpc: float = 1.0e-3,
    max_anisotropy: float = 2.5,
    shear_v_scale_kms: float = 150.0,
) -> list[AstroGaussianSplat]:
    """Convert SPH/GIZMO/Voronoi particle arrays into mass-conserving 3D Gaussians.

    Total mass ``sum(s.weight for s in splats)`` equals ``sum(masses_msun)``
    identically. When ``covariances_kpc2`` is provided, each particle's 3x3
    covariance tensor sets its exact anisotropic principal scales and orientation.
    Otherwise, if ``velocities_kms`` is provided and ``max_anisotropy > 1.0``,
    splats are volume-preservingly elongated along local bulk velocity
    (matching ``cgs-core`` Wave 91A).
    """
    pos = np.asarray(positions_kpc, dtype=np.float64)
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise SplatFormatError(f"positions_kpc must have shape (N, 3), got {pos.shape}")
    n = pos.shape[0]
    if n == 0:
        return []

    hsml = _broadcast_1d(smoothing_h_kpc, n, "smoothing_h_kpc")
    masses = _broadcast_1d(masses_msun, n, "masses_msun")
    temps = _broadcast_1d(temps_k, n, "temps_k")
    metals = _broadcast_1d(metallicities_zsun, n, "metallicities_zsun")
    kappas = _broadcast_1d(opacity_kappa, n, "opacity_kappa")

    phase_arr = np.asarray(phases)
    if phase_arr.ndim == 0:
        phase_ints = np.full(n, int(SplatPhase(int(phase_arr))), dtype=np.int64)
    elif phase_arr.shape == (n,):
        phase_ints = phase_arr.astype(np.int64)
    else:
        raise SplatFormatError(
            f"phases must be scalar or shape ({n},), got {phase_arr.shape}"
        )

    if covariances_kpc2 is not None:
        covs = np.asarray(covariances_kpc2, dtype=np.float64)
        if covs.shape != (n, 3, 3):
            raise SplatFormatError(
                f"covariances_kpc2 must have shape ({n}, 3, 3), got {covs.shape}"
            )
    else:
        covs = None

    if velocities_kms is not None:
        vels = np.asarray(velocities_kms, dtype=np.float64)
        if vels.shape != (n, 3):
            raise SplatFormatError(
                f"velocities_kms must have shape ({n}, 3), got {vels.shape}"
            )
    else:
        vels = None

    min_s = max(float(min_scale_kpc), MIN_SCALE_KPC)
    ratio_max = max(float(max_anisotropy), 1.0)
    v_scale = max(float(shear_v_scale_kms), 1.0e-6)
    h_factor = float(hsml_to_sigma)
    if not math.isfinite(h_factor) or h_factor <= 0.0:
        raise SplatFormatError("hsml_to_sigma must be finite and strictly positive")

    splats: list[AstroGaussianSplat] = []
    for i in range(n):
        if covs is not None:
            scale_kpc, quat = covariance_to_scale_and_quat(covs[i], min_scale_kpc=min_s)
        else:
            s0 = max(float(hsml[i]) * h_factor, min_s)
            if vels is not None and ratio_max > 1.0:
                vx, vy, vz = float(vels[i, 0]), float(vels[i, 1]), float(vels[i, 2])
                speed = math.sqrt(vx * vx + vy * vy + vz * vz)
                if math.isfinite(speed) and speed > 1.0e-6:
                    # Volume-preserving elongation: sx * sy * sz == s0^3
                    elong = 1.0 + (ratio_max - 1.0) * (speed / (speed + v_scale))
                    s_par = s0 * (elong ** (2.0 / 3.0))
                    s_perp = max(s0 * (elong ** (-1.0 / 3.0)), min_s)
                    scale_kpc = (s_par, s_perp, s_perp)
                    quat = quat_align_x_to_dir((vx, vy, vz))
                else:
                    scale_kpc = (s0, s0, s0)
                    quat = (0.0, 0.0, 0.0, 1.0)
            else:
                scale_kpc = (s0, s0, s0)
                quat = (0.0, 0.0, 0.0, 1.0)

        splat = AstroGaussianSplat(
            position_kpc=(float(pos[i, 0]), float(pos[i, 1]), float(pos[i, 2])),
            scale_kpc=scale_kpc,
            quat=quat,
            weight=float(masses[i]),
            temperature_k=float(temps[i]),
            metallicity_zsun=float(metals[i]),
            opacity_kappa=float(kappas[i]),
            phase=SplatPhase(int(phase_ints[i])),
        )
        splat.validate()
        splats.append(splat)

    return splats


def splats_from_cube(
    density_cube: np.ndarray,
    temp_cube: np.ndarray | float,
    metallicity_cube: np.ndarray | float = 0.3,
    *,
    box_size_kpc: float | Sequence[float] = 200.0,
    origin_kpc: Sequence[float] | None = None,
    density_is_mass: bool = False,
    density_threshold: float = 0.0,
    voxel_sigma_factor: float = 0.55,
    opacity_kappa: float = 0.0,
    phase: SplatPhase = SplatPhase.GAS,
) -> list[AstroGaussianSplat]:
    """Convert a 3D density/temperature/(metallicity) cube into 3D Gaussians.

    By default ``density_cube`` is in ``Msun / kpc^3`` and each voxel is
    assigned mass ``weight = density * (dx * dy * dz)`` so total mass equals
    the exact cube volume integral. Set ``density_is_mass=True`` if the input
    cube already stores mass per voxel in ``Msun``.
    """
    dens = np.asarray(density_cube, dtype=np.float64)
    if dens.ndim != 3:
        raise SplatFormatError(f"density_cube must be 3D, got shape {dens.shape}")
    nx, ny, nz = dens.shape
    if nx == 0 or ny == 0 or nz == 0:
        return []

    if np.ndim(temp_cube) == 0:
        temps = np.full(dens.shape, float(temp_cube), dtype=np.float64)
    else:
        temps = np.asarray(temp_cube, dtype=np.float64)
        if temps.shape != dens.shape:
            raise SplatFormatError(
                f"temp_cube shape {temps.shape} != density_cube shape {dens.shape}"
            )

    if np.ndim(metallicity_cube) == 0:
        metals = np.full(dens.shape, float(metallicity_cube), dtype=np.float64)
    else:
        metals = np.asarray(metallicity_cube, dtype=np.float64)
        if metals.shape != dens.shape:
            raise SplatFormatError(
                f"metallicity_cube shape {metals.shape} != density_cube shape {dens.shape}"
            )

    if isinstance(box_size_kpc, (int, float)):
        box = (float(box_size_kpc), float(box_size_kpc), float(box_size_kpc))
    else:
        if len(box_size_kpc) != 3:
            raise SplatFormatError("box_size_kpc must be a float or 3-tuple")
        box = (float(box_size_kpc[0]), float(box_size_kpc[1]), float(box_size_kpc[2]))
    if not all(math.isfinite(b) and b > 0.0 for b in box):
        raise SplatFormatError("box_size_kpc components must be finite and positive")

    if origin_kpc is None:
        orig = (-0.5 * box[0], -0.5 * box[1], -0.5 * box[2])
    else:
        if len(origin_kpc) != 3:
            raise SplatFormatError("origin_kpc must have length 3")
        orig = (float(origin_kpc[0]), float(origin_kpc[1]), float(origin_kpc[2]))

    dx, dy, dz = box[0] / nx, box[1] / ny, box[2] / nz
    voxel_vol = dx * dy * dz
    if not math.isfinite(voxel_sigma_factor) or voxel_sigma_factor <= 0.0:
        raise SplatFormatError("voxel_sigma_factor must be finite and positive")
    scale = (
        max(dx * voxel_sigma_factor, MIN_SCALE_KPC),
        max(dy * voxel_sigma_factor, MIN_SCALE_KPC),
        max(dz * voxel_sigma_factor, MIN_SCALE_KPC),
    )

    mask = dens > float(density_threshold)
    ix, iy, iz = np.nonzero(mask)
    if ix.size == 0:
        return []

    xs = orig[0] + (ix.astype(np.float64) + 0.5) * dx
    ys = orig[1] + (iy.astype(np.float64) + 0.5) * dy
    zs = orig[2] + (iz.astype(np.float64) + 0.5) * dz
    vals = dens[ix, iy, iz]
    weights = vals if density_is_mass else (vals * voxel_vol)
    t_vals = temps[ix, iy, iz]
    z_vals = metals[ix, iy, iz]
    ph = SplatPhase(phase)
    kappa = float(opacity_kappa)

    splats: list[AstroGaussianSplat] = []
    for k in range(ix.size):
        splat = AstroGaussianSplat(
            position_kpc=(float(xs[k]), float(ys[k]), float(zs[k])),
            scale_kpc=scale,
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=float(weights[k]),
            temperature_k=float(t_vals[k]),
            metallicity_zsun=float(z_vals[k]),
            opacity_kappa=kappa,
            phase=ph,
        )
        splat.validate()
        splats.append(splat)

    return splats


# ---------------------------------------------------------------------------
# CGSSPLT1 Importance Sorting & Binary Pack Writer / Reader
# ---------------------------------------------------------------------------


def crc32_ieee(data: bytes | bytearray | memoryview) -> int:
    """Compute unsigned IEEE 802.3 CRC32 (matches ``cgs_core::packfile::crc32_ieee``)."""
    return zlib.crc32(data) & 0xFFFFFFFF


def sort_splats_by_importance(
    splats: Sequence[AstroGaussianSplat],
) -> list[AstroGaussianSplat]:
    """Deterministically sort splats in descending order of physical importance."""
    # Python's Timsort is stable; tie-break deterministically on weight & position
    return sorted(
        splats,
        key=lambda s: (
            -s.importance_score(),
            -abs(float(s.weight)),
            float(s.position_kpc[0]),
            float(s.position_kpc[1]),
            float(s.position_kpc[2]),
        ),
    )


def encode_splat_record(splat: AstroGaussianSplat) -> bytes:
    """Encode one validated ``AstroGaussianSplat`` into its 64-byte LE record."""
    splat.validate()
    qx, qy, qz, qw = normalize_quat(splat.quat)
    return _RECORD_STRUCT.pack(
        float(splat.position_kpc[0]),
        float(splat.position_kpc[1]),
        float(splat.position_kpc[2]),
        float(splat.scale_kpc[0]),
        float(splat.scale_kpc[1]),
        float(splat.scale_kpc[2]),
        float(qx),
        float(qy),
        float(qz),
        float(qw),
        float(splat.weight),
        float(splat.temperature_k),
        float(splat.metallicity_zsun),
        float(splat.opacity_kappa),
        int(SplatPhase(splat.phase)),
        b"\x00\x00\x00",
    )


def decode_splat_record(buf: bytes | memoryview) -> AstroGaussianSplat:
    """Decode and validate one 64-byte LE ``CGSSPLT1`` splat record."""
    if len(buf) != SPLAT_RECORD_BYTES:
        raise SplatFormatError(
            f"Expected {SPLAT_RECORD_BYTES}-byte splat record, got {len(buf)}"
        )
    (
        px,
        py,
        pz,
        sx,
        sy,
        sz,
        qx,
        qy,
        qz,
        qw,
        weight,
        temp_k,
        metal_z,
        kappa,
        phase_u8,
        reserved,
    ) = _RECORD_STRUCT.unpack(buf)
    if reserved != b"\x00\x00\x00":
        raise SplatFormatError("Non-zero reserved bytes in CGSSPLT1 splat record")
    try:
        phase = SplatPhase(phase_u8)
    except ValueError as exc:
        raise SplatFormatError(f"Invalid SplatPhase discriminant: {phase_u8}") from exc
    splat = AstroGaussianSplat(
        position_kpc=(px, py, pz),
        scale_kpc=(sx, sy, sz),
        quat=(qx, qy, qz, qw),
        weight=weight,
        temperature_k=temp_k,
        metallicity_zsun=metal_z,
        opacity_kappa=kappa,
        phase=phase,
    )
    splat.validate()
    return splat


def write_splat_pack_bytes(
    splats: Sequence[AstroGaussianSplat],
    *,
    max_splats: int = DEFAULT_MAX_SPLAT_COUNT,
) -> tuple[SplatPackHeader, bytes]:
    """Encode splats into an importance-sorted ``CGSSPLT1`` binary pack in memory."""
    if len(splats) > max_splats:
        raise SplatFormatError(
            f"Splat count {len(splats)} exceeds limit {max_splats}"
        )

    total_weight = 0.0
    bounding_radius_kpc = 0.0
    for s in splats:
        s.validate()
        total_weight += float(s.weight)
        px, py, pz = s.position_kpc
        r = math.sqrt(px * px + py * py + pz * pz)
        max_s = max(float(s.scale_kpc[0]), float(s.scale_kpc[1]), float(s.scale_kpc[2]))
        bounding_radius_kpc = max(bounding_radius_kpc, r + 3.0 * max_s)

    sorted_splats = sort_splats_by_importance(splats)
    payload = bytearray(len(sorted_splats) * SPLAT_RECORD_BYTES)
    for idx, s in enumerate(sorted_splats):
        offset = idx * SPLAT_RECORD_BYTES
        payload[offset : offset + SPLAT_RECORD_BYTES] = encode_splat_record(s)

    payload_bytes = bytes(payload)
    payload_crc32 = crc32_ieee(payload_bytes)
    bounding_radius_f32 = float(np.float32(bounding_radius_kpc))
    if not math.isfinite(total_weight) or not math.isfinite(bounding_radius_f32):
        raise SplatFormatError("Summary metadata overflowed to non-finite value")

    header_body = _HEADER_BODY_STRUCT.pack(
        SPLAT_PACK_MAGIC,
        SPLAT_PACK_VERSION,
        0,
        len(sorted_splats),
        SPLAT_RECORD_BYTES,
        payload_crc32,
        float(total_weight),
        bounding_radius_f32,
    )
    header_crc32 = crc32_ieee(header_body)
    header_bytes = header_body + struct.pack("<I", header_crc32)

    header = SplatPackHeader(
        version=SPLAT_PACK_VERSION,
        flags=0,
        splat_count=len(sorted_splats),
        record_bytes=SPLAT_RECORD_BYTES,
        payload_crc32=payload_crc32,
        total_weight=float(total_weight),
        bounding_radius_kpc=bounding_radius_f32,
        header_crc32=header_crc32,
    )
    return header, header_bytes + payload_bytes


def write_splat_pack(
    target: str | Path | BinaryIO,
    splats: Sequence[AstroGaussianSplat],
    *,
    max_splats: int = DEFAULT_MAX_SPLAT_COUNT,
) -> SplatPackHeader:
    """Write an importance-sorted ``CGSSPLT1`` binary pack to a file path or stream."""
    header, raw = write_splat_pack_bytes(splats, max_splats=max_splats)
    if isinstance(target, (str, Path)):
        path = Path(target)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
    else:
        target.write(raw)
    return header


def _parse_header_bytes(
    hdr_bytes: bytes, *, max_splats: int = DEFAULT_MAX_SPLAT_COUNT
) -> SplatPackHeader:
    if len(hdr_bytes) < SPLAT_PACK_HEADER_SIZE:
        raise SplatFormatError(
            f"Truncated CGSSPLT1 header: expected {SPLAT_PACK_HEADER_SIZE} bytes, got {len(hdr_bytes)}"
        )
    (
        magic,
        version,
        flags,
        splat_count,
        record_bytes,
        payload_crc32,
        total_weight,
        bounding_radius_kpc,
        header_crc32,
    ) = _HEADER_FULL_STRUCT.unpack(hdr_bytes[:SPLAT_PACK_HEADER_SIZE])

    if magic != SPLAT_PACK_MAGIC:
        raise SplatFormatError(f"Invalid CGSSPLT1 magic header: {magic!r}")

    computed_hdr_crc = crc32_ieee(hdr_bytes[:36])
    if computed_hdr_crc != header_crc32:
        raise SplatCrcError(
            f"CGSSPLT1 header CRC32 mismatch: expected 0x{header_crc32:08x}, got 0x{computed_hdr_crc:08x}"
        )
    if version != SPLAT_PACK_VERSION:
        raise SplatFormatError(f"Unsupported CGSSPLT1 version: {version}")
    if flags != 0:
        raise SplatFormatError(f"Unsupported CGSSPLT1 flags: {flags}")
    if record_bytes != SPLAT_RECORD_BYTES:
        raise SplatFormatError(
            f"Invalid CGSSPLT1 record_bytes: expected {SPLAT_RECORD_BYTES}, got {record_bytes}"
        )
    if splat_count > max_splats:
        raise SplatFormatError(
            f"CGSSPLT1 splat_count {splat_count} exceeds limit {max_splats}"
        )
    if (
        not math.isfinite(total_weight)
        or not math.isfinite(bounding_radius_kpc)
        or bounding_radius_kpc < 0.0
    ):
        raise SplatFormatError("Non-finite or invalid summary metadata in CGSSPLT1 header")

    return SplatPackHeader(
        version=version,
        flags=flags,
        splat_count=splat_count,
        record_bytes=record_bytes,
        payload_crc32=payload_crc32,
        total_weight=total_weight,
        bounding_radius_kpc=bounding_radius_kpc,
        header_crc32=header_crc32,
    )


def _open_binary_source(source: str | Path | bytes | bytearray | BinaryIO) -> tuple[BinaryIO, bool]:
    if isinstance(source, (str, Path)):
        return open(source, "rb"), True
    if isinstance(source, (bytes, bytearray)):
        return io.BytesIO(source), True
    return source, False


def read_splat_pack_header(
    source: str | Path | bytes | bytearray | BinaryIO,
    *,
    max_splats: int = DEFAULT_MAX_SPLAT_COUNT,
) -> SplatPackHeader:
    """Read and verify only the 40-byte ``CGSSPLT1`` header."""
    stream, should_close = _open_binary_source(source)
    try:
        hdr_bytes = stream.read(SPLAT_PACK_HEADER_SIZE)
        return _parse_header_bytes(hdr_bytes, max_splats=max_splats)
    finally:
        if should_close:
            stream.close()


def read_splat_pack(
    source: str | Path | bytes | bytearray | BinaryIO,
    *,
    max_splats: int = DEFAULT_MAX_SPLAT_COUNT,
) -> tuple[SplatPackHeader, list[AstroGaussianSplat]]:
    """Read and fully verify a ``CGSSPLT1`` pack (header CRC32 + payload CRC32 + exact size)."""
    stream, should_close = _open_binary_source(source)
    try:
        hdr_bytes = stream.read(SPLAT_PACK_HEADER_SIZE)
        header = _parse_header_bytes(hdr_bytes, max_splats=max_splats)
        expected_bytes = header.splat_count * SPLAT_RECORD_BYTES
        payload = stream.read(expected_bytes)
        if len(payload) < expected_bytes:
            raise SplatFormatError(
                f"Truncated CGSSPLT1 payload: expected {expected_bytes} bytes, got {len(payload)}"
            )
        extra = stream.read(1)
        if extra:
            raise SplatFormatError("Trailing bytes detected after CGSSPLT1 payload")

        computed_crc = crc32_ieee(payload)
        if computed_crc != header.payload_crc32:
            raise SplatCrcError(
                f"CGSSPLT1 payload CRC32 mismatch: expected 0x{header.payload_crc32:08x}, got 0x{computed_crc:08x}"
            )

        mv = memoryview(payload)
        splats = [
            decode_splat_record(mv[i * SPLAT_RECORD_BYTES : (i + 1) * SPLAT_RECORD_BYTES])
            for i in range(header.splat_count)
        ]
        return header, splats
    finally:
        if should_close:
            stream.close()


def read_splat_pack_prefix(
    source: str | Path | bytes | bytearray | BinaryIO,
    prefix_splats: int,
    *,
    max_splats: int = DEFAULT_MAX_SPLAT_COUNT,
) -> tuple[SplatPackHeader, list[AstroGaussianSplat]]:
    """Stream only the first ``prefix_splats`` highest-importance splats in ``O(k)`` I/O."""
    if prefix_splats < 0:
        raise SplatFormatError("prefix_splats must be non-negative")
    stream, should_close = _open_binary_source(source)
    try:
        hdr_bytes = stream.read(SPLAT_PACK_HEADER_SIZE)
        header = _parse_header_bytes(hdr_bytes, max_splats=max_splats)
        to_read = min(int(prefix_splats), header.splat_count)
        prefix_bytes = to_read * SPLAT_RECORD_BYTES
        buf = stream.read(prefix_bytes)
        if len(buf) < prefix_bytes:
            raise SplatFormatError(
                f"Truncated CGSSPLT1 prefix: requested {to_read} splats ({prefix_bytes} bytes), got {len(buf)} bytes"
            )
        if to_read == header.splat_count:
            extra = stream.read(1)
            if extra:
                raise SplatFormatError("Trailing bytes detected after CGSSPLT1 payload")
            computed_crc = crc32_ieee(buf)
            if computed_crc != header.payload_crc32:
                raise SplatCrcError(
                    f"CGSSPLT1 payload CRC32 mismatch: expected 0x{header.payload_crc32:08x}, got 0x{computed_crc:08x}"
                )
        mv = memoryview(buf)
        splats = [
            decode_splat_record(mv[i * SPLAT_RECORD_BYTES : (i + 1) * SPLAT_RECORD_BYTES])
            for i in range(to_read)
        ]
        return header, splats
    finally:
        if should_close:
            stream.close()


# ---------------------------------------------------------------------------
# Exact Analytical 1D Ray-Gaussian Sightline Extractor
# ---------------------------------------------------------------------------


def extract_analytical_1d_sightline(
    splats: Sequence[AstroGaussianSplat],
    origin_kpc: Sequence[float],
    dir_unit: Sequence[float],
    *,
    s_kpc: np.ndarray | Sequence[float] | None = None,
    s_min_kpc: float | None = None,
    s_max_kpc: float | None = None,
    n_samples: int = 512,
    cutoff_sigma: float = 10.0,
    hydrogen_mass_fraction: float = DEFAULT_HYDROGEN_MASS_FRACTION,
    phase_filter: set[SplatPhase] | None = None,
) -> AnalyticalSightlineResult:
    """Compute exact analytical 1D QSO sightline density profile and column density.

    For a ray ``r(s) = o + s * d_hat`` (``||d_hat|| == 1``) passing through an
    anisotropic 3D Gaussian splat with center ``mu``, principal semi-axes
    ``(sx, sy, sz)``, rotation ``R``, and weight ``w``:

    Transforming into the splat's whitened principal frame:
        ``delta_tilde = diag(1/s) R^T (o - mu)``
        ``d_tilde     = diag(1/s) R^T d_hat``
        ``a = ||d_tilde||^2 = d_hat^T Sigma^{-1} d_hat``
        ``s0 = -(delta_tilde . d_tilde) / a``
        ``q_min = ||delta_tilde + s0 * d_tilde||^2 >= 0``
        ``sigma_los = 1 / sqrt(a)``

    The exact 1D density profile along the ray is:
        ``rho_i(s) = w / ((2*pi)^(3/2) sx sy sz) * exp(-0.5 * q_min) * exp(-0.5 * ((s - s0) / sigma_los)^2)``

    And the exact closed-form integrated column density over ``(-inf, +inf)`` is:
        ``N_i = integral_{-inf}^{+inf} rho_i(s) ds = w / (2*pi * sx * sy * sz * sqrt(a)) * exp(-0.5 * q_min)``

    which identically satisfies ``iint_{R^2} N(x_perp, y_perp) dx_perp dy_perp == sum_i w_i``.
    """
    o = np.asarray(origin_kpc, dtype=np.float64)
    d = np.asarray(dir_unit, dtype=np.float64)
    if o.shape != (3,) or not np.all(np.isfinite(o)):
        raise SplatFormatError("origin_kpc must be a finite 3-vector")
    if d.shape != (3,) or not np.all(np.isfinite(d)):
        raise SplatFormatError("dir_unit must be a finite 3-vector")
    d_norm = float(np.linalg.norm(d))
    if d_norm <= 1.0e-15:
        raise SplatFormatError("dir_unit must be non-zero")
    d_hat = d / d_norm

    if s_kpc is not None:
        s_grid = np.asarray(s_kpc, dtype=np.float64)
        if s_grid.ndim != 1 or s_grid.size == 0:
            raise SplatFormatError("s_kpc must be a non-empty 1D array")
        if not np.all(np.isfinite(s_grid)):
            raise SplatFormatError("s_kpc must contain only finite values")
        if s_grid.size >= 2 and not np.all(np.diff(s_grid) > 0.0):
            raise SplatFormatError("s_kpc must be strictly increasing")
    else:
        if s_min_kpc is None or s_max_kpc is None:
            if len(splats) > 0:
                max_extent = max(
                    math.sqrt(
                        sp.position_kpc[0] ** 2
                        + sp.position_kpc[1] ** 2
                        + sp.position_kpc[2] ** 2
                    )
                    + 4.0 * max(sp.scale_kpc)
                    for sp in splats
                )
                proj_o = float(np.dot(-o, d_hat))
                lo = proj_o - max_extent if s_min_kpc is None else float(s_min_kpc)
                hi = proj_o + max_extent if s_max_kpc is None else float(s_max_kpc)
            else:
                lo = -100.0 if s_min_kpc is None else float(s_min_kpc)
                hi = 100.0 if s_max_kpc is None else float(s_max_kpc)
        else:
            lo = float(s_min_kpc)
            hi = float(s_max_kpc)
        if not math.isfinite(lo) or not math.isfinite(hi) or hi <= lo:
            raise SplatFormatError("s_min_kpc and s_max_kpc must be finite with s_max_kpc > s_min_kpc")
        if n_samples < 2:
            raise SplatFormatError("n_samples must be >= 2")
        s_grid = np.linspace(lo, hi, int(n_samples), dtype=np.float64)

    if not math.isfinite(cutoff_sigma) or cutoff_sigma <= 0.0:
        raise SplatFormatError("cutoff_sigma must be finite and strictly positive")

    n_pts = s_grid.size
    rho = np.zeros(n_pts, dtype=np.float64)
    rho_t = np.zeros(n_pts, dtype=np.float64)
    rho_z = np.zeros(n_pts, dtype=np.float64)

    if len(splats) == 0:
        return AnalyticalSightlineResult(
            origin_kpc=o,
            dir_unit=d_hat,
            s_kpc=s_grid,
            rho_msun_per_kpc3=rho,
            temperature_k=np.zeros(n_pts, dtype=np.float64),
            metallicity_zsun=np.zeros(n_pts, dtype=np.float64),
            total_column_msun_per_kpc2=0.0,
            segment_column_msun_per_kpc2=0.0,
            total_nh_cm2=0.0,
            n_intersected_splats=0,
            components=(),
        )

    # Filter by phase if requested, preserving original indices
    indices: list[int] = []
    filtered: list[AstroGaussianSplat] = []
    for idx, sp in enumerate(splats):
        if phase_filter is None or sp.phase in phase_filter:
            indices.append(idx)
            filtered.append(sp)

    if not filtered:
        return AnalyticalSightlineResult(
            origin_kpc=o,
            dir_unit=d_hat,
            s_kpc=s_grid,
            rho_msun_per_kpc3=rho,
            temperature_k=np.zeros(n_pts, dtype=np.float64),
            metallicity_zsun=np.zeros(n_pts, dtype=np.float64),
            total_column_msun_per_kpc2=0.0,
            segment_column_msun_per_kpc2=0.0,
            total_nh_cm2=0.0,
            n_intersected_splats=0,
            components=(),
        )

    m = len(filtered)
    pos = np.array([sp.position_kpc for sp in filtered], dtype=np.float64)
    scales = np.maximum(
        np.array([sp.scale_kpc for sp in filtered], dtype=np.float64), MIN_SCALE_KPC
    )
    quats = np.array([sp.quat for sp in filtered], dtype=np.float64)
    weights = np.array([sp.weight for sp in filtered], dtype=np.float64)
    temps = np.array([sp.temperature_k for sp in filtered], dtype=np.float64)
    metals = np.array([sp.metallicity_zsun for sp in filtered], dtype=np.float64)

    # Vectorized whitened-frame ray geometry:
    # R_i has shape (m, 3, 3); R_i^T v = einsum('nji,nj->ni', R, v)
    rot = quats_to_rotation_matrices_batch(quats)
    delta = o[np.newaxis, :] - pos  # (m, 3)
    inv_scales = 1.0 / scales  # (m, 3)

    delta_tilde = np.einsum("nji,nj->ni", rot, delta) * inv_scales  # (m, 3)
    d_tilde = np.einsum("nji,j->ni", rot, d_hat) * inv_scales  # (m, 3)

    a = np.einsum("ni,ni->n", d_tilde, d_tilde)  # > 0
    b = np.einsum("ni,ni->n", delta_tilde, d_tilde)
    s0 = -b / a
    # Stable computation of q_min >= 0 without catastrophic cancellation
    perp = delta_tilde + s0[:, np.newaxis] * d_tilde
    q_min = np.einsum("ni,ni->n", perp, perp)

    q_cut = float(cutoff_sigma) ** 2
    hit_mask = q_min <= q_cut
    hit_local = np.nonzero(hit_mask)[0]

    if hit_local.size == 0:
        return AnalyticalSightlineResult(
            origin_kpc=o,
            dir_unit=d_hat,
            s_kpc=s_grid,
            rho_msun_per_kpc3=rho,
            temperature_k=np.zeros(n_pts, dtype=np.float64),
            metallicity_zsun=np.zeros(n_pts, dtype=np.float64),
            total_column_msun_per_kpc2=0.0,
            segment_column_msun_per_kpc2=0.0,
            total_nh_cm2=0.0,
            n_intersected_splats=0,
            components=(),
        )

    sqrt_2pi = math.sqrt(2.0 * math.pi)
    two_pi_32 = (2.0 * math.pi) ** 1.5
    s_lo = float(s_grid[0])
    s_hi = float(s_grid[-1])
    inv_sqrt2 = 1.0 / math.sqrt(2.0)

    total_column = 0.0
    segment_column = 0.0
    components: list[SightlineGaussianComponent] = []

    for j in hit_local:
        vol_scale = float(scales[j, 0] * scales[j, 1] * scales[j, 2])
        a_j = float(a[j])
        sigma_los = 1.0 / math.sqrt(a_j)
        s0_j = float(s0[j])
        q_min_j = float(q_min[j])
        w_j = float(weights[j])

        exp_perp = math.exp(-0.5 * q_min_j)
        peak_rho = (w_j / (two_pi_32 * vol_scale)) * exp_perp
        col_inf = peak_rho * sqrt_2pi * sigma_los

        total_column += col_inf
        erf_hi = math.erf((s_hi - s0_j) * inv_sqrt2 / sigma_los)
        erf_lo = math.erf((s_lo - s0_j) * inv_sqrt2 / sigma_los)
        segment_column += 0.5 * col_inf * (erf_hi - erf_lo)

        # Exact 1D Gaussian evaluation on s_grid
        ds = (s_grid - s0_j) / sigma_los
        q_los = ds * ds
        active = q_los <= (q_cut + 25.0)
        if np.any(active):
            contrib = peak_rho * np.exp(-0.5 * q_los[active])
            rho[active] += contrib
            rho_t[active] += contrib * float(temps[j])
            rho_z[active] += contrib * float(metals[j])

        components.append(
            SightlineGaussianComponent(
                splat_index=indices[int(j)],
                s0_kpc=s0_j,
                sigma_los_kpc=sigma_los,
                column_msun_per_kpc2=col_inf,
                peak_rho_msun_per_kpc3=peak_rho,
                q_min=q_min_j,
                temperature_k=float(temps[j]),
                metallicity_zsun=float(metals[j]),
                phase=filtered[int(j)].phase,
            )
        )

    pos_rho = rho > 0.0
    temp_profile = np.zeros(n_pts, dtype=np.float64)
    metal_profile = np.zeros(n_pts, dtype=np.float64)
    temp_profile[pos_rho] = rho_t[pos_rho] / rho[pos_rho]
    metal_profile[pos_rho] = rho_z[pos_rho] / rho[pos_rho]

    nh_factor = (
        float(hydrogen_mass_fraction) * MSUN_G / (PROTON_MASS_G * KPC_CM * KPC_CM)
    )
    total_nh = total_column * nh_factor

    return AnalyticalSightlineResult(
        origin_kpc=o,
        dir_unit=d_hat,
        s_kpc=s_grid,
        rho_msun_per_kpc3=rho,
        temperature_k=temp_profile,
        metallicity_zsun=metal_profile,
        total_column_msun_per_kpc2=float(total_column),
        segment_column_msun_per_kpc2=float(segment_column),
        total_nh_cm2=float(total_nh),
        n_intersected_splats=len(components),
        components=tuple(components),
    )


# ---------------------------------------------------------------------------
# Synthetic Multi-Phase Halo Demo Generator
# ---------------------------------------------------------------------------


def build_demo_halo_splats(
    *, n_gas: int = 256, n_filaments: int = 64, n_dust: int = 32, seed: int = 42
) -> list[AstroGaussianSplat]:
    """Generate a deterministic synthetic multi-phase CGM halo for testing/demos."""
    rng = np.random.default_rng(seed)

    # 1. Warm-hot CGM + cool disk gas
    r_gas = rng.exponential(scale=35.0, size=n_gas)
    cos_t = rng.uniform(-1.0, 1.0, size=n_gas)
    sin_t = np.sqrt(np.maximum(0.0, 1.0 - cos_t * cos_t))
    phi = rng.uniform(0.0, 2.0 * math.pi, size=n_gas)
    pos_gas = np.column_stack(
        [r_gas * sin_t * np.cos(phi), r_gas * sin_t * np.sin(phi), r_gas * cos_t]
    )
    h_gas = np.clip(0.15 * r_gas + 1.5, 1.0, 25.0)
    m_gas = rng.lognormal(mean=math.log(1.0e7), sigma=0.8, size=n_gas)
    t_gas = np.where(r_gas < 15.0, 1.5e4, 1.2e6)
    z_gas = np.where(r_gas < 15.0, 1.0, 0.25)
    splats = splats_from_particles(
        pos_gas, h_gas, m_gas, t_gas, z_gas, phases=SplatPhase.GAS
    )

    # 2. Anisotropic cosmic-web / outflow filaments
    if n_filaments > 0:
        t_param = np.linspace(-120.0, 120.0, n_filaments)
        pos_fil = np.column_stack(
            [
                t_param,
                12.0 * np.sin(t_param / 40.0) + rng.normal(0.0, 1.5, size=n_filaments),
                8.0 * np.cos(t_param / 55.0) + rng.normal(0.0, 1.5, size=n_filaments),
            ]
        )
        vel_fil = np.tile(np.array([[220.0, 40.0, -25.0]]), (n_filaments, 1))
        h_fil = np.full(n_filaments, 6.0)
        m_fil = np.full(n_filaments, 3.0e7)
        t_fil = np.full(n_filaments, 4.0e4)
        z_fil = np.full(n_filaments, 0.15)
        splats.extend(
            splats_from_particles(
                pos_fil,
                h_fil,
                m_fil,
                t_fil,
                z_fil,
                velocities_kms=vel_fil,
                phases=SplatPhase.FILAMENT,
            )
        )

    # 3. Inner dust clumps
    if n_dust > 0:
        r_d = rng.uniform(1.0, 12.0, size=n_dust)
        phi_d = rng.uniform(0.0, 2.0 * math.pi, size=n_dust)
        pos_d = np.column_stack(
            [r_d * np.cos(phi_d), r_d * np.sin(phi_d), rng.normal(0.0, 0.5, size=n_dust)]
        )
        splats.extend(
            splats_from_particles(
                pos_d,
                np.full(n_dust, 1.2),
                np.full(n_dust, 5.0e5),
                np.full(n_dust, 30.0),
                np.full(n_dust, 1.2),
                opacity_kappa=1.0e-7,
                phases=SplatPhase.DUST,
            )
        )

    return splats


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------


def _parse_vec3(spec: str) -> tuple[float, float, float]:
    parts = [p.strip() for p in spec.split(",")]
    if len(parts) != 3:
        raise argparse.ArgumentTypeError(f"Expected 3 comma-separated floats, got {spec!r}")
    try:
        return (float(parts[0]), float(parts[1]), float(parts[2]))
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid float in vector {spec!r}") from exc


def _cmd_particles(args: argparse.Namespace) -> int:
    data = np.load(args.input)
    splats = splats_from_particles(
        positions_kpc=data["positions_kpc"],
        smoothing_h_kpc=data["smoothing_h_kpc"],
        masses_msun=data["masses_msun"],
        temps_k=data["temps_k"],
        metallicities_zsun=data["metallicities_zsun"],
        covariances_kpc2=data["covariances_kpc2"] if "covariances_kpc2" in data else None,
        velocities_kms=data["velocities_kms"] if "velocities_kms" in data else None,
        opacity_kappa=data["opacity_kappa"] if "opacity_kappa" in data else 0.0,
        phases=data["phases"] if "phases" in data else SplatPhase.GAS,
        hsml_to_sigma=args.hsml_to_sigma,
        min_scale_kpc=args.min_scale_kpc,
    )
    header = write_splat_pack(args.output, splats)
    summary = {
        "mode": "particles",
        "output": str(args.output),
        "bytes": Path(args.output).stat().st_size,
        "header": header.to_dict(),
    }
    print(json.dumps(summary, indent=2))
    return 0


def _cmd_cube(args: argparse.Namespace) -> int:
    data = np.load(args.input)
    density = data["density_cube"]
    temps = data["temp_cube"] if "temp_cube" in data else args.default_temp_k
    metals = (
        data["metallicity_cube"] if "metallicity_cube" in data else args.default_metallicity
    )
    splats = splats_from_cube(
        density,
        temps,
        metals,
        box_size_kpc=args.box_size_kpc,
        density_is_mass=args.density_is_mass,
        density_threshold=args.density_threshold,
        voxel_sigma_factor=args.voxel_sigma_factor,
    )
    header = write_splat_pack(args.output, splats)
    summary = {
        "mode": "cube",
        "output": str(args.output),
        "bytes": Path(args.output).stat().st_size,
        "header": header.to_dict(),
    }
    print(json.dumps(summary, indent=2))
    return 0


def _cmd_demo(args: argparse.Namespace) -> int:
    splats = build_demo_halo_splats(
        n_gas=args.n_gas, n_filaments=args.n_filaments, n_dust=args.n_dust, seed=args.seed
    )
    header = write_splat_pack(args.output, splats)
    summary = {
        "mode": "demo",
        "output": str(args.output),
        "bytes": Path(args.output).stat().st_size,
        "header": header.to_dict(),
    }
    print(json.dumps(summary, indent=2))
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    header, splats = read_splat_pack(args.input)
    scores = [s.importance_score() for s in splats]
    monotone = all(scores[i] >= scores[i + 1] - 1.0e-12 * max(1.0, scores[i]) for i in range(len(scores) - 1))
    total_mass = sum(s.weight for s in splats)
    prefix_10 = max(1, len(splats) // 10) if splats else 0
    _, pref_splats = read_splat_pack_prefix(args.input, prefix_10)
    prefix_mass_fraction = (
        sum(s.weight for s in pref_splats) / total_mass if total_mass > 0.0 else 1.0
    )
    summary = {
        "status": "ok",
        "input": str(args.input),
        "header": header.to_dict(),
        "importance_monotone_descending": monotone,
        "sum_weight": total_mass,
        "header_weight_rel_err": abs(total_mass - header.total_weight) / max(abs(header.total_weight), 1.0),
        "prefix_10pct_count": len(pref_splats),
        "prefix_10pct_mass_fraction": prefix_mass_fraction,
    }
    print(json.dumps(summary, indent=2))
    if not monotone:
        return 2
    return 0


def _cmd_sightline(args: argparse.Namespace) -> int:
    if args.prefix_splats is not None:
        _, splats = read_splat_pack_prefix(args.input, args.prefix_splats)
    else:
        _, splats = read_splat_pack(args.input)
    result = extract_analytical_1d_sightline(
        splats,
        origin_kpc=args.origin,
        dir_unit=args.dir,
        s_min_kpc=args.s_min,
        s_max_kpc=args.s_max,
        n_samples=args.n_samples,
        cutoff_sigma=args.cutoff_sigma,
    )
    print(json.dumps(result.to_dict(include_profiles=not args.summary_only), indent=2))
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="build_astro_splat_pack.py",
        description="Build, verify, and analytically sightline-sample CGSSPLT1 Astro-3DGS packs.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_part = sub.add_parser("particles", help="Convert particle .npz arrays to .cgs-splat")
    p_part.add_argument("--input", required=True, type=Path, help="Input .npz particle archive")
    p_part.add_argument("--output", required=True, type=Path, help="Output .cgs-splat file")
    p_part.add_argument("--hsml-to-sigma", type=float, default=0.5)
    p_part.add_argument("--min-scale-kpc", type=float, default=1.0e-3)
    p_part.set_defaults(func=_cmd_particles)

    p_cube = sub.add_parser("cube", help="Convert 3D density/temp .npz cube to .cgs-splat")
    p_cube.add_argument("--input", required=True, type=Path, help="Input .npz cube archive")
    p_cube.add_argument("--output", required=True, type=Path, help="Output .cgs-splat file")
    p_cube.add_argument("--box-size-kpc", type=float, default=200.0)
    p_cube.add_argument("--density-is-mass", action="store_true")
    p_cube.add_argument("--density-threshold", type=float, default=0.0)
    p_cube.add_argument("--voxel-sigma-factor", type=float, default=0.55)
    p_cube.add_argument("--default-temp-k", type=float, default=1.0e5)
    p_cube.add_argument("--default-metallicity", type=float, default=0.3)
    p_cube.set_defaults(func=_cmd_cube)

    p_demo = sub.add_parser("demo", help="Generate a deterministic synthetic halo .cgs-splat pack")
    p_demo.add_argument("--output", required=True, type=Path, help="Output .cgs-splat file")
    p_demo.add_argument("--n-gas", type=int, default=256)
    p_demo.add_argument("--n-filaments", type=int, default=64)
    p_demo.add_argument("--n-dust", type=int, default=32)
    p_demo.add_argument("--seed", type=int, default=42)
    p_demo.set_defaults(func=_cmd_demo)

    p_ver = sub.add_parser("verify", help="Verify CGSSPLT1 CRC32 integrity and importance order")
    p_ver.add_argument("input", type=Path, help="Input .cgs-splat file")
    p_ver.set_defaults(func=_cmd_verify)

    p_sl = sub.add_parser(
        "sightline", help="Extract exact analytical 1D QSO sightline profile from a .cgs-splat pack"
    )
    p_sl.add_argument("input", type=Path, help="Input .cgs-splat file")
    p_sl.add_argument("--origin", type=_parse_vec3, default=(0.0, 0.0, -150.0))
    p_sl.add_argument("--dir", type=_parse_vec3, default=(0.0, 0.0, 1.0))
    p_sl.add_argument("--s-min", type=float, default=None)
    p_sl.add_argument("--s-max", type=float, default=None)
    p_sl.add_argument("--n-samples", type=int, default=256)
    p_sl.add_argument("--cutoff-sigma", type=float, default=10.0)
    p_sl.add_argument("--prefix-splats", type=int, default=None)
    p_sl.add_argument("--summary-only", action="store_true")
    p_sl.set_defaults(func=_cmd_sightline)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
