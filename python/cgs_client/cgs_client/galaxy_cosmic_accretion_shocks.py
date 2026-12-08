"""Pure-Python halo virial accretion shock physics utilities for HaloSight.

Zero-dependency, offline utilities for cosmological halo virial accretion
shocks, strong-shock Rankine--Hugoniot post-shock temperatures, thermal
pressure support, shock-generated specific entropy, gravitational accretion
thermalization luminosity, and the Birnboim & Dekel (2003) shock-stability
criterion without requiring ``astropy`` or ``scipy``.

Physical Models
---------------
- **Free-fall virial infall velocity** (Rees & Ostriker 1977; White & Rees 1978):

  .. math::

      v_{\\rm ff} = \\sqrt{2} \\, V_{\\rm vir}

- **Strong-shock post-virial-shock temperature** (Rankine--Hugoniot jump
  conditions for a monatomic/polytropic ideal gas with adiabatic index
  :math:`\\gamma > 1`):

  .. math::

      T_{\\rm sh} = \\frac{2 (\\gamma - 1)}{(\\gamma + 1)^2}
      \\frac{\\mu m_p}{k_B} v_{\\rm in}^2

  For :math:`\\gamma = 5/3`, the prefactor is exactly :math:`3/16`; evaluating
  at :math:`v_{\\rm in} = \\sqrt{2}\\,V_{\\rm vir}` gives
  :math:`T_{\\rm sh} = \\frac{3}{8} \\frac{\\mu m_p V_{\\rm vir}^2}{k_B}
  = \\frac{3}{4} T_{\\rm vir}`.

- **Birnboim & Dekel (2003) virial shock stability criterion**
  (:math:`\\epsilon_{\\rm sh} = t_{\\rm cool} / t_{\\rm comp}`): classifies
  accreting halos into ``"stable_hot_virial_shock"`` (:math:`\\epsilon_{\\rm sh} > 1`)
  and ``"unstable_cold_inflow"`` (:math:`\\epsilon_{\\rm sh} \\le 1`).

- **Gravitational accretion-shock kinetic thermalization luminosity**
  (Dekel & Birnboim 2006; Fielding et al. 2017):

  .. math::

      L_{\\rm acc} = \\frac{1}{2} \\dot{M}_{\\rm bar} v_{\\rm in}^2

- **Post-shock thermal / ram pressure** supporting the hot halo corona:

  .. math::

      P_{\\rm sh} = \\frac{2}{\\gamma + 1} \\rho_{\\rm in} v_{\\rm in}^2

  For :math:`\\gamma = 5/3`, :math:`P_{\\rm sh} = \\frac{3}{4} \\rho_{\\rm in} v_{\\rm in}^2`.

- **Shock-generated astrophysical entropy** (Voit et al. 2005; Kravtsov & Borgani 2012):

  .. math::

      K_{\\rm sh} = k_B T_{\\rm sh} \\left(r_{\\rm sh} \\, n_{e,{\\rm pre}}\\right)^{-2/3}
      \\quad [\\mathrm{keV\\,cm^2}], \\qquad
      r_{\\rm sh} = \\frac{\\gamma + 1}{\\gamma - 1}

References
----------
- Rees, M. J., & Ostriker, J. P. (1977), MNRAS, 179, 541 (cooling,
  fragmentation, and virial shock heating in protogalaxies).
- White, S. D. M., & Rees, M. J. (1978), MNRAS, 183, 341 (core condensation in
  heavy dark-matter halos and virialization).
- Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349 (virial shocks in galactic
  halos and the cooling-to-compression stability criterion).
- Voit, G. M., Kay, S. T., & Bryan, G. L. (2005), MNRAS, 364, 909 (baseline
  entropy generation from gravitational accretion shocks).
- Dekel, A., & Birnboim, Y. (2006), MNRAS, 368, 2 (galaxy bimodality from cold
  streams vs. shock-heated hot halos above the critical shock-stability mass).
- Kravtsov, A. V., & Borgani, S. (2012), ARA&A, 50, 353 (formation of galaxy
  clusters, virial accretion shocks, and intracluster entropy).
- Fielding, D., Quataert, E., McCourt, M., & Thompson, T. A. (2017), MNRAS,
  466, 3810 (impact of stellar feedback and accretion-shock thermalization on
  the circumgalactic medium).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "BIRNBOIM_DEKEL03_STABILITY_THRESHOLD",
    "DEFAULT_GAMMA_AD",
    "DEFAULT_MU",
    "JULIAN_YEAR_S",
    "KEV_TO_ERG",
    "KEV_TO_K",
    "KM_TO_CM",
    "K_B_ERG_PER_K",
    "PROTON_MASS_G",
    "SHOCK_STABILITY_REGIMES",
    "SOLAR_MASS_G",
    "AccretionShockState",
    "accretion_shock_luminosity_erg_s",
    "accretion_shock_postshock_temp_k",
    "accretion_shock_ram_pressure_cgs",
    "birnboim_dekel03_stability_ratio",
    "evaluate_accretion_shock_state",
    "postshock_entropy_kev_cm2",
    "strong_shock_compression_ratio",
    "virial_infall_velocity_kms",
    "virial_temperature_k",
]

#: Proton mass in CGS units [g] (CODATA 2018).
PROTON_MASS_G: float = 1.67262192369e-24

#: Boltzmann constant in CGS units [erg K^-1] (CODATA 2018 exact).
K_B_ERG_PER_K: float = 1.380649e-16

#: Energy conversion factor from keV to erg [erg keV^-1] (CODATA 2018 exact).
KEV_TO_ERG: float = 1.602176634e-9

#: Temperature equivalent of 1 keV [K keV^-1] (k_B T = 1 keV).
KEV_TO_K: float = KEV_TO_ERG / K_B_ERG_PER_K

#: Kilometer to centimeter conversion factor [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Nominal solar mass in CGS units [g] (IAU 2015 / CODATA 2018).
SOLAR_MASS_G: float = 1.988409870698051e33

#: Julian year in seconds [s yr^-1] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 31557600.0

#: Fiducial mean molecular weight for a fully ionized primordial/solar plasma.
DEFAULT_MU: float = 0.59

#: Fiducial adiabatic index for a monatomic ideal gas (gamma = 5/3).
DEFAULT_GAMMA_AD: float = 5.0 / 3.0

#: Birnboim & Dekel (2003) shock-stability threshold epsilon_sh = t_cool / t_comp.
BIRNBOIM_DEKEL03_STABILITY_THRESHOLD: float = 1.0

#: Valid Birnboim & Dekel (2003) accretion-shock stability regime labels.
SHOCK_STABILITY_REGIMES: tuple[str, str] = (
    "stable_hot_virial_shock",
    "unstable_cold_inflow",
)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _validate_gamma_ad(value: float, name: str = "gamma_ad") -> float:
    out = _require_finite_float(value, name)
    if out <= 1.0:
        raise ValueError(f"{name} must be strictly greater than 1.0, got {value!r}")
    return out


def _ensure_finite_output(value: float, context: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"{context} produced non-finite result {value!r}")
    return value


def virial_infall_velocity_kms(v_vir_kms: float) -> float:
    """Return the free-fall accretion velocity at the halo virial radius.

    Computes the gravitational free-fall speed of cold baryons accreting onto
    a dark-matter halo virial shock from turnaround:

    .. math::

        v_{\\rm ff} = \\sqrt{2} \\, V_{\\rm vir}

    Parameters
    ----------
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\rm vir} = \\sqrt{G M_{\\rm vir} / R_{\\rm vir}}`
        in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Free-fall accretion velocity :math:`v_{\\rm ff}` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``v_vir_kms`` is boolean, non-finite, or non-positive, or if the
        product overflows float64.

    References
    ----------
    Rees, M. J., & Ostriker, J. P. (1977), MNRAS, 179, 541;
    White, S. D. M., & Rees, M. J. (1978), MNRAS, 183, 341;
    Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349.
    """
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    return _ensure_finite_output(math.sqrt(2.0) * v_vir, "virial_infall_velocity_kms")


def virial_temperature_k(
    v_vir_kms: float,
    *,
    mu: float = DEFAULT_MU,
) -> float:
    """Return the halo virial temperature :math:`T_{\\rm vir}` in Kelvin.

    Evaluates the standard isothermal halo virial temperature (White & Rees
    1978; Birnboim & Dekel 2003):

    .. math::

        T_{\\rm vir} = \\frac{1}{2} \\frac{\\mu m_p}{k_B} V_{\\rm vir}^2

    Parameters
    ----------
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\rm vir}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    mu : float, optional
        Mean molecular weight :math:`\\mu` (:math:`> 0`). Default is ``0.59``.

    Returns
    -------
    float
        Halo virial temperature :math:`T_{\\rm vir}` in K.

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or non-positive, or if the
        calculation overflows float64.

    References
    ----------
    White, S. D. M., & Rees, M. J. (1978), MNRAS, 183, 341;
    Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349.
    """
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    mu_val = _validate_positive(mu, "mu")
    v_cm_s = v_vir * KM_TO_CM
    temp_k = 0.5 * (mu_val * PROTON_MASS_G / K_B_ERG_PER_K) * (v_cm_s * v_cm_s)
    return _ensure_finite_output(temp_k, "virial_temperature_k")


def strong_shock_compression_ratio(gamma_ad: float = DEFAULT_GAMMA_AD) -> float:
    """Return the strong-shock density compression ratio :math:`r_{\\rm sh}`.

    In the infinite-Mach-number Rankine--Hugoniot limit for an ideal polytropic
    gas with adiabatic index :math:`\\gamma > 1`:

    .. math::

        r_{\\rm sh} = \\frac{\\rho_2}{\\rho_1} = \\frac{\\gamma + 1}{\\gamma - 1}

    which equals ``4.0`` for a monatomic gas (:math:`\\gamma = 5/3`).

    Parameters
    ----------
    gamma_ad : float, optional
        Gas adiabatic index :math:`\\gamma` (:math:`> 1`). Default is ``5/3``.

    Returns
    -------
    float
        Dimensionless strong-shock density compression ratio :math:`r_{\\rm sh}`.

    Raises
    ------
    ValueError
        If ``gamma_ad`` is boolean, non-finite, or :math:`\\le 1`.
    """
    gamma = _validate_gamma_ad(gamma_ad, "gamma_ad")
    return _ensure_finite_output((gamma + 1.0) / (gamma - 1.0), "strong_shock_compression_ratio")


def accretion_shock_postshock_temp_k(
    v_infall_kms: float,
    *,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Return the strong-shock post-virial-shock gas temperature in Kelvin.

    Evaluates the Rankine--Hugoniot strong-shock post-shock temperature for
    infalling gas thermalizing at speed :math:`v_{\\rm in}` in the shock frame:

    .. math::

        T_{\\rm sh} = \\frac{2 (\\gamma - 1)}{(\\gamma + 1)^2}
        \\frac{\\mu m_p}{k_B} v_{\\rm in}^2

    For a monatomic gas (:math:`\\gamma = 5/3`), the prefactor is exactly
    :math:`3/16`. When :math:`v_{\\rm in} = \\sqrt{2}\\,V_{\\rm vir}`, this yields
    :math:`T_{\\rm sh} = \\frac{3}{8} \\frac{\\mu m_p V_{\\rm vir}^2}{k_B}
    = \\frac{3}{4} T_{\\rm vir}`.

    Parameters
    ----------
    v_infall_kms : float
        Pre-shock infall velocity :math:`v_{\\rm in}` relative to the shock front
        in :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    mu : float, optional
        Mean molecular weight :math:`\\mu` of the post-shock gas (:math:`> 0`).
        Default is ``0.59``.
    gamma_ad : float, optional
        Gas adiabatic index :math:`\\gamma` (:math:`> 1`). Default is ``5/3``.

    Returns
    -------
    float
        Post-shock gas temperature :math:`T_{\\rm sh}` in K.

    Raises
    ------
    ValueError
        If ``v_infall_kms`` or ``mu`` is not strictly positive, ``gamma_ad <= 1``,
        any input is boolean or non-finite, or the result overflows float64.

    References
    ----------
    Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349;
    Dekel, A., & Birnboim, Y. (2006), MNRAS, 368, 2;
    Kravtsov, A. V., & Borgani, S. (2012), ARA&A, 50, 353.
    """
    v_in = _validate_positive(v_infall_kms, "v_infall_kms")
    mu_val = _validate_positive(mu, "mu")
    gamma = _validate_gamma_ad(gamma_ad, "gamma_ad")

    prefactor = (2.0 * (gamma - 1.0)) / ((gamma + 1.0) ** 2)
    v_cm_s = v_in * KM_TO_CM
    temp_k = prefactor * (mu_val * PROTON_MASS_G / K_B_ERG_PER_K) * (v_cm_s * v_cm_s)
    return _ensure_finite_output(temp_k, "accretion_shock_postshock_temp_k")


def birnboim_dekel03_stability_ratio(
    t_cool_gyr: float,
    t_comp_gyr: float,
) -> tuple[float, str]:
    """Evaluate the Birnboim & Dekel (2003) virial shock stability criterion.

    Computes the dimensionless ratio of post-shock radiative cooling time to
    compression/dynamical time behind the accretion shock:

    .. math::

        \\epsilon_{\\rm sh} = \\frac{t_{\\rm cool}}{t_{\\rm comp}}

    and classifies the halo accretion mode:

    - ``"stable_hot_virial_shock"`` when :math:`\\epsilon_{\\rm sh} > 1.0`
      (post-shock gas maintains thermal pressure support and drives an outward
      virial shock);
    - ``"unstable_cold_inflow"`` when :math:`\\epsilon_{\\rm sh} \\le 1.0`
      (rapid radiative cooling collapses the post-shock layer, permitting cold
      inflow directly toward the central galaxy).

    Parameters
    ----------
    t_cool_gyr : float
        Post-shock radiative cooling timescale :math:`t_{\\rm cool}` in Gyr
        (:math:`> 0`).
    t_comp_gyr : float
        Post-shock adiabatic compression timescale :math:`t_{\\rm comp}` in Gyr
        (:math:`> 0`).

    Returns
    -------
    tuple[float, str]
        Pair ``(epsilon_sh, regime)`` where ``epsilon_sh`` is
        :math:`t_{\\rm cool} / t_{\\rm comp}` and ``regime`` is one of
        :data:`SHOCK_STABILITY_REGIMES`.

    Raises
    ------
    ValueError
        If ``t_cool_gyr`` or ``t_comp_gyr`` is boolean, non-finite, or
        non-positive, or if the ratio overflows float64.

    References
    ----------
    Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349;
    Dekel, A., & Birnboim, Y. (2006), MNRAS, 368, 2.
    """
    t_cool = _validate_positive(t_cool_gyr, "t_cool_gyr")
    t_comp = _validate_positive(t_comp_gyr, "t_comp_gyr")

    ratio = _ensure_finite_output(t_cool / t_comp, "birnboim_dekel03_stability_ratio")
    if ratio > BIRNBOIM_DEKEL03_STABILITY_THRESHOLD:
        regime = "stable_hot_virial_shock"
    else:
        regime = "unstable_cold_inflow"
    return ratio, regime


def accretion_shock_luminosity_erg_s(
    mdot_bar_msun_yr: float,
    v_infall_kms: float,
) -> float:
    """Return the gravitational accretion-shock kinetic thermalization power.

    Computes the kinetic energy flux thermalized across a halo virial accretion
    shock:

    .. math::

        L_{\\rm acc} = \\frac{1}{2} \\dot{M}_{\\rm bar} v_{\\rm in}^2

    Parameters
    ----------
    mdot_bar_msun_yr : float
        Baryonic mass accretion rate :math:`\\dot{M}_{\\rm bar}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    v_infall_kms : float
        Pre-shock infall velocity :math:`v_{\\rm in}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Gravitational accretion-shock kinetic power :math:`L_{\\rm acc}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``mdot_bar_msun_yr`` or ``v_infall_kms`` is boolean, non-finite, or
        non-positive, or if the result overflows float64.

    References
    ----------
    Dekel, A., & Birnboim, Y. (2006), MNRAS, 368, 2;
    Fielding, D., Quataert, E., McCourt, M., & Thompson, T. A. (2017), MNRAS,
    466, 3810.
    """
    mdot_msun_yr = _validate_positive(mdot_bar_msun_yr, "mdot_bar_msun_yr")
    v_in = _validate_positive(v_infall_kms, "v_infall_kms")

    mdot_g_s = mdot_msun_yr * (SOLAR_MASS_G / JULIAN_YEAR_S)
    v_cm_s = v_in * KM_TO_CM
    luminosity = 0.5 * mdot_g_s * (v_cm_s * v_cm_s)
    return _ensure_finite_output(luminosity, "accretion_shock_luminosity_erg_s")


def accretion_shock_ram_pressure_cgs(
    rho_infall_g_cm3: float,
    v_infall_kms: float,
    *,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Return the post-shock thermal pressure supporting the hot halo corona.

    Evaluates the strong-shock Rankine--Hugoniot post-shock thermal pressure:

    .. math::

        P_{\\rm sh} = \\frac{2}{\\gamma + 1} \\rho_{\\rm in} v_{\\rm in}^2

    which equals :math:`\\frac{3}{4} \\rho_{\\rm in} v_{\\rm in}^2` for a
    monatomic ideal gas (:math:`\\gamma = 5/3`).

    Parameters
    ----------
    rho_infall_g_cm3 : float
        Pre-shock infalling gas mass density :math:`\\rho_{\\rm in}` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    v_infall_kms : float
        Pre-shock infall velocity :math:`v_{\\rm in}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    gamma_ad : float, optional
        Gas adiabatic index :math:`\\gamma` (:math:`> 1`). Default is ``5/3``.

    Returns
    -------
    float
        Post-shock thermal pressure :math:`P_{\\rm sh}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}`.

    Raises
    ------
    ValueError
        If ``rho_infall_g_cm3`` or ``v_infall_kms`` is not strictly positive,
        ``gamma_ad <= 1``, any input is boolean or non-finite, or the result
        overflows float64.

    References
    ----------
    Birnboim, Y., & Dekel, A. (2003), MNRAS, 345, 349;
    Kravtsov, A. V., & Borgani, S. (2012), ARA&A, 50, 353.
    """
    rho = _validate_positive(rho_infall_g_cm3, "rho_infall_g_cm3")
    v_in = _validate_positive(v_infall_kms, "v_infall_kms")
    gamma = _validate_gamma_ad(gamma_ad, "gamma_ad")

    v_cm_s = v_in * KM_TO_CM
    pressure = (2.0 / (gamma + 1.0)) * rho * (v_cm_s * v_cm_s)
    return _ensure_finite_output(pressure, "accretion_shock_ram_pressure_cgs")


