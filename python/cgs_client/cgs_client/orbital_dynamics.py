"""Pure-Python galactic orbital dynamics and dynamical-timescale utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical galactic-dynamics
timescales, tidal truncation, dynamical friction, dispersion-supported virial
mass, and epicyclic frequency relations without requiring ``astropy`` or
``scipy``:

- **Circular orbital period & crossing time** (Binney & Tremaine 2008):
  :math:`T_{\\mathrm{orb}} = 2\\pi r / v_c` and :math:`t_{\\mathrm{cross}} = r / v`
  in Gyr.
- **Jacobi / Hill tidal radius** (Binney & Tremaine 2008, Eq. 8.91):
  :math:`r_t = R \\left[m_{\\mathrm{sat}} / (3 M_{\\mathrm{host}}(<R))\\right]^{1/3}`.
- **Chandrasekhar dynamical friction inspiral time** (Binney & Tremaine 2008,
  Eq. 8.13):
  :math:`t_{\\mathrm{df}} \\approx \\frac{1.17}{\\ln\\Lambda} \\frac{r^2 v_c}{G m_{\\mathrm{sat}}}`.
- **Dispersion-supported half-light virial mass** (Wolf et al. 2010, MNRAS,
  406, 1220, Eq. 2): :math:`M_{1/2} = 4 G^{-1} \\sigma_{\\mathrm{los}}^2 R_e`.
- **Epicyclic frequency** (Binney & Tremaine 2008, Eq. 3.80):
  :math:`\\kappa = \\sqrt{2(1 + \\mathrm{d}\\ln v_c / \\mathrm{d}\\ln r)}\\,(v_c / r)`.

References
----------
- Binney, J. & Tremaine, S. (2008), *Galactic Dynamics*, 2nd ed., Princeton
  University Press.
- Wolf, J., Martinez, G. D., Bullock, J. S., et al. (2010), MNRAS, 406, 1220.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_COULOMB_LN",
    "DYNAMICAL_FRICTION_PREFACTOR",
    "G_KPC_KMS2_MSUN",
    "KPC_PER_KMS_TO_GYR",
    "circular_orbital_period_gyr",
    "crossing_time_gyr",
    "dynamical_friction_time_gyr",
    "epicyclic_frequency_kappa_kms_kpc",
    "jacobi_tidal_radius_kpc",
    "virial_mass_wolf10_msun",
]

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Exact astronomical unit [km] (IAU 2012 Resolution B2).
_AU_KM: float = 149_597_870.7

#: Kiloparsec [km] defined as 10^3 * (648000 / pi) au (IAU 2015 Resolution B2).
_KPC_KM: float = 1.0e3 * (648_000.0 / math.pi) * _AU_KM

#: Exact gigayear [s] (10^9 Julian years of 365.25 * 86400 s, IAU).
_GYR_S: float = 3.155_76e16

#: Conversion factor from kpc / (km s^-1) to Gyr (~0.97779222168 Gyr).
KPC_PER_KMS_TO_GYR: float = _KPC_KM / _GYR_S

#: Default Coulomb logarithm ln(Lambda) for satellite dynamical friction.
DEFAULT_COULOMB_LN: float = 3.0

#: Dimensionless prefactor in Binney & Tremaine (2008, Eq. 8.13) for circular
#: inspiral in a singular isothermal halo: 1 / (2 * 0.428) ~ 1.17.
DYNAMICAL_FRICTION_PREFACTOR: float = 1.17


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


# ---------------------------------------------------------------------------
# Orbital & crossing timescales
# ---------------------------------------------------------------------------


def circular_orbital_period_gyr(r_kpc: float, v_circ_kms: float) -> float:
    """Circular orbital period :math:`T_{\\mathrm{orb}} = 2\\pi r / v_c` in Gyr.

    Parameters
    ----------
    r_kpc:
        Orbital radius :math:`r > 0` [kpc].
    v_circ_kms:
        Circular velocity :math:`v_c > 0` [km s^-1].

    Returns
    -------
    float
        Circular orbital period :math:`T_{\\mathrm{orb}}` [Gyr].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    v_c = _validate_positive(v_circ_kms, "v_circ_kms")
    return (2.0 * math.pi) * (r / v_c) * KPC_PER_KMS_TO_GYR


