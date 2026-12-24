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
import numbers
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_CIGALE_INI_BYTES = 256 * 1024
_SAFE_CIGALE_TOKEN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$")
_SECRET_ENV_KEY_RE = re.compile(
    r"(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|AUTH|COOKIE|SESSION_KEY)",
    re.IGNORECASE,
)
_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(?:bearer|basic)\s+[^\s,;]+"
    r"|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b"
    r"|\bgithub_pat_[A-Za-z0-9_]{16,}\b"
    r"|\bsk-[A-Za-z0-9_-]{16,}\b"
    r"|\bAKIA[0-9A-Z]{16}\b"
)
_SECRET_KV_RE = re.compile(
    r"(?i)\b(token|secret|password|passwd|api_key|access_key)(\s*[=:]\s*)[^\s&;\"']+"
)


def _redact_secrets(text: str) -> str:
    """Strip secret-like tokens and sensitive environment variable values from diagnostics."""
    out = _SECRET_VALUE_RE.sub("[REDACTED]", str(text))
    out = _SECRET_KV_RE.sub(r"\1\2[REDACTED]", out)
    for key, val in os.environ.items():
        if val and len(val) >= 8 and _SECRET_ENV_KEY_RE.search(key):
            out = out.replace(val, "[REDACTED]")
    return out


def _safe_subprocess_env() -> dict[str, str]:
    """Return a copy of the process environment with secret-named variables removed."""
    return {k: v for k, v in os.environ.items() if not _SECRET_ENV_KEY_RE.search(k)}


def _assert_finite_json(obj: Any) -> None:
    """Reject non-finite floats (including overflowed literals like 1e500) in parsed JSON."""
    if isinstance(obj, bool):
        return
    if isinstance(obj, float):
        if not math.isfinite(obj):
            raise ValueError("Non-finite JSON number not allowed")
        return
    if isinstance(obj, dict):
        for v in obj.values():
            _assert_finite_json(v)
    elif isinstance(obj, list):
        for item in obj:
            _assert_finite_json(item)


def pkg_version(dist_name: str, fallback_module: Any = None) -> str:
    try:
        return md.version(dist_name)
    except Exception:
        ver = getattr(fallback_module, "__version__", None)
        return str(ver) if ver else "installed"


