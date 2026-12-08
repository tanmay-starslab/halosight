"""Pure-Python star-cluster N-body relaxation and Plummer-sphere dynamics for HaloSight.

Zero-dependency, offline utilities implementing canonical collisional stellar
dynamics for globular and open star clusters without requiring ``astropy`` or
``scipy``:

- **Plummer (1911) sphere mass density profile** (Binney & Tremaine 2008,
  Eq. 2.44b):
  :math:`\\rho(r) = \\frac{3 M}{4\\pi a^3} \\left(1 + \\frac{r^2}{a^2}\\right)^{-5/2}`
  in :math:`M_\\odot\\,\\mathrm{pc}^{-3}`.
- **Plummer enclosed mass profile**:
  :math:`M(r) = M \\frac{r^3}{(r^2 + a^2)^{3/2}}`, with exact 3D half-mass
  radius :math:`r_h = (2^{2/3} - 1)^{-1/2} a \\approx 1.30477\\,a`.
- **Isotropic Plummer 1D velocity dispersion** (Binney & Tremaine 2008,
  Problem 4.5):
  :math:`\\sigma_{1\\mathrm{D}}^2(r) = \\frac{G M}{6\\sqrt{r^2 + a^2}}`
  in :math:`\\mathrm{km\\,s^{-1}}`.
- **Spitzer (1987, Eq. 2-63) half-mass two-body relaxation time**:
  :math:`t_{\\mathrm{rh}} = \\frac{0.138 N}{\\ln(\\gamma N)} \\left(\\frac{r_h^3}{G N \\bar{m}}\\right)^{1/2}`
  in Gyr.
- **Cluster crossing time**:
  :math:`t_{\\mathrm{cr}} = r_h / \\sigma_{1\\mathrm{D}}` in Myr.

References
----------
- Spitzer, L. (1987), *Dynamical Evolution of Globular Clusters*, Princeton
  University Press (Eq. 2-63).
- Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press.
- Giersz, M. & Heggie, D. C. (1994), MNRAS, 268, 257 (:math:`\\gamma \\approx 0.11`
  for equal-mass star clusters).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_GAMMA_COULOMB",
    "DEFAULT_MEAN_STAR_MASS_MSUN",
    "G_PC_KMS2_MSUN",
    "MIN_RELAXATION_N_STARS",
    "PC_PER_KMS_TO_GYR",
    "PC_PER_KMS_TO_MYR",
    "PLUMMER_HALF_MASS_RATIO",
    "SPITZER87_PREFACTOR",
    "cluster_crossing_time_myr",
    "plummer_1d_velocity_dispersion_kms",
    "plummer_density_msun_pc3",
    "plummer_enclosed_mass_msun",
    "spitzer87_half_mass_relaxation_gyr",
]

#: Gravitational constant G in pc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``1000 * cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_PC_KMS2_MSUN: float = 4.300_917_270_036_28e-3

#: Exact astronomical unit [km] (IAU 2012 Resolution B2).
_AU_KM: float = 149_597_870.7

#: Parsec [km] defined as (648000 / pi) au (IAU 2015 Resolution B2).
_PC_KM: float = (648_000.0 / math.pi) * _AU_KM

#: Exact megayear [s] (10^6 Julian years of 365.25 * 86400 s, IAU).
_MYR_S: float = 3.155_76e13

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU).
_GYR_S: float = 3.155_76e16

#: Conversion factor from pc / (km s^-1) to Myr (~0.97779222168 Myr).
PC_PER_KMS_TO_MYR: float = _PC_KM / _MYR_S

#: Conversion factor from pc / (km s^-1) to Gyr (~9.7779222168e-4 Gyr).
PC_PER_KMS_TO_GYR: float = _PC_KM / _GYR_S

#: Exact Plummer 3D half-mass-to-scale radius ratio (2^(2/3) - 1)^(-1/2) ~ 1.30477.
PLUMMER_HALF_MASS_RATIO: float = 1.0 / math.sqrt(math.pow(2.0, 2.0 / 3.0) - 1.0)

#: Dimensionless prefactor in Spitzer (1987, Eq. 2-63) half-mass relaxation time.
SPITZER87_PREFACTOR: float = 0.138

#: Default mean stellar mass [Msun] for an old globular-cluster stellar population.
DEFAULT_MEAN_STAR_MASS_MSUN: float = 0.5

#: Default Coulomb-logarithm coefficient gamma in ln(gamma * N) (Giersz & Heggie 1994).
DEFAULT_GAMMA_COULOMB: float = 0.11

#: Minimum stellar count N for Spitzer (1987) two-body relaxation (ensures ln(0.11 * N) > 0).
MIN_RELAXATION_N_STARS: int = 10


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_min_int(value: Any, name: str, minimum: int) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer >= {minimum}, got {type(value).__name__}")
    out = int(value)
    if out < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Plummer (1911) sphere structure and kinematics
# ---------------------------------------------------------------------------


def plummer_density_msun_pc3(
    r_pc: float,
    m_total_msun: float,
    a_pc: float,
) -> float:
    """Plummer sphere 3D mass density :math:`\\rho(r)` in :math:`M_\\odot\\,\\mathrm{pc}^{-3}`.

    Implements Binney & Tremaine (2008, Eq. 2.44b):

    .. math::
        \\rho(r) = \\frac{3 M}{4\\pi a^3} \\left(1 + \\frac{r^2}{a^2}\\right)^{-5/2}

    Parameters
    ----------
    r_pc:
        Clustercentric radius :math:`r \\ge 0` [pc].
    m_total_msun:
        Total cluster mass :math:`M > 0` [:math:`M_\\odot`].
    a_pc:
        Plummer scale radius :math:`a > 0` [pc].

    Returns
    -------
    float
        3D mass density :math:`\\rho(r)` [:math:`M_\\odot\\,\\mathrm{pc}^{-3}`].
    """
    r = _validate_non_negative(r_pc, "r_pc")
    m = _validate_positive(m_total_msun, "m_total_msun")
    a = _validate_positive(a_pc, "a_pc")
    rho_0 = (3.0 * m) / (4.0 * math.pi * a * a * a)
    scale = math.hypot(1.0, r / a)
    return rho_0 * math.pow(scale, -5.0)


def plummer_enclosed_mass_msun(
    r_pc: float,
    m_total_msun: float,
    a_pc: float,
) -> float:
    """Plummer sphere enclosed mass :math:`M(r)` in :math:`M_\\odot`.

    .. math::
        M(r) = M \\frac{r^3}{(r^2 + a^2)^{3/2}}

    The exact 3D half-mass radius satisfies
    :math:`r_h = (2^{2/3} - 1)^{-1/2} a \\approx 1.30477\\,a`.

    Parameters
    ----------
    r_pc:
        Clustercentric radius :math:`r \\ge 0` [pc].
    m_total_msun:
        Total cluster mass :math:`M > 0` [:math:`M_\\odot`].
    a_pc:
        Plummer scale radius :math:`a > 0` [pc].

    Returns
    -------
    float
        Enclosed mass :math:`M(r)` [:math:`M_\\odot`].
    """
    r = _validate_non_negative(r_pc, "r_pc")
    m = _validate_positive(m_total_msun, "m_total_msun")
    a = _validate_positive(a_pc, "a_pc")
    if r == 0.0:
        return 0.0
    frac = r / math.hypot(r, a)
    return m * frac * frac * frac


def plummer_1d_velocity_dispersion_kms(
    r_pc: float,
    m_total_msun: float,
    a_pc: float,
) -> float:
    """Isotropic Plummer sphere 1D velocity dispersion :math:`\\sigma_{1\\mathrm{D}}(r)` in km/s.

    Solves the spherical isotropic Jeans equation for the Plummer potential
    (Binney & Tremaine 2008, Problem 4.5):

    .. math::
        \\sigma_{1\\mathrm{D}}^2(r) = \\frac{G M}{6\\sqrt{r^2 + a^2}}

    Parameters
    ----------
    r_pc:
        Clustercentric radius :math:`r \\ge 0` [pc].
    m_total_msun:
        Total cluster mass :math:`M > 0` [:math:`M_\\odot`].
    a_pc:
        Plummer scale radius :math:`a > 0` [pc].

    Returns
    -------
    float
        Isotropic 1D velocity dispersion :math:`\\sigma_{1\\mathrm{D}}(r)`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    """
    r = _validate_non_negative(r_pc, "r_pc")
    m = _validate_positive(m_total_msun, "m_total_msun")
    a = _validate_positive(a_pc, "a_pc")
    return math.sqrt((G_PC_KMS2_MSUN * m) / (6.0 * math.hypot(r, a)))


# ---------------------------------------------------------------------------
# Collisional relaxation and crossing timescales (Spitzer 1987)
# ---------------------------------------------------------------------------


def spitzer87_half_mass_relaxation_gyr(
    n_stars: int,
    r_half_pc: float,
    mean_star_mass_msun: float = DEFAULT_MEAN_STAR_MASS_MSUN,
    *,
    gamma_coulomb: float = DEFAULT_GAMMA_COULOMB,
) -> float:
    """Spitzer (1987, Eq. 2-63) half-mass two-body relaxation time :math:`t_{\\mathrm{rh}}` in Gyr.

    .. math::
        t_{\\mathrm{rh}} = \\frac{0.138 N}{\\ln(\\gamma N)}
        \\left(\\frac{r_h^3}{G N \\bar{m}}\\right)^{1/2}

    For a canonical globular cluster (:math:`N = 10^5`, :math:`r_h = 3\\,\\mathrm{pc}`,
    :math:`\\bar{m} = 0.5\\,M_\\odot`, :math:`\\gamma = 0.11`),
    :math:`t_{\\mathrm{rh}} \\approx 0.514\\,\\mathrm{Gyr}`.

    Parameters
    ----------
    n_stars:
        Number of stars :math:`N \\ge 10` (must also satisfy
        :math:`\\gamma N > 1` so :math:`\\ln(\\gamma N) > 0`).
    r_half_pc:
        3D half-mass radius :math:`r_h > 0` [pc].
    mean_star_mass_msun:
        Mean stellar mass :math:`\\bar{m} > 0` [:math:`M_\\odot`] (default ``0.5``).
    gamma_coulomb:
        Coulomb-logarithm coefficient :math:`\\gamma > 0` in
        :math:`\\ln(\\gamma N)` (default ``0.11``, Giersz & Heggie 1994).

    Returns
    -------
    float
        Half-mass relaxation time :math:`t_{\\mathrm{rh}}` [Gyr].
    """
    n = _validate_min_int(n_stars, "n_stars", MIN_RELAXATION_N_STARS)
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    m_bar = _validate_positive(mean_star_mass_msun, "mean_star_mass_msun")
    gamma = _validate_positive(gamma_coulomb, "gamma_coulomb")

    coulomb_arg = gamma * float(n)
    if coulomb_arg <= 1.0:
        raise ValueError(
            f"gamma_coulomb * n_stars must be > 1.0 so ln(gamma * N) > 0, got {coulomb_arg!r}"
        )

    ln_lambda = math.log(coulomb_arg)
    t_dyn_pc_per_kms = math.sqrt((r_h * r_h * r_h) / (G_PC_KMS2_MSUN * float(n) * m_bar))
    return (SPITZER87_PREFACTOR * float(n) / ln_lambda) * t_dyn_pc_per_kms * PC_PER_KMS_TO_GYR


def cluster_crossing_time_myr(
    r_half_pc: float,
    sigma_1d_kms: float,
) -> float:
    """Cluster half-mass crossing time :math:`t_{\\mathrm{cr}} = r_h / \\sigma_{1\\mathrm{D}}` in Myr.

    Parameters
    ----------
    r_half_pc:
        3D half-mass radius :math:`r_h > 0` [pc].
    sigma_1d_kms:
        1D stellar velocity dispersion :math:`\\sigma_{1\\mathrm{D}} > 0`
        [:math:`\\mathrm{km\\,s^{-1}}`].

    Returns
    -------
    float
        Characteristic crossing time :math:`t_{\\mathrm{cr}}` [Myr].
    """
    r_h = _validate_positive(r_half_pc, "r_half_pc")
    sigma = _validate_positive(sigma_1d_kms, "sigma_1d_kms")
    return (r_h / sigma) * PC_PER_KMS_TO_MYR
