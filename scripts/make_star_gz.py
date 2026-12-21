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
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def atlas_to_raw(parts: list[np.ndarray], n: int) -> np.ndarray:
    """4 RGBA arrays (4n, 16n, 4) -> (n, n, n, 4) bytes; slice k in part k>>6, tile (col s%16, row s>>4), s = k&63."""
    if isinstance(n, bool) or not isinstance(n, int) or n <= 0:
        raise ValueError(f"cube dimension n must be a positive integer, got {n!r}")
    if not parts:
        raise ValueError("parts must be non-empty")
    for idx, p in enumerate(parts):
        if p.ndim != 3 or p.shape[2] != 4 or p.dtype != np.uint8:
            raise ValueError(f"atlas part {idx} must be uint8 RGBA (H, W, 4), got shape={p.shape} dtype={p.dtype}")
    has_dust = any((p[..., 3] < 255).any() for p in parts)
    out = np.zeros((n, n, n, 4), np.uint8)
    for k in range(n):
        part_idx = k >> 6
        if part_idx >= len(parts):
            raise ValueError(f"missing atlas part {part_idx} for slice {k} (have {len(parts)} parts)")
        s = k & 63
        y0, x0 = (s >> 4) * n, (s & 15) * n
        part = parts[part_idx]
        if y0 + n > part.shape[0] or x0 + n > part.shape[1]:
            raise ValueError(f"atlas part {part_idx} shape {part.shape} too small for slice {k} tile [{y0}:{y0 + n}, {x0}:{x0 + n}]")
        tile = part[y0:y0 + n, x0:x0 + n]
        out[k] = tile
        if not has_dust:   # legacy cubes: alpha 255 where any colour is lit (vizdata.atlasToRaw)
            out[k, ..., 3] = np.where(tile[..., :3].any(axis=-1), 255, 0)
    return out


def rebuild(cube: dict, n: int, root: Path) -> bytes:
    if not isinstance(cube, dict):
        raise ValueError("cube entry must be an object")
    webp = cube.get("webp")
    paths = webp.get("paths") if isinstance(webp, dict) else None
    if not isinstance(paths, (list, tuple)) or not paths or not all(isinstance(p, str) and p for p in paths):
        raise ValueError("cube entry is missing non-empty webp.paths")
    expected_sha = cube.get("raw_sha256")
    if not isinstance(expected_sha, str) or not expected_sha:
        raise ValueError("cube entry is missing raw_sha256")
    parts = []
    for p in paths:
        img_path = root / p
        if not img_path.is_file():
            raise ValueError(f"missing atlas WebP part: {img_path}")
        with Image.open(img_path) as im:
            parts.append(np.array(im.convert("RGBA")))
    raw = atlas_to_raw(parts, n).tobytes()
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        raise SystemExit(f"sha256 mismatch for {paths[0]}: not writing a gzip copy of inexact bytes")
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


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("manifest", nargs="?")
    ap.add_argument("root", nargs="?")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--level")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        selftest()
        return 0
    if not (a.manifest and a.root and a.out):
        ap.error("MANIFEST DATA_ROOT OUT required")
    try:
        man = json.loads(Path(a.manifest).read_text(encoding="utf-8"))
        if not isinstance(man, dict):
            raise ValueError("manifest JSON must be an object")
        stars = man.get("stars")
        cubes = stars.get("cubes") if isinstance(stars, dict) else None
        levels = man.get("levels")
        if not isinstance(cubes, dict):
            raise ValueError("manifest is missing stars.cubes object")
        if not isinstance(levels, dict):
            raise ValueError("manifest is missing levels object")
        matched = 0
        for lv, cube in cubes.items():
            if a.level and lv != a.level:
                continue
            matched += 1
            lv_meta = levels.get(lv)
            n = lv_meta.get("n") if isinstance(lv_meta, dict) else None
            if isinstance(n, bool) or not isinstance(n, int) or n <= 0:
                raise ValueError(f"manifest levels[{lv!r}].n must be a positive integer")
            gz_meta = cube.get("gz") if isinstance(cube, dict) else None
            gz_rel = gz_meta.get("path") if isinstance(gz_meta, dict) else None
            if not isinstance(gz_rel, str) or not gz_rel:
                raise ValueError(f"manifest stars.cubes[{lv!r}] is missing gz.path")
            dst = Path(a.out) / gz_rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(gzip.compress(rebuild(cube, n, Path(a.root)), 6))
            print("wrote", dst)
        if a.level and matched == 0:
            raise ValueError(f"level {a.level!r} not found in manifest stars.cubes")
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
