#!/usr/bin/env python3
"""Build the SALSA spectrum-by-spectrum comparison fixture.

For a handful of TNG50-1 sightlines from the published SALSA catalogue (Nelson et al. 2025,
arXiv:2510.19904; https://www.tng-project.org/data/spectra/) this script stores

  * the published idealized optical depth spectra (no LSF, no noise) for C IV 1548,
    O VI 1031 and Mg II 2796, downloaded from the TNG web API with ``?index=N``;
  * the published sightline geometry (global gas-cell indices and path lengths, same API);
  * the raw snapshot fields of exactly those cells, read from a local copy of the TNG50-1
    snapshot 91 (z = 0.0994) chunk files.

The Rust test ``crates/cgs-core/tests/salsa_spectrum_compare.rs`` then rebuilds each spectrum with
HaloSight (unit conversion, CLOUDY ionization, Voigt synthesis) and compares it to SALSA.

Usage::

    export TNG_API_KEY=...          # https://www.tng-project.org/users/profile/
    python scripts/build_salsa_compare_fixture.py --snapdir /path/to/TNG50-1/output/snapdir_091 \
        [--groupdir /path/to/TNG50-1/output/groups_091 --select]

``--select`` re-runs the sightline selection (halos with 11.8 < log M200c/Msun < 12.3, rays at
0.25-0.75 R200c, no star-forming cell on the ray, published O VI EW > 0.05 A) and prints the indices;
the default run rebuilds the fixture for the pinned ``INDICES``.

Requires numpy and h5py. Data: IllustrisTNG public data release (Nelson et al. 2019, ComAC 6, 2).
"""

from __future__ import annotations

import argparse
import contextlib
import glob
import gzip
import io
import json
import math
import os
import stat
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import h5py
import numpy as np

API = "https://www.tng-project.org/api/TNG50-1/files/"
SNAP = 91
CONFIG = "n1000d2-fullbox"
SPEC_FILE = "abs_spectra_TNG50-1_z0.1_n1000d2-fullbox_idealized_{ion}.hdf5"
RAY_FILE = "voronoi_fullbox_TNG50-1_n1000d2_091.hdf5"
# SALSA line name -> SALSA ion file. HaloSight's 16-ion set has one transition per ion.
LINES = {"CIV_1548": "CIV", "OVI_1031": "OVI", "MgII_2796": "MgII"}
# GFM_Metals column order in TNG: H, He, C, N, O, Ne, Mg, Si, Fe, total.
METALS = {"H": 0, "C": 2, "N": 3, "O": 4, "Ne": 5, "Mg": 6, "Si": 7, "Fe": 8}
# Pinned output of `--select` (see docs/VALIDATION_SALSA_SPECTRA.md).
INDICES: list[int] = [865557, 400394, 671057]
OUT = Path(__file__).resolve().parent.parent / "crates/cgs-core/tests/data/salsa_tng50_z0p1_fixture.json.gz"


CACHE: Path | None = None  # optional download cache (--cache), so an interrupted run resumes cheaply
_ALLOWED_API_NETLOC = "www.tng-project.org"


def _require_int(value: object, name: str, *, min_value: int = 0) -> int:
    if isinstance(value, (bool, np.bool_)) or not isinstance(value, (int, np.integer)):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    ival = int(value)
    if ival < min_value:
        raise ValueError(f"{name} must be >= {min_value}, got {ival}")
    return ival


def _validate_api_path(path: str) -> str:
    if not isinstance(path, str) or not path:
        raise ValueError("API path must be a non-empty string")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in path):
        raise ValueError(f"API path contains whitespace or control characters: {path!r}")
    if path.startswith(("/", "@")) or "\\" in path:
        raise ValueError(f"API path must be relative without backslashes: {path!r}")
    path_only = path.split("?", 1)[0].split("#", 1)[0]
    decoded_path = urllib.parse.unquote(path_only)
    if (
        any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in decoded_path)
        or "\\" in decoded_path
        or ".." in path_only.split("/")
        or ".." in decoded_path.replace("\\", "/").split("/")
    ):
        raise ValueError(f"API path contains path traversal: {path!r}")
    url = API + path
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.netloc != _ALLOWED_API_NETLOC:
        raise ValueError(f"disallowed TNG API URL: {url!r}")
    return url


