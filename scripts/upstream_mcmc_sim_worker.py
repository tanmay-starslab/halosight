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
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any

MAX_PREVIEW_ROWS = 8
MAX_FIT_POINTS = 4096
MAX_FITS_PIXELS = 2_000_000
_MAX_STDIN_CHARS = 64 * 1024 * 1024
_MAX_TEXT_READ_BYTES = 16 * 1024 * 1024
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


def _is_within(child: Path, root: Path) -> bool:
    try:
        return child.is_relative_to(root)
    except AttributeError:
        try:
            child.relative_to(root)
            return True
        except ValueError:
            return False


def _enforce_data_roots(path: Path, label: str) -> None:
    """If CGS_DATA_ROOTS is configured, require a resolved path to stay inside it."""
    env_roots = os.environ.get("CGS_DATA_ROOTS", "").strip()
    if not env_roots:
        return
    roots: list[Path] = []
    for entry in env_roots.split(os.pathsep):
        entry = entry.strip()
        if not entry or "\x00" in entry:
            continue
        try:
            rc = Path(os.path.expanduser(entry)).resolve(strict=True)
            if rc.is_dir():
                roots.append(rc)
        except OSError:
            continue
    if not roots:
        raise ValueError(f"Invalid {label}: no valid CGS_DATA_ROOTS directories configured")
    canonical = path.resolve(strict=False)
    if not any(_is_within(canonical, root) for root in roots):
        raise ValueError(f"Invalid {label}: '{path.name}' is outside allowed data roots")


def _validate_file_path(raw_path: Any, *, allow_dir: bool = False) -> Path | None:
    if raw_path is None or raw_path == "":
        return None
    if not isinstance(raw_path, str):
        raise ValueError("Parameter 'file_path' must be a string path")
    trimmed = raw_path.strip()
    if not trimmed:
        return None
    if "\x00" in trimmed:
        raise ValueError("Invalid 'file_path': contains NUL byte")
    if trimmed.startswith("-"):
        raise ValueError("Invalid 'file_path': leading '-' is not permitted")
    p = Path(trimmed)
    if ".." in p.parts:
        raise ValueError("Invalid 'file_path': path traversal ('..') is not permitted")
    _enforce_data_roots(p, "file_path")
    if not allow_dir and p.is_dir():
        raise ValueError("Invalid 'file_path': directory path is not permitted")
    return p


def _validate_filename(raw_name: Any) -> str | None:
    if raw_name is None:
        return None
    if not isinstance(raw_name, str):
        raise ValueError("Parameter 'filename' must be a string")
    if _CTRL_CHARS_RE.search(raw_name):
        raise ValueError("Invalid 'filename': contains control characters")
    if ".." in Path(raw_name).parts:
        raise ValueError("Invalid 'filename': path traversal ('..') is not permitted")
    return raw_name


def _read_text_bounded(path: Path, max_bytes: int = _MAX_TEXT_READ_BYTES) -> str:
    """Read at most `max_bytes` from a text file to avoid unbounded RAM use."""
    with path.open("rb") as fh:
        data = fh.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError(f"Text file '{path.name}' exceeds {max_bytes} byte limit")
    return data.decode("utf-8", errors="replace")


def _param_float(
    params: dict[str, Any],
    key: str,
    default: float,
    lo: float,
    hi: float,
    *,
    none_default: float | None = None,
) -> float:
    if key not in params:
        return max(lo, min(hi, default))
    raw = params[key]
    if raw is None:
        fallback = default if none_default is None else none_default
        return max(lo, min(hi, fallback))
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a finite number, not bool")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"Parameter '{key}' must be finite")
    return max(lo, min(hi, val))


def _param_int(
    params: dict[str, Any],
    key: str,
    default: int,
    lo: int,
    hi: int,
    *,
    none_default: int | None = None,
) -> int:
    if key not in params:
        return max(lo, min(hi, default))
    raw = params[key]
    if raw is None:
        fallback = default if none_default is None else none_default
        return max(lo, min(hi, fallback))
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be an integer, not bool")
    if isinstance(raw, int):
        val = raw
    elif isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"Parameter '{key}' must be a finite integer")
        val = int(raw)
    elif isinstance(raw, str):
        try:
            val = int(raw.strip())
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be an integer") from exc
    else:
        raise ValueError(f"Parameter '{key}' must be an integer")
    return max(lo, min(hi, val))


def _param_bool(params: dict[str, Any], key: str, default: bool) -> bool:
    if key not in params or params[key] is None:
        return default
    raw = params[key]
    if not isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a boolean")
    return raw

TOOLKIT_ENV_GROUPS: dict[str, str | None] = {
    "emcee-dynesty": "cgm",
    "galfit": "sed",
    "eazy-sextractor": "sed",
    "swift": "cgm",
    "enzo-grackle": "cgm",
    "gizmo-fire": "cgm",
    "arepo-sublink": "cgm",
    "ramses": "cgm",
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
        ("gracklepy", "gracklepy"),
        ("pygrackle", "pygrackle"),
        ("yt", "yt"),
        ("h5py", "h5py"),
    ],
    "gizmo-fire": [
        ("gizmo_analysis", "gizmo-analysis"),
        ("halo_analysis", "halo-analysis"),
        ("firestudio", "firestudio"),
        ("h5py", "h5py"),
    ],
    "arepo-sublink": [
        ("illustris_python", "illustris-python"),
        ("h5py", "h5py"),
    ],
    "ramses": [
        ("osyris", "osyris"),
        ("yt", "yt"),
    ],
}


def _safe_float(val: Any) -> float | None:
    if isinstance(val, bool):
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _read_file_head(path: Path, n_bytes: int) -> bytes:
    """Read at most `n_bytes` from `path` without loading multi-GB snapshots into RAM."""
    with path.open("rb") as fh:
        return fh.read(n_bytes)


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
        has_statmorph = any(p["installed"] and p["name"] == "statmorph" for p in pkgs)
        has_astropy = any(p["installed"] and p["name"] == "astropy" for p in pkgs)
        avail = has_statmorph and has_astropy
    elif toolkit == "eazy-sextractor":
        avail = any(p["installed"] and p["name"] in ("eazy", "sep") for p in pkgs)
    elif toolkit == "swift":
        avail = any(p["installed"] and p["name"] in ("swiftsimio", "h5py") for p in pkgs)
    elif toolkit == "enzo-grackle":
        avail = any(p["installed"] and p["name"] in ("gracklepy", "pygrackle", "yt") for p in pkgs)
    elif toolkit == "gizmo-fire":
        avail = any(p["installed"] and p["name"] == "gizmo_analysis" for p in pkgs)
    elif toolkit == "arepo-sublink":
        avail = any(p["installed"] and p["name"] == "illustris_python" for p in pkgs)
    elif toolkit == "ramses":
        avail = any(p["installed"] and p["name"] in ("osyris", "yt") for p in pkgs)
    else:
        avail = False
    return {
        "toolkit": toolkit,
        "env_group": TOOLKIT_ENV_GROUPS.get(toolkit),
        "packages": pkgs,
        "upstream_available": avail,
    }


def _inspect_tabular_text(path: Path, max_rows: int) -> dict[str, Any]:
    raw = _read_text_bounded(path)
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
    raw = _read_file_head(path, 28800)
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

    head = _read_file_head(path, 8)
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


def _inspect_enzo_param(path: Path, max_rows: int) -> dict[str, Any]:
    raw = _read_text_bounded(path)
    header_cards: dict[str, str] = {}
    warnings: list[str] = []
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        # Strip C/C++ style // inline comments and trailing # comments
        no_comment = stripped.split("//", 1)[0].split("#", 1)[0].strip()
        if "=" not in no_comment:
            continue
        key, val = no_comment.split("=", 1)
        key = key.strip()
        val = val.strip()
        if not key:
            continue
        header_cards[key] = val

    if "LW_background_J21" in header_cards and "LWbackground_intensity" not in header_cards:
        header_cards["LWbackground_intensity"] = header_cards["LW_background_J21"]
        warnings.append(
            "Converted legacy LW_background_J21 parameter to canonical Enzo/Grackle key LWbackground_intensity."
        )

    preview_rows = [
        {"parameter": k, "value": v}
        for k, v in list(header_cards.items())[:max_rows]
    ]
    if not header_cards:
        warnings.append("No key = value Enzo/Grackle parameters found in .param file.")

    return {
        "format": "enzo_param",
        "columns": ["parameter", "value"],
        "row_count": len(header_cards),
        "header_cards": header_cards,
        "preview_rows": preview_rows,
        "warnings": warnings,
    }


def inspect_file(path: Path, filename: str, max_rows: int = MAX_PREVIEW_ROWS) -> dict[str, Any]:
    ext = Path(filename).suffix.lower()
    size = path.stat().st_size
    if ext in (".fits", ".fit"):
        info = _inspect_fits(path, max_rows)
    elif ext in (".hdf5", ".h5"):
        info = _inspect_hdf5(path)
    elif ext == ".param":
        info = _inspect_enzo_param(path, max_rows)
    elif ext == ".json":
        obj = json.loads(_read_text_bounded(path))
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


def _tokenize_col(name: str) -> list[str]:
    return [tok for tok in re.split(r"[^a-z0-9]+", name.lower()) if tok]


def _pick_xy_columns(cols: list[str]) -> tuple[str | None, str | None, str | None]:
    """Select (x, y, yerr) columns using exact/token-boundary matches before multi-char
    substrings, never reusing an already-picked column index."""
    if not cols:
        return None, None, None
    lower = [c.lower().strip() for c in cols]
    tokens = [_tokenize_col(c) for c in cols]
    used: set[int] = set()

    def pick(candidates: tuple[str, ...], fallback_idx: int | None) -> str | None:
        # Tier 1: exact column name match
        for cand in candidates:
            for i, name in enumerate(lower):
                if i not in used and name == cand:
                    used.add(i)
                    return cols[i]
        # Tier 2: token-boundary match (e.g. "v" in "v_circ", "err" in "flux_err")
        for cand in candidates:
            for i, toks in enumerate(tokens):
                if i not in used and cand in toks:
                    used.add(i)
                    return cols[i]
        # Tier 3: multi-character substring match only (never single-letter substrings)
        for cand in candidates:
            if len(cand) < 3:
                continue
            for i, name in enumerate(lower):
                if i not in used and cand in name:
                    used.add(i)
                    return cols[i]
        if fallback_idx is not None:
            if fallback_idx < len(cols) and fallback_idx not in used:
                used.add(fallback_idx)
                return cols[fallback_idx]
            for i in range(len(cols)):
                if i not in used:
                    used.add(i)
                    return cols[i]
        return None

    x_col = pick(
        ("x", "time", "t", "phase", "radius", "r", "kpc", "wavelength", "wave", "lambda", "lam", "mag", "m_r", "logm"),
        0,
    )
    y_col = pick(
        ("y", "rv", "v_circ", "vcirc", "vel", "v", "flux", "phi", "log_phi", "val"),
        1,
    )
    e_col = pick(
        ("yerr", "y_err", "err", "sigma", "unc", "e_y", "e_flux", "e_rv", "e_v"),
        2 if len(cols) >= 3 else None,
    )
    return x_col, y_col, e_col


def _build_xy_vectors(
    xs_raw: list[Any], ys_raw: list[Any], es_raw: list[Any] | None
) -> tuple[list[float], list[float], list[float]]:
    out_x: list[float] = []
    out_y: list[float] = []
    out_e: list[float] = []
    n = min(len(xs_raw), len(ys_raw), MAX_FIT_POINTS)
    for idx in range(n):
        x = _safe_float(xs_raw[idx])
        y = _safe_float(ys_raw[idx])
        e = _safe_float(es_raw[idx]) if (es_raw is not None and idx < len(es_raw)) else None
        if x is not None and y is not None:
            out_x.append(x)
            out_y.append(y)
            out_e.append(abs(e) if (e is not None and abs(e) > 0) else max(0.05 * abs(y), 1e-3))
    return out_x, out_y, out_e


