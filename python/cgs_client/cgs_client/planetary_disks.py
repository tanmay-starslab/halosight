"""Pure-Python protoplanetary disk and planet-formation physics utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical protoplanetary disk
structure, snow-line, dust-gas coupling, Hill sphere, and Shakura-Sunyaev
viscous-evolution relations without requiring ``astropy`` or ``scipy``:

- **Keplerian angular velocity** (Armitage 2010):
  :math:`\\Omega_K = \\sqrt{G M_* / r^3}` in :math:`\\mathrm{rad\\,s^{-1}}`.
- **Isothermal vertical disk scale height** (Armitage 2010):
  :math:`H = c_s / \\Omega_K` in AU, with isothermal sound speed
  :math:`c_s = \\sqrt{k_B T / (\\mu m_p)}`.
- **Planetary Hill radius** (Armitage 2010):
  :math:`R_H = a \\left(m_p / (3 M_*)\\right)^{1/3}` in AU.
- **Optically thin water snow line** (Hayashi 1981):
  :math:`R_{\\mathrm{snow}} \\approx 2.7\\,\\mathrm{AU}\\,(L_* / L_\\odot)^{1/2}`
  :math:`(170\\,\\mathrm{K} / T_{\\mathrm{ice}})^2`.
- **Midplane Epstein-regime Stokes number** (Birnstiel et al. 2012):
  :math:`\\mathrm{St} = \\pi \\rho_s a / (2 \\Sigma_{\\mathrm{gas}})`.
- **Shakura-Sunyaev viscous timescale** (Shakura & Sunyaev 1973; Armitage 2010):
  :math:`t_\\nu = r^2 / \\nu = [\\alpha (H/r)^2 \\Omega_K]^{-1}` in Myr.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU
2012/2015 nominal astronomical constants.

References
----------
- Armitage, P. J. (2010), *Astrophysics of Planet Formation*, Cambridge
  University Press.
- Birnstiel, T., Klahr, H., & Ercolano, B. (2012), A&A, 539, A148
  (dust evolution and Epstein-regime Stokes number in protoplanetary disks).
- Hayashi, C. (1981), Progress of Theoretical Physics Supplement, 70, 35
  (minimum-mass solar nebula and radiative equilibrium water snow line).
- Prša, A., Harmanec, P., Torres, G., et al. (2016), AJ, 152, 41
  (IAU 2015 Resolution B3 nominal solar and planetary conversion constants).
- Shakura, N. I., & Sunyaev, R. A. (1973), A&A, 24, 337
  (:math:`\\alpha`-disk viscous accretion prescription).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "DEFAULT_DISK_MU",
    "DEFAULT_WATER_ICE_TEMP_K",
    "GM_EARTH_CGS",
    "GM_SUN_CGS",
    "HAYASHI_SNOW_LINE_1LSUN_AU",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "MEARTH_OVER_MSUN",
    "MP_G",
    "MYR_S",
    "disk_scale_height_au",
    "epstein_stokes_number",
    "hill_radius_au",
    "keplerian_omega_rad_s",
    "viscous_timescale_myr",
    "water_snow_line_au",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal terrestrial mass parameter (GM)_earth^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_EARTH_CGS: float = 3.986_004e20

#: Earth-to-Sun mass ratio M_earth / M_sun from IAU 2015 nominal GM parameters (~3.00349e-6).
MEARTH_OVER_MSUN: float = GM_EARTH_CGS / GM_SUN_CGS

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Exact megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Default mean molecular weight for solar-composition molecular H2/He disk gas.
DEFAULT_DISK_MU: float = 2.33

#: Canonical water-ice condensation temperature [K] (Hayashi 1981).
DEFAULT_WATER_ICE_TEMP_K: float = 170.0

#: Optically thin water snow-line radius at 1 L_sun and T_ice = 170 K [AU] (Hayashi 1981).
HAYASHI_SNOW_LINE_1LSUN_AU: float = 2.7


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
# Keplerian orbital dynamics & vertical hydrostatic disk structure
# ---------------------------------------------------------------------------


def keplerian_omega_rad_s(r_au: float, m_star_msun: float = 1.0) -> float:
    """Keplerian angular velocity :math:`\\Omega_K = \\sqrt{G M_* / r^3}` in rad s^-1.

    For Earth at :math:`r = 1\\,\\mathrm{AU}` around a :math:`1\\,M_\\odot` star,
    :math:`\\Omega_K \\approx 1.991 \\times 10^{-7}\\,\\mathrm{rad\\,s^{-1}}`,
    corresponding to an orbital period :math:`2\\pi / \\Omega_K \\approx 1.000\\,\\mathrm{yr}`.

    Parameters
    ----------
    r_au:
        Cylindrical orbital radius :math:`r > 0` [AU].
    m_star_msun:
        Host stellar mass :math:`M_* > 0` [:math:`M_\\odot`], default ``1.0``.

    Returns
    -------
    float
        Keplerian angular velocity :math:`\\Omega_K` [rad s^-1].
    """
    r = _validate_positive(r_au, "r_au")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    r_cm = r * AU_CM
    return math.sqrt((GM_SUN_CGS * m_star) / r_cm) / r_cm


def disk_scale_height_au(
    r_au: float,
    temp_k: float,
    m_star_msun: float = 1.0,
    *,
    mu: float = DEFAULT_DISK_MU,
) -> float:
    """Isothermal vertical gas pressure scale height :math:`H = c_s / \\Omega_K` in AU.

    Computes the vertical hydrostatic equilibrium scale height of a thin
    Keplerian protoplanetary disk (Armitage 2010):

    .. math::
        H = \\frac{c_s}{\\Omega_K}, \\qquad
        c_s = \\sqrt{\\frac{k_B T}{\\mu m_p}}.

    For a solar-type disk at :math:`r = 1\\,\\mathrm{AU}` with
    :math:`T \\approx 280\\,\\mathrm{K}` and :math:`\\mu = 2.33`,
    :math:`H \\approx 0.0334\\,\\mathrm{AU}` (:math:`H/r \\approx 0.033`).

    Parameters
    ----------
    r_au:
        Orbital radius :math:`r > 0` [AU].
    temp_k:
        Disk midplane gas temperature :math:`T > 0` [K].
    m_star_msun:
        Host stellar mass :math:`M_* > 0` [:math:`M_\\odot`], default ``1.0``.
    mu:
        Mean molecular weight :math:`\\mu > 0` (dimensionless, default ``2.33``
        for solar-composition molecular H2/He gas).

    Returns
    -------
    float
        Vertical pressure scale height :math:`H` [AU].
    """
    r = _validate_positive(r_au, "r_au")
    temp = _validate_positive(temp_k, "temp_k")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    mu_val = _validate_positive(mu, "mu")
    c_s_cm_s = math.sqrt((KB_ERG_K * temp) / (mu_val * MP_G))
    omega = keplerian_omega_rad_s(r, m_star)
    return (c_s_cm_s / omega) / AU_CM


# ---------------------------------------------------------------------------
# Planetary Hill sphere & snow-line physics
# ---------------------------------------------------------------------------


def hill_radius_au(
    a_au: float,
    m_planet_mearth: float,
    m_star_msun: float = 1.0,
) -> float:
    """Planetary Hill sphere radius :math:`R_H = a (m_p / (3 M_*))^{1/3}` in AU.

    Gives the approximate radius within which a planet's gravity dominates over
    stellar tidal forces on a circular orbit (Armitage 2010):

    .. math::
        R_H = a \\left(\\frac{m_p}{3 M_*}\\right)^{1/3}.

    Benchmarks around a :math:`1\\,M_\\odot` star: Earth at :math:`1\\,\\mathrm{AU}`
    has :math:`R_H \\approx 0.0100\\,\\mathrm{AU}`; Jupiter
    (:math:`317.83\\,M_\\oplus`) at :math:`5.2\\,\\mathrm{AU}` has
    :math:`R_H \\approx 0.355\\,\\mathrm{AU}`.

    Parameters
    ----------
    a_au:
        Planetary semi-major axis :math:`a > 0` [AU].
    m_planet_mearth:
        Planet mass :math:`m_p > 0` [:math:`M_\\oplus`].
    m_star_msun:
        Host stellar mass :math:`M_* > 0` [:math:`M_\\odot`], default ``1.0``.

    Returns
    -------
    float
        Hill radius :math:`R_H` [AU].
    """
    a = _validate_positive(a_au, "a_au")
    m_planet = _validate_positive(m_planet_mearth, "m_planet_mearth")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    mass_ratio = (m_planet * MEARTH_OVER_MSUN) / (3.0 * m_star)
    return a * math.pow(mass_ratio, 1.0 / 3.0)


def water_snow_line_au(
    l_star_lsun: float,
    *,
    t_ice_k: float = DEFAULT_WATER_ICE_TEMP_K,
) -> float:
    """Optically thin radiative equilibrium water snow-line radius in AU (Hayashi 1981).

    .. math::
        R_{\\mathrm{snow}} = 2.7\\,\\mathrm{AU}
        \\left(\\frac{L_*}{L_\\odot}\\right)^{1/2}
        \\left(\\frac{170\\,\\mathrm{K}}{T_{\\mathrm{ice}}}\\right)^2.

    Parameters
    ----------
    l_star_lsun:
        Host stellar bolometric luminosity :math:`L_* > 0` [:math:`L_\\odot`].
    t_ice_k:
        Water-ice condensation temperature :math:`T_{\\mathrm{ice}} > 0` [K]
        (default ``170.0`` K from Hayashi 1981).

    Returns
    -------
    float
        Water snow-line radius :math:`R_{\\mathrm{snow}}` [AU].
    """
    l_star = _validate_positive(l_star_lsun, "l_star_lsun")
    t_ice = _validate_positive(t_ice_k, "t_ice_k")
    temp_ratio = DEFAULT_WATER_ICE_TEMP_K / t_ice
    return HAYASHI_SNOW_LINE_1LSUN_AU * math.sqrt(l_star) * math.pow(temp_ratio, 2.0)


# ---------------------------------------------------------------------------
# Dust aerodynamic coupling & viscous disk evolution
# ---------------------------------------------------------------------------


def epstein_stokes_number(
    grain_radius_cm: float,
    grain_density_g_cm3: float,
    sigma_gas_g_cm2: float,
) -> float:
    """Midplane Epstein-regime dust Stokes number (Birnstiel et al. 2012).

    Valid when the dust grain radius :math:`a` is smaller than :math:`9/4` of
    the gas mean free path (the Epstein drag regime at the disk midplane):

    .. math::
        \\mathrm{St} = \\frac{\\pi \\rho_s a}{2 \\Sigma_{\\mathrm{gas}}}.

    Parameters
    ----------
    grain_radius_cm:
        Spherical dust grain radius :math:`a > 0` [cm].
    grain_density_g_cm3:
        Internal material density of the dust grain :math:`\\rho_s > 0` [g cm^-3].
    sigma_gas_g_cm2:
        Disk gas surface density :math:`\\Sigma_{\\mathrm{gas}} > 0` [g cm^-2].

    Returns
    -------
    float
        Dimensionless midplane Stokes number :math:`\\mathrm{St}`.
    """
    a_cm = _validate_positive(grain_radius_cm, "grain_radius_cm")
    rho_s = _validate_positive(grain_density_g_cm3, "grain_density_g_cm3")
    sigma_gas = _validate_positive(sigma_gas_g_cm2, "sigma_gas_g_cm2")
    return (math.pi * rho_s * a_cm) / (2.0 * sigma_gas)


def viscous_timescale_myr(
    r_au: float,
    h_over_r: float,
    alpha_visc: float,
    m_star_msun: float = 1.0,
) -> float:
    """Shakura-Sunyaev :math:`\\alpha`-disk viscous evolution timescale in Myr.

    With kinematic viscosity :math:`\\nu = \\alpha c_s H = \\alpha (H/r)^2 r^2 \\Omega_K`
    (Shakura & Sunyaev 1973; Armitage 2010):

    .. math::
        t_\\nu = \\frac{r^2}{\\nu} = \\frac{1}{\\alpha (H/r)^2 \\Omega_K}.

    Parameters
    ----------
    r_au:
        Disk radius :math:`r > 0` [AU].
    h_over_r:
        Dimensionless disk aspect ratio :math:`H/r > 0`.
    alpha_visc:
        Shakura-Sunyaev dimensionless viscosity parameter :math:`\\alpha > 0`.
    m_star_msun:
        Host stellar mass :math:`M_* > 0` [:math:`M_\\odot`], default ``1.0``.

    Returns
    -------
    float
        Viscous timescale :math:`t_\\nu` [Myr].
    """
    r = _validate_positive(r_au, "r_au")
    h_r = _validate_positive(h_over_r, "h_over_r")
    alpha = _validate_positive(alpha_visc, "alpha_visc")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    omega = keplerian_omega_rad_s(r, m_star)
    return 1.0 / (alpha * (h_r * h_r) * omega * MYR_S)