def _cache_path(cache_dir: Path, path: str) -> Path:
    safe_name = path.replace("/", "_").replace("?", "_")
    if not safe_name or safe_name in (".", "..") or "\\" in safe_name or "\x00" in safe_name:
        raise ValueError(f"unsafe cache filename derived from {path!r}")
    resolved_dir = cache_dir.resolve()
    candidate = (resolved_dir / safe_name).resolve()
    if candidate.parent != resolved_dir:
        raise ValueError(f"cache path escapes cache directory: {path!r}")
    return candidate


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _atomic_write_bytes(path: Path, raw: bytes) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = tmp.name
            tmp.write(raw)
            tmp.flush()
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            with contextlib.suppress(OSError):
                os.unlink(tmp_path)


def _atomic_write_json_gz(path: Path, doc: dict) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = tmp.name
        with gzip.open(tmp_path, "wt", encoding="utf-8") as f:
            json.dump(doc, f, separators=(",", ":"), allow_nan=False)
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            with contextlib.suppress(OSError):
                os.unlink(tmp_path)


def api_get(path: str, key: str, tries: int = 8) -> bytes:
    tries = _require_int(tries, "tries", min_value=1)
    if not isinstance(key, str) or any(ch in key for ch in ("\r", "\n", "\x00")):
        raise ValueError("API key must be a single-line string")
    url = _validate_api_path(path)
    cached = _cache_path(CACHE, path) if CACHE else None
    if cached and cached.exists():
        return cached.read_bytes()
    req = urllib.request.Request(url, headers={"api-key": key})
    for k in range(tries):
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            with urllib.request.urlopen(req, timeout=600) as r:  # nosec B310
                raw = r.read()
            if cached:
                _atomic_write_bytes(cached, raw)
            return raw
        except Exception as exc:  # the TNG server often answers 504 on cold files; back off and retry
            if k == tries - 1:
                raise RuntimeError(f"TNG API request failed: {path}: {exc}") from exc
            time.sleep(15 * (k + 1))
    raise AssertionError


def h5_from_bytes(raw: bytes) -> h5py.File:
    if not isinstance(raw, (bytes, bytearray, memoryview)) or len(raw) == 0:
        raise ValueError("empty HDF5 payload")
    return h5py.File(io.BytesIO(raw), "r")


