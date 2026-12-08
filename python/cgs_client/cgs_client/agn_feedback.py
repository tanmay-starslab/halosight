"""Pure-Python supermassive black hole (SMBH) and AGN feedback physics.

Zero-dependency, offline utilities for computing Eddington luminosities and
accretion rates, Salpeter black-hole growth timescales, Schwarzschild and
Bondi radii, Bondi spherical accretion rates, X-ray cavity mechanical powers,
and the Kormendy & Ho (2013) :math:`M_{\\mathrm{BH}}`--:math:`\\sigma` scaling
relation without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions, consistent with ``cgs_client.units``
and ``cgs_client.xray_sz_utils``.

References
----------
- Eddington, A. S. (1926), *The Internal Constitution of the Stars*, Cambridge
  Univ. Press (Eddington luminosity limit).
- Bondi, H. (1952), MNRAS, 112, 195 (spherically symmetric accretion).
- Salpeter, E. E. (1964), ApJ, 140, 796 (radiatively efficient black-hole
  growth timescale).
- McNamara, B. R., & Nulsen, P. E. J. (2007), ARA&A, 45, 117 (heating hot
  atmospheres with AGN X-ray cavities, :math:`P_{\\mathrm{cav}} = 4 p V / t`).
- Kormendy, J., & Ho, L. C. (2013), ARA&A, 51, 511 (coevolution of supermassive
  black holes and host galaxies, Eq. 7 :math:`M_{\\mathrm{BH}}`--:math:`\\sigma`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_BONDI_GAMMA",
    "DEFAULT_CAVITY_ENTHALPY_FACTOR",
    "DEFAULT_RAD_EFFICIENCY",
    "G_CGS",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KH13_M_BH_NORM_MSUN",
    "KH13_SIGMA_PIVOT_KMS",
    "KH13_SLOPE",
    "KM_CM",
    "KPC_CM",
    "MP_G",
    "MSUN_G",
    "MYR_S",
    "PC_CM",
    "SIGMA_T_CM2",
    "bondi_accretion_rate_msun_yr",
    "bondi_lambda",
    "bondi_radius_pc",
    "eddington_accretion_rate_msun_yr",
    "eddington_luminosity_erg_s",
    "m_bh_from_sigma_kh13_msun",
    "salpeter_time_myr",
    "schwarzschild_radius_au",
    "xray_cavity_power_erg_s",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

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

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Canonical radiative efficiency for a thin accretion disk (Shakura & Sunyaev 1973).
DEFAULT_RAD_EFFICIENCY: float = 0.1

#: Canonical adiabatic index for an ideal monatomic gas (5/3).
DEFAULT_BONDI_GAMMA: float = 5.0 / 3.0

#: Canonical enthalpy factor gamma/(gamma - 1) = 4 for relativistic cavity plasma (gamma = 4/3).
DEFAULT_CAVITY_ENTHALPY_FACTOR: float = 4.0

#: Kormendy & Ho (2013, ARA&A, 51, 511, Eq. 7) M_BH normalization at sigma = 200 km/s [Msun].
KH13_M_BH_NORM_MSUN: float = 3.09e8

#: Kormendy & Ho (2013) velocity-dispersion pivot [km s^-1].
KH13_SIGMA_PIVOT_KMS: float = 200.0

#: Kormendy & Ho (2013) M_BH--sigma power-law slope.
KH13_SLOPE: float = 4.38

#: Threshold for gamma - 1 below which the isothermal Taylor expansion of lambda(gamma) is used.
_BONDI_GAMMA_ISO_EPS: float = 1.0e-8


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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_rad_efficiency(value: float) -> float:
    out = _require_finite_float(value, "rad_efficiency")
    if out <= 0.0 or out >= 1.0:
        raise ValueError(f"rad_efficiency must lie strictly in (0, 1), got {value!r}")
    return out


def _validate_bondi_gamma(value: float) -> float:
    out = _require_finite_float(value, "gamma")
    if out < 1.0 or out > DEFAULT_BONDI_GAMMA:
        raise ValueError(f"gamma must lie in [1, 5/3], got {value!r}")
    return out


def eddington_luminosity_erg_s(m_bh_msun: float) -> float:
    """Classical Eddington luminosity for pure ionized hydrogen.

    Evaluates

    .. math::
        L_{\\mathrm{Edd}} = \\frac{4 \\pi G M_{\\mathrm{BH}} m_p c}{\\sigma_T}
        \\approx 1.257 \\times 10^{38} \\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        \\,\\mathrm{erg\\,s^{-1}}.

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Eddington luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    return (4.0 * math.pi * GM_SUN_CGS * m_bh * MP_G * C_CM_S) / SIGMA_T_CM2


