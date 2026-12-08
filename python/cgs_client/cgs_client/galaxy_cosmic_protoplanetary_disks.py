"""Pure-Python protoplanetary disk structure, viscous evolution, and dust radial drift.

Zero-dependency, offline utilities for modeling passive irradiated protoplanetary
disks without requiring ``astropy`` or ``scipy``. Provides minimum-mass solar
nebula (MMSN) gas surface density profiles, flared irradiated disk midplane
temperatures, isothermal sound speeds, Keplerian orbital frequencies and
velocities, hydrostatic vertical pressure scale heights and aspect ratios,
Shakura-Sunyaev :math:`\\alpha`-disk kinematic viscosity and viscous timescales,
Epstein-regime grain Stokes numbers, Weidenschilling radial pebble drift speeds,
Birnstiel+12 turbulent fragmentation-limited Stokes numbers, Toomre
gravitational stability :math:`Q`, and water snow-line radii.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 nominal astronomical definitions.

References
----------
- Shakura, N. I., & Sunyaev, R. A. (1973), A&A, 24, 337 (black holes in binary
  systems: turbulent :math:`\\alpha`-disk kinematic viscosity
  :math:`\\nu = \\alpha c_s H`).
- Weidenschilling, S. J. (1977), MNRAS, 180, 57 (aerodynamics of solid bodies
  in the solar nebula; radial drift velocity
  :math:`v_r = -2 \\eta v_K / (\\mathrm{St} + \\mathrm{St}^{-1})`).
- Hayashi, C. (1981), Prog. Theor. Phys. Suppl., 70, 35 (structure of the solar
  nebula, growth and decay of magnetic fields and effects of magnetic and
  turbulent viscosities on the nebula; MMSN
  :math:`\\Sigma(r) = 1700\\,(r / 1\\,\\mathrm{AU})^{-3/2}\\,\\mathrm{g\\,cm^{-2}}`).
- Chiang, E. I., & Goldreich, P. (1997), ApJ, 490, 368 (spectral energy
  distributions of T Tauri stars with passive circumstellar disks; flared
  irradiated disk midplane temperature).
- Toomre, A. (1964), ApJ, 139, 1217 (gravitational stability of a rotating
  gaseous disk; :math:`Q = c_s \\Omega / (\\pi G \\Sigma)`).
- Birnstiel, T., Klahr, H., & Ercolano, B. (2012), A&A, 539, A148 (a simple
  model for the evolution of the dust population in protoplanetary disks;
  Epstein Stokes number and fragmentation barrier).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

__all__ = [
    "AU_CM",
    "DEFAULT_FLARING_ANGLE",
    "DEFAULT_MEAN_MOLECULAR_WEIGHT",
    "DEFAULT_MMSN_SIGMA_1AU_G_CM2",
    "DEFAULT_MMSN_SLOPE",
    "DEFAULT_WATER_SNOWLINE_TEMP_K",
    "GM_SUN_CGS",
    "G_CGS",
    "JULIAN_YEAR_S",
    "K_B_ERG_K",
    "L_SUN_ERG_S",
    "M_PROTON_G",
    "MYR_S",
    "SIGMA_SB_CGS",
    "ProtoplanetaryDiskPoint",
    "alpha_disk_viscosity_cm2_s",
    "disk_aspect_ratio",
    "disk_scale_height_au",
    "disk_sound_speed_cm_s",
    "disk_toomre_q",
    "epstein_stokes_number",
    "evaluate_protoplanetary_disk",
    "fragmentation_limit_stokes",
    "irradiated_disk_temperature_k",
    "keplerian_omega_s_inv",
    "keplerian_velocity_cm_s",
    "mmsn_surface_density_g_cm2",
    "pebble_radial_drift_cm_s",
    "pressure_support_eta",
    "viscous_timescale_myr",
    "water_snowline_au",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter G * M_sun [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar luminosity [erg s^-1] (IAU 2015 Resolution B3).
L_SUN_ERG_S: float = 3.828e33

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
K_B_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Stefan-Boltzmann constant [erg cm^-2 s^-1 K^-4] (SI 2019 / CODATA 2018).
SIGMA_SB_CGS: float = 5.670_374_419e-5

#: Exact IAU Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 31_557_600.0

#: Megayear in seconds [s Myr^-1].
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Canonical mean molecular weight for solar-composition H2/He protoplanetary gas.
DEFAULT_MEAN_MOLECULAR_WEIGHT: float = 2.33

#: Hayashi (1981) MMSN gas surface density at 1 AU [g cm^-2].
DEFAULT_MMSN_SIGMA_1AU_G_CM2: float = 1700.0

#: Hayashi (1981) MMSN surface density radial power-law index.
DEFAULT_MMSN_SLOPE: float = 1.5

#: Standard passive flared disk grazing irradiation angle (Chiang & Goldreich 1997).
DEFAULT_FLARING_ANGLE: float = 0.05

#: Canonical midplane water-ice condensation temperature [K].
DEFAULT_WATER_SNOWLINE_TEMP_K: float = 170.0


def _validate_positive_finite(value: float, name: str) -> float:
    """Ensure ``value`` is a finite real number strictly greater than zero."""
    if isinstance(value, bool) or not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return float(value)


def _validate_finite(value: float, name: str) -> float:
    """Ensure ``value`` is a finite real number."""
    if isinstance(value, bool) or not math.isfinite(value):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return float(value)


def _validate_flaring_angle(flaring_angle: float) -> float:
    """Ensure irradiation grazing angle lies in ``(0, 1]``."""
    angle = _validate_positive_finite(flaring_angle, "flaring_angle")
    if angle > 1.0:
        raise ValueError(f"flaring_angle must be <= 1.0, got {flaring_angle!r}")
    return angle


@dataclass(frozen=True)
class ProtoplanetaryDiskPoint:
    """Comprehensive protoplanetary disk structure and dust-drift diagnostics at a radius.

    Attributes
    ----------
    r_au : float
        Disk cylindrical radius :math:`r` [AU].
    sigma_gas_g_cm2 : float
        Gas surface density :math:`\\Sigma_g(r)` [g cm^-2].
    temperature_k : float
        Passive irradiated disk midplane temperature :math:`T_{\\rm mid}(r)` [K].
    sound_speed_cm_s : float
        Isothermal gas sound speed :math:`c_s` [cm s^-1].
    keplerian_omega_s_inv : float
        Keplerian angular frequency :math:`\\Omega_K` [s^-1].
    keplerian_velocity_cm_s : float
        Keplerian orbital velocity :math:`v_K = \\Omega_K r` [cm s^-1].
    scale_height_au : float
        Hydrostatic vertical pressure scale height :math:`H = c_s / \\Omega_K` [AU].
    aspect_ratio : float
        Disk aspect ratio :math:`H / r`.
    viscosity_cm2_s : float
        Shakura-Sunyaev kinematic viscosity :math:`\\nu = \\alpha c_s H` [cm^2 s^-1].
    viscous_timescale_myr : float
        Local viscous diffusion timescale :math:`t_\\nu = r^2 / \\nu` [Myr].
    pressure_eta : float
        Dimensionless radial pressure-gradient parameter
        :math:`\\eta = -\\frac{1}{2}(H/r)^2 \\,\\mathrm{d}\\ln P / \\mathrm{d}\\ln r`.
    stokes_number : float
        Epstein-regime grain Stokes number :math:`\\mathrm{St}`.
    radial_drift_cm_s : float
        Weidenschilling radial drift velocity :math:`v_r` [cm s^-1]
        (negative for inward drift).
    fragmentation_stokes : float
        Birnstiel+12 turbulent fragmentation-limited Stokes number
        :math:`\\mathrm{St}_{\\rm frag}`.
    toomre_q : float
        Toomre gravitational stability parameter
        :math:`Q = c_s \\Omega_K / (\\pi G \\Sigma_g)`.
    water_snowline_au : float
        Midplane water snow-line radius :math:`r_{\\rm snow}` [AU].
    is_gravitationally_stable : bool
        ``True`` if :math:`Q > 1`.
    is_outside_snowline : bool
        ``True`` if :math:`r > r_{\\rm snow}` (water-ice-bearing outer disk).
    is_fragmentation_limited : bool
        ``True`` if :math:`\\mathrm{St} \\ge \\mathrm{St}_{\\rm frag}`.
    """

    r_au: float
    sigma_gas_g_cm2: float
    temperature_k: float
    sound_speed_cm_s: float
    keplerian_omega_s_inv: float
    keplerian_velocity_cm_s: float
    scale_height_au: float
    aspect_ratio: float
    viscosity_cm2_s: float
    viscous_timescale_myr: float
    pressure_eta: float
    stokes_number: float
    radial_drift_cm_s: float
    fragmentation_stokes: float
    toomre_q: float
    water_snowline_au: float
    is_gravitationally_stable: bool
    is_outside_snowline: bool
    is_fragmentation_limited: bool


def mmsn_surface_density_g_cm2(
    r_au: float,
    *,
    sigma_1au: float = DEFAULT_MMSN_SIGMA_1AU_G_CM2,
    slope: float = DEFAULT_MMSN_SLOPE,
) -> float:
    """Compute power-law protoplanetary disk gas surface density.

    Follows the Hayashi (1981) minimum-mass solar nebula (MMSN) parameterization:

    .. math::
        \\Sigma_g(r) = \\Sigma_{1\\,\\mathrm{AU}}
        \\left(\\frac{r}{1\\,\\mathrm{AU}}\\right)^{-p}

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    sigma_1au : float, optional
        Gas surface density at 1 AU in :math:`\\mathrm{g\\,cm^{-2}}`
        (default ``1700.0``).
    slope : float, optional
        Radial power-law index :math:`p` (default ``1.5``).

    Returns
    -------
    float
        Gas surface density :math:`\\Sigma_g(r)` in :math:`\\mathrm{g\\,cm^{-2}}`.
    """
    r = _validate_positive_finite(r_au, "r_au")
    s0 = _validate_positive_finite(sigma_1au, "sigma_1au")
    p = _validate_finite(slope, "slope")
    return float(s0 * math.pow(r, -p))


def irradiated_disk_temperature_k(
    r_au: float,
    l_star_lsun: float,
    *,
    flaring_angle: float = DEFAULT_FLARING_ANGLE,
) -> float:
    """Compute passive flared irradiated disk midplane temperature.

    Balancing absorbed grazing stellar irradiation against two-sided blackbody
    re-emission (Chiang & Goldreich 1997; Birnstiel et al. 2012):

    .. math::
        T_{\\rm mid}(r) = \\left(
            \\frac{\\varphi L_\\star}{8 \\pi \\sigma_{\\rm SB} r^2}
        \\right)^{1/4}

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    l_star_lsun : float
        Host stellar luminosity in solar luminosities :math:`L_\\odot`
        (must be ``> 0``).
    flaring_angle : float, optional
        Grazing incidence flaring angle :math:`\\varphi \\in (0, 1]`
        (default ``0.05``).

    Returns
    -------
    float
        Midplane gas/dust temperature :math:`T_{\\rm mid}(r)` in Kelvin.
    """
    r = _validate_positive_finite(r_au, "r_au")
    l_star = _validate_positive_finite(l_star_lsun, "l_star_lsun")
    phi = _validate_flaring_angle(flaring_angle)
    r_cm = r * AU_CM
    t4 = (phi * l_star * L_SUN_ERG_S) / (8.0 * math.pi * SIGMA_SB_CGS * r_cm * r_cm)
    return float(math.pow(t4, 0.25))


def disk_sound_speed_cm_s(
    temp_k: float,
    *,
    mu: float = DEFAULT_MEAN_MOLECULAR_WEIGHT,
) -> float:
    """Compute the isothermal gas sound speed in a protoplanetary disk.

    .. math::
        c_s = \\sqrt{\\frac{k_B T}{\\mu m_p}}

    Parameters
    ----------
    temp_k : float
        Gas temperature in Kelvin (must be ``> 0``).
    mu : float, optional
        Mean molecular weight in units of proton mass (default ``2.33`` for
        solar-composition molecular H2/He gas).

    Returns
    -------
    float
        Isothermal sound speed :math:`c_s` in :math:`\\mathrm{cm\\,s^{-1}}`.
    """
    t = _validate_positive_finite(temp_k, "temp_k")
    mean_mu = _validate_positive_finite(mu, "mu")
    return float(math.sqrt((K_B_ERG_K * t) / (mean_mu * M_PROTON_G)))


def keplerian_omega_s_inv(r_au: float, m_star_msun: float) -> float:
    """Compute the Keplerian orbital angular frequency.

    .. math::
        \\Omega_K = \\sqrt{\\frac{G M_\\star}{r^3}}

    Parameters
    ----------
    r_au : float
        Orbital radius in AU (must be ``> 0``).
    m_star_msun : float
        Central stellar mass in solar masses :math:`M_\\odot` (must be ``> 0``).

    Returns
    -------
    float
        Keplerian angular frequency :math:`\\Omega_K` in :math:`\\mathrm{s^{-1}}`.
    """
    r = _validate_positive_finite(r_au, "r_au")
    m_star = _validate_positive_finite(m_star_msun, "m_star_msun")
    r_cm = r * AU_CM
    return float(math.sqrt((m_star * GM_SUN_CGS) / (r_cm * r_cm * r_cm)))


def keplerian_velocity_cm_s(r_au: float, m_star_msun: float) -> float:
    """Compute the Keplerian circular orbital speed.

    .. math::
        v_K = \\Omega_K r = \\sqrt{\\frac{G M_\\star}{r}}

    Parameters
    ----------
    r_au : float
        Orbital radius in AU (must be ``> 0``).
    m_star_msun : float
        Central stellar mass in solar masses :math:`M_\\odot` (must be ``> 0``).

    Returns
    -------
    float
        Keplerian orbital speed :math:`v_K` in :math:`\\mathrm{cm\\,s^{-1}}`.
    """
    r = _validate_positive_finite(r_au, "r_au")
    m_star = _validate_positive_finite(m_star_msun, "m_star_msun")
    r_cm = r * AU_CM
    return float(math.sqrt((m_star * GM_SUN_CGS) / r_cm))


def disk_scale_height_au(
    r_au: float,
    temp_k: float,
    m_star_msun: float,
    *,
    mu: float = DEFAULT_MEAN_MOLECULAR_WEIGHT,
) -> float:
    """Compute the vertical hydrostatic pressure scale height of a thin disk.

    .. math::
        H = \\frac{c_s}{\\Omega_K}

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    temp_k : float
        Midplane gas temperature in Kelvin (must be ``> 0``).
    m_star_msun : float
        Central stellar mass in solar masses :math:`M_\\odot` (must be ``> 0``).
    mu : float, optional
        Mean molecular weight (default ``2.33``).

    Returns
    -------
    float
        Pressure scale height :math:`H` in AU.
    """
    c_s = disk_sound_speed_cm_s(temp_k, mu=mu)
    omega = keplerian_omega_s_inv(r_au, m_star_msun)
    return float((c_s / omega) / AU_CM)


def disk_aspect_ratio(
    r_au: float,
    temp_k: float,
    m_star_msun: float,
    *,
    mu: float = DEFAULT_MEAN_MOLECULAR_WEIGHT,
) -> float:
    """Compute the dimensionless vertical disk aspect ratio :math:`H / r`.

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    temp_k : float
        Midplane gas temperature in Kelvin (must be ``> 0``).
    m_star_msun : float
        Central stellar mass in solar masses :math:`M_\\odot` (must be ``> 0``).
    mu : float, optional
        Mean molecular weight (default ``2.33``).

    Returns
    -------
    float
        Dimensionless aspect ratio :math:`H / r = c_s / v_K`.
    """
    r = _validate_positive_finite(r_au, "r_au")
    h_au = disk_scale_height_au(r, temp_k, m_star_msun, mu=mu)
    return float(h_au / r)


def alpha_disk_viscosity_cm2_s(
    alpha: float,
    temp_k: float,
    r_au: float,
    m_star_msun: float,
    *,
    mu: float = DEFAULT_MEAN_MOLECULAR_WEIGHT,
) -> float:
    """Compute the Shakura-Sunyaev :math:`\\alpha`-disk kinematic viscosity.

    .. math::
        \\nu = \\alpha c_s H = \\alpha \\frac{c_s^2}{\\Omega_K}

    Parameters
    ----------
    alpha : float
        Dimensionless Shakura-Sunyaev turbulence viscosity parameter
        (must be ``> 0``).
    temp_k : float
        Midplane gas temperature in Kelvin (must be ``> 0``).
    r_au : float
        Disk radius in AU (must be ``> 0``).
    m_star_msun : float
        Central stellar mass in solar masses :math:`M_\\odot` (must be ``> 0``).
    mu : float, optional
        Mean molecular weight (default ``2.33``).

    Returns
    -------
    float
        Kinematic viscosity :math:`\\nu` in :math:`\\mathrm{cm^2\\,s^{-1}}`.
    """
    a = _validate_positive_finite(alpha, "alpha")
    c_s = disk_sound_speed_cm_s(temp_k, mu=mu)
    omega = keplerian_omega_s_inv(r_au, m_star_msun)
    return float(a * (c_s * c_s) / omega)


def viscous_timescale_myr(r_au: float, nu_cm2_s: float) -> float:
    """Compute the local viscous accretion / diffusion timescale.

    .. math::
        t_\\nu = \\frac{r^2}{\\nu}

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    nu_cm2_s : float
        Kinematic viscosity :math:`\\nu` in :math:`\\mathrm{cm^2\\,s^{-1}}`
        (must be ``> 0``).

    Returns
    -------
    float
        Viscous timescale :math:`t_\\nu` in Myr.
    """
    r = _validate_positive_finite(r_au, "r_au")
    nu = _validate_positive_finite(nu_cm2_s, "nu_cm2_s")
    r_cm = r * AU_CM
    return float((r_cm * r_cm / nu) / MYR_S)


def epstein_stokes_number(
    grain_radius_cm: float,
    grain_density_g_cm3: float,
    sigma_gas_g_cm2: float,
) -> float:
    """Compute the midplane Epstein-regime dust grain Stokes number.

    Valid when the grain radius is small compared to the gas mean free path
    (:math:`a < \\frac{9}{4} \\lambda_{\\rm mfp}`; Birnstiel et al. 2012):

    .. math::
        \\mathrm{St} = \\frac{\\pi \\rho_s a}{2 \\Sigma_g}

    Parameters
    ----------
    grain_radius_cm : float
        Spherical dust grain radius :math:`a` in cm (must be ``> 0``).
    grain_density_g_cm3 : float
        Internal solid material density :math:`\\rho_s` in
        :math:`\\mathrm{g\\,cm^{-3}}` (must be ``> 0``).
    sigma_gas_g_cm2 : float
        Local gas surface density :math:`\\Sigma_g` in
        :math:`\\mathrm{g\\,cm^{-2}}` (must be ``> 0``).

    Returns
    -------
    float
        Dimensionless Epstein Stokes number :math:`\\mathrm{St}`.
    """
    a = _validate_positive_finite(grain_radius_cm, "grain_radius_cm")
    rho_s = _validate_positive_finite(grain_density_g_cm3, "grain_density_g_cm3")
    sigma_g = _validate_positive_finite(sigma_gas_g_cm2, "sigma_gas_g_cm2")
    return float((math.pi * rho_s * a) / (2.0 * sigma_g))


def pressure_support_eta(aspect_ratio: float, pressure_log_slope: float) -> float:
    """Compute the dimensionless gas pressure-gradient support parameter :math:`\\eta`.

    Measures the fractional sub-Keplerian velocity deficit of the gas disk:

    .. math::
        \\eta = -\\frac{1}{2} \\left(\\frac{H}{r}\\right)^2
        \\frac{\\mathrm{d}\\ln P}{\\mathrm{d}\\ln r}

    In a smooth outwardly decreasing pressure profile
    (:math:`\\mathrm{d}\\ln P / \\mathrm{d}\\ln r < 0`), :math:`\\eta > 0` and
    gas orbits slower than Keplerian. Inside a local pressure trap where
    :math:`\\mathrm{d}\\ln P / \\mathrm{d}\\ln r > 0`, :math:`\\eta < 0`.

    Parameters
    ----------
    aspect_ratio : float
        Disk aspect ratio :math:`H / r` (must be ``> 0``).
    pressure_log_slope : float
        Logarithmic radial pressure gradient
        :math:`\\mathrm{d}\\ln P / \\mathrm{d}\\ln r` (must be finite).

    Returns
    -------
    float
        Dimensionless pressure-support parameter :math:`\\eta`.
    """
    h_over_r = _validate_positive_finite(aspect_ratio, "aspect_ratio")
    dlnp_dlnr = _validate_finite(pressure_log_slope, "pressure_log_slope")
    return float(-0.5 * (h_over_r * h_over_r) * dlnp_dlnr)


def pebble_radial_drift_cm_s(
    stokes: float,
    eta_pressure: float,
    v_kepler_cm_s: float,
) -> float:
    """Compute the Weidenschilling (1977) radial drift speed of dust grains.

    .. math::
        v_r = -\\frac{2 \\eta v_K}{\\mathrm{St} + \\mathrm{St}^{-1}}

    Reaches peak drift magnitude :math:`|v_r| = |\\eta| v_K` at
    :math:`\\mathrm{St} = 1` and satisfies the exact duality
    :math:`v_r(\\mathrm{St}) = v_r(1 / \\mathrm{St})`. Negative values indicate
    inward radial drift toward the star.

    Parameters
    ----------
    stokes : float
        Dimensionless grain Stokes number :math:`\\mathrm{St}` (must be ``> 0``).
    eta_pressure : float
        Dimensionless pressure-gradient parameter :math:`\\eta` (must be finite;
        positive for sub-Keplerian gas, negative inside a pressure bump).
    v_kepler_cm_s : float
        Keplerian orbital velocity :math:`v_K` in :math:`\\mathrm{cm\\,s^{-1}}`
        (must be ``> 0``).

    Returns
    -------
    float
        Radial drift velocity :math:`v_r` in :math:`\\mathrm{cm\\,s^{-1}}`.
    """
    st = _validate_positive_finite(stokes, "stokes")
    eta = _validate_finite(eta_pressure, "eta_pressure")
    v_k = _validate_positive_finite(v_kepler_cm_s, "v_kepler_cm_s")
    return float(-(2.0 * eta * v_k) / (st + (1.0 / st)))


def fragmentation_limit_stokes(
    v_frag_cm_s: float,
    alpha: float,
    c_s_cm_s: float,
    *,
    calibration_factor: float = 1.0,
) -> float:
    """Compute the Birnstiel, Klahr & Ercolano (2012) fragmentation-limited Stokes number.

    Equating turbulent relative collision velocity
    :math:`\\Delta v_{\\rm turb} \\approx \\sqrt{3 \\alpha \\mathrm{St}}\\,c_s`
    to the grain fragmentation threshold velocity :math:`v_{\\rm frag}` gives:

    .. math::
        \\mathrm{St}_{\\rm frag} = f_{\\rm cal} \\frac{v_{\\rm frag}^2}{3 \\alpha c_s^2}

    Parameters
    ----------
    v_frag_cm_s : float
        Grain fragmentation threshold velocity :math:`v_{\\rm frag}` in
        :math:`\\mathrm{cm\\,s^{-1}}` (must be ``> 0``; typically
        :math:`100\\,\\mathrm{cm\\,s^{-1}}` for silicates and
        :math:`1000\\,\\mathrm{cm\\,s^{-1}}` for water-ice-mantled grains).
    alpha : float
        Shakura-Sunyaev turbulence parameter :math:`\\alpha` (must be ``> 0``).
    c_s_cm_s : float
        Isothermal gas sound speed :math:`c_s` in :math:`\\mathrm{cm\\,s^{-1}}`
        (must be ``> 0``).
    calibration_factor : float, optional
        Order-unity empirical calibration factor :math:`f_{\\rm cal}`
        (default ``1.0`` for the analytic estimate; pass ``0.37`` for the
        Birnstiel et al. 2012 two-population numerical calibration).

    Returns
    -------
    float
        Fragmentation-limited Stokes number :math:`\\mathrm{St}_{\\rm frag}`.
    """
    v_f = _validate_positive_finite(v_frag_cm_s, "v_frag_cm_s")
    a = _validate_positive_finite(alpha, "alpha")
    c_s = _validate_positive_finite(c_s_cm_s, "c_s_cm_s")
    f_cal = _validate_positive_finite(calibration_factor, "calibration_factor")
    return float(f_cal * (v_f * v_f) / (3.0 * a * c_s * c_s))


def disk_toomre_q(
    c_s_cm_s: float,
    omega_s_inv: float,
    sigma_gas_g_cm2: float,
) -> float:
    """Compute the Toomre (1964) gravitational stability parameter for a Keplerian disk.

    .. math::
        Q = \\frac{c_s \\Omega_K}{\\pi G \\Sigma_g}

    Disks with :math:`Q > 1` are stable against axisymmetric gravitational
    instability; disks with :math:`Q \\lesssim 1` develop spiral density waves
    or fragment.

    Parameters
    ----------
    c_s_cm_s : float
        Isothermal gas sound speed :math:`c_s` in :math:`\\mathrm{cm\\,s^{-1}}`
        (must be ``> 0``).
    omega_s_inv : float
        Keplerian angular frequency :math:`\\Omega_K` in :math:`\\mathrm{s^{-1}}`
        (must be ``> 0``).
    sigma_gas_g_cm2 : float
        Gas surface density :math:`\\Sigma_g` in :math:`\\mathrm{g\\,cm^{-2}}`
        (must be ``> 0``).

    Returns
    -------
    float
        Dimensionless Toomre stability parameter :math:`Q`.
    """
    c_s = _validate_positive_finite(c_s_cm_s, "c_s_cm_s")
    omega = _validate_positive_finite(omega_s_inv, "omega_s_inv")
    sigma_g = _validate_positive_finite(sigma_gas_g_cm2, "sigma_gas_g_cm2")
    return float((c_s * omega) / (math.pi * G_CGS * sigma_g))


def water_snowline_au(
    l_star_lsun: float,
    *,
    t_snow_k: float = DEFAULT_WATER_SNOWLINE_TEMP_K,
    flaring_angle: float = DEFAULT_FLARING_ANGLE,
) -> float:
    """Compute the midplane water-ice snow-line radius in a passive irradiated disk.

    Inverts :func:`irradiated_disk_temperature_k` for
    :math:`T_{\\rm mid}(r_{\\rm snow}) = T_{\\rm snow}`:

    .. math::
        r_{\\rm snow} = \\frac{1}{\\mathrm{AU}}
        \\sqrt{\\frac{\\varphi L_\\star}{8 \\pi \\sigma_{\\rm SB} T_{\\rm snow}^4}}

    which scales as :math:`r_{\\rm snow} \\propto L_\\star^{1/2} \\varphi^{1/2} T_{\\rm snow}^{-2}`.

    Parameters
    ----------
    l_star_lsun : float
        Host stellar luminosity in solar luminosities :math:`L_\\odot`
        (must be ``> 0``).
    t_snow_k : float, optional
        Water-ice condensation temperature in Kelvin (default ``170.0``).
    flaring_angle : float, optional
        Grazing irradiation flaring angle :math:`\\varphi \\in (0, 1]`
        (default ``0.05``).

    Returns
    -------
    float
        Water snow-line radius :math:`r_{\\rm snow}` in AU.
    """
    l_star = _validate_positive_finite(l_star_lsun, "l_star_lsun")
    t_snow = _validate_positive_finite(t_snow_k, "t_snow_k")
    phi = _validate_flaring_angle(flaring_angle)
    t4 = t_snow * t_snow * t_snow * t_snow
    r_cm = math.sqrt((phi * l_star * L_SUN_ERG_S) / (8.0 * math.pi * SIGMA_SB_CGS * t4))
    return float(r_cm / AU_CM)


def evaluate_protoplanetary_disk(
    r_au: float,
    *,
    m_star_msun: float = 1.0,
    l_star_lsun: float = 1.0,
    sigma_1au: float = DEFAULT_MMSN_SIGMA_1AU_G_CM2,
    sigma_slope: float = DEFAULT_MMSN_SLOPE,
    flaring_angle: float = DEFAULT_FLARING_ANGLE,
    alpha: float = 1.0e-3,
    grain_radius_cm: float = 0.1,
    grain_density_g_cm3: float = 1.6,
    v_frag_cm_s: float = 100.0,
    t_snow_k: float = DEFAULT_WATER_SNOWLINE_TEMP_K,
    mu: float = DEFAULT_MEAN_MOLECULAR_WEIGHT,
) -> ProtoplanetaryDiskPoint:
    """Evaluate coupled protoplanetary disk structure and dust-drift diagnostics.

    Combines MMSN surface density, passive flared irradiation temperature
    (:math:`T \\propto r^{-1/2}`), hydrostatic vertical equilibrium,
    Shakura-Sunyaev viscosity, Epstein-regime grain aerodynamics,
    Weidenschilling radial drift (with self-consistent midplane pressure
    gradient :math:`\\mathrm{d}\\ln P / \\mathrm{d}\\ln r = -(p + 7/4)`),
    Birnstiel+12 turbulent fragmentation limit, Toomre :math:`Q`, and the
    water snow-line radius.

    Parameters
    ----------
    r_au : float
        Disk radius in AU (must be ``> 0``).
    m_star_msun : float, optional
        Central stellar mass in :math:`M_\\odot` (default ``1.0``).
    l_star_lsun : float, optional
        Central stellar luminosity in :math:`L_\\odot` (default ``1.0``).
    sigma_1au : float, optional
        Gas surface density at 1 AU in :math:`\\mathrm{g\\,cm^{-2}}`
        (default ``1700.0``).
    sigma_slope : float, optional
        Surface density power-law index :math:`p` (default ``1.5``).
    flaring_angle : float, optional
        Irradiation flaring angle :math:`\\varphi \\in (0, 1]` (default ``0.05``).
    alpha : float, optional
        Shakura-Sunyaev viscosity parameter :math:`\\alpha` (default ``1e-3``).
    grain_radius_cm : float, optional
        Dust grain radius in cm (default ``0.1`` = 1 mm pebble).
    grain_density_g_cm3 : float, optional
        Grain internal material density in :math:`\\mathrm{g\\,cm^{-3}}`
        (default ``1.6``).
    v_frag_cm_s : float, optional
        Fragmentation velocity threshold in :math:`\\mathrm{cm\\,s^{-1}}`
        (default ``100.0``).
    t_snow_k : float, optional
        Water-ice condensation temperature in Kelvin (default ``170.0``).
    mu : float, optional
        Mean molecular weight (default ``2.33``).

    Returns
    -------
    ProtoplanetaryDiskPoint
        Frozen diagnostic bundle at radius ``r_au``.
    """
    r = _validate_positive_finite(r_au, "r_au")
    sigma_g = mmsn_surface_density_g_cm2(r, sigma_1au=sigma_1au, slope=sigma_slope)
    temp_k = irradiated_disk_temperature_k(
        r,
        l_star_lsun,
        flaring_angle=flaring_angle,
    )
    c_s = disk_sound_speed_cm_s(temp_k, mu=mu)
    omega = keplerian_omega_s_inv(r, m_star_msun)
    v_k = keplerian_velocity_cm_s(r, m_star_msun)
    h_au = disk_scale_height_au(r, temp_k, m_star_msun, mu=mu)
    h_over_r = float(h_au / r)
    nu = alpha_disk_viscosity_cm2_s(alpha, temp_k, r, m_star_msun, mu=mu)
    t_visc_myr = viscous_timescale_myr(r, nu)

    # For Sigma ~ r^-p and T ~ r^-1/2, midplane pressure P0 ~ Sigma * c_s * Omega
    # scales as r^-(p + 1/4 + 3/2) = r^-(p + 7/4).
    pressure_log_slope = -(float(sigma_slope) + 1.75)
    eta = pressure_support_eta(h_over_r, pressure_log_slope)

    stokes = epstein_stokes_number(grain_radius_cm, grain_density_g_cm3, sigma_g)
    v_drift = pebble_radial_drift_cm_s(stokes, eta, v_k)
    st_frag = fragmentation_limit_stokes(v_frag_cm_s, alpha, c_s)
    toomre_q = disk_toomre_q(c_s, omega, sigma_g)
    r_snow = water_snowline_au(
        l_star_lsun,
        t_snow_k=t_snow_k,
        flaring_angle=flaring_angle,
    )

    return ProtoplanetaryDiskPoint(
        r_au=r,
        sigma_gas_g_cm2=sigma_g,
        temperature_k=temp_k,
        sound_speed_cm_s=c_s,
        keplerian_omega_s_inv=omega,
        keplerian_velocity_cm_s=v_k,
        scale_height_au=h_au,
        aspect_ratio=h_over_r,
        viscosity_cm2_s=nu,
        viscous_timescale_myr=t_visc_myr,
        pressure_eta=eta,
        stokes_number=stokes,
        radial_drift_cm_s=v_drift,
        fragmentation_stokes=st_frag,
        toomre_q=toomre_q,
        water_snowline_au=r_snow,
        is_gravitationally_stable=toomre_q > 1.0,
        is_outside_snowline=r > r_snow,
        is_fragmentation_limited=stokes >= st_frag,
    )