def _load_xy_table(path: Path, filename: str) -> tuple[list[float], list[float], list[float], list[str]]:
    """Load (x, y, yerr) numeric vectors from CSV/TSV/ASCII/ECSV/FITS/HDF5/JSON."""
    ext = Path(filename).suffix.lower()

    if ext in (".fits", ".fit") and importlib.util.find_spec("astropy") is not None:
        from astropy.io import fits  # type: ignore

        with fits.open(path, memmap=False) as hdul:
            for hdu in hdul:
                if getattr(hdu, "data", None) is not None and hasattr(hdu, "columns") and hdu.columns is not None:
                    cols = [c.name for c in hdu.columns]
                    if len(cols) >= 2:
                        x_col, y_col, e_col = _pick_xy_columns(cols)
                        if x_col and y_col:
                            xs_raw = list(hdu.data[x_col][:MAX_FIT_POINTS])
                            ys_raw = list(hdu.data[y_col][:MAX_FIT_POINTS])
                            es_raw = list(hdu.data[e_col][:MAX_FIT_POINTS]) if e_col else None
                            out_x, out_y, out_e = _build_xy_vectors(xs_raw, ys_raw, es_raw)
                            used = [c for c in (x_col, y_col, e_col) if c]
                            return out_x, out_y, out_e, used
        return [], [], [], []

    if ext in (".hdf5", ".h5"):
        if importlib.util.find_spec("h5py") is None:
            return [], [], [], []
        try:
            import h5py  # type: ignore

            with h5py.File(path, "r") as f:
                containers: list[Any] = [f]
                for key in list(f.keys())[:32]:
                    obj = f[key]
                    if isinstance(obj, h5py.Group):
                        containers.append(obj)
                for container in containers:
                    ds_1d: dict[str, Any] = {}
                    for key in list(container.keys())[:64]:
                        item = container[key]
                        if (
                            isinstance(item, h5py.Dataset)
                            and len(item.shape) == 1
                            and item.shape[0] >= 4
                            and item.dtype.kind in ("i", "u", "f")
                        ):
                            ds_1d[str(key)] = item
                    if len(ds_1d) >= 2:
                        cols = list(ds_1d.keys())
                        x_col, y_col, e_col = _pick_xy_columns(cols)
                        if x_col and y_col:
                            xs_raw = ds_1d[x_col][:MAX_FIT_POINTS].tolist()
                            ys_raw = ds_1d[y_col][:MAX_FIT_POINTS].tolist()
                            es_raw = ds_1d[e_col][:MAX_FIT_POINTS].tolist() if e_col else None
                            out_x, out_y, out_e = _build_xy_vectors(xs_raw, ys_raw, es_raw)
                            used = [c for c in (x_col, y_col, e_col) if c]
                            return out_x, out_y, out_e, used
        except Exception:
            return [], [], [], []
        return [], [], [], []

    if ext == ".json":
        try:
            obj = json.loads(_read_text_bounded(path))
        except Exception:
            return [], [], [], []
        if isinstance(obj, dict):
            vec_cols = [
                k for k, v in obj.items()
                if isinstance(v, list) and len(v) >= 4
            ]
            if len(vec_cols) >= 2:
                x_col, y_col, e_col = _pick_xy_columns(vec_cols)
                if x_col and y_col:
                    out_x, out_y, out_e = _build_xy_vectors(
                        obj[x_col], obj[y_col], obj[e_col] if e_col else None
                    )
                    used = [c for c in (x_col, y_col, e_col) if c]
                    return out_x, out_y, out_e, used
        elif isinstance(obj, list) and len(obj) >= 4:
            if isinstance(obj[0], dict):
                cols = list(obj[0].keys())
                if len(cols) >= 2:
                    x_col, y_col, e_col = _pick_xy_columns(cols)
                    if x_col and y_col:
                        xs_raw = [r.get(x_col) for r in obj[:MAX_FIT_POINTS] if isinstance(r, dict)]
                        ys_raw = [r.get(y_col) for r in obj[:MAX_FIT_POINTS] if isinstance(r, dict)]
                        es_raw = (
                            [r.get(e_col) for r in obj[:MAX_FIT_POINTS] if isinstance(r, dict)]
                            if e_col
                            else None
                        )
                        out_x, out_y, out_e = _build_xy_vectors(xs_raw, ys_raw, es_raw)
                        used = [c for c in (x_col, y_col, e_col) if c]
                        return out_x, out_y, out_e, used
            elif isinstance(obj[0], (list, tuple)) and len(obj[0]) >= 2:
                xs_raw = [r[0] for r in obj[:MAX_FIT_POINTS] if isinstance(r, (list, tuple)) and len(r) >= 2]
                ys_raw = [r[1] for r in obj[:MAX_FIT_POINTS] if isinstance(r, (list, tuple)) and len(r) >= 2]
                has_e = all(isinstance(r, (list, tuple)) and len(r) >= 3 for r in obj[:min(len(obj), 8)])
                es_raw = (
                    [r[2] for r in obj[:MAX_FIT_POINTS] if isinstance(r, (list, tuple)) and len(r) >= 3]
                    if has_e
                    else None
                )
                out_x, out_y, out_e = _build_xy_vectors(xs_raw, ys_raw, es_raw)
                used = ["col_0", "col_1", "col_2"] if has_e else ["col_0", "col_1"]
                return out_x, out_y, out_e, used
        return [], [], [], []

    info = _inspect_tabular_text(path, max_rows=MAX_FIT_POINTS)
    cols = info["columns"]
    rows = info["preview_rows"]
    if len(cols) < 2 or not rows:
        return [], [], [], cols

    x_col, y_col, e_col = _pick_xy_columns(cols)
    if not x_col or not y_col:
        return [], [], [], cols

    xs_raw = [r.get(x_col) for r in rows]
    ys_raw = [r.get(y_col) for r in rows]
    es_raw = [r.get(e_col) for r in rows] if e_col else None
    out_x, out_y, out_e = _build_xy_vectors(xs_raw, ys_raw, es_raw)
    used = [c for c in (x_col, y_col, e_col) if c]
    return out_x, out_y, out_e, used


_ASTRO_MODEL_SPECS: dict[str, dict[str, Any]] = {
    "exoplanet_rv": {
        "param_names": ["k_amp", "period_d", "phase_rad"],
        "param_symbols": ["K", "P", "phi0"],
        "param_units": ["m/s", "d", "rad"],
        "bounds": [(10.0, 140.0), (3.4, 5.2), (0.1, 2.6)],
        "truth": [56.5, 4.23, 1.15],
        "x_range": (0.2, 16.5),
        "base_sigma": 9.5,
        "default_n_data": 24,
        "columns": ["time_d", "rv_ms", "rv_err_ms"],
    },
    "galaxy_rotation": {
        "param_names": ["log10_m200", "c200", "v_disk"],
        "param_symbols": ["log M200", "c200", "v_disk"],
        "param_units": ["Msun", "", "km/s"],
        "bounds": [(10.8, 12.8), (4.5, 18.5), (60.0, 210.0)],
        "truth": [11.85, 10.5, 135.0],
        "x_range": (1.0, 28.0),
        "base_sigma": 11.5,
        "default_n_data": 22,
        "columns": ["r_kpc", "v_circ_kms", "v_err_kms"],
    },
    "schechter_lf": {
        "param_names": ["log10_phi_star", "m_star", "alpha"],
        "param_symbols": ["log phi*", "M*", "alpha"],
        "param_units": ["Mpc^-3", "mag", ""],
        "bounds": [(-3.5, -1.6), (-22.0, -19.8), (-1.75, -0.65)],
        "truth": [-2.55, -20.85, -1.25],
        "x_range": (-22.6, -17.2),
        "base_sigma": 0.16,
        "default_n_data": 20,
        "columns": ["M_r_mag", "log10_phi", "log10_phi_err"],
    },
    "powerlaw_sed": {
        "param_names": ["alpha_pl", "t_dust_k", "log10_a_dust"],
        "param_symbols": ["alpha_PL", "T_dust", "log A_dust"],
        "param_units": ["", "K", ""],
        "bounds": [(-2.0, 0.2), (18.0, 58.0), (-0.8, 1.6)],
        "truth": [-0.85, 34.0, 0.45],
        "x_range": (-0.5, 2.5),
        "base_sigma": 0.14,
        "default_n_data": 24,
        "columns": ["log10_lambda_um", "log10_nuFnu", "log10_nuFnu_err"],
    },
}


