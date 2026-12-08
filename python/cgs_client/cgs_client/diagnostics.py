"""Pure-Python scientific CGM sightline diagnostics for HaloSight.

Zero-dependency ensemble statistics for sightlines produced by
:meth:`cgs_client.CgsClient.hosted_raycast` or :meth:`cgs_client.CgsClient.cast_ray`:

- :func:`wilson_interval` and :func:`covering_fraction`: exact Wilson score
  asymmetric binomial confidence intervals bounded strictly within ``[0, 1]``.
- :func:`radial_profile_summary`: impact-parameter binned median, 16th/84th
  percentiles (1-sigma IQR), mean, and detection fraction with NaN filtering.
- :func:`velocity_width_v90`: Prochaska & Wolfe (1997) :math:`\\Delta v_{90}`
  (5%--95% cumulative optical depth interval) and optical-depth-weighted
  velocity centroid :math:`\\bar{v}_\\tau`.
- :func:`format_radial_profile_latex`: AASTeX / MNRAS-ready LaTeX ``tabular``
  formatter with proper character escaping.
"""

from __future__ import annotations

import math
import numbers
from statistics import NormalDist
from typing import Any, Mapping, Sequence

__all__ = [
    "covering_fraction",
    "format_radial_profile_latex",
    "radial_profile_summary",
    "velocity_width_v90",
    "wilson_interval",
]

_STANDARD_NORMAL = NormalDist(0.0, 1.0)

_LATEX_CHAR_MAP: dict[str, str] = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_non_bool_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer, got {type(value).__name__}")
    return int(value)


def _validate_confidence(confidence: float) -> float:
    conf = _require_finite_float(confidence, "confidence")
    if not (0.0 < conf < 1.0):
        raise ValueError(f"confidence must be strictly between 0 and 1, got {confidence!r}")
    return conf


def _validate_bins(bins: Sequence[float]) -> list[float]:
    edges = [_require_finite_float(edge, "bins edge") for edge in bins]
    if len(edges) < 2:
        raise ValueError("bins must contain at least 2 monotonically increasing edges")
    for idx in range(len(edges) - 1):
        if edges[idx] >= edges[idx + 1]:
            raise ValueError(
                f"bins must be strictly increasing, got {edges[idx]!r} >= {edges[idx + 1]!r} at index {idx}"
            )
    return edges


def _is_finite_number(value: Any) -> bool:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        return False
    return math.isfinite(float(value))


def _bin_index(b_val: float, edges: Sequence[float]) -> int | None:
    """Return bin index for half-open bins [e_i, e_{i+1}) with right-closed last bin."""
    n_bins = len(edges) - 1
    if b_val < edges[0] or b_val > edges[-1]:
        return None
    if b_val == edges[-1]:
        return n_bins - 1
    # Binary search for edges[idx] <= b_val < edges[idx + 1]
    lo = 0
    hi = n_bins - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if b_val < edges[mid]:
            hi = mid - 1
        elif b_val >= edges[mid + 1]:
            lo = mid + 1
        else:
            return mid
    return None


def _percentile_sorted(sorted_vals: Sequence[float], q: float) -> float:
    """Linear-interpolation percentile matching ``numpy.percentile(..., method='linear')``."""
    n = len(sorted_vals)
    if n == 0:
        return math.nan
    if n == 1:
        return sorted_vals[0]
    pos = (q / 100.0) * (n - 1)
    lo_idx = int(math.floor(pos))
    hi_idx = int(math.ceil(pos))
    frac = pos - lo_idx
    return sorted_vals[lo_idx] * (1.0 - frac) + sorted_vals[hi_idx] * frac


def _escape_latex(text: str) -> str:
    """Escape LaTeX special characters in a single pass."""
    return "".join(_LATEX_CHAR_MAP.get(ch, ch) for ch in text)


