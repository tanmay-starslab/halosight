#!/usr/bin/env python3
"""Upstream py_mesa_reader (mesa_reader.MesaData) worker for HaloSight MESA Studio.

Reads JSON on stdin:
    {"filename": "history.data", "content": "<MESA history.data text>"}

Parses the MESA history file using the real upstream `mesa_reader.MesaData`
package and emits a HaloSight `MesaUploadResult`-compatible JSON object on
stdout. Exits with code 2 if `mesa_reader` is not installed in the active
Python environment so the Rust server can fall back cleanly to its native
parser with an explicit label.
"""

from __future__ import annotations

import contextlib
import importlib.metadata
import json
import math
import os
import re
import sys
import tempfile
from typing import Any

LOG_T_EFF_SUN = 3.7613263
LOG_G_SUN_CGS = 4.438068
Z_SUN = 0.0142
_MAX_STDIN_CHARS = 32 * 1024 * 1024
_CTRL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")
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


def _clean_display_filename(raw: Any) -> str:
    if raw is None:
        return "history.data"
    if not isinstance(raw, str):
        raise ValueError("Parameter 'filename' must be a string")
    if "\x00" in raw:
        raise ValueError("Parameter 'filename' must not contain NUL bytes")
    cleaned = _CTRL_CHARS_RE.sub("", raw).strip()
    return cleaned[:255] if cleaned else "history.data"


def _finite_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _safe_pow10(exp: Any, default: float = 1.0) -> float:
    f = _finite_float(exp, 0.0)
    clamped = max(-300.0, min(300.0, f))
    try:
        res = 10.0 ** clamped
        return res if math.isfinite(res) else default
    except OverflowError:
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


def _get_version() -> str:
    for pkg in ("mesa-reader", "mesa_reader", "py_mesa_reader"):
        try:
            return importlib.metadata.version(pkg)
        except Exception:
            continue
    return "installed"


def _col(h: Any, names: list[str], n: int, default: float) -> list[float]:
    avail = set(getattr(h, "bulk_names", []) or [])
    for name in names:
        if name in avail:
            arr = h.data(name)
            out = [_finite_float(v, default) for v in arr]
            if len(out) != n:
                raise ValueError(f"MESA column '{name}' length {len(out)} does not match log_L length {n}")
            return out
    return [default] * n


def _classify_phase(
    idx: int,
    center_h1: float,
    center_he4: float,
    log_teff: float,
    log_l: float,
    log_tc: float,
    mass_msun: float,
    he_core_m: float,
) -> str:
    if idx == 0 and center_h1 > 0.55:
        return "zams"
    if log_tc >= 9.0:
        return "core_collapse"
    if center_h1 > 1e-4:
        return "main_sequence"
    if mass_msun < 1.45 and log_teff > 4.0 and log_l < 2.5 and center_he4 < 0.05:
        return "white_dwarf"
    if mass_msun >= 8.0 and log_teff >= 4.35 and he_core_m > 0.0 and mass_msun <= he_core_m * 1.25:
        return "wolf_rayet"
    if center_he4 > 1e-4:
        if log_tc >= 7.95:
            return "core_he_burn"
        if log_teff > 3.72:
            return "subgiant"
        return "supergiant" if mass_msun >= 8.0 else "rgb"
    if mass_msun >= 8.0:
        return "supergiant"
    if log_teff > 4.1:
        return "white_dwarf"
    return "agb"


def _spectral_type(teff_k: float) -> str:
    if teff_k >= 30000.0:
        return "O"
    if teff_k >= 10000.0:
        return "B"
    if teff_k >= 7500.0:
        return "A"
    if teff_k >= 6000.0:
        return "F"
    if teff_k >= 5200.0:
        return "G"
    if teff_k >= 3700.0:
        return "K"
    return "M"


def _remnant_label(m0: float) -> str:
    if m0 < 0.65:
        return "He White Dwarf"
    if m0 < 6.5:
        return "CO White Dwarf"
    if m0 < 8.0:
        return "ONe White Dwarf"
    if m0 < 22.0:
        return "Neutron Star (CCSN)"
    return "Black Hole (CCSN / Direct Collapse)"


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _emit_error(real_stdout: Any, message: str, error_code: str, stderr_line: str) -> int:
    safe_msg = _redact_secrets(message)
    safe_stderr = _redact_secrets(stderr_line)
    err = {"ok": False, "error": safe_msg, "error_code": error_code}
    real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False))
    real_stdout.flush()
    sys.stderr.write(f"{safe_stderr}\n")
    return 1