def _normalize_astro_model(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    key = raw.strip().lower().replace("-", "_")
    aliases = {
        "exoplanet_rv": "exoplanet_rv",
        "rv": "exoplanet_rv",
        "kepler": "exoplanet_rv",
        "galaxy_rotation": "galaxy_rotation",
        "rotation_curve": "galaxy_rotation",
        "nfw_rotation": "galaxy_rotation",
        "schechter_lf": "schechter_lf",
        "schechter": "schechter_lf",
        "luminosity_function": "schechter_lf",
        "powerlaw_sed": "powerlaw_sed",
        "sed": "powerlaw_sed",
        "power_law_sed": "powerlaw_sed",
    }
    return aliases.get(key)


def _eval_astro_model(model: str, x: Any, theta: Any) -> Any:
    import numpy as np  # type: ignore

    if model == "exoplanet_rv":
        k_amp, period, phase = float(theta[0]), max(float(theta[1]), 0.2), float(theta[2])
        return k_amp * np.sin(2.0 * np.pi * x / period + phase)
    if model == "galaxy_rotation":
        r_kpc = np.maximum(x, 0.2)
        m200 = 10.0 ** float(theta[0])
        c200 = max(float(theta[1]), 1.0)
        v_disk = max(float(theta[2]), 0.0)
        g_const = 4.30091727003628e-6
        rho_crit = 125.9219022645529
        r200 = max((3.0 * m200 / (4.0 * np.pi * 200.0 * rho_crit)) ** (1.0 / 3.0), 1.0)
        u = np.maximum(r_kpc / r200, 1e-4)
        cu = c200 * u
        f_c = max(math.log(1.0 + c200) - c200 / (1.0 + c200), 1e-9)
        f_cu = np.log1p(cu) - cu / (1.0 + cu)
        v_nfw_sq = np.maximum((g_const * m200 / r_kpc) * (f_cu / f_c), 0.0)
        y = r_kpc / 3.2
        s = np.sqrt(1.0 + 0.55 * y * y)
        disk_shape = (y / (s * np.sqrt(s))) * 1.48
        return np.sqrt(v_nfw_sq + (v_disk * disk_shape) ** 2)
    if model == "schechter_lf":
        log_phi_star, m_star, alpha = float(theta[0]), float(theta[1]), float(theta[2])
        dm = 0.4 * (m_star - x)
        l_ratio = np.power(10.0, np.clip(dm, -6.0, 2.5))
        return math.log10(0.4 * math.log(10.0)) + log_phi_star + dm * (alpha + 1.0) - l_ratio / math.log(10.0)
    if model == "powerlaw_sed":
        alpha_pl = float(theta[0])
        t_dust = max(float(theta[1]), 5.0)
        log_a_dust = float(theta[2])
        lam_um = np.power(10.0, x)
        pl = 1.2 * np.power(lam_um, alpha_pl)
        exponent = np.clip(14387.76877 / (lam_um * t_dust), 1e-3, 180.0)
        bb = np.power(100.0 / lam_um, 4.8) / np.maximum(np.expm1(exponent), 1e-30)
        dust = (10.0 ** log_a_dust) * 0.85 * bb
        return np.log10(np.maximum(pl + dust, 1e-12))
    raise ValueError(f"Unknown astrophysical model: {model}")


def _weighted_quantiles_16_50_84(samples_1d: Any, weights: Any) -> list[float]:
    import numpy as np  # type: ignore

    order = np.argsort(samples_1d)
    vals = samples_1d[order]
    w = np.maximum(weights[order], 0.0)
    total = float(np.sum(w))
    if total <= 0.0 or not math.isfinite(total):
        return np.percentile(samples_1d, [16, 50, 84]).tolist()
    cdf = np.cumsum(w) / total
    return [float(np.interp(q, cdf, vals)) for q in (0.16, 0.50, 0.84)]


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

    seed = _param_int(params, "seed", 42, 0, 2**32 - 1)
    rng = np.random.default_rng(seed)
    n_walkers = _param_int(params, "n_walkers", 24, 12, 64)
    if n_walkers % 2 == 1:
        n_walkers += 1
    n_steps = _param_int(params, "n_steps", 200, 80, 600)
    burn_frac = _param_float(params, "burn_in_frac", 0.3, 0.1, 0.6)
    stretch_a = _param_float(params, "stretch_a", 2.0, 1.1, 4.0)
    dynamic_nested = _param_bool(params, "dynamic_nested", False)

    requested_model = _normalize_astro_model(params.get("model") or params.get("preset"))

    if file_path is not None and filename:
        xs, ys, es, used_cols = _load_xy_table(file_path, filename)
        if len(xs) < 4:
            ext = Path(filename).suffix.lower()
            hint = ""
            if ext in (".hdf5", ".h5"):
                hint = " Ensure the HDF5 file contains at least two matching 1D numeric datasets (and h5py is installed)."
            elif ext == ".json":
                hint = " Ensure the JSON file is a dict of numeric arrays or list of numeric rows."
            return {
                "engine_mode": "analytical_preview",
                "upstream_available": True,
                "env_group": "cgm",
                "packages": probe["packages"],
                "warnings": [
                    f"Uploaded file '{filename}' has fewer than 4 valid numeric (x, y) rows.{hint}"
                ],
                "result": None,
            }
        x = np.asarray(xs, dtype=float)
        y = np.asarray(ys, dtype=float)
        yerr = np.asarray(es, dtype=float)
        data_source = f"uploaded:{filename}"
        active_model = requested_model if requested_model is not None else "linear_y_eq_mx_plus_b"
    else:
        active_model = requested_model or "exoplanet_rv"
        spec = _ASTRO_MODEL_SPECS[active_model]
        n_data = _param_int(params, "n_data", spec["default_n_data"], 8, 120)
        noise_scale = _param_float(params, "noise_scale", 1.0, 0.1, 5.0)
        x_min, x_max = spec["x_range"]
        x = np.linspace(x_min, x_max, n_data)
        y_true = _eval_astro_model(active_model, x, spec["truth"])
        yerr = np.maximum(spec["base_sigma"] * noise_scale * (0.85 + 0.30 * rng.uniform(size=n_data)), 1e-4)
        y = y_true + yerr * rng.normal(size=n_data)
        used_cols = list(spec["columns"])
        data_source = f"preset:{active_model}"

    # Gaussian log-normalization term (required for unbiased dynesty logZ evidence)
    log_norm_sum = -0.5 * float(np.sum(np.log(2.0 * np.pi * yerr ** 2)))

    if active_model in _ASTRO_MODEL_SPECS:
        spec = _ASTRO_MODEL_SPECS[active_model]
        param_names: list[str] = list(spec["param_names"])
        param_symbols: list[str] = list(spec["param_symbols"])
        param_units: list[str] = list(spec["param_units"])
        bounds: list[tuple[float, float]] = list(spec["bounds"])
        ndim = len(param_names)
        center = np.asarray(spec["truth"], dtype=float)
        half_span = np.asarray([(hi - lo) * 0.5 for lo, hi in bounds], dtype=float)

        def eval_model_vec(theta: Any) -> Any:
            return _eval_astro_model(active_model, x, theta)
    else:
        param_names = ["slope_m", "intercept_b"]
        param_symbols = ["m", "b"]
        param_units = ["", ""]
        w = 1.0 / np.maximum(yerr, 1e-6) ** 2
        x_mean = float(np.sum(w * x) / np.sum(w))
        y_mean = float(np.sum(w * y) / np.sum(w))
        denom = float(np.sum(w * (x - x_mean) ** 2))
        m0 = float(np.sum(w * (x - x_mean) * (y - y_mean)) / denom) if denom > 0 else 0.0
        b0 = y_mean - m0 * x_mean
        scale_m = max(abs(m0) * 5.0, float(np.ptp(y) / max(np.ptp(x), 1e-6)) * 3.0, 1.0)
        scale_b = max(abs(b0) * 5.0, float(np.std(y)) * 5.0, 1.0)
        bounds = [(m0 - scale_m, m0 + scale_m), (b0 - scale_b, b0 + scale_b)]
        ndim = 2
        center = np.asarray([m0, b0], dtype=float)
        half_span = np.asarray([scale_m, scale_b], dtype=float)

        def eval_model_vec(theta: Any) -> Any:
            return float(theta[0]) * x + float(theta[1])

    def log_likelihood(theta: Any) -> float:
        model_y = eval_model_vec(theta)
        if not np.all(np.isfinite(model_y)):
            return -np.inf
        chi2 = float(np.sum(((y - model_y) / yerr) ** 2))
        return log_norm_sum - 0.5 * chi2

    def log_prob(theta: Any) -> float:
        for i, (lo, hi) in enumerate(bounds):
            val = float(theta[i])
            if not math.isfinite(val) or val < lo or val > hi:
                return -np.inf
        return log_likelihood(theta)

    result: dict[str, Any] = {
        "data_source": data_source,
        "columns_used": used_cols,
        "n_points": int(len(x)),
        "model": active_model,
        "param_names": param_names,
        "param_symbols": param_symbols,
        "param_units": param_units,
    }

    best_theta = center.copy()

    if has_emcee:
        import emcee  # type: ignore

        p0 = np.empty((n_walkers, ndim), dtype=float)
        for d, (lo, hi) in enumerate(bounds):
            jitter = max(half_span[d] * 1e-2, 1e-4)
            p0[:, d] = np.clip(center[d] + rng.normal(0.0, jitter, size=n_walkers), lo + 1e-6, hi - 1e-6)
        sampler = emcee.EnsembleSampler(
            n_walkers,
            ndim,
            log_prob,
            moves=emcee.moves.StretchMove(a=stretch_a),
        )
        sampler.run_mcmc(p0, n_steps, progress=False)
        burn = int(n_steps * burn_frac)
        flat = sampler.get_chain(discard=burn, flat=True)
        quantiles = {
            pname: np.percentile(flat[:, idx], [16, 50, 84]).tolist()
            for idx, pname in enumerate(param_names)
        }
        best_theta = np.asarray([quantiles[pname][1] for pname in param_names], dtype=float)
        result["emcee"] = {
            "version": next((p["version"] for p in probe["packages"] if p["name"] == "emcee"), None),
            "n_walkers": n_walkers,
            "n_steps": n_steps,
            "stretch_a": stretch_a,
            "mean_acceptance_fraction": float(np.mean(sampler.acceptance_fraction)),
            "quantiles": quantiles,
            "n_samples": int(flat.shape[0]),
        }

    if has_dynesty:
        import dynesty  # type: ignore

        n_live = _param_int(params, "n_live", 50, 25, 150)
        dlogz = _param_float(params, "dlogz_tol", 0.25, 0.05, 2.0)

        def prior_transform(u: Any) -> Any:
            return np.array([lo + u[i] * (hi - lo) for i, (lo, hi) in enumerate(bounds)], dtype=float)

        if dynamic_nested:
            dsampler = dynesty.DynamicNestedSampler(
                log_likelihood, prior_transform, ndim=ndim, rstate=rng
            )
            dsampler.run_nested(nlive_init=n_live, dlogz_init=dlogz, print_progress=False)
        else:
            dsampler = dynesty.NestedSampler(
                log_likelihood, prior_transform, ndim=ndim, nlive=n_live, rstate=rng
            )
            dsampler.run_nested(dlogz=dlogz, print_progress=False)
        dres = dsampler.results
        try:
            weights = dres.importance_weights()
        except Exception:
            weights = np.exp(dres.logwt - dres.logz[-1])
        d_quantiles = {
            pname: _weighted_quantiles_16_50_84(dres.samples[:, idx], weights)
            for idx, pname in enumerate(param_names)
        }
        if not has_emcee:
            best_theta = np.asarray([d_quantiles[pname][1] for pname in param_names], dtype=float)
        result["dynesty"] = {
            "version": next((p["version"] for p in probe["packages"] if p["name"] == "dynesty"), None),
            "n_live": n_live,
            "dynamic_nested": dynamic_nested,
            "logz": float(dres.logz[-1]),
            "logzerr": float(dres.logzerr[-1]),
            "n_iter": int(dres.niter),
            "quantiles": d_quantiles,
        }

    # Compute reduced chi-squared and predictive curve from upstream median parameters
    y_pred_data = eval_model_vec(best_theta)
    dof = max(1, int(len(x)) - ndim)
    reduced_chi2 = float(np.sum(((y - y_pred_data) / yerr) ** 2)) / float(dof)
    result["reduced_chi2"] = reduced_chi2

    # Compact data & predictive series for UI model-fit plotting
    stride = max(1, len(x) // 200)
    result["data"] = [
        {"x": float(x[i]), "y_obs": float(y[i]), "y_err": float(yerr[i])}
        for i in range(0, len(x), stride)
    ]
    x_grid = np.linspace(float(np.min(x)), float(np.max(x)), 64)
    if active_model in _ASTRO_MODEL_SPECS:
        y_grid = _eval_astro_model(active_model, x_grid, best_theta)
    else:
        y_grid = float(best_theta[0]) * x_grid + float(best_theta[1])
    result["predictive"] = [
        {"x": float(x_grid[i]), "y_median": float(y_grid[i])}
        for i in range(len(x_grid))
    ]

    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": [],
        "result": result,
    }


def _load_2d_ascii_grid(path: Path) -> Any | None:
    """Attempt to parse a rectangular 2D numeric grid from CSV/TSV/TXT/DAT/ECSV."""
    import numpy as np  # type: ignore

    raw = _read_text_bounded(path)
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if not lines:
        return None

    def _parse_row(line: str) -> list[float] | None:
        if "\t" in line:
            parts = [p.strip() for p in line.split("\t") if p.strip()]
        elif "," in line:
            parts = [p.strip() for p in line.split(",") if p.strip()]
        else:
            parts = line.split()
        if len(parts) < 8:
            return None
        vals: list[float] = []
        for p in parts:
            v = _safe_float(p)
            if v is None:
                return None
            vals.append(v)
        return vals

    start_idx = 0
    first_row = _parse_row(lines[0])
    if first_row is None and len(lines) > 1:
        # Allow a single non-numeric header row
        start_idx = 1
        first_row = _parse_row(lines[1])
    if first_row is None:
        return None
    width = len(first_row)
    rows = [first_row]
    for ln in lines[start_idx + 1 :]:
        r = _parse_row(ln)
        if r is None or len(r) != width:
            return None
        rows.append(r)
        if len(rows) * width > MAX_FITS_PIXELS:
            return None
    if len(rows) < 8:
        return None
    return np.asarray(rows, dtype=np.float64)


def _synthesize_galfit_preset_image(params: dict[str, Any]) -> tuple[Any, str]:
    """Synthesize a 64x64 2D cutout matching the requested GALFIT preset for upstream statmorph."""
    import numpy as np  # type: ignore

    preset_raw = params.get("preset")
    if preset_raw is not None and not isinstance(preset_raw, str):
        raise ValueError("Parameter 'preset' must be a string")
    preset = (preset_raw or "exp_disk_n1").strip() or "exp_disk_n1"
    include_exp_disk = _param_bool(params, "include_exp_disk", preset == "bulge_disk_spiral")
    psf_fwhm_px = _safe_float(params.get("psf_fwhm_px"))
    if psf_fwhm_px is None:
        psf_fwhm_px = 2.2
    psf_fwhm_px = max(0.0, min(10.0, psf_fwhm_px))
    snr_val = _safe_float(params.get("snr"))
    snr = 80.0 if snr_val is None else max(0.0, min(500.0, snr_val))

    # Preset parameters aligned with crates/cgs-core/src/galfit_toolkit.rs
    presets_cfg: dict[str, tuple[float, float, float, float, float]] = {
        # (n, r_e, q, pa_deg, peak_amp)
        "exp_disk_n1": (1.0, 8.5, 0.72, 32.0, 120.0),
        "devaucouleurs_n4": (4.0, 6.5, 0.82, -18.0, 220.0),
        "bulge_disk_spiral": (3.2, 4.2, 0.85, 25.0, 180.0),
        "compact_red_nugget": (3.8, 2.8, 0.78, 12.0, 260.0),
        "merger_asymmetric": (1.6, 6.2, 0.65, -40.0, 140.0),
    }
    n_idx, r_e, q, pa_deg, amp = presets_cfg.get(preset, presets_cfg["exp_disk_n1"])

    ny, nx = 64, 64
    yy, xx = np.mgrid[0:ny, 0:nx].astype(np.float64)
    cx, cy = (nx - 1) * 0.5, (ny - 1) * 0.5
    pa_rad = math.radians(pa_deg)
    sin_p, cos_p = math.sin(pa_rad), math.cos(pa_rad)
    dx = xx - cx
    dy = yy - cy
    x_rot = dx * sin_p + dy * cos_p
    y_rot = -dx * cos_p + dy * sin_p
    r_ell = np.sqrt(x_rot**2 + (y_rot / max(q, 0.1)) ** 2)
    bn = max(0.1, 2.0 * n_idx - 1.0 / 3.0 + 4.0 / (405.0 * n_idx))
    img = amp * np.exp(-bn * (np.power(np.maximum(r_ell, 0.25) / r_e, 1.0 / n_idx) - 1.0))

    if include_exp_disk:
        r_s = 10.5
        r_d = np.sqrt(x_rot**2 + (y_rot / 0.58) ** 2)
        img = img + (amp * 0.45) * np.exp(-r_d / r_s)

    if preset == "merger_asymmetric":
        dx2 = xx - (cx + 9.5)
        dy2 = yy - (cy - 7.0)
        r2 = np.sqrt(dx2**2 + dy2**2)
        img = img + (amp * 0.72) * np.exp(-r2 / 4.2)

    if psf_fwhm_px > 0.0:
        try:
            from astropy.convolution import Gaussian2DKernel, convolve  # type: ignore

            sigma_psf = psf_fwhm_px / 2.354820045
            kernel = Gaussian2DKernel(x_stddev=sigma_psf)
            img = convolve(img, kernel, boundary="extend")
        except Exception:
            pass

    if snr > 0.0:
        peak = float(np.max(img))
        noise_sigma = max(1e-6, peak / snr)
        rng = np.random.default_rng(42)
        img = img + rng.normal(0.0, noise_sigma, size=img.shape)

    return np.asarray(img, dtype=np.float64), preset


def _build_connected_segmap(img_sub: Any, sigma: float) -> Any:
    """Build a connected-component segmentation map selecting only the brightest central galaxy."""
    import numpy as np  # type: ignore

    ny, nx = img_sub.shape
    threshold = 1.5 * sigma
    labels = None

    try:
        from photutils.segmentation import detect_sources  # type: ignore

        seg = detect_sources(img_sub, threshold=threshold, npixels=5)
        if seg is not None and seg.nlabels > 0:
            labels = np.asarray(seg.data, dtype=np.int32)
    except Exception:
        labels = None

    if labels is None:
        try:
            from scipy import ndimage  # type: ignore

            labeled, nfeat = ndimage.label(img_sub > threshold)
            if nfeat > 0:
                labels = np.asarray(labeled, dtype=np.int32)
        except Exception:
            labels = None

    if labels is not None:
        unique_labels = [int(lbl) for lbl in np.unique(labels) if int(lbl) > 0]
        if unique_labels:
            # Prefer label containing the image center if non-zero, otherwise brightest integrated flux
            center_lbl = int(labels[ny // 2, nx // 2])
            if center_lbl > 0 and int(np.sum(labels == center_lbl)) >= 9:
                best_lbl = center_lbl
            else:
                best_lbl = max(
                    unique_labels,
                    key=lambda lbl: float(np.sum(np.maximum(img_sub[labels == lbl], 0.0))),
                )
            segmap = (labels == best_lbl).astype(np.int32)
            if int(np.sum(segmap)) >= 9:
                return segmap

    # Fallback: central circular aperture mask
    yy, xx = np.ogrid[:ny, :nx]
    r2 = (yy - ny / 2.0) ** 2 + (xx - nx / 2.0) ** 2
    return (r2 <= max(9.0, (min(ny, nx) * 0.25) ** 2)).astype(np.int32)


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

    import numpy as np  # type: ignore
    from astropy.io import fits  # type: ignore
    import statmorph  # type: ignore

    warnings: list[str] = []
    source_kind = "upload"
    preset_used = str(params.get("preset") or "exp_disk_n1").strip() or "exp_disk_n1"
    img = None

    if file_path is None or not filename:
        inline_img = params.get("inline_image")
        if isinstance(inline_img, list) and inline_img:
            try:
                w = _param_int(params, "width", 0, 0, MAX_FITS_PIXELS, none_default=0)
                h = _param_int(params, "height", 0, 0, MAX_FITS_PIXELS, none_default=0)
            except ValueError:
                w, h = 0, 0
            if w < 8 or h < 8 or w * h != len(inline_img) or len(inline_img) > MAX_FITS_PIXELS:
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": [
                        "Invalid inline_image dimensions for upstream statmorph (expected rectangular >= 8x8 with width * height == len(inline_image))."
                    ],
                    "result": None,
                }
            if any(v is None or isinstance(v, bool) for v in inline_img):
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": ["Invalid inline_image element: booleans and null values are not valid pixel values."],
                    "result": None,
                }
            try:
                img = np.asarray(inline_img, dtype=float).reshape((h, w))
            except (TypeError, ValueError, OverflowError):
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": ["Invalid inline_image element: expected numeric pixel values."],
                    "result": None,
                }
            source_kind = "inline_image"
            display_name = "inline_image"
        else:
            source_kind = "preset"
            img, preset_used = _synthesize_galfit_preset_image(params)
            display_name = f"preset:{preset_used}"
    else:
        display_name = filename
        ext = Path(filename).suffix.lower()
        if ext in (".fits", ".fit"):
            try:
                with fits.open(file_path, memmap=False) as hdul:
                    for hdu in hdul:
                        if (
                            getattr(hdu, "data", None) is not None
                            and hasattr(hdu.data, "ndim")
                            and hdu.data.ndim == 2
                        ):
                            img = np.asarray(hdu.data, dtype=float)
                            break
            except Exception as exc:
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": [f"Could not read 2D FITS image from '{filename}': {exc}"],
                    "result": None,
                }
            if img is None or img.size == 0 or img.size > MAX_FITS_PIXELS:
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": ["No valid 2D FITS image (<= 2M pixels) found in uploaded file."],
                    "result": None,
                }
        elif ext in (".csv", ".tsv", ".txt", ".dat", ".ecsv"):
            img = _load_2d_ascii_grid(file_path)
            if img is None:
                return {
                    "engine_mode": "analytical_preview",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": [
                        f"Uploaded file '{filename}' is not a rectangular 2D numeric image grid (>= 8x8); upload a 2D FITS image or 2D grid CSV/TXT for upstream statmorph."
                    ],
                    "result": None,
                }
        else:
            return {
                "engine_mode": "analytical_preview",
                "upstream_available": True,
                "env_group": "sed",
                "packages": probe["packages"],
                "warnings": [
                    f"Unsupported image format '{ext}' for upstream statmorph; upload a 2D FITS image or 2D numeric grid CSV/TXT."
                ],
                "result": None,
            }

    img = np.nan_to_num(img, nan=0.0, posinf=0.0, neginf=0.0)
    sky = _safe_float(params.get("sky_level"))
    img_sub = img - (float(np.median(img)) if sky is None else sky)
    sigma = float(np.std(img_sub)) or 1.0
    segmap = _build_connected_segmap(img_sub, sigma)

    # Explicit detector gain (never conflate target S/N with detector gain; safe when gain/snr is None)
    gain_raw = _safe_float(params.get("gain"))
    gain = max(1.0, gain_raw) if gain_raw is not None else 100.0

    # Optional Gaussian PSF kernel when psf_fwhm_px > 0
    psf_fwhm_raw = _safe_float(params.get("psf_fwhm_px"))
    psf_fwhm_px = max(0.0, min(10.0, psf_fwhm_raw)) if psf_fwhm_raw is not None else 0.0
    psf_kernel = None
    if psf_fwhm_px > 0.0:
        try:
            from astropy.convolution import Gaussian2DKernel  # type: ignore

            kernel = Gaussian2DKernel(x_stddev=psf_fwhm_px / 2.354820045)
            kernel.normalize()
            psf_kernel = np.asarray(kernel.array)  # statmorph does arithmetic on it; the kernel object cannot
        except Exception:
            psf_kernel = None

    kwargs: dict[str, Any] = {"gain": gain}
    if psf_kernel is not None:
        kwargs["psf"] = psf_kernel

    morphs = statmorph.source_morphology(img_sub, segmap, **kwargs)
    if not morphs:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": [
                f"Upstream statmorph returned no valid source morphologies for '{display_name}'."
            ],
            "result": None,
        }
    m = morphs[0]
    gini = _safe_float(getattr(m, "gini", None))
    m20 = _safe_float(getattr(m, "m20", None))
    conc = _safe_float(getattr(m, "concentration", None))
    asym = _safe_float(getattr(m, "asymmetry", None))
    smooth = _safe_float(getattr(m, "smoothness", None))
    s_g_m20 = (gini + 0.14 * m20 - 0.33) if (gini is not None and m20 is not None) else None
    is_merger = bool(
        (s_g_m20 is not None and s_g_m20 > 0.0) or (asym is not None and asym > 0.35)
    )
    if is_merger:
        morph_class = "Merger / Disturbed"
    elif (conc is not None and conc >= 3.5) or (
        gini is not None and m20 is not None and m20 <= -1.67 and gini >= 0.14 * m20 + 0.80
    ):
        morph_class = "Early-Type (E/S0)"
    else:
        morph_class = "Late-Type (Disk / Spiral)"

    sersic_theta = _safe_float(getattr(m, "sersic_theta", None))
    sersic_pa_deg = math.degrees(sersic_theta) if sersic_theta is not None else None
    sersic_ellip = _safe_float(getattr(m, "sersic_ellip", None))
    sersic_q = (1.0 - sersic_ellip) if sersic_ellip is not None else None

    statmorph_pkg = next((p for p in probe["packages"] if p["name"] == "statmorph"), None)
    statmorph_version = statmorph_pkg.get("version") if statmorph_pkg else None

    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "upstream_package": "statmorph",
        "upstream_version": statmorph_version,
        "compiled_galfit_binary_used": False,
        "env_group": "sed",
        "packages": probe["packages"],
        "warnings": warnings,
        "result": {
            "engine": "statmorph",
            "statmorph_version": statmorph_version,
            "compiled_galfit_binary_used": False,
            "filename": display_name,
            "source": source_kind,
            "preset": preset_used if source_kind == "preset" else None,
            "shape": [int(img.shape[0]), int(img.shape[1])],
            "gini": gini,
            "m20": m20,
            "concentration": conc,
            "asymmetry": asym,
            "smoothness": smooth,
            "sersic_n": _safe_float(getattr(m, "sersic_n", None)),
            "sersic_rhalf": _safe_float(getattr(m, "sersic_rhalf", None)),
            "sersic_q": sersic_q,
            "sersic_pa_deg": sersic_pa_deg,
            "rpetro_circ": _safe_float(getattr(m, "rpetro_circ", None)),
            "rhalf_circ": _safe_float(getattr(m, "rhalf_circ", None)),
            "s_g_m20": s_g_m20,
            "is_merger": is_merger,
            "morph_class": morph_class,
            "gain": gain,
            "psf_fwhm_px": psf_fwhm_px,
            "flag": int(getattr(m, "flag", 0)),
        },
    }


