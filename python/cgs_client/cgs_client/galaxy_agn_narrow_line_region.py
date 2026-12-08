"""Pure-Python AGN Narrow-Line Region (NLR) scaling relations and ionized outflow energetics.

Zero-dependency, offline utilities for active galactic nucleus (AGN) narrow-line
region (NLR) diagnostics, [O III] 5007 Å bolometric corrections, NLR size-luminosity
scaling, ionized gas mass estimators, emission-line kinematics, and outflow
energetics without requiring ``astropy`` or ``scipy``:

- Bolometric luminosity from observed or dust-corrected [O III] 5007 Å luminosity
  (Heckman et al. 2004; Kauffmann & Heckman 2009; Lamastra et al. 2009).
- NLR radius–[O III] luminosity relation and its exact inverse (Liu et al. 2013,
  Eq. 2).
- Case B recombination ionized gas mass from Hβ 4861 Å luminosity
  (Osterbrock & Ferland 2006, Table 4.2).
- Ionized outflow gas mass from [O III] 5007 Å luminosity, electron density, and
  gas-phase metallicity (Carniani et al. 2015, Eq. 5).
- Outflow mass-loss rate, kinetic power, momentum rate, momentum boost factor,
  and mechanical-to-radiative coupling efficiency
  (Di Matteo et al. 2005; Fiore et al. 2017).
- Non-parametric emission-line width :math:`W_{80}` to Gaussian velocity
  dispersion :math:`\\sigma_v` conversion and its exact inverse.

References
----------
- Heckman, T. M., Kauffmann, G., Brinchmann, J., Charlot, S., Tremonti, C., &
  White, S. D. M. (2004), ApJ, 613, 109 ([O III] 5007 Å bolometric correction
  :math:`C_{[\\mathrm{O\\,III}]} \\approx 3500` for observed, uncorrected
  luminosity).
- Di Matteo, T., Springel, V., & Hernquist, L. (2005), Nature, 433, 604
  (AGN mechanical-to-radiative feedback coupling efficiency
  :math:`\\epsilon_{\\mathrm{kin}} \\sim 0.005\\text{--}0.05`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed. (University Science Books), Table 4.2
  (Case B Hβ effective recombination coefficient
  :math:`\\alpha_{\\mathrm{H}\\beta}^{\\mathrm{eff}} = 3.03 \\times 10^{-14}\\,
  \\mathrm{cm^3\\,s^{-1}}` at :math:`T = 10^4\\,\\mathrm{K}`).
- Kauffmann, G., & Heckman, T. M. (2009), MNRAS, 397, 135 (extinction-corrected
  [O III] bolometric correction :math:`C_{[\\mathrm{O\\,III}]} \\approx 600`).
- Lamastra, A., Bianchi, S., Matt, G., Perola, G. C., Barcons, X., & Carrera,
  F. J. (2009), A&A, 504, 73, Table 1 (luminosity-dependent extinction-corrected
  [O III] bolometric correction).
- Liu, G., Zakamska, N. L., Greene, J. E., Nesvadba, N. P. H., & Liu, X. (2013),
  MNRAS, 430, 2327, Eq. 2 (NLR radius–[O III] luminosity relation
  :math:`\\log_{10}(R_{\\mathrm{NLR}}/\\mathrm{pc}) = 0.250 \\log_{10}
  (L_{[\\mathrm{O\\,III}]}/10^{42}\\,\\mathrm{erg\\,s^{-1}}) + 3.746`).
- Carniani, S., Marconi, A., Maiolino, R., et al. (2015), A&A, 580, A102, Eq. 5
  ([O III] ionized outflow gas mass calibration).
- Fiore, F., Feruglio, C., Shankar, F., et al. (2017), A&A, 601, A143, Eqs. 1–2
  (AGN-driven ionized outflow energetics and coupling efficiency).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CARNIANI15_REF_LOIII_ERG_S",
    "CARNIANI15_REF_MASS_MSUN",
    "CARNIANI15_REF_NE_CM3",
    "CASE_B_ALPHA_HB_EFF_1E4K_CM3_S",
    "DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT",
    "DEFAULT_OUTFLOW_GEOMETRY_FACTOR",
    "GAUSSIAN_W80_TO_SIGMA",
    "HBETA_ENERGY_ERG",
    "HBETA_MASS_PREFACTOR_MSUN_CM3_PER_ERG_S",
    "HBETA_WAVELENGTH_CM",
    "HECKMAN04_C_OIII_DUST_CORRECTED",
    "HECKMAN04_C_OIII_OBSERVED",
    "JULIAN_YEAR_S",
    "LAMASTRA09_C_OIII_HIGH",
    "LAMASTRA09_C_OIII_LOW",
    "LAMASTRA09_C_OIII_MID",
    "LIU13_LOG10_L0_ERG_S",
    "LIU13_LOG10_R0_PC",
    "LIU13_SLOPE",
    "PARSEC_CM",
    "PLANCK_ERG_S",
    "PROTON_MASS_G",
    "SOLAR_MASS_G",
    "SPEED_OF_LIGHT_CM_S",
    "AGNNLRSummary",
    "OutflowEnergetics",
    "carniani15_ionized_mass_from_oiii_msun",
    "heckman04_lbol_from_oiii_erg_s",
    "ionized_gas_mass_from_hbeta_msun",
    "lamastra09_lbol_from_oiii_erg_s",
    "liu13_nlr_radius_pc",
    "liu13_oiii_luminosity_from_radius_erg_s",
    "nlr_outflow_coupling_efficiency",
    "nlr_outflow_energetics",
    "oiii_w80_to_velocity_dispersion_kms",
    "summarize_agn_nlr",
    "velocity_dispersion_to_oiii_w80_kms",
]

#: Planck constant in CGS [erg s] (CODATA 2018 exact).
PLANCK_ERG_S: float = 6.626_070_15e-27

#: Speed of light in vacuum in CGS [cm s^-1] (exact).
SPEED_OF_LIGHT_CM_S: float = 2.997_924_58e10

#: Proton mass in CGS [g] (CODATA 2018).
PROTON_MASS_G: float = 1.672_621_923_69e-24

#: Nominal solar mass in CGS [g] (IAU 2015 Resolution B3).
SOLAR_MASS_G: float = 1.988_409_870_698_051e33

#: Parsec in CGS [cm] (IAU 2012 exact).
PARSEC_CM: float = 3.085_677_581_491_367_3e18

#: Julian year in seconds [s] (365.25 days exact).
JULIAN_YEAR_S: float = 31_557_600.0

#: Optical H-beta 4861.33 Å wavelength in CGS [cm].
HBETA_WAVELENGTH_CM: float = 4861.33e-8

#: Energy of a single H-beta photon h * c / lambda_Hbeta [erg].
HBETA_ENERGY_ERG: float = PLANCK_ERG_S * SPEED_OF_LIGHT_CM_S / HBETA_WAVELENGTH_CM

#: Case B H-beta effective recombination coefficient at T = 10^4 K, n_e = 10^2 cm^-3
#: [cm^3 s^-1] (Osterbrock & Ferland 2006, Table 4.2).
CASE_B_ALPHA_HB_EFF_1E4K_CM3_S: float = 3.03e-14

#: Default mean molecular weight per hydrogen ion (including cosmic He) for ionized gas.
DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT: float = 1.4

#: Exact Case B H-beta ionized gas mass prefactor [M_sun cm^-3 (erg s^-1)^-1]
#: at T = 10^4 K and mu = 1.4: (mu * m_p) / (h * nu_Hb * alpha_Hb_eff * M_sun).
HBETA_MASS_PREFACTOR_MSUN_CM3_PER_ERG_S: float = (DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT * PROTON_MASS_G) / (
    HBETA_ENERGY_ERG * CASE_B_ALPHA_HB_EFF_1E4K_CM3_S * SOLAR_MASS_G
)

#: Heckman et al. (2004, ApJ, 613, 109) bolometric correction for observed (uncorrected) L_[O III].
HECKMAN04_C_OIII_OBSERVED: float = 3500.0

#: Kauffmann & Heckman (2009, MNRAS, 397, 135) bolometric correction for dust-corrected L_[O III].
HECKMAN04_C_OIII_DUST_CORRECTED: float = 600.0

#: Lamastra et al. (2009, A&A, 504, 73, Table 1) extinction-corrected bolometric
#: correction for log10(L_[O III] / erg s^-1) < 40.
LAMASTRA09_C_OIII_LOW: float = 87.0

#: Lamastra et al. (2009, Table 1) extinction-corrected bolometric correction
#: for 40 <= log10(L_[O III] / erg s^-1) < 42.
LAMASTRA09_C_OIII_MID: float = 142.0

#: Lamastra et al. (2009, Table 1) extinction-corrected bolometric correction
#: for log10(L_[O III] / erg s^-1) >= 42.
LAMASTRA09_C_OIII_HIGH: float = 454.0

#: Liu et al. (2013, MNRAS, 430, 2327, Eq. 2) NLR size-luminosity zero-point log10(R_0 / pc).
LIU13_LOG10_R0_PC: float = 3.746

#: Liu et al. (2013, Eq. 2) NLR size-luminosity power-law slope.
LIU13_SLOPE: float = 0.250

#: Liu et al. (2013, Eq. 2) NLR size-luminosity pivot log10(L_0 / erg s^-1).
LIU13_LOG10_L0_ERG_S: float = 42.0

#: Carniani et al. (2015, A&A, 580, A102, Eq. 5) reference ionized gas mass [M_sun].
CARNIANI15_REF_MASS_MSUN: float = 4.0e7

#: Carniani et al. (2015, Eq. 5) reference [O III] luminosity [erg s^-1].
CARNIANI15_REF_LOIII_ERG_S: float = 1.0e44

#: Carniani et al. (2015, Eq. 5) reference electron density [cm^-3].
CARNIANI15_REF_NE_CM3: float = 500.0

#: Exact ratio W_80 / sigma_v = 2 * sqrt(2) * erfinv(0.8) for a Gaussian line profile.
GAUSSIAN_W80_TO_SIGMA: float = 2.563_103_131_089_201_2

#: Default outflow geometry factor B = 3 for a uniformly filled sphere/cone
#: (Maiolino et al. 2012; Fiore et al. 2017, Eq. 1).
DEFAULT_OUTFLOW_GEOMETRY_FACTOR: float = 3.0


@dataclass(frozen=True)
class OutflowEnergetics:
    """Derived physical energetics of an AGN-driven ionized outflow.

    Attributes
    ----------
    m_out_msun : float
        Ionized outflow gas mass :math:`M_{\\mathrm{out}}` in :math:`M_\\odot`.
    v_out_kms : float
        Characteristic outflow velocity :math:`v_{\\mathrm{out}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    r_out_pc : float
        Outflow radial extent :math:`R_{\\mathrm{out}}` in :math:`\\mathrm{pc}`.
    geometry_factor : float
        Dimensionless geometry factor :math:`B` in
        :math:`\\dot{M}_{\\mathrm{out}} = B M_{\\mathrm{out}} v_{\\mathrm{out}} /
        R_{\\mathrm{out}}` (3 for a uniformly filled cone/sphere; 1 for a thin shell).
    mass_outflow_rate_msun_yr : float
        Mass outflow rate :math:`\\dot{M}_{\\mathrm{out}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    kinetic_power_erg_s : float
        Outflow kinetic power :math:`\\dot{E}_{\\mathrm{kin}} = \\frac{1}{2}
        \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}^2` in :math:`\\mathrm{erg\\,s^{-1}}`.
    momentum_rate_dyne : float
        Outflow momentum flux :math:`\\dot{P}_{\\mathrm{out}} =
        \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}` in :math:`\\mathrm{dyne}`
        (:math:`\\mathrm{g\\,cm\\,s^{-2}}`).
    coupling_efficiency : float | None
        Mechanical-to-radiative coupling efficiency
        :math:`\\epsilon_{\\mathrm{kin}} = \\dot{E}_{\\mathrm{kin}} / L_{\\mathrm{bol}}`,
        or ``None`` if ``l_bol_erg_s`` was not supplied.
    momentum_boost_factor : float | None
        Momentum boost factor :math:`\\dot{P}_{\\mathrm{out}} / (L_{\\mathrm{bol}} / c)`,
        or ``None`` if ``l_bol_erg_s`` was not supplied.
    """

    m_out_msun: float
    v_out_kms: float
    r_out_pc: float
    geometry_factor: float
    mass_outflow_rate_msun_yr: float
    kinetic_power_erg_s: float
    momentum_rate_dyne: float
    coupling_efficiency: float | None = None
    momentum_boost_factor: float | None = None


@dataclass(frozen=True)
class AGNNLRSummary:
    """Summary of derived AGN Narrow-Line Region (NLR) properties.

    Attributes
    ----------
    l_oiii_erg_s : float
        [O III] 5007 Å luminosity :math:`L_{[\\mathrm{O\\,III}]}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    dust_corrected : bool
        Whether ``l_oiii_erg_s`` is extinction-corrected (``True`` ->
        :math:`C = 600`; ``False`` -> :math:`C = 3500`).
    l_bol_erg_s : float
        AGN bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (Heckman et al. 2004; Kauffmann & Heckman 2009).
    r_nlr_pc : float
        Expected NLR radius :math:`R_{\\mathrm{NLR}}` in :math:`\\mathrm{pc}`
        from Liu et al. (2013, Eq. 2).
    m_ion_oiii_msun : float | None
        Ionized gas mass from [O III] in :math:`M_\\odot` (Carniani et al. 2015,
        Eq. 5), or ``None`` if ``n_e_cm3`` was not supplied.
    m_ion_hbeta_msun : float | None
        Case B ionized gas mass from Hβ in :math:`M_\\odot` (Osterbrock & Ferland
        2006), or ``None`` if ``l_hbeta_erg_s`` or ``n_e_cm3`` was not supplied.
    sigma_v_kms : float | None
        Gaussian velocity dispersion :math:`\\sigma_v` in :math:`\\mathrm{km\\,s^{-1}}`
        from :math:`W_{80}`, or ``None`` if ``w80_kms`` was not supplied.
    outflow : OutflowEnergetics | None
        Ionized outflow energetics (using :math:`M_{\\mathrm{ion, [O\\,III]}}` and
        :math:`R_{\\mathrm{NLR}}` unless overridden), or ``None`` if ``n_e_cm3``
        or ``v_out_kms`` was not supplied.
    """

    l_oiii_erg_s: float
    dust_corrected: bool
    l_bol_erg_s: float
    r_nlr_pc: float
    m_ion_oiii_msun: float | None = None
    m_ion_hbeta_msun: float | None = None
    sigma_v_kms: float | None = None
    outflow: OutflowEnergetics | None = None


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


def _validate_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def heckman04_lbol_from_oiii_erg_s(
    l_oiii_erg_s: float,
    *,
    dust_corrected: bool = False,
) -> float:
    """Estimate AGN bolometric luminosity from [O III] 5007 Å luminosity.

    Implements the linear bolometric correction
    :math:`L_{\\mathrm{bol}} = C_{[\\mathrm{O\\,III}]} \\, L_{[\\mathrm{O\\,III}]}`
    with :math:`C_{[\\mathrm{O\\,III}]} = 3500` for observed (uncorrected)
    [O III] luminosity (Heckman et al. 2004, ApJ, 613, 109) and
    :math:`C_{[\\mathrm{O\\,III}]} = 600` for extinction-corrected [O III]
    luminosity (Kauffmann & Heckman 2009, MNRAS, 397, 135).

    Parameters
    ----------
    l_oiii_erg_s : float
        [O III] 5007 Å luminosity :math:`L_{[\\mathrm{O\\,III}]}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be strictly positive and finite).
    dust_corrected : bool, optional
        If ``False`` (default), treat ``l_oiii_erg_s`` as observed (uncorrected)
        and apply :math:`C = 3500`. If ``True``, treat ``l_oiii_erg_s`` as
        dust-extinction-corrected and apply :math:`C = 600`.

    Returns
    -------
    float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``l_oiii_erg_s`` is not a strictly positive finite real number, or if
        ``dust_corrected`` is not a ``bool``.
    """
    l_oiii = _validate_positive(l_oiii_erg_s, "l_oiii_erg_s")
    corrected = _validate_bool(dust_corrected, "dust_corrected")
    coeff = HECKMAN04_C_OIII_DUST_CORRECTED if corrected else HECKMAN04_C_OIII_OBSERVED
    return coeff * l_oiii


def lamastra09_lbol_from_oiii_erg_s(l_oiii_corr_erg_s: float) -> float:
    """Estimate AGN bolometric luminosity using Lamastra et al. (2009) bins.

    Applies the luminosity-dependent bolometric correction for
    extinction-corrected [O III] 5007 Å luminosity from Lamastra et al.
    (2009, A&A, 504, 73, Table 1), calibrated over
    :math:`10^{38} \\le L_{[\\mathrm{O\\,III}]} / (\\mathrm{erg\\,s^{-1}}) \\le 10^{44}`:

    - :math:`C = 87` for :math:`\\log_{10} L_{[\\mathrm{O\\,III}]} < 40`
    - :math:`C = 142` for :math:`40 \\le \\log_{10} L_{[\\mathrm{O\\,III}]} < 42`
    - :math:`C = 454` for :math:`\\log_{10} L_{[\\mathrm{O\\,III}]} \\ge 42`

    Parameters
    ----------
    l_oiii_corr_erg_s : float
        Extinction-corrected [O III] 5007 Å luminosity in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be strictly positive and finite).

    Returns
    -------
    float
        Bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``l_oiii_corr_erg_s`` is not a strictly positive finite real number.
    """
    l_oiii = _validate_positive(l_oiii_corr_erg_s, "l_oiii_corr_erg_s")
    log10_l = math.log10(l_oiii)
    if log10_l < 40.0:
        coeff = LAMASTRA09_C_OIII_LOW
    elif log10_l < 42.0:
        coeff = LAMASTRA09_C_OIII_MID
    else:
        coeff = LAMASTRA09_C_OIII_HIGH
    return coeff * l_oiii


def liu13_nlr_radius_pc(
    l_oiii_erg_s: float,
    *,
    log10_r0_pc: float = LIU13_LOG10_R0_PC,
    slope: float = LIU13_SLOPE,
    log10_l0_erg_s: float = LIU13_LOG10_L0_ERG_S,
) -> float:
    """Compute the AGN Narrow-Line Region radius from [O III] luminosity.

    Implements Liu et al. (2013, MNRAS, 430, 2327, Eq. 2):

    .. math::

        \\log_{10}\\left(\\frac{R_{\\mathrm{NLR}}}{\\mathrm{pc}}\\right)
        = \\alpha \\, \\log_{10}\\left(
            \\frac{L_{[\\mathrm{O\\,III}]}}{10^{\\log_{10} L_0}}
          \\right) + \\log_{10} R_0

    with default parameters :math:`\\alpha = 0.250`,
    :math:`\\log_{10}(L_0 / \\mathrm{erg\\,s^{-1}}) = 42.0`, and
    :math:`\\log_{10}(R_0 / \\mathrm{pc}) = 3.746`, yielding
    :math:`R_{\\mathrm{NLR}} \\approx 5.57\\,\\mathrm{kpc}` at
    :math:`L_{[\\mathrm{O\\,III}]} = 10^{42}\\,\\mathrm{erg\\,s^{-1}}`.

    Parameters
    ----------
    l_oiii_erg_s : float
        [O III] 5007 Å luminosity :math:`L_{[\\mathrm{O\\,III}]}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (must be strictly positive and finite).
    log10_r0_pc : float, optional
        Zero-point :math:`\\log_{10}(R_0 / \\mathrm{pc})` (default ``3.746``).
    slope : float, optional
        Power-law slope :math:`\\alpha` (default ``0.250``).
    log10_l0_erg_s : float, optional
        Pivot luminosity :math:`\\log_{10}(L_0 / \\mathrm{erg\\,s^{-1}})`
        (default ``42.0``).

    Returns
    -------
    float
        NLR radius :math:`R_{\\mathrm{NLR}}` in :math:`\\mathrm{pc}`.

    Raises
    ------
    ValueError
        If ``l_oiii_erg_s`` is not strictly positive and finite, if any scaling
        parameter is non-finite or boolean, or if the resulting radius overflows
        floating-point representation.
    """
    l_oiii = _validate_positive(l_oiii_erg_s, "l_oiii_erg_s")
    r0 = _require_finite_float(log10_r0_pc, "log10_r0_pc")
    alpha = _require_finite_float(slope, "slope")
    l0 = _require_finite_float(log10_l0_erg_s, "log10_l0_erg_s")

    log10_r = alpha * (math.log10(l_oiii) - l0) + r0
    try:
        r_pc = float(10.0**log10_r)
    except OverflowError as exc:
        raise ValueError(f"Resulting NLR radius overflows float (log10_r={log10_r!r})") from exc
    if not math.isfinite(r_pc) or r_pc <= 0.0:
        raise ValueError(f"Resulting NLR radius is not a positive finite float (log10_r={log10_r!r})")
    return r_pc


def liu13_oiii_luminosity_from_radius_erg_s(
    r_nlr_pc: float,
    *,
    log10_r0_pc: float = LIU13_LOG10_R0_PC,
    slope: float = LIU13_SLOPE,
    log10_l0_erg_s: float = LIU13_LOG10_L0_ERG_S,
) -> float:
    """Invert the Liu et al. (2013) NLR size-luminosity relation.

    Computes the [O III] 5007 Å luminosity corresponding to a given NLR radius
    :math:`R_{\\mathrm{NLR}}`:

    .. math::

        \\log_{10}\\left(\\frac{L_{[\\mathrm{O\\,III}]}}{\\mathrm{erg\\,s^{-1}}}\\right)
        = \\log_{10} L_0 + \\frac{\\log_{10}(R_{\\mathrm{NLR}}/\\mathrm{pc}) - \\log_{10} R_0}{\\alpha}

    Parameters
    ----------
    r_nlr_pc : float
        NLR radius :math:`R_{\\mathrm{NLR}}` in :math:`\\mathrm{pc}` (must be
        strictly positive and finite).
    log10_r0_pc : float, optional
        Zero-point :math:`\\log_{10}(R_0 / \\mathrm{pc})` (default ``3.746``).
    slope : float, optional
        Non-zero power-law slope :math:`\\alpha` (default ``0.250``).
    log10_l0_erg_s : float, optional
        Pivot luminosity :math:`\\log_{10}(L_0 / \\mathrm{erg\\,s^{-1}})`
        (default ``42.0``).

    Returns
    -------
    float
        [O III] 5007 Å luminosity in :math:`\\mathrm{erg\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``r_nlr_pc`` is not strictly positive and finite, if ``slope == 0``,
        or if the resulting luminosity overflows floating-point representation.
    """
    r_pc = _validate_positive(r_nlr_pc, "r_nlr_pc")
    r0 = _require_finite_float(log10_r0_pc, "log10_r0_pc")
    alpha = _require_finite_float(slope, "slope")
    l0 = _require_finite_float(log10_l0_erg_s, "log10_l0_erg_s")
    if alpha == 0.0:
        raise ValueError("slope must be non-zero to invert the NLR size-luminosity relation")

    log10_l = l0 + (math.log10(r_pc) - r0) / alpha
    try:
        l_oiii = float(10.0**log10_l)
    except OverflowError as exc:
        raise ValueError(f"Resulting [O III] luminosity overflows float (log10_l={log10_l!r})") from exc
    if not math.isfinite(l_oiii) or l_oiii <= 0.0:
        raise ValueError(f"Resulting [O III] luminosity is not a positive finite float (log10_l={log10_l!r})")
    return l_oiii


def ionized_gas_mass_from_hbeta_msun(
    l_hbeta_erg_s: float,
    n_e_cm3: float,
    *,
    alpha_hb_eff_cm3_s: float = CASE_B_ALPHA_HB_EFF_1E4K_CM3_S,
    mu: float = DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT,
) -> float:
    """Compute Case B ionized gas mass from Hβ 4861 Å luminosity.

    From Case B recombination emissivity
    :math:`L_{\\mathrm{H}\\beta} = h \\nu_{\\mathrm{H}\\beta}
    \\alpha_{\\mathrm{H}\\beta}^{\\mathrm{eff}} n_e n_p V` and total ionized
    gas mass :math:`M_{\\mathrm{ion}} = \\mu m_p n_p V` (Osterbrock & Ferland
    2006, Table 4.2):

    .. math::

        M_{\\mathrm{ion}} = \\frac{\\mu m_p L_{\\mathrm{H}\\beta}}{
            h \\nu_{\\mathrm{H}\\beta} \\alpha_{\\mathrm{H}\\beta}^{\\mathrm{eff}} n_e M_\\odot
        } \\, M_\\odot

    With default parameters at :math:`T = 10^4\\,\\mathrm{K}`
    (:math:`\\alpha_{\\mathrm{H}\\beta}^{\\mathrm{eff}} = 3.03 \\times 10^{-14}\\,
    \\mathrm{cm^3\\,s^{-1}}`, :math:`\\lambda_{\\mathrm{H}\\beta} = 4861.33\\,\\text{\\AA}`,
    :math:`\\mu = 1.4`), the prefactor is
    :math:`9.5116 \\times 10^{-33}\\,M_\\odot\\,\\mathrm{cm^{-3}\\,(erg\\,s^{-1})^{-1}}`,
    giving :math:`M_{\\mathrm{ion}} \\approx 9.51 \\times 10^6\\,M_\\odot` for
    :math:`L_{\\mathrm{H}\\beta} = 10^{41}\\,\\mathrm{erg\\,s^{-1}}` and
    :math:`n_e = 100\\,\\mathrm{cm}^{-3}`.

    Parameters
    ----------
    l_hbeta_erg_s : float
        Hβ 4861 Å luminosity :math:`L_{\\mathrm{H}\\beta}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive and finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive and finite).
    alpha_hb_eff_cm3_s : float, optional
        Case B Hβ effective recombination coefficient in
        :math:`\\mathrm{cm^3\\,s^{-1}}` (default ``3.03e-14`` at
        :math:`T = 10^4\\,\\mathrm{K}`, Osterbrock & Ferland 2006, Table 4.2).
    mu : float, optional
        Mean molecular weight per proton including helium (default ``1.4``).

    Returns
    -------
    float
        Ionized gas mass :math:`M_{\\mathrm{ion}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any input is not a strictly positive finite real number.
    """
    l_hb = _validate_positive(l_hbeta_erg_s, "l_hbeta_erg_s")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    alpha_eff = _validate_positive(alpha_hb_eff_cm3_s, "alpha_hb_eff_cm3_s")
    mean_mol_weight = _validate_positive(mu, "mu")

    prefactor = (mean_mol_weight * PROTON_MASS_G) / (HBETA_ENERGY_ERG * alpha_eff * SOLAR_MASS_G)
    return prefactor * (l_hb / n_e)


def carniani15_ionized_mass_from_oiii_msun(
    l_oiii_erg_s: float,
    n_e_cm3: float,
    *,
    z_solar: float = 1.0,
) -> float:
    """Compute ionized outflow gas mass from [O III] 5007 Å luminosity.

    Implements Carniani et al. (2015, A&A, 580, A102, Eq. 5):

    .. math::

        M_{\\mathrm{ion}} = 4.0 \\times 10^7\\,M_\\odot
        \\left(\\frac{L_{[\\mathrm{O\\,III}]}}{10^{44}\\,\\mathrm{erg\\,s^{-1}}}\\right)
        \\left(\\frac{n_e}{500\\,\\mathrm{cm}^{-3}}\\right)^{-1}
        \\left(\\frac{Z}{Z_\\odot}\\right)^{-1}

    assuming :math:`T_e \\approx 10^4\\,\\mathrm{K}`, unity clumping factor
    :math:`C = \\langle n_e \\rangle^2 / \\langle n_e^2 \\rangle = 1`, and most
    oxygen in the :math:`\\mathrm{O}^{2+}` ionization state.

    Parameters
    ----------
    l_oiii_erg_s : float
        [O III] 5007 Å luminosity :math:`L_{[\\mathrm{O\\,III}]}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive and finite).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive and finite).
    z_solar : float, optional
        Gas-phase metallicity in solar units :math:`Z / Z_\\odot`
        (default ``1.0``, strictly positive and finite).

    Returns
    -------
    float
        Ionized outflow gas mass :math:`M_{\\mathrm{ion}}` in :math:`M_\\odot`.

    Raises
    ------
    ValueError
        If any input is not a strictly positive finite real number.
    """
    l_oiii = _validate_positive(l_oiii_erg_s, "l_oiii_erg_s")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    metallicity = _validate_positive(z_solar, "z_solar")

    return (
        CARNIANI15_REF_MASS_MSUN * (l_oiii / CARNIANI15_REF_LOIII_ERG_S) * (CARNIANI15_REF_NE_CM3 / n_e) / metallicity
    )


def nlr_outflow_coupling_efficiency(
    e_dot_kin_erg_s: float,
    l_bol_erg_s: float,
) -> float:
    """Compute the AGN mechanical-to-radiative outflow coupling efficiency.

    Defined as :math:`\\epsilon_{\\mathrm{kin}} = \\dot{E}_{\\mathrm{kin}} /
    L_{\\mathrm{bol}}`. Feedback-effective quasar winds typically exhibit
    :math:`\\epsilon_{\\mathrm{kin}} \\sim 0.005\\text{--}0.05`
    (Di Matteo et al. 2005, Nature, 433, 604; Fiore et al. 2017, A&A, 601, A143).

    Parameters
    ----------
    e_dot_kin_erg_s : float
        Outflow kinetic power :math:`\\dot{E}_{\\mathrm{kin}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive and finite).
    l_bol_erg_s : float
        AGN bolometric luminosity :math:`L_{\\mathrm{bol}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive and finite).

    Returns
    -------
    float
        Dimensionless kinetic coupling efficiency :math:`\\epsilon_{\\mathrm{kin}}`.

    Raises
    ------
    ValueError
        If either input is not a strictly positive finite real number.
    """
    e_dot = _validate_positive(e_dot_kin_erg_s, "e_dot_kin_erg_s")
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    return e_dot / l_bol


def oiii_w80_to_velocity_dispersion_kms(w80_kms: float) -> float:
    """Convert non-parametric line width :math:`W_{80}` to Gaussian :math:`\\sigma_v`.

    For a Gaussian emission-line profile, the velocity width containing 80% of
    the line flux (between the 10th and 90th flux percentiles) satisfies
    :math:`W_{80} = 2 \\sqrt{2} \\, \\mathrm{erfinv}(0.8) \\, \\sigma_v
    \\approx 2.56310313 \\, \\sigma_v` (Zakamska & Greene 2014; Liu et al. 2013).

    Parameters
    ----------
    w80_kms : float
        Line width :math:`W_{80}` in :math:`\\mathrm{km\\,s^{-1}}` (strictly
        positive and finite).

    Returns
    -------
    float
        Equivalent Gaussian velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``w80_kms`` is not a strictly positive finite real number.
    """
    w80 = _validate_positive(w80_kms, "w80_kms")
    return w80 / GAUSSIAN_W80_TO_SIGMA


def velocity_dispersion_to_oiii_w80_kms(sigma_v_kms: float) -> float:
    """Convert Gaussian velocity dispersion :math:`\\sigma_v` to :math:`W_{80}`.

    Exact inverse of :func:`oiii_w80_to_velocity_dispersion_kms`:
    :math:`W_{80} = 2 \\sqrt{2} \\, \\mathrm{erfinv}(0.8) \\, \\sigma_v`.

    Parameters
    ----------
    sigma_v_kms : float
        Gaussian velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive and finite).

    Returns
    -------
    float
        Equivalent Gaussian :math:`W_{80}` line width in
        :math:`\\mathrm{km\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If ``sigma_v_kms`` is not a strictly positive finite real number.
    """
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    return sigma_v * GAUSSIAN_W80_TO_SIGMA


def nlr_outflow_energetics(
    m_out_msun: float,
    v_out_kms: float,
    r_out_pc: float,
    *,
    geometry_factor: float = DEFAULT_OUTFLOW_GEOMETRY_FACTOR,
    l_bol_erg_s: float | None = None,
) -> OutflowEnergetics:
    """Compute mass outflow rate, kinetic power, and momentum rate of an NLR outflow.

    Follows Fiore et al. (2017, A&A, 601, A143, Eqs. 1–2):

    .. math::

        \\dot{M}_{\\mathrm{out}} = B \\, \\frac{M_{\\mathrm{out}} v_{\\mathrm{out}}}{R_{\\mathrm{out}}},
        \\qquad
        \\dot{E}_{\\mathrm{kin}} = \\frac{1}{2} \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}^2,
        \\qquad
        \\dot{P}_{\\mathrm{out}} = \\dot{M}_{\\mathrm{out}} v_{\\mathrm{out}}

    where :math:`B = 3` corresponds to a uniformly filled spherical or biconical
    outflow and :math:`B = 1` corresponds to a thin shell.

    Parameters
    ----------
    m_out_msun : float
        Ionized outflow gas mass in :math:`M_\\odot` (strictly positive).
    v_out_kms : float
        Characteristic outflow velocity in :math:`\\mathrm{km\\,s^{-1}}`
        (strictly positive).
    r_out_pc : float
        Outflow radius in :math:`\\mathrm{pc}` (strictly positive).
    geometry_factor : float, optional
        Dimensionless geometry factor :math:`B` (default ``3.0``, strictly positive).
    l_bol_erg_s : float | None, optional
        AGN bolometric luminosity in :math:`\\mathrm{erg\\,s^{-1}}`. If provided,
        also computes ``coupling_efficiency`` and ``momentum_boost_factor``.

    Returns
    -------
    OutflowEnergetics
        Frozen dataclass containing mass-loss rate, kinetic power, momentum
        rate, and optional radiative coupling diagnostics.

    Raises
    ------
    ValueError
        If any supplied numeric parameter is not a strictly positive finite
        real number.
    """
    m_out = _validate_positive(m_out_msun, "m_out_msun")
    v_out = _validate_positive(v_out_kms, "v_out_kms")
    r_out = _validate_positive(r_out_pc, "r_out_pc")
    b_geom = _validate_positive(geometry_factor, "geometry_factor")

    v_cm_s = v_out * 1.0e5
    r_cm = r_out * PARSEC_CM
    m_dot_g_s = b_geom * (m_out * SOLAR_MASS_G) * v_cm_s / r_cm

    mass_outflow_rate_msun_yr = m_dot_g_s * JULIAN_YEAR_S / SOLAR_MASS_G
    kinetic_power_erg_s = 0.5 * m_dot_g_s * v_cm_s * v_cm_s
    momentum_rate_dyne = m_dot_g_s * v_cm_s

    coupling: float | None = None
    momentum_boost: float | None = None
    if l_bol_erg_s is not None:
        l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
        coupling = nlr_outflow_coupling_efficiency(kinetic_power_erg_s, l_bol)
        momentum_boost = momentum_rate_dyne / (l_bol / SPEED_OF_LIGHT_CM_S)

    return OutflowEnergetics(
        m_out_msun=m_out,
        v_out_kms=v_out,
        r_out_pc=r_out,
        geometry_factor=b_geom,
        mass_outflow_rate_msun_yr=mass_outflow_rate_msun_yr,
        kinetic_power_erg_s=kinetic_power_erg_s,
        momentum_rate_dyne=momentum_rate_dyne,
        coupling_efficiency=coupling,
        momentum_boost_factor=momentum_boost,
    )


def summarize_agn_nlr(
    l_oiii_erg_s: float,
    *,
    dust_corrected: bool = False,
    n_e_cm3: float | None = None,
    z_solar: float = 1.0,
    l_hbeta_erg_s: float | None = None,
    w80_kms: float | None = None,
    v_out_kms: float | None = None,
    r_out_pc: float | None = None,
    geometry_factor: float = DEFAULT_OUTFLOW_GEOMETRY_FACTOR,
) -> AGNNLRSummary:
    """Compute a consolidated summary of AGN NLR properties and outflow energetics.

    Parameters
    ----------
    l_oiii_erg_s : float
        [O III] 5007 Å luminosity in :math:`\\mathrm{erg\\,s^{-1}}`
        (strictly positive and finite).
    dust_corrected : bool, optional
        Whether ``l_oiii_erg_s`` is dust-corrected (default ``False``).
    n_e_cm3 : float | None, optional
        Electron density in :math:`\\mathrm{cm}^{-3}`. When supplied, computes
        ``m_ion_oiii_msun`` (and ``m_ion_hbeta_msun`` if ``l_hbeta_erg_s`` is
        also given).
    z_solar : float, optional
        Gas-phase metallicity :math:`Z / Z_\\odot` for Carniani et al. (2015)
        [O III] ionized gas mass (default ``1.0``).
    l_hbeta_erg_s : float | None, optional
        Hβ 4861 Å luminosity in :math:`\\mathrm{erg\\,s^{-1}}`. Requires
        ``n_e_cm3`` to compute ``m_ion_hbeta_msun``.
    w80_kms : float | None, optional
        [O III] :math:`W_{80}` line width in :math:`\\mathrm{km\\,s^{-1}}`.
    v_out_kms : float | None, optional
        Characteristic outflow velocity in :math:`\\mathrm{km\\,s^{-1}}`.
        Requires ``n_e_cm3`` to compute ``outflow``.
    r_out_pc : float | None, optional
        Outflow radius in :math:`\\mathrm{pc}`. Defaults to the Liu et al. (2013)
        NLR radius ``r_nlr_pc`` when omitted.
    geometry_factor : float, optional
        Outflow geometry factor :math:`B` (default ``3.0``).

    Returns
    -------
    AGNNLRSummary
        Frozen dataclass containing bolometric luminosity, NLR radius, and any
        requested ionized gas mass, kinematics, and outflow energetics.

    Raises
    ------
    ValueError
        If any supplied input fails validation.
    """
    l_oiii = _validate_positive(l_oiii_erg_s, "l_oiii_erg_s")
    corrected = _validate_bool(dust_corrected, "dust_corrected")
    z_sol = _validate_positive(z_solar, "z_solar")
    b_geom = _validate_positive(geometry_factor, "geometry_factor")
    l_bol = heckman04_lbol_from_oiii_erg_s(l_oiii, dust_corrected=corrected)
    r_nlr = liu13_nlr_radius_pc(l_oiii)

    m_ion_oiii: float | None = None
    m_ion_hbeta: float | None = None
    if n_e_cm3 is not None:
        m_ion_oiii = carniani15_ionized_mass_from_oiii_msun(l_oiii, n_e_cm3, z_solar=z_sol)
        if l_hbeta_erg_s is not None:
            m_ion_hbeta = ionized_gas_mass_from_hbeta_msun(l_hbeta_erg_s, n_e_cm3)
    elif l_hbeta_erg_s is not None:
        _validate_positive(l_hbeta_erg_s, "l_hbeta_erg_s")

    sigma_v: float | None = None
    if w80_kms is not None:
        sigma_v = oiii_w80_to_velocity_dispersion_kms(w80_kms)

    outflow: OutflowEnergetics | None = None
    if v_out_kms is not None:
        _validate_positive(v_out_kms, "v_out_kms")
        if m_ion_oiii is not None:
            r_eff = r_nlr if r_out_pc is None else _validate_positive(r_out_pc, "r_out_pc")
            outflow = nlr_outflow_energetics(
                m_ion_oiii,
                v_out_kms,
                r_eff,
                geometry_factor=b_geom,
                l_bol_erg_s=l_bol,
            )
    elif r_out_pc is not None:
        _validate_positive(r_out_pc, "r_out_pc")

    return AGNNLRSummary(
        l_oiii_erg_s=l_oiii,
        dust_corrected=corrected,
        l_bol_erg_s=l_bol,
        r_nlr_pc=r_nlr,
        m_ion_oiii_msun=m_ion_oiii,
        m_ion_hbeta_msun=m_ion_hbeta,
        sigma_v_kms=sigma_v,
        outflow=outflow,
    )
