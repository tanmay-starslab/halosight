"""Pure-Python cosmic-ray and MHD circumgalactic medium (CGM) plasma physics.

Zero-dependency, offline utilities for computing magnetic pressure, Alfvén
speed, plasma beta, cosmic-ray pressure, relativistic Larmor gyroradius,
hadronic collisional cooling timescales, and Alfvén-wave cosmic-ray streaming
heating rates without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact Gaussian CGS values
and IAU 2012/2015 astronomical length definitions.

References
----------
- Spitzer, L. (1962), *Physics of Fully Ionized Gases*, 2nd ed., Wiley
  (magnetic pressure, Alfvén speed, plasma beta).
- Zweibel, E. G. (2013), PhPl, 20, 055501; (2017), PhPl, 24, 055402
  (cosmic-ray hydrodynamics and Alfvén-wave streaming heating).
- Pfrommer, C., & Enßlin, T. A. (2004), A&A, 413, 17; Guo, F., & Oh, S. P.
  (2008), MNRAS, 384, 251 (hadronic :math:`pp` collisional loss timescale).
- Ruszkowski, M., Yang, H.-Y. K., & Zweibel, E. (2017), ApJ, 834, 208;
  Butsky, I. S., & Quinn, T. R. (2018), ApJ, 868, 108 (cosmic-ray feedback in
  the CGM).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "AU_CM",
    "C_CM_S",
    "E_CHARGE_ESU",
    "EV_ERG",
    "GAMMA_CR_DEFAULT",
    "GEV_ERG",
    "HADRONIC_LOSS_TIME_REF_GYR",
    "KM_TO_CM",
    "KPC_CM",
    "PC_CM",
    "UG_TO_G",
    "alfven_speed_kms",
    "cosmic_ray_pressure_cgs",
    "cr_streaming_heating_rate_erg_cm3_s",
    "hadronic_loss_time_gyr",
    "larmor_gyroradius_cm",
    "magnetic_pressure_cgs",
    "plasma_beta",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact electronvolt in CGS energy units [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact gigaelectronvolt in CGS energy units [erg] (10^9 eV).
GEV_ERG: float = 1.0e9 * EV_ERG

#: Elementary charge in Gaussian CGS electrostatic units [statC = esu] (SI 2019 / CODATA 2018).
E_CHARGE_ESU: float = 1.602_176_634e-19 * C_CM_S * 0.1

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Conversion factor from kilometers to centimeters [cm km^-1].
KM_TO_CM: float = 1.0e5

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Default adiabatic index for an ultrarelativistic cosmic-ray fluid (4/3).
GAMMA_CR_DEFAULT: float = 4.0 / 3.0

#: Reference hadronic pp collisional loss time at n_H = 1 cm^-3 [Gyr]
#: (Pfrommer & Enßlin 2004; Guo & Oh 2008).
HADRONIC_LOSS_TIME_REF_GYR: float = 0.05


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


def _validate_positive_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be a positive integer, got {type(value).__name__}")
    out = int(value)
    if out <= 0:
        raise ValueError(f"{name} must be a positive integer, got {value!r}")
    return out


def magnetic_pressure_cgs(b_ug: float) -> float:
    """Magnetic pressure :math:`P_B = B^2 / (8\\pi)` in Gaussian CGS units.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`\\ge 0`).

    Returns
    -------
    float
        Magnetic pressure in :math:`\\mathrm{erg\\,cm^{-3}}`
        (:math:`\\mathrm{dyn\\,cm^{-2}}`).
    """
    b_val = _validate_non_negative(b_ug, "b_ug")
    b_g = b_val * UG_TO_G
    return (b_g * b_g) / (8.0 * math.pi)


def alfven_speed_kms(b_ug: float, rho_g_cm3: float) -> float:
    """Ideal-MHD Alfvén speed :math:`v_A = B / \\sqrt{4\\pi\\rho}` in :math:`\\mathrm{km\\,s^{-1}}`.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`\\ge 0`).
    rho_g_cm3 : float
        Gas mass density in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Alfvén speed in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    b_val = _validate_non_negative(b_ug, "b_ug")
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    b_g = b_val * UG_TO_G
    v_cm_s = b_g / math.sqrt(4.0 * math.pi * rho)
    return v_cm_s / KM_TO_CM


def plasma_beta(thermal_pressure_cgs: float, b_ug: float) -> float:
    """Dimensionless plasma beta :math:`\\beta = P_{\\mathrm{th}} / P_B`.

    Measures the ratio of thermal gas pressure to magnetic pressure. Values
    :math:`\\beta \\gg 1` correspond to thermally dominated plasma,
    :math:`\\beta = 1` to thermal-magnetic equipartition, and
    :math:`\\beta \\ll 1` to magnetically dominated plasma.

    Parameters
    ----------
    thermal_pressure_cgs : float
        Thermal gas pressure in :math:`\\mathrm{erg\\,cm^{-3}}` (:math:`\\ge 0`).
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`> 0`).

    Returns
    -------
    float
        Dimensionless plasma beta :math:`\\beta \\ge 0`.
    """
    p_th = _validate_non_negative(thermal_pressure_cgs, "thermal_pressure_cgs")
    b_val = _validate_positive(b_ug, "b_ug")
    p_b = magnetic_pressure_cgs(b_val)
    if p_b == 0.0:
        raise ValueError(f"b_ug is too small to compute a non-zero magnetic pressure, got {b_ug!r}")
    return p_th / p_b


