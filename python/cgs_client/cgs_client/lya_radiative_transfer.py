"""Pure-Python Ly-alpha resonant radiative transfer and escape-fraction physics.

Zero-dependency, offline utilities for H I Ly-alpha (1215.6701 A, :math:`f = 0.4164`)
thermal line-center scattering cross-section, line-center optical depth, natural Voigt
damping parameter, Neufeld (1990) static-slab emergent peak velocity shift, Case B
recombination Ly-alpha luminosity from star formation rate (Dijkstra 2014), and the
Hayes et al. (2011) empirical dust-attenuation Ly-alpha escape fraction without
requiring ``astropy`` or ``scipy``.

All physical constants follow SI 2019 / CODATA 2018 definitions and Morton (2003)
H I Ly-alpha atomic data.

References
----------
- Neufeld, D. A. (1990), ApJ, 350, 216
  (analytic solution for Ly-alpha resonant radiative transfer through an extremely
  optically thick static homogeneous slab; emergent peak velocity shift
  :math:`\\Delta v_{\\mathrm{peak}} = 1.06\\,b_{\\mathrm{th}}(a_V \\tau_0)^{1/3}`).
- Morton, D. C. (2003), ApJS, 149, 205
  (H I Ly-alpha rest wavelength, oscillator strength, and Einstein A coefficient).
- Hayes, M., Schaerer, D., Östlin, G., Mas-Hesse, J. M., Atek, H., & Kunth, D.
  (2011), ApJ, 730, 8 (empirical relation between Ly-alpha escape fraction and
  nebular dust reddening :math:`E(B-V)`).
- Dijkstra, M. (2014), PASA, 31, e040
  (review of Ly-alpha radiative transfer, thermal cross-section, Voigt damping
  parameter, and Case B recombination Ly-alpha luminosity calibration).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "HAYES11_C_LYA_DEFAULT",
    "HAYES11_K_LYA_DEFAULT",
    "K_B_ERG_K",
    "LYA_A21_S_INV",
    "LYA_CASE_B_ERG_S_PER_MSUN_YR",
    "LYA_F_OSC",
    "LYA_SIGMA0_1E4K_CM2",
    "LYA_VOIGT_A_1E4K",
    "LYA_WAVELENGTH_A",
    "M_H_G",
    "NEUFELD90_MIN_A_TAU0",
    "NEUFELD90_PEAK_COEFF",
    "hayes11_lya_escape_fraction",
    "lya_case_b_luminosity_from_sfr_erg_s",
    "lya_line_center_cross_section_cm2",
    "lya_line_center_tau0",
    "lya_voigt_a",
    "neufeld90_peak_velocity_shift_kms",
]

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
K_B_ERG_K: float = 1.380_649e-16

#: Atomic hydrogen mass [g] (CODATA 2018).
M_H_G: float = 1.673_557_5e-24

#: H I Ly-alpha vacuum rest wavelength [Angstrom] (Morton 2003).
LYA_WAVELENGTH_A: float = 1215.6701

#: H I Ly-alpha oscillator strength (Morton 2003).
LYA_F_OSC: float = 0.4164

#: H I Ly-alpha spontaneous decay rate A_21 [s^-1] (Morton 2003).
LYA_A21_S_INV: float = 6.265e8

#: H I Ly-alpha thermal line-center cross-section at T = 10^4 K [cm^2] (Dijkstra 2014).
LYA_SIGMA0_1E4K_CM2: float = 5.898e-14

#: H I Ly-alpha natural Voigt damping parameter a_V at T = 10^4 K (Dijkstra 2014).
LYA_VOIGT_A_1E4K: float = 4.71e-4

#: Neufeld (1990) static homogeneous slab emergent peak velocity prefactor.
NEUFELD90_PEAK_COEFF: float = 1.06

#: Minimum a_V * tau_0 for the Neufeld (1990) optically thick asymptotic slab solution.
NEUFELD90_MIN_A_TAU0: float = 1.0e3

#: Case B intrinsic Ly-alpha luminosity per unit SFR [erg s^-1 / (M_sun yr^-1)] (Dijkstra 2014).
LYA_CASE_B_ERG_S_PER_MSUN_YR: float = 1.1e42

#: Hayes et al. (2011, ApJ, 730, 8) default dust-free normalization C_Lya.
HAYES11_C_LYA_DEFAULT: float = 0.445

#: Hayes et al. (2011, ApJ, 730, 8) fitted effective attenuation coefficient k_Lya
#: (jointly fitted with C_Lya = 0.445; cf. Calzetti et al. 2000 k(1216 A) = 12.0).
HAYES11_K_LYA_DEFAULT: float = 13.8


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


def _validate_unit_interval(value: float, name: str, *, allow_zero: bool = True) -> float:
    out = _require_finite_float(value, name)
    if allow_zero:
        if out < 0.0 or out > 1.0:
            raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    else:
        if out <= 0.0 or out > 1.0:
            raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def lya_line_center_cross_section_cm2(temp_k: float) -> float:
    """Return the H I Ly-alpha thermal line-center scattering cross-section.

    Evaluates the thermally broadened H I Ly-alpha (1215.6701 A, :math:`f = 0.4164`)
    line-center cross-section:

    .. math::

        \\sigma_0(T) = 5.898 \\times 10^{-14}
        \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{-1/2}\\,\\mathrm{cm}^2

    Reference: Dijkstra (2014, PASA, 31, e040).

    Parameters
    ----------
    temp_k:
        Neutral hydrogen gas kinetic temperature :math:`T > 0` in Kelvin.

    Returns
    -------
    float
        Line-center Ly-alpha cross-section :math:`\\sigma_0(T)` in :math:`\\mathrm{cm}^2`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    return LYA_SIGMA0_1E4K_CM2 / math.sqrt(temp / 1.0e4)


