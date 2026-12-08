"""Pure-Python Saha thermal ionization, Case A/B recombination, photoionization equilibrium, and Strömgren sphere utilities.

Zero-dependency, offline utilities for astrophysical ionization physics without
requiring ``astropy``, ``numpy``, or ``scipy``:

* Electron thermal de Broglie wavelength :math:`\\Lambda_e(T)`.
* Saha (1920) local thermodynamic equilibrium (LTE) ionization ratio
  :math:`n_{i+1} / n_i` evaluated in log-space for overflow/underflow safety.
* Exact cancellation-free pure-hydrogen LTE Saha ionized fraction
  :math:`x = n_e / n_{\\mathrm{H}} \\in [0, 1]`.
* Draine (2011) analytical Case A and Case B radiative recombination
  coefficients :math:`\\alpha_A(T)` and :math:`\\alpha_B(T)` for hydrogen.
* Exact cancellation-free pure-hydrogen photoionization equilibrium neutral
  fraction :math:`x_{\\mathrm{HI}} \\in [0, 1]`.
* Strömgren (1939) H II region ionization radius :math:`R_S` in parsecs with
  optional clumping factor :math:`C`.
* Frozen dataclasses (:class:`SahaEquilibriumState`,
  :class:`PhotoionizationEquilibriumState`, :class:`StromgrenSphere`) bundling
  self-consistent equilibrium quantities.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and IAU
2012/2015 astronomical definitions, consistent with ``cgs_client.units`` and
``cgs_client.photoionization``.

References
----------
- Saha, M. N. (1920), Phil. Mag., 40, 472 (ionization in the solar
  chromosphere; thermal ionization equilibrium equation).
- Strömgren, B. (1939), ApJ, 89, 526 (the physical state of interstellar
  hydrogen; classical H II region Strömgren sphere radius).
- Péquignot, D., Petitjean, P., & Boisson, C. (1991), A&A, 251, 680 (total and
  effective radiative recombination coefficients for hydrogenic ions).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed., University Science Books, Ch. 2
  (Case A and Case B recombination, photoionization equilibrium, and H II
  region structure).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press, Ch. 14, Eqs. (14.5) and (14.6) (accurate
  power-law/logarithmic fits to Case A and Case B hydrogen recombination
  coefficients :math:`\\alpha_A(T)` and :math:`\\alpha_B(T)`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AU_CM",
    "DRAINE11_ALPHA_A_NORM_CM3_S",
    "DRAINE11_ALPHA_B_NORM_CM3_S",
    "DRAINE11_T_REF_K",
    "EV_ERG",
    "H_PLANCK_ERG_S",
    "HYDROGEN_G_LOWER",
    "HYDROGEN_G_UPPER",
    "HYDROGEN_IONIZATION_ENERGY_EV",
    "KB_ERG_K",
    "M_E_G",
    "PC_CM",
    "RECOMBINATION_CASES",
    "PhotoionizationEquilibriumState",
    "RecombinationCase",
    "SahaEquilibriumState",
    "StromgrenSphere",
    "hydrogen_recombination_coeff_cm3_s",
    "photoionization_equilibrium",
    "photoionization_neutral_fraction",
    "saha_hydrogen_equilibrium",
    "saha_hydrogen_ionized_fraction",
    "saha_ion_ratio",
    "stromgren_radius_pc",
    "stromgren_sphere",
    "thermal_de_broglie_wavelength_cm",
]

#: Type alias for supported hydrogen radiative recombination cases.
RecombinationCase = Literal["A", "B"]

#: Valid hydrogen radiative recombination cases.
RECOMBINATION_CASES: tuple[RecombinationCase, RecombinationCase] = ("A", "B")

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Electron rest mass [g] (CODATA 2018).
M_E_G: float = 9.109_383_701_5e-28

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Ground-state neutral hydrogen (H I) ionization potential [eV] (NIST / CODATA 2018).
HYDROGEN_IONIZATION_ENERGY_EV: float = 13.598_434_49

#: Statistical weight of ground-state H I (1s, g_0 = 2 n^2 = 2).
HYDROGEN_G_LOWER: float = 2.0

#: Statistical weight of bare proton H II (g_1 = 1; nuclear spin cancels).
HYDROGEN_G_UPPER: float = 1.0

#: Draine (2011, Eq. 14.5) Case A recombination coefficient at T = 10^4 K [cm^3 s^-1].
DRAINE11_ALPHA_A_NORM_CM3_S: float = 4.13e-13

#: Draine (2011, Eq. 14.6) Case B recombination coefficient at T = 10^4 K [cm^3 s^-1].
DRAINE11_ALPHA_B_NORM_CM3_S: float = 2.54e-13

#: Reference temperature T_4 pivot [K] in Draine (2011, Eqs. 14.5 & 14.6).
DRAINE11_T_REF_K: float = 1.0e4

# Precomputed log constants for overflow/underflow-safe log-space evaluation.
_LOG_H_PLANCK: float = math.log(H_PLANCK_ERG_S)
_LOG_2PI_ME_KB: float = math.log(2.0 * math.pi * M_E_G * KB_ERG_K)
_LOG_PC_CM: float = math.log(PC_CM)
_LOG_3_OVER_4PI: float = math.log(3.0 / (4.0 * math.pi))

# Safe IEEE-754 float64 exponent bounds (avoiding OverflowError in math.exp).
_MAX_EXP_ARG: float = 709.782_712_893_384
_MIN_EXP_ARG: float = -745.133_219_101_941_2


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_case(case: Any) -> RecombinationCase:
    if isinstance(case, str):
        if case == "A":
            return "A"
        if case == "B":
            return "B"
    raise ValueError(f"case must be one of {RECOMBINATION_CASES}, got {case!r}")


def _log_thermal_de_broglie_wavelength_cm(temp_k: float) -> float:
    """Natural logarithm of the electron thermal de Broglie wavelength [cm]."""
    return _LOG_H_PLANCK - 0.5 * (_LOG_2PI_ME_KB + math.log(temp_k))


def _safe_exp(log_val: float) -> float:
    """Overflow/underflow-safe exponential returning ``0.0`` or ``inf`` at float64 bounds."""
    if log_val >= _MAX_EXP_ARG:
        return math.inf
    if log_val <= _MIN_EXP_ARG:
        return 0.0
    return math.exp(log_val)


@dataclass(frozen=True)
class SahaEquilibriumState:
    """Pure-hydrogen local thermodynamic equilibrium (LTE) Saha ionization state.

    Attributes
    ----------
    temp_k : float
        Gas temperature :math:`T` [K].
    n_h_total_cm3 : float
        Total hydrogen nucleon number density :math:`n_{\\mathrm{H}} = n_{\\mathrm{HI}} + n_{\\mathrm{HII}}` [:math:`\\mathrm{cm}^{-3}`].
    ionized_fraction : float
        Ionized hydrogen fraction :math:`x = n_{\\mathrm{HII}} / n_{\\mathrm{H}} \\in [0, 1]`.
    neutral_fraction : float
        Neutral hydrogen fraction :math:`1 - x = n_{\\mathrm{HI}} / n_{\\mathrm{H}} \\in [0, 1]`.
    n_e_cm3 : float
        Free electron number density :math:`n_e = x n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    n_hi_cm3 : float
        Neutral hydrogen number density :math:`n_{\\mathrm{HI}} = (1 - x) n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    n_hii_cm3 : float
        Ionized hydrogen (proton) number density :math:`n_{\\mathrm{HII}} = x n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    de_broglie_wavelength_cm : float
        Electron thermal de Broglie wavelength :math:`\\Lambda_e(T)` [cm].
    """

    temp_k: float
    n_h_total_cm3: float
    ionized_fraction: float
    neutral_fraction: float
    n_e_cm3: float
    n_hi_cm3: float
    n_hii_cm3: float
    de_broglie_wavelength_cm: float


@dataclass(frozen=True)
class PhotoionizationEquilibriumState:
    """Pure-hydrogen photoionization-recombination equilibrium state.

    Attributes
    ----------
    gamma_hi_s : float
        H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` [:math:`\\mathrm{s}^{-1}`].
    n_h_cm3 : float
        Total hydrogen number density :math:`n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    temp_k : float
        Gas electron temperature :math:`T` [K].
    case : RecombinationCase
        Radiative recombination case (``"A"`` or ``"B"``).
    recombination_coeff_cm3_s : float
        Hydrogen radiative recombination coefficient :math:`\\alpha(T)` [:math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`].
    neutral_fraction : float
        Equilibrium neutral fraction :math:`x_{\\mathrm{HI}} = n_{\\mathrm{HI}} / n_{\\mathrm{H}} \\in [0, 1]`.
    ionized_fraction : float
        Equilibrium ionized fraction :math:`1 - x_{\\mathrm{HI}} \\in [0, 1]`.
    n_hi_cm3 : float
        Neutral hydrogen number density :math:`n_{\\mathrm{HI}}` [:math:`\\mathrm{cm}^{-3}`].
    n_hii_cm3 : float
        Ionized hydrogen number density :math:`n_{\\mathrm{HII}}` [:math:`\\mathrm{cm}^{-3}`].
    n_e_cm3 : float
        Free electron number density :math:`n_e = n_{\\mathrm{HII}}` [:math:`\\mathrm{cm}^{-3}`].
    """

    gamma_hi_s: float
    n_h_cm3: float
    temp_k: float
    case: RecombinationCase
    recombination_coeff_cm3_s: float
    neutral_fraction: float
    ionized_fraction: float
    n_hi_cm3: float
    n_hii_cm3: float
    n_e_cm3: float


@dataclass(frozen=True)
class StromgrenSphere:
    """Classical Strömgren (1939) H II region ionization sphere summary.

    Attributes
    ----------
    q0_photons_s : float
        Ionizing photon production rate :math:`Q_0` (:math:`h\\nu \\ge 13.6\\,\\mathrm{eV}`) [:math:`\\mathrm{s}^{-1}`].
    n_h_cm3 : float
        Mean hydrogen number density :math:`n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    temp_k : float
        H II region electron temperature :math:`T` [K].
    clumping_factor : float
        Gas clumping factor :math:`C = \\langle n_{\\mathrm{H}}^2 \\rangle / \\langle n_{\\mathrm{H}} \\rangle^2`.
    alpha_b_cm3_s : float
        Case B hydrogen recombination coefficient :math:`\\alpha_B(T)` [:math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`].
    radius_pc : float
        Strömgren sphere radius :math:`R_S` [pc].
    radius_cm : float
        Strömgren sphere radius :math:`R_S` [cm].
    recombination_time_s : float
        Case B recombination timescale :math:`t_{\\mathrm{rec}} = (C n_{\\mathrm{H}} \\alpha_B(T))^{-1}` [s].
    """

    q0_photons_s: float
    n_h_cm3: float
    temp_k: float
    clumping_factor: float
    alpha_b_cm3_s: float
    radius_pc: float
    radius_cm: float
    recombination_time_s: float


def thermal_de_broglie_wavelength_cm(temp_k: float) -> float:
    """Electron thermal de Broglie wavelength :math:`\\Lambda_e(T)` in cm.

    Evaluates:

    .. math::
        \\Lambda_e(T) = \\frac{h}{\\sqrt{2\\pi m_e k_B T}}
        \\approx 7.45385 \\times 10^{-8}
        \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{-1/2}\\,\\mathrm{cm}.

    Parameters
    ----------
    temp_k : float
        Electron kinetic temperature :math:`T` in K (:math:`> 0`).

    Returns
    -------
    float
        Electron thermal de Broglie wavelength :math:`\\Lambda_e` in cm.

    Raises
    ------
    ValueError
        If ``temp_k`` is boolean, non-finite, or ``<= 0``.

    References
    ----------
    - Saha, M. N. (1920), Phil. Mag., 40, 472.
    - Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous
      Nebulae and Active Galactic Nuclei*, 2nd ed.
    """
    t = _validate_positive(temp_k, "temp_k")
    return math.exp(_log_thermal_de_broglie_wavelength_cm(t))


def saha_ion_ratio(
    temp_k: float,
    n_e_cm3: float,
    ionization_energy_ev: float,
    *,
    g_upper: float = HYDROGEN_G_UPPER,
    g_lower: float = HYDROGEN_G_LOWER,
) -> float:
    """Saha (1920) LTE ionization stage ratio :math:`n_{i+1} / n_i`.

    Evaluates the exact Saha thermal ionization equation in log-space for
    overflow and underflow safety:

    .. math::
        \\frac{n_{i+1}}{n_i}
        = \\frac{2 g_{i+1}}{n_e g_i \\Lambda_e(T)^3}
          \\exp\\!\\left(-\\frac{\\chi_i}{k_B T}\\right),

    where :math:`\\Lambda_e(T) = h / \\sqrt{2\\pi m_e k_B T}` is the electron
    thermal de Broglie wavelength and the factor of ``2`` accounts for the
    free-electron spin degeneracy (:math:`g_e = 2`).

    For ground-state hydrogen (:math:`\\chi = 13.59843449\\,\\mathrm{eV}`,
    :math:`g_{\\mathrm{upper}} = 1`, :math:`g_{\\mathrm{lower}} = 2`) at a
    solar photospheric electron density :math:`n_e = 10^{14}\\,\\mathrm{cm}^{-3}`,
    50% ionization (:math:`n_{\\mathrm{HII}} / n_{\\mathrm{HI}} = 1`) occurs
    near :math:`T \\approx 9340\\,\\mathrm{K}`.

    Parameters
    ----------
    temp_k : float
        Gas temperature :math:`T` in K (:math:`> 0`).
    n_e_cm3 : float
        Free electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    ionization_energy_ev : float
        Ionization potential :math:`\\chi_i` from stage :math:`i` to :math:`i+1`
        in eV (:math:`> 0`).
    g_upper : float, optional
        Partition function / statistical weight :math:`g_{i+1}` of the upper
        ionization stage (:math:`> 0`, default ``1.0`` for H II).
    g_lower : float, optional
        Partition function / statistical weight :math:`g_i` of the lower
        ionization stage (:math:`> 0`, default ``2.0`` for ground-state H I).

    Returns
    -------
    float
        Number density ratio :math:`n_{i+1} / n_i` (dimensionless, :math:`\\ge 0`;
        returns ``0.0`` on deep underflow and ``inf`` if the true ratio exceeds
        IEEE-754 float64 range).

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or ``<= 0``.

    References
    ----------
    - Saha, M. N. (1920), Phil. Mag., 40, 472.
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 3.
    """
    t = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    chi_ev = _validate_positive(ionization_energy_ev, "ionization_energy_ev")
    g_up = _validate_positive(g_upper, "g_upper")
    g_lo = _validate_positive(g_lower, "g_lower")

    log_lambda = _log_thermal_de_broglie_wavelength_cm(t)
    boltzmann_arg = (chi_ev * EV_ERG) / (KB_ERG_K * t)
    log_ratio = math.log(2.0) + math.log(g_up) - math.log(g_lo) - math.log(n_e) - 3.0 * log_lambda - boltzmann_arg
    return _safe_exp(log_ratio)


def _saha_hydrogen_log_r(temp_k: float, n_h_total_cm3: float) -> float:
    """Natural logarithm of the dimensionless Saha parameter ``r = S(T) / n_H``."""
    # 2 * g_HII / g_HI = 2 * 1 / 2 = 1, so ln(2 * g_HII / g_HI) = 0.
    log_lambda = _log_thermal_de_broglie_wavelength_cm(temp_k)
    boltzmann_arg = (HYDROGEN_IONIZATION_ENERGY_EV * EV_ERG) / (KB_ERG_K * temp_k)
    return -3.0 * log_lambda - boltzmann_arg - math.log(n_h_total_cm3)


def _saha_fractions_from_log_r(log_r: float) -> tuple[float, float]:
    """Return cancellation-free ``(ionized_fraction, neutral_fraction)`` from ``ln(r)``."""
    if log_r >= 50.0:
        # 1 - x = x^2 / r ~ 1/r < 2e-22; x rounds to 1.0 while 1 - x remains representable.
        return 1.0, _safe_exp(-log_r)
    if log_r >= 0.0:
        # r >= 1: x = 2 / (1 + sqrt(1 + 4/r)), and 1 - x = x^2 / r avoids 1 - x cancellation.
        inv_r = math.exp(-log_r)
        x_ion = 2.0 / (1.0 + math.sqrt(1.0 + 4.0 * inv_r))
        return x_ion, x_ion * x_ion * inv_r
    if log_r <= 2.0 * _MIN_EXP_ARG:
        return 0.0, 1.0

    # 0 < r < 1: x = 2*sqrt(r) / (sqrt(r) + sqrt(r + 4)) < 0.618, so 1 - x has no cancellation.
    sqrt_r = math.exp(0.5 * log_r)
    r = math.exp(log_r) if log_r > _MIN_EXP_ARG else 0.0
    x_ion = (2.0 * sqrt_r) / (sqrt_r + math.sqrt(r + 4.0))
    return x_ion, 1.0 - x_ion


def saha_hydrogen_ionized_fraction(temp_k: float, n_h_total_cm3: float) -> float:
    """Exact pure-hydrogen LTE Saha ionized fraction :math:`x = n_e / n_{\\mathrm{H}}`.

    Solves the pure-hydrogen Saha equilibrium equation with charge neutrality
    (:math:`n_e = n_{\\mathrm{HII}} = x n_{\\mathrm{H}}`,
    :math:`n_{\\mathrm{HI}} = (1 - x) n_{\\mathrm{H}}`):

    .. math::
        \\frac{x^2}{1 - x} = \\frac{S(T)}{n_{\\mathrm{H}}} \\equiv r,
        \\qquad
        S(T) = \\frac{1}{\\Lambda_e(T)^3}
               \\exp\\!\\left(-\\frac{\\chi_{\\mathrm{H}}}{k_B T}\\right),

    using the cancellation-free and overflow-safe closed-form solution:

    .. math::
        x = \\frac{2 r}{r + \\sqrt{r^2 + 4 r}} \\in [0, 1].

    For :math:`r \\ge 1`, the algebraically equivalent form
    :math:`2 / (1 + \\sqrt{1 + 4/r})` avoids intermediate squaring overflow;
    for :math:`r < 1`, :math:`2\\sqrt{r} / (\\sqrt{r} + \\sqrt{r + 4})` with
    :math:`\\sqrt{r} = \\exp(\\tfrac{1}{2}\\ln r)` preserves accuracy even when
    :math:`r` itself underflows float64.

    Parameters
    ----------
    temp_k : float
        Gas temperature :math:`T` in K (:math:`> 0`).
    n_h_total_cm3 : float
        Total hydrogen nucleon number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).

    Returns
    -------
    float
        Ionized hydrogen fraction :math:`x \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``temp_k`` or ``n_h_total_cm3`` is boolean, non-finite, or ``<= 0``.

    References
    ----------
    - Saha, M. N. (1920), Phil. Mag., 40, 472.
    """
    t = _validate_positive(temp_k, "temp_k")
    n_h = _validate_positive(n_h_total_cm3, "n_h_total_cm3")
    x_ion, _ = _saha_fractions_from_log_r(_saha_hydrogen_log_r(t, n_h))
    return x_ion


def saha_hydrogen_equilibrium(
    temp_k: float,
    n_h_total_cm3: float,
) -> SahaEquilibriumState:
    """Compute a complete pure-hydrogen LTE Saha equilibrium state.

    Both ``ionized_fraction`` and ``neutral_fraction`` are computed directly
    from the Saha equilibrium parameter without subtractive cancellation, so
    trace neutral fractions in highly ionized gas (where ``ionized_fraction``
    rounds to ``1.0``) remain accurately represented.

    Parameters
    ----------
    temp_k : float
        Gas temperature :math:`T` in K (:math:`> 0`).
    n_h_total_cm3 : float
        Total hydrogen nucleon number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).

    Returns
    -------
    SahaEquilibriumState
        Frozen dataclass containing ionized/neutral fractions, species
        densities, and electron thermal de Broglie wavelength.

    Raises
    ------
    ValueError
        If ``temp_k`` or ``n_h_total_cm3`` is boolean, non-finite, or ``<= 0``.
    """
    t = _validate_positive(temp_k, "temp_k")
    n_h = _validate_positive(n_h_total_cm3, "n_h_total_cm3")
    x_ion, x_neut = _saha_fractions_from_log_r(_saha_hydrogen_log_r(t, n_h))
    n_ion = x_ion * n_h
    return SahaEquilibriumState(
        temp_k=t,
        n_h_total_cm3=n_h,
        ionized_fraction=x_ion,
        neutral_fraction=x_neut,
        n_e_cm3=n_ion,
        n_hi_cm3=x_neut * n_h,
        n_hii_cm3=n_ion,
        de_broglie_wavelength_cm=thermal_de_broglie_wavelength_cm(t),
    )


def hydrogen_recombination_coeff_cm3_s(
    temp_k: float,
    *,
    case: RecombinationCase = "B",
) -> float:
    """Draine (2011) hydrogen Case A or Case B radiative recombination coefficient.

    Evaluates Eqs. (14.5) and (14.6) of Draine (2011) with
    :math:`T_4 = T / 10^4\\,\\mathrm{K}`:

    .. math::
        \\alpha_A(T) = 4.13 \\times 10^{-13}\\,
                       T_4^{-0.7131 - 0.0115 \\ln T_4}\\,\\mathrm{cm}^3\\,\\mathrm{s}^{-1},

    .. math::
        \\alpha_B(T) = 2.54 \\times 10^{-13}\\,
                       T_4^{-0.8163 - 0.0208 \\ln T_4}\\,\\mathrm{cm}^3\\,\\mathrm{s}^{-1}.

    Case A includes radiative recombinations directly to the :math:`n = 1`
    ground state (optically thin to Lyman continuum photons), while Case B
    excludes ground-state captures ("on-the-spot" approximation for optically
    thick nebulae and H II regions), so :math:`\\alpha_A(T) > \\alpha_B(T)`.

    Parameters
    ----------
    temp_k : float
        Gas electron temperature :math:`T` in K (:math:`> 0`).
    case : {"A", "B"}, optional
        Radiative recombination case (default ``"B"``).

    Returns
    -------
    float
        Recombination rate coefficient :math:`\\alpha_A(T)` or
        :math:`\\alpha_B(T)` in :math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}`.

    Raises
    ------
    ValueError
        If ``temp_k`` is boolean, non-finite, or ``<= 0``, or if ``case`` is not
        ``"A"`` or ``"B"``.

    References
    ----------
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Eqs. (14.5) & (14.6).
    - Péquignot, D., Petitjean, P., & Boisson, C. (1991), A&A, 251, 680.
    - Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous
      Nebulae and Active Galactic Nuclei*, 2nd ed., Ch. 2.
    """
    t = _validate_positive(temp_k, "temp_k")
    resolved_case = _validate_case(case)

    ln_t4 = math.log(t / DRAINE11_T_REF_K)
    if resolved_case == "A":
        exponent = (-0.7131 - 0.0115 * ln_t4) * ln_t4
        norm = DRAINE11_ALPHA_A_NORM_CM3_S
    else:
        exponent = (-0.8163 - 0.0208 * ln_t4) * ln_t4
        norm = DRAINE11_ALPHA_B_NORM_CM3_S

    return norm * math.exp(exponent)


def _photoionization_fractions(
    gamma: float,
    n_h: float,
    alpha: float,
) -> tuple[float, float]:
    """Return cancellation-free ``(neutral_fraction, ionized_fraction)``."""
    if gamma == 0.0:
        return 1.0, 0.0

    log_beta = math.log(n_h) + math.log(alpha) - math.log(gamma)
    if log_beta >= 100.0:
        # 1 - x_HI = sqrt(x_HI / beta) ~ beta^(-1/2) < 2e-22; x_HI rounds to 1.0.
        return 1.0, _safe_exp(-0.5 * log_beta)
    if log_beta <= _MIN_EXP_ARG:
        return 0.0, 1.0

    beta = math.exp(log_beta)
    if beta >= 1.0:
        inv_beta = 1.0 / beta
        x_hi = 1.0 / (1.0 + 0.5 * inv_beta + math.sqrt(inv_beta + 0.25 * inv_beta * inv_beta))
        # Exact balance: (1 - x_HI)^2 = x_HI / beta avoids 1 - x_HI cancellation.
        x_hii = math.sqrt(x_hi * inv_beta)
        return x_hi, x_hii

    x_hi = (2.0 * beta) / (2.0 * beta + 1.0 + math.sqrt(4.0 * beta + 1.0))
    return x_hi, 1.0 - x_hi


def photoionization_neutral_fraction(
    gamma_hi_s: float,
    n_h_cm3: float,
    temp_k: float,
    *,
    case: RecombinationCase = "B",
) -> float:
    """Exact pure-hydrogen photoionization equilibrium neutral fraction :math:`x_{\\mathrm{HI}}`.

    Solves the steady-state photoionization-recombination balance for pure
    hydrogen (:math:`n_{\\mathrm{HI}} = x_{\\mathrm{HI}} n_{\\mathrm{H}}`,
    :math:`n_e = n_{\\mathrm{HII}} = (1 - x_{\\mathrm{HI}}) n_{\\mathrm{H}}`):

    .. math::
        \\Gamma_{\\mathrm{HI}} x_{\\mathrm{HI}}
        = n_{\\mathrm{H}} (1 - x_{\\mathrm{HI}})^2 \\alpha(T).

    Defining the dimensionless recombination-to-ionization ratio
    :math:`\\beta = n_{\\mathrm{H}} \\alpha(T) / \\Gamma_{\\mathrm{HI}}`, the
    cancellation-free physical root in :math:`[0, 1]` is:

    .. math::
        x_{\\mathrm{HI}}
        = \\frac{2\\beta}{2\\beta + 1 + \\sqrt{4\\beta + 1}},

    which cleanly recovers the optically-thin highly ionized limit
    :math:`x_{\\mathrm{HI}} \\approx n_{\\mathrm{H}} \\alpha(T) / \\Gamma_{\\mathrm{HI}}`
    for :math:`\\beta \\ll 1` and approaches ``1.0`` as :math:`\\Gamma_{\\mathrm{HI}} \\to 0`.

    Parameters
    ----------
    gamma_hi_s : float
        H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` in
        :math:`\\mathrm{s}^{-1}` (:math:`\\ge 0`).
    n_h_cm3 : float
        Total hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    temp_k : float
        Gas electron temperature :math:`T` in K (:math:`> 0`).
    case : {"A", "B"}, optional
        Radiative recombination case (default ``"B"``).

    Returns
    -------
    float
        Equilibrium neutral hydrogen fraction :math:`x_{\\mathrm{HI}} \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``gamma_hi_s < 0``, ``n_h_cm3 <= 0``, ``temp_k <= 0``, any numeric
        input is boolean or non-finite, or ``case`` is not ``"A"`` or ``"B"``.

    References
    ----------
    - Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous
      Nebulae and Active Galactic Nuclei*, 2nd ed., Ch. 2.
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 14–15.
    """
    gamma = _validate_non_negative(gamma_hi_s, "gamma_hi_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t = _validate_positive(temp_k, "temp_k")
    resolved_case = _validate_case(case)

    alpha = hydrogen_recombination_coeff_cm3_s(t, case=resolved_case)
    x_hi, _ = _photoionization_fractions(gamma, n_h, alpha)
    return x_hi


def photoionization_equilibrium(
    gamma_hi_s: float,
    n_h_cm3: float,
    temp_k: float,
    *,
    case: RecombinationCase = "B",
) -> PhotoionizationEquilibriumState:
    """Compute a complete pure-hydrogen photoionization equilibrium state.

    Both ``neutral_fraction`` and ``ionized_fraction`` are computed directly
    without subtractive cancellation, preserving trace ionized fractions in
    strongly neutral gas as well as trace neutral fractions in highly ionized
    gas.

    Parameters
    ----------
    gamma_hi_s : float
        H I photoionization rate :math:`\\Gamma_{\\mathrm{HI}}` in
        :math:`\\mathrm{s}^{-1}` (:math:`\\ge 0`).
    n_h_cm3 : float
        Total hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    temp_k : float
        Gas electron temperature :math:`T` in K (:math:`> 0`).
    case : {"A", "B"}, optional
        Radiative recombination case (default ``"B"``).

    Returns
    -------
    PhotoionizationEquilibriumState
        Frozen dataclass containing the recombination coefficient, neutral and
        ionized fractions, and species densities.

    Raises
    ------
    ValueError
        If any argument fails strict physical validation.
    """
    gamma = _validate_non_negative(gamma_hi_s, "gamma_hi_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t = _validate_positive(temp_k, "temp_k")
    resolved_case = _validate_case(case)

    alpha = hydrogen_recombination_coeff_cm3_s(t, case=resolved_case)
    x_hi, x_hii = _photoionization_fractions(gamma, n_h, alpha)
    n_hii = x_hii * n_h
    return PhotoionizationEquilibriumState(
        gamma_hi_s=gamma,
        n_h_cm3=n_h,
        temp_k=t,
        case=resolved_case,
        recombination_coeff_cm3_s=alpha,
        neutral_fraction=x_hi,
        ionized_fraction=x_hii,
        n_hi_cm3=x_hi * n_h,
        n_hii_cm3=n_hii,
        n_e_cm3=n_hii,
    )


def stromgren_radius_pc(
    q0_photons_s: float,
    n_h_cm3: float,
    *,
    temp_k: float = DRAINE11_T_REF_K,
    clumping_factor: float = 1.0,
) -> float:
    """Strömgren (1939) H II region ionization radius :math:`R_S` in parsecs.

    Evaluates the classical Case B ionization-recombination balance sphere:

    .. math::
        R_S = \\left(
            \\frac{3 Q_0}{4\\pi C n_{\\mathrm{H}}^2 \\alpha_B(T)}
        \\right)^{1/3},

    converted to parsecs via the IAU 2015 parsec definition. For a canonical
    O-star ionizing photon rate :math:`Q_0 = 10^{49}\\,\\mathrm{s}^{-1}`,
    :math:`n_{\\mathrm{H}} = 100\\,\\mathrm{cm}^{-3}`, :math:`T = 10^4\\,\\mathrm{K}`,
    and :math:`C = 1`, :math:`R_S \\approx 3.17\\,\\mathrm{pc}`.

    Parameters
    ----------
    q0_photons_s : float
        Ionizing photon production rate :math:`Q_0` (:math:`h\\nu \\ge 13.6\\,\\mathrm{eV}`)
        in :math:`\\mathrm{s}^{-1}` (:math:`> 0`).
    n_h_cm3 : float
        Mean hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    temp_k : float, optional
        H II region electron temperature :math:`T` in K (:math:`> 0`, default ``1e4``).
    clumping_factor : float, optional
        Gas clumping factor :math:`C = \\langle n_{\\mathrm{H}}^2 \\rangle / \\langle n_{\\mathrm{H}} \\rangle^2`
        (:math:`> 0`, default ``1.0``).

    Returns
    -------
    float
        Strömgren sphere radius :math:`R_S` in pc.

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or ``<= 0``.

    References
    ----------
    - Strömgren, B. (1939), ApJ, 89, 526.
    - Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous
      Nebulae and Active Galactic Nuclei*, 2nd ed., Ch. 2.
    - Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
      Medium*, Ch. 15.
    """
    q0 = _validate_positive(q0_photons_s, "q0_photons_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t = _validate_positive(temp_k, "temp_k")
    clumping = _validate_positive(clumping_factor, "clumping_factor")

    alpha_b = hydrogen_recombination_coeff_cm3_s(t, case="B")
    log_r_cm = (_LOG_3_OVER_4PI + math.log(q0) - math.log(clumping) - 2.0 * math.log(n_h) - math.log(alpha_b)) / 3.0
    return math.exp(log_r_cm - _LOG_PC_CM)


def stromgren_sphere(
    q0_photons_s: float,
    n_h_cm3: float,
    *,
    temp_k: float = DRAINE11_T_REF_K,
    clumping_factor: float = 1.0,
) -> StromgrenSphere:
    """Compute a complete Strömgren (1939) H II region summary.

    Parameters
    ----------
    q0_photons_s : float
        Ionizing photon production rate :math:`Q_0` in :math:`\\mathrm{s}^{-1}` (:math:`> 0`).
    n_h_cm3 : float
        Mean hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`).
    temp_k : float, optional
        H II region electron temperature :math:`T` in K (:math:`> 0`, default ``1e4``).
    clumping_factor : float, optional
        Gas clumping factor :math:`C` (:math:`> 0`, default ``1.0``).

    Returns
    -------
    StromgrenSphere
        Frozen dataclass containing :math:`\\alpha_B(T)`, :math:`R_S` in pc and
        cm, and the Case B recombination timescale :math:`t_{\\mathrm{rec}}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-finite, or ``<= 0``.
    """
    q0 = _validate_positive(q0_photons_s, "q0_photons_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    t = _validate_positive(temp_k, "temp_k")
    clumping = _validate_positive(clumping_factor, "clumping_factor")

    alpha_b = hydrogen_recombination_coeff_cm3_s(t, case="B")
    r_pc = stromgren_radius_pc(q0, n_h, temp_k=t, clumping_factor=clumping)
    r_cm = r_pc * PC_CM
    t_rec = 1.0 / (clumping * n_h * alpha_b)
    return StromgrenSphere(
        q0_photons_s=q0,
        n_h_cm3=n_h,
        temp_k=t,
        clumping_factor=clumping,
        alpha_b_cm3_s=alpha_b,
        radius_pc=r_pc,
        radius_cm=r_cm,
        recombination_time_s=t_rec,
    )
