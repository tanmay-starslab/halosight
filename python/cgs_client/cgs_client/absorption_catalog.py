"""Pure-Python CGM/IGM absorber catalog incidence, CDDF, and mass-density utilities.

Zero-dependency, offline utilities for computing standard absorption-line survey
statistics from Voigt-profile component catalogs without requiring ``astropy``,
``numpy``, or ``scipy``:

- 1D friends-of-friends velocity-space clustering of multi-component absorption
  systems (:func:`cluster_components_by_velocity`).
- Bahcall & Peebles (1969) dimensionless absorption path length :math:`\\Delta X`
  via 16-point Gauss-Legendre quadrature (:func:`absorption_path_length_dx`).
- Absorber line incidence rate :math:`d\\mathcal{N}/dz` or :math:`d\\mathcal{N}/dX`
  with Poisson :math:`1\\sigma` uncertainty (:func:`line_incidence_rate`).
- Column density distribution function :math:`f(N, X)` in logarithmic bins
  (:func:`column_density_distribution_cddf`).
- Cosmological ion mass density :math:`\\Omega_{\\mathrm{ion}}` following
  Prochaska & Wolfe (2009) and D'Odorico et al. (2010)
  (:func:`omega_ion_mass_density`).

Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`.
"""

from __future__ import annotations

import math
import numbers
from collections.abc import Sequence
from typing import Any

__all__ = [
    "AMU_G",
    "C_CGS",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "G_CGS",
    "MPC_CM",
    "absorption_path_length_dx",
    "cluster_components_by_velocity",
    "column_density_distribution_cddf",
    "line_incidence_rate",
    "omega_ion_mass_density",
]

#: Exact speed of light in vacuum [cm / s].
C_CGS: float = 2.997_924_58e10

#: Gravitational constant G [cm^3 / (g s^2)] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Unified atomic mass unit [g] (CODATA 2018).
AMU_G: float = 1.660_539_066_60e-24

#: Megaparsec in centimeters (IAU 2012 exact parsec definition).
MPC_CM: float = 3.085_677_581_491_367_3e24

#: Default Planck 2018 Hubble constant [km / s / Mpc] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Flatness tolerance |Omega_m + Omega_Lambda - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _require_non_negative_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be a non-negative integer, got {type(value).__name__}")
    out = int(value)
    if out < 0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _require_float_sequence(values: Any, name: str) -> list[float]:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Sequence):
        raise ValueError(f"{name} must be a sequence of finite real numbers, got {type(values).__name__}")
    return [_require_finite_float(v, f"{name}[{idx}]") for idx, v in enumerate(values)]


def _validate_flat_density_params(omega_m: float, omega_lambda: float) -> tuple[float, float]:
    om = _require_non_negative(omega_m, "omega_m")
    ol = _require_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return om, ol


def _pow10_finite(log_val: float, name: str) -> float:
    try:
        linear = math.pow(10.0, log_val)
    except OverflowError as exc:
        raise ValueError(f"10**({name}) overflowed for {name}={log_val!r}") from exc
    if not math.isfinite(linear):
        raise ValueError(f"10**({name}) must be finite, got {linear!r} for {name}={log_val!r}")
    return linear


def cluster_components_by_velocity(
    velocities_kms: Sequence[float],
    *,
    link_kms: float = 100.0,
) -> list[list[int]]:
    """Group absorption components into systems via 1D friends-of-friends velocity linking.

    Two components are linked if their velocity separation is less than or equal
    to ``link_kms`` (single-linkage transitive closure in 1D velocity space).
    Clusters are returned in ascending order of their minimum velocity (ties
    broken by minimum original index), and indices within each cluster are
    sorted in ascending original-index order for deterministic output.

    Parameters
    ----------
    velocities_kms:
        Component centroid velocities in :math:`\\mathrm{km\\,s^{-1}}`.
    link_kms:
        Strictly positive friends-of-friends velocity linking length in
        :math:`\\mathrm{km\\,s^{-1}}` (default ``100.0``).

    Returns
    -------
    list[list[int]]
        Deterministic list of index clusters referencing ``velocities_kms``.
    """
    link_val = _require_positive(link_kms, "link_kms")
    vels = _require_float_sequence(velocities_kms, "velocities_kms")
    if not vels:
        return []

    ordered = sorted(((v, idx) for idx, v in enumerate(vels)), key=lambda item: (item[0], item[1]))
    clusters: list[list[int]] = []
    current_cluster: list[int] = [ordered[0][1]]
    prev_vel = ordered[0][0]

    for vel, idx in ordered[1:]:
        if vel - prev_vel <= link_val:
            current_cluster.append(idx)
        else:
            current_cluster.sort()
            clusters.append(current_cluster)
            current_cluster = [idx]
        prev_vel = vel

    current_cluster.sort()
    clusters.append(current_cluster)
    return clusters