def _parse_photometry_bands(file_path: Path) -> list[dict[str, Any]]:
    """Parse a photometry table (CSV/TSV/DAT/ECSV/CAT) into EAZY PhotometryBand rows."""
    raw = _read_text_bounded(file_path)
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if len(lines) < 2:
        return []

    first = lines[0]
    if "," in first:
        rows = list(csv.reader(lines))
    elif "\t" in first:
        rows = list(csv.reader(lines, delimiter="\t"))
    else:
        rows = [ln.split() for ln in lines]
    if len(rows) < 2:
        return []

    headers = [h.strip().lower() for h in rows[0]]

    def _find_col(candidates: tuple[str, ...]) -> int | None:
        for cand in candidates:
            if cand in headers:
                return headers.index(cand)
        for idx, h in enumerate(headers):
            for cand in candidates:
                if cand in h:
                    return idx
        return None

    band_col = _find_col(("band", "filter", "filter_name", "name"))
    lam_col = _find_col(("lambda_um", "wavelength_um", "lambda", "wavelength", "lam_um", "wave"))
    flux_col = _find_col(("flux_ujy", "fnu_ujy", "flux", "fnu", "f_nu"))
    err_col = _find_col(("flux_err_ujy", "flux_err", "fnu_err", "ferr", "err", "sigma"))

    if lam_col is None or flux_col is None:
        return []

    bands: list[dict[str, Any]] = []
    for idx, r in enumerate(rows[1:]):
        if len(bands) >= 64:
            break
        if max(lam_col, flux_col) >= len(r):
            continue
        lam = _safe_float(r[lam_col])
        flux = _safe_float(r[flux_col])
        if lam is None or flux is None or lam <= 0:
            continue
        # Convert Angstroms to microns if clearly in Angstroms (> 100)
        if lam > 100.0:
            lam = lam * 1e-4
        err = None
        if err_col is not None and err_col < len(r):
            err = _safe_float(r[err_col])
        if err is None or err <= 0:
            err = max(abs(flux) * 0.05, 1e-3)
        band_name = (
            r[band_col].strip()
            if band_col is not None and band_col < len(r) and r[band_col].strip()
            else f"B{idx + 1}"
        )
        bands.append({
            "band": band_name,
            "lambda_um": float(lam),
            "flux_ujy": float(flux),
            "flux_err_ujy": float(err),
        })
    return bands


def _run_eazy_photoz_upstream(
    bands: list[dict[str, Any]],
    filename: str,
    params: dict[str, Any],
) -> tuple[dict[str, Any] | None, list[str]]:
    """Attempt real upstream `eazy` photo-z execution on parsed broadband photometry."""
    import tempfile
    import numpy as np  # type: ignore

    try:
        import eazy  # type: ignore
        from eazy import photoz as eazy_photoz  # type: ignore
    except Exception as exc:
        return None, [f"Failed to import upstream eazy: {exc}"]

    if len(bands) < 2:
        return None, ["Need at least 2 valid photometric bands (lambda_um, flux_ujy) to run upstream eazy."]

    z_min = _param_float(params, "z_min", 0.0, 0.0, 14.0)
    z_max = _param_float(params, "z_max", 12.0, z_min + 0.5, 15.0)
    z_step = _param_float(params, "z_step", 0.05, 0.01, 0.25)
    sys_err = _param_float(params, "sys_err", 0.03, 0.0, 0.5)
    apply_prior = _param_bool(params, "apply_prior", False)

    # Locate bundled eazy data directory (templates/FILTER.RES)
    data_path_fn = getattr(eazy, "utils", None)
    eazy_data_dir = None
    if data_path_fn is not None and hasattr(data_path_fn, "path_to_eazy_data"):
        try:
            cand = Path(data_path_fn.path_to_eazy_data())
            if cand.exists():
                eazy_data_dir = cand
        except Exception:
            eazy_data_dir = None

    with tempfile.TemporaryDirectory(prefix="cgs-eazy-") as td:
        td_path = Path(td)
        # Build minimal top-hat filter response file matching the uploaded bands
        filter_res = td_path / "FILTER.RES.custom"
        res_lines: list[str] = []
        trans_lines: list[str] = []
        cat_cols = ["id"]
        cat_vals = ["1"]
        for i, b in enumerate(bands, start=1):
            lam_a = b["lambda_um"] * 1e4
            dl = max(lam_a * 0.1, 200.0)
            res_lines.append(f"4 {b['band']} lambda_c={lam_a:.1f}")
            res_lines.append(f"1 {lam_a - dl:.2f} 0.0")
            res_lines.append(f"2 {lam_a - 0.5 * dl:.2f} 1.0")
            res_lines.append(f"3 {lam_a + 0.5 * dl:.2f} 1.0")
            res_lines.append(f"4 {lam_a + dl:.2f} 0.0")
            fcol = f"f_{i}"
            ecol = f"e_{i}"
            trans_lines.append(f"{fcol} F{i}")
            trans_lines.append(f"{ecol} E{i}")
            cat_cols.extend([fcol, ecol])
            cat_vals.extend([f"{b['flux_ujy']:.6g}", f"{b['flux_err_ujy']:.6g}"])
        filter_res.write_text("\n".join(res_lines) + "\n", encoding="utf-8")
        trans_file = td_path / "zphot.translate"
        trans_file.write_text("\n".join(trans_lines) + "\n", encoding="utf-8")
        cat_file = td_path / "catalog.dat"
        cat_file.write_text(
            "# " + " ".join(cat_cols) + "\n" + " ".join(cat_vals) + "\n",
            encoding="utf-8",
        )

        # Prefer installed eazy templates if present; otherwise report missing templates honestly
        templates_file = None
        if eazy_data_dir is not None:
            for cand_name in (
                "templates/corr_sfhz_13.param",
                "templates/fsps_full/tweak_fsps_QSF_12_v3.param",
                "templates/eazy_v1.3.spectra.param",
            ):
                p = eazy_data_dir / cand_name
                if p.exists():
                    templates_file = str(p)
                    break

        if templates_file is None:
            return None, [
                "Upstream eazy package is installed but EAZY template files were not found in eazy data path; parsed photometry bands returned for Analytical Preview."
            ]

        ez_params = {
            "CATALOG_FILE": str(cat_file),
            "FILTERS_RES": str(filter_res),
            "TEMPLATES_FILE": templates_file,
            "Z_MIN": z_min,
            "Z_MAX": z_max,
            "Z_STEP": z_step,
            "Z_STEP_TYPE": 0,
            "SYS_ERR": sys_err,
            "APPLY_PRIOR": "y" if apply_prior else "n",
            "MAIN_OUTPUT_FILE": str(td_path / "photz"),
            "PRIOR_ABZP": 23.9,
        }
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                pz = eazy_photoz.PhotoZ(
                    param_file=None,
                    translate_file=str(trans_file),
                    zeropoint_file=None,
                    params=ez_params,
                    load_prior=apply_prior,
                    load_products=False,
                )
                pz.fit_catalog(idx=np.array([0]), verbose=False)
                zgrid = np.asarray(pz.zgrid, dtype=np.float64)
                lnp = np.asarray(pz.lnp[0], dtype=np.float64)
                if zgrid.size == 0 or lnp.size == 0:
                    raise ValueError("Upstream eazy returned empty redshift grid")
                lnp = lnp - np.nanmax(lnp)
                prob = np.exp(np.clip(lnp, -700.0, 0.0))
                area = float(np.trapezoid(prob, zgrid)) if hasattr(np, "trapezoid") else float(np.trapz(prob, zgrid))
                if area > 0 and math.isfinite(area):
                    prob = prob / area
                dz = np.diff(zgrid, prepend=zgrid[0])
                cdf = np.cumsum(prob * dz)
                if cdf[-1] > 0:
                    cdf = cdf / cdf[-1]
                peak_idx = int(np.argmax(prob))
                z_peak = float(zgrid[peak_idx])
                z_16 = float(np.interp(0.16, cdf, zgrid))
                z_med = float(np.interp(0.50, cdf, zgrid))
                z_84 = float(np.interp(0.84, cdf, zgrid))
                odds_mask = np.abs(zgrid - z_peak) <= 0.1 * (1.0 + z_peak)
                odds = float(np.sum(prob[odds_mask] * dz[odds_mask]))
                odds = max(0.0, min(1.0, odds))
                chi2_val = float(pz.chi2_best[0]) if hasattr(pz, "chi2_best") else 1.0
                dof = max(1, len(bands) - 1)
                chi2_red = chi2_val / dof
                fmodel = np.asarray(pz.fmodel[0], dtype=np.float64) if hasattr(pz, "fmodel") else None
        except Exception as exc:
            return None, [f"Upstream eazy execution failed ({exc}); parsed photometry bands returned for Analytical Preview."]

        pz_curve = [
            {
                "z": float(zgrid[i]),
                "p_z": float(prob[i]),
                "cdf": float(cdf[i]),
                "chi2": float(pz.chi2_fit[0, i]) if hasattr(pz, "chi2_fit") else 0.0,
            }
            for i in range(len(zgrid))
        ]
        band_fits = []
        for i, b in enumerate(bands):
            mod_f = float(fmodel[i]) if (fmodel is not None and i < len(fmodel) and math.isfinite(float(fmodel[i]))) else b["flux_ujy"]
            band_fits.append({
                "band": b["band"],
                "lambda_um": b["lambda_um"],
                "flux_obs_ujy": b["flux_ujy"],
                "flux_err_ujy": b["flux_err_ujy"],
                "flux_model_ujy": mod_f,
            })

        return {
            "mode": "eazy_photoz",
            "filename": filename,
            "z_peak": z_peak,
            "z_med": z_med,
            "z_16": z_16,
            "z_84": z_84,
            "odds": odds,
            "chi2_red": chi2_red,
            "pz_integral": 1.0,
            "pz_curve": pz_curve,
            "band_fits": band_fits,
            "bands": bands,
        }, []


