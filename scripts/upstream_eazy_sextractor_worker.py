#!/usr/bin/env python3
"""Real upstream SEP / Photutils worker for HaloSight (`POST /api/toolkits/eazy-sextractor/run`).

Reads a JSON payload from stdin, builds or ingests the 2D astronomical image
cutout, runs real upstream `sep.Background` + `sep.extract` + `sep.sum_circle`
source detection and aperture photometry, and emits JSON to stdout with honest
provenance (`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import os
import re
import sys
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_IMAGE_DIM = 1024
_MAX_IMAGE_PIXELS = 262_144
_MAX_SEED = 2**63 - 1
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
    """Iteratively reject non-finite floats (including overflowed literals like 1e500)."""
    stack: list[Any] = [obj]
    while stack:
        cur = stack.pop()
        if isinstance(cur, bool):
            continue
        if isinstance(cur, float):
            if not math.isfinite(cur):
                raise ValueError("Non-finite JSON number not allowed")
        elif isinstance(cur, dict):
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)


def _round_finite(val: float, ndigits: int) -> float | None:
    return round(val, ndigits) if math.isfinite(val) else None


def _sanitize_version(raw: Any, fallback: str = "installed") -> str:
    ver = str(raw) if raw is not None else fallback
    ver = ver.strip()
    if not ver or len(ver) > 64 or "/" in ver or "\\" in ver:
        return fallback
    return ver


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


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


def _finite_float_param(cfg: dict[str, Any], key: str, default: float) -> float:
    raw = cfg[key] if key in cfg else default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"Parameter '{key}' must be a finite number")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    return val


def _int_param(
    cfg: dict[str, Any],
    key: str,
    default: int,
    *,
    lo: int | None = None,
    hi: int | None = None,
    clamp: bool = False,
) -> int:
    raw = cfg[key] if key in cfg else default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"Parameter '{key}' must be an integer")
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"Parameter '{key}' must be a finite integer")
        try:
            val = int(raw)
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be a finite integer") from exc
    else:
        val = raw
    if clamp:
        if lo is not None:
            val = max(lo, val)
        if hi is not None:
            val = min(hi, val)
    else:
        if lo is not None and val < lo:
            raise ValueError(f"Parameter '{key}' must be >= {lo}")
        if hi is not None and val > hi:
            raise ValueError(f"Parameter '{key}' must be <= {hi}")
    return val


def _parse_synthetic_params(cfg: dict[str, Any]) -> tuple[int, float, float, float, int, int]:
    size = _int_param(cfg, "image_size_px", 96, lo=32, hi=256, clamp=True)
    sky_level = _finite_float_param(cfg, "sky_level_adu", 120.0)
    sky_rms = max(_finite_float_param(cfg, "sky_rms_adu", 2.5), 0.1)
    psf_fwhm = max(_finite_float_param(cfg, "psf_fwhm_px", 3.0), 1.2)
    n_sources = _int_param(cfg, "n_synthetic_sources", 6, lo=1, hi=32, clamp=True)
    seed = _int_param(cfg, "seed", 42, lo=0, hi=_MAX_SEED, clamp=False)
    return size, sky_level, sky_rms, psf_fwhm, n_sources, seed


def _validate_image_2d(raw_image: Any, np: Any) -> Any:
    if not isinstance(raw_image, list) or not raw_image:
        raise ValueError("image_2d must be a non-empty 2D array of finite numbers")
    height = len(raw_image)
    if height > _MAX_IMAGE_DIM:
        raise ValueError(f"image_2d height exceeds limit ({_MAX_IMAGE_DIM})")
    first_row = raw_image[0]
    if not isinstance(first_row, list) or not first_row:
        raise ValueError("image_2d must be a non-empty 2D array of finite numbers")
    width = len(first_row)
    if width > _MAX_IMAGE_DIM or height * width > _MAX_IMAGE_PIXELS:
        raise ValueError(f"image_2d dimensions exceed limit ({_MAX_IMAGE_PIXELS} pixels)")
    for row in raw_image:
        if not isinstance(row, list) or len(row) != width:
            raise ValueError("image_2d must be a rectangular 2D array of finite numbers")
        for cell in row:
            if isinstance(cell, bool) or not isinstance(cell, (int, float)):
                raise ValueError("image_2d must contain only finite numbers")
    try:
        data = np.ascontiguousarray(np.asarray(raw_image, dtype=np.float64))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"image_2d must be a non-empty 2D array of finite numbers: {exc}") from exc
    if data.ndim != 2 or data.size == 0 or not np.all(np.isfinite(data)):
        raise ValueError("image_2d must be a non-empty 2D array of finite numbers")
    return data


def _build_synthetic_field(cfg: dict[str, Any]) -> Any:
    """Create a deterministic 2D C-contiguous float64 astronomical image for SEP extraction."""
    import numpy as np  # type: ignore

    size, sky_level, sky_rms, psf_fwhm, n_sources, seed = _parse_synthetic_params(cfg)
    sigma = psf_fwhm / 2.354820045

    rng = np.random.default_rng(seed)
    img = rng.normal(loc=sky_level, scale=sky_rms, size=(size, size)).astype(np.float64)
    yy, xx = np.mgrid[:size, :size]

    margin = max(10, int(round(3.5 * sigma)))
    for i in range(n_sources):
        cx = float(rng.uniform(margin, size - margin))
        cy = float(rng.uniform(margin, size - margin))
        amp = float(sky_rms * (12.0 + 4.0 * i))
        s = sigma * float(rng.uniform(0.9, 1.4))
        img += amp * np.exp(-0.5 * ((xx - cx) ** 2 + (yy - cy) ** 2) / (s * s))
    return np.ascontiguousarray(img, dtype=np.float64)


def run_upstream_sep(payload: dict[str, Any]) -> dict[str, Any]:
    """Run real upstream `sep` background subtraction and source extraction."""
    if "sextractor" in payload and payload["sextractor"] is not None and not isinstance(payload["sextractor"], dict):
        return {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": "Parameter 'sextractor' must be a JSON object",
        }
    sex_cfg = payload["sextractor"] if isinstance(payload.get("sextractor"), dict) else payload
    raw_image = sex_cfg.get("image_2d")
    try:
        detect_thresh = max(1.0, min(_finite_float_param(sex_cfg, "detect_thresh_sigma", 2.5), 20.0))
        minarea = _int_param(sex_cfg, "detect_minarea_px", 5, lo=3, hi=100, clamp=True)
        aperture_r = max(1.5, min(_finite_float_param(sex_cfg, "aperture_radius_px", 4.0), 25.0))
        zp = _finite_float_param(sex_cfg, "mag_zeropoint", 25.0)
        if raw_image is None:
            _parse_synthetic_params(sex_cfg)
    except (TypeError, ValueError, OverflowError) as exc:
        return {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": f"Invalid numeric parameter for eazy-sextractor: {_redact_secrets(str(exc))}",
        }

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import numpy as np  # type: ignore
            import sep  # type: ignore
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": f"Upstream sep not available: {_redact_secrets(str(exc))}",
        }

    try:
        if raw_image is not None:
            data = _validate_image_2d(raw_image, np)
        else:
            data = _build_synthetic_field(sex_cfg)
    except (TypeError, ValueError, OverflowError) as exc:
        return {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": f"Invalid image input for eazy-sextractor: {_redact_secrets(str(exc))}",
        }

    with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        bkg = sep.Background(data)
        data_sub = data - bkg
        global_bkg = float(bkg.globalback)
        global_rms_raw = float(bkg.globalrms)
        global_rms = global_rms_raw if (math.isfinite(global_rms_raw) and global_rms_raw >= 1e-6) else 1e-6

        objects = sep.extract(data_sub, detect_thresh, err=global_rms, minarea=minarea)
        n_det = int(len(objects))
        sources: list[dict[str, Any]] = []
        if n_det > 0:
            fluxes, fluxerrs, flags = sep.sum_circle(
                data_sub,
                objects["x"],
                objects["y"],
                aperture_r,
                err=global_rms,
            )
            for idx in range(min(n_det, 64)):
                flux_val = float(fluxes[idx])
                err_raw = float(fluxerrs[idx])
                err_val = err_raw if (math.isfinite(err_raw) and err_raw >= 1e-6) else 1e-6
                mag = zp - 2.5 * math.log10(max(flux_val, 1e-6)) if math.isfinite(flux_val) else float("nan")
                snr = flux_val / err_val if math.isfinite(flux_val) and math.isfinite(err_val) else float("nan")
                sources.append(
                    {
                        "id": idx + 1,
                        "x_px": _round_finite(float(objects["x"][idx]), 3),
                        "y_px": _round_finite(float(objects["y"][idx]), 3),
                        "a_px": _round_finite(float(objects["a"][idx]), 3),
                        "b_px": _round_finite(float(objects["b"][idx]), 3),
                        "theta_rad": _round_finite(float(objects["theta"][idx]), 4),
                        "flux_adu": _round_finite(flux_val, 4),
                        "flux_err_adu": _round_finite(err_val, 4),
                        "snr": _round_finite(snr, 3),
                        "mag_auto": _round_finite(mag, 4),
                        "flag": int(flags[idx]),
                    }
                )

    sep_ver = _sanitize_version(getattr(sep, "__version__", "installed"))
    return {
        "ok": True,
        "toolkit": "eazy-sextractor",
        "engine_mode": "upstream",
        "engine_used": f"upstream_sep ({sep_ver})",
        "version": sep_ver,
        "global_background_adu": _round_finite(global_bkg, 4),
        "global_rms_adu": _round_finite(global_rms, 4),
        "n_detected": n_det,
        "sources": sources,
        "provenance_note": (
            f"Executed upstream sep {sep_ver} (Background + extract + sum_circle) "
            f"on {data.shape[0]}x{data.shape[1]} image; {n_det} sources detected."
        ),
    }


def main() -> int:
    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw_stripped = raw.strip()
        payload = json.loads(raw_stripped, parse_constant=_reject_non_finite) if raw_stripped else {}
        _assert_finite_json(payload)
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": "eazy-sextractor",
                        "engine_mode": "analytical_preview",
                        "error": f"Invalid JSON payload: {_redact_secrets(str(exc))}",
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
                        "toolkit": "eazy-sextractor",
                        "engine_mode": "analytical_preview",
                        "error": "Upstream request body must be a JSON object",
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    try:
        out = run_upstream_sep(payload)
    except Exception as exc:
        out = {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": f"Upstream eazy-sextractor worker failed: {_redact_secrets(str(exc))}",
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
