"""Pure-Python Kennicutt-Schmidt star formation, gas depletion, and gas-regulator utilities.

Zero-dependency, offline utilities for extragalactic star-formation scaling
relations, molecular-to-atomic gas partitioning from hydrostatic midplane
pressure, redshift-dependent molecular gas depletion timescales, and
gas-regulator equilibrium metallicities without requiring ``astropy`` or
``scipy``.

Physical constants follow CODATA 2018 / SI 2019 exact values and IAU 2015
Resolution B3 nominal solar parameters.

References
----------
- Kennicutt, R. C., Jr. (1998), ApJ, 498, 541, Eq. 4
  (Kennicutt-Schmidt star-formation law
  :math:`\\Sigma_{\\mathrm{SFR}} = A_{\\mathrm{KS}} \\Sigma_{\\mathrm{gas}}^{1.4}`).
- Elmegreen, B. G. (1989), ApJ, 338, 178; Blitz, L., & Rosolowsky, E. (2006),
  ApJ, 650, 933 (hydrostatic midplane pressure :math:`P_{\\mathrm{ext}}/k_B` and
  pressure-regulated molecular-to-atomic ratio :math:`R_{\\mathrm{mol}}`).
- Bigiel, F., Leroy, A., Walter, F., et al. (2008), AJ, 136, 2846
  (linear molecular star-formation relation with
  :math:`t_{\\mathrm{dep,mol}} \\approx 2\\,\\mathrm{Gyr}`).
- Lilly, S. J., Carollo, C. M., Pipino, A., Renzini, A., & Peng, Y. (2013),
  ApJ, 772, 119, Eq. 27 (gas-regulator equilibrium metallicity :math:`Z_{\\mathrm{eq}}`).
- Tacconi, L. J., Genzel, R., Saintonge, A., et al. (2018), ApJ, 853, 179,
  Table 3b (molecular gas depletion time scaling with redshift, main-sequence
  offset, and stellar mass).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "BIGIEL08_T_DEP_MOL_GYR",
    "BLITZ_ROSOLOWSKY06_ALPHA_P",
    "BLITZ_ROSOLOWSKY06_P0_K_CM3",
    "G_CGS",
    "KB_CGS",
    "KENNICUTT98_A_KS",
    "KENNICUTT98_N_KS",
    "KM_CM",
    "LILLY13_DEFAULT_RETURN_FRACTION",
    "MSUN_G",
    "PC2_PER_KPC2",
    "PC_CM",
    "TACCONI18_A_TDEP",
    "TACCONI18_B_Z",
    "TACCONI18_C_MS",
    "TACCONI18_D_MSTAR",
    "TACCONI18_LOG10_MSTAR_PIVOT",
    "YR_PER_GYR",
    "DiskStarFormationState",
    "GasRegulatorState",
    "bigiel08_molecular_sfr_surface_density",
    "blitz_rosolowsky06_rmol",
    "depletion_time_gyr",
    "evaluate_disk_star_formation",
    "evaluate_gas_regulator",
    "hydrostatic_midplane_pressure_k_cm3",
    "kennicutt98_sfr_surface_density",
    "lilly13_equilibrium_metallicity",
    "molecular_fraction_from_rmol",
    "star_formation_efficiency_gyr_inv",
    "tacconi18_molecular_depletion_time_gyr",
]

#: Kennicutt (1998, ApJ, 498, 541, Eq. 4) amplitude :math:`A_{\\mathrm{KS}}`
#: [:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`].
KENNICUTT98_A_KS: float = 2.5e-4

#: Kennicutt (1998, ApJ, 498, 541, Eq. 4) power-law index :math:`N_{\\mathrm{KS}}`.
KENNICUTT98_N_KS: float = 1.4

#: Bigiel et al. (2008, AJ, 136, 2846) canonical molecular depletion time [Gyr].
BIGIEL08_T_DEP_MOL_GYR: float = 2.0

#: Tacconi et al. (2018, ApJ, 853, 179, Table 3b) zero-point for
#: :math:`\\log_{10}(t_{\\mathrm{dep}}/\\mathrm{Gyr})` at
#: :math:`z = 0, \\Delta\\mathrm{MS} = 0, \\log_{10}(M_\\star/M_\\odot) = 10.7`.
TACCONI18_A_TDEP: float = 0.09

#: Tacconi et al. (2018, Table 3b) redshift slope multiplying :math:`\\log_{10}(1 + z)`.
TACCONI18_B_Z: float = -0.62

#: Tacconi et al. (2018, Table 3b) main-sequence offset slope multiplying :math:`\\Delta\\mathrm{MS}`.
TACCONI18_C_MS: float = -0.44

#: Tacconi et al. (2018, Table 3b) stellar mass slope multiplying :math:`\\log_{10} M_\\star - 10.7`.
TACCONI18_D_MSTAR: float = 0.09

#: Tacconi et al. (2018, Table 3b) stellar mass pivot [:math:`\\log_{10}(M_\\star/M_\\odot)`].
TACCONI18_LOG10_MSTAR_PIVOT: float = 10.7

#: Blitz & Rosolowsky (2006, ApJ, 650, 933) characteristic midplane pressure
#: :math:`P_0 / k_B` [:math:`\\mathrm{K\\,cm^{-3}}`].
BLITZ_ROSOLOWSKY06_P0_K_CM3: float = 4.3e4

#: Blitz & Rosolowsky (2006, ApJ, 650, 933) pressure power-law exponent :math:`\\alpha_P`.
BLITZ_ROSOLOWSKY06_ALPHA_P: float = 0.92

#: Lilly et al. (2013, ApJ, 772, 119) fiducial stellar mass return fraction :math:`R`.
LILLY13_DEFAULT_RETURN_FRACTION: float = 0.4

#: Years per gigayear.
YR_PER_GYR: float = 1.0e9

#: Square parsecs per square kiloparsec.
PC2_PER_KPC2: float = 1.0e6

#: Newtonian gravitational constant :math:`G` (CODATA 2018)
#: [:math:`\\mathrm{cm^3\\,g^{-1}\\,s^{-2}}`].
G_CGS: float = 6.674_30e-8

#: Boltzmann constant :math:`k_B` (SI 2019 exact) [:math:`\\mathrm{erg\\,K^{-1}}`].
KB_CGS: float = 1.380_649e-16

#: Nominal solar mass :math:`M_\\odot` [g] from IAU 2015 B3
#: :math:`(GM)_\\odot^{\\mathrm{N}} = 1.3271244 \\times 10^{26}\\,\\mathrm{cm^3\\,s^{-2}}`
#: divided by CODATA 2018 :math:`G`.
MSUN_G: float = 1.327_124_4e26 / G_CGS

#: Parsec in centimeters (IAU 2012 exact AU definition).
PC_CM: float = 3.085_677_581_491_367_3e18

#: Centimeters per kilometer.
KM_CM: float = 1.0e5

#: Conversion factor from :math:`M_\\odot\\,\\mathrm{pc}^{-2}` to :math:`\\mathrm{g\\,cm^{-2}}`.
_MSUN_PC2_TO_G_CM2: float = MSUN_G / (PC_CM * PC_CM)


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


def _validate_return_fraction(value: float, name: str = "return_fraction_r") -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"{name} must satisfy 0 <= {name} < 1, got {value!r}")
    return out


@dataclass(frozen=True)
class DiskStarFormationState:
    """Coupled hydrostatic pressure, gas phase partitioning, and SFR surface density.

    Attributes
    ----------
    sigma_gas_msun_pc2:
        Total neutral gas surface density :math:`\\Sigma_{\\mathrm{gas}}`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].
    sigma_star_msun_pc2:
        Stellar surface density :math:`\\Sigma_\\star`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].
    v_gas_kms:
        Gas vertical velocity dispersion :math:`v_{\\mathrm{gas}}`
        [:math:`\\mathrm{km\\,s^{-1}}`].
    h_star_pc:
        Stellar disk scale height :math:`h_\\star` [pc].
    midplane_pressure_k_cm3:
        Hydrostatic midplane pressure :math:`P_{\\mathrm{ext}}/k_B`
        [:math:`\\mathrm{K\\,cm^{-3}}`].
    r_mol:
        Molecular-to-atomic surface density ratio
        :math:`R_{\\mathrm{mol}} = \\Sigma_{\\mathrm{H}_2} / \\Sigma_{\\mathrm{HI}}`.
    molecular_fraction:
        Molecular gas fraction
        :math:`f_{\\mathrm{H}_2} = R_{\\mathrm{mol}} / (1 + R_{\\mathrm{mol}})`.
    sigma_h2_msun_pc2:
        Molecular gas surface density :math:`\\Sigma_{\\mathrm{H}_2} = f_{\\mathrm{H}_2} \\Sigma_{\\mathrm{gas}}`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].
    sigma_hi_msun_pc2:
        Atomic gas surface density :math:`\\Sigma_{\\mathrm{HI}} = (1 - f_{\\mathrm{H}_2}) \\Sigma_{\\mathrm{gas}}`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`].
    sigma_sfr_ks_msun_yr_kpc2:
        Kennicutt (1998) SFR surface density :math:`\\Sigma_{\\mathrm{SFR,KS}}`
        [:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`].
    sigma_sfr_bigiel08_msun_yr_kpc2:
        Bigiel et al. (2008) linear molecular SFR surface density
        [:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`].
    ks_depletion_time_gyr:
        Total gas depletion time implied by the Kennicutt-Schmidt law [Gyr].
    """

    sigma_gas_msun_pc2: float
    sigma_star_msun_pc2: float
    v_gas_kms: float
    h_star_pc: float
    midplane_pressure_k_cm3: float
    r_mol: float
    molecular_fraction: float
    sigma_h2_msun_pc2: float
    sigma_hi_msun_pc2: float
    sigma_sfr_ks_msun_yr_kpc2: float
    sigma_sfr_bigiel08_msun_yr_kpc2: float
    ks_depletion_time_gyr: float


@dataclass(frozen=True)
class GasRegulatorState:
    """Lilly et al. (2013) gas-regulator equilibrium metallicity state.

    Attributes
    ----------
    y_yield:
        Effective nucleosynthetic metal yield :math:`y` (mass fraction).
    z0_inflow:
        Metallicity of accreting gas :math:`Z_0` (mass fraction).
    mass_loading_eta:
        Outflow mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`.
    return_fraction_r:
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`.
    gas_growth_term:
        Dimensionless gas-reservoir growth term
        :math:`\\epsilon^{-1} \\mathrm{d}\\ln M_{\\mathrm{gas}} / \\mathrm{d}t`.
    effective_mass_loading:
        Effective mass loading :math:`\\eta / (1 - R)`.
    regulator_denominator:
        Full gas-regulator denominator
        :math:`1 + (\\eta + \\epsilon^{-1} \\mathrm{d}\\ln M_{\\mathrm{gas}} / \\mathrm{d}t) / (1 - R)`.
    metallicity_excess:
        Equilibrium enrichment above inflow, :math:`Z_{\\mathrm{eq}} - Z_0`.
    equilibrium_metallicity:
        Equilibrium ISM metallicity :math:`Z_{\\mathrm{eq}}`.
    """

    y_yield: float
    z0_inflow: float
    mass_loading_eta: float
    return_fraction_r: float
    gas_growth_term: float
    effective_mass_loading: float
    regulator_denominator: float
    metallicity_excess: float
    equilibrium_metallicity: float


def kennicutt98_sfr_surface_density(
    sigma_gas_msun_pc2: float,
    *,
    a_ks: float = KENNICUTT98_A_KS,
    n_ks: float = KENNICUTT98_N_KS,
) -> float:
    """Evaluate the Kennicutt (1998) star-formation rate surface density law.

    Implements Kennicutt (1998, ApJ, 498, 541, Eq. 4):

    .. math::

        \\Sigma_{\\mathrm{SFR}} = A_{\\mathrm{KS}}
        \\left(\\frac{\\Sigma_{\\mathrm{gas}}}{1\\,M_\\odot\\,\\mathrm{pc}^{-2}}\\right)^{N_{\\mathrm{KS}}}
        \\;[M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}].

    Parameters
    ----------
    sigma_gas_msun_pc2:
        Total gas surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (strictly positive).
    a_ks:
        Normalization :math:`A_{\\mathrm{KS}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`
        (default ``2.5e-4``, strictly positive).
    n_ks:
        Power-law exponent :math:`N_{\\mathrm{KS}}` (default ``1.4``,
        strictly positive).

    Returns
    -------
    float
        Star-formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    a = _validate_positive(a_ks, "a_ks")
    n = _validate_positive(n_ks, "n_ks")
    return a * math.pow(sigma_gas, n)


def bigiel08_molecular_sfr_surface_density(
    sigma_h2_msun_pc2: float,
    *,
    t_dep_mol_gyr: float = BIGIEL08_T_DEP_MOL_GYR,
) -> float:
    """Evaluate the Bigiel et al. (2008) linear molecular star-formation law.

    Implements Bigiel et al. (2008, AJ, 136, 2846):

    .. math::

        \\Sigma_{\\mathrm{SFR}} = \\frac{\\Sigma_{\\mathrm{H}_2} \\times 10^6}{t_{\\mathrm{dep,mol}} \\times 10^9}
        = \\frac{\\Sigma_{\\mathrm{H}_2}}{10^3\\,t_{\\mathrm{dep,mol}}}
        \\;[M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}].

    Parameters
    ----------
    sigma_h2_msun_pc2:
        Molecular gas surface density :math:`\\Sigma_{\\mathrm{H}_2}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (strictly positive).
    t_dep_mol_gyr:
        Molecular gas depletion timescale :math:`t_{\\mathrm{dep,mol}}` in Gyr
        (default ``2.0``, strictly positive).

    Returns
    -------
    float
        Star-formation rate surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    sigma_h2 = _validate_positive(sigma_h2_msun_pc2, "sigma_h2_msun_pc2")
    t_dep = _validate_positive(t_dep_mol_gyr, "t_dep_mol_gyr")
    return (sigma_h2 * PC2_PER_KPC2) / (t_dep * YR_PER_GYR)


def depletion_time_gyr(gas_mass_msun: float, sfr_msun_yr: float) -> float:
    """Compute gas depletion timescale :math:`t_{\\mathrm{dep}}` in Gyr.

    Evaluates:

    .. math::

        t_{\\mathrm{dep}} = \\frac{M_{\\mathrm{gas}}}{\\mathrm{SFR} \\times 10^9}
        \\;[\\mathrm{Gyr}].

    Parameters
    ----------
    gas_mass_msun:
        Gas reservoir mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot`
        (strictly positive).
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).

    Returns
    -------
    float
        Gas depletion timescale :math:`t_{\\mathrm{dep}}` in Gyr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    m_gas = _validate_positive(gas_mass_msun, "gas_mass_msun")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    return m_gas / (sfr * YR_PER_GYR)


def star_formation_efficiency_gyr_inv(gas_mass_msun: float, sfr_msun_yr: float) -> float:
    """Compute star-formation efficiency :math:`\\mathrm{SFE} = 1 / t_{\\mathrm{dep}}` in :math:`\\mathrm{Gyr}^{-1}`.

    Evaluates:

    .. math::

        \\mathrm{SFE} = \\frac{1}{t_{\\mathrm{dep}}} =
        \\frac{\\mathrm{SFR} \\times 10^9}{M_{\\mathrm{gas}}}
        \\;[\\mathrm{Gyr}^{-1}].

    Parameters
    ----------
    gas_mass_msun:
        Gas reservoir mass :math:`M_{\\mathrm{gas}}` in :math:`M_\\odot`
        (strictly positive).
    sfr_msun_yr:
        Star-formation rate :math:`\\mathrm{SFR}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (strictly positive).

    Returns
    -------
    float
        Star-formation efficiency :math:`\\mathrm{SFE}` in :math:`\\mathrm{Gyr}^{-1}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    m_gas = _validate_positive(gas_mass_msun, "gas_mass_msun")
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    return (sfr * YR_PER_GYR) / m_gas


def tacconi18_molecular_depletion_time_gyr(
    redshift: float,
    *,
    delta_ms_dex: float = 0.0,
    log10_mstar_msun: float = TACCONI18_LOG10_MSTAR_PIVOT,
) -> float:
    """Compute molecular gas depletion time from the Tacconi et al. (2018) scaling relation.

    Implements Tacconi et al. (2018, ApJ, 853, 179, Table 3b):

    .. math::

        \\log_{10}\\left(\\frac{t_{\\mathrm{dep}}}{\\mathrm{Gyr}}\\right) =
        0.09 - 0.62\\,\\log_{10}(1 + z) - 0.44\\,\\Delta\\mathrm{MS}
        + 0.09\\,(\\log_{10}(M_\\star / M_\\odot) - 10.7).

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    delta_ms_dex:
        Offset from the star-forming main sequence
        :math:`\\Delta\\mathrm{MS} = \\log_{10}(\\mathrm{sSFR}/\\mathrm{sSFR}_{\\mathrm{MS}})`
        in dex (default ``0.0``, finite real).
    log10_mstar_msun:
        Logarithmic stellar mass :math:`\\log_{10}(M_\\star / M_\\odot)`
        (default ``10.7``, finite real).

    Returns
    -------
    float
        Molecular gas depletion timescale :math:`t_{\\mathrm{dep}}` in Gyr.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or if ``redshift < 0``.
    """
    z = _validate_non_negative(redshift, "redshift")
    delta_ms = _require_finite_float(delta_ms_dex, "delta_ms_dex")
    log10_mstar = _require_finite_float(log10_mstar_msun, "log10_mstar_msun")

    log10_t_dep = (
        TACCONI18_A_TDEP
        + TACCONI18_B_Z * math.log10(1.0 + z)
        + TACCONI18_C_MS * delta_ms
        + TACCONI18_D_MSTAR * (log10_mstar - TACCONI18_LOG10_MSTAR_PIVOT)
    )
    return math.pow(10.0, log10_t_dep)


def blitz_rosolowsky06_rmol(
    midplane_pressure_k_cm3: float,
    *,
    p0_k_cm3: float = BLITZ_ROSOLOWSKY06_P0_K_CM3,
    alpha_p: float = BLITZ_ROSOLOWSKY06_ALPHA_P,
) -> float:
    """Compute molecular-to-atomic ratio :math:`R_{\\mathrm{mol}}` from Blitz & Rosolowsky (2006).

    Implements Blitz & Rosolowsky (2006, ApJ, 650, 933):

    .. math::

        R_{\\mathrm{mol}} = \\frac{\\Sigma_{\\mathrm{H}_2}}{\\Sigma_{\\mathrm{HI}}} =
        \\left(\\frac{P_{\\mathrm{ext}} / k_B}{P_0 / k_B}\\right)^{\\alpha_P}.

    Parameters
    ----------
    midplane_pressure_k_cm3:
        Hydrostatic midplane pressure :math:`P_{\\mathrm{ext}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}` (strictly positive).
    p0_k_cm3:
        Characteristic pressure :math:`P_0 / k_B` at which
        :math:`R_{\\mathrm{mol}} = 1`, in :math:`\\mathrm{K\\,cm^{-3}}`
        (default ``4.3e4``, strictly positive).
    alpha_p:
        Power-law index :math:`\\alpha_P` (default ``0.92``, strictly positive).

    Returns
    -------
    float
        Dimensionless molecular-to-atomic surface density ratio
        :math:`R_{\\mathrm{mol}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    p_ext = _validate_positive(midplane_pressure_k_cm3, "midplane_pressure_k_cm3")
    p0 = _validate_positive(p0_k_cm3, "p0_k_cm3")
    alpha = _validate_positive(alpha_p, "alpha_p")
    return math.pow(p_ext / p0, alpha)


def molecular_fraction_from_rmol(r_mol: float) -> float:
    """Convert molecular-to-atomic ratio :math:`R_{\\mathrm{mol}}` to molecular fraction :math:`f_{\\mathrm{H}_2}`.

    Evaluates:

    .. math::

        f_{\\mathrm{H}_2} = \\frac{R_{\\mathrm{mol}}}{1 + R_{\\mathrm{mol}}} \\in (0, 1).

    Parameters
    ----------
    r_mol:
        Molecular-to-atomic ratio :math:`R_{\\mathrm{mol}} = \\Sigma_{\\mathrm{H}_2}/\\Sigma_{\\mathrm{HI}}`
        (strictly positive).

    Returns
    -------
    float
        Molecular gas mass fraction :math:`f_{\\mathrm{H}_2}`.

    Raises
    ------
    ValueError
        If ``r_mol`` is boolean, non-numeric, non-finite, or non-positive.
    """
    rmol = _validate_positive(r_mol, "r_mol")
    return rmol / (1.0 + rmol)


def hydrostatic_midplane_pressure_k_cm3(
    sigma_gas_msun_pc2: float,
    sigma_star_msun_pc2: float,
    v_gas_kms: float,
    h_star_pc: float,
) -> float:
    """Compute hydrostatic disk midplane pressure :math:`P_{\\mathrm{ext}}/k_B` in :math:`\\mathrm{K\\,cm^{-3}}`.

    Implements the Elmegreen (1989, ApJ, 338, 178) and Blitz & Rosolowsky
    (2006, ApJ, 650, 933) midplane pressure for a gas disk embedded in a
    self-gravitating isothermal stellar disk:

    .. math::

        P_{\\mathrm{ext}} = \\frac{\\pi}{2} G \\Sigma_{\\mathrm{gas}}
        \\left(\\Sigma_{\\mathrm{gas}} + \\frac{v_{\\mathrm{gas}}}{\\sigma_\\star} \\Sigma_\\star\\right),
        \\qquad \\sigma_\\star = \\sqrt{\\pi G \\Sigma_\\star h_\\star}.

    Parameters
    ----------
    sigma_gas_msun_pc2:
        Total gas surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (strictly positive).
    sigma_star_msun_pc2:
        Stellar surface density :math:`\\Sigma_\\star` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (strictly positive).
    v_gas_kms:
        Vertical gas velocity dispersion :math:`v_{\\mathrm{gas}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    h_star_pc:
        Stellar disk vertical scale height :math:`h_\\star` in pc
        (strictly positive).

    Returns
    -------
    float
        Hydrostatic midplane pressure :math:`P_{\\mathrm{ext}}/k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or non-positive.
    """
    sigma_gas_cgs = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2") * _MSUN_PC2_TO_G_CM2
    sigma_star_cgs = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2") * _MSUN_PC2_TO_G_CM2
    v_gas_cgs = _validate_positive(v_gas_kms, "v_gas_kms") * KM_CM
    h_star_cgs = _validate_positive(h_star_pc, "h_star_pc") * PC_CM

    sigma_star_vel_cgs = math.sqrt(math.pi * G_CGS * sigma_star_cgs * h_star_cgs)
    p_ext_cgs = (
        0.5 * math.pi * G_CGS * sigma_gas_cgs * (sigma_gas_cgs + (v_gas_cgs / sigma_star_vel_cgs) * sigma_star_cgs)
    )
    return p_ext_cgs / KB_CGS


def lilly13_equilibrium_metallicity(
    y_yield: float,
    z0_inflow: float,
    *,
    mass_loading_eta: float = 1.0,
    return_fraction_r: float = LILLY13_DEFAULT_RETURN_FRACTION,
    gas_growth_term: float = 0.0,
) -> float:
    """Compute gas-regulator equilibrium metallicity :math:`Z_{\\mathrm{eq}}` from Lilly et al. (2013).

    Implements Lilly et al. (2013, ApJ, 772, 119, Eq. 27):

    .. math::

        Z_{\\mathrm{eq}} = Z_0 +
        \\frac{y}{1 + \\frac{\\eta + \\epsilon^{-1} \\frac{\\mathrm{d}\\ln M_{\\mathrm{gas}}}{\\mathrm{d}t}}{1 - R}},

    where ``gas_growth_term`` represents the dimensionless gas-reservoir growth
    rate :math:`\\epsilon^{-1}\\,\\mathrm{d}\\ln M_{\\mathrm{gas}}/\\mathrm{d}t`.
    In the steady-state limit (``gas_growth_term = 0.0``), this reduces exactly
    to :math:`Z_{\\mathrm{eq}} = Z_0 + y / (1 + \\eta / (1 - R))`.

    Parameters
    ----------
    y_yield:
        Effective nucleosynthetic metal yield :math:`y` (strictly positive).
    z0_inflow:
        Metallicity of inflowing gas :math:`Z_0` (non-negative).
    mass_loading_eta:
        Wind mass-loading factor :math:`\\eta = \\dot{M}_{\\mathrm{out}} / \\mathrm{SFR}`
        (default ``1.0``, non-negative).
    return_fraction_r:
        Stellar mass return fraction :math:`R` (default ``0.4``, must satisfy
        :math:`0 \\le R < 1`).
    gas_growth_term:
        Dimensionless gas-reservoir growth term
        :math:`\\epsilon^{-1}\\,\\mathrm{d}\\ln M_{\\mathrm{gas}}/\\mathrm{d}t`
        (default ``0.0``, finite real such that the denominator remains
        strictly positive).

    Returns
    -------
    float
        Equilibrium ISM metallicity :math:`Z_{\\mathrm{eq}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, outside its
        physical domain, or produces a non-positive regulator denominator.
    """
    y = _validate_positive(y_yield, "y_yield")
    z0 = _validate_non_negative(z0_inflow, "z0_inflow")
    eta = _validate_non_negative(mass_loading_eta, "mass_loading_eta")
    r_frac = _validate_return_fraction(return_fraction_r, "return_fraction_r")
    growth = _require_finite_float(gas_growth_term, "gas_growth_term")

    denom = 1.0 + (eta + growth) / (1.0 - r_frac)
    if denom <= 0.0:
        raise ValueError(
            f"gas-regulator denominator 1 + (eta + gas_growth_term) / (1 - R) must be strictly positive, got {denom!r}"
        )
    return z0 + y / denom


def evaluate_disk_star_formation(
    sigma_gas_msun_pc2: float,
    sigma_star_msun_pc2: float,
    v_gas_kms: float,
    h_star_pc: float,
    *,
    a_ks: float = KENNICUTT98_A_KS,
    n_ks: float = KENNICUTT98_N_KS,
    p0_k_cm3: float = BLITZ_ROSOLOWSKY06_P0_K_CM3,
    alpha_p: float = BLITZ_ROSOLOWSKY06_ALPHA_P,
    t_dep_mol_gyr: float = BIGIEL08_T_DEP_MOL_GYR,
) -> DiskStarFormationState:
    """Evaluate a coupled disk midplane-pressure, H2/HI, and SFR surface-density model.

    Combines Elmegreen (1989) / Blitz & Rosolowsky (2006) hydrostatic pressure
    and molecular gas partitioning with both the Kennicutt (1998) total-gas
    star-formation law and the Bigiel et al. (2008) linear molecular law.

    Parameters
    ----------
    sigma_gas_msun_pc2:
        Total neutral gas surface density :math:`\\Sigma_{\\mathrm{gas}}`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`] (strictly positive).
    sigma_star_msun_pc2:
        Stellar surface density :math:`\\Sigma_\\star`
        [:math:`M_\\odot\\,\\mathrm{pc}^{-2}`] (strictly positive).
    v_gas_kms:
        Gas vertical velocity dispersion :math:`v_{\\mathrm{gas}}`
        [:math:`\\mathrm{km\\,s^{-1}}`] (strictly positive).
    h_star_pc:
        Stellar disk vertical scale height :math:`h_\\star` [pc]
        (strictly positive).
    a_ks:
        Kennicutt-Schmidt normalization (default ``2.5e-4``).
    n_ks:
        Kennicutt-Schmidt exponent (default ``1.4``).
    p0_k_cm3:
        Blitz & Rosolowsky (2006) pivot pressure :math:`P_0/k_B` (default ``4.3e4``).
    alpha_p:
        Blitz & Rosolowsky (2006) exponent :math:`\\alpha_P` (default ``0.92``).
    t_dep_mol_gyr:
        Bigiel et al. (2008) molecular depletion time [Gyr] (default ``2.0``).

    Returns
    -------
    DiskStarFormationState
        Frozen dataclass bundling pressure, molecular fraction, phase surface
        densities, SFR surface densities, and KS depletion time.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    sigma_star = _validate_positive(sigma_star_msun_pc2, "sigma_star_msun_pc2")
    v_gas = _validate_positive(v_gas_kms, "v_gas_kms")
    h_star = _validate_positive(h_star_pc, "h_star_pc")

    p_k_cm3 = hydrostatic_midplane_pressure_k_cm3(sigma_gas, sigma_star, v_gas, h_star)
    r_mol = blitz_rosolowsky06_rmol(p_k_cm3, p0_k_cm3=p0_k_cm3, alpha_p=alpha_p)
    f_h2 = molecular_fraction_from_rmol(r_mol)
    sigma_h2 = f_h2 * sigma_gas
    sigma_hi = sigma_gas - sigma_h2
    sigma_sfr_ks = kennicutt98_sfr_surface_density(sigma_gas, a_ks=a_ks, n_ks=n_ks)
    sigma_sfr_bigiel = bigiel08_molecular_sfr_surface_density(
        sigma_h2,
        t_dep_mol_gyr=t_dep_mol_gyr,
    )
    ks_t_dep = depletion_time_gyr(sigma_gas * PC2_PER_KPC2, sigma_sfr_ks)

    return DiskStarFormationState(
        sigma_gas_msun_pc2=sigma_gas,
        sigma_star_msun_pc2=sigma_star,
        v_gas_kms=v_gas,
        h_star_pc=h_star,
        midplane_pressure_k_cm3=p_k_cm3,
        r_mol=r_mol,
        molecular_fraction=f_h2,
        sigma_h2_msun_pc2=sigma_h2,
        sigma_hi_msun_pc2=sigma_hi,
        sigma_sfr_ks_msun_yr_kpc2=sigma_sfr_ks,
        sigma_sfr_bigiel08_msun_yr_kpc2=sigma_sfr_bigiel,
        ks_depletion_time_gyr=ks_t_dep,
    )


def evaluate_gas_regulator(
    y_yield: float,
    z0_inflow: float,
    *,
    mass_loading_eta: float = 1.0,
    return_fraction_r: float = LILLY13_DEFAULT_RETURN_FRACTION,
    gas_growth_term: float = 0.0,
) -> GasRegulatorState:
    """Evaluate the Lilly et al. (2013) gas-regulator equilibrium state.

    Parameters
    ----------
    y_yield:
        Effective nucleosynthetic metal yield :math:`y` (strictly positive).
    z0_inflow:
        Metallicity of inflowing gas :math:`Z_0` (non-negative).
    mass_loading_eta:
        Wind mass-loading factor :math:`\\eta` (default ``1.0``, non-negative).
    return_fraction_r:
        Stellar mass return fraction :math:`R \\in [0, 1)` (default ``0.4``).
    gas_growth_term:
        Dimensionless gas-reservoir growth term
        :math:`\\epsilon^{-1}\\,\\mathrm{d}\\ln M_{\\mathrm{gas}}/\\mathrm{d}t`
        (default ``0.0``).

    Returns
    -------
    GasRegulatorState
        Frozen dataclass containing the equilibrium metallicity, enrichment
        excess, effective mass loading, and regulator denominator.
    """
    z_eq = lilly13_equilibrium_metallicity(
        y_yield,
        z0_inflow,
        mass_loading_eta=mass_loading_eta,
        return_fraction_r=return_fraction_r,
        gas_growth_term=gas_growth_term,
    )
    y = float(y_yield)
    z0 = float(z0_inflow)
    eta = float(mass_loading_eta)
    r_frac = float(return_fraction_r)
    growth = float(gas_growth_term)
    eff_eta = eta / (1.0 - r_frac)
    denom = 1.0 + (eta + growth) / (1.0 - r_frac)
    excess = y / denom
    return GasRegulatorState(
        y_yield=y,
        z0_inflow=z0,
        mass_loading_eta=eta,
        return_fraction_r=r_frac,
        gas_growth_term=growth,
        effective_mass_loading=eff_eta,
        regulator_denominator=denom,
        metallicity_excess=excess,
        equilibrium_metallicity=z_eq,
    )
