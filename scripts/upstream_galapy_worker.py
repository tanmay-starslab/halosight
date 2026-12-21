#!/usr/bin/env python3
"""Real upstream GalaPy (`galapy-fit`) worker for HaloSight.

Reads a JSON payload from stdin, executes real upstream `galapy` (`galapy-fit`
0.6.x) panchromatic SED (`galapy.Galaxy.GXY`) or cosmology + star-formation
history (`galapy.Cosmology.CSM` + `galapy.StarFormationHistory.SFH`)
calculations, and writes a single JSON object to stdout with honest provenance
(`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import contextlib
import importlib.metadata
import io
import json
import math
import os
import re
import sys
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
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


def _galapy_version(galapy_mod: Any) -> str:
    for dist_name in ("galapy-fit", "galapy"):
        try:
            ver = importlib.metadata.version(dist_name)
            if ver:
                return _sanitize_version(ver)
        except (importlib.metadata.PackageNotFoundError, OSError, ValueError):
            continue
    return _sanitize_version(getattr(galapy_mod, "__version__", None))


def _parse_clamped_float(payload: dict[str, Any], key: str, default: float, lo: float, hi: float) -> float:
    raw = payload[key] if key in payload else default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"Parameter '{key}' must be a finite number")
    try:
        num = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(num):
        raise ValueError(f"Parameter '{key}' must be finite")
    return max(lo, min(hi, num))


def _map_sfh_model(sfh_kind: str) -> str:
    key = sfh_kind.strip().lower()
    if key in ("delayed_exponential", "delayedexp", "delayed"):
        return "delayedexp"
    if key in ("log_normal", "lognormal"):
        return "lognormal"
    return "insitu"


def run_upstream_galapy(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream `galapy` (`galapy-fit`) calculations."""
    try:
        redshift = _parse_clamped_float(payload, "redshift", 2.0, 1e-4, 15.0)
        age_gyr = _parse_clamped_float(payload, "age_gyr", 0.5, 0.01, 13.5)
        tau_star_gyr = _parse_clamped_float(payload, "tau_star_gyr", 0.3, 0.01, 10.0)
        psi_max = _parse_clamped_float(payload, "psi_max_msun_yr", 50.0, 1e-3, 1e5)
        if "tau_v_ism" in payload:
            _parse_clamped_float(payload, "tau_v_ism", 0.0, 0.0, 100.0)
        if "preset_id" in payload and payload["preset_id"] is not None and not isinstance(payload["preset_id"], str):
            raise ValueError("Parameter 'preset_id' must be a string")
        raw_sfh_kind = payload["sfh_kind"] if "sfh_kind" in payload else "in_situ"
        if not isinstance(raw_sfh_kind, str):
            raise ValueError("Parameter 'sfh_kind' must be a string")
        sfh_model = _map_sfh_model(raw_sfh_kind)
    except (TypeError, ValueError, OverflowError) as exc:
        return {
            "ok": False,
            "toolkit": "galapy",
            "engine_mode": "analytical_preview",
            "error": f"Invalid parameter for galapy: {_redact_secrets(str(exc))}",
        }

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import galapy  # type: ignore[import-not-found]
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "galapy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream galapy-fit not available: {_redact_secrets(str(exc))}",
        }

    galapy_ver = _galapy_version(galapy)
    age_yr = age_gyr * 1.0e9
    tau_star_yr = tau_star_gyr * 1.0e9

    # 1. Try full upstream galapy.Galaxy.GXY panchromatic SED synthesis first.
    gxy_error: str | None = None
    try:
        import numpy as np  # type: ignore

        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            from galapy.Galaxy import GXY  # type: ignore[import-not-found]

            # galapy-fit takes component dicts (sfh=..., ism=...), not dotted keys. The
            # dust tau_V of the preview has no GalaPy equivalent (its ISM is the
            # molecular-cloud + diffuse-dust model), so dust stays at GalaPy defaults.
            # insitu takes psi_max; delayedexp and lognormal take psi_norm (a normalisation,
            # not the peak SFR), so the amplitude is passed through unchanged for those.
            amp_key = "psi_max" if sfh_model == "insitu" else "psi_norm"
            gxy = GXY(age=age_yr, redshift=redshift, sfh={"model": sfh_model})
            gxy.set_parameters(
                age=age_yr, redshift=redshift, sfh={amp_key: psi_max, "tau_star": tau_star_yr}
            )

            wl_obs_a = np.asarray(gxy.wl(obs=True), dtype=float)
            sed_mjy = np.asarray(gxy.get_SED(), dtype=float)

        if wl_obs_a.ndim != 1 or sed_mjy.ndim != 1 or wl_obs_a.shape != sed_mjy.shape:
            raise ValueError("galapy.Galaxy.GXY returned mismatched wavelength and SED arrays")
        mask = np.isfinite(wl_obs_a) & np.isfinite(sed_mjy) & (wl_obs_a > 0.0)
        wl_um = wl_obs_a[mask] / 1.0e4
        flux_mjy = np.maximum(sed_mjy[mask], 0.0)
        if wl_um.size < 8:
            raise ValueError("galapy.Galaxy.GXY returned fewer than 8 valid SED bins")

        order = np.argsort(wl_um)
        wl_um = wl_um[order]
        flux_mjy = flux_mjy[order]
        # Downsample uniformly to <= 160 points for compact JSON transport
        if wl_um.size > 160:
            idx = np.linspace(0, wl_um.size - 1, 160, dtype=int)
            wl_um = wl_um[idx]
            flux_mjy = flux_mjy[idx]

        sed_samples = [
            {"lambda_obs_um": _round_finite(float(w), 5), "fnu_mjy": float(f"{float(f):.6e}")}
            for w, f in zip(wl_um, flux_mjy, strict=True)
            if math.isfinite(float(w)) and math.isfinite(float(f))
        ]

        d_l_mpc: float | None = None
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                from galapy.Cosmology import CSM  # type: ignore[import-not-found]

                csm = CSM("Planck18")
                dl_val = float(csm.DL(redshift))
                if math.isfinite(dl_val) and dl_val > 0.0:
                    d_l_mpc = round(dl_val, 3)
        except Exception:
            d_l_mpc = None

        out: dict[str, Any] = {
            "ok": True,
            "toolkit": "galapy",
            "engine_mode": "upstream",
            "engine_used": f"upstream_galapy ({galapy_ver})",
            "version": galapy_ver,
            "execution_path": "galapy.Galaxy.GXY",
            "sfh_model": sfh_model,
            "redshift": redshift,
            "age_gyr": age_gyr,
            "sed_samples": sed_samples,
            "provenance_note": (
                f"Executed upstream galapy-fit {galapy_ver} (galapy.Galaxy.GXY) "
                f"with {len(sed_samples)} panchromatic SED bins at z={redshift:.4g}; "
                "tau_V is not mapped (GalaPy uses its own ISM model)."
            ),
        }
        if d_l_mpc is not None:
            out["luminosity_distance_mpc"] = d_l_mpc
        return out
    except Exception as exc:
        gxy_error = _redact_secrets(str(exc))

    # 2. If GXY SSP HDF5 tables are not downloaded locally, run real upstream
    #    galapy.Cosmology.CSM + galapy.StarFormationHistory.SFH directly.
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            from galapy.Cosmology import CSM  # type: ignore[import-not-found]
            from galapy.StarFormationHistory import SFH  # type: ignore[import-not-found]

            csm = CSM("Planck18")
            d_l_mpc = float(csm.DL(redshift))
            if not math.isfinite(d_l_mpc) or d_l_mpc <= 0.0:
                raise ValueError("non-finite luminosity_distance from galapy.Cosmology.CSM")

            sfh_obj = SFH(model=sfh_model)
            sfr_now = float(sfh_obj(age_yr))
            if not math.isfinite(sfr_now):
                raise ValueError("non-finite SFR from galapy.StarFormationHistory.SFH")

        return {
            "ok": True,
            "toolkit": "galapy",
            "engine_mode": "upstream",
            "engine_used": f"upstream_galapy ({galapy_ver})",
            "version": galapy_ver,
            "execution_path": "galapy.Cosmology.CSM+StarFormationHistory.SFH",
            "sfh_model": sfh_model,
            "redshift": redshift,
            "age_gyr": age_gyr,
            "luminosity_distance_mpc": _round_finite(d_l_mpc, 3),
            "sfr_msun_yr": _round_finite(max(0.0, sfr_now), 6),
            "provenance_note": (
                f"Executed upstream galapy-fit {galapy_ver} "
                "(galapy.Cosmology.CSM + galapy.StarFormationHistory.SFH; "
                f"full GXY SED skipped: {gxy_error})"
            ),
        }
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "galapy",
            "engine_mode": "analytical_preview",
            "error": (
                f"Upstream galapy-fit execution failed (GXY: {gxy_error}; "
                f"CSM/SFH: {_redact_secrets(str(exc))})"
            ),
        }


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
                        "toolkit": "galapy",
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
                        "toolkit": "galapy",
                        "engine_mode": "analytical_preview",
                        "error": "Upstream request body must be a JSON object",
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    try:
        out = run_upstream_galapy(payload)
    except Exception as exc:
        out = {
            "ok": False,
            "toolkit": "galapy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream galapy worker failed: {_redact_secrets(str(exc))}",
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
