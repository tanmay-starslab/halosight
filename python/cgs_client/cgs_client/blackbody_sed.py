"""Pure-Python thermal blackbody, dust MBB, and synchrotron SED utilities.

Zero-dependency, offline utilities for computing Planck thermal blackbody
specific intensities (:math:`B_\\nu`, :math:`B_\\lambda`), Wien displacement
peak wavelengths, Stefan-Boltzmann bolometric fluxes, optically thin modified
blackbody (MBB) dust flux ratios, and relativistic electron synchrotron cooling
timescales without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and the
IAU Julian year definition (:math:`365.25\\,\\mathrm{d} = 31\\,557\\,600\\,\\mathrm{s}`).

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley-Interscience (Planck function, Stefan-Boltzmann law,
  and isotropic pitch-angle-averaged synchrotron cooling).
- Hildebrand, R. H. (1983), QJRAS, 24, 267 (optically thin modified-blackbody
  thermal dust emission with emissivity index :math:`\\beta`).
- Casey, C. M., Narayanan, D., & Cooray, A. (2014), PhR, 541, 45 (dusty
  star-forming galaxy far-IR/submm MBB SEDs).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ANGSTROM_CM",
    "C_ANGSTROM_S",
    "C_CM_S",
    "DEFAULT_DUST_BETA",
    "H_PLANCK_ERG_S",
    "JULIAN_YEAR_S",
    "KB_ERG_K",
    "M_E_G",
    "MYR_S",
    "SIGMA_SB_CGS",
    "SIGMA_T_CM2",
    "UG_TO_G",
    "WIEN_B_A_K",
    "modified_blackbody_ratio",
    "planck_b_lambda_cgs",
    "planck_b_nu_cgs",
    "stefan_boltzmann_flux_cgs",
    "synchrotron_cooling_time_myr",
    "wien_peak_wavelength_a",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Angstrom in centimeters [cm A^-1].
ANGSTROM_CM: float = 1.0e-8

#: Exact speed of light in Angstroms per second [A s^-1].
C_ANGSTROM_S: float = C_CM_S / ANGSTROM_CM

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Electron mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_701_5e-28

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Stefan-Boltzmann constant [erg s^-1 cm^-2 K^-4] derived from exact SI 2019 constants.
SIGMA_SB_CGS: float = (
    2.0
    * math.pow(math.pi, 5.0)
    * math.pow(KB_ERG_K, 4.0)
    / (15.0 * math.pow(H_PLANCK_ERG_S, 3.0) * C_CM_S * C_CM_S)
)

#: Unique positive root of (5 - x) * exp(x) = 5 for the B_lambda Wien peak.
_WIEN_X_LAMBDA: float = 4.965_114_231_744_276

#: Wien displacement constant b [A K] (CODATA 2018: 2.897771955e7 A K).
WIEN_B_A_K: float = (H_PLANCK_ERG_S * C_ANGSTROM_S) / (KB_ERG_K * _WIEN_X_LAMBDA)

#: Default optically thin dust emissivity spectral index beta.
DEFAULT_DUST_BETA: float = 1.8

#: Conversion factor from microgauss to gauss [G uG^-1].
UG_TO_G: float = 1.0e-6

#: Exact IAU Julian year in seconds [s yr^-1].
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Megayear in seconds [s Myr^-1].
MYR_S: float = 1.0e6 * JULIAN_YEAR_S

#: Dimensionless frequency x = h nu / (k_B T) above which B_nu underflows cleanly to 0.0.
_WIEN_UNDERFLOW_X: float = 700.0

#: Dimensionless frequency x below which the Rayleigh-Jeans expansion avoids underflow.
_RAYLEIGH_JEANS_X: float = 1.0e-12

#: Threshold above which ln(exp(x) - 1) == x to full float64 precision.
_LOG_EXPM1_ASYMPTOTIC_X: float = 50.0

#: Precomputed factor 2 h / c^2 [erg s^3 cm^-2] for Planck B_nu.
_TWO_H_OVER_C2: float = (2.0 * H_PLANCK_ERG_S) / (C_CM_S * C_CM_S)

#: Precomputed factor 2 k_B / c^2 [erg s^2 cm^-2 K^-1] for Rayleigh-Jeans B_nu.
_TWO_KB_OVER_C2: float = (2.0 * KB_ERG_K) / (C_CM_S * C_CM_S)

#: Precomputed synchrotron cooling numerator 6 pi m_e c / sigma_T [G^2 s].
_SYNC_COOL_NUMERATOR_G2_S: float = (6.0 * math.pi * M_E_G * C_CM_S) / SIGMA_T_CM2


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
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


def _log_expm1(x: float) -> float:
    """Compute ``ln(exp(x) - 1)`` without overflow for ``x > 0``."""
    if x > _LOG_EXPM1_ASYMPTOTIC_X:
        return x
    if x < _RAYLEIGH_JEANS_X:
        return math.log(x) + 0.5 * x
    return math.log(math.expm1(x))


def planck_b_nu_cgs(freq_hz: float, temp_k: float) -> float:
    """Planck blackbody specific intensity :math:`B_\\nu(T)` in CGS units.

    Evaluates

    .. math::
        B_\\nu(T) = \\frac{2 h \\nu^3}{c^2} \\frac{1}{e^{h \\nu / (k_B T)} - 1}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}\\,sr^{-1}}].

    Uses ``math.expm1`` for numerical accuracy at small
    :math:`x = h \\nu / (k_B T)`, a second-order Rayleigh-Jeans guard for
    :math:`x < 10^{-12}` (avoiding division by zero if :math:`x` underflows),
    and a clean ``0.0`` Wien underflow guard for :math:`x > 700` so
    ``OverflowError`` never occurs.

    Parameters
    ----------
    freq_hz : float
        Frequency :math:`\\nu` in Hz (:math:`> 0`).
    temp_k : float
        Blackbody temperature :math:`T` in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Specific intensity :math:`B_\\nu(T)` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,Hz^{-1}\\,sr^{-1}}`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    temp = _validate_positive(temp_k, "temp_k")
    x = (H_PLANCK_ERG_S * freq) / (KB_ERG_K * temp)
    if x > _WIEN_UNDERFLOW_X:
        return 0.0
    if x < _RAYLEIGH_JEANS_X:
        return (_TWO_KB_OVER_C2 * (freq * temp) * freq) * (1.0 - 0.5 * x)
    return (_TWO_H_OVER_C2 * math.pow(freq, 3.0)) / math.expm1(x)


def planck_b_lambda_cgs(wavelength_a: float, temp_k: float) -> float:
    """Planck blackbody specific intensity :math:`B_\\lambda(T)` per Angstrom.

    Evaluates

    .. math::
        B_\\lambda(T) = \\frac{\\nu}{\\lambda} B_\\nu(\\nu, T)
        = \\frac{2 h c^2}{\\lambda_{\\mathrm{cm}}^5}
          \\frac{1}{e^{h c / (\\lambda_{\\mathrm{cm}} k_B T)} - 1} \\times 10^{-8}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}\\,sr^{-1}}],

    preserving the exact energy conservation identity
    :math:`\\lambda B_\\lambda = \\nu B_\\nu` and inheriting the small-:math:`x`
    Rayleigh-Jeans and :math:`x > 700` Wien underflow guards.

    Parameters
    ----------
    wavelength_a : float
        Wavelength :math:`\\lambda` in Angstroms (:math:`> 0`).
    temp_k : float
        Blackbody temperature :math:`T` in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Specific intensity :math:`B_\\lambda(T)` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,\\text{\\AA}^{-1}\\,sr^{-1}}`.
    """
    lam_a = _validate_positive(wavelength_a, "wavelength_a")
    temp = _validate_positive(temp_k, "temp_k")
    freq_hz = C_ANGSTROM_S / lam_a
    b_nu = planck_b_nu_cgs(freq_hz, temp)
    if b_nu == 0.0:
        return 0.0
    return (freq_hz / lam_a) * b_nu


def wien_peak_wavelength_a(temp_k: float) -> float:
    """Wien displacement peak wavelength :math:`\\lambda_{\\mathrm{peak}}` in Angstroms.

    Computes the wavelength at which :math:`B_\\lambda(T)` attains its maximum:

    .. math::
        \\lambda_{\\mathrm{peak}} = \\frac{b}{T},
        \\qquad b \\approx 2.897771955 \\times 10^7\\,\\text{\\AA}\\,\\mathrm{K}.

    Parameters
    ----------
    temp_k : float
        Blackbody temperature :math:`T` in Kelvin (:math:`> 0`).

    Returns
    -------
    float
        Peak wavelength :math:`\\lambda_{\\mathrm{peak}}` in Angstroms.
    """
    temp = _validate_positive(temp_k, "temp_k")
    return WIEN_B_A_K / temp


def stefan_boltzmann_flux_cgs(temp_k: float) -> float:
    """Bolometric blackbody surface flux :math:`F = \\sigma_{\\mathrm{SB}} T^4`.

    Matches the exact hemispherical integral
    :math:`F = \\pi \\int_0^\\infty B_\\nu(T)\\,d\\nu = \\sigma_{\\mathrm{SB}} T^4`
    in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.

    Parameters
    ----------
    temp_k : float
        Blackbody temperature :math:`T` in Kelvin (:math:`\\ge 0`).

    Returns
    -------
    float
        Bolometric flux :math:`F` in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
    """
    temp = _validate_non_negative(temp_k, "temp_k")
    if temp == 0.0:
        return 0.0
    return SIGMA_SB_CGS * math.pow(temp, 4.0)


def modified_blackbody_ratio(
    freq_hz: float,
    ref_freq_hz: float,
    temp_dust_k: float,
    *,
    beta_dust: float = DEFAULT_DUST_BETA,
) -> float:
    """Optically thin modified-blackbody (MBB) dust flux ratio :math:`f_\\nu / f_{\\nu_0}`.

    Evaluates

    .. math::
        \\frac{f_\\nu}{f_{\\nu_0}}
        = \\left(\\frac{\\nu}{\\nu_0}\\right)^{\\beta}
          \\frac{B_\\nu(T_d)}{B_{\\nu_0}(T_d)}
        = \\left(\\frac{\\nu}{\\nu_0}\\right)^{3 + \\beta}
          \\frac{e^{h \\nu_0 / (k_B T_d)} - 1}{e^{h \\nu / (k_B T_d)} - 1},

    with Rayleigh-Jeans cancellation for :math:`x, x_0 < 10^{-12}` and
    overflow-free log-space evaluation in the deep Wien tail
    (:math:`x > 700` or :math:`x_0 > 700`).

    Parameters
    ----------
    freq_hz : float
        Target observing frequency :math:`\\nu` in Hz (:math:`> 0`).
    ref_freq_hz : float
        Reference frequency :math:`\\nu_0` in Hz (:math:`> 0`).
    temp_dust_k : float
        Dust equilibrium temperature :math:`T_d` in Kelvin (:math:`> 0`).
    beta_dust : float, optional
        Dust emissivity spectral index :math:`\\beta` (finite real).
        Default is ``1.8``.

    Returns
    -------
    float
        Dimensionless MBB flux-density ratio :math:`f_\\nu / f_{\\nu_0}`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    ref_freq = _validate_positive(ref_freq_hz, "ref_freq_hz")
    temp_d = _validate_positive(temp_dust_k, "temp_dust_k")
    beta = _require_finite_float(beta_dust, "beta_dust")

    if freq == ref_freq:
        return 1.0

    nu_ratio = freq / ref_freq
    x = (H_PLANCK_ERG_S * freq) / (KB_ERG_K * temp_d)
    x0 = (H_PLANCK_ERG_S * ref_freq) / (KB_ERG_K * temp_d)

    if x < _RAYLEIGH_JEANS_X and x0 < _RAYLEIGH_JEANS_X:
        return math.pow(nu_ratio, 2.0 + beta) * ((1.0 + 0.5 * x0) / (1.0 + 0.5 * x))

    if x < _RAYLEIGH_JEANS_X:
        if x0 > _LOG_EXPM1_ASYMPTOTIC_X:
            log_ratio = (
                (2.0 + beta) * math.log(nu_ratio)
                + _log_expm1(x0)
                - math.log(x0)
                - math.log1p(0.5 * x)
            )
            if log_ratio < -745.0:
                return 0.0
            return math.exp(log_ratio)
        return math.pow(nu_ratio, 2.0 + beta) * (math.expm1(x0) / (x0 * (1.0 + 0.5 * x)))

    if x0 < _RAYLEIGH_JEANS_X:
        if x > _LOG_EXPM1_ASYMPTOTIC_X:
            log_ratio = (
                (2.0 + beta) * math.log(nu_ratio)
                + math.log(x)
                + math.log1p(0.5 * x0)
                - _log_expm1(x)
            )
            if log_ratio < -745.0:
                return 0.0
            return math.exp(log_ratio)
        return math.pow(nu_ratio, 2.0 + beta) * ((x * (1.0 + 0.5 * x0)) / math.expm1(x))

    if x > _LOG_EXPM1_ASYMPTOTIC_X or x0 > _LOG_EXPM1_ASYMPTOTIC_X:
        log_ratio = (3.0 + beta) * math.log(nu_ratio) + _log_expm1(x0) - _log_expm1(x)
        if log_ratio < -745.0:
            return 0.0
        return math.exp(log_ratio)

    return math.pow(nu_ratio, 3.0 + beta) * (math.expm1(x0) / math.expm1(x))


