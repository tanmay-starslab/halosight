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
import struct
import sys
import time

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
assert RECORD.itemsize == 56


def split_by_3(a: np.ndarray) -> np.ndarray:
    x = a.astype(np.uint64) & np.uint64(0x1FFFFF)
    for shift, mask in ((32, 0x1F00000000FFFF), (16, 0x1F0000FF0000FF), (8, 0x100F00F00F00F00F),
                        (4, 0x10C30C30C30C30C3), (2, 0x1249249249249249)):
        x = (x | (x << np.uint64(shift))) & np.uint64(mask)
    return x


def morton_keys(pos: np.ndarray) -> np.ndarray:
    """Same quantisation as ``morton3_from_pos`` over [-DOMAIN_HALF, DOMAIN_HALF]^3."""
    t = np.clip((pos.astype(np.float32) + np.float32(DOMAIN_HALF)) / np.float32(2 * DOMAIN_HALF), 0, 1)
    q = np.round(t * np.float32((1 << 21) - 1)).astype(np.uint32)
    return split_by_3(q[:, 0]) | (split_by_3(q[:, 1]) << np.uint64(1)) | (split_by_3(q[:, 2]) << np.uint64(2))


def octree_bricks(keys: np.ndarray, max_cells: int = MAX_BRICK) -> list[tuple[int, int, int]]:
    """Split the sorted key range into octree nodes of <= max_cells. Returns (first_key, start, count)."""
    if max_cells <= 0:
        raise ValueError(f"max_cells must be positive, got {max_cells}")
    out = []
    stack = [(0, 0, len(keys))]  # (depth, start, stop)
    while stack:
        d, a, b = stack.pop()
        if b - a <= max_cells or d >= 21:
            if b > a:
                out.append((d, a, b))
            continue
        shift = np.uint64(3 * (21 - d - 1))
        prefix = keys[a] >> np.uint64(3 * (21 - d)) if d else np.uint64(0)
        bounds = [a]
        for c in range(1, 8):
            lo = ((prefix << np.uint64(3)) | np.uint64(c)) << shift
            bounds.append(a + int(np.searchsorted(keys[a:b], lo, side="left")))
        bounds.append(b)
        for c in range(7, -1, -1):
            stack.append((d + 1, bounds[c], bounds[c + 1]))
    out.sort(key=lambda t: t[1])
    return [(int(keys[a]), a, b - a) for _, a, b in out]


def quant_log(v: np.ndarray, lo: float, hi: float) -> np.ndarray:
    if not (np.isfinite(lo) and np.isfinite(hi) and hi > lo):
        raise ValueError(f"quant_log requires finite lo < hi, got lo={lo!r}, hi={hi!r}")
    with np.errstate(divide="ignore", invalid="ignore"):
        lv = np.log10(v)
    q = 1 + np.round((np.clip(lv, lo, hi) - lo) / (hi - lo) * (QMAX - 1))
    return np.where(v > 0, q, 0).astype(np.uint16)


