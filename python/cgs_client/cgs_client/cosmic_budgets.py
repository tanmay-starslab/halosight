"""Pure-Python cosmic star-formation history, SHMR, and CGM baryon/metal-budget utilities.

Zero-dependency, offline utilities for evaluating the cosmic star-formation
rate density (SFRD), the dark-matter-to-stellar mass relation (SHMR) and
baryon conversion efficiency, halo cosmic baryon budgets, and circumgalactic
medium (CGM) metal production and missing-metal accounting without requiring
``astropy`` or ``scipy``.

References
----------
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415, Eq. 15
  (cosmic star-formation rate density :math:`\\psi(z)`).
- Moster, B. P., Naab, T., & White, S. D. M. (2013), MNRAS, 428, 3121,
  Eqs. 2, 11--14, Table 1 (redshift-dependent stellar-to-halo mass relation).
- Planck Collaboration VI (2020), A&A, 641, A6, Table 2
  (:math:`\\Omega_b = 0.0493`, :math:`\\Omega_m = 0.3111`,
  cosmic baryon fraction :math:`f_b \\approx 0.157`).
- Peeples, M. S., Werk, J. K., Tumlinson, J., et al. (2014), ApJ, 786, 54
  (Type II supernova metal yield and CGM metal-budget accounting).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "DEFAULT_COSMIC_BARYON_FRACTION",
    "DEFAULT_OMEGA_B",
    "DEFAULT_OMEGA_M",
    "MADAU14_A",
    "MADAU14_B",
    "MADAU14_C",
    "MADAU14_D",
    "MOSTER13_BETA10",
    "MOSTER13_BETA11",
    "MOSTER13_GAMMA10",
    "MOSTER13_GAMMA11",
    "MOSTER13_M10",
    "MOSTER13_M11",
    "MOSTER13_N10",
    "MOSTER13_N11",
    "PEEPLES14_EFFECTIVE_YIELD_Z",
    "cgm_missing_metal_fraction",
    "cosmic_baryon_budget_msun",
    "madau_dickinson14_sfrd",
    "moster13_baryon_conversion_efficiency",
    "moster13_stellar_mass_msun",
    "peeples14_metals_produced_msun",
]

#: Madau & Dickinson (2014, Eq. 15) SFRD normalization [Msun yr^-1 Mpc^-3].
MADAU14_A: float = 0.015

#: Madau & Dickinson (2014, Eq. 15) low-redshift power-law slope.
MADAU14_B: float = 2.7

#: Madau & Dickinson (2014, Eq. 15) characteristic turnover scale (1 + z).
MADAU14_C: float = 2.9

#: Madau & Dickinson (2014, Eq. 15) high-redshift denominator exponent.
MADAU14_D: float = 5.6

#: Moster, Naab & White (2013, Table 1) log10(M1 / Msun) at z = 0.
MOSTER13_M10: float = 11.590

#: Moster, Naab & White (2013, Table 1) redshift evolution of log10(M1 / Msun).
MOSTER13_M11: float = 1.195

#: Moster, Naab & White (2013, Table 1) SHMR normalization N at z = 0.
MOSTER13_N10: float = 0.0351

#: Moster, Naab & White (2013, Table 1) redshift evolution of N.
MOSTER13_N11: float = -0.0247

#: Moster, Naab & White (2013, Table 1) low-mass slope beta at z = 0.
MOSTER13_BETA10: float = 1.376

#: Moster, Naab & White (2013, Table 1) redshift evolution of beta.
MOSTER13_BETA11: float = -0.826

#: Moster, Naab & White (2013, Table 1) high-mass slope gamma at z = 0.
MOSTER13_GAMMA10: float = 0.608

#: Moster, Naab & White (2013, Table 1) redshift evolution of gamma.
MOSTER13_GAMMA11: float = 0.329

#: Default cosmic baryon fraction f_b = Omega_b / Omega_m (Planck 2018).
DEFAULT_COSMIC_BARYON_FRACTION: float = 0.157

#: Default Planck 2018 baryon density parameter Omega_b.
DEFAULT_OMEGA_B: float = 0.0493

#: Default Planck 2018 total matter density parameter Omega_m.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Peeples et al. (2014) Type II SN effective metal yield y_eff.
PEEPLES14_EFFECTIVE_YIELD_Z: float = 0.03

#: Threshold in (1 + z) above which Madau & Dickinson (2014) uses its exact
#: high-z power-law asymptote to prevent float64 overflow in ((1 + z) / 2.9)^5.6.
_MADAU14_ASYMPTOTIC_ZP1: float = 1.0e10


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


def _moster13_shmr_ratio(m_halo_msun: float, redshift: float) -> float:
    """Evaluate the Moster, Naab & White (2013) stellar-to-halo mass ratio M_* / M_h."""
    z_factor = redshift / (1.0 + redshift)
    log10_m1 = MOSTER13_M10 + MOSTER13_M11 * z_factor
    n_z = MOSTER13_N10 + MOSTER13_N11 * z_factor
    beta_z = MOSTER13_BETA10 + MOSTER13_BETA11 * z_factor
    gamma_z = MOSTER13_GAMMA10 + MOSTER13_GAMMA11 * z_factor

    m1_msun = math.pow(10.0, log10_m1)
    ratio = m_halo_msun / m1_msun

    # Guard extreme ratios against float64 overflow in math.pow while using
    # math.pow directly across the full astrophysical halo-mass range.
    log_ratio = math.log(ratio)
    if -beta_z * log_ratio > 700.0 or gamma_z * log_ratio > 700.0:
        return 0.0

    denom = math.pow(ratio, -beta_z) + math.pow(ratio, gamma_z)
    return 2.0 * n_z / denom


def madau_dickinson14_sfrd(redshift: float) -> float:
    """Madau & Dickinson (2014, Eq. 15) cosmic star-formation rate density.

    Evaluates

    .. math::
        \\psi(z) = 0.015 \\, \\frac{(1 + z)^{2.7}}{1 + [(1 + z) / 2.9]^{5.6}}
        \\quad [M_\\odot\\,\\mathrm{yr^{-1}\\,Mpc^{-3}}],

    which peaks at cosmic noon near :math:`z \\approx 1.86`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Cosmic SFR density :math:`\\psi(z)` in
        :math:`M_\\odot\\,\\mathrm{yr^{-1}\\,Mpc^{-3}}`.
    """
    z_val = _validate_non_negative(redshift, "redshift")
    zp1 = 1.0 + z_val
    if zp1 > _MADAU14_ASYMPTOTIC_ZP1:
        # 1 + (zp1 / C)^D == (zp1 / C)^D to full float64 precision.
        return MADAU14_A * math.pow(MADAU14_C, MADAU14_D) * math.pow(zp1, MADAU14_B - MADAU14_D)
    return MADAU14_A * math.pow(zp1, MADAU14_B) / (1.0 + math.pow(zp1 / MADAU14_C, MADAU14_D))


def moster13_stellar_mass_msun(m_halo_msun: float, redshift: float = 0.0) -> float:
    """Moster, Naab & White (2013) galaxy stellar mass from halo mass and redshift.

    Evaluates the double-power-law stellar-to-halo mass relation (Moster, Naab
    & White 2013, MNRAS, 428, 3121, Eqs. 2, 11--14, Table 1):

    .. math::
        M_*(M_h, z) = 2 N(z) M_h
        \\left[
            \\left(\\frac{M_h}{M_1(z)}\\right)^{-\\beta(z)}
            + \\left(\\frac{M_h}{M_1(z)}\\right)^{\\gamma(z)}
        \\right]^{-1}.

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Central-galaxy stellar mass :math:`M_*` in :math:`M_\\odot`.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    z_val = _validate_non_negative(redshift, "redshift")
    return m_halo * _moster13_shmr_ratio(m_halo, z_val)


