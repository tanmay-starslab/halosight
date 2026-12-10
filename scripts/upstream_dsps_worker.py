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
import os
import sys
from typing import Any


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


def _find_ssp_file(payload: dict[str, Any]) -> str | None:
    """SSP template file: request `ssp_file`, then CGS_DSPS_SSP_FILE, then DSPS_DRN."""
    cands = [payload.get("ssp_file"), os.environ.get("CGS_DSPS_SSP_FILE")]
    drn = os.environ.get("DSPS_DRN")
    if drn:
        cands.append(os.path.join(drn, SSP_BASENAME))
    for c in cands:
        if c and os.path.isfile(str(c)):
            return str(c)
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
    ok = lnu[keep] > 0.0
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

    try:
        sps = _run_sps(
            payload, t_obs_gyr, a_v,
            att_curves.calzetti00_k_lambda if dust_law in ("calzetti", "calzetti00") else (lambda w: att_curves.sbl18_k_lambda(w, -0.2, 2.0)),
        )
    except Exception as exc:  # report, never hide: the caller labels the scope from this
        sps = {"sps_note": f"dsps SPS failed: {exc}"}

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
