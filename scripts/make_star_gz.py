#!/usr/bin/env python3
"""Data fix for the lossy star-cube decode: write the missing `.rgba.gz` copy of every star cube from its lossless WebP parts.

A browser whose WebP decode premultiplies alpha (WKWebView, or any worker without WebGL) loses the star RGB under dust alpha, fails the
sha256 check and, for a galaxy without a gzip copy, draws wrong stars. Pillow decodes the same parts with straight alpha, so this rebuilds
the exact bytes (layout of vizdata.atlasToRaw), verifies them against manifest `raw_sha256`, and writes them where `cube.gz.path` points.
Nothing is uploaded; copy OUT/ to the dataset yourself.

  python scripts/make_star_gz.py MANIFEST.json DATA_ROOT OUT [--level S1]
  python scripts/make_star_gz.py --selftest
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def atlas_to_raw(parts: list[np.ndarray], n: int) -> np.ndarray:
    """4 RGBA arrays (4n, 16n, 4) -> (n, n, n, 4) bytes; slice k in part k>>6, tile (col s%16, row s>>4), s = k&63."""
    has_dust = any((p[..., 3] < 255).any() for p in parts)
    out = np.zeros((n, n, n, 4), np.uint8)
    for k in range(n):
        s = k & 63
        tile = parts[k >> 6][(s >> 4) * n:(s >> 4) * n + n, (s & 15) * n:(s & 15) * n + n]
        out[k] = tile
        if not has_dust:   # legacy cubes: alpha 255 where any colour is lit (vizdata.atlasToRaw)
            out[k, ..., 3] = np.where(tile[..., :3].any(axis=-1), 255, 0)
    return out


def rebuild(cube: dict, n: int, root: Path) -> bytes:
    parts = [np.array(Image.open(root / p).convert("RGBA")) for p in cube["webp"]["paths"]]
    raw = atlas_to_raw(parts, n).tobytes()
    if hashlib.sha256(raw).hexdigest() != cube["raw_sha256"]:
        raise SystemExit(f"sha256 mismatch for {cube['webp']['paths'][0]}: not writing a gzip copy of inexact bytes")
    return raw


def selftest() -> None:
    n = 16
    rng = np.random.default_rng(1)
    raw = rng.integers(0, 256, (n, n, n, 4), dtype=np.uint8)
    raw[..., 3] = np.where(rng.random((n, n, n)) < 0.3, 0, rng.integers(1, 255, (n, n, n)))   # dust alpha incl. 0 with RGB under it
    W, H = 16 * n, 4 * n
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        paths = []
        for pi in range(4):
            img = np.zeros((H, W, 4), np.uint8)
            for k in range(pi * 64, min(n, pi * 64 + 64)):
                s = k & 63
                img[(s >> 4) * n:(s >> 4) * n + n, (s & 15) * n:(s & 15) * n + n] = raw[k]
            Image.fromarray(img, "RGBA").save(Path(d) / f"p{pi}.webp", lossless=True, exact=True)
            paths.append(f"p{pi}.webp")
        cube = {"webp": {"paths": paths}, "raw_sha256": hashlib.sha256(raw.tobytes()).hexdigest()}
        assert rebuild(cube, n, Path(d)) == raw.tobytes(), "round trip is not exact"
    print("selftest ok: RGB under alpha 0 survives the Pillow decode")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("manifest", nargs="?")
    ap.add_argument("root", nargs="?")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--level")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        selftest()
        return 0
    if not (a.manifest and a.root and a.out):
        ap.error("MANIFEST DATA_ROOT OUT required")
    man = json.loads(Path(a.manifest).read_text())
    for lv, cube in man["stars"]["cubes"].items():
        if a.level and lv != a.level:
            continue
        n = man["levels"][lv]["n"]
        dst = Path(a.out) / cube["gz"]["path"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(gzip.compress(rebuild(cube, n, Path(a.root)), 6))
        print("wrote", dst)
    return 0


if __name__ == "__main__":
    sys.exit(main())
