#!/usr/bin/env python3
"""Upstream pPXF (Cappellari 2017, 2023) worker for HaloSight.

Reads a JSON payload from stdin, runs the real upstream ``ppxf.ppxf.ppxf`` solver
(with ``ppxf.ppxf_util.log_rebin`` and ``ppxf.ppxf_util.emission_lines``), and
writes the structured fit result as JSON to stdout.

All upstream print output is redirected to stderr so stdout remains strictly
valid JSON.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import re
import sys
import time
from typing import Any, Dict, List, Tuple

import numpy as np

C_KMS = 299_792.458
_MAX_STDIN_CHARS = 32 * 1024 * 1024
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


def _parse_finite_float(payload: Dict[str, Any], key: str, default: float) -> float:
    raw = payload.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"{key} must be a finite number, not bool")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{key} must be finite") from exc
    if not math.isfinite(val):
        raise ValueError(f"{key} must be finite")
    return val


def _parse_int(payload: Dict[str, Any], key: str, default: int) -> int:
    raw = payload.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be an integer, not bool")
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"Parameter '{key}' must be a finite integer")
        return int(raw)
    if isinstance(raw, str):
        try:
            return int(raw.strip())
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be an integer") from exc
    raise ValueError(f"Parameter '{key}' must be an integer")


def _parse_bool(payload: Dict[str, Any], key: str, default: bool) -> bool:
    raw = payload.get(key, default)
    if raw is None:
        return default
    if not isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a boolean")
    return raw


def _parse_float_array(raw: Any, key: str) -> np.ndarray:
    if isinstance(raw, np.ndarray):
        if raw.dtype == bool:
            raise ValueError(f"Parameter '{key}' must contain finite numbers, not booleans")
        try:
            arr = np.asarray(raw, dtype=float)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be a 1D numeric array") from exc
    elif isinstance(raw, (list, tuple)):
        if any(isinstance(v, bool) or v is None for v in raw):
            raise ValueError(f"Parameter '{key}' must contain only finite numbers")
        try:
            arr = np.asarray(raw, dtype=float)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be a 1D numeric array") from exc
    else:
        raise ValueError(f"Parameter '{key}' must be a 1D numeric array")
    if arr.ndim != 1:
        raise ValueError(f"Parameter '{key}' must be a 1D numeric array")
    return arr


def _finite_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _finite_list(arr: np.ndarray, default: float = 0.0) -> List[float]:
    return [_finite_float(v, default) for v in arr]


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


def _is_uniform_log_grid(wave: np.ndarray, velscale_kms: float) -> bool:
    if len(wave) < 2 or not math.isfinite(velscale_kms) or velscale_kms <= 0.0 or np.any(wave <= 0.0):
        return False
    expected_dln = velscale_kms / C_KMS
    dln = np.diff(np.log(wave))
    return bool(np.all(np.abs(dln - expected_dln) / expected_dln <= 1e-4))


def _flux_conserving_log_rebin(
    wave: np.ndarray,
    flux: np.ndarray,
    err: np.ndarray,
    velscale_kms: float,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float]:
    """Rebin spectrum onto a uniform log-wavelength grid using upstream ppxf_util.log_rebin."""
    from ppxf import ppxf_util

    if _is_uniform_log_grid(wave, velscale_kms):
        ln_lam = np.log(wave)
        return wave.copy(), ln_lam, flux.copy(), err.copy(), float(velscale_kms)

    # Upstream flux-conserving log rebinning (Cappellari 2017)
    galaxy, ln_lam, velscale = ppxf_util.log_rebin(wave, flux, velscale=velscale_kms)
    # Propagate variance conservatively via log_rebin of err^2
    var_rebin, _, _ = ppxf_util.log_rebin(wave, err * err, velscale=velscale_kms)
    # Account for pixel-width averaging so S/N is preserved on downsampling/upsampling
    in_dw = np.gradient(wave)
    out_wave = np.exp(ln_lam)
    out_dw = np.gradient(out_wave)
    in_dw_at_out = np.interp(out_wave, wave, in_dw)
    n_pix_eff = np.maximum(out_dw / np.maximum(in_dw_at_out, 1e-30), 1e-12)
    err_out = np.sqrt(np.maximum(var_rebin / n_pix_eff, np.finfo(float).tiny))
    return out_wave, ln_lam, galaxy, err_out, float(velscale)


def _gauss_hermite_losvd(v: np.ndarray, v0: float, sigma: float, h3: float, h4: float) -> np.ndarray:
    s = max(float(sigma), 1e-6)
    y = (v - v0) / s
    h3_poly = (2.0 * np.sqrt(2.0) * y**3 - 3.0 * np.sqrt(2.0) * y) / np.sqrt(6.0)
    h4_poly = (4.0 * y**4 - 12.0 * y**2 + 3.0) / np.sqrt(24.0)
    g = np.exp(-0.5 * y * y) / (np.sqrt(2.0 * np.pi) * s)
    return np.maximum(0.0, g * (1.0 + h3 * h3_poly + h4 * h4_poly))


def _normalize_scale(flux: np.ndarray) -> float:
    pos = flux[flux > 0.0]
    if len(pos) > 0:
        scale = float(np.median(pos))
    else:
        scale = float(np.median(np.abs(flux)))
    if not math.isfinite(scale) or scale <= 0.0:
        raise ValueError("Spectrum flux scale must be finite and positive")
    return scale


def run_upstream_ppxf(payload: Dict[str, Any]) -> Dict[str, Any]:
    with contextlib.redirect_stdout(sys.stderr):
        return _run_upstream_ppxf_inner(payload)


def _run_upstream_ppxf_inner(payload: Dict[str, Any]) -> Dict[str, Any]:
    t0 = time.perf_counter()

    if not isinstance(payload, dict):
        raise ValueError("Input JSON must be an object")

    try:
        import ppxf as ppxf_pkg
        from ppxf import ppxf_util
        from ppxf.ppxf import ppxf as PpxfSolver
    except Exception as exc:
        raise RuntimeError(f"ppxf package is not importable: {_redact_secrets(str(exc))}") from exc

    ppxf_version = str(getattr(ppxf_pkg, "__version__", "unknown"))

    for key in ("wavelength_a", "flux", "flux_err"):
        if key not in payload:
            raise ValueError(f"Missing required field '{key}'")
    wave_in = _parse_float_array(payload["wavelength_a"], "wavelength_a")
    flux_in = _parse_float_array(payload["flux"], "flux")
    err_in = _parse_float_array(payload["flux_err"], "flux_err")
    velscale_kms = _parse_finite_float(payload, "velscale_kms", 65.0)
    if velscale_kms <= 0.0:
        raise ValueError("velscale_kms must be finite and positive")
    if velscale_kms < 0.1:
        raise ValueError("velscale_kms must be at least 0.1 km/s")
    degree = _parse_int(payload, "degree", 2)
    mdegree = _parse_int(payload, "mdegree", 2)
    if degree < -1 or degree > 50:
        raise ValueError("degree must be in [-1, 50]")
    if mdegree < 0 or mdegree > 50:
        raise ValueError("mdegree must be in [0, 50]")
    fit_gas = _parse_bool(payload, "fit_gas", True)
    tie_gas = _parse_bool(payload, "tie_gas_kinematics", False)
    fit_moments_4 = _parse_bool(payload, "fit_moments_4", True)

    if len(wave_in) < 32 or len(wave_in) != len(flux_in) or len(wave_in) != len(err_in):
        raise ValueError("wavelength_a, flux, and flux_err must have equal length >= 32")
    if not (np.all(np.isfinite(wave_in)) and np.all(np.isfinite(flux_in)) and np.all(np.isfinite(err_in))):
        raise ValueError("wavelength_a, flux, and flux_err must contain only finite values")
    if np.any(wave_in <= 0.0):
        raise ValueError("wavelength_a must contain only strictly positive values")
    if np.any(np.diff(wave_in) <= 0.0):
        raise ValueError("wavelength_a must be strictly increasing")
    if np.any(err_in <= 0.0):
        raise ValueError("flux_err must contain only strictly positive values")

    # Rebin onto uniform log-wavelength grid using upstream ppxf_util.log_rebin
    wave, ln_lam, galaxy_phys, noise_phys, velscale = _flux_conserving_log_rebin(
        wave_in, flux_in, err_in, velscale_kms
    )
    n_pix = len(wave)
    if n_pix < 2:
        raise ValueError("Rebinned spectrum must contain at least 2 pixels")

    # Scale-invariant normalization (handles physical cgs ~1e-17 spectra cleanly)
    flux_scale = _normalize_scale(galaxy_phys)
    galaxy = galaxy_phys / flux_scale
    noise = np.maximum(noise_phys / flux_scale, np.finfo(float).tiny)

    # Initial kinematics guess
    v_init = _parse_finite_float(payload, "start_v_kms", 0.0)
    sig_init = _parse_finite_float(payload, "start_sigma_kms", 150.0)
    gv_init = _parse_finite_float(payload, "start_gas_v_kms", v_init)
    gs_init = _parse_finite_float(payload, "start_gas_sigma_kms", min(sig_init, 120.0))
    if abs(v_init) >= C_KMS or abs(gv_init) >= C_KMS:
        raise ValueError("Initial velocity guesses must have magnitude < c")
    if sig_init <= 0.0 or sig_init >= C_KMS or gs_init <= 0.0 or gs_init >= C_KMS:
        raise ValueError("Initial velocity dispersion guesses must be finite in (0, c)")

    # Build padded template log-wavelength grid covering ppxf's default velocity
    # search bounds (start +/- 2900 km/s per Cappellari 2023 eq. 5c).
    dln = velscale / C_KMS
    v_pad_kms = max(abs(v_init), abs(gv_init)) + 3200.0
    pad_pix = max(64, int(math.ceil(v_pad_kms / max(velscale, 1.0))))
    ln_lam_temp = np.concatenate([
        ln_lam[0] - dln * np.arange(pad_pix, 0, -1),
        ln_lam,
        ln_lam[-1] + dln * np.arange(1, pad_pix + 1),
    ])
    wave_temp = np.exp(ln_lam_temp)

    # Build stellar templates on the padded log-rebinned grid.
    default_stellar_meta: List[Dict[str, Any]] = [
        {"id": "ssp_young", "label": "Young SSP (0.5 Gyr, [M/H]=-0.2)", "age_gyr": 0.5, "metallicity_mh": -0.2},
        {"id": "ssp_inter", "label": "Intermediate SSP (3.0 Gyr, [M/H]=0.0)", "age_gyr": 3.0, "metallicity_mh": 0.0},
        {"id": "ssp_old", "label": "Old Metal-Rich SSP (12.0 Gyr, [M/H]=+0.2)", "age_gyr": 12.0, "metallicity_mh": 0.2},
    ]
    raw_meta = payload.get("stellar_template_meta")
    if raw_meta is None:
        stellar_meta = default_stellar_meta
    elif isinstance(raw_meta, (list, tuple)):
        if not all(isinstance(entry, dict) for entry in raw_meta):
            raise ValueError("Parameter 'stellar_template_meta' entries must be objects")
        stellar_meta = list(raw_meta) if raw_meta else default_stellar_meta
    else:
        raise ValueError("Parameter 'stellar_template_meta' must be a list of objects")

    raw_templates = payload.get("stellar_templates")
    template_wave = payload.get("stellar_template_wave")
    if raw_templates and template_wave:  # on their own grid: bring them to the padded one
        tw = _parse_float_array(template_wave, "stellar_template_wave")
        if tw[0] > wave_temp[0] or tw[-1] < wave_temp[-1]:
            raise ValueError("stellar_templates must reach past the spectrum by the velocity range of the fit")
        raw_templates = [np.interp(wave_temp, tw, _parse_float_array(t, f"stellar_templates[{i}]")) for i, t in enumerate(raw_templates)]
    if raw_templates is not None:
        if not isinstance(raw_templates, (list, tuple)):
            raise ValueError("Parameter 'stellar_templates' must be a list of 1D arrays")
        if len(raw_templates) > 0:
            first_tmpl = raw_templates[0]
            if not isinstance(first_tmpl, (list, tuple, np.ndarray)):
                raise ValueError("Parameter 'stellar_templates' entries must be 1D numeric arrays")
            if len(first_tmpl) == len(wave_temp):
                cols = []
                for idx, t in enumerate(raw_templates):
                    col = _parse_float_array(t, f"stellar_templates[{idx}]")
                    if len(col) != len(wave_temp):
                        raise ValueError("All stellar_templates must match the padded wavelength grid length")
                    if not np.all(np.isfinite(col)):
                        raise ValueError("stellar_templates must contain only finite values")
                    cols.append(col)
                stars_templates = np.column_stack(cols)
            else:
                stars_templates = _build_optical_ssp_templates(wave_temp)
        else:
            stars_templates = _build_optical_ssp_templates(wave_temp)
    else:
        stars_templates = _build_optical_ssp_templates(wave_temp)

    n_stars = stars_templates.shape[1]
    # Normalize each stellar template to median ~1 for numerical conditioning
    star_norms = np.array([
        float(np.median(stars_templates[:, j])) if np.median(stars_templates[:, j]) > 0 else 1.0
        for j in range(n_stars)
    ])
    stars_templates = stars_templates / star_norms[None, :]

    stellar_moments = 4 if fit_moments_4 else 2
    start_stars = [v_init, sig_init, 0.0, 0.0] if fit_moments_4 else [v_init, sig_init]

    gas_names: List[str] = []
    line_waves: np.ndarray = np.array([], dtype=float)
    has_gas_templates = False

    if fit_gas:
        # The request gives no instrumental resolution, so the fitted gas dispersion includes it, like the stellar one:
        # a tenth of a pixel instead of an assumed line-spread function.
        def _fwhm_gal(lam_arr: np.ndarray) -> np.ndarray:
            return np.asarray(lam_arr, dtype=float) * (0.1 * velscale / C_KMS)

        lam_range = [float(wave[0]), float(wave[-1])]
        gas_templates, gas_names_arr, line_wave_arr = ppxf_util.emission_lines(
            ln_lam_temp, lam_range, _fwhm_gal
        )
        if gas_templates.size > 0 and gas_templates.ndim == 2 and gas_templates.shape[1] > 0:
            has_gas_templates = True
            gas_names = [str(g) for g in gas_names_arr]
            line_waves = np.asarray(line_wave_arr, dtype=float)
            templates = np.column_stack([stars_templates, gas_templates])
            n_gas = gas_templates.shape[1]
            gas_component = np.array([False] * n_stars + [True] * n_gas, dtype=bool)
            if tie_gas:
                component = [0] * (n_stars + n_gas)
                moments = stellar_moments
                start: Any = start_stars
            else:
                component = [0] * n_stars + [1] * n_gas
                moments = [stellar_moments, 2]
                start = [start_stars, [gv_init, gs_init]]
        else:
            templates = stars_templates
            gas_component = None
            component = 0
            moments = stellar_moments
            start = start_stars
    else:
        templates = stars_templates
        gas_component = None
        component = 0
        moments = stellar_moments
        start = start_stars

    pp = PpxfSolver(
        templates,
        galaxy,
        noise,
        velscale,
        start,
        degree=degree,
        mdegree=mdegree,
        moments=moments,
        component=component,
        gas_component=gas_component,
        gas_names=gas_names if has_gas_templates else None,
        lam=wave,
        lam_temp=wave_temp,
        quiet=True,
    )

    # Extract fitted kinematics and formal 1-sigma errors
    chi2_red = float(pp.chi2) if math.isfinite(float(pp.chi2)) else 1.0
    err_scale = math.sqrt(max(chi2_red, 1.0))

    if has_gas_templates and not tie_gas:
        sol_star = np.asarray(pp.sol[0], dtype=float)
        err_star = np.asarray(pp.error[0], dtype=float) * err_scale
        sol_gas = np.asarray(pp.sol[1], dtype=float)
        err_gas = np.asarray(pp.error[1], dtype=float) * err_scale
        gas_tied = False
    else:
        sol_star = np.asarray(pp.sol, dtype=float)
        err_star = np.asarray(pp.error, dtype=float) * err_scale
        sol_gas = sol_star[:2]
        err_gas = err_star[:2]
        gas_tied = True

    v_fit = _finite_float(sol_star[0], v_init)
    sig_fit = _finite_float(sol_star[1], sig_init)
    h3_fit = _finite_float(sol_star[2], 0.0) if len(sol_star) > 2 else 0.0
    h4_fit = _finite_float(sol_star[3], 0.0) if len(sol_star) > 3 else 0.0

    v_err = _finite_float(err_star[0], 0.0)
    sig_err = _finite_float(err_star[1], 0.0)
    h3_err = _finite_float(err_star[2], 0.0) if len(err_star) > 2 else 0.0
    h4_err = _finite_float(err_star[3], 0.0) if len(err_star) > 3 else 0.0

    gv_fit = _finite_float(sol_gas[0], gv_init)
    gs_fit = _finite_float(sol_gas[1], gs_init)
    gv_err = _finite_float(err_gas[0], 0.0)
    gs_err = _finite_float(err_gas[1], 0.0)

    # Reconstruct physical-unit model components
    bestfit_norm = np.asarray(pp.bestfit, dtype=float)
    if has_gas_templates and getattr(pp, "gas_bestfit", None) is not None:
        gas_norm = np.asarray(pp.gas_bestfit, dtype=float)
    else:
        gas_norm = np.zeros_like(bestfit_norm)
    stellar_norm = bestfit_norm - gas_norm
    resid_norm = galaxy - bestfit_norm

    bestfit_phys = bestfit_norm * flux_scale
    gas_phys = gas_norm * flux_scale
    stellar_phys = stellar_norm * flux_scale
    resid_phys = resid_norm * flux_scale

    total_chi2 = _finite_float(np.sum((resid_norm / noise) ** 2), 0.0)
    n_nonlin = (4 if fit_moments_4 else 2) + (2 if (has_gas_templates and not tie_gas) else 0) + mdegree
    n_lin = templates.shape[1] + (degree + 1 if degree >= 0 else 0)
    dof = max(1, n_pix - n_nonlin - n_lin)
    reduced_chi2 = _finite_float(total_chi2 / dof, 0.0)
    rms_residual = _finite_float(np.sqrt(np.mean(resid_phys * resid_phys)), 0.0)

    # Emission lines from upstream pp.gas_flux / pp.gas_flux_error
    emission_lines: List[Dict[str, Any]] = []
    if has_gas_templates:
        gas_flux_arr = np.asarray(getattr(pp, "gas_flux", np.zeros(len(gas_names))), dtype=float)
        gas_flux_err_arr = np.asarray(getattr(pp, "gas_flux_error", np.zeros(len(gas_names))), dtype=float) * err_scale
        dlam = np.gradient(wave)  # gas_flux is a sum over pixels: times the pixel size in Angstrom it is a line flux
        for idx, name in enumerate(gas_names):
            lam0 = _finite_float(line_waves[idx], 5000.0) if idx < len(line_waves) else 5000.0
            integ_norm = _finite_float(gas_flux_arr[idx], 0.0) if idx < len(gas_flux_arr) else 0.0
            integ_err_norm = _finite_float(gas_flux_err_arr[idx], 0.0) if idx < len(gas_flux_err_arr) else 0.0
            nearest_idx = int(np.argmin(np.abs(wave - lam0)))
            integ_norm, integ_err_norm = integ_norm * float(dlam[nearest_idx]), integ_err_norm * float(dlam[nearest_idx])
            amp_norm = integ_norm / max(math.sqrt(2 * math.pi) * gs_fit * lam0 / 299792.458, 1e-6)
            local_cont_norm = max(abs(_finite_float(stellar_norm[nearest_idx], 1.0)), 1e-6)
            ew_a = _finite_float(integ_norm / local_cont_norm, 0.0)

            integ_phys = _finite_float(integ_norm * flux_scale, 0.0)
            integ_err_phys = _finite_float(integ_err_norm * flux_scale, 0.0)
            snr_line = _finite_float(
                integ_phys / integ_err_phys
                if integ_err_phys > np.finfo(float).tiny
                else (999.0 if integ_phys > 0.0 else 0.0),
                0.0,
            )
            emission_lines.append({
                "id": name.lower().replace("[", "").replace("]", "").replace(" ", "_"),
                "label": name,
                "rest_wavelength_a": lam0,
                "amplitude": _finite_float(amp_norm * flux_scale, 0.0),
                "integrated_flux": integ_phys,
                "flux_err": integ_err_phys,
                "snr": snr_line,
                "equivalent_width_a": ew_a,
            })

    # Stellar template weights
    star_weights_raw = np.asarray(pp.weights[:n_stars], dtype=float)
    w_sum = max(_finite_float(np.sum(star_weights_raw), 1.0), 1e-12)
    template_weights: List[Dict[str, Any]] = []
    for idx in range(n_stars):
        meta = stellar_meta[idx] if idx < len(stellar_meta) else {
            "id": f"ssp_{idx}",
            "label": f"SSP Template {idx + 1}",
            "age_gyr": 1.0,
            "metallicity_mh": 0.0,
        }
        w = _finite_float(star_weights_raw[idx], 0.0)
        template_weights.append({
            "id": str(meta.get("id", f"ssp_{idx}")),
            "label": str(meta.get("label", f"SSP Template {idx + 1}")),
            "age_gyr": _finite_float(meta.get("age_gyr", 1.0), 1.0),
            "metallicity_mh": _finite_float(meta.get("metallicity_mh", 0.0), 0.0),
            "weight": _finite_float(w * flux_scale, 0.0),
            "light_fraction": _finite_float(w / w_sum, 0.0),
        })

    # LOSVD profile L(v) around V +/- 4*sigma
    v_span = max(4.0 * sig_fit, 300.0)
    v_grid = np.linspace(v_fit - v_span, v_fit + v_span, 121)
    losvd_vals = _gauss_hermite_losvd(v_grid, v_fit, sig_fit, h3_fit, h4_fit)
    gauss_vals = _gauss_hermite_losvd(v_grid, v_fit, sig_fit, 0.0, 0.0)
    losvd_profile = [
        {
            "v_kms": _finite_float(vv, 0.0),
            "losvd": _finite_float(ll, 0.0),
            "gaussian_ref": _finite_float(gg, 0.0),
        }
        for vv, ll, gg in zip(v_grid, losvd_vals, gauss_vals)
    ]

    nfev = int(getattr(pp, "nfev", 1) or 1)
    status_code = int(getattr(pp, "status", 1) or 0)
    converged = status_code > 0

    elapsed_ms = _finite_float((time.perf_counter() - t0) * 1000.0, 0.0)
    return {
        "engine_mode": "upstream",
        "engine_label": f"Upstream pPXF {ppxf_version}",
        "upstream_version": ppxf_version,
        "velscale_kms": _finite_float(velscale, velscale_kms),
        "n_pixels": n_pix,
        "degree": degree,
        "mdegree": mdegree,
        "fit_gas": fit_gas and has_gas_templates,
        "stellar": {
            "v_kms": v_fit,
            "v_err_kms": v_err,
            "sigma_kms": sig_fit,
            "sigma_err_kms": sig_err,
            "h3": h3_fit,
            "h3_err": h3_err,
            "h4": h4_fit,
            "h4_err": h4_err,
        },
        "gas": {
            "v_kms": gv_fit,
            "v_err_kms": gv_err,
            "sigma_kms": gs_fit,
            "sigma_err_kms": gs_err,
            "tied_to_stars": gas_tied,
        },
        "chi2": total_chi2,
        "dof": dof,
        "reduced_chi2": reduced_chi2,
        "rms_residual": rms_residual,
        "iterations": nfev,
        "converged": converged,
        "wavelength_a": _finite_list(wave),
        "data_flux": _finite_list(galaxy_phys),
        "flux_err": _finite_list(noise_phys),
        "best_fit": _finite_list(bestfit_phys),
        "stellar_component": _finite_list(stellar_phys),
        "gas_component": _finite_list(gas_phys),
        "residual": _finite_list(resid_phys),
        "emission_lines": emission_lines,
        "template_weights": template_weights,
        "losvd_profile": losvd_profile,
        "elapsed_ms": elapsed_ms,
    }


def _build_optical_ssp_templates(wave: np.ndarray) -> np.ndarray:
    """Fallback 3-age optical SSP template basis on `wave` when templates are not supplied."""
    x = wave / 5000.0
    t_young = x ** (-0.9)
    t_inter = x ** 0.1
    t_old = x ** 0.75
    features = [
        (3933.66, 3.2, 0.12, 0.35, 0.55),
        (3968.47, 3.2, 0.16, 0.36, 0.50),
        (4101.74, 4.5, 0.38, 0.18, 0.06),
        (4304.40, 4.0, 0.05, 0.22, 0.38),
        (4340.47, 4.5, 0.36, 0.16, 0.05),
        (4861.33, 4.8, 0.35, 0.18, 0.07),
        (5175.40, 3.8, 0.04, 0.20, 0.38),
        (5270.00, 3.5, 0.03, 0.14, 0.26),
        (5335.00, 3.5, 0.03, 0.12, 0.22),
        (5892.50, 3.5, 0.04, 0.16, 0.32),
    ]
    for lam0, sig_a, d_y, d_i, d_o in features:
        prof = np.exp(-0.5 * ((wave - lam0) / sig_a) ** 2)
        t_young = t_young * (1.0 - d_y * prof)
        t_inter = t_inter * (1.0 - d_i * prof)
        t_old = t_old * (1.0 - d_o * prof)
    return np.column_stack([t_young, t_inter, t_old])


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def main() -> int:
    real_stdout = sys.stdout
    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        if not raw.strip():
            raise ValueError("Empty stdin payload")
        try:
            payload = json.loads(raw, parse_constant=_reject_non_finite)
            _assert_finite_json(payload)
        except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
            raise ValueError(f"Invalid JSON payload: {exc}") from exc
        if not isinstance(payload, dict):
            raise ValueError("Input JSON must be an object")
        with contextlib.redirect_stdout(sys.stderr):
            result = run_upstream_ppxf(payload)
        real_stdout.write(json.dumps(_sanitize_json(result), allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        err_payload = {
            "ok": False,
            "error": _redact_secrets(str(exc)),
            "error_code": type(exc).__name__,
        }
        real_stdout.write(json.dumps(_sanitize_json(err_payload), allow_nan=False))
        real_stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
