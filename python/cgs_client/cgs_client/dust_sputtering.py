"""Pure-Python CGM/ICM dust grain thermal sputtering and submillimeter dust mass utilities.

Zero-dependency, offline utilities for estimating hot-gas thermal sputtering
destruction timescales of circumgalactic and intracluster dust grains,
evaluating power-law submillimeter dust mass absorption coefficients, inferring
optically thin dust masses from submillimeter flux densities with overflow-safe
Planck function evaluation, and scaling dust-to-gas mass ratios with
metallicity without requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 exact definitions and IAU
2012/2015 astronomical standards.

References
----------
- Tsai, J. C., & Mathews, W. G. (1995), ApJ, 448, 84 (analytic hot-gas thermal
  sputtering timescale for interstellar and intracluster dust grains).
- McKinnon, R., Torrey, P., Vogelsberger, M., Hayward, C. C., & Marinacci, F.
  (2017), MNRAS, 468, 1505 (cosmological simulation implementation of thermal
  sputtering in CGM/ICM halos).
- Dunne, L., Eales, S., Edmunds, M., Ivison, R., Alexander, P., & Clements,
  D. L. (2000), MNRAS, 315, 115; Draine, B. T. (2003), ARA&A, 41, 241
  (submillimeter dust mass absorption coefficient
  :math:`\\kappa_{850\\,\\mu\\mathrm{m}} = 0.77\\,\\mathrm{cm}^2\\,\\mathrm{g}^{-1}`).
- Hildebrand, R. H. (1983), QJRAS, 24, 267 (optically thin submillimeter dust
  mass from thermal continuum flux density).
- Rémy-Ruyer, A., Madden, S. C., Galliano, F., et al. (2014), A&A, 563, A31
  (solar-anchored dust-to-gas ratio scaling with gas-phase metallicity).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_BETA_DUST",
    "DEFAULT_DTG_SOLAR",
    "DEFAULT_KAPPA_REF_CM2_G",
    "DEFAULT_REF_FREQ_GHZ",
    "GHZ_TO_HZ",
    "G_CGS",
    "H_PLANCK_ERG_S",
    "KB_ERG_K",
    "MJY_TO_CGS",
    "MPC_CM",
    "MSUN_G",
    "SPUTTERING_REF_NH_CM3",
    "SPUTTERING_REF_RADIUS_UM",
    "SPUTTERING_T0_K",
    "SPUTTERING_TAU0_GYR",
    "SPUTTERING_TEMP_INDEX",
    "dust_mass_from_submm_flux_msun",
    "dust_opacity_kappa_cm2_g",
    "dust_to_gas_ratio_from_metallicity",
    "thermal_sputtering_time_gyr",
]

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Megaparsec [cm] defined as 10^6 * (648000 / pi) au (IAU 2015 Resolution B2).
MPC_CM: float = 1.0e6 * (648_000.0 / math.pi) * AU_CM

#: Nominal solar mass [g] from (GM)_sun^N = 1.3271244e26 cm^3 s^-2 (IAU 2015 B3) / G.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Millijansky to CGS specific flux density [erg s^-1 cm^-2 Hz^-1 mJy^-1].
MJY_TO_CGS: float = 1.0e-26

#: Gigahertz to Hertz conversion factor [Hz GHz^-1].
GHZ_TO_HZ: float = 1.0e9

#: Tsai & Mathews (1995) reference thermal sputtering timescale [Gyr].
SPUTTERING_TAU0_GYR: float = 0.17

#: Tsai & Mathews (1995) reference grain radius [um].
SPUTTERING_REF_RADIUS_UM: float = 0.1

#: Tsai & Mathews (1995) reference hydrogen number density [cm^-3].
SPUTTERING_REF_NH_CM3: float = 1.0e-3

#: Tsai & Mathews (1995) characteristic sputtering turnover temperature [K].
SPUTTERING_T0_K: float = 2.0e6

#: Tsai & Mathews (1995) low-temperature sputtering power-law exponent.
SPUTTERING_TEMP_INDEX: float = 2.5

#: Default submm dust mass absorption coefficient at 850 um [cm^2 g^-1] (Dunne+ 2000).
DEFAULT_KAPPA_REF_CM2_G: float = 0.77

#: Default reference submm frequency corresponding to ~850 um [GHz].
DEFAULT_REF_FREQ_GHZ: float = 352.7

#: Default dust emissivity spectral index beta (Dunne+ 2000; Draine 2003).
DEFAULT_BETA_DUST: float = 1.8

#: Default solar-metallicity dust-to-gas mass ratio (Remy-Ruyer+ 2014).
DEFAULT_DTG_SOLAR: float = 0.007

#: Maximum exponent for direct math.expm1(x) evaluation before switching to log-space.
_EXPM1_SAFE_MAX: float = 700.0

#: Maximum natural logarithm representable as a finite IEEE-754 float64.
_LOG_FLOAT64_MAX: float = math.log(1.7976931348623157e308)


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


def thermal_sputtering_time_gyr(
    grain_radius_um: float,
    n_h_cm3: float,
    temp_k: float,
) -> float:
    """Compute the hot-gas thermal sputtering timescale of a dust grain in Gyr.

    Evaluates the analytic fitting formula of Tsai & Mathews (1995, ApJ, 448,
    84) as adopted in cosmological dust-evolution models (e.g., McKinnon et al.
    2017, MNRAS, 468, 1505):

    .. math::

        \\tau_{\\mathrm{sput}} = 0.17\\,\\mathrm{Gyr}
        \\left(\\frac{a}{0.1\\,\\mu\\mathrm{m}}\\right)
        \\left(\\frac{10^{-3}\\,\\mathrm{cm}^{-3}}{n_{\\mathrm{H}}}\\right)
        \\left[1 + \\left(\\frac{2 \\times 10^6\\,\\mathrm{K}}{T}\\right)^{2.5}\\right].

    In cool circumgalactic clouds (:math:`T \\sim 10^4\\,\\mathrm{K}`),
    :math:`\\tau_{\\mathrm{sput}}` exceeds the Hubble time by orders of
    magnitude, whereas in hot intracluster plasma (:math:`T \\gtrsim 10^7\\,\\mathrm{K}`),
    the timescale approaches the high-temperature plateau
    :math:`0.17\\,(a/0.1\\,\\mu\\mathrm{m})\\,(10^{-3}/n_{\\mathrm{H}})\\,\\mathrm{Gyr}`.

    Parameters
    ----------
    grain_radius_um : float
        Dust grain radius :math:`a` in micrometers (:math:`> 0`).
    n_h_cm3 : float
        Ambient hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    temp_k : float
        Ambient gas temperature :math:`T` in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Thermal sputtering timescale :math:`\\tau_{\\mathrm{sput}}` in Gyr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, non-positive, or
        causes IEEE-754 float64 overflow.
    """
    a_um = _validate_positive(grain_radius_um, "grain_radius_um")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    temp = _validate_positive(temp_k, "temp_k")

    try:
        temp_term = math.pow(SPUTTERING_T0_K / temp, SPUTTERING_TEMP_INDEX)
    except OverflowError as exc:
        raise ValueError(
            f"thermal_sputtering_time_gyr overflowed float64 for temp_k={temp_k!r}"
        ) from exc

    tau_gyr = (
        SPUTTERING_TAU0_GYR
        * (a_um / SPUTTERING_REF_RADIUS_UM)
        * (SPUTTERING_REF_NH_CM3 / n_h)
        * (1.0 + temp_term)
    )
    if not math.isfinite(tau_gyr):
        raise ValueError(
            "thermal_sputtering_time_gyr overflowed float64 for inputs "
            f"grain_radius_um={grain_radius_um!r}, n_h_cm3={n_h_cm3!r}, temp_k={temp_k!r}"
        )
    return tau_gyr


def dust_opacity_kappa_cm2_g(
    freq_ghz: float,
    *,
    kappa_ref: float = DEFAULT_KAPPA_REF_CM2_G,
    ref_freq_ghz: float = DEFAULT_REF_FREQ_GHZ,
    beta_dust: float = DEFAULT_BETA_DUST,
) -> float:
    """Compute the submillimeter dust mass absorption coefficient :math:`\\kappa_\\nu`.

    Evaluates the standard power-law far-infrared / submillimeter opacity law
    (Dunne et al. 2000, MNRAS, 315, 115; Draine 2003, ARA&A, 41, 241):

    .. math::

        \\kappa_\\nu = \\kappa_0 \\left(\\frac{\\nu}{\\nu_0}\\right)^{\\beta},

    anchored by default at :math:`850\\,\\mu\\mathrm{m}`
    (:math:`\\nu_0 = 352.7\\,\\mathrm{GHz}`,
    :math:`\\kappa_0 = 0.77\\,\\mathrm{cm}^2\\,\\mathrm{g}^{-1}`,
    :math:`\\beta = 1.8`).

    Parameters
    ----------
    freq_ghz : float
        Rest-frame frequency :math:`\\nu` in GHz (:math:`> 0`).
    kappa_ref : float, optional
        Reference dust mass absorption coefficient :math:`\\kappa_0` in
        :math:`\\mathrm{cm}^2\\,\\mathrm{g}^{-1}` (:math:`> 0`).
        Defaults to ``0.77``.
    ref_freq_ghz : float, optional
        Reference frequency :math:`\\nu_0` in GHz (:math:`> 0`).
        Defaults to ``352.7`` (:math:`\\approx c / 850\\,\\mu\\mathrm{m}`).
    beta_dust : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`).
        Defaults to ``1.8``.

    Returns
    -------
    float
        Dust mass absorption coefficient :math:`\\kappa_\\nu` in
        :math:`\\mathrm{cm}^2\\,\\mathrm{g}^{-1}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, outside its
        physical domain, or causes IEEE-754 float64 overflow.
    """
    freq = _validate_positive(freq_ghz, "freq_ghz")
    kappa0 = _validate_positive(kappa_ref, "kappa_ref")
    freq0 = _validate_positive(ref_freq_ghz, "ref_freq_ghz")
    beta = _validate_non_negative(beta_dust, "beta_dust")

    try:
        scale = math.pow(freq / freq0, beta)
    except OverflowError as exc:
        raise ValueError(
            f"dust_opacity_kappa_cm2_g overflowed float64 for freq_ghz={freq_ghz!r}, "
            f"ref_freq_ghz={ref_freq_ghz!r}, beta_dust={beta_dust!r}"
        ) from exc

    kappa = kappa0 * scale
    if not math.isfinite(kappa):
        raise ValueError(
            f"dust_opacity_kappa_cm2_g overflowed float64 for freq_ghz={freq_ghz!r}, "
            f"kappa_ref={kappa_ref!r}, ref_freq_ghz={ref_freq_ghz!r}, beta_dust={beta_dust!r}"
        )
    return kappa


def dust_mass_from_submm_flux_msun(
    flux_mjy: float,
    freq_obs_ghz: float,
    temp_dust_k: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
    kappa_ref: float = DEFAULT_KAPPA_REF_CM2_G,
    ref_freq_ghz: float = DEFAULT_REF_FREQ_GHZ,
    beta_dust: float = DEFAULT_BETA_DUST,
) -> float:
    """Estimate optically thin dust mass in solar masses from a submm flux density.

    Evaluates the Hildebrand (1983, QJRAS, 24, 267) optically thin thermal dust
    emission relation with cosmological :math:`(1 + z)` bandwidth and rest-frame
    frequency corrections:

    .. math::

        M_{\\mathrm{dust}} =
        \\frac{S_{\\nu_{\\mathrm{obs}}} \\, D_L^2}
             {(1 + z) \\, \\kappa_{\\nu_{\\mathrm{rest}}} \\, B_{\\nu_{\\mathrm{rest}}}(T_d)},
        \\quad \\nu_{\\mathrm{rest}} = \\nu_{\\mathrm{obs}}(1 + z),

    where :math:`B_\\nu(T_d) = \\frac{2 h \\nu^3}{c^2} \\frac{1}{\\exp(h\\nu / k_B T_d) - 1}`
    is evaluated using :func:`math.expm1` in the Rayleigh-Jeans and intermediate
    regimes and a log-space formulation in the deep Wien tail
    (:math:`h\\nu / k_B T_d > 700`) to avoid catastrophic cancellation and
    premature floating-point overflow.

    Parameters
    ----------
    flux_mjy : float
        Observed specific flux density :math:`S_{\\nu_{\\mathrm{obs}}}` in mJy
        (:math:`\\ge 0`).
    freq_obs_ghz : float
        Observed frequency :math:`\\nu_{\\mathrm{obs}}` in GHz (:math:`> 0`).
    temp_dust_k : float
        Dust temperature :math:`T_d` in Kelvin (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in Mpc (:math:`\\ge 0`).
    redshift : float, optional
        Cosmological redshift :math:`z` (:math:`\\ge 0`). Defaults to ``0.0``.
    kappa_ref : float, optional
        Reference dust opacity :math:`\\kappa_0` in
        :math:`\\mathrm{cm}^2\\,\\mathrm{g}^{-1}` (:math:`> 0`).
        Defaults to ``0.77``.
    ref_freq_ghz : float, optional
        Reference frequency :math:`\\nu_0` in GHz (:math:`> 0`).
        Defaults to ``352.7``.
    beta_dust : float, optional
        Dust emissivity spectral index :math:`\\beta` (:math:`\\ge 0`).
        Defaults to ``1.8``.

    Returns
    -------
    float
        Inferred dust mass :math:`M_{\\mathrm{dust}}` in solar masses
        (:math:`M_\\odot`).

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, outside its
        physical domain, or causes IEEE-754 float64 overflow.
    """
    flux = _validate_non_negative(flux_mjy, "flux_mjy")
    freq_obs = _validate_positive(freq_obs_ghz, "freq_obs_ghz")
    t_dust = _validate_positive(temp_dust_k, "temp_dust_k")
    d_l_mpc = _validate_non_negative(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")

    one_plus_z = 1.0 + z
    nu_rest_ghz = freq_obs * one_plus_z
    kappa = dust_opacity_kappa_cm2_g(
        nu_rest_ghz,
        kappa_ref=kappa_ref,
        ref_freq_ghz=ref_freq_ghz,
        beta_dust=beta_dust,
    )

    if flux == 0.0 or d_l_mpc == 0.0:
        return 0.0

    nu_rest_hz = nu_rest_ghz * GHZ_TO_HZ
    x = (H_PLANCK_ERG_S * nu_rest_hz) / (KB_ERG_K * t_dust)
    if not math.isfinite(x):
        raise ValueError(
            f"dust_mass_from_submm_flux_msun overflowed Planck exponent for "
            f"freq_obs_ghz={freq_obs_ghz!r}, temp_dust_k={temp_dust_k!r}, redshift={redshift!r}"
        )

    s_cgs = flux * MJY_TO_CGS
    d_l_cm = d_l_mpc * MPC_CM
    planck_const_factor = (2.0 * H_PLANCK_ERG_S) / (C_CM_S * C_CM_S)

    if x <= _EXPM1_SAFE_MAX:
        try:
            if x == 0.0:
                # Exact Rayleigh-Jeans limit when h*nu/(k_B*T_d) underflows float64.
                b_nu_cgs = (2.0 * (nu_rest_hz * nu_rest_hz) * KB_ERG_K * t_dust) / (C_CM_S * C_CM_S)
            else:
                expm1_x = math.expm1(x)
                nu_cubed = math.pow(nu_rest_hz, 3.0)
                b_nu_cgs = (planck_const_factor * nu_cubed) / expm1_x
            m_dust_msun = (s_cgs * (d_l_cm * d_l_cm)) / (one_plus_z * kappa * b_nu_cgs * MSUN_G)
        except (OverflowError, ZeroDivisionError) as exc:
            raise ValueError(
                "dust_mass_from_submm_flux_msun overflowed float64 for the supplied parameters"
            ) from exc
        if not math.isfinite(m_dust_msun):
            raise ValueError(
                "dust_mass_from_submm_flux_msun overflowed float64 for the supplied parameters"
            )
        return m_dust_msun

    # Deep Wien tail (x > 700): log(exp(x) - 1) == x to full float64 precision.
    # Evaluate logarithms of inputs before unit scaling to avoid premature underflow/overflow.
    log_m_msun = (
        math.log(flux)
        + math.log(MJY_TO_CGS)
        + 2.0 * (math.log(d_l_mpc) + math.log(MPC_CM))
        + x
        - math.log1p(z)
        - math.log(kappa)
        - math.log(planck_const_factor)
        - 3.0 * (math.log(nu_rest_ghz) + math.log(GHZ_TO_HZ))
        - math.log(MSUN_G)
    )
    if not math.isfinite(log_m_msun) or log_m_msun > _LOG_FLOAT64_MAX:
        raise ValueError(
            "dust_mass_from_submm_flux_msun overflowed float64 in the extreme Wien regime "
            f"(h*nu / k_B*T_d = {x:.6g})"
        )
    return math.exp(log_m_msun)


def dust_to_gas_ratio_from_metallicity(
    metallicity_zsun: float,
    *,
    dtg_solar: float = DEFAULT_DTG_SOLAR,
) -> float:
    """Compute the dust-to-gas mass ratio from gas-phase metallicity.

    Evaluates the solar-anchored linear scaling of Rémy-Ruyer et al. (2014,
    A&A, 563, A31):

    .. math::

        \\frac{D}{G} = \\left(\\frac{D}{G}\\right)_\\odot \\left(\\frac{Z}{Z_\\odot}\\right),

    anchored by default at :math:`(D/G)_\\odot = 0.007`.

    Parameters
    ----------
    metallicity_zsun : float
        Gas-phase metallicity in solar units :math:`Z / Z_\\odot` (:math:`\\ge 0`).
    dtg_solar : float, optional
        Solar-metallicity dust-to-gas mass ratio :math:`(D/G)_\\odot` (:math:`> 0`).
        Defaults to ``0.007``.

    Returns
    -------
    float
        Dimensionless dust-to-gas mass ratio :math:`D/G`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, outside its
        physical domain, or causes IEEE-754 float64 overflow.
    """
    z_sun = _validate_non_negative(metallicity_zsun, "metallicity_zsun")
    dtg0 = _validate_positive(dtg_solar, "dtg_solar")
    dtg = dtg0 * z_sun
    if not math.isfinite(dtg):
        raise ValueError(
            "dust_to_gas_ratio_from_metallicity overflowed float64 for "
            f"metallicity_zsun={metallicity_zsun!r}, dtg_solar={dtg_solar!r}"
        )
    return dtg