def wilson_interval(k: int, n: int, *, confidence: float = 0.6827) -> tuple[float, float]:
    """Compute the exact Wilson score binomial confidence interval ``(lo, hi)``.

    Unlike naive Gaussian approximations ``p +/- z * sqrt(p(1-p)/n)``, the Wilson
    score interval is asymmetric near ``p = 0`` and ``p = 1`` and never overflows
    ``[0, 1]``.

    Parameters
    ----------
    k:
        Number of detections (``0 <= k <= n``).
    n:
        Total number of valid sightlines (``n >= 0``).
    confidence:
        Two-sided confidence level in ``(0, 1)``. Defaults to ``0.6827`` (1-sigma).

    Returns
    -------
    tuple[float, float]
        ``(lo, hi)`` bounds in ``[0.0, 1.0]``, or ``(nan, nan)`` when ``n == 0``.
    """
    k_int = _require_non_bool_int(k, "k")
    n_int = _require_non_bool_int(n, "n")
    conf = _validate_confidence(confidence)
    if n_int < 0:
        raise ValueError(f"n must be >= 0, got {n_int}")
    if k_int < 0 or k_int > n_int:
        raise ValueError(f"k must satisfy 0 <= k <= n, got k={k_int}, n={n_int}")
    if n_int == 0:
        return (math.nan, math.nan)

    z = _STANDARD_NORMAL.inv_cdf(0.5 + 0.5 * conf)
    z2 = z * z
    p = k_int / n_int
    denom = 1.0 + z2 / n_int
    center = (p + z2 / (2.0 * n_int)) / denom
    half = (z * math.sqrt((p * (1.0 - p)) / n_int + z2 / (4.0 * n_int * n_int))) / denom

    lo = max(0.0, min(1.0, center - half))
    hi = max(0.0, min(1.0, center + half))
    if k_int == 0:
        lo = 0.0
    elif k_int == n_int:
        hi = 1.0
    return (lo, hi)


