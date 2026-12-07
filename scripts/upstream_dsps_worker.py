#!/usr/bin/env python3
"""Real upstream DSPS / JAX worker for HaloSight (`POST /api/toolkits/dsps/run`).

Reads a JSON payload from stdin, executes real upstream `dsps` + `jax`
cosmological age and dust-attenuation calculations, and writes a single JSON
object to stdout with honest provenance (`engine_mode: "upstream"` or
`"analytical_preview"`).
"""

from __future__ import annotations

import json
import math
import sys
from typing import Any


def _scalar(val: Any) -> float:
    """Safely extract a Python float from a 0D/1D JAX or NumPy array."""
    import numpy as np  # type: ignore

    arr = np.asarray(val, dtype=float).ravel()
    if arr.size == 0 or not math.isfinite(float(arr[0])):
        raise ValueError("non-finite scalar result from dsps")
    return float(arr[0])


def run_upstream_dsps(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream `dsps` + `jax` calculations."""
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
            "error": f"Upstream dsps/jax not available: {exc}",
        }

    redshift = float(payload.get("redshift", 0.5))
    redshift = max(0.0, min(redshift, 20.0))
    a_v = max(0.0, min(float(payload.get("a_v", 0.3)), 10.0))
    dust_law = str(payload.get("dust_law", "calzetti")).strip().lower()

    # Planck18-like flat LCDM defaults matching dsps.cosmology.defaults
    om0 = float(payload.get("omega_m", 0.3111))
    w0 = float(payload.get("w0", -1.0))
    wa = float(payload.get("wa", 0.0))
    h = float(payload.get("h", 0.6766))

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
        "provenance_note": (
            f"Executed upstream dsps {dsps_ver} (JAX {jax_ver}): "
            "flat_wcdm.age_at_z + dust.att_curves"
        ),
    }


def main() -> int:
    raw = sys.stdin.read().strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "toolkit": "dsps",
                    "engine_mode": "analytical_preview",
                    "error": f"Invalid JSON payload: {exc}",
                }
            )
        )
        return 0
    if not isinstance(payload, dict):
        payload = {}
    out = run_upstream_dsps(payload)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