def run_eazy_sextractor(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("eazy-sextractor")
    has_sep = any(p["name"] == "sep" and p["installed"] for p in probe["packages"])
    has_eazy = any(p["name"] == "eazy" and p["installed"] for p in probe["packages"])
    has_astropy = any(p["name"] == "astropy" and p["installed"] for p in probe["packages"])
    upstream_any = has_sep or has_eazy

    if not upstream_any:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["eazy/sep not installed in managed sed environment."],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": [
                "Upload a 2D FITS image (for upstream SEP extraction) or a photometry catalog CSV/DAT (for upstream EAZY photo-z)."
            ],
            "result": None,
        }

    ext = Path(filename).suffix.lower()
    if ext not in (".fits", ".fit"):
        info = inspect_file(file_path, filename)
        parsed_bands = _parse_photometry_bands(file_path)
        if has_eazy and len(parsed_bands) >= 2:
            eazy_res, eazy_warnings = _run_eazy_photoz_upstream(parsed_bands, filename, params)
            if eazy_res is not None:
                return {
                    "engine_mode": "upstream",
                    "upstream_available": True,
                    "env_group": "sed",
                    "packages": probe["packages"],
                    "warnings": eazy_warnings,
                    "result": eazy_res,
                }
            return {
                "engine_mode": "analytical_preview",
                "upstream_available": True,
                "env_group": "sed",
                "packages": probe["packages"],
                "warnings": eazy_warnings,
                "result": {
                    "mode": "catalog_bands",
                    "filename": filename,
                    "bands": parsed_bands,
                    "catalog_inspection": info,
                },
            }
        warn_msg = (
            "Parsed photometry catalog; install eazy in the managed sed env for upstream photo-z or run Analytical Preview."
            if not has_eazy
            else "Catalog inspected; need >= 2 bands with wavelength (lambda_um) and flux (flux_ujy) columns for upstream EAZY."
        )
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": [warn_msg],
            "result": {
                "mode": "catalog_bands",
                "filename": filename,
                "bands": parsed_bands,
                "catalog_inspection": info,
            },
        }

    if not has_sep or not has_astropy:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": upstream_any,
            "env_group": "sed",
            "packages": probe["packages"],
            "warnings": ["sep and astropy are required in the managed sed environment for 2D FITS source extraction."],
            "result": None,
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
    bw = _param_int(params, "back_size", 32, 8, 128)
    fw = _param_int(params, "back_filtersize", 3, 1, 7)
    thresh = _param_float(params, "detect_thresh", 2.5, 0.5, 25.0)
    minarea = _param_int(params, "min_area", 5, 1, 200)
    deblend_mincont = _param_float(params, "deblend_mincont", 0.005, 0.0, 1.0)
    kron_k = _param_float(params, "kron_k", 2.5, 1.0, 5.0)
    kron_min_radius = _param_float(params, "kron_min_radius", 3.5, 1.0, 6.0)
    mag_zeropoint = _param_float(params, "mag_zeropoint", 28.08, -50.0, 50.0)
    gain = _param_float(params, "gain", 2.0, 0.01, 1e6)

    bkg = sep.Background(img, bw=bw, bh=bw, fw=fw, fh=fw)
    rms_2d = bkg.rms()
    data_sub = img - bkg
    extracted = sep.extract(
        data_sub,
        thresh,
        err=rms_2d,
        minarea=minarea,
        deblend_cont=deblend_mincont,
        segmentation_map=True,
    )
    if isinstance(extracted, tuple):
        objects, _segmap = extracted
    else:
        objects = extracted

    n_obj = len(objects)
    if n_obj > 0:
        x_arr = objects["x"]
        y_arr = objects["y"]
        a_arr = np.maximum(objects["a"], 1e-3)
        b_arr = np.maximum(objects["b"], 1e-3)
        theta_arr = objects["theta"]
        kronrad, krflag = sep.kron_radius(data_sub, x_arr, y_arr, a_arr, b_arr, theta_arr, 6.0)
        kron_eff = np.maximum(kronrad, kron_min_radius / kron_k)
        flux_auto, fluxerr_auto, auto_flag = sep.sum_ellipse(
            data_sub,
            x_arr,
            y_arr,
            a_arr,
            b_arr,
            theta_arr,
            kron_k * kron_eff,
            subpix=5,
            err=rms_2d,
            gain=gain,
        )
        r_half, _ = sep.flux_radius(
            data_sub,
            x_arr,
            y_arr,
            6.0 * a_arr,
            0.5,
            normflux=flux_auto,
            subpix=5,
        )
    else:
        kron_eff = np.array([], dtype=np.float64)
        krflag = np.array([], dtype=np.int32)
        flux_auto = np.array([], dtype=np.float64)
        fluxerr_auto = np.array([], dtype=np.float64)
        auto_flag = np.array([], dtype=np.int32)
        r_half = np.array([], dtype=np.float64)

    global_rms = max(float(bkg.globalrms), 1e-9)
    top = []
    # Sort by descending flux_auto (matching Rust catalog ordering)
    order = np.argsort(-flux_auto) if n_obj > 0 else []
    for rank, idx in enumerate(order[:100], start=1):
        i = int(idx)
        o = objects[i]
        a_val = float(max(o["a"], 1e-3))
        b_val = float(max(o["b"], 1e-3))
        theta_deg = float(math.degrees(float(o["theta"])))
        ellip = float(max(0.0, min(1.0, 1.0 - b_val / max(a_val, 1e-6))))
        kr = float(kron_eff[i])
        fa = float(flux_auto[i])
        fe = float(fluxerr_auto[i])
        mag = float(mag_zeropoint - 2.5 * math.log10(max(fa, 1e-6)))
        r50 = float(r_half[i]) if math.isfinite(float(r_half[i])) else a_val
        peak_val = float(o["peak"])
        obj_flag = int(o["flag"]) if "flag" in objects.dtype.names else 0
        comb_flag = int(obj_flag | int(krflag[i]) | int(auto_flag[i]))
        top.append({
            "id": rank,
            "x": float(o["x"]),
            "y": float(o["y"]),
            "a": a_val,
            "b": b_val,
            "a_px": a_val,
            "b_px": b_val,
            "theta_deg": theta_deg,
            "ellipticity": ellip,
            "kron_radius": kr,
            "kron_a_px": float(kron_k * kr * a_val),
            "kron_b_px": float(kron_k * kr * b_val),
            "flux": float(o["flux"]),
            "flux_auto": fa,
            "fluxerr_auto": fe,
            "mag_auto": mag,
            "half_light_radius_px": r50,
            "peak": peak_val,
            "peak_snr": float(peak_val / global_rms),
            "deblended": bool(obj_flag & 2),
            "flags": comb_flag,
        })

    # Compact downsampled preview of background-subtracted image for modal 2D overlay
    h_img, w_img = int(img.shape[0]), int(img.shape[1])
    step_y = max(1, math.ceil(h_img / 128))
    step_x = max(1, math.ceil(w_img / 128))
    preview_sub = data_sub[::step_y, ::step_x]
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "env_group": "sed",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "mode": "sep_extract",
            "filename": filename,
            "shape": [h_img, w_img],
            "width": w_img,
            "height": h_img,
            "back_size": bw,
            "deblend_mincont": deblend_mincont,
            "kron_k": kron_k,
            "global_back": float(bkg.globalback),
            "global_rms": float(bkg.globalrms),
            "n_sources": n_obj,
            "n_deblended": int(sum(1 for s in top if s["deblended"])),
            "sources": top,
            "preview_width": int(preview_sub.shape[1]),
            "preview_height": int(preview_sub.shape[0]),
            "preview_sub_image": [round(float(v), 4) for v in preview_sub.ravel()],
        },
    }


