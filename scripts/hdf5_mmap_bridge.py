#!/usr/bin/env python3
"""
Cosmic Gas Studio — Zero-Copy HDF5 Snapshot Bridge (CGS1 v2 binary protocol).

Reads native astrophysical HDF5 snapshots from:
  - AREPO / IllustrisTNG / TNG-Cluster / Gadget-4
  - GIZMO-MFM / FIRE-2 / SIMBA / EAGLE
  - Athena++ / RAMSES (converted HDF5 particle/cell dumps)

Streams a compact little-endian CGS1 v2 binary buffer directly to stdout (or a Unix
domain socket) so `cgs-core` loads native HDF5 snapshots without requiring
system `libhdf5-dev` headers at Rust compile time.

Key physics & parity guarantees:
  - Uses CutoutInfo.Selection or actual particle extent when Header.BoxSize is a full
    cosmological box (prevents 65x box-size collapse on TNG50 cutouts).
  - Subtracts inner-galaxy systemic velocity (SubhaloVel).
  - Computes disk angular momentum Lhat from inner dense gas and rotates positions &
    velocities into the right-handed disk frame (xhat, yhat, Lhat) with z_d along Lhat.
  - Uses Voronoi/SPH smoothing length h_gas = 2.0 * (3 * V / (4 * pi))^(1/3).
  - Streams real PartType4 star particles (GFM_StellarFormationTime > 0) with exact
    AB luminosities l_b = 10^(-0.4 * M_b) [L_AB0] for g, r, i when present.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import struct
import sys
from typing import Optional

import numpy as np

try:
    import h5py
except ImportError as exc:
    sys.stderr.write(f"ERROR: h5py is required for HDF5 bridge: {exc}\n")
    sys.exit(2)

# Physical constants (CGS)
PROTON_MASS_G = 1.67262192369e-24
BOLTZMANN_K_ERG = 1.380649e-16
GAMMA_MINUS_1 = 2.0 / 3.0
XH_DEFAULT = 0.76
Z_SOLAR = 0.0127
UNIT_MASS_G = 1.989e43        # 10^10 Msun in g
UNIT_LENGTH_CM = 3.085678e21  # 1 kpc in cm
UNIT_VEL_CMS = 1.0e5          # 1 km/s in cm/s
MSUN_G = 1.98847e33


def detect_code_type(f: h5py.File) -> int:
    header = f["Header"].attrs if "Header" in f else {}
    keys = set(header.keys())
    if "PartType0" in f:
        pt0 = f["PartType0"]
        if "GFM_Metallicity" in pt0 or "ElectronAbundance" in pt0:
            if "SmoothingLength" in pt0:
                return 2  # GizmoFire / Simba
            return 0  # ArepoTng
        if "Metallicity" in pt0 and "SmoothingLength" in pt0:
            return 2  # GizmoFire
        return 1  # Gadget4
    if "prim" in f or "rho" in f:
        return 5  # AthenaPP
    if "hydro" in f:
        return 6  # Ramses
    if "HubbleParam" in keys:
        return 0
    return 1


def parse_cutout_info(f: h5py.File, a: float, h: float) -> tuple[Optional[np.ndarray], Optional[float]]:
    """Extract (center_phys_kpc, half_width_phys_kpc) from CutoutInfo.Selection if present."""
    if "CutoutInfo" not in f:
        return None, None
    attrs = f["CutoutInfo"].attrs
    sel_raw = attrs.get("Selection")
    if sel_raw is None:
        return None, None
    try:
        if isinstance(sel_raw, bytes):
            sel_raw = sel_raw.decode("utf-8", errors="ignore")
        sel = json.loads(str(sel_raw))
        center = None
        if "center_ckpc_h" in sel and len(sel["center_ckpc_h"]) == 3:
            center = np.asarray(sel["center_ckpc_h"], dtype=np.float64) * (a / h)
        elif "center_kpc" in sel and len(sel["center_kpc"]) == 3:
            center = np.asarray(sel["center_kpc"], dtype=np.float64)
        half_w = None
        if "half_width_ckpc" in sel:
            half_w = float(sel["half_width_ckpc"]) * a
        elif "half_width_kpc" in sel:
            half_w = float(sel["half_width_kpc"])
        return center, half_w
    except Exception:
        return None, None


def build_disk_frame(lhat: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Construct right-handed orthonormal basis (xhat, yhat, lhat) with z_d along lhat."""
    norm = float(np.linalg.norm(lhat))
    if not np.isfinite(norm) or norm < 1e-12:
        return (
            np.array([1.0, 0.0, 0.0], dtype=np.float64),
            np.array([0.0, 1.0, 0.0], dtype=np.float64),
            np.array([0.0, 0.0, 1.0], dtype=np.float64),
        )
    lz = lhat / norm
    ref = np.array([0.0, 0.0, 1.0], dtype=np.float64) if abs(lz[2]) < 0.9 else np.array([1.0, 0.0, 0.0], dtype=np.float64)
    xhat = np.cross(ref, lz)
    xhat /= float(np.linalg.norm(xhat))
    yhat = np.cross(lz, xhat)
    yhat /= float(np.linalg.norm(yhat))
    return xhat, yhat, lz


