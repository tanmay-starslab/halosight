"""Pure-Python molecular rotational excitation, radiative transfer, and rotational diagrams.

Zero-dependency, offline utilities for modeling local thermodynamic equilibrium (LTE)
rotational excitation, Rayleigh-Jeans equivalent radiation temperatures, line radiative
transfer, linear rigid-rotor spectroscopy, and Goldsmith & Langer (1999) population
(rotational) diagrams in molecular clouds and circumgalactic/interstellar gas:

- Rayleigh-Jeans equivalent radiation temperature
  :math:`J_\\nu(T) = (h\\nu / k_B) / [\\exp(h\\nu / k_B T) - 1]` with cancellation-free
  evaluation across the Rayleigh-Jeans (:math:`h\\nu \\ll k_B T`) and Wien
  (:math:`h\\nu \\gg k_B T`) limits (Rohlfs & Wilson 2004; Mangum & Shirley 2015).
- Exact single-slab radiative-transfer line brightness temperature
  :math:`T_R = [J_\\nu(T_{\\mathrm{ex}}) - J_\\nu(T_{\\mathrm{bg}})](1 - e^{-\\tau})`
  supporting emission (:math:`T_{\\mathrm{ex}} > T_{\\mathrm{bg}}`), absorption
  (:math:`T_{\\mathrm{ex}} < T_{\\mathrm{bg}}`), and exact zero at thermal equilibrium
  or zero optical depth (Draine 2011; Mangum & Shirley 2015).
- Linear rigid-rotor energy levels :math:`E_J / k_B = (h B_0 / k_B) J(J+1)`,
  electric-dipole transition frequencies :math:`\\nu_{J \\to J-1} = 2 B_0 J`,
  Euler-Maclaurin high-temperature partition function
  :math:`Q_{\\mathrm{rot}}(T) = k_B T / (h B_0) + 1/3 + (1/15)(h B_0 / k_B T)`
  (Mangum & Shirley 2015, Eq. 52), and exact direct-sum partition function.
- Optically-thin upper-level column density
  :math:`N_u^{\\mathrm{thin}} = (8\\pi k_B \\nu^2 / (h c^3 A_{ul})) \\int T_b\\,dv`
  (Goldsmith & Langer 1999, Eq. 9) and finite optical-depth correction factor
  :math:`C_\\tau = \\tau / (1 - e^{-\\tau})` (Goldsmith & Langer 1999, Eq. 16).
- Rotational-diagram construction and ordinary least-squares LTE fitting for
  rotational excitation temperature :math:`T_{\\mathrm{rot}}` and total molecular
  column density :math:`N_{\\mathrm{tot}}`.

All physical constants follow exact SI 2019 / CODATA 2018 values in CGS units.

References
----------
- Goldsmith, P. F., & Langer, W. D. (1999), ApJ, 517, 209 (population diagram
  analysis of molecular line emission, Eqs. 9 and 16).
- Rohlfs, K., & Wilson, T. L. (2004), *Tools of Radio Astronomy*, 4th ed.,
  Springer (Rayleigh-Jeans radiation temperature and radiative transfer).
- Fixsen, D. J. (2009), ApJ, 707, 916 (CMB monopole temperature
  :math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}`).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press (molecular rotational excitation and radiative transfer).
- Mangum, J. G., & Shirley, Y. L. (2015), PASP, 127, 266 (how to calculate
  molecular column density; Eq. 24 brightness temperature, Eq. 52 linear-rotor
  partition function, Eq. 78 upper-level column density).
- Shirley, Y. L. (2015), PASP, 127, 299 (critical density and effective excitation
  density of commonly observed dense-gas molecular tracers).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_CGS",
    "CO_B0_GHZ",
    "GHZ_TO_HZ",
    "H_CGS",
    "H_OVER_KB_K_S",
    "KB_CGS",
    "KM_CM",
    "T_CMB_0_K",
    "RotationalDiagramFit",
    "RotationalDiagramPoint",
    "RotationalTransitionSummary",
    "evaluate_rotational_transition",
    "fit_rotational_diagram",
    "line_brightness_temp_k",
    "lte_level_column_cm2",
    "optical_depth_correction_factor_ctau",
    "optically_thin_upper_column_cm2",
    "radiation_temp_j_nu_k",
    "rigid_rotor_energy_k",
    "rigid_rotor_partition_function",
    "rigid_rotor_partition_function_exact",
    "rigid_rotor_transition_freq_ghz",
    "rotational_diagram_point",
]

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_CGS: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_CGS: float = 1.380_649e-16

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CGS: float = 2.997_924_58e10

#: Derived ratio h / k_B [K s].
H_OVER_KB_K_S: float = H_CGS / KB_CGS

#: Frequency conversion factor [Hz GHz^-1].
GHZ_TO_HZ: float = 1.0e9

#: Velocity conversion factor [cm km^-1].
KM_CM: float = 1.0e5

#: Present-day cosmic microwave background monopole temperature [K] (Fixsen 2009).
T_CMB_0_K: float = 2.72548

#: Rotational constant B_0 of 12C16O [GHz] (rigid-rotor reference value).
CO_B0_GHZ: float = 57.635968

_SMALL_X_THRESHOLD: float = 1.0e-5
_LARGE_X_CUTOFF: float = 700.0


@dataclass(frozen=True)
class RotationalTransitionSummary:
    """Summary of radiative-transfer diagnostics for a linear-rotor transition.

    Attributes
    ----------
    j_upper : int
        Upper rotational quantum number :math:`J_u \\ge 1`.
    b0_ghz : float
        Molecular rotational constant :math:`B_0` in GHz.
    freq_ghz : float
        Transition frequency :math:`\\nu = 2 B_0 J_u` in GHz.
    upper_energy_k : float
        Upper-level energy :math:`E_{J_u} / k_B` in K.
    lower_energy_k : float
        Lower-level energy :math:`E_{J_u - 1} / k_B` in K.
    upper_degeneracy : int
        Statistical weight of the upper level :math:`g_u = 2 J_u + 1`.
    t_ex_k : float
        Excitation temperature :math:`T_{\\mathrm{ex}}` in K.
    t_bg_k : float
        Background radiation temperature :math:`T_{\\mathrm{bg}}` in K.
    tau : float
        Line-center optical depth :math:`\\tau \\ge 0`.
    j_nu_ex_k : float
        Radiation temperature :math:`J_\\nu(T_{\\mathrm{ex}})` in K.
    j_nu_bg_k : float
        Radiation temperature :math:`J_\\nu(T_{\\mathrm{bg}})` in K.
    brightness_temp_k : float
        Line brightness temperature :math:`T_R` in K.
    ctau : float
        Goldsmith & Langer (1999) optical-depth correction factor :math:`C_\\tau \\ge 1`.
    regime : str
        Line radiative regime: ``"emission"`` (:math:`T_R > 0`), ``"absorption"``
        (:math:`T_R < 0`), or ``"equilibrium"`` (:math:`T_R == 0`).
    """

    j_upper: int
    b0_ghz: float
    freq_ghz: float
    upper_energy_k: float
    lower_energy_k: float
    upper_degeneracy: int
    t_ex_k: float
    t_bg_k: float
    tau: float
    j_nu_ex_k: float
    j_nu_bg_k: float
    brightness_temp_k: float
    ctau: float
    regime: str


@dataclass(frozen=True)
class RotationalDiagramPoint:
    """Single transition measurement on a Goldsmith & Langer (1999) rotational diagram.

    Attributes
    ----------
    upper_energy_k : float
        Upper-level energy :math:`E_u / k_B` in K.
    n_u_thin_cm2 : float
        Optically-thin upper-level column density :math:`N_u^{\\mathrm{thin}}` in
        :math:`\\mathrm{cm}^{-2}`.
    n_u_corrected_cm2 : float
        Optical-depth-corrected upper-level column density
        :math:`N_u = N_u^{\\mathrm{thin}} C_\\tau` in :math:`\\mathrm{cm}^{-2}`.
    ln_n_u_over_g_u : float
        Ordinate :math:`\\ln(N_u / g_u)` where :math:`N_u` is in :math:`\\mathrm{cm}^{-2}`.
    ctau : float
        Applied optical-depth correction factor :math:`C_\\tau \\ge 1`.
    """

    upper_energy_k: float
    n_u_thin_cm2: float
    n_u_corrected_cm2: float
    ln_n_u_over_g_u: float
    ctau: float


@dataclass(frozen=True)
class RotationalDiagramFit:
    """Ordinary least-squares LTE fit to a molecular rotational diagram.

    Attributes
    ----------
    t_rot_k : float
        Derived rotational excitation temperature :math:`T_{\\mathrm{rot}} = -1 / m` in K.
    n_tot_cm2 : float
        Derived total molecular column density
        :math:`N_{\\mathrm{tot}} = Q_{\\mathrm{rot}}(T_{\\mathrm{rot}}) \\exp(b)` in
        :math:`\\mathrm{cm}^{-2}`.
    partition_function : float
        Linear-rotor partition function :math:`Q_{\\mathrm{rot}}(T_{\\mathrm{rot}})`.
    slope_inv_k : float
        Fitted linear slope :math:`m = -1 / T_{\\mathrm{rot}}` in :math:`\\mathrm{K}^{-1}`.
    intercept : float
        Fitted intercept :math:`b = \\ln(N_{\\mathrm{tot}} / Q_{\\mathrm{rot}})`.
    r_squared : float
        Coefficient of determination :math:`R^2 \\in [0, 1]`.
    n_lines : int
        Number of rotational transitions included in the fit.
    """

    t_rot_k: float
    n_tot_cm2: float
    partition_function: float
    slope_inv_k: float
    intercept: float
    r_squared: float
    n_lines: int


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


def _validate_int_min(value: int, name: str, min_value: int) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer >= {min_value}, got {type(value).__name__}")
    if value < min_value:
        raise ValueError(f"{name} must be >= {min_value}, got {value!r}")
    return value


def radiation_temp_j_nu_k(freq_ghz: float, temp_k: float) -> float:
    """Compute the Rayleigh-Jeans equivalent radiation temperature :math:`J_\\nu(T)`.

    Evaluates the Planck radiation temperature (Rohlfs & Wilson 2004;
    Mangum & Shirley 2015, Eq. 25):

    .. math::
        J_\\nu(T) = \\frac{h\\nu / k_B}{\\exp\\left(\\frac{h\\nu}{k_B T}\\right) - 1}

    using cancellation-free ``math.expm1`` for moderate arguments, the Taylor
    expansion :math:`T - T_0 / 2 + T_0^2 / (12 T)` for
    :math:`T_0 / T < 10^{-5}` (Rayleigh-Jeans limit), and exact ``0.0`` for
    :math:`T_0 / T > 700` (deep Wien limit) to prevent floating-point overflow.

    Parameters
    ----------
    freq_ghz : float
        Observing or transition frequency :math:`\\nu` in GHz (:math:`> 0`).
    temp_k : float
        Physical or excitation temperature :math:`T` in K (:math:`> 0`).

    Returns
    -------
    float
        Rayleigh-Jeans equivalent radiation temperature :math:`J_\\nu(T)` in K.
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    temp = _validate_positive(temp_k, "temp_k")

    t_0 = H_OVER_KB_K_S * (nu_ghz * GHZ_TO_HZ)
    x = t_0 / temp
    if x < _SMALL_X_THRESHOLD:
        return temp - 0.5 * t_0 + (t_0 * t_0) / (12.0 * temp)
    if x > _LARGE_X_CUTOFF:
        return 0.0
    return t_0 / math.expm1(x)