def eddington_accretion_rate_msun_yr(
    m_bh_msun: float,
    *,
    rad_efficiency: float = DEFAULT_RAD_EFFICIENCY,
) -> float:
    """Eddington mass accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Evaluates the mass inflow rate required to power the Eddington luminosity
    at radiative efficiency :math:`\\epsilon`:

    .. math::
        \\dot{M}_{\\mathrm{Edd}} = \\frac{L_{\\mathrm{Edd}}}{\\epsilon c^2}.

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).
    rad_efficiency : float, optional
        Radiative conversion efficiency :math:`\\epsilon \\in (0, 1)`.
        Default is ``0.1``.

    Returns
    -------
    float
        Eddington accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    eps = _validate_rad_efficiency(rad_efficiency)
    l_edd = eddington_luminosity_erg_s(m_bh_msun)
    mdot_g_s = l_edd / (eps * C_CM_S * C_CM_S)
    return mdot_g_s * (JULIAN_YEAR_S / MSUN_G)


def salpeter_time_myr(*, rad_efficiency: float = DEFAULT_RAD_EFFICIENCY) -> float:
    """Salpeter (1964) :math:`e`-folding black-hole mass growth timescale in Myr.

    For Eddington-limited accretion with radiative efficiency :math:`\\epsilon`,
    a fraction :math:`(1 - \\epsilon)` of the accreted rest mass adds to the
    black hole (:math:`\\dot{M}_{\\mathrm{BH}} = (1 - \\epsilon)\\dot{M}_{\\mathrm{Edd}}`),
    giving the exact exponential growth timescale

    .. math::
        t_{\\mathrm{Salp}}
        = \\frac{M_{\\mathrm{BH}}}{(1 - \\epsilon)\\,\\dot{M}_{\\mathrm{Edd}}}
        = \\frac{\\epsilon}{1 - \\epsilon} \\frac{\\sigma_T c}{4 \\pi G m_p}.

    At :math:`\\epsilon = 0.1`, this exact formula yields
    :math:`t_{\\mathrm{Salp}} \\approx 50.05\\,\\mathrm{Myr}` (whereas the
    small-:math:`\\epsilon` approximation :math:`\\epsilon \\sigma_T c / (4\\pi G m_p)`
    omitting the :math:`(1 - \\epsilon)` factor yields :math:`\\approx 45.05\\,\\mathrm{Myr}`).

    Parameters
    ----------
    rad_efficiency : float, optional
        Radiative conversion efficiency :math:`\\epsilon \\in (0, 1)`.
        Default is ``0.1``.

    Returns
    -------
    float
        Salpeter :math:`e`-folding growth timescale in Myr.
    """
    eps = _validate_rad_efficiency(rad_efficiency)
    t_edd_s = (SIGMA_T_CM2 * C_CM_S) / (4.0 * math.pi * G_CGS * MP_G)
    t_salp_s = (eps / (1.0 - eps)) * t_edd_s
    return t_salp_s / MYR_S


def schwarzschild_radius_au(m_bh_msun: float) -> float:
    """Schwarzschild event-horizon radius :math:`R_S` in astronomical units.

    Evaluates

    .. math::
        R_S = \\frac{2 G M_{\\mathrm{BH}}}{c^2},

    converted to AU (:math:`R_S(1\\,M_\\odot) \\approx 2.953\\,\\mathrm{km}
    \\approx 1.974 \\times 10^{-8}\\,\\mathrm{AU}`).

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).

    Returns
    -------
    float
        Schwarzschild radius in AU.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    r_s_cm = (2.0 * GM_SUN_CGS * m_bh) / (C_CM_S * C_CM_S)
    return r_s_cm / AU_CM


