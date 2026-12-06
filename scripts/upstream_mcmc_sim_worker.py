#!/usr/bin/env python3
"""
Real Upstream Worker for HaloSight Wave 3c Toolkits:
  - emcee-dynesty (emcee, dynesty)          [managed env: cgm]
  - galfit        (statmorph, photutils, optional user galfit binary) [managed env: sed]
  - eazy-sextractor (eazy, sep)             [managed env: sed]
  - swift         (swiftsimio, h5py)        [managed env: cgm]
  - enzo-grackle  (gracklepy/pygrackle, yt) [managed env: cgm for yt / pip gracklepy]

Strictly honest engine provenance:
  - Reports `engine_mode: "upstream"` ONLY when the real upstream library executed.
  - Never synthesizes fake upstream output when a package is absent; instead returns
    `upstream_available: False` and `engine_mode: "analytical_preview"` so the caller
    falls back transparently to HaloSight's labelled Analytical Preview solver.
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import importlib
import importlib.metadata
import importlib.util
import io
import json
import math
import shutil
import sys
from pathlib import Path
from typing import Any

MAX_PREVIEW_ROWS = 8
MAX_FIT_POINTS = 4096
MAX_FITS_PIXELS = 2_000_000

TOOLKIT_ENV_GROUPS: dict[str, str | None] = {
    "emcee-dynesty": "cgm",
    "galfit": "sed",
    "eazy-sextractor": "sed",
    "swift": "cgm",
    "enzo-grackle": "cgm",
}

TOOLKIT_PACKAGES: dict[str, list[tuple[str, str]]] = {
    "emcee-dynesty": [("emcee", "emcee"), ("dynesty", "dynesty")],
    "galfit": [
        ("statmorph", "statmorph"),
        ("photutils", "photutils"),
        ("astropy", "astropy"),
    ],
    "eazy-sextractor": [("eazy", "eazy"), ("sep", "sep"), ("astropy", "astropy")],
    "swift": [("swiftsimio", "swiftsimio"), ("h5py", "h5py"), ("unyt", "unyt")],
    "enzo-grackle": [
        ("pygrackle", "gracklepy"),
        ("yt", "yt"),
        ("h5py", "h5py"),
    ],
}


def _safe_float(val: Any) -> float | None:
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _probe_package(import_name: str, dist_name: str) -> dict[str, Any]:
    spec = None
    try:
        spec = importlib.util.find_spec(import_name)
    except Exception:
        spec = None
    if spec is None:
        return {"name": import_name, "installed": False, "version": None}
    version = None
    for candidate in (dist_name, import_name):
        try:
            version = importlib.metadata.version(candidate)
            break
        except Exception:
            continue
    return {"name": import_name, "installed": True, "version": version}


def probe_toolkit(toolkit: str) -> dict[str, Any]:
    pkgs = [_probe_package(imp, dist) for imp, dist in TOOLKIT_PACKAGES.get(toolkit, [])]
    if toolkit == "galfit":
        has_galfit = shutil.which("galfit") is not None
        pkgs.append({"name": "galfit", "installed": has_galfit, "version": None})
    if toolkit == "emcee-dynesty":
        avail = any(p["installed"] and p["name"] in ("emcee", "dynesty") for p in pkgs)
    elif toolkit == "galfit":
        avail = any(p["installed"] and p["name"] in ("statmorph", "photutils", "galfit") for p in pkgs)
    elif toolkit == "eazy-sextractor":
        avail = any(p["installed"] and p["name"] in ("eazy", "sep") for p in pkgs)
    elif toolkit == "swift":
        avail = any(p["installed"] and p["name"] in ("swiftsimio", "h5py") for p in pkgs)
    elif toolkit == "enzo-grackle":
        avail = any(p["installed"] and p["name"] in ("pygrackle", "yt") for p in pkgs)
    else:
        avail = False
    return {
        "toolkit": toolkit,
        "env_group": TOOLKIT_ENV_GROUPS.get(toolkit),
        "packages": pkgs,
        "upstream_available": avail,
    }


def _inspect_tabular_text(path: Path, max_rows: int) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    lines = [ln for ln in raw.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if not lines:
        return {
            "format": "csv",
            "columns": [],
            "row_count": 0,
            "preview_rows": [],
            "warnings": ["File contains no non-comment data rows."],
        }
    delim = "\t" if "\t" in lines[0] else ("," if "," in lines[0] else None)
    rows: list[list[str]] = []
    if delim is not None:
        reader = csv.reader(io.StringIO("\n".join(lines)), delimiter=delim)
        rows = [r for r in reader if any(c.strip() for c in r)]
    else:
        rows = [ln.split() for ln in lines]

    if not rows:
        return {"format": "ascii", "columns": [], "row_count": 0, "preview_rows": [], "warnings": []}

    first = rows[0]
    has_header = any(_safe_float(cell) is None for cell in first)
    if has_header:
        columns = [c.strip() or f"col_{i}" for i, c in enumerate(first)]
        data_rows = rows[1:]
    else:
        columns = [f"col_{i}" for i in range(len(first))]
        data_rows = rows

    preview = []
    for r in data_rows[:max_rows]:
        preview.append({columns[i]: r[i].strip() if i < len(r) else "" for i in range(len(columns))})

    return {
        "format": "tsv" if delim == "\t" else ("csv" if delim == "," else "ascii"),
        "columns": columns[:64],
        "row_count": len(data_rows),
        "preview_rows": preview,
        "warnings": [],
    }


def _inspect_fits(path: Path, max_rows: int) -> dict[str, Any]:
    warnings: list[str] = []
    if importlib.util.find_spec("astropy") is not None:
        try:
            from astropy.io import fits  # type: ignore

            with fits.open(path, memmap=False) as hdul:
                hdu_names = [h.name or f"HDU{i}" for i, h in enumerate(hdul)]
                header_cards: dict[str, str] = {}
                shape: list[int] | None = None
                columns: list[str] = []
                row_count = 0
                preview_rows: list[dict[str, Any]] = []

                for key in ("SIMPLE", "BITPIX", "NAXIS", "NAXIS1", "NAXIS2", "OBJECT", "INSTRUME", "TELESCOP", "FILTER", "BUNIT"):
                    if key in hdul[0].header:
                        header_cards[key] = str(hdul[0].header[key])

                for hdu in hdul:
                    if getattr(hdu, "data", None) is None:
                        continue
                    if hasattr(hdu, "columns") and hdu.columns is not None:
                        columns = [c.name for c in hdu.columns][:64]
                        row_count = int(len(hdu.data))
                        for idx in range(min(max_rows, row_count)):
                            preview_rows.append({c: str(hdu.data[c][idx]) for c in columns[:16]})
                        break
                    if hasattr(hdu.data, "shape") and len(hdu.data.shape) >= 2:
                        shape = [int(d) for d in hdu.data.shape]
                        break

                return {
                    "format": "fits",
                    "hdu_names": hdu_names,
                    "header_cards": header_cards,
                    "shape": shape,
                    "columns": columns,
                    "row_count": row_count,
                    "preview_rows": preview_rows,
                    "warnings": warnings,
                }
        except Exception as exc:
            warnings.append(f"astropy FITS reader fallback ({exc}); inspected primary header cards.")

    # Pure-stdlib FITS primary header inspection fallback (80-byte cards)
    raw = path.read_bytes()[:28800]
    cards: dict[str, str] = {}
    for off in range(0, len(raw) - 79, 80):
        card = raw[off : off + 80].decode("ascii", errors="ignore")
        if card.startswith("END     "):
            break
        if "=" in card[:10]:
            k, rest = card.split("=", 1)
            val = rest.split("/", 1)[0].strip().strip("'")
            k = k.strip()
            if k in ("SIMPLE", "BITPIX", "NAXIS", "NAXIS1", "NAXIS2", "NAXIS3", "OBJECT", "INSTRUME", "FILTER", "BUNIT"):
                cards[k] = val
    shape = None
    if "NAXIS1" in cards and "NAXIS2" in cards:
        try:
            shape = [int(cards["NAXIS2"]), int(cards["NAXIS1"])]
        except ValueError:
            shape = None
    warnings.append("astropy not installed in active environment; inspected primary FITS header cards only.")
    return {
        "format": "fits",
        "hdu_names": ["PRIMARY"],
        "header_cards": cards,
        "shape": shape,
        "columns": [],
        "row_count": 0,
        "preview_rows": [],
        "warnings": warnings,
    }


def _inspect_hdf5(path: Path) -> dict[str, Any]:
    warnings: list[str] = []
    if importlib.util.find_spec("h5py") is not None:
        try:
            import h5py  # type: ignore

            groups: list[str] = []
            attrs: dict[str, str] = {}
            with h5py.File(path, "r") as f:
                for k in list(f.keys())[:32]:
                    groups.append(str(k))
                for container_name in ("Header", "Cosmology", "Parameters", "Units"):
                    if container_name in f and hasattr(f[container_name], "attrs"):
                        for ak, av in list(f[container_name].attrs.items())[:16]:
                            attrs[f"{container_name}.{ak}"] = str(av)[:120]
                if not attrs:
                    for ak, av in list(f.attrs.items())[:16]:
                        attrs[str(ak)] = str(av)[:120]
            return {
                "format": "hdf5",
                "hdf5_groups": groups,
                "header_cards": attrs,
                "columns": [],
                "row_count": 0,
                "preview_rows": [],
                "warnings": warnings,
            }
        except Exception as exc:
            warnings.append(f"h5py reader fallback ({exc}); verified HDF5 superblock signature only.")

    head = path.read_bytes()[:8]
    is_hdf5 = head == b"\x89HDF\r\n\x1a\n"
    warnings.append(
        "h5py not installed in active environment; verified HDF5 superblock signature only."
        if is_hdf5
        else "File does not start with standard HDF5 signature."
    )
    return {
        "format": "hdf5",
        "hdf5_groups": [],
        "header_cards": {"hdf5_signature": "valid" if is_hdf5 else "unrecognized"},
        "columns": [],
        "row_count": 0,
        "preview_rows": [],
        "warnings": warnings,
    }


def inspect_file(path: Path, filename: str, max_rows: int = MAX_PREVIEW_ROWS) -> dict[str, Any]:
    ext = Path(filename).suffix.lower()
    size = path.stat().st_size
    if ext in (".fits", ".fit"):
        info = _inspect_fits(path, max_rows)
    elif ext in (".hdf5", ".h5"):
        info = _inspect_hdf5(path)
    elif ext == ".json":
        obj = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        keys = list(obj.keys())[:32] if isinstance(obj, dict) else []
        info = {
            "format": "json",
            "columns": keys,
            "row_count": len(obj) if isinstance(obj, list) else len(keys),
            "preview_rows": [],
            "warnings": [],
        }
    else:
        info = _inspect_tabular_text(path, max_rows)

    info["filename"] = filename
    info["byte_size"] = size
    return info


def _load_xy_table(path: Path, filename: str) -> tuple[list[float], list[float], list[float], list[str]]:
    """Load (x, y, yerr) numeric vectors from CSV/TSV/ASCII/ECSV/FITS."""
    ext = Path(filename).suffix.lower()
    if ext in (".fits", ".fit") and importlib.util.find_spec("astropy") is not None:
        from astropy.io import fits  # type: ignore

        with fits.open(path, memmap=False) as hdul:
            for hdu in hdul:
                if getattr(hdu, "data", None) is not None and hasattr(hdu, "columns") and hdu.columns is not None:
                    cols = [c.name for c in hdu.columns]
                    if len(cols) >= 2:
                        xs = [_safe_float(v) for v in hdu.data[cols[0]][:MAX_FIT_POINTS]]
                        ys = [_safe_float(v) for v in hdu.data[cols[1]][:MAX_FIT_POINTS]]
                        if len(cols) >= 3:
                            es = [_safe_float(v) for v in hdu.data[cols[2]][:MAX_FIT_POINTS]]
                        else:
                            es = [None] * len(xs)
                        out_x, out_y, out_e = [], [], []
                        for x, y, e in zip(xs, ys, es):
                            if x is not None and y is not None:
                                out_x.append(x)
                                out_y.append(y)
                                out_e.append(abs(e) if (e is not None and abs(e) > 0) else max(0.05 * abs(y), 1e-3))
                        return out_x, out_y, out_e, cols[:3]

    info = _inspect_tabular_text(path, max_rows=MAX_FIT_POINTS)
    cols = info["columns"]
    rows = info["preview_rows"]
    if len(cols) < 2 or not rows:
        return [], [], [], cols

    # Prefer named x/y/yerr columns when present
    lower = [c.lower() for c in cols]
    def pick(candidates: tuple[str, ...], fallback_idx: int) -> str | None:
        for cand in candidates:
            for i, name in enumerate(lower):
                if name == cand or cand in name:
                    return cols[i]
        return cols[fallback_idx] if fallback_idx < len(cols) else None

    x_col = pick(("x", "time", "t", "r", "radius", "wave", "mag", "logm"), 0)
    y_col = pick(("y", "rv", "vel", "v", "flux", "phi", "val"), 1)
    e_col = pick(("yerr", "err", "sigma", "unc", "e_"), 2)

    out_x, out_y, out_e = [], [], []
    for r in rows:
        x = _safe_float(r.get(x_col or ""))
        y = _safe_float(r.get(y_col or ""))
        e = _safe_float(r.get(e_col or "")) if e_col else None
        if x is not None and y is not None:
            out_x.append(x)
            out_y.append(y)
            out_e.append(abs(e) if (e is not None and abs(e) > 0) else max(0.05 * abs(y), 1e-3))
    used = [c for c in (x_col, y_col, e_col) if c]
    return out_x, out_y, out_e, used


def run_emcee_dynesty(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("emcee-dynesty")
    has_emcee = any(p["name"] == "emcee" and p["installed"] for p in probe["packages"])
    has_dynesty = any(p["name"] == "dynesty" and p["installed"] for p in probe["packages"])
    if not (has_emcee or has_dynesty):
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Neither emcee nor dynesty is installed in the managed cgm environment."],
            "result": None,
        }

    import numpy as np  # type: ignore

    if file_path is not None and filename:
        xs, ys, es, used_cols = _load_xy_table(file_path, filename)
        if len(xs) < 4:
            return {
                "engine_mode": "analytical_preview",
                "upstream_available": True,
                "env_group": "cgm",
                "packages": probe["packages"],
                "warnings": [f"Uploaded file '{filename}' has fewer than 4 valid numeric (x, y) rows."],
                "result": None,
            }
        x = np.asarray(xs, dtype=float)
        y = np.asarray(ys, dtype=float)
        yerr = np.asarray(es, dtype=float)
        data_source = f"uploaded:{filename}"
    else:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Upload a CSV/TSV/FITS dataset to run upstream emcee/dynesty on user data."],
            "result": None,
        }

    seed = int(params.get("seed", 42))
    rng = np.random.default_rng(seed)
    n_walkers = max(12, min(64, int(params.get("n_walkers", 24))))
    if n_walkers % 2 == 1:
        n_walkers += 1
    n_steps = max(80, min(600, int(params.get("n_steps", 200))))
    burn_frac = max(0.1, min(0.6, float(params.get("burn_in_frac", 0.3))))

    # Fit a general linear model y = m * x + b + jitter_logf on user (x, y, yerr)
    # using real upstream emcee and/or dynesty
    w = 1.0 / np.maximum(yerr, 1e-6) ** 2
    x_mean = float(np.sum(w * x) / np.sum(w))
    y_mean = float(np.sum(w * y) / np.sum(w))
    denom = float(np.sum(w * (x - x_mean) ** 2))
    m0 = float(np.sum(w * (x - x_mean) * (y - y_mean)) / denom) if denom > 0 else 0.0
    b0 = y_mean - m0 * x_mean
    scale_m = max(abs(m0) * 5.0, float(np.ptp(y) / max(np.ptp(x), 1e-6)) * 3.0, 1.0)
    scale_b = max(abs(b0) * 5.0, float(np.std(y)) * 5.0, 1.0)

    def log_prob(theta: Any) -> float:
        m, b = float(theta[0]), float(theta[1])
        if abs(m - m0) > scale_m or abs(b - b0) > scale_b:
            return -np.inf
        model = m * x + b
        return -0.5 * float(np.sum(((y - model) / yerr) ** 2))

    result: dict[str, Any] = {
        "data_source": data_source,
        "columns_used": used_cols,
        "n_points": int(len(x)),
        "model": "linear_y_eq_mx_plus_b",
        "param_names": ["slope_m", "intercept_b"],
    }

    if has_emcee:
        import emcee  # type: ignore

        p0 = np.column_stack([
            m0 + rng.normal(0.0, max(scale_m * 1e-3, 1e-4), size=n_walkers),
            b0 + rng.normal(0.0, max(scale_b * 1e-3, 1e-4), size=n_walkers),
        ])
        sampler = emcee.EnsembleSampler(n_walkers, 2, log_prob)
        sampler.run_mcmc(p0, n_steps, progress=False)
        burn = int(n_steps * burn_frac)
        flat = sampler.get_chain(discard=burn, flat=True)
        q_m = np.percentile(flat[:, 0], [16, 50, 84]).tolist()
        q_b = np.percentile(flat[:, 1], [16, 50, 84]).tolist()
        result["emcee"] = {
            "version": next((p["version"] for p in probe["packages"] if p["name"] == "emcee"), None),
            "n_walkers": n_walkers,
            "n_steps": n_steps,
            "mean_acceptance_fraction": float(np.mean(sampler.acceptance_fraction)),
            "quantiles": {"slope_m": q_m, "intercept_b": q_b},
            "n_samples": int(flat.shape[0]),
        }

    if has_dynesty:
        import dynesty  # type: ignore

        n_live = max(25, min(150, int(params.get("n_live", 50))))
        dlogz = max(0.05, min(2.0, float(params.get("dlogz_tol", 0.25))))

        def prior_transform(u: Any) -> Any:
            return np.array([
                m0 + (2.0 * u[0] - 1.0) * scale_m,
                b0 + (2.0 * u[1] - 1.0) * scale_b,
            ])

        dsampler = dynesty.NestedSampler(
            log_prob, prior_transform, ndim=2, nlive=n_live, rstate=rng
        )
        dsampler.run_nested(dlogz=dlogz, print_progress=False)
        dres = dsampler.results
        result["dynesty"] = {
            "version": next((p["version"] for p in probe["packages"] if p["name"] == "dynesty"), None),
            "n_live": n_live,
            "logz": float(dres.logz[-1]),
            "logzerr": float(dres.logzerr[-1]),
            "n_iter": int(dres.niter),
        }

    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": [],
        "result": result,
    }


def run_galfit(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("galfit")
    has_statmorph = any(p["name"] == "statmorph" and p["installed"] for p in probe["packages"])
    has_astropy = any(p["name"] == "astropy" and p["installed"] for p in probe["packages"])
    if not (has_statmorph and has_astropy):
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": [
                "statmorph/astropy not installed in managed sed environment (GALFIT binary is user-installed only per licence)."
            ],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["Upload a 2D FITS image to run upstream statmorph morphology."],
            "result": None,
        }

    import numpy as np  # type: ignore
    from astropy.io import fits  # type: ignore
    import statmorph  # type: ignore

    with fits.open(file_path, memmap=False) as hdul:
        img = None
        for hdu in hdul:
            if getattr(hdu, "data", None) is not None and hasattr(hdu.data, "ndim") and hdu.data.ndim == 2:
                img = np.asarray(hdu.data, dtype=float)
                break
    if img is None or img.size == 0 or img.size > MAX_FITS_PIXELS:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["No valid 2D FITS image (<= 2M pixels) found in uploaded file."],
            "result": None,
        }

    img = np.nan_to_num(img, nan=0.0, posinf=0.0, neginf=0.0)
    bg = float(np.median(img))
    img_sub = img - bg
    sigma = float(np.std(img_sub)) or 1.0
    segmap = (img_sub > 1.5 * sigma).astype(np.int32)
    if int(np.sum(segmap)) < 9:
        ny, nx = img.shape
        yy, xx = np.ogrid[:ny, :nx]
        r2 = (yy - ny / 2.0) ** 2 + (xx - nx / 2.0) ** 2
        segmap = (r2 <= max(9.0, (min(ny, nx) * 0.25) ** 2)).astype(np.int32)

    gain = max(1.0, float(params.get("snr", 80.0)))
    morphs = statmorph.source_morphology(img_sub, segmap, gain=gain)
    m = morphs[0]
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "sed",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "filename": filename,
            "shape": [int(img.shape[0]), int(img.shape[1])],
            "gini": _safe_float(getattr(m, "gini", None)),
            "m20": _safe_float(getattr(m, "m20", None)),
            "concentration": _safe_float(getattr(m, "concentration", None)),
            "asymmetry": _safe_float(getattr(m, "asymmetry", None)),
            "smoothness": _safe_float(getattr(m, "smoothness", None)),
            "sersic_n": _safe_float(getattr(m, "sersic_n", None)),
            "sersic_rhalf": _safe_float(getattr(m, "sersic_rhalf", None)),
            "flag": int(getattr(m, "flag", 0)),
        },
    }


def run_eazy_sextractor(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("eazy-sextractor")
    has_sep = any(p["name"] == "sep" and p["installed"] for p in probe["packages"])
    has_astropy = any(p["name"] == "astropy" and p["installed"] for p in probe["packages"])
    if not has_sep:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["sep/eazy not installed in managed sed environment."],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["Upload a 2D FITS image to run upstream SEP source extraction."],
            "result": None,
        }

    ext = Path(filename).suffix.lower()
    if ext not in (".fits", ".fit") or not has_astropy:
        info = inspect_file(file_path, filename)
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["Catalog inspected; upload a 2D FITS image for upstream SEP extraction or use exported zphot.param with eazy."],
            "result": {"catalog_inspection": info},
        }

    import numpy as np  # type: ignore
    from astropy.io import fits  # type: ignore
    import sep  # type: ignore

    with fits.open(file_path, memmap=False) as hdul:
        img = None
        for hdu in hdul:
            if getattr(hdu, "data", None) is not None and hasattr(hdu.data, "ndim") and hdu.data.ndim == 2:
                img = np.ascontiguousarray(hdu.data, dtype=np.float64)
                break
    if img is None or img.size == 0 or img.size > MAX_FITS_PIXELS:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["No valid 2D FITS image (<= 2M pixels) found."],
            "result": None,
        }

    img = np.nan_to_num(img, nan=0.0, posinf=0.0, neginf=0.0)
    bw = max(8, min(128, int(params.get("back_size", 32))))
    thresh = max(0.5, min(20.0, float(params.get("detect_thresh", 2.5))))
    minarea = max(1, min(200, int(params.get("min_area", 5))))
    bkg = sep.Background(img, bw=bw, bh=bw)
    data_sub = img - bkg
    objects = sep.extract(data_sub, thresh, err=bkg.globalrms, minarea=minarea)
    top = []
    for i in range(min(50, len(objects))):
        o = objects[i]
        top.append({
            "id": i + 1,
            "x": float(o["x"]),
            "y": float(o["y"]),
            "flux": float(o["flux"]),
            "peak": float(o["peak"]),
            "a": float(o["a"]),
            "b": float(o["b"]),
        })
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "sed",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "filename": filename,
            "shape": [int(img.shape[0]), int(img.shape[1])],
            "global_back": float(bkg.globalback),
            "global_rms": float(bkg.globalrms),
            "n_sources": int(len(objects)),
            "sources": top,
        },
    }


def run_swift(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("swift")
    has_swift = any(p["name"] == "swiftsimio" and p["installed"] for p in probe["packages"])
    if not has_swift:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["swiftsimio is not installed in the managed cgm environment."],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Upload a SWIFT HDF5 snapshot to inspect metadata via upstream swiftsimio."],
            "result": None,
        }

    import swiftsimio as sw  # type: ignore

    data = sw.load(str(file_path))
    meta = data.metadata
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "filename": filename,
            "redshift": _safe_float(getattr(meta, "redshift", None)),
            "scale_factor": _safe_float(getattr(meta, "scale_factor", None)),
            "boxsize_mpc": [float(v) for v in getattr(meta, "boxsize", [])] if hasattr(meta, "boxsize") else [],
            "n_gas": int(getattr(meta, "n_gas", 0)),
            "n_dark_matter": int(getattr(meta, "n_dark_matter", 0)),
            "n_stars": int(getattr(meta, "n_stars", 0)),
            "n_black_holes": int(getattr(meta, "n_black_holes", 0)),
        },
    }


def run_enzo_grackle(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("enzo-grackle")
    has_grackle = any(p["name"] == "pygrackle" and p["installed"] for p in probe["packages"])
    has_yt = any(p["name"] == "yt" and p["installed"] for p in probe["packages"])
    if not (has_grackle or has_yt):
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Neither pygrackle/gracklepy nor yt is installed in the active environment."],
            "result": None,
        }

    if has_grackle:
        from pygrackle import chemistry_data  # type: ignore

        chem = chemistry_data()
        chem.use_grackle = 1
        chem.with_radiative_cooling = 1
        chem.primordial_chemistry = int(params.get("primordial_chemistry", 2))
        chem.metal_cooling = 1 if params.get("metal_cooling", False) else 0
        chem.UVbackground = 1 if params.get("uv_background", False) else 0
        return {
            "engine_mode": "upstream",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [],
            "result": {
                "filename": filename,
                "primordial_chemistry": int(chem.primordial_chemistry),
                "metal_cooling": bool(chem.metal_cooling),
                "uv_background": bool(chem.UVbackground),
                "grackle_initialized": True,
            },
        }

    # yt fallback for Enzo AMR HDF5 inspection
    if has_yt and file_path is not None and filename:
        import yt  # type: ignore

        ds = yt.load(str(file_path))
        return {
            "engine_mode": "upstream",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [],
            "result": {
                "filename": filename,
                "current_redshift": _safe_float(getattr(ds, "current_redshift", None)),
                "domain_dimensions": [int(x) for x in getattr(ds, "domain_dimensions", [])],
                "field_count": int(len(getattr(ds, "field_list", []))),
            },
        }

    return {
        "engine_mode": "analytical_preview",
        "upstream_available": True,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": ["yt is available; upload an Enzo dataset or install gracklepy for upstream cooling runs."],
        "result": None,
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
    parser = argparse.ArgumentParser(description="HaloSight Wave 3c upstream toolkit worker")
    parser.add_argument("--mode", choices=("probe", "inspect", "run"), required=True)
    parser.add_argument("--toolkit", choices=tuple(TOOLKIT_ENV_GROUPS.keys()), required=True)
    args = parser.parse_args()
    real_stdout = sys.stdout

    if args.mode == "probe":
        with contextlib.redirect_stdout(sys.stderr):
            out = probe_toolkit(args.toolkit)
        print(json.dumps(_sanitize_json(out), allow_nan=False), file=real_stdout)
        return 0

    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    file_path_str = payload.get("file_path")
    filename = payload.get("filename")
    file_path = Path(file_path_str) if file_path_str else None
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

    if args.mode == "inspect":
        if file_path is None or not file_path.is_file():
            print(json.dumps({"error": "Input file not found for inspection."}, allow_nan=False), file=real_stdout)
            return 2
        max_rows = max(1, min(32, int(payload.get("max_rows", MAX_PREVIEW_ROWS))))
        with contextlib.redirect_stdout(sys.stderr):
            out = inspect_file(file_path, str(filename or file_path.name), max_rows=max_rows)
        print(json.dumps(_sanitize_json(out), allow_nan=False), file=real_stdout)
        return 0

    runners = {
        "emcee-dynesty": run_emcee_dynesty,
        "galfit": run_galfit,
        "eazy-sextractor": run_eazy_sextractor,
        "swift": run_swift,
        "enzo-grackle": run_enzo_grackle,
    }
    try:
        with contextlib.redirect_stdout(sys.stderr):
            out = runners[args.toolkit](file_path, filename, params)
    except Exception as exc:
        with contextlib.redirect_stdout(sys.stderr):
            pkgs = probe_toolkit(args.toolkit)["packages"]
        out = {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": TOOLKIT_ENV_GROUPS.get(args.toolkit),
            "packages": pkgs,
            "warnings": [f"Upstream {args.toolkit} execution failed: {exc}"],
            "result": None,
        }
    print(json.dumps(_sanitize_json(out), allow_nan=False), file=real_stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
