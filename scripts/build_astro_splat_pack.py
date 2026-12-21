#!/usr/bin/env python3
"""Build and verify Astro-3DGS CGSSPLT1 packs for real-time 3D & 2D rendering.

Strict Astro-3DGS Scientific Boundary:
    Astro-3DGS is 100% training-free and strictly for real-time 3D & 2D
    rendering ONLY. 1D QSO absorption spectroscopy stays 100% on native
    simulation particles/Voronoi cells and is intentionally NOT exposed on
    `.cgs-splat` packs.

Pure-stdlib + NumPy CLI and library implementing:

1. **Particle & 3D Cube to ``CGSSPLT1`` Binary Pack Builder:**
   - Converts SPH/GIZMO/Voronoi particle arrays (``positions_kpc``,
     ``smoothing_h_kpc``, ``masses_msun``, ``temps_k``, ``metallicities_zsun``,
     plus optional local 3x3 covariance tensors or velocity-shear elongation)
     into mass-conserving anisotropic 3D Gaussians.
   - Converts 3D density/temperature/(optional metallicity) volume cubes into
     mass-conserving anisotropic 3D Gaussians.
   - Writes and verifies the canonical ``CGSSPLT1`` progressive binary pack
     format (100% wire-compatible with Rust ``cgs_core::gaussian_splat`` and
     JS ``gaussianSplatRenderer.js``):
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
"""

from __future__ import annotations

import argparse
import contextlib
import dataclasses
import enum
import io
import json
import math
import os
import stat
import struct
import sys
import tempfile
import zipfile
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
_F32_STRUCT = struct.Struct("<f")
_F64_STRUCT = struct.Struct("<d")

# Record: pos(3f), scale(3f), quat(4f), weight(d), temp(f), metal(f),
#         opacity(f), phase(B), reserved(3s)
_RECORD_STRUCT = struct.Struct("<3f3f4fdfffB3s")  # 64 bytes

if _HEADER_BODY_STRUCT.size != 36:
    raise RuntimeError(f"unexpected header body size: {_HEADER_BODY_STRUCT.size}")
if _HEADER_FULL_STRUCT.size != SPLAT_PACK_HEADER_SIZE:
    raise RuntimeError(f"unexpected header size: {_HEADER_FULL_STRUCT.size}")
if _RECORD_STRUCT.size != SPLAT_RECORD_BYTES:
    raise RuntimeError(f"unexpected record size: {_RECORD_STRUCT.size}")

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
        if len(position_kpc) != 3:
            raise SplatFormatError("position_kpc must contain 3 finite values")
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
            phase=_parse_phase(phase),
        )

    def validate(self) -> None:
        if len(self.position_kpc) != 3:
            raise SplatFormatError("position_kpc must contain 3 finite values")
        for v in self.position_kpc:
            _to_f32(v, "position_kpc")

        if len(self.scale_kpc) != 3:
            raise SplatFormatError(
                "scale_kpc must contain 3 finite strictly positive values"
            )
        for v in self.scale_kpc:
            sv = _to_f32(v, "scale_kpc")
            if sv <= 0.0:
                raise SplatFormatError(
                    "scale_kpc must contain 3 finite strictly positive IEEE-754 f32 values"
                )

        if len(self.quat) != 4:
            raise SplatFormatError("quat must contain 4 finite values")
        q_f32 = tuple(_to_f32(v, "quat") for v in self.quat)
        q_norm_sq = sum(q * q for q in q_f32)
        if not math.isfinite(q_norm_sq) or q_norm_sq <= 1.0e-20:
            raise SplatFormatError("quat must have non-zero norm")

        if not math.isfinite(self.weight):
            raise SplatFormatError("weight must be finite")

        temp_f32 = _to_f32(self.temperature_k, "temperature_k")
        if temp_f32 < 0.0:
            raise SplatFormatError("temperature_k must be finite and non-negative")

        metal_f32 = _to_f32(self.metallicity_zsun, "metallicity_zsun")
        if metal_f32 < 0.0:
            raise SplatFormatError("metallicity_zsun must be finite and non-negative")

        kappa_f32 = _to_f32(self.opacity_kappa, "opacity_kappa")
        if kappa_f32 < 0.0:
            raise SplatFormatError("opacity_kappa must be finite and non-negative")

        _parse_phase(self.phase)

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


