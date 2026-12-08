"""Pure-Python direct-Te and [S II]/[O II] electron-density nebular diagnostics.

Zero-dependency, offline utilities for collisionally-excited optical nebular
temperature (:math:`T_e`), electron density (:math:`n_e`), two-zone H II region
temperature relations, and direct-:math:`T_e` ionic oxygen abundance
:math:`12 + \\log(\\mathrm{O}^{++}/\\mathrm{H}^+)`.

References
----------
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei* (2nd ed., University Science Books), Eq. (5.4)
  (low-density [O III] :math:`\\lambda 4363 / (\\lambda 4959 + \\lambda 5007)`
  electron temperature relation).
- Sanders, R. L., Shapley, A. E., Kriek, M., et al. (2016), ApJ, 816, 23,
  Eq. (6) ([S II] :math:`\\lambda 6716 / \\lambda 6731` and
  [O II] :math:`\\lambda 3729 / \\lambda 3726` electron-density calibrations).
- Izotov, Y. I., Stasińska, G., Meynet, G., Guseva, N. G., & Thuan, T. X.
  (2006), A&A, 448, 955, Eq. (5) (direct-:math:`T_e`
  :math:`12 + \\log(\\mathrm{O}^{++}/\\mathrm{H}^+)` ionic abundance).
- Garnett, D. R. (1992), AJ, 103, 1330, Eq. (2) (two-zone H II region
  temperature relation :math:`T([\\mathrm{O\\,II}]) = 0.7\\,T([\\mathrm{O\\,III}]) + 3000\\,\\mathrm{K}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "GARNETT92_INTERCEPT_K",
    "GARNETT92_SLOPE",
    "OII_DENSITY_A",
    "OII_DENSITY_B",
    "OII_DENSITY_C",
    "OII_RATIO_MAX",
    "OII_RATIO_MIN",
    "OIII_EXCITATION_TEMP_K",
    "OIII_LOW_DENSITY_PREFACTOR",
    "OIII_RATIO_UPPER_ASYMPTOTE",
    "REFERENCE_TEMP_K",
    "SII_DENSITY_A",
    "SII_DENSITY_B",
    "SII_DENSITY_C",
    "SII_RATIO_MAX",
    "SII_RATIO_MIN",
    "garnett92_t2_from_t3_k",
    "izotov06_o_plus_plus_abundance_12_log",
    "oii_electron_density_cm3",
    "oiii_direct_te_k",
    "sii_electron_density_cm3",
]

#: Reference nebular electron temperature [K] used for T_e / 10^4 K scaling.
REFERENCE_TEMP_K: float = 1.0e4

#: Osterbrock & Ferland (2006, Eq. 5.4) low-density [O III] prefactor.
OIII_LOW_DENSITY_PREFACTOR: float = 7.90

#: Osterbrock & Ferland (2006, Eq. 5.4) [O III] upper-level excitation temperature [K].
OIII_EXCITATION_TEMP_K: float = 32900.0

#: Infinite-temperature upper asymptote of I(4363) / [I(4959) + I(5007)] in the low-density limit.
OIII_RATIO_UPPER_ASYMPTOTE: float = 1.0 / OIII_LOW_DENSITY_PREFACTOR

#: Sanders et al. (2016, Eq. 6) [S II] 6716/6731 parameter a (high-density ratio limit).
SII_DENSITY_A: float = 0.4315

#: Sanders et al. (2016, Eq. 6) [S II] 6716/6731 parameter b [cm^-3].
SII_DENSITY_B: float = 2107.0

#: Sanders et al. (2016, Eq. 6) [S II] 6716/6731 parameter c [cm^-3].
SII_DENSITY_C: float = 627.1

#: High-density physical limit for [S II] 6716/6731 (Sanders et al. 2016).
SII_RATIO_MIN: float = SII_DENSITY_A

#: Low-density physical limit for [S II] 6716/6731 (Sanders et al. 2016).
SII_RATIO_MAX: float = 1.4484

#: Sanders et al. (2016, Eq. 6) [O II] 3729/3726 parameter a (high-density ratio limit).
OII_DENSITY_A: float = 0.3771

#: Sanders et al. (2016, Eq. 6) [O II] 3729/3726 parameter b [cm^-3].
OII_DENSITY_B: float = 2468.0

#: Sanders et al. (2016, Eq. 6) [O II] 3729/3726 parameter c [cm^-3].
OII_DENSITY_C: float = 638.4

#: High-density physical limit for [O II] 3729/3726 (Sanders et al. 2016).
OII_RATIO_MIN: float = OII_DENSITY_A

#: Low-density physical limit for [O II] 3729/3726 (Sanders et al. 2016).
OII_RATIO_MAX: float = 1.456

#: Garnett (1992, Eq. 2) slope relating T([O II]) to T([O III]).
GARNETT92_SLOPE: float = 0.7

#: Garnett (1992, Eq. 2) additive intercept [K] relating T([O II]) to T([O III]).
GARNETT92_INTERCEPT_K: float = 3000.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _doublet_electron_density_cm3(
    ratio: float,
    *,
    name: str,
    a: float,
    b: float,
    c: float,
    r_min: float,
    r_max: float,
    temp_k: float,
) -> float:
    r = _require_finite_float(ratio, name)
    t = _require_positive_float(temp_k, "temp_k")
    if r <= r_min or r >= r_max:
        raise ValueError(
            f"{name} must lie strictly within physical density limits "
            f"({r_min}, {r_max}), got {ratio!r}"
        )
    ne_1e4 = (c * r - a * b) / (a - r)
    ne_cm3 = ne_1e4 * math.sqrt(t / REFERENCE_TEMP_K)
    if not math.isfinite(ne_cm3) or ne_cm3 <= 0.0:
        raise ValueError(
            f"electron density calculation overflowed or became non-positive for "
            f"{name}={ratio!r}, temp_k={temp_k!r}"
        )
    return ne_cm3


def oiii_direct_te_k(ratio_4363_to_4959_5007: float) -> float:
    """Direct [O III] electron temperature from the auroral-to-nebular flux ratio.

    Inverts the classic low-density Osterbrock & Ferland (2006, Eq. 5.4) relation:

    .. math::

        R = \\frac{I(\\lambda 4363)}{I(\\lambda 4959) + I(\\lambda 5007)}
          = \\frac{1}{7.90} \\exp\\!\\left(-\\frac{32900}{T_e}\\right)
        \\quad\\Longrightarrow\\quad
        T_e = \\frac{32900}{\\ln\\!\\left(1 / (7.90\\,R)\\right)}

    Parameters
    ----------
    ratio_4363_to_4959_5007 : float
        Dereddened auroral-to-nebular flux ratio
        ``I([O III] 4363) / [I([O III] 4959) + I([O III] 5007)]``.
        Must satisfy ``0 < ratio < 1 / 7.90``.

    Returns
    -------
    float
        Direct [O III] electron temperature :math:`T_e([\\mathrm{O\\,III}])` in Kelvin.

    Raises
    ------
    ValueError
        If ``ratio_4363_to_4959_5007`` is boolean, non-finite, non-positive,
        or ``>= 1 / 7.90``.
    """
    r = _require_positive_float(ratio_4363_to_4959_5007, "ratio_4363_to_4959_5007")
    scaled = OIII_LOW_DENSITY_PREFACTOR * r
    if r >= OIII_RATIO_UPPER_ASYMPTOTE or scaled >= 1.0:
        raise ValueError(
            f"ratio_4363_to_4959_5007 must be strictly less than "
            f"1 / {OIII_LOW_DENSITY_PREFACTOR} ({OIII_RATIO_UPPER_ASYMPTOTE:.6f}), "
            f"got {ratio_4363_to_4959_5007!r}"
        )
    denom = math.log(1.0 / scaled)
    if not math.isfinite(denom) or denom <= 0.0:
        raise ValueError(
            f"oiii_direct_te_k denominator non-positive or non-finite for "
            f"ratio_4363_to_4959_5007={ratio_4363_to_4959_5007!r}"
        )
    te_k = OIII_EXCITATION_TEMP_K / denom
    if not math.isfinite(te_k) or te_k <= 0.0:
        raise ValueError(
            f"oiii_direct_te_k overflowed for "
            f"ratio_4363_to_4959_5007={ratio_4363_to_4959_5007!r}"
        )
    return te_k


def sii_electron_density_cm3(
    ratio_6716_to_6731: float,
    *,
    temp_k: float = 1.0e4,
) -> float:
    """Electron density from the [S II] 6716 / 6731 doublet ratio.

    Evaluates Sanders et al. (2016, ApJ, 816, 23, Eq. 6) with
    :math:`(a, b, c) = (0.4315, 2107, 627.1)` and the standard
    :math:`(T_e / 10^4\\,\\mathrm{K})^{1/2}` collisional temperature scaling:

    .. math::

        n_e(R) = \\frac{c R - a b}{a - R} \\sqrt{\\frac{T_e}{10^4\\,\\mathrm{K}}}

    Parameters
    ----------
    ratio_6716_to_6731 : float
        Flux ratio ``I([S II] 6716) / I([S II] 6731)``.
        Must lie strictly within the physical limits ``(0.4315, 1.4484)``.
    temp_k : float, optional
        Electron temperature in Kelvin (default ``1.0e4``). Must be strictly positive.

    Returns
    -------
    float
        Electron density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`.

    Raises
    ------
    ValueError
        If ``ratio_6716_to_6731`` is outside ``(0.4315, 1.4484)``, or if either
        input is boolean, non-finite, or ``temp_k <= 0``.
    """
    return _doublet_electron_density_cm3(
        ratio_6716_to_6731,
        name="ratio_6716_to_6731",
        a=SII_DENSITY_A,
        b=SII_DENSITY_B,
        c=SII_DENSITY_C,
        r_min=SII_RATIO_MIN,
        r_max=SII_RATIO_MAX,
        temp_k=temp_k,
    )


def oii_electron_density_cm3(
    ratio_3729_to_3726: float,
    *,
    temp_k: float = 1.0e4,
) -> float:
    """Electron density from the [O II] 3729 / 3726 doublet ratio.

    Evaluates Sanders et al. (2016, ApJ, 816, 23, Eq. 6) with
    :math:`(a, b, c) = (0.3771, 2468, 638.4)` and the standard
    :math:`(T_e / 10^4\\,\\mathrm{K})^{1/2}` collisional temperature scaling:

    .. math::

        n_e(R) = \\frac{c R - a b}{a - R} \\sqrt{\\frac{T_e}{10^4\\,\\mathrm{K}}}

    Parameters
    ----------
    ratio_3729_to_3726 : float
        Flux ratio ``I([O II] 3729) / I([O II] 3726)``.
        Must lie strictly within the physical limits ``(0.3771, 1.456)``.
    temp_k : float, optional
        Electron temperature in Kelvin (default ``1.0e4``). Must be strictly positive.

    Returns
    -------
    float
        Electron density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`.

    Raises
    ------
    ValueError
        If ``ratio_3729_to_3726`` is outside ``(0.3771, 1.456)``, or if either
        input is boolean, non-finite, or ``temp_k <= 0``.
    """
    return _doublet_electron_density_cm3(
        ratio_3729_to_3726,
        name="ratio_3729_to_3726",
        a=OII_DENSITY_A,
        b=OII_DENSITY_B,
        c=OII_DENSITY_C,
        r_min=OII_RATIO_MIN,
        r_max=OII_RATIO_MAX,
        temp_k=temp_k,
    )


def izotov06_o_plus_plus_abundance_12_log(
    i_4959_5007_over_hb: float,
    te_k: float,
) -> float:
    """Direct-Te doubly-ionized oxygen abundance 12 + log(O++/H+).

    Evaluates Eq. (5) of Izotov et al. (2006, A&A, 448, 955) with
    :math:`t = T_e([\\mathrm{O\\,III}]) / 10^4\\,\\mathrm{K}`:

    .. math::

        12 + \\log\\!\\left(\\frac{\\mathrm{O}^{++}}{\\mathrm{H}^+}\\right)
        = \\log_{10}\\!\\left(\\frac{I(\\lambda 4959) + I(\\lambda 5007)}{I(\\mathrm{H}\\beta)}\\right)
          + 6.200 + \\frac{1.251}{t} - 0.55\\,\\log_{10}(t) - 0.014\\,t

    Parameters
    ----------
    i_4959_5007_over_hb : float
        Dereddened flux ratio ``[I([O III] 4959) + I([O III] 5007)] / I(Hbeta)``.
        Must be strictly positive.
    te_k : float
        [O III] electron temperature in Kelvin. Must be strictly positive.

    Returns
    -------
    float
        Ionic oxygen abundance :math:`12 + \\log_{10}(\\mathrm{O}^{++}/\\mathrm{H}^+)`.

    Raises
    ------
    ValueError
        If either argument is boolean, non-finite, or non-positive, or if the
        computation overflows.
    """
    flux_ratio = _require_positive_float(i_4959_5007_over_hb, "i_4959_5007_over_hb")
    temp = _require_positive_float(te_k, "te_k")
    t = temp / REFERENCE_TEMP_K
    if t <= 0.0:
        raise ValueError(f"te_k underflowed when normalized by 1e4 K: got {te_k!r}")
    abundance = math.log10(flux_ratio) + 6.200 + 1.251 / t - 0.55 * math.log10(t) - 0.014 * t
    if not math.isfinite(abundance):
        raise ValueError(
            f"izotov06_o_plus_plus_abundance_12_log overflowed for "
            f"i_4959_5007_over_hb={i_4959_5007_over_hb!r}, te_k={te_k!r}"
        )
    return abundance


def garnett92_t2_from_t3_k(t3_k: float) -> float:
    """Two-zone H II region [O II] temperature from [O III] temperature.

    Evaluates Garnett (1992, AJ, 103, 1330, Eq. 2):

    .. math::

        T([\\mathrm{O\\,II}]) = 0.7\\,T([\\mathrm{O\\,III}]) + 3000\\,\\mathrm{K}

    Note that :math:`T_3 = 10{,}000\\,\\mathrm{K}` is an exact fixed point
    (:math:`T_2 = 10{,}000\\,\\mathrm{K}`).

    Parameters
    ----------
    t3_k : float
        High-ionization zone electron temperature :math:`T([\\mathrm{O\\,III}])`
        in Kelvin. Must be strictly positive.

    Returns
    -------
    float
        Low-ionization zone electron temperature :math:`T([\\mathrm{O\\,II}])`
        in Kelvin.

    Raises
    ------
    ValueError
        If ``t3_k`` is boolean, non-finite, or non-positive.
    """
    t3 = _require_positive_float(t3_k, "t3_k")
    t2 = GARNETT92_SLOPE * t3 + GARNETT92_INTERCEPT_K
    if not math.isfinite(t2):
        raise ValueError(f"garnett92_t2_from_t3_k overflowed for t3_k={t3_k!r}")
    return t2
