#!/usr/bin/env python3
"""Convert a cubic cutout of one CATS snapshot (Catalogue for Astrophysical Turbulence Simulations) into a HaloSight
real-cell ISM object: `gas.cgs1` (CGS1 v4), `manifest.json` and `viz/` (tng50-viz/2, gzip-only cubes).

Usage:
    python scripts/convert_cats_ism.py RAW_FILE OUT_DIR --object-id ID --run RUN --source-rel PATH_BELOW_CATS \
        [--center-pc X Y Z --side-pc S]     (FLASH: whole leaf blocks)
        [--start I J K]                     (uniform grids: 128^3 cells from this x, y, z index)

Source: https://www.mhdturbulence.com (Burkhart et al. 2020, ApJ 905, 14). RUN selects reader, units and papers (RUNS below):
    trml_cool10, trml_cool00  Athena++ mixing layers; code units, the physical scale is chosen by HaloSight (TRML_SCALE)
    hill18                    FLASH multiphase disc patch, cgs in the file
    im17_m4                   FLASH zoom-in cloud, AMR, cgs in the file
    flash_b1                  FLASH isothermal box with compressive driving, cgs in the file, T stated in the README
    collins12                 Enzo isothermal self-gravitating box, scaling stored in the file, T from the sound speed
    li20                      Enzo supernova-driven hot gas, units in the parameter file

Cells are native and never resampled. `nh_cm3` = density / (mass per hydrogen nucleus of the run). No run stores ionisation or a
documented metallicity: `x_hi` is 0 (cgs-core then uses its CLOUDY table), `ne_cm3` is left out and `z_zsun` is one assumed number.
A cutout with one cell size gives a native L0 cube; one with several gives L0 and, for the inner half, L1.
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

SITE = "https://www.mhdturbulence.com"
DATA_URL = "https://users.flatironinstitute.org/~bburkhart/data/CATS/"
LICENSE = "LicenseRef-CATS-data-terms"  # no licence stated upstream
SUITE = "CATS"
SITE_QUOTE = ("When using a simulations from CATS in a paper please reference to the CATS methods paper (Burkhart et al. 2020; in "
              "prep.) as well as the paper(s) listed with the simulation suite.")
FREE_QUOTE = "These simulations are provided free to use with proper reference."

M_P_G, M_H_G, K_B = 1.67262192369e-24, 1.6735328e-24, 1.380649e-16
AMU_G = 1.66053906660e-24
PC_CM = 3.0856775814913673e18
KPC_CM = PC_CM * 1.0e3
MSUN_G = _bridge.MSUN_G
MYR_S = 1.0e6 * 365.25 * 86400.0
N_UNIFORM = 128  # cells per side of a cutout from a uniform grid
N_CUBE = 128  # voxels per side of the cubes of an AMR cutout
SIMFORMAT_GRID = 5  # Cartesian cells, no effective equation of state (crates/cgs-core/src/snapshot.rs)
LUTS_DEFAULT = _SCRIPTS.parent / "portals" / "ism" / "data" / "viz" / "luts" / "luts.json"
LUT_NAMES = ["tng_dusk", "tng_ice", "magma", "inferno", "viridis", "cividis", "grey"]

CATS_PAPER = "Burkhart, B., Appel, S. M., Bialy, S., et al. (2020), ApJ 905, 14, doi:10.3847/1538-4357/abc484"
FLASH_PAPER = "Fryxell, B., Olson, K., Ricker, P., et al. (2000), ApJS 131, 273, doi:10.1086/317361"
FIELDING = "Fielding, D. B., Ostriker, E. C., Bryan, G. L., & Jermyn, A. S. (2020), ApJL 894, L24, doi:10.3847/2041-8213/ab8d2c"
STONE = "Stone, J. M., Tomida, K., White, C. J., & Felker, K. G. (2020), ApJS 249, 4, doi:10.3847/1538-4365/ab929b"
# The mixing-layer runs are dimensionless (P = L = rho_hot = 1). HaloSight's choice, not the authors':
TRML_SCALE = {"box_length_pc": 100.0, "t_hot_k": 1.0e6, "n_tot_hot_cm3": 1.0e-3, "mu": 0.6}
X_H_DEFAULT = 0.76
_HOT = {"mass_per_h_g": M_P_G / X_H_DEFAULT, "mass_per_h_source": "assumed hydrogen mass fraction 0.76; the source states none"}
_TRML = {"reader": "athena", "papers": [FIELDING, CATS_PAPER, STONE], **_HOT, "z_zsun": 1.0, "readme_quote": None,
         "z_source": "assumed 1.0; the run is dimensionless"}
RUNS = {
    "trml_cool10": {**_TRML, "regime": "radiative_turbulent_mixing_layer"},
    "trml_cool00": {**_TRML, "regime": "non_radiative_turbulent_mixing_layer"},
    "hill18": {
        "reader": "flash", "regime": "supernova_driven_stratified_multiphase_ism", "readme_quote": FREE_QUOTE,
        "papers": ["Hill, A. S., Mac Low, M.-M., Gatto, A., & Ibáñez-Mejía, J. C. (2018), ApJ 862, 55, doi:10.3847/1538-4357/aacce2",
                   CATS_PAPER, "Hill, A. S., et al. (2018), Digital repository of the American Museum of Natural History, "
                   "doi:10.5531/sd.astro.2", FLASH_PAPER],
        "mass_per_h_g": 1.375 * M_P_G, "mass_per_h_source": "1.375 proton masses, the value in the run's README (Burkhart et al. 2020 "
        "gives 2.36e-24 g for the same run, 2.6 per cent more)",
        "z_zsun": 1.0, "z_source": "assumed 1.0; no metallicity field"},
    "im17_m4": {
        "reader": "flash", "regime": "zoom_in_molecular_cloud", "readme_quote": FREE_QUOTE,
        "papers": ["Ibáñez-Mejía, J. C., Mac Low, M.-M., Klessen, R. S., & Baczynski, C. (2017), ApJ 850, 62, "
                   "doi:10.3847/1538-4357/aa93fe", CATS_PAPER,
                   "Chira, R.-A., Ibáñez-Mejía, J. C., Mac Low, M.-M., & Henning, Th. (2019), A&A 630, A97, doi:10.1051/0004-6361/201833970",
                   "Chira, R.-A., et al. (2018), Digital repository of the American Museum of Natural History, doi:10.5531/sd.astro.3",
                   FLASH_PAPER],
        "mass_per_h_g": 1.1 * 2.17e-24, "mass_per_h_source": "2.17e-24 g per particle (Burkhart et al. 2020, section 2.4.2) times 1.1 "
        "particles per hydrogen nucleus (helium 0.097 and heavier elements 0.003 by number, read from the printed '0.97 and 0.3%')",
        "z_zsun": 1.0, "z_source": "assumed 1.0; no metallicity field"},
    "flash_b1": {
        "reader": "flash", "regime": "driven_isothermal_mhd_turbulence", "readme_quote": FREE_QUOTE,
        "papers": ["Federrath, C., Klessen, R. S., & Schmidt, W. (2008), ApJ 688, L79, doi:10.1086/595280", CATS_PAPER,
                   "Federrath, C., Roman-Duval, J., Klessen, R. S., Schmidt, W., & Mac Low, M.-M. (2010), A&A 512, A81, "
                   "doi:10.1051/0004-6361/200912437", "Federrath, C. (2015), MNRAS 450, 4035, doi:10.1093/mnras/stv941", FLASH_PAPER],
        "mass_per_h_g": 1.4 * M_H_G, "mass_per_h_source": "assumed 1.4 hydrogen masses (helium 0.1 by number); the source states none",
        "temp_k": 10.0, "temp_source": "isothermal run: 10 K in every cell, from its README ('sound speed 0.2 km/s (T=10k)')",
        "z_zsun": 1.0, "z_source": "assumed 1.0; no metallicity field"},
    "collins12": {
        "reader": "enzo_cube", "regime": "self_gravitating_isothermal_mhd_turbulence",
        "readme_quote": "Theses simulations are proficed free to use with proper reference.",
        "papers": ["Collins, D. C., Kritsuk, A. G., Padoan, P., et al. (2012), ApJ 750, 13, doi:10.1088/0004-637X/750/1/13", CATS_PAPER,
                   "Burkhart, B., Collins, D. C., & Lazarian, A. (2015), ApJ 808, 48, doi:10.1088/0004-637X/808/1/48"],
        "mass_per_h_g": 1.4 * M_H_G, "mass_per_h_source": "assumed 1.4 hydrogen masses, consistent with the stated 2.3 amu per particle of "
        "molecular gas; the paper's 'n_H' is density / 2.3 amu, a particle density",
        "mu": 2.3, "z_zsun": 1.0, "z_source": "assumed 1.0; no metallicity field"},
    "li20": {
        "reader": "enzo_dump", "regime": "type_ia_supernova_driven_hot_ism", "readme_quote": None,
        "papers": ["Li, M., Li, Y., Bryan, G. L., Ostriker, E. C., & Quataert, E. (2020), ApJ 894, 44, doi:10.3847/1538-4357/ab86b4",
                   CATS_PAPER], **_HOT, "z_zsun": 0.5,
        "z_source": "0.5, the metallicity of the run's cooling curve (Li et al. 2020, section 2); the file's Metal_Density is 0.020 of the "
        "gas mass in every cell and is not used by the cooling"},
}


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


def fill(block_values: np.ndarray, b: dict) -> np.ndarray:
    """Finest-grid cube [k, j, i] with every leaf cell repeated over the fine cells it covers."""
    out = np.empty((b["n"],) * 3, dtype=np.float64)
    for v, r, (i, j, k) in zip(block_values, b["ratio"], b["start"]):
        s = v.shape[0] * r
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
    n = N_CUBE if multi else nf
    z0 = nf // n  # finest cells per L0 voxel edge
    if multi and (nf % n or z0 % 2):
        raise ValueError(f"{nf} finest cells per side do not give {n}^3 cubes at two levels")
    q4 = nf // 4
    grid = (lambda a: {"L0": coarsen(a, z0), "L1": coarsen(a[q4:-q4, q4:-q4, q4:-q4], z0 // 2)}) if multi else (lambda a: {"L0": a})
    halves = {"L0": half_kpc, "L1": 0.5 * half_kpc} if multi else {"L0": half_kpc}
    levels = list(halves)
    fine_nh = fill(blocks["nh"], b)
    nh = grid(fine_nh)
    voxel_cm3 = {lv: float(np.prod(b["fine"])) * ((z0 if lv == "L0" else z0 // 2) ** 3 if multi else 1) for lv in levels}

    def mean(name: str) -> dict:
        if not multi:
            return {"L0": fill(blocks[name], b)}
        w = grid(fill(blocks[name], b) * fine_nh)
        return {lv: w[lv] / nh[lv] for lv in levels}

    dep = {"method": "leaf_cells_to_voxels_exact" if multi else "direct_cartesian_x_fastest",
           "n_elements": int(blocks["nh"].size), "n_coarse": 0, "n_straddling": 0, "lost_fraction": 0.0, "workers": 1,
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
        if not vmax > vmin:  # isothermal run: one value, coded at mid-range
            vmin, vmax = round(p005 - 0.127, 6), round(p005 + 0.127, 6)
            p10, p99 = vmin, vmax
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
        if round(pv[1], 4) <= round(pv[0], 4):
            pv = [vmin, vmax]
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
        "generator": {"deposit": "convert_cats_ism.leaf-cells/1", "vizpack": "halosight.ism-real-cubes/1",
                      "gas": "convert_cats_ism.leaf-cells/1", "source_cgs1_sha256": cgs1_sha},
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


def _grid(lo_cm, dx_cm: float, time_s: float, fields: dict, selection: dict) -> dict:
    """A uniform 128^3 cutout as one block; `fields` are [k, j, i] in cgs."""
    lo = np.asarray(lo_cm, dtype=np.float64)
    b = {"sel": np.array([0]), "lo": lo, "hi": lo + N_UNIFORM * dx_cm, "fine": np.full(3, dx_cm), "n": N_UNIFORM,
         "ratio": np.array([1]), "start": np.zeros((1, 3), dtype=int)}
    return {"b": b, "time_s": time_s, "fields": {k: np.asarray(v, dtype=np.float64)[None] for k, v in fields.items()},
            "selection": selection}


def _start(start, shape_xyz) -> tuple[int, int, int]:
    if start is None or any(s < 0 or s + N_UNIFORM > n for s, n in zip(start, shape_xyz)):
        raise ValueError(f"--start {start} does not give {N_UNIFORM} cells inside {shape_xyz}")
    return tuple(start)


def read_athena(src: Path, run: dict, a) -> dict:
    """Level-3 (finest) mesh blocks of a mixing-layer .athdf file, scaled with TRML_SCALE."""
    c = TRML_SCALE
    v_unit = (K_B * c["t_hot_k"] / (c["mu"] * M_P_G)) ** 0.5  # P/rho = 1 in the hot gas
    rho_unit = c["n_tot_hot_cm3"] * c["mu"] * M_P_G
    l_unit = c["box_length_pc"] * PC_CM
    with h5py.File(src, "r") as f:
        names = [v.decode() for v in f.attrs["VariableNames"]]
        lv, loc = f["Levels"][:], f["LogicalLocations"][:]
        top = int(f.attrs["MaxLevel"])
        nb = f.attrs["MeshBlockSize"]
        s = np.flatnonzero(lv == top)
        k0 = loc[s, 2].min()
        nx = f.attrs["RootGridSize"] * 2**top
        out = np.full((5, (loc[s, 2].max() - k0 + 1) * nb[2], nx[1], nx[0]), np.nan)
        z0, dx = float(f["x3f"][s][:, 0].min()), 1.0 / nx[0]
        for m in s:
            i, j, k = loc[m] * nb - np.array([0, 0, k0 * nb[2]])
            out[:, k:k + nb[2], j:j + nb[1], i:i + nb[0]] = f["prim"][:, m]
        time_code, x0 = float(f.attrs["Time"]), float(f.attrs["RootGridX1"][0])
    i, j, k = _start(a.start, out.shape[:0:-1])
    cut = dict(zip(names, out[:, k:k + N_UNIFORM, j:j + N_UNIFORM, i:i + N_UNIFORM]))
    lo = np.array([x0 + i * dx, x0 + j * dx, z0 + k * dx]) * l_unit
    fields = {"dens": cut["rho"] * rho_unit, "temp": cut["press"] / cut["rho"] * c["t_hot_k"]}
    fields.update({f"v{q}": cut[f"vel{n}"] * v_unit for q, n in zip("xyz", "123")})
    return _grid(lo, dx * l_unit, time_code * l_unit / v_unit, fields, {
        "time_code_units": time_code, "source_grid": "finest level of a statically refined L x L x 10 L box",
        "source_domain_lo_pc": [-50.0, -50.0, -500.0], "source_domain_hi_pc": [50.0, 50.0, 500.0],
        "physical_scale": {**c, "chosen_by": "HaloSight; the run is dimensionless and the authors give no physical scale",
                           "velocity_unit_kms": v_unit / 1.0e5, "density_unit_g_cm3": rho_unit, "time_unit_myr": l_unit / v_unit / MYR_S}})


def read_enzo_cube(src: Path, run: dict, a) -> dict:
    """Collins et al. cubes: arrays are [x, y, z] (div B is small only in that order), units are stored as strings."""
    with h5py.File(src, "r") as f:
        def unit(k):
            v, u = f[k + "_units"][()].decode().split()
            return float(v), u
        units = {k: unit(k) for k in ("length", "density", "velocity_x", "Bx")}
        n = f["density"].shape
        i, j, k = _start(a.start, n)
        cut = lambda name: f[name][i:i + N_UNIFORM, j:j + N_UNIFORM, k:k + N_UNIFORM].transpose(2, 1, 0)  # noqa: E731
        fields = {"dens": cut("density") * units["density"][0]}
        fields.update({f"v{q}": cut(f"velocity_{q}") * units["velocity_x"][0] for q in "xyz"})
        fields.update({f"b{q}": cut(f"B{q}") * units["Bx"][0] for q in "xyz"})
    cs = units["velocity_x"][0]  # code velocity unit = isothermal sound speed
    run["temp_k"] = run["mu"] * AMU_G * cs**2 / K_B
    run["temp_source"] = (f"isothermal run: mu m c_s^2 / k_B in every cell with mu = 2.3 amu (Burkhart et al. 2020, section 2.3.1) and "
                          f"c_s = {cs / 1e5:g} km/s, the velocity unit stored in the file")
    dx = units["length"][0] / n[0]
    return _grid(np.array([i, j, k]) * dx, dx, float("nan"), fields, {
        "source_domain_lo_pc": [0.0] * 3, "source_domain_hi_pc": [units["length"][0] / PC_CM] * 3, "periodic_source": True,
        "source_grid": "256^3 reduction by the authors of a 512^3 AMR run",
        "units_stored_in_file": {k: f"{v} {u}" for k, (v, u) in units.items()}})


def read_enzo_dump(src: Path, run: dict, a) -> dict:
    """Li et al. Enzo dump: `src` is the parameter file, the one grid is in <src>.cpu0000."""
    par = dict(re.findall(r"^#?(\w+)\s*=\s*(\S+)", src.read_text(), re.M))
    lu, tu, du = (float(par[k]) for k in ("LengthUnits", "TimeUnits", "DensityUnits"))
    edge = [float(v) for v in re.search(r"^DomainLeftEdge\s*=\s*(.+)$", src.read_text(), re.M).group(1).split()]
    right = [float(v) for v in re.search(r"^DomainRightEdge\s*=\s*(.+)$", src.read_text(), re.M).group(1).split()]
    with h5py.File(str(src) + ".cpu0000", "r") as f:
        g = f["Grid00000001"]
        n = g["Density"].shape
        i, j, k = _start(a.start, n[::-1])
        cut = lambda name: g[name][k:k + N_UNIFORM, j:j + N_UNIFORM, i:i + N_UNIFORM]  # noqa: E731
        fields = {"dens": cut("Density") * du, "temp": cut("Temperature")}
        fields.update({f"v{q}": cut(f"{q}-velocity") * (lu / tu) for q in "xyz"})
    dx = (right[0] - edge[0]) / n[2] * lu
    lo = np.array(edge) * lu + np.array([i, j, k]) * dx
    return _grid(lo, dx, float(par["InitialTime"]) * tu, fields, {
        "source_domain_lo_pc": [v * lu / PC_CM for v in edge], "source_domain_hi_pc": [v * lu / PC_CM for v in right],
        "periodic_source": True, "source_grid": f"uniform {n[2]}^3",
        "units_from_parameter_file": {"length_cm": lu, "time_s": tu, "density_g_cm3": du}})


def read_flash(src: Path, run: dict, a) -> dict:
    """Leaf blocks inside the cube of --side-pc at --center-pc; they must fill it."""
    with h5py.File(src, "r") as f:
        bb = f["bounding box"][:].astype(np.float64)
        leaf = f["node type"][:] == 1
        nb = f["dens"].shape[1]
        mid, size = bb.mean(axis=2), bb[..., 1] - bb[..., 0]
        sel = np.flatnonzero(leaf & (np.abs(mid - np.array(a.center_pc) * PC_CM) < 0.5 * a.side_pc * PC_CM).all(axis=1))
        if not sel.size:
            raise ValueError("no leaf block in the cutout")
        lo, hi = bb[sel, :, 0].min(axis=0), bb[sel, :, 1].max(axis=0)
        fine = size[sel].min(axis=0) / nb
        n = np.rint((hi - lo) / fine).astype(int)
        if len(set(n)) != 1 or abs(np.prod(size[sel], axis=1).sum() / np.prod(hi - lo) - 1.0) > 1.0e-5:
            raise ValueError(f"leaf blocks do not fill a cube: {n} finest cells; align the cutout with block edges")
        if np.abs((hi - lo) / (a.side_pc * PC_CM) - 1.0).max() > 1.0e-3:
            raise ValueError(f"the blocks span {(hi - lo) / PC_CM} pc, not {a.side_pc} pc")
        first, last = int(sel.min()), int(sel.max()) + 1
        rd = lambda name: f[name][first:last][sel - first].astype(np.float64)  # noqa: E731
        fields = {"dens": rd("dens"), **{f"v{q}": rd(f"vel{q}") for q in "xyz"}}
        if "temp" in f:
            fields["temp"] = rd("temp")
        if "magx" in f:
            fields.update({f"b{q}": rd(f"mag{q}") for q in "xyz"})
        time_s = {k.decode().strip(): float(v) for k, v in f["real scalars"][:]}["time"]
        selection = {"source_domain_lo_pc": (bb[leaf, :, 0].min(axis=0) / PC_CM).tolist(),
                     "source_domain_hi_pc": (bb[leaf, :, 1].max(axis=0) / PC_CM).tolist(),
                     "source_leaf_cells": int(leaf.sum()) * nb**3, "leaf_blocks": int(sel.size)}
    b = {"sel": sel, "lo": lo, "hi": hi, "fine": fine, "n": int(n[0]), "ratio": np.rint(size[sel, 0] / nb / fine[0]).astype(int),
         "start": np.rint((bb[sel, :, 0] - lo) / fine).astype(int)}
    return {"b": b, "time_s": time_s, "fields": fields, "selection": selection}


READERS = {"athena": read_athena, "flash": read_flash, "enzo_cube": read_enzo_cube, "enzo_dump": read_enzo_dump}


def convert(src: Path, out_dir: Path, a, command: str = "") -> dict:
    object_id, run = a.object_id, dict(RUNS[a.run])
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,63}", object_id):
        raise ValueError(f"object id {object_id!r} is not [A-Za-z][A-Za-z0-9_]{{1,63}}")
    raw = READERS[run["reader"]](src, run, a)
    b, fl = raw["b"], raw["fields"]
    dens, temp = fl["dens"], fl.get("temp")
    if temp is None:
        temp = np.full(dens.shape, run["temp_k"])
    if not all(np.isfinite(v).all() for v in fl.values()) or dens.min() <= 0.0 or temp.min() <= 0.0:
        raise ValueError("non-finite values, or non-positive density or temperature, in the cutout")
    nb = dens.shape[1]
    vel = [fl[f"v{q}"] / 1.0e5 for q in "xyz"]
    has_b = "bx" in fl
    mag = [fl[f"b{q}"] * 1.0e6 for q in "xyz"] if has_b else []
    nh = dens / run["mass_per_h_g"]
    d = b["fine"] * b["ratio"][:, None]  # cell edges per block [cm]
    cell_cm3 = np.prod(d, axis=1)[:, None, None, None]
    mass = dens * cell_cm3 / MSUN_G
    center, side = 0.5 * (b["lo"] + b["hi"]), b["hi"] - b["lo"]
    half_kpc = float(0.5 * side.max() / KPC_CM)
    corner = b["lo"] + b["start"] * b["fine"] - center
    ax = [(corner[:, c, None] + (np.arange(nb) + 0.5) * d[:, c, None]) / KPC_CM for c in range(3)]
    shape = dens.shape
    cells = {
        "x_kpc": np.broadcast_to(ax[0][:, None, None, :], shape), "y_kpc": np.broadcast_to(ax[1][:, None, :, None], shape),
        "z_kpc": np.broadcast_to(ax[2][:, :, None, None], shape),
        "vx_kms": vel[0], "vy_kms": vel[1], "vz_kms": vel[2], "nh_cm3": nh, "temp_k": temp,
        "z_zsun": np.full(shape, run["z_zsun"]), "hsml_kpc": np.broadcast_to(np.cbrt(cell_cm3) / KPC_CM, shape),
        "mass_msun": mass, "x_hi": np.zeros(shape),
    }
    if has_b:
        cells.update({"bx_ug": mag[0], "by_ug": mag[1], "bz_ug": mag[2]})
    uniform = len(set(b["ratio"])) == 1
    cols = {k: np.ascontiguousarray((fill(v, b) if uniform else v).reshape(-1), dtype="<f4") for k, v in cells.items()}
    num = int(dens.size)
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
    if has_b:
        blocks["bmag"] = np.sqrt(sum(v**2 for v in mag))
    snapshot = int(re.search(r"(\d+)(?:\.\w+)?$", a.source_rel).group(1))
    viz = build_viz(out_dir / "viz", object_id, snapshot, b, blocks, half_kpc, float(mass.sum()),
                    run["mass_per_h_g"] / MSUN_G, cgs1_sha, a.luts)
    flags = _bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS | (_bridge.CGS1_FLAG_BFIELD if has_b else 0)

    def q5(v) -> dict:
        return dict(zip(("min", "p05", "median", "p95", "max"), _pct(v, [0, 5, 50, 95, 100])))

    dx_pc = np.round(d[:, 0] / PC_CM, 6)
    sizes = sorted(float(v) for v in set(dx_pc))
    trml = run["reader"] == "athena"
    t_src = run.get("temp_source") or ("pressure / density in units of the hot phase, times 1e6 K" if trml else "native temperature field, as stored")
    data_file = Path(str(src) + ".cpu0000") if run["reader"] == "enzo_dump" else src
    data_rel = a.source_rel + (".cpu0000" if run["reader"] == "enzo_dump" else "")
    caveats = [
        f"cube of native cells ({side[0] / PC_CM:.4g} pc) cut from a larger box; gas outside the cube is not in the bundle and the bundle "
        "is read as a non-periodic volume",
        "the run stores no ionisation state: HaloSight computes every ion fraction, H I included, from n_H, T and Z",
        f"z_zsun is one number for the whole run: {run['z_source']}",
        f"n_H = density / {run['mass_per_h_g']:.4e} g per hydrogen nucleus: {run['mass_per_h_source']}",
    ]
    if "temp_k" in run:
        caveats.insert(1, f"{run['temp_source']}; the gas would be molecular at this temperature and density, but H2 is not followed, so "
                       "H I columns computed by HaloSight are upper limits for atomic gas")
    if trml:
        caveats.insert(0, "the simulation is dimensionless; the physical scale (100 pc box length, 1e6 K hot gas, 1e-3 particles per cm^3 "
                       "in the hot gas, mean molecular weight 0.6) was chosen by HaloSight and is not from the authors")
    manifest = {
        "schema": "halosight.cgs1_bundle/1",
        "family": "cats",
        "regime": run["regime"],
        "object_id": object_id,
        "source_repository": "CATS: Catalogue for Astrophysical Turbulence Simulations",
        "doi": "10.3847/1538-4357/abc484",
        "license": LICENSE,
        "license_statement": {"stated_licence": None, "terms_quote": SITE_QUOTE, "terms_url": SITE + "/",
                              "run_readme_quote": run["readme_quote"],
                              "note": "no licence is stated upstream; this is a derived product hosted for HaloSight and it is removed on "
                                      "request"},
        "source_record_url": SITE + "/",
        "source_file_url": DATA_URL + data_rel,
        "source_filename": Path(data_rel).name,
        "source_bytes": data_file.stat().st_size,
        "source_sha256": sha256_file(data_file),
        "papers": run["papers"],
        "provenance": {"conversion_command": command, "converter": "scripts/convert_cats_ism.py",
                       "converter_sha256": sha256_file(Path(__file__).resolve()), "repo_commit": _repo_commit()},
        "selection": {
            "run": a.run, "snapshot_index": snapshot, "time_myr": None if np.isnan(raw["time_s"]) else raw["time_s"] / MYR_S,
            "patch_type": "whole_leaf_block_cube_cutout" if run["reader"] == "flash" else "native_cell_cube_cutout",
            "start_index_xyz": list(a.start) if a.start else None,
            "cutout_center_pc": [float(v) for v in center / PC_CM], "cutout_side_pc": [float(v) for v in side / PC_CM],
            "cell_sizes_pc": sizes, "cells_per_size": [int((dx_pc == v).sum()) * nb**3 for v in sizes],
            "grid_shape": [b["n"]] * 3 if uniform else None, **raw["selection"],
        },
        "cgs1": {"file": "gas.cgs1", "version": 4, "bytes": cgs1_path.stat().st_size, "sha256": cgs1_sha,
                 "num_cells": num, "code_id": SIMFORMAT_GRID, "flags": flags,
                 "order": "x-fastest" if uniform else "leaf blocks in file order, x-fastest inside a block"},
        "physics_and_units": {
            "box_size_pc": 2.0e3 * half_kpc, "hsml_kpc_median": float(np.median(cols["hsml_kpc"])),
            "mass_per_h_nucleus_g": run["mass_per_h_g"], "mass_per_h_source": run["mass_per_h_source"],
            "hydrogen_mass_fraction": M_P_G / run["mass_per_h_g"], "myr_s": MYR_S,
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": "cell centres minus the cutout centre", "vx_kms, vy_kms, vz_kms": "native velocity, box frame",
            "nh_cm3": "native density / mass per hydrogen nucleus", "temp_k": t_src, "mass_msun": "density * cell volume",
            "hsml_kpc": "(dx dy dz)^(1/3)", "x_hi": "0 = not provided by the run (HaloSight uses its ionisation table)",
            "ne_cm3": "not provided by the run: block omitted", "z_zsun": run["z_source"],
            "bx_ug, by_ug, bz_ug": "native magnetic field in microgauss" if has_b else "run without magnetic field: block omitted",
        },
        "summary_stats": {
            "total_mass_msun": float(mass.sum()), "nh_cm3": q5(nh), "temp_k": q5(temp),
            "b_mag_ug": q5(blocks["bmag"]) if has_b else None, "speed_kms": q5(np.sqrt(sum(v**2 for v in vel))),
        },
        "caveats": caveats,
        "viz": {"manifest": "viz/manifest_v2.json", "levels": viz["gas"]["levels"], "n": viz["levels"]["L0"]["n"],
                "fields": list(viz["gas"]["fields"])},
        "galaxy_compat": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id,
                          "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "xhat": [1.0, 0.0, 0.0],
                          "yhat": [0.0, 1.0, 0.0], "Lhat": [0.0, 0.0, 1.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False, ensure_ascii=False) + "\n")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("raw", type=Path, help="snapshot file (li20: the Enzo parameter file next to its .cpu0000)")
    ap.add_argument("out_dir", type=Path, help="object directory to write (gas.cgs1, manifest.json, viz/)")
    ap.add_argument("--object-id", required=True)
    ap.add_argument("--run", required=True, choices=RUNS)
    ap.add_argument("--source-rel", required=True, help="path of the file below the CATS data folder")
    ap.add_argument("--center-pc", type=float, nargs=3, default=(0.0, 0.0, 0.0), metavar=("X", "Y", "Z"))
    ap.add_argument("--side-pc", type=float, help="FLASH runs: cube side; must end on block edges")
    ap.add_argument("--start", type=int, nargs=3, metavar=("I", "J", "K"), help="uniform grids: first x, y, z cell")
    ap.add_argument("--luts", type=Path, default=LUTS_DEFAULT)
    a = ap.parse_args(argv)
    command = "python scripts/convert_cats_ism.py " + " ".join(shlex.quote(v) for v in (argv or sys.argv[1:]))
    m = convert(a.raw, a.out_dir, a, command)
    print(json.dumps({"object_id": a.object_id, **{k: m["cgs1"][k] for k in ("bytes", "sha256", "num_cells")},
                      "mass_msun": m["summary_stats"]["total_mass_msun"], "time_myr": m["selection"]["time_myr"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