def postshock_entropy_kev_cm2(
    v_infall_kms: float,
    n_e_preshock_cm3: float,
    *,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> float:
    """Return the specific entropy generated at a strong accretion shock.

    Computes the astrophysical entropy parameter (Voit et al. 2005; Kravtsov &
    Borgani 2012) immediately downstream of a strong virial accretion shock:

    .. math::

        K_{\\rm sh} = k_B T_{\\rm sh} \\left(r_{\\rm sh} \\, n_{e,{\\rm pre}}\\right)^{-2/3}
        \\quad [\\mathrm{keV\\,cm^2}]

    where :math:`r_{\\rm sh} = (\\gamma + 1) / (\\gamma - 1)` is the strong-shock
    density compression ratio (``4`` for :math:`\\gamma = 5/3`).

    Parameters
    ----------
    v_infall_kms : float
        Pre-shock infall velocity :math:`v_{\\rm in}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    n_e_preshock_cm3 : float
        Pre-shock electron number density :math:`n_{e,{\\rm pre}}` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    mu : float, optional
        Mean molecular weight :math:`\\mu` of the post-shock gas (:math:`> 0`).
        Default is ``0.59``.
    gamma_ad : float, optional
        Gas adiabatic index :math:`\\gamma` (:math:`> 1`). Default is ``5/3``.

    Returns
    -------
    float
        Post-shock astrophysical entropy :math:`K_{\\rm sh}` in
        :math:`\\mathrm{keV\\,cm^2}`.

    Raises
    ------
    ValueError
        If ``v_infall_kms``, ``n_e_preshock_cm3``, or ``mu`` is not strictly
        positive, ``gamma_ad <= 1``, any input is boolean or non-finite, or the
        result overflows float64.

    References
    ----------
    Voit, G. M., Kay, S. T., & Bryan, G. L. (2005), MNRAS, 364, 909;
    Kravtsov, A. V., & Borgani, S. (2012), ARA&A, 50, 353.
    """
    v_in = _validate_positive(v_infall_kms, "v_infall_kms")
    n_e_pre = _validate_positive(n_e_preshock_cm3, "n_e_preshock_cm3")
    mu_val = _validate_positive(mu, "mu")
    gamma = _validate_gamma_ad(gamma_ad, "gamma_ad")

    t_sh_k = accretion_shock_postshock_temp_k(v_in, mu=mu_val, gamma_ad=gamma)
    t_sh_kev = t_sh_k / KEV_TO_K
    r_sh = strong_shock_compression_ratio(gamma)
    n_e_post = _ensure_finite_output(r_sh * n_e_pre, "postshock_entropy_kev_cm2")
    entropy = t_sh_kev * math.pow(n_e_post, -2.0 / 3.0)
    return _ensure_finite_output(entropy, "postshock_entropy_kev_cm2")


@dataclass(frozen=True)
class AccretionShockState:
    """Immutable physical snapshot of a halo virial accretion shock.

    Attributes
    ----------
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\rm vir}` in :math:`\\mathrm{km\\,s^{-1}}`.
    v_infall_kms : float
        Pre-shock free-fall infall velocity :math:`v_{\\rm ff}` in :math:`\\mathrm{km\\,s^{-1}}`.
    virial_temp_k : float
        Halo virial temperature :math:`T_{\\rm vir}` in K.
    postshock_temp_k : float
        Strong-shock post-shock temperature :math:`T_{\\rm sh}` in K.
    postshock_temp_kev : float
        Strong-shock post-shock temperature :math:`k_B T_{\\rm sh}` in keV.
    compression_ratio : float
        Strong-shock density compression ratio :math:`r_{\\rm sh} = (\\gamma+1)/(\\gamma-1)`.
    ram_pressure_cgs : float
        Post-shock thermal pressure :math:`P_{\\rm sh}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    postshock_entropy_kev_cm2 : float
        Post-shock specific entropy :math:`K_{\\rm sh}` in :math:`\\mathrm{keV\\,cm^2}`.
    accretion_luminosity_erg_s : float
        Gravitational accretion kinetic power :math:`L_{\\rm acc}` in :math:`\\mathrm{erg\\,s^{-1}}`.
    t_cool_gyr : float
        Post-shock radiative cooling time :math:`t_{\\rm cool}` in Gyr.
    t_comp_gyr : float
        Post-shock compression time :math:`t_{\\rm comp}` in Gyr.
    stability_ratio : float
        Birnboim & Dekel (2003) ratio :math:`\\epsilon_{\\rm sh} = t_{\\rm cool}/t_{\\rm comp}`.
    stability_regime : str
        Shock stability classification (one of :data:`SHOCK_STABILITY_REGIMES`).
    """

    v_vir_kms: float
    v_infall_kms: float
    virial_temp_k: float
    postshock_temp_k: float
    postshock_temp_kev: float
    compression_ratio: float
    ram_pressure_cgs: float
    postshock_entropy_kev_cm2: float
    accretion_luminosity_erg_s: float
    t_cool_gyr: float
    t_comp_gyr: float
    stability_ratio: float
    stability_regime: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "v_vir_kms", _validate_positive(self.v_vir_kms, "v_vir_kms"))
        object.__setattr__(self, "v_infall_kms", _validate_positive(self.v_infall_kms, "v_infall_kms"))
        object.__setattr__(self, "virial_temp_k", _validate_positive(self.virial_temp_k, "virial_temp_k"))
        object.__setattr__(
            self,
            "postshock_temp_k",
            _validate_positive(self.postshock_temp_k, "postshock_temp_k"),
        )
        object.__setattr__(
            self,
            "postshock_temp_kev",
            _validate_positive(self.postshock_temp_kev, "postshock_temp_kev"),
        )
        comp = _require_finite_float(self.compression_ratio, "compression_ratio")
        if comp <= 1.0:
            raise ValueError(f"compression_ratio must be strictly greater than 1.0, got {self.compression_ratio!r}")
        object.__setattr__(self, "compression_ratio", comp)
        object.__setattr__(
            self,
            "ram_pressure_cgs",
            _validate_positive(self.ram_pressure_cgs, "ram_pressure_cgs"),
        )
        object.__setattr__(
            self,
            "postshock_entropy_kev_cm2",
            _validate_positive(self.postshock_entropy_kev_cm2, "postshock_entropy_kev_cm2"),
        )
        object.__setattr__(
            self,
            "accretion_luminosity_erg_s",
            _validate_positive(self.accretion_luminosity_erg_s, "accretion_luminosity_erg_s"),
        )
        object.__setattr__(self, "t_cool_gyr", _validate_positive(self.t_cool_gyr, "t_cool_gyr"))
        object.__setattr__(self, "t_comp_gyr", _validate_positive(self.t_comp_gyr, "t_comp_gyr"))
        object.__setattr__(
            self,
            "stability_ratio",
            _validate_positive(self.stability_ratio, "stability_ratio"),
        )
        if self.stability_regime not in SHOCK_STABILITY_REGIMES:
            raise ValueError(
                f"stability_regime must be one of {SHOCK_STABILITY_REGIMES}, got {self.stability_regime!r}"
            )