def covering_fraction(
    values: Sequence[float],
    threshold: float,
    *,
    bins: Sequence[float] | None = None,
    impact_b: Sequence[float] | None = None,
    confidence: float = 0.6827,
) -> dict[str, Any]:
    """Compute CGM covering fraction ``f_c = k / n`` with Wilson score intervals.

    A sightline counts as a detection when ``value >= threshold``. Non-finite
    entries (``NaN``, ``+inf``, ``-inf``) are ignored and counted in ``n_ignored``.

    Parameters
    ----------
    values:
        Measured sightline observable (e.g., ``log10(N)`` or equivalent width).
    threshold:
        Detection threshold in the same units as ``values``.
    bins:
        Optional strictly increasing impact-parameter bin edges (in kpc or
        ``b / R_vir``). Requires ``impact_b``.
    impact_b:
        Optional impact parameters matching ``values``. Requires ``bins``.
    confidence:
        Two-sided Wilson confidence level in ``(0, 1)``. Defaults to ``0.6827``
        (1-sigma).

    Returns
    -------
    dict[str, Any]
        Dictionary with overall ``k``, ``n``, ``fraction``, ``lo``, ``hi``,
        ``threshold``, ``confidence``, and ``n_ignored``. When ``bins`` and
        ``impact_b`` are supplied, also includes ``bins``: a list of per-bin
        dictionaries with ``b_min``, ``b_max``, ``b_mid``, ``k``, ``n``,
        ``fraction``, ``lo``, and ``hi``.
    """
    thresh = _require_finite_float(threshold, "threshold")
    conf = _validate_confidence(confidence)

    if (bins is None) != (impact_b is None):
        raise ValueError("bins and impact_b must either both be provided or both be None")

    if bins is None:
        finite_vals = [float(v) for v in values if _is_finite_number(v)]
        n_ignored = len(values) - len(finite_vals)
        n = len(finite_vals)
        k = sum(1 for v in finite_vals if v >= thresh)
        lo, hi = wilson_interval(k, n, confidence=conf)
        fraction = (k / n) if n > 0 else math.nan
        return {
            "k": k,
            "n": n,
            "fraction": fraction,
            "lo": lo,
            "hi": hi,
            "threshold": thresh,
            "confidence": conf,
            "n_ignored": n_ignored,
        }

    assert impact_b is not None
    if len(impact_b) != len(values):
        raise ValueError(
            f"impact_b and values must have the same length, got {len(impact_b)} and {len(values)}"
        )
    edges = _validate_bins(bins)
    n_bins = len(edges) - 1
    bin_k = [0] * n_bins
    bin_n = [0] * n_bins

    overall_n = 0
    overall_k = 0
    n_ignored = 0

    for b_raw, v_raw in zip(impact_b, values):
        if not (_is_finite_number(b_raw) and _is_finite_number(v_raw)):
            n_ignored += 1
            continue
        b_val = float(b_raw)
        v_val = float(v_raw)
        is_det = v_val >= thresh
        overall_n += 1
        if is_det:
            overall_k += 1
        idx = _bin_index(b_val, edges)
        if idx is not None:
            bin_n[idx] += 1
            if is_det:
                bin_k[idx] += 1

    overall_lo, overall_hi = wilson_interval(overall_k, overall_n, confidence=conf)
    overall_fraction = (overall_k / overall_n) if overall_n > 0 else math.nan

    bin_rows: list[dict[str, Any]] = []
    for idx in range(n_bins):
        b_lo = edges[idx]
        b_hi = edges[idx + 1]
        k_i = bin_k[idx]
        n_i = bin_n[idx]
        lo_i, hi_i = wilson_interval(k_i, n_i, confidence=conf)
        frac_i = (k_i / n_i) if n_i > 0 else math.nan
        bin_rows.append(
            {
                "b_min": b_lo,
                "b_max": b_hi,
                "b_mid": 0.5 * (b_lo + b_hi),
                "k": k_i,
                "n": n_i,
                "fraction": frac_i,
                "lo": lo_i,
                "hi": hi_i,
            }
        )

    return {
        "k": overall_k,
        "n": overall_n,
        "fraction": overall_fraction,
        "lo": overall_lo,
        "hi": overall_hi,
        "threshold": thresh,
        "confidence": conf,
        "n_ignored": n_ignored,
        "bins": bin_rows,
    }


