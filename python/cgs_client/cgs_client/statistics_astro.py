"""Pure-Python robust astronomical statistics and censored survival analysis.

Zero-dependency, offline utilities for outlier-resistant location and scale
estimation, Kaplan-Meier survival curves for right-censored (lower-limit) and
left-censored (upper-limit) astronomical samples, inverse-variance weighted
linear regression, and tie-exact Spearman rank correlation.

Designed for circumgalactic medium (CGM) absorber samples (which routinely
contain non-detection upper limits), galaxy-cluster velocity dispersions, and
scaling-relation fits without requiring ``scipy`` or ``astropy``.

References
----------
- Beers, T. C., Flynn, K., & Gebhardt, K. (1990), AJ, 100, 32
  (Tukey biweight location and scale estimators for astronomical kinematics).
- Kaplan, E. L., & Meier, P. (1958), JASA, 53, 457
  (non-parametric product-limit survival estimator).
- Greenwood, M. (1926), Reports on Public Health and Medical Subjects, 33, 1
  (variance of the product-limit estimator).
- Feigelson, E. D., & Nelson, P. I. (1985), ApJ, 293, 192
  (survival analysis for left-censored astronomical upper limits).
- Bevington, P. R., & Robinson, D. K. (2003), Data Reduction and Error
  Analysis for the Physical Sciences, 3rd ed., Ch. 6 (weighted linear OLS).
- Spearman, C. (1904), Am. J. Psychol., 15, 72 (rank correlation coefficient).
"""

from __future__ import annotations

from collections.abc import Sequence
import math
import numbers
from typing import Any, Literal

__all__ = [
    "MAD_TO_SIGMA",
    "biweight_location",
    "biweight_scale",
    "kaplan_meier_survival",
    "mad_sigma",
    "spearman_rho",
    "weighted_linear_fit",
]

#: Gaussian consistency factor 1 / Phi^{-1}(3/4) converting MAD to sigma.
MAD_TO_SIGMA: float = 1.482602218505602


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


def _validate_float_sequence(
    values: Sequence[float],
    name: str,
    *,
    min_len: int = 1,
) -> list[float]:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Sequence):
        raise ValueError(f"{name} must be a sequence of finite real numbers, got {type(values).__name__}")
    if len(values) < min_len:
        raise ValueError(f"{name} must contain at least {min_len} element(s), got {len(values)}")
    return [_require_finite_float(v, f"{name}[{i}]") for i, v in enumerate(values)]


def _validate_bool_sequence(
    flags: Sequence[bool],
    name: str,
    *,
    expected_len: int,
) -> list[bool]:
    if isinstance(flags, (str, bytes, bytearray)) or not isinstance(flags, Sequence):
        raise ValueError(f"{name} must be a sequence of booleans, got {type(flags).__name__}")
    if len(flags) != expected_len:
        raise ValueError(f"{name} length ({len(flags)}) must match values length ({expected_len})")
    out: list[bool] = []
    for i, item in enumerate(flags):
        if not _is_bool_like(item):
            raise ValueError(f"{name}[{i}] must be a boolean, got {type(item).__name__}")
        out.append(bool(item))
    return out


def _median_sorted(sorted_vals: list[float]) -> float:
    n = len(sorted_vals)
    mid = n // 2
    if n % 2 == 1:
        return sorted_vals[mid]
    return 0.5 * (sorted_vals[mid - 1] + sorted_vals[mid])


def _median_and_mad(vals: list[float]) -> tuple[float, float]:
    sorted_vals = sorted(vals)
    med = _median_sorted(sorted_vals)
    abs_devs = sorted(abs(x - med) for x in sorted_vals)
    mad = _median_sorted(abs_devs)
    return med, mad


def mad_sigma(values: Sequence[float]) -> float:
    """Compute the Gaussian-equivalent robust scale from the MAD.

    Returns :math:`1.482602218505602 \\times \\mathrm{median}(|x_i - \\mathrm{median}(x)|)`,
    which is a consistent estimator of the standard deviation :math:`\\sigma`
    for normally distributed data with a 50% breakdown point.

    Parameters
    ----------
    values:
        Non-empty sequence of finite real numbers.

    Returns
    -------
    float
        Gaussian-equivalent MAD scale (``>= 0.0``).
    """
    vals = _validate_float_sequence(values, "values", min_len=1)
    _, mad = _median_and_mad(vals)
    return MAD_TO_SIGMA * mad