def absorption_path_length_dx(
    z_min: float,
    z_max: float,
    *,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Compute Bahcall & Peebles (1969) dimensionless absorption distance :math:`\\Delta X`.

    Evaluates

    .. math::
        \\Delta X(z_{\\min}, z_{\\max}) = \\int_{z_{\\min}}^{z_{\\max}}
        \\frac{(1 + z)^2}{E(z)}\\,dz,
        \\qquad E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda},

    using 16-point Gauss-Legendre quadrature over :math:`[z_{\\min}, z_{\\max}]`.

    Parameters
    ----------
    z_min:
        Lower redshift bound (:math:`z_{\\min} \\ge 0`).
    z_max:
        Upper redshift bound (:math:`z_{\\max} \\ge z_{\\min}`).
    omega_m:
        Flat :math:`\\Lambda`CDM matter density parameter (default Planck 2018 ``0.3111``).
    omega_lambda:
        Flat :math:`\\Lambda`CDM dark-energy density parameter (default Planck 2018 ``0.6889``).

    Returns
    -------
    float
        Dimensionless absorption path length :math:`\\Delta X \\ge 0`.
    """
    z_lo = _require_non_negative(z_min, "z_min")
    z_hi = _require_non_negative(z_max, "z_max")
    if z_hi < z_lo:
        raise ValueError(f"z_max must be >= z_min, got z_min={z_lo!r}, z_max={z_hi!r}")
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    if z_hi == z_lo:
        return 0.0

    half = 0.5 * (z_hi - z_lo)
    mid = 0.5 * (z_lo + z_hi)
    total = 0.0
    for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
        dz = half * x_node
        zp1_m = 1.0 + (mid - dz)
        zp1_p = 1.0 + (mid + dz)
        em = math.sqrt(om * zp1_m * zp1_m * zp1_m + ol)
        ep = math.sqrt(om * zp1_p * zp1_p * zp1_p + ol)
        total += weight * ((zp1_m * zp1_m) / em + (zp1_p * zp1_p) / ep)

    return half * total


def line_incidence_rate(n_systems: int, total_path: float) -> tuple[float, float]:
    """Compute absorber line density :math:`d\\mathcal{N}/dz` or :math:`d\\mathcal{N}/dX`.

    Returns ``(rate, sigma)`` where ``rate = n_systems / total_path`` and the
    Poisson :math:`1\\sigma` uncertainty is ``sigma = sqrt(n_systems) / total_path``.

    Parameters
    ----------
    n_systems:
        Non-negative integer number of detected absorption systems.
    total_path:
        Strictly positive redshift path :math:`\\Delta z` or absorption path
        :math:`\\Delta X`.

    Returns
    -------
    tuple[float, float]
        ``(rate, poisson_1sigma)``.
    """
    count = _require_non_negative_int(n_systems, "n_systems")
    path = _require_positive(total_path, "total_path")
    return count / path, math.sqrt(float(count)) / path


def column_density_distribution_cddf(
    log_n_values: Sequence[float],
    log_n_edges: Sequence[float],
    total_dx: float,
) -> list[dict[str, float | int]]:
    """Compute the column density distribution function :math:`f(N, X)`.

    For each half-open logarithmic bin :math:`[\\log_{10} N_i, \\log_{10} N_{i+1})`,
    evaluates

    .. math::
        f(N_i, X) = \\frac{\\Delta \\mathcal{N}_i}{\\Delta N_i\\,\\Delta X},
        \\qquad \\Delta N_i = 10^{\\log_{10} N_{i+1}} - 10^{\\log_{10} N_i},

    with Poisson :math:`1\\sigma` uncertainty
    :math:`\\sigma_f = \\sqrt{\\Delta \\mathcal{N}_i} / (\\Delta N_i\\,\\Delta X)`.

    Parameters
    ----------
    log_n_values:
        Sequence of :math:`\\log_{10}(N / \\mathrm{cm}^{-2})` absorber column densities.
    log_n_edges:
        Strictly increasing sequence of at least two logarithmic bin edges.
    total_dx:
        Strictly positive total absorption path length :math:`\\Delta X`.

    Returns
    -------
    list[dict[str, float | int]]
        One dictionary per bin with keys ``log_n_min``, ``log_n_max``,
        ``log_n_center``, ``delta_n``, ``count``, ``f_n_x``, and ``f_n_x_err``.
    """
    dx = _require_positive(total_dx, "total_dx")
    values = _require_float_sequence(log_n_values, "log_n_values")
    edges = _require_float_sequence(log_n_edges, "log_n_edges")
    if len(edges) < 2:
        raise ValueError(f"log_n_edges must contain at least 2 bin edges, got {len(edges)}")

    linear_edges: list[float] = []
    for idx, edge in enumerate(edges):
        if idx > 0 and edge <= edges[idx - 1]:
            raise ValueError(
                f"log_n_edges must be strictly increasing, got edges[{idx - 1}]={edges[idx - 1]!r} "
                f">= edges[{idx}]={edge!r}"
            )
        linear_edges.append(_pow10_finite(edge, f"log_n_edges[{idx}]"))

    n_bins = len(edges) - 1
    counts: list[int] = [0] * n_bins
    for log_n in values:
        if log_n < edges[0] or log_n >= edges[-1]:
            continue
        # Binary search for bin index i such that edges[i] <= log_n < edges[i + 1].
        lo_idx = 0
        hi_idx = n_bins
        while lo_idx + 1 < hi_idx:
            mid_idx = (lo_idx + hi_idx) // 2
            if log_n < edges[mid_idx]:
                hi_idx = mid_idx
            else:
                lo_idx = mid_idx
        counts[lo_idx] += 1

    bins: list[dict[str, float | int]] = []
    for idx in range(n_bins):
        lo = edges[idx]
        hi = edges[idx + 1]
        delta_n = linear_edges[idx + 1] - linear_edges[idx]
        if not math.isfinite(delta_n) or delta_n <= 0.0:
            raise ValueError(
                f"linear column-density bin width must be positive and finite for [{lo!r}, {hi!r})"
            )
        count = counts[idx]
        denom = delta_n * dx
        f_n_x = float(count) / denom
        f_n_x_err = math.sqrt(float(count)) / denom
        bins.append(
            {
                "log_n_min": lo,
                "log_n_max": hi,
                "log_n_center": 0.5 * (lo + hi),
                "delta_n": delta_n,
                "count": count,
                "f_n_x": f_n_x,
                "f_n_x_err": f_n_x_err,
            }
        )

    return bins


def omega_ion_mass_density(
    log_n_values: Sequence[float],
    total_dx: float,
    atomic_mass_amu: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
) -> float:
    """Compute cosmological ion mass density :math:`\\Omega_{\\mathrm{ion}}`.

    Follows the standard discrete estimator (Prochaska & Wolfe 2009;
    D'Odorico et al. 2010):

    .. math::
        \\Omega_{\\mathrm{ion}} =
        \\frac{H_0\\, m_{\\mathrm{ion}}}{c\\, \\rho_{\\mathrm{crit}, 0}}
        \\frac{\\sum_i N_i}{\\Delta X},

    where :math:`\\rho_{\\mathrm{crit},0} = 3 H_0^2 / (8\\pi G)` and
    :math:`m_{\\mathrm{ion}} = A\\,m_u`.

    Parameters
    ----------
    log_n_values:
        Sequence of :math:`\\log_{10}(N_i / \\mathrm{cm}^{-2})` ion column densities.
    total_dx:
        Strictly positive total absorption path length :math:`\\Delta X`.
    atomic_mass_amu:
        Ion atomic mass in unified atomic mass units (e.g., ``1.00794`` for H I,
        ``12.011`` for C IV, ``15.999`` for O VI, ``24.305`` for Mg II).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (default Planck 2018 ``67.66``).

    Returns
    -------
    float
        Dimensionless cosmological ion mass density :math:`\\Omega_{\\mathrm{ion}} \\ge 0`.
    """
    dx = _require_positive(total_dx, "total_dx")
    mass_amu = _require_positive(atomic_mass_amu, "atomic_mass_amu")
    h0_val = _require_positive(h0_kms_mpc, "h0_kms_mpc")
    log_ns = _require_float_sequence(log_n_values, "log_n_values")
    if not log_ns:
        return 0.0

    linear_ns = [_pow10_finite(val, f"log_n_values[{idx}]") for idx, val in enumerate(log_ns)]
    sum_n = math.fsum(linear_ns)
    if not math.isfinite(sum_n):
        raise ValueError("sum of linear column densities overflowed to non-finite value")

    h0_s_inv = (h0_val * 1.0e5) / MPC_CM
    rho_crit_0 = (3.0 * h0_s_inv * h0_s_inv) / (8.0 * math.pi * G_CGS)
    m_ion_g = mass_amu * AMU_G
    prefactor = (h0_s_inv * m_ion_g) / (C_CGS * rho_crit_0)
    return prefactor * (sum_n / dx)