def line_brightness_temp_k(
    freq_ghz: float,
    t_ex_k: float,
    tau: float,
    *,
    t_bg_k: float = T_CMB_0_K,
) -> float:
    """Compute the radiative-transfer line brightness temperature :math:`T_R`.

    Evaluates the exact uniform-slab solution to the equation of radiative transfer
    in brightness-temperature units (Draine 2011; Mangum & Shirley 2015, Eq. 24):

    .. math::
        T_R = \\left[J_\\nu(T_{\\mathrm{ex}}) - J_\\nu(T_{\\mathrm{bg}})\\right]
              \\left(1 - e^{-\\tau}\\right)

    using cancellation-free ``-math.expm1(-tau)``. Returns exact ``0.0`` when
    :math:`T_{\\mathrm{ex}} == T_{\\mathrm{bg}}` or :math:`\\tau == 0`, positive
    values in emission (:math:`T_{\\mathrm{ex}} > T_{\\mathrm{bg}}`), and negative
    values in absorption (:math:`T_{\\mathrm{ex}} < T_{\\mathrm{bg}}`).

    Parameters
    ----------
    freq_ghz : float
        Transition frequency :math:`\\nu` in GHz (:math:`> 0`).
    t_ex_k : float
        Line excitation temperature :math:`T_{\\mathrm{ex}}` in K (:math:`> 0`).
    tau : float
        Optical depth :math:`\\tau` (:math:`\\ge 0`).
    t_bg_k : float, optional
        Background radiation temperature :math:`T_{\\mathrm{bg}}` in K (:math:`> 0`).
        Defaults to :math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}` (Fixsen 2009).

    Returns
    -------
    float
        Line brightness temperature :math:`T_R` in K.
    """
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    t_ex = _validate_positive(t_ex_k, "t_ex_k")
    tau_val = _validate_non_negative(tau, "tau")
    t_bg = _validate_positive(t_bg_k, "t_bg_k")

    if tau_val == 0.0 or t_ex == t_bg:
        return 0.0

    j_ex = radiation_temp_j_nu_k(nu_ghz, t_ex)
    j_bg = radiation_temp_j_nu_k(nu_ghz, t_bg)
    delta_j = j_ex - j_bg
    if delta_j == 0.0:
        return 0.0
    return delta_j * (-math.expm1(-tau_val))


