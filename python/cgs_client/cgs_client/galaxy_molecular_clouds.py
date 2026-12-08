"""Pure-Python Giant Molecular Cloud (GMC) scaling relations and virial equilibrium.

Zero-dependency, offline utilities for evaluating Giant Molecular Cloud (GMC)
linewidth-size scaling relations, virial parameters, turbulent crossing and
free-fall timescales, internal turbulent and self-gravitational pressures, and
external-pressure-bounded virial equilibrium without requiring ``astropy`` or
``scipy``.

Implements:

- Larson (1981) / Solomon et al. (1987) size-linewidth relation
  :math:`\\sigma_v = \\sigma_0 (R / 1\\,\\mathrm{pc})^{\\beta}` with default
  :math:`\\sigma_0 = 0.72\\,\\mathrm{km\\,s^{-1}}` and :math:`\\beta = 0.5`.
- Heyer et al. (2009) surface-density-dependent virial linewidth-size
  coefficient :math:`v_0 = \\sigma_v / R^{1/2} = \\sqrt{\\alpha_{\\mathrm{vir}} \\pi G \\Sigma / 5}`.
- Bertoldi & McKee (1992) virial parameter
  :math:`\\alpha_{\\mathrm{vir}} = 5 \\sigma_v^2 R / (G M)` and spherical cloud
  mass / mean volumetric density helpers.
- Turbulent crossing time :math:`t_{\\mathrm{cross}} = 2 R / \\sigma_v` and
  gravitational free-fall time :math:`t_{\\mathrm{ff}} = \\sqrt{3\\pi / (32 G \\rho)}`.
- Internal turbulent pressure :math:`P_{\\mathrm{turb}} / k_B = \\rho \\sigma_v^2 / k_B`
  (Sun et al. 2020) and spherical self-gravitational pressure
  :math:`P_{\\mathrm{grav}} / k_B = (\\pi \\Gamma / 4) G \\Sigma^2 / k_B`
  (:math:`= (3\\pi / 20) G \\Sigma^2 / k_B` for a uniform sphere with
  :math:`\\Gamma = 3/5 = 0.6`).
- Field, Blackman & Keto (2011) external-pressure-bounded virial equilibrium
  velocity dispersion
  :math:`\\sigma_v = \\sqrt{(\\pi \\Gamma / 3) G R \\Sigma + 4 P_{\\mathrm{ext}} R / (3 \\Sigma)}`,
  which reduces identically to Heyer et al. (2009) at :math:`P_{\\mathrm{ext}} = 0`
  and :math:`\\Gamma = 0.6`, and satisfies exact virial pressure balance
  :math:`P_{\\mathrm{turb}} = P_{\\mathrm{grav}} + P_{\\mathrm{ext}}`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Larson, R. B. (1981), MNRAS, 194, 809 (turbulence and star formation in
  molecular clouds; original linewidth-size scaling relation).
- Solomon, P. M., Rivolo, A. R., Barrett, J., & Yahil, A. (1987), ApJ, 319, 730
  (mass, luminosity, and line width relations of Galactic molecular clouds;
  Eq. 1 size-linewidth normalization :math:`\\sigma_0 = 0.72\\,\\mathrm{km\\,s^{-1}}`).
- Bertoldi, F., & McKee, C. F. (1992), ApJ, 395, 140 (pressure-confined clumps
  in magnetized molecular clouds; virial parameter :math:`\\alpha_{\\mathrm{vir}}`).
- Heyer, M., Krawczyk, C., Duval, J., & Jackson, J. M. (2009), ApJ, 699, 1092
  (re-examining Larson's scaling relationships in Galactic molecular clouds;
  Eq. 3 surface-density-dependent linewidth-size coefficient).
- Field, G. B., Blackman, E. G., & Keto, E. R. (2011), MNRAS, 416, 710
  (a model of molecular clouds in pressure-bounded virial equilibrium;
  Eqs. 9 and 11).
- Sun, J., et al. (2020), ApJ, 892, 148 (dynamical equilibrium in the molecular
  ISM in 28 nearby star-forming galaxies; internal turbulent pressure and
  self-gravity weight).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "BOUND_VIRIAL_THRESHOLD",
    "GM_SUN_CGS",
    "G_CGS",
    "G_PC_KMS2_MSUN",
    "JULIAN_YEAR_S",
    "KB_CGS",
    "KM_CM",
    "MSUN_G",
    "MSUN_PC2_TO_G_CM2",
    "MYR_S",
    "PC_CM",
    "SOLOMON87_SIGMA0_KMS",
    "SOLOMON87_SLOPE",
    "UNIFORM_SPHERE_GAMMA",
    "MolecularCloudSummary",
    "evaluate_molecular_cloud",
    "field11_pressure_bounded_sigma_v_kms",
    "gmc_crossing_time_myr",
    "gmc_free_fall_time_myr",
    "gmc_internal_turbulent_pressure_k_cm3",
    "gmc_mass_msun",
    "gmc_mean_density_g_cm3",
    "gmc_self_gravity_pressure_k_cm3",
    "gmc_virial_parameter",
    "heyer09_linewidth_size_coeff",
    "solomon87_larson_linewidth_kms",
]

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
KB_CGS: float = 1.380_649e-16

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Exact Julian year [s] (365.25 * 86400 s, IAU).
JULIAN_YEAR_S: float = 31_557_600.0

#: Megayear [s] (10^6 Julian years).
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Gravitational constant in GMC units [pc (km s^-1)^2 M_sun^-1].
G_PC_KMS2_MSUN: float = GM_SUN_CGS / (PC_CM * KM_CM * KM_CM)

#: Conversion factor from surface density [M_sun pc^-2] to [g cm^-2].
MSUN_PC2_TO_G_CM2: float = MSUN_G / (PC_CM * PC_CM)

#: Solomon et al. (1987) 1D velocity dispersion at R = 1 pc [km s^-1].
SOLOMON87_SIGMA0_KMS: float = 0.72

#: Solomon et al. (1987) size-linewidth power-law exponent.
SOLOMON87_SLOPE: float = 0.5

#: Form factor Gamma = 3/5 for gravitational binding energy |W| = Gamma G M^2 / R of a uniform sphere.
UNIFORM_SPHERE_GAMMA: float = 0.6

#: Standard virial parameter threshold for gravitational boundedness (Bertoldi & McKee 1992).
BOUND_VIRIAL_THRESHOLD: float = 2.0


@dataclass(frozen=True)
class MolecularCloudSummary:
    """Comprehensive Giant Molecular Cloud (GMC) scaling and virial summary.

    Attributes
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}`.
    sigma_gas_msun_pc2 : float
        Molecular gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}`.
    mass_msun : float
        Projected spherical cloud mass :math:`M = \\pi R^2 \\Sigma` in
        :math:`M_\\odot`.
    mean_density_g_cm3 : float
        Mean volumetric mass density :math:`\\rho = 3\\Sigma / (4 R)` in
        :math:`\\mathrm{g\\,cm^{-3}}`.
    sigma_v_kms : float
        Observed or input 1D velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    linewidth_size_coeff : float
        Observed linewidth-size coefficient :math:`v_0 = \\sigma_v / R^{1/2}`
        in :math:`\\mathrm{km\\,s^{-1}\\,pc^{-1/2}}`.
    solomon87_sigma_v_kms : float
        Solomon et al. (1987) reference 1D velocity dispersion at ``radius_pc``
        in :math:`\\mathrm{km\\,s^{-1}}`.
    heyer09_v0_virial : float
        Heyer et al. (2009) virial equilibrium (:math:`\\alpha_{\\mathrm{vir}} = 1`)
        linewidth-size coefficient in :math:`\\mathrm{km\\,s^{-1}\\,pc^{-1/2}}`.
    field11_eq_sigma_v_kms : float
        Field, Blackman & Keto (2011) pressure-bounded virial equilibrium 1D
        velocity dispersion in :math:`\\mathrm{km\\,s^{-1}}`.
    alpha_vir : float
        Bertoldi & McKee (1992) virial parameter
        :math:`\\alpha_{\\mathrm{vir}} = 5 \\sigma_v^2 R / (G M)`.
    crossing_time_myr : float
        Turbulent crossing time :math:`t_{\\mathrm{cross}} = 2 R / \\sigma_v`
        in :math:`\\mathrm{Myr}`.
    free_fall_time_myr : float
        Gravitational free-fall time
        :math:`t_{\\mathrm{ff}} = \\sqrt{3\\pi / (32 G \\rho)}` in
        :math:`\\mathrm{Myr}`.
    p_turb_k_cm3 : float
        Internal turbulent pressure :math:`P_{\\mathrm{turb}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    p_grav_k_cm3 : float
        Self-gravitational internal pressure :math:`P_{\\mathrm{grav}} / k_B`
        in :math:`\\mathrm{K\\,cm^{-3}}`.
    p_ext_k_cm3 : float
        External confining pressure :math:`P_{\\mathrm{ext}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    pressure_ratio_turb_to_grav : float
        Ratio :math:`P_{\\mathrm{turb}} / P_{\\mathrm{grav}}`.
    is_gravitationally_bound : bool
        ``True`` if :math:`\\alpha_{\\mathrm{vir}} \\le 2.0` (standard
        gravitational boundedness criterion).
    """

    radius_pc: float
    sigma_gas_msun_pc2: float
    mass_msun: float
    mean_density_g_cm3: float
    sigma_v_kms: float
    linewidth_size_coeff: float
    solomon87_sigma_v_kms: float
    heyer09_v0_virial: float
    field11_eq_sigma_v_kms: float
    alpha_vir: float
    crossing_time_myr: float
    free_fall_time_myr: float
    p_turb_k_cm3: float
    p_grav_k_cm3: float
    p_ext_k_cm3: float
    pressure_ratio_turb_to_grav: float
    is_gravitationally_bound: bool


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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def solomon87_larson_linewidth_kms(
    radius_pc: float,
    *,
    sigma0_1pc_kms: float = SOLOMON87_SIGMA0_KMS,
    slope: float = SOLOMON87_SLOPE,
) -> float:
    """Compute the Larson (1981) / Solomon et al. (1987) size-linewidth relation.

    Evaluates the empirical 1D velocity dispersion scaling for Galactic Giant
    Molecular Clouds (Solomon et al. 1987, ApJ, 319, 730, Eq. 1; Larson 1981,
    MNRAS, 194, 809):

    .. math::
        \\sigma_v(R) = \\sigma_0 \\left(\\frac{R}{1\\,\\mathrm{pc}}\\right)^{\\beta}

    With the Solomon et al. (1987) calibration, :math:`\\sigma_0 = 0.72\\,\\mathrm{km\\,s^{-1}}`
    at :math:`R = 1\\,\\mathrm{pc}` and :math:`\\beta = 0.5`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma0_1pc_kms : float, optional
        1D velocity dispersion normalization :math:`\\sigma_0` at
        :math:`R = 1\\,\\mathrm{pc}` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`; default ``0.72``).
    slope : float, optional
        Power-law slope :math:`\\beta` (:math:`> 0`; default ``0.5``).

    Returns
    -------
    float
        1D velocity dispersion :math:`\\sigma_v` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma0 = _validate_positive(sigma0_1pc_kms, "sigma0_1pc_kms")
    beta = _validate_positive(slope, "slope")
    return sigma0 * math.pow(r, beta)


def heyer09_linewidth_size_coeff(
    sigma_gas_msun_pc2: float,
    *,
    alpha_vir: float = 1.0,
) -> float:
    """Compute the Heyer et al. (2009) virial linewidth-size coefficient :math:`v_0`.

    Evaluates the surface-density-dependent linewidth-size coefficient for a
    spherical cloud in virial equilibrium (Heyer et al. 2009, ApJ, 699, 1092,
    Eq. 3):

    .. math::
        v_0 \\equiv \\frac{\\sigma_v}{R^{1/2}}
            = \\sqrt{\\frac{\\alpha_{\\mathrm{vir}}\\,\\pi\\,G\\,\\Sigma}{5}}

    which is algebraically equivalent to the Bertoldi & McKee (1992) virial
    parameter :math:`\\alpha_{\\mathrm{vir}} = 5 \\sigma_v^2 R / (G M)` with
    :math:`M = \\pi R^2 \\Sigma`.

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Molecular gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    alpha_vir : float, optional
        Virial parameter :math:`\\alpha_{\\mathrm{vir}}` (:math:`> 0`; default
        ``1.0`` for exact virial equilibrium).

    Returns
    -------
    float
        Linewidth-size coefficient :math:`v_0 = \\sigma_v / R^{1/2}` in
        :math:`\\mathrm{km\\,s^{-1}\\,pc^{-1/2}}`.
    """
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    alpha = _validate_positive(alpha_vir, "alpha_vir")
    return math.sqrt(alpha * math.pi * G_PC_KMS2_MSUN * sigma / 5.0)


def gmc_mass_msun(radius_pc: float, sigma_gas_msun_pc2: float) -> float:
    """Compute projected spherical GMC mass :math:`M = \\pi R^2 \\Sigma`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Cloud mass :math:`M` in :math:`M_\\odot`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    return math.pi * r * r * sigma


def gmc_mean_density_g_cm3(radius_pc: float, sigma_gas_msun_pc2: float) -> float:
    """Compute mean volumetric mass density :math:`\\rho = 3\\Sigma / (4 R)` of a spherical GMC.

    For a spherical cloud of mass :math:`M = \\pi R^2 \\Sigma` and volume
    :math:`V = \\frac{4}{3} \\pi R^3`, the mean mass density is
    :math:`\\rho = M / V = 3\\Sigma / (4 R)`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).

    Returns
    -------
    float
        Mean volumetric mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_cgs = sigma * MSUN_PC2_TO_G_CM2
    return (3.0 * sigma_cgs) / (4.0 * r * PC_CM)


def gmc_virial_parameter(
    radius_pc: float,
    sigma_v_kms: float,
    mass_msun: float,
) -> float:
    """Compute the Bertoldi & McKee (1992) virial parameter :math:`\\alpha_{\\mathrm{vir}}`.

    Evaluates:

    .. math::
        \\alpha_{\\mathrm{vir}} = \\frac{5\\,\\sigma_v^2\\,R}{G\\,M}

    A uniform spherical cloud is in simple virial equilibrium at
    :math:`\\alpha_{\\mathrm{vir}} = 1` and gravitationally bound for
    :math:`\\alpha_{\\mathrm{vir}} \\le 2`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_v_kms : float
        1D velocity dispersion :math:`\\sigma_v` in :math:`\\mathrm{km\\,s^{-1}}`
        (:math:`> 0`).
    mass_msun : float
        Cloud mass :math:`M` in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless virial parameter :math:`\\alpha_{\\mathrm{vir}}`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    mass = _validate_positive(mass_msun, "mass_msun")
    return (5.0 * sigma_v * sigma_v * r) / (G_PC_KMS2_MSUN * mass)


def gmc_crossing_time_myr(radius_pc: float, sigma_v_kms: float) -> float:
    """Compute the turbulent crossing time :math:`t_{\\mathrm{cross}} = 2 R / \\sigma_v`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_v_kms : float
        1D turbulent velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Turbulent crossing time :math:`t_{\\mathrm{cross}}` in :math:`\\mathrm{Myr}`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    return (2.0 * r * PC_CM) / (sigma_v * KM_CM) / MYR_S


def gmc_free_fall_time_myr(rho_g_cm3: float) -> float:
    """Compute the gravitational free-fall time :math:`t_{\\mathrm{ff}}` of a cloud.

    Evaluates:

    .. math::
        t_{\\mathrm{ff}} = \\sqrt{\\frac{3\\pi}{32\\,G\\,\\rho}}

    Parameters
    ----------
    rho_g_cm3 : float
        Mean volumetric mass density :math:`\\rho` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Free-fall time :math:`t_{\\mathrm{ff}}` in :math:`\\mathrm{Myr}`.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    return math.sqrt((3.0 * math.pi) / (32.0 * G_CGS * rho)) / MYR_S


def gmc_internal_turbulent_pressure_k_cm3(
    rho_g_cm3: float,
    sigma_v_kms: float,
) -> float:
    """Compute the internal turbulent pressure :math:`P_{\\mathrm{turb}} / k_B`.

    Evaluates the kinetic / turbulent internal pressure of a molecular cloud
    (Sun et al. 2020, ApJ, 892, 148):

    .. math::
        \\frac{P_{\\mathrm{turb}}}{k_B} = \\frac{\\rho\\,\\sigma_v^2}{k_B}

    Parameters
    ----------
    rho_g_cm3 : float
        Mean volumetric mass density :math:`\\rho` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    sigma_v_kms : float
        1D turbulent velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).

    Returns
    -------
    float
        Internal turbulent pressure :math:`P_{\\mathrm{turb}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    sigma_v_cms = sigma_v * KM_CM
    return (rho * sigma_v_cms * sigma_v_cms) / KB_CGS


def gmc_self_gravity_pressure_k_cm3(
    sigma_gas_msun_pc2: float,
    *,
    geom_factor: float = UNIFORM_SPHERE_GAMMA,
) -> float:
    """Compute the self-gravitational internal pressure :math:`P_{\\mathrm{grav}} / k_B` of a spherical GMC.

    For a spherical cloud of mass :math:`M = \\pi R^2 \\Sigma`, volume
    :math:`V = \\frac{4}{3} \\pi R^3`, and gravitational binding energy
    :math:`|W| = \\Gamma G M^2 / R` (:math:`\\Gamma = 3/5 = 0.6` for a uniform
    sphere), the virial self-gravity pressure is:

    .. math::
        P_{\\mathrm{grav}} = \\frac{|W|}{3 V}
            = \\frac{\\Gamma\\,\\pi}{4}\\,G\\,\\Sigma^2

    For a uniform-density sphere (:math:`\\Gamma = 3/5 = 0.6`), this yields the
    exact result :math:`P_{\\mathrm{grav}} / k_B = \\frac{3\\pi}{20} G \\Sigma^2 / k_B`.

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Molecular gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    geom_factor : float, optional
        Gravitational form factor :math:`\\Gamma` in :math:`|W| = \\Gamma G M^2 / R`
        (:math:`> 0`; default ``0.6`` for a uniform-density sphere, e.g.
        ``0.73`` for an isothermal Bonnor-Ebert sphere).

    Returns
    -------
    float
        Self-gravitational pressure :math:`P_{\\mathrm{grav}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    """
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    gamma = _validate_positive(geom_factor, "geom_factor")
    sigma_cgs = sigma * MSUN_PC2_TO_G_CM2
    return (gamma * math.pi / 4.0) * G_CGS * sigma_cgs * sigma_cgs / KB_CGS


def field11_pressure_bounded_sigma_v_kms(
    radius_pc: float,
    sigma_gas_msun_pc2: float,
    p_ext_k_cm3: float,
    *,
    geom_gamma: float = UNIFORM_SPHERE_GAMMA,
) -> float:
    """Compute the Field, Blackman & Keto (2011) pressure-bounded virial velocity dispersion.

    Solves the virial theorem for a spherical cloud of mass
    :math:`M = \\pi R^2 \\Sigma` bounded by external pressure :math:`P_{\\mathrm{ext}}`
    (:math:`3 M \\sigma_v^2 = \\Gamma G M^2 / R + 4\\pi R^3 P_{\\mathrm{ext}}`,
    Field, Blackman & Keto 2011, MNRAS, 416, 710, Eq. 9):

    .. math::
        \\sigma_v = \\sqrt{\\frac{\\pi\\,\\Gamma}{3}\\,G\\,R\\,\\Sigma
                          + \\frac{4\\,P_{\\mathrm{ext}}}{3\\,\\Sigma}\\,R}

    For a uniform sphere (:math:`\\Gamma = 3/5 = 0.6`),
    :math:`\\pi \\Gamma / 3 = \\pi / 5`, so at :math:`P_{\\mathrm{ext}} = 0`
    this reduces identically to the Heyer et al. (2009) virial relation
    :math:`\\sigma_v = R^{1/2} \\sqrt{\\pi G \\Sigma / 5}`. For any
    :math:`P_{\\mathrm{ext}} \\ge 0`, the resulting turbulent pressure satisfies
    exact virial pressure balance
    :math:`P_{\\mathrm{turb}} = P_{\\mathrm{grav}} + P_{\\mathrm{ext}}`.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Molecular gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    p_ext_k_cm3 : float
        External confining pressure :math:`P_{\\mathrm{ext}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}` (:math:`\\ge 0`).
    geom_gamma : float, optional
        Gravitational form factor :math:`\\Gamma` in :math:`|W| = \\Gamma G M^2 / R`
        (:math:`> 0`; default ``0.6`` for a uniform-density sphere).

    Returns
    -------
    float
        Pressure-bounded virial equilibrium 1D velocity dispersion
        :math:`\\sigma_v` in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    p_ext = _validate_non_negative(p_ext_k_cm3, "p_ext_k_cm3")
    gamma = _validate_positive(geom_gamma, "geom_gamma")

    term_grav_kms2 = (math.pi * gamma / 3.0) * G_PC_KMS2_MSUN * r * sigma

    sigma_cgs = sigma * MSUN_PC2_TO_G_CM2
    p_ext_cgs = p_ext * KB_CGS
    term_ext_cgs = (4.0 * p_ext_cgs * r * PC_CM) / (3.0 * sigma_cgs)
    term_ext_kms2 = term_ext_cgs / (KM_CM * KM_CM)

    return math.sqrt(term_grav_kms2 + term_ext_kms2)


def evaluate_molecular_cloud(
    radius_pc: float,
    sigma_gas_msun_pc2: float,
    sigma_v_kms: float,
    *,
    p_ext_k_cm3: float = 0.0,
    geom_gamma: float = UNIFORM_SPHERE_GAMMA,
) -> MolecularCloudSummary:
    """Evaluate a complete suite of GMC scaling, timescale, and pressure diagnostics.

    Parameters
    ----------
    radius_pc : float
        Cloud radius :math:`R` in :math:`\\mathrm{pc}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Molecular gas mass surface density :math:`\\Sigma` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    sigma_v_kms : float
        Observed 1D velocity dispersion :math:`\\sigma_v` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    p_ext_k_cm3 : float, optional
        External confining pressure :math:`P_{\\mathrm{ext}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}` (:math:`\\ge 0`; default ``0.0``).
    geom_gamma : float, optional
        Gravitational form factor :math:`\\Gamma` (:math:`> 0`; default ``0.6``).

    Returns
    -------
    MolecularCloudSummary
        Frozen summary dataclass containing mass, density, linewidth-size
        diagnostics, virial parameter, timescales, and pressure balance.
    """
    r = _validate_positive(radius_pc, "radius_pc")
    sigma = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_v = _validate_positive(sigma_v_kms, "sigma_v_kms")
    p_ext = _validate_non_negative(p_ext_k_cm3, "p_ext_k_cm3")
    gamma = _validate_positive(geom_gamma, "geom_gamma")

    mass = gmc_mass_msun(r, sigma)
    rho = gmc_mean_density_g_cm3(r, sigma)
    v0_obs = sigma_v / math.sqrt(r)
    sol87_sigma_v = solomon87_larson_linewidth_kms(r)
    h09_v0 = heyer09_linewidth_size_coeff(sigma, alpha_vir=1.0)
    f11_sigma_v = field11_pressure_bounded_sigma_v_kms(
        r,
        sigma,
        p_ext,
        geom_gamma=gamma,
    )
    alpha_vir = gmc_virial_parameter(r, sigma_v, mass)
    t_cross = gmc_crossing_time_myr(r, sigma_v)
    t_ff = gmc_free_fall_time_myr(rho)
    p_turb = gmc_internal_turbulent_pressure_k_cm3(rho, sigma_v)
    p_grav = gmc_self_gravity_pressure_k_cm3(sigma, geom_factor=gamma)

    return MolecularCloudSummary(
        radius_pc=r,
        sigma_gas_msun_pc2=sigma,
        mass_msun=mass,
        mean_density_g_cm3=rho,
        sigma_v_kms=sigma_v,
        linewidth_size_coeff=v0_obs,
        solomon87_sigma_v_kms=sol87_sigma_v,
        heyer09_v0_virial=h09_v0,
        field11_eq_sigma_v_kms=f11_sigma_v,
        alpha_vir=alpha_vir,
        crossing_time_myr=t_cross,
        free_fall_time_myr=t_ff,
        p_turb_k_cm3=p_turb,
        p_grav_k_cm3=p_grav,
        p_ext_k_cm3=p_ext,
        pressure_ratio_turb_to_grav=p_turb / p_grav,
        is_gravitationally_bound=alpha_vir <= BOUND_VIRIAL_THRESHOLD,
    )
