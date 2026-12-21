#!/usr/bin/env python3
"""Real upstream DSPS / JAX worker for HaloSight (`POST /api/toolkits/dsps/run`).

Reads a JSON payload from stdin, executes real upstream `dsps` + `jax`
cosmological age and dust-attenuation calculations, and writes a single JSON
object to stdout with honest provenance (`engine_mode: "upstream"` or
`"analytical_preview"`).
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import numbers
import os
import re
import sys
from pathlib import Path
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_ALLOWED_SSP_SUFFIXES = (".h5", ".hdf5")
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


def _scalar(val: Any) -> float:
    """Safely extract a Python float from a 0D/1D JAX or NumPy array."""
    import numpy as np  # type: ignore

    arr = np.asarray(val, dtype=float).ravel()
    if arr.size == 0 or not math.isfinite(float(arr[0])):
        raise ValueError("non-finite scalar result from dsps")
    return float(arr[0])


SSP_BASENAME = "ssp_data_fsps_v3.2_lgmet_age.h5"
# FSPS solar metallicity (Conroy, Gunn & White 2009 convention used by the DSPS SSP tables).
Z_SUN_FSPS = 0.019


def _validate_request_ssp_path(raw_path: Any) -> str | None:
    """Validate request-supplied `ssp_file` against traversal, bad extensions, and CGS_DATA_ROOTS."""
    if raw_path is None:
        return None
    if not isinstance(raw_path, str):
        raise ValueError("Parameter 'ssp_file' must be a string path")
    trimmed = raw_path.strip()
    if not trimmed:
        return None
    if "\x00" in trimmed:
        raise ValueError("Invalid 'ssp_file': contains NUL byte")
    if trimmed.startswith("-"):
        raise ValueError("Invalid 'ssp_file': leading '-' is not permitted")
    expanded = os.path.expanduser(trimmed)
    p = Path(expanded)
    if ".." in p.parts:
        raise ValueError("Invalid 'ssp_file': path traversal ('..') is not permitted")
    if p.suffix.lower() not in _ALLOWED_SSP_SUFFIXES:
        raise ValueError("Invalid 'ssp_file': expected an HDF5 (.h5/.hdf5) SSP template file")
    if not p.is_file():
        return None
    canonical = p.resolve(strict=True)
    env_roots = os.environ.get("CGS_DATA_ROOTS", "").strip()
    if env_roots:
        roots: list[Path] = []
        for entry in env_roots.split(os.pathsep):
            entry = entry.strip()
            if not entry or "\x00" in entry:
                continue
            try:
                rc = Path(os.path.expanduser(entry)).resolve(strict=True)
                if rc.is_dir():
                    roots.append(rc)
            except OSError:
                continue
        if not roots:
            raise ValueError("Invalid 'ssp_file': no valid CGS_DATA_ROOTS directories configured")
        if not any(_is_within(canonical, root) for root in roots):
            raise ValueError(f"Invalid 'ssp_file': '{p.name}' is outside allowed data roots")
    return str(canonical)


def _is_within(candidate: Path, root: Path) -> bool:
    try:
        candidate.relative_to(root)
        return True
    except ValueError:
        return False


def _find_ssp_file(payload: dict[str, Any]) -> str | None:
    """SSP template file: request `ssp_file`, then CGS_DSPS_SSP_FILE, then DSPS_DRN."""
    req_ssp = _validate_request_ssp_path(payload.get("ssp_file"))
    if req_ssp is not None:
        return req_ssp
    env_cands: list[str | None] = [os.environ.get("CGS_DSPS_SSP_FILE")]
    drn = os.environ.get("DSPS_DRN")
    if drn and "\x00" not in drn:
        env_cands.append(os.path.join(drn, SSP_BASENAME))
    for c in env_cands:
        if not c or "\x00" in c:
            continue
        try:
            if os.path.isfile(c):
                return c
        except (OSError, ValueError):
            continue
    return None


def _run_sps(payload: dict[str, Any], t_obs_gyr: float, a_v: float, k_fn: Any) -> dict[str, Any]:
    """Real dsps SPS: SSP-weighted rest SED of the request SFH, plus Calzetti dust."""
    import dsps  # type: ignore
    import jax.numpy as jnp  # type: ignore
    import numpy as np  # type: ignore
    from dsps.constants import L_SUN_CGS  # type: ignore

    t = np.asarray(payload.get("sfh_t_gyr") or [], dtype=float)
    sfr = np.asarray(payload.get("sfh_sfr_msun_yr") or [], dtype=float)
    ssp_file = _find_ssp_file(payload)
    if t.size < 2 or t.size != sfr.size:
        return {"sps_note": "no star-formation history supplied; SPS not run"}
    if ssp_file is None:
        return {
            "sps_note": (
                f"SSP templates not found ({SSP_BASENAME}); set CGS_DSPS_SSP_FILE or DSPS_DRN. "
                "Only the cosmology and dust curve are upstream."
            )
        }
    ssp = dsps.load_ssp_templates(ssp_file)
    lg_z = float(payload.get("lg_z_solar", 0.0)) + math.log10(Z_SUN_FSPS)
    sed = dsps.calc_rest_sed_sfh_table_lognormal_mdf(
        jnp.asarray(t), jnp.asarray(sfr), lg_z, 0.2,
        ssp.ssp_lgmet, ssp.ssp_lg_age_gyr, ssp.ssp_flux, t_obs_gyr,
    )
    wave_a = np.asarray(ssp.ssp_wave, dtype=float)
    lnu = np.asarray(sed.rest_sed, dtype=float) * L_SUN_CGS  # erg/s/Hz
    k = np.asarray(k_fn(jnp.asarray(wave_a / 1.0e4, dtype=jnp.float32)), dtype=float)
    # Calzetti et al. (2000) is defined for 0.12-2.2 micron; outside it k can turn negative, so no brightening.
    atten_mag = np.maximum(a_v * k / 4.05, 0.0)
    keep = np.unique(np.linspace(0, wave_a.size - 1, 200).astype(int))
    ok = (lnu[keep] > 0.0) & np.isfinite(lnu[keep]) & np.isfinite(atten_mag[keep]) & np.isfinite(wave_a[keep])
    return {
        "sed_samples": [
            {
                "wave_rest_a": round(float(wave_a[i]), 3),
                "log10_lnu_intrinsic": round(math.log10(float(lnu[i])), 5),
                "log10_lnu_attenuated": round(math.log10(float(lnu[i])) - 0.4 * float(atten_mag[i]), 5),
            }
            for i, good in zip(keep, ok) if good
        ],
        "ssp_file": os.path.basename(ssp_file),
        "sps_note": "dsps.calc_rest_sed_sfh_table_lognormal_mdf on the request SFH (metallicity scatter 0.2 dex)",
    }


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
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


def _finite_param(payload: dict[str, Any], key: str, default: float) -> float:
    raw = payload.get(key, default)
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a finite number")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    return val


def _validate_float_seq(payload: dict[str, Any], key: str) -> None:
    if key not in payload or payload[key] is None:
        return
    raw = payload[key]
    if not isinstance(raw, (list, tuple)):
        raise ValueError(f"Parameter '{key}' must be a list of finite numbers")
    for idx, item in enumerate(raw):
        if isinstance(item, bool):
            raise ValueError(f"Parameter '{key}[{idx}]' must be a finite number")
        try:
            fval = float(item)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}[{idx}]' must be a finite number") from exc
        if not math.isfinite(fval):
            raise ValueError(f"Parameter '{key}[{idx}]' must be finite")


def run_upstream_dsps(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream `dsps` + `jax` calculations."""
    try:
        redshift = _finite_param(payload, "redshift", 0.5)
        a_v_raw = _finite_param(payload, "a_v", 0.3)
        om0 = _finite_param(payload, "omega_m", 0.3111)
        w0 = _finite_param(payload, "w0", -1.0)
        wa = _finite_param(payload, "wa", 0.0)
        h = _finite_param(payload, "h", 0.6766)
        _finite_param(payload, "lg_z_solar", 0.0)
        raw_dust_law = payload.get("dust_law", "calzetti")
        if raw_dust_law is not None and not isinstance(raw_dust_law, str):
            raise ValueError("Parameter 'dust_law' must be a string")
        _validate_float_seq(payload, "sfh_t_gyr")
        _validate_float_seq(payload, "sfh_sfr_msun_yr")
        _validate_request_ssp_path(payload.get("ssp_file"))
    except (TypeError, ValueError) as exc:
        return {
            "ok": False,
            "toolkit": "dsps",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Invalid numeric parameter for dsps: {exc}"),
        }

    try:
        import dsps  # type: ignore
        import dsps.cosmology.flat_wcdm as flat_wcdm  # type: ignore
        import dsps.dust.att_curves as att_curves  # type: ignore
        import jax  # type: ignore
        import jax.numpy as jnp  # type: ignore
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "dsps",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream dsps/jax not available: {exc}"),
        }

    redshift = max(0.0, min(redshift, 20.0))
    a_v = max(0.0, min(a_v_raw, 10.0))
    dust_law = (raw_dust_law or "calzetti").strip().lower()

    t_obs_gyr = _scalar(flat_wcdm.age_at_z(redshift, om0, w0, wa, h))

    # Evaluate real dsps dust attenuation curve across UV-NIR rest wavelengths (micron)
    wave_um = jnp.asarray([0.15, 0.28, 0.44, 0.55, 0.80, 1.25, 2.20], dtype=jnp.float32)
    if dust_law in ("calzetti", "calzetti00"):
        k_lambda = att_curves.calzetti00_k_lambda(wave_um)
        rv = 4.05
    else:
        # Salim+18 / Noll+09 power-law modification around Calzetti
        k_lambda = att_curves.sbl18_k_lambda(wave_um, -0.2, 2.0)
        rv = 4.05

    k_vals = [float(x) for x in jax.device_get(k_lambda).ravel()]
    att_curve = [
        {
            "wave_um": round(float(w), 4),
            "k_lambda": round(k, 4),
            "transmission": round(math.pow(10.0, -0.4 * a_v * (k / rv)), 6),
        }
        for w, k in zip([0.15, 0.28, 0.44, 0.55, 0.80, 1.25, 2.20], k_vals, strict=True)
    ]

    try:
        sps = _run_sps(
            payload, t_obs_gyr, a_v,
            att_curves.calzetti00_k_lambda if dust_law in ("calzetti", "calzetti00") else (lambda w: att_curves.sbl18_k_lambda(w, -0.2, 2.0)),
        )
    except Exception as exc:  # report, never hide: the caller labels the scope from this
        sps = {"sps_note": _redact_secrets(f"dsps SPS failed: {exc}")}

    dsps_ver = str(getattr(dsps, "__version__", "installed"))
    jax_ver = str(getattr(jax, "__version__", "installed"))

    return {
        "ok": True,
        "toolkit": "dsps",
        "engine_mode": "upstream",
        "engine_used": f"upstream_dsps ({dsps_ver})",
        "version": dsps_ver,
        "jax_version": jax_ver,
        "t_obs_gyr": round(t_obs_gyr, 6),
        "dust_attenuation_curve": att_curve,
        "upstream_scope": "sps" if "sed_samples" in sps else "cosmology_dust",
        **sps,
        "provenance_note": (
            f"Executed upstream dsps {dsps_ver} (JAX {jax_ver}): "
            "flat_wcdm.age_at_z + dust.att_curves"
            + ("; " + sps["sps_note"] if "sps_note" in sps else "")
        ),
    }


def main() -> int:
    try:
        raw_full = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw_full) > _MAX_STDIN_CHARS:
            raise ValueError(f"JSON payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw = raw_full.strip()
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw else {}
        _assert_finite_json(payload)
    except (json.JSONDecodeError, ValueError, OverflowError, RecursionError, UnicodeDecodeError) as exc:
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": "dsps",
                        "engine_mode": "analytical_preview",
                        "error": _redact_secrets(f"Invalid JSON payload: {exc}"),
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    if not isinstance(payload, dict):
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": "dsps",
                        "engine_mode": "analytical_preview",
                        "error": "Upstream request body must be a JSON object",
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            out = run_upstream_dsps(payload)
    except Exception as exc:
        out = {
            "ok": False,
            "toolkit": "dsps",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream dsps worker failed: {exc}"),
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