def run_swift(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("swift")
    swift_pkg = next((p for p in probe["packages"] if p["name"] == "swiftsimio"), None)
    has_swift = bool(swift_pkg and swift_pkg["installed"])
    upstream_version = swift_pkg.get("version") if swift_pkg else None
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
            "warnings": [
                "Upload a SWIFT HDF5 snapshot (.hdf5/.h5) to inspect particles and metadata via upstream swiftsimio."
            ],
            "result": None,
        }

    ext = Path(filename).suffix.lower()
    try:
        head = _read_file_head(file_path, 8)
    except OSError as exc:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [f"Could not read uploaded file '{filename}': {exc}"],
            "result": None,
        }
    if ext not in (".hdf5", ".h5") or head != b"\x89HDF\r\n\x1a\n":
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [
                f"'{filename}' is not a SWIFT HDF5 snapshot (.hdf5/.h5); swiftsimio.load() requires HDF5 input. Using Analytical Preview."
            ],
            "result": None,
        }

    import numpy as np  # type: ignore
    import swiftsimio as sw  # type: ignore

    data = sw.load(str(file_path))
    meta = data.metadata
    warnings: list[str] = []

    raw_box = getattr(meta, "boxsize", None)
    boxsize_mpc: list[float] = []
    if raw_box is not None:
        if hasattr(raw_box, "to"):
            try:
                raw_box = raw_box.to("Mpc")
            except Exception:
                pass
        box_vals = getattr(raw_box, "value", raw_box)
        try:
            for v in box_vals:
                fv = _safe_float(v)
                if fv is not None:
                    boxsize_mpc.append(fv)
        except TypeError:
            fv = _safe_float(box_vals)
            if fv is not None:
                boxsize_mpc.append(fv)

    n_gas = int(getattr(meta, "n_gas", 0) or 0)
    n_dm = int(getattr(meta, "n_dark_matter", 0) or 0)
    n_stars = int(getattr(meta, "n_stars", 0) or 0)
    n_bh = int(getattr(meta, "n_black_holes", 0) or 0)

    def _sum_mass_msun(part_attr: str) -> float | None:
        part = getattr(data, part_attr, None)
        if part is None:
            return None
        masses = getattr(part, "masses", None)
        if masses is None:
            return None
        try:
            m_msun = masses.to("Msun") if hasattr(masses, "to") else masses
            arr = np.asarray(getattr(m_msun, "value", m_msun), dtype=np.float64)
            if arr.size == 0:
                return None
            total = float(np.nansum(arr))
            return total if math.isfinite(total) and total >= 0.0 else None
        except Exception:
            return None

    gas_mass_total = _sum_mass_msun("gas") if n_gas > 0 or hasattr(data, "gas") else None
    dm_mass_total = _sum_mass_msun("dark_matter") if n_dm > 0 or hasattr(data, "dark_matter") else None
    star_mass_total = _sum_mass_msun("stars") if n_stars > 0 or hasattr(data, "stars") else None

    f_gas_global = None
    f_star_global = None
    f_baryon_global = None
    if gas_mass_total is not None or star_mass_total is not None:
        m_g = gas_mass_total or 0.0
        m_s = star_mass_total or 0.0
        m_d = dm_mass_total or 0.0
        m_tot = m_g + m_s + m_d
        if m_tot > 0.0:
            f_gas_global = m_g / m_tot
            f_star_global = m_s / m_tot
            f_baryon_global = (m_g + m_s) / m_tot

    # Bounded gas-phase diagnostics & 36x32 phase histogram when PartType0 densities/temperatures exist
    median_log_nh_cm3 = None
    median_log_t_k = None
    hot_gas_fraction = None
    cool_gas_fraction = None
    phase_histogram: list[float] | None = None

    gas_part = getattr(data, "gas", None)
    if gas_part is not None and hasattr(gas_part, "densities") and hasattr(gas_part, "temperatures"):
        try:
            dens = gas_part.densities.to("g/cm**3") if hasattr(gas_part.densities, "to") else gas_part.densities
            temps = gas_part.temperatures.to("K") if hasattr(gas_part.temperatures, "to") else gas_part.temperatures
            mh_g = 1.6735575e-24
            try:
                import unyt  # type: ignore

                mh_g = float(unyt.mh.to("g").value)
            except Exception:
                pass
            nh_arr = np.asarray(getattr(dens, "value", dens), dtype=np.float64) / mh_g
            t_arr = np.asarray(getattr(temps, "value", temps), dtype=np.float64)
            if hasattr(gas_part, "masses"):
                m_obj = gas_part.masses.to("Msun") if hasattr(gas_part.masses, "to") else gas_part.masses
                w_arr = np.asarray(getattr(m_obj, "value", m_obj), dtype=np.float64)
            else:
                w_arr = np.ones_like(nh_arr, dtype=np.float64)

            valid = np.isfinite(nh_arr) & (nh_arr > 0.0) & np.isfinite(t_arr) & (t_arr > 0.0) & np.isfinite(w_arr) & (w_arr > 0.0)
            if np.any(valid):
                log_nh = np.log10(nh_arr[valid])
                log_t = np.log10(t_arr[valid])
                weights = w_arr[valid]
                w_sum = float(np.sum(weights))
                median_log_nh_cm3 = _safe_float(np.median(log_nh))
                median_log_t_k = _safe_float(np.median(log_t))
                if w_sum > 0.0:
                    hot_gas_fraction = float(np.sum(weights[t_arr[valid] >= 1.0e5]) / w_sum)
                    cool_gas_fraction = float(np.sum(weights[t_arr[valid] < 1.0e5]) / w_sum)
                # 36x32 row-major (iy * 36 + ix) matching SwiftToolkitModal.drawPhaseCanvas
                hist2d, _, _ = np.histogram2d(
                    np.clip(log_t, 1.5, 9.0),
                    np.clip(log_nh, -7.0, 3.0),
                    bins=(32, 36),
                    range=[[1.5, 9.0], [-7.0, 3.0]],
                    weights=weights,
                )
                h_sum = float(np.sum(hist2d))
                if h_sum > 0.0:
                    hist2d = hist2d / h_sum
                    phase_histogram = [round(float(v), 6) for v in hist2d.ravel()]
        except Exception as exc:
            warnings.append(f"Gas phase-space particle summary skipped: {exc}")

    # Optional SOAP spherical overdensity diagnostics if a SOAP catalog is uploaded
    n_halos = 0
    median_f_gas_500c = None
    median_f_star_500c = None
    median_f_baryon_500c = None
    so500 = getattr(data, "spherical_overdensity_500_crit", None)
    if so500 is not None and hasattr(so500, "total_mass"):
        try:
            m500 = so500.total_mass.to("Msun") if hasattr(so500.total_mass, "to") else so500.total_mass
            m500_arr = np.asarray(getattr(m500, "value", m500), dtype=np.float64)
            pos = np.isfinite(m500_arr) & (m500_arr > 0.0)
            n_halos = int(np.sum(pos))
            if n_halos > 0 and hasattr(so500, "gas_mass") and hasattr(so500, "stellar_mass"):
                mg = so500.gas_mass.to("Msun") if hasattr(so500.gas_mass, "to") else so500.gas_mass
                ms = so500.stellar_mass.to("Msun") if hasattr(so500.stellar_mass, "to") else so500.stellar_mass
                mg_arr = np.asarray(getattr(mg, "value", mg), dtype=np.float64)[pos]
                ms_arr = np.asarray(getattr(ms, "value", ms), dtype=np.float64)[pos]
                mt_arr = m500_arr[pos]
                median_f_gas_500c = _safe_float(np.median(mg_arr / mt_arr))
                median_f_star_500c = _safe_float(np.median(ms_arr / mt_arr))
                median_f_baryon_500c = _safe_float(np.median((mg_arr + ms_arr) / mt_arr))
        except Exception as exc:
            warnings.append(f"SOAP SO/500_crit summary skipped: {exc}")

    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "upstream_version": upstream_version,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": warnings,
        "result": {
            "engine": "swiftsimio",
            "upstream_version": upstream_version,
            "input_source": "uploaded_hdf5",
            "filename": filename,
            "redshift": _safe_float(getattr(meta, "redshift", None)),
            "scale_factor": _safe_float(getattr(meta, "scale_factor", None)),
            "boxsize_mpc": boxsize_mpc,
            "n_gas": n_gas,
            "n_dark_matter": n_dm,
            "n_stars": n_stars,
            "n_black_holes": n_bh,
            "gas_mass_total_msun": gas_mass_total,
            "dm_mass_total_msun": dm_mass_total,
            "stellar_mass_total_msun": star_mass_total,
            "f_gas_global": f_gas_global,
            "f_star_global": f_star_global,
            "f_baryon_global": f_baryon_global,
            "median_log_nh_cm3": median_log_nh_cm3,
            "median_log_t_k": median_log_t_k,
            "hot_gas_fraction": hot_gas_fraction,
            "cool_gas_fraction": cool_gas_fraction,
            "phase_histogram": phase_histogram,
            "n_halos": n_halos,
            "median_f_gas_500c": median_f_gas_500c,
            "median_f_star_500c": median_f_star_500c,
            "median_f_baryon_500c": median_f_baryon_500c,
        },
    }


def _sanitize_grackle_data_filename(raw: str) -> str | None:
    """Accept only a bare HDF5 filename (no path separators or traversal) for grackle_data_file."""
    trimmed = raw.strip().strip('"').strip("'")
    if not trimmed or "/" in trimmed or "\\" in trimmed or "\x00" in trimmed or ".." in trimmed:
        return None
    if trimmed in (".", "..") or trimmed.startswith("-"):
        return None
    if Path(trimmed).suffix.lower() not in (".h5", ".hdf5"):
        return None
    return trimmed


def _resolve_grackle_data_file(params: dict[str, Any], grackle_mod: Any) -> Path | None:
    raw_val = params.get("grackle_data_file")
    if raw_val is not None and not isinstance(raw_val, str):
        return None
    raw_requested = (raw_val or "").strip().strip('"').strip("'")
    safe_name = _sanitize_grackle_data_filename(raw_requested) if raw_requested else None

    if raw_requested and safe_name is None:
        # Never allow traversal (`..`), NUL, leading `-`, or non-HDF5 paths even in direct params.
        if ".." in raw_requested or "\x00" in raw_requested or raw_requested.startswith("-"):
            return None
        if Path(raw_requested).suffix.lower() not in (".h5", ".hdf5"):
            return None
        # Allow a direct absolute HDF5 file path only if explicitly passed in params (never from .param cards,
        # which are sanitized to bare filenames in _merge_enzo_param_cards).
        if not params.get("_grackle_data_file_from_param", False):
            try:
                direct = Path(raw_requested)
                if direct.is_absolute() and direct.is_file():
                    _enforce_data_roots(direct, "grackle_data_file")
                    return direct
            except (OSError, ValueError):
                pass
        return None

    data_name = safe_name or "CloudyData_UVB=HM2012.h5"

    # Operator-trusted environment configuration (GRACKLE_DATA_FILE / GRACKLE_INPUT_DATA_DIR)
    # is intentionally not confined to user-upload CGS_DATA_ROOTS, while request-supplied
    # direct paths above are confined via _enforce_data_roots.
    env_file = os.environ.get("GRACKLE_DATA_FILE", "").strip()
    if env_file and safe_name is None:
        if (
            "\x00" not in env_file
            and not env_file.startswith("-")
            and ".." not in Path(env_file).parts
            and Path(env_file).suffix.lower() in (".h5", ".hdf5")
        ):
            try:
                env_path = Path(env_file)
                if env_path.is_file():
                    return env_path
            except OSError:
                pass

    allowed_dirs: list[Path] = []
    env_dir = os.environ.get("GRACKLE_INPUT_DATA_DIR", "").strip()
    if env_dir:
        allowed_dirs.append(Path(env_dir))
    mod_file = getattr(grackle_mod, "__file__", None)
    if mod_file:
        pkg_dir = Path(mod_file).resolve().parent
        allowed_dirs.extend([
            pkg_dir / "input",
            pkg_dir.parent / "input",
            pkg_dir / "data",
        ])
    for base in allowed_dirs:
        try:
            base_resolved = base.resolve(strict=True)
            cand = (base_resolved / data_name).resolve(strict=True)
            if cand.is_relative_to(base_resolved) and cand.is_file():
                return cand
        except OSError:
            continue
    return None


def _merge_enzo_param_cards(params: dict[str, Any], cards: dict[str, str]) -> dict[str, Any]:
    merged = dict(params)
    if "redshift" not in merged and "CosmologyFinalRedshift" in cards:
        val = _safe_float(cards["CosmologyFinalRedshift"])
        if val is not None:
            merged["redshift"] = val
    if "primordial_chemistry" not in merged and "primordial_chemistry" in cards:
        val = _safe_float(cards["primordial_chemistry"])
        if val is not None:
            merged["primordial_chemistry"] = int(val)
    if "metal_cooling" not in merged and "metal_cooling" in cards:
        val = _safe_float(cards["metal_cooling"])
        if val is not None:
            merged["metal_cooling"] = bool(int(val))
    if "uv_background" not in merged and "UVbackground" in cards:
        val = _safe_float(cards["UVbackground"])
        if val is not None:
            merged["uv_background"] = bool(int(val))
    if "j21_lw" not in merged:
        lw_raw = cards.get("LWbackground_intensity", cards.get("LW_background_J21"))
        val = _safe_float(lw_raw)
        if val is not None:
            merged["j21_lw"] = val
    if "grackle_data_file" not in merged and "grackle_data_file" in cards:
        merged["grackle_data_file"] = cards["grackle_data_file"]
        merged["_grackle_data_file_from_param"] = True
    return merged