def rigid_rotor_energy_k(j_level: int, b0_ghz: float) -> float:
    """Compute the rotational level energy :math:`E_J / k_B` of a linear rigid rotor.

    Evaluates (Draine 2011; Mangum & Shirley 2015):

    .. math::
        \\frac{E_J}{k_B} = \\frac{h B_0}{k_B} J (J + 1)

    For :math:`^{12}\\mathrm{C}^{16}\\mathrm{O}` (:math:`B_0 = 57.635968\\,\\mathrm{GHz}`),
    :math:`E_1 / k_B \\approx 5.532\\,\\mathrm{K}`.

    Parameters
    ----------
    j_level : int
        Rotational quantum number :math:`J \\ge 0`.
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).

    Returns
    -------
    float
        Level energy :math:`E_J / k_B` in K.
    """
    j = _validate_int_min(j_level, "j_level", 0)
    b0 = _validate_positive(b0_ghz, "b0_ghz")
    theta_rot_k = H_OVER_KB_K_S * (b0 * GHZ_TO_HZ)
    return theta_rot_k * float(j * (j + 1))


def rigid_rotor_transition_freq_ghz(j_upper: int, b0_ghz: float) -> float:
    """Compute the :math:`J \\to J - 1` transition frequency of a linear rigid rotor.

    Evaluates the electric-dipole (:math:`\\Delta J = -1`) transition frequency:

    .. math::
        \\nu_{J \\to J-1} = 2 B_0 J

    For :math:`^{12}\\mathrm{C}^{16}\\mathrm{O}` (:math:`B_0 = 57.635968\\,\\mathrm{GHz}`),
    :math:`\\mathrm{CO}(1\\text{--}0)` lies at :math:`115.271936\\,\\mathrm{GHz}`.

    Parameters
    ----------
    j_upper : int
        Upper rotational quantum number :math:`J_u \\ge 1`.
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).

    Returns
    -------
    float
        Transition frequency :math:`\\nu_{J \\to J-1}` in GHz.
    """
    j_u = _validate_int_min(j_upper, "j_upper", 1)
    b0 = _validate_positive(b0_ghz, "b0_ghz")
    return 2.0 * b0 * float(j_u)


