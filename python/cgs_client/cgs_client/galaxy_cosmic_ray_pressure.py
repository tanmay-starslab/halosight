"""Pure-Python multiphase ISM/CGM pressure balance and cosmic-ray support diagnostics.

Zero-dependency, offline utilities for evaluating thermal, turbulent, magnetic,
and cosmic-ray pressure balance in the interstellar medium (ISM) and
circumgalactic medium (CGM) without requiring ``astropy`` or ``scipy``.
Provides exact CGS thermal and isotropic turbulent ram pressures, magnetic
pressure from microgauss field strengths, pressure conversion to
:math:`P / k_B` (:math:`\\mathrm{K\\,cm^{-3}}`), two-fluid thermal + cosmic-ray
composite adiabatic sound speed, the dimensionless cosmic-ray-to-thermal
pressure ratio :math:`X_{\\mathrm{CR}}`, full four-component multiphase
pressure budgets, and hydrostatic vertical disk gas scale heights.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Boulares, A., & Cox, D. P. (1990), ApJ, 365, 544 (Galactic hydrostatic
  equilibrium with magnetic tension and cosmic-ray diffusion; solar-neighborhood
  approximate equipartition among thermal, turbulent, magnetic, and cosmic-ray
  pressures).
- Salem, M., & Bryan, G. L. (2014), MNRAS, 437, 3312 (cosmic-ray-driven
  outflows in global galaxy disc models; two-fluid composite sound speed with
  :math:`\\gamma_{\\mathrm{th}} = 5/3` and :math:`\\gamma_{\\mathrm{CR}} = 4/3`).
- Zweibel, E. G. (2017), Physics of Plasmas, 24, 055402 (the basis for cosmic
  ray feedback: CR thermodynamics, pressure support, and composite sound speed).
- Chan, T. K., Kereš, D., Hopkins, P. F., Quataert, E., Su, K.-Y., Hayward,
  C. C., & Faucher-Giguère, C.-A. (2019), MNRAS, 488, 3716 (cosmic-ray feedback
  in the FIRE simulations: constraining cosmic-ray transport and pressure
  support with GeV gamma-ray emission).
- Ji, S., Chan, T. K., Hummels, C. B., Hopkins, P. F., Stern, J., Kereš, D.,
  Quataert, E., Faucher-Giguère, C.-A., & Murray, N. (2020), MNRAS, 496, 4221
  (properties of the circumgalactic medium in cosmic-ray-dominated galaxy
  haloes; :math:`X_{\\mathrm{CR}} = P_{\\mathrm{CR}} / P_{\\mathrm{th}} \\gg 1`
  non-thermal CR-supported CGM haloes).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "EV_CM3_TO_DYN_CM2",
    "GAMMA_COSMIC_RAY_RELATIVISTIC",
    "GAMMA_THERMAL_MONATOMIC",
    "KM_TO_CM",
    "K_B_ERG_K",
    "MICROGAUSS_TO_GAUSS",
    "PC_CM",
    "MultiphasePressureBudget",
    "PressureComponent",
    "composite_cr_thermal_sound_speed_kms",
    "cr_to_thermal_pressure_ratio",
    "magnetic_pressure_cgs",
    "multiphase_pressure_budget",
    "pressure_cgs_to_k_cm3",
    "thermal_pressure_cgs",
    "turbulent_pressure_cgs",
    "vertical_disk_scale_height_pc",
]

#: Exact Boltzmann constant [erg K^-1 = dyn cm K^-1] (SI 2019 / CODATA 2018).
K_B_ERG_K: float = 1.380_649e-16

#: Kilometers to centimeters conversion factor [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Microgauss to Gauss conversion factor [G uG^-1].
MICROGAUSS_TO_GAUSS: float = 1.0e-6

#: Exact energy-density / pressure conversion from eV cm^-3 to dyn cm^-2 (SI 2019).
EV_CM3_TO_DYN_CM2: float = 1.602_176_634e-12

#: Adiabatic index for a monatomic ideal thermal gas (:math:`\gamma_{\rm th} = 5/3`).
GAMMA_THERMAL_MONATOMIC: float = 5.0 / 3.0

#: Adiabatic index for an ultra-relativistic cosmic-ray fluid (:math:`\gamma_{\rm CR} = 4/3`).
GAMMA_COSMIC_RAY_RELATIVISTIC: float = 4.0 / 3.0

PressureComponent = Literal["thermal", "turbulent", "magnetic", "cosmic_ray"]


@dataclass(frozen=True)
class MultiphasePressureBudget:
    """Four-component ISM/CGM pressure budget and equipartition summary.

    Attributes
    ----------
    p_th_cgs : float
        Thermal gas pressure :math:`P_{\\mathrm{th}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    p_turb_cgs : float
        Turbulent ram pressure :math:`P_{\\mathrm{turb}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    p_mag_cgs : float
        Magnetic pressure :math:`P_{\\mathrm{mag}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    p_cr_cgs : float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    p_total_cgs : float
        Total multiphase pressure
        :math:`P_{\\mathrm{tot}} = P_{\\mathrm{th}} + P_{\\mathrm{turb}} + P_{\\mathrm{mag}} + P_{\\mathrm{CR}}`
        in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    p_total_k_cm3 : float
        Total pressure expressed as :math:`P_{\\mathrm{tot}} / k_B` in
        :math:`\\mathrm{K\\,cm^{-3}}`.
    f_th : float
        Fractional thermal pressure share :math:`P_{\\mathrm{th}} / P_{\\mathrm{tot}}`.
    f_turb : float
        Fractional turbulent pressure share :math:`P_{\\mathrm{turb}} / P_{\\mathrm{tot}}`.
    f_mag : float
        Fractional magnetic pressure share :math:`P_{\\mathrm{mag}} / P_{\\mathrm{tot}}`.
    f_cr : float
        Fractional cosmic-ray pressure share :math:`P_{\\mathrm{CR}} / P_{\\mathrm{tot}}`.
    dominant_component : PressureComponent
        Name of the component with the largest pressure share
        (``"thermal"``, ``"turbulent"``, ``"magnetic"``, or ``"cosmic_ray"``).
        Ties are broken deterministically in that order.
    nonthermal_fraction : float
        Total non-thermal pressure fraction :math:`1 - f_{\\mathrm{th}}`.
    """

    p_th_cgs: float
    p_turb_cgs: float
    p_mag_cgs: float
    p_cr_cgs: float
    p_total_cgs: float
    p_total_k_cm3: float
    f_th: float
    f_turb: float
    f_mag: float
    f_cr: float
    dominant_component: PressureComponent
    nonthermal_fraction: float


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


def thermal_pressure_cgs(n_total_cm3: float, temp_k: float) -> float:
    """Compute ideal-gas thermal pressure in CGS units.

    Evaluates:

    .. math::
        P_{\\mathrm{th}} = n_{\\mathrm{tot}} k_B T

    in :math:`\\mathrm{dyn\\,cm^{-2}}` (Boulares & Cox 1990).

    Parameters
    ----------
    n_total_cm3 : float
        Total particle number density :math:`n_{\\mathrm{tot}}` (ions +
        electrons + neutrals) in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    temp_k : float
        Gas kinetic temperature :math:`T` in :math:`\\mathrm{K}` (:math:`> 0`).

    Returns
    -------
    float
        Thermal pressure :math:`P_{\\mathrm{th}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    """
    n_tot = _validate_positive(n_total_cm3, "n_total_cm3")
    temp = _validate_positive(temp_k, "temp_k")
    return n_tot * K_B_ERG_K * temp


def pressure_cgs_to_k_cm3(p_cgs: float) -> float:
    """Convert CGS pressure to :math:`P / k_B` in :math:`\\mathrm{K\\,cm^{-3}}`.

    Parameters
    ----------
    p_cgs : float
        Pressure in :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Equivalent :math:`P / k_B` in :math:`\\mathrm{K\\,cm^{-3}}`.
    """
    pressure = _validate_non_negative(p_cgs, "p_cgs")
    return pressure / K_B_ERG_K


def turbulent_pressure_cgs(rho_g_cm3: float, sigma_1d_kms: float) -> float:
    """Compute isotropic turbulent ram pressure in CGS units.

    For isotropic three-dimensional turbulence with 1D velocity dispersion
    :math:`\\sigma_{1D}` (:math:`\\sigma_{3D}^2 = 3\\,\\sigma_{1D}^2`), the
    effective isotropic turbulent pressure is:

    .. math::
        P_{\\mathrm{turb}} = \\rho\\,\\sigma_{1D}^2 = \\frac{1}{3}\\rho\\,\\sigma_{3D}^2

    (Boulares & Cox 1990; Chan et al. 2019).

    Parameters
    ----------
    rho_g_cm3 : float
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    sigma_1d_kms : float
        One-dimensional turbulent velocity dispersion :math:`\\sigma_{1D}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Isotropic turbulent ram pressure :math:`P_{\\mathrm{turb}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}`.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    sigma_1d = _validate_non_negative(sigma_1d_kms, "sigma_1d_kms")
    sigma_cm_s = sigma_1d * KM_TO_CM
    return rho * sigma_cm_s * sigma_cm_s


def magnetic_pressure_cgs(b_microgauss: float) -> float:
    """Compute isotropic magnetic pressure from field strength in microgauss.

    Evaluates :math:`P_{\\mathrm{mag}} = B^2 / (8\\pi)` in Gaussian CGS units
    (Boulares & Cox 1990).

    Parameters
    ----------
    b_microgauss : float
        Magnetic field strength :math:`B` in :math:`\\mu\\mathrm{G}` (:math:`\\ge 0`).

    Returns
    -------
    float
        Magnetic pressure :math:`P_{\\mathrm{mag}}` in :math:`\\mathrm{dyn\\,cm^{-2}}`.
    """
    b_ug = _validate_non_negative(b_microgauss, "b_microgauss")
    b_gauss = b_ug * MICROGAUSS_TO_GAUSS
    return (b_gauss * b_gauss) / (8.0 * math.pi)


def composite_cr_thermal_sound_speed_kms(
    p_th_cgs: float,
    p_cr_cgs: float,
    rho_g_cm3: float,
    *,
    gamma_th: float = GAMMA_THERMAL_MONATOMIC,
    gamma_cr: float = GAMMA_COSMIC_RAY_RELATIVISTIC,
) -> float:
    """Compute the two-fluid thermal + cosmic-ray composite adiabatic sound speed.

    In a tightly coupled thermal + relativistic cosmic-ray plasma, linear
    adiabatic perturbations propagate at the composite sound speed:

    .. math::
        c_{s,\\mathrm{eff}} = \\sqrt{\\frac{\\gamma_{\\mathrm{th}} P_{\\mathrm{th}}
        + \\gamma_{\\mathrm{CR}} P_{\\mathrm{CR}}}{\\rho}}

    (Salem & Bryan 2014; Zweibel 2017; Ji et al. 2020). When
    ``p_cr_cgs == 0.0``, this reduces identically to the standard thermal
    adiabatic sound speed :math:`\\sqrt{\\gamma_{\\mathrm{th}} P_{\\mathrm{th}} / \\rho}`.

    Parameters
    ----------
    p_th_cgs : float
        Thermal gas pressure :math:`P_{\\mathrm{th}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    p_cr_cgs : float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    rho_g_cm3 : float
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    gamma_th : float, optional
        Thermal gas adiabatic index :math:`\\gamma_{\\mathrm{th}}` (:math:`> 0`),
        by default ``5.0 / 3.0``.
    gamma_cr : float, optional
        Cosmic-ray adiabatic index :math:`\\gamma_{\\mathrm{CR}}` (:math:`> 0`),
        by default ``4.0 / 3.0``.

    Returns
    -------
    float
        Effective composite adiabatic sound speed :math:`c_{s,\\mathrm{eff}}`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    p_th = _validate_non_negative(p_th_cgs, "p_th_cgs")
    p_cr = _validate_non_negative(p_cr_cgs, "p_cr_cgs")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    g_th = _validate_positive(gamma_th, "gamma_th")
    g_cr = _validate_positive(gamma_cr, "gamma_cr")

    cs_cm_s = math.sqrt((g_th * p_th + g_cr * p_cr) / rho)
    return cs_cm_s / KM_TO_CM


def cr_to_thermal_pressure_ratio(p_cr_cgs: float, p_th_cgs: float) -> float:
    """Compute the dimensionless cosmic-ray-to-thermal pressure ratio :math:`X_{\\mathrm{CR}}`.

    Evaluates:

    .. math::
        X_{\\mathrm{CR}} = \\frac{P_{\\mathrm{CR}}}{P_{\\mathrm{th}}}

    In cosmic-ray-dominated CGM simulations (Ji et al. 2020; Chan et al. 2019),
    :math:`X_{\\mathrm{CR}} \\gg 1` characterizes non-thermal pressure-supported
    haloes where cooler (:math:`T \\sim 10^4\\text{--}10^5\\,\\mathrm{K}`) gas
    can remain in global hydrostatic equilibrium.

    Parameters
    ----------
    p_cr_cgs : float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    p_th_cgs : float
        Thermal pressure :math:`P_{\\mathrm{th}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless pressure ratio :math:`X_{\\mathrm{CR}} = P_{\\mathrm{CR}} / P_{\\mathrm{th}}`.
    """
    p_cr = _validate_non_negative(p_cr_cgs, "p_cr_cgs")
    p_th = _validate_positive(p_th_cgs, "p_th_cgs")
    return p_cr / p_th


def multiphase_pressure_budget(
    p_th_cgs: float,
    p_turb_cgs: float,
    p_mag_cgs: float,
    p_cr_cgs: float,
) -> MultiphasePressureBudget:
    """Summarize total pressure, fractional shares, and dominant support channel.

    Combines thermal, turbulent, magnetic, and cosmic-ray pressures into a
    normalized multiphase budget following the four-component Galactic midplane
    framework of Boulares & Cox (1990), Zweibel (2017), and Ji et al. (2020).

    Parameters
    ----------
    p_th_cgs : float
        Thermal gas pressure :math:`P_{\\mathrm{th}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    p_turb_cgs : float
        Turbulent ram pressure :math:`P_{\\mathrm{turb}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    p_mag_cgs : float
        Magnetic pressure :math:`P_{\\mathrm{mag}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).
    p_cr_cgs : float
        Cosmic-ray pressure :math:`P_{\\mathrm{CR}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`\\ge 0`).

    Returns
    -------
    MultiphasePressureBudget
        Frozen dataclass containing total pressure (CGS and :math:`\\mathrm{K\\,cm^{-3}}`),
        normalized pressure fractions ``f_th``, ``f_turb``, ``f_mag``, ``f_cr``,
        ``dominant_component``, and ``nonthermal_fraction``.

    Raises
    ------
    ValueError
        If any pressure is negative, non-finite, or boolean, or if the total
        pressure is not strictly positive.
    """
    p_th = _validate_non_negative(p_th_cgs, "p_th_cgs")
    p_turb = _validate_non_negative(p_turb_cgs, "p_turb_cgs")
    p_mag = _validate_non_negative(p_mag_cgs, "p_mag_cgs")
    p_cr = _validate_non_negative(p_cr_cgs, "p_cr_cgs")

    p_total = p_th + p_turb + p_mag + p_cr
    if not math.isfinite(p_total) or p_total <= 0.0:
        raise ValueError(
            "Total pressure (p_th_cgs + p_turb_cgs + p_mag_cgs + p_cr_cgs) must be "
            f"strictly positive and finite, got {p_total!r}"
        )

    f_th = p_th / p_total
    f_turb = p_turb / p_total
    f_mag = p_mag / p_total
    f_cr = p_cr / p_total

    components: tuple[tuple[PressureComponent, float], ...] = (
        ("thermal", p_th),
        ("turbulent", p_turb),
        ("magnetic", p_mag),
        ("cosmic_ray", p_cr),
    )
    dominant_component: PressureComponent = max(components, key=lambda item: item[1])[0]

    return MultiphasePressureBudget(
        p_th_cgs=p_th,
        p_turb_cgs=p_turb,
        p_mag_cgs=p_mag,
        p_cr_cgs=p_cr,
        p_total_cgs=p_total,
        p_total_k_cm3=p_total / K_B_ERG_K,
        f_th=f_th,
        f_turb=f_turb,
        f_mag=f_mag,
        f_cr=f_cr,
        dominant_component=dominant_component,
        nonthermal_fraction=1.0 - f_th,
    )


def vertical_disk_scale_height_pc(
    total_pressure_cgs: float,
    rho_midplane_g_cm3: float,
    g_vertical_cm_s2: float,
) -> float:
    """Compute the hydrostatic vertical gas scale height of a galactic disk.

    From vertical hydrostatic balance :math:`dP_{\\mathrm{tot}}/dz = -\\rho g_z`,
    the characteristic vertical scale height is:

    .. math::
        H_z = \\frac{P_{\\mathrm{tot}}}{\\rho_0 g_z}

    converted from centimeters to parsecs (Boulares & Cox 1990; Salem & Bryan 2014).

    Parameters
    ----------
    total_pressure_cgs : float
        Total midplane pressure support :math:`P_{\\mathrm{tot}}` in
        :math:`\\mathrm{dyn\\,cm^{-2}}` (:math:`> 0`).
    rho_midplane_g_cm3 : float
        Midplane gas mass density :math:`\\rho_0` in
        :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    g_vertical_cm_s2 : float
        Characteristic vertical gravitational acceleration :math:`g_z` in
        :math:`\\mathrm{cm\\,s^{-2}}` (:math:`> 0`).

    Returns
    -------
    float
        Hydrostatic vertical gas scale height :math:`H_z` in :math:`\\mathrm{pc}`.
    """
    p_tot = _validate_positive(total_pressure_cgs, "total_pressure_cgs")
    rho_0 = _validate_positive(rho_midplane_g_cm3, "rho_midplane_g_cm3")
    g_z = _validate_positive(g_vertical_cm_s2, "g_vertical_cm_s2")

    h_cm = p_tot / (rho_0 * g_z)
    return h_cm / PC_CM
