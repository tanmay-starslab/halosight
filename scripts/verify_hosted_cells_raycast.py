#!/usr/bin/env python3
"""Check staged bundles end to end: POST /api/hosted/raycast on each against its library sightlines.

    verify_hosted_cells_raycast.py ROOT CACHE_DIR PORT [--rays 8] [--out report.json]

Start `cgs-server` yourself with CGS_BIND=127.0.0.1:PORT CGS_CACHE_DIR=CACHE_DIR (own port, own PID).
This script links every ROOT/hf/<repo>/... file into CACHE_DIR/hf/<repo>/resolve/main/..., where the
server looks for `<catalog baseUrl>gas.cgs1`, and posts with prefer_local so nothing is downloaded.

For every bundle it takes library sightlines of the same object (<cutout dir>/library/sightlines),
re-expresses their box-frame endpoints in the viewer frame (p = R (x - center_kpc), R = [xhat; yhat;
Lhat] of galaxy.json), clips the two-point ray to the 395 kpc the picker allows, casts it, and
compares log N per ion with the library's. Only rays the library does not extend beyond 395 kpc
(half_kpc <= 395) are unclipped; the others are compared too but reported separately, since gas
beyond the 400 kpc cutout is missing from the bundle. Fails if a response is not hosted_option_b,
synthetic, or without tracked element fractions.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import urllib.request
from pathlib import Path

import numpy as np

ORDER = ["HI", "OI", "MgII", "FeII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII", "OVIII", "FeXVII"]
IONS = ["HI", "MgII", "SiII", "CII", "SiIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII"]
LIMIT_KPC = 395.0


def link_cache(root: Path, cache: Path) -> None:
    for gas in (root / "hf").glob("*/**/gas.cgs1"):
        rel = gas.relative_to(root / "hf")
        dst = cache / "hf" / rel.parts[0] / "resolve" / "main" / Path(*rel.parts[1:])
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.unlink(missing_ok=True)
        try:
            os.link(gas, dst)
        except OSError:
            shutil.copyfile(gas, dst)


def clip(p0: np.ndarray, p1: np.ndarray, rad: float):
    """Part of segment p0-p1 inside the sphere of radius rad about the origin, or None."""
    p0 = np.asarray(p0, dtype=np.float64)
    p1 = np.asarray(p1, dtype=np.float64)
    if rad <= 0 or not (np.isfinite(rad) and np.all(np.isfinite(p0)) and np.all(np.isfinite(p1))):
        return None
    d = p1 - p0
    a, b, c = float(d @ d), float(2 * p0 @ d), float(p0 @ p0 - rad**2)
    disc = b * b - 4 * a * c
    if a <= 0 or not np.isfinite(disc) or disc <= 0:
        return None
    t0, t1 = max(0.0, (-b - disc**0.5) / (2 * a)), min(1.0, (-b + disc**0.5) / (2 * a))
    return (p0 + t0 * d, p0 + t1 * d) if t1 > t0 else None


def post(port: int, body: dict) -> dict:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/api/hosted/raycast", data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=600))


def check_object(rec: dict, port: int, nrays: int) -> dict:
    gal = json.loads(Path(rec["galaxy"]).read_text())
    rot, cen = np.array([gal["xhat"], gal["yhat"], gal["Lhat"]]), np.array(gal["center_kpc"])
    sl = sorted((Path(rec["galaxy"]).parent / "library" / "sightlines").glob("*.npz"))
    cands = []
    for f in sl:
        d = np.load(f, allow_pickle=True)
        g = json.loads(str(d["geom"]))
        seg = clip(rot @ (np.array(g["start_kpc"]) - cen), rot @ (np.array(g["end_kpc"]) - cen), LIMIT_KPC)
        if seg is None or np.linalg.norm(seg[1] - seg[0]) < 20:
            continue
        cands.append((g["half_kpc"] > LIMIT_KPC, g["half_kpc"], f, seg, {k: float(d[f"logN_{k}"]) for k in IONS if f"logN_{k}" in d}))
    cands.sort(key=lambda c: (c[0], c[1]))
    rows = []
    for clipped, half, f, (p0, p1), lib in cands[:nrays]:
        body = {"object_id": "cgm-" + rec["id"], "base_url": f"https://huggingface.co/datasets/tanmay-starslab/{rec['repo']}/resolve/main/{rec['path'].rsplit('gas.cgs1', 1)[0]}",
                "p0": p0.tolist(), "p1": p1.tolist(), "num_samples": 2048, "ions": ["HI"], "hi_model": "cloudy",
                "include_flux_true": False, "include_flux_lsf": False, "include_absorbers": False, "prefer_local": True}
        r = post(port, body)
        assert r["source"] == "hosted_option_b" and r["synthetic"] is False, (rec["id"], r["source"], r["synthetic"])
        assert r["abundance_source"] == "tracked_element_fractions", r["abundance_source"]
        hs = {k: float(np.log10(max(v, 1e-30))) for k, v in zip(ORDER, r["column_densities_cm2"])}
        rows.append({"file": f.name, "clipped": bool(clipped), "half_kpc": half, "halosight": hs, "library": lib,
                     "cells": r["num_cells_intersected"], "hi_source": r.get("hi_source"), "cache": r["cache_status"]})
    out = {"id": rec["id"], "suite": rec["suite"], "n_rays": len(rows), "ions": {}}
    for k in IONS:
        for tag, sel in (("unclipped", [r for r in rows if not r["clipped"]]), ("clipped", [r for r in rows if r["clipped"]])):
            dd = np.array([r["halosight"][k] - r["library"][k] for r in sel if r["library"].get(k, 0) > 12])
            if dd.size:
                out["ions"].setdefault(k, {})[tag] = {"n": int(dd.size), "median_dex": float(np.median(dd)), "max_abs_dex": float(np.abs(dd).max())}
    out["rows"] = rows
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("root")
    ap.add_argument("cache")
    ap.add_argument("port", type=int)
    ap.add_argument("--rays", type=int, default=8)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    root = Path(a.root)
    link_cache(root, Path(a.cache))
    reports = []
    for rec_path in sorted((root / "hf").glob("*/**/gas.cgs1.json")):
        rep = check_object(json.loads(rec_path.read_text()), a.port, a.rays)
        reports.append(rep)
        summ = {k: v.get("unclipped") or v.get("clipped") for k, v in rep["ions"].items()}
        print(rep["id"], rep["n_rays"], "rays;", {k: (v["n"], round(v["median_dex"], 2)) for k, v in summ.items() if v}, flush=True)
    Path(a.out or root / "raycast_report.json").write_text(json.dumps(reports, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