# ---------------------------------------------------------------------------
# Quaternion & Rotation Utilities (exact parity with cgs-core Wave 91A)
# ---------------------------------------------------------------------------


def _parse_phase(phase: object) -> SplatPhase:
    if isinstance(phase, (bool, np.bool_)):
        raise SplatFormatError(f"invalid SplatPhase: {phase!r}")
    try:
        return SplatPhase(phase)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"invalid SplatPhase: {phase!r}") from exc


def _require_non_negative_int(value: object, name: str) -> int:
    if isinstance(value, (bool, np.bool_)) or not isinstance(value, int) or value < 0:
        raise SplatFormatError(f"{name} must be a non-negative integer, got {value!r}")
    return value


def _require_finite_scalar(value: object, name: str) -> float:
    if isinstance(value, (bool, np.bool_)):
        raise SplatFormatError(f"{name} must be a finite number, got {value!r}")
    try:
        fval = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(fval):
        raise SplatFormatError(f"{name} must be finite")
    return fval


def normalize_quat(q: Sequence[float]) -> tuple[float, float, float, float]:
    """Normalize a scalar-last quaternion ``[x, y, z, w]`` in float64."""
    if len(q) != 4:
        raise SplatFormatError(f"quat must have length 4, got {len(q)}")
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
    if len(axis) != 3:
        raise SplatFormatError(f"axis must have length 3, got {len(axis)}")
    ax, ay, az = float(axis[0]), float(axis[1]), float(axis[2])
    ang = float(angle_rad)
    length = math.sqrt(ax * ax + ay * ay + az * az)
    if not math.isfinite(length) or length <= 1.0e-30 or not math.isfinite(ang):
        return (0.0, 0.0, 0.0, 1.0)
    half = 0.5 * ang
    s = math.sin(half) / length
    c = math.cos(half)
    return normalize_quat((ax * s, ay * s, az * s, c))


def quat_align_x_to_dir(direction: Sequence[float]) -> tuple[float, float, float, float]:
    """Build a unit quaternion rotating local ``+x`` onto ``direction``."""
    if len(direction) != 3:
        raise SplatFormatError(f"direction must have length 3, got {len(direction)}")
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
    if not np.all(np.isfinite(m)):
        raise SplatFormatError("Rotation matrix must contain only finite values")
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
    try:
        q = np.asarray(quats, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"quats must be convertible to float64 array: {exc}") from exc
    if q.ndim != 2 or q.shape[1] != 4:
        raise SplatFormatError(f"quats must have shape (N, 4), got {q.shape}")
    if q.shape[0] == 0:
        return np.empty((0, 3, 3), dtype=np.float64)
    with np.errstate(over="ignore", invalid="ignore"):
        norms = np.linalg.norm(q, axis=1, keepdims=True)
    bad = (~np.isfinite(norms[:, 0])) | (norms[:, 0] <= 1.0e-15)
    safe_q = np.where(bad[:, np.newaxis], np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64), q)
    safe_norms = np.where(bad[:, np.newaxis], 1.0, norms)
    qn = safe_q / safe_norms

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
    min_s_arg = _require_finite_scalar(min_scale_kpc, "min_scale_kpc")
    if min_s_arg < 0.0:
        raise SplatFormatError("min_scale_kpc must be finite and non-negative")
    try:
        c = np.asarray(cov, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"Covariance matrix must be numeric: {exc}") from exc
    if c.shape != (3, 3) or not np.all(np.isfinite(c)):
        raise SplatFormatError("Covariance matrix must be finite with shape (3, 3)")
    with np.errstate(over="ignore"):
        c_sym = 0.5 * (c + c.T)
    if not np.all(np.isfinite(c_sym)):
        raise SplatFormatError("Symmetrized covariance matrix overflowed to non-finite values")
    try:
        eigvals, eigvecs = np.linalg.eigh(c_sym)
    except np.linalg.LinAlgError as exc:
        raise SplatFormatError(f"Covariance eigendecomposition failed: {exc}") from exc
    # Sort eigenvalues descending so local +x is the major principal axis
    order = np.argsort(eigvals)[::-1]
    eigvals = eigvals[order]
    eigvecs = eigvecs[:, order]
    if np.linalg.det(eigvecs) < 0.0:
        eigvecs[:, 2] *= -1.0
    min_s = max(min_s_arg, MIN_SCALE_KPC)
    try:
        min_var = min_s ** 2
    except OverflowError as exc:
        raise SplatFormatError("min_scale_kpc squared overflowed") from exc
    if not math.isfinite(min_var):
        raise SplatFormatError("min_scale_kpc squared overflowed to non-finite value")
    scales = np.sqrt(np.maximum(eigvals, min_var))
    if not np.all(np.isfinite(scales)):
        raise SplatFormatError("Covariance principal scales must be finite")
    quat = rotation_matrix_to_quat(eigvecs)
    return (float(scales[0]), float(scales[1]), float(scales[2])), quat


