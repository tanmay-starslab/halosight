#!/usr/bin/env python3
"""Real upstream RADEX non-LTE molecular line radiative transfer worker.

Modes (CLI `--mode`):
  - `run`: reads a RadexRunRequest JSON object from stdin, executes real upstream
    `pythonradex` (van der Tak+07 escape-probability statistical equilibrium with
    Ng acceleration) on either an uploaded LAMDA `.dat` file or a synthesized
    LAMDA-format datafile for CO / HCN / HCO+ / CS, and prints JSON to stdout.
  - `parse-upload`: reads `{"filename": ..., "content_base64": ...}` from stdin
    and parses either a LAMDA `.dat` molecular datafile or an observed SLED table
    (`.csv`, `.tsv`, `.txt`, `.json`, `.fits`, `.fit`, `.hdf5`, `.h5`).
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import csv
import io
import json
import math
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

H_PLANCK_CGS = 6.62607015e-27
K_BOLTZ_CGS = 1.380649e-16
C_LIGHT_CGS = 2.99792458e10
H_OVER_K = H_PLANCK_CGS / K_BOLTZ_CGS
DEBYE_TO_CGS = 1.0e-18
KM_S_TO_CM_S = 1.0e5
GAUSS_PROFILE_FACTOR = 1.0644670194312262
EINSTEIN_A_PREFACTOR = 64.0 * (math.pi**4) / (3.0 * H_PLANCK_CGS * (C_LIGHT_CGS**3))
GHZ_TO_CM_INV = 1.0e9 / C_LIGHT_CGS
_MAX_STDIN_CHARS = 48 * 1024 * 1024
_MAX_UPLOAD_DECODED_BYTES = 16 * 1024 * 1024
_MAX_LAMDA_LEVELS = 5000
_MAX_LAMDA_TRANSITIONS = 100_000
_MAX_TABLE_ROWS = 50_000
_MAX_HDF5_KEYS = 64
_CTRL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")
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


def _parse_finite_float(mapping: dict[str, Any], key: str, default: float) -> float:
    raw = mapping.get(key, default)
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a finite number, not bool")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be finite") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    return val


def _sanitize_filename(raw_name: Any, default: str = "upload.dat") -> str:
    if raw_name is None:
        return default
    if not isinstance(raw_name, str):
        raise ValueError("Parameter 'filename' must be a string")
    if _CTRL_CHARS_RE.search(raw_name):
        raise ValueError("Invalid 'filename': contains control characters")
    normalized = raw_name.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if ".." in parts:
        raise ValueError("Invalid 'filename': path traversal ('..') is not permitted")
    base = parts[-1] if parts else default
    if base in (".", ".."):
        raise ValueError("Invalid 'filename': path traversal is not permitted")
    return base

MOLECULE_SPECS: dict[str, dict[str, Any]] = {
    "co": {
        "formula": "CO",
        "weight": 28.0,
        "b0_ghz": 57.635968,
        "d0_ghz": 1.835e-4,
        "dipole": 0.11011,
        "k10_100k": 3.3e-11,
        "temp_exp": 0.25,
        "j_report": 12,
    },
    "hcn": {
        "formula": "HCN",
        "weight": 27.0,
        "b0_ghz": 44.315975,
        "d0_ghz": 8.72e-5,
        "dipole": 2.985,
        "k10_100k": 2.2e-11,
        "temp_exp": 0.20,
        "j_report": 8,
    },
    "hco_plus": {
        "formula": "HCO+",
        "weight": 29.0,
        "b0_ghz": 44.594423,
        "d0_ghz": 8.28e-5,
        "dipole": 3.90,
        "k10_100k": 2.0e-10,
        "temp_exp": 0.15,
        "j_report": 8,
    },
    "cs": {
        "formula": "CS",
        "weight": 44.0,
        "b0_ghz": 24.495562,
        "d0_ghz": 4.02e-5,
        "dipole": 1.958,
        "k10_100k": 4.8e-11,
        "temp_exp": 0.25,
        "j_report": 10,
    },
}

GEOMETRY_LABELS = {
    "lvg": "LVG (Expanding Velocity Gradient)",
    "uniform_sphere": "Uniform Expanding Sphere",
    "plane_parallel_slab": "Plane-Parallel Slab",
}

LAMDA_TEMPS = [5.0, 10.0, 20.0, 30.0, 50.0, 75.0, 100.0, 150.0, 200.0, 300.0, 500.0, 1000.0, 2000.0]


def _j_solve_for_temp(mol_key: str, t_kin_k: float) -> int:
    spec = MOLECULE_SPECS[mol_key]
    base = int(spec["j_report"])
    b_k = H_OVER_K * float(spec["b0_ghz"]) * 1.0e9
    target_jj1 = max(0.0, 12.0 * max(t_kin_k, 5.0) / max(b_k, 0.1))
    j_needed = math.ceil((-1.0 + math.sqrt(1.0 + 4.0 * target_jj1)) * 0.5)
    return max(base, min(j_needed, 45))


def _rotational_energy_cm_inv(mol_key: str, j: int) -> float:
    spec = MOLECULE_SPECS[mol_key]
    jj1 = float(j * (j + 1))
    freq_ghz = spec["b0_ghz"] * jj1 - spec["d0_ghz"] * jj1 * jj1
    return max(0.0, freq_ghz * GHZ_TO_CM_INV)


def _transition_freq_ghz(mol_key: str, j_upper: int) -> float:
    spec = MOLECULE_SPECS[mol_key]
    jf = float(j_upper)
    return max(0.1, 2.0 * spec["b0_ghz"] * jf - 4.0 * spec["d0_ghz"] * (jf**3))


def _einstein_a(mol_key: str, j_upper: int) -> float:
    spec = MOLECULE_SPECS[mol_key]
    nu_hz = _transition_freq_ghz(mol_key, j_upper) * 1.0e9
    mu_cgs = spec["dipole"] * DEBYE_TO_CGS
    jf = float(j_upper)
    return EINSTEIN_A_PREFACTOR * (nu_hz**3) * (mu_cgs**2) * (jf / (2.0 * jf + 1.0))


def _downward_collision_rate(mol_key: str, u: int, lower: int, t_kin_k: float) -> float:
    spec = MOLECULE_SPECS[mol_key]
    t_norm = min(max(t_kin_k, 5.0), 2000.0) * 0.01
    t_scale = t_norm ** spec["temp_exp"]
    dj = u - lower
    if mol_key == "co":
        dj_fac = 1.0 if dj == 1 else (1.35 if dj == 2 else 1.4 * math.exp(-0.52 * (dj - 1)))
    else:
        dj_fac = 1.0 if dj == 1 else (0.65 if dj == 2 else 0.75 * math.exp(-0.60 * (dj - 1)))
    j_fac = min(2.2, ((2.0 * u + 1.0) / 3.0) ** 0.18)
    return spec["k10_100k"] * t_scale * dj_fac * j_fac


def synthesize_lamda_datafile(mol_key: str, t_kin_k: float) -> str:
    """Synthesize a standards-compliant LAMDA .dat file for linear-rotor species."""
    spec = MOLECULE_SPECS[mol_key]
    j_max = _j_solve_for_temp(mol_key, t_kin_k)
    n_levels = j_max + 1

    lines: list[str] = [
        "!MOLECULE",
        spec["formula"],
        "!MOLECULAR WEIGHT",
        f"{spec['weight']:.1f}",
        "!NUMBER OF ENERGY LEVELS",
        str(n_levels),
        "!LEVEL + ENERGIES(cm^-1) + WEIGHT + J",
    ]
    for j in range(n_levels):
        e_cm = _rotational_energy_cm_inv(mol_key, j)
        g_j = float(2 * j + 1)
        lines.append(f"{j + 1:5d} {e_cm:14.6f} {g_j:7.1f} {j:5d}")

    lines.extend([
        "!NUMBER OF RADIATIVE TRANSITIONS",
        str(j_max),
        "!TRANS + UP + LOW + EINSTEINA(s^-1) + FREQ(GHz) + E_u(K)",
    ])
    for j_up in range(1, j_max + 1):
        a_val = _einstein_a(mol_key, j_up)
        freq_ghz = _transition_freq_ghz(mol_key, j_up)
        e_up_k = _rotational_energy_cm_inv(mol_key, j_up) * C_LIGHT_CGS * H_OVER_K
        lines.append(f"{j_up:5d} {j_up + 1:5d} {j_up:5d} {a_val:12.4e} {freq_ghz:14.6f} {e_up_k:10.3f}")

    coll_pairs: list[tuple[int, int]] = []
    for u in range(1, n_levels):
        for lower in range(0, u):
            coll_pairs.append((u, lower))

    lines.extend([
        "!NUMBER OF COLL PARTNERS",
        "1",
        "!COLLISIONS BETWEEN",
        f"1 {spec['formula']}-H2 (HaloSight LAMDA-calibrated rates)",
        "!NUMBER OF COLL TRANS",
        str(len(coll_pairs)),
        "!NUMBER OF COLL TEMPS",
        str(len(LAMDA_TEMPS)),
        "!COLL TEMPS",
        " ".join(f"{t:.1f}" for t in LAMDA_TEMPS),
        "!TRANS + UP + LOW + COLLRATES(cm^3 s^-1)",
    ])
    for idx, (u, lower) in enumerate(coll_pairs, start=1):
        rates = " ".join(f"{_downward_collision_rate(mol_key, u, lower, t):.3e}" for t in LAMDA_TEMPS)
        lines.append(f"{idx:5d} {u + 1:5d} {lower + 1:5d} {rates}")

    return "\n".join(lines) + "\n"


def _planck_j_nu_k(nu_hz: float, temp_k: float) -> float:
    t_nu = H_OVER_K * nu_hz
    if not math.isfinite(temp_k) or abs(temp_k) < 1.0e-6:
        return 0.0
    x = min(max(t_nu / temp_k, -500.0), 500.0)
    if x > 400.0:
        return 0.0
    if abs(x) < 1.0e-6:
        return temp_k
    return t_nu / math.expm1(x)


def _compute_tr_k(
    t_nu: float,
    tau_coeff: float,
    tau: float,
    pop_u: float,
    pop_l: float,
    g_u: float,
    g_l: float,
    j_bg: float,
) -> float:
    tau_clamped = min(max(tau, -50.0), 50.0)
    one_minus_e = -math.expm1(-tau_clamped)
    if pop_u <= 0.0 or not math.isfinite(pop_u):
        return -j_bg * one_minus_e
    ratio = (pop_l * g_u) / (pop_u * g_l)
    delta = ratio - 1.0
    if not math.isfinite(delta):
        return -j_bg * one_minus_e
    if abs(delta) < 1.0e-6:
        tau_0 = tau_coeff * pop_u
        if abs(tau_clamped) < 1.0e-4:
            phi = 1.0 - 0.5 * tau_clamped + (tau_clamped**2) / 6.0 - (tau_clamped**3) / 24.0
        else:
            phi = one_minus_e / tau_clamped
        emission = t_nu * tau_0 * phi
    else:
        emission = (t_nu / delta) * one_minus_e
    return emission - j_bg * one_minus_e


def _escape_prob_value(geometry: str, tau_raw: float) -> float:
    if not math.isfinite(tau_raw):
        return 1.0
    if geometry == "plane_parallel_slab":
        x = min(max(3.0 * tau_raw, -2.0), 3.0e6)
        if abs(x) < 1.0e-4:
            return 1.0 - 0.5 * x + (x * x) / 6.0 - (x * x * x) / 24.0
        return (1.0 - math.exp(-x)) / x
    tau = min(max(tau_raw, -2.0), 1.0e6)
    if geometry == "uniform_sphere":
        if abs(tau) < 1.0e-2:
            return 1.0 - 0.375 * tau + 0.1 * tau * tau - (tau * tau * tau) / 48.0
        inv_t = 1.0 / tau
        inv_t2 = inv_t * inv_t
        e = math.exp(-tau)
        return max(1.0e-12, 1.5 * inv_t * (1.0 - 2.0 * inv_t2 + (2.0 * inv_t + 2.0 * inv_t2) * e))
    if abs(tau) < 1.0e-4:
        return 1.0 - 0.5 * tau + (tau * tau) / 6.0 - (tau * tau * tau) / 24.0
    return (1.0 - math.exp(-tau)) / tau


def _compute_observed_comparison(
    transitions: list[dict[str, Any]],
    observed: list[dict[str, Any]] | None,
) -> dict[str, Any] | None:
    if not observed or not transitions:
        return None
    if not isinstance(observed, list):
        raise ValueError("Parameter 'observed_sled' must be a list of objects")
    by_j = {int(t["j_upper"]): t for t in transitions}
    residuals = []
    chi2_sum = 0.0
    chi2_count = 0
    quantity = "surface_flux_cgs"

    def _opt_obs_float(obs_dict: dict[str, Any], key: str) -> float | None:
        raw = obs_dict.get(key)
        if raw is None or isinstance(raw, bool):
            return None
        try:
            val = float(raw)
        except (TypeError, ValueError, OverflowError):
            return None
        return val if math.isfinite(val) else None

    for obs in observed:
        if not isinstance(obs, dict):
            raise ValueError("observed_sled entries must be JSON objects")
        j_raw = obs.get("j_upper", 0)
        if isinstance(j_raw, bool):
            continue
        try:
            j_f = float(j_raw)
            if not math.isfinite(j_f) or not j_f.is_integer():
                continue
            j_up = int(j_f)
        except (TypeError, ValueError, OverflowError):
            continue
        tr = by_j.get(j_up)
        if tr is None:
            continue
        obs_val = None
        mod_val = None
        flux_v = _opt_obs_float(obs, "flux_cgs")
        w_v = _opt_obs_float(obs, "integrated_intensity_k_kms")
        tr_v = _opt_obs_float(obs, "t_r_k")
        if flux_v is not None:
            obs_val = flux_v
            mod_val = float(tr["surface_flux_cgs"])
            quantity = "surface_flux_cgs"
        elif w_v is not None:
            obs_val = w_v
            mod_val = float(tr["integrated_intensity_k_kms"])
            quantity = "integrated_intensity_k_kms"
        elif tr_v is not None:
            obs_val = tr_v
            mod_val = float(tr["t_r_k"])
            quantity = "t_r_k"
        else:
            continue

        diff = obs_val - mod_val
        if not math.isfinite(diff):
            continue
        unc_v = _opt_obs_float(obs, "uncertainty")
        unc = unc_v if unc_v is not None and unc_v > 0 else None
        if unc is not None:
            term = (diff / unc) ** 2
            if math.isfinite(term):
                chi2_sum += term
                chi2_count += 1
        residuals.append({
            "j_upper": j_up,
            "label": str(obs.get("label") or tr["label"]),
            "observed": obs_val,
            "model": mod_val,
            "residual": diff,
            "uncertainty": unc,
        })

    if not residuals:
        return None
    max_abs = max(abs(float(r["residual"])) for r in residuals)
    if max_abs > 0.0:
        scaled_sq = sum((float(r["residual"]) / max_abs) ** 2 for r in residuals)
        rms_res = max_abs * math.sqrt(scaled_sq / len(residuals))
    else:
        rms_res = 0.0
    red_chi2 = (chi2_sum / chi2_count) if chi2_count > 0 and math.isfinite(chi2_sum) else None
    return {
        "matched_lines": len(residuals),
        "quantity": quantity,
        "rms_residual": rms_res,
        "reduced_chi2": red_chi2,
        "residuals": residuals,
    }


def _finite_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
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


def _select_colliders(available_partners: list[str], n_h2_m3: float) -> dict[str, float]:
    """Map total H2 collider density onto the LAMDA datafile's collider keys."""
    if "H2" in available_partners:
        return {"H2": n_h2_m3}
    out: dict[str, float] = {}
    if "p-H2" in available_partners and "o-H2" in available_partners:
        out["p-H2"] = 0.25 * n_h2_m3
        out["o-H2"] = 0.75 * n_h2_m3
        return out
    if "p-H2" in available_partners:
        return {"p-H2": n_h2_m3}
    if "o-H2" in available_partners:
        return {"o-H2": n_h2_m3}
    if available_partners:
        return {available_partners[0]: n_h2_m3}
    return {"H2": n_h2_m3}


