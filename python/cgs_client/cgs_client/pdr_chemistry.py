"""Pure-Python Photodissociation Region (PDR) & H2 self-shielding astrochemistry utilities.

Zero-dependency, offline utilities for far-ultraviolet (FUV) radiation field
conversions (Habing :math:`G_0` and Draine :math:`\\chi`), Lyman-Werner
:math:`\\mathrm{H}_2` self-shielding, PAH photoelectric heating efficiency, and
two-level radiative-collisional critical densities without requiring ``astropy``
or ``scipy``.

References
----------
- Habing, H. J. (1968), BAN, 19, 421
  (interstellar FUV flux unit :math:`1.6 \\times 10^{-3}\\,\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`).
- Draine, B. T. (1978), ApJS, 36, 595
  (Draine FUV radiation field unit :math:`\\chi = G_0 / 1.71`).
- Bakes, E. L. O., & Tielens, A. G. G. M. (1994), ApJ, 427, 822, Eq. 43
  (PAH photoelectric heating efficiency :math:`\\epsilon(\\gamma)`).
- Draine, B. T., & Bertoldi, F. (1996), ApJ, 468, 269, Eq. 37
  (analytic :math:`\\mathrm{H}_2` Lyman-Werner self-shielding function
  :math:`f_{\\mathrm{shield}}(x, b_5)`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "BAKES_TIELENS94_ALPHA_HIGH",
    "BAKES_TIELENS94_ALPHA_LOW",
    "DRAINE_BERTOLDI96_NH2_REF_CM2",
    "DRAINE_TO_HABING_RATIO",
    "HABING_FUV_FLUX_CGS",
    "bakes_tielens94_pe_efficiency",
    "draine_bertoldi96_h2_self_shielding",
    "draine_chi_from_habing_g0",
    "habing_g0_from_draine_chi",
    "habing_g0_from_fuv_flux_cgs",
    "two_level_critical_density_cm3",
]

#: Habing (1968, BAN, 19, 421) local interstellar FUV flux (6-13.6 eV)
#: in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}`.
HABING_FUV_FLUX_CGS: float = 1.6e-3

#: Ratio of the Draine (1978, ApJS, 36, 595) ISRF to the Habing (1968) field:
#: :math:`G_0 = 1.71\\,\\chi`.
DRAINE_TO_HABING_RATIO: float = 1.71

#: Reference H2 column density in Draine & Bertoldi (1996, ApJ, 468, 269, Eq. 37)
#: [:math:`\\mathrm{cm}^{-2}`].
DRAINE_BERTOLDI96_NH2_REF_CM2: float = 5.0e14

#: Low-charging asymptotic PAH photoelectric heating efficiency prefactor in
#: Bakes & Tielens (1994, ApJ, 427, 822, Eq. 43).
BAKES_TIELENS94_ALPHA_LOW: float = 4.87e-2

#: Warm-gas recombination-term prefactor in Bakes & Tielens (1994, Eq. 43).
BAKES_TIELENS94_ALPHA_HIGH: float = 3.65e-2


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


def habing_g0_from_fuv_flux_cgs(fuv_flux_erg_s_cm2: float) -> float:
    """Convert integrated 6-13.6 eV FUV flux to the Habing (1968) field :math:`G_0`.

    Evaluates:

    .. math::

        G_0 = \\frac{F_{\\mathrm{FUV}}}{1.6 \\times 10^{-3}\\,\\mathrm{erg\\,s^{-1}\\,cm^{-2}}}.

    Parameters
    ----------
    fuv_flux_erg_s_cm2:
        Integrated FUV (6-13.6 eV) energy flux :math:`F_{\\mathrm{FUV}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-2}}` (non-negative).

    Returns
    -------
    float
        Dimensionless Habing FUV radiation field intensity :math:`G_0`.

    Raises
    ------
    ValueError
        If ``fuv_flux_erg_s_cm2`` is boolean, non-numeric, non-finite, or negative.
    """
    flux = _validate_non_negative(fuv_flux_erg_s_cm2, "fuv_flux_erg_s_cm2")
    return flux / HABING_FUV_FLUX_CGS


def draine_chi_from_habing_g0(g0: float) -> float:
    """Convert Habing (1968) :math:`G_0` to Draine (1978) radiation field :math:`\\chi`.

    Evaluates :math:`\\chi = G_0 / 1.71` (Draine 1978, ApJS, 36, 595).

    Parameters
    ----------
    g0:
        Habing FUV radiation field intensity :math:`G_0` (non-negative).

    Returns
    -------
    float
        Draine radiation field intensity :math:`\\chi`.

    Raises
    ------
    ValueError
        If ``g0`` is boolean, non-numeric, non-finite, or negative.
    """
    g0_val = _validate_non_negative(g0, "g0")
    return g0_val / DRAINE_TO_HABING_RATIO


def habing_g0_from_draine_chi(chi: float) -> float:
    """Convert Draine (1978) radiation field :math:`\\chi` to Habing (1968) :math:`G_0`.

    Evaluates :math:`G_0 = 1.71\\,\\chi` (exact inverse of
    :func:`draine_chi_from_habing_g0`).

    Parameters
    ----------
    chi:
        Draine FUV radiation field intensity :math:`\\chi` (non-negative).

    Returns
    -------
    float
        Habing radiation field intensity :math:`G_0`.

    Raises
    ------
    ValueError
        If ``chi`` is boolean, non-numeric, non-finite, or negative.
    """
    chi_val = _validate_non_negative(chi, "chi")
    return chi_val * DRAINE_TO_HABING_RATIO


def draine_bertoldi96_h2_self_shielding(
    n_h2_cm2: float,
    *,
    b_doppler_kms: float = 3.0,
) -> float:
    """Compute the Draine & Bertoldi (1996) H2 Lyman-Werner self-shielding factor.

    Evaluates Draine & Bertoldi (1996, ApJ, 468, 269, Eq. 37):

    .. math::

        f_{\\mathrm{shield}}(x, b_5)
        = \\frac{0.965}{(1 + x / b_5)^2}
        + \\frac{0.035}{(1 + x)^{1/2}}
          \\exp\\!\\left[-8.5 \\times 10^{-4} (1 + x)^{1/2}\\right],

    where :math:`x = N_{\\mathrm{H}_2} / (5 \\times 10^{14}\\,\\mathrm{cm}^{-2})`
    and :math:`b_5 = b / (1\\,\\mathrm{km\\,s^{-1}})`. At
    :math:`N_{\\mathrm{H}_2} = 0` this function returns exact ``1.0`` (unshielded
    limit), and for :math:`N_{\\mathrm{H}_2} > 0` it decreases strictly
    monotonically within :math:`(0, 1)`.

    Parameters
    ----------
    n_h2_cm2:
        Molecular hydrogen column density :math:`N_{\\mathrm{H}_2}` in
        :math:`\\mathrm{cm}^{-2}` (non-negative).
    b_doppler_kms:
        H2 Doppler broadening parameter :math:`b` in
        :math:`\\mathrm{km\\,s^{-1}}` (default ``3.0``, strictly positive).

    Returns
    -------
    float
        Dimensionless self-shielding factor :math:`f_{\\mathrm{shield}} \\in (0, 1]`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    n_h2 = _validate_non_negative(n_h2_cm2, "n_h2_cm2")
    b5 = _validate_positive(b_doppler_kms, "b_doppler_kms")

    if n_h2 == 0.0:
        return 1.0

    x = n_h2 / DRAINE_BERTOLDI96_NH2_REF_CM2
    sqrt_1_plus_x = math.sqrt(1.0 + x)
    doppler_denom = 1.0 + x / b5
    term_core = 0.965 / (doppler_denom * doppler_denom)
    term_wing = (0.035 / sqrt_1_plus_x) * math.exp(-8.5e-4 * sqrt_1_plus_x)
    return term_core + term_wing