def biweight_location(values: Sequence[float], *, c: float = 6.0) -> float:
    """Compute the Tukey biweight location estimator (Beers et al. 1990).

    Implements Eq. (5) of Beers, Flynn & Gebhardt (1990, AJ, 100, 32):

    .. math::

        C_{\\mathrm{BI}} = M + \\frac{\\sum_{|u_i| < 1} (x_i - M)(1 - u_i^2)^2}
                                   {\\sum_{|u_i| < 1} (1 - u_i^2)^2},
        \\quad u_i = \\frac{x_i - M}{c \\cdot \\mathrm{MAD}}

    where :math:`M` is the sample median and :math:`\\mathrm{MAD}` is the
    median absolute deviation. If :math:`\\mathrm{MAD} = 0` (or no points lie
    within :math:`|u_i| < 1`), falls back to the sample median :math:`M`.

    Parameters
    ----------
    values:
        Non-empty sequence of finite real numbers.
    c:
        Tuning constant (default ``6.0``, recommended by Beers et al. 1990).

    Returns
    -------
    float
        Robust biweight location estimate.
    """
    vals = _validate_float_sequence(values, "values", min_len=1)
    c_val = _require_positive_float(c, "c")

    med, mad = _median_and_mad(vals)
    if mad == 0.0:
        return med

    denom_scale = c_val * mad
    num = 0.0
    den = 0.0
    for x in vals:
        dx = x - med
        u = dx / denom_scale
        if abs(u) < 1.0:
            w = 1.0 - u * u
            w2 = w * w
            num += dx * w2
            den += w2

    if den == 0.0:
        return med
    return med + num / den


def biweight_scale(values: Sequence[float], *, c: float = 9.0) -> float:
    """Compute the Tukey biweight scale estimator (Beers et al. 1990).

    Implements Eq. (9) of Beers, Flynn & Gebhardt (1990, AJ, 100, 32):

    .. math::

        S_{\\mathrm{BI}} = \\frac{\\sqrt{n \\sum_{|u_i| < 1} (x_i - M)^2 (1 - u_i^2)^4}}
                               {\\left|\\sum_{|u_i| < 1} (1 - u_i^2)(1 - 5 u_i^2)\\right|},
        \\quad u_i = \\frac{x_i - M}{c \\cdot \\mathrm{MAD}}

    If :math:`\\mathrm{MAD} = 0`, returns ``0.0``. If the denominator vanishes
    for a degenerate tuning constant, falls back to :func:`mad_sigma`.

    Parameters
    ----------
    values:
        Non-empty sequence of finite real numbers.
    c:
        Tuning constant (default ``9.0``, recommended by Beers et al. 1990).

    Returns
    -------
    float
        Robust biweight scale estimate (``>= 0.0``).
    """
    vals = _validate_float_sequence(values, "values", min_len=1)
    c_val = _require_positive_float(c, "c")

    med, mad = _median_and_mad(vals)
    if mad == 0.0:
        return 0.0

    denom_scale = c_val * mad
    num = 0.0
    den = 0.0
    for x in vals:
        dx = x - med
        u = dx / denom_scale
        if abs(u) < 1.0:
            u2 = u * u
            one_minus_u2 = 1.0 - u2
            w2 = one_minus_u2 * one_minus_u2
            num += (dx * dx) * (w2 * w2)
            den += one_minus_u2 * (1.0 - 5.0 * u2)

    if num == 0.0:
        return 0.0
    if den == 0.0:
        return MAD_TO_SIGMA * mad
    return math.sqrt(len(vals) * num) / abs(den)


def _kaplan_meier_right(
    values: list[float],
    is_detected: list[bool],
) -> list[tuple[float, float, float]]:
    """Core right-censored Kaplan-Meier product-limit estimator."""
    # Group counts (detections, censorings) by distinct value.
    counts: dict[float, list[int]] = {}
    for val, det in zip(values, is_detected):
        bucket = counts.get(val)
        if bucket is None:
            counts[val] = [1, 0] if det else [0, 1]
        elif det:
            bucket[0] += 1
        else:
            bucket[1] += 1

    n_risk = len(values)
    survival = 1.0
    greenwood_sum = 0.0
    steps: list[tuple[float, float, float]] = []

    for val in sorted(counts):
        d_j, c_j = counts[val]
        if d_j > 0:
            survival *= 1.0 - (d_j / n_risk)
            if survival <= 0.0:
                survival = 0.0
                err = 0.0
            else:
                denom = n_risk * (n_risk - d_j)
                if denom > 0:
                    greenwood_sum += d_j / denom
                err = survival * math.sqrt(greenwood_sum)
            steps.append((val, survival, err))
        n_risk -= d_j + c_j

    return steps


