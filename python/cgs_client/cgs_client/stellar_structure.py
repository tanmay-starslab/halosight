"""Pure-Python stellar structure and compact-remnant scaling utilities.

Zero-dependency, offline utilities for computing fundamental stellar evolution
timescales, Stefan-Boltzmann Hertzsprung-Russell diagram relations,
spectroscopic surface gravity, the Chandrasekhar relativistic electron
degeneracy mass limit, and the Nauenberg (1972) analytic white-dwarf
mass-radius relation without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU 2015
Resolution B3 nominal solar and planetary conversion constants.

References
----------
- Kippenhahn, R., Weigert, A., & Weiss, A. (2012), *Stellar Structure and
  Evolution*, 2nd ed. (Springer), Ch. 2-3 & Ch. 37.
- Chandrasekhar, S. (1931), ApJ, 74, 81
  (the maximum mass of ideal white dwarfs).
- Nauenberg, M. (1972), ApJ, 175, 417
  (analytic approximations to the mass-radius relation and energy of
  zero-temperature stars).
- Prša, A., Harmanec, P., Torres, G., et al. (2016), AJ, 152, 41
  (IAU 2015 Resolution B3 nominal solar and planetary conversion constants).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "CHANDRASEKHAR_COEFF_MSUN",
    "GM_SUN_SI",
    "G_SI",
    "L_SUN_W",
    "M_SUN_KG",
    "NAUENBERG_R0_RSUN",
    "R_EARTH_M",
    "R_SUN_M",
    "SECONDS_PER_MYR",
    "SIGMA_SB_SI",
    "T_EFF_SUN_K",
    "chandrasekhar_mass_msun",
    "kelvin_helmholtz_time_myr",
    "stefan_boltzmann_luminosity_lsun",
    "stefan_boltzmann_radius_rsun",
    "stellar_dynamical_time_s",
    "surface_gravity_log_g",
    "white_dwarf_radius_rearth",
]

#: Newtonian gravitational constant G [m^3 kg^-1 s^-2] (CODATA 2018).
G_SI: float = 6.674_30e-11

#: Nominal solar mass parameter (GM)_sun [m^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_SI: float = 1.327_124_4e20

#: Nominal solar mass M_sun = (GM)_sun / G [kg].
M_SUN_KG: float = GM_SUN_SI / G_SI

#: Nominal solar radius R_sun [m] (IAU 2015 Resolution B3).
R_SUN_M: float = 6.957e8

#: Nominal equatorial Earth radius R_earth [m] (IAU 2015 Resolution B3).
R_EARTH_M: float = 6.378_1e6

#: Nominal solar luminosity L_sun [W] (IAU 2015 Resolution B3).
L_SUN_W: float = 3.828e26

#: Nominal solar effective temperature T_eff,sun [K] (IAU 2015 Resolution B3).
T_EFF_SUN_K: float = 5_772.0

#: Exact Stefan-Boltzmann constant sigma_SB [W m^-2 K^-4] (SI 2019 / CODATA 2018).
SIGMA_SB_SI: float = 5.670_374_419e-8

#: Seconds per Julian megayear (365.25 d/yr * 86,400 s/d * 10^6 yr/Myr).
SECONDS_PER_MYR: float = 365.25 * 86_400.0 * 1.0e6

#: Chandrasekhar (1931) relativistic electron-degeneracy mass coefficient [M_sun].
CHANDRASEKHAR_COEFF_MSUN: float = 5.83

#: Nauenberg (1972, ApJ 175, 417) white-dwarf fiducial radius scale [R_sun].
NAUENBERG_R0_RSUN: float = 0.0112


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


def kelvin_helmholtz_time_myr(
    mass_msun: float,
    radius_rsun: float,
    luminosity_lsun: float,
) -> float:
    """Kelvin-Helmholtz thermal contraction timescale in megayears (Myr).

    Computes the gravitational-thermal adjustment timescale (Kippenhahn,
    Weigert & Weiss 2012, Eq. 3.16):

    .. math::
        t_{\\mathrm{KH}} = \\frac{G M^2}{R L},

    converted to Julian megayears. For the Sun
    (:math:`M = 1\\,M_\\odot`, :math:`R = 1\\,R_\\odot`,
    :math:`L = 1\\,L_\\odot`), :math:`t_{\\mathrm{KH}} \\approx 31.4\\,\\mathrm{Myr}`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass in solar masses (:math:`> 0`).
    radius_rsun : float
        Stellar radius in solar radii (:math:`> 0`).
    luminosity_lsun : float
        Stellar bolometric luminosity in solar luminosities (:math:`> 0`).

    Returns
    -------
    float
        Kelvin-Helmholtz timescale in Myr.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")
    lum = _validate_positive(luminosity_lsun, "luminosity_lsun")

    t_kh_s = (GM_SUN_SI * M_SUN_KG * (m * m)) / ((r * R_SUN_M) * (lum * L_SUN_W))
    return t_kh_s / SECONDS_PER_MYR