def crossing_time_gyr(r_kpc: float, v_kms: float) -> float:
    """Characteristic crossing time :math:`t_{\\mathrm{cross}} = r / v` in Gyr.

    Parameters
    ----------
    r_kpc:
        Characteristic radius or length scale :math:`r > 0` [kpc].
    v_kms:
        Characteristic velocity :math:`v > 0` [km s^-1].

    Returns
    -------
    float
        Crossing time :math:`t_{\\mathrm{cross}}` [Gyr].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    v = _validate_positive(v_kms, "v_kms")
    return (r / v) * KPC_PER_KMS_TO_GYR


# ---------------------------------------------------------------------------
# Tidal stripping & dynamical friction (Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


def jacobi_tidal_radius_kpc(
    r_orbit_kpc: float,
    m_sat_msun: float,
    m_host_enclosed_msun: float,
) -> float:
    """Jacobi (Hill) tidal radius :math:`r_t` in kpc (Binney & Tremaine 2008, Eq. 8.91).

    .. math::
        r_t = R \\left(\\frac{m_{\\mathrm{sat}}}{3 M_{\\mathrm{host}}(<R)}\\right)^{1/3}

    Physically applies in the restricted satellite regime
    :math:`m_{\\mathrm{sat}} \\ll M_{\\mathrm{host}}(<R)` for a point-mass /
    Keplerian host potential.

    Parameters
    ----------
    r_orbit_kpc:
        Orbital separation :math:`R > 0` from host center [kpc].
    m_sat_msun:
        Satellite mass :math:`m_{\\mathrm{sat}} > 0` [:math:`M_\\odot`].
    m_host_enclosed_msun:
        Host mass enclosed within :math:`R`, :math:`M_{\\mathrm{host}}(<R) > 0`
        [:math:`M_\\odot`].

    Returns
    -------
    float
        Jacobi tidal radius :math:`r_t` [kpc].
    """
    r_orbit = _validate_positive(r_orbit_kpc, "r_orbit_kpc")
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    m_host = _validate_positive(m_host_enclosed_msun, "m_host_enclosed_msun")
    return r_orbit * math.pow(m_sat / (3.0 * m_host), 1.0 / 3.0)


def dynamical_friction_time_gyr(
    r_kpc: float,
    v_circ_kms: float,
    m_sat_msun: float,
    *,
    coulomb_ln: float = DEFAULT_COULOMB_LN,
) -> float:
    """Chandrasekhar dynamical friction inspiral time :math:`t_{\\mathrm{df}}` in Gyr.

    Implements Binney & Tremaine (2008, Eq. 8.13) for a point-mass satellite on
    a circular orbit spiraling into a singular isothermal host halo:

    .. math::
        t_{\\mathrm{df}} = \\frac{1.17}{\\ln\\Lambda} \\frac{r^2 v_c}{G m_{\\mathrm{sat}}}

    Parameters
    ----------
    r_kpc:
        Initial orbital radius :math:`r > 0` [kpc].
    v_circ_kms:
        Host circular velocity :math:`v_c > 0` [km s^-1].
    m_sat_msun:
        Satellite mass :math:`m_{\\mathrm{sat}} > 0` [:math:`M_\\odot`].
    coulomb_ln:
        Coulomb logarithm :math:`\\ln\\Lambda > 0` (default ``3.0``).

    Returns
    -------
    float
        Dynamical friction inspiral timescale :math:`t_{\\mathrm{df}}` [Gyr].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    v_c = _validate_positive(v_circ_kms, "v_circ_kms")
    m_sat = _validate_positive(m_sat_msun, "m_sat_msun")
    ln_lambda = _validate_positive(coulomb_ln, "coulomb_ln")
    prefactor = (DYNAMICAL_FRICTION_PREFACTOR * KPC_PER_KMS_TO_GYR) / ln_lambda
    return prefactor * (r / m_sat) * ((r * v_c) / G_KPC_KMS2_MSUN)