def radial_profile_summary(
    impact_b: Sequence[float],
    values: Sequence[float],
    *,
    bins: Sequence[float],
    log_space: bool = False,
    threshold: float | None = None,
    confidence: float = 0.6827,
) -> list[dict[str, Any]]:
    """Compute impact-parameter binned CGM radial profile statistics.

    Ignores pairs where either ``impact_b`` or ``values`` is non-finite.
    Bins are half-open ``[b_min, b_max)`` except for the final bin, which is
    closed ``[b_min, b_max]`` so sightlines at the outer edge are retained.

    Parameters
    ----------
    impact_b:
        Impact parameters (kpc or ``b / R_vir``).
    values:
        Measured sightline observable corresponding to ``impact_b``.
    bins:
        Strictly increasing bin edges (at least 2 values).
    log_space:
        When ``True``, compute ``median``, ``p16``, ``p84``, and ``mean`` on
        ``log10(value)`` for strictly positive sightlines (``value > 0``).
        Non-positive values are excluded from the log transform rather than
        raising a domain error and count as non-detections when
        ``threshold is None``.
    threshold:
        Optional explicit detection threshold (in the same units as ``values``).
        When ``None``, a sightline is counted as detected if ``value > 0``.
    confidence:
        Two-sided Wilson confidence level in ``(0, 1)`` for ``fc_lo``/``fc_hi``.
        Defaults to ``0.6827`` (1-sigma).

    Returns
    -------
    list[dict[str, Any]]
        One dictionary per bin with keys ``b_min``, ``b_max``, ``b_mid``,
        ``count``, ``n``, ``k``, ``median``, ``p16``, ``p84``, ``mean``,
        ``detection_fraction``, ``fc_lo``, ``fc_hi``, and ``log_space``.
    """
    if len(impact_b) != len(values):
        raise ValueError(
            f"impact_b and values must have the same length, got {len(impact_b)} and {len(values)}"
        )
    edges = _validate_bins(bins)
    conf = _validate_confidence(confidence)
    thresh = _require_finite_float(threshold, "threshold") if threshold is not None else None

    n_bins = len(edges) - 1
    binned_raw: list[list[float]] = [[] for _ in range(n_bins)]

    for b_raw, v_raw in zip(impact_b, values):
        if not (_is_finite_number(b_raw) and _is_finite_number(v_raw)):
            continue
        idx = _bin_index(float(b_raw), edges)
        if idx is not None:
            binned_raw[idx].append(float(v_raw))

    rows: list[dict[str, Any]] = []
    for idx in range(n_bins):
        b_lo = edges[idx]
        b_hi = edges[idx + 1]
        raw_vals = binned_raw[idx]
        n_total = len(raw_vals)

        if thresh is not None:
            n_detected = sum(1 for v in raw_vals if v >= thresh)
        else:
            n_detected = sum(1 for v in raw_vals if v > 0.0)

        if log_space:
            stat_vals = sorted(math.log10(v) for v in raw_vals if v > 0.0)
        else:
            stat_vals = sorted(raw_vals)

        if stat_vals:
            med = _percentile_sorted(stat_vals, 50.0)
            p16 = _percentile_sorted(stat_vals, 16.0)
            p84 = _percentile_sorted(stat_vals, 84.0)
            mean_val = math.fsum(stat_vals) / len(stat_vals)
        else:
            med = math.nan
            p16 = math.nan
            p84 = math.nan
            mean_val = math.nan

        det_frac = (n_detected / n_total) if n_total > 0 else math.nan
        fc_lo, fc_hi = wilson_interval(n_detected, n_total, confidence=conf)

        rows.append(
            {
                "b_min": b_lo,
                "b_max": b_hi,
                "b_mid": 0.5 * (b_lo + b_hi),
                "count": n_total,
                "n": n_total,
                "k": n_detected,
                "median": med,
                "p16": p16,
                "p84": p84,
                "mean": mean_val,
                "detection_fraction": det_frac,
                "fc_lo": fc_lo,
                "fc_hi": fc_hi,
                "log_space": bool(log_space),
            }
        )

    return rows


def _interp_velocity_at_cdf(
    velocities: Sequence[float],
    cdf: Sequence[float],
    target: float,
) -> float:
    """Linearly interpolate velocity where normalized cumulative optical depth hits ``target``."""
    for idx in range(len(cdf) - 1):
        c0 = cdf[idx]
        c1 = cdf[idx + 1]
        if c0 <= target <= c1:
            if c1 == c0:
                return velocities[idx]
            frac = (target - c0) / (c1 - c0)
            return velocities[idx] + frac * (velocities[idx + 1] - velocities[idx])
    return velocities[-1]