def kaplan_meier_survival(
    values: Sequence[float],
    is_detected: Sequence[bool],
    *,
    censored_type: Literal["right", "left"] = "right",
) -> list[tuple[float, float, float]]:
    """Compute the Kaplan-Meier survival curve with Greenwood standard errors.

    Supports both standard right-censored data (lower limits, ``censored_type="right"``)
    and astronomical left-censored data (upper limits, ``censored_type="left"``)
    following Feigelson & Nelson (1985, ApJ, 293, 192).

    - For ``censored_type="right"``: censored entries represent lower limits
      (:math:`X \\ge x_i`). Returns ascending ``(value, S(value), greenwood_err)``
      at each distinct detected value where :math:`S(x) = P(X > x)`.
    - For ``censored_type="left"``: censored entries represent upper limits
      (:math:`X \\le x_i`), as in CGM column-density or equivalent-width
      non-detections. Uses the exact axis-reversal transform :math:`Y = -X`
      (Feigelson & Nelson 1985) and returns ascending
      ``(value, S(value), greenwood_err)`` where :math:`S(x) = P(X \\ge x) = 1 - \\hat{S}_Y(-x)`
      is the non-increasing survival probability (covering fraction above ``value``)
      and ``greenwood_err`` is the exact Greenwood standard error.

    Parameters
    ----------
    values:
        Non-empty sequence of finite real measurements or censoring limits.
    is_detected:
        Boolean sequence of the same length as ``values``; ``True`` indicates
        an exact detection (event), ``False`` indicates a censored limit.
    censored_type:
        ``"right"`` for lower-limit / right-censored data (default) or
        ``"left"`` for upper-limit / left-censored data.

    Returns
    -------
    list[tuple[float, float, float]]
        Sorted list of ``(value, survival_prob, greenwood_err)`` tuples at each
        distinct detected value. Returns an empty list if all observations are
        censored.
    """
    vals = _validate_float_sequence(values, "values", min_len=1)
    dets = _validate_bool_sequence(is_detected, "is_detected", expected_len=len(vals))
    if censored_type not in ("right", "left"):
        raise ValueError(f"censored_type must be 'right' or 'left', got {censored_type!r}")

    if censored_type == "right":
        return _kaplan_meier_right(vals, dets)

    neg_vals = [-v for v in vals]
    rev_steps = _kaplan_meier_right(neg_vals, dets)
    # Transform back to ascending x: S_X(x) = P(X >= x) = 1 - S_Y(-x).
    # Variance of (1 - S_Y) equals variance of S_Y, so Greenwood error is unchanged.
    out: list[tuple[float, float, float]] = []
    for neg_x, s_y, err in reversed(rev_steps):
        orig_x = 0.0 if neg_x == 0.0 else -neg_x
        s_x = max(0.0, min(1.0, 1.0 - s_y))
        out.append((orig_x, s_x, err))
    return out


