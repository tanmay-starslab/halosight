#!/usr/bin/env python3
"""Rebuild the committed tiny conformance fixture (16^3 cubes, real tng50-viz/2 layout, exact gzip copy, dust alpha, cells files).

    python scripts/tests/fixtures/conformance/build_fixture.py        # rewrites scripts/tests/fixtures/conformance/tiny/
"""
from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
N = 16


def parts_png(raw: np.ndarray, out: Path, stem: str, rgba: bool) -> dict:
    """Write the 4 lossless WebP atlas parts of an (n,n,n,4) cube; returns {paths, bytes, sha256} (paths relative to the viz dir)."""
    paths, sizes, shas = [], [], []
    for pi in range(4):
        img = np.zeros((4 * N, 16 * N, 4), np.uint8)
        for k in range(pi * 64, min(N, pi * 64 + 64)):
            s = k & 63
            img[(s >> 4) * N:(s >> 4) * N + N, (s & 15) * N:(s & 15) * N + N] = raw[k]
        rel = f"{stem}.p{pi}.webp"
        (out / rel).parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(img, "RGBA").save(out / rel, lossless=True, exact=True)
        b = (out / rel).read_bytes()
        paths.append(rel), sizes.append(len(b)), shas.append(hashlib.sha256(b).hexdigest())
    return {"paths": paths, "bytes": sizes, "sha256": shas}


def cube(raw: np.ndarray, out: Path, stem_fmt: str, ext: str, gas: bool, vmin: float, vmax: float) -> dict:
    flat = (raw[..., 0] if gas else raw).tobytes()
    sha = hashlib.sha256(flat).hexdigest()
    stem = stem_fmt.format(id=sha[:12])
    gzb = gzip.compress(flat, 9, mtime=0)
    (out / f"{stem}.{ext}.gz").write_bytes(gzb)
    return {"vmin": vmin, "vmax": vmax, "raw_bytes": len(flat), "raw_sha256": sha, "webp": parts_png(raw, out, stem, True),
            "gz": {"path": f"{stem}.{ext}.gz", "bytes": len(gzb), "sha256": hashlib.sha256(gzb).hexdigest()}}


def build(dst: Path) -> None:
    rng = np.random.default_rng(7)
    viz = dst / "viz"
    real = json.loads((ROOT / "portals" / "cgm" / "data" / "viz" / "manifest_v2.json").read_text())
    (viz / "gas" / "L0").mkdir(parents=True, exist_ok=True)
    (viz / "stars" / "S0").mkdir(parents=True, exist_ok=True)
    q = rng.integers(0, 256, (N, N, N), dtype=np.uint8)
    gas = np.stack([q, q, q, np.full_like(q, 255)], -1)
    star = rng.integers(0, 256, (N, N, N, 4), dtype=np.uint8)
    star[..., 3] = np.where(rng.random((N, N, N)) < 0.3, 0, rng.integers(1, 255, (N, N, N)))   # dust alpha, RGB kept under alpha 0
    nh = dict(real["gas"]["fields"]["nH"])
    nh["cubes"] = {"L0": cube(gas, viz, "gas/L0/nH.{id}", "u8", True, nh["vmin"], nh["vmax"])}
    lv = {"half_kpc": 8.0, "n": N, "voxel_kpc": 1.0, "r_mask_kpc": 8.0}
    man = {k: real[k] for k in ("schema", "created", "generator", "galaxy", "frame", "order", "kernel", "encoding", "formats")}
    man["levels"] = {"L0": lv, "S0": dict(lv)}
    man["gas"] = {"levels": ["L0"], "fields": {"nH": nh}}
    st = {k: real["stars"][k] for k in ("bands", "units", "photometry", "exclude", "display")}
    man["stars"] = {"levels": ["S0"], **st, "cubes": {"S0": cube(star, viz, "stars/S0/gri.{id}", "rgba", False, -8.6, 6.2)}}
    (viz / "manifest_v2.json").write_text(json.dumps(man, indent=1))
    cells = dst / "cells"
    cells.mkdir(exist_ok=True)
    blob = rng.bytes(4096)
    (cells / "gas.cgs1").write_bytes(blob)
    (cells / "gas.cgs1.json").write_text(json.dumps({"bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}))
    (cells / "gas.cgsb").write_bytes(rng.bytes(512))
    (cells / "gas.cgsb-idx").write_bytes(rng.bytes(64))
    (cells / "gas.cgsb.json").write_text(json.dumps({"schema": "cgs-bricked/1"}))


if __name__ == "__main__":
    import shutil
    d = HERE / "tiny"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    build(d)
    print("wrote", d, sum(f.stat().st_size for f in d.rglob("*") if f.is_file()), "bytes")