def stellar_dynamical_time_s(mass_msun: float, radius_rsun: float) -> float:
    """Stellar dynamical (hydrostatic / free-fall) timescale in seconds.

    Computes the characteristic mechanical response timescale (Kippenhahn,
    Weigert & Weiss 2012, Eq. 2.13):

    .. math::
        t_{\\mathrm{dyn}} = \\sqrt{\\frac{R^3}{G M}}.

    For the Sun (:math:`M = 1\\,M_\\odot`, :math:`R = 1\\,R_\\odot`),
    :math:`t_{\\mathrm{dyn}} \\approx 1593\\,\\mathrm{s} \\approx 26.55\\,\\mathrm{min}`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass in solar masses (:math:`> 0`).
    radius_rsun : float
        Stellar radius in solar radii (:math:`> 0`).

    Returns
    -------
    float
        Dynamical timescale in seconds.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")

    r_m = r * R_SUN_M
    return math.sqrt(math.pow(r_m, 3.0) / (m * GM_SUN_SI))


def stefan_boltzmann_luminosity_lsun(radius_rsun: float, t_eff_k: float) -> float:
    """Bolometric stellar luminosity in :math:`L_\\odot` from Stefan-Boltzmann law.

    Computes the Hertzsprung-Russell diagram blackbody luminosity relation:

    .. math::
        L = 4\\pi R^2 \\sigma_{\\mathrm{SB}} T_{\\mathrm{eff}}^4,

    normalized by the IAU 2015 nominal solar luminosity
    :math:`L_\\odot = 3.828 \\times 10^{26}\\,\\mathrm{W}`. For
    :math:`R = 1\\,R_\\odot` and :math:`T_{\\mathrm{eff}} = 5772\\,\\mathrm{K}`,
    this yields :math:`L \\approx 1.000\\,L_\\odot`.

    Parameters
    ----------
    radius_rsun : float
        Stellar photospheric radius in solar radii (:math:`> 0`).
    t_eff_k : float
        Stellar effective temperature in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Bolometric luminosity in solar luminosities.
    """
    r = _validate_positive(radius_rsun, "radius_rsun")
    t_eff = _validate_positive(t_eff_k, "t_eff_k")

    r_m = r * R_SUN_M
    lum_w = 4.0 * math.pi * (r_m * r_m) * SIGMA_SB_SI * math.pow(t_eff, 4.0)
    return lum_w / L_SUN_W


def stefan_boltzmann_radius_rsun(luminosity_lsun: float, t_eff_k: float) -> float:
    """Photospheric stellar radius in :math:`R_\\odot` from Stefan-Boltzmann law.

    Exact analytic inverse of :func:`stefan_boltzmann_luminosity_lsun`:

    .. math::
        R = \\sqrt{\\frac{L}{4\\pi \\sigma_{\\mathrm{SB}} T_{\\mathrm{eff}}^4}},

    normalized by the IAU 2015 nominal solar radius
    :math:`R_\\odot = 6.957 \\times 10^8\\,\\mathrm{m}`.

    Parameters
    ----------
    luminosity_lsun : float
        Stellar bolometric luminosity in solar luminosities (:math:`> 0`).
    t_eff_k : float
        Stellar effective temperature in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Stellar photospheric radius in solar radii.
    """
    lum = _validate_positive(luminosity_lsun, "luminosity_lsun")
    t_eff = _validate_positive(t_eff_k, "t_eff_k")

    lum_w = lum * L_SUN_W
    r_m = math.sqrt(lum_w / (4.0 * math.pi * SIGMA_SB_SI * math.pow(t_eff, 4.0)))
    return r_m / R_SUN_M


def chandrasekhar_mass_msun(*, mu_e: float = 2.0) -> float:
    """Chandrasekhar relativistic electron-degeneracy mass limit in :math:`M_\\odot`.

    Computes the maximum mass of an ideal cold relativistic degenerate white
    dwarf (Chandrasekhar 1931; Kippenhahn, Weigert & Weiss 2012, Eq. 37.34):

    .. math::
        M_{\\mathrm{Ch}} = \\frac{5.83}{\\mu_e^2}\\,M_\\odot,

    where :math:`\\mu_e` is the mean molecular weight per free electron
    (:math:`\\mu_e = 2.0` for fully ionized He or C/O composition, yielding
    :math:`M_{\\mathrm{Ch}} = 1.4575\\,M_\\odot`).

    Parameters
    ----------
    mu_e : float, optional
        Mean molecular weight per free electron (:math:`> 0`). Default is
        ``2.0`` (He / C / O white dwarf).

    Returns
    -------
    float
        Chandrasekhar limiting mass in solar masses.
    """
    mu = _validate_positive(mu_e, "mu_e")
    return CHANDRASEKHAR_COEFF_MSUN / (mu * mu)


def white_dwarf_radius_rearth(mass_msun: float, *, mu_e: float = 2.0) -> float:
    """Relativistic white-dwarf radius in Earth radii (:math:`R_\\oplus`).

    Uses the Nauenberg (1972, ApJ, 175, 417) analytic approximation to the
    zero-temperature Chandrasekhar relativistic electron-degenerate equation of
    state:

    .. math::
        R_{\\mathrm{WD}} = 0.0112\\,R_\\odot \\left(\\frac{2}{\\mu_e}\\right)
        \\left[
            \\left(\\frac{M}{M_{\\mathrm{Ch}}}\\right)^{-2/3}
            - \\left(\\frac{M}{M_{\\mathrm{Ch}}}\\right)^{2/3}
        \\right]^{1/2},

    converted to nominal equatorial Earth radii using
    :math:`R_\\odot / R_\\oplus`. The radius decreases strictly with increasing
    mass and vanishes as :math:`M \\to M_{\\mathrm{Ch}}`.

    Parameters
    ----------
    mass_msun : float
        White-dwarf mass in solar masses (:math:`0 < M < M_{\\mathrm{Ch}}`).
    mu_e : float, optional
        Mean molecular weight per free electron (:math:`> 0`). Default is
        ``2.0`` (C/O white dwarf).

    Returns
    -------
    float
        White-dwarf radius in nominal equatorial Earth radii (:math:`R_\\oplus`).
    """
    m = _validate_positive(mass_msun, "mass_msun")
    mu = _validate_positive(mu_e, "mu_e")

    m_ch = CHANDRASEKHAR_COEFF_MSUN / (mu * mu)
    if m >= m_ch:
        raise ValueError(
            "mass_msun must be strictly less than the Chandrasekhar mass "
            f"(mass_msun={m!r} >= M_Ch={m_ch:.6f} M_sun for mu_e={mu!r})"
        )

    x = m / m_ch
    bracket = math.pow(x, -2.0 / 3.0) - math.pow(x, 2.0 / 3.0)
    if bracket <= 0.0:
        raise ValueError(
            "mass_msun is numerically indistinguishable from the Chandrasekhar mass "
            f"(mass_msun={m!r}, M_Ch={m_ch:.6f} M_sun)"
        )

    r_wd_rsun = NAUENBERG_R0_RSUN * (2.0 / mu) * math.sqrt(bracket)
    return r_wd_rsun * (R_SUN_M / R_EARTH_M)


def surface_gravity_log_g(mass_msun: float, radius_rsun: float) -> float:
    """Spectroscopic stellar surface gravity :math:`\\log_{10}(g / \\mathrm{cm\\,s^{-2}})`.

    Computes the base-10 logarithm of the Newtonian surface gravitational
    acceleration in CGS units (:math:`\\mathrm{cm\\,s^{-2}}`):

    .. math::
        \\log_{10} g = \\log_{10}\\!\\left(\\frac{G M}{R^2} \\times 100\\right).

    For the Sun (:math:`M = 1\\,M_\\odot`, :math:`R = 1\\,R_\\odot`),
    :math:`\\log_{10} g_\\odot \\approx 4.438`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass in solar masses (:math:`> 0`).
    radius_rsun : float
        Stellar radius in solar radii (:math:`> 0`).

    Returns
    -------
    float
        Spectroscopic surface gravity :math:`\\log_{10}(g / \\mathrm{cm\\,s^{-2}})`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")

    r_m = r * R_SUN_M
    g_cgs = ((m * GM_SUN_SI) / (r_m * r_m)) * 100.0
    return math.log10(g_cgs)
