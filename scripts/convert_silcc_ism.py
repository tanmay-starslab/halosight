#!/usr/bin/env python3
"""Convert a cubic cutout of one SILCC data-release plot file (FLASH 4 AMR, HDF5) into a HaloSight
real-cell ISM object: `gas.cgs1` (CGS1 v4), `manifest.json` and `viz/` (tng50-viz/2, gzip-only cubes).

Usage:
    python scripts/convert_silcc_ism.py SILCC_hdf5_plt_cnt_NNNN OUT_DIR --object-id ID \
        --source-rel DR01/S10-KS-rand/SILCC_hdf5_plt_cnt_0500 [--side-pc 500] [--center-pc 0 0 0]

Source: the SILCC data website, http://silcc.mpa-garching.mpg.de (SILCC collaboration). It states no
licence. Field names and units are the ones of its "SILCC data documentation" (P. Girichidis,
December 16, 2015, table 3): dens g/cm3, temp K, vel* cm/s, mag* G, and "mass fraction" of CO, C+,
H2, H, H+ (ico, icp, ih2, iha, ihp).

  nh_cm3    = dens / (1.4 m_H): helium is ch_abundhe = 0.1 per hydrogen nucleus in every file. The
              files agree: dens k_B temp / (pres m_H) equals 1.4 / (1.1 + x_e - x_H2/2) to 0.2 per
              cent in atomic and ionised gas (0.8 per cent for the Z = 0.02 run).
  mass_msun = dens * dx dy dz
  temp_k    = temp, as stored
  x_hi      = iha / (iha + ihp + ih2). The five stored fractions sum to 1 without helium, so the
              ratio is the hydrogen-nucleus fraction. Floored at 1e-20: cgs-core reads 0 as "no
              value" and would put its CLOUDY fraction into fully ionised or fully molecular cells.
  ne_cm3    = nh_cm3 * (x_H+ + x_C+ + ch_abundsi), Walch et al. (2015) eq. 12
  z_zsun    = ch_z_atom, a constant of the run
  b*_ug     = mag* * 1e6; left out when the run has no magnetic field
  hsml_kpc  = (dx dy dz)^(1/3) (cgs-core detects hsml == dx for code_id 5)

The cutout is made of whole leaf blocks (8^3 cells) and is never resampled. A cutout with one cell
size gives a native L0 cube; one with several gives L0 and, for the inner half, L1 at the finest cell.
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

DATA_URL = "http://silcc.mpa-garching.mpg.de"
TERMS_URL = f"{DATA_URL}/"
TERMS_QUOTE = "Future simulations will be made public together with the corresponding scientific publication."
LICENSE = "LicenseRef-SILCC-data-terms"  # no licence stated upstream
SUITE = "SILCC"
PAPERS = {
    "DR01": ["Walch, S., Girichidis, P., Naab, T., et al. (2015), MNRAS 454, 238, doi:10.1093/mnras/stv1975",
             "Girichidis, P., Walch, S., Naab, T., et al. (2016), MNRAS 456, 3432, doi:10.1093/mnras/stv2742"],
    "DR03": ["Gatto, A., Walch, S., Naab, T., et al. (2017), MNRAS 466, 1903, doi:10.1093/mnras/stw3209"],
    "DR04": ["Peters, T., Naab, T., Walch, S., et al. (2017), MNRAS 466, 3293, doi:10.1093/mnras/stw3216"],
    "DR06": ["Girichidis, P., Seifried, D., Naab, T., et al. (2018), MNRAS 480, 3511, doi:10.1093/mnras/sty2016"],
    "DR07": ["Rathjen, T.-E., Naab, T., Girichidis, P., et al. (2021), MNRAS 504, 1039, doi:10.1093/mnras/stab900"],
    "DR09": ["Rathjen, T.-E., Naab, T., Walch, S., et al. (2023), MNRAS 522, 1843, doi:10.1093/mnras/stad1104"],
    "DR10": ["Brugaletta, V., Walch, S., Naab, T., et al. (2025), MNRAS 537, 482, doi:10.1093/mnras/staf039"],
}

M_H_G = 1.6735328e-24
MASS_PER_H = 1.4  # 1 + 4 * ch_abundhe
PC_CM = 3.0856775814913673e18
KPC_CM = PC_CM * 1.0e3
MSUN_G = _bridge.MSUN_G
MYR_S = 1.0e6 * 365.25 * 86400.0
NB = 8  # cells per block side
X_HI_FLOOR = 1.0e-20
SIMFORMAT_GRID = 5  # Cartesian cells, no effective equation of state (crates/cgs-core/src/snapshot.rs)
LUTS_DEFAULT = _SCRIPTS.parent / "portals" / "ism" / "data" / "viz" / "luts" / "luts.json"
LUT_NAMES = ["tng_dusk", "tng_ice", "magma", "inferno", "viridis", "cividis", "grey"]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


def _pct(a: np.ndarray, q) -> list[float]:
    return [float(v) for v in np.percentile(a, q)]


def _encode(key: str, cube: np.ndarray, vmin: float, vmax: float, viz_dir: Path, level: str) -> tuple[dict, np.ndarray]:
    """u8 cube (0 empty, 1..255 linear in [vmin, vmax]) written as gzip level 9, mtime 0."""
    fin = np.isfinite(cube)
    q = np.zeros(cube.shape, dtype=np.uint8)
    u = np.clip((cube[fin] - vmin) / (vmax - vmin), 0.0, 1.0)
    q[fin] = (np.rint(u * 254.0) + 1).astype(np.uint8)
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


def scalars(f: h5py.File, name: str) -> dict:
    return {k.decode().strip(): float(v) for k, v in f[name][:]}


def read_blocks(f: h5py.File, side_pc: float, center_pc) -> dict:
    """Leaf blocks inside the cube: file indices, lower corner index and edge length on the finest grid."""
    bb = f["bounding box"][:].astype(np.float64)
    mid, size = bb.mean(axis=2), bb[..., 1] - bb[..., 0]
    c = np.asarray(center_pc, dtype=np.float64) * PC_CM
    inside = (f["node type"][:] == 1) & (np.abs(mid - c) < 0.5 * side_pc * PC_CM).all(axis=1)
    sel = np.flatnonzero(inside)
    if not sel.size:
        raise ValueError("no leaf block in the cutout")
    lo, hi = bb[sel, :, 0].min(axis=0), bb[sel, :, 1].max(axis=0)
    fine = size[sel].min(axis=0) / NB
    n = np.rint((hi - lo) / fine).astype(int)
    if len(set(n)) != 1 or abs(np.prod(size[sel], axis=1).sum() / np.prod(hi - lo) - 1.0) > 1.0e-5:
        raise ValueError(f"leaf blocks do not fill a cube: {n} finest cells; align the cutout with block edges")
    if np.abs((hi - lo) / (side_pc * PC_CM) - 1.0).max() > 1.0e-3 or np.abs(0.5 * (lo + hi) - c).max() > 0.1 * fine.max():
        raise ValueError(f"cutout {(hi - lo) / PC_CM} pc at {0.5 * (lo + hi) / PC_CM} pc is not the one requested")
    ratio = np.rint(size[sel, 0] / NB / fine[0]).astype(int)
    start = np.rint((bb[sel, :, 0] - lo) / fine).astype(int)
    return {"sel": sel, "lo": lo, "hi": hi, "fine": fine, "n": int(n[0]), "ratio": ratio, "start": start}


def fill(block_values: np.ndarray, b: dict) -> np.ndarray:
    """Finest-grid cube [k, j, i] with every leaf cell repeated over the fine cells it covers."""
    out = np.empty((b["n"],) * 3, dtype=np.float64)
    for v, r, (i, j, k) in zip(block_values, b["ratio"], b["start"]):
        s = NB * r
        out[k:k + s, j:j + s, i:i + s] = v.repeat(r, 0).repeat(r, 1).repeat(r, 2) if r > 1 else v
    return out


def coarsen(a: np.ndarray, z: int) -> np.ndarray:
    m = a.shape[0] // z
    return a.reshape(m, z, m, z, m, z).mean(axis=(1, 3, 5))


def build_viz(viz_dir: Path, object_id: str, snapshot: int, b: dict, blocks: dict, half_kpc: float, mass_msun: float,
              nh_to_msun_cm3: float, cgs1_sha: str, luts_src: Path) -> dict:
    """Cubes from the leaf cells: L0 (whole cutout) and, when cells of several sizes are present, L1 (inner half)."""
    t0 = time.perf_counter()
    luts_bytes = luts_src.read_bytes()
    (viz_dir / "luts").mkdir(parents=True, exist_ok=True)
    (viz_dir / "luts" / "luts.json").write_bytes(luts_bytes)
    multi = len(set(b["ratio"])) > 1
    nf = b["n"]
    q4 = nf // 4
    grid = (lambda a: {"L0": coarsen(a, 2), "L1": a[q4:-q4, q4:-q4, q4:-q4]}) if multi else (lambda a: {"L0": a})
    halves = {"L0": half_kpc, "L1": 0.5 * half_kpc} if multi else {"L0": half_kpc}
    n = nf // 2 if multi else nf
    levels = list(halves)
    fine_nh = fill(blocks["nh"], b)
    nh = grid(fine_nh)
    voxel_cm3 = {lv: float(np.prod(b["fine"])) * (8 if multi and lv == "L0" else 1) for lv in levels}

    def mean(name: str) -> dict:
        if not multi:
            return {"L0": fill(blocks[name], b)}
        w = grid(fill(blocks[name], b) * fine_nh)
        return {lv: w[lv] / nh[lv] for lv in levels}

    dep = {"method": "leaf_cells_to_voxels_exact" if multi else "direct_cartesian_x_fastest",
           "n_elements": int(b["sel"].size) * NB**3, "n_coarse": 0, "n_straddling": 0, "lost_fraction": 0.0, "workers": 1,
           "max_coord_err_kpc": float(np.abs((b["hi"] - b["lo"]) / KPC_CM - 2.0 * half_kpc).max() * 0.5)}
    fields: dict = {}
    logs = [("nH", "n_H", "cm^-3", "density", "gas.cgs1 nh_cm3", "tng_dusk", nh),
            ("T", "T", "K", "mass_weighted", "gas.cgs1 temp_k (mass-weighted)", "inferno", mean("temp"))]
    if "bmag" in blocks:
        logs.append(("Bmag", "|B|", "uG", "mass_weighted", "gas.cgs1 sqrt(bx^2+by^2+bz^2) uG (mass-weighted)", "inferno",
                     mean("bmag")))
    col_pc = 2.0 * half_kpc * KPC_CM / n
    for key, label, units, kind, source, cmap, lin in logs:
        cubes = {lv: np.log10(lin[lv]) for lv in levels}
        p005, p10, p99, p995, p999 = _pct(cubes["L0"], [0.5, 10, 99, 99.5, 99.9])
        vmin = round(p005, 6)
        vmax = float(np.ceil(1.0e4 * max(c.max() for c in cubes.values())) / 1.0e4) if key == "nH" else round(p999, 6)
        if not vmax > vmin:
            raise ValueError(f"{key}: no range to encode (vmin={vmin}, vmax={vmax})")
        entries = {}
        for lv in levels:
            entry, q = _encode(key, cubes[lv], vmin, vmax, viz_dir, lv)
            p = _pct(cubes[lv], [0.5, 1, 50, 99, 99.9])
            entry["stats"] = {"stretch": ("p0.5..max" if key == "nH" else "p0.5..p99.9") + ("" if lv == "L0" else " of L0"),
                              **entry["stats"], **dict(zip(("p005", "p01", "p50", "p99", "p999"), (round(v, 6) for v in p)))}
            entry["deposit"] = dict(dep)
            if key == "nH":
                f = nh_to_msun_cm3 * voxel_cm3[lv]
                raw = float(lin[lv].sum()) * f
                u8 = float((10.0 ** (vmin + (q.astype(np.float64) - 1.0) * (vmax - vmin) / 254.0)).sum()) * f
                entry["deposit"].update({"msun_per_nh_voxel": f, "mass_cube_raw_msun": round(raw, 6),
                                         "mass_cube_u8_msun": round(u8, 6), "mass_rel_err_u8_vs_raw": round(u8 / raw - 1.0, 8)})
                if lv == "L0":
                    entry["deposit"].update({"mass_cgs1_msun": round(mass_msun, 6),
                                             "mass_rel_err_raw": round(raw / mass_msun - 1.0, 8),
                                             "mass_rel_err_u8": round(u8 / mass_msun - 1.0, 8)})
            entries[lv] = entry
        nh0 = nh["L0"]
        if key == "nH":
            img, proj = nh0.sum(axis=0) * col_pc, {"kind": "column", "units": "cm^-2"}
        else:
            img = (lin["L0"] * nh0).sum(axis=0) / nh0.sum(axis=0)
            proj = {"kind": "weighted_mean", "weight": "nH", "units": units}
        pv = _pct(np.log10(img), [5.0, 99.5])
        fields[key] = {"label": label, "units": units, "kind": kind, "source": source, "vmin": vmin, "vmax": vmax,
                       "cmap": cmap, "proj": {**proj, "vmin": round(pv[0], 4), "vmax": round(pv[1], 4)},
                       "vol_window": [round(p10, 4), round(p995 if key == "nH" else p99, 4)], "cubes": entries}
    vel = {c: mean(f"v{c}") for c in "xyz"}
    v_cap = float(np.ceil(max(np.percentile(np.abs(vel[c]["L0"]), 99.9) for c in "xyz")))
    for c in "xyz":
        entries = {}
        for lv in levels:
            entry, _ = _encode(f"v{c}", vel[c][lv], -v_cap, v_cap, viz_dir, lv)
            p = _pct(vel[c][lv], [1, 50, 99])
            entry["stats"] = {"stretch": "symmetric_p99.9_of_L0", **entry["stats"],
                              **dict(zip(("p01", "p50", "p99"), (round(v, 6) for v in p))),
                              "mean_mass_weighted": round(float(np.average(vel[c][lv], weights=nh[lv])), 6)}
            entry["deposit"] = dict(dep)
            entries[lv] = entry
        fields[f"v{c}"] = {"label": f"v_{c}", "units": "km/s", "kind": "velocity", "encoding": "linear", "component": c,
                           "vmin": -v_cap, "vmax": v_cap, "cmap": "tng_ice",
                           "source": f"gas.cgs1 v{c}_kms (mass-weighted, box rest frame)", "frame": "box rest frame",
                           "cubes": entries}
    seconds = round(time.perf_counter() - t0, 4)
    for f in fields.values():
        for e in f["cubes"].values():
            e["deposit"]["seconds"] = seconds
    manifest = {
        "schema": "tng50-viz/2",
        "created": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generator": {"deposit": "convert_silcc_ism.leaf-cells/1", "vizpack": "halosight.ism-real-cubes/1",
                      "gas": "convert_silcc_ism.leaf-cells/1", "source_cgs1_sha256": cgs1_sha},
        "galaxy": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id, "TNG_H": 1.0,
                   "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "Lhat": [0.0, 0.0, 1.0],
                   "xhat": [1.0, 0.0, 0.0], "yhat": [0.0, 1.0, 0.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
        "frame": {"name": "box", "origin": "galaxy.center_kpc", "units": "physical kpc",
                  "rows": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                  "definition": "d = R (x_box_kpc - center_kpc); cube axes (i,j,k) = (x_d, y_d, z_d)"},
        "order": "x-fastest: index = i + n*(j + n*k); voxel centre = -half_kpc + (i + 0.5) * voxel_kpc",
        "kernel": {"name": "cartesian_direct", "support": "dx", "h_min_voxels_gas": 1.0, "k_max": 1},
        "encoding": {"type": "log10-u8", "empty": 0, "q_min": 1, "q_max": 255,
                     "decode": "log10(v) = vmin + (q - 1) * (vmax - vmin) / 254",
                     "clamp_low": "q = 1 also encodes v < 10^vmin"},
        "formats": {"gz": {"gzip": "level 9, mtime 0, no name", "gas_raw": "n^3 bytes"}},
        "levels": {lv: {"half_kpc": h, "n": n, "voxel_kpc": 2.0 * h / n, "r_mask_kpc": None, "half_pc": h * 1.0e3,
                        "voxel_pc": 2.0e3 * h / n} for lv, h in halves.items()},
        "gas": {"levels": levels, "fields": fields,
                "vectors": {"v": {"components": ["vx", "vy", "vz"], "units": "km/s", "frame": "box rest frame",
                                  "V": v_cap}}},
        "stars": {"levels": [], "bands": ["i", "r", "g"],
                  "display": {"Q": 8.0, "mu0": 21.5, "mu_zero": 36.57212566588, "balance": [1.0, 1.0, 1.0]},
                  "cubes": {}},
        "luts": {"path": "luts/luts.json", "sha256": hashlib.sha256(luts_bytes).hexdigest(), "names": LUT_NAMES},
    }
    (viz_dir / "manifest_v2.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    return manifest


def _repo_commit() -> str:
    try:
        return subprocess.run(["git", "-C", str(_SCRIPTS), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def convert(src: Path, out_dir: Path, object_id: str, source_rel: str, side_pc: float = 500.0,
            center_pc=(0.0, 0.0, 0.0), md5: str | None = None, luts: Path = LUTS_DEFAULT, command: str = "") -> dict:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,63}", object_id):
        raise ValueError(f"object id {object_id!r} is not [A-Za-z][A-Za-z0-9_]{{1,63}}")
    m = re.fullmatch(r"(DR\d\d)/([^/]+)/SILCC_hdf5_plt_cnt_(\d{4})", source_rel)
    if not m or m.group(1) not in PAPERS:
        raise ValueError(f"--source-rel {source_rel!r}: expected DRnn/<run>/SILCC_hdf5_plt_cnt_NNNN of a known release")
    release, run, snapshot = m.group(1), m.group(2), int(m.group(3))
    with h5py.File(src, "r") as f:
        par = scalars(f, "real runtime parameters")
        time_myr = scalars(f, "real scalars")["time"] / MYR_S
        if abs(1.0 + 4.0 * par["ch_abundhe"] - MASS_PER_H) > 1.0e-6:
            raise ValueError(f"ch_abundhe = {par['ch_abundhe']}, expected 0.1")
        b = read_blocks(f, side_pc, center_pc)
        sel, a, z = b["sel"], int(b["sel"].min()), int(b["sel"].max()) + 1

        def rd(name: str) -> np.ndarray:  # [block, k, j, i]
            v = f[name][a:z][sel - a].astype(np.float64)
            if not np.isfinite(v).all():
                raise ValueError(f"{name} has non-finite values")
            return v

        dens, temp = rd("dens"), rd("temp")
        if dens.min() <= 0.0 or temp.min() <= 0.0:
            raise ValueError("non-positive density or temperature in the cutout")
        vel = [rd(k) / 1.0e5 for k in ("velx", "vely", "velz")]
        mag = [rd(k) * 1.0e6 for k in ("magx", "magy", "magz")]
        hi, hp, h2, cp = rd("iha "), rd("ihp "), rd("ih2 "), rd("icp ")
        stored = sorted(k.strip() for k in f if f[k].ndim == 4)
        domain = f["bounding box"][:].astype(np.float64) / PC_CM
        source_leaf_cells = int((f["node type"][:] == 1).sum()) * NB**3
    has_b = any(v.any() for v in mag)
    h_all = hi + hp + h2
    nh = dens / (MASS_PER_H * M_H_G)
    x_hi = np.clip(hi / h_all, X_HI_FLOOR, 1.0)
    ne = nh * ((hp + cp / 12.0) / h_all + par["ch_abundsi"])
    d = b["fine"] * b["ratio"][:, None]  # cell edges per block [cm]
    cell_cm3 = np.prod(d, axis=1)[:, None, None, None]
    mass = dens * cell_cm3 / MSUN_G
    center = 0.5 * (b["lo"] + b["hi"])
    side = b["hi"] - b["lo"]
    half_kpc = float(0.5 * side.max() / KPC_CM)
    corner = b["lo"] + b["start"] * b["fine"] - center
    ax = [(corner[:, c, None] + (np.arange(NB) + 0.5) * d[:, c, None]) / KPC_CM for c in range(3)]
    shape = dens.shape
    cells = {
        "x_kpc": np.broadcast_to(ax[0][:, None, None, :], shape), "y_kpc": np.broadcast_to(ax[1][:, None, :, None], shape),
        "z_kpc": np.broadcast_to(ax[2][:, :, None, None], shape),
        "vx_kms": vel[0], "vy_kms": vel[1], "vz_kms": vel[2], "nh_cm3": nh, "temp_k": temp,
        "z_zsun": np.full(shape, par["ch_z_atom"]), "hsml_kpc": np.broadcast_to(np.cbrt(cell_cm3) / KPC_CM, shape),
        "mass_msun": mass, "x_hi": x_hi,
    }
    if has_b:
        cells.update({"bx_ug": mag[0], "by_ug": mag[1], "bz_ug": mag[2]})
    cells["ne_cm3"] = ne
    uniform = len(set(b["ratio"])) == 1
    if uniform:  # x-fastest over the whole cube, like the other grid objects
        cols = {k: np.ascontiguousarray(fill(v, b).reshape(-1), dtype="<f4") for k, v in cells.items()}
    else:
        cols = {k: np.ascontiguousarray(v.reshape(-1), dtype="<f4") for k, v in cells.items()}
    num = sel.size * NB**3
    meta = {
        "num_cells": num, "redshift": 0.0, "box_size_kpc": 2.0 * half_kpc, "center_kpc": (0.0, 0.0, 0.0),
        "rvir_kpc": half_kpc, "code_type": SIMFORMAT_GRID, "periodic": False, "cosmology": None,
        "xhat": (1.0, 0.0, 0.0), "yhat": (0.0, 1.0, 0.0), "lhat": (0.0, 0.0, 1.0), "vsys_kms": (0.0, 0.0, 0.0),
        "file_to_local_basis": ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    cgs1_path = out_dir / "gas.cgs1"
    with open(cgs1_path, "wb") as out:
        _bridge.write_cgs1(out, meta, cols)
    cgs1_sha = sha256_file(cgs1_path)
    (out_dir / "gas.cgs1.sha256").write_text(f"{cgs1_sha}  gas.cgs1\n")
    blocks = {"nh": nh, "temp": temp, "vx": vel[0], "vy": vel[1], "vz": vel[2]}
    bmag = np.sqrt(sum(v**2 for v in mag))
    if has_b:
        blocks["bmag"] = bmag
    viz = build_viz(out_dir / "viz", object_id, snapshot, b, blocks, half_kpc, float(mass.sum()),
                    MASS_PER_H * M_H_G / MSUN_G, cgs1_sha, luts)
    flags = _bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS | _bridge.CGS1_FLAG_NE
    flags |= _bridge.CGS1_FLAG_BFIELD if has_b else 0

    def q5(v) -> dict:
        return dict(zip(("min", "p05", "median", "p95", "max"), _pct(v, [0, 5, 50, 95, 100])))

    used = {"dens", "temp", "velx", "vely", "velz", "iha", "ihp", "ih2", "icp"} | ({"magx", "magy", "magz"} if has_b else set())
    dx_pc = sorted(float(v) for v in set(np.round(d[:, 0] / PC_CM, 6)))
    manifest = {
        "schema": "halosight.cgs1_bundle/1",
        "family": "silcc_data_release",
        "regime": "stratified_multiphase_ism_disc_patch",
        "object_id": object_id,
        "source_repository": "SILCC data website",
        "doi": None,
        "license": LICENSE,
        "license_statement": {"stated_licence": None, "terms_quote": TERMS_QUOTE, "terms_url": TERMS_URL,
                              "note": "no licence or redistribution terms are stated upstream; this is a derived product "
                                      "hosted for HaloSight and it is removed on request"},
        "source_record_url": f"{DATA_URL}/",
        "source_file_url": f"{DATA_URL}/{source_rel}",
        "source_filename": Path(source_rel).name,
        "source_bytes": src.stat().st_size,
        "source_sha256": sha256_file(src),
        "source_md5_listed_upstream": md5,
        "papers": PAPERS[release],
        "provenance": {
            "conversion_command": command,
            "converter": "scripts/convert_silcc_ism.py",
            "converter_sha256": sha256_file(Path(__file__).resolve()),
            "repo_commit": _repo_commit(),
            "documentation": "SILCC data documentation, P. Girichidis, December 16, 2015 (SILCC-docu.pdf; the link on the data "
                             "website answers 404, copy at web.archive.org/web/20220329141007)",
        },
        "selection": {
            "data_release": release, "run": run, "snapshot_index": snapshot, "time_myr": time_myr,
            "patch_type": "whole_leaf_block_cube_cutout", "cutout_center_pc": [float(v) for v in center / PC_CM],
            "cutout_side_pc": [float(v) for v in side / PC_CM],
            "source_domain_lo_pc": [float(v) for v in domain[..., 0].min(axis=0)],
            "source_domain_hi_pc": [float(v) for v in domain[..., 1].max(axis=0)],
            "source_leaf_cells": source_leaf_cells, "leaf_blocks": int(sel.size), "cell_sizes_pc": dx_pc,
            "cells_per_size": [int((np.round(d[:, 0] / PC_CM, 6) == v).sum()) * NB**3 for v in dx_pc],
            "grid_shape": [b["n"]] * 3 if uniform else None,
        },
        "cgs1": {"file": "gas.cgs1", "version": 4, "bytes": cgs1_path.stat().st_size, "sha256": cgs1_sha,
                 "num_cells": num, "code_id": SIMFORMAT_GRID, "flags": flags,
                 "order": "x-fastest" if uniform else "leaf blocks in file order, x-fastest inside a block"},
        "physics_and_units": {
            "box_size_pc": 2.0e3 * half_kpc, "hsml_kpc_median": float(np.median(cols["hsml_kpc"])),
            "mass_per_h_nucleus_in_m_h": MASS_PER_H, "m_h_g": M_H_G, "hydrogen_mass_fraction": 1.0 / MASS_PER_H,
            "ch_z_atom": par["ch_z_atom"], "ch_abundhe": par["ch_abundhe"], "ch_abundc": par["ch_abundc"],
            "ch_abundsi": par["ch_abundsi"], "ch_g0": par["ch_g0"], "myr_s": MYR_S,
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": "leaf cell centres minus the cutout centre",
            "vx_kms, vy_kms, vz_kms": "native velx, vely, velz / 1e5, box frame",
            "nh_cm3": "native dens / (1.4 m_H), helium 0.1 per hydrogen nucleus",
            "temp_k": "native temp, as stored",
            "mass_msun": "dens * dx dy dz",
            "hsml_kpc": "(dx dy dz)^(1/3)",
            "x_hi": f"iha / (iha + ihp + ih2), floored at {X_HI_FLOOR:g}: non-equilibrium H I of the run; H2 is not H I",
            "ne_cm3": "nh_cm3 * (x_H+ + x_C+ + ch_abundsi), Walch et al. (2015) eq. 12",
            "z_zsun": "ch_z_atom of the run, the same in every cell",
            "bx_ug, by_ug, bz_ug": "native magx, magy, magz * 1e6" if has_b else "run without magnetic field: block omitted",
            "dropped": ", ".join(k for k in stored if k not in used) + "; sink particles",
        },
        "summary_stats": {
            "total_mass_msun": float(mass.sum()), "nh_cm3": q5(nh), "temp_k": q5(temp),
            "b_mag_ug": q5(bmag) if has_b else None, "speed_kms": q5(np.sqrt(sum(v**2 for v in vel))),
            "x_hi_mass_weighted": float(np.average(hi / h_all, weights=mass)),
            "h2_fraction_mass_weighted": float(np.average(h2 / h_all, weights=mass)),
            "x_hi_floored_cells": int((hi / h_all < X_HI_FLOOR).sum()),
        },
        "caveats": [
            f"cube of native leaf cells cut from a {side[0] / PC_CM:.0f} pc window of a larger "
            "box; gas outside the cube is not in the bundle and the bundle is read as a non-periodic volume",
            "gas only: sink particles, radiation, cosmic-ray energy, dust temperature, CO and the potential are not carried",
            "x_hi is atomic hydrogen; molecular hydrogen is counted as neither H I nor ionised",
            "ion fractions other than H I are computed by HaloSight from n_H, T and Z, not taken from the run",
            "z_zsun is one number for the whole run (ch_z_atom), not a per-cell field",
            "hydrogen mass fraction is 1/1.4 = 0.7143, not 0.76; nh_cm3 is the reference",
        ],
        "viz": {"manifest": "viz/manifest_v2.json", "levels": viz["gas"]["levels"], "n": viz["levels"]["L0"]["n"],
                "fields": list(viz["gas"]["fields"])},
        "galaxy_compat": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id,
                          "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "xhat": [1.0, 0.0, 0.0],
                          "yhat": [0.0, 1.0, 0.0], "Lhat": [0.0, 0.0, 1.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("plotfile", type=Path)
    ap.add_argument("out_dir", type=Path, help="object directory to write (gas.cgs1, manifest.json, viz/)")
    ap.add_argument("--object-id", required=True)
    ap.add_argument("--source-rel", required=True, help="path below the data website, DRnn/<run>/<file>")
    ap.add_argument("--side-pc", type=float, default=500.0, help="cube side; must end on block edges (default 500)")
    ap.add_argument("--center-pc", type=float, nargs=3, default=(0.0, 0.0, 0.0), metavar=("X", "Y", "Z"))
    ap.add_argument("--md5", help="checksum listed upstream for the file (recorded, not computed)")
    ap.add_argument("--luts", type=Path, default=LUTS_DEFAULT)
    a = ap.parse_args(argv)
    command = "python scripts/convert_silcc_ism.py " + " ".join(shlex.quote(v) for v in (argv or sys.argv[1:]))
    m = convert(a.plotfile, a.out_dir, a.object_id, a.source_rel, a.side_pc, tuple(a.center_pc), a.md5, a.luts, command)
    print(json.dumps({"object_id": a.object_id, **{k: m["cgs1"][k] for k in ("bytes", "sha256", "num_cells")},
                      "mass_msun": m["summary_stats"]["total_mass_msun"], "time_myr": m["selection"]["time_myr"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