def load_parttype4_stars(
    f: h5py.File,
    a: float,
    h: float,
    center: np.ndarray,
    rot_mat: np.ndarray,
    max_stars: Optional[int] = None,
) -> Optional[dict[str, np.ndarray]]:
    if "PartType4" not in f:
        return None
    pt4 = f["PartType4"]
    if "Coordinates" not in pt4:
        return None

    coords_raw = np.asarray(pt4["Coordinates"], dtype=np.float64)
    if coords_raw.shape[0] == 0:
        return None

    # Exclude wind particles (GFM_StellarFormationTime <= 0 in IllustrisTNG)
    if "GFM_StellarFormationTime" in pt4:
        sft = np.asarray(pt4["GFM_StellarFormationTime"], dtype=np.float64)
        mask = sft > 0.0
    else:
        mask = np.ones(coords_raw.shape[0], dtype=bool)

    idx = np.nonzero(mask)[0]
    if idx.size == 0:
        return None

    if max_stars is not None and idx.size > max_stars:
        step = max(1, idx.size // max_stars)
        idx = idx[::step]

    coords = (coords_raw[idx] * (a / h)) - center
    coords_rot = coords @ rot_mat.T
    ns = coords_rot.shape[0]

    if "StellarHsml" in pt4:
        hsml = np.asarray(pt4["StellarHsml"], dtype=np.float64)[idx] * (a / h)
    elif "SmoothingLength" in pt4:
        hsml = np.asarray(pt4["SmoothingLength"], dtype=np.float64)[idx] * (a / h)
    else:
        hsml = np.full(ns, 0.35, dtype=np.float64)
    hsml = np.clip(hsml, 0.01, 50.0)

    # AB luminosities l_b = 10^(-0.4 * M_b) [L_AB0] for g=4, r=5, i=6
    if "GFM_StellarPhotometrics" in pt4:
        phot = np.asarray(pt4["GFM_StellarPhotometrics"], dtype=np.float64)[idx]
        if phot.ndim == 2 and phot.shape[1] >= 7:
            mg = np.clip(phot[:, 4], -35.0, 30.0)
            mr = np.clip(phot[:, 5], -35.0, 30.0)
            mi = np.clip(phot[:, 6], -35.0, 30.0)
            lum_g = np.power(10.0, -0.4 * mg)
            lum_r = np.power(10.0, -0.4 * mr)
            lum_i = np.power(10.0, -0.4 * mi)
        else:
            masses = (
                np.asarray(pt4["Masses"], dtype=np.float64)[idx] * (1e10 / h)
                if "Masses" in pt4
                else np.full(ns, 8.5e4, dtype=np.float64)
            )
            lum_g = masses * 10.0 ** (-0.4 * 5.12)
            lum_r = masses * 10.0 ** (-0.4 * 4.65)
            lum_i = masses * 10.0 ** (-0.4 * 4.53)
    else:
        masses = (
            np.asarray(pt4["Masses"], dtype=np.float64)[idx] * (1e10 / h)
            if "Masses" in pt4
            else np.full(ns, 8.5e4, dtype=np.float64)
        )
        lum_g = masses * 10.0 ** (-0.4 * 5.12)
        lum_r = masses * 10.0 ** (-0.4 * 4.65)
        lum_i = masses * 10.0 ** (-0.4 * 4.53)

    return {
        "x_kpc": np.ascontiguousarray(coords_rot[:, 0], dtype="<f4"),
        "y_kpc": np.ascontiguousarray(coords_rot[:, 1], dtype="<f4"),
        "z_kpc": np.ascontiguousarray(coords_rot[:, 2], dtype="<f4"),
        "hsml_kpc": np.ascontiguousarray(hsml, dtype="<f4"),
        "lum_g": np.ascontiguousarray(lum_g, dtype="<f4"),
        "lum_r": np.ascontiguousarray(lum_r, dtype="<f4"),
        "lum_i": np.ascontiguousarray(lum_i, dtype="<f4"),
    }


def load_parttype0(
    f: h5py.File,
    max_cells: Optional[int] = None,
) -> tuple[dict, dict[str, np.ndarray], Optional[dict[str, np.ndarray]]]:
    header = f["Header"].attrs if "Header" in f else {}
    h = float(header.get("HubbleParam", 0.6774))
    z = float(header.get("Redshift", 0.0))
    if abs(z) < 1e-12:
        z = 0.0
    a = 1.0 / (1.0 + z)
    header_box_kpc = float(header.get("BoxSize", 1000.0)) * a / h
    code_type = detect_code_type(f)

    pt0 = f["PartType0"]
    coords = np.asarray(pt0["Coordinates"], dtype=np.float64) * (a / h)
    n_total = coords.shape[0]

    if max_cells is not None and n_total > max_cells:
        step = max(1, n_total // max_cells)
        sl = slice(0, n_total, step)
        coords = coords[sl]
    else:
        sl = slice(None)

    n = coords.shape[0]

    if "Velocities" in pt0:
        vels = np.asarray(pt0["Velocities"][sl], dtype=np.float64) * np.sqrt(a)
    else:
        vels = np.zeros((n, 3), dtype=np.float64)

    # Density -> n_H [cm^-3]
    rho_code = np.asarray(pt0["Density"][sl], dtype=np.float64)
    rho_cgs = rho_code * (UNIT_MASS_G / (UNIT_LENGTH_CM ** 3)) * (h ** 2) / (a ** 3)
    nh_cm3 = np.maximum(rho_cgs * XH_DEFAULT / PROTON_MASS_G, 1e-12)

    # Masses -> Msun
    if "Masses" in pt0:
        masses_msun = np.asarray(pt0["Masses"][sl], dtype=np.float64) * (1e10 / h)
    else:
        m_tab = header.get("MassTable", [1e-5])
        m0 = float(m_tab[0]) if len(m_tab) > 0 and float(m_tab[0]) > 0 else 1e-5
        masses_msun = np.full(n, m0 * 1e10 / h, dtype=np.float64)

    # Temperature [K]
    if "Temperature" in pt0:
        temp_k = np.asarray(pt0["Temperature"][sl], dtype=np.float64)
    elif "InternalEnergy" in pt0:
        u_int = np.asarray(pt0["InternalEnergy"][sl], dtype=np.float64) * (UNIT_VEL_CMS ** 2)
        if "ElectronAbundance" in pt0:
            xe = np.asarray(pt0["ElectronAbundance"][sl], dtype=np.float64)
        else:
            xe = np.full(n, 1.16, dtype=np.float64)
        mu = 4.0 / (1.0 + 3.0 * XH_DEFAULT + 4.0 * XH_DEFAULT * xe)
        temp_k = GAMMA_MINUS_1 * u_int * mu * PROTON_MASS_G / BOLTZMANN_K_ERG
    else:
        temp_k = np.full(n, 1e5, dtype=np.float64)
    temp_k = np.clip(temp_k, 10.0, 1e10)

    # Metallicity [Zsun]
    if "GFM_Metallicity" in pt0:
        z_raw = np.asarray(pt0["GFM_Metallicity"][sl], dtype=np.float64)
        z_zsun = z_raw / Z_SOLAR
    elif "Metallicity" in pt0:
        z_raw = np.asarray(pt0["Metallicity"][sl], dtype=np.float64)
        if z_raw.ndim == 2:
            z_raw = z_raw[:, 0]
        z_zsun = z_raw / Z_SOLAR
    else:
        z_zsun = np.full(n, 0.3, dtype=np.float64)
    z_zsun = np.clip(z_zsun, 1e-6, 1e2)

    # Smoothing / cell radius [kpc]: h_gas = 2.0 * (3 * V / (4 * pi))^(1/3)
    if "SmoothingLength" in pt0:
        hsml_kpc = np.asarray(pt0["SmoothingLength"][sl], dtype=np.float64) * (a / h)
    else:
        vol_cm3 = (masses_msun * MSUN_G) / np.maximum(rho_cgs, 1e-40)
        r_cm = (3.0 * vol_cm3 / (4.0 * np.pi)) ** (1.0 / 3.0)
        hsml_kpc = np.maximum(2.0 * r_cm / UNIT_LENGTH_CM, 1e-3)

    # Neutral hydrogen fraction x_HI
    if "NeutralHydrogenAbundance" in pt0:
        x_hi = np.asarray(pt0["NeutralHydrogenAbundance"][sl], dtype=np.float64)
    else:
        x_hi = np.zeros(n, dtype=np.float64)
    x_hi = np.clip(x_hi, 0.0, 1.0)

    # Center & cutout extent (fixes 65x Header.BoxSize collapse on subhalo cutouts)
    cutout_center, cutout_half_kpc = parse_cutout_info(f, a, h)
    if cutout_center is not None:
        center = cutout_center
    elif n >= 100:
        # Density-weighted centroid of the top 0.5% densest cells (tracks potential minimum)
        k_top = max(16, int(0.005 * n))
        top_idx = np.argpartition(nh_cm3, -k_top)[-k_top:]
        w_top = masses_msun[top_idx] * nh_cm3[top_idx]
        w_sum = float(np.sum(w_top))
        if w_sum > 0.0:
            center = np.sum(coords[top_idx] * w_top[:, None], axis=0) / w_sum
        else:
            center = np.median(coords, axis=0)
    else:
        center = np.median(coords, axis=0)

    coords = coords - center
    r_all = np.linalg.norm(coords, axis=1)
    r_p999 = float(np.percentile(r_all, 99.9)) if n > 0 else 100.0
    r_p90 = float(np.percentile(r_all, 90.0)) if n > 0 else 100.0

    if cutout_half_kpc is not None and cutout_half_kpc > 0.0:
        box_size_kpc = 2.0 * cutout_half_kpc
        rvir_kpc = min(r_p90, cutout_half_kpc * 0.62)
    elif header_box_kpc > 2.2 * (2.0 * max(r_p999, 1.0)):
        # Subhalo cutout inside a larger cosmological box
        box_size_kpc = 2.0 * max(r_p999, 1.0)
        rvir_kpc = min(r_p90, r_p999 * 0.62)
    else:
        box_size_kpc = header_box_kpc
        rvir_kpc = max(r_p90, 1.0)

    # Subtract systemic velocity (SubhaloVel) using inner galaxy gas
    r_inner = min(30.0, 0.15 * box_size_kpc * 0.5)
    inner_mask = r_all < r_inner
    if int(np.count_nonzero(inner_mask)) >= 32:
        w_in = masses_msun[inner_mask]
        v_sys = np.sum(vels[inner_mask] * w_in[:, None], axis=0) / max(float(np.sum(w_in)), 1e-30)
    elif n > 0:
        v_sys = np.sum(vels * masses_msun[:, None], axis=0) / max(float(np.sum(masses_msun)), 1e-30)
    else:
        v_sys = np.zeros(3, dtype=np.float64)
    vels = vels - v_sys

    # Compute disk angular momentum axis Lhat from inner dense gas & rotate into disk frame
    disk_mask = inner_mask & (nh_cm3 > 1e-3)
    if int(np.count_nonzero(disk_mask)) < 32:
        disk_mask = inner_mask
    if int(np.count_nonzero(disk_mask)) >= 32:
        l_vec = np.sum(
            masses_msun[disk_mask, None] * np.cross(coords[disk_mask], vels[disk_mask]),
            axis=0,
        )
        xhat, yhat, lhat = build_disk_frame(l_vec)
    else:
        xhat, yhat, lhat = build_disk_frame(np.array([0.0, 0.0, 1.0]))

    rot_mat = np.vstack([xhat, yhat, lhat])  # rows = [xhat, yhat, lhat]
    coords = coords @ rot_mat.T
    vels = vels @ rot_mat.T

    stars = load_parttype4_stars(f, a, h, center, rot_mat, max_stars=max_cells)

    meta = {
        "num_cells": n,
        "redshift": z,
        "box_size_kpc": box_size_kpc,
        "center_kpc": (float(center[0]), float(center[1]), float(center[2])),
        "rvir_kpc": max(rvir_kpc, 1.0),
        "code_type": code_type,
        "xhat": (float(xhat[0]), float(xhat[1]), float(xhat[2])),
        "yhat": (float(yhat[0]), float(yhat[1]), float(yhat[2])),
        "lhat": (float(lhat[0]), float(lhat[1]), float(lhat[2])),
    }
    arrays = {
        "x_kpc": np.ascontiguousarray(coords[:, 0], dtype="<f4"),
        "y_kpc": np.ascontiguousarray(coords[:, 1], dtype="<f4"),
        "z_kpc": np.ascontiguousarray(coords[:, 2], dtype="<f4"),
        "vx_kms": np.ascontiguousarray(vels[:, 0], dtype="<f4"),
        "vy_kms": np.ascontiguousarray(vels[:, 1], dtype="<f4"),
        "vz_kms": np.ascontiguousarray(vels[:, 2], dtype="<f4"),
        "nh_cm3": np.ascontiguousarray(nh_cm3, dtype="<f4"),
        "temp_k": np.ascontiguousarray(temp_k, dtype="<f4"),
        "z_zsun": np.ascontiguousarray(z_zsun, dtype="<f4"),
        "hsml_kpc": np.ascontiguousarray(hsml_kpc, dtype="<f4"),
        "mass_msun": np.ascontiguousarray(masses_msun, dtype="<f4"),
        "x_hi": np.ascontiguousarray(x_hi, dtype="<f4"),
    }
    return meta, arrays, stars


def write_cgs1(
    stream,
    meta: dict,
    arrays: dict[str, np.ndarray],
    stars: Optional[dict[str, np.ndarray]] = None,
) -> None:
    cx, cy, cz = meta["center_kpc"]
    header = struct.pack(
        "<4sIQddddddI",
        b"CGS1",
        2,
        meta["num_cells"],
        meta["redshift"],
        meta["box_size_kpc"],
        cx,
        cy,
        cz,
        meta["rvir_kpc"],
        meta["code_type"],
    )
    stream.write(header)
    for key in (
        "x_kpc",
        "y_kpc",
        "z_kpc",
        "vx_kms",
        "vy_kms",
        "vz_kms",
        "nh_cm3",
        "temp_k",
        "z_zsun",
        "hsml_kpc",
        "mass_msun",
        "x_hi",
    ):
        stream.write(memoryview(arrays[key]).tobytes())

    # CGS1 v2 trailer: disk frame (xhat, yhat, lhat) + optional PartType4 star particles
    xh = meta["xhat"]
    yh = meta["yhat"]
    lh = meta["lhat"]
    num_stars = int(stars["x_kpc"].shape[0]) if stars is not None else 0
    stream.write(
        struct.pack(
            "<9dQ",
            xh[0], xh[1], xh[2],
            yh[0], yh[1], yh[2],
            lh[0], lh[1], lh[2],
            num_stars,
        )
    )
    if stars is not None and num_stars > 0:
        for key in ("x_kpc", "y_kpc", "z_kpc", "hsml_kpc", "lum_g", "lum_r", "lum_i"):
            stream.write(memoryview(stars[key]).tobytes())


def main() -> int:
    parser = argparse.ArgumentParser(description="Cosmic Gas Studio HDF5 zero-copy binary bridge")
    parser.add_argument("snapshot", help="Path to HDF5 simulation snapshot")
    parser.add_argument("--max-cells", type=int, default=None, help="Optional stride subsample cap")
    parser.add_argument("--unix-socket", type=str, default=None, help="Optional Unix domain socket path")
    args = parser.parse_args()

    if not os.path.exists(args.snapshot):
        sys.stderr.write(f"ERROR: snapshot not found: {args.snapshot}\n")
        return 1

    with h5py.File(args.snapshot, "r") as f:
        meta, arrays, stars = load_parttype0(f, max_cells=args.max_cells)

    if args.unix_socket:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.connect(args.unix_socket)
            with sock.makefile("wb") as wf:
                write_cgs1(wf, meta, arrays, stars)
                wf.flush()
    else:
        write_cgs1(sys.stdout.buffer, meta, arrays, stars)
        sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