def rigid_rotor_partition_function(temp_k: float, b0_ghz: float) -> float:
    """Compute the Euler-Maclaurin linear rigid-rotor partition function :math:`Q_{\\mathrm{rot}}(T)`.

    Evaluates the high-temperature asymptotic expansion (Mangum & Shirley 2015,
    PASP, 127, 266, Eq. 52):

    .. math::
        Q_{\\mathrm{rot}}(T) = \\frac{k_B T}{h B_0} + \\frac{1}{3}
                             + \\frac{1}{15} \\frac{h B_0}{k_B T}

    This expansion agrees with the exact direct sum
    :math:`\\sum_{J=0}^{\\infty} (2J + 1) \\exp[-E_J / (k_B T)]` to better than
    :math:`10^{-4}` in the high-temperature regime (:math:`k_B T \\gg h B_0`).

    Parameters
    ----------
    temp_k : float
        Rotational temperature :math:`T` in K (:math:`> 0`).
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).

    Returns
    -------
    float
        Dimensionless rotational partition function :math:`Q_{\\mathrm{rot}}(T)`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    b0 = _validate_positive(b0_ghz, "b0_ghz")

    theta_rot_k = H_OVER_KB_K_S * (b0 * GHZ_TO_HZ)
    ratio = theta_rot_k / temp
    return (1.0 / ratio) + (1.0 / 3.0) + (ratio / 15.0)


def rigid_rotor_partition_function_exact(
    temp_k: float,
    b0_ghz: float,
    *,
    j_max: int = 200,
) -> float:
    """Compute the linear rigid-rotor partition function by direct Boltzmann summation.

    Evaluates:

    .. math::
        Q_{\\mathrm{rot}}(T) = \\sum_{J=0}^{J_{\\max}} (2J + 1)
                               \\exp\\left(-\\frac{h B_0 J(J+1)}{k_B T}\\right)

    Useful at very low temperatures (:math:`k_B T \\lesssim h B_0`) where the
    Euler-Maclaurin approximation loses accuracy, and as a reference check.

    Parameters
    ----------
    temp_k : float
        Rotational temperature :math:`T` in K (:math:`> 0`).
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).
    j_max : int, optional
        Maximum rotational quantum number :math:`J_{\\max} \\ge 0` (default ``200``).

    Returns
    -------
    float
        Dimensionless rotational partition function :math:`Q_{\\mathrm{rot}}(T)`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    b0 = _validate_positive(b0_ghz, "b0_ghz")
    j_lim = _validate_int_min(j_max, "j_max", 0)

    theta_over_t = (H_OVER_KB_K_S * (b0 * GHZ_TO_HZ)) / temp
    total = 0.0
    for j in range(j_lim + 1):
        exponent = theta_over_t * float(j * (j + 1))
        if exponent > _LARGE_X_CUTOFF:
            break
        total += float(2 * j + 1) * math.exp(-exponent)
    return total


