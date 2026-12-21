#!/usr/bin/env python3
"""Upstream REBOUND (Rein & Liu 2012; Rein & Tamayo 2015) worker for HaloSight.

Reads a JSON simulation payload from stdin, executes the real upstream ``rebound``
C99 symplectic integrator (WHFast or Leapfrog/Velocity-Verlet) inside HaloSight's
managed ``dyn`` environment, and writes the structured trajectory, osculating
orbital elements, conservation diagnostics, and MEGNO chaos curves as JSON to
stdout.

All stray stdout from upstream libraries is redirected to stderr so stdout
remains strictly valid JSON.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import re
import sys
import time
from typing import Any, Dict, List, Optional

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_BODIES = 512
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


def _parse_finite_float(mapping: Dict[str, Any], key: str, default: float) -> float:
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


def _parse_int(mapping: Dict[str, Any], key: str, default: int) -> int:
    raw = mapping.get(key, default)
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


def _parse_bool(mapping: Dict[str, Any], key: str, default: bool) -> bool:
    raw = mapping.get(key, default)
    if raw is None:
        return default
    if not isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a boolean")
    return raw


def _safe_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _kozai_integral(e: float, inc_rad: float) -> float:
    e_clamped = _clamp(e, 0.0, 0.999999)
    return math.sqrt(max(0.0, 1.0 - e_clamped * e_clamped)) * math.cos(inc_rad)


def _wrap_deg(rad: float) -> float:
    deg = math.degrees(rad) % 360.0
    return deg if deg >= 0.0 else deg + 360.0


def run_upstream_rebound(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Execute a real upstream ``rebound.Simulation`` and return HaloSight diagnostics."""
    t0 = time.perf_counter()

    try:
        import rebound  # type: ignore[import-not-found]
    except Exception as exc:
        raise RuntimeError(
            f"Upstream Python package 'rebound' is not available: {_redact_secrets(str(exc))}"
        ) from exc

    if not isinstance(payload, dict):
        raise ValueError("Input JSON must be an object")

    bodies_in = payload.get("bodies")
    if not isinstance(bodies_in, list) or len(bodies_in) < 2:
        raise ValueError("Payload 'bodies' must be a list of at least 2 particles")
    if len(bodies_in) > _MAX_BODIES:
        raise ValueError(f"Payload 'bodies' exceeds maximum count of {_MAX_BODIES}")

    integrator_raw = payload.get("integrator", "whfast")
    if integrator_raw is None:
        integrator_req = "whfast"
    elif isinstance(integrator_raw, str):
        integrator_req = integrator_raw.strip().lower()
    else:
        raise ValueError("Parameter 'integrator' must be a string")
    if integrator_req in ("velocity_verlet", "leapfrog"):
        rebound_integrator = "leapfrog"
    elif integrator_req == "whfast":
        rebound_integrator = "whfast"
    else:
        raise ValueError(f"Unsupported integrator '{integrator_req}'")

    t_end_code = _parse_finite_float(payload, "t_end_code", 0.0)
    dt_code = _parse_finite_float(payload, "dt_code", 0.0)
    time_scale = _parse_finite_float(payload, "time_scale", 1.0 / (2.0 * math.pi))
    softening = _parse_finite_float(payload, "softening", 0.0)
    if softening < 0.0:
        raise ValueError("softening must be a finite non-negative number")
    n_samples = max(2, min(400, _parse_int(payload, "n_samples", 180)))
    enable_megno = _parse_bool(payload, "enable_megno", True)
    tracked_idx = _parse_int(payload, "tracked_body_index", 1)

    if t_end_code <= 0.0 or dt_code <= 0.0 or time_scale <= 0.0:
        raise ValueError("t_end_code, dt_code, and time_scale must be finite positive numbers")

    n_bodies = len(bodies_in)
    if tracked_idx < 1 or tracked_idx >= n_bodies:
        tracked_idx = 1 if n_bodies > 1 else 0

    sim = rebound.Simulation()
    sim.G = 1.0
    sim.integrator = rebound_integrator
    sim.dt = dt_code
    if softening > 0.0:
        sim.softening = softening

    names: List[str] = []
    colors: List[str] = []
    masses: List[float] = []
    for idx, b in enumerate(bodies_in):
        if not isinstance(b, dict):
            raise ValueError(f"Body entry {idx} must be an object")
        m = _parse_finite_float(b, "mass", -1.0)
        if m < 0.0:
            raise ValueError(f"Body {idx} has invalid mass")
        x = _parse_finite_float(b, "x", 0.0)
        y = _parse_finite_float(b, "y", 0.0)
        z = _parse_finite_float(b, "z", 0.0)
        vx = _parse_finite_float(b, "vx", 0.0)
        vy = _parse_finite_float(b, "vy", 0.0)
        vz = _parse_finite_float(b, "vz", 0.0)
        raw_name = b.get("name")
        if raw_name is not None and not isinstance(raw_name, str):
            raise ValueError(f"Body {idx} field 'name' must be a string")
        raw_color = b.get("color")
        if raw_color is not None and not isinstance(raw_color, str):
            raise ValueError(f"Body {idx} field 'color' must be a string")
        sim.add(m=m, x=x, y=y, z=z, vx=vx, vy=vy, vz=vz)
        names.append(raw_name or f"Body {idx}")
        colors.append(raw_color or "#38bdf8")
        masses.append(m)

    sim.move_to_com()
    if enable_megno:
        sim.init_megno()

    energy_initial = _safe_float(sim.energy(), 0.0)
    l0_vec = sim.angular_momentum()
    angmom_initial = math.sqrt(
        _safe_float(l0_vec[0]) ** 2 + _safe_float(l0_vec[1]) ** 2 + _safe_float(l0_vec[2]) ** 2
    )
    e_denom = max(abs(energy_initial), 1.0e-12)
    l_denom = max(abs(angmom_initial), 1.0e-12)

    times: List[float] = []
    rel_energy_error: List[float] = []
    rel_angmom_error: List[float] = []
    megno_series: List[float] = []
    megno_mean_series: List[float] = []

    traj: List[Dict[str, Any]] = []
    for idx in range(n_bodies):
        traj.append(
            {
                "name": names[idx],
                "color": colors[idx],
                "mass": masses[idx],
                "x": [],
                "y": [],
                "z": [],
                "final_elements": None,
                "a_series": [],
                "e_series": [],
                "inc_deg_series": [],
                "omega_deg_series": [],
                "big_omega_deg_series": [],
            }
        )

    max_rel_e = 0.0
    sum_sq_rel_e = 0.0
    max_rel_l = 0.0

    def record_snapshot() -> None:
        nonlocal max_rel_e, sum_sq_rel_e, max_rel_l
        t_code = _safe_float(sim.t, 0.0)
        e_now = _safe_float(sim.energy(), energy_initial)
        l_vec = sim.angular_momentum()
        l_now = math.sqrt(
            _safe_float(l_vec[0]) ** 2 + _safe_float(l_vec[1]) ** 2 + _safe_float(l_vec[2]) ** 2
        )
        rel_e = (e_now - energy_initial) / e_denom
        rel_l = (l_now - angmom_initial) / l_denom
        if not math.isfinite(rel_e):
            rel_e = 0.0
        if not math.isfinite(rel_l):
            rel_l = 0.0

        max_rel_e = max(max_rel_e, abs(rel_e))
        sum_sq_rel_e += rel_e * rel_e
        max_rel_l = max(max_rel_l, abs(rel_l))

        times.append(t_code * time_scale)
        rel_energy_error.append(rel_e)
        rel_angmom_error.append(rel_l)

        if enable_megno and t_code > 1.0e-12:
            ym = _clamp(_safe_float(sim.megno(), 0.0), -100.0, 500.0)
            megno_series.append(ym)
            megno_mean_series.append(ym)
        else:
            megno_series.append(0.0)
            megno_mean_series.append(0.0)

        # Record positions for real particles (exclude variational MEGNO particles)
        for i in range(n_bodies):
            p = sim.particles[i]
            traj[i]["x"].append(_safe_float(p.x))
            traj[i]["y"].append(_safe_float(p.y))
            traj[i]["z"].append(_safe_float(p.z))

        # Osculating Jacobi orbital elements for non-primary real bodies
        # Use sim.orbits(primary=...) via Jacobi center of mass so multi-body/binary systems stay clean
        orbits = sim.orbits(jacobi_masses=True)
        for i in range(1, n_bodies):
            o = orbits[i - 1]
            a_val = _safe_float(o.a, 0.0)
            e_val = max(0.0, _safe_float(o.e, 0.0))
            inc_rad = _safe_float(o.inc, 0.0)
            inc_deg = _clamp(math.degrees(inc_rad), 0.0, 180.0)
            omega_deg = _wrap_deg(_safe_float(o.omega, 0.0))
            big_omega_deg = _wrap_deg(_safe_float(o.Omega, 0.0))
            kozai_h = _kozai_integral(e_val, math.radians(inc_deg))

            traj[i]["a_series"].append(a_val)
            traj[i]["e_series"].append(e_val)
            traj[i]["inc_deg_series"].append(inc_deg)
            traj[i]["omega_deg_series"].append(omega_deg)
            traj[i]["big_omega_deg_series"].append(big_omega_deg)
            traj[i]["final_elements"] = {
                "a": a_val,
                "e": e_val,
                "inc_deg": inc_deg,
                "omega_deg": omega_deg,
                "big_omega_deg": big_omega_deg,
                "kozai_integral": kozai_h,
            }

    # Snapshot 0 at t = 0
    record_snapshot()

    # Integrate across sample times with exact_finish_time=0 to preserve fixed symplectic dt
    for k in range(1, n_samples):
        t_target = (t_end_code * k) / (n_samples - 1)
        sim.integrate(t_target, exact_finish_time=0)
        record_snapshot()

    energy_final = _safe_float(sim.energy(), energy_initial)
    lf_vec = sim.angular_momentum()
    angmom_final = math.sqrt(
        _safe_float(lf_vec[0]) ** 2 + _safe_float(lf_vec[1]) ** 2 + _safe_float(lf_vec[2]) ** 2
    )
    n_rec = max(1, len(rel_energy_error))
    rms_rel_e = math.sqrt(sum_sq_rel_e / n_rec)

    megno_final = megno_series[-1] if megno_series else 0.0
    megno_mean_final = megno_mean_series[-1] if megno_mean_series else 0.0
    t_end_phys = t_end_code * time_scale

    lyapunov_time: Optional[float] = None
    if not enable_megno:
        chaos_regime = "Disabled"
    elif megno_mean_final > 2.6:
        chaos_regime = "Chaotic"
        lyapunov_time = _clamp(t_end_phys / (2.0 * max(megno_mean_final, 1.0e-6)), 1.0e-3, 1.0e9)
    elif megno_mean_final < 1.5:
        chaos_regime = "Periodic / Resonant"
    else:
        chaos_regime = "Quasi-Periodic (Regular)"

    tracked_body = traj[tracked_idx]
    e_ser = tracked_body["e_series"]
    inc_ser = tracked_body["inc_deg_series"]
    kozai_e_min = min(e_ser) if e_ser else 0.0
    kozai_e_max = max(e_ser) if e_ser else 0.0
    kozai_inc_min_deg = min(inc_ser) if inc_ser else 0.0
    kozai_inc_max_deg = max(inc_ser) if inc_ser else 0.0

    total_steps = int(getattr(sim, "steps_done", 0) or round(t_end_code / dt_code))
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    rebound_version = str(getattr(rebound, "__version__", "installed"))

    return {
        "rebound_version": rebound_version,
        "times": times,
        "rel_energy_error": rel_energy_error,
        "rel_angmom_error": rel_angmom_error,
        "megno_series": megno_series,
        "megno_mean_series": megno_mean_series,
        "bodies": traj,
        "diagnostics": {
            "total_steps": total_steps,
            "effective_dt": dt_code * time_scale,
            "energy_initial": energy_initial,
            "energy_final": energy_final,
            "max_rel_energy_error": max_rel_e,
            "rms_rel_energy_error": rms_rel_e,
            "angmom_initial": angmom_initial,
            "angmom_final": angmom_final,
            "max_rel_angmom_error": max_rel_l,
            "megno_final": megno_final,
            "megno_mean_final": megno_mean_final,
            "chaos_regime": chaos_regime,
            "lyapunov_time": lyapunov_time,
            "tracked_body_name": tracked_body["name"],
            "kozai_e_min": kozai_e_min,
            "kozai_e_max": kozai_e_max,
            "kozai_inc_min_deg": kozai_inc_min_deg,
            "kozai_inc_max_deg": kozai_inc_max_deg,
        },
        "elapsed_ms": elapsed_ms,
    }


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
            result = run_upstream_rebound(payload)
        real_stdout.write(json.dumps(_sanitize_json(result), allow_nan=False))
        real_stdout.write("\n")
        real_stdout.flush()
        return 0
    except Exception as exc:
        safe_err = _redact_secrets(str(exc))
        err = {"ok": False, "error": safe_err, "error_code": type(exc).__name__}
        real_stdout.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        real_stdout.flush()
        sys.stderr.write(f"upstream_rebound_worker error: {safe_err}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