def synchrotron_cooling_time_myr(b_ug: float, gamma_e: float) -> float:
    """Relativistic electron synchrotron cooling timescale in Myr.

    Computes the isotropic pitch-angle-averaged radiative cooling time
    :math:`t_{\\mathrm{sync}} = E / P_{\\mathrm{sync}}`:

    .. math::
        t_{\\mathrm{sync}} = \\frac{6 \\pi m_e c}{\\sigma_T B^2 \\gamma_e}
        \\quad [\\mathrm{Myr}],

    where :math:`B = b_{\\mu\\mathrm{G}} \\times 10^{-6}\\,\\mathrm{G}` and
    :math:`1\\,\\mathrm{Myr} = 10^6 \\times 365.25 \\times 86\\,400\\,\\mathrm{s}`.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`> 0`).
    gamma_e : float
        Electron Lorentz factor :math:`\\gamma_e` (:math:`\\ge 1`).

    Returns
    -------
    float
        Synchrotron cooling timescale :math:`t_{\\mathrm{sync}}` in Myr.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    gamma = _validate_positive(gamma_e, "gamma_e")
    if gamma < 1.0:
        raise ValueError(f"gamma_e must be >= 1.0, got {gamma_e!r}")
    b_gauss = b_val * UG_TO_G
    t_sec = _SYNC_COOL_NUMERATOR_G2_S / (b_gauss * b_gauss * gamma)
    return t_sec / MYR_S