def evaluate_accretion_shock_state(
    v_vir_kms: float,
    mdot_bar_msun_yr: float,
    rho_infall_g_cm3: float,
    n_e_preshock_cm3: float,
    t_cool_gyr: float,
    t_comp_gyr: float,
    *,
    mu: float = DEFAULT_MU,
    gamma_ad: float = DEFAULT_GAMMA_AD,
) -> AccretionShockState:
    """Evaluate a complete validated :class:`AccretionShockState` at the virial radius.

    Combines :func:`virial_infall_velocity_kms`, :func:`virial_temperature_k`,
    :func:`accretion_shock_postshock_temp_k`, :func:`strong_shock_compression_ratio`,
    :func:`accretion_shock_ram_pressure_cgs`, :func:`postshock_entropy_kev_cm2`,
    :func:`accretion_shock_luminosity_erg_s`, and
    :func:`birnboim_dekel03_stability_ratio` into a single frozen dataclass.

    Parameters
    ----------
    v_vir_kms : float
        Halo virial circular velocity :math:`V_{\\rm vir}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    mdot_bar_msun_yr : float
        Baryonic accretion rate :math:`\\dot{M}_{\\rm bar}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    rho_infall_g_cm3 : float
        Pre-shock infalling gas mass density :math:`\\rho_{\\rm in}` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    n_e_preshock_cm3 : float
        Pre-shock electron number density :math:`n_{e,{\\rm pre}}` in
        :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    t_cool_gyr : float
        Post-shock radiative cooling time :math:`t_{\\rm cool}` in Gyr (:math:`> 0`).
    t_comp_gyr : float
        Post-shock compression time :math:`t_{\\rm comp}` in Gyr (:math:`> 0`).
    mu : float, optional
        Mean molecular weight :math:`\\mu` (:math:`> 0`). Default is ``0.59``.
    gamma_ad : float, optional
        Gas adiabatic index :math:`\\gamma` (:math:`> 1`). Default is ``5/3``.

    Returns
    -------
    AccretionShockState
        Validated immutable snapshot of the virial accretion shock.
    """
    v_vir = _validate_positive(v_vir_kms, "v_vir_kms")
    v_in = virial_infall_velocity_kms(v_vir)
    t_vir = virial_temperature_k(v_vir, mu=mu)
    t_sh = accretion_shock_postshock_temp_k(v_in, mu=mu, gamma_ad=gamma_ad)
    t_sh_kev = t_sh / KEV_TO_K
    r_sh = strong_shock_compression_ratio(gamma_ad)
    p_sh = accretion_shock_ram_pressure_cgs(rho_infall_g_cm3, v_in, gamma_ad=gamma_ad)
    k_sh = postshock_entropy_kev_cm2(v_in, n_e_preshock_cm3, mu=mu, gamma_ad=gamma_ad)
    l_acc = accretion_shock_luminosity_erg_s(mdot_bar_msun_yr, v_in)
    eps_sh, regime = birnboim_dekel03_stability_ratio(t_cool_gyr, t_comp_gyr)

    return AccretionShockState(
        v_vir_kms=v_vir,
        v_infall_kms=v_in,
        virial_temp_k=t_vir,
        postshock_temp_k=t_sh,
        postshock_temp_kev=t_sh_kev,
        compression_ratio=r_sh,
        ram_pressure_cgs=p_sh,
        postshock_entropy_kev_cm2=k_sh,
        accretion_luminosity_erg_s=l_acc,
        t_cool_gyr=_validate_positive(t_cool_gyr, "t_cool_gyr"),
        t_comp_gyr=_validate_positive(t_comp_gyr, "t_comp_gyr"),
        stability_ratio=eps_sh,
        stability_regime=regime,
    )
