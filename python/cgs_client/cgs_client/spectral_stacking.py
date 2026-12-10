"""Pure-Python CGM spectral co-addition, stacking, and bootstrap utilities.

Zero-dependency, offline, ``mypy --strict``-clean routines for rest-frame
spectral resampling, continuum normalization, inverse-variance and median
co-addition, and deterministic sightline bootstrap confidence intervals:

- :func:`resample_linear` for strictly validated :math:`O(N + M)` linear
  interpolation onto a common rest-frame velocity grid without silent
  extrapolation outside the source velocity bounds.
- :func:`inverse_variance_stack` for optimal inverse-variance weighted
  co-addition across sightlines with NaN/non-finite flux and non-positive
  error masking, returning ``(stacked_flux, stacked_err, n_contributing)``.
- :func:`median_stack` for outlier-resistant pixel-by-pixel median stacking
  ignoring non-finite pixels, returning ``(median_flux, n_contributing)``.
- :func:`bootstrap_stack_confidence` for deterministic seeded sightline
  resampling returning ``(center, p16, p84)`` for ``"mean"`` or ``"median"``
  stacks.
- :func:`normalize_linear_continuum` for fitting a straight-line continuum
  across line-free blue and red flanking velocity windows and returning
  continuum-normalized flux.
"""

from __future__ import annotations

import bisect
import math
import numbers
import random
from collections.abc import Sequence

__all__ = [
    "bootstrap_stack_confidence",
    "inverse_variance_stack",
    "median_stack",
    "normalize_linear_continuum",
    "resample_linear",
]


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_real_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a real number, got {type(value).__name__}")
    return float(value)


