#!/usr/bin/env python3
"""Convert a cubic cutout of one TIGRESS public-release snapshot (Athena VTK, CC-BY-4.0) into a
HaloSight real-cell ISM object: `gas.cgs1` (CGS1 v4), `manifest.json` and `viz/` (tng50-viz/2,
gzip-only L0 cubes at the native grid).

Usage:
    python scripts/convert_tigress_ism.py INPUT.vtk OUT_DIR --object-id ID \
        --coolftn astro-tigress/astro_tigress/coolftn.txt [--ncell 128] [--center-pc 0 0 0]

Source: Kim, C.-G., Ostriker, E., Gong, M., Kim, J.-G., "TIGRESS simulation data" (Princeton
University, 2022), doi:10.34770/ackh-7y71, rights "Creative Commons Attribution 4.0 International".
Models R8_4pc and R8_2pc (solar neighbourhood); file kinds `MHD` (|z| < 512 pc) and `MHD_PI`
(full height, with the neutral fraction from UV post-processing). Papers: Kim & Ostriker (2017),
ApJ 846, 133, doi:10.3847/1538-4357/aa8599; for `MHD_PI` also Kado-Fong, Kim, Ostriker & Kim
(2020), ApJ 897, 143, doi:10.3847/1538-4357/ab9abd.

Units (astro-tigress `miscellaneous/units.py`, `astro_tigress/ytathena.py`): length pc, velocity
km/s, density unit muH * mH per cm^3 with muH = 1.4271 and mH = 1.008 u, so the code density IS
n_H in cm^-3 (hydrogen mass fraction 1/1.4271 = 0.7007, not HaloSight's default 0.76).
  nh_cm3    = density
  mass_msun = density * muH * mH * dx^3
  temp_k    = mu(T1) * T1, T1 = (pressure/density) * mH * (km/s)^2 / k_B, mu from the T1 -> temp
              table `coolftn.txt` of astro-tigress (passed with --coolftn, not redistributed here)
  b*_ug     = cell_centered_B * sqrt(4 pi * muH * mH * (km/s)^2) / 1e-6
  v*_kms    = velocity (shearing-box frame: the background shear v_y = -q Omega x is included)
  hsml_kpc  = dx (uniform Cartesian voxels; cgs-core detects hsml == dx for code_id 5)
  z_zsun    = 1.0 everywhere: ASSUMED. The simulation cools at solar metallicity. The release
              documentation (its README, astro-tigress README, docs/read_data_1-MHD.ipynb,
              docs/read_data_3-MHD_PI.ipynb) lists density, velocity, pressure and cell_centered_B
              for `MHD` files; the files also hold gravitational_potential and three
              specific_scalar fields that it does not describe, so they are not ingested.
  x_hi      = 0.0 for `MHD` (cgs-core then uses its CLOUDY table); `specific_scalar[0]` for
              `MHD_PI`: "the equilibrium HI fraction x_HI = n_HI/n_H obtained by balancing
              radiative recombination with collisional ionization + photoionization", cosmic-ray
              ionization not considered (docs/read_data_3-MHD_PI.ipynb), with
              ne_cm3 = nh_cm3 * (1 - x_hi) (electrons from hydrogen only, same notebook).
The cutout is ncell^3 native cells, never resampled. Coordinates are relative to its centre.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import re
import shlex
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))
import hdf5_mmap_bridge as _bridge  # noqa: E402

DOI = "10.34770/ackh-7y71"
RECORD_URL = "https://doi.org/10.34770/ackh-7y71"
DOWNLOAD_BASE = "https://g-ef94ef.f0ad1.36fe.data.globus.org/10.34770/ackh-7y71/330"
LICENSE = "CC-BY-4.0"
SUITE = "TIGRESS-R8"
PAPER_KO17 = "Kim, C.-G., & Ostriker, E. C. (2017), ApJ 846, 133, doi:10.3847/1538-4357/aa8599"
PAPER_KF20 = "Kado-Fong, E., Kim, J.-G., Ostriker, E. C., & Kim, C.-G. (2020), ApJ 897, 143, doi:10.3847/1538-4357/ab9abd"
DATA_CITE = (
    "Kim, C.-G., Ostriker, E., Gong, M., & Kim, J.-G. (2022), TIGRESS simulation data, "
    "Princeton University, doi:10.34770/ackh-7y71"
)

MU_H = 1.4271
M_H_G = 1.008 * 1.66053906660e-24  # astro-tigress units.py: mH = 1.008 u
K_B = 1.380649e-16
PC_CM = 3.0856775814913673e18
KMS_CM = 1.0e5
MSUN_G = _bridge.MSUN_G
RHO_UNIT_CGS = MU_H * M_H_G
T1_PER_P_OVER_RHO = M_H_G * KMS_CM**2 / K_B
UG_PER_CODE_B = math.sqrt(4.0 * math.pi * RHO_UNIT_CGS * KMS_CM**2) / 1.0e-6
MYR_PER_CODE_TIME = (PC_CM / KMS_CM) / (1.0e6 * 365.25 * 86400.0)
MSUN_PER_NH_PC3 = RHO_UNIT_CGS * PC_CM**3 / MSUN_G

SIMFORMAT_ATHENA_PP = 5  # SfGasModel::None, is_cartesian_grid (crates/cgs-core/src/snapshot.rs)
V_CAP_KMS = 200.0  # same linear velocity window as the other grid objects; clipping is recorded
LUTS_DEFAULT = _SCRIPTS.parent / "portals" / "ism" / "data" / "viz" / "luts" / "luts.json"
LUT_NAMES = ["tng_dusk", "tng_ice", "magma", "inferno", "viridis", "cividis", "grey"]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


def read_vtk_header(path: Path) -> dict:
    """Header and field offsets of a single-block Athena legacy VTK file (big-endian float32)."""
    size = path.stat().st_size
    with open(path, "rb") as f:

        def line() -> str:
            return f.readline().decode("ascii", "replace").strip()

        if not line().startswith("# vtk DataFile"):
            raise ValueError(f"{path}: not a legacy VTK file")
        title = line()
        if line() != "BINARY" or line() != "DATASET STRUCTURED_POINTS":
            raise ValueError(f"{path}: expected BINARY STRUCTURED_POINTS")
        dims = [int(v) - 1 for v in line().split()[1:]]
        origin = [float(v) for v in line().split()[1:]]
        spacing = [float(v) for v in line().split()[1:]]
        n = int(line().split()[1])
        if n != dims[0] * dims[1] * dims[2] or len(set(spacing)) != 1:
            raise ValueError(f"{path}: CELL_DATA {n} or spacing {spacing} does not fit a uniform grid {dims}")
        fields = {}
        while f.tell() < size:
            tok = line().split()
            if not tok:
                continue
            if tok[0] == "SCALARS":
                line()  # LOOKUP_TABLE default
                ncomp = 1
            elif tok[0] == "VECTORS":
                ncomp = 3
            else:
                raise ValueError(f"{path}: unexpected VTK line {tok!r} at byte {f.tell()}")
            if tok[2] != "float":
                raise ValueError(f"{path}: field {tok[1]} is {tok[2]}, expected float")
            fields[tok[1]] = (ncomp, f.tell())
            f.seek(4 * ncomp * n, 1)
        if f.tell() != size:
            raise ValueError(f"{path}: truncated VTK file ({size} B, fields end at {f.tell()})")
    m = re.search(r"time=\s*([0-9.eE+-]+)", title)
    if not m:
        raise ValueError(f"{path}: no time in VTK title {title!r}")
    return {"title": title, "dims": dims, "origin": origin, "dx_pc": spacing[0], "fields": fields,
            "time_code": float(m.group(1)), "bytes": size}


def read_cutout(path: Path, hdr: dict, name: str, lo: tuple[int, int, int], n: int) -> np.ndarray:
    """Field `name` on the n^3 cells starting at index lo=(i,j,k), as float64 [k, j, i(, comp)]."""
    ncomp, offset = hdr["fields"][name]
    nx, ny, nz = hdr["dims"]
    shape = (nz, ny, nx) if ncomp == 1 else (nz, ny, nx, 3)
    mm = np.memmap(path, dtype=">f4", mode="r", offset=offset, shape=shape)
    out = np.array(mm[lo[2]:lo[2] + n, lo[1]:lo[1] + n, lo[0]:lo[0] + n], dtype=np.float64)
    if not np.isfinite(out).all():
        raise ValueError(f"{path}: field {name} has non-finite values in the cutout")
    return out


def load_coolftn(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """(T1, temp) columns of astro-tigress coolftn.txt (columns: cool heat temp t1)."""
    tab = np.loadtxt(path)
    if tab.ndim != 2 or tab.shape[1] != 4 or not (np.diff(tab[:, 3]) > 0).all():
        raise ValueError(f"{path}: expected 4 columns (cool heat temp t1) with increasing t1")
    return tab[:, 3], tab[:, 2]


def temperature_k(t1: np.ndarray, t1_tab: np.ndarray, temp_tab: np.ndarray) -> np.ndarray:
    """astro-tigress `coolftn.get_temp`: linear in T1 on the uniform-log T1 grid, extrapolating
    with the first/last interval outside the table."""
    dlog = math.log10(t1_tab[1] / t1_tab[0])
    idx = np.clip((np.log10(t1 / t1_tab[0]) / dlog).astype(np.int64), 0, len(t1_tab) - 2)
    idx[t1 < t1_tab[0]] = 0
    t_i, t_ip1 = temp_tab[idx], temp_tab[idx + 1]
    return t_i + (t_ip1 - t_i) * (t1 - t1_tab[idx]) / (t1_tab[idx + 1] - t1_tab[idx])


def _pct(a: np.ndarray, q) -> list[float]:
    return [float(v) for v in np.percentile(a, q)]


def _encode(key: str, cube: np.ndarray, vmin: float, vmax: float, l0_dir: Path) -> tuple[dict, np.ndarray]:
    """u8 cube (0 empty, 1..255 linear in [vmin, vmax]) written as gzip level 9, mtime 0."""
    fin = np.isfinite(cube)
    q = np.zeros(cube.shape, dtype=np.uint8)
    u = np.clip((cube[fin] - vmin) / (vmax - vmin), 0.0, 1.0)
    q[fin] = (np.rint(u * 254.0) + 1).astype(np.uint8)
    raw = q.tobytes()
    raw_sha = hashlib.sha256(raw).hexdigest()
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    rel = f"gas/L0/{key}.{raw_sha[:12]}.u8.gz"
    (l0_dir / Path(rel).name).write_bytes(gz)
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


def build_viz(viz_dir: Path, object_id: str, snapshot: int, n: int, dx_kpc: float, cols: dict,
              cgs1_sha: str, luts_src: Path) -> dict:
    """L0 cubes at the native grid: voxel (i, j, k) is cell (i, j, k), x-fastest, nothing deposited."""
    t0 = time.perf_counter()
    l0_dir = viz_dir / "gas" / "L0"
    l0_dir.mkdir(parents=True, exist_ok=True)
    (viz_dir / "luts").mkdir(exist_ok=True)
    luts_bytes = luts_src.read_bytes()
    (viz_dir / "luts" / "luts.json").write_bytes(luts_bytes)
    half_kpc = 0.5 * n * dx_kpc
    nh = cols["nh_cm3"].astype(np.float64)
    mass_cgs1 = float(cols["mass_msun"].astype(np.float64).sum())
    msun_per_nh_voxel = MSUN_PER_NH_PC3 * (dx_kpc * 1.0e3) ** 3
    deposit = {"method": "direct_cartesian_x_fastest", "n_elements": n**3, "n_coarse": 0, "n_straddling": 0,
               "lost_fraction": 0.0, "workers": 1,
               "source_order": "x-fastest (iz,iy,ix), as stored in the Athena VTK file",
               "max_coord_err_kpc": 0.0}
    fields: dict = {}
    logs = [("nH", "n_H", "cm^-3", "density", "gas.cgs1 nh_cm3", "tng_dusk", nh)]
    logs.append(("T", "T", "K", "mass_weighted", "gas.cgs1 temp_k (mass-weighted)", "inferno",
                 cols["temp_k"].astype(np.float64)))
    if "bx_ug" in cols:
        bmag = np.sqrt(sum(cols[k].astype(np.float64) ** 2 for k in ("bx_ug", "by_ug", "bz_ug")))
        logs.append(("Bmag", "|B|", "uG", "mass_weighted", "gas.cgs1 sqrt(bx^2+by^2+bz^2) uG (mass-weighted)",
                     "inferno", bmag))
    nh3 = nh.reshape(n, n, n)
    for key, label, units, kind, source, cmap, lin in logs:
        with np.errstate(divide="ignore"):
            cube = np.where(lin > 0.0, np.log10(np.where(lin > 0.0, lin, 1.0)), np.nan)
        fin = cube[np.isfinite(cube)]
        p005, p01, p05, p10, p50, p99, p995, p999 = _pct(fin, [0.5, 1, 5, 10, 50, 99, 99.5, 99.9])
        vmin, vmax = round(p005, 6), round(p999, 6)
        if not vmax > vmin:
            raise RuntimeError(f"{key}: invalid stretch vmin={vmin} vmax={vmax}")
        entry, q = _encode(key, cube, vmin, vmax, l0_dir)
        entry["stats"] = {"stretch": "p0.5..p99.9", **entry["stats"], "p005": round(p005, 6), "p01": round(p01, 6),
                          "p50": round(p50, 6), "p99": round(p99, 6), "p999": round(p999, 6)}
        entry["deposit"] = dict(deposit)
        if key == "nH":
            dec = np.where(q > 0, 10.0 ** (vmin + (q.astype(np.float64) - 1.0) * (vmax - vmin) / 254.0), 0.0)
            mass_raw = float(nh.sum() * msun_per_nh_voxel)
            mass_u8 = float(dec.sum() * msun_per_nh_voxel)
            entry["deposit"].update({
                "msun_per_nh_voxel": msun_per_nh_voxel,
                "mass_cgs1_msun": round(mass_cgs1, 6), "mass_cube_raw_msun": round(mass_raw, 6),
                "mass_rel_err_raw": round((mass_raw - mass_cgs1) / mass_cgs1, 8),
                "mass_cube_u8_msun": round(mass_u8, 6),
                "mass_rel_err_u8": round((mass_u8 - mass_cgs1) / mass_cgs1, 8),
            })
            col = nh3.sum(axis=0) * (dx_kpc * 1.0e3 * PC_CM)
            pv = _pct(np.log10(col[col > 0.0]), [5.0, 99.5])
            proj = {"kind": "column", "units": "cm^-2", "vmin": round(pv[0], 4), "vmax": round(pv[1], 4)}
        else:
            mean = (lin.reshape(n, n, n) * nh3).sum(axis=0) / nh3.sum(axis=0)
            pv = _pct(np.log10(mean[mean > 0.0]), [5.0, 99.5])
            proj = {"kind": "weighted_mean", "weight": "nH", "units": units,
                    "vmin": round(pv[0], 4), "vmax": round(pv[1], 4)}
        fields[key] = {"label": label, "units": units, "kind": kind, "source": source, "vmin": vmin, "vmax": vmax,
                       "cmap": cmap, "proj": proj,
                       "vol_window": [round(p10, 4), round(p995 if key == "nH" else p99, 4)],
                       "cubes": {"L0": entry}}
    mass64 = cols["mass_msun"].astype(np.float64)
    for comp in "xyz":
        key = f"v{comp}"
        cube = cols[f"{key}_kms"].astype(np.float64)
        entry, _ = _encode(key, cube, -V_CAP_KMS, V_CAP_KMS, l0_dir)
        p01, p50, p99 = _pct(cube, [1, 50, 99])
        entry["stats"] = {"stretch": "symmetric_v_cap", **entry["stats"], "p01": round(p01, 6), "p50": round(p50, 6),
                          "p99": round(p99, 6),
                          "mean_mass_weighted": round(float(np.average(cube, weights=mass64)), 6)}
        entry["deposit"] = dict(deposit)
        fields[key] = {"label": f"v_{comp}", "units": "km/s", "kind": "velocity", "encoding": "linear",
                       "component": comp, "vmin": -V_CAP_KMS, "vmax": V_CAP_KMS, "cmap": "tng_ice",
                       "source": f"gas.cgs1 {key}_kms (mass-weighted, box rest frame)", "frame": "box rest frame",
                       "cubes": {"L0": entry}}
    seconds = round(time.perf_counter() - t0, 4)
    for f in fields.values():
        f["cubes"]["L0"]["deposit"]["seconds"] = seconds
    manifest = {
        "schema": "tng50-viz/2",
        "created": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generator": {"deposit": "direct-cartesian/1", "vizpack": "halosight.ism-real-cubes/1",
                      "gas": "direct-cartesian/1", "source_cgs1_sha256": cgs1_sha},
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
        "levels": {"L0": {"half_kpc": half_kpc, "n": n, "voxel_kpc": dx_kpc, "r_mask_kpc": None,
                          "half_pc": half_kpc * 1.0e3, "voxel_pc": dx_kpc * 1.0e3}},
        "gas": {"levels": ["L0"], "fields": fields,
                "vectors": {"v": {"components": ["vx", "vy", "vz"], "units": "km/s", "frame": "box rest frame",
                                  "V": V_CAP_KMS}}},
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


def convert(input_vtk: Path, out_dir: Path, object_id: str, coolftn: Path, ncell: int = 128,
            center_pc: tuple[float, float, float] = (0.0, 0.0, 0.0), source_rel: str | None = None,
            luts: Path = LUTS_DEFAULT, command: str = "", kind: str | None = None) -> dict:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,63}", object_id):
        raise ValueError(f"object id {object_id!r} is not [A-Za-z][A-Za-z0-9_]{{1,63}}")
    hdr = read_vtk_header(input_vtk)
    dx_pc = hdr["dx_pc"]
    lo = []
    for c, o, nax in zip(center_pc, hdr["origin"], hdr["dims"]):
        i0 = (c - 0.5 * ncell * dx_pc - o) / dx_pc
        if abs(i0 - round(i0)) > 1e-9 or round(i0) < 0 or round(i0) + ncell > nax:
            raise ValueError(f"cutout centre {center_pc} pc with {ncell} cells is off the cell faces or the domain")
        lo.append(int(round(i0)))
    lo = tuple(lo)
    kind = kind or input_vtk.parent.name
    n_scalars = sum(k.startswith("specific_scalar") for k in hdr["fields"])
    if kind not in ("MHD", "MHD_PI") or (kind == "MHD_PI" and n_scalars != 1):
        raise ValueError(f"file kind {kind!r} (from --kind or the parent directory) must be MHD or MHD_PI; "
                         f"an MHD_PI file carries exactly one specific_scalar, found {n_scalars}")
    m = re.search(r"(R8_\dpc)\.(\d{4})\.vtk$", input_vtk.name)
    if not m:
        raise ValueError(f"{input_vtk.name}: expected <model>.<snapshot>.vtk")
    model, snapshot = m.group(1), int(m.group(2))
    source_rel = source_rel or f"{model}/{m.group(2)}/{kind}/{input_vtk.name}"

    rho = read_cutout(input_vtk, hdr, "density", lo, ncell)
    prs = read_cutout(input_vtk, hdr, "pressure", lo, ncell)
    vel = read_cutout(input_vtk, hdr, "velocity", lo, ncell)
    bcc = read_cutout(input_vtk, hdr, "cell_centered_B", lo, ncell)
    if (rho <= 0.0).any() or (prs <= 0.0).any():
        raise ValueError("non-positive density or pressure in the cutout")
    t1_tab, temp_tab = load_coolftn(coolftn)
    t1 = (prs / rho) * T1_PER_P_OVER_RHO
    temp = temperature_k(t1.reshape(-1), t1_tab, temp_tab)
    n3 = ncell**3
    dx_kpc = dx_pc * 1.0e-3
    half_kpc = 0.5 * ncell * dx_kpc
    ax = (-half_kpc + (np.arange(ncell) + 0.5) * dx_kpc).astype(np.float64)
    zg, yg, xg = np.meshgrid(ax, ax, ax, indexing="ij")  # arrays are [k, j, i]: flatten is x-fastest
    f4 = lambda a: np.ascontiguousarray(np.asarray(a).reshape(-1), dtype="<f4")  # noqa: E731
    cols = {
        "x_kpc": f4(xg), "y_kpc": f4(yg), "z_kpc": f4(zg),
        "vx_kms": f4(vel[..., 0]), "vy_kms": f4(vel[..., 1]), "vz_kms": f4(vel[..., 2]),
        "nh_cm3": f4(rho), "temp_k": f4(temp),
        "z_zsun": np.full(n3, 1.0, dtype="<f4"), "hsml_kpc": np.full(n3, dx_kpc, dtype="<f4"),
        "mass_msun": f4(rho * (MSUN_PER_NH_PC3 * dx_pc**3)),
        "x_hi": np.zeros(n3, dtype="<f4"),
        "bx_ug": f4(bcc[..., 0] * UG_PER_CODE_B), "by_ug": f4(bcc[..., 1] * UG_PER_CODE_B),
        "bz_ug": f4(bcc[..., 2] * UG_PER_CODE_B),
    }
    if kind == "MHD_PI":
        xhi = read_cutout(input_vtk, hdr, "specific_scalar[0]", lo, ncell)
        if xhi.min() < 0.0 or xhi.max() > 1.0 + 1e-6:
            raise ValueError(f"specific_scalar[0] outside [0, 1]: {xhi.min()} .. {xhi.max()}")
        xhi = np.clip(xhi, 0.0, 1.0)
        cols["x_hi"] = f4(xhi)
        cols["ne_cm3"] = f4(rho * (1.0 - xhi))
    for name, arr in cols.items():
        if len(arr) != n3 or not np.isfinite(arr).all():
            raise ValueError(f"output column {name} has a wrong length or non-finite values")
    meta = {
        "num_cells": n3, "redshift": 0.0, "box_size_kpc": 2.0 * half_kpc, "center_kpc": (0.0, 0.0, 0.0),
        "rvir_kpc": half_kpc, "code_type": SIMFORMAT_ATHENA_PP, "periodic": False, "cosmology": None,
        "xhat": (1.0, 0.0, 0.0), "yhat": (0.0, 1.0, 0.0), "lhat": (0.0, 0.0, 1.0), "vsys_kms": (0.0, 0.0, 0.0),
        "file_to_local_basis": ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    cgs1_path = out_dir / "gas.cgs1"
    with open(cgs1_path, "wb") as out:
        _bridge.write_cgs1(out, meta, cols)
    cgs1_sha = sha256_file(cgs1_path)
    (out_dir / "gas.cgs1.sha256").write_text(f"{cgs1_sha}  gas.cgs1\n")
    viz = build_viz(out_dir / "viz", object_id, snapshot, ncell, dx_kpc, cols, cgs1_sha, luts)

    flags = _bridge.CGS1_FLAG_VSYS | _bridge.CGS1_FLAG_FILE_BASIS | _bridge.CGS1_FLAG_BFIELD
    flags |= _bridge.CGS1_FLAG_NE if kind == "MHD_PI" else 0
    time_myr = hdr["time_code"] * MYR_PER_CODE_TIME
    bmag = np.sqrt(cols["bx_ug"].astype(np.float64) ** 2 + cols["by_ug"].astype(np.float64) ** 2
                   + cols["bz_ug"].astype(np.float64) ** 2)
    speed = np.sqrt(sum(cols[k].astype(np.float64) ** 2 for k in ("vx_kms", "vy_kms", "vz_kms")))

    def q5(a) -> dict:
        p = _pct(np.asarray(a, dtype=np.float64), [0, 5, 50, 95, 100])
        return dict(zip(("min", "p05", "median", "p95", "max"), p))

    lo_pc = [o + i * dx_pc for o, i in zip(hdr["origin"], lo)]
    papers = [PAPER_KO17] + ([PAPER_KF20] if kind == "MHD_PI" else []) + [DATA_CITE]
    manifest = {
        "schema": "halosight.cgs1_bundle/1",
        "family": "tigress_r8_public_release",
        "regime": "solar_neighbourhood_stratified_multiphase_ism",
        "object_id": object_id,
        "source_repository": "Princeton Data Commons (Globus HTTPS endpoint)",
        "doi": DOI,
        "license": LICENSE,
        "source_record_url": RECORD_URL,
        "source_file_url": f"{DOWNLOAD_BASE}/{source_rel}",
        "source_filename": input_vtk.name,
        "source_bytes": hdr["bytes"],
        "source_sha256": sha256_file(input_vtk),
        "papers": papers,
        "provenance": {
            "conversion_command": command,
            "converter": "scripts/convert_tigress_ism.py",
            "converter_sha256": sha256_file(Path(__file__).resolve()),
            "repo_commit": _repo_commit(),
            "coolftn_sha256": sha256_file(coolftn),
            "coolftn_source": "PrincetonUniversity/astro-tigress astro_tigress/coolftn.txt (not redistributed)",
            "vtk_title": hdr["title"],
        },
        "selection": {
            "model": model, "file_kind": kind, "snapshot_index": snapshot, "time_code": hdr["time_code"],
            "time_myr": time_myr, "patch_type": "axis_aligned_native_cell_cube_cutout",
            "cutout_center_pc": list(center_pc), "cutout_lo_pc": lo_pc,
            "cutout_hi_pc": [v + ncell * dx_pc for v in lo_pc], "cutout_lo_index_ijk": list(lo),
            "grid_shape": [ncell, ncell, ncell], "source_grid_shape": hdr["dims"], "dx_pc": dx_pc,
        },
        "cgs1": {"file": "gas.cgs1", "version": 4, "bytes": cgs1_path.stat().st_size, "sha256": cgs1_sha,
                 "num_cells": n3, "code_id": SIMFORMAT_ATHENA_PP, "flags": flags, "order": "x-fastest"},
        "physics_and_units": {
            "box_size_pc": ncell * dx_pc, "dx_pc": dx_pc, "hsml_kpc": dx_kpc, "mu_h": MU_H, "m_h_g": M_H_G,
            "hydrogen_mass_fraction": 1.0 / MU_H, "rho_unit_g_cm3": RHO_UNIT_CGS,
            "t1_k_per_code_p_over_rho": T1_PER_P_OVER_RHO, "ug_per_code_b": UG_PER_CODE_B,
            "myr_per_code_time": MYR_PER_CODE_TIME, "msun_per_code_density_pc3": MSUN_PER_NH_PC3,
        },
        "field_provenance": {
            "x_kpc, y_kpc, z_kpc": "native cell centres [pc] minus the cutout centre, in kpc",
            "vx_kms, vy_kms, vz_kms": "native velocity [km/s], shearing-box frame, background shear included",
            "nh_cm3": "native density (code unit is n_H in cm^-3 for muH = 1.4271)",
            "temp_k": "derived: mu(T1) * T1 with T1 = (pressure/density) * mH * (km/s)^2 / k_B and the "
                      "astro-tigress coolftn.txt T1 -> temp table",
            "mass_msun": "derived: density * muH * mH * dx^3",
            "hsml_kpc": "uniform voxel width dx",
            "bx_ug, by_ug, bz_ug": "native cell_centered_B * sqrt(4 pi * muH * mH * (km/s)^2) / 1e-6",
            "z_zsun": "assumed 1.0 everywhere (solar-metallicity cooling; no documented per-cell metallicity)",
            "x_hi": ("native specific_scalar[0]: equilibrium HI fraction n_HI/n_H of the UV post-processing "
                     "(recombination against collisional ionization and photoionization; cosmic-ray ionization "
                     "not considered; astro-tigress docs/read_data_3-MHD_PI.ipynb)"
                     if kind == "MHD_PI" else
                     "not in the file: 0.0, so cgs-core uses its CLOUDY table (hi_source='cloudy_table')"),
            "ne_cm3": ("derived: nh_cm3 * (1 - x_hi), hydrogen electrons only" if kind == "MHD_PI"
                       else "not in the file: block omitted"),
            "dropped": ("gravitational_potential and specific_scalar[0..2]: present in the file, not described in the "
                        "release documentation (which lists density, velocity, pressure, cell_centered_B)"
                        if kind == "MHD" else "none"),
        },
        "summary_stats": {
            "total_mass_msun": float(cols["mass_msun"].astype(np.float64).sum()),
            "nh_cm3": q5(cols["nh_cm3"]), "temp_k": q5(cols["temp_k"]), "b_mag_ug": q5(bmag), "speed_kms": q5(speed),
            "x_hi_mass_weighted": (float(np.average(cols["x_hi"].astype(np.float64),
                                                   weights=cols["mass_msun"].astype(np.float64)))
                                   if kind == "MHD_PI" else None),
        },
        "caveats": [
            "cutout of native cells from a shearing-periodic box; the cutout itself is not periodic",
            "velocities include the background shear v_y = -q Omega x of the shearing box",
            "z_zsun = 1.0 is assumed, not read from the file",
            "hydrogen mass fraction is 1/muH = 0.7007: a tool that turns mass into hydrogen number with X_H = 0.76 and the "
            "proton mass reads 0.76 * muH * mH / m_p = 1.0854 times too many hydrogen atoms; nh_cm3 itself is exact",
            "temperature is derived from pressure/density and the astro-tigress cooling table, it is not a stored field",
        ],
        "viz": {"manifest": "viz/manifest_v2.json", "levels": viz["gas"]["levels"], "n": ncell,
                "fields": list(viz["gas"]["fields"])},
        "galaxy_compat": {"sim": SUITE, "snapshot": snapshot, "redshift": 0.0, "subhalo_id": object_id,
                          "center_kpc": [0.0, 0.0, 0.0], "R200c_kpc": half_kpc, "xhat": [1.0, 0.0, 0.0],
                          "yhat": [0.0, 1.0, 0.0], "Lhat": [0.0, 0.0, 1.0], "SubhaloVel_kms": [0.0, 0.0, 0.0]},
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("input_vtk", type=Path, help="TIGRESS Athena VTK file, e.g. R8_4pc.0300.vtk")
    ap.add_argument("out_dir", type=Path, help="object directory to write (gas.cgs1, manifest.json, viz/)")
    ap.add_argument("--object-id", required=True)
    ap.add_argument("--coolftn", type=Path, required=True, help="astro-tigress astro_tigress/coolftn.txt")
    ap.add_argument("--ncell", type=int, default=128, help="cutout side in native cells (default 128)")
    ap.add_argument("--center-pc", type=float, nargs=3, default=(0.0, 0.0, 0.0), metavar=("X", "Y", "Z"))
    ap.add_argument("--source-rel", help="path of the file inside the release (default <model>/<snap>/<kind>/<name>)")
    ap.add_argument("--luts", type=Path, default=LUTS_DEFAULT)
    ap.add_argument("--kind", choices=("MHD", "MHD_PI"), help="file kind (default: name of the parent directory)")
    a = ap.parse_args(argv)
    command = "python scripts/convert_tigress_ism.py " + " ".join(shlex.quote(v) for v in (argv or sys.argv[1:]))
    m = convert(a.input_vtk, a.out_dir, a.object_id, a.coolftn, a.ncell, tuple(a.center_pc), a.source_rel, a.luts,
                command, a.kind)
    print(json.dumps({"object_id": a.object_id, "cgs1_bytes": m["cgs1"]["bytes"], "cgs1_sha256": m["cgs1"]["sha256"],
                      "num_cells": m["cgs1"]["num_cells"], "total_mass_msun": m["summary_stats"]["total_mass_msun"],
                      "time_myr": m["selection"]["time_myr"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
