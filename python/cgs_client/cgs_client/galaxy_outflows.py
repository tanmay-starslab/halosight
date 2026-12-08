"""Pure-Python galactic outflow energetics, loading factors, and ballistic fountain physics.

Zero-dependency, offline utilities for computing galactic outflow kinetic
luminosities, momentum fluxes, mass/momentum/energy loading factors relative to
core-collapse supernova feedback budgets, Chevalier & Clegg (1985) adiabatic
superwind terminal velocities, thin spherical shell mass outflow rates,
isothermal-sphere ballistic fountain turnaround radii, and AGN/starburst
radiation-pressure momentum boost factors without requiring ``astropy`` or
``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Chevalier, R. A., & Clegg, A. W. (1985), Nature, 317, 44 (analytic adiabatic
  starburst superwind solution and asymptotic terminal velocity
  :math:`v_\\infty = \\sqrt{2\\dot{E}/\\dot{M}}`).
- Murray, N., Quataert, E., & Thompson, T. A. (2005), ApJ, 618, 569
  (momentum-driven galactic winds and radiation-pressure momentum budgets).
- Rupke, D. S., Veilleux, S., & Sanders, D. B. (2005), ApJS, 160, 115
  (thin spherical shell mass, momentum, and energy outflow estimators).
- Cicone, C., et al. (2014), A&A, 562, A21 (molecular AGN outflow momentum
  boost factors :math:`\\dot{p}_{\\mathrm{out}} / (L_{\\mathrm{bol}}/c)`).
- Heckman, T. M., Alexandroff, R. M., Borthakur, S., Overzier, R., &
  Leitherer, C. (2015), ApJ, 809, 147 (systematic properties of starburst-driven
  galactic winds and loading factors).
- Chisholm, J., Tremonti, C. A., Leitherer, C., & Chen, Y. (2017), MNRAS, 469,
  4831 (mass outflow rates and covering fractions from UV absorption lines).
- Rupke, D. (2018), Galaxies, 6, 138 (review of galactic outflows and
  observational energetics).
- Veilleux, S., Maiolino, R., Bolatto, A. D., & Aalto, S. (2020), A&ARv, 28, 2
  (cool outflows in galaxies and their implications for feedback).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_E_SN_PER_MSUN_ERG",
    "DEFAULT_MU_H",
    "DEFAULT_P_SN_PER_MSUN_CGS",
    "G_CGS",
    "GM_SUN_CGS",
    "JULIAN_YEAR_S",
    "KM_CM",
    "KPC_CM",
    "MAX_TURNAROUND_EXPONENT",
    "MP_G",
    "MSUN_G",
    "PC_CM",
    "OutflowLoadingSummary",
    "chevalier_clegg85_terminal_velocity_kms",
    "eddington_momentum_flux_dyn",
    "isothermal_ballistic_turnaround_radius_kpc",
    "momentum_boost_factor",
    "outflow_kinetic_luminosity_erg_s",
    "outflow_loading_factors",
    "outflow_momentum_flux_dyn",
    "shell_mass_outflow_rate_msun_yr",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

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

#: Canonical core-collapse supernova energy per solar mass of stars formed [erg Msun^-1]
#: (10^51 erg per 100 Msun of stars formed; e.g., Veilleux et al. 2020).
DEFAULT_E_SN_PER_MSUN_ERG: float = 1.0e49

#: Canonical supernova radial momentum budget per solar mass of stars formed [g cm s^-1 Msun^-1].
DEFAULT_P_SN_PER_MSUN_CGS: float = 3.0e43

#: Default mean atomic weight per hydrogen nucleus including helium (solar/cosmic abundance).
DEFAULT_MU_H: float = 1.4

#: Maximum allowed exponent v_launch^2 / (2 * v_circ^2) in the isothermal turnaround formula
#: to prevent floating-point overflow.
MAX_TURNAROUND_EXPONENT: float = 500.0


@dataclass(frozen=True)
class OutflowLoadingSummary:
    """Dimensionless outflow loading factors and underlying CGS energy/momentum rates.

    Attributes
    ----------
    eta_m : float
        Mass-loading factor :math:`\\eta_M = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`.
    eta_p : float
        Momentum-loading factor :math:`\\eta_p = \\dot{p}_{\\mathrm{out}} / \\dot{p}_{\\mathrm{SN}}`.
    eta_e : float
        Energy-loading factor :math:`\\eta_E = \\dot{E}_{\\mathrm{kin}} / \\dot{E}_{\\mathrm{SN}}`.
    kinetic_luminosity_erg_s : float
        Outflow kinetic luminosity :math:`\\dot{E}_{\\mathrm{kin}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    momentum_flux_dyn : float
        Outflow momentum flux :math:`\\dot{p}_{\\mathrm{out}}` in :math:`\\mathrm{dyn}`.
    sn_energy_rate_erg_s : float
        Core-collapse supernova mechanical energy injection rate
        :math:`\\dot{E}_{\\mathrm{SN}}` in :math:`\\mathrm{erg\\,s^{-1}}`.
    sn_momentum_rate_dyn : float
        Core-collapse supernova radial momentum injection rate
        :math:`\\dot{p}_{\\mathrm{SN}}` in :math:`\\mathrm{dyn}`.
    """

    eta_m: float
    eta_p: float
    eta_e: float
    kinetic_luminosity_erg_s: float
    momentum_flux_dyn: float
    sn_energy_rate_erg_s: float
    sn_momentum_rate_dyn: float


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


def _validate_covering_fraction(value: float, name: str = "covering_omega_over_4pi") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _mdot_cgs(mdot_msun_yr: float) -> float:
    return mdot_msun_yr * (MSUN_G / JULIAN_YEAR_S)


def outflow_kinetic_luminosity_erg_s(mdot_out_msun_yr: float, v_out_kms: float) -> float:
    """Compute galactic outflow bulk kinetic luminosity :math:`\\dot{E}_{\\mathrm{kin}}`.

    Evaluates the mechanical energy flux carried by an outflow with mass outflow
    rate :math:`\\dot{M}_{\\mathrm{out}}` and bulk velocity :math:`v_{\\mathrm{out}}`
    (Rupke, Veilleux & Sanders 2005; Heckman et al. 2015; Rupke 2018):

    .. math::
        \\dot{E}_{\\mathrm{kin}} = \\frac{1}{2} \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}^2

    Parameters
    ----------
    mdot_out_msun_yr : float
        Mass outflow rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    v_out_kms : float
        Bulk outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Kinetic luminosity :math:`\\dot{E}_{\\mathrm{kin}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    mdot = _validate_positive(mdot_out_msun_yr, "mdot_out_msun_yr")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    mdot_g_s = _mdot_cgs(mdot)
    v_cm_s = v_out * KM_CM
    return 0.5 * mdot_g_s * v_cm_s * v_cm_s


def outflow_momentum_flux_dyn(mdot_out_msun_yr: float, v_out_kms: float) -> float:
    """Compute galactic outflow momentum flux :math:`\\dot{p}_{\\mathrm{out}}`.

    Evaluates the radial momentum injection rate carried by an outflow
    (Murray, Quataert & Thompson 2005; Rupke 2018; Veilleux et al. 2020):

    .. math::
        \\dot{p}_{\\mathrm{out}} = \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}

    Parameters
    ----------
    mdot_out_msun_yr : float
        Mass outflow rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    v_out_kms : float
        Bulk outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Momentum flux :math:`\\dot{p}_{\\mathrm{out}}` in :math:`\\mathrm{dyn}`
        (:math:`\\mathrm{g\\,cm\\,s^{-2}}`).
    """
    mdot = _validate_positive(mdot_out_msun_yr, "mdot_out_msun_yr")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    return _mdot_cgs(mdot) * (v_out * KM_CM)


def outflow_loading_factors(
    mdot_out_msun_yr: float,
    v_out_kms: float,
    sfr_msun_yr: float,
    *,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
    p_sn_per_msun_cgs: float = DEFAULT_P_SN_PER_MSUN_CGS,
) -> OutflowLoadingSummary:
    """Compute mass, momentum, and energy loading factors relative to CCSN feedback.

    Evaluates the dimensionless outflow loading factors normalized to the star
    formation rate and core-collapse supernova (CCSN) energy and momentum
    budgets (Heckman et al. 2015; Rupke 2018; Veilleux et al. 2020):

    .. math::
        \\eta_M = \\frac{\\dot{M}_{\\mathrm{out}}}{\\mathrm{SFR}}, \\qquad
        \\eta_p = \\frac{\\dot{p}_{\\mathrm{out}}}{\\mathrm{SFR} \\cdot (p_{\\mathrm{SN}} / M_\\odot)}, \\qquad
        \\eta_E = \\frac{\\dot{E}_{\\mathrm{kin}}}{\\mathrm{SFR} \\cdot (E_{\\mathrm{SN}} / M_\\odot)}

    The default CCSN energy budget is :math:`10^{49}\\,\\mathrm{erg}\\,M_\\odot^{-1}`,
    corresponding to one :math:`10^{51}\\,\\mathrm{erg}` supernova per
    :math:`100\\,M_\\odot` of stars formed.

    Parameters
    ----------
    mdot_out_msun_yr : float
        Mass outflow rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    v_out_kms : float
        Bulk outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sfr_msun_yr : float
        Star formation rate :math:`\\mathrm{SFR}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    e_sn_per_msun_erg : float, optional
        Supernova mechanical energy per solar mass of stars formed in
        :math:`\\mathrm{erg}\\,M_\\odot^{-1}` (:math:`> 0`, default ``1.0e49``).
    p_sn_per_msun_cgs : float, optional
        Supernova radial momentum per solar mass of stars formed in
        :math:`\\mathrm{g\\,cm\\,s^{-1}}\\,M_\\odot^{-1}` (:math:`> 0`,
        default ``3.0e43``).

    Returns
    -------
    OutflowLoadingSummary
        Frozen dataclass containing ``eta_m``, ``eta_p``, ``eta_e``, and the
        underlying CGS outflow and supernova rates.
    """
    mdot = _validate_positive(mdot_out_msun_yr, "mdot_out_msun_yr")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    e_sn = _validate_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")
    p_sn = _validate_positive(p_sn_per_msun_cgs, "p_sn_per_msun_cgs")

    e_dot_kin = outflow_kinetic_luminosity_erg_s(mdot, v_out)
    p_dot_out = outflow_momentum_flux_dyn(mdot, v_out)

    sfr_msun_s = sfr / JULIAN_YEAR_S
    e_dot_sn = sfr_msun_s * e_sn
    p_dot_sn = sfr_msun_s * p_sn

    return OutflowLoadingSummary(
        eta_m=mdot / sfr,
        eta_p=p_dot_out / p_dot_sn,
        eta_e=e_dot_kin / e_dot_sn,
        kinetic_luminosity_erg_s=e_dot_kin,
        momentum_flux_dyn=p_dot_out,
        sn_energy_rate_erg_s=e_dot_sn,
        sn_momentum_rate_dyn=p_dot_sn,
    )


def chevalier_clegg85_terminal_velocity_kms(
    energy_loading_alpha: float,
    mass_loading_beta: float,
    *,
    e_sn_per_msun_erg: float = DEFAULT_E_SN_PER_MSUN_ERG,
) -> float:
    """Compute Chevalier & Clegg (1985) adiabatic starburst wind terminal velocity.

    Evaluates the asymptotic supersonic velocity :math:`v_\\infty` of a steady,
    adiabatic, spherically symmetric starburst superwind parameterized by energy
    thermalization efficiency :math:`\\alpha` and mass-loading factor
    :math:`\\beta` (Chevalier & Clegg 1985, Nature, 317, 44; Heckman et al.
    2015; Veilleux et al. 2020):

    .. math::
        v_\\infty = \\sqrt{\\frac{2 \\dot{E}}{\\dot{M}}}
                  = \\sqrt{2 \\frac{\\alpha}{\\beta} \\frac{E_{\\mathrm{SN}} / M_\\odot}{M_\\odot}}

    For :math:`\\alpha / \\beta = 1` and
    :math:`E_{\\mathrm{SN}} / M_\\odot = 10^{49}\\,\\mathrm{erg}\\,M_\\odot^{-1}`,
    this yields :math:`v_\\infty \\approx 1002.9\\,\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    energy_loading_alpha : float
        Supernova energy thermalization / loading factor :math:`\\alpha` (:math:`> 0`).
    mass_loading_beta : float
        Wind mass-loading factor :math:`\\beta = \\dot{M} / \\mathrm{SFR}` (:math:`> 0`).
    e_sn_per_msun_erg : float, optional
        Supernova energy per solar mass of stars formed in
        :math:`\\mathrm{erg}\\,M_\\odot^{-1}` (:math:`> 0`, default ``1.0e49``).

    Returns
    -------
    float
        Asymptotic wind terminal velocity :math:`v_\\infty` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    alpha = _validate_positive(energy_loading_alpha, "energy_loading_alpha")
    beta = _validate_positive(mass_loading_beta, "mass_loading_beta")
    e_sn = _validate_positive(e_sn_per_msun_erg, "e_sn_per_msun_erg")

    v_inf_cm_s = math.sqrt(2.0 * (alpha / beta) * (e_sn / MSUN_G))
    return v_inf_cm_s / KM_CM


def shell_mass_outflow_rate_msun_yr(
    n_h_cm2: float,
    r_out_kpc: float,
    v_out_kms: float,
    *,
    covering_omega_over_4pi: float = 1.0,
    mu_h: float = DEFAULT_MU_H,
) -> float:
    """Estimate mass outflow rate for a thin spherical shell geometry.

    Evaluates the standard absorption-line thin-shell estimator for a wind with
    total hydrogen column density :math:`N_H`, outflow radius :math:`R_{\\mathrm{out}}`,
    bulk velocity :math:`v_{\\mathrm{out}}`, and solid-angle covering fraction
    :math:`C_\\Omega = \\Omega / (4\\pi)` (Rupke, Veilleux & Sanders 2005;
    Chisholm et al. 2017; Rupke 2018):

    .. math::
        \\dot{M}_{\\mathrm{out}} = 4\\pi C_\\Omega \\mu_H m_p N_H R_{\\mathrm{out}} v_{\\mathrm{out}}

    Parameters
    ----------
    n_h_cm2 : float
        Total hydrogen column density :math:`N_H` in :math:`\\mathrm{cm}^{-2}`
        (:math:`> 0`).
    r_out_kpc : float
        Characteristic outflow shell radius :math:`R_{\\mathrm{out}}` in
        :math:`\\mathrm{kpc}` (:math:`> 0`).
    v_out_kms : float
        Outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    covering_omega_over_4pi : float, optional
        Solid-angle covering fraction :math:`C_\\Omega = \\Omega / (4\\pi)` in
        :math:`(0, 1]` (default ``1.0``).
    mu_h : float, optional
        Mean atomic weight per hydrogen nucleus in units of :math:`m_p`
        (:math:`> 0`, default ``1.4`` to account for helium).

    Returns
    -------
    float
        Mass outflow rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    """
    n_h = _validate_positive(n_h_cm2, "n_h_cm2")
    r_out = _validate_positive(r_out_kpc, "r_out_kpc")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    c_omega = _validate_covering_fraction(covering_omega_over_4pi, "covering_omega_over_4pi")
    mu_h_val = _validate_positive(mu_h, "mu_h")

    mdot_g_s = 4.0 * math.pi * c_omega * mu_h_val * MP_G * n_h * (r_out * KPC_CM) * (v_out * KM_CM)
    return mdot_g_s * (JULIAN_YEAR_S / MSUN_G)


def isothermal_ballistic_turnaround_radius_kpc(
    r_launch_kpc: float,
    v_launch_kms: float,
    v_circ_kms: float,
) -> float:
    """Compute exact radial turnaround radius in a singular isothermal sphere potential.

    For a ballistic cloud launched radially outward from :math:`r_{\\mathrm{launch}}`
    with speed :math:`v_{\\mathrm{launch}}` in a singular isothermal sphere halo
    with circular velocity :math:`v_c` and gravitational potential
    :math:`\\Phi(r) = v_c^2 \\ln(r / r_0)` (Murray, Quataert & Thompson 2005;
    Veilleux et al. 2020), energy conservation
    :math:`\\frac{1}{2} v_{\\mathrm{launch}}^2 = v_c^2 \\ln(r_{\\mathrm{turn}} / r_{\\mathrm{launch}})`
    gives:

    .. math::
        r_{\\mathrm{turn}} = r_{\\mathrm{launch}} \\exp\\!\\left(
            \\frac{v_{\\mathrm{launch}}^2}{2 v_c^2}
        \\right)

    When :math:`v_{\\mathrm{launch}} = v_c`, this reduces exactly to
    :math:`r_{\\mathrm{turn}} = r_{\\mathrm{launch}} \\sqrt{e}`.

    Parameters
    ----------
    r_launch_kpc : float
        Launch radius :math:`r_{\\mathrm{launch}}` in :math:`\\mathrm{kpc}` (:math:`> 0`).
    v_launch_kms : float
        Radial launch velocity :math:`v_{\\mathrm{launch}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    v_circ_kms : float
        Isothermal halo circular velocity :math:`v_c` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Maximum ballistic turnaround radius :math:`r_{\\mathrm{turn}}` in
        :math:`\\mathrm{kpc}`.

    Raises
    ------
    ValueError
        If any input is invalid, if the exponent
        :math:`v_{\\mathrm{launch}}^2 / (2 v_c^2) > 500`, or if the resulting
        turnaround radius overflows IEEE-754 finite float range.
    """
    r_launch = _validate_positive(r_launch_kpc, "r_launch_kpc")
    v_launch = _validate_positive(v_launch_kms, "v_launch_kms")
    v_circ = _validate_positive(v_circ_kms, "v_circ_kms")

    ratio = v_launch / v_circ
    exponent = 0.5 * ratio * ratio
    if exponent > MAX_TURNAROUND_EXPONENT:
        raise ValueError(
            "ballistic turnaround exponent v_launch^2 / (2 * v_circ^2) exceeds "
            f"{MAX_TURNAROUND_EXPONENT:g} (got {exponent:.6g}); cloud effectively escapes"
        )
    r_turn = r_launch * math.exp(exponent)
    if not math.isfinite(r_turn):
        raise ValueError("isothermal_ballistic_turnaround_radius_kpc overflowed to a non-finite value")
    return r_turn


def eddington_momentum_flux_dyn(l_bol_erg_s: float) -> float:
    """Compute single-scattering radiation momentum flux :math:`L_{\\mathrm{bol}} / c`.

    Evaluates the radiative momentum injection rate associated with a bolometric
    luminosity :math:`L_{\\mathrm{bol}}` (Murray, Quataert & Thompson 2005;
    Cicone et al. 2014; Veilleux et al. 2020):

    .. math::
        \\dot{p}_{\\mathrm{rad}} = \\frac{L_{\\mathrm{bol}}}{c}

    Parameters
    ----------
    l_bol_erg_s : float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Radiative momentum flux :math:`L_{\\mathrm{bol}} / c` in
        :math:`\\mathrm{dyn}`.
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    return l_bol / C_CM_S


def momentum_boost_factor(pdot_out_dyn: float, l_bol_erg_s: float) -> float:
    """Compute outflow momentum boost factor :math:`\\dot{p}_{\\mathrm{out}} / (L_{\\mathrm{bol}}/c)`.

    Diagnoses whether an AGN or starburst outflow is consistent with
    single-scattering momentum driving (:math:`\\sim 1`) versus energy-conserving
    shocked-wind driving or optically thick infrared trapping (:math:`\\gg 1`,
    typically :math:`\\sim 10`--:math:`20` in luminous quasars; Cicone et al.
    2014; Veilleux et al. 2020):

    .. math::
        \\mathcal{B}_p = \\frac{\\dot{p}_{\\mathrm{out}}}{L_{\\mathrm{bol}} / c}

    Parameters
    ----------
    pdot_out_dyn : float
        Observed or modeled outflow momentum flux :math:`\\dot{p}_{\\mathrm{out}}`
        in :math:`\\mathrm{dyn}` (:math:`> 0`).
    l_bol_erg_s : float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless momentum boost factor
        :math:`\\dot{p}_{\\mathrm{out}} / (L_{\\mathrm{bol}} / c)`.
    """
    pdot_out = _validate_positive(pdot_out_dyn, "pdot_out_dyn")
    pdot_rad = eddington_momentum_flux_dyn(l_bol_erg_s)
    return pdot_out / pdot_rad
