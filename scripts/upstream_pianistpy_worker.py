#!/usr/bin/env python3
"""Real upstream PIANISTpy / JAX worker for HaloSight (`POST /api/toolkits/pianistpy/run` and `/upstream`).

Reads a JSON payload from stdin, solves and samples an anisotropic radially truncated
equilibrium spherical halo using real upstream `pianistpy` (Chiang, van den Bosch &
Schive 2026) + JAX, and writes a single JSON object to stdout with honest provenance
(`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import json
import math
import sys
from typing import Any

G_KPC_KMS2_MSUN = 4.3009172706e-6
MIN_PARTICLES = 64
MAX_PARTICLES = 4000


def _compute_virial_and_particles(
    pos_kpc: Any,
    vel_kms: Any,
    mass_msun: Any,
) -> tuple[list[dict[str, float]], dict[str, float]]:
    """Convert sampled 6D phase-space arrays to HaloSight particle dicts and virial diagnostics."""
    import numpy as np  # type: ignore

    pos = np.asarray(pos_kpc, dtype=float)
    vel = np.asarray(vel_kms, dtype=float)
    mass = np.asarray(mass_msun, dtype=float).ravel()

    if pos.ndim != 2 or pos.shape[1] != 3 or vel.shape != pos.shape or mass.size != pos.shape[0]:
        raise ValueError("pianistpy returned unexpected particle array shapes")

    r = np.linalg.norm(pos, axis=1)
    r_safe = np.maximum(r, 1e-12)
    v_r = np.sum(pos * vel, axis=1) / r_safe
    v_sq = np.sum(vel * vel, axis=1)
    v_t = np.sqrt(np.maximum(v_sq - v_r * v_r, 0.0))

    total_mass = float(np.sum(mass))
    if not math.isfinite(total_mass) or total_mass <= 0.0:
        raise ValueError("non-finite or non-positive total sampled mass from pianistpy")

    kinetic = 0.5 * float(np.sum(mass * v_sq))
    v_rms = math.sqrt(float(np.sum(mass * v_sq)) / total_mass)

    # Spherical-shell potential energy W = -G * sum_i m_i * M(<r_i) / r_i
    order = np.argsort(r)
    r_sorted = r_safe[order]
    m_sorted = mass[order]
    m_enc = np.cumsum(m_sorted) - 0.5 * m_sorted
    potential = -G_KPC_KMS2_MSUN * float(np.sum(m_sorted * m_enc / r_sorted))
    virial_ratio = (2.0 * kinetic / abs(potential)) if abs(potential) > 0.0 else 0.0

    # Half-mass radius
    cum_m = np.cumsum(m_sorted)
    half_idx = int(np.searchsorted(cum_m, 0.5 * total_mass))
    half_idx = min(max(half_idx, 0), len(r_sorted) - 1)
    r_half = float(r_sorted[half_idx])

    particles: list[dict[str, float]] = []
    for i in range(pos.shape[0]):
        particles.append(
            {
                "x_kpc": round(float(pos[i, 0]), 6),
                "y_kpc": round(float(pos[i, 1]), 6),
                "z_kpc": round(float(pos[i, 2]), 6),
                "vx_kms": round(float(vel[i, 0]), 6),
                "vy_kms": round(float(vel[i, 1]), 6),
                "vz_kms": round(float(vel[i, 2]), 6),
                "r_kpc": round(float(r[i]), 6),
                "v_r_kms": round(float(v_r[i]), 6),
                "v_t_kms": round(float(v_t[i]), 6),
                "mass_msun": float(mass[i]),
            }
        )

    virial = {
        "total_mass_msun": total_mass,
        "half_mass_radius_kpc": round(r_half, 6),
        "r_max_kpc": round(float(np.max(r)), 6),
        "v_rms_kms": round(v_rms, 6),
        "kinetic_energy_msun_kms2": kinetic,
        "potential_energy_msun_kms2": potential,
        "virial_ratio_2t_over_w": round(virial_ratio, 6),
    }
    return particles, virial


def run_upstream_pianistpy(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream `pianistpy` equilibrium halo solver and 6D particle sampler."""
    try:
        import numpy as np  # type: ignore
        import pianistpy as pp  # type: ignore
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream pianistpy/jax not available: {exc}",
        }

    jax_ver = "unknown"
    try:
        import jax  # type: ignore

        jax_ver = str(getattr(jax, "__version__", "installed"))
    except Exception:
        pass

    profile_name = str(payload.get("profile", "nfw")).strip().lower()
    aniso_name = str(payload.get("anisotropy", "osipkov_merritt")).strip().lower()
    try:
        mass_msun = float(payload.get("mass_msun", 1.0e12))
        r_s_kpc = float(payload.get("r_s_kpc", 16.0))
        dehnen_gamma = float(payload.get("dehnen_gamma", 1.0))
        r_a_kpc = float(payload.get("r_a_kpc", 25.0))
        beta_0 = float(payload.get("beta_0", 0.0))
        r_t_kpc = float(payload.get("r_t_kpc", 220.0))
        n_particles = int(payload.get("n_particles", 600))
        seed = int(payload.get("seed", 42))
    except (TypeError, ValueError) as exc:
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": f"Invalid numeric parameter for pianistpy: {exc}",
        }

    if not (math.isfinite(mass_msun) and mass_msun > 0.0):
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": "mass_msun must be finite and positive",
        }
    if not (math.isfinite(r_s_kpc) and r_s_kpc > 0.0):
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": "r_s_kpc must be finite and positive",
        }
    if not (math.isfinite(r_t_kpc) and r_t_kpc > r_s_kpc):
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": "r_t_kpc must be finite and greater than r_s_kpc",
        }
    if not (math.isfinite(dehnen_gamma) and math.isfinite(r_a_kpc) and math.isfinite(beta_0)):
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": "dehnen_gamma, r_a_kpc, and beta_0 must be finite",
        }

    n_particles = max(MIN_PARTICLES, min(n_particles, MAX_PARTICLES))

    try:
        if profile_name == "nfw":
            profile = pp.DoublePowerLaw.nfw()
        elif profile_name == "hernquist":
            profile = pp.DoublePowerLaw.hernquist()
        elif profile_name == "plummer":
            profile = pp.DoublePowerLaw.plummer()
        elif profile_name == "dehnen":
            profile = pp.DoublePowerLaw(rho_alpha=1.0, rho_beta=4.0, rho_gamma=dehnen_gamma)
        else:
            return {
                "ok": False,
                "toolkit": "pianistpy",
                "engine_mode": "analytical_preview",
                "error": f"Unsupported pianistpy profile: {profile_name!r}",
            }

        if aniso_name == "isotropic":
            anisotropy = pp.Anisotropy()
        elif aniso_name in ("osipkov_merritt", "cuddeford"):
            beta_c = beta_0 if aniso_name == "cuddeford" else 0.0
            anisotropy = pp.Anisotropy(beta_c=beta_c, r_a=r_a_kpc / r_s_kpc, kind="I")
        else:
            return {
                "ok": False,
                "toolkit": "pianistpy",
                "engine_mode": "analytical_preview",
                "error": f"Unsupported pianistpy anisotropy model: {aniso_name!r}",
            }

        model = pp.solve(pp.Component(profile, anisotropy), pp.Truncation(r_t=r_t_kpc / r_s_kpc))
        sampled = pp.Sampler(model).sample(n_particles, seed=seed)

        m_ref = float(profile.mass(10.0)) if profile_name == "nfw" else float(profile.mass_total)
        if not (math.isfinite(m_ref) and m_ref > 0.0):
            raise ValueError(f"invalid reference profile mass from pianistpy: {m_ref}")
        m_unit = mass_msun / m_ref
        v_unit = math.sqrt(G_KPC_KMS2_MSUN * m_unit / r_s_kpc)

        pos_kpc = np.asarray(sampled.position, dtype=float) * r_s_kpc
        vel_kms = np.asarray(sampled.velocity, dtype=float) * v_unit
        part_mass = np.asarray(sampled.mass, dtype=float) * m_unit
        particles, virial = _compute_virial_and_particles(pos_kpc, vel_kms, part_mass)
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream pianistpy execution failed: {exc}",
        }

    pp_ver = str(getattr(pp, "__version__", "installed"))
    validation = getattr(model, "validation", None)
    validation_tier = getattr(validation, "tier", None)
    tier_note = f", validation tier {validation_tier}" if validation_tier is not None else ""

    return {
        "ok": True,
        "toolkit": "pianistpy",
        "engine_mode": "upstream",
        "engine_used": f"upstream_pianistpy ({pp_ver})",
        "version": pp_ver,
        "jax_version": jax_ver,
        "validation_tier": validation_tier,
        "n_particles": len(particles),
        "virial": virial,
        "particles": particles,
        "provenance_note": (
            f"Executed upstream pianistpy {pp_ver} (JAX {jax_ver}): "
            f"pp.solve + pp.Sampler ({profile_name}/{aniso_name}, N={len(particles)}{tier_note})"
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
        raw = sys.stdin.read().strip()
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw else {}
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError) as exc:
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": "pianistpy",
                        "engine_mode": "analytical_preview",
                        "error": f"Invalid JSON payload: {exc}",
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
                        "toolkit": "pianistpy",
                        "engine_mode": "analytical_preview",
                        "error": "Upstream request body must be a JSON object",
                    }
                ),
                allow_nan=False,
            )
        )
        return 0
    try:
        out = run_upstream_pianistpy(payload)
    except Exception as exc:
        out = {
            "ok": False,
            "toolkit": "pianistpy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream pianistpy worker failed: {exc}",
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
