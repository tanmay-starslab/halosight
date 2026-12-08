"""Pure-Python ZAMS stellar mass-luminosity-radius scaling, surface gravity, and timescales.

Zero-dependency, offline utilities for computing zero-age main-sequence (ZAMS)
stellar luminosities and radii from stellar mass, Stefan-Boltzmann effective
temperatures, spectroscopic surface gravities :math:`\\log_{10} g`, and the
fundamental hierarchy of stellar evolution timescales (dynamical / hydrostatic
:math:`t_{\\mathrm{dyn}}`, Kelvin-Helmholtz thermal contraction
:math:`t_{\\mathrm{KH}}`, and main-sequence nuclear burning
:math:`t_{\\mathrm{nuc}}`) without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact values and IAU 2015
Resolution B3 nominal solar conversion constants.

References
----------
- Demircan, O., & Kahraman, G. (1991), Ap&SS, 181, 313
  (empirical ZAMS mass-radius power-law relations :math:`R \\propto M^{0.80}`
  for :math:`M \\le 1\\,M_\\odot` and :math:`R \\propto M^{0.57}` for
  :math:`M > 1\\,M_\\odot`).
- Kippenhahn, R., Weigert, A., & Weiss, A. (2012), *Stellar Structure and
  Evolution*, 2nd ed. (Springer), Ch. 2-3 & Ch. 22
  (dynamical, Kelvin-Helmholtz, and nuclear timescales; main-sequence
  homology and mass-luminosity scaling).
- Carroll, B. W., & Ostlie, D. A. (2017), *An Introduction to Modern
  Astrophysics*, 2nd ed. (Cambridge University Press), Ch. 10 & Ch. 13
  (Stefan-Boltzmann effective temperature, surface gravity, and main-sequence
  lifetimes).
- Eker, Z., Bakış, V., Bilir, S., et al. (2018), MNRAS, 479, 5491
  (interrelated main-sequence mass-luminosity, mass-radius, and
  mass-effective temperature relations).
- Prša, A., Harmanec, P., Torres, G., et al. (2016), AJ, 152, 41
  (IAU 2015 Resolution B3 nominal solar conversion constants).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_SOLAR_MS_GYR",
    "GM_SUN_SI",
    "G_SI",
    "L_SUN_W",
    "M_SUN_KG",
    "R_SUN_M",
    "SECONDS_PER_GYR",
    "SECONDS_PER_MYR",
    "SIGMA_SB_SI",
    "T_EFF_SUN_K",
    "ZAMS_L_BREAK_HIGH_MSUN",
    "ZAMS_L_BREAK_LOW_MSUN",
    "ZAMS_L_BREAK_MID_MSUN",
    "ZAMS_L_COEFF_EDDINGTON",
    "ZAMS_L_COEFF_HIGH",
    "ZAMS_L_COEFF_LOW",
    "ZAMS_L_COEFF_MID",
    "ZAMS_L_SLOPE_EDDINGTON",
    "ZAMS_L_SLOPE_HIGH",
    "ZAMS_L_SLOPE_LOW",
    "ZAMS_L_SLOPE_MID",
    "ZAMS_R_BREAK_MSUN",
    "ZAMS_R_SLOPE_HIGH",
    "ZAMS_R_SLOPE_LOW",
    "StellarTimescales",
    "ZamsStarSummary",
    "kelvin_helmholtz_time_myr",
    "nuclear_ms_lifetime_gyr",
    "stellar_dynamical_time_s",
    "stellar_effective_temp_k",
    "stellar_surface_gravity_log_g",
    "stellar_timescales",
    "zams_luminosity_lsun",
    "zams_luminosity_regime",
    "zams_radius_rsun",
    "zams_star_summary",
]

#: Newtonian gravitational constant G [m^3 kg^-1 s^-2] (CODATA 2018).
G_SI: float = 6.674_30e-11

#: Nominal solar mass parameter (GM)_sun [m^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_SI: float = 1.327_124_4e20

#: Nominal solar mass M_sun = (GM)_sun / G [kg].
M_SUN_KG: float = GM_SUN_SI / G_SI

#: Nominal solar radius R_sun [m] (IAU 2015 Resolution B3).
R_SUN_M: float = 6.957e8

#: Nominal solar luminosity L_sun [W] (IAU 2015 Resolution B3).
L_SUN_W: float = 3.828e26

#: Nominal solar effective temperature T_eff,sun [K] (IAU 2015 Resolution B3).
T_EFF_SUN_K: float = 5_772.0

#: Exact Stefan-Boltzmann constant sigma_SB [W m^-2 K^-4] (SI 2019 / CODATA 2018).
SIGMA_SB_SI: float = 5.670_374_419e-8

#: Seconds per Julian megayear (365.25 d/yr * 86,400 s/d * 10^6 yr/Myr).
SECONDS_PER_MYR: float = 365.25 * 86_400.0 * 1.0e6

#: Seconds per Julian gigayear (10^3 Myr).
SECONDS_PER_GYR: float = SECONDS_PER_MYR * 1.0e3

#: Canonical solar main-sequence nuclear burning lifetime [Gyr].
DEFAULT_SOLAR_MS_GYR: float = 10.0

#: ZAMS mass-luminosity lower breakpoint [M_sun] (fully convective -> radiative core).
ZAMS_L_BREAK_LOW_MSUN: float = 0.43

#: ZAMS mass-luminosity intermediate breakpoint [M_sun] (pp-chain -> CNO-cycle).
ZAMS_L_BREAK_MID_MSUN: float = 2.0

#: ZAMS mass-luminosity upper breakpoint [M_sun] (radiation-pressure / Eddington limit).
ZAMS_L_BREAK_HIGH_MSUN: float = 55.0

#: Power-law slope for M < 0.43 M_sun.
ZAMS_L_SLOPE_LOW: float = 2.3

#: Power-law slope for 0.43 <= M < 2.0 M_sun.
ZAMS_L_SLOPE_MID: float = 4.0

#: Power-law slope for 2.0 <= M < 55.0 M_sun.
ZAMS_L_SLOPE_HIGH: float = 3.5

#: Power-law slope for M >= 55.0 M_sun (Eddington-limited linear scaling).
ZAMS_L_SLOPE_EDDINGTON: float = 1.0

#: Normalization for 0.43 <= M < 2.0 M_sun anchored to L(1 M_sun) = 1.0 L_sun.
ZAMS_L_COEFF_MID: float = 1.0

#: Exact continuity-matched coefficient for M < 0.43 M_sun (0.43^1.7 ~= 0.2383).
ZAMS_L_COEFF_LOW: float = ZAMS_L_COEFF_MID * math.pow(
    ZAMS_L_BREAK_LOW_MSUN, ZAMS_L_SLOPE_MID - ZAMS_L_SLOPE_LOW
)

#: Exact continuity-matched coefficient for 2.0 <= M < 55.0 M_sun (2^0.5 = sqrt(2) ~= 1.4142).
ZAMS_L_COEFF_HIGH: float = ZAMS_L_COEFF_MID * math.pow(
    ZAMS_L_BREAK_MID_MSUN, ZAMS_L_SLOPE_MID - ZAMS_L_SLOPE_HIGH
)

#: Exact continuity-matched coefficient for M >= 55.0 M_sun (sqrt(2) * 55^2.5 ~= 31726.5).
ZAMS_L_COEFF_EDDINGTON: float = ZAMS_L_COEFF_HIGH * math.pow(
    ZAMS_L_BREAK_HIGH_MSUN, ZAMS_L_SLOPE_HIGH - ZAMS_L_SLOPE_EDDINGTON
)

#: Demircan & Kahraman (1991) ZAMS mass-radius breakpoint [M_sun].
ZAMS_R_BREAK_MSUN: float = 1.0

#: Demircan & Kahraman (1991) ZAMS mass-radius slope for M <= 1.0 M_sun.
ZAMS_R_SLOPE_LOW: float = 0.80

#: Demircan & Kahraman (1991) ZAMS mass-radius slope for M > 1.0 M_sun.
ZAMS_R_SLOPE_HIGH: float = 0.57


@dataclass(frozen=True)
class StellarTimescales:
    """Fundamental stellar evolution timescales and their dimensionless ratios.

    Attributes
    ----------
    dynamical_time_s : float
        Free-fall / hydrostatic dynamical timescale :math:`t_{\\mathrm{dyn}} = \\sqrt{R^3 / (G M)}`
        in seconds.
    kelvin_helmholtz_myr : float
        Kelvin-Helmholtz thermal contraction timescale :math:`t_{\\mathrm{KH}} = G M^2 / (R L)`
        in Julian megayears (Myr).
    nuclear_ms_gyr : float
        Main-sequence nuclear fuel burning lifetime
        :math:`t_{\\mathrm{nuc}} = t_{\\mathrm{nuc},\\odot} (M/M_\\odot) / (L/L_\\odot)`
        in gigayears (Gyr).
    kh_to_dyn_ratio : float
        Dimensionless ratio :math:`t_{\\mathrm{KH}} / t_{\\mathrm{dyn}}`.
    nuc_to_kh_ratio : float
        Dimensionless ratio :math:`t_{\\mathrm{nuc}} / t_{\\mathrm{KH}}`.
    """

    dynamical_time_s: float
    kelvin_helmholtz_myr: float
    nuclear_ms_gyr: float
    kh_to_dyn_ratio: float
    nuc_to_kh_ratio: float


@dataclass(frozen=True)
class ZamsStarSummary:
    """Bundled zero-age main-sequence (ZAMS) stellar properties at a given mass.

    Attributes
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot`.
    luminosity_lsun : float
        ZAMS bolometric luminosity :math:`L` in solar luminosities :math:`L_\\odot`.
    radius_rsun : float
        ZAMS photospheric radius :math:`R` in solar radii :math:`R_\\odot`.
    teff_k : float
        Stefan-Boltzmann effective temperature :math:`T_{\\mathrm{eff}}` in Kelvin.
    log_g_cgs : float
        Spectroscopic surface gravity :math:`\\log_{10}(g / \\mathrm{cm\\,s^{-2}})`.
    kelvin_helmholtz_myr : float
        Kelvin-Helmholtz thermal timescale :math:`t_{\\mathrm{KH}}` in Myr.
    nuclear_ms_gyr : float
        Main-sequence nuclear lifetime :math:`t_{\\mathrm{nuc}}` in Gyr.
    dynamical_time_s : float
        Hydrostatic dynamical timescale :math:`t_{\\mathrm{dyn}}` in seconds.
    mass_luminosity_regime : str
        Piecewise mass-luminosity regime identifier: ``"low_mass"``,
        ``"solar_like"``, ``"intermediate_massive"``, or ``"eddington_limited"``.
    """

    mass_msun: float
    luminosity_lsun: float
    radius_rsun: float
    teff_k: float
    log_g_cgs: float
    kelvin_helmholtz_myr: float
    nuclear_ms_gyr: float
    dynamical_time_s: float
    mass_luminosity_regime: str


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {out!r}")
    return out


def zams_luminosity_regime(mass_msun: float) -> str:
    """Return the piecewise mass-luminosity regime label for a ZAMS stellar mass.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (must be finite and > 0).

    Returns
    -------
    str
        One of ``"low_mass"`` (:math:`M < 0.43`), ``"solar_like"``
        (:math:`0.43 \\le M < 2.0`), ``"intermediate_massive"``
        (:math:`2.0 \\le M < 55.0`), or ``"eddington_limited"``
        (:math:`M \\ge 55.0`).
    """
    m = _validate_positive(mass_msun, "mass_msun")
    if m < ZAMS_L_BREAK_LOW_MSUN:
        return "low_mass"
    if m < ZAMS_L_BREAK_MID_MSUN:
        return "solar_like"
    if m < ZAMS_L_BREAK_HIGH_MSUN:
        return "intermediate_massive"
    return "eddington_limited"


def zams_luminosity_lsun(mass_msun: float) -> float:
    """Compute ZAMS bolometric luminosity :math:`L / L_\\odot` from stellar mass.

    Uses a strictly continuous, strictly monotonically increasing four-regime
    piecewise power law anchored at :math:`L(1\\,M_\\odot) = 1.0\\,L_\\odot`
    (Kippenhahn, Weigert & Weiss 2012; Eker et al. 2018; Carroll & Ostlie 2017):

    .. math::
        \\frac{L}{L_\\odot} =
        \\begin{cases}
            0.43^{1.7} \\, (M/M_\\odot)^{2.3}, & M < 0.43\\,M_\\odot, \\\\
            (M/M_\\odot)^{4.0}, & 0.43 \\le M < 2.0\\,M_\\odot, \\\\
            \\sqrt{2} \\, (M/M_\\odot)^{3.5}, & 2.0 \\le M < 55.0\\,M_\\odot, \\\\
            \\sqrt{2}\\,55^{2.5} \\, (M/M_\\odot)^{1.0}, & M \\ge 55.0\\,M_\\odot.
        \\end{cases}

    The normalizations :math:`0.43^{1.7} \\approx 0.2383`,
    :math:`\\sqrt{2} \\approx 1.4142`, and
    :math:`\\sqrt{2}\\,55^{2.5} \\approx 31726.5` match the canonical textbook
    coefficients (:math:`0.23`, :math:`1.4`, :math:`32000`) while guaranteeing
    exact continuity across every breakpoint.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).

    Returns
    -------
    float
        Bolometric luminosity :math:`L / L_\\odot`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    if m < ZAMS_L_BREAK_LOW_MSUN:
        return ZAMS_L_COEFF_LOW * math.pow(m, ZAMS_L_SLOPE_LOW)
    if m < ZAMS_L_BREAK_MID_MSUN:
        return ZAMS_L_COEFF_MID * math.pow(m, ZAMS_L_SLOPE_MID)
    if m < ZAMS_L_BREAK_HIGH_MSUN:
        return ZAMS_L_COEFF_HIGH * math.pow(m, ZAMS_L_SLOPE_HIGH)
    return ZAMS_L_COEFF_EDDINGTON * math.pow(m, ZAMS_L_SLOPE_EDDINGTON)


def zams_radius_rsun(mass_msun: float) -> float:
    """Compute ZAMS photospheric radius :math:`R / R_\\odot` from stellar mass.

    Uses the continuous Demircan & Kahraman (1991) empirical ZAMS mass-radius
    relation anchored at :math:`R(1\\,M_\\odot) = 1.0\\,R_\\odot`:

    .. math::
        \\frac{R}{R_\\odot} =
        \\begin{cases}
            (M/M_\\odot)^{0.80}, & M \\le 1.0\\,M_\\odot, \\\\
            (M/M_\\odot)^{0.57}, & M > 1.0\\,M_\\odot.
        \\end{cases}

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).

    Returns
    -------
    float
        Photospheric radius :math:`R / R_\\odot`.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    if m <= ZAMS_R_BREAK_MSUN:
        return math.pow(m, ZAMS_R_SLOPE_LOW)
    return math.pow(m, ZAMS_R_SLOPE_HIGH)


def stellar_effective_temp_k(luminosity_lsun: float, radius_rsun: float) -> float:
    """Compute exact Stefan-Boltzmann effective temperature :math:`T_{\\mathrm{eff}}` in K.

    Evaluates (Carroll & Ostlie 2017, Eq. 3.17):

    .. math::
        T_{\\mathrm{eff}} = \\left( \\frac{L}{4 \\pi \\sigma_{\\mathrm{SB}} R^2} \\right)^{1/4}.

    For the Sun (:math:`L = 1\\,L_\\odot`, :math:`R = 1\\,R_\\odot`), this yields
    :math:`T_{\\mathrm{eff},\\odot} \\approx 5772.0\\,\\mathrm{K}`, consistent with
    IAU 2015 Resolution B3.

    Parameters
    ----------
    luminosity_lsun : float
        Bolometric luminosity :math:`L` in solar luminosities :math:`L_\\odot` (finite, > 0).
    radius_rsun : float
        Photospheric radius :math:`R` in solar radii :math:`R_\\odot` (finite, > 0).

    Returns
    -------
    float
        Effective temperature :math:`T_{\\mathrm{eff}}` in Kelvin.
    """
    l_lsun = _validate_positive(luminosity_lsun, "luminosity_lsun")
    r_rsun = _validate_positive(radius_rsun, "radius_rsun")
    l_w = l_lsun * L_SUN_W
    r_m = r_rsun * R_SUN_M
    flux_w_m2 = l_w / (4.0 * math.pi * r_m * r_m)
    return math.pow(flux_w_m2 / SIGMA_SB_SI, 0.25)


def stellar_surface_gravity_log_g(mass_msun: float, radius_rsun: float) -> float:
    """Compute spectroscopic surface gravity :math:`\\log_{10}(g / \\mathrm{cm\\,s^{-2}})`.

    Evaluates:

    .. math::
        \\log_{10} g_{\\mathrm{cgs}} = \\log_{10}\\!\\left( 100 \\, \\frac{G M}{R^2} \\right),

    where :math:`G M = (GM)_\\odot (M / M_\\odot)` uses the IAU 2015 nominal solar
    mass parameter for maximum precision. For the Sun,
    :math:`\\log_{10} g_\\odot \\approx 4.438`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    radius_rsun : float
        Photospheric radius :math:`R` in solar radii :math:`R_\\odot` (finite, > 0).

    Returns
    -------
    float
        Base-10 logarithm of surface gravity in CGS units (:math:`\\mathrm{cm\\,s^{-2}}`).
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")
    r_m = r * R_SUN_M
    g_si = (GM_SUN_SI * m) / (r_m * r_m)
    g_cgs = 100.0 * g_si
    return math.log10(g_cgs)


def kelvin_helmholtz_time_myr(
    mass_msun: float,
    radius_rsun: float,
    luminosity_lsun: float,
) -> float:
    """Compute Kelvin-Helmholtz thermal contraction timescale :math:`t_{\\mathrm{KH}}` in Myr.

    Evaluates the gravitational-thermal adjustment timescale (Kippenhahn,
    Weigert & Weiss 2012, Eq. 3.16):

    .. math::
        t_{\\mathrm{KH}} = \\frac{G M^2}{R L},

    converted to Julian megayears. For the Sun
    (:math:`M = 1\\,M_\\odot`, :math:`R = 1\\,R_\\odot`, :math:`L = 1\\,L_\\odot`),
    :math:`t_{\\mathrm{KH},\\odot} \\approx 31.4\\,\\mathrm{Myr}`.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    radius_rsun : float
        Photospheric radius :math:`R` in solar radii :math:`R_\\odot` (finite, > 0).
    luminosity_lsun : float
        Bolometric luminosity :math:`L` in solar luminosities :math:`L_\\odot` (finite, > 0).

    Returns
    -------
    float
        Kelvin-Helmholtz timescale :math:`t_{\\mathrm{KH}}` in Julian megayears (Myr).
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")
    l_lsun = _validate_positive(luminosity_lsun, "luminosity_lsun")
    t_kh_s = (GM_SUN_SI * M_SUN_KG * m * m) / (r * R_SUN_M * l_lsun * L_SUN_W)
    return t_kh_s / SECONDS_PER_MYR


def nuclear_ms_lifetime_gyr(
    mass_msun: float,
    luminosity_lsun: float,
    *,
    solar_ms_gyr: float = DEFAULT_SOLAR_MS_GYR,
) -> float:
    """Compute main-sequence nuclear fuel burning lifetime :math:`t_{\\mathrm{nuc}}` in Gyr.

    Evaluates the standard core-hydrogen-burning scaling (Kippenhahn, Weigert
    & Weiss 2012; Carroll & Ostlie 2017):

    .. math::
        t_{\\mathrm{nuc}} = t_{\\mathrm{nuc},\\odot} \\, \\frac{M / M_\\odot}{L / L_\\odot},

    with default :math:`t_{\\mathrm{nuc},\\odot} = 10.0\\,\\mathrm{Gyr}` so that
    a solar-type star (:math:`M = 1\\,M_\\odot`, :math:`L = 1\\,L_\\odot`) has an
    exact main-sequence lifetime of ``10.0 Gyr``.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    luminosity_lsun : float
        Bolometric luminosity :math:`L` in solar luminosities :math:`L_\\odot` (finite, > 0).
    solar_ms_gyr : float, optional
        Reference solar main-sequence lifetime in Gyr (default ``10.0``, finite, > 0).

    Returns
    -------
    float
        Main-sequence nuclear lifetime :math:`t_{\\mathrm{nuc}}` in Gyr.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    l_lsun = _validate_positive(luminosity_lsun, "luminosity_lsun")
    t_sun = _validate_positive(solar_ms_gyr, "solar_ms_gyr")
    return t_sun * (m / l_lsun)


def stellar_dynamical_time_s(mass_msun: float, radius_rsun: float) -> float:
    """Compute hydrostatic / free-fall dynamical timescale :math:`t_{\\mathrm{dyn}}` in seconds.

    Evaluates (Kippenhahn, Weigert & Weiss 2012, Eq. 2.5):

    .. math::
        t_{\\mathrm{dyn}} = \\sqrt{\\frac{R^3}{G M}}.

    For the Sun (:math:`M = 1\\,M_\\odot`, :math:`R = 1\\,R_\\odot`),
    :math:`t_{\\mathrm{dyn},\\odot} \\approx 1593\\,\\mathrm{s}` (~26.5 min).

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    radius_rsun : float
        Photospheric radius :math:`R` in solar radii :math:`R_\\odot` (finite, > 0).

    Returns
    -------
    float
        Hydrostatic dynamical timescale :math:`t_{\\mathrm{dyn}}` in seconds.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    r = _validate_positive(radius_rsun, "radius_rsun")
    r_m = r * R_SUN_M
    return math.sqrt((r_m * r_m * r_m) / (GM_SUN_SI * m))


def stellar_timescales(
    mass_msun: float,
    radius_rsun: float,
    luminosity_lsun: float,
    *,
    solar_ms_gyr: float = DEFAULT_SOLAR_MS_GYR,
) -> StellarTimescales:
    """Bundle dynamical, Kelvin-Helmholtz, and nuclear timescales and their ratios.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    radius_rsun : float
        Photospheric radius :math:`R` in solar radii :math:`R_\\odot` (finite, > 0).
    luminosity_lsun : float
        Bolometric luminosity :math:`L` in solar luminosities :math:`L_\\odot` (finite, > 0).
    solar_ms_gyr : float, optional
        Reference solar main-sequence lifetime in Gyr (default ``10.0``).

    Returns
    -------
    StellarTimescales
        Frozen dataclass containing :math:`t_{\\mathrm{dyn}}`,
        :math:`t_{\\mathrm{KH}}`, :math:`t_{\\mathrm{nuc}}`, and the dimensionless
        ratios :math:`t_{\\mathrm{KH}} / t_{\\mathrm{dyn}}` and
        :math:`t_{\\mathrm{nuc}} / t_{\\mathrm{KH}}`.
    """
    t_dyn_s = stellar_dynamical_time_s(mass_msun, radius_rsun)
    t_kh_myr = kelvin_helmholtz_time_myr(mass_msun, radius_rsun, luminosity_lsun)
    t_nuc_gyr = nuclear_ms_lifetime_gyr(mass_msun, luminosity_lsun, solar_ms_gyr=solar_ms_gyr)
    t_kh_s = t_kh_myr * SECONDS_PER_MYR
    t_nuc_myr = t_nuc_gyr * 1.0e3
    return StellarTimescales(
        dynamical_time_s=t_dyn_s,
        kelvin_helmholtz_myr=t_kh_myr,
        nuclear_ms_gyr=t_nuc_gyr,
        kh_to_dyn_ratio=t_kh_s / t_dyn_s,
        nuc_to_kh_ratio=t_nuc_myr / t_kh_myr,
    )


def zams_star_summary(
    mass_msun: float,
    *,
    solar_ms_gyr: float = DEFAULT_SOLAR_MS_GYR,
) -> ZamsStarSummary:
    """Compute a complete ZAMS stellar summary from stellar mass alone.

    Combines :func:`zams_luminosity_lsun`, :func:`zams_radius_rsun`,
    :func:`stellar_effective_temp_k`, :func:`stellar_surface_gravity_log_g`,
    :func:`kelvin_helmholtz_time_myr`, :func:`nuclear_ms_lifetime_gyr`, and
    :func:`stellar_dynamical_time_s` into a single frozen dataclass.

    Parameters
    ----------
    mass_msun : float
        Stellar mass :math:`M` in solar masses :math:`M_\\odot` (finite, > 0).
    solar_ms_gyr : float, optional
        Reference solar main-sequence lifetime in Gyr (default ``10.0``).

    Returns
    -------
    ZamsStarSummary
        Frozen dataclass bundling all ZAMS observables and evolutionary timescales.
    """
    m = _validate_positive(mass_msun, "mass_msun")
    regime = zams_luminosity_regime(m)
    l_lsun = zams_luminosity_lsun(m)
    r_rsun = zams_radius_rsun(m)
    teff = stellar_effective_temp_k(l_lsun, r_rsun)
    log_g = stellar_surface_gravity_log_g(m, r_rsun)
    t_kh = kelvin_helmholtz_time_myr(m, r_rsun, l_lsun)
    t_nuc = nuclear_ms_lifetime_gyr(m, l_lsun, solar_ms_gyr=solar_ms_gyr)
    t_dyn = stellar_dynamical_time_s(m, r_rsun)
    return ZamsStarSummary(
        mass_msun=m,
        luminosity_lsun=l_lsun,
        radius_rsun=r_rsun,
        teff_k=teff,
        log_g_cgs=log_g,
        kelvin_helmholtz_myr=t_kh,
        nuclear_ms_gyr=t_nuc,
        dynamical_time_s=t_dyn,
        mass_luminosity_regime=regime,
    )
