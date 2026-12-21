#!/usr/bin/env python3
"""Upstream lenstronomy (Birrer & Amara 2018; Birrer et al. 2021) worker for HaloSight.

Modes:
  --mode run        Read a JSON strong-lensing request from stdin, run real upstream
                    ``lenstronomy`` (``LensModel``, ``LensCosmo``, ``LensEquationSolver``,
                    ``LightModel``, ``param_util``), and write the structured response JSON
                    to stdout.
  --mode status     Probe whether ``lenstronomy`` is importable and report version (no paths).
  --mode load-data  Parse an uploaded observed lens dataset (``.fits``, ``.hdf5``, ``.h5``,
                    ``.csv``, ``.dat``, ``.txt``, ``.json``) into observed multiple-image
                    astrometry/time-delays and/or a 2D observed image cutout.

All upstream print output is redirected to stderr so stdout remains strictly valid JSON.
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import io
import json
import math
import os
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

# Speed of light [m/s], Mpc [m], day [s], arcsec [rad]
C_M_S = 299_792_458.0
MPC_M = 3.085_677_581_491_367e22
SEC_PER_DAY = 86_400.0
ARCSEC_TO_RAD = math.pi / (180.0 * 3600.0)
G_SI = 6.674_30e-11
M_SUN_KG = 1.988_409_870_698_051e30


def _time_delay_days_per_mpc_arcsec2() -> float:
    return (MPC_M / C_M_S) * (ARCSEC_TO_RAD ** 2) / SEC_PER_DAY


def _finite_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _extract_zero_contour(field: np.ndarray, fov: float) -> List[Dict[str, float]]:
    """Extract zero-crossing contour points of a 2D scalar field on an N x N grid."""
    n = field.shape[0]
    step = (2.0 * fov) / float(n - 1)
    pts: List[Dict[str, float]] = []
    for iy in range(n - 1):
        y0 = -fov + iy * step
        for ix in range(n - 1):
            x0 = -fov + ix * step
            v00 = float(field[iy, ix])
            v10 = float(field[iy, ix + 1])
            v01 = float(field[iy + 1, ix])
            if (v00 <= 0.0 < v10) or (v00 > 0.0 >= v10):
                t = -v00 / (v10 - v00)
                if math.isfinite(t):
                    pts.append({"x": x0 + max(0.0, min(1.0, t)) * step, "y": y0})
            if (v00 <= 0.0 < v01) or (v00 > 0.0 >= v01):
                t = -v00 / (v01 - v00)
                if math.isfinite(t):
                    pts.append({"x": x0, "y": y0 + max(0.0, min(1.0, t)) * step})
    # Also check right and top boundary edges so contours touching the FOV edge are closed
    for iy in range(n - 1):
        y0 = -fov + iy * step
        v0 = float(field[iy, n - 1])
        v1 = float(field[iy + 1, n - 1])
        if (v0 <= 0.0 < v1) or (v0 > 0.0 >= v1):
            t = -v0 / (v1 - v0)
            if math.isfinite(t):
                pts.append({"x": fov, "y": y0 + max(0.0, min(1.0, t)) * step})
    for ix in range(n - 1):
        x0 = -fov + ix * step
        v0 = float(field[n - 1, ix])
        v1 = float(field[n - 1, ix + 1])
        if (v0 <= 0.0 < v1) or (v0 > 0.0 >= v1):
            t = -v0 / (v1 - v0)
            if math.isfinite(t):
                pts.append({"x": x0 + max(0.0, min(1.0, t)) * step, "y": fov})
    return pts


def _compute_radial_cut_and_caustic(
    lens_model: Any,
    kwargs_lens: List[Dict[str, Any]],
    theta_e: float,
    lambda_r_grid: np.ndarray,
    fov: float,
    n_angles: int = 96,
) -> Tuple[List[Dict[str, float]], List[Dict[str, float]]]:
    """Compute grid-parity-independent SIE radial cut & pseudo-caustic.

    For a singular SIE, lambda_r > 0 everywhere outside r = 0, so a coarse even grid
    never crosses lambda_r = 0. Evaluating the deflection on an infinitesimal ring
    r = eps around the lens center gives the exact singular radial cut (critical point
    ring) and radial pseudo-caustic beta_cut(phi) = -alpha(eps cos phi, eps sin phi).
    Any smooth lambda_r = 0 crossings (e.g. from an NFW perturber) are also included.
    """
    eps = max(1e-4 * theta_e, 1e-5)
    phi = np.linspace(0.0, 2.0 * math.pi, n_angles, endpoint=False)
    rx = eps * np.cos(phi)
    ry = eps * np.sin(phi)
    ax, ay = lens_model.alpha(rx, ry, kwargs_lens)
    bx = rx - np.asarray(ax, dtype=float)
    by = ry - np.asarray(ay, dtype=float)

    radial_critical = [
        {"x": float(x), "y": float(y)}
        for x, y in zip(rx, ry)
        if math.isfinite(float(x)) and math.isfinite(float(y))
    ]
    radial_caustic = [
        {"x": float(x), "y": float(y)}
        for x, y in zip(bx, by)
        if math.isfinite(float(x)) and math.isfinite(float(y))
    ]

    # Append any smooth radial critical curve away from the SIE core
    smooth_crit = _extract_zero_contour(lambda_r_grid, fov)
    if smooth_crit:
        sx = np.array([p["x"] for p in smooth_crit], dtype=float)
        sy = np.array([p["y"] for p in smooth_crit], dtype=float)
        mask = np.hypot(sx, sy) > max(2.0 * fov / float(lambda_r_grid.shape[0]), 0.05)
        if np.any(mask):
            sx_m, sy_m = sx[mask], sy[mask]
            sbx, sby = lens_model.ray_shooting(sx_m, sy_m, kwargs_lens)
            for x, y in zip(sx_m, sy_m):
                if math.isfinite(float(x)) and math.isfinite(float(y)):
                    radial_critical.append({"x": float(x), "y": float(y)})
            for x, y in zip(np.asarray(sbx, dtype=float), np.asarray(sby, dtype=float)):
                if math.isfinite(float(x)) and math.isfinite(float(y)):
                    radial_caustic.append({"x": float(x), "y": float(y)})

    return radial_critical, radial_caustic


def _compute_sersic_unlensed_flux(
    source_model: Any,
    kwargs_source: List[Dict[str, Any]],
    source_x: float,
    source_y: float,
    source_r_eff: float,
    fov: float,
    pixel_area: float,
) -> float:
    """Compute unlensed Sersic total flux on a fine source-centered sub-grid.

    Using a source-centered sub-grid scaled to R_eff avoids sub-pixel sampling bias
    when R_eff is smaller than the main image-plane pixel scale.
    """
    half_win = min(fov, max(6.0 * source_r_eff, 0.5))
    sub_n = 65
    sub_axis = np.linspace(-half_win, half_win, sub_n)
    sub_step = (2.0 * half_win) / float(sub_n - 1)
    sxx, syy = np.meshgrid(source_x + sub_axis, source_y + sub_axis)
    sb = np.asarray(
        source_model.surface_brightness(sxx.ravel(), syy.ravel(), kwargs_source),
        dtype=float,
    )
    sb = np.where(np.isfinite(sb) & (sb > 0.0), sb, 0.0)
    # Integral of I(beta) d^2beta divided by main-grid pixel_area gives the equivalent
    # discrete pixel sum on the main grid, independent of sub-pixel centering.
    return float(np.sum(sb)) * (sub_step * sub_step) / max(pixel_area, 1e-12)


def _compare_observed_data(
    images: List[Dict[str, Any]],
    lensed_image: np.ndarray,
    observed_images: Optional[List[Dict[str, Any]]],
    observed_cutout: Optional[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    """Compute astrometric, time-delay, and/or 2D cutout residuals against uploaded data."""
    if not observed_images and not observed_cutout:
        return None

    out: Dict[str, Any] = {
        "n_observed_images": 0,
        "matched_images": 0,
        "astrometric_rms_arcsec": None,
        "time_delay_rms_days": None,
        "cutout_rms_residual": None,
        "cutout_chi2_reduced": None,
        "source_name": None,
    }

    if observed_images:
        out["n_observed_images"] = len(observed_images)
        if images:
            pos_sq_errs: List[float] = []
            dt_sq_errs: List[float] = []
            for obs in observed_images:
                ox = float(obs["x_arcsec"])
                oy = float(obs["y_arcsec"])
                nearest = min(
                    images,
                    key=lambda im: (im["x_arcsec"] - ox) ** 2 + (im["y_arcsec"] - oy) ** 2,
                )
                d2 = (nearest["x_arcsec"] - ox) ** 2 + (nearest["y_arcsec"] - oy) ** 2
                pos_sq_errs.append(d2)
                if obs.get("time_delay_days") is not None and math.isfinite(float(obs["time_delay_days"])):
                    dt_sq_errs.append((nearest["time_delay_days"] - float(obs["time_delay_days"])) ** 2)
            out["matched_images"] = len(pos_sq_errs)
            if pos_sq_errs:
                out["astrometric_rms_arcsec"] = float(math.sqrt(sum(pos_sq_errs) / len(pos_sq_errs)))
            if dt_sq_errs:
                out["time_delay_rms_days"] = float(math.sqrt(sum(dt_sq_errs) / len(dt_sq_errs)))

    if observed_cutout and observed_cutout.get("pixels"):
        out["source_name"] = observed_cutout.get("name")
        obs_arr = np.asarray(observed_cutout["pixels"], dtype=float)
        obs_n = int(observed_cutout.get("grid_size", int(round(math.sqrt(len(obs_arr))))))
        if obs_n >= 4 and obs_n * obs_n == obs_arr.size:
            obs_2d = obs_arr.reshape((obs_n, obs_n))
            # Resample observed cutout onto model grid via bilinear interpolation if shapes differ
            mod_n = lensed_image.shape[0]
            if obs_n != mod_n:
                coords = np.linspace(0.0, obs_n - 1, mod_n)
                yi = np.floor(coords).astype(int)
                xi = np.floor(coords).astype(int)
                yi1 = np.minimum(yi + 1, obs_n - 1)
                xi1 = np.minimum(xi + 1, obs_n - 1)
                wy = (coords - yi)[:, None]
                wx = (coords - xi)[None, :]
                obs_2d = (
                    obs_2d[np.ix_(yi, xi)] * (1.0 - wy) * (1.0 - wx)
                    + obs_2d[np.ix_(yi, xi1)] * (1.0 - wy) * wx
                    + obs_2d[np.ix_(yi1, xi)] * wy * (1.0 - wx)
                    + obs_2d[np.ix_(yi1, xi1)] * wy * wx
                )
            peak = float(np.nanmax(np.abs(obs_2d)))
            if math.isfinite(peak) and peak > 0.0:
                obs_norm = np.where(np.isfinite(obs_2d), obs_2d / peak, 0.0)
                diff = obs_norm - lensed_image
                rms = float(np.sqrt(np.mean(diff * diff)))
                out["cutout_rms_residual"] = rms
                # Estimate sky noise from outer border pixels for reduced chi2
                border = np.concatenate([obs_norm[0, :], obs_norm[-1, :], obs_norm[:, 0], obs_norm[:, -1]])
                sigma = max(float(np.std(border)), 0.02)
                out["cutout_chi2_reduced"] = float(np.mean((diff / sigma) ** 2))

    return out


def run_upstream_lenstronomy(payload: Dict[str, Any]) -> Dict[str, Any]:
    t0 = time.perf_counter()

    with contextlib.redirect_stdout(sys.stderr):
        try:
            import lenstronomy as ls_pkg
            from astropy.cosmology import FlatLambdaCDM
            from lenstronomy.Cosmo.lens_cosmo import LensCosmo
            from lenstronomy.LensModel.lens_model import LensModel
            from lenstronomy.LensModel.Solver.lens_equation_solver import LensEquationSolver
            from lenstronomy.LightModel.light_model import LightModel
            import lenstronomy.Util.param_util as param_util
        except Exception as exc:
            raise RuntimeError(f"lenstronomy package is not importable: {exc}") from exc

        ls_version = str(getattr(ls_pkg, "__version__", "unknown"))

        z_lens = float(payload["z_lens"])
        z_source = float(payload["z_source"])
        h0 = float(payload["h0_kms_mpc"])
        omega_m = float(payload["omega_m"])
        theta_e = float(payload["theta_e_arcsec"])
        q = float(payload["axis_ratio_q"])
        lens_pa_deg = float(payload["lens_pa_deg"])
        gamma_ext = float(payload["gamma_ext"])
        gamma_ext_pa_deg = float(payload["gamma_ext_pa_deg"])
        subhalo_enabled = bool(payload.get("subhalo_enabled", False))
        subhalo_log10_m200 = float(payload.get("subhalo_log10_m200", 9.2))
        subhalo_c200 = float(payload.get("subhalo_c200", 18.0))
        subhalo_x = float(payload.get("subhalo_x_arcsec", 1.15))
        subhalo_y = float(payload.get("subhalo_y_arcsec", 0.75))
        source_x = float(payload["source_x_arcsec"])
        source_y = float(payload["source_y_arcsec"])
        source_r_eff = float(payload["source_r_eff_arcsec"])
        source_sersic_n = float(payload["source_sersic_n"])
        source_q = float(payload["source_axis_ratio"])
        source_pa_deg = float(payload["source_pa_deg"])
        fov = float(payload["fov_half_arcsec"])
        grid_size = int(payload["grid_size"])

        cosmo = FlatLambdaCDM(H0=h0, Om0=omega_m)
        lens_cosmo = LensCosmo(z_lens=z_lens, z_source=z_source, cosmo=cosmo)

        d_l_mpc = _finite_float(cosmo.angular_diameter_distance(z_lens).value, 0.0)
        d_s_mpc = _finite_float(cosmo.angular_diameter_distance(z_source).value, 0.0)
        d_ls_mpc = _finite_float(cosmo.angular_diameter_distance_z1z2(z_lens, z_source).value, 0.0)
        d_dt_mpc = _finite_float(lens_cosmo.ddt, 0.0)
        # lens_cosmo.sigma_crit is in M_sun / Mpc^2 -> convert to M_sun / kpc^2
        sigma_crit_msun_kpc2 = _finite_float(float(lens_cosmo.sigma_crit) / 1.0e6, 0.0)
        r_einstein_kpc = _finite_float(d_l_mpc * 1.0e3 * (theta_e * ARCSEC_TO_RAD), 0.0)
        m_einstein_msun = _finite_float(math.pi * (r_einstein_kpc ** 2) * sigma_crit_msun_kpc2, 0.0)
        sigma_v_kms = _finite_float(
            math.sqrt(
                max(0.0, theta_e * ARCSEC_TO_RAD * (C_M_S ** 2) * d_s_mpc / (4.0 * math.pi * max(d_ls_mpc, 1e-12)))
            )
            / 1.0e3,
            0.0,
        )

        # NFW subhalo parameters via upstream LensCosmo
        m200_msun = 10.0 ** max(-30.0, min(30.0, subhalo_log10_m200))
        subhalo_rs_arcsec_raw, subhalo_alpha_rs_raw = lens_cosmo.nfw_physical2angle(M=m200_msun, c=subhalo_c200)
        subhalo_rs_arcsec = _finite_float(subhalo_rs_arcsec_raw, 0.0)
        subhalo_alpha_rs = _finite_float(subhalo_alpha_rs_raw, 0.0)
        denom_ks = 4.0 * max(subhalo_rs_arcsec, 1e-12) * (1.0 - math.log(2.0))
        subhalo_kappa_s = _finite_float(subhalo_alpha_rs / denom_ks if abs(denom_ks) > 1e-15 else 0.0, 0.0)

        e1, e2 = param_util.phi_q2_ellipticity(phi=math.radians(lens_pa_deg), q=q)
        g1, g2 = param_util.shear_polar2cartesian(phi=math.radians(gamma_ext_pa_deg), gamma=gamma_ext)

        lens_model_list = ["SIE", "SHEAR"]
        kwargs_lens: List[Dict[str, Any]] = [
            {"theta_E": theta_e, "e1": float(e1), "e2": float(e2), "center_x": 0.0, "center_y": 0.0},
            {"gamma1": float(g1), "gamma2": float(g2), "ra_0": 0.0, "dec_0": 0.0},
        ]
        if subhalo_enabled:
            lens_model_list.append("NFW")
            kwargs_lens.append(
                {
                    "Rs": subhalo_rs_arcsec,
                    "alpha_Rs": subhalo_alpha_rs,
                    "center_x": subhalo_x,
                    "center_y": subhalo_y,
                }
            )

        lens_model = LensModel(
            lens_model_list=lens_model_list,
            z_lens=z_lens,
            z_source=z_source,
            cosmo=cosmo,
        )

        # 2D image-plane grids (row-major: y from -fov to +fov, x from -fov to +fov)
        step = (2.0 * fov) / float(grid_size - 1)
        axis = np.linspace(-fov, fov, grid_size)
        xx, yy = np.meshgrid(axis, axis)
        xx_flat = xx.ravel()
        yy_flat = yy.ravel()

        bx_flat, by_flat = lens_model.ray_shooting(xx_flat, yy_flat, kwargs_lens)
        se1, se2 = param_util.phi_q2_ellipticity(phi=math.radians(source_pa_deg), q=source_q)
        source_model = LightModel(["SERSIC_ELLIPSE"])
        kwargs_source = [
            {
                "amp": 1.0,
                "R_sersic": source_r_eff,
                "n_sersic": source_sersic_n,
                "e1": float(se1),
                "e2": float(se2),
                "center_x": source_x,
                "center_y": source_y,
            }
        ]
        sb_lensed = np.asarray(source_model.surface_brightness(bx_flat, by_flat, kwargs_source), dtype=float)
        sb_lensed = np.where(np.isfinite(sb_lensed) & (sb_lensed > 0.0), sb_lensed, 0.0)
        lensed_flux_sum = float(np.sum(sb_lensed))
        max_sb = float(np.max(sb_lensed)) if sb_lensed.size > 0 else 0.0
        lensed_norm = sb_lensed / max(max_sb, 1e-12)

        unlensed_flux_sum = _compute_sersic_unlensed_flux(
            source_model, kwargs_source, source_x, source_y, source_r_eff, fov, step * step
        )

        kappa_flat = np.asarray(lens_model.kappa(xx_flat, yy_flat, kwargs_lens), dtype=float)
        kappa_flat = np.where(np.isfinite(kappa_flat), kappa_flat, 0.0)
        peak_convergence = float(np.max(kappa_flat)) if kappa_flat.size > 0 else 0.0
        convergence_map = np.minimum(kappa_flat, 15.0)

        g1_flat, g2_flat = lens_model.gamma(xx_flat, yy_flat, kwargs_lens)
        g1_flat = np.asarray(g1_flat, dtype=float)
        g2_flat = np.asarray(g2_flat, dtype=float)
        g_mag = np.hypot(g1_flat, g2_flat)
        one_minus_k = 1.0 - kappa_flat
        lambda_t_grid = (one_minus_k - g_mag).reshape((grid_size, grid_size))
        lambda_r_grid = (one_minus_k + g_mag).reshape((grid_size, grid_size))

        mag_flat = np.asarray(lens_model.magnification(xx_flat, yy_flat, kwargs_lens), dtype=float)
        mag_flat = np.where(np.isfinite(mag_flat), np.clip(mag_flat, -100.0, 100.0), 100.0)

        tau_flat = np.asarray(
            lens_model.fermat_potential(xx_flat, yy_flat, kwargs_lens, x_source=source_x, y_source=source_y),
            dtype=float,
        )
        tau_flat = np.where(np.isfinite(tau_flat), tau_flat, 0.0)
        tau_min = float(np.min(tau_flat)) if tau_flat.size > 0 else 0.0
        fermat_potential_map = np.maximum(tau_flat - tau_min, 0.0)

        ax_flat, ay_flat = lens_model.alpha(xx_flat, yy_flat, kwargs_lens)
        deflection_mag_map = np.hypot(np.asarray(ax_flat, dtype=float), np.asarray(ay_flat, dtype=float))
        deflection_mag_map = np.where(np.isfinite(deflection_mag_map), deflection_mag_map, 0.0)

        # Tangential critical curve & caustic
        tangential_critical = _extract_zero_contour(lambda_t_grid, fov)
        if tangential_critical:
            tcx = np.array([p["x"] for p in tangential_critical], dtype=float)
            tcy = np.array([p["y"] for p in tangential_critical], dtype=float)
            tbx, tby = lens_model.ray_shooting(tcx, tcy, kwargs_lens)
            tangential_caustic = [
                {"x": float(x), "y": float(y)}
                for x, y in zip(np.asarray(tbx, dtype=float), np.asarray(tby, dtype=float))
                if math.isfinite(float(x)) and math.isfinite(float(y))
            ]
        else:
            tangential_caustic = []

        # Radial cut / pseudo-caustic (grid-parity-independent)
        radial_critical, radial_caustic = _compute_radial_cut_and_caustic(
            lens_model, kwargs_lens, theta_e, lambda_r_grid, fov
        )

        # Solve multiple images using upstream LensEquationSolver with adaptive window
        solver = LensEquationSolver(lens_model)
        src_r = math.hypot(source_x, source_y)
        inner_win = max(5.0 * theta_e, 2.0 * src_r + 3.0 * theta_e)
        outer_win = max(2.0 * fov, 4.8 * theta_e)
        min_dist = max(0.01, min(0.05, theta_e * 0.12))

        x_img, y_img = solver.image_position_from_source(
            source_x,
            source_y,
            kwargs_lens,
            min_distance=min_dist,
            search_window=inner_win,
        )
        x_list = list(np.atleast_1d(np.asarray(x_img, dtype=float)))
        y_list = list(np.atleast_1d(np.asarray(y_img, dtype=float)))

        # If outer window is larger, also search outer window and deduplicate
        if outer_win > inner_win * 1.15:
            x_out, y_out = solver.image_position_from_source(
                source_x,
                source_y,
                kwargs_lens,
                min_distance=max(min_dist, outer_win / 120.0),
                search_window=outer_win,
            )
            for xo, yo in zip(
                np.atleast_1d(np.asarray(x_out, dtype=float)),
                np.atleast_1d(np.asarray(y_out, dtype=float)),
            ):
                if all(math.hypot(xo - xi, yo - yi) > 1e-2 for xi, yi in zip(x_list, y_list)):
                    x_list.append(float(xo))
                    y_list.append(float(yo))

        images: List[Dict[str, Any]] = []
        if x_list:
            x_arr = np.array(x_list, dtype=float)
            y_arr = np.array(y_list, dtype=float)
            k_arr = np.atleast_1d(np.asarray(lens_model.kappa(x_arr, y_arr, kwargs_lens), dtype=float))
            g1_arr, g2_arr = lens_model.gamma(x_arr, y_arr, kwargs_lens)
            g_arr = np.hypot(np.atleast_1d(np.asarray(g1_arr, dtype=float)), np.atleast_1d(np.asarray(g2_arr, dtype=float)))
            mu_arr = np.atleast_1d(np.asarray(lens_model.magnification(x_arr, y_arr, kwargs_lens), dtype=float))
            tau_arr = np.atleast_1d(
                np.asarray(
                    lens_model.fermat_potential(x_arr, y_arr, kwargs_lens, x_source=source_x, y_source=source_y),
                    dtype=float,
                )
            )
            t_days_arr = np.atleast_1d(np.asarray(lens_model.arrival_time(x_arr, y_arr, kwargs_lens), dtype=float))
            bx_chk, by_chk = lens_model.ray_shooting(x_arr, y_arr, kwargs_lens)
            res_arr = np.hypot(
                np.atleast_1d(np.asarray(bx_chk, dtype=float)) - source_x,
                np.atleast_1d(np.asarray(by_chk, dtype=float)) - source_y,
            )

            # Filter out any spurious central core artifacts or poor residuals
            valid_indices = [
                i
                for i in range(len(x_arr))
                if math.isfinite(tau_arr[i])
                and math.isfinite(mu_arr[i])
                and res_arr[i] < 1e-3
                and math.hypot(x_arr[i], y_arr[i]) > 1e-3
            ]
            # Sort by arrival time ascending (earliest arriving image = A)
            valid_indices.sort(key=lambda i: float(t_days_arr[i]))
            if valid_indices:
                t0_days = float(t_days_arr[valid_indices[0]])
                tau0 = float(tau_arr[valid_indices[0]])
                first_abs_mu = max(abs(float(mu_arr[valid_indices[0]])), 1e-9)
                labels = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                for rank, idx in enumerate(valid_indices):
                    mu_val = float(mu_arr[idx])
                    k_val = float(k_arr[idx])
                    g_val = float(g_arr[idx])
                    det_val = (1.0 - k_val) ** 2 - g_val ** 2
                    if det_val < 0.0:
                        parity = "saddle"
                    elif 1.0 - k_val > 0.0:
                        parity = "minimum"
                    else:
                        parity = "maximum"
                    images.append(
                        {
                            "label": labels[rank] if rank < len(labels) else f"I{rank + 1}",
                            "x_arcsec": float(x_arr[idx]),
                            "y_arcsec": float(y_arr[idx]),
                            "radius_arcsec": float(math.hypot(x_arr[idx], y_arr[idx])),
                            "kappa": k_val,
                            "gamma": g_val,
                            "magnification": mu_val,
                            "abs_magnification": abs(mu_val),
                            "flux_ratio_vs_first": abs(mu_val) / first_abs_mu,
                            "parity": parity,
                            "fermat_potential_arcsec2": float(tau_arr[idx]),
                            "delta_fermat_arcsec2": max(0.0, float(tau_arr[idx]) - tau0),
                            "time_delay_days": max(0.0, float(t_days_arr[idx]) - t0_days),
                            "residual_arcsec": float(res_arr[idx]),
                        }
                    )

        num_images = len(images)
        total_magnification = float(sum(im["abs_magnification"] for im in images))
        max_fermat_diff = float(images[-1]["delta_fermat_arcsec2"]) if images else 0.0
        second_fermat_diff = float(images[1]["delta_fermat_arcsec2"]) if len(images) > 1 else 0.0
        max_time_delay_days = float(images[-1]["time_delay_days"]) if images else 0.0

        if num_images >= 4:
            if src_r < 0.06 * theta_e:
                image_configuration = "Einstein Cross / Ring Quad"
            else:
                image_configuration = "Quadruple Image (Cusp / Fold)"
        elif num_images == 3:
            image_configuration = "Triple Image (Perturbed)"
        elif num_images == 2:
            image_configuration = "Double Image"
        elif num_images == 1:
            image_configuration = "Single Magnified Image"
        else:
            image_configuration = "Weakly Lensed"

        dt_unit = _time_delay_days_per_mpc_arcsec2()
        h0_delay_curve = []
        for i in range(16):
            h0_val = 55.0 + 2.0 * i
            d_dt = d_dt_mpc * (h0 / h0_val)
            h0_delay_curve.append(
                {
                    "h0_kms_mpc": h0_val,
                    "d_dt_mpc": d_dt,
                    "max_delay_days": max_fermat_diff * d_dt * dt_unit,
                    "second_delay_days": second_fermat_diff * d_dt * dt_unit,
                }
            )

        if unlensed_flux_sum > 1e-12:
            source_flux_magnification = max(0.1, min(200.0, lensed_flux_sum / unlensed_flux_sum))
        else:
            source_flux_magnification = max(total_magnification, 1.0)

        observed_comparison = _compare_observed_data(
            images,
            lensed_norm.reshape((grid_size, grid_size)),
            payload.get("observed_images"),
            payload.get("observed_cutout"),
        )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "engine_mode": "upstream",
        "engine_used": "upstream",
        "engine_label": f"lenstronomy {ls_version} (Upstream)",
        "upstream_version": ls_version,
        "fallback_reason": None,
        "grid_size": grid_size,
        "fov_half_arcsec": fov,
        "pixel_scale_arcsec": step,
        "cosmology": {
            "z_lens": z_lens,
            "z_source": z_source,
            "h0_kms_mpc": h0,
            "omega_m": omega_m,
            "d_l_mpc": d_l_mpc,
            "d_s_mpc": d_s_mpc,
            "d_ls_mpc": d_ls_mpc,
            "d_dt_mpc": d_dt_mpc,
            "sigma_crit_msun_kpc2": sigma_crit_msun_kpc2,
            "r_einstein_kpc": r_einstein_kpc,
            "m_einstein_msun": m_einstein_msun,
            "sigma_v_kms": sigma_v_kms,
            "subhalo_rs_arcsec": subhalo_rs_arcsec,
            "subhalo_kappa_s": subhalo_kappa_s,
        },
        "summary": {
            "image_configuration": image_configuration,
            "num_images": num_images,
            "total_magnification": total_magnification,
            "max_time_delay_days": max_time_delay_days,
            "max_fermat_diff_arcsec2": max_fermat_diff,
            "e1_ellipticity": float(e1),
            "e2_ellipticity": float(e2),
            "gamma1_ext": float(g1),
            "gamma2_ext": float(g2),
            "peak_convergence": peak_convergence,
            "source_flux_magnification": source_flux_magnification,
        },
        "images": images,
        "tangential_critical": tangential_critical,
        "radial_critical": radial_critical,
        "tangential_caustic": tangential_caustic,
        "radial_caustic": radial_caustic,
        "h0_delay_curve": h0_delay_curve,
        "lensed_image": [float(v) for v in lensed_norm],
        "convergence_map": [float(v) for v in convergence_map],
        "magnification_map": [float(v) for v in mag_flat],
        "fermat_potential_map": [float(v) for v in fermat_potential_map],
        "deflection_mag_map": [float(v) for v in deflection_mag_map],
        "observed_comparison": observed_comparison,
        "elapsed_ms": elapsed_ms,
    }


def _downsample_2d_to_grid(img2d: np.ndarray, target_n: int = 64) -> List[float]:
    arr = np.asarray(img2d, dtype=float)
    if arr.ndim > 2:
        arr = arr[0]
    if arr.ndim != 2 or arr.shape[0] < 2 or arr.shape[1] < 2:
        raise ValueError("Expected a 2D image array with shape >= (2, 2)")
    # Center-crop to square
    h, w = arr.shape
    side = min(h, w)
    y0 = (h - side) // 2
    x0 = (w - side) // 2
    sq = arr[y0 : y0 + side, x0 : x0 + side]
    coords = np.linspace(0.0, side - 1, target_n)
    yi = np.floor(coords).astype(int)
    xi = np.floor(coords).astype(int)
    yi1 = np.minimum(yi + 1, side - 1)
    xi1 = np.minimum(xi + 1, side - 1)
    wy = (coords - yi)[:, None]
    wx = (coords - xi)[None, :]
    resampled = (
        sq[np.ix_(yi, xi)] * (1.0 - wy) * (1.0 - wx)
        + sq[np.ix_(yi, xi1)] * (1.0 - wy) * wx
        + sq[np.ix_(yi1, xi)] * wy * (1.0 - wx)
        + sq[np.ix_(yi1, xi1)] * wy * wx
    )
    resampled = np.where(np.isfinite(resampled), resampled, 0.0)
    return [float(v) for v in resampled.ravel()]


def load_observed_data(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Parse uploaded .fits/.hdf5/.h5/.csv/.dat/.json observed lens data."""
    filename = str(payload.get("filename", "upload.dat")).strip() or "upload.dat"
    ext = os.path.splitext(filename.lower())[1]
    raw_b64 = payload.get("content_base64")
    if not isinstance(raw_b64, str) or not raw_b64:
        raise ValueError("Missing content_base64 in upload payload")
    raw_bytes = base64.b64decode(raw_b64)
    target_grid = max(32, min(96, int(payload.get("grid_size", 64))))

    if ext in (".fits", ".fit"):
        with contextlib.redirect_stdout(sys.stderr):
            from astropy.io import fits  # type: ignore

            with fits.open(io.BytesIO(raw_bytes)) as hdul:
                # Prefer first 2D image HDU; otherwise check binary table for x_arcsec/y_arcsec
                for hdu in hdul:
                    if hdu.data is not None and getattr(hdu.data, "ndim", 0) >= 2:
                        pixels = _downsample_2d_to_grid(np.asarray(hdu.data, dtype=float), target_grid)
                        pixscale = None
                        hdr = hdu.header
                        for key in ("PIXSCALE", "CDELT2", "CD2_2"):
                            if key in hdr:
                                val = abs(float(hdr[key]))
                                if key in ("CDELT2", "CD2_2"):
                                    val *= 3600.0
                                if math.isfinite(val) and val > 0:
                                    pixscale = val
                                    break
                        fov_half = (
                            0.5 * pixscale * min(hdu.data.shape[-2], hdu.data.shape[-1])
                            if pixscale
                            else None
                        )
                        return {
                            "kind": "cutout",
                            "filename": filename,
                            "format": "fits",
                            "observed_cutout": {
                                "name": filename,
                                "grid_size": target_grid,
                                "fov_half_arcsec": fov_half,
                                "pixels": pixels,
                            },
                            "observed_images": [],
                        }
                raise ValueError("FITS file contains no 2D image HDU")

    if ext in (".hdf5", ".h5"):
        with contextlib.redirect_stdout(sys.stderr):
            import h5py  # type: ignore

            with tempfile.NamedTemporaryFile(suffix=ext, delete=True) as tmp:
                tmp.write(raw_bytes)
                tmp.flush()
                with h5py.File(tmp.name, "r") as hf:
                    found_arr: Optional[np.ndarray] = None

                    def _visit(_name: str, obj: Any) -> None:
                        nonlocal found_arr
                        if found_arr is None and isinstance(obj, h5py.Dataset) and obj.ndim >= 2:
                            found_arr = np.asarray(obj[()], dtype=float)

                    hf.visititems(_visit)
                    if found_arr is None:
                        raise ValueError("HDF5 file contains no 2D image dataset")
                    pixels = _downsample_2d_to_grid(found_arr, target_grid)
                    return {
                        "kind": "cutout",
                        "filename": filename,
                        "format": "hdf5",
                        "observed_cutout": {
                            "name": filename,
                            "grid_size": target_grid,
                            "fov_half_arcsec": None,
                            "pixels": pixels,
                        },
                        "observed_images": [],
                    }

    if ext == ".json":
        obj = json.loads(raw_bytes.decode("utf-8"))
        if isinstance(obj, dict) and isinstance(obj.get("images"), list):
            imgs = obj["images"]
        elif isinstance(obj, list):
            imgs = obj
        else:
            raise ValueError("JSON must be an array of observed images or an object with an 'images' array")
        parsed_imgs = []
        for idx, row in enumerate(imgs):
            if not isinstance(row, dict):
                raise ValueError(f"Observed image entry at index {idx} must be a JSON object")
            x = float(row.get("x_arcsec", row.get("x", row.get("ra"))))
            y = float(row.get("y_arcsec", row.get("y", row.get("dec"))))
            if not (math.isfinite(x) and math.isfinite(y)):
                raise ValueError("Observed image coordinates must be finite")
            item: Dict[str, Any] = {
                "label": str(row.get("label", chr(65 + (idx % 26)))),
                "x_arcsec": x,
                "y_arcsec": y,
            }
            if row.get("flux_ratio") is not None:
                fr = float(row["flux_ratio"])
                if math.isfinite(fr):
                    item["flux_ratio"] = fr
            if row.get("time_delay_days") is not None:
                td = float(row["time_delay_days"])
                if math.isfinite(td):
                    item["time_delay_days"] = td
            parsed_imgs.append(item)
        if not parsed_imgs:
            raise ValueError("No observed image entries found in JSON")
        return {
            "kind": "positions",
            "filename": filename,
            "format": "json",
            "observed_cutout": None,
            "observed_images": parsed_imgs,
        }

    # .csv / .dat / .txt
    text = raw_bytes.decode("utf-8", errors="replace")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if not lines:
        raise ValueError("Uploaded table is empty")
    parsed_imgs = []
    delimiter = "," if "," in lines[0] else None
    for idx, line in enumerate(lines):
        cols = [c.strip() for c in (line.split(delimiter) if delimiter else line.split())]
        if len(cols) < 2:
            continue
        # Detect header row
        try:
            x = float(cols[0])
            y = float(cols[1])
            label = chr(65 + (len(parsed_imgs) % 26))
            rest = cols[2:]
        except ValueError:
            if len(cols) >= 3:
                try:
                    x = float(cols[1])
                    y = float(cols[2])
                    label = cols[0]
                    rest = cols[3:]
                except ValueError:
                    if idx == 0:
                        continue
                    continue
            else:
                if idx == 0:
                    continue
                continue
        if not (math.isfinite(x) and math.isfinite(y)):
            continue
        item = {"label": label, "x_arcsec": x, "y_arcsec": y}
        if len(rest) >= 1:
            try:
                fr = float(rest[0])
                if math.isfinite(fr):
                    item["flux_ratio"] = fr
            except ValueError:
                pass
        if len(rest) >= 2:
            try:
                td = float(rest[1])
                if math.isfinite(td):
                    item["time_delay_days"] = td
            except ValueError:
                pass
        parsed_imgs.append(item)
    if not parsed_imgs:
        raise ValueError("No valid (x_arcsec, y_arcsec) rows parsed from table")
    return {
        "kind": "positions",
        "filename": filename,
        "format": ext.lstrip(".") or "csv",
        "observed_cutout": None,
        "observed_images": parsed_imgs,
    }