def run_enzo_grackle(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("enzo-grackle")
    has_gracklepy = any(p["name"] == "gracklepy" and p["installed"] for p in probe["packages"])
    has_pygrackle = any(p["name"] == "pygrackle" and p["installed"] for p in probe["packages"])
    has_grackle = has_gracklepy or has_pygrackle
    has_yt = any(p["name"] == "yt" and p["installed"] for p in probe["packages"])
    if not (has_grackle or has_yt):
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Neither gracklepy/pygrackle nor yt is installed in the active environment."],
            "result": None,
        }

    ext = Path(filename).suffix.lower() if filename else ""
    effective_params = dict(params)
    extra_warnings: list[str] = []
    if file_path is not None and ext == ".param":
        param_info = _inspect_enzo_param(file_path, MAX_PREVIEW_ROWS)
        effective_params = _merge_enzo_param_cards(effective_params, param_info.get("header_cards", {}))
        extra_warnings.extend(param_info.get("warnings", []))

    if has_grackle:
        pkg_name = "gracklepy" if has_gracklepy else "pygrackle"
        try:
            import numpy as np  # type: ignore

            # Import gracklepy first when available, with legacy pygrackle fallback (explicit static imports for SAST)
            grackle_mod: Any = None
            if has_gracklepy:
                try:
                    import gracklepy as grackle_mod  # type: ignore

                    pkg_name = "gracklepy"
                except ImportError:
                    import pygrackle as grackle_mod  # type: ignore

                    pkg_name = "pygrackle"
            else:
                try:
                    import pygrackle as grackle_mod  # type: ignore

                    pkg_name = "pygrackle"
                except ImportError:
                    import gracklepy as grackle_mod  # type: ignore

                    pkg_name = "gracklepy"

            chemistry_data = getattr(grackle_mod, "chemistry_data", None)
            setup_fluid_container = getattr(grackle_mod, "setup_fluid_container", None)
            if pkg_name == "gracklepy":
                if chemistry_data is None:
                    from gracklepy.grackle_wrapper import chemistry_data  # type: ignore
                if setup_fluid_container is None:
                    from gracklepy.utilities.convenience import setup_fluid_container  # type: ignore
                from gracklepy.utilities.physical_constants import (  # type: ignore
                    mass_hydrogen_cgs,
                    sec_per_Myr,
                )
            else:
                if chemistry_data is None:
                    from pygrackle.grackle_wrapper import chemistry_data  # type: ignore
                if setup_fluid_container is None:
                    from pygrackle.utilities.convenience import setup_fluid_container  # type: ignore
                from pygrackle.utilities.physical_constants import (  # type: ignore
                    mass_hydrogen_cgs,
                    sec_per_Myr,
                )

            chem = chemistry_data()
            chem.use_grackle = 1
            chem.with_radiative_cooling = 1
            chem_mode = _param_int(effective_params, "primordial_chemistry", 2, 0, 3)
            if chem_mode not in (1, 2, 3):
                chem_mode = 2
            chem.primordial_chemistry = chem_mode
            chem.metal_cooling = 1 if _param_bool(effective_params, "metal_cooling", False) else 0
            chem.UVbackground = 1 if _param_bool(effective_params, "uv_background", False) else 0
            chem.LWbackground_intensity = _param_float(
                effective_params, "j21_lw", 0.0, -1e12, 1e12, none_default=0.0
            )
            chem.H2_self_shielding = 3

            data_file = _resolve_grackle_data_file(effective_params, grackle_mod)
            if data_file is not None:
                chem.grackle_data_file = str(data_file)
            elif chem.UVbackground or chem.metal_cooling:
                raise FileNotFoundError(
                    "CloudyData_UVB=HM2012.h5 data file not found; set GRACKLE_DATA_FILE or GRACKLE_INPUT_DATA_DIR."
                )

            redshift = _param_float(effective_params, "redshift", 20.0, 0.0, 1e6, none_default=0.0)
            chem.comoving_coordinates = 0
            chem.a_units = 1.0
            chem.a_value = 1.0 / (1.0 + redshift)
            chem.density_units = mass_hydrogen_cgs
            chem.length_units = 3.08567758e21
            chem.time_units = sec_per_Myr
            chem.set_velocity_units()
            init_rc = chem.initialize()
            if init_rc is not None and int(init_rc) == 0:
                raise RuntimeError(f"{pkg_name} chemistry_data.initialize() returned 0")

            log10_nh = _param_float(effective_params, "log10_nh_cm3", 3.0, -6.0, 8.0, none_default=0.0)
            nh_ref = 10.0 ** log10_nh
            log10_z = _param_float(effective_params, "log10_z_solar", -6.0, -20.0, 10.0, none_default=-6.0)
            z_solar = 10.0 ** log10_z if (chem.metal_cooling and log10_z > -5.9) else 0.0
            solar_z_frac = float(getattr(chem, "SolarMetalFractionByMass", 0.01295))

            temp_grid = np.logspace(1.0, 8.0, 32)
            fc = setup_fluid_container(
                chem,
                density=np.full_like(temp_grid, nh_ref * mass_hydrogen_cgs / 0.76),
                temperature=temp_grid,
                metal_mass_fraction=z_solar * solar_z_frac,
                converge=True,
            )
            fc.calculate_cooling_time()
            fc.calculate_temperature()
            fc.calculate_mean_molecular_weight()

            t_cool_arr = np.asarray(fc["cooling_time"], dtype=float) * float(chem.time_units) / float(sec_per_Myr)
            mu_arr = np.asarray(fc["mean_molecular_weight"], dtype=float)
            data_name = Path(str(getattr(chem, "grackle_data_file", ""))).name or None
            return {
                "engine_mode": "upstream",
                "upstream_available": True,
                "env_group": "cgm",
                "packages": probe["packages"],
                "warnings": extra_warnings,
                "result": {
                    "engine": pkg_name,
                    "filename": filename,
                    "primordial_chemistry": int(chem.primordial_chemistry),
                    "metal_cooling": bool(chem.metal_cooling),
                    "uv_background": bool(chem.UVbackground),
                    "j21_lw": float(getattr(chem, "LWbackground_intensity", 0.0)),
                    "h2_self_shielding": int(getattr(chem, "H2_self_shielding", 3)),
                    "grackle_initialized": True,
                    "grackle_data_file": data_name,
                    "median_mu": _safe_float(float(np.median(mu_arr))),
                    "min_cooling_time_myr": _safe_float(float(np.min(np.abs(t_cool_arr)))),
                    "cooling_curve": [
                        {
                            "temperature_k": _safe_float(float(temp_grid[i])),
                            "cooling_time_myr": _safe_float(float(t_cool_arr[i])),
                            "mu": _safe_float(float(mu_arr[i])),
                        }
                        for i in range(len(temp_grid))
                    ],
                },
            }
        except Exception as exc:
            extra_warnings.append(f"{pkg_name} initialization/cooling failed ({exc}); using Analytical Preview.")

    # yt fallback for Enzo AMR HDF5 inspection (never pass .param/.csv to yt.load)
    if has_yt and file_path is not None and filename:
        if ext in (".hdf5", ".h5"):
            try:
                import yt  # type: ignore

                ds = yt.load(str(file_path))
                return {
                    "engine_mode": "upstream",
                    "upstream_available": True,
                    "env_group": "cgm",
                    "packages": probe["packages"],
                    "warnings": extra_warnings,
                    "result": {
                        "engine": "yt",
                        "filename": filename,
                        "current_redshift": _safe_float(getattr(ds, "current_redshift", None)),
                        "domain_dimensions": [int(x) for x in getattr(ds, "domain_dimensions", [])],
                        "field_count": int(len(getattr(ds, "field_list", []))),
                    },
                }
            except Exception as exc:
                extra_warnings.append(f"yt.load() failed for '{filename}' ({exc}); using Analytical Preview.")
        else:
            extra_warnings.append(
                f"yt.load() requires an HDF5 (.h5/.hdf5) Enzo/Grackle dataset; '{filename}' ({ext or 'file'}) is inspected for Analytical Preview."
            )

    if not extra_warnings:
        extra_warnings.append(
            "yt is available; upload an Enzo HDF5 (.h5/.hdf5) dataset or install gracklepy for upstream cooling runs."
        )

    return {
        "engine_mode": "analytical_preview",
        "upstream_available": True,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": extra_warnings,
        "result": None,
    }


def run_gizmo_fire(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("gizmo-fire")
    gizmo_pkg = next((p for p in probe["packages"] if p["name"] == "gizmo_analysis" and p["installed"]), None)
    if gizmo_pkg is None:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["gizmo_analysis is not installed in the managed cgm environment."],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Upload a GIZMO / FIRE-2 HDF5 snapshot to analyze particles via upstream gizmo_analysis."],
            "result": None,
        }

    ext = Path(filename).suffix.lower()
    if ext not in (".hdf5", ".h5"):
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [
                f"Uploaded file {filename!r} is not an HDF5 snapshot (.hdf5/.h5); using Analytical Preview."
            ],
            "result": None,
        }

    import tempfile
    import numpy as np  # type: ignore
    import gizmo_analysis as gizmo  # type: ignore

    with tempfile.TemporaryDirectory(prefix="cgs-gizmo-snap-") as tmp_dir:
        snap_link = Path(tmp_dir) / "snapshot_000.hdf5"
        try:
            snap_link.symlink_to(file_path)
        except OSError:
            shutil.copy2(file_path, snap_link)

        header = gizmo.io.Read.read_header(
            simulation_directory=tmp_dir,
            snapshot_directory=".",
            snapshot_value_kind="index",
            snapshot_value=0,
            verbose=False,
        )

        try:
            part = gizmo.io.Read.read_snapshots(
                species=["gas", "star"],
                snapshot_value_kind="index",
                snapshot_values=0,
                simulation_directory=tmp_dir,
                snapshot_directory=".",
                assign_hosts=True,
                verbose=False,
            )
        except Exception:
            part = gizmo.io.Read.read_snapshots(
                species=["gas", "star"],
                snapshot_value_kind="index",
                snapshot_values=0,
                simulation_directory=tmp_dir,
                snapshot_directory=".",
                assign_hosts=False,
                verbose=False,
            )

    redshift = _safe_float(header.get("redshift"))
    box_size = _safe_float(header.get("box.length"))
    hubble_param = _safe_float(header.get("hubble"))
    p_nums = header.get("particle.numbers.total")
    n_gas = int(p_nums[0]) if p_nums is not None and len(p_nums) > 0 else 0
    n_star = int(p_nums[4]) if p_nums is not None and len(p_nums) > 4 else 0

    r_vir_kpc = _param_float(params, "r_vir_kpc", 200.0, 10.0, 1000.0, none_default=200.0)

    # Compute center from star median position (else gas median position)
    center = np.zeros(3, dtype=np.float64)
    if "star" in part and "position" in part["star"] and len(part["star"]["position"]) > 0:
        center = np.median(np.asarray(part["star"]["position"], dtype=np.float64), axis=0)
    elif "gas" in part and "position" in part["gas"] and len(part["gas"]["position"]) > 0:
        center = np.median(np.asarray(part["gas"]["position"], dtype=np.float64), axis=0)

    sfr_10myr = None
    sfr_100myr = None
    stellar_mass_msun = None
    if "star" in part and "mass" in part["star"] and len(part["star"]["mass"]) > 0:
        smass = np.asarray(part["star"]["mass"], dtype=np.float64)
        stellar_mass_msun = _safe_float(np.sum(smass))
        try:
            ages_gyr = np.asarray(part["star"].prop("age"), dtype=np.float64)
            sfr_10myr = _safe_float(np.sum(smass[ages_gyr <= 0.01]) / 1.0e7)
            sfr_100myr = _safe_float(np.sum(smass[ages_gyr <= 0.10]) / 1.0e8)
        except Exception:
            pass

    mdot_out_025 = None
    v_out_95_025 = None
    eta_m_025 = None
    eta_z_025 = None
    gas_mass_msun = None
    if "gas" in part and "position" in part["gas"] and len(part["gas"]["position"]) > 0:
        gpos = np.asarray(part["gas"]["position"], dtype=np.float64) - center
        gvel = np.asarray(part["gas"]["velocity"], dtype=np.float64)
        gmass = np.asarray(part["gas"]["mass"], dtype=np.float64)
        gas_mass_msun = _safe_float(np.sum(gmass))
        gr = np.linalg.norm(gpos, axis=1)
        safe_r = np.where(gr > 1e-9, gr, 1.0)
        gvr = np.sum(gpos * gvel, axis=1) / safe_r
        shell = (gr >= 0.20 * r_vir_kpc) & (gr <= 0.30 * r_vir_kpc) & (gvr > 0.0)
        dr_kpc = 0.10 * r_vir_kpc
        kms_per_kpc_to_yr_inv = 1.0227e-9
        if np.any(shell):
            mdot_val = float(np.sum(gmass[shell] * gvr[shell] / dr_kpc) * kms_per_kpc_to_yr_inv)
            mdot_out_025 = _safe_float(mdot_val)
            v_out_95_025 = _safe_float(np.percentile(gvr[shell], 95.0))
            if sfr_10myr is not None and sfr_10myr > 1e-6:
                eta_m_025 = _safe_float(mdot_val / sfr_10myr)
                try:
                    gz = np.asarray(part["gas"].prop("massfraction.metals"), dtype=np.float64)
                    mdot_z = float(
                        np.sum(gmass[shell] * gz[shell] * gvr[shell] / dr_kpc) * kms_per_kpc_to_yr_inv
                    )
                    eta_z_025 = _safe_float(min(1.0, max(0.0, mdot_z / (0.032 * sfr_10myr))))
                except Exception:
                    pass

    halo_pkg = next((p for p in probe["packages"] if p["name"] == "halo_analysis" and p["installed"]), None)
    fs_pkg = next((p for p in probe["packages"] if p["name"] == "firestudio" and p["installed"]), None)
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "upstream_version": gizmo_pkg.get("version"),
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "filename": filename,
            "gizmo_analysis_version": gizmo_pkg.get("version"),
            "halo_analysis_version": halo_pkg.get("version") if halo_pkg else None,
            "firestudio_version": fs_pkg.get("version") if fs_pkg else None,
            "redshift": redshift,
            "box_size_kpc_h": box_size,
            "hubble_param": hubble_param,
            "n_gas": n_gas,
            "n_star": n_star,
            "gas_mass_msun": gas_mass_msun,
            "stellar_mass_msun": stellar_mass_msun,
            "sfr_10myr_msun_yr": sfr_10myr,
            "sfr_100myr_msun_yr": sfr_100myr,
            "mdot_out_025rvir_msun_yr": mdot_out_025,
            "v_out_95_025rvir_kms": v_out_95_025,
            "eta_m_025rvir": eta_m_025,
            "eta_z_025rvir": eta_z_025,
        },
    }


