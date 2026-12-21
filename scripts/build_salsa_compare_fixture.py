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
import glob
import gzip
import io
import json
import os
import sys
import time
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


def api_get(path: str, key: str, tries: int = 8) -> bytes:
    cached = CACHE / path.replace("/", "_").replace("?", "_") if CACHE else None
    if cached and cached.exists():
        return cached.read_bytes()
    req = urllib.request.Request(API + path, headers={"api-key": key})
    for k in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                raw = r.read()
            if cached:
                cached.write_bytes(raw)
            return raw
        except Exception as exc:  # the TNG server often answers 504 on cold files; back off and retry
            if k == tries - 1:
                raise RuntimeError(f"TNG API request failed: {path}: {exc}") from exc
            time.sleep(15 * (k + 1))
    raise AssertionError


def h5_from_bytes(raw: bytes) -> h5py.File:
    return h5py.File(io.BytesIO(raw), "r")


def ray_index(ix: int, iy: int, n: int = 1000, tiles: int = 4) -> int:
    """Global index on temet's 4 x 4-tiled n1000d2-fullbox grid (`uniform_fullbox_ray_index`)."""
    t = n // tiles
    return ((ix // t) * tiles + iy // t) * t * t + (ix % t) * t + iy % t


class Snapshot:
    """Random access to PartType0 fields by global cell index across the chunk files."""

    def __init__(self, snapdir: str):
        files = glob.glob(os.path.join(snapdir, f"snap*_{SNAP:03d}.*.hdf5")) or glob.glob(
            os.path.join(snapdir, f"snapshot-{SNAP}.*.hdf5")
        )
        self.files = sorted(files, key=lambda p: int(p.rsplit(".", 2)[1]))
        if not self.files:
            raise SystemExit(f"no snapshot {SNAP:03d} chunk files found in {snapdir}")
        with h5py.File(self.files[0], "r") as f:
            h = dict(f["Header"].attrs)
        nfiles = int(h["NumFilesPerSnapshot"])
        if len(self.files) != nfiles:
            raise SystemExit(f"expected {nfiles} chunk files, found {len(self.files)}")
        self.header = h
        counts = []
        for p in self.files:
            with h5py.File(p, "r") as f:
                counts.append(int(f["Header"].attrs["NumPart_ThisFile"][0]))
        self.offsets = np.concatenate([[0], np.cumsum(np.array(counts, dtype=np.int64))])
        total = int(h["NumPart_Total"][0]) + (int(h["NumPart_Total_HighWord"][0]) << 32)
        if int(self.offsets[-1]) != total:
            raise SystemExit(f"chunk counts sum to {self.offsets[-1]}, header says {total}")

    def read(self, inds: np.ndarray, fields: dict[str, tuple[str, int | None]]) -> dict[str, np.ndarray]:
        inds = np.asarray(inds, dtype=np.int64)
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
                    vals = d[local] if col is None else d[local, col]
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
    with h5_from_bytes(api_get(f"{RAY_FILE}?index={index}", key)) as f:
        return {
            "cell_inds": f["cell_inds"][()].astype(np.int64),
            "dl": f["rays_dl"][()].astype(np.float64),
            "ray_pos": f["ray_pos"][()].astype(np.float64),
            "total_dl": float(f.attrs["total_dl"]),
        }


def check_geometry(ray: dict, cells: dict, box: float) -> None:
    """The looked-up cells must lie on the published ray: path lengths sum to the box, and every
    cell generator is within a few cell radii of the ray (x, y) and of its segment along z."""
    if ray["dl"].size == 0 or not np.isfinite(ray["total_dl"]) or ray["total_dl"] <= 0:
        raise SystemExit("empty ray or non-finite/non-positive total_dl")
    dl_sum = float(ray["dl"].sum())
    if not np.isfinite(dl_sum) or abs(dl_sum - ray["total_dl"]) > 1e-3 * ray["total_dl"]:
        raise SystemExit(f"path lengths sum to {dl_sum}, expected {ray['total_dl']}")

    def pdist(a, b):
        d = np.abs(a - b)
        return np.minimum(d, box - d)

    r_cell = np.cbrt(3.0 * cells["mass"] / cells["density"] / (4.0 * np.pi))  # ckpc/h
    r_xy = np.hypot(pdist(cells["x_pos"], ray["ray_pos"][0]), pdist(cells["y_pos"], ray["ray_pos"][1]))
    s_mid = ray["ray_pos"][2] + np.cumsum(ray["dl"]) - 0.5 * ray["dl"]
    dz = pdist(cells["z_pos"], s_mid)
    bad = (r_xy > 3.0 * r_cell) | (dz > 3.0 * r_cell + ray["dl"])
    if np.any(bad):
        raise SystemExit(f"{bad.sum()} of {bad.size} cells are not on the ray: index mapping is wrong")


def salsa_window(tau: np.ndarray, pad: int = 40) -> tuple[int, int]:
    nz = np.where(tau > 1e-6)[0]
    if nz.size == 0:
        return 0, 0
    return max(0, int(nz[0]) - pad), min(tau.size, int(nz[-1]) + pad + 1)


def rounded(a: np.ndarray, sig: int = 7) -> list[float]:
    return [float(f"{v:.{sig}g}") for v in np.asarray(a, dtype=np.float64)]


def build(snapdir: str, indices: list[int], key: str, out: Path) -> None:
    snap = Snapshot(snapdir)
    h = snap.header
    box = float(h["BoxSize"])
    lines_out = []
    for index in indices:
        ray = load_ray(index, key)
        cells = snap.read(ray["cell_inds"], FIELDS)
        check_geometry(ray, cells, box)
        if np.any(cells["sfr"] > 0):
            raise SystemExit(f"index {index} crosses star-forming gas; pick another sightline")
        salsa = {}
        for line, ion in LINES.items():
            with h5_from_bytes(api_get(f"{SPEC_FILE.format(ion=ion)}?index={index}", key)) as f:
                wave = f["wave"][()]
                tau = f[f"tau_{line}"][()].astype(np.float64)
                i0, i1 = salsa_window(tau)
                salsa[line] = {
                    "wave_first_a": float(wave[i0]) if i1 > i0 else float(wave[0]),
                    "dwave_a": float(wave[1] - wave[0]),
                    "tau": rounded(tau[i0:i1], 6),
                    "ew_obs_a": float(f[f"EW_{line}"][()]),
                    "n_cm2": float(f[f"N_{line}"][()]),
                    "redshift": float(f.attrs["redshift"]),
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
        "header": {
            "redshift": float(h["Redshift"]),
            "time": float(h["Time"]),
            "hubble_param": float(h["HubbleParam"]),
            "omega0": float(h["Omega0"]),
            "omega_lambda": float(h["OmegaLambda"]),
            "box_size_ckpc_h": box,
        },
        "sightlines": lines_out,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(out, "wt", encoding="utf-8") as f:
        json.dump(doc, f, separators=(",", ":"))
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KiB)")


def select(snapdir: str, groupdir: str, key: str, want: int = 3) -> list[int]:
    """Deterministic candidate scan; prints the indices to pin in INDICES."""
    snap = Snapshot(snapdir)
    h = snap.header
    hh, box = float(h["HubbleParam"]), float(h["BoxSize"])
    pos, m200, r200 = [], [], []
    for p in sorted(glob.glob(os.path.join(groupdir, "fof_subhalo_tab_*.hdf5"))):
        with h5py.File(p, "r") as f:
            if "Group" not in f or "GroupPos" not in f["Group"]:
                continue
            pos.append(f["Group/GroupPos"][()])
            m200.append(f["Group/Group_M_Crit200"][()])
            r200.append(f["Group/Group_R_Crit200"][()])
    if not pos:
        raise SystemExit(f"no Group/GroupPos found in {groupdir}")
    pos, m200, r200 = np.concatenate(pos), np.concatenate(m200), np.concatenate(r200)
    logm = np.log10(np.maximum(m200, 1e-12) * 1e10 / hh)
    halos = np.where((logm > 11.8) & (logm < 12.3))[0]
    rng = np.random.default_rng(91)
    rng.shuffle(halos)
    dx = box / 1000.0
    chosen: list[int] = []
    for g in halos:
        for frac, phi in ((0.25, 0.3), (0.5, 2.1), (0.75, 4.2)):
            x = pos[g, 0] + frac * r200[g] * np.cos(phi)
            y = pos[g, 1] + frac * r200[g] * np.sin(phi)
            ix, iy = int(round(x / dx)) % 1000, int(round(y / dx)) % 1000
            index = ray_index(ix, iy)
            with h5_from_bytes(api_get(f"{SPEC_FILE.format(ion='OVI')}?index={index}", key)) as f:
                ew = float(f["EW_OVI_1031"][()])
            if ew <= 0.05:
                continue
            ray = load_ray(index, key)
            cells = snap.read(ray["cell_inds"], {"sfr": ("StarFormationRate", None)})
            sf = int(np.sum(cells["sfr"] > 0))
            print(f"halo {g} logM200c={logm[g]:.2f} b={frac}R200 index={index} EW(OVI)={ew:.3f} sf_cells={sf}", flush=True)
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
    if args.cache:
        args.cache.mkdir(parents=True, exist_ok=True)
        CACHE = args.cache
    key = os.environ.get("TNG_API_KEY", "").strip()
    if not key:
        print("set TNG_API_KEY (TNG web API key)", file=sys.stderr)
        return 2
    indices = INDICES
    if args.select:
        if not args.groupdir:
            ap.error("--select needs --groupdir")
        indices = select(args.snapdir, args.groupdir, key)
    if not indices:
        print("no pinned indices; run with --select first", file=sys.stderr)
        return 2
    build(args.snapdir, indices, key, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
