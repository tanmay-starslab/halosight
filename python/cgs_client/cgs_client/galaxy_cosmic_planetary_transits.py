"""Pure-Python exoplanet transit geometry, transmission spectroscopy, and atmospheric escape.

Zero-dependency, offline utilities for modeling transiting exoplanetary systems,
JWST transmission spectroscopy observability, and XUV-driven hydrodynamic /
thermal atmospheric escape:

- Geometric transit depth :math:`\\delta = (R_p / R_\\star)^2` and circular or
  eccentric geometric transit probability
  :math:`P_{\\mathrm{tr}} = \\frac{R_\\star + R_p}{a} \\frac{1 + e \\sin\\omega}{1 - e^2}`
  (Winn 2010).
- Total (:math:`T_{14}`) and full (:math:`T_{23}`) transit durations for
  non-grazing and grazing geometries (Winn 2010, Eqs. 14–15), plus the
  transit-inferred mean stellar density
  :math:`\\rho_\\star = \\frac{3\\pi}{G P^2} (a / R_\\star)^3`
  (Seager & Mallén-Ornelas 2003).
- Radiative equilibrium temperature
  :math:`T_{\\mathrm{eq}} = T_\\star \\sqrt{R_\\star / a}\\,[f (1 - A_B)]^{1/4}`,
  isothermal atmospheric pressure scale height
  :math:`H = k_B T_{\\mathrm{eq}} / (\\mu m_u g)`, first-order transmission
  spectroscopy amplitude :math:`\\Delta\\delta = 2 N_H R_p H / R_\\star^2`,
  and the JWST Transmission Spectroscopy Metric (TSM; Kempton et al. 2018).
- Energy-limited XUV photoevaporative mass-loss rate
  :math:`\\dot{M} = \\eta \\pi R_p^3 F_{\\mathrm{XUV}} / (G M_p K_{\\mathrm{tide}})`
  (Erkaev et al. 2007; Owen & Wu 2017) and the thermal Jeans escape parameter
  :math:`\\lambda_J = G M_p \\mu m_u / (k_B T_{\\mathrm{exo}} R_p)`.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU
2012/2015 nominal astronomical definitions.

References
----------
- Seager, S., & Mallén-Ornelas, G. (2003), ApJ, 585, 1038 (unique solution of
  planet and star parameters from an extrasolar planet transit light curve;
  mean stellar density from :math:`P` and :math:`a / R_\\star`).
- Erkaev, N. V., Kulikov, Yu. N., Lammer, H., Selsis, F., Langmayr, D.,
  Jaritz, G. F., & Biernat, H. K. (2007), A&A, 472, 329 (Roche-lobe tidal
  correction factor :math:`K_{\\mathrm{tide}}` in energy-limited escape).
- Winn, J. N. (2010), in *Exoplanets*, ed. S. Seager (Univ. of Arizona Press),
  pp. 55–77, arXiv:1001.2010 (transits and occultations; Eqs. 9, 14–15, 30).
- Owen, J. E., & Wu, Y. (2017), ApJ, 847, 29 (the evaporation valley in the
  Kepler planets; energy-limited photoevaporation scaling).
- Kempton, E. M.-R., Bean, J. L., Louie, D. R., et al. (2018), PASP, 130,
  114401 (a framework for prioritizing the TESS planetary candidates most
  amenable to atmospheric characterization; TSM Eq. 1 and Table 1).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AMU_G",
    "AMU_KG",
    "AU_CM",
    "DAY_S",
    "GM_EARTH_CGS",
    "GM_EARTH_SI",
    "G_CGS",
    "G_SI",
    "HOUR_S",
    "KB_CGS",
    "KB_SI",
    "MEARTH_G",
    "REARTH_CM",
    "REARTH_KM",
    "REARTH_M",
    "RSUN_CM",
    "RSUN_KM",
    "TransitSystemSummary",
    "atmosphere_scale_height_km",
    "energy_limited_mass_loss_g_s",
    "evaluate_transit_system",
    "jeans_escape_parameter",
    "kempton18_tsm",
    "planet_equilibrium_temp_k",
    "transit_depth",
    "transit_durations_hours",
    "transit_probability",
    "transit_stellar_density_g_cm3",
    "transmission_signal_ppm",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Newtonian gravitational constant [m^3 kg^-1 s^-2] (CODATA 2018).
G_SI: float = 6.674_30e-11

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
KB_CGS: float = 1.380_649e-16

#: Boltzmann constant [J K^-1] (SI 2019 exact).
KB_SI: float = 1.380_649e-23

#: Unified atomic mass unit [g] (CODATA 2018).
AMU_G: float = 1.660_539_066_60e-24

#: Unified atomic mass unit [kg] (CODATA 2018).
AMU_KG: float = 1.660_539_066_60e-27

#: Nominal solar radius [cm] (IAU 2015 Resolution B3).
RSUN_CM: float = 6.957e10

#: Nominal solar radius [km] (IAU 2015 Resolution B3).
RSUN_KM: float = 6.957e5

#: Nominal equatorial Earth radius [cm] (IAU 2015 Resolution B3).
REARTH_CM: float = 6.378_1e8

#: Nominal equatorial Earth radius [km] (IAU 2015 Resolution B3).
REARTH_KM: float = 6.378_1e3

#: Nominal equatorial Earth radius [m] (IAU 2015 Resolution B3).
REARTH_M: float = 6.378_1e6

#: Nominal terrestrial mass parameter (GM)_earth^N [cm^3 s^-2] (IAU 2015 Res. B3).
GM_EARTH_CGS: float = 3.986_004e20

#: Nominal terrestrial mass parameter (GM)_earth^N [m^3 s^-2] (IAU 2015 Res. B3).
GM_EARTH_SI: float = 3.986_004e14

#: Nominal Earth mass [g] derived from (GM)_earth^N / G.
MEARTH_G: float = GM_EARTH_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Seconds per day [s].
DAY_S: float = 86_400.0

#: Seconds per hour [s].
HOUR_S: float = 3_600.0


def _validate_finite(name: str, value: float) -> float:
    """Validate that a numeric input is finite and return it as float."""
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return val


def _validate_positive(name: str, value: float) -> float:
    """Validate that a numeric input is finite and strictly positive."""
    val = _validate_finite(name, value)
    if val <= 0.0:
        raise ValueError(f"{name} must be > 0, got {value!r}")
    return val


def _validate_nonnegative(name: str, value: float) -> float:
    """Validate that a numeric input is finite and non-negative."""
    val = _validate_finite(name, value)
    if val < 0.0:
        raise ValueError(f"{name} must be >= 0, got {value!r}")
    return val


def transit_depth(r_p_rearth: float, r_star_rsun: float) -> float:
    """Compute the geometric transit depth :math:`\\delta = (R_p / R_\\star)^2`.

    Parameters
    ----------
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.

    Returns
    -------
    float
        Dimensionless geometric transit depth :math:`(R_p / R_\\star)^2`.
    """
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    radius_ratio = (rp * REARTH_CM) / (rstar * RSUN_CM)
    return radius_ratio * radius_ratio


def transit_probability(
    r_star_rsun: float,
    a_au: float,
    *,
    r_p_rearth: float = 0.0,
    ecc: float = 0.0,
    omega_rad: float = 0.0,
) -> float:
    """Compute the geometric transit probability for circular or eccentric orbits.

    Follows Winn (2010), Eq. 9:

    .. math::

        P_{\\mathrm{tr}} = \\frac{R_\\star + R_p}{a}
        \\frac{1 + e \\sin\\omega}{1 - e^2}

    clamped to :math:`\\le 1.0` when the orbital separation at inferior
    conjunction is smaller than :math:`R_\\star + R_p`.

    Parameters
    ----------
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    a_au : float
        Orbital semi-major axis in AU. Must be > 0.
    r_p_rearth : float, optional
        Planet radius in Earth radii (:math:`R_\\oplus`). Default is 0.0
        (point-planet limit). Must be >= 0.
    ecc : float, optional
        Orbital eccentricity :math:`e \\in [0, 1)`. Default is 0.0.
    omega_rad : float, optional
        Argument of periastron :math:`\\omega` in radians. Default is 0.0.

    Returns
    -------
    float
        Geometric transit probability in :math:`(0, 1]`.
    """
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    a = _validate_positive("a_au", a_au)
    rp = _validate_nonnegative("r_p_rearth", r_p_rearth)
    e = _validate_finite("ecc", ecc)
    if e < 0.0 or e >= 1.0:
        raise ValueError(f"ecc must satisfy 0 <= ecc < 1, got {ecc!r}")
    omega = _validate_finite("omega_rad", omega_rad)

    r_sum_cm = rstar * RSUN_CM + rp * REARTH_CM
    a_cm = a * AU_CM
    ecc_factor = (1.0 + e * math.sin(omega)) / (1.0 - e * e)
    prob = (r_sum_cm / a_cm) * ecc_factor
    return min(1.0, prob)


def transit_durations_hours(
    period_days: float,
    r_star_rsun: float,
    a_au: float,
    r_p_rearth: float,
    impact_param: float,
) -> tuple[float, float]:
    """Compute total (:math:`T_{14}`) and full (:math:`T_{23}`) transit durations.

    Follows Winn (2010), Eqs. 14–15 for a circular orbit:

    .. math::

        T_{14} = \\frac{P}{\\pi} \\arcsin\\!\\left(
            \\frac{R_\\star}{a} \\frac{\\sqrt{(1 + k)^2 - b^2}}{\\sin i}
        \\right), \\qquad
        T_{23} = \\frac{P}{\\pi} \\arcsin\\!\\left(
            \\frac{R_\\star}{a} \\frac{\\sqrt{(1 - k)^2 - b^2}}{\\sin i}
        \\right)

    where :math:`k = R_p / R_\\star` and
    :math:`\\cos i = b / (a / R_\\star)`.

    For grazing transits (:math:`|1 - k| \\le b < 1 + k`), :math:`T_{14} > 0`
    and :math:`T_{23} = 0.0`. For non-transiting geometries
    (:math:`b \\ge 1 + k`), both durations are ``0.0``.

    Parameters
    ----------
    period_days : float
        Orbital period in days. Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    a_au : float
        Orbital semi-major axis in AU. Must be > 0.
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    impact_param : float
        Sky-projected impact parameter :math:`b = (a / R_\\star) \\cos i`.
        Must satisfy :math:`0 \\le b \\le a / R_\\star`.

    Returns
    -------
    tuple[float, float]
        ``(t14_hours, t23_hours)`` in hours.
    """
    period = _validate_positive("period_days", period_days)
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    a = _validate_positive("a_au", a_au)
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    b = _validate_nonnegative("impact_param", impact_param)

    k = (rp * REARTH_CM) / (rstar * RSUN_CM)
    a_over_rstar = (a * AU_CM) / (rstar * RSUN_CM)

    if a_over_rstar <= 1.0 + k:
        raise ValueError(
            "Orbit must lie outside the host star: require a / R_star > 1 + R_p / R_star, "
            f"got a/R_star={a_over_rstar:.6g}, 1+k={1.0 + k:.6g}"
        )
    if b > a_over_rstar:
        raise ValueError(
            f"impact_param cannot exceed a / R_star ({a_over_rstar:.6g}), got {impact_param!r}"
        )

    if b >= 1.0 + k:
        return (0.0, 0.0)

    cos_i = b / a_over_rstar
    sin_i = math.sqrt(max(0.0, 1.0 - cos_i * cos_i))
    denom = a_over_rstar * sin_i
    prefactor_hr = (period * 24.0) / math.pi

    arg14 = math.sqrt((1.0 + k) * (1.0 + k) - b * b) / denom
    t14_hr = prefactor_hr * math.asin(min(1.0, arg14))

    inner_sq = (1.0 - k) * (1.0 - k) - b * b
    if inner_sq <= 0.0:
        t23_hr = 0.0
    else:
        arg23 = math.sqrt(inner_sq) / denom
        t23_hr = prefactor_hr * math.asin(min(1.0, arg23))

    return (t14_hr, t23_hr)


def transit_stellar_density_g_cm3(period_days: float, a_over_rstar: float) -> float:
    """Compute mean stellar density from transit observables.

    Follows Seager & Mallén-Ornelas (2003), Eq. 19 (and Winn 2010, Eq. 30) in
    the :math:`M_p \\ll M_\\star` circular-orbit limit:

    .. math::

        \\rho_\\star = \\frac{3\\pi}{G P^2} \\left(\\frac{a}{R_\\star}\\right)^3

    Parameters
    ----------
    period_days : float
        Orbital period in days. Must be > 0.
    a_over_rstar : float
        Scaled semi-major axis :math:`a / R_\\star`. Must be > 0.

    Returns
    -------
    float
        Mean stellar density in :math:`\\mathrm{g\\,cm^{-3}}`.
    """
    period = _validate_positive("period_days", period_days)
    a_rstar = _validate_positive("a_over_rstar", a_over_rstar)
    p_s = period * DAY_S
    return (3.0 * math.pi / (G_CGS * p_s * p_s)) * (a_rstar * a_rstar * a_rstar)


def planet_equilibrium_temp_k(
    t_star_k: float,
    r_star_rsun: float,
    a_au: float,
    *,
    bond_albedo: float = 0.0,
    redist_factor: float = 0.25,
) -> float:
    """Compute the planetary radiative equilibrium temperature.

    .. math::

        T_{\\mathrm{eq}} = T_\\star \\sqrt{\\frac{R_\\star}{a}}
        \\left[f (1 - A_B)\\right]^{1/4}

    where :math:`f = 0.25` corresponds to full planet-wide heat redistribution,
    :math:`f = 0.5` to uniform dayside reradiation, and :math:`f = 2/3` to
    instantaneous local reradiation without redistribution.

    Parameters
    ----------
    t_star_k : float
        Host star effective temperature in K. Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    a_au : float
        Orbital semi-major axis in AU. Must be > 0.
    bond_albedo : float, optional
        Planetary Bond albedo :math:`A_B \\in [0, 1]`. Default is 0.0.
    redist_factor : float, optional
        Heat redistribution factor :math:`f \\in (0, 1]`. Default is 0.25.

    Returns
    -------
    float
        Equilibrium temperature in K.
    """
    t_star = _validate_positive("t_star_k", t_star_k)
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    a = _validate_positive("a_au", a_au)
    albedo = _validate_finite("bond_albedo", bond_albedo)
    if albedo < 0.0 or albedo > 1.0:
        raise ValueError(f"bond_albedo must satisfy 0 <= bond_albedo <= 1, got {bond_albedo!r}")
    f_red = _validate_finite("redist_factor", redist_factor)
    if f_red <= 0.0 or f_red > 1.0:
        raise ValueError(f"redist_factor must satisfy 0 < redist_factor <= 1, got {redist_factor!r}")

    rstar_over_a = (rstar * RSUN_CM) / (a * AU_CM)
    return t_star * math.sqrt(rstar_over_a) * math.pow(f_red * (1.0 - albedo), 0.25)


def atmosphere_scale_height_km(
    t_eq_k: float,
    g_planet_m_s2: float,
    *,
    mu_amu: float = 2.3,
) -> float:
    """Compute the isothermal atmospheric pressure scale height in km.

    .. math::

        H = \\frac{k_B T_{\\mathrm{eq}}}{\\mu m_u g}

    Parameters
    ----------
    t_eq_k : float
        Atmospheric temperature in K. Must be > 0.
    g_planet_m_s2 : float
        Planetary surface gravity in :math:`\\mathrm{m\\,s^{-2}}`. Must be > 0.
    mu_amu : float, optional
        Mean molecular weight in unified atomic mass units (u). Default is 2.3
        (solar-composition :math:`\\mathrm{H_2/He}` atmosphere). Must be > 0.

    Returns
    -------
    float
        Atmospheric pressure scale height in km.
    """
    t_eq = _validate_positive("t_eq_k", t_eq_k)
    g = _validate_positive("g_planet_m_s2", g_planet_m_s2)
    mu = _validate_positive("mu_amu", mu_amu)
    h_m = (KB_SI * t_eq) / (mu * AMU_KG * g)
    return h_m / 1.0e3


def transmission_signal_ppm(
    r_p_rearth: float,
    r_star_rsun: float,
    scale_height_km: float,
    *,
    n_scale_heights: float = 2.0,
) -> float:
    """Compute the first-order transmission spectroscopy signal amplitude in ppm.

    .. math::

        \\Delta\\delta = \\frac{2 N_H R_p H}{R_\\star^2} \\times 10^6

    Parameters
    ----------
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    scale_height_km : float
        Atmospheric pressure scale height in km. Must be > 0.
    n_scale_heights : float, optional
        Number of scale heights spanned by a spectral feature (:math:`N_H`).
        Default is 2.0. Must be > 0.

    Returns
    -------
    float
        Transmission spectroscopy feature amplitude in parts per million (ppm).
    """
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    h_km = _validate_positive("scale_height_km", scale_height_km)
    n_h = _validate_positive("n_scale_heights", n_scale_heights)

    rp_km = rp * REARTH_KM
    rstar_km = rstar * RSUN_KM
    delta_frac = (2.0 * n_h * rp_km * h_km) / (rstar_km * rstar_km)
    return delta_frac * 1.0e6


def _kempton18_scale_factor(r_p_rearth: float) -> float:
    """Return the Kempton et al. (2018) Table 1 TSM scale factor."""
    if r_p_rearth < 1.5:
        return 0.190
    if r_p_rearth < 2.75:
        return 1.26
    if r_p_rearth < 4.0:
        return 1.28
    return 1.15


def kempton18_tsm(
    r_p_rearth: float,
    m_p_mearth: float,
    t_eq_k: float,
    r_star_rsun: float,
    j_mag: float,
) -> float:
    """Compute the JWST Transmission Spectroscopy Metric (Kempton et al. 2018).

    Follows Kempton et al. (2018), PASP, 130, 114401, Eq. 1 and Table 1:

    .. math::

        \\mathrm{TSM} = S(R_p) \\times
        \\frac{R_p^3 T_{\\mathrm{eq}}}{M_p R_\\star^2} \\times 10^{-m_J / 5}

    with radius-dependent scale factor :math:`S(R_p)`:

    - :math:`R_p < 1.5\\,R_\\oplus`: ``0.190`` (terrestrial)
    - :math:`1.5 \\le R_p < 2.75\\,R_\\oplus`: ``1.26`` (small sub-Neptune)
    - :math:`2.75 \\le R_p < 4.0\\,R_\\oplus`: ``1.28`` (large sub-Neptune)
    - :math:`R_p \\ge 4.0\\,R_\\oplus`: ``1.15`` (sub-Jovian / giant; Table 1
      calibrates :math:`4.0 \\le R_p < 10\\,R_\\oplus` and standard target-list
      usage extends ``1.15`` to giant planets)

    Parameters
    ----------
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    m_p_mearth : float
        Planet mass in Earth masses (:math:`M_\\oplus`). Must be > 0.
    t_eq_k : float
        Planetary equilibrium temperature in K. Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    j_mag : float
        Host star apparent :math:`J`-band magnitude. Must be finite.

    Returns
    -------
    float
        Dimensionless Transmission Spectroscopy Metric (TSM).
    """
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    mp = _validate_positive("m_p_mearth", m_p_mearth)
    t_eq = _validate_positive("t_eq_k", t_eq_k)
    rstar = _validate_positive("r_star_rsun", r_star_rsun)
    jm = _validate_finite("j_mag", j_mag)

    scale = _kempton18_scale_factor(rp)
    flux_factor = math.pow(10.0, -jm / 5.0)
    return scale * ((rp * rp * rp * t_eq) / (mp * rstar * rstar)) * flux_factor


def energy_limited_mass_loss_g_s(
    f_xuv_cgs: float,
    r_p_rearth: float,
    m_p_mearth: float,
    *,
    efficiency: float = 0.15,
    k_tide: float = 1.0,
) -> float:
    """Compute the energy-limited XUV photoevaporative mass-loss rate.

    Follows Erkaev et al. (2007) and Owen & Wu (2017):

    .. math::

        \\dot{M} = \\frac{\\eta \\pi R_p^3 F_{\\mathrm{XUV}}}{G M_p K_{\\mathrm{tide}}}

    Parameters
    ----------
    f_xuv_cgs : float
        Incident stellar XUV flux at the planet's orbit in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`. Must be >= 0.
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    m_p_mearth : float
        Planet mass in Earth masses (:math:`M_\\oplus`). Must be > 0.
    efficiency : float, optional
        Photoevaporation heating efficiency :math:`\\eta \\in (0, 1]`.
        Default is 0.15.
    k_tide : float, optional
        Erkaev et al. (2007) Roche-lobe tidal potential reduction factor
        :math:`K_{\\mathrm{tide}} \\in (0, 1]`. Default is 1.0 (no tidal
        enhancement).

    Returns
    -------
    float
        Mass-loss rate in :math:`\\mathrm{g\\,s^{-1}}`.
    """
    f_xuv = _validate_nonnegative("f_xuv_cgs", f_xuv_cgs)
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    mp = _validate_positive("m_p_mearth", m_p_mearth)
    eta = _validate_finite("efficiency", efficiency)
    if eta <= 0.0 or eta > 1.0:
        raise ValueError(f"efficiency must satisfy 0 < efficiency <= 1, got {efficiency!r}")
    kt = _validate_finite("k_tide", k_tide)
    if kt <= 0.0 or kt > 1.0:
        raise ValueError(f"k_tide must satisfy 0 < k_tide <= 1, got {k_tide!r}")

    rp_cm = rp * REARTH_CM
    gm_p_cgs = mp * GM_EARTH_CGS
    return (eta * math.pi * rp_cm * rp_cm * rp_cm * f_xuv) / (gm_p_cgs * kt)


def jeans_escape_parameter(
    m_p_mearth: float,
    r_p_rearth: float,
    t_exo_k: float,
    *,
    mu_amu: float = 1.0,
) -> float:
    """Compute the dimensionless Jeans atmospheric escape parameter.

    .. math::

        \\lambda_J = \\frac{G M_p \\mu m_u}{k_B T_{\\mathrm{exo}} R_p}

    Values :math:`\\lambda_J \\lesssim 2\\text{--}3` indicate hydrodynamic
    blow-off, whereas :math:`\\lambda_J \\gg 10` indicates a gravitationally
    bound exosphere with negligible thermal Jeans escape.

    Parameters
    ----------
    m_p_mearth : float
        Planet mass in Earth masses (:math:`M_\\oplus`). Must be > 0.
    r_p_rearth : float
        Exobase / planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    t_exo_k : float
        Exobase temperature in K. Must be > 0.
    mu_amu : float, optional
        Mean molecular weight of the escaping species in unified atomic mass
        units (u). Default is 1.0 (atomic hydrogen). Must be > 0.

    Returns
    -------
    float
        Dimensionless Jeans escape parameter :math:`\\lambda_J`.
    """
    mp = _validate_positive("m_p_mearth", m_p_mearth)
    rp = _validate_positive("r_p_rearth", r_p_rearth)
    t_exo = _validate_positive("t_exo_k", t_exo_k)
    mu = _validate_positive("mu_amu", mu_amu)

    gm_p_cgs = mp * GM_EARTH_CGS
    rp_cm = rp * REARTH_CM
    return (gm_p_cgs * mu * AMU_G) / (KB_CGS * t_exo * rp_cm)


@dataclass(frozen=True)
class TransitSystemSummary:
    """Frozen summary of a transiting exoplanet system's geometry and atmosphere."""

    transit_depth: float
    transit_depth_ppm: float
    transit_probability: float
    t14_hours: float
    t23_hours: float
    is_grazing: bool
    a_over_rstar: float
    stellar_density_g_cm3: float
    equilibrium_temp_k: float
    surface_gravity_m_s2: float
    scale_height_km: float
    transmission_signal_ppm: float
    tsm: float
    mass_loss_g_s: float
    jeans_lambda: float

    def to_dict(self) -> dict[str, Any]:
        """Return a JSON-serializable dictionary of all summary fields."""
        return {
            "transit_depth": self.transit_depth,
            "transit_depth_ppm": self.transit_depth_ppm,
            "transit_probability": self.transit_probability,
            "t14_hours": self.t14_hours,
            "t23_hours": self.t23_hours,
            "is_grazing": self.is_grazing,
            "a_over_rstar": self.a_over_rstar,
            "stellar_density_g_cm3": self.stellar_density_g_cm3,
            "equilibrium_temp_k": self.equilibrium_temp_k,
            "surface_gravity_m_s2": self.surface_gravity_m_s2,
            "scale_height_km": self.scale_height_km,
            "transmission_signal_ppm": self.transmission_signal_ppm,
            "tsm": self.tsm,
            "mass_loss_g_s": self.mass_loss_g_s,
            "jeans_lambda": self.jeans_lambda,
        }