def run_arepo_sublink(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("arepo-sublink")
    il_pkg = next((p for p in probe["packages"] if p["name"] == "illustris_python" and p["installed"]), None)
    if il_pkg is None:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["illustris_python is not installed in the managed cgm environment."],
            "result": None,
        }
    if file_path is None or not filename:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [
                "Upload an AREPO / IllustrisTNG HDF5 snapshot or SubFind catalog (.hdf5/.h5) to analyze cells and subhalos via upstream illustris_python."
            ],
            "result": None,
        }

    ext = Path(filename).suffix.lower()
    try:
        head = _read_file_head(file_path, 8)
    except OSError as exc:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [f"Could not read uploaded file '{filename}': {exc}"],
            "result": None,
        }
    if ext not in (".hdf5", ".h5") or head != b"\x89HDF\r\n\x1a\n":
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [
                f"'{filename}' is not an AREPO/IllustrisTNG HDF5 dataset (.hdf5/.h5); using Analytical Preview."
            ],
            "result": None,
        }

    import tempfile
    import h5py  # type: ignore
    import numpy as np  # type: ignore
    import illustris_python as il  # type: ignore

    snap_num = _param_int(params, "snap_num", 99, 0, 99999, none_default=99)
    with h5py.File(file_path, "r") as h5:
        top_keys = set(h5.keys())
        is_groupcat = "Subhalo" in top_keys or "Group" in top_keys

    redshift = None
    box_size_ckpc_h = None
    hubble_param = None
    n_gas_cells = 0
    n_subhalos = 0
    n_fof_groups = 0
    log10_m200_msun = None
    log10_mstar_msun = None
    log10_mbh_msun = None
    total_gas_mass_msun = None
    dataset_kind = "groupcat" if is_groupcat else "snapshot"

    with tempfile.TemporaryDirectory(prefix="cgs-arepo-snap-") as tmp_dir:
        tmp_root = Path(tmp_dir)
        if is_groupcat:
            gdir = tmp_root / f"groups_{snap_num:03d}"
            gdir.mkdir(parents=True, exist_ok=True)
            link_path = gdir / f"fof_subhalo_tab_{snap_num:03d}.0.hdf5"
        else:
            sdir = tmp_root / f"snapdir_{snap_num:03d}"
            sdir.mkdir(parents=True, exist_ok=True)
            link_path = sdir / f"snap_{snap_num:03d}.0.hdf5"
        try:
            link_path.symlink_to(file_path)
        except OSError:
            shutil.copy2(file_path, link_path)

        if is_groupcat:
            hdr = il.groupcat.loadHeader(str(tmp_root), snap_num)
            redshift = _safe_float(hdr.get("Redshift"))
            box_size_ckpc_h = _safe_float(hdr.get("BoxSize"))
            hubble_param = _safe_float(hdr.get("HubbleParam")) or 0.6774
            n_subhalos = int(hdr.get("Nsubgroups_Total", hdr.get("Nsubgroups_ThisFile", 0)) or 0)
            n_fof_groups = int(hdr.get("Ngroups_Total", hdr.get("Ngroups_ThisFile", 0)) or 0)
            unit_msun = 1.0e10 / max(hubble_param, 1e-3)
            if n_fof_groups > 0:
                try:
                    halos = il.groupcat.loadHalos(str(tmp_root), snap_num, fields=["Group_M_Crit200"])
                    arr = np.asarray(halos, dtype=np.float64)
                    pos = arr[arr > 0.0]
                    if pos.size > 0:
                        log10_m200_msun = _safe_float(math.log10(float(np.max(pos)) * unit_msun))
                except Exception:
                    pass
            if n_subhalos > 0:
                try:
                    subs = il.groupcat.loadSubhalos(
                        str(tmp_root), snap_num, fields=["SubhaloMassType", "SubhaloBHMass"]
                    )
                    if isinstance(subs, dict):
                        mtype = np.asarray(subs.get("SubhaloMassType", []), dtype=np.float64)
                        if mtype.ndim == 2 and mtype.shape[1] > 4 and mtype.shape[0] > 0:
                            mstar_max = float(np.max(mtype[:, 4])) * unit_msun
                            if mstar_max > 0.0:
                                log10_mstar_msun = _safe_float(math.log10(mstar_max))
                        bh = np.asarray(subs.get("SubhaloBHMass", []), dtype=np.float64)
                        if bh.size > 0:
                            mbh_max = float(np.max(bh)) * unit_msun
                            if mbh_max > 0.0:
                                log10_mbh_msun = _safe_float(math.log10(mbh_max))
                except Exception:
                    pass
        else:
            with h5py.File(file_path, "r") as h5:
                hdr_attrs = dict(h5["Header"].attrs) if "Header" in h5 else {}
            redshift = _safe_float(hdr_attrs.get("Redshift"))
            box_size_ckpc_h = _safe_float(hdr_attrs.get("BoxSize"))
            hubble_param = _safe_float(hdr_attrs.get("HubbleParam")) or 0.6774
            p_nums = hdr_attrs.get("NumPart_Total", hdr_attrs.get("NumPart_ThisFile"))
            if p_nums is not None and len(p_nums) > 0:
                n_gas_cells = int(p_nums[0])
            unit_msun = 1.0e10 / max(hubble_param, 1e-3)
            if n_gas_cells > 0:
                masses = il.snapshot.loadSubset(str(tmp_root), snap_num, "gas", fields=["Masses"])
                arr = np.asarray(masses, dtype=np.float64)
                if arr.size > 0:
                    total_gas_mass_msun = _safe_float(float(np.nansum(arr)) * unit_msun)

    ver = il_pkg.get("version") or "installed"
    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "upstream_version": ver,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": [],
        "result": {
            "filename": filename,
            "dataset_kind": dataset_kind,
            "illustris_python_version": ver,
            "redshift": redshift,
            "box_size_ckpc_h": box_size_ckpc_h,
            "hubble_param": hubble_param,
            "n_gas_cells": n_gas_cells,
            "n_subhalos": n_subhalos,
            "n_fof_groups": n_fof_groups,
            "log10_m200_msun": log10_m200_msun,
            "log10_mstar_msun": log10_mstar_msun,
            "log10_mbh_msun": log10_mbh_msun,
            "total_gas_mass_msun": total_gas_mass_msun,
        },
    }


def run_ramses(file_path: Path | None, filename: str | None, params: dict[str, Any]) -> dict[str, Any]:
    probe = probe_toolkit("ramses")
    osyris_pkg = next((p for p in probe["packages"] if p["name"] == "osyris" and p["installed"]), None)
    yt_pkg = next((p for p in probe["packages"] if p["name"] == "yt" and p["installed"]), None)
    if osyris_pkg is None and yt_pkg is None:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": ["Neither osyris nor yt is installed in the managed cgm environment."],
            "result": None,
        }
    if file_path is None:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": [
                "Upload a RAMSES output directory / info_XXXXX.txt or yt-loadable HDF5 AMR dataset to inspect octree cells via upstream osyris / yt."
            ],
            "result": None,
        }

    warnings: list[str] = []
    label = filename or file_path.name
    engine_pkg = None
    version = None
    redshift = None
    box_len_mpc_h = None
    levelmin = None
    levelmax = None
    n_cells = None
    field_count = None

    # 1. Try osyris on RAMSES output_XXXXX directories or info_XXXXX.txt files
    if osyris_pkg is not None:
        nout = None
        parent_dir = None
        m_info = re.match(r"^info_(\d+)\.txt$", file_path.name)
        m_dir = re.match(r"^output_(\d+)$", file_path.name)
        if m_info and file_path.is_file():
            nout = int(m_info.group(1))
            parent_dir = file_path.parent.parent if file_path.parent.name.startswith("output_") else file_path.parent
        elif m_dir and file_path.is_dir():
            nout = int(m_dir.group(1))
            parent_dir = file_path.parent
        if nout is not None and parent_dir is not None:
            try:
                import osyris  # type: ignore

                ds = osyris.RamsesDataset(nout, path=str(parent_dir)).load()
                meta = getattr(ds, "meta", {}) or {}
                levelmin = int(meta["levelmin"]) if "levelmin" in meta else None
                levelmax = int(meta["levelmax"]) if "levelmax" in meta else None
                aexp = _safe_float(meta.get("aexp"))
                if aexp is not None and aexp > 0.0:
                    redshift = _safe_float(max(0.0, (1.0 / aexp) - 1.0))
                boxlen = _safe_float(meta.get("boxlen"))
                if boxlen is not None and boxlen > 0.0:
                    box_len_mpc_h = boxlen
                if "hydro" in ds and hasattr(ds["hydro"], "__len__"):
                    n_cells = int(len(ds["hydro"]))
                    field_count = int(len(list(ds["hydro"].keys())))
                engine_pkg = "osyris"
                version = osyris_pkg.get("version") or "installed"
            except Exception as exc:
                warnings.append(f"osyris loader fallback: {exc}")

    # 2. Try yt.load() on RAMSES info_XXXXX.txt, output_XXXXX, or HDF5/AMR files
    if engine_pkg is None and yt_pkg is not None:
        try:
            import yt  # type: ignore

            yt.set_log_level(50)
            target = file_path
            if target.is_dir():
                infos = sorted(target.glob("info_*.txt"))
                if infos:
                    target = infos[0]
            ds = yt.load(str(target))
            redshift = _safe_float(getattr(ds, "current_redshift", None))
            if hasattr(ds, "domain_width"):
                try:
                    dw_mpc = ds.domain_width.to("Mpccm/h")
                    box_len_mpc_h = _safe_float(dw_mpc[0].value)
                except Exception:
                    try:
                        dw_mpc = ds.domain_width.to("Mpc")
                        box_len_mpc_h = _safe_float(dw_mpc[0].value)
                    except Exception:
                        box_len_mpc_h = _safe_float(ds.domain_width[0])
            levelmin = int(getattr(ds, "min_level", 0) or 0)
            max_lvl = getattr(ds, "max_level", None)
            if max_lvl is not None:
                levelmax = int(max_lvl)
            flist = getattr(ds, "field_list", None)
            if flist is not None:
                field_count = int(len(flist))
            try:
                ad = ds.all_data()
                for fkey in (("gas", "density"), ("ramses", "Density"), ("stream", "density")):
                    if fkey in ds.derived_field_list or fkey in ds.field_list:
                        n_cells = int(ad[fkey].size)
                        break
            except Exception:
                pass
            engine_pkg = "yt"
            version = yt_pkg.get("version") or "installed"
        except Exception as exc:
            warnings.append(f"yt loader fallback: {exc}")

    if engine_pkg is None:
        return {
            "engine_mode": "analytical_preview",
            "upstream_available": True,
            "env_group": "cgm",
            "packages": probe["packages"],
            "warnings": warnings or [f"Could not load '{label}' with osyris or yt; using Analytical Preview."],
            "result": None,
        }

    return {
        "engine_mode": "upstream",
        "upstream_available": True,
        "upstream_version": version,
        "env_group": "cgm",
        "packages": probe["packages"],
        "warnings": warnings,
        "result": {
            "filename": label,
            "engine_package": engine_pkg,
            "osyris_version": osyris_pkg.get("version") if osyris_pkg else None,
            "yt_version": yt_pkg.get("version") if yt_pkg else None,
            "version": version,
            "redshift": redshift,
            "box_len_mpc_h": box_len_mpc_h,
            "levelmin": levelmin,
            "levelmax": levelmax,
            "n_cells": n_cells,
            "field_count": field_count,
        },
    }


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _redact_warnings(out: Any) -> Any:
    if isinstance(out, dict) and isinstance(out.get("warnings"), list):
        out = dict(out)
        out["warnings"] = [
            _redact_secrets(w) if isinstance(w, str) else w for w in out["warnings"]
        ]
    return out


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        safe_msg = _redact_secrets(message)
        err = {
            "ok": False,
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "error": safe_msg,
            "error_code": "ArgumentError",
        }
        print(json.dumps(_sanitize_json(err), allow_nan=False))
        sys.stderr.write(f"{self.prog}: error: {safe_msg}\n")
        raise SystemExit(2)


def main() -> int:
    parser = _JsonArgumentParser(description="HaloSight Wave 3c upstream toolkit worker")
    parser.add_argument("--mode", choices=("probe", "inspect", "run"), required=True)
    parser.add_argument("--toolkit", choices=tuple(TOOLKIT_ENV_GROUPS.keys()), required=True)
    args = parser.parse_args()
    real_stdout = sys.stdout

    if args.mode == "probe":
        try:
            with contextlib.redirect_stdout(sys.stderr):
                out = probe_toolkit(args.toolkit)
            print(json.dumps(_sanitize_json(out), allow_nan=False), file=real_stdout)
            return 0
        except Exception as exc:
            err = {
                "ok": False,
                "toolkit": args.toolkit,
                "engine_mode": "analytical_preview",
                "upstream_available": False,
                "env_group": TOOLKIT_ENV_GROUPS.get(args.toolkit),
                "error": f"Probe failed: {_redact_secrets(str(exc))}",
            }
            print(json.dumps(_sanitize_json(err), allow_nan=False), file=real_stdout)
            return 1

    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw.strip() else {}
        _assert_finite_json(payload)
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
        err = {
            "ok": False,
            "toolkit": args.toolkit,
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": TOOLKIT_ENV_GROUPS.get(args.toolkit),
            "error": f"Invalid JSON payload: {_redact_secrets(str(exc))}",
        }
        print(json.dumps(_sanitize_json(err), allow_nan=False), file=real_stdout)
        return 2
    if not isinstance(payload, dict):
        err = {
            "ok": False,
            "toolkit": args.toolkit,
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": TOOLKIT_ENV_GROUPS.get(args.toolkit),
            "error": "Request payload must be a JSON object.",
        }
        print(json.dumps(_sanitize_json(err), allow_nan=False), file=real_stdout)
        return 2

    try:
        file_path = _validate_file_path(payload.get("file_path"), allow_dir=(args.toolkit == "ramses"))
        filename = _validate_filename(payload.get("filename"))
        raw_params = payload.get("params")
        if raw_params is None:
            params: dict[str, Any] = {}
        elif isinstance(raw_params, dict):
            params = raw_params
        else:
            raise ValueError("Parameter 'params' must be a JSON object")
    except ValueError as exc:
        err = {
            "ok": False,
            "toolkit": args.toolkit,
            "engine_mode": "analytical_preview",
            "upstream_available": False,
            "env_group": TOOLKIT_ENV_GROUPS.get(args.toolkit),
            "error": _redact_secrets(str(exc)),
        }
        print(json.dumps(_sanitize_json(err), allow_nan=False), file=real_stdout)
        return 2

    if args.mode == "inspect":
        if file_path is None or not file_path.is_file():
            print(json.dumps({"error": "Input file not found for inspection."}, allow_nan=False), file=real_stdout)
            return 2
        try:
            max_rows_raw = payload.get("max_rows", MAX_PREVIEW_ROWS)
            if isinstance(max_rows_raw, bool):
                raise ValueError("max_rows must be an integer")
            max_rows_val = float(max_rows_raw)
            if not math.isfinite(max_rows_val):
                raise ValueError("max_rows must be finite")
            max_rows = max(1, min(32, int(max_rows_val)))
        except (TypeError, ValueError, OverflowError) as exc:
            print(
                json.dumps({"error": f"Invalid max_rows: {_redact_secrets(str(exc))}"}, allow_nan=False),
                file=real_stdout,
            )
            return 2
        try:
            with contextlib.redirect_stdout(sys.stderr):
                out = inspect_file(file_path, str(filename or file_path.name), max_rows=max_rows)
            print(json.dumps(_sanitize_json(_redact_warnings(out)), allow_nan=False), file=real_stdout)
            return 0
        except Exception as exc:
            print(
                json.dumps({"error": f"Inspection failed: {_redact_secrets(str(exc))}"}, allow_nan=False),
                file=real_stdout,
            )
            return 1

    runners = {
        "emcee-dynesty": run_emcee_dynesty,
        "galfit": run_galfit,
        "eazy-sextractor": run_eazy_sextractor,
        "swift": run_swift,
        "enzo-grackle": run_enzo_grackle,
        "gizmo-fire": run_gizmo_fire,
        "arepo-sublink": run_arepo_sublink,
        "ramses": run_ramses,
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
            "warnings": [f"Upstream {args.toolkit} execution failed: {_redact_secrets(str(exc))}"],
            "result": None,
        }
    print(json.dumps(_sanitize_json(_redact_warnings(out)), allow_nan=False), file=real_stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