def optically_thin_upper_column_cm2(
    integrated_tb_k_kms: float,
    freq_ghz: float,
    a_ul_s: float,
) -> float:
    """Compute the optically-thin upper-level column density :math:`N_u^{\\mathrm{thin}}`.

    Evaluates Goldsmith & Langer (1999, ApJ, 517, 209, Eq. 9) and Mangum & Shirley
    (2015, Eq. 78) in CGS units:

    .. math::
        N_u^{\\mathrm{thin}} = \\frac{8 \\pi k_B \\nu^2}{h c^3 A_{ul}} \\int T_b \\, dv

    with :math:`\\int T_b \\, dv` converted from :math:`\\mathrm{K\\,km\\,s^{-1}}` to
    :math:`\\mathrm{K\\,cm\\,s^{-1}}`.

    Parameters
    ----------
    integrated_tb_k_kms : float
        Velocity-integrated line brightness temperature :math:`\\int T_b\\,dv` in
        :math:`\\mathrm{K\\,km\\,s^{-1}}` (:math:`> 0`).
    freq_ghz : float
        Transition frequency :math:`\\nu` in GHz (:math:`> 0`).
    a_ul_s : float
        Einstein spontaneous emission coefficient :math:`A_{ul}` in
        :math:`\\mathrm{s}^{-1}` (:math:`> 0`).

    Returns
    -------
    float
        Optically-thin upper-level column density :math:`N_u^{\\mathrm{thin}}` in
        :math:`\\mathrm{cm}^{-2}`.
    """
    w_k_kms = _validate_positive(integrated_tb_k_kms, "integrated_tb_k_kms")
    nu_ghz = _validate_positive(freq_ghz, "freq_ghz")
    a_ul = _validate_positive(a_ul_s, "a_ul_s")

    nu_hz = nu_ghz * GHZ_TO_HZ
    w_k_cms = w_k_kms * KM_CM
    return (8.0 * math.pi * KB_CGS * nu_hz * nu_hz * w_k_cms) / (H_CGS * (C_CGS**3) * a_ul)


