"""Pure-Python Sérsic (1968) galaxy surface-brightness and morphology utilities for HaloSight.

Zero-dependency, offline utilities implementing the Sérsic surface-brightness
profile, integrated luminosity, effective surface-brightness ratio, elliptical
geometry conversions, and analytic Kron aperture radius factor without
requiring ``astropy`` or ``scipy``:

- **Sérsic (1968)**, *Atlas de Galaxias Australes*, Observatorio Astronómico,
  Córdoba: generalized :math:`r^{1/n}` surface-brightness law.
- **Ciotti & Bertin (1999)**, A&A, 352, 447: asymptotic expansion for
  :math:`b_n` solving :math:`\\gamma(2n, b_n) = \\tfrac{1}{2}\\Gamma(2n)` for
  :math:`n \\ge 0.36`.
- **MacArthur, Courteau & Holtzman (2003)**, ApJ, 582, 689: polynomial
  approximation for :math:`b_n` on :math:`0.1 \\le n < 0.36`.
- **Graham & Driver (2005)**, PASA, 22, 118: analytic total luminosity,
  mean effective surface-brightness ratio :math:`\\langle I \\rangle_e / I_e`,
  and Sérsic Kron radius ratio :math:`R_1 / R_e`.
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "SERSIC_BN_SWITCH_N",
    "SERSIC_N_MIN",
    "axis_ratio_from_ellipticity",
    "ellipticity_from_axis_ratio",
    "kron_aperture_radius_factor",
    "sersic_bn",
    "sersic_intensity",
    "sersic_mean_effective_sb_ratio",
    "sersic_total_luminosity",
]

#: Minimum supported Sérsic index (lower validity bound of MacArthur et al. 2003).
SERSIC_N_MIN: float = 0.1

#: Sérsic index threshold separating MacArthur et al. (2003) and Ciotti & Bertin (1999).
SERSIC_BN_SWITCH_N: float = 0.36

#: Threshold on ln((r / r_e)^(1 / n)) above which exp(-b_n * ((r/r_e)^(1/n) - 1)) underflows to 0.
_EXP_UNDERFLOW_LOG_RATIO: float = 700.0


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


def _validate_sersic_n(n: float) -> float:
    n_val = _require_finite_float(n, "n")
    if n_val < SERSIC_N_MIN:
        raise ValueError(
            f"n must be >= {SERSIC_N_MIN}, got {n!r}"
        )
    return n_val


def _validate_axis_ratio(q: float, name: str = "q") -> float:
    q_val = _require_finite_float(q, name)
    if q_val <= 0.0 or q_val > 1.0:
        raise ValueError(f"{name} must satisfy 0 < {name} <= 1, got {q!r}")
    return q_val


def _validate_ellipticity(ellipticity: float) -> float:
    e_val = _require_finite_float(ellipticity, "ellipticity")
    if e_val < 0.0 or e_val >= 1.0:
        raise ValueError(
            f"ellipticity must satisfy 0 <= ellipticity < 1, got {ellipticity!r}"
        )
    return e_val


# ---------------------------------------------------------------------------
# Sérsic (1968) profile & morphology functions
# ---------------------------------------------------------------------------


def sersic_bn(n: float) -> float:
    """Dimensionless Sérsic constant :math:`b_n` satisfying :math:`\\gamma(2n, b_n) = \\tfrac{1}{2}\\Gamma(2n)`.

    Uses the Ciotti & Bertin (1999, A&A, 352, 447, eq. 18) asymptotic expansion
    for :math:`n \\ge 0.36`:

    .. math::
        b_n = 2n - \\frac{1}{3} + \\frac{4}{405 n} + \\frac{46}{25515 n^2}
              + \\frac{131}{1148175 n^3} - \\frac{2194697}{30690717750 n^4},

    and the MacArthur, Courteau & Holtzman (2003, ApJ, 582, 689, eq. A2)
    quartic polynomial for :math:`0.1 \\le n < 0.36`:

    .. math::
        b_n = 0.01945 - 0.8902 n + 10.95 n^2 - 19.67 n^3 + 13.43 n^4.

    Parameters
    ----------
    n:
        Sérsic index :math:`n \\ge 0.1`.

    Returns
    -------
    float
        Dimensionless scale constant :math:`b_n > 0`.
    """
    n_val = _validate_sersic_n(n)
    if n_val < SERSIC_BN_SWITCH_N:
        return (
            0.01945
            + n_val * (-0.8902 + n_val * (10.95 + n_val * (-19.67 + n_val * 13.43)))
        )

    inv_n = 1.0 / n_val
    inv_n2 = inv_n * inv_n
    inv_n3 = inv_n2 * inv_n
    inv_n4 = inv_n2 * inv_n2
    return (
        2.0 * n_val
        - (1.0 / 3.0)
        + (4.0 / 405.0) * inv_n
        + (46.0 / 25515.0) * inv_n2
        + (131.0 / 1148175.0) * inv_n3
        - (2194697.0 / 30690717750.0) * inv_n4
    )


def sersic_intensity(r: float, i_e: float, r_e: float, n: float) -> float:
    """Sérsic (1968) surface-brightness profile :math:`I(r)`.

    .. math::
        I(r) = I_e \\exp\\!\\left(-b_n \\left[\\left(\\frac{r}{r_e}\\right)^{1/n} - 1\\right]\\right).

    Special cases include a Gaussian profile (:math:`n = 0.5`), an exponential
    disk (:math:`n = 1`), and a de Vaucouleurs :math:`r^{1/4}` bulge
    (:math:`n = 4`). Satisfies :math:`I(r_e) = I_e` identically.

    Parameters
    ----------
    r:
        Projected galactocentric radius :math:`r \\ge 0` (same units as ``r_e``).
    i_e:
        Effective surface brightness :math:`I_e = I(r_e) > 0`.
    r_e:
        Effective (half-light) radius :math:`r_e > 0`.
    n:
        Sérsic index :math:`n \\ge 0.1`.

    Returns
    -------
    float
        Surface brightness :math:`I(r)` in the same units as ``i_e``.
    """
    r_val = _validate_non_negative(r, "r")
    ie_val = _validate_positive(i_e, "i_e")
    re_val = _validate_positive(r_e, "r_e")
    n_val = _validate_sersic_n(n)

    b_n = sersic_bn(n_val)
    if r_val == 0.0:
        return math.exp(math.log(ie_val) + b_n)
    if r_val == re_val:
        return ie_val

    log_scaled = (math.log(r_val) - math.log(re_val)) / n_val
    if log_scaled > _EXP_UNDERFLOW_LOG_RATIO:
        return 0.0
    log_intensity = math.log(ie_val) - b_n * math.expm1(log_scaled)
    return math.exp(log_intensity)


def sersic_total_luminosity(
    i_e: float,
    r_e: float,
    n: float,
    *,
    axis_ratio_q: float = 1.0,
) -> float:
    """Analytic 2D integrated total luminosity :math:`L_{\\text{tot}}` of a Sérsic profile.

    .. math::
        L_{\\text{tot}} = 2\\pi q n \\, I_e r_e^2 \\, \\frac{e^{b_n}}{b_n^{2n}} \\Gamma(2n),

    following Graham & Driver (2005, PASA, 22, 118, eq. 4) with elliptical
    isophote axis ratio :math:`q = b / a \\in (0, 1]`. Evaluated in log space
    using :func:`math.lgamma` so that large Sérsic indices :math:`n` never
    overflow intermediate :math:`\\Gamma(2n)` or :math:`b_n^{2n}` factors.

    Parameters
    ----------
    i_e:
        Effective surface brightness :math:`I_e > 0`.
    r_e:
        Effective (half-light) semi-major axis radius :math:`r_e > 0`.
    n:
        Sérsic index :math:`n \\ge 0.1`.
    axis_ratio_q:
        Projected isophote axis ratio :math:`q = b / a \\in (0, 1]` (default ``1.0``).

    Returns
    -------
    float
        Total integrated flux / luminosity :math:`L_{\\text{tot}}`.
    """
    ie_val = _validate_positive(i_e, "i_e")
    re_val = _validate_positive(r_e, "r_e")
    n_val = _validate_sersic_n(n)
    q_val = _validate_axis_ratio(axis_ratio_q, "axis_ratio_q")

    b_n = sersic_bn(n_val)
    log_l = (
        math.log(2.0 * math.pi)
        + math.log(q_val)
        + math.log(n_val)
        + math.log(ie_val)
        + 2.0 * math.log(re_val)
        + b_n
        - 2.0 * n_val * math.log(b_n)
        + math.lgamma(2.0 * n_val)
    )
    return math.exp(log_l)


def sersic_mean_effective_sb_ratio(n: float) -> float:
    """Mean effective surface-brightness ratio :math:`\\langle I \\rangle_e / I_e`.

    .. math::
        \\frac{\\langle I \\rangle_e}{I_e}
        = \\frac{L_{\\text{tot}} / 2}{\\pi q r_e^2 I_e}
        = \\frac{n e^{b_n}}{b_n^{2n}} \\Gamma(2n),

    following Graham & Driver (2005, PASA, 22, 118, eq. 9). Evaluated in log
    space via :func:`math.lgamma` for overflow safety at large :math:`n`.
    Canonical values: :math:`\\approx 1.90165` for an :math:`n = 1` exponential
    disk and :math:`\\approx 3.60728` for an :math:`n = 4` de Vaucouleurs bulge.

    Parameters
    ----------
    n:
        Sérsic index :math:`n \\ge 0.1`.

    Returns
    -------
    float
        Dimensionless surface-brightness ratio :math:`\\langle I \\rangle_e / I_e`.
    """
    n_val = _validate_sersic_n(n)
    b_n = sersic_bn(n_val)
    log_ratio = (
        math.log(n_val)
        + b_n
        - 2.0 * n_val * math.log(b_n)
        + math.lgamma(2.0 * n_val)
    )
    return math.exp(log_ratio)


def ellipticity_from_axis_ratio(q: float) -> float:
    """Convert projected isophote axis ratio :math:`q = b / a` to ellipticity :math:`\\epsilon = 1 - q`.

    Parameters
    ----------
    q:
        Axis ratio :math:`q = b / a \\in (0, 1]`.

    Returns
    -------
    float
        Ellipticity :math:`\\epsilon \\in [0, 1)`.
    """
    q_val = _validate_axis_ratio(q, "q")
    return 1.0 - q_val


def axis_ratio_from_ellipticity(ellipticity: float) -> float:
    """Convert ellipticity :math:`\\epsilon` to projected isophote axis ratio :math:`q = 1 - \\epsilon`.

    Parameters
    ----------
    ellipticity:
        Ellipticity :math:`\\epsilon \\in [0, 1)`.

    Returns
    -------
    float
        Axis ratio :math:`q = b / a \\in (0, 1]`.
    """
    e_val = _validate_ellipticity(ellipticity)
    return 1.0 - e_val


def kron_aperture_radius_factor(n: float) -> float:
    """Analytic Sérsic Kron (1980) first-moment radius ratio :math:`R_1 / R_e`.

    .. math::
        \\frac{R_1}{R_e} = \\frac{\\Gamma(3n)}{b_n^n \\Gamma(2n)},

    following Graham & Driver (2005, PASA, 22, 118, eq. 29). Evaluated in log
    space via :func:`math.lgamma` to avoid intermediate overflow at large
    :math:`n`. For an :math:`n = 1` exponential disk,
    :math:`R_1 / R_e = 2 / b_1 \\approx 1.1916`.

    Parameters
    ----------
    n:
        Sérsic index :math:`n \\ge 0.1`.

    Returns
    -------
    float
        Dimensionless Kron radius ratio :math:`R_1 / R_e > 0`.
    """
    n_val = _validate_sersic_n(n)
    b_n = sersic_bn(n_val)
    log_factor = (
        math.lgamma(3.0 * n_val)
        - n_val * math.log(b_n)
        - math.lgamma(2.0 * n_val)
    )
    return math.exp(log_factor)
