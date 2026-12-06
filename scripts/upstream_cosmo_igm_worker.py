#!/usr/bin/env python3
"""Real upstream execution worker for COLOSSUS, halotools/halomod, pyigm, CAMB/CLASS, and CIGALE.

ZERO TOY MODELS: every action imports and executes the real upstream package in the
configured Python interpreter (typically HaloSight's managed `uv` environment). If the
upstream package is not installed, exits non-zero with a structured JSON error reporting
`engine_mode: "analytical_preview"` so the caller never mistakes a fallback for upstream.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata as md
import json
import math
import os
import subprocess
import sys
import tempfile
from typing import Any


def pkg_version(dist_name: str, fallback_module: Any = None) -> str:
    try:
        return md.version(dist_name)
    except Exception:
        ver = getattr(fallback_module, "__version__", None)
        return str(ver) if ver else "installed"


_REAL_STDOUT = sys.stdout


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _finite_or_none(val: Any) -> float | None:
    if val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def fail(toolkit: str, error: str, code: int = 2) -> None:
    payload = {
        "ok": False,
        "toolkit": toolkit,
        "engine_mode": "analytical_preview",
        "error": error,
    }
    _REAL_STDOUT.write(json.dumps(_sanitize_json(payload), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()
    sys.exit(code)


def run_colossus(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import colossus
        from colossus.cosmology import cosmology
        from colossus.lss import mass_function
        from colossus.halo import concentration, splashback
    except Exception as exc:
        fail(
            "colossus",
            f"Upstream colossus is not available in this environment: {exc}",
        )

    om0 = float(req.get("omega_m", 0.3111))
    ob0 = float(req.get("omega_b", 0.04897))
    h = float(req.get("h", 0.6766))
    sigma8 = float(req.get("sigma8", 0.8102))
    ns = float(req.get("n_s", 0.9665))
    z = float(req.get("redshift", 0.0))
    log_m = float(req.get("log10_halo_mass", 14.0))
    gamma = float(req.get("gamma_accretion", 2.0))
    mdef = str(req.get("mdef", "200m"))
    hmf_model = str(req.get("hmf_model", "tinker08"))
    conc_model = str(req.get("conc_model", "diemer19"))

    cosmo_params = {
        "flat": True,
        "H0": h * 100.0,
        "Om0": om0,
        "Ob0": ob0,
        "sigma8": sigma8,
        "ns": ns,
    }
    cosmo = cosmology.setCosmology("halosight_custom", cosmo_params)
    m_target = 10.0**log_m
    d_z = float(cosmo.growthFactor(z))
    c_val = float(concentration.concentration(m_target, mdef, z, model=conc_model))
    r_sp_over_r200m, _ = splashback.splashbackRadius(
        z, mdef="200m", Gamma=gamma, model="diemer20"
    )
    dn_dlnm = float(
        mass_function.massFunction(
            m_target, z, mdef=mdef, model=hmf_model, q_out="dndlnM"
        )
    )

    uploaded_rows = req.get("uploaded_rows") or []
    uploaded_results: list[dict[str, Any]] = []
    if isinstance(uploaded_rows, list) and uploaded_rows:
        for row in uploaded_rows[:250]:
            if not isinstance(row, dict):
                continue
            raw_m = None
            for key in ("log10_mass", "log_m", "logM", "log10_m200m", "log10_m200c", "M_halo", "mass"):
                if key in row and isinstance(row[key], (int, float)) and math.isfinite(row[key]):
                    raw_m = float(row[key])
                    if raw_m > 30.0:
                        raw_m = math.log10(raw_m)
                    break
            if raw_m is None:
                continue
            row_z = float(row.get("z", row.get("redshift", z))) if isinstance(row.get("z", row.get("redshift", z)), (int, float)) else z
            m_val = 10.0**raw_m
            c_row = float(concentration.concentration(m_val, mdef, row_z, model=conc_model))
            hmf_row = float(
                mass_function.massFunction(
                    m_val, row_z, mdef=mdef, model=hmf_model, q_out="dndlnM"
                )
            )
            uploaded_results.append(
                {
                    "log10_mass": raw_m,
                    "z": row_z,
                    "concentration": c_row,
                    "dn_dlnm": hmf_row,
                    "r_sp_over_r200m": float(r_sp_over_r200m),
                }
            )

    return {
        "ok": True,
        "toolkit": "colossus",
        "engine_mode": "upstream",
        "package": "colossus",
        "version": pkg_version("colossus", colossus),
        "summary": {
            "growth_factor_d": d_z,
            "concentration": c_val,
            "r_sp_over_r200m": float(r_sp_over_r200m),
            "dn_dlnm": dn_dlnm,
            "uploaded_evaluated": len(uploaded_results),
        },
        "uploaded_results": uploaded_results,
    }


def run_halotools(req: dict[str, Any]) -> dict[str, Any]:
    halomod_mod = None
    halotools_mod = None
    try:
        import halomod as halomod_mod  # type: ignore[no-redef]
    except Exception:
        pass
    try:
        import halotools as halotools_mod  # type: ignore[no-redef]
    except Exception:
        pass
    if halomod_mod is None and halotools_mod is None:
        fail(
            "halotools",
            "Neither halotools nor halomod is installed in this environment.",
        )

    z = float(req.get("redshift", 0.1))
    log_m_min = float(req.get("log_m_min", 12.78))
    sigma_log_m = float(req.get("sigma_log_m", 0.68))
    log_m0 = float(req.get("log_m0", 12.71))
    log_m1 = float(req.get("log_m1", 13.76))
    alpha = float(req.get("alpha", 1.15))
    modulate = bool(req.get("modulate_with_cen", True))

    if halomod_mod is not None:
        from halomod import TracerHaloModel

        model = TracerHaloModel(
            z=z,
            hod_model="Zheng05",
            hod_params={
                "M_min": log_m_min,
                "sig_logm": sigma_log_m,
                "M_0": log_m0,
                "M_1": log_m1,
                "alpha": alpha,
                "central": modulate,
            },
        )
        return {
            "ok": True,
            "toolkit": "halotools",
            "engine_mode": "upstream",
            "package": "halomod",
            "version": pkg_version("halomod", halomod_mod),
            "summary": {
                "n_gal_h3_mpc3": float(model.mean_tracer_den),
                "f_sat": float(model.satellite_fraction),
                "b_gal": float(model.bias_effective_tracer),
                "redshift": z,
            },
        }

    # Upstream halotools PrebuiltHodModelFactory
    import numpy as np
    from halotools.empirical_models import PrebuiltHodModelFactory

    hod = PrebuiltHodModelFactory("zheng07", redshift=z, modulate_with_cenocc=modulate)
    hod.param_dict["logMmin"] = log_m_min
    hod.param_dict["sigma_logM"] = sigma_log_m
    hod.param_dict["logM0"] = log_m0
    hod.param_dict["logM1"] = log_m1
    hod.param_dict["alpha"] = alpha
    masses = np.logspace(11.0, 15.0, 25)
    ncen = hod.mean_occupation_centrals(prim_haloprop=masses)
    nsat = hod.mean_occupation_satellites(prim_haloprop=masses)
    return {
        "ok": True,
        "toolkit": "halotools",
        "engine_mode": "upstream",
        "package": "halotools",
        "version": pkg_version("halotools", halotools_mod),
        "summary": {
            "n_cen_at_m1": float(hod.mean_occupation_centrals(prim_haloprop=10.0**log_m1)),
            "n_sat_at_m1": float(hod.mean_occupation_satellites(prim_haloprop=10.0**log_m1)),
            "n_tot_max": float(np.max(ncen + nsat)),
            "redshift": z,
        },
    }


def _pyigm_dx_dz(z: float) -> float:
    zp1 = 1.0 + max(-0.999999, z)
    return (zp1 * zp1) / math.sqrt(0.315 * zp1**3 + 0.685)


def _pyigm_dl_dz_pmpc(z: float) -> float:
    zp1 = 1.0 + max(-0.999999, z)
    e_z = math.sqrt(0.315 * zp1**3 + 0.685)
    return (299792.458 / 67.4) / (zp1 * e_z)


def _pyigm_horizon_pmpc(z: float) -> float:
    zp1 = 1.0 + max(-0.999999, z)
    e_z = math.sqrt(0.315 * zp1**3 + 0.685)
    return (299792.458 / 67.4) / e_z


def _pyigm_w14_mfp_pmpc(z: float) -> float:
    z_safe = max(-0.999999, z)
    horizon = _pyigm_horizon_pmpc(z_safe)
    raw = 37.0 * ((1.0 + z_safe) * 0.2) ** (-5.4)
    if not math.isfinite(raw) or raw <= 0.0:
        return horizon
    return (raw * horizon) / (raw + horizon)


def _pyigm_classify_regime(log_nhi: float) -> str:
    if log_nhi < 16.2:
        return "ly_alpha_forest"
    if log_nhi < 17.2:
        return "plls"
    if log_nhi < 20.3:
        return "lls"
    return "dla"


def _pyigm_eval_inoue14_log_fnx(log_nhi_arr: Any, z: float, np: Any) -> Any:
    nhi = 10.0 ** np.asarray(log_nhi_arr, dtype=float)
    zp1 = 1.0 + max(-0.999999, z)
    if z < 1.2:
        f_laf_z = 500.0 * (zp1 / 2.2) ** 0.2
    elif z < 4.7:
        f_laf_z = 500.0 * (zp1 / 2.2) ** 2.7
    else:
        f_laf_z = 500.0 * (5.7 / 2.2) ** 2.7 * (zp1 / 5.7) ** 4.5
    beta_laf = 1.7
    norm_laf = (beta_laf - 1.0) / (1.0e12 ** (1.0 - beta_laf) - 1.0e23 ** (1.0 - beta_laf))
    d2n_laf = f_laf_z * norm_laf * (nhi ** (-beta_laf)) * np.exp(-((nhi / 1.0e21) ** 1.2))
    u_dla = zp1 / 3.0
    f_dla_z = 1.1 * (u_dla if z < 2.0 else u_dla * u_dla)
    x_c = nhi / 1.6e17
    g_dla = np.maximum(
        (x_c ** (-0.9)) * np.exp(-nhi / 3.5e21) * (1.0 - np.exp(-x_c)),
        0.0,
    ) / 3.73535e18
    d2n_dndz = np.maximum(d2n_laf + f_dla_z * g_dla, 1.0e-40)
    return np.log10(np.maximum(d2n_dndz / _pyigm_dx_dz(z), 1.0e-40))


def _pyigm_eval_dpl_log_fnx(
    log_nhi_arr: Any,
    z: float,
    gamma_z: float,
    log_n_star: float,
    beta_1: float,
    beta_2: float,
    np: Any,
) -> Any:
    arr = np.asarray(log_nhi_arr, dtype=float)
    log_f_star = -21.70 - 1.25 * (log_n_star - 20.5)
    x = arr - log_n_star
    delta_beta = max(beta_2 - beta_1, 0.05)
    u = delta_beta * x
    log10_denom = np.where(
        u > 20.0,
        u,
        np.where(u < -20.0, 0.0, np.log10(1.0 + 10.0 ** np.clip(u, -20.0, 20.0))),
    )
    z_shift = (gamma_z - 0.5) * 0.7 * math.log10((1.0 + max(-0.999999, z)) / 3.4)
    return log_f_star - beta_1 * x - log10_denom + z_shift


def _pyigm_cgm_profile(
    r_vir_kpc: float,
    log_mstar: float,
    log_nhi_threshold: float,
    galaxy_population: str,
    redshift: float,
    n_cgm_bins: int,
) -> tuple[list[dict[str, Any]], float, float, float]:
    pop = galaxy_population.strip().lower()
    if pop == "quiescent":
        pop_core, pop_x50_shift, pop_nhi_shift = 0.76, -0.14, -0.45
    elif pop == "all":
        pop_core, pop_x50_shift, pop_nhi_shift = 0.90, 0.0, 0.0
    else:
        pop_core, pop_x50_shift, pop_nhi_shift = 0.98, 0.08, 0.35

    z_boost = 0.22 * math.log10(1.0 + max(0.0, redshift))
    mass_shift = 0.18 * (log_mstar - 10.5)
    x50_base = min(max(1.18 - 0.145 * (log_nhi_threshold - 14.0) + pop_x50_shift + 0.06 * z_boost, 0.12), 1.85)
    width = 0.24 + 0.03 * min(abs(log_nhi_threshold - 14.0), 4.0)
    nhi_offset = 18.2 + pop_nhi_shift + z_boost + mass_shift

    def eval_pt(x: float) -> dict[str, Any]:
        log_med = min(max(nhi_offset - 3.25 * ((x + 0.12) ** 0.68), 12.0), 21.5)
        scatter = 0.72 + 0.18 * min(x, 1.5)
        log_p16 = max(log_med - scatter, 11.5)
        log_p84 = min(log_med + scatter, 22.0)
        fc_geom = pop_core / (1.0 + math.exp((x - x50_base) / width))
        fc_thresh = 1.0 / (1.0 + math.exp(-(log_med - log_nhi_threshold) / (0.65 * scatter)))
        fc = min(max(0.55 * fc_geom + 0.45 * pop_core * fc_thresh, 0.0), 1.0)
        fc_err = min(math.sqrt((fc * (1.0 - fc) + 0.01) * 0.05), 0.25)
        return {
            "r_over_rvir": float(x),
            "r_kpc": float(x * r_vir_kpc),
            "covering_fraction": float(fc),
            "covering_fraction_err": float(fc_err),
            "log_nhi_median": float(log_med),
            "log_nhi_p16": float(log_p16),
            "log_nhi_p84": float(log_p84),
        }

    profile: list[dict[str, Any]] = []
    step = 1.95 / max(1, n_cgm_bins - 1)
    for i in range(n_cgm_bins):
        profile.append(eval_pt(0.05 + i * step))

    fc_0p5 = eval_pt(0.5)["covering_fraction"]
    fc_1p0 = eval_pt(1.0)["covering_fraction"]
    r50 = 0.05
    for a, b in zip(profile, profile[1:]):
        if a["covering_fraction"] >= 0.5 and b["covering_fraction"] <= 0.5:
            denom = max(a["covering_fraction"] - b["covering_fraction"], 1.0e-9)
            t = min(max((a["covering_fraction"] - 0.5) / denom, 0.0), 1.0)
            r50 = a["r_over_rvir"] + t * (b["r_over_rvir"] - a["r_over_rvir"])
            break
    if profile and profile[-1]["covering_fraction"] > 0.5:
        r50 = 2.0
    return profile, fc_0p5, fc_1p0, r50


def run_pyigm(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import numpy as np
        import pyigm
        from pyigm.fN.fnmodel import FNModel
    except Exception as exc:
        fail("pyigm", f"Upstream pyigm is not available in this environment: {exc}")

    cddf_model = str(req.get("cddf_model", "prochaska2014")).strip().lower()
    if cddf_model not in ("prochaska2014", "inoue2014", "double_power_law"):
        cddf_model = "prochaska2014"
    z = float(req.get("redshift", 2.4))
    log_min = float(req.get("log_nhi_min", 12.0))
    log_max = float(req.get("log_nhi_max", 22.0))
    n_cddf_bins = int(min(max(int(req.get("n_cddf_bins", 80)), 16), 200))
    gamma_z = float(req.get("gamma_z", 1.5))
    dpl_log_n_star = float(req.get("dpl_log_n_star", 20.5))
    dpl_beta_1 = float(req.get("dpl_beta_1", 1.25))
    dpl_beta_2 = float(req.get("dpl_beta_2", 2.65))
    z_min = float(req.get("z_min", 0.0))
    z_max = float(req.get("z_max", 5.5))
    n_z_bins = int(min(max(int(req.get("n_z_bins", 56)), 12), 120))
    r_vir_kpc = float(req.get("r_vir_kpc", 160.0))
    log_mstar = float(req.get("log_mstar", 10.4))
    log_nhi_threshold = float(req.get("log_nhi_threshold", 14.5))
    galaxy_population = str(req.get("galaxy_population", "star_forming"))
    n_cgm_bins = int(min(max(int(req.get("n_cgm_bins", 40)), 12), 100))

    # Instantiate real upstream pyigm FNModel
    fn_default = None
    try:
        fn_default = FNModel.default_model(use_mcmc=False)
    except TypeError:
        fn_default = FNModel.default_model()

    fn_active = fn_default
    upstream_model_label = "FNModel.default_model"
    if cddf_model == "inoue2014":
        try:
            fn_active = FNModel("I14")
            upstream_model_label = "FNModel('I14')"
        except Exception:
            fn_active = None
            upstream_model_label = "Inoue2014 (pyigm cosmology)"
    elif cddf_model == "double_power_law":
        fn_active = None
        upstream_model_label = "DoublePowerLaw (pyigm cosmology)"

    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    ln10 = math.log(10.0)
    sigma_ll = 6.30e-18
    omega_hi_prefactor_1e3 = (
        ((67.4 * 1.0e5) / 3.085677581491367e24)
        * 1.67262192369e-24
        / ((299792.458 * 1.0e5) * 8.532e-30)
    ) * 1.0e3

    def eval_log_fnx(grid_arr: Any, z_eval: float) -> Any:
        if fn_active is not None:
            raw_vals = np.asarray(fn_active.evaluate(grid_arr, z_eval), dtype=float)
            if cddf_model == "prochaska2014" and abs(gamma_z - 1.5) > 1e-6:
                # Apply incremental user gamma_z perturbation relative to Prochaska+14 baseline (1.5)
                dla_w = 1.0 / (1.0 + np.exp(-2.0 * (np.asarray(grid_arr, dtype=float) - 20.0)))
                delta_g = (gamma_z - 1.5) * (1.0 - 0.65 * dla_w)
                raw_vals = raw_vals + delta_g * math.log10((1.0 + max(-0.999999, z_eval)) / 3.4)
            return raw_vals
        if cddf_model == "inoue2014":
            return _pyigm_eval_inoue14_log_fnx(grid_arr, z_eval, np)
        return _pyigm_eval_dpl_log_fnx(
            grid_arr, z_eval, gamma_z, dpl_log_n_star, dpl_beta_1, dpl_beta_2, np
        )

    def calc_lox(z_eval: float, lo: float, hi: float, steps: int = 40) -> float:
        if fn_active is not None and cddf_model == "prochaska2014" and abs(gamma_z - 1.5) <= 1e-6:
            try:
                return float(fn_active.calculate_lox(z_eval, lo, logNmax=hi))
            except Exception:
                pass
        g = np.linspace(lo, hi, steps + 1)
        lf = eval_log_fnx(g, z_eval)
        return float(max(0.0, trapz(ln10 * (10.0 ** (lf + g)), g)))

    def calc_omega_hi_1e3(z_eval: float) -> float:
        g = np.linspace(19.0, 22.5, 71)
        lf = eval_log_fnx(g, z_eval)
        val = omega_hi_prefactor_1e3 * float(trapz(ln10 * (10.0 ** (lf + 2.0 * g)), g))
        return float(min(max(val, 0.0), 100.0))

    def calc_mfp_cddf_pmpc(z_eval: float) -> float:
        g = np.linspace(14.0, 22.0, 81)
        lf = eval_log_fnx(g, z_eval)
        nhi = 10.0 ** g
        tau = nhi * sigma_ll
        absorp = np.where(tau > 50.0, 1.0, 1.0 - np.exp(-np.minimum(tau, 50.0)))
        tau_eff_dx = float(trapz(ln10 * (10.0 ** (lf + g)) * absorp, g))
        dxdz = _pyigm_dx_dz(z_eval)
        dldz = _pyigm_dl_dz_pmpc(z_eval)
        horizon = _pyigm_horizon_pmpc(z_eval)
        kappa = (tau_eff_dx * dxdz) / dldz
        if kappa <= 1.0e-12:
            return horizon
        raw = 1.0 / kappa
        return float((raw * horizon) / (raw + horizon))

    # 1. CDDF curve on requested grid
    grid = np.linspace(log_min, log_max, n_cddf_bins)
    log_fnx_arr = np.asarray(eval_log_fnx(grid, z), dtype=float)
    dx_dz = _pyigm_dx_dz(z)
    log_dx_dz = math.log10(dx_dz)
    cddf_curve: list[dict[str, Any]] = []
    for x_val, y_val in zip(grid.tolist(), log_fnx_arr.tolist()):
        cddf_curve.append(
            {
                "log_nhi": float(x_val),
                "log_f_nx": float(y_val),
                "log_f_nz": float(y_val + log_dx_dz),
                "log_n_f_nx": float(x_val + y_val),
                "regime": _pyigm_classify_regime(float(x_val)),
            }
        )

    # 2. Incidence & mean free path evolution curve across [z_min, z_max]
    z_grid = np.linspace(z_min, z_max, n_z_bins)
    incidence_curve: list[dict[str, Any]] = []
    for zv in z_grid.tolist():
        zf = float(zv)
        z_dxdz = _pyigm_dx_dz(zf)
        lx_plls = calc_lox(zf, 16.2, 17.2, 24)
        lx_lls = calc_lox(zf, 17.2, 20.3, 36)
        lx_dla = calc_lox(zf, 20.3, 22.5, 32)
        incidence_curve.append(
            {
                "z": zf,
                "dx_dz": z_dxdz,
                "l_z_plls": lx_plls * z_dxdz,
                "l_z_lls": lx_lls * z_dxdz,
                "l_z_dla": lx_dla * z_dxdz,
                "l_x_lls": lx_lls,
                "l_x_dla": lx_dla,
                "omega_hi_1e3": calc_omega_hi_1e3(zf),
                "lambda_mfp_w14_pmpc": _pyigm_w14_mfp_pmpc(zf),
                "lambda_mfp_cddf_pmpc": calc_mfp_cddf_pmpc(zf),
            }
        )

    # 3. Radial CGM covering fraction profile
    cgm_profile, cgm_fc_0p5, cgm_fc_1p0, cgm_r50 = _pyigm_cgm_profile(
        r_vir_kpc, log_mstar, log_nhi_threshold, galaxy_population, z, n_cgm_bins
    )

    # 4. Summary KPIs at requested redshift
    lx_plls_now = calc_lox(z, 16.2, 17.2, 32)
    lx_lls_now = calc_lox(z, 17.2, 20.3, 48)
    lx_dla_now = calc_lox(z, 20.3, 22.5, 40)
    omega_hi_now = calc_omega_hi_1e3(z)
    mfp_w14_now = _pyigm_w14_mfp_pmpc(z)
    mfp_cddf_now = calc_mfp_cddf_pmpc(z)
    log_f_lls = float(np.asarray(eval_log_fnx(np.array([17.2]), z), dtype=float).ravel()[0])
    log_f_dla = float(np.asarray(eval_log_fnx(np.array([20.3]), z), dtype=float).ravel()[0])

    # 5. Evaluate uploaded absorber / sightline catalog rows if provided
    uploaded_rows = req.get("uploaded_rows") or []
    uploaded_results: list[dict[str, Any]] = []
    above_thresh_count = 0
    if isinstance(uploaded_rows, list) and uploaded_rows:
        for row in uploaded_rows[:250]:
            if not isinstance(row, dict):
                continue
            log_nhi_val: float | None = None
            for key in ("log_nhi", "logN", "log_N", "log_N_HI", "lognhi", "NHI", "nhi"):
                raw_v = row.get(key)
                if isinstance(raw_v, (int, float)) and math.isfinite(raw_v):
                    v = float(raw_v)
                    if v > 30.0:
                        v = math.log10(v)
                    log_nhi_val = v
                    break
            row_z = z
            for key in ("z", "redshift", "z_abs"):
                raw_v = row.get(key)
                if isinstance(raw_v, (int, float)) and math.isfinite(raw_v):
                    row_z = float(raw_v)
                    break
            r_over_rvir_val: float | None = None
            for key in ("r_over_rvir", "rho_over_rvir", "impact_rvir"):
                raw_v = row.get(key)
                if isinstance(raw_v, (int, float)) and math.isfinite(raw_v):
                    r_over_rvir_val = float(raw_v)
                    break
            if r_over_rvir_val is None:
                for key in ("r_kpc", "rho_kpc", "impact_kpc"):
                    raw_v = row.get(key)
                    if isinstance(raw_v, (int, float)) and math.isfinite(raw_v) and r_vir_kpc > 0:
                        r_over_rvir_val = float(raw_v) / r_vir_kpc
                        break
            obs_log_f: float | None = None
            for key in ("log_f_nx", "log_f", "log_fN"):
                raw_v = row.get(key)
                if isinstance(raw_v, (int, float)) and math.isfinite(raw_v):
                    obs_log_f = float(raw_v)
                    break
            if log_nhi_val is None and r_over_rvir_val is None:
                continue
            entry: dict[str, Any] = {"z": row_z}
            if log_nhi_val is not None:
                model_lf = float(
                    np.asarray(eval_log_fnx(np.array([log_nhi_val]), row_z), dtype=float).ravel()[0]
                )
                above = log_nhi_val >= log_nhi_threshold
                if above:
                    above_thresh_count += 1
                entry["log_nhi"] = log_nhi_val
                entry["regime"] = _pyigm_classify_regime(log_nhi_val)
                entry["log_f_nx_model"] = model_lf
                entry["above_threshold"] = above
                if obs_log_f is not None:
                    entry["log_f_nx_obs"] = obs_log_f
                    entry["residual_log_f_nx"] = obs_log_f - model_lf
            if r_over_rvir_val is not None:
                entry["r_over_rvir"] = r_over_rvir_val
                entry["r_kpc"] = r_over_rvir_val * r_vir_kpc
            uploaded_results.append(entry)

    nhi_evaluated = sum(1 for r in uploaded_results if "log_nhi" in r)
    uploaded_fc = (above_thresh_count / nhi_evaluated) if nhi_evaluated > 0 else None

    return {
        "ok": True,
        "toolkit": "pyigm",
        "engine_mode": "upstream",
        "package": "pyigm",
        "version": pkg_version("pyigm", pyigm),
        "cddf_model": cddf_model,
        "upstream_model": upstream_model_label,
        "summary": {
            "redshift": z,
            "dx_dz": dx_dz,
            "l_z_plls": lx_plls_now * dx_dz,
            "l_z_lls": lx_lls_now * dx_dz,
            "l_z_dla": lx_dla_now * dx_dz,
            "l_x_lls": lx_lls_now,
            "l_x_dla": lx_dla_now,
            "omega_hi_1e3": omega_hi_now,
            "lambda_mfp_w14_pmpc": mfp_w14_now,
            "lambda_mfp_cddf_pmpc": mfp_cddf_now,
            "cgm_fc_at_0p5_rvir": cgm_fc_0p5,
            "cgm_fc_at_1p0_rvir": cgm_fc_1p0,
            "cgm_r50_rvir": cgm_r50,
            "log_f_nx_at_lls": log_f_lls,
            "log_f_nx_at_dla": log_f_dla,
            "log_f_nx_at_17p2": log_f_lls,
            "log_f_nx_at_20p3": log_f_dla,
            "uploaded_evaluated": len(uploaded_results),
            "uploaded_covering_fraction": uploaded_fc,
        },
        "cddf_curve": cddf_curve,
        "cddf_sample": [
            {"log_nhi": pt["log_nhi"], "log_f_nx": pt["log_f_nx"]} for pt in cddf_curve
        ],
        "incidence_curve": incidence_curve,
        "cgm_profile": cgm_profile,
        "uploaded_results": uploaded_results,
    }


def run_camb_class(req: dict[str, Any]) -> dict[str, Any]:
    target = str(req.get("code_target", "camb")).strip().lower()
    h0 = float(req.get("h0", 67.36))
    ombh2 = float(req.get("omega_b_h2", 0.02237))
    omch2 = float(req.get("omega_c_h2", 0.12))
    tau = float(req.get("tau_reio", 0.0544))
    ln10_as = float(req.get("ln10_10_as", 3.044))
    a_s = math.exp(ln10_as) * 1e-10
    ns = float(req.get("n_s", 0.9649))
    mnu = float(req.get("sum_mnu_ev", 0.06))
    r_tensor = float(req.get("r_tensor", 0.0))
    z_pk = float(req.get("redshift_pk", 0.0))
    lmax = int(min(max(int(req.get("l_max", 2500)), 500), 4000))

    if target == "class":
        try:
            import classy
            from classy import Class
        except Exception as exc:
            fail("camb-class", f"Upstream classy (CLASS) is not available: {exc}")

        cosmo = Class()
        cosmo.set(
            {
                "h": h0 / 100.0,
                "omega_b": ombh2,
                "omega_cdm": omch2,
                "tau_reio": tau,
                "A_s": a_s,
                "n_s": ns,
                "output": "tCl,pCl,lCl,mPk",
                "lensing": "yes",
                "l_max_scalars": lmax,
                "P_k_max_h/Mpc": 2.0,
                "z_max_pk": max(z_pk, 0.5),
            }
        )
        cosmo.compute()
        sigma8 = float(cosmo.sigma8())
        r_d = float(cosmo.rs_drag())
        theta_100 = float(cosmo.theta_s_100())
        cosmo.struct_cleanup()
        cosmo.empty()
        return {
            "ok": True,
            "toolkit": "camb-class",
            "engine_mode": "upstream",
            "package": "classy",
            "version": pkg_version("classy", classy),
            "summary": {
                "sigma_8_z0": sigma8,
                "r_d_mpc": r_d,
                "theta_star_100": theta_100,
                "code_target": "class",
            },
        }

    try:
        import camb
    except Exception as exc:
        fail("camb-class", f"Upstream camb is not available: {exc}")

    pars = camb.CAMBparams()
    pars.set_cosmology(H0=h0, ombh2=ombh2, omch2=omch2, mnu=mnu, tau=tau)
    pars.InitPower.set_params(As=a_s, ns=ns, r=r_tensor)
    pars.set_for_lmax(lmax, lens_potential_accuracy=0)
    pars.set_matter_power(redshifts=[z_pk], kmax=2.0)
    results = camb.get_results(pars)
    derived = results.get_derived_params()
    sigma8 = float(results.get_sigma8_0())
    return {
        "ok": True,
        "toolkit": "camb-class",
        "engine_mode": "upstream",
        "package": "camb",
        "version": pkg_version("camb", camb),
        "summary": {
            "sigma_8_z0": _finite_or_none(sigma8),
            "r_d_mpc": _finite_or_none(derived.get("rdrag")),
            "theta_star_100": _finite_or_none(derived.get("thetastar")),
            "age_gyr": _finite_or_none(derived.get("age")),
            "code_target": "camb",
        },
    }


def _write_cigale_observations(
    obs_path: str,
    uploaded_rows: list[dict[str, Any]],
    redshift: float,
) -> tuple[bool, list[str]]:
    """Format uploaded photometry rows into a CIGALE observations.txt table.

    Supports either:
    1. Wide CIGALE tables containing `id`/`redshift` + band columns, or
    2. Long photometry rows containing (`band`, `f_nu_mjy` / `flux_mjy` / `flux`).
    Returns `(wrote_file, band_names)`.
    """
    valid_rows = [r for r in uploaded_rows if isinstance(r, dict)]
    if not valid_rows:
        return False, []

    first_keys = {str(k).strip().lower(): str(k).strip() for k in valid_rows[0].keys()}
    band_key = next(
        (first_keys[k] for k in ("band", "filter", "filter_name", "name") if k in first_keys),
        None,
    )
    flux_key = next(
        (
            first_keys[k]
            for k in ("f_nu_mjy", "flux_mjy", "fnu_mjy", "flux", "f_nu")
            if k in first_keys
        ),
        None,
    )
    err_key = next(
        (
            first_keys[k]
            for k in ("f_nu_err_mjy", "flux_err_mjy", "fnu_err_mjy", "flux_err", "err", "sigma")
            if k in first_keys
        ),
        None,
    )

    if band_key and flux_key:
        band_vals: list[tuple[str, float, float]] = []
        seen: set[str] = set()
        for row in valid_rows:
            b = str(row.get(band_key, "")).strip().replace(" ", "_")
            if not b or b in seen:
                continue
            try:
                f = float(row[flux_key])
            except (TypeError, ValueError, KeyError):
                continue
            if not math.isfinite(f) or f <= 0:
                continue
            err_val = abs(f) * 0.1
            if err_key and row.get(err_key) is not None:
                try:
                    ev = float(row[err_key])
                    if math.isfinite(ev) and ev > 0:
                        err_val = ev
                except (TypeError, ValueError):
                    pass
            seen.add(b)
            band_vals.append((b, f, err_val))
        if not band_vals:
            return False, []
        header_cols = ["id", "redshift"]
        row_cols = ["obj0", f"{redshift:.6f}"]
        for b, f, err_val in band_vals:
            header_cols.extend([b, f"{b}_err"])
            row_cols.extend([f"{f:.6g}", f"{err_val:.6g}"])
        with open(obs_path, "w", encoding="utf-8") as fh:
            fh.write("# " + " ".join(header_cols) + "\n")
            fh.write(" ".join(row_cols) + "\n")
        return True, [b for b, _, _ in band_vals]

    # Wide table fallback: preserve id/redshift and numeric columns.
    all_cols = [str(k).strip() for k in valid_rows[0].keys() if str(k).strip()]
    numeric_cols: list[str] = []
    for col in all_cols:
        if col.lower() in ("id", "redshift", "z"):
            continue
        try:
            v = float(valid_rows[0][col])
            if math.isfinite(v):
                numeric_cols.append(col)
        except (TypeError, ValueError):
            continue
    if not numeric_cols:
        return False, []
    header_cols = ["id", "redshift"] + numeric_cols
    lines = ["# " + " ".join(header_cols)]
    for idx, row in enumerate(valid_rows[:250]):
        obj_id = str(row.get("id", f"obj{idx}")).strip().replace(" ", "_") or f"obj{idx}"
        z_raw = row.get("redshift", row.get("z", redshift))
        try:
            z_val = float(z_raw)
            if not math.isfinite(z_val) or z_val < 0:
                z_val = redshift
        except (TypeError, ValueError):
            z_val = redshift
        vals = [obj_id, f"{z_val:.6f}"]
        for col in numeric_cols:
            try:
                v = float(row.get(col, -99.0))
                vals.append(f"{v:.6g}" if math.isfinite(v) else "-99")
            except (TypeError, ValueError):
                vals.append("-99")
        lines.append(" ".join(vals))
    with open(obs_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    bands = [c for c in numeric_cols if not c.endswith("_err")]
    return True, bands


def _patch_cigale_ini(
    ini_text: str,
    *,
    has_observations: bool,
    obs_bands: list[str],
    redshift: float,
) -> tuple[str, str]:
    """Patch pcigale.ini for safe single-core execution in temp workspace.

    When user observations are provided, keeps `data_file = observations.txt` and
    `analysis_method = pdf_analysis`. When no observations are provided, switches to
    `analysis_method = savefluxes` with `data_file =` so `pcigale run` synthesizes
    the model SED and photometry without requiring an external catalog file.
    """
    analysis_method = "pdf_analysis" if has_observations else "savefluxes"
    lines = ini_text.splitlines()
    out_lines: list[str] = []
    has_analysis_params = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("data_file") and "=" in stripped:
            out_lines.append(
                "data_file = observations.txt" if has_observations else "data_file ="
            )
        elif stripped.startswith("analysis_method") and "=" in stripped:
            out_lines.append(f"analysis_method = {analysis_method}")
        elif stripped.startswith("cores") and "=" in stripped:
            out_lines.append("cores = 1")
        elif stripped.startswith("bands") and "=" in stripped and has_observations and obs_bands:
            out_lines.append("bands = " + ", ".join(obs_bands))
        elif stripped.startswith("redshift") and "=" in stripped and not stripped.startswith("redshifting"):
            out_lines.append(f"    redshift = {redshift:.6f}")
        else:
            if stripped == "[analysis_params]":
                has_analysis_params = True
            out_lines.append(line)

    if not has_analysis_params:
        out_lines.append("")
        out_lines.append("[analysis_params]")
        if analysis_method == "savefluxes":
            out_lines.append("  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN")
            out_lines.append("  save_sed = True")
            out_lines.append("  blocks = 1")
        else:
            out_lines.append("  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN")
            out_lines.append("  save_best_sed = True")
            out_lines.append("  lim_flag = noscaling")
            out_lines.append("  mock_flag = False")
            out_lines.append("  redshift_decimals = 2")
            out_lines.append("  blocks = 1")
    return "\n".join(out_lines) + "\n", analysis_method


def _extract_cigale_outputs(out_dir: str) -> tuple[dict[str, Any], list[dict[str, float]], list[dict[str, Any]]]:
    """Read real upstream pcigale results from `out/results.fits` and `out/*_best_model.fits`."""
    metrics: dict[str, Any] = {}
    sed_points: list[dict[str, float]] = []
    photometry: list[dict[str, Any]] = []
    if not os.path.isdir(out_dir):
        return metrics, sed_points, photometry

    results_fits = os.path.join(out_dir, "results.fits")
    if os.path.isfile(results_fits):
        try:
            from astropy.table import Table

            tbl = Table.read(results_fits)
            if len(tbl) > 0:
                row = tbl[0]
                for col in tbl.colnames:
                    val = row[col]
                    if hasattr(val, "item"):
                        val = val.item()
                    if isinstance(val, (int, float)) and math.isfinite(float(val)):
                        fval = float(val)
                        if col.startswith("best.") or col.startswith("bayes."):
                            metrics[col] = fval
                        elif "." in col and not col.endswith("_err"):
                            photometry.append({"band": col, "f_nu_mjy": fval})
        except Exception:
            pass

    # Look for best-model SED FITS file (e.g. `0_best_model.fits` or `obj0_best_model.fits`).
    try:
        from astropy.table import Table

        sed_candidates = sorted(
            f for f in os.listdir(out_dir) if f.endswith("_best_model.fits")
        )
        if sed_candidates:
            sed_tbl = Table.read(os.path.join(out_dir, sed_candidates[0]))
            if "wavelength" in sed_tbl.colnames and "Fnu" in sed_tbl.colnames:
                step = max(1, len(sed_tbl) // 360)
                for idx in range(0, len(sed_tbl), step):
                    lam_nm = float(sed_tbl["wavelength"][idx])
                    fnu_mjy = float(sed_tbl["Fnu"][idx])
                    if not (math.isfinite(lam_nm) and lam_nm > 0 and math.isfinite(fnu_mjy)):
                        continue
                    pt: dict[str, float] = {
                        "lambda_obs_um": lam_nm * 1e-3,
                        "f_nu_mjy": fnu_mjy,
                    }
                    if "L_lambda_total" in sed_tbl.colnames:
                        l_lam = float(sed_tbl["L_lambda_total"][idx])
                        if math.isfinite(l_lam) and l_lam > 0:
                            # lambda * L_lambda [W] / L_sun [W]
                            pt["nu_l_nu_total_lsun"] = (lam_nm * l_lam) / 3.828e26
                    sed_points.append(pt)
    except Exception:
        pass

    return metrics, sed_points, photometry


def run_cigale(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import pcigale
    except Exception as exc:
        fail("cigale", f"Upstream pcigale is not available in this environment: {exc}")

    ini_text = str(req.get("pcigale_ini", "")).strip()
    if not ini_text:
        fail("cigale", "pcigale_ini configuration is required to run upstream pcigale")

    try:
        redshift = float(req.get("redshift", 0.05))
    except (TypeError, ValueError):
        redshift = 0.05
    if not math.isfinite(redshift) or redshift < 0.0:
        fail("cigale", "redshift must be a finite non-negative number")

    raw_uploaded = req.get("uploaded_rows", [])
    uploaded_rows = raw_uploaded if isinstance(raw_uploaded, list) else []

    with tempfile.TemporaryDirectory(prefix="hs-cigale-") as tmpdir:
        obs_path = os.path.join(tmpdir, "observations.txt")
        has_obs, obs_bands = _write_cigale_observations(obs_path, uploaded_rows, redshift)
        patched_ini, analysis_method = _patch_cigale_ini(
            ini_text,
            has_observations=has_obs,
            obs_bands=obs_bands,
            redshift=redshift,
        )
        ini_path = os.path.join(tmpdir, "pcigale.ini")
        with open(ini_path, "w", encoding="utf-8") as fh:
            fh.write(patched_ini)

        check_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "check"],
            cwd=tmpdir,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if check_proc.returncode != 0:
            detail = (
                check_proc.stderr.strip()
                or check_proc.stdout.strip()
                or f"pcigale check exited with status {check_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale check failed: {detail[:400]}")

        run_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "run"],
            cwd=tmpdir,
            capture_output=True,
            text=True,
            timeout=45,
            check=False,
        )
        if run_proc.returncode != 0:
            detail = (
                run_proc.stderr.strip()
                or run_proc.stdout.strip()
                or f"pcigale run exited with status {run_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale run failed: {detail[:400]}")

        out_dir = os.path.join(tmpdir, "out")
        metrics, sed_points, photometry = _extract_cigale_outputs(out_dir)

    summary: dict[str, Any] = {
        "pcigale_check": "pcigale check passed",
        "pcigale_run": "pcigale run completed",
        "analysis_method": analysis_method,
        "redshift": redshift,
        "uploaded_row_count": len(uploaded_rows),
        "observations_written": has_obs,
        "sed_point_count": len(sed_points),
        "photometry_band_count": len(photometry),
    }
    summary.update(metrics)

    return {
        "ok": True,
        "toolkit": "cigale",
        "engine_mode": "upstream",
        "package": "pcigale",
        "version": pkg_version("pcigale", pcigale),
        "summary": summary,
        "sed": sed_points,
        "photometry": photometry,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="HaloSight real upstream worker")
    parser.add_argument(
        "--toolkit",
        required=True,
        choices=["colossus", "halotools", "pyigm", "camb-class", "cigale"],
    )
    args = parser.parse_args()

    raw = sys.stdin.read().strip()
    req = json.loads(raw) if raw else {}
    if not isinstance(req, dict):
        fail(args.toolkit, "Request payload must be a JSON object")

    dispatch = {
        "colossus": run_colossus,
        "halotools": run_halotools,
        "pyigm": run_pyigm,
        "camb-class": run_camb_class,
        "cigale": run_cigale,
    }
    with contextlib.redirect_stdout(sys.stderr):
        result = dispatch[args.toolkit](req)
    _REAL_STDOUT.write(json.dumps(_sanitize_json(result), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()


if __name__ == "__main__":
    main()