def cosmic_ray_pressure_cgs(
    e_cr_erg_cm3: float,
    *,
    gamma_cr: float = GAMMA_CR_DEFAULT,
) -> float:
    """Cosmic-ray pressure :math:`P_{\\mathrm{cr}} = (\\gamma_{\\mathrm{cr}} - 1) e_{\\mathrm{cr}}`.

    Parameters
    ----------
    e_cr_erg_cm3 : float
        Cosmic-ray energy density in :math:`\\mathrm{erg\\,cm^{-3}}` (:math:`\\ge 0`).
    gamma_cr : float, optional
        Cosmic-ray adiabatic index (:math:`> 1`). Default is ``4 / 3`` for an
        ultrarelativistic ideal cosmic-ray fluid.

    Returns
    -------
    float
        Cosmic-ray pressure in :math:`\\mathrm{erg\\,cm^{-3}}`.
    """
    e_cr = _validate_non_negative(e_cr_erg_cm3, "e_cr_erg_cm3")
    gamma = _require_finite_float(gamma_cr, "gamma_cr")
    if gamma <= 1.0:
        raise ValueError(f"gamma_cr must be strictly greater than 1.0, got {gamma_cr!r}")
    return (gamma - 1.0) * e_cr


def larmor_gyroradius_cm(
    energy_gev: float,
    b_ug: float,
    *,
    charge_z: int = 1,
) -> float:
    """Relativistic Larmor gyroradius :math:`r_L = E / (Z e B)` in centimeters.

    Evaluates the ultrarelativistic gyroradius (:math:`p c \\approx E`) in
    Gaussian CGS units. For a :math:`1\\,\\mathrm{GeV}` proton (:math:`Z = 1`)
    in a :math:`1\\,\\mu\\mathrm{G}` magnetic field,
    :math:`r_L \\approx 3.336 \\times 10^{12}\\,\\mathrm{cm} \\approx 0.223\\,\\mathrm{AU}`.

    Parameters
    ----------
    energy_gev : float
        Relativistic particle energy in GeV (:math:`> 0`).
    b_ug : float
        Magnetic field strength in microgauss (:math:`\\mu\\mathrm{G}`, :math:`> 0`).
    charge_z : int, optional
        Ion atomic charge number :math:`Z` (positive integer, default ``1``).

    Returns
    -------
    float
        Relativistic Larmor gyroradius in cm.
    """
    energy = _validate_positive(energy_gev, "energy_gev")
    b_val = _validate_positive(b_ug, "b_ug")
    z_int = _validate_positive_int(charge_z, "charge_z")
    energy_erg = energy * GEV_ERG
    b_g = b_val * UG_TO_G
    denom = float(z_int) * E_CHARGE_ESU * b_g
    if denom == 0.0:
        raise ValueError(f"b_ug is too small to compute a non-zero denominator, got {b_ug!r}")
    return energy_erg / denom


def hadronic_loss_time_gyr(n_h_cm3: float) -> float:
    """Hadronic :math:`pp` collisional cooling timescale in Gyr.

    Uses the standard CGM/ICM scaling relation (Pfrommer & Enßlin 2004;
    Guo & Oh 2008):

    .. math::
        t_{\\mathrm{had}} = \\frac{0.05\\,\\mathrm{Gyr}}{n_{\\mathrm{H}} / 1\\,\\mathrm{cm^{-3}}}.

    Parameters
    ----------
    n_h_cm3 : float
        Target hydrogen nucleon number density in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).

    Returns
    -------
    float
        Hadronic collisional cooling timescale in Gyr.
    """
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    return HADRONIC_LOSS_TIME_REF_GYR / n_h


def cr_streaming_heating_rate_erg_cm3_s(
    v_alfven_kms: float,
    grad_p_cr_cgs_per_kpc: float,
) -> float:
    """Alfvén-wave cosmic-ray streaming heating rate :math:`|v_A \\cdot \\nabla P_{\\mathrm{cr}}|`.

    Computes the volumetric heating rate deposited into the thermal gas via
    damped Alfvén waves excited by cosmic rays streaming down their pressure
    gradient (Zweibel 2013, 2017):

    .. math::
        \\mathcal{H}_{\\mathrm{CR}} = |v_A \\cdot \\nabla P_{\\mathrm{cr}}|.

    Parameters
    ----------
    v_alfven_kms : float
        Alfvén speed in :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\ge 0`).
    grad_p_cr_cgs_per_kpc : float
        Cosmic-ray pressure gradient along the magnetic field in
        :math:`\\mathrm{erg\\,cm^{-3}\\,kpc^{-1}}` (any finite real value;
        typically negative for radially declining halo profiles).

    Returns
    -------
    float
        Volumetric CR streaming heating rate in
        :math:`\\mathrm{erg\\,cm^{-3}\\,s^{-1}}` (:math:`\\ge 0`).
    """
    v_a_kms = _validate_non_negative(v_alfven_kms, "v_alfven_kms")
    grad_p = _require_finite_float(grad_p_cr_cgs_per_kpc, "grad_p_cr_cgs_per_kpc")
    v_a_cm_s = v_a_kms * KM_TO_CM
    grad_p_cgs_per_cm = abs(grad_p) / KPC_CM
    return v_a_cm_s * grad_p_cgs_per_cm
