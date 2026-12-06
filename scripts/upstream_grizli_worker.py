#!/usr/bin/env python3
"""Upstream grizli MultiBeam worker for HaloSight (`POST /api/toolkits/grizli/run`).

Reads a JSON payload from stdin:
    {
      "beams_fits_path": "/confined/path/to/object_00001.beams.fits",
      "z_min": 0.4,
      "z_max": 3.6,
      "fcontam": 0.2,
      "min_sens": 0.05
    }

Executes upstream `grizli.multifit.MultiBeam` and `mb.fit_redshift(...)` on the
supplied `*.beams.fits` file and emits JSON on stdout with `engine_mode = "upstream"`,
`zbest`, `pz_grid` (`z`, `chi2`, `pdf`, `log_likelihood`), and fitted line fluxes.
"""

from __future__ import annotations

import contextlib
import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple


def _finite(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def _normalize_pdf(zgrid: List[float], chi2: List[float], raw_pdf: List[float] | None) -> List[float]:
    n = len(zgrid)
    if n == 0:
        return []
    if raw_pdf is not None and len(raw_pdf) == n:
        pdf = [max(0.0, _finite(p, 0.0)) for p in raw_pdf]
    else:
        cmin = min(chi2) if chi2 else 0.0
        pdf = [math.exp(-0.5 * max(0.0, c - cmin)) for c in chi2]
    area = 0.0
    for i in range(1, n):
        area += 0.5 * (pdf[i] + pdf[i - 1]) * (zgrid[i] - zgrid[i - 1])
    if area > 0.0 and math.isfinite(area):
        pdf = [p / area for p in pdf]
    return pdf


def _extract_line_fluxes(
    tfit: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Extract H-alpha, [OIII] 5007, and [OII] 3727 fluxes (1e-17 erg s^-1 cm^-2) from tfit."""
    # grizli `template_at_z` returns `cfit` (dict mapping template name -> (coeff, err))
    # or parallel arrays; line template keys are named "line Ha", "line OIII", "line OII".
    cfit = tfit.get("cfit") if isinstance(tfit, dict) else None
    specs: List[Tuple[str, str, float, Tuple[str, ...]]] = [
        ("Halpha", "H-alpha 6563", 0.6564697, ("line Ha", "Ha", "line Halpha")),
        ("OIII_5007", "[OIII] 5007", 0.5008240, ("line OIII", "OIII", "line OIII-5007")),
        ("OII_3727", "[OII] 3727", 0.37284835, ("line OII", "OII", "line OII-3727")),
    ]
    out: List[Dict[str, Any]] = []
    for line_id, label, rest_um, keys in specs:
        flux_cgs = 0.0
        err_cgs = 0.0
        found = False
        if isinstance(cfit, dict):
            for k in keys:
                if k in cfit:
                    val = cfit[k]
                    if isinstance(val, (list, tuple)) and len(val) >= 2:
                        flux_cgs = _finite(val[0], 0.0)
                        err_cgs = abs(_finite(val[1], 0.0))
                    else:
                        flux_cgs = _finite(val, 0.0)
                    found = True
                    break
        # grizli line fluxes are in erg s^-1 cm^-2 (typically ~1e-17); scale to 1e-17 units
        # when magnitude looks like raw cgs (< 1e-10).
        scale = 1.0e17 if (abs(flux_cgs) > 0.0 and abs(flux_cgs) < 1.0e-10) or (err_cgs > 0.0 and err_cgs < 1.0e-10) else 1.0
        flux_1e17 = _finite(flux_cgs * scale, 0.0)
        err_1e17 = _finite(err_cgs * scale, 0.0)
        snr = (flux_1e17 / err_1e17) if err_1e17 > 0.0 else 0.0
        out.append(
            {
                "line_id": line_id,
                "label": label,
                "rest_wave_um": rest_um,
                "in_bandpass": found and err_1e17 > 0.0,
                "flux_1e17": flux_1e17,
                "flux_err_1e17": err_1e17,
                "snr": _finite(snr, 0.0),
            }
        )
    return out


def run_upstream_grizli(payload: Dict[str, Any]) -> Dict[str, Any]:
    beams_path_str = str(payload.get("beams_fits_path", "")).strip()
    if not beams_path_str:
        raise ValueError("beams_fits_path is required")
    beams_path = Path(beams_path_str)
    if not beams_path.name.lower().endswith(".beams.fits"):
        raise ValueError("beams_fits_path must point to a *.beams.fits file")
    if not beams_path.is_file():
        raise FileNotFoundError(f"beams file not found: {beams_path.name}")

    z_min = _finite(payload.get("z_min", 0.4), 0.4)
    z_max = _finite(payload.get("z_max", 3.6), 3.6)
    if z_max <= z_min + 0.05:
        raise ValueError("z_max must be at least 0.05 greater than z_min")
    fcontam = _finite(payload.get("fcontam", 0.2), 0.2)
    min_sens = _finite(payload.get("min_sens", 0.05), 0.05)

    import grizli  # type: ignore[import-not-found]
    from grizli import multifit, utils  # type: ignore[import-not-found]

    mb = multifit.MultiBeam(
        str(beams_path),
        fcontam=fcontam,
        psf=True,
        min_sens=min_sens,
    )
    t0 = utils.load_templates(
        fwhm=1200,
        line_complexes=True,
        stars=False,
        full_line_list=None,
        alf_template=True,
    )
    t1 = utils.load_templates(
        fwhm=1200,
        line_complexes=False,
        stars=False,
        full_line_list=None,
        alf_template=True,
    )
    fit, _fig = mb.fit_redshift(
        zr=[z_min, z_max],
        dz=[0.004, 0.0005],
        prior=None,
        fitter="nnls",
        templates=t0,
        make_figure=False,
    )

    zgrid_raw = fit.get("zgrid", [])
    chi2_raw = fit.get("chi2", [])
    pdf_raw = fit.get("pdf")
    zgrid = [_finite(z) for z in zgrid_raw]
    chi2 = [_finite(c) for c in chi2_raw]
    pdf = _normalize_pdf(zgrid, chi2, list(pdf_raw) if pdf_raw is not None else None)

    chi2_min = min(chi2) if chi2 else 0.0
    zbest = _finite(fit.get("zbest", zgrid[chi2.index(chi2_min)] if zgrid else z_min), z_min)
    z_risk = _finite(fit.get("z_risk", zbest), zbest)
    min_risk = _finite(fit.get("min_risk", 0.0), 0.0)

    tfit = mb.template_at_z(z=zbest, templates=t1, fitter="nnls")
    line_fluxes = _extract_line_fluxes(tfit if isinstance(tfit, dict) else {})

    pz_grid = [
        {
            "z": z,
            "chi2": c,
            "pdf": p,
            "log_likelihood": _finite(-0.5 * (c - chi2_min), 0.0),
        }
        for z, c, p in zip(zgrid, chi2, pdf)
    ]

    grisms = getattr(mb, "grisms", None)
    grism_names = [str(g) for g in grisms] if grisms is not None else []
    n_beams = int(getattr(mb, "N", len(getattr(mb, "beams", []))))

    return {
        "engine_mode": "upstream",
        "grizli_version": str(getattr(grizli, "__version__", "installed")),
        "beams_file_name": beams_path.name,
        "n_beams": n_beams,
        "grism_names": grism_names,
        "zbest": zbest,
        "z_risk": z_risk,
        "min_risk": min_risk,
        "chi2_min": _finite(chi2_min, 0.0),
        "pz_grid": pz_grid,
        "line_fluxes": line_fluxes,
    }


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def main() -> int:
    real_stdout = sys.stdout
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception as exc:
        print(json.dumps({"error_code": "invalid_json", "error": str(exc)}, allow_nan=False), file=real_stdout)
        return 1

    try:
        with contextlib.redirect_stdout(sys.stderr):
            import grizli  # noqa: F401  # type: ignore[import-not-found]
    except Exception:
        print(
            json.dumps(
                {
                    "error_code": "grizli_not_installed",
                    "error": "Python package 'grizli' is not installed. Run: pip install grizli astropy eazy",
                },
                allow_nan=False,
            ),
            file=real_stdout,
        )
        return 2

    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = run_upstream_grizli(payload)
    except Exception as exc:
        print(json.dumps({"error_code": "upstream_grizli_error", "error": str(exc)}, allow_nan=False), file=real_stdout)
        return 1

    print(json.dumps(_sanitize_json(result), allow_nan=False), file=real_stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