def bakes_tielens94_pe_efficiency(
    g0: float,
    temp_k: float,
    n_e_cm3: float,
) -> float:
    """Compute the Bakes & Tielens (1994) PAH photoelectric heating efficiency.

    Evaluates Bakes & Tielens (1994, ApJ, 427, 822, Eq. 43):

    .. math::

        \\epsilon(\\gamma, T)
        = \\frac{4.87 \\times 10^{-2}}{1 + 4 \\times 10^{-3}\\,\\gamma^{0.73}}
        + \\frac{3.65 \\times 10^{-2}\\,(T / 10^4\\,\\mathrm{K})^{0.7}}{1 + 2 \\times 10^{-4}\\,\\gamma},

    where :math:`\\gamma = G_0 T^{1/2} / n_e` is the grain-charging parameter
    (in :math:`\\mathrm{K}^{1/2}\\,\\mathrm{cm}^3`). In the neutral-grain limit
    (:math:`\\gamma \\ll 10^2`, cool gas) :math:`\\epsilon \\approx 0.049`, while
    at high :math:`\\gamma` positive grain charging suppresses photoelectric
    yield.

    Parameters
    ----------
    g0:
        Habing FUV radiation field intensity :math:`G_0` (non-negative).
    temp_k:
        Gas kinetic temperature :math:`T` in K (strictly positive).
    n_e_cm3:
        Electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive).

    Returns
    -------
    float
        Dimensionless photoelectric heating efficiency :math:`\\epsilon`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    g0_val = _validate_non_negative(g0, "g0")
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")

    gamma = (g0_val * math.sqrt(temp)) / n_e
    gamma_pow = 0.0 if gamma == 0.0 else math.pow(gamma, 0.73)
    term_low = BAKES_TIELENS94_ALPHA_LOW / (1.0 + 4.0e-3 * gamma_pow)
    term_high = (BAKES_TIELENS94_ALPHA_HIGH * math.pow(temp / 1.0e4, 0.7)) / (1.0 + 2.0e-4 * gamma)
    return term_low + term_high


def two_level_critical_density_cm3(
    a_ul_s: float,
    q_ul_cm3_s: float,
) -> float:
    """Compute the two-level radiative-collisional critical density :math:`n_{\\mathrm{crit}}`.

    Evaluates:

    .. math::

        n_{\\mathrm{crit}} = \\frac{A_{ul}}{q_{ul}} \\; [\\mathrm{cm}^{-3}],

    where :math:`A_{ul}` is the Einstein spontaneous radiative transition
    probability and :math:`q_{ul}` is the collisional de-excitation rate
    coefficient. For example, [C II] :math:`158\\,\\mu\\mathrm{m}` with
    :math:`A_{ul} = 2.3 \\times 10^{-6}\\,\\mathrm{s}^{-1}` and
    :math:`q_{ul} \\approx 8 \\times 10^{-10}\\,\\mathrm{cm^3\\,s^{-1}}` gives
    :math:`n_{\\mathrm{crit}} \\approx 2900\\,\\mathrm{cm}^{-3}`.

    Parameters
    ----------
    a_ul_s:
        Einstein spontaneous emission coefficient :math:`A_{ul}` in
        :math:`\\mathrm{s}^{-1}` (strictly positive).
    q_ul_cm3_s:
        Collisional de-excitation rate coefficient :math:`q_{ul}` in
        :math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}` (strictly positive).

    Returns
    -------
    float
        Critical density :math:`n_{\\mathrm{crit}}` in :math:`\\mathrm{cm}^{-3}`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or not strictly
        positive.
    """
    a_ul = _validate_positive(a_ul_s, "a_ul_s")
    q_ul = _validate_positive(q_ul_cm3_s, "q_ul_cm3_s")
    return a_ul / q_ul