def main() -> int:
    real_stdout = sys.stdout
    try:
        with contextlib.redirect_stdout(sys.stderr):
            try:
                import mesa_reader as mr  # type: ignore
            except Exception:
                real_stdout.write(json.dumps({"error": "mesa_reader_not_installed"}, allow_nan=False))
                real_stdout.flush()
                return 2

            try:
                raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
                if len(raw) > _MAX_STDIN_CHARS:
                    raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
                req = json.loads(raw, parse_constant=_reject_non_finite) if raw.strip() else {}
                _assert_finite_json(req)
            except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
                msg = f"Invalid JSON input: {exc}"
                return _emit_error(real_stdout, msg, "ValueError", msg)
            if not isinstance(req, dict):
                return _emit_error(
                    real_stdout,
                    "Input JSON must be an object",
                    "ValueError",
                    "Invalid JSON input: Input JSON must be an object",
                )

            try:
                filename = _clean_display_filename(req.get("filename"))
            except ValueError as exc:
                msg = str(exc)
                return _emit_error(real_stdout, msg, "ValueError", msg)

            raw_content = req.get("content")
            if raw_content is None:
                content = ""
            elif isinstance(raw_content, str):
                if "\x00" in raw_content:
                    msg = "MESA history.data content must not contain NUL bytes"
                    return _emit_error(real_stdout, msg, "ValueError", msg)
                content = raw_content
            else:
                msg = "Parameter 'content' must be a string"
                return _emit_error(real_stdout, msg, "ValueError", msg)
            if not content.strip():
                return _emit_error(
                    real_stdout,
                    "Empty MESA history.data content",
                    "ValueError",
                    "Empty MESA history.data content",
                )

            version = _get_version()

            with tempfile.TemporaryDirectory(prefix="halosight_mesa_") as tmpdir:
                path = os.path.join(tmpdir, "history.data")
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(content)
                try:
                    h = mr.MesaData(path)
                except Exception as exc:
                    msg = f"mesa_reader.MesaData failed to parse '{filename}': {exc}"
                    return _emit_error(real_stdout, msg, type(exc).__name__, msg)

            columns = [str(c) for c in (getattr(h, "bulk_names", []) or [])]
            avail = set(columns)
            if "log_L" not in avail or "log_Teff" not in avail:
                msg = "MESA history.data must include at least 'log_L' and 'log_Teff' columns."
                return _emit_error(real_stdout, msg, "ValueError", msg)

            log_l_arr = [_finite_float(v, 0.0) for v in h.data("log_L")]
            n_total = len(log_l_arr)
            if n_total == 0:
                msg = "MESA history.data contains zero model rows."
                return _emit_error(real_stdout, msg, "ValueError", msg)

            model_arr = _col(h, ["model_number"], n_total, 1.0)
            age_arr = _col(h, ["star_age", "age"], n_total, 0.0)
            mass_arr = _col(h, ["star_mass", "mass"], n_total, 1.0)
            he_core_arr = _col(h, ["he_core_mass"], n_total, 0.0)
            co_core_arr = _col(h, ["c_core_mass", "co_core_mass"], n_total, 0.0)
            log_teff_arr = _col(h, ["log_Teff"], n_total, LOG_T_EFF_SUN)
            has_log_r = "log_R" in avail
            log_r_arr = _col(h, ["log_R"], n_total, 0.0)
            has_log_g = "log_g" in avail
            log_g_arr = _col(h, ["log_g"], n_total, LOG_G_SUN_CGS)
            log_tc_arr = _col(h, ["log_center_T"], n_total, 7.2)
            log_rhoc_arr = _col(h, ["log_center_Rho"], n_total, 2.0)
            ch1_arr = _col(h, ["center_h1"], n_total, 0.0)
            che4_arr = _col(h, ["center_he4"], n_total, 0.0)
            cc12_arr = _col(h, ["center_c12"], n_total, 0.0)
            mdot_arr = _col(h, ["log_abs_mdot"], n_total, -20.0)
            ccore_arr = _col(h, ["mass_conv_core"], n_total, 0.0)
            has_cenv = "conv_mx1_bot" in avail
            cenv_arr = _col(h, ["conv_mx1_bot"], n_total, 1.0)
            eps_arr = _col(h, ["max_eps_nuc"], n_total, 0.0)

            # Downsample to <= 1200 points preserving first and last
            if n_total > 1200:
                step = n_total / 1199.0
                indices = [min(int(math.floor(k * step)), n_total - 1) for k in range(1199)]
                indices.append(n_total - 1)
            else:
                indices = list(range(n_total))

            track: list[dict[str, Any]] = []
            for out_i, i in enumerate(indices):
                log_l = log_l_arr[i]
                log_teff = log_teff_arr[i]
                mass = min(300.0, max(0.1, mass_arr[i]))
                log_r = _finite_float(log_r_arr[i] if has_log_r else 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN)), 0.0)
                log_g = _finite_float(log_g_arr[i] if has_log_g else (LOG_G_SUN_CGS + math.log10(mass) - 2.0 * log_r), LOG_G_SUN_CGS)
                age = max(0.0, age_arr[i])
                he_core = min(mass, max(0.0, he_core_arr[i]))
                co_core = min(he_core, max(0.0, co_core_arr[i]))
                ccore = min(mass, max(0.0, ccore_arr[i]))
                if has_cenv:
                    cv = cenv_arr[i]
                    cenv = cv * mass if (cv <= 1.0 and mass > 1.05) else cv
                    cenv = min(mass, max(ccore, cenv))
                else:
                    cenv = mass
                ch1 = min(1.0, max(0.0, ch1_arr[i]))
                che4 = min(1.0, max(0.0, che4_arr[i]))
                cc12 = min(1.0, max(0.0, cc12_arr[i]))
                phase = _classify_phase(out_i, ch1, che4, log_teff, log_l, log_tc_arr[i], mass, he_core)
                track.append(
                    {
                        "model_number": max(1, int(round(model_arr[i]))),
                        "age_yr": age,
                        "log_age_yr": _finite_float(math.log10(max(age, 1.0)), 0.0),
                        "phase": phase,
                        "mass_msun": mass,
                        "he_core_mass_msun": he_core,
                        "co_core_mass_msun": co_core,
                        "log_l_lsun": log_l,
                        "log_teff_k": log_teff,
                        "log_r_rsun": log_r,
                        "log_g_cgs": log_g,
                        "log_tc_k": log_tc_arr[i],
                        "log_rhoc_cgs": log_rhoc_arr[i],
                        "center_h1": ch1,
                        "center_he4": che4,
                        "center_c12": cc12,
                        "log_mdot_msun_yr": mdot_arr[i],
                        "conv_core_top_msun": ccore,
                        "overshoot_top_msun": ccore,
                        "conv_env_bot_msun": cenv,
                        "h_burn_bot_msun": 0.0,
                        "h_burn_top_msun": 0.0,
                        "he_burn_bot_msun": 0.0,
                        "he_burn_top_msun": 0.0,
                        "log_eps_nuc_max": eps_arr[i],
                    }
                )

            first = track[0]
            last = track[-1]
            m0 = max(first["mass_msun"], 0.1)
            peak_idx = max(range(len(track)), key=lambda k: track[k]["log_l_lsun"])
            tams_idx = next(
                (k for k in range(1, len(track)) if first["center_h1"] > 0.1 and track[k]["center_h1"] <= 1e-3),
                None,
            )

            def _mk(mid: str, label: str, idx: int) -> dict[str, Any]:
                pt = track[idx]
                return {
                    "id": mid,
                    "label": label,
                    "step_index": idx,
                    "age_yr": pt["age_yr"],
                    "mass_msun": pt["mass_msun"],
                    "log_l_lsun": pt["log_l_lsun"],
                    "log_teff_k": pt["log_teff_k"],
                    "log_tc_k": pt["log_tc_k"],
                    "log_rhoc_cgs": pt["log_rhoc_cgs"],
                }

            markers = [_mk("start", "Start", 0)]
            if tams_idx is not None:
                markers.append(_mk("tams", "TAMS", tams_idx))
            if 0 < peak_idx < len(track) - 1:
                markers.append(_mk("peak_l", "Peak L", peak_idx))
            markers.append(_mk("end", "Final Model", len(track) - 1))

            summary = {
                "zams_log_l": first["log_l_lsun"],
                "zams_log_teff": first["log_teff_k"],
                "zams_radius_rsun": _safe_pow10(first["log_r_rsun"]),
                "ms_lifetime_myr": _finite_float((track[tams_idx]["age_yr"] if tams_idx is not None else last["age_yr"]) * 1e-6),
                "total_lifetime_myr": _finite_float(last["age_yr"] * 1e-6),
                "peak_log_l": track[peak_idx]["log_l_lsun"],
                "max_radius_rsun": _safe_pow10(max(p["log_r_rsun"] for p in track)),
                "final_mass_msun": last["mass_msun"],
                "total_mass_lost_msun": max(0.0, m0 - last["mass_msun"]),
                "max_conv_core_frac": min(1.0, max(p["conv_core_top_msun"] for p in track) / m0),
                "max_log_tc_k": max(p["log_tc_k"] for p in track),
                "max_log_rhoc_cgs": max(p["log_rhoc_cgs"] for p in track),
                "remnant_type": _remnant_label(m0),
                "spectral_type_zams": _spectral_type(_safe_pow10(first["log_teff_k"], default=5778.0)),
                "feh_dex": 0.0,
            }

            payload = {
                "kind": "mesa_history",
                "engine_mode": "upstream_mesa_reader",
                "engine_label": f"Upstream py_mesa_reader (v{version})",
                "upstream_version": version,
                "filename": filename,
                "columns": columns,
                "track": track,
                "markers": markers,
                "summary": summary,
                "targets": [],
            }

    except Exception as exc:
        msg = f"Upstream mesa worker error: {exc}"
        return _emit_error(real_stdout, msg, type(exc).__name__, msg)

    real_stdout.write(json.dumps(_sanitize_json(payload), allow_nan=False))
    real_stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