def weighted_linear_fit(
    x: Sequence[float],
    y: Sequence[float],
    sigma_y: Sequence[float],
) -> dict[str, float]:
    """Compute an exact inverse-variance weighted ordinary least-squares line fit.

    Fits :math:`y = a + b x` by minimizing :math:`\\chi^2 = \\sum_i ((y_i - a - b x_i) / \\sigma_{y,i})^2`
    using weighted mean-centering for numerical stability (Bevington & Robinson
    2003, Ch. 6; Press et al. 2007, §15.2).

    Parameters
    ----------
    x:
        Sequence of at least 2 finite independent-variable values (not all identical).
    y:
        Sequence of finite dependent-variable values with the same length as ``x``.
    sigma_y:
        Sequence of strictly positive finite 1-sigma uncertainties on ``y``.

    Returns
    -------
    dict[str, float]
        Dictionary with keys ``slope``, ``intercept``, ``slope_err``,
        ``intercept_err``, ``chi2``, ``dof``, and ``reduced_chi2`` (``nan``
        when ``dof == 0``).
    """
    xs = _validate_float_sequence(x, "x", min_len=2)
    ys = _validate_float_sequence(y, "y", min_len=2)
    if len(ys) != len(xs):
        raise ValueError(f"y length ({len(ys)}) must match x length ({len(xs)})")
    sigmas = _validate_float_sequence(sigma_y, "sigma_y", min_len=2)
    if len(sigmas) != len(xs):
        raise ValueError(f"sigma_y length ({len(sigmas)}) must match x length ({len(xs)})")

    if all(xi == xs[0] for xi in xs):
        raise ValueError("x values must not all be identical (singular weighted design matrix)")

    weights: list[float] = []
    for i, s in enumerate(sigmas):
        if s <= 0.0:
            raise ValueError(f"sigma_y[{i}] must be strictly positive, got {s!r}")
        weights.append(1.0 / (s * s))

    s_w = sum(weights)
    x_bar = sum(w * xi for w, xi in zip(weights, xs)) / s_w
    y_bar = sum(w * yi for w, yi in zip(weights, ys)) / s_w

    s_tt = 0.0
    s_ty = 0.0
    for w, xi, yi in zip(weights, xs, ys):
        dx = xi - x_bar
        s_tt += w * dx * dx
        s_ty += w * dx * (yi - y_bar)

    if s_tt <= 0.0:
        raise ValueError("x values must not all be identical (singular weighted design matrix)")

    slope = s_ty / s_tt
    intercept = y_bar - slope * x_bar
    slope_err = math.sqrt(1.0 / s_tt)
    intercept_err = math.sqrt((1.0 / s_w) + (x_bar * x_bar) / s_tt)

    chi2 = sum(w * math.pow(yi - (intercept + slope * xi), 2.0) for w, xi, yi in zip(weights, xs, ys))
    dof = float(len(xs) - 2)
    reduced_chi2 = chi2 / dof if dof > 0.0 else math.nan

    return {
        "slope": slope,
        "intercept": intercept,
        "slope_err": slope_err,
        "intercept_err": intercept_err,
        "chi2": chi2,
        "dof": dof,
        "reduced_chi2": reduced_chi2,
    }


def _average_ranks(vals: list[float]) -> list[float]:
    """Compute exact 1-based tie-averaged midranks."""
    n = len(vals)
    order = sorted(range(n), key=vals.__getitem__)
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i + 1
        v = vals[order[i]]
        while j < n and vals[order[j]] == v:
            j += 1
        avg_rank = 0.5 * (i + j + 1)
        for k in range(i, j):
            ranks[order[k]] = avg_rank
        i = j
    return ranks


def spearman_rho(x: Sequence[float], y: Sequence[float]) -> float:
    """Compute the exact tie-averaged Spearman rank correlation coefficient.

    Computes the Pearson correlation coefficient of the 1-based midranks of
    ``x`` and ``y``, which is exact in the presence of arbitrary tied values
    (Spearman 1904; Press et al. 2007, §14.6).

    Parameters
    ----------
    x:
        Sequence of at least 2 finite real numbers (not all identical).
    y:
        Sequence of finite real numbers with the same length as ``x``
        (not all identical).

    Returns
    -------
    float
        Spearman rank correlation coefficient in ``[-1.0, 1.0]``.
    """
    xs = _validate_float_sequence(x, "x", min_len=2)
    ys = _validate_float_sequence(y, "y", min_len=2)
    if len(ys) != len(xs):
        raise ValueError(f"y length ({len(ys)}) must match x length ({len(xs)})")

    rx = _average_ranks(xs)
    ry = _average_ranks(ys)
    mean_r = 0.5 * (len(xs) + 1)

    cov = 0.0
    var_x = 0.0
    var_y = 0.0
    for rxi, ryi in zip(rx, ry):
        dx = rxi - mean_r
        dy = ryi - mean_r
        cov += dx * dy
        var_x += dx * dx
        var_y += dy * dy

    if var_x <= 0.0 or var_y <= 0.0:
        raise ValueError("spearman_rho is undefined when x or y is constant")

    rho = cov / math.sqrt(var_x * var_y)
    return max(-1.0, min(1.0, rho))
