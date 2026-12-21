#!/usr/bin/env python3
"""Upstream PHOEBE 2.4+/2.5+ worker for HaloSight's Eclipsing Binary Studio.

Reads a JSON payload on stdin containing the validated HaloSight PHOEBE run
configuration, Roche geometry summary, and phase grid, executes a real
upstream `phoebe` Bundle (`phoebe.default_binary`, `b.add_dataset('lc'/'rv')`,
`b.run_compute`), and emits JSON on stdout with synthesized normalized light
curves, primary/secondary radial velocities, and eclipse depth diagnostics.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import re
import sys
from typing import Any


PASSBAND_MAP = {
    "johnson_v": "Johnson:V",
    "johnson_b": "Johnson:B",
    "tess": "TESS:T",
    "kepler": "Kepler:mean",
    "sloan_g": "SDSS:g",
    "sloan_r": "SDSS:r",
}
_VALID_MORPHOLOGIES = ("detached", "semi_detached", "contact")
_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_PHASES = 100_000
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


def _finite_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _require_finite_float(mapping: dict[str, Any], key: str, section: str) -> float:
    if key not in mapping:
        raise ValueError(f"PHOEBE payload '{section}' missing required numeric field '{key}'")
    raw = mapping[key]
    if isinstance(raw, bool):
        raise ValueError(f"PHOEBE field '{section}.{key}' must be a number, not bool")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"PHOEBE field '{section}.{key}' must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"PHOEBE field '{section}.{key}' must be finite")
    return val


def _optional_finite_float(mapping: dict[str, Any], key: str, default: float, section: str) -> float:
    if key not in mapping or mapping[key] is None:
        return default
    return _require_finite_float(mapping, key, section)


def _optional_bool(mapping: dict[str, Any], key: str, default: bool, section: str) -> bool:
    if key not in mapping or mapping[key] is None:
        return default
    raw = mapping[key]
    if not isinstance(raw, bool):
        raise ValueError(f"PHOEBE field '{section}.{key}' must be a boolean")
    return raw


def _optional_str(mapping: dict[str, Any], key: str, default: str, section: str) -> str:
    if key not in mapping or mapping[key] is None:
        return default
    raw = mapping[key]
    if not isinstance(raw, str):
        raise ValueError(f"PHOEBE field '{section}.{key}' must be a string")
    if "\x00" in raw:
        raise ValueError(f"PHOEBE field '{section}.{key}' must not contain NUL bytes")
    return raw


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


def _cyclic_dist(a: float, b: float) -> float:
    dp = abs(a - b)
    return min(dp, abs(1.0 - dp))


def _set_if_present(bundle: Any, qualifier: str, value: Any, **kwargs: Any) -> None:
    try:
        bundle.set_value(qualifier, value=value, **kwargs)
    except Exception:
        pass


def run_upstream_phoebe(payload: dict[str, Any]) -> dict[str, Any]:
    with contextlib.redirect_stdout(sys.stderr):
        return _run_upstream_phoebe_inner(payload)


def _run_upstream_phoebe_inner(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("PHOEBE payload must be a JSON object")
    try:
        import numpy as np
    except ModuleNotFoundError as exc:
        raise ModuleNotFoundError(f"Optional upstream package 'numpy' is not installed: {exc}") from exc
    try:
        import phoebe
    except ModuleNotFoundError as exc:
        raise ModuleNotFoundError(f"Optional upstream package 'phoebe' is not installed: {exc}") from exc

    for req_key, expected_type in (
        ("config", dict),
        ("roche", dict),
        ("derived", dict),
        ("phases", list),
    ):
        if req_key not in payload or not isinstance(payload[req_key], expected_type):
            raise ValueError(f"PHOEBE payload missing required {expected_type.__name__} field '{req_key}'")
    cfg = payload["config"]
    roche = payload["roche"]
    derived = payload["derived"]
    raw_phases = payload["phases"]
    if len(raw_phases) < 3:
        raise ValueError("PHOEBE worker requires at least 3 phase points")
    if len(raw_phases) > _MAX_PHASES:
        raise ValueError(f"PHOEBE worker accepts at most {_MAX_PHASES} phase points")
    phases: list[float] = []
    for p in raw_phases:
        if isinstance(p, bool):
            raise ValueError("PHOEBE phases must contain only finite numbers, not bool")
        try:
            fp = float(p)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("PHOEBE phases must contain only finite numbers") from exc
        if not math.isfinite(fp):
            raise ValueError("PHOEBE phases must contain only finite numbers")
        phases.append(fp)

    morphology = _optional_str(cfg, "morphology", "detached", "config")
    if morphology not in _VALID_MORPHOLOGIES:
        raise ValueError(f"Unsupported PHOEBE morphology: {morphology!r}")
    passband_key = _optional_str(cfg, "passband", "kepler", "config")
    passband_name = PASSBAND_MAP.get(passband_key, "Johnson:V")

    period_days = _require_finite_float(cfg, "period_days", "config")
    q = _require_finite_float(cfg, "mass_ratio_q", "config")
    sma_rsun = _require_finite_float(derived, "semi_major_axis_rsun", "derived")
    incl_deg = _require_finite_float(cfg, "inclination_deg", "config")
    ecc = _require_finite_float(cfg, "eccentricity", "config")
    omega_deg = _require_finite_float(cfg, "omega_deg", "config")
    gamma_kms = _require_finite_float(cfg, "gamma_kms", "config")
    teff1_k = _require_finite_float(cfg, "teff1_k", "config")
    teff2_k = _require_finite_float(cfg, "teff2_k", "config")
    r1_rsun = _require_finite_float(roche, "r1_eff_rsun", "roche")
    r2_rsun = _require_finite_float(roche, "r2_eff_rsun", "roche")
    fillout_factor = _require_finite_float(roche, "fillout_factor", "roche")
    ld1_u1 = _require_finite_float(cfg, "ld1_u1", "config")
    ld1_u2 = _require_finite_float(cfg, "ld1_u2", "config")
    ld2_u1 = _require_finite_float(cfg, "ld2_u1", "config")
    ld2_u2 = _require_finite_float(cfg, "ld2_u2", "config")
    albedo1 = _require_finite_float(cfg, "albedo1", "config")
    albedo2 = _require_finite_float(cfg, "albedo2", "config")
    third_light = _require_finite_float(cfg, "third_light", "config")
    include_ellipsoidal = _optional_bool(cfg, "include_ellipsoidal", True, "config")
    include_reflection = _optional_bool(cfg, "include_reflection", True, "config")

    if period_days <= 0.0 or q <= 0.0 or sma_rsun <= 0.0:
        raise ValueError("PHOEBE period_days, mass_ratio_q, and semi_major_axis_rsun must be positive")
    if teff1_k <= 0.0 or teff2_k <= 0.0:
        raise ValueError("PHOEBE teff1_k and teff2_k must be positive")
    if not (0.0 <= ecc < 1.0):
        raise ValueError("PHOEBE eccentricity must be in [0, 1)")
    if morphology in ("detached", "semi_detached") and r1_rsun <= 0.0:
        raise ValueError("PHOEBE r1_eff_rsun must be positive")
    if morphology == "detached" and r2_rsun <= 0.0:
        raise ValueError("PHOEBE r2_eff_rsun must be positive")
    if morphology == "contact" and fillout_factor < 0.0:
        raise ValueError("PHOEBE fillout_factor must be non-negative")

    # Suppress verbose PHOEBE progress output so stdout remains pure JSON
    if hasattr(phoebe, "logger"):
        try:
            phoebe.logger(clevel="ERROR")
        except Exception:
            pass
    if hasattr(phoebe, "progressbars_off"):
        try:
            phoebe.progressbars_off()
        except Exception:
            pass

    if morphology == "contact":
        b = phoebe.default_binary(contact_binary=True)
        b.flip_constraint("fillout_factor@contact_envelope", solve_for="requiv@primary")
    else:
        b = phoebe.default_binary()
        if morphology == "semi_detached":
            b.add_constraint("semidetached", "secondary")

    # Orbital parameters
    b.set_value("period@binary", period_days)
    b.set_value("q@binary", q)
    b.set_value("sma@binary", sma_rsun)
    b.set_value("incl@binary", incl_deg)
    if morphology != "contact":
        b.set_value("ecc@binary", ecc)
        b.set_value("per0@binary", omega_deg)
    b.set_value("vgamma@system", gamma_kms)

    # Component parameters
    b.set_value("teff@primary", teff1_k)
    b.set_value("teff@secondary", teff2_k)
    if morphology == "detached":
        b.set_value("requiv@primary", r1_rsun)
        b.set_value("requiv@secondary", r2_rsun)
    elif morphology == "semi_detached":
        b.set_value("requiv@primary", r1_rsun)
    elif morphology == "contact":
        b.set_value("fillout_factor@contact_envelope", max(fillout_factor, 1e-3))

    _set_if_present(b, "irrad_frac_refl_bol@primary", albedo1)
    _set_if_present(b, "irrad_frac_refl_bol@secondary", albedo2)

    times = np.asarray(phases, dtype=float) * period_days
    try:
        b.add_dataset("lc", compute_times=times, passband=passband_name, dataset="lc01")
    except Exception:
        b.add_dataset("lc", compute_times=times, passband="Johnson:V", dataset="lc01")

    b.add_dataset("rv", compute_times=times, dataset="rv01")

    # Configure atmosphere & limb darkening for deterministic offline synthesis
    _set_if_present(b, "atm@primary", "blackbody")
    _set_if_present(b, "atm@secondary", "blackbody")
    _set_if_present(b, "ntriangles@primary", 600)
    _set_if_present(b, "ntriangles@secondary", 600)
    _set_if_present(b, "l3_mode@lc01", "fraction")
    _set_if_present(b, "l3_frac@lc01", third_light)
    _set_if_present(b, "ld_mode@primary@lc01", "manual")
    _set_if_present(b, "ld_func@primary@lc01", "quadratic")
    _set_if_present(b, "ld_coeffs@primary@lc01", [ld1_u1, ld1_u2])
    _set_if_present(b, "ld_mode@secondary@lc01", "manual")
    _set_if_present(b, "ld_func@secondary@lc01", "quadratic")
    _set_if_present(b, "ld_coeffs@secondary@lc01", [ld2_u1, ld2_u2])
    _set_if_present(b, "ld_mode@primary@rv01", "manual")
    _set_if_present(b, "ld_func@primary@rv01", "quadratic")
    _set_if_present(b, "ld_coeffs@primary@rv01", [ld1_u1, ld1_u2])
    _set_if_present(b, "ld_mode@secondary@rv01", "manual")
    _set_if_present(b, "ld_func@secondary@rv01", "quadratic")
    _set_if_present(b, "ld_coeffs@secondary@rv01", [ld2_u1, ld2_u2])
    _set_if_present(b, "ld_mode_bol@primary", "manual")
    _set_if_present(b, "ld_mode_bol@secondary", "manual")

    if morphology != "contact" and not include_ellipsoidal:
        _set_if_present(b, "distortion_method@primary", "sphere")
        _set_if_present(b, "distortion_method@secondary", "sphere")

    irrad_method = "horvat" if include_reflection else "none"
    b.run_compute(irrad_method=irrad_method, model="halosight_model")

    fluxes_raw = np.asarray(b.get_value("fluxes@lc01@halosight_model"), dtype=float)
    rv1_arr = np.asarray(b.get_value("rvs@primary@rv01@halosight_model"), dtype=float)
    rv2_arr = np.asarray(b.get_value("rvs@secondary@rv01@halosight_model"), dtype=float)

    if len(fluxes_raw) != len(phases) or len(rv1_arr) != len(phases) or len(rv2_arr) != len(phases):
        raise RuntimeError("PHOEBE model output length mismatch with requested phase grid")

    # Normalize light curve using out-of-eclipse points (top quartile median)
    finite_flux = fluxes_raw[np.isfinite(fluxes_raw) & (fluxes_raw > 0.0)]
    if finite_flux.size == 0:
        raise RuntimeError("PHOEBE returned non-finite or non-positive fluxes")
    q75 = float(np.percentile(finite_flux, 75))
    ooe_flux = finite_flux[finite_flux >= q75 * 0.995]
    norm_flux = float(np.median(ooe_flux)) if ooe_flux.size > 0 else float(np.max(finite_flux))
    norm_flux = max(norm_flux, 1e-12)

    flux_norm_list = [
        max(_finite_float(f, norm_flux) / norm_flux, 1e-6)
        for f in fluxes_raw
    ]
    delta_mag_list = [-2.5 * math.log10(f) for f in flux_norm_list]

    # Eclipse depth diagnostics using the same non-overlapping windows as cgs-core
    sec_phase = _optional_finite_float(derived, "secondary_eclipse_phase", 0.5, "derived")
    sec_wrapped = sec_phase - 1.0 if sec_phase > 0.5 else sec_phase
    conj_sep = min(sec_phase, 1.0 - sec_phase)
    depth_window = min(0.15, 0.45 * conj_sep)

    pri_candidates = [
        f for ph, f in zip(phases, flux_norm_list) if _cyclic_dist(ph, 0.0) <= depth_window
    ]
    sec_candidates = [
        f for ph, f in zip(phases, flux_norm_list) if _cyclic_dist(ph, sec_wrapped) <= depth_window
    ]
    pri_min = min(pri_candidates) if pri_candidates else 1.0
    sec_min = min(sec_candidates) if sec_candidates else 1.0

    primary_depth = _finite_float(max(0.0, 1.0 - pri_min), 0.0)
    secondary_depth = _finite_float(max(0.0, 1.0 - sec_min), 0.0)
    primary_mag = _finite_float(-2.5 * math.log10(max(pri_min, 1e-6)), 0.0)
    secondary_mag = _finite_float(-2.5 * math.log10(max(sec_min, 1e-6)), 0.0)

    version = str(getattr(phoebe, "__version__", "unknown"))
    return {
        "engine_mode": "upstream",
        "engine_used": "upstream_phoebe",
        "engine_label": f"Upstream PHOEBE {version} (Python)",
        "upstream_version": version,
        "flux_norm": flux_norm_list,
        "delta_mag": delta_mag_list,
        "rv1_kms": [_finite_float(v, 0.0) for v in rv1_arr],
        "rv2_kms": [_finite_float(v, 0.0) for v in rv2_arr],
        "primary_eclipse_depth": primary_depth,
        "secondary_eclipse_depth": secondary_depth,
        "primary_eclipse_mag": primary_mag,
        "secondary_eclipse_mag": secondary_mag,
    }


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        safe_msg = _redact_secrets(message)
        err = {"ok": False, "error": safe_msg, "error_code": "ArgumentError"}
        sys.stdout.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        sys.stdout.flush()
        sys.stderr.write(f"{self.prog}: error: {safe_msg}\n")
        raise SystemExit(2)


def main() -> int:
    parser = _JsonArgumentParser(description="HaloSight upstream PHOEBE worker")
    parser.add_argument("--mode", choices=["run"], default="run")
    parser.parse_args()

    real_stdout = sys.stdout
    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        if not raw.strip():
            err = {"ok": False, "error": "Empty stdin payload", "error_code": "ValueError"}
            real_stdout.write(json.dumps(err, allow_nan=False))
            real_stdout.flush()
            sys.stderr.write("Empty stdin payload\n")
            return 2
        payload = json.loads(raw, parse_constant=_reject_non_finite)
        _assert_finite_json(payload)
        if not isinstance(payload, dict):
            raise ValueError("Input JSON must be an object")
        with contextlib.redirect_stdout(sys.stderr):
            result = run_upstream_phoebe(payload)
        real_stdout.write(json.dumps(_sanitize_json(result), allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        safe_msg = _redact_secrets(str(exc))
        err = {"ok": False, "error": safe_msg, "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"upstream_phoebe_worker error: {safe_msg}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
