#!/usr/bin/env python3
"""Real upstream SEP / Photutils worker for HaloSight (`POST /api/toolkits/eazy-sextractor/run`).

Reads a JSON payload from stdin, builds or ingests the 2D astronomical image
cutout, runs real upstream `sep.Background` + `sep.extract` + `sep.sum_circle`
source detection and aperture photometry, and emits JSON to stdout with honest
provenance (`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import json
import math
import sys
from typing import Any


def _build_synthetic_field(cfg: dict[str, Any]) -> Any:
    """Create a deterministic 2D C-contiguous float64 astronomical image for SEP extraction."""
    import numpy as np  # type: ignore

    size = int(cfg.get("image_size_px", 96))
    size = max(32, min(size, 256))
    sky_level = float(cfg.get("sky_level_adu", 120.0))
    sky_rms = max(float(cfg.get("sky_rms_adu", 2.5)), 0.1)
    psf_fwhm = max(float(cfg.get("psf_fwhm_px", 3.0)), 1.2)
    sigma = psf_fwhm / 2.354820045
    n_sources = max(1, min(int(cfg.get("n_synthetic_sources", 6)), 32))
    seed = int(cfg.get("seed", 42))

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
    try:
        import numpy as np  # type: ignore
        import sep  # type: ignore
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "eazy-sextractor",
            "engine_mode": "analytical_preview",
            "error": f"Upstream sep not available: {exc}",
        }

    sex_cfg = payload.get("sextractor") if isinstance(payload.get("sextractor"), dict) else payload
    detect_thresh = max(1.0, min(float(sex_cfg.get("detect_thresh_sigma", 2.5)), 20.0))
    minarea = max(3, min(int(sex_cfg.get("detect_minarea_px", 5)), 100))
    aperture_r = max(1.5, min(float(sex_cfg.get("aperture_radius_px", 4.0)), 25.0))
    zp = float(sex_cfg.get("mag_zeropoint", 25.0))

    raw_image = sex_cfg.get("image_2d")
    if isinstance(raw_image, list) and raw_image and isinstance(raw_image[0], list):
        data = np.ascontiguousarray(np.asarray(raw_image, dtype=np.float64))
    else:
        data = _build_synthetic_field(sex_cfg)

    bkg = sep.Background(data)
    data_sub = data - bkg
    global_bkg = float(bkg.globalback)
    global_rms = max(float(bkg.globalrms), 1e-6)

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
            err_val = max(float(fluxerrs[idx]), 1e-6)
            mag = zp - 2.5 * math.log10(max(flux_val, 1e-6))
            sources.append(
                {
                    "id": idx + 1,
                    "x_px": round(float(objects["x"][idx]), 3),
                    "y_px": round(float(objects["y"][idx]), 3),
                    "a_px": round(float(objects["a"][idx]), 3),
                    "b_px": round(float(objects["b"][idx]), 3),
                    "theta_rad": round(float(objects["theta"][idx]), 4),
                    "flux_adu": round(flux_val, 4),
                    "flux_err_adu": round(err_val, 4),
                    "snr": round(flux_val / err_val, 3),
                    "mag_auto": round(mag, 4),
                    "flag": int(flags[idx]),
                }
            )

    sep_ver = str(getattr(sep, "__version__", "installed"))
    return {
        "ok": True,
        "toolkit": "eazy-sextractor",
        "engine_mode": "upstream",
        "engine_used": f"upstream_sep ({sep_ver})",
        "version": sep_ver,
        "global_background_adu": round(global_bkg, 4),
        "global_rms_adu": round(global_rms, 4),
        "n_detected": n_det,
        "sources": sources,
        "provenance_note": (
            f"Executed upstream sep {sep_ver} (Background + extract + sum_circle) "
            f"on {data.shape[0]}x{data.shape[1]} image; {n_det} sources detected."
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
                    "toolkit": "eazy-sextractor",
                    "engine_mode": "analytical_preview",
                    "error": f"Invalid JSON payload: {exc}",
                }
            )
        )
        return 0
    if not isinstance(payload, dict):
        payload = {}
    print(json.dumps(run_upstream_sep(payload)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