def moster13_baryon_conversion_efficiency(
    m_halo_msun: float,
    redshift: float = 0.0,
    *,
    f_b: float = DEFAULT_COSMIC_BARYON_FRACTION,
) -> float:
    """Moster, Naab & White (2013) baryon conversion efficiency :math:`M_* / (f_b M_h)`.

    Peaks near :math:`M_h \\sim 10^{12}\\,M_\\odot` at :math:`\\sim 20\\%` and
    falls off sharply in both the dwarf (:math:`10^{10}\\,M_\\odot`, stellar
    feedback) and cluster (:math:`10^{14}\\,M_\\odot`, AGN feedback) regimes.

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    f_b : float, optional
        Cosmic baryon fraction :math:`\\Omega_b / \\Omega_m` in :math:`(0, 1]`
        (default ``0.157``).

    Returns
    -------
    float
        Dimensionless baryon conversion efficiency :math:`\\epsilon_* = M_* / (f_b M_h)`.
    """
    m_halo = _validate_positive(m_halo_msun, "m_halo_msun")
    z_val = _validate_non_negative(redshift, "redshift")
    fb_val = _validate_positive(f_b, "f_b")
    if fb_val > 1.0:
        raise ValueError(f"f_b must be <= 1.0, got {f_b!r}")
    return _moster13_shmr_ratio(m_halo, z_val) / fb_val