def bondi_lambda(gamma: float = DEFAULT_BONDI_GAMMA) -> float:
    """Bondi (1952) dimensionless transonic accretion eigenvalue :math:`\\lambda(\\gamma)`.

    For a polytropic gas with adiabatic index :math:`1 \\le \\gamma \\le 5/3`,
    the maximal steady spherical transonic accretion rate has eigenvalue

    .. math::
        \\lambda(\\gamma) = \\frac{1}{4}
        \\exp\\!\\left[-\\frac{5 - 3\\gamma}{2(\\gamma - 1)}
        \\ln\\!\\left(1 - \\frac{3}{2}(\\gamma - 1)\\right)\\right],

    which reduces analytically to :math:`\\lambda(1) = e^{3/2} / 4 \\approx 1.12042`
    in the isothermal limit, :math:`\\lambda(4/3) = 1 / \\sqrt{2} \\approx 0.70711`
    for a relativistic gas, and :math:`\\lambda(5/3) = 1 / 4 = 0.25` for a
    monatomic adiabatic gas.

    Parameters
    ----------
    gamma : float, optional
        Polytropic adiabatic index :math:`\\gamma \\in [1, 5/3]`.
        Default is ``5 / 3``.

    Returns
    -------
    float
        Dimensionless Bondi accretion eigenvalue :math:`\\lambda(\\gamma)`.
    """
    g = _validate_bondi_gamma(gamma)
    if g == 1.0:
        return 0.25 * math.exp(1.5)
    if g >= DEFAULT_BONDI_GAMMA or (5.0 - 3.0 * g) <= 0.0:
        return 0.25
    delta = g - 1.0
    if delta < _BONDI_GAMMA_ISO_EPS:
        return 0.25 * math.exp(1.5 * (1.0 - 0.75 * delta - 0.375 * delta * delta))
    exponent = -((5.0 - 3.0 * g) / (2.0 * delta)) * math.log1p(-1.5 * delta)
    return 0.25 * math.exp(exponent)


def bondi_radius_pc(m_bh_msun: float, sound_speed_kms: float) -> float:
    """Bondi gravitational capture radius :math:`R_B` in parsecs.

    Evaluates

    .. math::
        R_B = \\frac{2 G M_{\\mathrm{BH}}}{c_s^2}.

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).
    sound_speed_kms : float
        Ambient gas sound speed :math:`c_s` in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Bondi radius in parsecs.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    cs_cms = cs_kms * KM_CM
    r_b_cm = (2.0 * GM_SUN_CGS * m_bh) / (cs_cms * cs_cms)
    return r_b_cm / PC_CM


def bondi_accretion_rate_msun_yr(
    m_bh_msun: float,
    rho_g_cm3: float,
    sound_speed_kms: float,
    *,
    gamma: float = DEFAULT_BONDI_GAMMA,
) -> float:
    """Bondi (1952) spherical accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Evaluates

    .. math::
        \\dot{M}_B = 4 \\pi \\lambda(\\gamma)
        \\frac{(G M_{\\mathrm{BH}})^2 \\rho_\\infty}{c_{s,\\infty}^3}
        = \\pi \\lambda(\\gamma) R_B^2 \\rho_\\infty c_{s,\\infty},

    where :math:`\\lambda(\\gamma)` is evaluated via :func:`bondi_lambda`.

    Parameters
    ----------
    m_bh_msun : float
        Black-hole mass in solar masses (:math:`> 0`).
    rho_g_cm3 : float
        Ambient gas mass density :math:`\\rho_\\infty` in :math:`\\mathrm{g\\,cm^{-3}}`
        (:math:`\\ge 0`).
    sound_speed_kms : float
        Ambient gas sound speed :math:`c_{s,\\infty}` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).
    gamma : float, optional
        Polytropic adiabatic index :math:`\\gamma \\in [1, 5/3]`.
        Default is ``5 / 3`` (:math:`\\lambda = 1/4`).

    Returns
    -------
    float
        Bondi mass accretion rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    rho = _validate_non_negative(rho_g_cm3, "rho_g_cm3")
    cs_kms = _validate_positive(sound_speed_kms, "sound_speed_kms")
    lam = bondi_lambda(gamma)
    if rho == 0.0:
        return 0.0
    gm = GM_SUN_CGS * m_bh
    cs_cms = cs_kms * KM_CM
    mdot_g_s = (4.0 * math.pi * lam * (gm * gm) * rho) / (cs_cms * cs_cms * cs_cms)
    return mdot_g_s * (JULIAN_YEAR_S / MSUN_G)


