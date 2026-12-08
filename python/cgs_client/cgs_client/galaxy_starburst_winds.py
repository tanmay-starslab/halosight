"""Pure-Python starburst wind launch criteria, Eddington limits, and IR optical depth physics.

Zero-dependency, offline utilities for evaluating whether a star-forming galaxy
or nuclear starburst exceeds the physical thresholds required to launch a
galactic-scale outflow:

- Murray, Quataert & Thompson (2005) momentum-driven Eddington luminosity in an
  isothermal sphere (:math:`L_M = 4 f_g c \\sigma^4 / G`) and isothermal-halo
  momentum-driven shell velocity profile.
- Thompson, Quataert & Murray (2005) dust-opacity-limited Eddington flux
  (:math:`F_{\\mathrm{Edd}} = 2\\pi G c \\Sigma_{\\mathrm{gas}} / \\kappa_{\\mathrm{IR}}`)
  and infrared optical depth (:math:`\\tau_{\\mathrm{IR}} = \\kappa_{\\mathrm{IR}} \\Sigma_{\\mathrm{gas}}`).
- Single-scattering UV plus multiple-scattering IR radiation-pressure momentum
  coupling factor (:math:`(1 - e^{-\\tau_{\\mathrm{UV}}}) + \\tau_{\\mathrm{IR}}`).
- Heckman (2002) / Heckman et al. (2015) starburst wind breakout criterion
  (:math:`\\Sigma_{\\mathrm{SFR}} \\ge 0.1\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`)
  and mean SFR surface density within the effective radius :math:`R_e`.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Heckman, T. M. (2002), ASP Conf. Ser., 254, 292 (canonical starburst wind
  launch threshold :math:`\\Sigma_{\\mathrm{SFR}} \\ge 0.1\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`).
- Murray, N., Quataert, E., & Thompson, T. A. (2005), ApJ, 618, 569 (Eqs. 12 &
  25: momentum-driven Eddington luminosity :math:`L_M` and isothermal-halo
  shell velocity).
- Thompson, T. A., Quataert, E., & Murray, N. (2005), ApJ, 630, 167 (Eq. 20:
  radiation-pressure-supported starburst disks, dust-opacity-limited Eddington
  flux, and IR optical depth).
- Murray, N., Ménard, B., & Thompson, T. A. (2011), ApJ, 735, 66 (radiation
  pressure from massive star clusters and galactic wind launching).
- Heckman, T. M., Alexandroff, R. M., Borthakur, S., Overzier, R., &
  Leitherer, C. (2015), ApJ, 809, 147 (systematic starburst wind breakout
  criteria and :math:`\\Sigma_{\\mathrm{SFR}} = \\mathrm{SFR} / (2\\pi R_e^2)`).
- Zhang, D. (2018), Galaxies, 6, 114 (review of radiation-pressure and
  starburst-driven galactic winds).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "DEFAULT_GAS_FRACTION_FG",
    "DEFAULT_HECKMAN15_BREAKOUT_THRESHOLD_MSUN_YR_KPC2",
    "DEFAULT_KAPPA_IR_CM2_G",
    "G_CGS",
    "GM_SUN_CGS",
    "KM_CM",
    "KPC_CM",
    "MSUN_G",
    "MSUN_PER_PC2_CGS",
    "PC_CM",
    "StarburstWindLaunchSummary",
    "eddington_flux_dust_erg_s_cm2",
    "evaluate_starburst_wind_launch",
    "heckman15_wind_breakout_ratio",
    "ir_optical_depth",
    "momentum_driven_wind_velocity_kms",
    "murray05_eddington_luminosity_erg_s",
    "radiation_pressure_force_boost",
    "starburst_sfr_surface_density",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Newtonian gravitational constant [cm^3 g^-1 s^-2] (CODATA 2018).
G_CGS: float = 6.674_30e-8

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Nominal solar mass [g] derived from (GM)_sun^N / G.
MSUN_G: float = GM_SUN_CGS / G_CGS

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Exact kilometer [cm].
KM_CM: float = 1.0e5

#: Conversion factor from Msun pc^-2 to g cm^-2.
MSUN_PER_PC2_CGS: float = MSUN_G / (PC_CM * PC_CM)

#: Default cosmic/baryonic gas mass fraction f_g in Murray et al. (2005).
DEFAULT_GAS_FRACTION_FG: float = 0.16

#: Canonical Rosseland mean dust opacity in the IR [cm^2 g^-1] (Thompson et al. 2005).
DEFAULT_KAPPA_IR_CM2_G: float = 5.0

#: Canonical Heckman (2002) / Heckman et al. (2015) starburst wind breakout threshold
#: [Msun yr^-1 kpc^-2].
DEFAULT_HECKMAN15_BREAKOUT_THRESHOLD_MSUN_YR_KPC2: float = 0.1


@dataclass(frozen=True)
class StarburstWindLaunchSummary:
    """Combined starburst wind launch diagnostics for a star-forming galaxy.

    Attributes
    ----------
    sigma_sfr_msun_yr_kpc2 : float
        Mean SFR surface density within the effective radius,
        :math:`\\Sigma_{\\mathrm{SFR}} = \\mathrm{SFR} / (2\\pi R_e^2)`, in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.
    breakout_ratio : float
        Dimensionless ratio :math:`\\Sigma_{\\mathrm{SFR}} / \\Sigma_{\\mathrm{SFR,crit}}`
        relative to the Heckman et al. (2015) wind breakout threshold.
    is_breakout : bool
        ``True`` if :math:`\\Sigma_{\\mathrm{SFR}} \\ge \\Sigma_{\\mathrm{SFR,crit}}`.
    murray_eddington_luminosity_erg_s : float
        Murray, Quataert & Thompson (2005) momentum-driven Eddington luminosity
        :math:`L_M = 4 f_g c \\sigma^4 / G` in :math:`\\mathrm{erg\\,s^{-1}}`.
    eddington_flux_dust_erg_s_cm2 : float
        Thompson, Quataert & Murray (2005) dust-opacity-limited Eddington flux
        :math:`F_{\\mathrm{Edd}} = 2\\pi G c \\Sigma_{\\mathrm{gas}} / \\kappa_{\\mathrm{IR}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    tau_ir : float
        Dimensionless IR dust optical depth
        :math:`\\tau_{\\mathrm{IR}} = \\kappa_{\\mathrm{IR}} \\Sigma_{\\mathrm{gas}}`.
    radiation_force_boost : float
        Total radiation-pressure momentum coupling factor
        :math:`(1 - e^{-\\tau_{\\mathrm{UV}}}) + \\tau_{\\mathrm{IR}}`.
    """

    sigma_sfr_msun_yr_kpc2: float
    breakout_ratio: float
    is_breakout: bool
    murray_eddington_luminosity_erg_s: float
    eddington_flux_dust_erg_s_cm2: float
    tau_ir: float
    radiation_force_boost: float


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


def _validate_unit_interval_open_zero(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def murray05_eddington_luminosity_erg_s(
    sigma_kms: float,
    *,
    gas_fraction_fg: float = DEFAULT_GAS_FRACTION_FG,
) -> float:
    """Compute the Murray, Quataert & Thompson (2005) momentum-driven Eddington luminosity.

    Evaluates Eq. (12) of Murray, Quataert & Thompson (2005, ApJ, 618, 569) for
    an isothermal sphere with 1D velocity dispersion :math:`\\sigma` and gas
    mass fraction :math:`f_g`:

    .. math::
        L_M = \\frac{4 f_g c}{G} \\sigma^4

    This sets the critical bolometric luminosity at which single-scattering
    radiation pressure (:math:`L/c`) balances self-gravity on a gas shell of
    mass :math:`M_{\\mathrm{gas}}(r) = 2 f_g \\sigma^2 r / G`, producing the
    :math:`L_M \\propto \\sigma^4` Faber-Jackson / :math:`M_{\\mathrm{BH}}-\\sigma`
    scaling.

    Parameters
    ----------
    sigma_kms : float
        Isothermal 1D velocity dispersion :math:`\\sigma` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    gas_fraction_fg : float, optional
        Gas mass fraction :math:`f_g \\in (0, 1]` (default ``0.16``, cosmic
        baryon fraction).

    Returns
    -------
    float
        Momentum-driven Eddington luminosity :math:`L_M` in
        :math:`\\mathrm{erg\\,s^{-1}}`.
    """
    sigma = _validate_positive(sigma_kms, "sigma_kms")
    fg = _validate_unit_interval_open_zero(gas_fraction_fg, "gas_fraction_fg")

    sigma_cms = sigma * KM_CM
    sigma2 = sigma_cms * sigma_cms
    return (4.0 * fg * C_CM_S / G_CGS) * (sigma2 * sigma2)


def eddington_flux_dust_erg_s_cm2(
    sigma_gas_msun_pc2: float,
    *,
    kappa_ir_cm2_g: float = DEFAULT_KAPPA_IR_CM2_G,
) -> float:
    """Compute the dust-opacity-limited Eddington flux in an optically thick starburst disk.

    Evaluates Eq. (20) of Thompson, Quataert & Murray (2005, ApJ, 630, 167) for
    a thin self-gravitating gas disk of surface density
    :math:`\\Sigma_{\\mathrm{gas}}` and Rosseland mean IR dust opacity
    :math:`\\kappa_{\\mathrm{IR}}`:

    .. math::
        F_{\\mathrm{Edd}} = \\frac{2\\pi G c \\Sigma_{\\mathrm{gas}}}{\\kappa_{\\mathrm{IR}}}

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    kappa_ir_cm2_g : float, optional
        Rosseland mean dust opacity in the IR :math:`\\kappa_{\\mathrm{IR}}`
        in :math:`\\mathrm{cm^2\\,g^{-1}}` (:math:`> 0`, default ``5.0``).

    Returns
    -------
    float
        Eddington radiative flux :math:`F_{\\mathrm{Edd}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    kappa_ir = _validate_positive(kappa_ir_cm2_g, "kappa_ir_cm2_g")

    sigma_gas_cgs = sigma_gas * MSUN_PER_PC2_CGS
    return (2.0 * math.pi * G_CGS * C_CM_S * sigma_gas_cgs) / kappa_ir


def ir_optical_depth(
    sigma_gas_msun_pc2: float,
    *,
    kappa_ir_cm2_g: float = DEFAULT_KAPPA_IR_CM2_G,
) -> float:
    """Compute the infrared dust optical depth :math:`\\tau_{\\mathrm{IR}}`.

    Evaluates :math:`\\tau_{\\mathrm{IR}} = \\kappa_{\\mathrm{IR}} \\Sigma_{\\mathrm{gas}}`
    (Thompson, Quataert & Murray 2005; Murray, Ménard & Thompson 2011; Zhang
    2018), where :math:`\\Sigma_{\\mathrm{gas}}` is converted from
    :math:`M_\\odot\\,\\mathrm{pc}^{-2}` to :math:`\\mathrm{g\\,cm^{-2}}`.

    Parameters
    ----------
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    kappa_ir_cm2_g : float, optional
        Rosseland mean IR dust opacity :math:`\\kappa_{\\mathrm{IR}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}` (:math:`> 0`, default ``5.0``).

    Returns
    -------
    float
        Dimensionless IR optical depth :math:`\\tau_{\\mathrm{IR}}`.
    """
    sigma_gas = _validate_positive(sigma_gas_msun_pc2, "sigma_gas_msun_pc2")
    kappa_ir = _validate_positive(kappa_ir_cm2_g, "kappa_ir_cm2_g")

    return kappa_ir * sigma_gas * MSUN_PER_PC2_CGS


def radiation_pressure_force_boost(tau_uv: float, tau_ir: float) -> float:
    """Compute the total radiation-pressure momentum coupling factor.

    Combines single-scattering absorption of UV/optical photons with
    multiple-scattering trapping of reprocessed IR photons (Murray, Quataert &
    Thompson 2005; Thompson, Quataert & Murray 2005; Zhang 2018):

    .. math::
        f_{\\mathrm{rad}} = \\left(1 - e^{-\\tau_{\\mathrm{UV}}}\\right) + \\tau_{\\mathrm{IR}}

    Evaluated via ``-math.expm1(-tau_uv) + tau_ir`` to avoid catastrophic
    cancellation in the optically thin UV limit (:math:`\\tau_{\\mathrm{UV}} \\ll 1`).

    Parameters
    ----------
    tau_uv : float
        UV/optical dust optical depth :math:`\\tau_{\\mathrm{UV}}` (:math:`\\ge 0`).
    tau_ir : float
        IR dust optical depth :math:`\\tau_{\\mathrm{IR}}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Dimensionless radiation momentum coupling factor
        :math:`\\dot{p}_{\\mathrm{rad}} / (L/c)`.
    """
    uv = _validate_non_negative(tau_uv, "tau_uv")
    ir = _validate_non_negative(tau_ir, "tau_ir")

    single_scatter = 0.0 if uv == 0.0 else -math.expm1(-uv)
    return single_scatter + ir


def heckman15_wind_breakout_ratio(
    sigma_sfr_msun_yr_kpc2: float,
    *,
    threshold_msun_yr_kpc2: float = DEFAULT_HECKMAN15_BREAKOUT_THRESHOLD_MSUN_YR_KPC2,
) -> tuple[float, bool]:
    """Evaluate the Heckman (2002) / Heckman et al. (2015) starburst wind breakout criterion.

    Compares the galaxy SFR surface density :math:`\\Sigma_{\\mathrm{SFR}}` to
    the canonical starburst outflow launch threshold
    :math:`\\Sigma_{\\mathrm{SFR,crit}} = 0.1\\,M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`
    (Heckman 2002; Heckman et al. 2015, ApJ, 809, 147).

    Parameters
    ----------
    sigma_sfr_msun_yr_kpc2 : float
        SFR surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}` (:math:`> 0`).
    threshold_msun_yr_kpc2 : float, optional
        Critical SFR surface density threshold in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}` (:math:`> 0`,
        default ``0.1``).

    Returns
    -------
    tuple[float, bool]
        ``(ratio, is_breakout)`` where ``ratio = sigma_sfr_msun_yr_kpc2 /
        threshold_msun_yr_kpc2`` and ``is_breakout`` is ``True`` when
        ``sigma_sfr_msun_yr_kpc2 >= threshold_msun_yr_kpc2``.
    """
    sigma_sfr = _validate_positive(sigma_sfr_msun_yr_kpc2, "sigma_sfr_msun_yr_kpc2")
    threshold = _validate_positive(threshold_msun_yr_kpc2, "threshold_msun_yr_kpc2")

    return (sigma_sfr / threshold, sigma_sfr >= threshold)


def momentum_driven_wind_velocity_kms(
    v_circ_kms: float,
    eddington_gamma: float,
    r_over_r0: float,
) -> float:
    """Compute the Murray et al. (2005) isothermal-halo momentum-driven shell velocity.

    Evaluates Eq. (25) of Murray, Quataert & Thompson (2005, ApJ, 618, 569) for
    a super-Eddington (:math:`\\Gamma_{\\mathrm{Edd}} > 1`) momentum-driven
    shell accelerated from launch radius :math:`r_0` to radius :math:`r \\ge r_0`
    in a singular isothermal sphere with circular velocity :math:`v_c`:

    .. math::
        v(r) = 2 v_c \\sqrt{\\left(\\Gamma_{\\mathrm{Edd}} - 1\\right) \\ln\\!\\left(\\frac{r}{r_0}\\right)}

    Parameters
    ----------
    v_circ_kms : float
        Isothermal halo circular velocity :math:`v_c` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    eddington_gamma : float
        Dimensionless Eddington ratio :math:`\\Gamma_{\\mathrm{Edd}} = L / L_M`
        (:math:`> 1.0`).
    r_over_r0 : float
        Dimensionless radial expansion ratio :math:`r / r_0` (:math:`\\ge 1.0`).

    Returns
    -------
    float
        Shell velocity :math:`v(r)` in :math:`\\mathrm{km\\,s^{-1}}` (exact
        ``0.0`` when ``r_over_r0 == 1.0``).
    """
    vc = _validate_positive(v_circ_kms, "v_circ_kms")
    gamma = _require_finite_float(eddington_gamma, "eddington_gamma")
    if gamma <= 1.0:
        raise ValueError(f"eddington_gamma must be strictly greater than 1.0, got {eddington_gamma!r}")
    ratio = _require_finite_float(r_over_r0, "r_over_r0")
    if ratio < 1.0:
        raise ValueError(f"r_over_r0 must be >= 1.0, got {r_over_r0!r}")

    if ratio == 1.0:
        return 0.0
    return 2.0 * vc * math.sqrt((gamma - 1.0) * math.log(ratio))


def starburst_sfr_surface_density(sfr_msun_yr: float, r_eff_kpc: float) -> float:
    """Compute the mean SFR surface density within the half-light radius :math:`R_e`.

    Follows the Heckman et al. (2015, ApJ, 809, 147) convention in which half of
    the total star formation lies within the effective radius :math:`R_e`:

    .. math::
        \\Sigma_{\\mathrm{SFR}} = \\frac{0.5\\,\\mathrm{SFR}}{\\pi R_e^2}
        = \\frac{\\mathrm{SFR}}{2\\pi R_e^2}

    Parameters
    ----------
    sfr_msun_yr : float
        Total star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    r_eff_kpc : float
        Effective (half-light) radius :math:`R_e` in :math:`\\mathrm{kpc}` (:math:`> 0`).

    Returns
    -------
    float
        Mean SFR surface density :math:`\\Sigma_{\\mathrm{SFR}}` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}`.
    """
    sfr = _validate_positive(sfr_msun_yr, "sfr_msun_yr")
    r_eff = _validate_positive(r_eff_kpc, "r_eff_kpc")

    return sfr / (2.0 * math.pi * r_eff * r_eff)


def evaluate_starburst_wind_launch(
    sfr_msun_yr: float,
    r_eff_kpc: float,
    sigma_kms: float,
    sigma_gas_msun_pc2: float,
    *,
    tau_uv: float,
    gas_fraction_fg: float = DEFAULT_GAS_FRACTION_FG,
    kappa_ir_cm2_g: float = DEFAULT_KAPPA_IR_CM2_G,
    threshold_msun_yr_kpc2: float = DEFAULT_HECKMAN15_BREAKOUT_THRESHOLD_MSUN_YR_KPC2,
) -> StarburstWindLaunchSummary:
    """Evaluate a complete suite of starburst wind launch criteria.

    Combines :func:`starburst_sfr_surface_density`,
    :func:`heckman15_wind_breakout_ratio`,
    :func:`murray05_eddington_luminosity_erg_s`,
    :func:`eddington_flux_dust_erg_s_cm2`, :func:`ir_optical_depth`, and
    :func:`radiation_pressure_force_boost` into an immutable
    :class:`StarburstWindLaunchSummary`.

    Parameters
    ----------
    sfr_msun_yr : float
        Total star formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}` (:math:`> 0`).
    r_eff_kpc : float
        Effective (half-light) radius :math:`R_e` in :math:`\\mathrm{kpc}` (:math:`> 0`).
    sigma_kms : float
        Isothermal 1D velocity dispersion :math:`\\sigma` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    sigma_gas_msun_pc2 : float
        Gas mass surface density :math:`\\Sigma_{\\mathrm{gas}}` in
        :math:`M_\\odot\\,\\mathrm{pc}^{-2}` (:math:`> 0`).
    tau_uv : float
        UV/optical dust optical depth :math:`\\tau_{\\mathrm{UV}}` (:math:`\\ge 0`).
    gas_fraction_fg : float, optional
        Gas mass fraction :math:`f_g \\in (0, 1]` (default ``0.16``).
    kappa_ir_cm2_g : float, optional
        Rosseland mean IR dust opacity :math:`\\kappa_{\\mathrm{IR}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}` (:math:`> 0`, default ``5.0``).
    threshold_msun_yr_kpc2 : float, optional
        Heckman et al. (2015) breakout threshold in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{kpc}^{-2}` (:math:`> 0`,
        default ``0.1``).

    Returns
    -------
    StarburstWindLaunchSummary
        Frozen summary dataclass containing all starburst wind launch diagnostics.
    """
    sigma_sfr = starburst_sfr_surface_density(sfr_msun_yr, r_eff_kpc)
    breakout_ratio, is_breakout = heckman15_wind_breakout_ratio(
        sigma_sfr,
        threshold_msun_yr_kpc2=threshold_msun_yr_kpc2,
    )
    l_m = murray05_eddington_luminosity_erg_s(sigma_kms, gas_fraction_fg=gas_fraction_fg)
    f_edd = eddington_flux_dust_erg_s_cm2(sigma_gas_msun_pc2, kappa_ir_cm2_g=kappa_ir_cm2_g)
    tau_ir = ir_optical_depth(sigma_gas_msun_pc2, kappa_ir_cm2_g=kappa_ir_cm2_g)
    boost = radiation_pressure_force_boost(tau_uv, tau_ir)

    return StarburstWindLaunchSummary(
        sigma_sfr_msun_yr_kpc2=sigma_sfr,
        breakout_ratio=breakout_ratio,
        is_breakout=is_breakout,
        murray_eddington_luminosity_erg_s=l_m,
        eddington_flux_dust_erg_s_cm2=f_edd,
        tau_ir=tau_ir,
        radiation_force_boost=boost,
    )
