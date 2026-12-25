"""The interpolation rule of the CLOUDY ion tables, as `cubic_weights` in `cgs-core/src/ionization.rs`.

log10 f is cubic along ln(1 + z), log nH and log T (two parabolas through three nodes each, mixed by
distance; one parabola at the end of an axis) and linear along log Z.
"""

from __future__ import annotations

import numpy as np


def cubic(axis: np.ndarray, value: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Node indices and weights, shape (4, n). A node beyond the axis has weight 0."""
    n = len(axis)
    v = np.clip(value, axis[0], axis[-1])
    i = np.clip(np.searchsorted(axis, v, side="right") - 1, 0, n - 2)
    h = axis[i + 1] - axis[i]
    t = (v - axis[i]) / h
    below, above = i > 0, i < n - 2
    lo = np.where(below, (axis[i] - axis[np.maximum(i - 1, 0)]) / h, 1.0)
    hi = np.where(above, (axis[np.minimum(i + 2, n - 1)] - axis[i + 1]) / h, 1.0)
    k = t * (1.0 - t)
    a = np.where(below, np.where(above, k * (1.0 - t), k), 0.0)
    b = np.where(above, k - a, 0.0)
    w = np.stack([
        -a / (lo * (lo + 1.0)),
        1.0 - t + a / lo - b / (hi + 1.0),
        t - a / (lo + 1.0) + b / hi,
        -b / (hi * (hi + 1.0)),
    ])
    return np.clip(i + np.arange(-1, 3)[:, None], 0, n - 1), w


def linear(axis: np.ndarray, value: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    v = np.clip(value, axis[0], axis[-1])
    i = np.clip(np.searchsorted(axis, v, side="right") - 1, 0, len(axis) - 2)
    t = (v - axis[i]) / (axis[i + 1] - axis[i])
    return np.stack([i, i + 1]), np.stack([1.0 - t, t])


def interpolate_logf(grid, z_axis, nh_axis, met_axis, t_axis, z, log_nh, log_z, log_t) -> np.ndarray:
    """log10 f at 1-D arrays of points in `grid[z, nH, Z, T]`; points beyond an axis take its edge."""
    iz, wz = cubic(np.log1p(z_axis), np.log1p(np.clip(z, z_axis[0], z_axis[-1])))
    inh, wnh = cubic(np.asarray(nh_axis), log_nh)
    im, wm = linear(np.asarray(met_axis), log_z)
    it, wt = cubic(np.asarray(t_axis), log_t)
    out = np.zeros(np.shape(log_nh))
    for a in np.flatnonzero(wz.any(axis=1)):
        for b in range(4):
            for c in range(2):
                for d in range(4):
                    out += wz[a] * wnh[b] * wm[c] * wt[d] * grid[iz[a], inh[b], im[c], it[d]]
    return out