def xray_cavity_power_erg_s(
    pressure_erg_cm3: float,
    volume_kpc3: float,
    age_myr: float,
    *,
    enthalpy_factor: float = DEFAULT_CAVITY_ENTHALPY_FACTOR,
) -> float:
    """AGN X-ray cavity mechanical jet power in :math:`\\mathrm{erg\\,s^{-1}}`.

    Evaluates the cavity enthalpy divided by cavity age (McNamara & Nulsen 2007,
    ARA&A, 45, 117):

    .. math::
        P_{\\mathrm{cav}} = \\frac{\\gamma_{\\mathrm{ent}}\\, p\\, V}{t},

    where :math:`\\gamma_{\\mathrm{ent}} = \\gamma / (\\gamma - 1)` is ``4.0``
    for relativistic cavity plasma (:math:`\\gamma = 4/3`) and ``2.5`` for
    non-relativistic monatomic gas (:math:`\\gamma = 5/3`).

    Parameters
    ----------
    pressure_erg_cm3 : float
        Surrounding ICM/CGM thermal pressure :math:`p` in
        :math:`\\mathrm{erg\\,cm^{-3}}` (:math:`\\ge 0`).
    volume_kpc3 : float
        Cavity volume :math:`V` in :math:`\\mathrm{kpc}^3` (:math:`\\ge 0`).
    age_myr : float
        Cavity buoyancy or sound-crossing age :math:`t` in Myr (:math:`> 0`).
    enthalpy_factor : float, optional
        Dimensionless enthalpy factor :math:`\\gamma_{\\mathrm{ent}} > 0`.
        Default is ``4.0`` (:math:`4 p V / t`).

    Returns
    -------
    float
        Cavity mechanical power in :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    pressure = _validate_non_negative(pressure_erg_cm3, "pressure_erg_cm3")
    volume = _validate_non_negative(volume_kpc3, "volume_kpc3")
    age = _validate_positive(age_myr, "age_myr")
    gamma_ent = _validate_positive(enthalpy_factor, "enthalpy_factor")
    if pressure == 0.0 or volume == 0.0:
        return 0.0
    kpc3_cm3 = KPC_CM * KPC_CM * KPC_CM
    return (gamma_ent * pressure * (volume * kpc3_cm3)) / (age * MYR_S)


def m_bh_from_sigma_kh13_msun(sigma_kms: float) -> float:
    """Kormendy & Ho (2013) :math:`M_{\\mathrm{BH}}`--:math:`\\sigma` scaling relation.

    Evaluates Eq. (7) of Kormendy & Ho (2013, ARA&A, 51, 511) for classical
    bulges and elliptical galaxies:

    .. math::
        M_{\\mathrm{BH}} = 3.09 \\times 10^8
        \\left(\\frac{\\sigma}{200\\,\\mathrm{km\\,s^{-1}}}\\right)^{4.38} M_\\odot.

    Parameters
    ----------
    sigma_kms : float
        Host stellar velocity dispersion :math:`\\sigma` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Predicted black-hole mass in solar masses.
    """
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    return KH13_M_BH_NORM_MSUN * math.pow(sigma / KH13_SIGMA_PIVOT_KMS, KH13_SLOPE)
