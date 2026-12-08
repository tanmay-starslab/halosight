"""Pure-Python exoplanet transit, transmission spectroscopy, and habitability utilities.

Zero-dependency, offline utilities for computing geometric transit depths,
planetary surface gravity, isothermal atmospheric scale heights, first-order
transmission spectroscopy modulation signals, radiative equilibrium temperatures,
and circular transit durations without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU
2012/2015 nominal astronomical constants.

References
----------
- Seager, S., & Sasselov, D. D. (2000), ApJ, 537, 916
  (theoretical transmission spectra during extrasolar giant planet transits).
- Seager, S., & Mallén-Ornelas, G. (2003), ApJ, 585, 1038
  (analytic circular transit duration and light-curve geometry).
- Winn, J. N. (2010), in *Exoplanets*, ed. S. Seager (Univ. of Arizona Press),
  pp. 55-77 (exoplanet transits and occultations).
- Kempton, E. M.-R., Bean, J. L., Louie, D. R., et al. (2018), PASP, 130,
  114401 (Transmission Spectroscopy Metric scaling).
- Prša, A., Harmanec, P., Torres, G., et al. (2016), AJ, 152, 41
  (IAU 2015 Resolution B3 nominal solar and planetary conversion constants).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AMU_KG",
    "AU_KM",
    "G_EARTH_M_S2",
    "HOURS_PER_DAY",
    "KB_J_K",
    "R_EARTH_KM",
    "R_JUPITER_REARTH",
    "R_SUN_KM",
    "atmospheric_scale_height_km",
    "equilibrium_temperature_k",
    "surface_gravity_m_s2",
    "transit_depth_ppm",
    "transit_duration_hours",
    "transmission_signal_ppm",
]

#: Exact Boltzmann constant [J K^-1] (SI 2019 / CODATA 2018).
KB_J_K: float = 1.380_649e-23

#: Atomic mass constant m_u [kg] (CODATA 2018).
AMU_KG: float = 1.660_539_066_60e-27

#: Standard Earth surface gravity g_0 [m s^-2] (exact CGPM definition).
G_EARTH_M_S2: float = 9.806_65

#: Nominal equatorial Earth radius [km] (IAU 2015 Resolution B3).
R_EARTH_KM: float = 6_378.1

#: Nominal solar radius [km] (IAU 2015 Resolution B3).
R_SUN_KM: float = 695_700.0

#: Nominal equatorial Jupiter radius in Earth radii (71,492 km / 6,378.1 km, IAU 2015).
R_JUPITER_REARTH: float = 71_492.0 / R_EARTH_KM

#: Exact astronomical unit [km] (IAU 2012 Resolution B2).
AU_KM: float = 149_597_870.7

#: Hours per standard Julian day [hr d^-1].
HOURS_PER_DAY: float = 24.0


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


def transit_depth_ppm(r_planet_rearth: float, r_star_rsun: float) -> float:
    """Geometric exoplanet transit depth in parts per million (ppm).

    Computes the fractional stellar flux decrement during full transit
    neglecting limb darkening:

    .. math::
        \\delta = \\left(\\frac{R_p}{R_*}\\right)^2 \\times 10^6 \\quad [\\mathrm{ppm}].

    For an Earth-radius planet transiting a Sun-radius star,
    :math:`\\delta \\approx 84.05\\,\\mathrm{ppm}`; for Jupiter transiting the
    Sun, :math:`\\delta \\approx 10{,}560\\,\\mathrm{ppm}`.

    Parameters
    ----------
    r_planet_rearth : float
        Planetary radius in nominal equatorial Earth radii (:math:`> 0`).
    r_star_rsun : float
        Host stellar radius in nominal solar radii (:math:`> 0`).

    Returns
    -------
    float
        Geometric transit depth in parts per million (ppm).
    """
    r_p = _validate_positive(r_planet_rearth, "r_planet_rearth")
    r_s = _validate_positive(r_star_rsun, "r_star_rsun")
    ratio = (r_p * R_EARTH_KM) / (r_s * R_SUN_KM)
    return (ratio * ratio) * 1.0e6


def surface_gravity_m_s2(m_planet_mearth: float, r_planet_rearth: float) -> float:
    """Planetary surface gravity in :math:`\\mathrm{m\\,s^{-2}}`.

    Scales standard Earth surface gravity :math:`g_\\oplus = 9.80665\\,\\mathrm{m\\,s^{-2}}`
    by planetary mass and radius:

    .. math::
        g = g_\\oplus \\frac{M_p / M_\\oplus}{(R_p / R_\\oplus)^2}.

    Parameters
    ----------
    m_planet_mearth : float
        Planetary mass in Earth masses (:math:`> 0`).
    r_planet_rearth : float
        Planetary radius in Earth radii (:math:`> 0`).

    Returns
    -------
    float
        Surface gravitational acceleration in :math:`\\mathrm{m\\,s^{-2}}`.
    """
    m_p = _validate_positive(m_planet_mearth, "m_planet_mearth")
    r_p = _validate_positive(r_planet_rearth, "r_planet_rearth")
    return G_EARTH_M_S2 * (m_p / (r_p * r_p))


def atmospheric_scale_height_km(
    temp_k: float,
    mean_mol_weight_amu: float,
    g_m_s2: float,
) -> float:
    """Isothermal hydrostatic atmospheric scale height in kilometers.

    Computes

    .. math::
        H = \\frac{k_B T}{\\mu m_u g} \\times 10^{-3} \\quad [\\mathrm{km}],

    where :math:`k_B` is the Boltzmann constant, :math:`\\mu` is the mean
    molecular weight in atomic mass units (e.g. :math:`\\mu \\approx 2.3` for
    a solar-composition :math:`\\mathrm{H_2/He}` atmosphere and
    :math:`\\mu \\approx 28.97` for dry Earth air), :math:`m_u` is the atomic
    mass constant, and :math:`g` is the surface gravity.

    Parameters
    ----------
    temp_k : float
        Atmospheric temperature in Kelvin (:math:`\\ge 0`).
    mean_mol_weight_amu : float
        Mean molecular weight :math:`\\mu` in atomic mass units (:math:`> 0`).
    g_m_s2 : float
        Surface gravitational acceleration in :math:`\\mathrm{m\\,s^{-2}}`
        (:math:`> 0`).

    Returns
    -------
    float
        Atmospheric pressure scale height in km.
    """
    temp = _validate_non_negative(temp_k, "temp_k")
    mu = _validate_positive(mean_mol_weight_amu, "mean_mol_weight_amu")
    g_val = _validate_positive(g_m_s2, "g_m_s2")
    if temp == 0.0:
        return 0.0
    scale_height_m = (KB_J_K * temp) / (mu * AMU_KG * g_val)
    return scale_height_m * 1.0e-3


def transmission_signal_ppm(
    r_planet_rearth: float,
    r_star_rsun: float,
    scale_height_km: float,
    *,
    n_scale_heights: float = 2.0,
) -> float:
    """First-order atmospheric transmission spectroscopy signal in ppm.

    Computes the transit-depth modulation produced by an opaque atmospheric
    annulus of thickness :math:`N_H H` (Seager & Sasselov 2000; Kempton et al.
    2018):

    .. math::
        \\Delta\\delta \\approx \\frac{2 R_p (N_H H)}{R_*^2} \\times 10^6
        \\quad [\\mathrm{ppm}].

    Parameters
    ----------
    r_planet_rearth : float
        Planetary radius in Earth radii (:math:`> 0`).
    r_star_rsun : float
        Host stellar radius in solar radii (:math:`> 0`).
    scale_height_km : float
        Atmospheric scale height :math:`H` in km (:math:`\\ge 0`).
    n_scale_heights : float, optional
        Number of scale heights spanned by the spectral feature
        (:math:`\\ge 0`). Default is ``2.0``.

    Returns
    -------
    float
        Expected transmission spectroscopy transit-depth modulation in ppm.
    """
    r_p = _validate_positive(r_planet_rearth, "r_planet_rearth")
    r_s = _validate_positive(r_star_rsun, "r_star_rsun")
    h_km = _validate_non_negative(scale_height_km, "scale_height_km")
    n_h = _validate_non_negative(n_scale_heights, "n_scale_heights")
    if h_km == 0.0 or n_h == 0.0:
        return 0.0
    r_p_km = r_p * R_EARTH_KM
    r_s_km = r_s * R_SUN_KM
    return ((2.0 * r_p_km * (n_h * h_km)) / (r_s_km * r_s_km)) * 1.0e6


def equilibrium_temperature_k(
    t_star_k: float,
    r_star_rsun: float,
    a_au: float,
    *,
    bond_albedo: float = 0.3,
    redistribution_f: float = 0.25,
) -> float:
    """Planetary radiative equilibrium temperature in Kelvin.

    Computes the blackbody equilibrium temperature for a planet at orbital
    semi-major axis :math:`a` around a star of effective temperature
    :math:`T_*` and radius :math:`R_*`:

    .. math::
        T_{\\mathrm{eq}} = T_* \\sqrt{\\frac{R_*}{a}}
        \\,[f (1 - A_B)]^{1/4}.

    Standard heat-redistribution conventions in this parameterization:

    - ``redistribution_f = 0.25``: uniform global (:math:`4\\pi`) redistribution
      (gives :math:`T_{\\mathrm{eq}} \\approx 255\\,\\mathrm{K}` for Earth at
      :math:`A_B = 0.3`).
    - ``redistribution_f = 0.5``: uniform dayside (:math:`2\\pi`) redistribution.
    - ``redistribution_f = 2/3``: instant local re-radiation with zero
      advection.
    - ``redistribution_f = 1.0``: substellar point equilibrium temperature.

    Parameters
    ----------
    t_star_k : float
        Host stellar effective temperature in Kelvin (:math:`> 0`).
    r_star_rsun : float
        Host stellar radius in solar radii (:math:`> 0`).
    a_au : float
        Orbital semi-major axis in astronomical units (:math:`> 0`).
    bond_albedo : float, optional
        Planetary Bond albedo :math:`A_B \\in [0, 1]`. Default is ``0.3``.
    redistribution_f : float, optional
        Heat redistribution factor :math:`f \\in (0, 1]`. Default is ``0.25``.

    Returns
    -------
    float
        Planetary radiative equilibrium temperature in Kelvin.
    """
    t_star = _validate_positive(t_star_k, "t_star_k")
    r_s = _validate_positive(r_star_rsun, "r_star_rsun")
    a_val = _validate_positive(a_au, "a_au")
    albedo = _require_finite_float(bond_albedo, "bond_albedo")
    if albedo < 0.0 or albedo > 1.0:
        raise ValueError(f"bond_albedo must be in [0, 1], got {bond_albedo!r}")
    f_val = _require_finite_float(redistribution_f, "redistribution_f")
    if f_val <= 0.0 or f_val > 1.0:
        raise ValueError(f"redistribution_f must be in (0, 1], got {redistribution_f!r}")

    if albedo == 1.0:
        return 0.0

    r_star_km = r_s * R_SUN_KM
    a_km = a_val * AU_KM
    return t_star * math.sqrt(r_star_km / a_km) * math.pow(f_val * (1.0 - albedo), 0.25)


def transit_duration_hours(
    period_days: float,
    r_star_rsun: float,
    r_planet_rearth: float,
    a_au: float,
    *,
    impact_b: float = 0.0,
) -> float:
    """Total circular transit duration :math:`T_{14}` in hours.

    Computes the exact first-to-fourth contact transit duration for a circular
    orbit (Seager & Mallén-Ornelas 2003; Winn 2010, Eq. 14):

    .. math::
        T_{14} = \\frac{P}{\\pi}
        \\arcsin\\!\\left(
            \\frac{\\sqrt{(R_* + R_p)^2 - (b R_*)^2}}{a \\sin i}
        \\right),
        \\qquad \\cos i = \\frac{b R_*}{a},

    where :math:`a \\sin i = \\sqrt{a^2 - (b R_*)^2}`, converted from days to
    hours. When :math:`b \\ge 1 + R_p / R_*` (external tangency or
    non-transiting impact parameter), returns ``0.0``.

    Parameters
    ----------
    period_days : float
        Orbital period in days (:math:`> 0`).
    r_star_rsun : float
        Host stellar radius in solar radii (:math:`> 0`).
    r_planet_rearth : float
        Planetary radius in Earth radii (:math:`> 0`).
    a_au : float
        Orbital semi-major axis in astronomical units (:math:`> 0`). Must
        exceed :math:`R_* + R_p`.
    impact_b : float, optional
        Dimensionless transit impact parameter :math:`b \\ge 0`. Default is
        ``0.0`` (central equatorial transit).

    Returns
    -------
    float
        Total transit duration :math:`T_{14}` in hours (:math:`\\ge 0`).
    """
    period = _validate_positive(period_days, "period_days")
    r_s = _validate_positive(r_star_rsun, "r_star_rsun")
    r_p = _validate_positive(r_planet_rearth, "r_planet_rearth")
    a_val = _validate_positive(a_au, "a_au")
    b_val = _validate_non_negative(impact_b, "impact_b")

    r_star_km = r_s * R_SUN_KM
    r_planet_km = r_p * R_EARTH_KM
    a_km = a_val * AU_KM
    sum_radii_km = r_star_km + r_planet_km

    if a_km <= sum_radii_km:
        raise ValueError(
            "a_au must exceed the sum of stellar and planetary radii "
            f"(a={a_km:.3e} km <= R_* + R_p={sum_radii_km:.3e} km)"
        )

    b_r_star_km = b_val * r_star_km
    if b_r_star_km >= sum_radii_km:
        return 0.0

    # Use (sum - b*R_*) * (sum + b*R_*) to preserve precision near the grazing limit,
    # and include a * sin(i) = sqrt(a^2 - (b * R_*)^2) for exact noncentral geometry.
    chord_half_km = math.sqrt((sum_radii_km - b_r_star_km) * (sum_radii_km + b_r_star_km))
    a_sin_i_km = math.sqrt((a_km - b_r_star_km) * (a_km + b_r_star_km))
    sin_half_angle = chord_half_km / a_sin_i_km
    return ((period * HOURS_PER_DAY) / math.pi) * math.asin(sin_half_angle)