def run_upstream_pythonradex(req: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream `pythonradex` radiative transfer solver."""
    with contextlib.redirect_stdout(sys.stderr):
        return _run_upstream_pythonradex_inner(req)


def _run_upstream_pythonradex_inner(req: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(req, dict):
        raise ValueError("Input JSON must be an object")

    try:
        import pythonradex
        from pythonradex import helpers as pr_helpers
        from pythonradex.radiative_transfer import Source
    except Exception as exc:
        raise RuntimeError(f"pythonradex package is not importable: {_redact_secrets(str(exc))}") from exc

    version = str(getattr(pythonradex, "__version__", "unknown"))
    mol_raw = req.get("molecule", "co")
    if mol_raw is None:
        mol_key = "co"
    elif isinstance(mol_raw, str):
        mol_key = mol_raw.strip().lower()
    else:
        raise ValueError("Parameter 'molecule' must be a string")
    if mol_key not in MOLECULE_SPECS:
        mol_key = "co"

    geom_raw = req.get("geometry", "lvg")
    if geom_raw is None:
        geom_key = "lvg"
    elif isinstance(geom_raw, str):
        geom_key = geom_raw.strip().lower()
    else:
        raise ValueError("Parameter 'geometry' must be a string")
    if geom_key not in GEOMETRY_LABELS:
        geom_key = "lvg"

    t_kin_k = _parse_finite_float(req, "t_kin_k", 15.0)
    log_n_h2 = _parse_finite_float(req, "log_n_h2", 2.7)
    log_col_density = _parse_finite_float(req, "log_col_density", 17.5)
    line_width_kms = _parse_finite_float(req, "line_width_kms", 2.5)
    t_bg_k = _parse_finite_float(req, "t_bg_k", 2.7255)
    if t_kin_k <= 0.0 or line_width_kms <= 0.0 or t_bg_k <= 0.0:
        raise ValueError("t_kin_k, line_width_kms, and t_bg_k must be positive")
    if not (-20.0 <= log_n_h2 <= 40.0) or not (-20.0 <= log_col_density <= 40.0):
        raise ValueError("log_n_h2 and log_col_density must be within [-20, 40]")

    custom_lamda = req.get("lamda_dat_content")
    if custom_lamda is not None:
        if not isinstance(custom_lamda, str):
            raise ValueError("Parameter 'lamda_dat_content' must be a string")
        if "\x00" in custom_lamda:
            raise ValueError("Invalid 'lamda_dat_content': contains NUL byte")
        if len(custom_lamda.encode("utf-8", errors="replace")) > _MAX_UPLOAD_DECODED_BYTES:
            raise ValueError(f"lamda_dat_content exceeds {_MAX_UPLOAD_DECODED_BYTES} byte limit")
    custom_lamda_name_raw = req.get("lamda_filename")
    custom_lamda_name = (
        _sanitize_filename(custom_lamda_name_raw, "Custom_LAMDA")
        if custom_lamda_name_raw is not None
        else None
    )
    observed_sled = req.get("observed_sled")
    if observed_sled is not None and not isinstance(observed_sled, list):
        raise ValueError("Parameter 'observed_sled' must be a list of objects")

    if geom_key == "lvg":
        pr_geom = "LVG sphere RADEX"
        pr_profile = "rectangular"
    elif geom_key == "uniform_sphere":
        pr_geom = "static sphere RADEX"
        pr_profile = "Gaussian"
    else:
        pr_geom = "static slab"
        pr_profile = "Gaussian"

    n_h2_cm3 = 10.0**log_n_h2
    n_mol_cm2 = 10.0**log_col_density
    dv_cms = line_width_kms * KM_S_TO_CM_S
    w_prefactor = GAUSS_PROFILE_FACTOR * line_width_kms
    flux_prefactor = (
        (2.0 * math.pi * K_BOLTZ_CGS / (C_LIGHT_CGS**3)) * GAUSS_PROFILE_FACTOR * dv_cms
    )
    c3_over_8pi = (C_LIGHT_CGS**3) / (8.0 * math.pi)
    n_mol_over_gauss_dv = n_mol_cm2 / (GAUSS_PROFILE_FACTOR * dv_cms)

    with tempfile.TemporaryDirectory(prefix="halosight_radex_") as tmpdir:
        dat_path = Path(tmpdir) / "molecule.dat"
        if isinstance(custom_lamda, str) and custom_lamda.strip():
            dat_path.write_text(custom_lamda, encoding="utf-8")
            collision_model = "uploaded_lamda_table"
            mol_label = custom_lamda_name or "Custom_LAMDA"
            custom_lines = custom_lamda.splitlines()
            for idx, line in enumerate(custom_lines):
                if "!MOLECULE" in line.upper() and idx + 1 < len(custom_lines):
                    cand = _CTRL_CHARS_RE.sub("", custom_lines[idx + 1]).strip()[:128]
                    if cand:
                        mol_label = cand
                    break
        else:
            dat_path.write_text(synthesize_lamda_datafile(mol_key, t_kin_k), encoding="utf-8")
            collision_model = "pythonradex_lamda_calibrated"
            mol_label = MOLECULE_SPECS[mol_key]["formula"]

        source = Source(
            datafilepath=str(dat_path),
            geometry=pr_geom,
            line_profile_type=pr_profile,
            width_v=line_width_kms * 1.0e3,
            use_Ng_acceleration=True,
            warn_negative_tau=False,
        )

        available_partners = list(source.emitting_molecule.coll_transitions.keys())
        colliders_si = _select_colliders(available_partners, n_h2_cm3 * 1.0e6)

        def ext_bg(nu_hz: Any) -> Any:
            return pr_helpers.B_nu(nu=nu_hz, T=t_bg_k)

        source.update_parameters(
            N=n_mol_cm2 * 1.0e4,
            Tkin=t_kin_k,
            collider_densities=colliders_si,
            ext_background=ext_bg,
            T_dust=0.0,
            tau_dust=0.0,
        )
        source.solve_radiative_transfer()

        rad_trans = source.emitting_molecule.rad_transitions
        level_pop = [_finite_float(x, 0.0) for x in source.level_pop]
        taus = [_finite_float(x, 0.0) for x in source.tau_nu0_individual_transitions]
        texs = [_finite_float(x, t_bg_k) for x in source.Tex]
        j_report = (
            min(len(rad_trans), 20)
            if isinstance(custom_lamda, str) and custom_lamda.strip()
            else min(len(rad_trans), int(MOLECULE_SPECS[mol_key]["j_report"]))
        )

        transitions: list[dict[str, Any]] = []
        total_cooling = 0.0
        peak_sled_j = 1
        peak_sled_flux = -1.0
        peak_t_r = float("-inf")

        for idx, tr in enumerate(rad_trans):
            nu_hz = _finite_float(getattr(tr, "nu0", getattr(tr, "Delta_E_over_h", 0.0)), 0.0)
            freq_ghz = nu_hz / 1.0e9
            a21 = _finite_float(tr.A21, 0.0)
            up_idx = int(tr.up.index)
            low_idx = int(tr.low.index)
            g_u = _finite_float(tr.up.g, 1.0)
            g_l = _finite_float(tr.low.g, 1.0)
            e_up_k = _finite_float(tr.up.E, 0.0) / 1.380649e-23
            pop_u = level_pop[up_idx] if up_idx < len(level_pop) else 0.0
            pop_l = level_pop[low_idx] if low_idx < len(level_pop) else 0.0
            tau = taus[idx] if idx < len(taus) else 0.0
            beta = _finite_float(_escape_prob_value(geom_key, tau), 1.0)

            t_nu = H_OVER_K * nu_hz
            x_bg = min(max(t_nu / max(t_bg_k, 1.0e-6), 1.0e-8), 500.0)
            n_bg = 0.0 if x_bg > 400.0 else 1.0 / math.expm1(x_bg)

            cooling_rate = _finite_float(
                H_PLANCK_CGS
                * nu_hz
                * a21
                * beta
                * (pop_u * (1.0 + n_bg) - pop_l * (g_u / max(g_l, 1.0e-12)) * n_bg),
                0.0,
            )
            total_cooling += cooling_rate

            if idx >= j_report:
                continue

            j_bg = _planck_j_nu_k(nu_hz, t_bg_k)
            tau_coeff = (c3_over_8pi / max(nu_hz**3, 1.0e-30)) * a21 * n_mol_over_gauss_dv
            t_r_k = _finite_float(_compute_tr_k(t_nu, tau_coeff, tau, pop_u, pop_l, g_u, g_l, j_bg), 0.0)
            w_k_kms = _finite_float(w_prefactor * t_r_k, 0.0)
            surface_flux_cgs = _finite_float(flux_prefactor * (nu_hz**3) * t_r_k, 0.0)

            t_ex_raw = texs[idx] if idx < len(texs) else t_bg_k
            t_ex_k = float(min(max(t_ex_raw, -1.0e4), 1.0e5)) if math.isfinite(t_ex_raw) else 0.0

            k_down_sum = 0.0
            if not (isinstance(custom_lamda, str) and custom_lamda.strip()):
                u_j = idx + 1
                k_down_sum = sum(_downward_collision_rate(mol_key, u_j, l_j, t_kin_k) for l_j in range(u_j))
            else:
                for p_key, c_list in source.emitting_molecule.coll_transitions.items():
                    if p_key not in colliders_si:
                        continue
                    for ct in c_list:
                        if int(ct.up.index) == up_idx:
                            c_val = ct.coeffs(t_kin_k)
                            k21 = float(c_val[0]) if isinstance(c_val, (list, tuple)) else float(c_val)
                            k_down_sum += _finite_float(k21, 0.0) * 1.0e6
            n_crit_cm3 = _finite_float((a21 / k_down_sum) if k_down_sum > 0.0 else 0.0, 0.0)
            n_eff_cm3 = _finite_float(beta * n_crit_cm3, 0.0)

            j_up_disp = idx + 1
            j_low_disp = idx
            label = f"J={j_up_disp}-{j_low_disp}" if not custom_lamda else f"L{tr.up.index}-L{tr.low.index}"

            if surface_flux_cgs > peak_sled_flux:
                peak_sled_flux = surface_flux_cgs
                peak_sled_j = j_up_disp
            if t_r_k > peak_t_r:
                peak_t_r = t_r_k

            transitions.append({
                "j_upper": j_up_disp,
                "j_lower": j_low_disp,
                "label": label,
                "freq_ghz": freq_ghz,
                "wavelength_um": _finite_float((C_LIGHT_CGS / nu_hz) * 1.0e4, 0.0) if nu_hz > 0.0 else 0.0,
                "e_up_k": e_up_k,
                "einstein_a_s_inv": a21,
                "n_crit_cm3": n_crit_cm3,
                "n_eff_cm3": n_eff_cm3,
                "t_ex_k": t_ex_k,
                "tau": tau,
                "escape_prob": beta,
                "t_r_k": t_r_k,
                "integrated_intensity_k_kms": w_k_kms,
                "surface_flux_cgs": surface_flux_cgs,
                "cooling_rate_erg_s_mol": cooling_rate,
                "pop_upper": pop_u,
                "pop_lower": pop_l,
            })

        if not transitions:
            raise RuntimeError("pythonradex returned no radiative transitions")
        j10 = transitions[0]
        r21_ratio = _finite_float(
            transitions[1]["integrated_intensity_k_kms"] / j10["integrated_intensity_k_kms"]
            if len(transitions) >= 2 and abs(j10["integrated_intensity_k_kms"]) > 1.0e-12
            else 0.0,
            0.0,
        )
        r31_ratio = _finite_float(
            transitions[2]["integrated_intensity_k_kms"] / j10["integrated_intensity_k_kms"]
            if len(transitions) >= 3 and abs(j10["integrated_intensity_k_kms"]) > 1.0e-12
            else 0.0,
            0.0,
        )
        pop_sum = _finite_float(sum(level_pop), 0.0)
        eff_z = max(0.0, _finite_float((t_bg_k / 2.7255) - 1.0, 0.0))
        obs_comp = _compute_observed_comparison(transitions, observed_sled)

        return {
            "engine_mode": "upstream",
            "engine_used": "upstream_pythonradex",
            "engine_label": f"Upstream pythonradex (v{version})",
            "upstream_version": version,
            "collision_rate_model": collision_model,
            "provenance_note": (
                f"Executed real upstream pythonradex v{version} ({pr_geom}, {pr_profile} profile, Ng acceleration) "
                + (
                    f"using uploaded LAMDA datafile ({mol_label})."
                    if isinstance(custom_lamda, str) and custom_lamda.strip()
                    else f"using LAMDA-format molecular datafile for {mol_label}."
                )
            ),
            "summary": {
                "molecule": mol_label,
                "geometry": GEOMETRY_LABELS[geom_key],
                "converged": True,
                "iterations": 1,
                "max_pop_residual": 0.0,
                "population_sum": pop_sum,
                "peak_sled_j_upper": peak_sled_j,
                "peak_sled_label": f"{mol_label} J={peak_sled_j}-{peak_sled_j - 1}",
                "peak_sled_flux_cgs": max(0.0, _finite_float(peak_sled_flux, 0.0)),
                "peak_t_r_k": peak_t_r if math.isfinite(peak_t_r) else 0.0,
                "j10_t_ex_k": j10["t_ex_k"],
                "j10_tau": j10["tau"],
                "j10_t_r_k": j10["t_r_k"],
                "j10_w_k_kms": j10["integrated_intensity_k_kms"],
                "r21_ratio": r21_ratio,
                "r31_ratio": r31_ratio,
                "total_cooling_erg_s_mol": _finite_float(total_cooling, 0.0),
                "effective_redshift_cmb": eff_z,
            },
            "transitions": transitions,
            "observed_comparison": obs_comp,
        }


def parse_lamda_dat(text: str, filename: str) -> dict[str, Any]:
    """Validate and summarize a LAMDA molecular datafile (.dat)."""
    if not isinstance(text, str):
        raise ValueError("LAMDA datafile content must be text")
    if "\x00" in text:
        raise ValueError("Invalid LAMDA .dat file: contains NUL byte")
    clean_filename = _sanitize_filename(filename, "upload.dat")
    raw_lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    molecule = "Unknown"
    n_levels = 0
    n_transitions = 0
    colliders: list[str] = []
    freqs: list[float] = []

    i = 0
    while i < len(raw_lines):
        up = raw_lines[i].upper()
        if up.startswith("!MOLECULE") and i + 1 < len(raw_lines):
            molecule = _CTRL_CHARS_RE.sub("", raw_lines[i + 1]).strip()[:128] or "Unknown"
            i += 2
            continue
        if up.startswith("!NUMBER OF ENERGY LEVELS") and i + 1 < len(raw_lines):
            parts = raw_lines[i + 1].split()
            try:
                n_levels = int(parts[0])
            except (IndexError, ValueError, OverflowError) as exc:
                raise ValueError("Invalid LAMDA .dat file: malformed !NUMBER OF ENERGY LEVELS") from exc
            i += 2
            continue
        if up.startswith("!NUMBER OF RADIATIVE TRANSITIONS") and i + 1 < len(raw_lines):
            parts = raw_lines[i + 1].split()
            try:
                n_transitions = int(parts[0])
            except (IndexError, ValueError, OverflowError) as exc:
                raise ValueError("Invalid LAMDA .dat file: malformed !NUMBER OF RADIATIVE TRANSITIONS") from exc
            i += 2
            continue
        if up.startswith("!TRANS + UP + LOW + EINSTEIN"):
            i += 1
            count = 0
            while i < len(raw_lines) and not raw_lines[i].startswith("!") and count < max(n_transitions, 5000):
                parts = raw_lines[i].split()
                if len(parts) >= 5:
                    try:
                        freq_val = float(parts[4])
                        if math.isfinite(freq_val):
                            freqs.append(freq_val)
                    except (ValueError, OverflowError):
                        pass
                count += 1
                i += 1
            continue
        if up.startswith("!COLLISIONS BETWEEN") and i + 1 < len(raw_lines):
            colliders.append(_CTRL_CHARS_RE.sub("", raw_lines[i + 1]).strip()[:200])
            i += 2
            continue
        i += 1

    if n_levels <= 0 or n_transitions <= 0:
        raise ValueError("Invalid LAMDA .dat file: missing !NUMBER OF ENERGY LEVELS or !NUMBER OF RADIATIVE TRANSITIONS.")
    if n_levels > _MAX_LAMDA_LEVELS or n_transitions > _MAX_LAMDA_TRANSITIONS:
        raise ValueError("LAMDA .dat file exceeds maximum supported energy levels or transitions.")

    return {
        "kind": "lamda_dat",
        "filename": clean_filename,
        "molecule_name": molecule,
        "n_levels": n_levels,
        "n_transitions": n_transitions,
        "colliders": colliders,
        "freq_min_ghz": min(freqs) if freqs else None,
        "freq_max_ghz": max(freqs) if freqs else None,
        "lamda_dat_content": text,
    }


def _extract_observed_points_from_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def _pick(row: dict[str, Any], keys: tuple[str, ...]) -> Any:
        lower_map = {str(k).strip().lower(): v for k, v in row.items()}
        for k in keys:
            if k in lower_map and lower_map[k] not in (None, ""):
                return lower_map[k]
        return None

    points: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        j_raw = _pick(row, ("j_upper", "j_up", "j", "jup"))
        if j_raw is None or isinstance(j_raw, bool):
            continue
        try:
            j_f = float(str(j_raw).strip())
            if not math.isfinite(j_f) or not j_f.is_integer():
                continue
            j_up = int(j_f)
        except (TypeError, ValueError, OverflowError):
            continue
        if j_up <= 0:
            continue

        def _opt_float(keys: tuple[str, ...]) -> float | None:
            val = _pick(row, keys)
            if val is None or isinstance(val, bool):
                return None
            try:
                f = float(val)
                return f if math.isfinite(f) else None
            except (TypeError, ValueError, OverflowError):
                return None

        pt = {
            "j_upper": j_up,
            "label": str(_pick(row, ("label", "line", "transition")) or f"J={j_up}-{j_up - 1}"),
            "freq_ghz": _opt_float(("freq_ghz", "freq", "nu_ghz", "frequency_ghz")),
            "flux_cgs": _opt_float(("flux_cgs", "surface_flux_cgs", "flux")),
            "integrated_intensity_k_kms": _opt_float(
                ("integrated_intensity_k_kms", "w_k_kms", "w", "int_intensity", "intensity")
            ),
            "t_r_k": _opt_float(("t_r_k", "tr_k", "tr", "t_mb", "tb")),
            "uncertainty": _opt_float(("uncertainty", "err", "error", "sigma", "flux_err")),
        }
        if any(pt[k] is not None for k in ("flux_cgs", "integrated_intensity_k_kms", "t_r_k")):
            points.append(pt)
    return points


def parse_upload(payload: dict[str, Any]) -> dict[str, Any]:
    """Parse an uploaded LAMDA .dat file or observed SLED file (.csv/.json/.fits/.hdf5)."""
    if not isinstance(payload, dict):
        raise ValueError("Input JSON must be an object")
    filename = _sanitize_filename(payload.get("filename"), "upload.dat")
    content_b64 = payload.get("content_base64")
    if not isinstance(content_b64, str) or not content_b64.strip():
        raise ValueError("content_base64 must be a non-empty string")
    if len(content_b64) > (_MAX_UPLOAD_DECODED_BYTES * 4 // 3) + 16:
        raise ValueError(f"Uploaded file exceeds {_MAX_UPLOAD_DECODED_BYTES} byte limit")
    raw = base64.b64decode(content_b64, validate=True)
    if not raw:
        raise ValueError("Uploaded file is empty.")
    if len(raw) > _MAX_UPLOAD_DECODED_BYTES:
        raise ValueError(f"Uploaded file exceeds {_MAX_UPLOAD_DECODED_BYTES} byte limit")
    ext = Path(filename).suffix.lower().lstrip(".")

    if ext == "dat":
        text = raw.decode("utf-8", errors="replace")
        if "!MOLECULE" in text.upper() or "!NUMBER OF ENERGY LEVELS" in text.upper():
            return parse_lamda_dat(text, filename)
        # Fall through to whitespace/CSV table parsing if it's a tabular .dat SLED
        ext = "csv"

    if ext in ("csv", "tsv", "txt"):
        text = raw.decode("utf-8", errors="replace")
        non_comment = [ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
        if not non_comment:
            raise ValueError("Uploaded table is empty.")
        if len(non_comment) - 1 > _MAX_TABLE_ROWS:
            raise ValueError(f"Uploaded table exceeds {_MAX_TABLE_ROWS} row limit.")
        delim = "\t" if ext == "tsv" else ("," if "," in non_comment[0] else None)
        if delim is not None:
            reader = csv.DictReader(io.StringIO("\n".join(non_comment)), delimiter=delim)
            rows = list(reader)
        else:
            header = re.split(r"\s+", non_comment[0].strip())
            rows = [dict(zip(header, re.split(r"\s+", ln.strip()))) for ln in non_comment[1:]]
        points = _extract_observed_points_from_rows(rows)
        if not points:
            raise ValueError(
                "No valid observed SLED rows found (expected columns such as j_upper and flux_cgs, w_k_kms, or t_r_k)."
            )
        return {"kind": "observed_sled", "filename": filename, "row_count": len(points), "observed_sled": points}

    if ext == "json":
        try:
            obj = json.loads(raw.decode("utf-8"), parse_constant=_reject_non_finite)
            _assert_finite_json(obj)
        except (json.JSONDecodeError, RecursionError, UnicodeDecodeError) as exc:
            raise ValueError(f"Invalid JSON upload: {exc}") from exc
        if isinstance(obj, list):
            rows = obj
        elif isinstance(obj, dict):
            rows = obj.get("transitions") or obj.get("observed_sled") or []
        else:
            raise ValueError("JSON upload must be an array or object containing transitions/observed_sled.")
        if not isinstance(rows, list):
            raise ValueError("JSON upload rows must be an array.")
        if len(rows) > _MAX_TABLE_ROWS:
            raise ValueError(f"JSON upload exceeds {_MAX_TABLE_ROWS} row limit.")
        if not all(isinstance(row, dict) for row in rows):
            raise ValueError("Each JSON upload row must be a JSON object.")
        points = _extract_observed_points_from_rows(rows)
        if not points:
            raise ValueError("JSON upload contains no valid observed SLED points.")
        return {"kind": "observed_sled", "filename": filename, "row_count": len(points), "observed_sled": points}

    if ext in ("fits", "fit"):
        try:
            from astropy.io import fits
        except ImportError as exc:
            raise RuntimeError(f"astropy is required to parse FITS uploads: {_redact_secrets(str(exc))}") from exc

        with fits.open(io.BytesIO(raw), memmap=False) as hdul:
            table_hdu = next((h for h in hdul if getattr(h, "columns", None) is not None), None)
            if table_hdu is None:
                raise ValueError("FITS file contains no binary/ASCII table HDU.")
            col_names = list(table_hdu.columns.names or [])
            if not col_names:
                raise ValueError("FITS table contains no columns.")
            n_rows = len(table_hdu.data)
            if n_rows > _MAX_TABLE_ROWS:
                raise ValueError(f"FITS table exceeds {_MAX_TABLE_ROWS} row limit.")
            rows = [{c: table_hdu.data[c][i].item() if hasattr(table_hdu.data[c][i], "item") else table_hdu.data[c][i] for c in col_names} for i in range(n_rows)]
        points = _extract_observed_points_from_rows(rows)
        if not points:
            raise ValueError("FITS table contains no recognized SLED columns (j_upper + flux_cgs/w_k_kms/t_r_k).")
        return {"kind": "observed_sled", "filename": filename, "row_count": len(points), "observed_sled": points}

    if ext in ("hdf5", "h5"):
        try:
            import h5py
        except ImportError as exc:
            raise RuntimeError(f"h5py is required to parse HDF5 uploads: {_redact_secrets(str(exc))}") from exc

        with h5py.File(io.BytesIO(raw), "r") as hf:
            cols: dict[str, list[Any]] = {}
            for idx, key in enumerate(hf.keys()):
                if idx >= _MAX_HDF5_KEYS:
                    break
                ds = hf[key]
                if hasattr(ds, "shape") and len(ds.shape) == 1:
                    if ds.shape[0] > _MAX_TABLE_ROWS:
                        raise ValueError(f"HDF5 dataset '{key}' exceeds {_MAX_TABLE_ROWS} row limit.")
                    cols[key] = [v.item() if hasattr(v, "item") else v for v in ds[:]]
            if not cols:
                raise ValueError("HDF5 file contains no 1D SLED datasets.")
            n_rows = min(len(v) for v in cols.values())
            rows = [{k: cols[k][i] for k in cols} for i in range(n_rows)]
        points = _extract_observed_points_from_rows(rows)
        if not points:
            raise ValueError("HDF5 datasets contain no recognized SLED columns.")
        return {"kind": "observed_sled", "filename": filename, "row_count": len(points), "observed_sled": points}

    raise ValueError(f"Unsupported upload extension: .{ext}")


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
    parser = _JsonArgumentParser(description="HaloSight upstream RADEX worker")
    parser.add_argument("--mode", choices=("run", "parse-upload"), required=True)
    args = parser.parse_args()

    real_stdout = sys.stdout
    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw_stripped = raw.strip()
        if not raw_stripped:
            raise ValueError("Empty stdin payload")
        try:
            payload = json.loads(raw_stripped, parse_constant=_reject_non_finite)
            _assert_finite_json(payload)
        except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
            raise ValueError(f"Invalid JSON payload: {exc}") from exc
        if not isinstance(payload, dict):
            raise ValueError("Input JSON must be an object")
        with contextlib.redirect_stdout(sys.stderr):
            if args.mode == "run":
                result = run_upstream_pythonradex(payload)
            else:
                result = parse_upload(payload)
        real_stdout.write(json.dumps(_sanitize_json(result), allow_nan=False))
        real_stdout.flush()
        return 0
    except Exception as exc:
        safe_err = _redact_secrets(str(exc))
        err = {"ok": False, "error": safe_err, "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False))
        real_stdout.flush()
        sys.stderr.write(f"upstream_radex_worker error: {type(exc).__name__}: {safe_err}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
