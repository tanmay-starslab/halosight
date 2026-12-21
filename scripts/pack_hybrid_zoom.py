#!/usr/bin/env python3
"""Pack one subhalo's gas cells for hybrid zoom (native detail on demand).

Writes three files into OUT:

* ``gas.cgsn``    fixed 56-byte little-endian records in Morton (Z-order), no header
                  (x, y, z, h, m as f32; 18 log10/linear-quantised u16 fields).
* ``gas.cgs-idx`` the existing CGSI v1 brick directory (crates/cgs-core/src/io/brick_index.rs).
                  Brick bbox = AABB of the kernel supports (x +- h), so an AABB query returns every
                  cell whose kernel touches the region.
* ``pack.json``   schema ``cgs-native-pack/1``: frame, field table (quantisation lo/hi and the
                  hosted display vmin/vmax), per-brick p10 cell radius, sizes and sha256.

Inputs are the per-cell caches tngsight already deposits from (``cells_*.npy``), so no yt run.

    python scripts/pack_hybrid_zoom.py --cells DIR --vel FILE --manifest manifest_v2.json --out OUT
    python scripts/pack_hybrid_zoom.py --synthetic 1000 --max-brick 64 --manifest portals/cgm/data/viz/manifest_v2.json --out crates/cgs-core/tests/data/native_pack
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
import struct
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

KPC_CM = 3.0856775814913673e21
LOG_FIELDS = ["nH", "HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV",
              "OVI", "NeVIII", "OVII", "T", "Z"]
INTENSIVE = {"T", "Z"}  # mass-weighted; everything else is a number density (extensive n V)
VEL_FIELDS = ["vx", "vy", "vz"]
VEL_LIM = 2000.0
QMAX = 65535
DOMAIN_HALF = 400.0  # Morton keys over the L0 cube (+-400 kpc)
MAX_BRICK = 1024
RECORD = np.dtype([("pos", "<f4", 3), ("h", "<f4"), ("m", "<f4"), ("q", "<u2", 18)])
if RECORD.itemsize != 56:
    raise RuntimeError(f"RECORD stride must be 56 bytes, got {RECORD.itemsize}")


def _check_path(path: str | os.PathLike[str], name: str) -> str:
    raw = os.fspath(path)
    if not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
        raise ValueError(f"invalid {name} path: {path!r}")
    return raw


def _atomic_write(path: str | os.PathLike[str], write_fn) -> None:
    """Write ``path`` atomically via a sibling temp file + fsync, cleaning up on error."""
    raw = _check_path(path, "output")
    out_path = Path(raw)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=out_path.parent, prefix=f".{out_path.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            write_fn(fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, out_path)
    except Exception:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def _as_real_f64(arr: object, name: str) -> np.ndarray:
    out = np.asarray(arr)
    if out.dtype.kind not in ("i", "u", "f"):
        raise ValueError(f"{name} must be real numeric, got dtype={out.dtype}")
    return out.astype(np.float64, copy=False)


def _check_u16_quant(q: object, name: str) -> np.ndarray:
    arr = np.asarray(q)
    if arr.dtype.kind not in ("i", "u"):
        raise ValueError(f"{name} must be integer quantised values, got dtype={arr.dtype}")
    if arr.size and (np.any(arr < 0) or np.any(arr > QMAX)):
        raise ValueError(f"{name} values must be in [0, {QMAX}]")
    return arr.astype(np.float64, copy=False)


def split_by_3(a: np.ndarray) -> np.ndarray:
    arr = np.asarray(a)
    if arr.dtype.kind not in ("i", "u"):
        raise ValueError(f"split_by_3 expects integer array, got dtype={arr.dtype}")
    x = arr.astype(np.uint64) & np.uint64(0x1FFFFF)
    for shift, mask in ((32, 0x1F00000000FFFF), (16, 0x1F0000FF0000FF), (8, 0x100F00F00F00F00F),
                        (4, 0x10C30C30C30C30C3), (2, 0x1249249249249249)):
        x = (x | (x << np.uint64(shift))) & np.uint64(mask)
    return x


def morton_keys(pos: np.ndarray) -> np.ndarray:
    """Same quantisation as ``morton3_from_pos`` over [-DOMAIN_HALF, DOMAIN_HALF]^3."""
    p = _as_real_f64(pos, "pos")
    if p.ndim != 2 or p.shape[1] != 3:
        raise ValueError(f"pos must have shape (N, 3), got {p.shape}")
    if not np.isfinite(p).all():
        raise ValueError("pos contains non-finite values")
    with np.errstate(over="ignore"):
        pos_f32 = p.astype(np.float32)
        t = np.clip((pos_f32 + np.float32(DOMAIN_HALF)) / np.float32(2 * DOMAIN_HALF), 0, 1)
    q = np.round(t * np.float32((1 << 21) - 1)).astype(np.uint32)
    return split_by_3(q[:, 0]) | (split_by_3(q[:, 1]) << np.uint64(1)) | (split_by_3(q[:, 2]) << np.uint64(2))


def octree_bricks(keys: np.ndarray, max_cells: int = MAX_BRICK) -> list[tuple[int, int, int]]:
    """Split the sorted key range into octree nodes of <= max_cells. Returns (first_key, start, count)."""
    if isinstance(max_cells, bool) or not isinstance(max_cells, int) or max_cells <= 0:
        raise ValueError(f"max_cells must be positive, got {max_cells}")
    k = np.asarray(keys)
    if k.ndim != 1 or k.dtype.kind not in ("i", "u"):
        raise ValueError(f"keys must be a 1D integer array, got shape={k.shape}, dtype={k.dtype}")
    if k.dtype.kind == "i" and k.size and np.any(k < 0):
        raise ValueError("keys must be non-negative")
    k = k.astype(np.uint64, copy=False)
    if k.size > 1 and np.any(k[1:] < k[:-1]):
        raise ValueError("keys must be sorted in non-decreasing order")
    out = []
    stack = [(0, 0, len(k))]  # (depth, start, stop)
    while stack:
        d, a, b = stack.pop()
        if b - a <= max_cells or d >= 21:
            if b > a:
                out.append((d, a, b))
            continue
        shift = np.uint64(3 * (21 - d - 1))
        prefix = k[a] >> np.uint64(3 * (21 - d)) if d else np.uint64(0)
        bounds = [a]
        for c in range(1, 8):
            lo = ((prefix << np.uint64(3)) | np.uint64(c)) << shift
            bounds.append(a + int(np.searchsorted(k[a:b], lo, side="left")))
        bounds.append(b)
        for c in range(7, -1, -1):
            stack.append((d + 1, bounds[c], bounds[c + 1]))
    out.sort(key=lambda t: t[1])
    return [(int(k[a]), a, b - a) for _, a, b in out]


def _validate_log_bounds(lo: object, hi: object, fn_name: str) -> tuple[float, float]:
    if isinstance(lo, (bool, np.bool_)) or isinstance(hi, (bool, np.bool_)):
        raise ValueError(f"{fn_name} requires finite lo < hi, got lo={lo!r}, hi={hi!r}")
    try:
        lo_f = float(lo)  # type: ignore[arg-type]
        hi_f = float(hi)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{fn_name} requires finite lo < hi, got lo={lo!r}, hi={hi!r}") from exc
    if not (np.isfinite(lo_f) and np.isfinite(hi_f) and hi_f > lo_f):
        raise ValueError(f"{fn_name} requires finite lo < hi, got lo={lo!r}, hi={hi!r}")
    return lo_f, hi_f


def quant_log(v: np.ndarray, lo: float, hi: float) -> np.ndarray:
    lo_f, hi_f = _validate_log_bounds(lo, hi, "quant_log")
    arr = _as_real_f64(v, "quant_log input")
    if not np.isfinite(arr).all():
        raise ValueError("quant_log input contains non-finite values")
    with np.errstate(divide="ignore", invalid="ignore"):
        lv = np.log10(arr)
    q = 1 + np.round((np.clip(lv, lo_f, hi_f) - lo_f) / (hi_f - lo_f) * (QMAX - 1))
    return np.where(arr > 0, q, 0).astype(np.uint16)


def dequant_log(q: np.ndarray, lo: float, hi: float) -> np.ndarray:
    lo_f, hi_f = _validate_log_bounds(lo, hi, "dequant_log")
    qf = _check_u16_quant(q, "dequant_log input")
    with np.errstate(over="ignore"):
        return np.where(qf > 0, 10.0 ** (lo_f + (qf - 1) * (hi_f - lo_f) / (QMAX - 1)), 0.0)


def quant_vel(v: np.ndarray) -> np.ndarray:
    arr = _as_real_f64(v, "quant_vel input")
    if not np.isfinite(arr).all():
        raise ValueError("quant_vel input contains non-finite values")
    return np.round((np.clip(arr, -VEL_LIM, VEL_LIM) + VEL_LIM) / (2 * VEL_LIM) * QMAX).astype(np.uint16)


def dequant_vel(q: np.ndarray) -> np.ndarray:
    qf = _check_u16_quant(q, "dequant_vel input")
    return qf / QMAX * (2 * VEL_LIM) - VEL_LIM


def _validate_bbox_f32(lo: object, hi: object, lo_name: str, hi_name: str) -> tuple[np.ndarray, np.ndarray]:
    lo_arr = _as_real_f64(lo, lo_name)
    hi_arr = _as_real_f64(hi, hi_name)
    if (
        lo_arr.shape != (3,)
        or hi_arr.shape != (3,)
        or not (np.isfinite(lo_arr).all() and np.isfinite(hi_arr).all())
    ):
        raise ValueError(f"{lo_name} and {hi_name} must be finite length-3 vectors")
    if np.any(lo_arr > hi_arr):
        raise ValueError(f"{lo_name} must not exceed {hi_name}")
    with np.errstate(over="ignore"):
        lo_f32 = lo_arr.astype(np.float32)
        hi_f32 = hi_arr.astype(np.float32)
    if not (np.isfinite(lo_f32).all() and np.isfinite(hi_f32).all()):
        raise ValueError(f"{lo_name} and {hi_name} overflowed float32")
    return lo_f32, hi_f32


def write_idx(path: str, bricks, total: int, dmin, dmax) -> None:
    """CGSI v1: 48-byte header, then 48 bytes per brick (key, shard, count, offset, bbox)."""
    idx_path = _check_path(path, "index")
    if isinstance(total, bool) or not isinstance(total, int) or not (0 <= total <= 0xFFFFFFFFFFFFFFFF):
        raise ValueError(f"total must be an integer fitting u64, got {total!r}")
    if len(bricks) > 0xFFFFFFFF:
        raise ValueError(f"brick count {len(bricks)} exceeds u32 max")
    dmin_f32, dmax_f32 = _validate_bbox_f32(dmin, dmax, "dmin", "dmax")
    buf = bytearray()
    buf.extend(b"CGSI" + struct.pack("<III", 1, 1, len(bricks)) + struct.pack("<Q", total))
    buf.extend(struct.pack("<3f", *dmin_f32.tolist()) + struct.pack("<3f", *dmax_f32.tolist()))
    for b in bricks:
        key, count, offset = b["key"], b["count"], b["offset"]
        if (
            isinstance(key, bool) or not isinstance(key, int) or not (0 <= key <= 0xFFFFFFFFFFFFFFFF)
            or isinstance(count, bool) or not isinstance(count, int) or not (0 <= count <= 0xFFFFFFFF)
            or isinstance(offset, bool) or not isinstance(offset, int) or not (0 <= offset <= 0xFFFFFFFFFFFFFFFF)
        ):
            raise ValueError(f"invalid brick integer metadata: {b!r}")
        bmin_f32, bmax_f32 = _validate_bbox_f32(b["bmin"], b["bmax"], "brick bmin", "brick bmax")
        buf.extend(struct.pack("<QIIQ", key, 0, count, offset))
        buf.extend(struct.pack("<3f", *bmin_f32.tolist()) + struct.pack("<3f", *bmax_f32.tolist()))
    _atomic_write(idx_path, lambda f: f.write(buf))


def sha256(path: str) -> str:
    file_path = _check_path(path, "input")
    if not stat.S_ISREG(os.stat(file_path).st_mode):
        raise ValueError(f"expected a regular file for hashing: {file_path}")
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f"expected a regular file for hashing: {file_path}")
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_npy_f64(path: Path, name: str, root: Path | None = None) -> np.ndarray:
    resolved = path.resolve()
    if root is not None:
        try:
            resolved.relative_to(root)
        except ValueError as exc:
            raise ValueError(f"cache file {path} escapes cells directory {root}") from exc
    st = resolved.stat()
    if not stat.S_ISREG(st.st_mode):
        raise ValueError(f"cache path is not a regular file: {path}")
    mm = np.load(resolved, mmap_mode="r", allow_pickle=False)
    try:
        if hasattr(mm, "files"):
            raise ValueError(f"cache path {path} must be a .npy array, got .npz archive")
        return _as_real_f64(mm, name).copy()
    finally:
        close_fn = getattr(mm, "close", None)
        if callable(close_fn):
            close_fn()
        mm_handle = getattr(mm, "_mmap", None)
        if mm_handle is not None:
            mm_handle.close()


def load_cells(cells_dir: str, vel_path: str):
    cdir = Path(_check_path(cells_dir, "cells_dir"))
    if not cdir.is_dir():
        raise ValueError(f"cells directory does not exist: {cdir}")
    croot = cdir.resolve()
    vpath = Path(_check_path(vel_path, "vel"))

    def ld(k: str) -> np.ndarray:
        return _load_npy_f64(cdir / f"cells_{k}.npy", k, root=croot)

    pos = ld("pos_disk")
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError(f"position cache {pos.shape} must have shape (N, 3)")
    n = len(pos)
    vals = {}
    for k in LOG_FIELDS:
        arr = ld(k)
        if arr.shape != (n,):
            raise ValueError(f"field cache {k!r} shape {arr.shape} does not match {n} cells")
        vals[k] = arr
    vel = _load_npy_f64(vpath, "vel")
    if vel.shape != (n, 3):
        raise ValueError(f"velocity cache {vel.shape} does not match {n} cells")
    h = ld("h")
    m = ld("m")
    V = ld("V_cm3")
    for name, arr in (("h", h), ("m", m), ("V_cm3", V)):
        if arr.shape != (n,):
            raise ValueError(f"cache {name!r} shape {arr.shape} does not match {n} cells")
    return pos, h, m, vals, vel, V


def synthetic_cells(n: int, seed: int = 7):
    if isinstance(n, bool) or not isinstance(n, int) or n < 0:
        raise ValueError(f"n must be a non-negative integer, got {n!r}")
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"seed must be an integer, got {seed!r}")
    rng = np.random.default_rng(seed)
    pos = rng.normal(0, 20, (n, 3))
    pos[: n // 4] = rng.normal([60.0, -30.0, 10.0], 2.0, (n // 4, 3))  # an off-centre clump
    h = np.clip(0.05 * (1 + np.linalg.norm(pos, axis=1)) ** 0.7, 0.1, 20.0)
    m = rng.uniform(1e4, 1e6, n)
    vals = {k: 10 ** rng.uniform(-12, 0, n) for k in LOG_FIELDS}
    vals["T"] = 10 ** rng.uniform(4, 7, n)
    vals["Z"] = 10 ** rng.uniform(-2, 0.5, n)
    vals["OVI"][::17] = 0.0  # exercise q = 0
    vel = rng.normal(0, 150, (n, 3))
    V = (4 * np.pi / 3) * (h / 2) ** 3 * KPC_CM ** 3
    return pos, h, m, vals, vel, V


def pack(pos, h, m, vals, vel, V, out: str, manifest: dict | None, source: dict,
         max_brick: int = MAX_BRICK) -> dict:
    t0 = time.time()
    out_raw = _check_path(out, "out")
    if isinstance(max_brick, bool) or not isinstance(max_brick, int) or max_brick <= 0:
        raise ValueError(f"max_brick must be positive, got {max_brick}")
    if not isinstance(vals, dict):
        raise ValueError("vals must be a dict mapping field names to arrays")
    if manifest is not None and not isinstance(manifest, dict):
        raise ValueError("manifest must be a dict or None")
    gas_meta = (manifest or {}).get("gas")
    if gas_meta is not None and not isinstance(gas_meta, dict):
        raise ValueError("manifest['gas'] must be a dict or None")
    hosted = (gas_meta or {}).get("fields")
    if hosted is not None and not isinstance(hosted, dict):
        raise ValueError("manifest['gas']['fields'] must be a dict or None")
    hosted = hosted or {}
    pos = _as_real_f64(pos, "pos")
    h = _as_real_f64(h, "h")
    m = _as_real_f64(m, "m")
    vel = _as_real_f64(vel, "vel")
    V = _as_real_f64(V, "V_cm3")
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError(f"pos must have shape (N, 3), got {pos.shape}")
    n = len(pos)
    if n == 0:
        raise ValueError("Cannot pack zero gas cells")
    if h.shape != (n,) or m.shape != (n,) or V.shape != (n,) or vel.shape != (n, 3):
        raise ValueError(f"input array shapes do not match {n} cells")
    missing_fields = [k for k in LOG_FIELDS if k not in vals]
    if missing_fields:
        raise ValueError(f"missing required fields: {missing_fields}")
    vals = {k: _as_real_f64(vals[k], f"field {k!r}") for k in LOG_FIELDS}
    for k, arr in vals.items():
        if arr.shape != (n,):
            raise ValueError(f"field {k!r} shape {arr.shape} does not match {n} cells")
        if not np.isfinite(arr).all():
            raise ValueError(f"field {k!r} contains non-finite values")
    for name, arr in (("pos", pos), ("h", h), ("m", m), ("vel", vel), ("V_cm3", V)):
        if not np.isfinite(arr).all():
            raise ValueError(f"input {name!r} contains non-finite values")
    if not (h > 0).all():
        raise ValueError("input 'h' must be strictly positive")
    if not (V > 0).all():
        raise ValueError("input 'V_cm3' must be strictly positive")
    if not (m >= 0).all():
        raise ValueError("input 'm' must be non-negative")
    with np.errstate(over="ignore", invalid="ignore"):
        h_vol = 2 * (3 * V / (4 * np.pi)) ** (1 / 3) / KPC_CM
        rel = np.max(np.abs(h_vol - h) / h)
    if not np.isfinite(rel) or rel >= 1e-6:
        raise ValueError(f"h != 2 (3V/4pi)^(1/3) (max rel {rel:.2e}); V is not stored, so this must hold")
    with np.errstate(over="ignore"):
        pos_f32 = pos.astype(np.float32)
        h_f32 = h.astype(np.float32)
        m_f32 = m.astype(np.float32)
    if not (np.isfinite(pos_f32).all() and np.isfinite(h_f32).all() and (h_f32 > 0).all()
            and np.isfinite(m_f32).all()):
        raise ValueError("pos, h, or m overflowed/underflowed when encoded as float32")
    keys = morton_keys(pos)
    order = np.argsort(keys, kind="stable")
    keys = keys[order]
    pos, h, m, vel = pos[order], h[order], m[order], vel[order]
    vals = {k: v[order] for k, v in vals.items()}

    fields = []
    rec = np.zeros(n, RECORD)
    rec["pos"], rec["h"], rec["m"] = pos, h, m
    for i, k in enumerate(LOG_FIELDS):
        v = vals[k]
        pos_v = v[v > 0]
        lo = float(np.floor(np.log10(pos_v.min()) * 10) / 10) if len(pos_v) else 0.0
        hi = float(np.ceil(np.log10(pos_v.max()) * 10) / 10) if len(pos_v) else 1.0
        hi = max(hi, lo + 0.1)
        fmeta = hosted.get(k)
        if fmeta is not None and not isinstance(fmeta, dict):
            raise ValueError(f"manifest field metadata for {k!r} must be a dict or None")
        fmeta = fmeta or {}
        rec["q"][:, i] = quant_log(v, lo, hi)
        fields.append({"name": k, "slot": i, "kind": "intensive" if k in INTENSIVE else "extensive",
                       "encoding": "log10-u16", "lo": lo, "hi": hi,
                       "vmin": fmeta.get("vmin"), "vmax": fmeta.get("vmax")})
    for j, k in enumerate(VEL_FIELDS):
        fmeta = hosted.get(k)
        if fmeta is not None and not isinstance(fmeta, dict):
            raise ValueError(f"manifest field metadata for {k!r} must be a dict or None")
        fmeta = fmeta or {}
        rec["q"][:, 15 + j] = quant_vel(vel[:, j])
        fields.append({"name": k, "slot": 15 + j, "kind": "velocity", "encoding": "linear-u16",
                       "lo": -VEL_LIM, "hi": VEL_LIM,
                       "vmin": fmeta.get("vmin"), "vmax": fmeta.get("vmax")})

    # Round trip within one u16 step (and positions exactly f32).
    for f in fields[:15]:
        q = rec["q"][:, f["slot"]]
        v = vals[f["name"]]
        if not np.all((q > 0) == (v > 0)):
            raise RuntimeError(f"log quantisation sign mismatch for {f['name']!r}")
        nz = q > 0
        if nz.any():
            lv = np.log10(dequant_log(q[nz], f["lo"], f["hi"]))
            ref = np.clip(np.log10(v[nz]), f["lo"], f["hi"])
            step = (f["hi"] - f["lo"]) / (QMAX - 1)
            if np.max(np.abs(lv - ref)) > 0.5 * step + 1e-9:
                raise RuntimeError(f"log quantisation round-trip exceeded half step for {f['name']!r}")
    if np.max(np.abs(dequant_vel(rec["q"][:, 15:]) - np.clip(vel, -VEL_LIM, VEL_LIM))) > 2 * VEL_LIM / QMAX:
        raise RuntimeError("velocity quantisation round-trip exceeded one step")

    # Bricks from the stored f32 values, so the bbox is exactly what a reader decodes.
    p32 = rec["pos"].astype(np.float64)
    h32 = rec["h"].astype(np.float64)
    with np.errstate(over="ignore"):
        lo_s, hi_s = p32 - h32[:, None], p32 + h32[:, None]
        lo_s_f32 = lo_s.astype(np.float32)
        hi_s_f32 = hi_s.astype(np.float32)
    if not (np.isfinite(lo_s_f32).all() and np.isfinite(hi_s_f32).all()):
        raise ValueError("kernel support bounds (pos +- h) overflowed float32")
    bricks = []
    for key, a, c in octree_bricks(keys, max_brick):
        sl = slice(a, a + c)
        bmin_v = np.nextafter(lo_s_f32[sl].min(0), np.float32(-np.inf))
        bmax_v = np.nextafter(hi_s_f32[sl].max(0), np.float32(np.inf))
        if not (np.isfinite(bmin_v).all() and np.isfinite(bmax_v).all()):
            raise ValueError("brick bounding box overflowed float32")
        bricks.append({"key": key, "offset": a, "count": c,
                       "bmin": bmin_v.tolist(),
                       "bmax": bmax_v.tolist(),
                       "r10": float(np.percentile(h32[sl] / 2, 10))})
    covered = np.zeros(n, bool)
    for b in bricks:
        if covered[b["offset"]:b["offset"] + b["count"]].any():
            raise RuntimeError("overlapping brick coverage detected")
        covered[b["offset"]:b["offset"] + b["count"]] = True
    if not covered.all():
        raise RuntimeError("every cell must land in exactly one brick")

    dmin_v = np.nextafter(lo_s_f32.min(0), np.float32(-np.inf))
    dmax_v = np.nextafter(hi_s_f32.max(0), np.float32(np.inf))
    if not (np.isfinite(dmin_v).all() and np.isfinite(dmax_v).all()):
        raise ValueError("domain bounding box overflowed float32")
    dmin = dmin_v.tolist()
    dmax = dmax_v.tolist()

    # Validate JSON metadata strictly before creating output directory or writing binary artifacts.
    meta_prefix = {
        "schema": "cgs-native-pack/1",
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": source,
        "galaxy": (manifest or {}).get("galaxy"),
        "frame": (manifest or {}).get("frame"),
        "kernel": {"name": "cubic_spline", "support": "h", "h": "2 (3V/4pi)^(1/3)",
                   "volume": "V = (4 pi / 3) (h / 2)^3"},
        "record": {"stride": 56, "endian": "little", "layout": "x,y,z,h,m f32 (kpc, kpc, Msun); 18 x u16",
                   "decode_log": "q == 0 -> 0; else 10^(lo + (q - 1) (hi - lo) / 65534)",
                   "decode_linear": "lo + q (hi - lo) / 65535"},
        "fields": fields,
        "n_cells": int(n),
        "domain_half_kpc": DOMAIN_HALF,
        "brick_r10_kpc": [round(b["r10"], 5) for b in bricks],
    }
    json.dumps(meta_prefix, indent=1, allow_nan=False)

    os.makedirs(out_raw, exist_ok=True)
    cgsn, idx = os.path.join(out_raw, "gas.cgsn"), os.path.join(out_raw, "gas.cgs-idx")
    _atomic_write(cgsn, lambda fh: rec.tofile(fh))
    write_idx(idx, bricks, n, dmin, dmax)
    meta = {
        **meta_prefix,
        "files": {name: {"bytes": os.path.getsize(os.path.join(out_raw, name)),
                         "sha256": sha256(os.path.join(out_raw, name))} for name in ("gas.cgsn", "gas.cgs-idx")},
        "pack_seconds": round(time.time() - t0, 2),
    }
    meta_bytes = json.dumps(meta, indent=1, allow_nan=False).encode("utf-8")
    _atomic_write(os.path.join(out_raw, "pack.json"), lambda fh: fh.write(meta_bytes))
    return meta


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--cells", help="dir with cells_{pos_disk,h,V_cm3,m,<fields>}.npy")
    ap.add_argument("--vel", help="cells_vel_disk.npy (same cell order as --cells)")
    ap.add_argument("--manifest", help="hosted manifest_v2.json (frame, vmin/vmax)")
    ap.add_argument("--synthetic", type=int, default=0, help="pack N synthetic cells (test fixture)")
    ap.add_argument("--max-brick", type=int, default=MAX_BRICK, help="max cells per brick")
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    if a.synthetic < 0:
        ap.error("--synthetic must be >= 0")
    if a.max_brick <= 0:
        ap.error("--max-brick must be positive")
    try:
        manifest = None
        if a.manifest:
            man_path = _check_path(a.manifest, "manifest")
            with open(man_path, encoding="utf-8") as mf:
                manifest = json.load(mf)
            if not isinstance(manifest, dict):
                raise ValueError("manifest JSON must be an object")
        if a.synthetic:
            cells = synthetic_cells(a.synthetic)
            source = {"kind": "synthetic", "n": a.synthetic, "seed": 7}
        else:
            if not (a.cells and a.vel):
                ap.error("--cells and --vel are required unless --synthetic")
            cells = load_cells(a.cells, a.vel)
            source = {"kind": "cells_cache", "cells": os.path.abspath(a.cells), "vel": os.path.abspath(a.vel),
                      "manifest": os.path.abspath(a.manifest) if a.manifest else None}
            if manifest is not None:
                source["manifest_sha256"] = sha256(a.manifest)
        meta = pack(*cells, out=a.out, manifest=manifest, source=source, max_brick=a.max_brick)
    except (ValueError, OSError, json.JSONDecodeError, TypeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(json.dumps({"n_cells": meta["n_cells"], "bricks": len(meta["brick_r10_kpc"]),
                      "files": meta["files"], "pack_seconds": meta["pack_seconds"]}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