def cosmic_baryon_budget_msun(
    m_halo_msun: float,
    *,
    omega_b: float = DEFAULT_OMEGA_B,
    omega_m: float = DEFAULT_OMEGA_M,
) -> float:
    """Halo cosmic baryon budget :math:`M_{\\mathrm{bary}} = (\\Omega_b / \\Omega_m) M_h`.

    Parameters
    ----------
    m_halo_msun : float
        Dark-matter halo mass :math:`M_h` in :math:`M_\\odot` (:math:`\\ge 0`).
    omega_b : float, optional
        Cosmological baryon density parameter :math:`\\Omega_b > 0`
        (default Planck 2018 ``0.0493``).
    omega_m : float, optional
        Cosmological total matter density parameter :math:`\\Omega_m \\ge \\Omega_b`
        (default Planck 2018 ``0.3111``).

    Returns
    -------
    float
        Total available baryon mass :math:`M_{\\mathrm{bary}}` in :math:`M_\\odot`.
    """
    m_halo = _validate_non_negative(m_halo_msun, "m_halo_msun")
    ob = _validate_positive(omega_b, "omega_b")
    om = _validate_positive(omega_m, "omega_m")
    if ob > om:
        raise ValueError(f"omega_b must be <= omega_m, got omega_b={omega_b!r}, omega_m={omega_m!r}")
    return (ob / om) * m_halo


def peeples14_metals_produced_msun(
    m_star_msun: float,
    *,
    effective_yield_z: float = PEEPLES14_EFFECTIVE_YIELD_Z,
) -> float:
    """Peeples et al. (2014) total Type II SN metal mass produced by a stellar population.

    Evaluates :math:`M_{Z,\\mathrm{prod}} = y_{\\mathrm{eff}} M_*` following
    Peeples et al. (2014, ApJ, 786, 54).

    Parameters
    ----------
    m_star_msun : float
        Surviving galaxy stellar mass :math:`M_*` in :math:`M_\\odot` (:math:`\\ge 0`).
    effective_yield_z : float, optional
        Effective Type II SN metal yield :math:`y_{\\mathrm{eff}} > 0`
        (default ``0.03``).

    Returns
    -------
    float
        Total metal mass produced :math:`M_{Z,\\mathrm{prod}}` in :math:`M_\\odot`.
    """
    m_star = _validate_non_negative(m_star_msun, "m_star_msun")
    y_eff = _validate_positive(effective_yield_z, "effective_yield_z")
    return y_eff * m_star


def cgm_missing_metal_fraction(
    m_z_stars_msun: float,
    m_z_ism_msun: float,
    m_z_cgm_msun: float,
    m_z_produced_msun: float,
) -> float:
    """Fraction of produced metals unaccounted for across stars, ISM, and CGM.

    Evaluates the metal-budget accounting residual (Peeples et al. 2014,
    ApJ, 786, 54):

    .. math::
        f_{Z,\\mathrm{missing}} = 1 -
        \\frac{M_{Z,\\mathrm{stars}} + M_{Z,\\mathrm{ISM}} + M_{Z,\\mathrm{CGM}}}
              {M_{Z,\\mathrm{produced}}}.

    A value of ``0.0`` indicates a closed budget, positive values indicate
    missing metals (e.g. expelled beyond the virial radius or residing in
    unobserved phases), and negative values indicate an over-budgeted census.

    Parameters
    ----------
    m_z_stars_msun : float
        Metal mass locked in stars in :math:`M_\\odot` (:math:`\\ge 0`).
    m_z_ism_msun : float
        Metal mass in ISM gas and dust in :math:`M_\\odot` (:math:`\\ge 0`).
    m_z_cgm_msun : float
        Metal mass detected in the CGM in :math:`M_\\odot` (:math:`\\ge 0`).
    m_z_produced_msun : float
        Total metal mass produced in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless missing-metal fraction :math:`f_{Z,\\mathrm{missing}}`.
    """
    m_stars = _validate_non_negative(m_z_stars_msun, "m_z_stars_msun")
    m_ism = _validate_non_negative(m_z_ism_msun, "m_z_ism_msun")
    m_cgm = _validate_non_negative(m_z_cgm_msun, "m_z_cgm_msun")
    m_prod = _validate_positive(m_z_produced_msun, "m_z_produced_msun")
    return 1.0 - (m_stars + m_ism + m_cgm) / m_prod