def lya_line_center_tau0(n_hi_cm2: float, temp_k: float) -> float:
    """Return the H I Ly-alpha line-center optical depth :math:`\\tau_0`.

    Computes :math:`\\tau_0 = N_{\\mathrm{HI}} \\sigma_0(T)`.

    Parameters
    ----------
    n_hi_cm2:
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}} \\ge 0` in
        :math:`\\mathrm{cm}^{-2}`.
    temp_k:
        Neutral hydrogen gas kinetic temperature :math:`T > 0` in Kelvin.

    Returns
    -------
    float
        Dimensionless Ly-alpha line-center optical depth :math:`\\tau_0`.
    """
    n_hi = _validate_non_negative(n_hi_cm2, "n_hi_cm2")
    sigma0 = lya_line_center_cross_section_cm2(temp_k)
    return n_hi * sigma0


def lya_voigt_a(temp_k: float) -> float:
    """Return the H I Ly-alpha natural Voigt damping parameter :math:`a_V(T)`.

    Evaluates the ratio of the natural Lorentzian half-width to the thermal Doppler
    width for H I Ly-alpha:

    .. math::

        a_V(T) = \\frac{A_{21}}{4\\pi\\,\\Delta\\nu_D(T)}
               = 4.71 \\times 10^{-4}
                 \\left(\\frac{T}{10^4\\,\\mathrm{K}}\\right)^{-1/2}

    Reference: Dijkstra (2014, PASA, 31, e040).

    Parameters
    ----------
    temp_k:
        Neutral hydrogen gas kinetic temperature :math:`T > 0` in Kelvin.

    Returns
    -------
    float
        Dimensionless Voigt damping parameter :math:`a_V(T)`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    return LYA_VOIGT_A_1E4K / math.sqrt(temp / 1.0e4)


def neufeld90_peak_velocity_shift_kms(n_hi_cm2: float, temp_k: float) -> float:
    """Return the Neufeld (1990) static-slab emergent Ly-alpha peak velocity shift.

    Computes the velocity offset from line center of each emergent double-horned peak
    for a static, homogeneous, extremely optically thick H I slab
    (:math:`a_V \\tau_0 > 10^3`):

    .. math::

        \\Delta v_{\\mathrm{peak}} = 1.06\\,b_{\\mathrm{th}}(T)\\,(a_V \\tau_0)^{1/3}
        \\propto N_{\\mathrm{HI}}^{1/3}\\,T^{1/6}

    where :math:`b_{\\mathrm{th}}(T) = \\sqrt{2 k_B T / m_H}` is the H I thermal
    Doppler parameter. The full blue-to-red peak separation is
    :math:`2\\,\\Delta v_{\\mathrm{peak}}`, providing a standard CGM diagnostic of
    :math:`N_{\\mathrm{HI}}`.

    Reference: Neufeld (1990, ApJ, 350, 216); Dijkstra (2014, PASA, 31, e040).

    Parameters
    ----------
    n_hi_cm2:
        Neutral hydrogen column density :math:`N_{\\mathrm{HI}} > 0` in :math:`\\mathrm{cm}^{-2}`
        such that :math:`a_V(T)\\,\\tau_0(N_{\\mathrm{HI}}, T) > 10^3`.
    temp_k:
        Neutral hydrogen gas kinetic temperature :math:`T > 0` in Kelvin.

    Returns
    -------
    float
        Emergent Ly-alpha peak velocity shift :math:`\\Delta v_{\\mathrm{peak}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    n_hi = _validate_positive(n_hi_cm2, "n_hi_cm2")
    temp = _validate_positive(temp_k, "temp_k")

    a_v = lya_voigt_a(temp)
    tau0 = lya_line_center_tau0(n_hi, temp)
    a_tau0 = a_v * tau0
    if a_tau0 <= NEUFELD90_MIN_A_TAU0:
        raise ValueError(
            f"Neufeld (1990) asymptotic slab solution requires a_V * tau_0 > "
            f"{NEUFELD90_MIN_A_TAU0:g}, got a_V * tau_0 = {a_tau0:.3g} "
            f"(n_hi_cm2={n_hi_cm2!r}, temp_k={temp_k!r})"
        )

    b_th_kms = math.sqrt(2.0 * K_B_ERG_K * temp / M_H_G) * 1.0e-5
    return NEUFELD90_PEAK_COEFF * b_th_kms * math.pow(a_tau0, 1.0 / 3.0)


def lya_case_b_luminosity_from_sfr_erg_s(
    sfr_msun_yr: float,
    *,
    f_esc_lya: float = 1.0,
) -> float:
    """Return the Case B recombination Ly-alpha luminosity from star formation rate.

    Evaluates the standard Case B recombination calibration
    (:math:`L_{\\mathrm{Ly}\\alpha} \\approx 8.7\\,L_{\\mathrm{H}\\alpha}`):

    .. math::

        L_{\\mathrm{Ly}\\alpha}
        = 1.1 \\times 10^{42}\\,f_{\\mathrm{esc,Ly}\\alpha}
          \\left(\\frac{\\mathrm{SFR}}{M_\\odot\\,\\mathrm{yr}^{-1}}\\right)\\,
          \\mathrm{erg\\,s}^{-1}

    Reference: Dijkstra (2014, PASA, 31, e040).

    Parameters
    ----------
    sfr_msun_yr:
        Star formation rate :math:`\\mathrm{SFR} \\ge 0` in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.
    f_esc_lya:
        Ly-alpha escape fraction :math:`f_{\\mathrm{esc,Ly}\\alpha} \\in [0, 1]`
        (default ``1.0`` for intrinsic Case B luminosity).

    Returns
    -------
    float
        Ly-alpha luminosity in :math:`\\mathrm{erg\\,s}^{-1}`.
    """
    sfr = _validate_non_negative(sfr_msun_yr, "sfr_msun_yr")
    f_esc = _validate_unit_interval(f_esc_lya, "f_esc_lya", allow_zero=True)
    return LYA_CASE_B_ERG_S_PER_MSUN_YR * f_esc * sfr


def hayes11_lya_escape_fraction(
    ebv_mag: float,
    *,
    c_lya: float = HAYES11_C_LYA_DEFAULT,
    k_lya: float = HAYES11_K_LYA_DEFAULT,
) -> float:
    """Return the Hayes et al. (2011) empirical dust-attenuation Ly-alpha escape fraction.

    Evaluates Eq. (1) of Hayes et al. (2011, ApJ, 730, 8):

    .. math::

        f_{\\mathrm{esc,Ly}\\alpha} = C_{\\mathrm{Ly}\\alpha}\\,
        10^{-0.4\\,E(B-V)\\,k_{\\mathrm{Ly}\\alpha}} \\in (0, 1]

    with default empirical parameters :math:`C_{\\mathrm{Ly}\\alpha} = 0.445` and
    :math:`k_{\\mathrm{Ly}\\alpha} = 13.8` (Hayes et al. 2011 two-parameter fit;
    for comparison, the Calzetti et al. 2000 attenuation curve gives
    :math:`k(1216\\,\\mathrm{\\AA}) = 12.0`).

    Parameters
    ----------
    ebv_mag:
        Color excess :math:`E(B-V) \\ge 0` in magnitudes.
    c_lya:
        Dust-free Ly-alpha escape normalization :math:`C_{\\mathrm{Ly}\\alpha} \\in (0, 1]`
        (default ``0.445``).
    k_lya:
        Effective attenuation coefficient :math:`k_{\\mathrm{Ly}\\alpha} > 0` at Ly-alpha
        (default ``13.8``).

    Returns
    -------
    float
        Empirical Ly-alpha escape fraction :math:`f_{\\mathrm{esc,Ly}\\alpha} \\in (0, 1]`
        (may underflow to ``0.0`` at extreme :math:`E(B-V)` in IEEE 754 float64).
    """
    ebv = _validate_non_negative(ebv_mag, "ebv_mag")
    c_val = _validate_unit_interval(c_lya, "c_lya", allow_zero=False)
    k_val = _validate_positive(k_lya, "k_lya")
    return c_val * math.pow(10.0, -0.4 * ebv * k_val)