def optical_depth_correction_factor_ctau(tau: float) -> float:
    """Compute the Goldsmith & Langer (1999) optical-depth correction factor :math:`C_\\tau`.

    Evaluates (Goldsmith & Langer 1999, ApJ, 517, 209, Eq. 16):

    .. math::
        C_\\tau = \\frac{\\tau}{1 - e^{-\\tau}} \\ge 1

    using exact ``1.0`` at :math:`\\tau == 0`, the Taylor series
    :math:`1 + \\tau / 2 + \\tau^2 / 12` for :math:`0 < \\tau < 10^{-5}`, and
    cancellation-free ``tau / (-math.expm1(-tau))`` otherwise.

    Parameters
    ----------
    tau : float
        Line optical depth :math:`\\tau \\ge 0`.

    Returns
    -------
    float
        Dimensionless optical-depth correction factor :math:`C_\\tau \\ge 1`.
    """
    tau_val = _validate_non_negative(tau, "tau")
    if tau_val == 0.0:
        return 1.0
    if tau_val < _SMALL_X_THRESHOLD:
        return 1.0 + 0.5 * tau_val + (tau_val * tau_val) / 12.0
    return tau_val / (-math.expm1(-tau_val))


def lte_level_column_cm2(
    total_column_cm2: float,
    j_level: int,
    temp_k: float,
    b0_ghz: float,
) -> float:
    """Compute the LTE Boltzmann level column density :math:`N_J` for a linear rotor.

    Evaluates:

    .. math::
        N_J = N_{\\mathrm{tot}} \\frac{2J + 1}{Q_{\\mathrm{rot}}(T)}
              \\exp\\left(-\\frac{E_J}{k_B T}\\right)

    Parameters
    ----------
    total_column_cm2 : float
        Total molecular column density :math:`N_{\\mathrm{tot}}` in
        :math:`\\mathrm{cm}^{-2}` (:math:`> 0`).
    j_level : int
        Rotational quantum number :math:`J \\ge 0`.
    temp_k : float
        Rotational excitation temperature :math:`T` in K (:math:`> 0`).
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).

    Returns
    -------
    float
        Level column density :math:`N_J` in :math:`\\mathrm{cm}^{-2}`.
    """
    n_tot = _validate_positive(total_column_cm2, "total_column_cm2")
    j = _validate_int_min(j_level, "j_level", 0)
    temp = _validate_positive(temp_k, "temp_k")
    b0 = _validate_positive(b0_ghz, "b0_ghz")

    q_rot = rigid_rotor_partition_function(temp, b0)
    e_j_k = rigid_rotor_energy_k(j, b0)
    exponent = e_j_k / temp
    if exponent > _LARGE_X_CUTOFF:
        return 0.0
    return n_tot * (float(2 * j + 1) / q_rot) * math.exp(-exponent)


