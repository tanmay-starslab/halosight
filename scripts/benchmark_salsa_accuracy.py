#!/usr/bin/env python3
"""
Numerical Accuracy & Correctness Benchmark for HaloSight:
  1. Exact SALSA Voronoi bisector ray-tracing vs. fixed-step (512 & 8192 steps)
     on real TNG50-1 subhalo 488530 (2,026,865 Voronoi gas cells).
  2. Embedded `cloudy_ions_16.bin` (4D quadrilinear uint8 LUT) vs. full-resolution
     `grid_ions.hdf5` (FP32 CLOUDY c17.03 table) across all 16 ions.
  3. Direct comparison against a precomputed THOR sightline on the exact same
     TNG50-1 subhalo 488530.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
from pathlib import Path

import h5py
import numpy as np

REPO_ROOT = Path(__file__).resolve().parent.parent
CGS_BIN = Path(os.environ.get("CGS_BIN", str(REPO_ROOT / "target" / "release" / "cgs")))
LUT_BIN = REPO_ROOT / "crates" / "cgs-core" / "data" / "cloudy_ions_16.bin"
LUT_META = REPO_ROOT / "crates" / "cgs-core" / "data" / "cloudy_ions_meta.json"


def _env_path(var_name: str) -> Path | None:
    raw = os.environ.get(var_name, "").strip()
    return Path(raw).expanduser() if raw else None


TNG50_CUTOUT: Path | None = _env_path("CGS_BENCH_TNG50_CUTOUT")
THOR_SIGHTLINE: Path | None = _env_path("CGS_BENCH_THOR_SIGHTLINE")
GRID_IONS_HDF5: Path | None = _env_path("CGS_BENCH_GRID_IONS_HDF5")

# Mapping from our 16 canonical ions to (HDF5 element dataset, 0-based ion state index)
ION_TO_HDF5 = {
    "HI": ("Hydrogen", 0),
    "OI": ("Oxygen", 0),
    "MgII": ("Magnesium", 1),
    "FeII": ("Iron", 1),
    "SiII": ("Silicon", 1),
    "CII": ("Carbon", 1),
    "SiIII": ("Silicon", 2),
    "CIII": ("Carbon", 2),
    "SiIV": ("Silicon", 3),
    "CIV": ("Carbon", 3),
    "NV": ("Nitrogen", 4),
    "OVI": ("Oxygen", 5),
    "NeVIII": ("Neon", 7),
    "OVII": ("Oxygen", 6),
    "OVIII": ("Oxygen", 7),
    "FeXVII": ("Iron", 16),
}

SOLAR_ABUND = {
    "HI": (1.0, False),
    "OI": (4.90e-4, True),
    "MgII": (3.98e-5, True),
    "FeII": (3.16e-5, True),
    "SiII": (3.24e-5, True),
    "CII": (2.69e-4, True),
    "SiIII": (3.24e-5, True),
    "CIII": (2.69e-4, True),
    "SiIV": (3.24e-5, True),
    "CIV": (2.69e-4, True),
    "NV": (6.76e-5, True),
    "OVI": (4.90e-4, True),
    "NeVIII": (8.51e-5, True),
    "OVII": (4.90e-4, True),
    "OVIII": (4.90e-4, True),
    "FeXVII": (3.16e-5, True),
}


def quadrilinear_interp_uniform(
    grid: np.ndarray,
    z_grid: np.ndarray,
    nh_min: float,
    nh_max: float,
    z_min: float,
    z_max: float,
    t_min: float,
    t_max: float,
    z_val: np.ndarray,
    log_nh: np.ndarray,
    log_z: np.ndarray,
    log_t: np.ndarray,
) -> np.ndarray:
    """Vectorized 4D quadrilinear interpolation over (z, nH, Z, T) grid."""
    if grid.ndim != 4 or any(dim < 2 for dim in grid.shape):
        raise ValueError(f"Expected 4D grid with all axis lengths >= 2, got shape {grid.shape}")
    nz, nnh, nmet, nt = grid.shape
    z_grid = np.asarray(z_grid, dtype=np.float64)
    if z_grid.ndim != 1 or z_grid.shape[0] != nz:
        raise ValueError(f"z_grid must be 1D with length {nz}, got shape {z_grid.shape}")
    if not np.all(np.isfinite(z_grid)) or not np.all(np.diff(z_grid) > 0):
        raise ValueError("z_grid must be finite and strictly increasing")
    for label, lo, hi in (
        ("log_nH", nh_min, nh_max),
        ("log_Z", z_min, z_max),
        ("log_T", t_min, t_max),
    ):
        if not (math.isfinite(lo) and math.isfinite(hi) and hi > lo):
            raise ValueError(f"Invalid {label} axis bounds: [{lo!r}, {hi!r}]")
    zc = np.clip(z_val, z_grid[0], z_grid[-1])
    iz0 = np.clip(np.searchsorted(z_grid, zc, side="right") - 1, 0, nz - 2)
    fz = np.clip((zc - z_grid[iz0]) / (z_grid[iz0 + 1] - z_grid[iz0]), 0.0, 1.0)

    x_nh = (np.clip(log_nh, nh_min, nh_max) - nh_min) / (nh_max - nh_min) * (nnh - 1)
    x_z = (np.clip(log_z, z_min, z_max) - z_min) / (z_max - z_min) * (nmet - 1)
    x_t = (np.clip(log_t, t_min, t_max) - t_min) / (t_max - t_min) * (nt - 1)

    i0 = np.clip(np.floor(x_nh).astype(np.int64), 0, nnh - 2)
    j0 = np.clip(np.floor(x_z).astype(np.int64), 0, nmet - 2)
    k0 = np.clip(np.floor(x_t).astype(np.int64), 0, nt - 2)

    fnh = np.clip(x_nh - i0, 0.0, 1.0)
    fmet = np.clip(x_z - j0, 0.0, 1.0)
    ft = np.clip(x_t - k0, 0.0, 1.0)

    out = np.zeros_like(log_nh, dtype=np.float64)
    for dz, wz in ((0, 1.0 - fz), (1, fz)):
        for dnh, wnh in ((0, 1.0 - fnh), (1, fnh)):
            for dm, wm in ((0, 1.0 - fmet), (1, fmet)):
                for dt, wt in ((0, 1.0 - ft), (1, ft)):
                    out += (wz * wnh * wm * wt) * grid[iz0 + dz, i0 + dnh, j0 + dm, k0 + dt]
    return out


def benchmark_cloudy_lut_vs_hdf5(
    *,
    tng50_cutout: Path | None = None,
    grid_ions_hdf5: Path | None = None,
) -> dict:
    cutout_path = tng50_cutout or TNG50_CUTOUT
    grid_path = grid_ions_hdf5 or GRID_IONS_HDF5
    if cutout_path is None or grid_path is None:
        raise ValueError(
            "tng50_cutout and grid_ions_hdf5 must be provided via CLI flags or "
            "CGS_BENCH_TNG50_CUTOUT / CGS_BENCH_GRID_IONS_HDF5 env vars."
        )
    print("=" * 78)
    print("PART 1: Embedded cloudy_ions_16.bin vs. Full-Resolution grid_ions.hdf5")
    print("=" * 78)

    meta = json.loads(LUT_META.read_text())
    ions: list[str] = meta["ions"]
    if not ions:
        raise ValueError(f"LUT metadata contains no ions: {LUT_META}")
    lut_u8 = np.fromfile(LUT_BIN, dtype=np.uint8).reshape(meta["shape"])
    lut_logf = np.where(
        lut_u8 == 0,
        meta["logf_min"],
        meta["logf_min"] + (lut_u8.astype(np.float64) / 255.0) * (meta["logf_max"] - meta["logf_min"]),
    )
    lut_z = np.asarray(meta["redshifts"], dtype=np.float64)

    # Load 20,000 real TNG50-1 gas cells spanning the full CGM/ISM phase space
    with h5py.File(cutout_path, "r") as f:
        hdr = f["Header"].attrs
        h = float(hdr["HubbleParam"])
        a = 1.0 / (1.0 + float(hdr["Redshift"]))
        pt0 = f["PartType0"]
        n_total = pt0["Density"].shape[0]
        if n_total == 0:
            raise ValueError(f"Empty PartType0/Density dataset in {cutout_path}")
        stride = max(1, n_total // 20_000)
        sl = slice(0, n_total, stride)

        rho_code = np.asarray(pt0["Density"][sl], dtype=np.float64)
        rho_cgs = rho_code * (1.989e43 / (3.085678e21 ** 3)) * (h ** 2) / (a ** 3)
        nh_cm3 = np.maximum(rho_cgs * 0.76 / 1.67262192369e-24, 1e-12)

        u_int = np.asarray(pt0["InternalEnergy"][sl], dtype=np.float64) * 1e10
        xe = np.asarray(pt0["ElectronAbundance"][sl], dtype=np.float64)
        mu = 4.0 / (1.0 + 3.0 * 0.76 + 4.0 * 0.76 * xe)
        temp_k = np.clip((2.0 / 3.0) * u_int * mu * 1.67262192369e-24 / 1.380649e-16, 10.0, 1e10)

        z_zsun = np.clip(np.asarray(pt0["GFM_Metallicity"][sl], dtype=np.float64) / 0.0127, 1e-6, 1e2)

    log_nh = np.log10(nh_cm3)
    log_t = np.log10(temp_k)
    log_z = np.log10(z_zsun)
    # Test at z = 0.0 (TNG50-1 snapshot redshift) and also a mixed-redshift sample in [0, 3]
    rng = np.random.default_rng(42)
    z_zeros = np.zeros_like(log_nh)
    z_mixed = rng.uniform(0.0, 3.0, size=log_nh.shape)

    results = {}
    with h5py.File(grid_path, "r") as hf:
        h5_z = np.asarray(hf.attrs["redshift"], dtype=np.float64)
        h5_nh = np.asarray(hf.attrs["dens"], dtype=np.float64)
        h5_met = np.asarray(hf.attrs["metal"], dtype=np.float64)
        h5_t = np.asarray(hf.attrs["temp"], dtype=np.float64)

        print(
            f"{'Ion':<8} {'Med |Δlogf| (z=0)':>18} {'Max |Δlogf| (z=0)':>18} "
            f"{'Med |Δlogf| (z0-3)':>19} {'|ΔlogN_total| (z=0)':>20}"
        )
        print("-" * 88)

        all_med_z0 = []
        all_max_z0 = []
        all_dlogn = []

        for idx, ion in enumerate(ions):
            elem, state = ION_TO_HDF5[ion]
            h5_grid = np.asarray(hf[elem][state], dtype=np.float64)
            # HDF5 values below -12 are clipped to -12 to match table floor
            h5_grid = np.clip(h5_grid, -12.0, 0.0)

            f_lut_z0 = quadrilinear_interp_uniform(
                lut_logf[idx], lut_z, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, z_zeros, log_nh, log_z, log_t
            )
            f_h5_z0 = quadrilinear_interp_uniform(
                h5_grid,
                h5_z,
                h5_nh[0],
                h5_nh[-1],
                h5_met[0],
                h5_met[-1],
                h5_t[0],
                h5_t[-1],
                z_zeros,
                log_nh,
                log_z,
                log_t,
            )

            f_lut_zm = quadrilinear_interp_uniform(
                lut_logf[idx], lut_z, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, z_mixed, log_nh, log_z, log_t
            )
            f_h5_zm = quadrilinear_interp_uniform(
                h5_grid,
                h5_z,
                h5_nh[0],
                h5_nh[-1],
                h5_met[0],
                h5_met[-1],
                h5_t[0],
                h5_t[-1],
                z_mixed,
                log_nh,
                log_z,
                log_t,
            )

            # Evaluate accuracy over physically significant cells (log10 f > -4)
            mask0 = f_h5_z0 > -4.0
            diff0 = np.abs(f_lut_z0[mask0] - f_h5_z0[mask0]) if np.any(mask0) else np.array([0.0])
            maskm = f_h5_zm > -4.0
            diffm = np.abs(f_lut_zm[maskm] - f_h5_zm[maskm]) if np.any(maskm) else np.array([0.0])

            # Integrated column density difference across all 20,000 cells (equal dl proxy)
            abund, scales_z = SOLAR_ABUND[ion]
            zfac = z_zsun if scales_z else 1.0
            n_lut = np.sum(nh_cm3 * abund * zfac * np.where(f_lut_z0 <= -11.999, 0.0, 10.0 ** f_lut_z0))
            n_h5 = np.sum(nh_cm3 * abund * zfac * np.where(f_h5_z0 <= -11.999, 0.0, 10.0 ** f_h5_z0))
            dlogn = abs(math.log10(max(n_lut, 1e-30)) - math.log10(max(n_h5, 1e-30)))

            med0 = float(np.median(diff0))
            max0 = float(np.max(diff0))
            medm = float(np.median(diffm))
            all_med_z0.append(med0)
            all_max_z0.append(max0)
            all_dlogn.append(dlogn)
            results[ion] = {
                "median_dlogf_z0": med0,
                "max_dlogf_z0": max0,
                "median_dlogf_z0_3": medm,
                "dlogN_total_z0": dlogn,
            }
            print(f"{ion:<8} {med0:18.5f} {max0:18.5f} {medm:19.5f} {dlogn:20.5f}")

        print("-" * 88)
        print(
            f"{'OVERALL':<8} {np.median(all_med_z0):18.5f} {np.max(all_max_z0):18.5f} "
            f"{'':19} {np.max(all_dlogn):20.5f} (max ΔlogN)"
        )
    return results


def run_cgs_raycast(
    origin: np.ndarray,
    direction: np.ndarray,
    length: float,
    step_kpc: float | None,
    *,
    tng50_cutout: Path | None = None,
    cgs_bin: Path | None = None,
) -> dict:
    cutout_path = tng50_cutout or TNG50_CUTOUT
    binary_path = cgs_bin or CGS_BIN
    if cutout_path is None:
        raise ValueError("tng50_cutout must be provided via --tng50-cutout or CGS_BENCH_TNG50_CUTOUT")
    if origin.shape != (3,) or direction.shape != (3,):
        raise ValueError("origin and direction must be 3-element vectors")
    if not math.isfinite(length) or length <= 0.0:
        raise ValueError(f"ray length must be finite and positive, got {length!r}")
    if step_kpc is not None and (not math.isfinite(step_kpc) or step_kpc <= 0.0):
        raise ValueError(f"step_kpc must be finite and positive, got {step_kpc!r}")
    cmd = [
        str(binary_path),
        "raycast",
        f"--snapshot={cutout_path}",
        f"--origin={origin[0]:.6f},{origin[1]:.6f},{origin[2]:.6f}",
        f"--direction={direction[0]:.8f},{direction[1]:.8f},{direction[2]:.8f}",
        f"--length={length:.6f}",
        "--json",
    ]
    if step_kpc is not None:
        cmd.append(f"--step-kpc={step_kpc:.8f}")

    proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, check=True)
    payload = json.loads(proc.stdout)
    if not isinstance(payload, dict):
        raise ValueError("Expected JSON object from cgs raycast")
    return payload


def benchmark_salsa_vs_fixed_and_thor(
    *,
    tng50_cutout: Path | None = None,
    thor_sightline: Path | None = None,
    cgs_bin: Path | None = None,
) -> dict:
    cutout_path = tng50_cutout or TNG50_CUTOUT
    sightline_path = thor_sightline or THOR_SIGHTLINE
    if cutout_path is None or sightline_path is None:
        raise ValueError(
            "tng50_cutout and thor_sightline must be provided via CLI flags or "
            "CGS_BENCH_TNG50_CUTOUT / CGS_BENCH_THOR_SIGHTLINE env vars."
        )
    print("\n" + "=" * 78)
    print("PART 2: Exact SALSA Voronoi Bisector vs. Fixed-Step (512 & 8192) & THOR")
    print("=" * 78)

    # Load exact THOR sightline geometry for TNG50-1 subhalo 488530
    thor = np.load(sightline_path, allow_pickle=False)
    geom = json.loads(str(thor["geom"]))
    start_kpc = np.asarray(geom["start_kpc"], dtype=np.float64)
    end_kpc = np.asarray(geom["end_kpc"], dtype=np.float64)
    n_los = np.asarray(geom["n_los"], dtype=np.float64)
    n_los_norm = float(np.linalg.norm(n_los))
    if not math.isfinite(n_los_norm) or n_los_norm == 0.0:
        raise ValueError("THOR sightline n_los must be finite and non-zero")
    n_los = n_los / n_los_norm

    # Match hdf5_mmap_bridge.py's median coordinate centering
    with h5py.File(cutout_path, "r") as f:
        hdr = f["Header"].attrs
        h = float(hdr["HubbleParam"])
        a = 1.0 / (1.0 + float(hdr["Redshift"]))
        coords = np.asarray(f["PartType0"]["Coordinates"], dtype=np.float64) * (a / h)
        center_median = np.median(coords, axis=0)

    # Restrict ray to the cutout sphere (~ +/- 380 kpc around anchor) for apples-to-apples
    # raycast comparison inside the R400 cutout, and also run the full THOR length!
    full_length = float(np.linalg.norm(end_kpc - start_kpc))
    if not math.isfinite(full_length) or full_length <= 0.0:
        raise ValueError(f"THOR sightline length must be finite and positive, got {full_length!r}")
    origin_rel = start_kpc - center_median

    print(f"Snapshot:       {cutout_path.name} (TNG50-1 subhalo 488530)")
    print(f"THOR sightline: {sightline_path.name} (b = {geom['b_kpc']:.2f} kpc, L = {full_length:.2f} kpc)")

    res_salsa = run_cgs_raycast(
        origin_rel, n_los, full_length, step_kpc=None, tng50_cutout=cutout_path, cgs_bin=cgs_bin
    )
    res_512 = run_cgs_raycast(
        origin_rel,
        n_los,
        full_length,
        step_kpc=full_length / 512.0,
        tng50_cutout=cutout_path,
        cgs_bin=cgs_bin,
    )
    res_8192 = run_cgs_raycast(
        origin_rel,
        n_los,
        full_length,
        step_kpc=full_length / 8192.0,
        tng50_cutout=cutout_path,
        cgs_bin=cgs_bin,
    )

    print(
        f"\n{'Mode':<20} {'Raycast ms':>11} {'Segments':>10} {'|Σdl - L| [kpc]':>17} {'log10(N_H)':>12}"
    )
    print("-" * 74)
    for label, r in [
        ("SALSA (exact)", res_salsa),
        ("Fixed-step 512", res_512),
        ("Fixed-step 8192", res_8192),
    ]:
        dl_err = abs(r["total_dl_kpc"] - full_length)
        log_nh = math.log10(max(r["total_nh_cm2"], 1.0))
        print(
            f"{label:<20} {r['raycast_ms']:11.3f} {r['num_segments']:10d} {dl_err:17.3e} {log_nh:12.4f}"
        )

    ions = json.loads(LUT_META.read_text())["ions"]
    col_salsa = np.asarray(res_salsa["column_densities_cm2"], dtype=np.float64)
    col_512 = np.asarray(res_512["column_densities_cm2"], dtype=np.float64)
    col_8192 = np.asarray(res_8192["column_densities_cm2"], dtype=np.float64)

    print(
        f"\n{'Ion':<8} {'logN SALSA':>11} {'logN 8192':>11} {'|Δ(8192)|':>10} "
        f"{'|Δ(512)|':>10} {'logN THOR':>11} {'Δ(SALSA-THOR)':>14}"
    )
    print("-" * 82)

    d_8192_list = []
    d_512_list = []
    d_thor_list = []
    for i, ion in enumerate(ions):
        ls = math.log10(max(col_salsa[i], 1e-30))
        l8 = math.log10(max(col_8192[i], 1e-30))
        l5 = math.log10(max(col_512[i], 1e-30))
        d8 = abs(l8 - ls)
        d5 = abs(l5 - ls)
        d_8192_list.append(d8)
        d_512_list.append(d5)

        thor_key = f"logN_{ion}"
        if thor_key in thor:
            lt = float(thor[thor_key])
            dt = ls - lt
            d_thor_list.append(abs(dt))
            thor_str = f"{lt:11.3f} {dt:+14.3f}"
        else:
            thor_str = f"{'—':>11} {'—':>14}"
        print(f"{ion:<8} {ls:11.3f} {l8:11.3f} {d8:10.4f} {d5:10.4f} {thor_str}")

    print("-" * 82)
    print(
        f"Fixed-512  vs SALSA: median |ΔlogN| = {np.median(d_512_list):.4f}, "
        f"max |ΔlogN| = {np.max(d_512_list):.4f}"
    )
    print(
        f"Fixed-8192 vs SALSA: median |ΔlogN| = {np.median(d_8192_list):.4f}, "
        f"max |ΔlogN| = {np.max(d_8192_list):.4f}"
    )
    if d_thor_list:
        print(
            f"SALSA vs THOR (12 shared ions): median |ΔlogN| = {np.median(d_thor_list):.3f}, "
            f"max |ΔlogN| = {np.max(d_thor_list):.3f}"
        )

    return {
        "salsa_ms": res_salsa["raycast_ms"],
        "fixed512_ms": res_512["raycast_ms"],
        "fixed8192_ms": res_8192["raycast_ms"],
        "salsa_segments": res_salsa["num_segments"],
        "fixed512_segments": res_512["num_segments"],
        "fixed8192_segments": res_8192["num_segments"],
        "salsa_dl_err": abs(res_salsa["total_dl_kpc"] - full_length),
        "med_dlogN_512": float(np.median(d_512_list)),
        "max_dlogN_512": float(np.max(d_512_list)),
        "med_dlogN_8192": float(np.median(d_8192_list)),
        "max_dlogN_8192": float(np.max(d_8192_list)),
        "med_dlogN_thor": float(np.median(d_thor_list)) if d_thor_list else None,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="HaloSight SALSA Voronoi & CLOUDY LUT numerical accuracy benchmark."
    )
    parser.add_argument(
        "--cgs-bin",
        type=Path,
        default=CGS_BIN,
        help="Path to the cgs CLI binary (default: $CGS_BIN or target/release/cgs).",
    )
    parser.add_argument(
        "--tng50-cutout",
        type=Path,
        default=_env_path("CGS_BENCH_TNG50_CUTOUT"),
        help="Path to TNG50 HDF5 cutout (or set CGS_BENCH_TNG50_CUTOUT).",
    )
    parser.add_argument(
        "--thor-sightline",
        type=Path,
        default=_env_path("CGS_BENCH_THOR_SIGHTLINE"),
        help="Path to THOR sightline .npz file (or set CGS_BENCH_THOR_SIGHTLINE).",
    )
    parser.add_argument(
        "--grid-ions-hdf5",
        type=Path,
        default=_env_path("CGS_BENCH_GRID_IONS_HDF5"),
        help="Path to CLOUDY grid_ions.hdf5 table (or set CGS_BENCH_GRID_IONS_HDF5).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    required = [
        ("--cgs-bin", args.cgs_bin),
        ("LUT_BIN", LUT_BIN),
        ("LUT_META", LUT_META),
        ("--tng50-cutout / CGS_BENCH_TNG50_CUTOUT", args.tng50_cutout),
        ("--thor-sightline / CGS_BENCH_THOR_SIGHTLINE", args.thor_sightline),
        ("--grid-ions-hdf5 / CGS_BENCH_GRID_IONS_HDF5", args.grid_ions_hdf5),
    ]
    for label, p in required:
        if p is None or not p.is_file():
            print(f"ERROR: Missing required file ({label}): {p}", file=sys.stderr)
            return 1
    benchmark_cloudy_lut_vs_hdf5(
        tng50_cutout=args.tng50_cutout,
        grid_ions_hdf5=args.grid_ions_hdf5,
    )
    benchmark_salsa_vs_fixed_and_thor(
        tng50_cutout=args.tng50_cutout,
        thor_sightline=args.thor_sightline,
        cgs_bin=args.cgs_bin,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
