#!/usr/bin/env python3
"""Star / dust shader parity against the CGM Atlas, no network.

Renders three small synthetic star + gas cubes through a standalone WebGL2 host with (1) the FINAL fragment shader of the
HaloSight CGM viewer (its real patch chain, run in node) and (2) compares to the committed reference PNGs, which were rendered
the same way from the CGM Atlas viewer's final shader (fixtures/atlas_parity/atlas_final.frag, cgm-atlas e8f7ccd). Deterministic
software GL (SwiftShader), same flags every run. Fails when the mean abs difference exceeds 2 (0-255) or more than 0.5% of pixels
differ by over 24.

  python scripts/e2e_atlas_parity.py                    # compare
  python scripts/e2e_atlas_parity.py --update-reference # re-render the references from atlas_final.frag
  python scripts/e2e_atlas_parity.py --out DIR          # also write the HaloSight frames
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "scripts" / "tests" / "fixtures" / "atlas_parity"
FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-vsync"]
N = 32
MEAN_TOL, PIX_TOL, PIX_FRAC = 2.0, 24, 0.005


def star_cube(peak, dust=False, sentinel=False, scale=1.0):
    """RGBA bytes: exponential disk (R,G,B codes over one range [2, 8] log10) with an optional dust lane in alpha."""
    ax = (np.arange(N) + 0.5) / N * 2 - 1
    z, y, x = np.meshgrid(ax, ax, ax, indexing="ij")  # array index order z, y, x -> texture r,t,s = x fastest
    r = np.hypot(x, y) / 0.6
    ang = np.exp(-r) * np.exp(-0.5 * (z / 0.12) ** 2) + 0.15 * np.exp(-((x * x + y * y + z * z) / 0.08))
    lum = ang * peak
    lg = np.log10(np.maximum(lum, 1.0))
    q = 1 + np.round(254 * (np.clip(lg, 2, 8) - 2) / 6)
    q = np.where(lum < 1e2, 0, q)
    out = np.zeros((N, N, N, 4), np.uint8)
    out[..., 0] = q
    out[..., 1] = np.round(q * 0.93)
    out[..., 2] = np.round(q * (0.8 + 0.2 * np.exp(-r)))  # younger (bluer) toward the centre
    if sentinel:
        out[..., 3] = 255
    elif dust:
        kap = 10 ** (-1.5 + 2.2 * np.exp(-r) * np.exp(-0.5 * ((z - 0.03 * np.sin(5 * x)) / 0.1) ** 2))
        out[..., 3] = np.clip(1 + np.round(253 * (np.log10(kap) + 4.5) / 6), 1, 254)
        out[..., 3] = np.where(r > 1.4, 0, out[..., 3])
    return (out * scale if scale != 1.0 else out).astype(np.uint8).ravel().tolist()


def gas_cube():
    ax = (np.arange(N) + 0.5) / N * 2 - 1
    z, y, x = np.meshgrid(ax, ax, ax, indexing="ij")
    v = np.exp(-np.hypot(x, y) / 0.7) * np.exp(-0.5 * (z / 0.25) ** 2)
    return (1 + np.round(254 * np.clip(v, 0, 1))).astype(np.uint8).ravel().tolist()


EMPTY_S, EMPTY_G = None, None
# The Atlas analytic dust disk (cubes with no deposited dust) is NOT compared: HaloSight removed it on purpose (#1436, no fixed 22 kpc sheet).
# name -> (cube spec, uniform overrides). Camera: edge-on from +x.
CASES = {
    "dust_lane": dict(zc=140, fov=40, stars=[dict(peak=1e5, dust=True)], have=[1, 0, 0], ox=dict(uDustObj=1)),
    "lod_band": dict(zc=300, fov=20, stars=[dict(peak=1e4, dust=True), dict(peak=1e5, dust=True)], have=[1, 1, 0], ox=dict(uDustObj=1, uPxAng=0.012)),
    "faint_halo": dict(zc=140, fov=40, stars=[dict(peak=1.5e4, dust=True)], have=[1, 0, 0], ox=dict(uDustObj=1)),
}
COMMON = dict(uStarMix=0.9, uGasMix=0.85, uCompMode=1, uStarFloor=0.035, uStarSat=1.3, uGasW=1.0, uOccRange=[0.08, 0.25], uStarQ=8,
              uStarS0=10 ** (0.4 * (36.57212566588 - 22.3 - 0.4)), uStarBal=[1, 1, 1], uSpv=1, uExact=1, uAccW=1, uDust=1, uDustVec=[0.58, 0.78, 1.15],
              uDustScat=0.45, uStarCrisp=1, uStarBloom=0, uGasIsNH=1, uLumaLift=0, uMode=0, uKind=0, uWin=[19, 22.5], uOpacity=1.0, uGasRange=[-6, -1],
              uGasHave=[1, 0, 0], uHalf=[40, 20, 10], uBoxHalf=40, uL1Half=20, uN=N, uMask0=1e9, uStarRange0=[2, 8], uStarRange1=[2, 8],
              uStarRange2=[2, 8], uLodC=[1.0, 0.75], uClipMin=[-1, -1, -1], uClipMax=[1, 1, 1], uMacN=0, uFrame=0, uNear=[0, 0],
              uCamDisk=[0, 0, 0], uOrtho=0, uBg=[5 / 255, 7 / 255, 11 / 255])


def uniforms(defaults, case):
    u = dict(defaults)
    u.update(COMMON)
    u.update(case["ox"])
    u["uStarHave"] = case["have"]
    u["uCamDisk"] = [case["zc"], 0, 0]
    return u


def run_node(vrel, rrel, root, frag, defs):
    node = shutil.which("node")
    if not node:
        sys.exit("node not found")
    subprocess.run([node, str(FIX / "dump_shader.mjs"), str(root), vrel, rrel, str(frag), str(defs)], check=True)


def render(frag, defs, out_dir):
    from playwright.sync_api import sync_playwright
    import os
    exe = os.environ.get("CGS_CHROME") or None
    frag_s = Path(frag).read_text()
    defaults = json.loads(Path(defs).read_text())
    res = {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=FLAGS, executable_path=exe)
        pg = b.new_page(viewport={"width": 200, "height": 200})
        pg.goto((FIX / "harness.html").as_uri())
        renderer = pg.evaluate("()=>{const g=document.createElement('canvas').getContext('webgl2');return g?g.getParameter(g.VERSION):'none'}")
        if renderer == "none":
            sys.exit("no WebGL2 in this browser")
        for name, case in CASES.items():
            stars = [star_cube(**s) for s in case["stars"]] + [None] * (3 - len(case["stars"]))
            cube = dict(n=N, zc=case["zc"], fov=case["fov"], star=stars, gas=[gas_cube(), None, None])
            rgba = np.array(pg.evaluate("([f,u,c])=>window.renderCase(f,u,c)", [frag_s, uniforms(defaults, case), cube]), np.uint8).reshape(96, 96, 4)
            res[name] = rgba[::-1, :, :3]
        b.close()
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--update-reference", action="store_true")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    tmp = Path(__import__("tempfile").mkdtemp(prefix="atlas-parity-"))
    if a.update_reference:
        shutil.copy(FIX / "atlas_final.frag", tmp / "f.frag")
        (tmp / "d.json").write_text((FIX / "atlas_defaults.json").read_text())
        for k, im in render(tmp / "f.frag", tmp / "d.json", tmp).items():
            Image.fromarray(im).save(FIX / f"ref_{k}.png")
        print("references written")
        return 0
    run_node("portals/cgm/js/viewer3d.js", "portals/shared/js/raymarch.js", ROOT, tmp / "hs.frag", tmp / "hs.json")
    bad = 0
    for k, im in render(tmp / "hs.frag", tmp / "hs.json", tmp).items():
        ref = np.array(Image.open(FIX / f"ref_{k}.png").convert("RGB"), np.int16)
        d = np.abs(im.astype(np.int16) - ref)
        mean, frac = float(d.mean()), float((d.max(axis=2) > PIX_TOL).mean())
        ok = mean <= MEAN_TOL and frac <= PIX_FRAC
        print(f"{'ok  ' if ok else 'FAIL'} {k:14s} mean abs diff {mean:6.2f} (<= {MEAN_TOL})  pixels >{PIX_TOL}: {100*frac:5.2f}% (<= {100*PIX_FRAC}%)  ref mean {ref.mean():.1f}")
        bad += not ok
        if a.out:
            a.out.mkdir(parents=True, exist_ok=True)
            Image.fromarray(im).save(a.out / f"hs_{k}.png")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