def evaluate_rotational_transition(
    j_upper: int,
    b0_ghz: float,
    t_ex_k: float,
    tau: float,
    *,
    t_bg_k: float = T_CMB_0_K,
) -> RotationalTransitionSummary:
    """Evaluate spectroscopic and radiative-transfer diagnostics for a linear-rotor line.

    Parameters
    ----------
    j_upper : int
        Upper rotational quantum number :math:`J_u \\ge 1`.
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`).
    t_ex_k : float
        Line excitation temperature :math:`T_{\\mathrm{ex}}` in K (:math:`> 0`).
    tau : float
        Line-center optical depth :math:`\\tau \\ge 0`.
    t_bg_k : float, optional
        Background radiation temperature :math:`T_{\\mathrm{bg}}` in K (:math:`> 0`).
        Defaults to :math:`T_{\\mathrm{CMB},0} = 2.72548\\,\\mathrm{K}`.

    Returns
    -------
    RotationalTransitionSummary
        Frozen summary dataclass containing frequency, energies, radiation
        temperatures, brightness temperature, :math:`C_\\tau`, and emission/absorption
        regime classification.
    """
    j_u = _validate_int_min(j_upper, "j_upper", 1)
    b0 = _validate_positive(b0_ghz, "b0_ghz")
    t_ex = _validate_positive(t_ex_k, "t_ex_k")
    tau_val = _validate_non_negative(tau, "tau")
    t_bg = _validate_positive(t_bg_k, "t_bg_k")

    freq_ghz = rigid_rotor_transition_freq_ghz(j_u, b0)
    e_u_k = rigid_rotor_energy_k(j_u, b0)
    e_l_k = rigid_rotor_energy_k(j_u - 1, b0)
    j_ex = radiation_temp_j_nu_k(freq_ghz, t_ex)
    j_bg = radiation_temp_j_nu_k(freq_ghz, t_bg)
    t_r = line_brightness_temp_k(freq_ghz, t_ex, tau_val, t_bg_k=t_bg)
    ctau = optical_depth_correction_factor_ctau(tau_val)

    if t_r > 0.0:
        regime = "emission"
    elif t_r < 0.0:
        regime = "absorption"
    else:
        regime = "equilibrium"

    return RotationalTransitionSummary(
        j_upper=j_u,
        b0_ghz=b0,
        freq_ghz=freq_ghz,
        upper_energy_k=e_u_k,
        lower_energy_k=e_l_k,
        upper_degeneracy=2 * j_u + 1,
        t_ex_k=t_ex,
        t_bg_k=t_bg,
        tau=tau_val,
        j_nu_ex_k=j_ex,
        j_nu_bg_k=j_bg,
        brightness_temp_k=t_r,
        ctau=ctau,
        regime=regime,
    )


def rotational_diagram_point(
    integrated_tb_k_kms: float,
    freq_ghz: float,
    a_ul_s: float,
    upper_degeneracy: int,
    upper_energy_k: float,
    *,
    tau: float = 0.0,
) -> RotationalDiagramPoint:
    """Construct a single Goldsmith & Langer (1999) rotational-diagram data point.

    Computes :math:`N_u^{\\mathrm{thin}}`, applies the optical-depth correction
    :math:`N_u = N_u^{\\mathrm{thin}} C_\\tau`, and evaluates the rotational-diagram
    ordinate :math:`\\ln(N_u / g_u)`.

    Parameters
    ----------
    integrated_tb_k_kms : float
        Velocity-integrated line brightness temperature :math:`\\int T_b\\,dv` in
        :math:`\\mathrm{K\\,km\\,s^{-1}}` (:math:`> 0`).
    freq_ghz : float
        Transition frequency :math:`\\nu` in GHz (:math:`> 0`).
    a_ul_s : float
        Einstein spontaneous emission coefficient :math:`A_{ul}` in
        :math:`\\mathrm{s}^{-1}` (:math:`> 0`).
    upper_degeneracy : int
        Statistical weight of the upper level :math:`g_u \\ge 1`.
    upper_energy_k : float
        Upper-level energy :math:`E_u / k_B` in K (:math:`\\ge 0`).
    tau : float, optional
        Line optical depth :math:`\\tau \\ge 0` (default ``0.0``, optically thin).

    Returns
    -------
    RotationalDiagramPoint
        Frozen data point ready for :func:`fit_rotational_diagram`.
    """
    g_u = _validate_int_min(upper_degeneracy, "upper_degeneracy", 1)
    e_u = _validate_non_negative(upper_energy_k, "upper_energy_k")
    n_u_thin = optically_thin_upper_column_cm2(integrated_tb_k_kms, freq_ghz, a_ul_s)
    ctau = optical_depth_correction_factor_ctau(tau)
    n_u_corr = n_u_thin * ctau
    return RotationalDiagramPoint(
        upper_energy_k=e_u,
        n_u_thin_cm2=n_u_thin,
        n_u_corrected_cm2=n_u_corr,
        ln_n_u_over_g_u=math.log(n_u_corr / float(g_u)),
        ctau=ctau,
    )