# ---------------------------------------------------------------------------
# Simulation Particle & 3D Cube Builders
# ---------------------------------------------------------------------------


def _broadcast_1d(
    values: np.ndarray | Sequence[float] | float, n: int, name: str
) -> np.ndarray:
    try:
        arr = np.asarray(values, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"{name} must be convertible to float64 array: {exc}") from exc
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
    try:
        pos = np.asarray(positions_kpc, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"positions_kpc must be convertible to float64 array: {exc}") from exc
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise SplatFormatError(f"positions_kpc must have shape (N, 3), got {pos.shape}")
    n = pos.shape[0]

    min_s_arg = _require_finite_scalar(min_scale_kpc, "min_scale_kpc")
    if min_s_arg <= 0.0:
        raise SplatFormatError("min_scale_kpc must be finite and strictly positive")
    ratio_max = _require_finite_scalar(max_anisotropy, "max_anisotropy")
    if ratio_max < 1.0:
        raise SplatFormatError("max_anisotropy must be finite and >= 1.0")
    v_scale = _require_finite_scalar(shear_v_scale_kms, "shear_v_scale_kms")
    if v_scale <= 0.0:
        raise SplatFormatError("shear_v_scale_kms must be finite and strictly positive")
    h_factor = _require_finite_scalar(hsml_to_sigma, "hsml_to_sigma")
    if h_factor <= 0.0:
        raise SplatFormatError("hsml_to_sigma must be finite and strictly positive")

    hsml = _broadcast_1d(smoothing_h_kpc, n, "smoothing_h_kpc")
    masses = _broadcast_1d(masses_msun, n, "masses_msun")
    temps = _broadcast_1d(temps_k, n, "temps_k")
    metals = _broadcast_1d(metallicities_zsun, n, "metallicities_zsun")
    kappas = _broadcast_1d(opacity_kappa, n, "opacity_kappa")

    if isinstance(phases, (bool, np.bool_)):
        raise SplatFormatError("phases must contain integer SplatPhase values, got bool")
    phase_arr = np.asarray(phases)
    if np.issubdtype(phase_arr.dtype, np.bool_):
        raise SplatFormatError("phases must contain integer SplatPhase values, got bool")
    if np.issubdtype(phase_arr.dtype, np.floating):
        if not np.all(np.isfinite(phase_arr)) or not np.all(phase_arr == np.floor(phase_arr)):
            raise SplatFormatError("phases must contain finite integer values, got non-integer float")
    elif not np.issubdtype(phase_arr.dtype, np.integer):
        raise SplatFormatError(f"phases must have integer dtype, got {phase_arr.dtype}")

    if phase_arr.ndim == 0:
        phase_ints = np.full(n, int(_parse_phase(int(phase_arr))), dtype=np.int64)
    elif phase_arr.shape == (n,):
        phase_ints = phase_arr.astype(np.int64)
    else:
        raise SplatFormatError(
            f"phases must be scalar or shape ({n},), got {phase_arr.shape}"
        )

    if covariances_kpc2 is not None:
        try:
            covs = np.asarray(covariances_kpc2, dtype=np.float64)
        except (TypeError, ValueError) as exc:
            raise SplatFormatError(f"covariances_kpc2 must be convertible to float64 array: {exc}") from exc
        if covs.shape != (n, 3, 3):
            raise SplatFormatError(
                f"covariances_kpc2 must have shape ({n}, 3, 3), got {covs.shape}"
            )
    else:
        covs = None

    if velocities_kms is not None:
        try:
            vels = np.asarray(velocities_kms, dtype=np.float64)
        except (TypeError, ValueError) as exc:
            raise SplatFormatError(f"velocities_kms must be convertible to float64 array: {exc}") from exc
        if vels.shape != (n, 3):
            raise SplatFormatError(
                f"velocities_kms must have shape ({n}, 3), got {vels.shape}"
            )
    else:
        vels = None

    if n == 0:
        return []

    min_s = max(min_s_arg, MIN_SCALE_KPC)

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

        try:
            phase_val = SplatPhase(int(phase_ints[i]))
        except ValueError as exc:
            raise SplatFormatError(f"Invalid SplatPhase discriminant: {phase_ints[i]}") from exc
        splat = AstroGaussianSplat(
            position_kpc=(float(pos[i, 0]), float(pos[i, 1]), float(pos[i, 2])),
            scale_kpc=scale_kpc,
            quat=quat,
            weight=float(masses[i]),
            temperature_k=float(temps[i]),
            metallicity_zsun=float(metals[i]),
            opacity_kappa=float(kappas[i]),
            phase=phase_val,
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
    try:
        dens = np.asarray(density_cube, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"density_cube must be convertible to float64 array: {exc}") from exc
    if dens.ndim != 3:
        raise SplatFormatError(f"density_cube must be 3D, got shape {dens.shape}")
    if not np.all(np.isfinite(dens)):
        raise SplatFormatError("density_cube must contain only finite values")
    threshold = _require_finite_scalar(density_threshold, "density_threshold")
    sigma_factor = _require_finite_scalar(voxel_sigma_factor, "voxel_sigma_factor")
    if sigma_factor <= 0.0:
        raise SplatFormatError("voxel_sigma_factor must be finite and positive")
    kappa = _require_finite_scalar(opacity_kappa, "opacity_kappa")
    if kappa < 0.0:
        raise SplatFormatError("opacity_kappa must be finite and non-negative")
    ph = _parse_phase(phase)
    if isinstance(box_size_kpc, (bool, np.bool_, str, bytes)):
        raise SplatFormatError("box_size_kpc must be a float or 3-tuple")
    nx, ny, nz = dens.shape

    if np.ndim(temp_cube) == 0:
        temps = np.full(dens.shape, _require_finite_scalar(temp_cube, "temp_cube"), dtype=np.float64)
    else:
        try:
            temps = np.asarray(temp_cube, dtype=np.float64)
        except (TypeError, ValueError) as exc:
            raise SplatFormatError(f"temp_cube must be convertible to float64 array: {exc}") from exc
        if temps.shape != dens.shape:
            raise SplatFormatError(
                f"temp_cube shape {temps.shape} != density_cube shape {dens.shape}"
            )

    if np.ndim(metallicity_cube) == 0:
        metals = np.full(
            dens.shape,
            _require_finite_scalar(metallicity_cube, "metallicity_cube"),
            dtype=np.float64,
        )
    else:
        try:
            metals = np.asarray(metallicity_cube, dtype=np.float64)
        except (TypeError, ValueError) as exc:
            raise SplatFormatError(
                f"metallicity_cube must be convertible to float64 array: {exc}"
            ) from exc
        if metals.shape != dens.shape:
            raise SplatFormatError(
                f"metallicity_cube shape {metals.shape} != density_cube shape {dens.shape}"
            )

    if np.ndim(box_size_kpc) == 0:
        bval = _require_finite_scalar(box_size_kpc, "box_size_kpc")
        box = (bval, bval, bval)
    else:
        if len(box_size_kpc) != 3:
            raise SplatFormatError("box_size_kpc must be a float or 3-tuple")
        box = (
            _require_finite_scalar(box_size_kpc[0], "box_size_kpc"),
            _require_finite_scalar(box_size_kpc[1], "box_size_kpc"),
            _require_finite_scalar(box_size_kpc[2], "box_size_kpc"),
        )
    if not all(b > 0.0 for b in box):
        raise SplatFormatError("box_size_kpc components must be finite and positive")

    if origin_kpc is None:
        orig = (-0.5 * box[0], -0.5 * box[1], -0.5 * box[2])
    else:
        if isinstance(origin_kpc, (str, bytes)) or len(origin_kpc) != 3:
            raise SplatFormatError("origin_kpc must have length 3")
        orig = (
            _require_finite_scalar(origin_kpc[0], "origin_kpc"),
            _require_finite_scalar(origin_kpc[1], "origin_kpc"),
            _require_finite_scalar(origin_kpc[2], "origin_kpc"),
        )

    if nx == 0 or ny == 0 or nz == 0:
        return []

    dx, dy, dz = box[0] / nx, box[1] / ny, box[2] / nz
    voxel_vol = dx * dy * dz
    scale = (
        max(dx * sigma_factor, MIN_SCALE_KPC),
        max(dy * sigma_factor, MIN_SCALE_KPC),
        max(dz * sigma_factor, MIN_SCALE_KPC),
    )

    mask = dens > threshold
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


def _to_f32(value: float, field_name: str) -> float:
    """Convert ``value`` to a finite IEEE-754 ``f32`` or raise ``SplatFormatError``."""
    try:
        fval = float(value)
    except (TypeError, ValueError) as exc:
        raise SplatFormatError(f"{field_name} must be finite") from exc
    if not math.isfinite(fval):
        raise SplatFormatError(f"{field_name} must be finite")
    try:
        packed = _F32_STRUCT.pack(fval)
    except (OverflowError, struct.error) as exc:
        raise SplatFormatError(
            f"{field_name} exceeds IEEE-754 f32 range: {fval!r}"
        ) from exc
    return _F32_STRUCT.unpack(packed)[0]


def _f32_total_key(value: float, field_name: str) -> int:
    """Order-preserving integer key matching Rust ``f32::total_cmp``."""
    fval = float(value)
    if not math.isfinite(fval):
        raise SplatFormatError(f"{field_name} must be finite")
    try:
        packed = _F32_STRUCT.pack(fval)
    except (OverflowError, struct.error) as exc:
        raise SplatFormatError(
            f"{field_name} exceeds IEEE-754 f32 range: {fval!r}"
        ) from exc
    bits = struct.unpack("<I", packed)[0]
    return bits ^ 0xFFFFFFFF if (bits & 0x80000000) else bits ^ 0x80000000


def _f64_total_key(value: float, field_name: str) -> int:
    """Order-preserving integer key matching Rust ``f64::total_cmp``."""
    fval = float(value)
    if not math.isfinite(fval):
        raise SplatFormatError(f"{field_name} must be finite")
    bits = struct.unpack("<Q", _F64_STRUCT.pack(fval))[0]
    return (
        bits ^ 0xFFFFFFFFFFFFFFFF
        if (bits & 0x8000000000000000)
        else bits ^ 0x8000000000000000
    )


def _splat_sort_key(splat: AstroGaussianSplat) -> tuple[int, ...]:
    """Total-order sort key matching Rust ``compare_splat_importance_desc``."""
    sx = _to_f32(splat.scale_kpc[0], "scale_kpc")
    sy = _to_f32(splat.scale_kpc[1], "scale_kpc")
    sz = _to_f32(splat.scale_kpc[2], "scale_kpc")
    s_clamp_x = max(sx, MIN_SCALE_KPC)
    s_clamp_y = max(sy, MIN_SCALE_KPC)
    s_clamp_z = max(sz, MIN_SCALE_KPC)
    importance = abs(float(splat.weight)) * (
        (s_clamp_x * s_clamp_y * s_clamp_z) ** (2.0 / 3.0)
    )
    q_f32 = tuple(_to_f32(v, "quat") for v in splat.quat)
    qx, qy, qz, qw = normalize_quat(q_f32)
    return (
        -_f64_total_key(importance, "importance_score"),
        -_f64_total_key(splat.weight, "weight"),
        _f32_total_key(splat.position_kpc[0], "position_kpc"),
        _f32_total_key(splat.position_kpc[1], "position_kpc"),
        _f32_total_key(splat.position_kpc[2], "position_kpc"),
        int(_parse_phase(splat.phase)),
        _f32_total_key(sx, "scale_kpc"),
        _f32_total_key(sy, "scale_kpc"),
        _f32_total_key(sz, "scale_kpc"),
        _f32_total_key(qx, "quat"),
        _f32_total_key(qy, "quat"),
        _f32_total_key(qz, "quat"),
        _f32_total_key(qw, "quat"),
        _f32_total_key(splat.temperature_k, "temperature_k"),
        _f32_total_key(splat.metallicity_zsun, "metallicity_zsun"),
        _f32_total_key(splat.opacity_kappa, "opacity_kappa"),
    )


def sort_splats_by_importance(
    splats: Sequence[AstroGaussianSplat],
) -> list[AstroGaussianSplat]:
    """Deterministically sort splats in descending order of physical importance.

    Matches Rust ``cgs_core::gaussian_splat::compare_splat_importance_desc``
    across all serialized ``f32``/``f64``/``u8`` fields so any permutation of
    the input produces byte-for-byte identical ``CGSSPLT1`` payloads.
    """
    return sorted(splats, key=_splat_sort_key)


def encode_splat_record(splat: AstroGaussianSplat) -> bytes:
    """Encode one validated ``AstroGaussianSplat`` into its 64-byte LE record."""
    splat.validate()
    q_f32 = tuple(_to_f32(v, "quat") for v in splat.quat)
    qx, qy, qz, qw = normalize_quat(q_f32)
    try:
        return _RECORD_STRUCT.pack(
            _to_f32(splat.position_kpc[0], "position_kpc"),
            _to_f32(splat.position_kpc[1], "position_kpc"),
            _to_f32(splat.position_kpc[2], "position_kpc"),
            _to_f32(splat.scale_kpc[0], "scale_kpc"),
            _to_f32(splat.scale_kpc[1], "scale_kpc"),
            _to_f32(splat.scale_kpc[2], "scale_kpc"),
            _to_f32(qx, "quat"),
            _to_f32(qy, "quat"),
            _to_f32(qz, "quat"),
            _to_f32(qw, "quat"),
            float(splat.weight),
            _to_f32(splat.temperature_k, "temperature_k"),
            _to_f32(splat.metallicity_zsun, "metallicity_zsun"),
            _to_f32(splat.opacity_kappa, "opacity_kappa"),
            int(_parse_phase(splat.phase)),
            b"\x00\x00\x00",
        )
    except (OverflowError, struct.error) as exc:
        raise SplatFormatError(f"failed to encode CGSSPLT1 record: {exc}") from exc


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
    max_splats = _require_non_negative_int(max_splats, "max_splats")
    if len(splats) > max_splats:
        raise SplatFormatError(
            f"Splat count {len(splats)} exceeds limit {max_splats}"
        )

    total_weight = 0.0
    bounding_radius_kpc = 0.0
    for s in splats:
        s.validate()
        total_weight += float(s.weight)
        px = _to_f32(s.position_kpc[0], "position_kpc")
        py = _to_f32(s.position_kpc[1], "position_kpc")
        pz = _to_f32(s.position_kpc[2], "position_kpc")
        r = math.sqrt(px * px + py * py + pz * pz)
        max_s = max(
            _to_f32(s.scale_kpc[0], "scale_kpc"),
            _to_f32(s.scale_kpc[1], "scale_kpc"),
            _to_f32(s.scale_kpc[2], "scale_kpc"),
        )
        bounding_radius_kpc = max(bounding_radius_kpc, r + 3.0 * max_s)

    sorted_splats = sort_splats_by_importance(splats)
    payload = bytearray(len(sorted_splats) * SPLAT_RECORD_BYTES)
    for idx, s in enumerate(sorted_splats):
        offset = idx * SPLAT_RECORD_BYTES
        payload[offset : offset + SPLAT_RECORD_BYTES] = encode_splat_record(s)

    payload_bytes = bytes(payload)
    payload_crc32 = crc32_ieee(payload_bytes)
    if not math.isfinite(total_weight):
        raise SplatFormatError("Summary metadata overflowed to non-finite value")
    bounding_radius_f32 = _to_f32(bounding_radius_kpc, "bounding_radius_kpc")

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


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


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
        if not str(target):
            raise SplatFormatError("output path must not be empty")
        if path.exists() and path.is_dir():
            raise IsADirectoryError(f"output path is a directory: {path}")
        target_mode = _target_file_mode(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                dir=path.parent,
                prefix=f".{path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = tmp.name
                tmp.write(raw)
                tmp.flush()
            os.chmod(tmp_path, target_mode)
            os.replace(tmp_path, path)
            tmp_path = None
        finally:
            if tmp_path is not None:
                with contextlib.suppress(OSError):
                    os.unlink(tmp_path)
    else:
        target.write(raw)
    return header


def _parse_header_bytes(
    hdr_bytes: bytes, *, max_splats: int = DEFAULT_MAX_SPLAT_COUNT
) -> SplatPackHeader:
    max_splats = _require_non_negative_int(max_splats, "max_splats")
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


def _remaining_regular_file_bytes(stream: BinaryIO) -> int | None:
    """Return remaining bytes if ``stream`` is an untransformed regular OS file stream."""
    if not (
        isinstance(stream, io.FileIO)
        or (
            isinstance(stream, (io.BufferedReader, io.BufferedRandom))
            and isinstance(getattr(stream, "raw", None), io.FileIO)
        )
    ):
        return None
    try:
        fd = stream.fileno()
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None
        pos = stream.tell()
    except (AttributeError, OSError, io.UnsupportedOperation, ValueError):
        return None
    return max(0, st.st_size - pos)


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
        remaining = _remaining_regular_file_bytes(stream)
        if remaining is not None and expected_bytes > remaining:
            raise SplatFormatError(
                f"Truncated CGSSPLT1 payload: expected {expected_bytes} bytes, got {remaining}"
            )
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
    prefix_splats = _require_non_negative_int(prefix_splats, "prefix_splats")
    stream, should_close = _open_binary_source(source)
    try:
        hdr_bytes = stream.read(SPLAT_PACK_HEADER_SIZE)
        header = _parse_header_bytes(hdr_bytes, max_splats=max_splats)
        to_read = min(prefix_splats, header.splat_count)
        prefix_bytes = to_read * SPLAT_RECORD_BYTES
        remaining = _remaining_regular_file_bytes(stream)
        if remaining is not None and prefix_bytes > remaining:
            raise SplatFormatError(
                f"Truncated CGSSPLT1 prefix: requested {to_read} splats ({prefix_bytes} bytes), got {remaining} bytes"
            )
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
# Synthetic Multi-Phase Halo Demo Generator
# ---------------------------------------------------------------------------


def build_demo_halo_splats(
    *, n_gas: int = 256, n_filaments: int = 64, n_dust: int = 32, seed: int = 42
) -> list[AstroGaussianSplat]:
    """Generate a deterministic synthetic multi-phase CGM halo for testing/demos."""
    for name, val in (("n_gas", n_gas), ("n_filaments", n_filaments), ("n_dust", n_dust)):
        _require_non_negative_int(val, name)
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


def _load_npz_archive(path: Path) -> np.lib.npyio.NpzFile:
    try:
        loaded = np.load(path, allow_pickle=False)
    except (zipfile.BadZipFile, EOFError, struct.error) as exc:
        raise SplatFormatError(f"invalid .npz archive {path}: {exc}") from exc
    if not isinstance(loaded, np.lib.npyio.NpzFile):
        raise SplatFormatError(f"expected .npz archive, got non-archive NumPy file: {path}")
    return loaded


def _cmd_particles(args: argparse.Namespace) -> int:
    with _load_npz_archive(args.input) as data:
        required = ("positions_kpc", "smoothing_h_kpc", "masses_msun", "temps_k", "metallicities_zsun")
        missing = [k for k in required if k not in data]
        if missing:
            raise SplatFormatError(f"particle .npz missing required arrays: {missing}")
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
    print(json.dumps(summary, indent=2, allow_nan=False))
    return 0


def _cmd_cube(args: argparse.Namespace) -> int:
    with _load_npz_archive(args.input) as data:
        if "density_cube" not in data:
            raise SplatFormatError("cube .npz missing required array 'density_cube'")
        density = data["density_cube"]
        temps = data["temp_cube"] if "temp_cube" in data else args.default_temp_k
        metals = (
            data["metallicity_cube"] if "metallicity_cube" in data else args.default_metallicity
        )
    if not math.isfinite(args.default_temp_k) or args.default_temp_k < 0.0:
        raise SplatFormatError("default_temp_k must be finite and non-negative")
    if not math.isfinite(args.default_metallicity) or args.default_metallicity < 0.0:
        raise SplatFormatError("default_metallicity must be finite and non-negative")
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
    print(json.dumps(summary, indent=2, allow_nan=False))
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
    print(json.dumps(summary, indent=2, allow_nan=False))
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    header, splats = read_splat_pack(args.input)
    scores = [s.importance_score() for s in splats]
    monotone = all(scores[i] >= scores[i + 1] - 1.0e-12 * max(1.0, scores[i]) for i in range(len(scores) - 1))
    total_mass = sum(s.weight for s in splats)
    if not math.isfinite(total_mass):
        raise SplatFormatError("total_mass overflowed to non-finite value")
    prefix_10 = max(1, len(splats) // 10) if splats else 0
    _, pref_splats = read_splat_pack_prefix(args.input, prefix_10)
    prefix_mass_fraction = (
        sum(s.weight for s in pref_splats) / total_mass if total_mass > 0.0 else 1.0
    )
    if not math.isfinite(prefix_mass_fraction):
        raise SplatFormatError("prefix_mass_fraction overflowed to non-finite value")
    rel_err = abs(total_mass - header.total_weight) / max(abs(header.total_weight), 1.0)
    if not math.isfinite(rel_err):
        raise SplatFormatError("header_weight_rel_err overflowed to non-finite value")
    summary = {
        "status": "ok",
        "input": str(args.input),
        "header": header.to_dict(),
        "importance_monotone_descending": monotone,
        "sum_weight": total_mass,
        "header_weight_rel_err": rel_err,
        "prefix_10pct_count": len(pref_splats),
        "prefix_10pct_mass_fraction": prefix_mass_fraction,
    }
    print(json.dumps(summary, indent=2, allow_nan=False))
    if not monotone:
        return 2
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="build_astro_splat_pack.py",
        description="Build and verify CGSSPLT1 Astro-3DGS packs for 3D/2D rendering.",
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

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (
        SplatPackError,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        zipfile.BadZipFile,
        EOFError,
        struct.error,
    ) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
