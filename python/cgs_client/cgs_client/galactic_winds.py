"""Pure-Python Chevalier-Clegg (1985) and Thompson+ (2016) galactic superwind physics.

Zero-dependency, offline utilities for modeling starburst-driven galactic
superwinds and hot-wind radiative cooling in the circumgalactic medium (CGM)
without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Chevalier, R. A., & Clegg, A. W. (1985), Nature, 317, 44 (analytic
  spherically symmetric starburst-driven superwind solution: terminal velocity,
  central stagnation temperature, asymptotic supersonic density, and ram
  pressure).
- Thompson, T. A., Quataert, E., Zhang, D., & Weinberg, D. H. (2016), MNRAS,
  455, 1830, Eq. 6 (hot galactic wind radiative cooling radius predicting
  catastrophic cooling into multiphase CGM outflows).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_GAMMA_MONATOMIC",
    "DEFAULT_MU_IONIZED",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "KM_CM",
    "KPC_CM",
    "MP_G",
    "MSUN_G",
    "PC_CM",
    "THOMPSON16_ALPHA_EXP",
    "THOMPSON16_BETA_EXP",
    "THOMPSON16_OMEGA_EXP",
    "THOMPSON16_R_COOL_NORM_KPC",
    "THOMPSON16_R_STAR_EXP",
    "THOMPSON16_R_STAR_REF_KPC",
    "THOMPSON16_SFR_EXP",
    "THOMPSON16_SFR_REF_MSUN_YR",
    "cc85_asymptotic_velocity_kms",
    "cc85_central_temperature_k",
    "cc85_ram_pressure_cgs",
    "cc85_supersonic_density_g_cm3",
    "thompson16_wind_cooling_radius_kpc",
]

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G (CODATA 2018).
MSUN_G: float = 1.327_124_4e26 / 6.674_30e-8

#: Default mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
DEFAULT_MU_IONIZED: float = 0.59

#: Adiabatic index for an ideal monatomic gas (5/3).
DEFAULT_GAMMA_MONATOMIC: float = 5.0 / 3.0

#: Thompson et al. (2016, Eq. 6) fiducial cooling radius normalization [kpc].
THOMPSON16_R_COOL_NORM_KPC: float = 4.0

#: Thompson et al. (2016, Eq. 6) fiducial starburst radius [kpc].
THOMPSON16_R_STAR_REF_KPC: float = 0.3

#: Thompson et al. (2016, Eq. 6) fiducial star formation rate [Msun yr^-1].
THOMPSON16_SFR_REF_MSUN_YR: float = 10.0

#: Thompson et al. (2016, Eq. 6) thermalization efficiency exponent.
THOMPSON16_ALPHA_EXP: float = 2.13

#: Thompson et al. (2016, Eq. 6) mass-loading factor exponent magnitude (beta^-2.92).
THOMPSON16_BETA_EXP: float = 2.92

#: Thompson et al. (2016, Eq. 6) starburst radius exponent.
THOMPSON16_R_STAR_EXP: float = 1.79

#: Thompson et al. (2016, Eq. 6) SFR exponent.
THOMPSON16_SFR_EXP: float = -0.79

#: Thompson et al. (2016, Eq. 6) solid-angle covering fraction exponent.
THOMPSON16_OMEGA_EXP: float = 0.79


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


def _validate_gamma(gamma: float) -> float:
    out = _require_finite_float(gamma, "gamma")
    if out <= 1.0:
        raise ValueError(f"gamma must be strictly greater than 1.0, got {gamma!r}")
    return out


def _validate_omega_4pi(omega_4pi: float) -> float:
    out = _require_finite_float(omega_4pi, "omega_4pi")
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"omega_4pi must lie in (0, 1], got {omega_4pi!r}")
    return out


def _m_dot_cgs(m_dot_msun_yr: float) -> float:
    return m_dot_msun_yr * (MSUN_G / JULIAN_YEAR_S)


def cc85_asymptotic_velocity_kms(e_dot_erg_s: float, m_dot_msun_yr: float) -> float:
    """Chevalier & Clegg (1985) asymptotic terminal superwind velocity.

    Computes the adiabatic terminal velocity in the supersonic expansion
    regime (:math:`r \\gg R_*`) of a steady, spherically symmetric
    starburst-driven wind (Chevalier & Clegg 1985, Nature, 317, 44):

    .. math::
        v_\\infty = \\sqrt{\\frac{2 \\dot{E}}{\\dot{M}}}

    Parameters
    ----------
    e_dot_erg_s : float
        Mechanical energy injection rate :math:`\\dot{E}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`> 0`).
    m_dot_msun_yr : float
        Mass injection rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (:math:`> 0`).

    Returns
    -------
    float
        Terminal wind velocity :math:`v_\\infty` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    e_dot = _validate_positive(e_dot_erg_s, "e_dot_erg_s")
    m_dot = _validate_positive(m_dot_msun_yr, "m_dot_msun_yr")
    m_dot_g_s = _m_dot_cgs(m_dot)
    v_inf_cm_s = math.sqrt((2.0 * e_dot) / m_dot_g_s)
    return v_inf_cm_s / KM_CM


def cc85_central_temperature_k(
    e_dot_erg_s: float,
    m_dot_msun_yr: float,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    gamma: float = DEFAULT_GAMMA_MONATOMIC,
) -> float:
    """Chevalier & Clegg (1985) central starburst stagnation temperature.

    Computes the central thermalized starburst temperature :math:`T_0` at
    :math:`r = 0` where bulk kinetic energy vanishes and specific enthalpy
    equals :math:`\\dot{E} / \\dot{M}` (Chevalier & Clegg 1985, Nature, 317, 44):

    .. math::
        T_0 = \\frac{\\gamma - 1}{\\gamma} \\frac{\\mu m_p}{k_B} \\frac{\\dot{E}}{\\dot{M}}

    Parameters
    ----------
    e_dot_erg_s : float
        Mechanical energy injection rate :math:`\\dot{E}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`> 0`).
    m_dot_msun_yr : float
        Mass injection rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (:math:`> 0`).
    mu : float, optional
        Mean molecular weight in units of :math:`m_p` (:math:`> 0`, default 0.59).
    gamma : float, optional
        Adiabatic index (:math:`> 1`, default ``5/3``).

    Returns
    -------
    float
        Central stagnation temperature :math:`T_0` in :math:`\\mathrm{K}`.
    """
    e_dot = _validate_positive(e_dot_erg_s, "e_dot_erg_s")
    m_dot = _validate_positive(m_dot_msun_yr, "m_dot_msun_yr")
    mu_val = _validate_positive(mu, "mu")
    gamma_val = _validate_gamma(gamma)
    m_dot_g_s = _m_dot_cgs(m_dot)
    return ((gamma_val - 1.0) / gamma_val) * ((mu_val * MP_G) / KB_ERG_K) * (e_dot / m_dot_g_s)


def cc85_supersonic_density_g_cm3(
    r_kpc: float,
    m_dot_msun_yr: float,
    v_inf_kms: float,
) -> float:
    """Chevalier & Clegg (1985) asymptotic supersonic wind mass density.

    Evaluates the spherically symmetric, mass-conserving free-streaming wind
    density valid for :math:`r \\gg R_*` (Chevalier & Clegg 1985, Nature, 317, 44):

    .. math::
        \\rho(r) = \\frac{\\dot{M}}{4\\pi r^2 v_\\infty}

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius :math:`r` in :math:`\\mathrm{kpc}` (:math:`> 0`).
    m_dot_msun_yr : float
        Mass outflow rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (:math:`> 0`).
    v_inf_kms : float
        Asymptotic terminal wind velocity :math:`v_\\infty` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Wind mass density :math:`\\rho(r)` in :math:`\\mathrm{g\\,cm^{-3}}`.
    """
    r = _validate_positive(r_kpc, "r_kpc")
    m_dot = _validate_positive(m_dot_msun_yr, "m_dot_msun_yr")
    v_inf = _validate_positive(v_inf_kms, "v_inf_kms")
    r_cm = r * KPC_CM
    m_dot_g_s = _m_dot_cgs(m_dot)
    v_inf_cm_s = v_inf * KM_CM
    return m_dot_g_s / (4.0 * math.pi * r_cm * r_cm * v_inf_cm_s)


def cc85_ram_pressure_cgs(
    r_kpc: float,
    m_dot_msun_yr: float,
    v_inf_kms: float,
) -> float:
    """Chevalier & Clegg (1985) asymptotic supersonic wind ram pressure.

    Evaluates the supersonic wind ram pressure in the free-streaming regime
    (:math:`r \\gg R_*`):

    .. math::
        P_{\\mathrm{ram}}(r) = \\rho(r) v_\\infty^2 = \\frac{\\dot{M} v_\\infty}{4\\pi r^2}

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius :math:`r` in :math:`\\mathrm{kpc}` (:math:`> 0`).
    m_dot_msun_yr : float
        Mass outflow rate :math:`\\dot{M}` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`
        (:math:`> 0`).
    v_inf_kms : float
        Asymptotic terminal wind velocity :math:`v_\\infty` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Wind ram pressure :math:`P_{\\mathrm{ram}}(r)` in
        :math:`\\mathrm{erg\\,cm^{-3}}` (equivalently :math:`\\mathrm{dyn\\,cm^{-2}}`).
    """
    r = _validate_positive(r_kpc, "r_kpc")
    m_dot = _validate_positive(m_dot_msun_yr, "m_dot_msun_yr")
    v_inf = _validate_positive(v_inf_kms, "v_inf_kms")
    r_cm = r * KPC_CM
    m_dot_g_s = _m_dot_cgs(m_dot)
    v_inf_cm_s = v_inf * KM_CM
    return (m_dot_g_s * v_inf_cm_s) / (4.0 * math.pi * r_cm * r_cm)


def thompson16_wind_cooling_radius_kpc(
    sfr_msun_yr: float,
    *,
    alpha_thermal: float = 1.0,
    beta_mass_loading: float = 1.0,
    r_star_kpc: float = THOMPSON16_R_STAR_REF_KPC,
    omega_4pi: float = 1.0,
) -> float:
    """Thompson et al. (2016) hot galactic superwind radiative cooling radius.

    Evaluates the analytical cooling radius :math:`r_{\\mathrm{cool}}` at which
    an adiabatically expanding Chevalier-Clegg superwind loses thermal energy
    catastrophically to radiative cooling and condenses into multiphase CGM
    clouds (Thompson et al. 2016, MNRAS, 455, 1830, Eq. 6):

    .. math::
        r_{\\mathrm{cool}} \\approx 4.0\\,\\mathrm{kpc}\\,
        \\frac{\\alpha^{2.13}}{\\beta^{2.92}}
        \\left(\\frac{R_*}{0.3\\,\\mathrm{kpc}}\\right)^{1.79}
        \\left(\\frac{\\mathrm{SFR}}{10\\,M_\\odot\\,\\mathrm{yr}^{-1}}\\right)^{-0.79}
        \\Omega_{4\\pi}^{0.79}

    Parameters
    ----------
    sfr_msun_yr : float
        Star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    alpha_thermal : float, optional
        Supernova energy thermalization efficiency :math:`\\alpha` (:math:`> 0`,
        default 1.0).
    beta_mass_loading : float, optional
        Wind mass-loading factor :math:`\\beta = \\dot{M} / \\mathrm{SFR}`
        (:math:`> 0`, default 1.0).
    r_star_kpc : float, optional
        Starburst injection radius :math:`R_*` in :math:`\\mathrm{kpc}`
        (:math:`> 0`, default 0.3).
    omega_4pi : float, optional
        Outflow solid-angle covering fraction :math:`\\Omega_{4\\pi} = \\Omega / (4\\pi)`
        in :math:`(0, 1]` (default 1.0 for a spherical wind).

    Returns
    -------
    float
        Radiative cooling radius :math:`r_{\\mathrm{cool}}` in :math:`\\mathrm{kpc}`.
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    alpha = _validate_positive(alpha_thermal, "alpha_thermal")
    beta = _validate_positive(beta_mass_loading, "beta_mass_loading")
    r_star = _validate_positive(r_star_kpc, "r_star_kpc")
    omega = _validate_omega_4pi(omega_4pi)
    return (
        THOMPSON16_R_COOL_NORM_KPC
        * math.pow(alpha, THOMPSON16_ALPHA_EXP)
        * math.pow(beta, -THOMPSON16_BETA_EXP)
        * math.pow(r_star / THOMPSON16_R_STAR_REF_KPC, THOMPSON16_R_STAR_EXP)
        * math.pow(sfr / THOMPSON16_SFR_REF_MSUN_YR, THOMPSON16_SFR_EXP)
        * math.pow(omega, THOMPSON16_OMEGA_EXP)
    )