def ray_index(ix: int, iy: int, n: int = 1000, tiles: int = 4) -> int:
    """Global index on temet's 4 x 4-tiled n1000d2-fullbox grid (`uniform_fullbox_ray_index`)."""
    n = _require_int(n, "n", min_value=1)
    tiles = _require_int(tiles, "tiles", min_value=1)
    if n % tiles != 0:
        raise ValueError(f"n ({n}) must be divisible by tiles ({tiles})")
    ix = _require_int(ix, "ix", min_value=0)
    iy = _require_int(iy, "iy", min_value=0)
    if ix >= n or iy >= n:
        raise ValueError(f"ray grid indices ({ix}, {iy}) out of range [0, {n})")
    t = n // tiles
    return ((ix // t) * tiles + iy // t) * t * t + (ix % t) * t + iy % t


def _chunk_number(path: str) -> int:
    parts = path.rsplit(".", 2)
    if len(parts) != 3:
        raise SystemExit(f"invalid snapshot chunk filename: {path}")
    try:
        return int(parts[1])
    except ValueError as exc:
        raise SystemExit(f"invalid snapshot chunk filename: {path}") from exc


class Snapshot:
    """Random access to PartType0 fields by global cell index across the chunk files."""

    def __init__(self, snapdir: str):
        esc = glob.escape(snapdir)
        files = glob.glob(os.path.join(esc, f"snap*_{SNAP:03d}.*.hdf5")) or glob.glob(
            os.path.join(esc, f"snapshot-{SNAP}.*.hdf5")
        )
        self.files = sorted(files, key=_chunk_number)
        if not self.files:
            raise SystemExit(f"no snapshot {SNAP:03d} chunk files found in {snapdir}")
        try:
            with h5py.File(self.files[0], "r") as f:
                h = dict(f["Header"].attrs)
            nfiles = _require_int(h["NumFilesPerSnapshot"], "NumFilesPerSnapshot", min_value=1)
        except (OSError, KeyError, ValueError, TypeError) as exc:
            raise SystemExit(f"invalid snapshot header in {self.files[0]}: {exc}") from exc
        if len(self.files) != nfiles:
            raise SystemExit(f"expected {nfiles} chunk files, found {len(self.files)}")
        self.header = h
        counts = []
        for p in self.files:
            try:
                with h5py.File(p, "r") as f:
                    c = _require_int(f["Header"].attrs["NumPart_ThisFile"][0], "NumPart_ThisFile[0]", min_value=0)
            except (OSError, KeyError, IndexError, ValueError, TypeError) as exc:
                raise SystemExit(f"invalid snapshot chunk {p}: {exc}") from exc
            counts.append(c)
        self.offsets = np.concatenate([[0], np.cumsum(np.array(counts, dtype=np.int64))])
        try:
            lo = _require_int(h["NumPart_Total"][0], "NumPart_Total[0]", min_value=0)
            hi = _require_int(h["NumPart_Total_HighWord"][0], "NumPart_Total_HighWord[0]", min_value=0)
        except (KeyError, IndexError, ValueError, TypeError) as exc:
            raise SystemExit(f"invalid total particle count in snapshot header: {exc}") from exc
        total = lo + (hi << 32)
        if int(self.offsets[-1]) != total:
            raise SystemExit(f"chunk counts sum to {self.offsets[-1]}, header says {total}")

    def read(self, inds: np.ndarray, fields: dict[str, tuple[str, int | None]]) -> dict[str, np.ndarray]:
        raw_inds = np.asarray(inds)
        if raw_inds.ndim != 1:
            raise ValueError(f"inds must be 1D, got shape {raw_inds.shape}")
        if raw_inds.size > 0 and (
            np.issubdtype(raw_inds.dtype, np.bool_) or not np.issubdtype(raw_inds.dtype, np.integer)
        ):
            raise ValueError(f"inds must contain integer indices, got dtype {raw_inds.dtype}")
        inds = raw_inds.astype(np.int64, copy=False)
        out = {k: np.empty(inds.size, dtype=np.float64) for k in fields}
        if inds.size == 0:
            return out
        if int(inds.min()) < 0 or int(inds.max()) >= int(self.offsets[-1]):
            raise IndexError(f"cell index out of range [0, {self.offsets[-1]})")
        chunk = np.searchsorted(self.offsets, inds, side="right") - 1
        for c in np.unique(chunk):
            sel = np.where(chunk == c)[0]
            # h5py point selection needs strictly increasing indices
            local, inv = np.unique(inds[sel] - self.offsets[c], return_inverse=True)
            with h5py.File(self.files[c], "r") as f:
                g = f["PartType0"]
                for k, (name, col) in fields.items():
                    d = g[name]
                    if col is None:
                        vals = d[local]
                    else:
                        col_idx = _require_int(col, f"column for {k}", min_value=0)
                        if d.ndim < 2 or col_idx >= d.shape[1]:
                            raise IndexError(f"column {col_idx} out of range for dataset {name} with shape {d.shape}")
                        vals = d[local, col_idx]
                    out[k][sel] = np.asarray(vals, dtype=np.float64)[inv]
        return out


FIELDS = {
    "density": ("Density", None),
    "u": ("InternalEnergy", None),
    "xe": ("ElectronAbundance", None),
    "z_metal": ("GFM_Metallicity", None),
    "vz": ("Velocities", 2),
    "sfr": ("StarFormationRate", None),
    "mass": ("Masses", None),
    "x_pos": ("Coordinates", 0),
    "y_pos": ("Coordinates", 1),
    "z_pos": ("Coordinates", 2),
    **{f"x_{el}": ("GFM_Metals", col) for el, col in METALS.items()},
}


def load_ray(index: int, key: str) -> dict:
    index = _require_int(index, "index", min_value=0)
    with h5_from_bytes(api_get(f"{RAY_FILE}?index={index}", key)) as f:
        for req_key in ("cell_inds", "rays_dl", "ray_pos"):
            if req_key not in f:
                raise ValueError(f"ray HDF5 missing required dataset {req_key!r}")
        if "total_dl" not in f.attrs:
            raise ValueError("ray HDF5 missing required attr 'total_dl'")
        raw_inds = np.asarray(f["cell_inds"][()])
        if raw_inds.ndim != 1 or (
            raw_inds.size > 0
            and (np.issubdtype(raw_inds.dtype, np.bool_) or not np.issubdtype(raw_inds.dtype, np.integer))
        ):
            raise ValueError("ray HDF5 'cell_inds' must be a 1D integer array")
        dl = np.asarray(f["rays_dl"][()], dtype=np.float64)
        ray_pos = np.asarray(f["ray_pos"][()], dtype=np.float64)
        if dl.ndim != 1 or dl.size != raw_inds.size:
            raise ValueError("ray HDF5 'rays_dl' must be 1D with same length as 'cell_inds'")
        if ray_pos.shape != (3,):
            raise ValueError(f"ray HDF5 'ray_pos' must have shape (3,), got {ray_pos.shape}")
        return {
            "cell_inds": raw_inds.astype(np.int64, copy=False),
            "dl": dl,
            "ray_pos": ray_pos,
            "total_dl": float(f.attrs["total_dl"]),
        }


def check_geometry(ray: dict, cells: dict, box: float) -> None:
    """The looked-up cells must lie on the published ray: path lengths sum to the box, and every
    cell generator is within a few cell radii of the ray (x, y) and of its segment along z."""
    if "dl" not in ray or "total_dl" not in ray or "ray_pos" not in ray:
        raise SystemExit("ray dict missing required keys (dl, total_dl, ray_pos)")
    dl = np.asarray(ray["dl"], dtype=np.float64)
    if dl.ndim != 1 or dl.size == 0:
        raise SystemExit("empty ray or non-finite/non-positive total_dl")
    total_dl = float(ray["total_dl"])
    if not np.isfinite(total_dl) or total_dl <= 0:
        raise SystemExit("empty ray or non-finite/non-positive total_dl")
    dl_sum = float(dl.sum())
    if not np.isfinite(dl_sum) or abs(dl_sum - total_dl) > 1e-3 * total_dl:
        raise SystemExit(f"path lengths sum to {dl_sum}, expected {total_dl}")
    if not np.all(np.isfinite(dl)) or np.any(dl < 0.0):
        raise SystemExit("path lengths must be finite and non-negative")
    box_val = float(box)
    if not np.isfinite(box_val) or box_val <= 0.0:
        raise SystemExit(f"box size must be finite and positive, got {box!r}")
    ray_pos = np.asarray(ray["ray_pos"], dtype=np.float64)
    if ray_pos.shape != (3,) or not np.all(np.isfinite(ray_pos)):
        raise SystemExit("ray_pos must contain 3 finite values")

    n = dl.size
    cell_arrays: dict[str, np.ndarray] = {}
    for k in ("mass", "density", "x_pos", "y_pos", "z_pos"):
        if k not in cells:
            raise SystemExit(f"cells dict missing required key {k!r}")
        arr = np.asarray(cells[k], dtype=np.float64)
        if arr.shape != (n,) or not np.all(np.isfinite(arr)):
            raise SystemExit(f"cells[{k!r}] must be finite with shape ({n},)")
        cell_arrays[k] = arr
    if np.any(cell_arrays["mass"] <= 0.0) or np.any(cell_arrays["density"] <= 0.0):
        raise SystemExit("cells mass and density must be strictly positive")

    def pdist(a, b):
        d = np.abs(a - b)
        return np.minimum(d, box_val - d)

    r_cell = np.cbrt(3.0 * cell_arrays["mass"] / cell_arrays["density"] / (4.0 * np.pi))  # ckpc/h
    r_xy = np.hypot(pdist(cell_arrays["x_pos"], ray_pos[0]), pdist(cell_arrays["y_pos"], ray_pos[1]))
    s_mid = ray_pos[2] + np.cumsum(dl) - 0.5 * dl
    dz = pdist(cell_arrays["z_pos"], s_mid)
    bad = (
        (~np.isfinite(r_cell))
        | (~np.isfinite(r_xy))
        | (~np.isfinite(dz))
        | (r_xy > 3.0 * r_cell)
        | (dz > 3.0 * r_cell + dl)
    )
    if np.any(bad):
        raise SystemExit(f"{bad.sum()} of {bad.size} cells are not on the ray: index mapping is wrong")


def salsa_window(tau: np.ndarray, pad: int = 40) -> tuple[int, int]:
    pad = _require_int(pad, "pad", min_value=0)
    arr = np.asarray(tau, dtype=np.float64)
    if arr.ndim != 1:
        raise ValueError(f"tau must be 1D, got shape {arr.shape}")
    if not np.all(np.isfinite(arr)):
        raise ValueError("tau must contain only finite values")
    nz = np.where(arr > 1e-6)[0]
    if nz.size == 0:
        return 0, 0
    return max(0, int(nz[0]) - pad), min(arr.size, int(nz[-1]) + pad + 1)


def rounded(a: np.ndarray, sig: int = 7) -> list[float]:
    sig = _require_int(sig, "sig", min_value=1)
    arr = np.asarray(a, dtype=np.float64)
    if not np.all(np.isfinite(arr)):
        raise ValueError("cannot round non-finite values")
    return [float(f"{v:.{sig}g}") for v in arr]


def build(snapdir: str, indices: list[int], key: str, out: Path) -> None:
    snap = Snapshot(snapdir)
    h = snap.header
    box = float(h["BoxSize"])
    if not math.isfinite(box) or box <= 0.0:
        raise SystemExit(f"invalid BoxSize in snapshot header: {box!r}")
    lines_out = []
    for index in indices:
        index = _require_int(index, "index", min_value=0)
        ray = load_ray(index, key)
        cells = snap.read(ray["cell_inds"], FIELDS)
        check_geometry(ray, cells, box)
        if not np.all(np.isfinite(cells["sfr"])) or np.any(cells["sfr"] > 0):
            raise SystemExit(f"index {index} crosses star-forming gas or invalid sfr; pick another sightline")
        salsa = {}
        for line, ion in LINES.items():
            with h5_from_bytes(api_get(f"{SPEC_FILE.format(ion=ion)}?index={index}", key)) as f:
                wave = np.asarray(f["wave"][()], dtype=np.float64)
                tau = np.asarray(f[f"tau_{line}"][()], dtype=np.float64)
                if wave.ndim != 1 or wave.size < 2 or not np.all(np.isfinite(wave)):
                    raise SystemExit(f"invalid wave array for {line} at index {index}")
                if tau.ndim != 1 or tau.size != wave.size or not np.all(np.isfinite(tau)):
                    raise SystemExit(f"invalid tau array for {line} at index {index}")
                ew_obs_a = float(f[f"EW_{line}"][()])
                n_cm2 = float(f[f"N_{line}"][()])
                redshift = float(f.attrs["redshift"])
                if not all(math.isfinite(v) for v in (ew_obs_a, n_cm2, redshift)):
                    raise SystemExit(f"non-finite summary metadata for {line} at index {index}")
                i0, i1 = salsa_window(tau)
                salsa[line] = {
                    "wave_first_a": float(wave[i0]) if i1 > i0 else float(wave[0]),
                    "dwave_a": float(wave[1] - wave[0]),
                    "tau": rounded(tau[i0:i1], 6),
                    "ew_obs_a": ew_obs_a,
                    "n_cm2": n_cm2,
                    "redshift": redshift,
                }
        lines_out.append(
            {
                "index": index,
                "ray_pos_ckpc_h": ray["ray_pos"].tolist(),
                "cells": {
                    "dl_ckpc_h": rounded(ray["dl"]),
                    **{k: rounded(cells[k]) for k in FIELDS if not k.endswith("_pos") and k not in ("sfr", "mass")},
                },
                "salsa": salsa,
            }
        )
        print(f"index {index}: {ray['cell_inds'].size} cells", flush=True)
    header_doc = {
        "redshift": float(h["Redshift"]),
        "time": float(h["Time"]),
        "hubble_param": float(h["HubbleParam"]),
        "omega0": float(h["Omega0"]),
        "omega_lambda": float(h["OmegaLambda"]),
        "box_size_ckpc_h": box,
    }
    if not all(math.isfinite(v) for v in header_doc.values()):
        raise SystemExit("non-finite cosmology header metadata in snapshot")
    doc = {
        "description": "SALSA idealized TNG50-1 z=0.1 n1000d2-fullbox spectra and the raw snapshot-91 "
        "fields of the intersected cells; built by scripts/build_salsa_compare_fixture.py",
        "references": [
            "Nelson et al. 2025, arXiv:2510.19904 (SALSA)",
            "Nelson et al. 2019, ComAC 6, 2 (IllustrisTNG public data release)",
            "https://www.tng-project.org/data/spectra/",
        ],
        "units": {
            "dl_ckpc_h": "comoving kpc/h",
            "density": "code (1e10 Msun/h) / (ckpc/h)^3",
            "u": "code (km/s)^2",
            "vz": "code km/s (multiply by sqrt(a) for peculiar km/s)",
            "x_*": "GFM_Metals mass fraction",
            "tau": "SALSA -ln(pixel-mean flux) on wave = wave_first_a + i * dwave_a [observed A]",
        },
        "header": header_doc,
        "sightlines": lines_out,
    }
    _atomic_write_json_gz(out, doc)
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KiB)")


def select(snapdir: str, groupdir: str, key: str, want: int = 3) -> list[int]:
    """Deterministic candidate scan; prints the indices to pin in INDICES."""
    want = _require_int(want, "want", min_value=1)
    snap = Snapshot(snapdir)
    h = snap.header
    hh, box = float(h["HubbleParam"]), float(h["BoxSize"])
    if not math.isfinite(hh) or hh <= 0.0 or not math.isfinite(box) or box <= 0.0:
        raise SystemExit(f"invalid HubbleParam/BoxSize in snapshot header: hh={hh!r}, box={box!r}")
    pos, m200, r200 = [], [], []
    for p in sorted(glob.glob(os.path.join(glob.escape(groupdir), "fof_subhalo_tab_*.hdf5"))):
        try:
            with h5py.File(p, "r") as f:
                if "Group" not in f or "GroupPos" not in f["Group"]:
                    continue
                grp = f["Group"]
                g_pos = np.asarray(grp["GroupPos"][()], dtype=np.float64)
                g_m = np.asarray(grp["Group_M_Crit200"][()], dtype=np.float64)
                g_r = np.asarray(grp["Group_R_Crit200"][()], dtype=np.float64)
        except (OSError, KeyError, ValueError, TypeError) as exc:
            raise SystemExit(f"invalid group catalog file {p}: {exc}") from exc
        if g_pos.ndim != 2 or g_pos.shape[1] != 3 or g_m.shape != (g_pos.shape[0],) or g_r.shape != (g_pos.shape[0],):
            raise SystemExit(f"malformed Group dataset shapes in {p}")
        pos.append(g_pos)
        m200.append(g_m)
        r200.append(g_r)
    if not pos:
        raise SystemExit(f"no Group/GroupPos found in {groupdir}")
    pos, m200, r200 = np.concatenate(pos), np.concatenate(m200), np.concatenate(r200)
    with np.errstate(invalid="ignore"):
        logm = np.log10(np.maximum(m200, 1e-12) * 1e10 / hh)
    halos = np.where(np.isfinite(logm) & (logm > 11.8) & (logm < 12.3))[0]
    rng = np.random.default_rng(91)
    rng.shuffle(halos)
    dx = box / 1000.0
    chosen: list[int] = []
    for g in halos:
        if not np.all(np.isfinite(pos[g, :2])) or not math.isfinite(float(r200[g])) or r200[g] < 0.0:
            continue
        for frac, phi in ((0.25, 0.3), (0.5, 2.1), (0.75, 4.2)):
            x = float(pos[g, 0] + frac * r200[g] * np.cos(phi))
            y = float(pos[g, 1] + frac * r200[g] * np.sin(phi))
            if not (math.isfinite(x) and math.isfinite(y)):
                continue
            ix, iy = int(round(x / dx)) % 1000, int(round(y / dx)) % 1000
            index = ray_index(ix, iy)
            with h5_from_bytes(api_get(f"{SPEC_FILE.format(ion='OVI')}?index={index}", key)) as f:
                ew = float(f["EW_OVI_1031"][()])
            if not math.isfinite(ew) or ew <= 0.05:
                continue
            ray = load_ray(index, key)
            cells = snap.read(ray["cell_inds"], {"sfr": ("StarFormationRate", None)})
            sf = int(np.sum((~np.isfinite(cells["sfr"])) | (cells["sfr"] > 0)))
            print(
                f"halo {g} logM200c={logm[g]:.2f} b={frac}R200 index={index} EW(OVI)={ew:.3f} sf_cells={sf}",
                flush=True,
            )
            if sf == 0:
                chosen.append(index)
                break
        if len(chosen) >= want:
            break
    print("INDICES =", chosen)
    return chosen


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--snapdir", required=True, help="TNG50-1 output/snapdir_091")
    ap.add_argument("--groupdir", help="TNG50-1 output/groups_091 (only for --select)")
    ap.add_argument("--select", action="store_true", help="re-run the sightline selection")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--cache", type=Path, help="directory to cache TNG API downloads")
    args = ap.parse_args()
    global CACHE
    key = os.environ.get("TNG_API_KEY", "").strip()
    if not key or any(ch in key for ch in ("\r", "\n", "\x00")):
        print("set TNG_API_KEY (TNG web API key)", file=sys.stderr)
        return 2
    try:
        if args.cache:
            args.cache.mkdir(parents=True, exist_ok=True)
            CACHE = args.cache
        indices = INDICES
        if args.select:
            if not args.groupdir:
                ap.error("--select needs --groupdir")
            indices = select(args.snapdir, args.groupdir, key)
        if not indices:
            print("no pinned indices; run with --select first", file=sys.stderr)
            return 2
        build(args.snapdir, indices, key, args.out)
    except (OSError, ValueError, KeyError, IndexError, TypeError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