def fit_rotational_diagram(
    points: Sequence[RotationalDiagramPoint],
    b0_ghz: float,
) -> RotationalDiagramFit:
    """Fit a Goldsmith & Langer (1999) rotational diagram via ordinary least squares.

    Fits the linear LTE Boltzmann relation:

    .. math::
        \\ln\\left(\\frac{N_u}{g_u}\\right)
        = \\ln\\left(\\frac{N_{\\mathrm{tot}}}{Q_{\\mathrm{rot}}(T_{\\mathrm{rot}})}\\right)
        - \\frac{E_u / k_B}{T_{\\mathrm{rot}}}

    recovering :math:`T_{\\mathrm{rot}} = -1 / m` and
    :math:`N_{\\mathrm{tot}} = Q_{\\mathrm{rot}}(T_{\\mathrm{rot}}) \\exp(b)`.

    Parameters
    ----------
    points : Sequence[RotationalDiagramPoint]
        At least two rotational-diagram measurements with distinct upper-level
        energies :math:`E_u / k_B`.
    b0_ghz : float
        Rotational constant :math:`B_0` in GHz (:math:`> 0`) used to evaluate
        :math:`Q_{\\mathrm{rot}}(T_{\\mathrm{rot}})`.

    Returns
    -------
    RotationalDiagramFit
        Frozen summary dataclass containing :math:`T_{\\mathrm{rot}}`,
        :math:`N_{\\mathrm{tot}}`, :math:`Q_{\\mathrm{rot}}`, slope, intercept,
        and :math:`R^2`.

    Raises
    ------
    ValueError
        If fewer than two points are supplied, energies are all identical, any
        coordinate is non-finite, or the fitted slope is non-negative
        (unphysical negative or infinite rotational temperature).
    """
    b0 = _validate_positive(b0_ghz, "b0_ghz")
    n = len(points)
    if n < 2:
        raise ValueError(f"points must contain at least 2 transitions, got {n}")

    xs: list[float] = []
    ys: list[float] = []
    for idx, pt in enumerate(points):
        if not isinstance(pt, RotationalDiagramPoint):
            raise ValueError(f"points[{idx}] must be a RotationalDiagramPoint, got {type(pt).__name__}")
        xs.append(_validate_non_negative(pt.upper_energy_k, f"points[{idx}].upper_energy_k"))
        ys.append(_require_finite_float(pt.ln_n_u_over_g_u, f"points[{idx}].ln_n_u_over_g_u"))

    mean_x = sum(xs) / float(n)
    mean_y = sum(ys) / float(n)

    s_xx = sum((x - mean_x) ** 2 for x in xs)
    if s_xx == 0.0:
        raise ValueError("points must span at least two distinct upper_energy_k values")

    s_xy = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    slope = s_xy / s_xx
    if slope >= 0.0:
        raise ValueError(
            f"rotational diagram slope must be strictly negative for positive T_rot, got {slope!r}"
        )

    intercept = mean_y - slope * mean_x
    t_rot_k = -1.0 / slope
    q_rot = rigid_rotor_partition_function(t_rot_k, b0)
    n_tot_cm2 = q_rot * math.exp(intercept)

    s_yy = sum((y - mean_y) ** 2 for y in ys)
    ss_res = sum((y - (intercept + slope * x)) ** 2 for x, y in zip(xs, ys))
    r_squared = 1.0 if s_yy == 0.0 else max(0.0, 1.0 - (ss_res / s_yy))

    return RotationalDiagramFit(
        t_rot_k=t_rot_k,
        n_tot_cm2=n_tot_cm2,
        partition_function=q_rot,
        slope_inv_k=slope,
        intercept=intercept,
        r_squared=r_squared,
        n_lines=n,
    )