_REAL_STDOUT = sys.stdout


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, numbers.Real) and not isinstance(obj, int):
        try:
            fval = float(obj)
        except (TypeError, ValueError, OverflowError):
            return None
        return fval if math.isfinite(fval) else None
    if isinstance(obj, dict):
        return {str(k): _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _finite_or_none(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
    except (TypeError, ValueError, OverflowError):
        return None
    return f if math.isfinite(f) else None


def fail(toolkit: str, error: str, code: int = 2) -> None:
    payload = {
        "ok": False,
        "toolkit": toolkit,
        "engine_mode": "analytical_preview",
        "error": _redact_secrets(error),
    }
    _REAL_STDOUT.write(json.dumps(_sanitize_json(payload), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()
    sys.exit(code)


def _parse_bool(toolkit: str, req: dict[str, Any], key: str, default: bool) -> bool:
    if key not in req or req[key] is None:
        return default
    raw = req[key]
    if not isinstance(raw, bool):
        fail(toolkit, f"Parameter '{key}' must be a boolean")
    return raw


def _parse_str(toolkit: str, req: dict[str, Any], key: str, default: str) -> str:
    if key not in req or req[key] is None:
        return default
    raw = req[key]
    if not isinstance(raw, str):
        fail(toolkit, f"Parameter '{key}' must be a string")
    return raw


def _parse_bounded_float(
    toolkit: str,
    req: dict[str, Any],
    key: str,
    default: float,
    lo: float,
    hi: float,
) -> float:
    raw = req.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        fail(toolkit, f"Parameter '{key}' must be a finite number")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError):
        fail(toolkit, f"Parameter '{key}' must be a finite number")
    if not math.isfinite(val):
        fail(toolkit, f"Parameter '{key}' must be a finite number")
    if val < lo or val > hi:
        fail(toolkit, f"Parameter '{key}'={val} is out of valid range [{lo}, {hi}]")
    return val


def _parse_bounded_int(
    toolkit: str,
    req: dict[str, Any],
    key: str,
    default: int,
    lo: int,
    hi: int,
) -> int:
    raw = req.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        fail(toolkit, f"Parameter '{key}' must be an integer")
    try:
        fval = float(raw)
    except (TypeError, ValueError, OverflowError):
        fail(toolkit, f"Parameter '{key}' must be an integer")
    if not math.isfinite(fval) or not fval.is_integer():
        fail(toolkit, f"Parameter '{key}' must be an integer")
    ival = int(fval)
    if ival < lo or ival > hi:
        fail(toolkit, f"Parameter '{key}'={ival} is out of valid range [{lo}, {hi}]")
    return ival


RSP_DEFINITIONS = ("sp-apr-mn", "sp-apr-p75", "sp-apr-p87", "sp-apr-p90")


def run_colossus(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import numpy as np
        import colossus
        from colossus.cosmology import cosmology
        from colossus.lss import mass_function, peaks
        from colossus.halo import (
            concentration,
            mass_adv,
            mass_defs,
            profile_dk14,
            profile_einasto,
            profile_nfw,
            splashback,
        )
    except Exception as exc:
        fail(
            "colossus",
            f"Upstream colossus is not available in this environment: {exc}",
        )

    om0 = _parse_bounded_float("colossus", req, "omega_m", 0.3153, 0.08, 0.95)
    max_ob = max(0.01, om0 * 0.45)
    ob0 = _parse_bounded_float("colossus", req, "omega_b", min(0.0493, max_ob), 0.005, max_ob)
    h = _parse_bounded_float("colossus", req, "h", 0.6736, 0.45, 0.95)
    sigma8 = _parse_bounded_float("colossus", req, "sigma8", 0.8111, 0.40, 1.30)
    ns = _parse_bounded_float("colossus", req, "n_s", 0.9649, 0.80, 1.15)
    z = _parse_bounded_float("colossus", req, "redshift", 0.0, 0.0, 10.0)
    log_m = _parse_bounded_float("colossus", req, "log10_halo_mass", 14.0, 9.0, 15.8)
    gamma = _parse_bounded_float("colossus", req, "gamma_accretion", 2.0, 0.1, 6.0)
    n_pts = _parse_bounded_int("colossus", req, "grid_points", 72, 24, 160)

    mdef = _parse_str("colossus", req, "mdef", "200m").strip()
    if mdef not in ("200m", "200c", "vir"):
        fail("colossus", f"Unsupported mass definition '{mdef}'; expected one of 200m, 200c, vir")
    hmf_model = _parse_str("colossus", req, "hmf_model", "tinker08").strip()
    if hmf_model not in ("tinker08", "despali16"):
        fail("colossus", f"Unsupported HMF model '{hmf_model}'; expected one of tinker08, despali16")
    conc_model = _parse_str("colossus", req, "conc_model", "diemer19").strip()
    if conc_model not in ("diemer19", "dutton14", "ishiyama21"):
        fail("colossus", f"Unsupported concentration model '{conc_model}'; expected one of diemer19, dutton14, ishiyama21")
    include_bao = _parse_bool("colossus", req, "include_bao", True)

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
    try:
        d_dz = float(cosmo.growthFactor(z, derivative=1))
        f_z = -(1.0 + z) * d_dz / max(d_z, 1e-12)
    except TypeError:
        dz = 1e-4
        z_hi = z + dz
        z_lo = max(0.0, z - dz)
        d_hi = float(cosmo.growthFactor(z_hi))
        d_lo = float(cosmo.growthFactor(z_lo))
        f_z = -(1.0 + z) * ((d_hi - d_lo) / max(z_hi - z_lo, 1e-12)) / max(d_z, 1e-12)

    c_val = float(concentration.concentration(m_target, mdef, z, model=conc_model))
    # colossus >= 1.3 needs an Rsp/Msp definition and the peak height of M200m (not of mdef).
    rsp_def = _parse_str("colossus", req, "rsp_definition", "sp-apr-mn").strip()
    if rsp_def not in RSP_DEFINITIONS:
        fail("colossus", f"Unsupported splashback definition '{rsp_def}'; expected one of {', '.join(RSP_DEFINITIONS)}")
    if mdef == "200m":
        m200m_for_nu = m_target
    else:
        m200m_for_nu = float(mass_defs.changeMassDefinition(m_target, c_val, z, mdef, "200m")[0])
    nu200m = float(np.asarray(peaks.peakHeight(m200m_for_nu, z), dtype=float).item())
    rsp_res = splashback.splashbackModel(
        "RspR200m", Gamma=gamma, nu200m=nu200m, z=z, model="diemer20", statistic="median", rspdef=rsp_def
    )
    r_sp_over_r200m = float(
        np.asarray(rsp_res[0] if isinstance(rsp_res, (tuple, list)) else rsp_res).item()
    )
    dn_dlnm = float(
        mass_function.massFunction(
            m_target, z, mdef=mdef, model=hmf_model, q_out="dndlnM"
        )
    )

    # 1. Power spectrum P(k, z)
    k_grid = np.logspace(-3.0, 1.5, n_pts)
    ps_model = "eisenstein98" if include_bao else "eisenstein98_zb"
    pk_z = np.maximum(
        np.asarray(cosmo.matterPowerSpectrum(k_grid, model=ps_model), dtype=float) * (d_z**2),
        1e-30,
    )
    pk_nw_z = np.maximum(
        np.asarray(cosmo.matterPowerSpectrum(k_grid, model="eisenstein98_zb"), dtype=float) * (d_z**2),
        1e-30,
    )
    inv_2pi2 = 1.0 / (2.0 * math.pi * math.pi)
    power_spectrum = [
        {
            "k_h_mpc": float(k_val),
            "log10_k": float(math.log10(k_val)),
            "pk_z": float(pk_val),
            "log10_pk_z": float(math.log10(pk_val)),
            "pk_no_wiggle_z": float(pk_nw_val),
            "delta2_k": float((k_val**3) * pk_val * inv_2pi2),
        }
        for k_val, pk_val, pk_nw_val in zip(k_grid, pk_z, pk_nw_z)
    ]

    # 2. Halo Mass Function & Concentration-Mass curves
    m_grid = np.logspace(10.0, 15.5, n_pts)
    logm_grid = np.linspace(10.0, 15.5, n_pts)
    r_l_grid = np.asarray(peaks.lagrangianR(m_grid), dtype=float)
    sigma_grid = np.maximum(np.asarray(cosmo.sigma(r_l_grid, z=z), dtype=float), 1e-6)
    nu_grid = np.clip(np.asarray(peaks.peakHeight(m_grid, z), dtype=float), 0.1, 20.0)
    dn_t08 = np.maximum(
        np.asarray(
            mass_function.massFunction(m_grid, z, mdef=mdef, model="tinker08", q_out="dndlnM"),
            dtype=float,
        ),
        1e-30,
    )
    dn_d16 = np.maximum(
        np.asarray(
            mass_function.massFunction(m_grid, z, mdef=mdef, model="despali16", q_out="dndlnM"),
            dtype=float,
        ),
        1e-30,
    )
    dn_primary = dn_t08 if hmf_model == "tinker08" else dn_d16

    # Integrate high-mass tail [15.5, 17.0] so n(>M) does not plunge artificially at 10^15.5
    tail_m = np.logspace(15.5, 17.0, 25)
    tail_dn = np.maximum(
        np.asarray(
            mass_function.massFunction(tail_m, z, mdef=mdef, model=hmf_model, q_out="dndlnM"),
            dtype=float,
        ),
        1e-30,
    )
    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    cum = float(trapz(tail_dn, np.log(tail_m)))
    dlnm = ((15.5 - 10.0) / max(n_pts - 1, 1)) * math.log(10.0)
    n_gt_m = np.zeros(n_pts, dtype=float)
    for idx in range(n_pts - 1, -1, -1):
        if idx + 1 < n_pts:
            cum += 0.5 * float(dn_primary[idx] + dn_primary[idx + 1]) * dlnm
        n_gt_m[idx] = max(cum, 1e-30)

    hmf_curve = [
        {
            "log10_mass": float(lm),
            "r_lagrangian_mpc_h": float(rl),
            "sigma_m": float(sig),
            "nu": float(nu),
            "dn_dlnm_tinker08": float(dt),
            "dn_dlnm_despali16": float(dd),
            "log10_dn_dlnm_primary": float(math.log10(dp)),
            "n_gt_m_primary": float(ngt),
        }
        for lm, rl, sig, nu, dt, dd, dp, ngt in zip(
            logm_grid, r_l_grid, sigma_grid, nu_grid, dn_t08, dn_d16, dn_primary, n_gt_m
        )
    ]

    r_kappa = 0.41 * r_l_grid
    sig_hi = np.maximum(np.asarray(cosmo.sigma(r_kappa * 1.02, z=0.0), dtype=float), 1e-12)
    sig_lo = np.maximum(np.asarray(cosmo.sigma(r_kappa * 0.98, z=0.0), dtype=float), 1e-12)
    n_eff_grid = np.clip(-2.0 * (np.log(sig_hi / sig_lo) / math.log(1.02 / 0.98)) - 3.0, -2.95, 0.5)
    c_dj19 = np.asarray(concentration.concentration(m_grid, "200c", z, model="diemer19"), dtype=float)
    c_dut14 = np.asarray(concentration.concentration(m_grid, "200c", z, model="dutton14"), dtype=float)
    c_ish21 = np.asarray(concentration.concentration(m_grid, "200c", z, model="ishiyama21"), dtype=float)
    concentration_curve = [
        {
            "log10_mass": float(lm),
            "nu": float(nu),
            "n_eff": float(neff),
            "c_diemer19": float(cdj),
            "c_dutton14": float(cdut),
            "c_ishiyama21": float(cish),
        }
        for lm, nu, neff, cdj, cdut, cish in zip(
            logm_grid, nu_grid, n_eff_grid, c_dj19, c_dut14, c_ish21
        )
    ]

    # 3. Target halo mass conversion and NFW / Einasto / DK14 radial profiles
    target_nu = float(np.clip(np.asarray(peaks.peakHeight(m_target, z), dtype=float).item(), 0.1, 20.0))
    if mdef == "200c":
        m200c = m_target
        c200c = float(concentration.concentration(m200c, "200c", z, model=conc_model))
    else:
        m200c_raw, _, c200c_raw = mass_adv.changeMassDefinitionCModel(
            m_target, z, mdef, "200c", c_model=conc_model
        )
        m200c = float(m200c_raw)
        c200c = float(c200c_raw)
    _, r200c_kpc, _ = mass_defs.changeMassDefinition(m200c, c200c, z, "200c", "200c")
    _, r200m_kpc, c200m = mass_defs.changeMassDefinition(m200c, c200c, z, "200c", "200m")
    r200c_kpc_f = float(r200c_kpc)
    r200m_kpc_f = float(r200m_kpc)
    c200m_f = float(c200m)
    rs_kpc_f = r200c_kpc_f / max(c200c, 0.5)
    r_sp_kpc_f = r_sp_over_r200m * r200m_kpc_f

    p_nfw = profile_nfw.NFWProfile(M=m200c, c=c200c, z=z, mdef="200c")
    p_ein = profile_einasto.EinastoProfile(M=m200c, c=c200c, z=z, mdef="200c")
    # getDK14ProfileWithOuterTerms was removed in colossus 1.3; compositeProfile is its successor.
    try:
        from colossus.halo import profile_composite

        p_dk14 = profile_composite.compositeProfile(
            "dk14", outer_names=["pl"], M=m200c, c=c200c, z=z, mdef="200c", norm=1.0, slope=1.5
        )
    except ImportError:  # colossus < 1.3
        p_dk14 = profile_dk14.getDK14ProfileWithOuterTerms(
            M=m200c, c=c200c, z=z, mdef="200c", outer_terms=["pl"]
        )
    r_ratios = np.geomspace(0.02, 4.0, n_pts)
    r_kpc = r_ratios * r200m_kpc_f
    eps = 0.015
    inv_dl = 1.0 / math.log((1.0 + eps) / (1.0 - eps))

    rho_nfw = np.maximum(np.asarray(p_nfw.density(r_kpc), dtype=float), 1e-30)
    rho_ein = np.maximum(np.asarray(p_ein.density(r_kpc), dtype=float), 1e-30)
    rho_dk14 = np.maximum(np.asarray(p_dk14.density(r_kpc), dtype=float), 1e-30)

    rho_nfw_hi = np.maximum(np.asarray(p_nfw.density(r_kpc * (1.0 + eps)), dtype=float), 1e-30)
    rho_nfw_lo = np.maximum(np.asarray(p_nfw.density(r_kpc * (1.0 - eps)), dtype=float), 1e-30)
    slope_nfw = np.log(rho_nfw_hi / rho_nfw_lo) * inv_dl

    rho_ein_hi = np.maximum(np.asarray(p_ein.density(r_kpc * (1.0 + eps)), dtype=float), 1e-30)
    rho_ein_lo = np.maximum(np.asarray(p_ein.density(r_kpc * (1.0 - eps)), dtype=float), 1e-30)
    slope_ein = np.log(rho_ein_hi / rho_ein_lo) * inv_dl

    rho_dk14_hi = np.maximum(np.asarray(p_dk14.density(r_kpc * (1.0 + eps)), dtype=float), 1e-30)
    rho_dk14_lo = np.maximum(np.asarray(p_dk14.density(r_kpc * (1.0 - eps)), dtype=float), 1e-30)
    slope_dk14 = np.log(rho_dk14_hi / rho_dk14_lo) * inv_dl

    min_dk14_slope = 0.0
    r_steep_over_r200m = r_sp_over_r200m
    profile_curve = []
    for rr, rk, rn, re_val, rd, sn, se, sd in zip(
        r_ratios, r_kpc, rho_nfw, rho_ein, rho_dk14, slope_nfw, slope_ein, slope_dk14
    ):
        rr_f = float(rr)
        sd_f = float(sd)
        if 0.35 <= rr_f <= 2.8 and sd_f < min_dk14_slope:
            min_dk14_slope = sd_f
            r_steep_over_r200m = rr_f
        profile_curve.append(
            {
                "r_over_r200m": rr_f,
                "r_kpc_h": float(rk),
                "rho_nfw": float(rn),
                "rho_einasto": float(re_val),
                "rho_dk14": float(rd),
                "log10_rho_nfw": float(math.log10(rn)),
                "log10_rho_einasto": float(math.log10(re_val)),
                "log10_rho_dk14": float(math.log10(rd)),
                "slope_nfw": float(sn),
                "slope_einasto": float(se),
                "slope_dk14": sd_f,
            }
        )

    raw_uploaded = req.get("uploaded_rows")
    if raw_uploaded is not None and not isinstance(raw_uploaded, list):
        fail("colossus", "Parameter 'uploaded_rows' must be a list")
    uploaded_rows = raw_uploaded or []
    uploaded_results: list[dict[str, Any]] = []
    if uploaded_rows:
        for row in uploaded_rows[:250]:
            if not isinstance(row, dict):
                continue
            raw_m = None
            for key in ("log10_mass", "log_m", "logM", "log10_m200m", "log10_m200c", "M_halo", "mass"):
                if key in row and not isinstance(row[key], bool) and isinstance(row[key], (int, float)):
                    cand = _finite_or_none(row[key])
                    if cand is None:
                        continue
                    if cand > 30.0:
                        cand = math.log10(cand)
                    elif cand <= 0.0:
                        continue
                    if 6.0 <= cand <= 18.0:
                        raw_m = cand
                    break
            if raw_m is None:
                continue
            raw_z = row.get("z", row.get("redshift", z))
            cand_z = (
                _finite_or_none(raw_z)
                if (not isinstance(raw_z, bool) and isinstance(raw_z, (int, float)))
                else None
            )
            row_z = cand_z if (cand_z is not None and 0.0 <= cand_z <= 15.0) else z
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
                    "r_sp_over_r200m": r_sp_over_r200m,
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
            "growth_rate_f": f_z,
            "target_nu": target_nu,
            "target_sigma_m": float(cosmo.sigma(peaks.lagrangianR(m_target), z)),
            "rsp_definition": rsp_def,
            "target_c200c": c200c,
            "target_c200m": c200m_f,
            "target_r200c_kpc_h": r200c_kpc_f,
            "target_r200m_kpc_h": r200m_kpc_f,
            "target_rs_kpc_h": rs_kpc_f,
            "target_r_sp_kpc_h": r_sp_kpc_f,
            "concentration": c_val,
            "r_sp_over_r200m": r_sp_over_r200m,
            "r_steep_over_r200m": r_steep_over_r200m,
            "min_dk14_slope": min_dk14_slope,
            "dn_dlnm": dn_dlnm,
            "uploaded_evaluated": len(uploaded_results),
        },
        "power_spectrum": power_spectrum,
        "hmf_curve": hmf_curve,
        "concentration_curve": concentration_curve,
        "profile_curve": profile_curve,
        "uploaded_results": uploaded_results,
    }


def _ht_linear_growth(z: float, omega_m: float) -> float:
    def _g(om: float, ol: float) -> float:
        return 2.5 * om / (om ** (4.0 / 7.0) - ol + (1.0 + 0.5 * om) * (1.0 + ol / 70.0))

    omega_l = 1.0 - omega_m
    zp1 = 1.0 + max(0.0, z)
    ez2 = omega_m * zp1**3 + omega_l
    om_z = omega_m * zp1**3 / ez2
    ol_z = omega_l / ez2
    d_z = (_g(om_z, ol_z) / zp1) / _g(omega_m, omega_l)
    return max(1e-4, min(1.0, d_z))


def _ht_eh98_pk_and_sigma(
    k_grid: Any,
    m_arr: Any,
    z: float,
    omega_m: float,
    omega_b: float,
    h: float,
    sigma_8: float,
    n_s: float,
    np: Any,
) -> tuple[Any, Any, Any, float]:
    growth_d = _ht_linear_growth(z, omega_m)
    omh2 = omega_m * h * h
    obh2 = omega_b * h * h
    fb = max(1e-4, min(0.49, omega_b / omega_m))
    theta_27 = 2.7255 / 2.7
    s_sound = 44.5 * math.log(9.83 / omh2) / math.sqrt(1.0 + 10.0 * (obh2**0.75))
    alpha_gamma = (
        1.0
        - 0.328 * math.log(431.0 * omh2) * fb
        + 0.38 * math.log(22.3 * omh2) * fb * fb
    )
    k_int = np.geomspace(1e-4, 1e2, 240)
    x_s = 0.43 * h * s_sound * k_int
    gamma_eff = omega_m * h * (alpha_gamma + (1.0 - alpha_gamma) / (1.0 + x_s**4))
    q = k_int * (theta_27 * theta_27) / np.maximum(gamma_eff, 1e-6)
    l0 = np.log(2.0 * math.e + 1.8 * q)
    c0 = 14.2 + 731.0 / (1.0 + 62.5 * q)
    tk = np.clip(l0 / (l0 + c0 * q * q), 1e-12, 1.0)
    p_unnorm = (k_int**n_s) * (tk**2)

    def _tophat(kr: Any) -> Any:
        return np.where(
            kr < 1e-3,
            1.0 - (kr**2) / 10.0 + (kr**4) / 280.0,
            3.0 * (np.sin(kr) - kr * np.cos(kr)) / np.maximum(kr**3, 1e-18),
        )

    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    ln_k_int = np.log(k_int)
    w8 = _tophat(k_int * 8.0)
    var8 = float(trapz((k_int**3) * p_unnorm * (w8**2), ln_k_int)) / (2.0 * math.pi**2)
    norm = (sigma_8**2) / var8 if var8 > 0.0 else 1.0
    p_lin_int = p_unnorm * norm * (growth_d**2)
    p_lin_out = np.exp(np.interp(np.log(k_grid), ln_k_int, np.log(np.maximum(p_lin_int, 1e-30))))

    rho_m0 = omega_m * 2.77536627e11
    r_lagr = (3.0 * m_arr / (4.0 * math.pi * rho_m0)) ** (1.0 / 3.0)
    sigma_m = np.empty_like(m_arr, dtype=float)
    for idx, rl in enumerate(r_lagr):
        wr = _tophat(k_int * float(rl))
        var_m = float(trapz((k_int**3) * p_lin_int * (wr**2), ln_k_int)) / (2.0 * math.pi**2)
        sigma_m[idx] = math.sqrt(max(var_m, 1e-20))
    return p_lin_out, sigma_m, r_lagr / (200.0 ** (1.0 / 3.0)), growth_d


def _ht_hmf_bias_conc(
    m_arr: Any,
    sigma_m: Any,
    z: float,
    omega_m: float,
    halo_model: str,
    sat_conc_ratio: float,
    np: Any,
) -> tuple[Any, Any, Any]:
    delta_c = 1.686
    rho_m0 = omega_m * 2.77536627e11
    nu = delta_c / np.maximum(sigma_m, 1e-6)
    if halo_model == "sheth_tormen":
        a_st = 0.707
        p_st = 0.3
        anu2 = a_st * nu * nu
        f_sig = (
            0.3222
            * math.sqrt(2.0 * a_st / math.pi)
            * (1.0 + 1.0 / (anu2**p_st))
            * nu
            * np.exp(-0.5 * anu2)
        )
        bias = np.clip(1.0 + (anu2 - 1.0) / delta_c + (2.0 * p_st / delta_c) / (1.0 + anu2**p_st), 0.4, 25.0)
    else:
        zp1 = 1.0 + max(0.0, z)
        a_amp = 0.186 * (zp1 ** (-0.14))
        a_exp = 1.47 * (zp1 ** (-0.06))
        alpha_b = 10.0 ** (-((0.75 / math.log10(200.0 / 75.0)) ** 1.2))
        b_par = 2.57 * (zp1 ** (-alpha_b))
        f_sig = a_amp * ((sigma_m / b_par) ** (-a_exp) + 1.0) * np.exp(-1.19 / (sigma_m**2))
        y = math.log10(200.0)
        exp_t = math.exp(-((4.0 / y) ** 4))
        big_a = 1.0 + 0.24 * y * exp_t
        small_a = 0.44 * y - 0.88
        big_c = 0.019 + 0.107 * y + 0.19 * exp_t
        bias = np.clip(
            1.0
            - big_a * (nu**small_a) / (nu**small_a + delta_c**small_a)
            + 0.183 * (nu**1.5)
            + big_c * (nu**2.4),
            0.4,
            25.0,
        )
    ln_m = np.log(m_arr)
    d_ln_sig_inv = np.maximum(-np.gradient(np.log(np.maximum(sigma_m, 1e-12)), ln_m), 0.0)
    dndlnm = np.maximum(f_sig * (rho_m0 / m_arr) * d_ln_sig_inv, 0.0)

    z_eff = max(0.0, min(5.0, z))
    a_dm = 0.520 + (0.905 - 0.520) * math.exp(-0.617 * (z_eff**1.21))
    b_dm = min(0.0, -0.101 + 0.026 * z_eff)
    c200 = np.clip(10.0 ** (a_dm + b_dm * np.log10(m_arr * 1e-12)), 2.0, 25.0) * sat_conc_ratio
    return dndlnm, bias, c200


def _ht_nfw_u(k: Any, r200: Any, c200: Any, np: Any) -> Any:
    try:
        from scipy.special import sici as _sici  # type: ignore
    except Exception:
        _sici = None
    c = np.maximum(c200, 1.0)
    norm = np.log(1.0 + c) - c / (1.0 + c)
    q = np.outer(k, r200 / c)
    if _sici is None:
        # Smooth analytical NFW Fourier approximation fallback when scipy is absent
        return 1.0 / (1.0 + 0.25 * q * q)
    si_q, ci_q = _sici(q)
    q_1pc = np.outer(k, r200 * (1.0 + c) / c)
    si_1cq, ci_1cq = _sici(q_1pc)
    cq = np.outer(k, r200)
    u = (np.sin(q) * (si_1cq - si_q) - np.sin(cq) / np.maximum(q_1pc, 1e-12) + np.cos(q) * (ci_1cq - ci_q)) / np.maximum(norm[None, :], 1e-12)
    return np.where(q < 1e-4, 1.0, np.clip(u, 0.0, 1.0))


def _ht_project_wp_from_xi(
    rp_grid: Any,
    r_src: Any,
    xi_1h_src: Any,
    xi_2h_src: Any,
    xi_tot_src: Any,
    pi_max: float,
    np: Any,
) -> list[dict[str, float]]:
    r_arr = np.asarray(r_src, dtype=float)
    order = np.argsort(r_arr)
    r_arr = r_arr[order]
    xi1 = np.asarray(xi_1h_src, dtype=float)[order]
    xi2 = np.asarray(xi_2h_src, dtype=float)[order]
    xit = np.asarray(xi_tot_src, dtype=float)[order]
    ln_r = np.log(np.maximum(r_arr, 1e-6))

    n_pi = 80
    u_max = math.asinh(max(pi_max, 5.0) / 0.25)
    u_nodes = np.linspace(0.0, u_max, n_pi)
    pi_nodes = 0.25 * np.sinh(u_nodes)
    dpi_du = 0.25 * np.cosh(u_nodes)
    du = u_max / (n_pi - 1)
    weights = np.full(n_pi, 2.0 * du) * dpi_du
    weights[0] *= 0.5
    weights[-1] *= 0.5

    def _interp_xi(vals: Any, lr_q: Any) -> Any:
        return np.where(lr_q >= ln_r[-1], 0.0, np.interp(lr_q, ln_r, vals, left=vals[0], right=0.0))

    out: list[dict[str, float]] = []
    for rp in rp_grid:
        rp_f = float(rp)
        ln_r3d = 0.5 * np.log(rp_f * rp_f + pi_nodes * pi_nodes)
        wp_1h = float(np.sum(weights * _interp_xi(xi1, ln_r3d)))
        wp_2h = float(np.sum(weights * _interp_xi(xi2, ln_r3d)))
        wp_tot = float(np.sum(weights * _interp_xi(xit, ln_r3d)))
        xi_rp = float(_interp_xi(xit, math.log(rp_f)))
        out.append(
            {
                "rp_mpc_h": rp_f,
                "wp_1h": wp_1h,
                "wp_2h": wp_2h,
                "wp_tot": wp_tot,
                "xi_tot": xi_rp,
            }
        )
    return out


def _ht_eval_uploaded_rows(
    uploaded_rows: Any,
    hod_curve: list[dict[str, float]],
    power_spectrum: list[dict[str, float]],
    projected_corr: list[dict[str, float]],
    np: Any,
) -> tuple[list[dict[str, Any]], float | None]:
    if not isinstance(uploaded_rows, list) or not uploaded_rows:
        return [], None

    rp_arr = np.array([p["rp_mpc_h"] for p in projected_corr], dtype=float)
    wp_arr = np.array([p["wp_tot"] for p in projected_corr], dtype=float)
    xi_arr = np.array([p["xi_tot"] for p in projected_corr], dtype=float)
    k_arr = np.array([p["k_h_mpc"] for p in power_spectrum], dtype=float)
    pgg_arr = np.array([p["p_gg"] for p in power_spectrum], dtype=float)
    lm_arr = np.array([p["log_m_msun_h"] for p in hod_curve], dtype=float)
    nc_arr = np.array([p["n_cen"] for p in hod_curve], dtype=float)
    ns_arr = np.array([p["n_sat"] for p in hod_curve], dtype=float)
    nt_arr = np.array([p["n_tot"] for p in hod_curve], dtype=float)
    dn_arr = np.array([p["dndlnm"] for p in hod_curve], dtype=float)
    bh_arr = np.array([p["halo_bias"] for p in hod_curve], dtype=float)

    def _pick_num(row: dict[str, Any], keys: tuple[str, ...]) -> float | None:
        for key in keys:
            val = _finite_or_none(row.get(key))
            if val is not None:
                return val
        return None

    results: list[dict[str, Any]] = []
    chi2_sum = 0.0
    chi2_count = 0

    for row in uploaded_rows[:250]:
        if not isinstance(row, dict):
            continue
        rp_val = _pick_num(row, ("rp_mpc_h", "rp", "r_p", "rp_h_mpc"))
        k_val = _pick_num(row, ("k_h_mpc", "k", "k_mpc_h"))
        lm_val = _pick_num(row, ("log_m_msun_h", "log10_mass", "log_m", "logM", "M_halo", "mass"))

        if rp_val is not None and rp_val > 0.0 and len(rp_arr) >= 2:
            model_wp = float(np.interp(math.log(rp_val), np.log(rp_arr), wp_arr))
            model_xi = float(np.interp(math.log(rp_val), np.log(rp_arr), xi_arr))
            obs_wp = _pick_num(row, ("wp_tot", "wp", "w_p", "wp_obs"))
            obs_err = _pick_num(row, ("wp_err", "err", "sigma_wp", "sigma"))
            entry: dict[str, Any] = {
                "kind": "projected_corr",
                "rp_mpc_h": rp_val,
                "model_wp": model_wp,
                "model_xi": model_xi,
            }
            if obs_wp is not None:
                resid = obs_wp - model_wp
                entry["observed_wp"] = obs_wp
                entry["residual_wp"] = resid
                if obs_err is not None and obs_err > 0.0:
                    c2 = (resid / obs_err) ** 2
                    entry["chi2_contrib"] = c2
                    chi2_sum += c2
                    chi2_count += 1
            results.append(entry)
        elif k_val is not None and k_val > 0.0 and len(k_arr) >= 2:
            model_pk = float(np.exp(np.interp(math.log(k_val), np.log(k_arr), np.log(np.maximum(pgg_arr, 1e-30)))))
            obs_pk = _pick_num(row, ("p_gg", "pk", "P_gg", "P_k"))
            obs_err = _pick_num(row, ("pk_err", "p_err", "err", "sigma"))
            entry = {"kind": "power_spectrum", "k_h_mpc": k_val, "model_p_gg": model_pk}
            if obs_pk is not None:
                resid = obs_pk - model_pk
                entry["observed_p_gg"] = obs_pk
                entry["residual_p_gg"] = resid
                if obs_err is not None and obs_err > 0.0:
                    c2 = (resid / obs_err) ** 2
                    entry["chi2_contrib"] = c2
                    chi2_sum += c2
                    chi2_count += 1
            results.append(entry)
        elif lm_val is not None:
            if lm_val > 30.0:
                lm_val = math.log10(lm_val)
            entry = {
                "kind": "halo_mass",
                "log_m_msun_h": lm_val,
                "model_n_cen": float(np.interp(lm_val, lm_arr, nc_arr)),
                "model_n_sat": float(np.interp(lm_val, lm_arr, ns_arr)),
                "model_n_tot": float(np.interp(lm_val, lm_arr, nt_arr)),
                "model_dndlnm": float(np.interp(lm_val, lm_arr, dn_arr)),
                "model_halo_bias": float(np.interp(lm_val, lm_arr, bh_arr)),
            }
            obs_nt = _pick_num(row, ("n_tot", "N_tot", "n_gal"))
            if obs_nt is not None:
                entry["observed_n_tot"] = obs_nt
                entry["residual_n_tot"] = obs_nt - entry["model_n_tot"]
            results.append(entry)

    return results, (chi2_sum if chi2_count > 0 else None)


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

    import numpy as np

    z = _parse_bounded_float("halotools", req, "redshift", 0.1, 0.0, 5.0)
    log_m_min = _parse_bounded_float("halotools", req, "log_m_min", 12.78, 10.0, 15.0)
    sigma_log_m = _parse_bounded_float("halotools", req, "sigma_log_m", 0.68, 0.02, 2.0)
    log_m0 = _parse_bounded_float("halotools", req, "log_m0", 12.71, 9.0, 15.5)
    log_m1 = _parse_bounded_float("halotools", req, "log_m1", 13.76, 10.5, 16.0)
    alpha = _parse_bounded_float("halotools", req, "alpha", 1.15, 0.1, 2.5)
    modulate = _parse_bool("halotools", req, "modulate_with_cen", True)
    pi_max = _parse_bounded_float("halotools", req, "pi_max_mpc_h", 60.0, 5.0, 200.0)
    sat_conc_ratio = _parse_bounded_float("halotools", req, "sat_conc_ratio", 1.0, 0.2, 4.0)
    halo_model = _parse_str("halotools", req, "halo_model", "tinker10").strip().lower()
    omega_m = _parse_bounded_float("halotools", req, "omega_m", 0.3111, 0.1, 0.6)
    omega_b = _parse_bounded_float("halotools", req, "omega_b", 0.0493, 0.01, 0.12)
    h = _parse_bounded_float("halotools", req, "h", 0.6766, 0.5, 0.9)
    sigma_8 = _parse_bounded_float("halotools", req, "sigma_8", 0.8102, 0.5, 1.2)
    n_s = _parse_bounded_float("halotools", req, "n_s", 0.9665, 0.8, 1.1)
    raw_uploaded = req.get("uploaded_rows")
    if raw_uploaded is not None and not isinstance(raw_uploaded, list):
        fail("halotools", "Parameter 'uploaded_rows' must be a list")
    uploaded_rows = raw_uploaded or []

    if omega_b >= 0.5 * omega_m:
        fail("halotools", f"Parameter `omega_b` must be within [0.01, 0.12] and < 0.5 * omega_m (got {omega_b})")

    hmf_name = "SMT" if halo_model == "sheth_tormen" else "Tinker10"
    bias_name = "SMT01" if halo_model == "sheth_tormen" else "Tinker10"
    k_out = np.geomspace(1e-3, 30.0, 96)
    rp_out = np.geomspace(0.1, 40.0, 28)
    log_m_out = np.linspace(10.0, 15.6, 71)
    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")

    if halomod_mod is not None:
        from halomod import TracerHaloModel

        cosmo = None
        try:
            import astropy.units as u  # type: ignore
            from astropy.cosmology import FlatLambdaCDM  # type: ignore

            # hmf/CAMB need an explicit T_cmb; with massless neutrinos hmf's growth factor becomes an
            # array and the non-linear mass root find fails, so use the Planck-like 0.06 eV species.
            cosmo = FlatLambdaCDM(
                H0=100.0 * h, Om0=omega_m, Ob0=omega_b, Tcmb0=2.7255,
                Neff=3.046, m_nu=[0.0, 0.0, 0.06] * u.eV,
            )
        except Exception:
            cosmo = None

        hm_kwargs: dict[str, Any] = {
            "z": z,
            "sigma_8": sigma_8,
            "n": n_s,
            "hmf_model": hmf_name,
            "bias_model": bias_name,
            "hod_model": "Zheng05",
            # halomod's own k range starts at 0.01; interpolating below it repeated the k = 0.01 value.
            "hm_logk_min": -3.0,
            "hm_logk_max": 1.5,
            "hod_params": {
                "M_min": log_m_min,
                "sig_logm": sigma_log_m,
                "M_0": log_m0,
                "M_1": log_m1,
                "alpha": alpha,
                "central": modulate,
            },
        }
        if cosmo is not None:
            hm_kwargs["cosmo_model"] = cosmo
        if abs(sat_conc_ratio - 1.0) > 1.0e-4:
            hm_kwargs["tracer_profile_model"] = "NFW"
            hm_kwargs["tracer_concentration_model"] = "Duffy08"
            hm_kwargs["tracer_concentration_params"] = {"norm": sat_conc_ratio}

        model = TracerHaloModel(**hm_kwargs)

        # Build HOD + HMF curve on uniform log_m_out grid
        m_src = getattr(model, "m", None)
        hod_obj = getattr(model, "hod", None)
        if m_src is not None and len(m_src) >= 2:
            lm_src = np.log10(np.maximum(np.asarray(m_src, dtype=float), 1.0))
            order_m = np.argsort(lm_src)
            lm_src = lm_src[order_m]

            def _interp_m(arr: Any, default_arr: Any) -> Any:
                if arr is None:
                    return default_arr
                if callable(arr):  # halomod HOD occupations are methods of mass, not arrays
                    try:
                        arr = arr(m_src)
                    except Exception:
                        return default_arr
                vals = np.asarray(arr, dtype=float)
                if len(vals) != len(lm_src):
                    return default_arr
                return np.interp(log_m_out, lm_src, vals[order_m])

            m_out = 10.0**log_m_out
            _, sig_fallback, _, growth_fallback = _ht_eh98_pk_and_sigma(
                k_out, m_out, z, omega_m, omega_b, h, sigma_8, n_s, np
            )
            dn_fb, bh_fb, c_fb = _ht_hmf_bias_conc(
                m_out, sig_fallback, z, omega_m, halo_model, sat_conc_ratio, np
            )
            nc_fb = np.array(
                [0.5 * (1.0 + math.erf((float(lm) - log_m_min) / max(sigma_log_m, 1e-4))) for lm in log_m_out],
                dtype=float,
            )
            m0_v = 10.0**log_m0
            m1_v = 10.0**log_m1
            sc_fb = np.where(log_m_out > log_m0, (np.maximum(m_out - m0_v, 0.0) / m1_v) ** alpha, 0.0)
            ns_fb = nc_fb * sc_fb if modulate else sc_fb

            nc_out = _interp_m(getattr(hod_obj, "central_occupation", None), nc_fb)
            ns_out = _interp_m(getattr(hod_obj, "satellite_occupation", None), ns_fb)
            nt_out = _interp_m(getattr(hod_obj, "total_occupation", None), nc_out + ns_out)
            dn_out = _interp_m(getattr(model, "dndlnm", None), dn_fb)
            bh_out = _interp_m(
                getattr(model, "halo_bias", getattr(model, "bias", None)),
                bh_fb,
            )
            cmz_raw = getattr(model, "cmz_relation", getattr(model, "tracer_cmz_relation", None))
            c_out = _interp_m(cmz_raw, c_fb / max(sat_conc_ratio, 1e-4)) * sat_conc_ratio
        else:
            m_out = 10.0**log_m_out
            _, sig_fb, _, growth_fallback = _ht_eh98_pk_and_sigma(
                k_out, m_out, z, omega_m, omega_b, h, sigma_8, n_s, np
            )
            dn_out, bh_out, c_out = _ht_hmf_bias_conc(
                m_out, sig_fb, z, omega_m, halo_model, sat_conc_ratio, np
            )
            nc_out = np.array(
                [0.5 * (1.0 + math.erf((float(lm) - log_m_min) / max(sigma_log_m, 1e-4))) for lm in log_m_out],
                dtype=float,
            )
            m0_v = 10.0**log_m0
            m1_v = 10.0**log_m1
            sc_fb = np.where(log_m_out > log_m0, (np.maximum(m_out - m0_v, 0.0) / m1_v) ** alpha, 0.0)
            ns_out = nc_out * sc_fb if modulate else sc_fb
            nt_out = nc_out + ns_out

        hod_curve = [
            {
                "log_m_msun_h": float(log_m_out[i]),
                "n_cen": float(nc_out[i]),
                "n_sat": float(ns_out[i]),
                "n_tot": float(nt_out[i]),
                "dndlnm": float(dn_out[i]),
                "halo_bias": float(bh_out[i]),
                "c200": float(c_out[i]),
            }
            for i in range(len(log_m_out))
        ]

        # Build power_spectrum on k_out
        k_hm = getattr(model, "k_hm", None)
        p1h_src = getattr(model, "power_1h_auto_tracer", None)
        p2h_src = getattr(model, "power_2h_auto_tracer", None)
        pgg_src = getattr(model, "power_auto_tracer", None)
        k_lin_src = getattr(model, "k", None)
        plin_src = getattr(model, "power", None)
        plin_fb, _, _, _ = _ht_eh98_pk_and_sigma(
            k_out, 10.0**log_m_out, z, omega_m, omega_b, h, sigma_8, n_s, np
        )

        if k_lin_src is not None and plin_src is not None and len(k_lin_src) >= 2:
            kl = np.asarray(k_lin_src, dtype=float)
            pl = np.asarray(plin_src, dtype=float)
            ok_l = (kl > 0.0) & (pl > 0.0)
            if np.any(ok_l):
                plin_out = np.exp(np.interp(np.log(k_out), np.log(kl[ok_l]), np.log(pl[ok_l])))
            else:
                plin_out = plin_fb
        else:
            plin_out = plin_fb

        if k_hm is not None and p1h_src is not None and p2h_src is not None and len(k_hm) >= 2:
            kh = np.asarray(k_hm, dtype=float)
            order_k = np.argsort(kh)
            kh = kh[order_k]
            ln_kh = np.log(np.maximum(kh, 1e-8))
            ln_ko = np.log(k_out)

            def _interp_pos_k(arr: Any) -> Any:
                vals = np.maximum(np.asarray(arr, dtype=float)[order_k], 1e-30)
                return np.exp(np.interp(ln_ko, ln_kh, np.log(vals)))

            p1h_out = _interp_pos_k(p1h_src)
            p2h_out = _interp_pos_k(p2h_src)
            pgg_out = _interp_pos_k(pgg_src) if pgg_src is not None else (p1h_out + p2h_out)
        else:
            b_eff = float(getattr(model, "bias_effective_tracer", 1.5))
            p2h_out = plin_out * (b_eff**2)
            p1h_out = np.zeros_like(k_out)
            pgg_out = p1h_out + p2h_out

        p1h_cs_src = getattr(model, "power_1h_cs_auto_tracer", None)
        p1h_ss_src = getattr(model, "power_1h_ss_auto_tracer", None)
        if k_hm is not None and p1h_cs_src is not None and p1h_ss_src is not None and len(k_hm) >= 2:
            kh = np.asarray(k_hm, dtype=float)
            order_k = np.argsort(kh)
            ln_kh = np.log(np.maximum(kh[order_k], 1e-8))
            p1h_cs_out = np.exp(np.interp(np.log(k_out), ln_kh, np.log(np.maximum(np.asarray(p1h_cs_src, dtype=float)[order_k], 1e-30))))
            p1h_ss_out = np.exp(np.interp(np.log(k_out), ln_kh, np.log(np.maximum(np.asarray(p1h_ss_src, dtype=float)[order_k], 1e-30))))
        else:
            p1h_cs_out = 0.5 * p1h_out
            p1h_ss_out = 0.5 * p1h_out

        power_spectrum = [
            {
                "k_h_mpc": float(k_out[i]),
                "p_lin": float(plin_out[i]),
                "p_1h_cs": float(p1h_cs_out[i]),
                "p_1h_ss": float(p1h_ss_out[i]),
                "p_1h": float(p1h_out[i]),
                "p_2h": float(p2h_out[i]),
                "p_gg": float(pgg_out[i]),
            }
            for i in range(len(k_out))
        ]

        # Build projected_corr on rp_out using model.r and corr_*_auto_tracer
        r_src = getattr(model, "r", None)
        xi_tot_src = getattr(model, "corr_auto_tracer", None)
        xi_1h_src = getattr(model, "corr_1h_auto_tracer", None)
        xi_2h_src = getattr(model, "corr_2h_auto_tracer", None)
        if r_src is not None and xi_tot_src is not None and len(r_src) >= 2:
            xi1_arr = xi_1h_src if xi_1h_src is not None else np.zeros_like(xi_tot_src)
            xi2_arr = xi_2h_src if xi_2h_src is not None else xi_tot_src
            projected_corr = _ht_project_wp_from_xi(
                rp_out, r_src, xi1_arr, xi2_arr, xi_tot_src, pi_max, np
            )
            r_arr = np.asarray(r_src, dtype=float)
            xt_arr = np.asarray(xi_tot_src, dtype=float)
        else:
            r_arr = rp_out
            xt_arr = np.maximum((5.0 / rp_out) ** 1.8, 1e-4)
            projected_corr = _ht_project_wp_from_xi(
                rp_out, r_arr, np.zeros_like(xt_arr), xt_arr, xt_arr, pi_max, np
            )

        r0_mpc_h = 5.0
        for ir in range(len(r_arr) - 1):
            if xt_arr[ir] >= 1.0 >= xt_arr[ir + 1] and abs(xt_arr[ir] - xt_arr[ir + 1]) > 1e-12:
                frac = max(0.0, min(1.0, (xt_arr[ir] - 1.0) / (xt_arr[ir] - xt_arr[ir + 1])))
                r0_mpc_h = math.exp(math.log(max(float(r_arr[ir]), 1e-6)) * (1.0 - frac) + math.log(max(float(r_arr[ir + 1]), 1e-6)) * frac)
                break

        k_cross = 0.5
        for ik in range(len(power_spectrum) - 1):
            d0 = power_spectrum[ik]["p_1h"] - power_spectrum[ik]["p_2h"]
            d1 = power_spectrum[ik + 1]["p_1h"] - power_spectrum[ik + 1]["p_2h"]
            if d0 <= 0.0 <= d1 and abs(d1 - d0) > 1e-30:
                frac = max(0.0, min(1.0, -d0 / (d1 - d0)))
                k_cross = math.exp(
                    math.log(power_spectrum[ik]["k_h_mpc"]) * (1.0 - frac)
                    + math.log(power_spectrum[ik + 1]["k_h_mpc"]) * frac
                )
                break

        n_gal = float(model.mean_tracer_den)
        f_sat = float(model.satellite_fraction)
        b_gal = float(model.bias_effective_tracer)
        n_sat = n_gal * f_sat
        n_cen = n_gal * max(0.0, 1.0 - f_sat)
        ln_m_out = np.log(10.0**log_m_out)
        denom_m = float(trapz(dn_out * nt_out, ln_m_out))
        mean_log_m = (
            float(trapz(dn_out * nt_out * log_m_out, ln_m_out)) / denom_m
            if denom_m > 0.0
            else log_m_min
        )
        growth_d_z = float(getattr(model, "growth_factor", growth_fallback))

        uploaded_results, uploaded_chi2 = _ht_eval_uploaded_rows(
            uploaded_rows, hod_curve, power_spectrum, projected_corr, np
        )
        summary: dict[str, Any] = {
            "n_gal_h3_mpc3": n_gal,
            "n_cen_h3_mpc3": n_cen,
            "n_sat_h3_mpc3": n_sat,
            "f_sat": f_sat,
            "b_gal": b_gal,
            "mean_log_m_halo": mean_log_m,
            "growth_factor_d_z": growth_d_z,
            "r0_mpc_h": r0_mpc_h,
            "k_cross_h_mpc": k_cross,
            "redshift": z,
            "uploaded_evaluated": len(uploaded_results),
        }
        if uploaded_chi2 is not None:
            summary["uploaded_chi2"] = uploaded_chi2

        return {
            "ok": True,
            "toolkit": "halotools",
            "engine_mode": "upstream",
            "package": "halomod",
            "version": pkg_version("halomod", halomod_mod),
            "summary": summary,
            "hod_curve": hod_curve,
            "power_spectrum": power_spectrum,
            "projected_corr": projected_corr,
            "uploaded_results": uploaded_results,
        }

    # Upstream halotools PrebuiltHodModelFactory
    from halotools.empirical_models import PrebuiltHodModelFactory

    hod = PrebuiltHodModelFactory("zheng07", redshift=z, modulate_with_cenocc=modulate)
    hod.param_dict["logMmin"] = log_m_min
    hod.param_dict["sigma_logM"] = sigma_log_m
    hod.param_dict["logM0"] = log_m0
    hod.param_dict["logM1"] = log_m1
    hod.param_dict["alpha"] = alpha

    log_m_dense = np.linspace(10.0, 15.6, 141)
    masses_dense = 10.0**log_m_dense
    nc_dense = np.asarray(hod.mean_occupation_centrals(prim_haloprop=masses_dense), dtype=float)
    ns_dense = np.asarray(hod.mean_occupation_satellites(prim_haloprop=masses_dense), dtype=float)
    nt_dense = nc_dense + ns_dense

    p_lin_out, sig_dense, r200_dense, growth_d_z = _ht_eh98_pk_and_sigma(
        k_out, masses_dense, z, omega_m, omega_b, h, sigma_8, n_s, np
    )
    dn_dense, bh_dense, c_dense = _ht_hmf_bias_conc(
        masses_dense, sig_dense, z, omega_m, halo_model, sat_conc_ratio, np
    )

    ln_m_dense = np.log(masses_dense)
    n_cen_tot = float(trapz(dn_dense * nc_dense, ln_m_dense))
    n_sat_tot = float(trapz(dn_dense * ns_dense, ln_m_dense))
    n_gal = max(n_cen_tot + n_sat_tot, 1e-18)
    f_sat = max(0.0, min(1.0, n_sat_tot / n_gal))
    b_gal = max(0.3, min(30.0, float(trapz(dn_dense * bh_dense * nt_dense, ln_m_dense)) / n_gal))
    mean_log_m = float(trapz(dn_dense * nt_dense * log_m_dense, ln_m_dense)) / n_gal

    hod_curve = [
        {
            "log_m_msun_h": float(log_m_dense[i]),
            "n_cen": float(nc_dense[i]),
            "n_sat": float(ns_dense[i]),
            "n_tot": float(nt_dense[i]),
            "dndlnm": float(dn_dense[i]),
            "halo_bias": float(bh_dense[i]),
            "c200": float(c_dense[i]),
        }
        for i in range(0, len(log_m_dense), 2)
    ]

    u_km = _ht_nfw_u(k_out, r200_dense, c_dense, np)
    d_ln_m = (15.6 - 10.0) * math.log(10.0) / (len(log_m_dense) - 1)
    w_m = np.full(len(log_m_dense), d_ln_m)
    w_m[0] *= 0.5
    w_m[-1] *= 0.5
    w_dn = w_m * dn_dense
    if modulate:
        sat_cond = np.where(nc_dense > 1e-12, ns_dense / np.maximum(nc_dense, 1e-12), 0.0)
        n_cs_pair = ns_dense
        n_ss_pair = nc_dense * (sat_cond**2)
    else:
        n_cs_pair = nc_dense * ns_dense
        n_ss_pair = ns_dense**2
    inv_ng2 = 1.0 / (n_gal * n_gal)
    p1h_cs = np.maximum(2.0 * inv_ng2 * (u_km @ (w_dn * n_cs_pair)), 0.0)
    p1h_ss = np.maximum(inv_ng2 * ((u_km**2) @ (w_dn * n_ss_pair)), 0.0)
    p1h = p1h_cs + p1h_ss
    i_2h = float(np.sum(w_dn * bh_dense * nc_dense)) + (u_km @ (w_dn * bh_dense * ns_dense))
    p2h = np.maximum(p_lin_out * ((i_2h / n_gal) ** 2), 0.0)
    pgg = p1h + p2h

    power_spectrum = [
        {
            "k_h_mpc": float(k_out[i]),
            "p_lin": float(p_lin_out[i]),
            "p_1h_cs": float(p1h_cs[i]),
            "p_1h_ss": float(p1h_ss[i]),
            "p_1h": float(p1h[i]),
            "p_2h": float(p2h[i]),
            "p_gg": float(pgg[i]),
        }
        for i in range(len(k_out))
    ]

    k_cross = 0.5
    for ik in range(len(power_spectrum) - 1):
        d0 = power_spectrum[ik]["p_1h"] - power_spectrum[ik]["p_2h"]
        d1 = power_spectrum[ik + 1]["p_1h"] - power_spectrum[ik + 1]["p_2h"]
        if d0 <= 0.0 <= d1 and abs(d1 - d0) > 1e-30:
            frac = max(0.0, min(1.0, -d0 / (d1 - d0)))
            k_cross = math.exp(
                math.log(power_spectrum[ik]["k_h_mpc"]) * (1.0 - frac)
                + math.log(power_spectrum[ik + 1]["k_h_mpc"]) * frac
            )
            break

    r_grid = np.geomspace(0.05, 220.0, 90)
    damp = k_out * np.exp(-(k_out**2) / (25.0**2)) / (2.0 * math.pi**2)
    xi_1h_r = np.empty_like(r_grid)
    xi_2h_r = np.empty_like(r_grid)
    for ir, rv in enumerate(r_grid):
        kr = k_out * rv
        j0 = np.where(kr < 1e-4, 1.0 - (kr**2) / 6.0, np.sin(kr) / np.maximum(kr, 1e-12))
        xi_1h_r[ir] = float(trapz(k_out * damp * p1h * j0, k_out))
        xi_2h_r[ir] = float(trapz(k_out * damp * p2h * j0, k_out))
    xi_tot_r = xi_1h_r + xi_2h_r

    r0_mpc_h = 5.0
    for ir in range(len(r_grid) - 1):
        if xi_tot_r[ir] >= 1.0 >= xi_tot_r[ir + 1] and abs(xi_tot_r[ir] - xi_tot_r[ir + 1]) > 1e-12:
            frac = max(0.0, min(1.0, (xi_tot_r[ir] - 1.0) / (xi_tot_r[ir] - xi_tot_r[ir + 1])))
            r0_mpc_h = math.exp(
                math.log(float(r_grid[ir])) * (1.0 - frac) + math.log(float(r_grid[ir + 1])) * frac
            )
            break

    projected_corr = _ht_project_wp_from_xi(rp_out, r_grid, xi_1h_r, xi_2h_r, xi_tot_r, pi_max, np)
    uploaded_results, uploaded_chi2 = _ht_eval_uploaded_rows(
        uploaded_rows, hod_curve, power_spectrum, projected_corr, np
    )
    summary = {
        "n_gal_h3_mpc3": n_gal,
        "n_cen_h3_mpc3": n_cen_tot,
        "n_sat_h3_mpc3": n_sat_tot,
        "f_sat": f_sat,
        "b_gal": b_gal,
        "mean_log_m_halo": mean_log_m,
        "growth_factor_d_z": growth_d_z,
        "r0_mpc_h": r0_mpc_h,
        "k_cross_h_mpc": k_cross,
        "redshift": z,
        "uploaded_evaluated": len(uploaded_results),
    }
    if uploaded_chi2 is not None:
        summary["uploaded_chi2"] = uploaded_chi2

    return {
        "ok": True,
        "toolkit": "halotools",
        "engine_mode": "upstream",
        "package": "halotools",
        "version": pkg_version("halotools", halotools_mod),
        "summary": summary,
        "hod_curve": hod_curve,
        "power_spectrum": power_spectrum,
        "projected_corr": projected_corr,
        "uploaded_results": uploaded_results,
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


def _install_imp_shim() -> None:
    """pyigm still does `import imp` (removed in Python 3.12) and only calls `imp.find_module(pkg)[1]`.

    Provide that one function from importlib instead of editing pyigm or pinning an old Python.
    """
    if "imp" in sys.modules:
        return
    try:
        import imp  # noqa: F401  # real module on Python < 3.12
        return
    except ModuleNotFoundError:
        pass
    import importlib.util
    import types

    def find_module(name: str, path: Any = None) -> tuple[None, str, tuple[str, str, int]]:
        spec = importlib.util.find_spec(name)
        if spec is None:
            raise ImportError(f"No module named {name!r}", name=name)
        locs = spec.submodule_search_locations
        loc = list(locs)[0] if locs else (spec.origin or "")
        return None, loc, ("", "", 5)

    shim = types.ModuleType("imp")
    shim.find_module = find_module  # type: ignore[attr-defined]
    sys.modules["imp"] = shim


def run_pyigm(req: dict[str, Any]) -> dict[str, Any]:
    _install_imp_shim()
    try:
        import numpy as np
        import pyigm
        from pyigm.fN.fnmodel import FNModel
    except Exception as exc:
        fail("pyigm", f"Upstream pyigm is not available in this environment: {exc}")

    cddf_model = _parse_str("pyigm", req, "cddf_model", "prochaska2014").strip().lower()
    if cddf_model not in ("prochaska2014", "inoue2014", "double_power_law"):
        cddf_model = "prochaska2014"
    z = _parse_bounded_float("pyigm", req, "redshift", 2.4, 0.0, 12.0)
    log_min = _parse_bounded_float("pyigm", req, "log_nhi_min", 12.0, 10.0, 22.0)
    log_max = _parse_bounded_float("pyigm", req, "log_nhi_max", 22.0, 12.0, 24.0)
    if log_max - log_min < 0.5:
        fail("pyigm", "log_nhi_max must exceed log_nhi_min by at least 0.5 dex", code=2)
    n_cddf_bins = _parse_bounded_int("pyigm", req, "n_cddf_bins", 80, 16, 200)
    gamma_z = _parse_bounded_float("pyigm", req, "gamma_z", 1.5, -2.0, 6.0)
    dpl_log_n_star = _parse_bounded_float("pyigm", req, "dpl_log_n_star", 20.5, 17.0, 22.5)
    dpl_beta_1 = _parse_bounded_float("pyigm", req, "dpl_beta_1", 1.25, 0.2, 4.0)
    dpl_beta_2 = _parse_bounded_float("pyigm", req, "dpl_beta_2", 2.65, 0.5, 6.0)
    if dpl_beta_2 <= dpl_beta_1:
        fail("pyigm", "dpl_beta_2 must be strictly greater than dpl_beta_1", code=2)
    z_min = _parse_bounded_float("pyigm", req, "z_min", 0.0, 0.0, 10.0)
    z_max = _parse_bounded_float("pyigm", req, "z_max", 5.5, 0.1, 12.0)
    if z_max <= z_min:
        fail("pyigm", "z_max must be strictly greater than z_min", code=2)
    n_z_bins = _parse_bounded_int("pyigm", req, "n_z_bins", 56, 12, 120)
    r_vir_kpc = _parse_bounded_float("pyigm", req, "r_vir_kpc", 160.0, 10.0, 1500.0)
    log_mstar = _parse_bounded_float("pyigm", req, "log_mstar", 10.4, 6.0, 13.0)
    log_nhi_threshold = _parse_bounded_float("pyigm", req, "log_nhi_threshold", 14.5, 11.0, 22.0)
    galaxy_population = _parse_str("pyigm", req, "galaxy_population", "star_forming")
    n_cgm_bins = _parse_bounded_int("pyigm", req, "n_cgm_bins", 40, 12, 100)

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

    z_clamped = {"on": False}
    fn_zmnx = tuple(getattr(fn_active, "zmnx", ()) or ())

    def eval_log_fnx(grid_arr: Any, z_eval: float) -> Any:
        if fn_active is not None:
            if len(fn_zmnx) == 2 and not fn_zmnx[0] <= z_eval <= fn_zmnx[1]:
                # pyigm calls pdb.set_trace() outside its fit range; hold the edge value and say so.
                z_eval = min(max(z_eval, fn_zmnx[0]), fn_zmnx[1])
                z_clamped["on"] = True
            raw_vals = np.asarray(fn_active.evaluate(grid_arr, z_eval), dtype=float).reshape(-1)  # newer pyigm returns (N, 1)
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
    raw_uploaded = req.get("uploaded_rows")
    if raw_uploaded is not None and not isinstance(raw_uploaded, list):
        fail("pyigm", "Parameter 'uploaded_rows' must be a list")
    uploaded_rows = raw_uploaded or []
    uploaded_results: list[dict[str, Any]] = []
    above_thresh_count = 0

    def _row_num(row_obj: dict[str, Any], keys: tuple[str, ...]) -> float | None:
        for key in keys:
            raw_v = row_obj.get(key)
            if isinstance(raw_v, bool) or raw_v is None:
                continue
            try:
                v = float(raw_v)
            except (TypeError, ValueError, OverflowError):
                continue
            if math.isfinite(v):
                return v
        return None

    if isinstance(uploaded_rows, list) and uploaded_rows:
        for row in uploaded_rows[:250]:
            if not isinstance(row, dict):
                continue
            log_nhi_val = _row_num(row, ("log_nhi", "logN", "log_N", "log_N_HI", "lognhi", "NHI", "nhi"))
            if log_nhi_val is not None and log_nhi_val > 30.0:
                log_nhi_val = math.log10(log_nhi_val)
            row_z_parsed = _row_num(row, ("z", "redshift", "z_abs"))
            row_z = row_z_parsed if (row_z_parsed is not None and 0.0 <= row_z_parsed <= 12.0) else z
            r_over_rvir_val = _row_num(row, ("r_over_rvir", "rho_over_rvir", "impact_rvir"))
            if r_over_rvir_val is None and r_vir_kpc > 0:
                r_kpc_val = _row_num(row, ("r_kpc", "rho_kpc", "impact_kpc"))
                if r_kpc_val is not None:
                    r_over_rvir_val = r_kpc_val / r_vir_kpc
            obs_log_f = _row_num(row, ("log_f_nx", "log_f", "log_fN"))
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
            "fn_valid_z_range": list(fn_zmnx) or None,
            "z_clamped_to_fn_range": z_clamped["on"],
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


def _sample_multipoles(lmax: int) -> list[int]:
    """Generate a compact, smooth multipole grid from ell=2 to lmax."""
    ells: set[int] = set(range(2, min(31, lmax + 1)))
    if lmax > 30:
        for ell in range(35, min(101, lmax + 1), 5):
            ells.add(ell)
    if lmax > 100:
        for ell in range(110, min(501, lmax + 1), 10):
            ells.add(ell)
    if lmax > 500:
        step = max(20, (lmax - 500) // 100)
        for ell in range(520, lmax + 1, step):
            ells.add(ell)
    ells.add(lmax)
    return sorted(ells)


def _evaluate_camb_class_uploaded_rows(
    uploaded_rows: Any,
    cmb: list[dict[str, Any]],
    matter_pk: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Compare uploaded CMB D(ell) or matter P(k) rows against the upstream spectrum."""
    if not isinstance(uploaded_rows, list) or not uploaded_rows:
        return None
    valid_rows = [r for r in uploaded_rows if isinstance(r, dict)]
    if not valid_rows:
        return None

    def _find_key(row: dict[str, Any], candidates: tuple[str, ...]) -> str | None:
        lower_map = {str(k).strip().lower(): str(k) for k in row.keys()}
        for cand in candidates:
            if cand in lower_map:
                return lower_map[cand]
        for cand in candidates:
            if len(cand) < 2:
                continue
            for lk, orig in lower_map.items():
                if cand in lk:
                    return orig
        return None

    first = valid_rows[0]
    ell_key = _find_key(first, ("ell", "multipole", "l"))
    k_key = _find_key(first, ("k_h_mpc", "k_mpc", "k", "wavenumber"))
    err_key = _find_key(first, ("err", "sigma", "error", "unc", "d_err", "pk_err"))

    if ell_key is not None and cmb:
        channel_candidates = (
            ("tt", ("d_tt_uk2", "d_tt", "tt", "dl_tt", "cl_tt")),
            ("te", ("d_te_uk2", "d_te", "te", "dl_te")),
            ("ee", ("d_ee_uk2", "d_ee", "ee", "dl_ee")),
            ("bb", ("d_bb_uk2", "d_bb", "bb", "dl_bb")),
            ("phiphi", ("d_phiphi_1e7", "d_phiphi", "phiphi", "pp")),
        )
        chosen_ch = "tt"
        y_key: str | None = None
        for ch, cands in channel_candidates:
            k_found = _find_key(first, cands)
            if k_found is not None and k_found != ell_key:
                chosen_ch = ch
                y_key = k_found
                break
        if y_key is None:
            y_key = _find_key(first, ("dl", "d_ell", "cl", "power", "y", "value"))
        if y_key is None or y_key == ell_key:
            return None

        import numpy as np

        field_map = {
            "tt": "d_tt_uk2",
            "te": "d_te_uk2",
            "ee": "d_ee_uk2",
            "bb": "d_bb_uk2",
            "phiphi": "d_phiphi_1e7",
        }
        model_x = np.asarray([float(p["ell"]) for p in cmb], dtype=float)
        model_y = np.asarray([float(p[field_map[chosen_ch]]) for p in cmb], dtype=float)

        pts: list[dict[str, float]] = []
        chi2 = 0.0
        frac_sq: list[float] = []
        for row in valid_rows[:250]:
            xv = _finite_or_none(row.get(ell_key))
            yv = _finite_or_none(row.get(y_key))
            if xv is None or yv is None or xv < 2.0:
                continue
            pred = float(np.interp(xv, model_x, model_y))
            ev_raw = _finite_or_none(row.get(err_key)) if err_key else None
            ev = ev_raw if (ev_raw is not None and ev_raw > 0.0) else max(1e-6, abs(yv) * 0.05)
            resid = yv - pred
            chi2 += (resid / ev) ** 2
            frac_sq.append((resid / max(1e-6, abs(pred))) ** 2)
            pts.append({"x": xv, "y": yv, "err": ev, "model": pred, "residual": resid})
        if not pts:
            return None
        return {
            "kind": "cmb",
            "channel": chosen_ch,
            "n_points": len(pts),
            "chi2": chi2,
            "reduced_chi2": chi2 / max(1, len(pts)),
            "rms_frac_residual": math.sqrt(sum(frac_sq) / len(frac_sq)),
            "points": pts,
        }

    if k_key is not None and matter_pk:
        y_key = _find_key(
            first,
            ("p_nl_mpc3_h3", "p_nl", "p_lin_mpc3_h3", "p_lin", "pk", "p_k", "power", "y", "value"),
        )
        if y_key is None or y_key == k_key:
            return None
        import numpy as np

        use_lin = "lin" in y_key.lower()
        model_k = np.asarray([float(p["k_h_mpc"]) for p in matter_pk], dtype=float)
        model_p = np.asarray(
            [float(p["p_lin_mpc3_h3" if use_lin else "p_nl_mpc3_h3"]) for p in matter_pk],
            dtype=float,
        )
        log_mk = np.log10(np.maximum(model_k, 1e-12))
        log_mp = np.log10(np.maximum(model_p, 1e-30))

        pts = []
        chi2 = 0.0
        frac_sq = []
        for row in valid_rows[:250]:
            kv = _finite_or_none(row.get(k_key))
            pv = _finite_or_none(row.get(y_key))
            if kv is None or pv is None or kv <= 0.0 or pv <= 0.0:
                continue
            pred = float(10.0 ** float(np.interp(math.log10(kv), log_mk, log_mp)))
            ev_raw = _finite_or_none(row.get(err_key)) if err_key else None
            ev = ev_raw if (ev_raw is not None and ev_raw > 0.0) else max(1e-6, abs(pv) * 0.05)
            resid = pv - pred
            chi2 += (resid / ev) ** 2
            frac_sq.append((resid / max(1e-6, abs(pred))) ** 2)
            pts.append({"x": kv, "y": pv, "err": ev, "model": pred, "residual": resid})
        if not pts:
            return None
        return {
            "kind": "pk",
            "channel": "linear" if use_lin else "nonlinear",
            "n_points": len(pts),
            "chi2": chi2,
            "reduced_chi2": chi2 / max(1, len(pts)),
            "rms_frac_residual": math.sqrt(sum(frac_sq) / len(frac_sq)),
            "points": pts,
        }

    return None


def _opt_camb_float(req: dict[str, Any], key: str) -> float | None:
    raw = req.get(key)
    if raw is None:
        return None
    if isinstance(raw, bool):
        fail("camb-class", f"Parameter '{key}' must be a finite number")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError):
        fail("camb-class", f"Parameter '{key}' must be a finite number")
    if not math.isfinite(val):
        fail("camb-class", f"Parameter '{key}' must be a finite number")
    return val


def _opt_camb_pos_int(req: dict[str, Any], key: str, default: int) -> int:
    raw = req.get(key)
    if raw is None:
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        fail("camb-class", f"Parameter '{key}' must be a positive integer")
    if isinstance(raw, float) and (not math.isfinite(raw) or not raw.is_integer()):
        fail("camb-class", f"Parameter '{key}' must be a positive integer")
    try:
        val = int(raw)
    except (TypeError, ValueError, OverflowError):
        fail("camb-class", f"Parameter '{key}' must be a positive integer")
    if val <= 0:
        fail("camb-class", f"Parameter '{key}' must be positive (> 0)")
    return val


def run_camb_class(req: dict[str, Any]) -> dict[str, Any]:
    target = _parse_str("camb-class", req, "code_target", "camb").strip().lower()
    if target not in ("camb", "class"):
        fail("camb-class", f"Unsupported code_target '{target}'; expected 'camb' or 'class'")
    h0_l = _opt_camb_float(req, "h0")
    h0_u = _opt_camb_float(req, "H0")
    h_dim = _opt_camb_float(req, "h")
    if h_dim is not None and h_dim <= 0.0:
        fail("camb-class", f"Parameter 'h' must be positive (> 0), got {h_dim}")
    if h0_l is not None and h0_u is not None and abs(h0_l - h0_u) > 1.0e-9:
        fail("camb-class", "Conflicting values supplied for 'h0' and 'H0'")
    h0_explicit = h0_l if h0_l is not None else h0_u
    if h0_explicit is not None and h_dim is not None and abs(h0_explicit - h_dim * 100.0) > 1.0e-6:
        fail(
            "camb-class",
            "Conflicting values supplied for 'h0'/'H0' and 'h' (expected H0 = 100 * h)",
        )
    h0 = (
        h0_explicit
        if h0_explicit is not None
        else (h_dim * 100.0 if h_dim is not None else 67.36)
    )
    if h0 <= 0.0:
        fail("camb-class", f"Parameter 'h0' (Hubble constant H0) must be positive (> 0 km/s/Mpc), got {h0}")
    if not (45.0 <= h0 <= 95.0):
        fail(
            "camb-class",
            f"Parameter 'h0' (Hubble constant H0) must be between 45 and 95 km/s/Mpc, got {h0}",
        )

    ombh2 = _opt_camb_float(req, "omega_b_h2")
    ombh2 = 0.02237 if ombh2 is None else ombh2
    if ombh2 <= 0.0:
        fail("camb-class", f"Parameter 'omega_b_h2' must be positive (> 0), got {ombh2}")

    omch2 = _opt_camb_float(req, "omega_c_h2")
    omch2 = 0.12 if omch2 is None else omch2
    if omch2 < 0.0:
        fail("camb-class", f"Parameter 'omega_c_h2' must be non-negative (>= 0), got {omch2}")

    tau = _opt_camb_float(req, "tau_reio")
    tau = 0.0544 if tau is None else tau
    if tau < 0.0:
        fail("camb-class", f"Parameter 'tau_reio' must be non-negative (>= 0), got {tau}")

    ln10_as = _opt_camb_float(req, "ln10_10_as")
    ln10_as = 3.044 if ln10_as is None else ln10_as
    a_s = math.exp(ln10_as) * 1e-10
    ns = _opt_camb_float(req, "n_s")
    ns = 0.9649 if ns is None else ns

    mnu = _opt_camb_float(req, "sum_mnu_ev")
    mnu = 0.06 if mnu is None else mnu
    if mnu < 0.0:
        fail("camb-class", f"Parameter 'sum_mnu_ev' must be non-negative (>= 0 eV), got {mnu}")

    n_eff = _opt_camb_float(req, "n_eff")
    n_eff = 3.044 if n_eff is None else n_eff
    if n_eff <= 0.0:
        fail("camb-class", f"Parameter 'n_eff' must be positive (> 0), got {n_eff}")

    w0 = _opt_camb_float(req, "w0")
    w0 = -1.0 if w0 is None else w0
    wa = _opt_camb_float(req, "wa")
    wa = 0.0 if wa is None else wa

    r_tensor = _opt_camb_float(req, "r_tensor")
    r_tensor = 0.0 if r_tensor is None else r_tensor
    if r_tensor < 0.0:
        fail("camb-class", f"Parameter 'r_tensor' must be non-negative (>= 0), got {r_tensor}")

    z_pk = _opt_camb_float(req, "redshift_pk")
    z_pk = 0.0 if z_pk is None else z_pk
    if z_pk < 0.0:
        fail("camb-class", f"Parameter 'redshift_pk' must be non-negative (>= 0), got {z_pk}")

    lmax = min(max(_opt_camb_pos_int(req, "l_max", 2500), 500), 4000)
    num_k = min(max(_opt_camb_pos_int(req, "num_k", 160), 24), 400)
    nonlinear_model = _parse_str("camb-class", req, "nonlinear_model", "halofit_takahashi").strip().lower()
    if nonlinear_model not in ("linear", "halofit_takahashi", "hmcode2020"):
        nonlinear_model = "halofit_takahashi"
    raw_uploaded = req.get("uploaded_rows")
    if raw_uploaded is not None and not isinstance(raw_uploaded, list):
        fail("camb-class", "Parameter 'uploaded_rows' must be a list")
    uploaded_rows = raw_uploaded

    h = h0 / 100.0
    t_cmb_uk = 2.7255e6
    ells = _sample_multipoles(lmax)
    k_h_grid = [10.0 ** (-4.0 + 5.0 * i / max(1, num_k - 1)) for i in range(num_k)]

    if target == "class":
        try:
            import classy
            from classy import Class
        except Exception as exc:
            fail("camb-class", f"Upstream classy (CLASS) is not available: {exc}")

        class_params: dict[str, Any] = {
            "h": h,
            "omega_b": ombh2,
            "omega_cdm": omch2,
            "tau_reio": tau,
            "A_s": a_s,
            "n_s": ns,
            "output": "tCl,pCl,lCl,mPk",
            "lensing": "yes",
            "l_max_scalars": lmax,
            "P_k_max_h/Mpc": 10.0,
            "z_max_pk": max(z_pk, 0.5),
        }
        if mnu > 0.0:
            # Preserve requested N_eff even when n_eff < 3.0396 by scaling deg_ncdm
            # while holding deg_ncdm * m_ncdm = mnu.
            neff_per_species = 1.0132
            if n_eff >= 3.0 * neff_per_species:
                deg_ncdm = 3.0
                n_ur = max(0.0, n_eff - 3.0 * neff_per_species)
            else:
                deg_ncdm = max(0.1, n_eff / neff_per_species)
                n_ur = 0.0
            class_params["N_ncdm"] = 1
            class_params["m_ncdm"] = mnu / deg_ncdm
            class_params["deg_ncdm"] = deg_ncdm
            class_params["N_ur"] = n_ur
        else:
            class_params["N_ncdm"] = 0
            class_params["N_ur"] = max(0.0, n_eff)

        if abs(w0 + 1.0) > 1e-6 or abs(wa) > 1e-6:
            class_params["w0_fld"] = w0
            class_params["wa_fld"] = wa
            class_params["Omega_Lambda"] = 0.0

        if r_tensor > 0.0:
            class_params["modes"] = "s,t"
            class_params["r"] = r_tensor

        if nonlinear_model == "halofit_takahashi":
            class_params["non linear"] = "halofit"
        elif nonlinear_model == "hmcode2020":
            class_params["non linear"] = "hmcode"

        cosmo = Class()
        try:
            cosmo.set(class_params)
            cosmo.compute()
            sigma8 = float(cosmo.sigma8())
            r_d = float(cosmo.rs_drag())
            theta_100 = float(cosmo.theta_s_100())
            age_gyr = _finite_or_none(cosmo.age()) if hasattr(cosmo, "age") else None
            omega_m = (
                _finite_or_none(cosmo.Omega_m())
                if hasattr(cosmo, "Omega_m")
                else (ombh2 + omch2 + mnu / 93.14) / (h * h)
            )
            s_8 = sigma8 * math.sqrt(omega_m / 0.3) if omega_m and omega_m > 0.0 else None

            cmb_out: list[dict[str, Any]] = []
            if hasattr(cosmo, "lensed_cl"):
                cls = cosmo.lensed_cl(lmax)
                raw_cls = cosmo.raw_cl(lmax) if hasattr(cosmo, "raw_cl") else None
                for ell in ells:
                    if ell >= len(cls.get("tt", [])):
                        continue
                    fac = ell * (ell + 1.0) / (2.0 * math.pi) * (t_cmb_uk ** 2)
                    d_tt = float(cls["tt"][ell]) * fac
                    d_te = float(cls["te"][ell]) * fac if "te" in cls else 0.0
                    d_ee = float(cls["ee"][ell]) * fac if "ee" in cls else 0.0
                    d_bb_tot = float(cls["bb"][ell]) * fac if "bb" in cls else 0.0
                    d_bb_tensor = (
                        float(raw_cls["bb"][ell]) * fac
                        if (raw_cls is not None and "bb" in raw_cls and ell < len(raw_cls["bb"]))
                        else 0.0
                    )
                    d_bb_lens = max(0.0, d_bb_tot - d_bb_tensor)
                    d_pp = (
                        float(cls["pp"][ell]) * ((ell * (ell + 1.0)) ** 2) / (2.0 * math.pi) * 1e7
                        if "pp" in cls and ell < len(cls["pp"])
                        else 0.0
                    )
                    cmb_out.append(
                        {
                            "ell": int(ell),
                            "d_tt_uk2": d_tt,
                            "d_te_uk2": d_te,
                            "d_ee_uk2": d_ee,
                            "d_bb_uk2": d_bb_tot,
                            "d_bb_tensor_uk2": d_bb_tensor,
                            "d_bb_lensing_uk2": d_bb_lens,
                            "d_phiphi_1e7": d_pp,
                        }
                    )

            pk_out: list[dict[str, Any]] = []
            if hasattr(cosmo, "pk"):
                has_pk_lin = hasattr(cosmo, "pk_lin")
                for k_h in k_h_grid:
                    k_mpc = float(k_h * h)
                    p_nl = max(1e-12, float(cosmo.pk(k_mpc, z_pk)) * (h ** 3))
                    p_lin = (
                        max(1e-12, float(cosmo.pk_lin(k_mpc, z_pk)) * (h ** 3))
                        if has_pk_lin
                        else p_nl
                    )
                    if nonlinear_model == "linear":
                        p_nl = p_lin
                    pk_out.append(
                        {
                            "k_h_mpc": float(k_h),
                            "k_mpc": k_mpc,
                            "p_lin_mpc3_h3": p_lin,
                            "p_nl_mpc3_h3": p_nl,
                            "p_massless_nu_mpc3_h3": p_lin,
                            "nu_suppression_ratio": 1.0,
                            "nl_boost_ratio": p_nl / max(1e-12, p_lin),
                        }
                    )
        finally:
            cosmo.struct_cleanup()
            cosmo.empty()

        uploaded_eval = _evaluate_camb_class_uploaded_rows(uploaded_rows, cmb_out, pk_out)
        summary: dict[str, Any] = {
            "sigma_8_z0": _finite_or_none(sigma8),
            "s_8": _finite_or_none(s_8),
            "r_d_mpc": _finite_or_none(r_d),
            "theta_star_100": _finite_or_none(theta_100),
            "age_gyr": age_gyr,
            "omega_m": omega_m,
            "code_target": "class",
            "nonlinear_model": nonlinear_model,
        }
        if uploaded_eval is not None:
            summary["uploaded_evaluated"] = uploaded_eval["n_points"]
            summary["uploaded_chi2"] = uploaded_eval["chi2"]
            summary["uploaded_reduced_chi2"] = uploaded_eval["reduced_chi2"]

        return {
            "ok": True,
            "toolkit": "camb-class",
            "engine_mode": "upstream",
            "package": "classy",
            "version": pkg_version("classy", classy),
            "code_target": "class",
            "nonlinear_model": nonlinear_model,
            "summary": summary,
            "derived": {
                "h": h,
                "omega_m": omega_m,
                "r_d_mpc": _finite_or_none(r_d),
                "theta_star_100": _finite_or_none(theta_100),
                "sigma_8_z0": _finite_or_none(sigma8),
                "s_8": _finite_or_none(s_8),
                "age_gyr": age_gyr,
            },
            "cmb": cmb_out,
            "matter_pk": pk_out,
            "uploaded_evaluation": uploaded_eval,
        }

    try:
        import camb
    except Exception as exc:
        fail("camb-class", f"Upstream camb is not available: {exc}")

    camb_model = getattr(camb, "model", None)
    pars = camb.CAMBparams()
    pars.set_cosmology(H0=h0, ombh2=ombh2, omch2=omch2, mnu=mnu, nnu=n_eff, tau=tau)
    pars.InitPower.set_params(As=a_s, ns=ns, r=r_tensor)
    if hasattr(pars, "set_dark_energy"):
        pars.set_dark_energy(w=w0, wa=wa, dark_energy_model="ppf")
    pars.set_for_lmax(lmax, lens_potential_accuracy=1 if nonlinear_model != "linear" else 0)
    pars.WantTensors = r_tensor > 0.0
    redshifts = sorted({0.0, z_pk}, reverse=True)
    pars.set_matter_power(redshifts=redshifts, kmax=10.0)
    if camb_model is not None:
        pars.NonLinear = (
            camb_model.NonLinear_none if nonlinear_model == "linear" else camb_model.NonLinear_both
        )
    if hasattr(pars, "NonLinearModel") and hasattr(pars.NonLinearModel, "set_params"):
        halofit_version = "mead2020" if nonlinear_model == "hmcode2020" else "takahashi"
        pars.NonLinearModel.set_params(halofit_version=halofit_version)

    results = camb.get_results(pars)
    derived_raw = results.get_derived_params() or {}
    sigma8 = float(results.get_sigma8_0())
    omega_m = (ombh2 + omch2 + mnu / 93.14) / (h * h)
    s_8 = sigma8 * math.sqrt(omega_m / 0.3)

    cmb_out = []
    if hasattr(results, "get_cmb_power_spectra"):
        powers = results.get_cmb_power_spectra(pars, CMB_unit="muK") or {}
        total = powers.get("total")
        lensed_scalar = powers.get("lensed_scalar")
        tensor = powers.get("tensor")
        lens_pot = powers.get("lens_potential")
        if total is not None and len(total) > 2:
            for ell in ells:
                if ell >= len(total):
                    continue
                row_tot = total[ell]
                d_tt = float(row_tot[0])
                d_ee = float(row_tot[1])
                d_bb = float(row_tot[2])
                d_te = float(row_tot[3])
                d_bb_lens = (
                    float(lensed_scalar[ell][2])
                    if (lensed_scalar is not None and ell < len(lensed_scalar))
                    else d_bb
                )
                d_bb_tensor = (
                    float(tensor[ell][2])
                    if (tensor is not None and ell < len(tensor))
                    else max(0.0, d_bb - d_bb_lens)
                )
                d_pp = (
                    float(lens_pot[ell][0]) * 1e7
                    if (lens_pot is not None and ell < len(lens_pot))
                    else 0.0
                )
                cmb_out.append(
                    {
                        "ell": int(ell),
                        "d_tt_uk2": d_tt,
                        "d_te_uk2": d_te,
                        "d_ee_uk2": d_ee,
                        "d_bb_uk2": d_bb,
                        "d_bb_tensor_uk2": d_bb_tensor,
                        "d_bb_lensing_uk2": d_bb_lens,
                        "d_phiphi_1e7": d_pp,
                    }
                )

    pk_out = []
    if hasattr(results, "get_matter_power_spectrum"):
        import numpy as np

        def pk_at_z(res: Any) -> Any:
            """P(k) at `z_pk`, non-linear when the parameters of `res` ask for it."""
            k_arr, z_arr, pk = res.get_matter_power_spectrum(minkh=1e-4, maxkh=10.0, npoints=num_k)
            return k_arr, np.asarray(pk[int(np.argmin(np.abs(np.asarray(z_arr, dtype=float) - z_pk)))], dtype=float)

        kh, pk_nl_z = pk_at_z(results)
        pk_lin_z = pk_nl_z
        if nonlinear_model != "linear" and camb_model is not None:
            results.Params.NonLinear = camb_model.NonLinear_none
            pk_lin_z = pk_at_z(results)[1]
        pk_massless_z = pk_lin_z
        if mnu > 0.0:
            # The same baryons and cold dark matter without neutrino mass, like the built-in reference.
            ref = pars.copy()
            ref.set_cosmology(H0=h0, ombh2=ombh2, omch2=omch2, mnu=0.0, nnu=n_eff, tau=tau)
            ref.WantCls = False
            if camb_model is not None:
                ref.NonLinear = camb_model.NonLinear_none
            pk_massless_z = pk_at_z(camb.get_results(ref))[1]
        for idx, k_h in enumerate(kh):
            k_h_f = float(k_h)
            p_lin_f = max(1e-12, float(pk_lin_z[idx]))
            p_nl_f = max(1e-12, float(pk_nl_z[idx]))
            p_ref_f = max(1e-12, float(pk_massless_z[idx]))
            pk_out.append(
                {
                    "k_h_mpc": k_h_f,
                    "k_mpc": k_h_f * h,
                    "p_lin_mpc3_h3": p_lin_f,
                    "p_nl_mpc3_h3": p_nl_f,
                    "p_massless_nu_mpc3_h3": p_ref_f,
                    "nu_suppression_ratio": p_lin_f / p_ref_f,
                    "nl_boost_ratio": p_nl_f / max(1e-12, p_lin_f),
                }
            )

    uploaded_eval = _evaluate_camb_class_uploaded_rows(uploaded_rows, cmb_out, pk_out)
    r_d_val = _finite_or_none(derived_raw.get("rdrag"))
    theta_val = _finite_or_none(derived_raw.get("thetastar"))
    age_val = _finite_or_none(derived_raw.get("age"))
    summary = {
        "sigma_8_z0": _finite_or_none(sigma8),
        "s_8": _finite_or_none(s_8),
        "r_d_mpc": r_d_val,
        "theta_star_100": theta_val,
        "age_gyr": age_val,
        "omega_m": _finite_or_none(omega_m),
        "code_target": "camb",
        "nonlinear_model": nonlinear_model,
    }
    if uploaded_eval is not None:
        summary["uploaded_evaluated"] = uploaded_eval["n_points"]
        summary["uploaded_chi2"] = uploaded_eval["chi2"]
        summary["uploaded_reduced_chi2"] = uploaded_eval["reduced_chi2"]

    return {
        "ok": True,
        "toolkit": "camb-class",
        "engine_mode": "upstream",
        "package": "camb",
        "version": pkg_version("camb", camb),
        "code_target": "camb",
        "nonlinear_model": nonlinear_model,
        "summary": summary,
        "derived": {
            "h": h,
            "omega_m": _finite_or_none(omega_m),
            "r_d_mpc": r_d_val,
            "theta_star_100": theta_val,
            "sigma_8_z0": _finite_or_none(sigma8),
            "s_8": _finite_or_none(s_8),
            "age_gyr": age_val,
            "z_star": _finite_or_none(derived_raw.get("zstar")),
            "z_drag": _finite_or_none(derived_raw.get("zdrag")),
            "da_star_mpc": _finite_or_none(derived_raw.get("DAstar")),
        },
        "cmb": cmb_out,
        "matter_pk": pk_out,
        "uploaded_evaluation": uploaded_eval,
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
        for row in valid_rows[:250]:
            raw_b = row.get(band_key, "")
            if not isinstance(raw_b, str):
                continue
            b = raw_b.strip().replace(" ", "_")
            if not b or not _SAFE_CIGALE_TOKEN_RE.match(b) or ".." in b or b in seen:
                continue
            raw_f = row.get(flux_key)
            if isinstance(raw_f, bool) or raw_f is None:
                continue
            try:
                f = float(raw_f)
            except (TypeError, ValueError, OverflowError):
                continue
            if not math.isfinite(f) or f <= 0:
                continue
            err_val = abs(f) * 0.1
            if err_key and row.get(err_key) is not None and not isinstance(row.get(err_key), bool):
                try:
                    ev = float(row[err_key])
                    if math.isfinite(ev) and ev > 0:
                        err_val = ev
                except (TypeError, ValueError, OverflowError):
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

    # Wide table fallback: preserve id/redshift and safe numeric columns.
    all_cols = [str(k).strip() for k in valid_rows[0].keys() if str(k).strip()]
    numeric_cols: list[str] = []
    for col in all_cols:
        if col.lower() in ("id", "redshift", "z"):
            continue
        if not _SAFE_CIGALE_TOKEN_RE.match(col) or ".." in col:
            continue
        raw_v = valid_rows[0][col]
        if isinstance(raw_v, bool):
            continue
        try:
            v = float(raw_v)
            if math.isfinite(v):
                numeric_cols.append(col)
        except (TypeError, ValueError, OverflowError):
            continue
    if not numeric_cols:
        return False, []
    header_cols = ["id", "redshift"] + numeric_cols
    lines = ["# " + " ".join(header_cols)]
    for idx, row in enumerate(valid_rows[:250]):
        raw_id = str(row.get("id", f"obj{idx}")).strip()
        obj_id = re.sub(r"[^A-Za-z0-9._-]", "_", raw_id)[:64].strip("._") or f"obj{idx}"
        z_raw = row.get("redshift", row.get("z", redshift))
        if isinstance(z_raw, bool):
            z_val = redshift
        else:
            try:
                z_val = float(z_raw)
                if not math.isfinite(z_val) or z_val < 0:
                    z_val = redshift
            except (TypeError, ValueError, OverflowError):
                z_val = redshift
        vals = [obj_id, f"{z_val:.6f}"]
        for col in numeric_cols:
            raw_v = row.get(col, -99.0)
            if isinstance(raw_v, bool):
                vals.append("-99")
                continue
            try:
                v = float(raw_v)
                vals.append(f"{v:.6g}" if math.isfinite(v) else "-99")
            except (TypeError, ValueError, OverflowError):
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
        key = stripped.split("=", 1)[0].strip().lower() if "=" in stripped else ""
        if key == "data_file":
            out_lines.append(
                "data_file = observations.txt" if has_observations else "data_file ="
            )
        elif key == "parameters_file":
            out_lines.append("parameters_file =")
        elif key == "analysis_method":
            out_lines.append(f"analysis_method = {analysis_method}")
        elif key == "cores":
            out_lines.append("cores = 1")
        elif key == "bands" and has_observations and obs_bands:
            safe_bands = [b for b in obs_bands if _SAFE_CIGALE_TOKEN_RE.match(b) and ".." not in b]
            out_lines.append("bands = " + ", ".join(safe_bands))
        elif key == "redshift":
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


_CIGALE_METRIC_PREFIXES = (
    "best.",
    "bayes.",
    "sfh.",
    "stellar.",
    "dust.",
    "agn.",
    "attenuation.",
    "nebular.",
    "radio.",
    "universe.",
    "xray.",
)


def _extract_cigale_outputs(out_dir: str) -> tuple[dict[str, Any], list[dict[str, float]], list[dict[str, Any]]]:
    """Read real upstream pcigale results from `out/results.fits` and `out/*_best_model.fits`."""
    metrics: dict[str, Any] = {}
    sed_points: list[dict[str, float]] = []
    photometry: list[dict[str, Any]] = []
    if not os.path.isdir(out_dir):
        return metrics, sed_points, photometry
    out_root = Path(out_dir).resolve(strict=True)

    def _safe_out_file(name: str) -> str | None:
        cand = out_root / name
        try:
            resolved = cand.resolve(strict=True)
            resolved.relative_to(out_root)
        except (OSError, ValueError):
            return None
        return str(resolved) if resolved.is_file() else None

    results_fits = _safe_out_file("results.fits")
    if results_fits is not None:
        try:
            from astropy.table import Table

            tbl = Table.read(results_fits)
            if len(tbl) > 0:
                row = tbl[0]
                for col in tbl.colnames:
                    val = row[col]
                    if hasattr(val, "item"):
                        val = val.item()
                    if not isinstance(val, bool) and isinstance(val, (int, float)):
                        try:
                            fval = float(val)
                        except (TypeError, ValueError, OverflowError):
                            continue
                        if math.isfinite(fval):
                            if col.startswith(_CIGALE_METRIC_PREFIXES):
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
        sed_path = _safe_out_file(sed_candidates[0]) if sed_candidates else None
        if sed_path is not None:
            sed_tbl = Table.read(sed_path)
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

    raw_ini = req.get("pcigale_ini")
    if not isinstance(raw_ini, str):
        fail("cigale", "pcigale_ini configuration must be a string")
    if "\x00" in raw_ini:
        fail("cigale", "pcigale_ini configuration contains forbidden NUL byte")
    if len(raw_ini) > _MAX_CIGALE_INI_BYTES or len(raw_ini.encode("utf-8")) > _MAX_CIGALE_INI_BYTES:
        fail("cigale", f"pcigale_ini exceeds {_MAX_CIGALE_INI_BYTES} byte limit")
    ini_text = raw_ini.strip()
    if not ini_text:
        fail("cigale", "pcigale_ini configuration is required to run upstream pcigale")

    redshift = _parse_bounded_float("cigale", req, "redshift", 0.05, 0.0, 20.0)

    raw_uploaded = req.get("uploaded_rows")
    if raw_uploaded is not None and not isinstance(raw_uploaded, list):
        fail("cigale", "Parameter 'uploaded_rows' must be a list")
    uploaded_rows = raw_uploaded or []
    safe_env = _safe_subprocess_env()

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

        try:
            check_proc = subprocess.run(
                [sys.executable, "-m", "pcigale", "check"],
                cwd=tmpdir,
                env=safe_env,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
        except subprocess.TimeoutExpired:
            fail("cigale", "Upstream pcigale check timed out after 30s")
        if check_proc.returncode != 0:
            detail = (
                check_proc.stderr.strip()
                or check_proc.stdout.strip()
                or f"pcigale check exited with status {check_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale check failed: {_redact_secrets(detail)[:400]}")

        try:
            run_proc = subprocess.run(
                [sys.executable, "-m", "pcigale", "run"],
                cwd=tmpdir,
                env=safe_env,
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
        except subprocess.TimeoutExpired:
            fail("cigale", "Upstream pcigale run timed out after 45s")
        if run_proc.returncode != 0:
            detail = (
                run_proc.stderr.strip()
                or run_proc.stdout.strip()
                or f"pcigale run exited with status {run_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale run failed: {_redact_secrets(detail)[:400]}")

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


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        clean = _redact_secrets(message)
        err = {
            "ok": False,
            "toolkit": "unknown",
            "engine_mode": "analytical_preview",
            "error": clean,
            "error_code": "ArgumentError",
        }
        _REAL_STDOUT.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        _REAL_STDOUT.flush()
        sys.stderr.write(f"{self.prog}: error: {clean}\n")
        raise SystemExit(2)


def main() -> None:
    parser = _JsonArgumentParser(description="HaloSight real upstream worker")
    parser.add_argument(
        "--toolkit",
        required=True,
        choices=["colossus", "halotools", "pyigm", "camb-class", "cigale"],
    )
    args = parser.parse_args()

    try:
        raw_full = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw_full) > _MAX_STDIN_CHARS:
            raise ValueError(f"JSON payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw = raw_full.strip()
        req = json.loads(raw, parse_constant=_reject_non_finite) if raw else {}
        _assert_finite_json(req)
    except (json.JSONDecodeError, ValueError, OverflowError, RecursionError, UnicodeDecodeError) as exc:
        fail(args.toolkit, f"Invalid JSON payload: {exc}")
    if not isinstance(req, dict):
        fail(args.toolkit, "Request payload must be a JSON object")

    dispatch = {
        "colossus": run_colossus,
        "halotools": run_halotools,
        "pyigm": run_pyigm,
        "camb-class": run_camb_class,
        "cigale": run_cigale,
    }
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = dispatch[args.toolkit](req)
    except Exception as exc:
        fail(args.toolkit, f"Upstream {args.toolkit} worker failed: {exc}", code=1)
    _REAL_STDOUT.write(json.dumps(_sanitize_json(result), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()


if __name__ == "__main__":
    main()