def velocity_width_v90(
    velocity_kms: Sequence[float],
    tau_or_flux: Sequence[float],
    *,
    is_flux: bool = False,
    flux_floor: float = 1e-6,
) -> dict[str, float]:
    """Compute Prochaska & Wolfe (1997) :math:`\\Delta v_{90}` and optical-depth centroid.

    Integrates apparent optical depth :math:`\\tau(v)` across the velocity grid
    via the trapezoidal rule to find the 5%, 50%, and 95% cumulative optical
    depth velocities (``v05_kms``, ``v50_kms``, ``v95_kms``), the 90% velocity
    width ``dv90_kms = v95_kms - v05_kms``, and the optical-depth-weighted
    velocity centroid ``v_centroid_kms``.

    Parameters
    ----------
    velocity_kms:
        Strictly monotonic velocity grid in km/s (at least 2 finite samples).
    tau_or_flux:
        Optical depth :math:`\\tau(v)` (when ``is_flux=False``) or continuum-
        normalized flux :math:`F(v)` (when ``is_flux=True``).
    is_flux:
        When ``True``, converts normalized flux to apparent optical depth via
        ``tau = -ln(min(max(flux, flux_floor), 1.0))``.
    flux_floor:
        Minimum clipped flux when ``is_flux=True`` to guard against saturated
        cores or negative noise (must satisfy ``0 < flux_floor < 1``).

    Returns
    -------
    dict[str, float]
        Dictionary with ``dv90_kms``, ``v05_kms``, ``v50_kms``, ``v95_kms``,
        ``v_centroid_kms``, and ``tau_integrated_kms``.
    """
    if len(velocity_kms) != len(tau_or_flux):
        raise ValueError(
            f"velocity_kms and tau_or_flux must have the same length, "
            f"got {len(velocity_kms)} and {len(tau_or_flux)}"
        )
    if len(velocity_kms) < 2:
        raise ValueError("velocity_kms must contain at least 2 samples")

    floor = _require_finite_float(flux_floor, "flux_floor")
    if not (0.0 < floor < 1.0):
        raise ValueError(f"flux_floor must be strictly between 0 and 1, got {flux_floor!r}")

    vel = [_require_finite_float(v, "velocity_kms") for v in velocity_kms]
    raw = [_require_finite_float(y, "tau_or_flux") for y in tau_or_flux]

    # Require strictly monotonic velocity grid; reverse if strictly decreasing.
    diffs = [vel[i + 1] - vel[i] for i in range(len(vel) - 1)]
    if all(d > 0.0 for d in diffs):
        pass
    elif all(d < 0.0 for d in diffs):
        vel.reverse()
        raw.reverse()
    else:
        raise ValueError("velocity_kms must be strictly monotonic without duplicate velocities")

    if is_flux:
        tau = [-math.log(min(max(f, floor), 1.0)) for f in raw]
    else:
        tau = [max(0.0, t) for t in raw]

    cum_tau: list[float] = [0.0]
    weighted_terms: list[float] = []
    for i in range(len(vel) - 1):
        dv = vel[i + 1] - vel[i]
        seg_tau = 0.5 * (tau[i] + tau[i + 1]) * dv
        cum_tau.append(cum_tau[-1] + seg_tau)
        weighted_terms.append(0.5 * (vel[i] * tau[i] + vel[i + 1] * tau[i + 1]) * dv)

    tau_total = cum_tau[-1]
    if tau_total <= 0.0:
        return {
            "dv90_kms": 0.0,
            "v05_kms": math.nan,
            "v50_kms": math.nan,
            "v95_kms": math.nan,
            "v_centroid_kms": math.nan,
            "tau_integrated_kms": 0.0,
        }

    norm_cdf = [c / tau_total for c in cum_tau]
    v05 = _interp_velocity_at_cdf(vel, norm_cdf, 0.05)
    v50 = _interp_velocity_at_cdf(vel, norm_cdf, 0.50)
    v95 = _interp_velocity_at_cdf(vel, norm_cdf, 0.95)
    v_centroid = math.fsum(weighted_terms) / tau_total

    return {
        "dv90_kms": v95 - v05,
        "v05_kms": v05,
        "v50_kms": v50,
        "v95_kms": v95,
        "v_centroid_kms": v_centroid,
        "tau_integrated_kms": tau_total,
    }


def _fmt_edge(val: Any) -> str:
    if _is_finite_number(val):
        return f"{float(val):g}"
    return r"\cdots"