def probe_status() -> Dict[str, Any]:
    try:
        with contextlib.redirect_stdout(sys.stderr):
            import lenstronomy as ls_pkg
        ver = str(getattr(ls_pkg, "__version__", "installed"))
        return {"installed": True, "version": ver}
    except Exception:
        return {"installed": False, "version": None}


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        err = {"ok": False, "error": message, "error_code": "ArgumentError"}
        sys.stdout.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        sys.stdout.flush()
        sys.stderr.write(f"{self.prog}: error: {message}\n")
        raise SystemExit(2)


def main() -> int:
    parser = _JsonArgumentParser(description="HaloSight upstream lenstronomy worker")
    parser.add_argument("--mode", choices=["run", "status", "load-data"], default="run")
    args = parser.parse_args()

    real_stdout = sys.stdout
    try:
        with contextlib.redirect_stdout(sys.stderr):
            if args.mode == "status":
                res = probe_status()
            else:
                raw = sys.stdin.read()
                payload = json.loads(raw, parse_constant=_reject_non_finite) if raw.strip() else {}
                if not isinstance(payload, dict):
                    raise ValueError("Input JSON must be an object")
                if args.mode == "load-data":
                    res = load_observed_data(payload)
                else:
                    res = run_upstream_lenstronomy(payload)
        real_stdout.write(json.dumps(_sanitize_json(res), allow_nan=False) + "\n")
        real_stdout.flush()
        return 0
    except Exception as exc:
        err = {"ok": False, "error": str(exc), "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        real_stdout.flush()
        sys.stderr.write(f"upstream_lenstronomy_worker error: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
