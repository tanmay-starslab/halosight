"""The interpolation of the CLOUDY ion tables, as `InterpCoords4D` in `cgs-core/src/ionization.rs`.

log10 f is cubic along log nH and log T (two parabolas through three nodes each, mixed by distance; one
parabola at the end of an axis) and linear along log Z. Between redshift nodes it is cubic along
ln(1 + z) at constant ionisation parameter: each node is read at the density where its own UV background
gives the ratio Gamma_HI / nH of the gas.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

GAMMA_HI = Path(__file__).resolve().parents[1] / "crates" / "cgs-core" / "data" / "uvb_gamma_hi.tsv"


def log_gamma_hi(uvb: str, z) -> np.ndarray:
    """log10 Gamma_HI [1/s] of the background `uvb` ("fg11" or "fg20") for z <= 3."""
    names, *rows = [r.split("\t") for r in GAMMA_HI.read_text().splitlines() if not r.startswith("#")]
    t = dict(zip(names, np.array(rows, dtype=float).T))
    return np.interp(z, t["z"], t[uvb])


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


def interpolate_logf(grid, uvb, z_axis, nh_axis, met_axis, t_axis, z, log_nh, log_z, log_t) -> np.ndarray:
    """log10 f at 1-D arrays of points in `grid[z, nH, Z, T]`; points beyond an axis take its edge.

    Never above 0, as in the engine: next to a peak the cubic can pass f = 1 by a few hundredths of a dex.
    """
    z_axis, nh_axis = np.asarray(z_axis, dtype=float), np.asarray(nh_axis, dtype=float)
    z = np.clip(z, z_axis[0], z_axis[-1])
    iz, wz = cubic(np.log1p(z_axis), np.log1p(z))
    shift = np.where(wz != 0.0, log_gamma_hi(uvb, z_axis)[iz] - log_gamma_hi(uvb, z), 0.0)
    shift = np.where(np.isin(z, z_axis), 0.0, shift)
    inh, wnh = cubic(nh_axis, log_nh)
    im, wm = linear(np.asarray(met_axis), log_z)
    it, wt = cubic(np.asarray(t_axis), log_t)
    out = np.zeros(np.shape(log_nh))
    for a in np.flatnonzero(wz.any(axis=1)):
        for b in range(4):
            i_s, w_s = cubic(nh_axis, nh_axis[inh[b]] + shift[a])
            for c in np.flatnonzero(w_s.any(axis=1)):
                w = wz[a] * wnh[b] * w_s[c]
                for m, wmet in zip(im, wm):
                    for t, wtemp in zip(it, wt):
                        out += w * wmet * wtemp * grid[iz[a], i_s[c], m, t]
    return np.minimum(out, 0.0)