# ---------------------------------------------------------------------------
# Virial mass & epicyclic frequency
# ---------------------------------------------------------------------------


def virial_mass_wolf10_msun(r_half_kpc: float, sigma_los_kms: float) -> float:
    """Wolf et al. (2010) half-light dynamical mass estimator :math:`M_{1/2}` in :math:`M_\\odot`.

    Implements Wolf et al. (2010, MNRAS, 406, 1220, Eq. 2) for spherical,
    dispersion-supported stellar systems, which is insensitive to velocity
    anisotropy at the 3D half-light radius:

    .. math::
        M_{1/2} = \\frac{4 \\sigma_{\\mathrm{los}}^2 R_e}{G}

    Parameters
    ----------
    r_half_kpc:
        2D projected half-light (effective) radius :math:`R_e > 0` [kpc].
    sigma_los_kms:
        Luminosity-weighted line-of-sight velocity dispersion
        :math:`\\sigma_{\\mathrm{los}} > 0` [km s^-1].

    Returns
    -------
    float
        Enclosed dynamical mass within the 3D half-light radius
        :math:`M_{1/2}` [:math:`M_\\odot`].
    """
    r_half = _validate_positive(r_half_kpc, "r_half_kpc")
    sigma_los = _validate_positive(sigma_los_kms, "sigma_los_kms")
    return (4.0 / G_KPC_KMS2_MSUN) * (sigma_los * sigma_los) * r_half


def epicyclic_frequency_kappa_kms_kpc(
    r_kpc: float,
    v_circ_kms: float,
    *,
    dlnv_dlnr: float = 0.0,
) -> float:
    """Radial epicyclic frequency :math:`\\kappa` in :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.

    Implements Binney & Tremaine (2008, Eq. 3.80):

    .. math::
        \\kappa = \\sqrt{2\\left(1 + \\frac{\\mathrm{d}\\ln v_c}{\\mathrm{d}\\ln r}\\right)}
        \\frac{v_c}{r}

    Canonical rotation-curve limits (with angular frequency :math:`\\Omega = v_c / r`):

    - Flat rotation curve (``dlnv_dlnr = 0.0``): :math:`\\kappa = \\sqrt{2}\\,\\Omega`.
    - Keplerian potential (``dlnv_dlnr = -0.5``): :math:`\\kappa = \\Omega`.
    - Solid-body rotation (``dlnv_dlnr = +1.0``): :math:`\\kappa = 2\\Omega`.
    - Rayleigh marginal stability (``dlnv_dlnr = -1.0``): :math:`\\kappa = 0`.

    Parameters
    ----------
    r_kpc:
        Galactocentric radius :math:`r > 0` [kpc].
    v_circ_kms:
        Circular velocity :math:`v_c > 0` [km s^-1].
    dlnv_dlnr:
        Logarithmic slope of the rotation curve
        :math:`\\mathrm{d}\\ln v_c / \\mathrm{d}\\ln r \\ge -1.0` (default ``0.0``,
        flat rotation curve). Values below ``-1.0`` violate the Rayleigh
        stability criterion (:math:`\\kappa^2 < 0`).

    Returns
    -------
    float
        Epicyclic frequency :math:`\\kappa \\ge 0` [km s^-1 kpc^-1].
    """
    r = _validate_positive(r_kpc, "r_kpc")
    v_c = _validate_positive(v_circ_kms, "v_circ_kms")
    slope = _require_finite_float(dlnv_dlnr, "dlnv_dlnr")
    if slope < -1.0:
        raise ValueError(
            f"dlnv_dlnr must be >= -1.0 (Rayleigh stability criterion), got {dlnv_dlnr!r}"
        )
    factor = 2.0 * (1.0 + slope)
    if factor <= 0.0:
        return 0.0
    return math.sqrt(factor) * (v_c / r)
