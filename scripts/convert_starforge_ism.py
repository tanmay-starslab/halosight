#!/usr/bin/env python3
"""Convert one STARFORGE snapshot (GIZMO MFM, HDF5; the whole box, or a cubic cutout with --side-pc)
into a HaloSight real-cell ISM object: `gas.cgs1` (CGS1 v4), `manifest.json` and `viz/` (tng50-viz/2, gzip-only L0 and L1 cubes).

Usage:
    python scripts/convert_starforge_ism.py SNAPSHOT.hdf5 OUT_DIR --object-id ID --params params.txt \
        [--side-pc 40] --source-rel STARFORGE_v1.2/<run dir>/<run>/output/snapshot_NNNN.hdf5

Source: the STARFORGE simulation data served by the Flatiron Institute,
https://users.flatironinstitute.org/~mgrudic/starforge_data/ (documentation:
https://starforge-tools.readthedocs.io). Its README states no licence; it says: "These data are
freely available for use by the astrophysics community; please just remember to cite the suggested
papers if you use these for your own work." Papers: Grudić et al. (2021), MNRAS 506, 2199,
doi:10.1093/mnras/stab1347; Guszejnov et al. (2022), MNRAS 515, 4929, doi:10.1093/mnras/stac2060.

Units come from the snapshot header (UnitLength_In_CGS, UnitMass_In_CGS, UnitVelocity_In_CGS: about
one parsec, one solar mass and 1 m/s; the exact values differ between code versions and are
recorded in the manifest) and, for the magnetic field, from the run's params.txt
(UnitMagneticField_in_gauss, 1e4: the stored field is in tesla). Field meanings are quoted from the
STARFORGE documentation page "Snapshot data fields" (starforge-tools `data.rst`).
  x, y, z    = Coordinates - cutout centre, in kpc
  v*_kms     = Velocities, box frame (nothing subtracted)
  mass_msun  = Masses
  nh_cm3     = Density * X_H / m_p with X_H = 1 - Metallicity[:, 0] - Metallicity[:, 1] per cell
               (column 0 is the total metal mass fraction, column 1 helium)
  temp_k     = Temperature ("Temperature in K"), as stored: the code's own value, which accounts for
               molecular gas. It is not recomputed from InternalEnergy.
  z_zsun     = Metallicity[:, 0] / Solar_Abundances_Adopted[0] of the header
  hsml_kpc   = SmoothingLength ("Radius of the kernel function in code length")
  x_hi       = NeutralHydrogenAbundance * (1 - MolecularMassFraction): atomic hydrogen per H nucleus
               ("Fraction of H nuclei that are in neutral species"; "Fraction of *neutral* H that is
               molecular"), floored at 1e-20: cgs-core reads a stored 0 as "no value" and falls back
               to its CLOUDY table, which would turn fully molecular cells into atomic gas
  ne_cm3     = ElectronAbundance * nh_cm3 ("Number of free electrons per H nucleon")
  b*_ug      = MagneticField * UnitMagneticField_in_gauss * 1e6
Sink (star) particles, radiation fields, dust temperature and the molecular fraction itself are not
stored in CGS1; the manifest records what was dropped. Cells are never resampled.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import shlex
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import h5py
import numpy as np

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))
import hdf5_mmap_bridge as _bridge  # noqa: E402

DATA_URL = "https://users.flatironinstitute.org/~mgrudic/starforge_data"
DOCS_URL = "https://starforge-tools.readthedocs.io"
TERMS_QUOTE = ("These data are freely available for use by the astrophysics community; please just remember to "
               "cite the suggested papers if you use these for your own work.")
LICENSE = "LicenseRef-STARFORGE-data-terms"  # no licence is stated upstream; TERMS_QUOTE is all there is
SUITE = "STARFORGE"
PAPERS = {
    "2021MNRAS.506.2199G": "Grudić, M. Y., Guszejnov, D., Hopkins, P. F., Offner, S. S. R., & Faucher-Giguère, C.-A. "
                           "(2021), MNRAS 506, 2199, doi:10.1093/mnras/stab1347",
    "2022MNRAS.515.4929G": "Guszejnov, D., Grudić, M. Y., Offner, S. S. R., et al. (2022), MNRAS 515, 4929, "
                           "doi:10.1093/mnras/stac2060",
    "2022MNRAS.510.4767L": "Lane, H. B., Grudić, M. Y., Guszejnov, D., et al. (2022), MNRAS 510, 4767, "
                           "doi:10.1093/mnras/stab3739",
}

M_P_G = 1.67262192369e-24
PC_CM = 3.0856775814913673e18
KPC_CM = 1.0e3 * PC_CM
MSUN_G = _bridge.MSUN_G
MYR_S = 1.0e6 * 365.25 * 86400.0

SIMFORMAT_GIZMO = 2  # GizmoFire reader tag: particle data, hsml is the kernel radius (crates/cgs-core/src/snapshot.rs)
N_GRID = 128
L1_ZOOM = 4  # L1 covers the inner quarter of L0, like the other real ISM objects
H_MIN_VOXELS = 2.0
X_HI_FLOOR = 1.0e-20  # a stored 0 means "missing" to cgs-core (snapshot.rs neutral_hydrogen_fraction)
K_MAX = 16  # widest kernel radius in voxels on one grid; wider cells go to a 4x coarser grid
CHUNK_ELEMENTS = 2.0e7
LUTS_DEFAULT = _SCRIPTS.parent / "portals" / "ism" / "data" / "viz" / "luts" / "luts.json"
LUT_NAMES = ["tng_dusk", "tng_ice", "magma", "inferno", "viridis", "cividis", "grey"]
GAS_FIELDS = ("Coordinates", "Velocities", "Masses", "Density", "Temperature", "SmoothingLength", "Metallicity",
              "NeutralHydrogenAbundance", "MolecularMassFraction", "ElectronAbundance", "MagneticField")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


def read_params(path: Path) -> dict:
    """The numeric `Name value` lines of a GIZMO params.txt."""
    out = {}
    for line in path.read_text(errors="replace").splitlines():
        m = re.match(r"\s*([A-Za-z_][A-Za-z0-9_]*)\s+([-+0-9.eE]+)\s*(%.*)?$", line)
        if m:
            out[m.group(1)] = float(m.group(2))
    return out


def _m4(q: np.ndarray) -> np.ndarray:
    """Cubic spline with compact support q < 1 (unnormalised: every cell is normalised by its own sum)."""
    return np.where(q < 0.5, 1.0 - 6.0 * q * q + 6.0 * q**3, 2.0 * np.clip(1.0 - q, 0.0, None) ** 3)


def deposit(pos_kpc: np.ndarray, h_kpc: np.ndarray, vals: np.ndarray, half_kpc: float, n: int = N_GRID):
    """Scatter `vals` (F, N) of cells at `pos_kpc` (N, 3) with kernel radius `h_kpc` onto an n^3 cube of
    half-width `half_kpc` centred on the origin. Each cell is spread over the voxel centres inside its kernel
    (radius at least H_MIN_VOXELS voxels) with weights that sum to one over the infinite lattice, so the
    part of a kernel outside the cube is dropped, not folded back. A cell wider than K_MAX voxels goes to a
    4x coarser grid that is then repeated (piecewise constant), which keeps sums exact.
    Returns the (F, n, n, n) cube indexed [k, j, i] and counters."""
    nf = vals.shape[0]
    out = np.zeros((nf, n, n, n))
    reach = np.maximum(h_kpc, H_MIN_VOXELS * 2.0 * half_kpc / n)
    touch = np.all(np.abs(pos_kpc) < (half_kpc + reach)[:, None], axis=1)
    idx_all = np.flatnonzero(touch)
    left = np.ones(idx_all.size, dtype=bool)
    stats = {"n_elements": int(idx_all.size), "n_coarse": 0, "n_capped": 0}
    ng = n
    while ng >= 2 and left.any():
        dx = 2.0 * half_kpc / ng
        last = ng // 4 < 2
        r_all = np.maximum(h_kpc[idx_all] / dx, H_MIN_VOXELS)
        take = left & ((r_all <= K_MAX) | last)
        left &= ~take
        sel = idx_all[take]
        if sel.size:
            r = r_all[take]
            if last:
                stats["n_capped"] += int((r > K_MAX).sum())
                r = np.minimum(r, float(K_MAX))  # a kernel wider than the cube: uniform at this depth
            if ng != n:
                stats["n_coarse"] += int(sel.size)
            grid = np.zeros((nf, ng**3))
            u = (pos_kpc[sel] + half_kpc) / dx
            i0 = np.floor(u).astype(np.int64)
            frac = u - i0
            rad = np.ceil(r).astype(np.int64)
            for rv in np.unique(rad):
                grp = np.flatnonzero(rad == rv)
                offs = np.arange(-rv, rv + 1)
                step = max(1, int(CHUNK_ELEMENTS // offs.size**3))
                for s in range(0, grp.size, step):
                    g = grp[s:s + step]
                    d = [(offs[:, None] + 0.5 - frac[g, a][None, :]) ** 2 for a in range(3)]
                    w = _m4(np.sqrt(d[2][:, None, None, :] + d[1][None, :, None, :] + d[0][None, None, :, :]) / r[g])
                    w /= w.sum(axis=(0, 1, 2))
                    ii = [i0[g, a][None, :] + offs[:, None] for a in range(3)]
                    ok = [(c >= 0) & (c < ng) for c in ii]
                    okm = ok[2][:, None, None, :] & ok[1][None, :, None, :] & ok[0][None, None, :, :]
                    flat = (ii[0][None, None, :, :] + ng * (ii[1][None, :, None, :] + ng * ii[2][:, None, None, :]))[okm]
                    wv = w[okm]
                    pidx = np.broadcast_to(np.arange(g.size), w.shape)[okm]
                    for f in range(nf):
                        grid[f] += np.bincount(flat, weights=wv * vals[f, sel[g]][pidx], minlength=ng**3)
            cube = grid.reshape(nf, ng, ng, ng)
            if ng != n:
                k = n // ng
                cube = cube.repeat(k, axis=1).repeat(k, axis=2).repeat(k, axis=3) / k**3
            out += cube
        ng //= 4
    return out, stats


def _pct(a: np.ndarray, q) -> list[float]:
    return [float(v) for v in np.percentile(a, q)]


def _encode(key: str, level: str, cube: np.ndarray, vmin: float, vmax: float, viz_dir: Path) -> tuple[dict, np.ndarray]:
    """u8 cube (0 empty, 1..255 linear in [vmin, vmax]) written as gzip level 9, mtime 0."""
    fin = np.isfinite(cube)
    q = np.zeros(cube.shape, dtype=np.uint8)
    q[fin] = (np.rint(np.clip((cube[fin] - vmin) / (vmax - vmin), 0.0, 1.0) * 254.0) + 1).astype(np.uint8)
    raw = q.tobytes()
    raw_sha = hashlib.sha256(raw).hexdigest()
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    rel = f"gas/{level}/{key}.{raw_sha[:12]}.u8.gz"
    (viz_dir / rel).parent.mkdir(parents=True, exist_ok=True)
    (viz_dir / rel).write_bytes(gz)
    lo, hi = int((cube[fin] < vmin).sum()), int((cube[fin] > vmax).sum())
    stats = {
        "vmin": vmin, "vmax": vmax, "frac_empty": round(1.0 - float(fin.mean()), 6),
        "min": round(float(cube[fin].min()), 6), "max": round(float(cube[fin].max()), 6),
        "clamp_low": round(lo / cube.size, 6), "clamp_low_count": lo,
        "clamp_high": round(hi / cube.size, 6), "clamp_high_count": hi,
        "frac_clipped": round((lo + hi) / cube.size, 6),
    }
    entry = {"vmin": vmin, "vmax": vmax, "raw_bytes": len(raw), "raw_sha256": raw_sha,
             "gz": {"path": rel, "bytes": len(gz), "sha256": hashlib.sha256(gz).hexdigest()}, "stats": stats}
    return entry, q


def build_viz(viz_dir: Path, object_id: str, snapshot: int, half_kpc: float, cols: dict, x_h: np.ndarray,
              cgs1_sha: str, luts_src: Path, n: int = N_GRID, suite: str = SUITE) -> dict:
    """L0 (the whole cutout) and L1 (its inner quarter) cubes of n_H, T, v and, when the bundle has it, |B|."""
    (viz_dir / "luts").mkdir(parents=True, exist_ok=True)
    luts_bytes = luts_src.read_bytes()
    (viz_dir / "luts" / "luts.json").write_bytes(luts_bytes)
    pos = np.stack([cols[k].astype(np.float64) for k in ("x_kpc", "y_kpc", "z_kpc")], axis=1)
    h = cols["hsml_kpc"].astype(np.float64)
    m = cols["mass_msun"].astype(np.float64)
    weighted = {"T": cols["temp_k"], "vx": cols["vx_kms"], "vy": cols["vy_kms"], "vz": cols["vz_kms"]}
    has_b = "bx_ug" in cols
    if has_b:
        weighted["Bmag"] = np.sqrt(sum(cols[k].astype(np.float64) ** 2 for k in ("bx_ug", "by_ug", "bz_ug")))
    vals = np.stack([m, m * x_h] + [m * v.astype(np.float64) for v in weighted.values()])
    levels = {"L0": half_kpc, "L1": half_kpc / L1_ZOOM}
    cubes: dict = {}
    dep: dict = {}
    for lv, half in levels.items():
        t0 = time.perf_counter()
        out, st = deposit(pos, h, vals, half, n)
        vox_kpc = 2.0 * half / n
        inbox = np.all(np.abs(pos) < half, axis=1)
        mass_cube, mass_in = float(out[0].sum()), float(m[inbox].sum())
        dep[lv] = {"method": "m4_cubic_spline_scatter_coarse_repeat", **st,
                   "seconds": round(time.perf_counter() - t0, 2), "workers": 1,
                   "mass_cgs1_in_box_msun": round(mass_in, 6), "mass_cgs1_total_msun": round(float(m.sum()), 6),
                   "mass_cube_raw_msun": round(mass_cube, 6),
                   "mass_rel_err_raw_vs_inbox": round(mass_cube / mass_in - 1.0, 8)}
        has = out[0] > 0.0
        with np.errstate(divide="ignore", invalid="ignore"):
            c = {"nH": np.where(has, out[1] * MSUN_G / (M_P_G * (vox_kpc * KPC_CM) ** 3), np.nan)}
            for i, k in enumerate(weighted):
                c[k] = np.where(has, out[2 + i] / out[0], np.nan)
        cubes[lv] = (c, out[0], vox_kpc)

    fields: dict = {}
    specs = [("nH", "n_H", "cm^-3", "density", "gas.cgs1 nh_cm3", "tng_dusk"),
             ("T", "T", "K", "mass_weighted", "gas.cgs1 temp_k (mass-weighted)", "inferno"),
             ("Bmag", "|B|", "uG", "mass_weighted", "gas.cgs1 sqrt(bx^2+by^2+bz^2) uG (mass-weighted)", "inferno")]
    for key, label, units, kind, source, cmap in specs if has_b else specs[:2]:
        entries = {}
        for lv in levels:
            lin, mcube, vox_kpc = cubes[lv][0][key], cubes[lv][1], cubes[lv][2]
            with np.errstate(divide="ignore", invalid="ignore"):
                cube = np.where(lin > 0.0, np.log10(lin), np.nan)
            fin = cube[np.isfinite(cube)]
            p005, p01, p10, p50, p99, p995, p999 = _pct(fin, [0.5, 1, 10, 50, 99, 99.5, 99.9])
            if lv == "L0":
                vmin, vmax = round(p005, 6), round(p999, 6)
                if key == "nH":  # clouds keep most of their mass in the densest voxels: do not clip them
                    top = max(float(np.nanmax(cubes[v][0]["nH"])) for v in levels)
                    vmax = float(np.ceil(np.log10(top) * 1.0e6) / 1.0e6)
                if not vmax > vmin:
                    raise RuntimeError(f"{key}: invalid stretch vmin={vmin} vmax={vmax}")
                nh0 = np.nan_to_num(cubes[lv][0]["nH"])
                if key == "nH":
                    col = nh0.sum(axis=0) * (vox_kpc * KPC_CM)
                    pv = _pct(np.log10(col[col > 0.0]), [5.0, 99.5])
                    proj = {"kind": "column", "units": "cm^-2", "vmin": round(pv[0], 4), "vmax": round(pv[1], 4)}
                else:
                    with np.errstate(divide="ignore", invalid="ignore"):
                        mean = (np.nan_to_num(lin) * nh0).sum(axis=0) / nh0.sum(axis=0)
                    pv = _pct(np.log10(mean[mean > 0.0]), [5.0, 99.5])
                    proj = {"kind": "weighted_mean", "weight": "nH", "units": units,
                            "vmin": round(pv[0], 4), "vmax": round(pv[1], 4)}
                window = [round(p10, 4), round(p995 if key == "nH" else p99, 4)]
            entry, q = _encode(key, lv, cube, vmin, vmax, viz_dir)
            stretch = "p0.5..max(L0,L1)" if key == "nH" else "p0.5..p99.9"
            entry["stats"] = {"stretch": stretch if lv == "L0" else "shared_with_L0", **entry["stats"],
                              "p005": round(p005, 6), "p01": round(p01, 6), "p50": round(p50, 6),
                              "p99": round(p99, 6), "p999": round(p999, 6)}
            entry["deposit"] = dict(dep[lv])
            if key == "nH":  # mass the quantised cube decodes to, with the cells' own mean X_H in the cube
                dec = np.where(q > 0, 10.0 ** (vmin + (q.astype(np.float64) - 1.0) * (vmax - vmin) / 254.0), 0.0)
                xh_cube = float(np.nansum(lin) * M_P_G * (vox_kpc * KPC_CM) ** 3 / MSUN_G / mcube.sum())
                mass_u8 = float(dec.sum() * M_P_G * (vox_kpc * KPC_CM) ** 3 / MSUN_G / xh_cube)
                entry["deposit"].update({"hydrogen_mass_fraction_in_cube": round(xh_cube, 8),
                                         "mass_cube_u8_msun": round(mass_u8, 6),
                                         "mass_rel_err_u8_vs_inbox": round(mass_u8 / dep[lv]["mass_cgs1_in_box_msun"] - 1.0, 8)})
            entries[lv] = entry
        fields[key] = {"label": label, "units": units, "kind": kind, "source": source, "vmin": vmin, "vmax": vmax,
                       "cmap": cmap, "proj": proj, "vol_window": window, "cubes": entries}
    v0 = np.concatenate([cubes["L0"][0][f"v{c}"][np.isfinite(cubes["L0"][0][f"v{c}"])] for c in "xyz"])
    v_cap = float(max(1.0, np.ceil(np.percentile(np.abs(v0), 99.9))))
    for comp in "xyz":
        key = f"v{comp}"
        entries = {}
        for lv in levels:
            cube = cubes[lv][0][key]
            fin = cube[np.isfinite(cube)]
            entry, _ = _encode(key, lv, cube, -v_cap, v_cap, viz_dir)
            p01, p50, p99 = _pct(fin, [1, 50, 99])
            mw = np.nan_to_num(cube) * cubes[lv][1]
            entry["stats"] = {"stretch": "symmetric_v_cap", **entry["stats"], "p01": round(p01, 6), "p50": round(p50, 6),
                              "p99": round(p99, 6), "mean_mass_weighted": round(float(mw.sum() / cubes[lv][1].sum()), 6)}
            entry["deposit"] = dict(dep[lv])
            entries[lv] = entry
        fields[key] = {"label": f"v_{comp}", "units": "km/s", "kind": "velocity", "encoding": "linear",
                       "component": comp, "vmin": -v_cap, "vmax": v_cap, "cmap": "tng_ice",
                       "source": f"gas.cgs1 {key}_kms (mass-weighted, box rest frame)", "frame": "box rest frame",
                       "cubes": entries}
    order = ["nH", "T", "vx", "vy", "vz"] + (["Bmag"] if has_b else [])
    manifest = {
        "schema": "tng50-viz/2",
        "created": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generator": {"deposit": "convert_starforge_ism.m4-scatter/1", "vizpack": "halosight.ism-real-cubes/1",
                      "gas": "convert_starforge_ism.m4-scatter/1", "source_cgs1_sha256": cgs1_sha},
        "galaxy": {"sim": suite, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id, "TNG_H": 1.0,
                   "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "Lhat": [0.0, 0.0, 1.0],
                   "xhat": [1.0, 0.0, 0.0], "yhat": [0.0, 1.0, 0.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
        "frame": {"name": "box", "origin": "galaxy.center_kpc", "units": "physical kpc",
                  "rows": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                  "definition": "d = R (x_box_kpc - center_kpc); cube axes (i,j,k) = (x_d, y_d, z_d)"},
        "order": "x-fastest: index = i + n*(j + n*k); voxel centre = -half_kpc + (i + 0.5) * voxel_kpc",
        "kernel": {"name": "cubic_spline", "support": "h", "h_gas": "gas.cgs1 hsml_kpc (GIZMO kernel radius)",
                   "h_min_voxels_gas": H_MIN_VOXELS, "k_max": K_MAX,
                   "prolongation": "cells wider than k_max voxels: 4x coarser grid, repeated (piecewise constant)"},
        "encoding": {"type": "log10-u8", "empty": 0, "q_min": 1, "q_max": 255,
                     "decode": "log10(v) = vmin + (q - 1) * (vmax - vmin) / 254",
                     "clamp_low": "q = 1 also encodes v < 10^vmin"},
        "formats": {"gz": {"gzip": "level 9, mtime 0, no name", "gas_raw": "n^3 bytes"}},
        "levels": {lv: {"half_kpc": half, "n": n, "voxel_kpc": 2.0 * half / n, "r_mask_kpc": None,
                        "half_pc": half * 1.0e3, "voxel_pc": 2.0e3 * half / n} for lv, half in levels.items()},
        "gas": {"levels": list(levels), "fields": {k: fields[k] for k in order},
                "vectors": {"v": {"components": ["vx", "vy", "vz"], "units": "km/s", "frame": "box rest frame",
                                  "V": v_cap}}},
        "stars": {"levels": [], "bands": ["i", "r", "g"],
                  "display": {"Q": 8.0, "mu0": 21.5, "mu_zero": 36.57212566588, "balance": [1.0, 1.0, 1.0]},
                  "cubes": {}},
        "luts": {"path": "luts/luts.json", "sha256": hashlib.sha256(luts_bytes).hexdigest(), "names": LUT_NAMES},
    }
    (viz_dir / "manifest_v2.json").write_text(json.dumps(manifest, indent=1, allow_nan=False) + "\n")
    return manifest


def _repo_commit() -> str:
    try:
        return subprocess.run(["git", "-C", str(_SCRIPTS), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    except Exception:
        return "unknown"


def convert(snapshot_path: Path, out_dir: Path, object_id: str, params_path: Path, side_pc: float | None = None,
            center_code: tuple[float, float, float] | None = None, source_rel: str | None = None,
            cite: tuple[str, ...] = ("2021MNRAS.506.2199G", "2022MNRAS.515.4929G"), luts: Path = LUTS_DEFAULT,
            command: str = "", viz: bool = True) -> dict:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,63}", object_id):
        raise ValueError(f"object id {object_id!r} is not [A-Za-z][A-Za-z0-9_]{{1,63}}")
    m = re.search(r"snapshot_(\d+)\.hdf5$", snapshot_path.name)
    if not m:
        raise ValueError(f"{snapshot_path.name}: expected snapshot_<n>.hdf5")
    snapshot = int(m.group(1))
    params = read_params(params_path)
    b_unit_gauss = params["UnitMagneticField_in_gauss"]
    with h5py.File(snapshot_path, "r") as f:
        hdr = dict(f["Header"].attrs)
        ul, um, uv = (float(hdr[k]) for k in ("UnitLength_In_CGS", "UnitMass_In_CGS", "UnitVelocity_In_CGS"))
        for key, val in (("UnitLength_in_cm", ul), ("UnitMass_in_g", um), ("UnitVelocity_in_cm_per_s", uv)):
            if abs(params[key] / val - 1.0) > 1e-12:
                raise ValueError(f"params.txt {key}={params[key]} disagrees with the snapshot header ({val})")
        if int(hdr.get("ComovingIntegrationOn", 0)) or int(hdr["NumFilesPerSnapshot"]) != 1:
            raise ValueError("expected a single-file, non-cosmological snapshot")
        keys = [int(k) for k in hdr["Metals_Atomic_Number_Or_Key"]]
        if keys[:2] != [0, 2]:
            raise ValueError(f"Metallicity columns 0, 1 are not (total metals, helium): keys {keys}")
        z_sun = float(hdr["Solar_Abundances_Adopted"][0])
        box_code = float(hdr["BoxSize"])
        g = f["PartType0"]
        missing = [k for k in GAS_FIELDS if k not in g]
        if missing:
            raise ValueError(f"PartType0 lacks {missing}")
        n_total = int(g["Coordinates"].shape[0])
        code_kpc = ul / KPC_CM
        center = np.array(center_code if center_code is not None else (box_code / 2.0,) * 3, dtype=np.float64)
        whole = side_pc is None
        if whole:  # every cell of the snapshot; the cube is the simulation box
            side_pc = box_code * code_kpc * 1.0e3
        half_kpc = 0.5 * side_pc * 1.0e-3
        xyz = (g["Coordinates"][:].astype(np.float64) - center) * code_kpc
        sel = np.ones(n_total, dtype=bool) if whole else np.all(np.abs(xyz) <= half_kpc, axis=1)
        if whole and float(np.abs(xyz).max()) > half_kpc * (1.0 + 1e-9):
            raise ValueError("cells lie outside the box: give --side-pc")
        num = int(sel.sum())
        if num == 0:
            raise ValueError("the cutout holds no cell")
        rd = lambda k: g[k][:][sel].astype(np.float64)  # noqa: E731
        xyz = xyz[sel]
        mass_all = g["Masses"][:].astype(np.float64) * (um / MSUN_G)
        mass, rho = mass_all[sel], rd("Density") * (um / ul**3)
        met = rd("Metallicity")
        x_h = 1.0 - met[:, 0] - met[:, 1]
        nh = rho * x_h / M_P_G
        vel = rd("Velocities") * (uv / 1.0e5)
        bug = rd("MagneticField") * (b_unit_gauss * 1.0e6)
        f_neutral, f_mol = rd("NeutralHydrogenAbundance"), rd("MolecularMassFraction")
        x_hi = np.clip(f_neutral * (1.0 - f_mol), X_HI_FLOOR, 1.0)
        n_floored = int((f_neutral * (1.0 - f_mol) < X_HI_FLOOR).sum())
        n_sinks = int(f["PartType5/Masses"].shape[0]) if "PartType5" in f else 0
        sink_mass = float(f["PartType5/Masses"][:].astype(np.float64).sum() * (um / MSUN_G)) if n_sinks else 0.0
        dropped = sorted(k for k in g if k not in GAS_FIELDS)
        f4 = lambda a: np.ascontiguousarray(a, dtype="<f4")  # noqa: E731
        cols = {
            "x_kpc": f4(xyz[:, 0]), "y_kpc": f4(xyz[:, 1]), "z_kpc": f4(xyz[:, 2]),
            "vx_kms": f4(vel[:, 0]), "vy_kms": f4(vel[:, 1]), "vz_kms": f4(vel[:, 2]),
            "nh_cm3": f4(nh), "temp_k": f4(rd("Temperature")), "z_zsun": f4(met[:, 0] / z_sun),
            "hsml_kpc": f4(rd("SmoothingLength") * code_kpc), "mass_msun": f4(mass), "x_hi": f4(x_hi),
            "bx_ug": f4(bug[:, 0]), "by_ug": f4(bug[:, 1]), "bz_ug": f4(bug[:, 2]),
            "ne_cm3": f4(rd("ElectronAbundance") * nh),
        }
    for name, arr in cols.items():
        if len(arr) != num or not np.isfinite(arr).all():
            raise ValueError(f"output column {name} has a wrong length or non-finite values")
    if (cols["nh_cm3"] <= 0).any() or (cols["temp_k"] <= 0).any() or (cols["hsml_kpc"] <= 0).any():
        raise ValueError("non-positive density, temperature or kernel radius in the cutout")
    meta = {
        "num_cells": num, "redshift": 0.0, "box_size_kpc": 2.0 * half_kpc, "center_kpc": (0.0, 0.0, 0.0),
        "rvir_kpc": half_kpc, "code_type": SIMFORMAT_GIZMO, "periodic": False, "cosmology": None,
        "xhat": (1.0, 0.0, 0.0), "yhat": (0.0, 1.0, 0.0), "lhat": (0.0, 0.0, 1.0), "vsys_kms": (0.0, 0.0, 0.0),
        "file_to_local_basis": ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    cgs1_path = out_dir / "gas.cgs1"
    with open(cgs1_path, "wb") as out:
        _bridge.write_cgs1(out, meta, cols)
    cgs1_sha = sha256_file(cgs1_path)
    (out_dir / "gas.cgs1.sha256").write_text(f"{cgs1_sha}  gas.cgs1\n")
    vizm = build_viz(out_dir / "viz", object_id, snapshot, half_kpc, cols, x_h, cgs1_sha, luts) if viz else None

    flags = (_bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS | _bridge.CGS1_FLAG_BFIELD | _bridge.CGS1_FLAG_NE)
    time_code = float(hdr["Time"])
    myr_per_code = (ul / uv) / MYR_S
    bmag = np.sqrt(sum(cols[k].astype(np.float64) ** 2 for k in ("bx_ug", "by_ug", "bz_ug")))
    speed = np.sqrt(sum(cols[k].astype(np.float64) ** 2 for k in ("vx_kms", "vy_kms", "vz_kms")))
    m64 = cols["mass_msun"].astype(np.float64)

    def q5(a) -> dict:
        return dict(zip(("min", "p05", "median", "p95", "max"), _pct(np.asarray(a, dtype=np.float64), [0, 5, 50, 95, 100])))

    source_rel = source_rel or snapshot_path.name
    run = Path(source_rel).parent.parent.name if "/" in source_rel else ""
    manifest = {
        "schema": "halosight.cgs1_bundle/1",
        "family": "starforge",
        "regime": "star_forming_giant_molecular_cloud",
        "object_id": object_id,
        "source_repository": "STARFORGE simulation data at the Flatiron Institute (HTTPS listing and Globus)",
        "doi": None,
        "license": LICENSE,
        "license_statement": {"stated_licence": None, "terms_quote": TERMS_QUOTE,
                              "terms_url": f"{DATA_URL}/README.md",
                              "note": "no licence or redistribution terms are stated upstream; this is a derived "
                                      "product hosted for HaloSight and removed on request"},
        "source_record_url": f"{DATA_URL}/",
        "source_file_url": f"{DATA_URL}/STARFORGE_RT/{source_rel}",
        "source_filename": snapshot_path.name,
        "source_bytes": snapshot_path.stat().st_size,
        "source_sha256": sha256_file(snapshot_path),
        "papers": [PAPERS[c] for c in cite],
        "provenance": {
            "conversion_command": command,
            "converter": "scripts/convert_starforge_ism.py",
            "converter_sha256": sha256_file(Path(__file__).resolve()),
            "repo_commit": _repo_commit(),
            "params_txt_sha256": sha256_file(params_path),
            "documentation": f"{DOCS_URL}/en/latest/data.html",
            "gizmo_version": str(hdr.get("GIZMO_version", "")),
        },
        "selection": {
            "run": run, "snapshot_index": snapshot, "time_code": time_code, "time_myr": time_code * myr_per_code,
            "patch_type": "whole_simulation_box" if whole else "axis_aligned_cube_cutout_of_native_cells",
            "cutout_center_code": [float(v) for v in center], "cutout_side_pc": side_pc,
            "source_box_size_code": box_code, "source_box_size_pc": box_code * code_kpc * 1.0e3,
            "source_gas_cells": n_total, "source_gas_mass_msun": float(mass_all.sum()),
            "cutout_gas_cells": num, "cutout_gas_mass_fraction": float(m64.sum() / mass_all.sum()),
            "source_sink_particles": n_sinks, "source_sink_mass_msun": sink_mass,
        },
        "cgs1": {"file": "gas.cgs1", "version": 4, "bytes": cgs1_path.stat().st_size, "sha256": cgs1_sha,
                 "num_cells": num, "code_id": SIMFORMAT_GIZMO, "flags": flags, "order": "as in the snapshot"},
        "physics_and_units": {
            "box_size_pc": side_pc, "unit_length_cm": ul, "unit_mass_g": um, "unit_velocity_cm_s": uv,
            "unit_magnetic_field_gauss": b_unit_gauss, "kpc_per_code_length": code_kpc,
            "msun_per_code_mass": um / MSUN_G, "myr_per_code_time": myr_per_code,
            "hsml_kpc_median": float(np.median(cols["hsml_kpc"])), "solar_metal_mass_fraction_adopted": z_sun,
            "hydrogen_mass_fraction_mass_weighted": float(np.average(x_h, weights=m64)),
            "metals_atomic_number_or_key": keys,
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": "Coordinates minus the cutout centre, code length -> kpc",
            "vx_kms, vy_kms, vz_kms": "Velocities, code velocity -> km/s, box frame, nothing subtracted",
            "mass_msun": "Masses, code mass -> Msun",
            "nh_cm3": "Density * X_H / m_p, X_H = 1 - Metallicity[:,0] - Metallicity[:,1] per cell",
            "temp_k": "Temperature as stored ('Temperature in K'); not recomputed from InternalEnergy",
            "z_zsun": "Metallicity[:,0] / Solar_Abundances_Adopted[0]",
            "hsml_kpc": "SmoothingLength ('Radius of the kernel function in code length')",
            "x_hi": f"NeutralHydrogenAbundance * (1 - MolecularMassFraction): atomic H per H nucleus, floored at "
                    f"{X_HI_FLOOR:g} ({n_floored} cells) so that a fully molecular or fully ionised cell keeps its value",
            "ne_cm3": "ElectronAbundance * nh_cm3 ('Number of free electrons per H nucleon')",
            "bx_ug, by_ug, bz_ug": "MagneticField * UnitMagneticField_in_gauss (params.txt) * 1e6",
            "dropped": ", ".join(dropped) + "; PartType5 sink (star) particles",
        },
        "summary_stats": {
            "total_mass_msun": float(m64.sum()), "nh_cm3": q5(cols["nh_cm3"]), "temp_k": q5(cols["temp_k"]),
            "b_mag_ug": q5(bmag), "speed_kms": q5(speed), "hsml_kpc": q5(cols["hsml_kpc"]),
            "x_hi_mass_weighted": float(np.average(cols["x_hi"].astype(np.float64), weights=m64)),
            "x_hi_floored_cells": n_floored,
            "molecular_fraction_of_neutral_h_mass_weighted": float(np.average(f_mol, weights=m64)),
        },
        "caveats": [
            ("the whole simulation box, every gas cell; the bundle is read as a non-periodic volume" if whole else
             "cubic cutout of native cells around the box centre; gas outside the cube is not in the bundle"),
            "gas only: sink (star) particles, radiation fields and dust temperature are not carried",
            "x_hi is atomic hydrogen; molecular hydrogen is counted as neither H I nor ionised",
            "ion fractions other than H I are computed by HaloSight from n_H, T and Z, not taken from the run",
            f"hydrogen mass fraction follows the run's abundances (mass-weighted {float(np.average(x_h, weights=m64)):.4f} "
            "here), not 0.76",
            f"length and mass units are the snapshot header values ({ul:g} cm, {um:g} g), close to but not exactly "
            "the IAU parsec and nominal solar mass",
        ],
        "viz": ({"manifest": "viz/manifest_v2.json", "levels": vizm["gas"]["levels"], "n": N_GRID,
                 "fields": list(vizm["gas"]["fields"])} if vizm else None),
        "galaxy_compat": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id,
                          "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "xhat": [1.0, 0.0, 0.0],
                          "yhat": [0.0, 1.0, 0.0], "Lhat": [0.0, 0.0, 1.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("snapshot", type=Path, help="STARFORGE snapshot_<n>.hdf5")
    ap.add_argument("out_dir", type=Path, help="object directory to write (gas.cgs1, manifest.json, viz/)")
    ap.add_argument("--object-id", required=True)
    ap.add_argument("--params", type=Path, required=True, help="the run's params.txt (units of the magnetic field)")
    ap.add_argument("--side-pc", type=float, help="side of a cubic cutout in pc (default: the whole box, every cell)")
    ap.add_argument("--center-code", type=float, nargs=3, metavar=("X", "Y", "Z"),
                    help="cutout centre in code length (default: the box centre)")
    ap.add_argument("--source-rel", help="path of the file below STARFORGE_RT/ in the release")
    ap.add_argument("--cite", nargs="+", default=["2021MNRAS.506.2199G", "2022MNRAS.515.4929G"], choices=sorted(PAPERS),
                    help="bibcodes the release's simulations.csv lists for the run")
    ap.add_argument("--luts", type=Path, default=LUTS_DEFAULT)
    args = ap.parse_args(argv)
    command = "python scripts/convert_starforge_ism.py " + " ".join(shlex.quote(a) for a in (argv or sys.argv[1:]))
    man = convert(args.snapshot, args.out_dir, args.object_id, args.params, args.side_pc,
                  tuple(args.center_code) if args.center_code else None, args.source_rel, tuple(args.cite),
                  args.luts, command)
    print(json.dumps({"object_id": man["object_id"], "num_cells": man["cgs1"]["num_cells"],
                      "bytes": man["cgs1"]["bytes"], "sha256": man["cgs1"]["sha256"],
                      "time_myr": man["selection"]["time_myr"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