def _require_finite_float(value: object, name: str) -> float:
    out = _require_real_float(value, name)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_int(value: object, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer, got {type(value).__name__}")
    return int(value)


def _require_sequence(value: object, name: str) -> Sequence[object]:
    if isinstance(value, (str, bytes, bytearray)) or not isinstance(value, Sequence):
        raise ValueError(f"{name} must be a sequence, got {type(value).__name__}")
    return value


def _to_float_list(seq: object, name: str, *, require_finite: bool = False) -> list[float]:
    raw = _require_sequence(seq, name)
    if require_finite:
        return [_require_finite_float(v, f"{name}[{i}]") for i, v in enumerate(raw)]
    return [_require_real_float(v, f"{name}[{i}]") for i, v in enumerate(raw)]


def _validate_spectrum_matrix(
    matrix: object,
    name: str,
) -> tuple[list[list[float]], int, int]:
    rows_raw = _require_sequence(matrix, name)
    n_spectra = len(rows_raw)
    if n_spectra == 0:
        raise ValueError(f"{name} must contain at least one spectrum")

    rows: list[list[float]] = []
    n_pixels: int | None = None
    for idx, row_raw in enumerate(rows_raw):
        row = _to_float_list(row_raw, f"{name}[{idx}]", require_finite=False)
        if n_pixels is None:
            n_pixels = len(row)
        elif len(row) != n_pixels:
            raise ValueError(
                f"{name}[{idx}] length ({len(row)}) does not match {name}[0] length ({n_pixels})"
            )
        rows.append(row)

    assert n_pixels is not None
    return rows, n_spectra, n_pixels


def _median_of_sorted(sorted_vals: Sequence[float]) -> float:
    n = len(sorted_vals)
    mid = n // 2
    if n % 2 == 1:
        return sorted_vals[mid]
    return 0.5 * (sorted_vals[mid - 1] + sorted_vals[mid])


def _percentile_of_sorted(sorted_vals: Sequence[float], q: float) -> float:
    n = len(sorted_vals)
    if n == 1:
        return sorted_vals[0]
    pos = q * (n - 1)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return sorted_vals[lo]
    frac = pos - lo
    return sorted_vals[lo] + frac * (sorted_vals[hi] - sorted_vals[lo])


def _interp_bracket(
    x: float,
    x0: float,
    x1: float,
    y0: float,
    y1: float,
) -> float:
    if x == x0:
        return y0
    if x == x1:
        return y1
    if not (math.isfinite(y0) and math.isfinite(y1)):
        return math.nan
    t = (x - x0) / (x1 - x0)
    return y0 + t * (y1 - y0)


def resample_linear(
    x_src: Sequence[float],
    y_src: Sequence[float],
    x_dst: Sequence[float],
    *,
    fill_value: float = math.nan,
) -> list[float]:
    """Linearly resample a spectrum onto a common rest-frame velocity grid.

    Uses an :math:`O(N + M)` two-pointer sweep when ``x_dst`` is monotonically
    non-decreasing (falling back to :math:`O(M \\log N)` binary search if
    ``x_dst`` is unsorted). Values outside ``[x_src[0], x_src[-1]]`` or
    non-finite destination coordinates receive ``fill_value`` without
    extrapolation.

    Parameters
    ----------
    x_src:
        Strictly increasing, finite source coordinates (e.g. velocity in km/s).
    y_src:
        Source flux values, same length as ``x_src``. Non-finite entries are
        preserved as ``NaN`` in brackets that depend on them.
    x_dst:
        Target coordinates onto which ``y_src`` is interpolated.
    fill_value:
        Value returned for target coordinates outside ``[x_src[0], x_src[-1]]``
        or non-finite target coordinates. Defaults to ``math.nan``.

    Returns
    -------
    list[float]
        Interpolated values matching the length of ``x_dst``.
    """
    xs = _to_float_list(x_src, "x_src", require_finite=True)
    ys = _to_float_list(y_src, "y_src", require_finite=False)
    xd = _to_float_list(x_dst, "x_dst", require_finite=False)
    fill = _require_real_float(fill_value, "fill_value")

    n_src = len(xs)
    if n_src == 0:
        raise ValueError("x_src must not be empty")
    if len(ys) != n_src:
        raise ValueError(f"x_src ({n_src}) and y_src ({len(ys)}) must have the same length")

    for i in range(1, n_src):
        if xs[i] <= xs[i - 1]:
            raise ValueError(
                f"x_src must be strictly increasing, got x_src[{i - 1}]={xs[i - 1]!r} "
                f">= x_src[{i}]={xs[i]!r}"
            )

    n_dst = len(xd)
    if n_dst == 0:
        return []

    x_min = xs[0]
    x_max = xs[-1]

    if n_src == 1:
        return [ys[0] if (math.isfinite(x) and x == x_min) else fill for x in xd]

    # Check if finite entries in x_dst are monotonically non-decreasing for O(N + M) sweep.
    is_non_decreasing = True
    prev_finite: float | None = None
    for x in xd:
        if math.isfinite(x):
            if prev_finite is not None and x < prev_finite:
                is_non_decreasing = False
                break
            prev_finite = x

    out: list[float] = [fill] * n_dst
    if is_non_decreasing:
        j = 0
        last_bracket = n_src - 2
        for idx, x in enumerate(xd):
            if not math.isfinite(x) or x < x_min or x > x_max:
                continue
            while j < last_bracket and xs[j + 1] < x:
                j += 1
            out[idx] = _interp_bracket(x, xs[j], xs[j + 1], ys[j], ys[j + 1])
        return out

    for idx, x in enumerate(xd):
        if not math.isfinite(x) or x < x_min or x > x_max:
            continue
        pos = bisect.bisect_right(xs, x) - 1
        if pos >= n_src - 1:
            pos = n_src - 2
        elif pos < 0:
            pos = 0
        out[idx] = _interp_bracket(x, xs[pos], xs[pos + 1], ys[pos], ys[pos + 1])
    return out


def inverse_variance_stack(
    fluxes: Sequence[Sequence[float]],
    flux_errs: Sequence[Sequence[float]],
) -> tuple[list[float], list[float], list[int]]:
    """Compute an optimal inverse-variance weighted spectral stack.

    Masks out any pixel where the flux is non-finite or the flux error is
    non-finite or non-positive (:math:`\\sigma \\le 0`). Weights are rescaled
    per pixel by the minimum valid error to prevent floating-point overflow or
    underflow for arbitrarily scaled fluxes.

    Parameters
    ----------
    fluxes:
        2D sequence of shape ``(n_spectra, n_pixels)``.
    flux_errs:
        2D sequence of 1-sigma flux uncertainties with the same shape as
        ``fluxes``.

    Returns
    -------
    tuple[list[float], list[float], list[int]]
        ``(stacked_flux, stacked_err, n_contributing)`` of length ``n_pixels``.
        Pixels with zero valid contributors have ``math.nan`` flux and error
        and ``0`` count.
    """
    flux_rows, n_spectra, n_pixels = _validate_spectrum_matrix(fluxes, "fluxes")
    err_rows, n_err_spectra, n_err_pixels = _validate_spectrum_matrix(flux_errs, "flux_errs")

    if n_err_spectra != n_spectra:
        raise ValueError(
            f"fluxes ({n_spectra}) and flux_errs ({n_err_spectra}) must have the same number of spectra"
        )
    if n_err_pixels != n_pixels:
        raise ValueError(
            f"fluxes ({n_pixels}) and flux_errs ({n_err_pixels}) must have the same number of pixels"
        )

    stacked_flux: list[float] = []
    stacked_err: list[float] = []
    n_contributing: list[int] = []

    for j in range(n_pixels):
        valid_f: list[float] = []
        valid_e: list[float] = []
        for k in range(n_spectra):
            f = flux_rows[k][j]
            e = err_rows[k][j]
            if math.isfinite(f) and math.isfinite(e) and e > 0.0:
                valid_f.append(f)
                valid_e.append(e)

        count = len(valid_f)
        n_contributing.append(count)
        if count == 0:
            stacked_flux.append(math.nan)
            stacked_err.append(math.nan)
            continue

        e_min = min(valid_e)
        sum_w = 0.0
        sum_wf = 0.0
        for f, e in zip(valid_f, valid_e):
            ratio = e_min / e
            w = ratio * ratio
            sum_w += w
            sum_wf += w * f

        stacked_flux.append(sum_wf / sum_w)
        stacked_err.append(e_min / math.sqrt(sum_w))

    return stacked_flux, stacked_err, n_contributing


def median_stack(
    fluxes: Sequence[Sequence[float]],
) -> tuple[list[float], list[int]]:
    """Compute an outlier-resistant pixel-by-pixel median spectral stack.

    Non-finite pixels (``NaN``, ``+inf``, ``-inf``) are ignored at each pixel
    position.

    Parameters
    ----------
    fluxes:
        2D sequence of shape ``(n_spectra, n_pixels)``.

    Returns
    -------
    tuple[list[float], list[int]]
        ``(median_flux, n_contributing)`` of length ``n_pixels``. Pixels with
        no finite contributors return ``math.nan`` and ``0``.
    """
    flux_rows, n_spectra, n_pixels = _validate_spectrum_matrix(fluxes, "fluxes")

    median_flux: list[float] = []
    n_contributing: list[int] = []

    for j in range(n_pixels):
        valid = [flux_rows[k][j] for k in range(n_spectra) if math.isfinite(flux_rows[k][j])]
        count = len(valid)
        n_contributing.append(count)
        if count == 0:
            median_flux.append(math.nan)
            continue
        valid.sort()
        median_flux.append(_median_of_sorted(valid))

    return median_flux, n_contributing


def bootstrap_stack_confidence(
    fluxes: Sequence[Sequence[float]],
    *,
    n_boot: int = 200,
    seed: int = 42,
    statistic: str = "mean",
) -> tuple[list[float], list[float], list[float]]:
    """Estimate stacked spectrum uncertainty via deterministic sightline bootstrap.

    Resamples whole sightlines with replacement ``n_boot`` times using an
    isolated :class:`random.Random` generator seeded with ``seed`` so the
    global PRNG state is untouched and results are bit-for-bit reproducible.

    Parameters
    ----------
    fluxes:
        2D sequence of shape ``(n_spectra, n_pixels)``.
    n_boot:
        Number of bootstrap resamples (must be ``>= 1``). Defaults to ``200``.
    seed:
        Integer seed for deterministic resampling. Defaults to ``42``.
    statistic:
        Per-draw pixel estimator: ``"mean"`` or ``"median"``.

    Returns
    -------
    tuple[list[float], list[float], list[float]]
        ``(center, p16, p84)`` corresponding to the 50th, 16th, and 84th
        percentiles of the bootstrap distribution at each pixel, guaranteeing
        ``p16[j] <= center[j] <= p84[j]`` for every finite pixel.
    """
    flux_rows, n_spectra, n_pixels = _validate_spectrum_matrix(fluxes, "fluxes")
    n_boot_int = _require_int(n_boot, "n_boot")
    if n_boot_int < 1:
        raise ValueError(f"n_boot must be >= 1, got {n_boot_int}")
    seed_int = _require_int(seed, "seed")
    if statistic not in ("mean", "median"):
        raise ValueError(f"statistic must be 'mean' or 'median', got {statistic!r}")

    rng = random.Random(seed_int)
    draws: list[list[int]] = [
        [rng.randrange(n_spectra) for _ in range(n_spectra)] for _ in range(n_boot_int)
    ]

    center: list[float] = []
    p16: list[float] = []
    p84: list[float] = []

    use_mean = statistic == "mean"

    for j in range(n_pixels):
        col = [flux_rows[k][j] for k in range(n_spectra)]
        is_fin = [math.isfinite(v) for v in col]
        if not any(is_fin):
            center.append(math.nan)
            p16.append(math.nan)
            p84.append(math.nan)
            continue

        boot_vals: list[float] = []
        if use_mean:
            for draw in draws:
                total = 0.0
                count = 0
                for idx in draw:
                    if is_fin[idx]:
                        total += col[idx]
                        count += 1
                if count > 0:
                    boot_vals.append(total / count)
        else:
            for draw in draws:
                sample = [col[idx] for idx in draw if is_fin[idx]]
                if sample:
                    sample.sort()
                    boot_vals.append(_median_of_sorted(sample))

        if not boot_vals:
            center.append(math.nan)
            p16.append(math.nan)
            p84.append(math.nan)
            continue

        boot_vals.sort()
        p16.append(_percentile_of_sorted(boot_vals, 0.16))
        center.append(_percentile_of_sorted(boot_vals, 0.50))
        p84.append(_percentile_of_sorted(boot_vals, 0.84))

    return center, p16, p84


def _validate_window(window: object, name: str) -> tuple[float, float]:
    seq = _require_sequence(window, name)
    if len(seq) != 2:
        raise ValueError(f"{name} must be a 2-tuple (v_min, v_max), got length {len(seq)}")
    lo = _require_finite_float(seq[0], f"{name}[0]")
    hi = _require_finite_float(seq[1], f"{name}[1]")
    if lo >= hi:
        raise ValueError(f"{name} must satisfy v_min < v_max, got ({lo!r}, {hi!r})")
    return lo, hi


def normalize_linear_continuum(
    velocity_kms: Sequence[float],
    flux: Sequence[float],
    *,
    blue_window: tuple[float, float],
    red_window: tuple[float, float],
) -> list[float]:
    """Fit a linear continuum across flanking windows and normalize flux.

    Performs an ordinary least-squares straight-line fit
    :math:`C(v) = a + b (v - \\bar{v})` to all finite flux pixels falling
    within ``blue_window`` or ``red_window`` (inclusive), and returns
    ``flux[i] / C(velocity_kms[i])``. Non-finite flux pixels are excluded from
    the fit and propagated as ``math.nan``.

    Parameters
    ----------
    velocity_kms:
        Finite velocity coordinates in km/s.
    flux:
        Flux values of the same length as ``velocity_kms``.
    blue_window:
        ``(v_min, v_max)`` tuple defining the blue line-free continuum window.
    red_window:
        ``(v_min, v_max)`` tuple defining the red line-free continuum window.

    Returns
    -------
    list[float]
        Continuum-normalized flux values matching ``flux`` length.
    """
    vel = _to_float_list(velocity_kms, "velocity_kms", require_finite=True)
    flx = _to_float_list(flux, "flux", require_finite=False)

    n = len(vel)
    if n == 0:
        raise ValueError("velocity_kms must not be empty")
    if len(flx) != n:
        raise ValueError(f"velocity_kms ({n}) and flux ({len(flx)}) must have the same length")

    blue_lo, blue_hi = _validate_window(blue_window, "blue_window")
    red_lo, red_hi = _validate_window(red_window, "red_window")

    v_fit: list[float] = []
    f_fit: list[float] = []
    n_blue = 0
    n_red = 0

    for v, f in zip(vel, flx):
        if not math.isfinite(f):
            continue
        in_blue = blue_lo <= v <= blue_hi
        in_red = red_lo <= v <= red_hi
        if in_blue:
            n_blue += 1
        if in_red:
            n_red += 1
        if in_blue or in_red:
            v_fit.append(v)
            f_fit.append(f)

    if n_blue == 0:
        raise ValueError("blue_window contains no finite flux pixels")
    if n_red == 0:
        raise ValueError("red_window contains no finite flux pixels")

    n_fit = len(v_fit)
    v_mean = sum(v_fit) / n_fit
    f_mean = sum(f_fit) / n_fit

    sxx = sum((v - v_mean) ** 2 for v in v_fit)
    if sxx <= 0.0:
        raise ValueError("continuum windows must span at least two distinct velocity values")

    sxy = sum((v - v_mean) * (f - f_mean) for v, f in zip(v_fit, f_fit))
    slope = sxy / sxx

    normalized: list[float] = []
    for i, (v, f) in enumerate(zip(vel, flx)):
        c = f_mean + slope * (v - v_mean)
        if not math.isfinite(c) or c <= 0.0:
            raise ValueError(
                f"fitted continuum is non-positive ({c!r}) at index {i} (v={v!r} km/s)"
            )
        if not math.isfinite(f):
            normalized.append(math.nan)
        else:
            normalized.append(f / c)

    return normalized