def dequant_log(q: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return np.where(q > 0, 10.0 ** (lo + (q.astype(np.float64) - 1) * (hi - lo) / (QMAX - 1)), 0.0)


def quant_vel(v: np.ndarray) -> np.ndarray:
    return np.round((np.clip(v, -VEL_LIM, VEL_LIM) + VEL_LIM) / (2 * VEL_LIM) * QMAX).astype(np.uint16)


def dequant_vel(q: np.ndarray) -> np.ndarray:
    return q.astype(np.float64) / QMAX * (2 * VEL_LIM) - VEL_LIM


def write_idx(path: str, bricks, total: int, dmin, dmax) -> None:
    """CGSI v1: 48-byte header, then 48 bytes per brick (key, shard, count, offset, bbox)."""
    with open(path, "wb") as f:
        f.write(b"CGSI" + struct.pack("<III", 1, 1, len(bricks)) + struct.pack("<Q", total))
        f.write(struct.pack("<3f", *dmin) + struct.pack("<3f", *dmax))
        for b in bricks:
            f.write(struct.pack("<QIIQ", b["key"], 0, b["count"], b["offset"]))
            f.write(struct.pack("<3f", *b["bmin"]) + struct.pack("<3f", *b["bmax"]))


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def load_cells(cells_dir: str, vel_path: str):
    def ld(k):
        return np.load(os.path.join(cells_dir, f"cells_{k}.npy"), mmap_mode="r")

    pos = np.asarray(ld("pos_disk"), dtype=np.float64)
    if pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError(f"position cache {pos.shape} must have shape (N, 3)")
    n = len(pos)
    vals = {}
    for k in LOG_FIELDS:
        arr = np.asarray(ld(k), dtype=np.float64)
        if arr.shape != (n,):
            raise ValueError(f"field cache {k!r} shape {arr.shape} does not match {n} cells")
        vals[k] = arr
    vel = np.asarray(np.load(vel_path, mmap_mode="r"), dtype=np.float64)
    if vel.shape != (n, 3):
        raise ValueError(f"velocity cache {vel.shape} does not match {n} cells")
    h = np.asarray(ld("h"), np.float64)
    m = np.asarray(ld("m"), np.float64)
    V = np.asarray(ld("V_cm3"), np.float64)
    for name, arr in (("h", h), ("m", m), ("V_cm3", V)):
        if arr.shape != (n,):
            raise ValueError(f"cache {name!r} shape {arr.shape} does not match {n} cells")
    return pos, h, m, vals, vel, V


def synthetic_cells(n: int, seed: int = 7):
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
    if max_brick <= 0:
        raise ValueError(f"max_brick must be positive, got {max_brick}")
    pos = np.asarray(pos, dtype=np.float64)
    h = np.asarray(h, dtype=np.float64)
    m = np.asarray(m, dtype=np.float64)
    vel = np.asarray(vel, dtype=np.float64)
    V = np.asarray(V, dtype=np.float64)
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
    vals = {k: np.asarray(vals[k], dtype=np.float64) for k in LOG_FIELDS}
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
    hosted = ((manifest or {}).get("gas") or {}).get("fields") or {}
    for i, k in enumerate(LOG_FIELDS):
        v = vals[k]
        pos_v = v[v > 0]
        lo = float(np.floor(np.log10(pos_v.min()) * 10) / 10) if len(pos_v) else 0.0
        hi = float(np.ceil(np.log10(pos_v.max()) * 10) / 10) if len(pos_v) else 1.0
        hi = max(hi, lo + 0.1)
        fmeta = hosted.get(k) or {}
        rec["q"][:, i] = quant_log(v, lo, hi)
        fields.append({"name": k, "slot": i, "kind": "intensive" if k in INTENSIVE else "extensive",
                       "encoding": "log10-u16", "lo": lo, "hi": hi,
                       "vmin": fmeta.get("vmin"), "vmax": fmeta.get("vmax")})
    for j, k in enumerate(VEL_FIELDS):
        fmeta = hosted.get(k) or {}
        rec["q"][:, 15 + j] = quant_vel(vel[:, j])
        fields.append({"name": k, "slot": 15 + j, "kind": "velocity", "encoding": "linear-u16",
                       "lo": -VEL_LIM, "hi": VEL_LIM,
                       "vmin": fmeta.get("vmin"), "vmax": fmeta.get("vmax")})

    # Round trip within one u16 step (and positions exactly f32).
    for f in fields[:15]:
        q = rec["q"][:, f["slot"]]
        v = vals[f["name"]]
        assert np.all((q > 0) == (v > 0)), f["name"]
        nz = q > 0
        if nz.any():
            lv = np.log10(dequant_log(q[nz], f["lo"], f["hi"]))
            ref = np.clip(np.log10(v[nz]), f["lo"], f["hi"])
            step = (f["hi"] - f["lo"]) / (QMAX - 1)
            assert np.max(np.abs(lv - ref)) <= 0.5 * step + 1e-9, f["name"]
    assert np.max(np.abs(dequant_vel(rec["q"][:, 15:]) - np.clip(vel, -VEL_LIM, VEL_LIM))) <= 2 * VEL_LIM / QMAX

    # Bricks from the stored f32 values, so the bbox is exactly what a reader decodes.
    p32 = rec["pos"].astype(np.float64)
    h32 = rec["h"].astype(np.float64)
    lo_s, hi_s = p32 - h32[:, None], p32 + h32[:, None]
    bricks = []
    for key, a, c in octree_bricks(keys, max_brick):
        sl = slice(a, a + c)
        bricks.append({"key": key, "offset": a, "count": c,
                       "bmin": np.nextafter(lo_s[sl].min(0).astype(np.float32), -np.inf).tolist(),
                       "bmax": np.nextafter(hi_s[sl].max(0).astype(np.float32), np.inf).tolist(),
                       "r10": float(np.percentile(h32[sl] / 2, 10))})
    covered = np.zeros(n, bool)
    for b in bricks:
        assert not covered[b["offset"]:b["offset"] + b["count"]].any()
        covered[b["offset"]:b["offset"] + b["count"]] = True
    assert covered.all(), "every cell must land in exactly one brick"

    os.makedirs(out, exist_ok=True)
    cgsn, idx = os.path.join(out, "gas.cgsn"), os.path.join(out, "gas.cgs-idx")
    rec.tofile(cgsn)
    dmin = np.nextafter(lo_s.min(0).astype(np.float32), -np.inf).tolist()
    dmax = np.nextafter(hi_s.max(0).astype(np.float32), np.inf).tolist()
    write_idx(idx, bricks, n, dmin, dmax)
    meta = {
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
        "files": {name: {"bytes": os.path.getsize(os.path.join(out, name)),
                         "sha256": sha256(os.path.join(out, name))} for name in ("gas.cgsn", "gas.cgs-idx")},
        "pack_seconds": round(time.time() - t0, 2),
    }
    with open(os.path.join(out, "pack.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1, allow_nan=False)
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
            with open(a.manifest, encoding="utf-8") as mf:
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
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(json.dumps({"n_cells": meta["n_cells"], "bricks": len(meta["brick_r10_kpc"]),
                      "files": meta["files"], "pack_seconds": meta["pack_seconds"]}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