def _fmt_asymmetric(center: Any, lo: Any, hi: Any, *, precision: int = 2) -> str:
    if not _is_finite_number(center):
        return r"$\cdots$"
    c = float(center)
    if _is_finite_number(lo) and _is_finite_number(hi):
        err_hi = max(0.0, float(hi) - c)
        err_lo = max(0.0, c - float(lo))
        return f"${c:.{precision}f}^{{+{err_hi:.{precision}f}}}_{{-{err_lo:.{precision}f}}}$"
    return f"${c:.{precision}f}$"


def format_radial_profile_latex(
    rows: Sequence[Mapping[str, Any]],
    *,
    caption: str = "",
    label: str = "",
    ion_label: str = "O VI",
) -> str:
    """Format binned radial profile / covering fraction rows as an AASTeX/MNRAS LaTeX table.

    Accepts rows returned by :func:`radial_profile_summary` or the ``bins`` list
    returned by :func:`covering_fraction`.

    Parameters
    ----------
    rows:
        Sequence of per-bin mapping objects containing ``b_min``, ``b_max``,
        and summary statistics.
    caption:
        Optional LaTeX table caption (special characters are escaped).
    label:
        Optional LaTeX ``\\label{...}`` identifier.
    ion_label:
        Ion label shown in the table header (e.g., ``"O VI"``, ``"Mg II"``).

    Returns
    -------
    str
        Complete LaTeX ``table`` / ``tabular`` environment string.
    """
    has_profile_stats = any("median" in row or "mean" in row for row in rows)
    safe_ion = _escape_latex(ion_label)

    lines: list[str] = [r"\begin{table}", r"\centering"]
    if caption:
        lines.append(rf"\caption{{{_escape_latex(caption)}}}")
    if label:
        safe_label = label.replace("{", "").replace("}", "").replace("\\", "").strip()
        if safe_label:
            lines.append(rf"\label{{{safe_label}}}")

    if has_profile_stats:
        lines.append(r"\begin{tabular}{lcccc}")
        lines.append(r"\hline\hline")
        lines.append(
            f"Impact Bin & $N$ & Median ({safe_ion}) & Mean ({safe_ion}) & $f_c$ \\\\"
        )
    else:
        lines.append(r"\begin{tabular}{lccc}")
        lines.append(r"\hline\hline")
        lines.append(f"Impact Bin & $k / N$ & $N$ & $f_c$ ({safe_ion}) \\\\")

    lines.append(r"\hline")

    for row in rows:
        b_range = f"${_fmt_edge(row.get('b_min'))}\\text{{--}}{_fmt_edge(row.get('b_max'))}$"
        n_raw = row.get("count", row.get("n", 0))
        n_val = int(n_raw) if _is_finite_number(n_raw) else 0

        fc_val = row.get("detection_fraction", row.get("fraction", math.nan))
        fc_lo = row.get("fc_lo", row.get("lo", math.nan))
        fc_hi = row.get("fc_hi", row.get("hi", math.nan))
        fc_cell = _fmt_asymmetric(fc_val, fc_lo, fc_hi, precision=2)

        if has_profile_stats:
            med_cell = _fmt_asymmetric(
                row.get("median", math.nan),
                row.get("p16", math.nan),
                row.get("p84", math.nan),
                precision=2,
            )
            mean_raw = row.get("mean", math.nan)
            mean_cell = f"${float(mean_raw):.2f}$" if _is_finite_number(mean_raw) else r"$\cdots$"
            lines.append(f"{b_range} & {n_val} & {med_cell} & {mean_cell} & {fc_cell} \\\\")
        else:
            k_raw = row.get("k", 0)
            k_val = int(k_raw) if _is_finite_number(k_raw) else 0
            lines.append(f"{b_range} & {k_val}/{n_val} & {n_val} & {fc_cell} \\\\")

    lines.append(r"\hline")
    lines.append(r"\end{tabular}")
    lines.append(r"\end{table}")
    return "\n".join(lines) + "\n"
