"""Offline fixtures for scripts/e2e_hosted_galaxy_smoke.py: tiny hosted 3D packs (tng50-viz/2) built at run time.

The manifest is derived from the portal's own committed manifest (portals/<scale>/data/viz/manifest_v2.json), so it
keeps the real schema; only the cubes are replaced by n = 16 synthetic ones, two gas and two star levels, and three
gas fields no viewer can draw are added (rho, OVIII, Pth, as the real hosted packs list). Star cubes keep RGB under
alpha = 0, which only a lossless decode returns. Nothing here touches the network.
"""

from __future__ import annotations

import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
from typing import Dict, Tuple

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parent.parent
N = 16  # cube edge; atlas part = 16 n x 4 n px, only part 0 carries slices (k >> 6 == 0)
GAS_LEVELS = ("L0", "L1")
STAR_LEVELS = ("S0", "S1")
GAS_FIELDS = ("nH", "T", "Z", "HI", "OVI")
UNKNOWN_FIELDS = ("rho", "OVIII", "Pth")  # not in the viewer's field lists: must be skipped, not fatal
STAR_ALPHA0_RGB = (200, 120, 60)  # colour kept under alpha = 0 in the star cubes
DREAMS_FIELDS = ("nH", "T", "Z", "HI", "CIV", "OVI")  # the fields of the hosted DREAMS cubes


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _webp(img: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(img, "RGBA").save(buf, "WEBP", lossless=True, exact=True)  # exact: keep RGB under alpha 0
    return buf.getvalue()


def pack_atlas(raw: np.ndarray, kind: str) -> list:
    """Inverse of vizdata.js atlasToRaw. raw: (n, n, n, C) indexed [k][j][i]; -> 4 RGBA part images (4n x 16n x 4)."""
    n = raw.shape[0]
    parts = [np.zeros((4 * n, 16 * n, 4), np.uint8) for _ in range(4)]
    for k in range(n):
        s, p = k & 63, parts[k >> 6]
        x0, y0 = (s & 15) * n, (s >> 4) * n
        tile = raw[k]
        if kind == "stars":
            p[y0:y0 + n, x0:x0 + n] = tile
        else:
            p[y0:y0 + n, x0:x0 + n, :3] = tile[..., None]
            p[y0:y0 + n, x0:x0 + n, 3] = 255
    return parts


def gas_cube(seed: int) -> np.ndarray:
    """A smooth blob in q = 1..255 (0 = empty), shape (n, n, n)."""
    g = np.linspace(-1, 1, N)
    x, y, z = np.meshgrid(g, g, g, indexing="ij")
    q = 1 + 253 * np.exp(-((x - 0.1 * (seed % 3)) ** 2 + y**2 + z**2) / 0.25)
    q[(x > 0.9) & (y > 0.9)] = 0  # a few empty voxels
    return np.round(q).astype(np.uint8)


def star_cube() -> np.ndarray:
    """RGBA (n, n, n, 4). A core of opaque voxels, a shell with alpha 0 whose RGB is not zero (the hosted-pack case)."""
    g = np.linspace(-1, 1, N)
    x, y, z = np.meshgrid(g, g, g, indexing="ij")
    r = np.sqrt(x**2 + y**2 + z**2)
    out = np.zeros((N, N, N, 4), np.uint8)
    core, shell = r < 0.45, (r >= 0.45) & (r < 0.8)
    out[core] = (255, 220, 160, 255)
    out[shell] = (*STAR_ALPHA0_RGB, 0)
    out[(r >= 0.8) & (r < 0.9)] = (90, 60, 40, 128)  # dust alpha, so the atlas decode keeps the alpha channel
    return out


class Pack:
    """One hosted object: manifest dict plus {relative path: bytes}. Star gz copies are listed but never served."""

    def __init__(self, scale: str, raw_id: str, template: dict):
        m = copy.deepcopy(template)
        m["galaxy"]["subhalo_id"] = raw_id
        m["generator"] = {"fixture": "e2e_hosted_fixtures"}
        m.pop("luts", None)
        # ISM picker objects are real cell bundles: gas only, gzip-only cubes, their own field list (nH, T, velocity).
        # The fixture keeps that shape, so the smoke test takes the same path as the real objects.
        self.gas_only = not m["stars"].get("levels")
        gas_levels = tuple(m["gas"]["levels"]) if self.gas_only else GAS_LEVELS
        star_levels = () if self.gas_only else STAR_LEVELS
        if not self.gas_only:
            m["gas"].pop("vectors", None)
        m["levels"] = {L: dict(m["levels"][L], n=N, voxel_kpc=2 * m["levels"][L]["half_kpc"] / N) for L in gas_levels + star_levels}
        m["gas"]["levels"], m["stars"]["levels"] = list(gas_levels), list(star_levels)
        self.files: Dict[str, bytes] = {}
        self.never_served = set()
        fields = {k: m["gas"]["fields"][k] for k in (tuple(m["gas"]["fields"]) if self.gas_only else GAS_FIELDS)}
        for i, (k, f) in enumerate(fields.items()):
            f["cubes"] = {L: self._cube(f"gas/{L}/{k}", "gas", gas_cube(i), f["vmin"], f["vmax"], f["cubes"][L]) for L in gas_levels}
        for k in UNKNOWN_FIELDS:
            fields[k] = dict(copy.deepcopy(fields["nH"]), label=k, cubes={})
        m["gas"]["fields"] = fields
        m["stars"]["cubes"] = {L: self._cube(f"stars/{L}/gri", "stars", star_cube(), 0.0, 10.0, m["stars"]["cubes"][L]) for L in star_levels}
        self.manifest = m

    def _cube(self, stem: str, kind: str, raw: np.ndarray, vmin: float, vmax: float, tmpl: dict) -> dict:
        flat = raw.reshape(-1) if kind == "gas" else raw.reshape(-1, 4).reshape(-1)
        rawb = flat.tobytes()
        sha = _sha(rawb)
        id12, ext = sha[:12], "rgba" if kind == "stars" else "u8"
        paths, sizes, shas = [], [], []
        for i, img in enumerate([] if self.gas_only else pack_atlas(raw, kind)):
            b, p = _webp(img), f"{stem}.{id12}.p{i}.webp"
            self.files[p] = b
            paths.append(p), sizes.append(len(b)), shas.append(_sha(b))
        gz = gzip.compress(rawb, 9, mtime=0)
        gz_path = f"{stem}.{id12}.{ext}.gz"
        if kind == "stars":
            self.never_served.add(gz_path)  # 404 on purpose: a lossy WebP decode then has no gzip copy to fall back on
        else:
            self.files[gz_path] = gz
        # stats and deposit are descriptive; the ISM, ICM and IGM viewers insist on them, so they are kept from the template
        keep = {k: tmpl[k] for k in ("stats", "deposit") if k in tmpl}
        cube = {**keep, "vmin": vmin, "vmax": vmax, "raw_bytes": len(rawb), "raw_sha256": sha,
                "gz": {"path": gz_path, "bytes": len(gz), "sha256": _sha(gz)}}
        if not self.gas_only:
            cube["webp"] = {"paths": paths, "bytes": sizes, "sha256": shas}
        return cube

    def manifest_json(self) -> bytes:
        return json.dumps(self.manifest).encode()

    def read(self, rel: str) -> Tuple[int, bytes]:
        if rel == "viz/manifest_v2.json":
            return 200, self.manifest_json()
        rel = rel[len("viz/"):] if rel.startswith("viz/") else rel
        if rel in self.files:
            return 200, self.files[rel]
        return 404, b"not hosted"


def load_template(scale: str) -> dict:
    return json.loads((REPO / "portals" / scale.lower() / "data" / "viz" / "manifest_v2.json").read_text())


def dreams_template(cgm_template: dict) -> dict:
    """The shape of a hosted DREAMS pack in the CGM tab: one gas level, six fields, gzip-only cubes, no star cubes, no velocity."""
    m = copy.deepcopy(cgm_template)
    m["stars"]["levels"], m["stars"]["cubes"] = [], {}
    m["gas"]["levels"] = ["L0"]
    m["gas"].pop("vectors", None)
    m["gas"]["fields"] = {k: m["gas"]["fields"][k] for k in DREAMS_FIELDS}
    return m