def evaluate_transit_system(
    *,
    period_days: float,
    r_star_rsun: float,
    t_star_k: float,
    a_au: float,
    r_p_rearth: float,
    m_p_mearth: float,
    impact_param: float = 0.0,
    j_mag: float = 10.0,
    bond_albedo: float = 0.0,
    redist_factor: float = 0.25,
    mu_amu: float = 2.3,
    n_scale_heights: float = 2.0,
    ecc: float = 0.0,
    omega_rad: float = 0.0,
    f_xuv_cgs: float = 1.0e3,
    efficiency: float = 0.15,
    k_tide: float = 1.0,
    t_exo_k: float | None = None,
    escape_mu_amu: float = 1.0,
) -> TransitSystemSummary:
    """Evaluate coupled transit geometry, spectroscopy, and escape diagnostics.

    Parameters
    ----------
    period_days : float
        Orbital period in days. Must be > 0.
    r_star_rsun : float
        Host star radius in solar radii (:math:`R_\\odot`). Must be > 0.
    t_star_k : float
        Host star effective temperature in K. Must be > 0.
    a_au : float
        Orbital semi-major axis in AU. Must be > 0.
    r_p_rearth : float
        Planet radius in Earth radii (:math:`R_\\oplus`). Must be > 0.
    m_p_mearth : float
        Planet mass in Earth masses (:math:`M_\\oplus`). Must be > 0.
    impact_param : float, optional
        Transit impact parameter :math:`b`. Default is 0.0.
    j_mag : float, optional
        Host star :math:`J`-band magnitude for TSM. Default is 10.0.
    bond_albedo : float, optional
        Planetary Bond albedo :math:`A_B \\in [0, 1)`. Default is 0.0.
    redist_factor : float, optional
        Heat redistribution factor :math:`f \\in (0, 1]`. Default is 0.25.
    mu_amu : float, optional
        Bulk atmospheric mean molecular weight in u. Default is 2.3.
    n_scale_heights : float, optional
        Number of scale heights for transmission signal. Default is 2.0.
    ecc : float, optional
        Orbital eccentricity for transit probability. Default is 0.0.
    omega_rad : float, optional
        Argument of periastron in radians for transit probability. Default is 0.0.
    f_xuv_cgs : float, optional
        Incident stellar XUV flux in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
        Default is ``1.0e3``.
    efficiency : float, optional
        Energy-limited escape efficiency :math:`\\eta \\in (0, 1]`.
        Default is 0.15.
    k_tide : float, optional
        Roche-lobe tidal correction :math:`K_{\\mathrm{tide}} \\in (0, 1]`.
        Default is 1.0.
    t_exo_k : float or None, optional
        Exobase temperature in K for Jeans escape. Defaults to the computed
        equilibrium temperature when ``None``.
    escape_mu_amu : float, optional
        Escaping species molecular weight in u for Jeans escape. Default is 1.0.

    Returns
    -------
    TransitSystemSummary
        Frozen dataclass containing all geometric, spectroscopic, and escape
        metrics.
    """
    depth = transit_depth(r_p_rearth, r_star_rsun)
    prob = transit_probability(
        r_star_rsun,
        a_au,
        r_p_rearth=r_p_rearth,
        ecc=ecc,
        omega_rad=omega_rad,
    )
    t14_hr, t23_hr = transit_durations_hours(
        period_days,
        r_star_rsun,
        a_au,
        r_p_rearth,
        impact_param,
    )
    a_over_rstar = (float(a_au) * AU_CM) / (float(r_star_rsun) * RSUN_CM)
    rho_star = transit_stellar_density_g_cm3(period_days, a_over_rstar)
    t_eq = planet_equilibrium_temp_k(
        t_star_k,
        r_star_rsun,
        a_au,
        bond_albedo=bond_albedo,
        redist_factor=redist_factor,
    )
    if t_eq <= 0.0:
        raise ValueError(
            "equilibrium_temp_k must be > 0 for atmospheric diagnostics (require bond_albedo < 1)"
        )

    rp_m = _validate_positive("r_p_rearth", r_p_rearth) * REARTH_M
    mp = _validate_positive("m_p_mearth", m_p_mearth)
    g_m_s2 = (mp * GM_EARTH_SI) / (rp_m * rp_m)

    h_km = atmosphere_scale_height_km(t_eq, g_m_s2, mu_amu=mu_amu)
    sig_ppm = transmission_signal_ppm(
        r_p_rearth,
        r_star_rsun,
        h_km,
        n_scale_heights=n_scale_heights,
    )
    tsm_val = kempton18_tsm(r_p_rearth, m_p_mearth, t_eq, r_star_rsun, j_mag)
    mdot = energy_limited_mass_loss_g_s(
        f_xuv_cgs,
        r_p_rearth,
        m_p_mearth,
        efficiency=efficiency,
        k_tide=k_tide,
    )
    exo_temp = t_eq if t_exo_k is None else t_exo_k
    lam_j = jeans_escape_parameter(
        m_p_mearth,
        r_p_rearth,
        exo_temp,
        mu_amu=escape_mu_amu,
    )

    return TransitSystemSummary(
        transit_depth=depth,
        transit_depth_ppm=depth * 1.0e6,
        transit_probability=prob,
        t14_hours=t14_hr,
        t23_hours=t23_hr,
        is_grazing=(t14_hr > 0.0 and t23_hr == 0.0),
        a_over_rstar=a_over_rstar,
        stellar_density_g_cm3=rho_star,
        equilibrium_temp_k=t_eq,
        surface_gravity_m_s2=g_m_s2,
        scale_height_km=h_km,
        transmission_signal_ppm=sig_ppm,
        tsm=tsm_val,
        mass_loss_g_s=mdot,
        jeans_lambda=lam_j,
    )
