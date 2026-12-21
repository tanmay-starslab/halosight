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
import sys
from typing import Any


def _galapy_version(galapy_mod: Any) -> str:
    for dist_name in ("galapy-fit", "galapy"):
        try:
            ver = importlib.metadata.version(dist_name)
            if ver:
                return str(ver)
        except Exception:
            pass
    ver_attr = getattr(galapy_mod, "__version__", None)
    return str(ver_attr) if ver_attr else "installed"


def _clamp_finite(val: Any, default: float, lo: float, hi: float) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(num):
        return default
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
    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import galapy  # type: ignore[import-not-found]
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "galapy",
            "engine_mode": "analytical_preview",
            "error": f"Upstream galapy-fit not available: {exc}",
        }

    galapy_ver = _galapy_version(galapy)
    redshift = _clamp_finite(payload.get("redshift", 2.0), 2.0, 1e-4, 15.0)
    age_gyr = _clamp_finite(payload.get("age_gyr", 0.5), 0.5, 0.01, 13.5)
    tau_star_gyr = _clamp_finite(payload.get("tau_star_gyr", 0.3), 0.3, 0.01, 10.0)
    psi_max = _clamp_finite(payload.get("psi_max_msun_yr", 50.0), 50.0, 1e-3, 1e5)
    sfh_kind = str(payload.get("sfh_kind", "in_situ"))
    sfh_model = _map_sfh_model(sfh_kind)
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
            {"lambda_obs_um": round(float(w), 5), "fnu_mjy": float(f"{float(f):.6e}")}
            for w, f in zip(wl_um, flux_mjy, strict=True)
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
        gxy_error = str(exc)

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
            "luminosity_distance_mpc": round(d_l_mpc, 3),
            "sfr_msun_yr": round(max(0.0, sfr_now), 6),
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
            "error": f"Upstream galapy-fit execution failed (GXY: {gxy_error}; CSM/SFH: {exc})",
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
                        "toolkit": "galapy",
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
            "error": f"Upstream galapy worker failed: {exc}",
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
