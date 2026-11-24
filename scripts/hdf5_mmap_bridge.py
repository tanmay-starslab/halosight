#!/usr/bin/env python3
"""
Cosmic Gas Studio — Zero-Copy HDF5 Snapshot Bridge (CGS1 binary protocol).

Reads native astrophysical HDF5 snapshots from:
  - AREPO / IllustrisTNG / TNG-Cluster / Gadget-4
  - GIZMO-MFM / FIRE-2 / SIMBA / EAGLE
  - Athena++ / RAMSES (converted HDF5 particle/cell dumps)

Streams a compact little-endian CGS1 binary buffer directly to stdout (or a Unix
domain socket) so `cgs-core` loads native HDF5 snapshots without requiring
system `libhdf5-dev` headers at Rust compile time.

Binary format `CGS1`:
  - 4 bytes:  magic b"CGS1"
  - u32:      version = 1
  - u64:      num_cells (N)
  - f64:      redshift
  - f64:      box_size_kpc
  - 3 * f64:  center_kpc (x, y, z)
  - f64:      rvir_kpc
  - u32:      code_type_id (0=ArepoTng, 1=Gadget4, 2=GizmoFire, 3=Simba, 4=Eagle, 5=AthenaPP, 6=Ramses)
  - 11 * N * f32 arrays in SoA order:
      x_kpc, y_kpc, z_kpc, vx_kms, vy_kms, vz_kms,
      nh_cm3, temp_k, metallicity_zsun, hsml_kpc, mass_msun, x_hi
    (Wait: 12 * N * f32 arrays including x_hi!)
"""

from __future__ import annotations

import argparse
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
UNIT_MASS_G = 1.989e43      # 10^10 Msun in g
UNIT_LENGTH_CM = 3.085678e21  # 1 kpc in cm
UNIT_VEL_CMS = 1.0e5        # 1 km/s in cm/s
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


def load_parttype0(f: h5py.File, max_cells: Optional[int] = None) -> tuple[dict, dict[str, np.ndarray]]:
    header = f["Header"].attrs if "Header" in f else {}
    h = float(header.get("HubbleParam", 0.6774))
    z = float(header.get("Redshift", 0.0))
    a = 1.0 / (1.0 + z)
    box_size_kpc = float(header.get("BoxSize", 1000.0)) * a / h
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

    # Smoothing / cell radius [kpc]
    if "SmoothingLength" in pt0:
        hsml_kpc = np.asarray(pt0["SmoothingLength"][sl], dtype=np.float64) * (a / h)
    else:
        # Voronoi cell effective radius: (3 V / 4 pi)^(1/3), V = m / rho
        vol_cm3 = (masses_msun * MSUN_G) / np.maximum(rho_cgs, 1e-40)
        r_cm = (3.0 * vol_cm3 / (4.0 * np.pi)) ** (1.0 / 3.0)
        hsml_kpc = np.maximum(r_cm / UNIT_LENGTH_CM, 1e-3)

    # Neutral hydrogen fraction x_HI
    if "NeutralHydrogenAbundance" in pt0:
        x_hi = np.asarray(pt0["NeutralHydrogenAbundance"][sl], dtype=np.float64)
    else:
        x_hi = np.zeros(n, dtype=np.float64)
    x_hi = np.clip(x_hi, 0.0, 1.0)

    center = np.median(coords, axis=0)
    coords = coords - center
    rvir_kpc = float(np.percentile(np.linalg.norm(coords, axis=1), 90.0))

    meta = {
        "num_cells": n,
        "redshift": z,
        "box_size_kpc": box_size_kpc,
        "center_kpc": (float(center[0]), float(center[1]), float(center[2])),
        "rvir_kpc": max(rvir_kpc, 1.0),
        "code_type": code_type,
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
    return meta, arrays


def write_cgs1(stream, meta: dict, arrays: dict[str, np.ndarray]) -> None:
    cx, cy, cz = meta["center_kpc"]
    header = struct.pack(
        "<4sIQddddddI",
        b"CGS1",
        1,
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
        meta, arrays = load_parttype0(f, max_cells=args.max_cells)

    if args.unix_socket:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.connect(args.unix_socket)
            with sock.makefile("wb") as wf:
                write_cgs1(wf, meta, arrays)
                wf.flush()
    else:
        write_cgs1(sys.stdout.buffer, meta, arrays)
        sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
