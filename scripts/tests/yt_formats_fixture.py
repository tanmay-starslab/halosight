"""Minimal valid offline yt dataset writers for bridge and Rust E2E parity tests.

Formats:
- ``flash``: Astrophysical FLASH 4 HDF5 checkpoint (80 kpc Cartesian CGM box, kpc/CGM units).
- ``amrex``: AMReX / BoxLib plotfile directory (``plt00000/`` with ``Header`` and ``Level_0/``).
- ``cholla``: Cholla HDF5 grid (80 kpc Cartesian CGM box).
- ``gadget_multi``: Multi-file Gadget-1 binary snapshot (``snapshot_000.0`` + ``snapshot_000.1``).
- ``ytdata_hi``: ytdata HDF5 grid carrying explicit ``H_p0_number_density`` (``x_HI = 0.25``).
- ``ramses``: Native binary RAMSES ``output_00001/`` (``info_00001.txt``, ``amr_00001.out00001``, ``hydro_00001.out00001``).
- ``enzo``: Native Enzo ``DD0001`` AMR output (parameter file + ``.hierarchy`` + ``.cpu0000`` HDF5).

CLI usage (for Rust E2E tests):
    python3 scripts/tests/yt_formats_fixture.py <format> <out_dir>
Prints a single JSON line with ``path``, ``dataset_type``, ``ray_nh_cm2``, ``ray_nhi_cm2``,
``ray_start_kpc``, ``ray_end_kpc`` (in snapshot-centred coordinates), and ``box_kpc``.
"""

from __future__ import annotations

import json
import os
import struct
import sys

import h5py
import numpy as np

KPC_CM = 3.0856775814913673e21
MSUN_G = 1.988409870698051e33
PROTON_MASS_G = 1.67262192369e-24
XH_DEFAULT = 0.76


def write_gadget_binary(
    path: str,
    pos_kpc: np.ndarray,
    vel_kms: np.ndarray,
    mass_1e10msun: np.ndarray,
    u_kms2: np.ndarray,
    rho: np.ndarray,
    hsml_kpc: np.ndarray,
    box_kpc: float,
    *,
    n_total: int | None = None,
    num_files: int = 1,
) -> str:
    """Write a Gadget format-1 binary shard (h = 1, a = 1; code units kpc, 1e10 Msun, km/s)."""
    n = len(pos_kpc)
    ntot = n if n_total is None else n_total

    def block(payload: bytes) -> bytes:
        return struct.pack("<i", len(payload)) + payload + struct.pack("<i", len(payload))

    header = struct.pack(
        "<6i6dddii6iiidddd",
        n, 0, 0, 0, 0, 0,
        *([0.0] * 6),
        1.0, 0.0, 0, 0,
        ntot, 0, 0, 0, 0, 0,
        0, num_files, box_kpc, 0.0, 0.0, 1.0,
    )
    header += b"\0" * (256 - len(header))
    f4 = lambda a: np.ascontiguousarray(a, dtype="<f4").tobytes()  # noqa: E731
    with open(path, "wb") as f:
        f.write(block(header))
        f.write(block(f4(pos_kpc)))
        f.write(block(f4(vel_kms)))
        f.write(block(np.arange(n, dtype="<u4").tobytes()))
        f.write(block(f4(mass_1e10msun)))
        for arr in (u_kms2, rho, hsml_kpc):
            f.write(block(f4(arr)))
    return path


def write_gadget_multi(out_dir: str, box_kpc: float = 80.0, seed: int = 7) -> str:
    """Write a 2-shard uniform-grid-placed Gadget-1 binary snapshot (snapshot_000.0, .1)."""
    os.makedirs(out_dir, exist_ok=True)
    # Place SPH particles on a regular 10^3 lattice so SPH smoothing yields a smooth column.
    n1d = 10
    dx = box_kpc / n1d
    g = (np.arange(n1d) + 0.5) * dx
    xx, yy, zz = np.meshgrid(g, g, g, indexing="ij")
    pos = np.stack([xx.ravel(), yy.ravel(), zz.ravel()], axis=1)
    n_total = len(pos)
    rng = np.random.default_rng(seed)
    vel = np.zeros_like(pos)
    vel[:, 0] = 35.0
    # Target rho = 1e-26 g/cm^3 -> in 1e10 Msun / kpc^3:
    rho_cgs = 1e-26
    rho_code = rho_cgs * (KPC_CM**3) / (1e10 * MSUN_G)
    cell_mass_code = rho_code * (dx**3)
    mass = np.full(n_total, cell_mass_code)
    u = np.full(n_total, 300.0)
    rho = np.full(n_total, rho_code)
    # Standard SPH smoothing length (~33 neighbors on a regular lattice) so yt's kernel deposition
    # reproduces the uniform density without undersampling bias.
    hsml = np.full(n_total, 2.0 * dx)
    # Split deterministically across 2 shards (400 + 600 particles).
    perm = rng.permutation(n_total)
    splits = (perm[:400], perm[400:])
    shard0 = os.path.join(out_dir, "snapshot_000.0")
    for idx, sl in enumerate(splits):
        write_gadget_binary(
            os.path.join(out_dir, f"snapshot_000.{idx}"),
            pos[sl], vel[sl], mass[sl], u[sl], rho[sl], hsml[sl],
            box_kpc, n_total=n_total, num_files=len(splits),
        )
    return shard0


def write_flash_astro(out_dir: str, box_kpc: float = 80.0, n: int = 8) -> str:
    """Write an astrophysical FLASH 4 HDF5 checkpoint (kpc domain, CGM density & temperature)."""
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "cgm_hdf5_chk_0001")
    L = box_kpc * KPC_CM
    ip_dt = np.dtype([("name", "S80"), ("value", "<i4")])
    rp_dt = np.dtype([("name", "S80"), ("value", "<f8")])
    sp_dt = np.dtype([("name", "S80"), ("value", "S80")])
    lp_dt = np.dtype([("name", "S80"), ("value", "<i4")])
    sim_info_dt = np.dtype([
        ("file format version", "<i4"),
        ("setup call", "S400"),
        ("file creation time", "S80"),
        ("flash version", "S80"),
        ("build date", "S80"),
        ("build dir", "S80"),
        ("build machine", "S80"),
        ("cflags", "S400"),
        ("fflags", "S400"),
        ("setup time stamp", "S80"),
        ("build time stamp", "S80"),
    ])
    # Varying density along z so the ray integral is non-trivial.
    z_prof = np.linspace(0.6e-26, 1.8e-26, n, dtype=np.float64)
    dens = np.broadcast_to(z_prof[:, None, None], (n, n, n)).copy()[None, ...]
    with h5py.File(path, "w") as f:
        si = np.zeros(1, dtype=sim_info_dt)
        si["file format version"] = 9
        f.create_dataset("sim info", data=si)
        f.create_dataset("integer scalars", data=np.array([
            (b"dimensionality", 3), (b"nxb", n), (b"nyb", n), (b"nzb", n),
            (b"globalnumblocks", 1), (b"nstep", 10),
        ], dtype=ip_dt))
        f.create_dataset("real scalars", data=np.array([
            (b"time", 1e16), (b"redshift", 0.2),
        ], dtype=rp_dt))
        f.create_dataset("integer runtime parameters", data=np.array([
            (b"nblockx", 1), (b"nblocky", 1), (b"nblockz", 1),
            (b"lrefine_max", 1), (b"lrefine_min", 1),
        ], dtype=ip_dt))
        f.create_dataset("real runtime parameters", data=np.array([
            (b"xmin", 0.0), (b"xmax", L),
            (b"ymin", 0.0), (b"ymax", L),
            (b"zmin", 0.0), (b"zmax", L),
            (b"gamma", 5.0 / 3.0),
        ], dtype=rp_dt))
        f.create_dataset("string runtime parameters", data=np.array([
            (b"geometry", b"cartesian"),
            (b"xl_boundary_type", b"periodic"), (b"xr_boundary_type", b"periodic"),
            (b"yl_boundary_type", b"periodic"), (b"yr_boundary_type", b"periodic"),
            (b"zl_boundary_type", b"periodic"), (b"zr_boundary_type", b"periodic"),
        ], dtype=sp_dt))
        f.create_dataset("logical runtime parameters", data=np.array([(b"usecosmology", 0)], dtype=lp_dt))
        f.create_dataset("bounding box", data=np.array([[[0.0, L], [0.0, L], [0.0, L]]], dtype=np.float64))
        f.create_dataset("coordinates", data=np.array([[0.5 * L, 0.5 * L, 0.5 * L]], dtype=np.float64))
        f.create_dataset("block size", data=np.array([[L, L, L]], dtype=np.float64))
        f.create_dataset("refine level", data=np.array([1], dtype=np.int32))
        f.create_dataset("node type", data=np.array([1], dtype=np.int32))
        f.create_dataset("gid", data=np.full((1, 15), -1, dtype=np.int32))
        f.create_dataset("unknown names", data=np.array([[b"dens"], [b"temp"], [b"velx"], [b"vely"], [b"velz"]], dtype="S4"))
        f.create_dataset("dens", data=dens)
        f.create_dataset("temp", data=np.full((1, n, n, n), 2.5e5, dtype=np.float64))
        f.create_dataset("velx", data=np.full((1, n, n, n), 4e6, dtype=np.float64))
        f.create_dataset("vely", data=np.zeros((1, n, n, n), dtype=np.float64))
        f.create_dataset("velz", data=np.zeros((1, n, n, n), dtype=np.float64))
    return path


def write_amrex_plotfile(out_dir: str, box_kpc: float = 80.0, n: int = 8) -> str:
    """Write a minimal valid AMReX / BoxLib plotfile directory (HyperCLaw-V1.1, little-endian)."""
    plt = os.path.join(out_dir, "plt00000")
    lvl = os.path.join(plt, "Level_0")
    os.makedirs(lvl, exist_ok=True)
    L = box_kpc * KPC_CM
    dx = L / n
    fields = ["density", "Temp", "xmom", "ymom", "zmom"]
    with open(os.path.join(plt, "Header"), "w", encoding="ascii") as f:
        f.write("HyperCLaw-V1.1\n")
        f.write(f"{len(fields)}\n")
        for name in fields:
            f.write(f"{name}\n")
        f.write("3\n0.0\n0\n0.0 0.0 0.0\n")
        f.write(f"{L} {L} {L}\n\n")
        f.write(f"((0,0,0) ({n-1},{n-1},{n-1}) (0,0,0))\n0\n")
        f.write(f"{dx} {dx} {dx}\n0\n0\n0 1 0.0\n0\n")
        f.write(f"0.0 {L}\n0.0 {L}\n0.0 {L}\nLevel_0/Cell\n")

    z_prof = np.linspace(0.8e-26, 2.0e-26, n, dtype="<f8")
    rho = np.broadcast_to(z_prof[None, None, :], (n, n, n)).copy()
    temp = np.full((n, n, n), 2.0e5, dtype="<f8")
    xmom = rho * 3.0e6
    ymom = np.zeros((n, n, n), dtype="<f8")
    zmom = np.zeros((n, n, n), dtype="<f8")
    # Little-endian IEEE-754 double byte-order tuple: (8 7 6 5 4 3 2 1)
    fab_header = (
        f"FAB ((8, (64 11 52 0 1 12 0 1023)),(8, (8 7 6 5 4 3 2 1)))"
        f"((0,0,0) ({n-1},{n-1},{n-1}) (0,0,0)) {len(fields)}\n"
    ).encode("ascii")
    payload = b"".join(arr.ravel(order="F").tobytes() for arr in (rho, temp, xmom, ymom, zmom))
    with open(os.path.join(lvl, "Cell_D_00000"), "wb") as f:
        f.write(fab_header)
        f.write(payload)

    with open(os.path.join(lvl, "Cell_H"), "w", encoding="ascii") as f:
        f.write(
            f"1\n1\n{len(fields)}\n0\n(1 0\n((0,0,0) ({n-1},{n-1},{n-1}) (0,0,0))\n)\n"
            f"1\nFabOnDisk: Cell_D_00000 0\n\n"
            f"1,{len(fields)}\n{rho.min()},{temp.min()},{xmom.min()},{ymom.min()},{zmom.min()},\n\n"
            f"1,{len(fields)}\n{rho.max()},{temp.max()},{xmom.max()},{ymom.max()},{zmom.max()},\n"
        )
    return plt


def write_cholla_hdf5(out_dir: str, box_kpc: float = 80.0, n: int = 8) -> str:
    """Write a minimal valid Cholla HDF5 grid in kpc / CGM units."""
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "0.h5")
    dx = box_kpc / n
    z_prof = np.linspace(0.5, 1.5, n, dtype=np.float64)
    rho = np.broadcast_to(z_prof[None, None, :], (n, n, n)).copy()
    # Choose GasEnergy so T = (gamma - 1) * mu * m_p * e_int / k_B ~ 2e5 K.
    # With velocity_unit = 1e5 cm/s, energy_unit = density_unit * velocity_unit^2:
    # u_specific = 2e5 * k_B / ((2/3) * 0.6 * m_p) ~ 4.1e13 erg/g -> / (1e5)^2 = 4100 code units.
    e_int = rho * 4100.0
    vx = 50.0  # km/s
    e_tot = e_int + 0.5 * rho * (vx**2)
    with h5py.File(path, "w") as f:
        f.attrs["bounds"] = np.array([0.0, 0.0, 0.0], dtype=np.float64)
        f.attrs["domain"] = np.array([box_kpc, box_kpc, box_kpc], dtype=np.float64)
        f.attrs["dims"] = np.array([n, n, n], dtype=np.int64)
        f.attrs["dx"] = np.array([dx, dx, dx], dtype=np.float64)
        f.attrs["t"] = np.array([0.0], dtype=np.float64)
        f.attrs["gamma"] = np.array([5.0 / 3.0], dtype=np.float64)
        f.attrs["length_unit"] = np.array([KPC_CM], dtype=np.float64)
        f.attrs["mass_unit"] = np.array([MSUN_G], dtype=np.float64)
        f.attrs["time_unit"] = np.array([KPC_CM / 1e5], dtype=np.float64)  # 1 code velocity = 1 km/s
        f.attrs["density_unit"] = np.array([1e-26], dtype=np.float64)
        f.attrs["velocity_unit"] = np.array([1e5], dtype=np.float64)
        f.attrs["energy_unit"] = np.array([1e-26 * 1e10], dtype=np.float64)
        f.create_dataset("density", data=rho)
        f.create_dataset("momentum_x", data=rho * vx)
        f.create_dataset("momentum_y", data=np.zeros((n, n, n), dtype=np.float64))
        f.create_dataset("momentum_z", data=np.zeros((n, n, n), dtype=np.float64))
        f.create_dataset("Energy", data=e_tot)
        f.create_dataset("GasEnergy", data=e_int)
    return path


def write_ytdata_with_hi(out_dir: str, box_kpc: float = 80.0, n: int = 8, x_hi: float = 0.25) -> str:
    """Write a ytdata HDF5 grid that includes explicit H_p0_number_density."""
    import yt

    yt.set_log_level(40)
    os.makedirs(out_dir, exist_ok=True)
    z_prof = np.linspace(0.8e-26, 2.4e-26, n, dtype=np.float64)
    rho = np.broadcast_to(z_prof[None, None, :], (n, n, n)).copy()
    nh = rho * XH_DEFAULT / PROTON_MASS_G
    data = {
        "density": (rho, "g/cm**3"),
        "temperature": (np.full((n, n, n), 1.5e4), "K"),
        "velocity_x": (np.zeros((n, n, n)), "km/s"),
        "velocity_y": (np.zeros((n, n, n)), "km/s"),
        "velocity_z": (np.zeros((n, n, n)), "km/s"),
        "H_p0_number_density": (nh * x_hi, "1/cm**3"),
    }
    bbox = np.array([[0.0, box_kpc]] * 3)
    src = yt.load_uniform_grid(data, (n, n, n), length_unit="kpc", bbox=bbox)
    cg = src.covering_grid(0, src.domain_left_edge, src.domain_dimensions)
    return cg.save_as_dataset(
        os.path.join(out_dir, "grid_hi.h5"),
        fields=[
            ("gas", "density"),
            ("gas", "temperature"),
            ("gas", "velocity_x"),
            ("gas", "velocity_y"),
            ("gas", "velocity_z"),
            ("stream", "H_p0_number_density"),
        ],
    )


def write_ramses_output(
    out_dir: str,
    box_kpc: float = 80.0,
    levelmin: int = 3,
    *,
    cosmological: bool = False,
    mhd: bool = False,
) -> str:
    """Write a minimal valid native binary RAMSES output_00001/ directory readable by yt.load."""
    out = os.path.join(out_dir, "output_00001")
    os.makedirs(out, exist_ok=True)
    n = 2**levelmin  # 8 cells per axis -> 4^3 = 64 root octs
    n_oct = (n // 2) ** 3
    unit_l = box_kpc * KPC_CM
    unit_d = 1.0e-26
    unit_v = 1.0e5  # 1 km/s
    unit_t = unit_l / unit_v

    aexp = 0.5 if cosmological else 1.0
    h0 = 67.74 if cosmological else 1.0
    omega_m = 0.3089 if cosmological else 0.0
    omega_l = 0.6911 if cosmological else 0.0

    info_path = os.path.join(out, "info_00001.txt")
    with open(info_path, "w", encoding="ascii") as f:
        f.write(
            f"ncpu        =            1\n"
            f"ndim        =            3\n"
            f"levelmin    =            {levelmin}\n"
            f"levelmax    =            {levelmin}\n"
            f"ngridmax    =          {n_oct}\n"
            f"nstep_coarse=            1\n\n"
            f"boxlen      =  1.000000000000000E+00\n"
            f"time        =  0.000000000000000E+00\n"
            f"aexp        =  {aexp:.15E}\n"
            f"H0          =  {h0:.15E}\n"
            f"omega_m     =  {omega_m:.15E}\n"
            f"omega_l     =  {omega_l:.15E}\n"
            f"omega_k     =  0.000000000000000E+00\n"
            f"omega_b     =  4.860000000000000E-02\n"
            f"unit_l      =  {unit_l:.15E}\n"
            f"unit_d      =  {unit_d:.15E}\n"
            f"unit_t      =  {unit_t:.15E}\n"
            f"ordering type = hilbert\n"
            f"   DOMAIN   ind_min                 ind_max\n"
            f"      1   0.000000000000000E+00   1.000000000000000E+00\n"
        )

    def frecord(fh, payload: bytes) -> None:
        fh.write(struct.pack("<i", len(payload)))
        fh.write(payload)
        fh.write(struct.pack("<i", len(payload)))

    def fints(fh, vals) -> None:
        frecord(fh, np.asarray(vals, dtype="<i4").tobytes())

    def ffloats(fh, vals) -> None:
        frecord(fh, np.asarray(vals, dtype="<f8").tobytes())

    n_oct_1d = n // 2
    g_oct = (np.arange(n_oct_1d, dtype=np.float64) + 0.5) / n_oct_1d
    ox, oy, oz = np.meshgrid(g_oct, g_oct, g_oct, indexing="ij")
    ox_flat, oy_flat, oz_flat = ox.ravel(), oy.ravel(), oz.ravel()

    amr_path = os.path.join(out, "amr_00001.out00001")
    with open(amr_path, "wb") as f:
        fints(f, [1])  # ncpu
        fints(f, [3])  # ndim
        fints(f, [1, 1, 1])  # nx
        fints(f, [levelmin])  # nlevelmax
        fints(f, [n_oct])  # ngridmax
        fints(f, [0])  # nboundary
        fints(f, [n_oct])  # ngrid_current
        ffloats(f, [1.0])  # boxlen
        fints(f, [1, 1, 1])  # nout
        ffloats(f, [0.0])  # tout
        ffloats(f, [aexp])  # aout
        ffloats(f, [0.0])  # t
        ffloats(f, [0.0] * levelmin)  # dtold
        ffloats(f, [0.0] * levelmin)  # dtnew
        fints(f, [0, 0])  # nstep
        ffloats(f, [0.0, 0.0, 0.0])  # stat
        ffloats(f, [0.0] * 7)  # cosm
        ffloats(f, [0.0] * 5)  # timing
        ffloats(f, [0.0])  # mass_sph
        fints(f, [0] * levelmin)  # headl
        fints(f, [0] * levelmin)  # taill
        numbl = [0] * (levelmin - 1) + [n_oct]
        fints(f, numbl)  # numbl
        fints(f, [0] * levelmin)  # numbtot
        fints(f, [0] * 5)  # free_mem
        frecord(f, b"hilbert")  # ordering
        for _ in range(4):
            fints(f, [0])
        # Level tree: only ilevel == levelmin - 1 has n_oct grids
        zeros_i = np.zeros(n_oct, dtype="<i4")
        fints(f, np.arange(1, n_oct + 1, dtype="<i4"))  # grid index
        fints(f, zeros_i)  # next
        fints(f, zeros_i)  # prev
        ffloats(f, ox_flat)
        ffloats(f, oy_flat)
        ffloats(f, oz_flat)
        for _ in range(31):  # father (1) + neighbor (6) + son (8) + cpu (8) + flag (8)
            fints(f, zeros_i)

    # Varying density along z so the ray integral is non-trivial.
    z_prof = np.linspace(0.6, 1.8, n, dtype=np.float64)
    # Unit pressure in code units so P/rho * m_H / k_B ~ 2e5 K with unit_v = 1e5 cm/s:
    p_over_rho = 2.0e5 * 1.380649e-16 / PROTON_MASS_G / (unit_v**2)
    nvar = 12 if mhd else 6
    if mhd:
        desc_path = os.path.join(out, "hydro_file_descriptor.txt")
        with open(desc_path, "w", encoding="ascii") as f:
            f.write(
                "nvar        =           12\n"
                "variable # 1: density\n"
                "variable # 2: velocity_x\n"
                "variable # 3: velocity_y\n"
                "variable # 4: velocity_z\n"
                "variable # 5: B_x_left\n"
                "variable # 6: B_y_left\n"
                "variable # 7: B_z_left\n"
                "variable # 8: B_x_right\n"
                "variable # 9: B_y_right\n"
                "variable #10: B_z_right\n"
                "variable #11: pressure\n"
                "variable #12: metallicity\n"
            )

    hydro_path = os.path.join(out, "hydro_00001.out00001")
    with open(hydro_path, "wb") as f:
        fints(f, [1])  # ncpu
        fints(f, [nvar])  # nvar
        fints(f, [3])  # ndim
        fints(f, [levelmin])  # nlevelmax
        fints(f, [0])  # nboundary
        ffloats(f, [5.0 / 3.0])  # gamma
        for ilevel in range(levelmin):
            fints(f, [ilevel + 1])
            ng = n_oct if ilevel == levelmin - 1 else 0
            fints(f, [ng])
            if ng == 0:
                continue
            # Subcell index iz_c * 4 + iy_c * 2 + ix_c; compute exact cell z index from oz_flat:
            iz_oct_exact = np.rint(oz_flat * n_oct_1d - 0.5).astype(np.int64)
            # In yt RAMSES, subcell i maps to (ix, iy, iz) = (i & 1, (i >> 1) & 1, (i >> 2) & 1)
            b_unit_gauss = np.sqrt(4.0 * np.pi * unit_d) * unit_v
            b_val_code = (3.5e-6) / b_unit_gauss  # 3.5 uG in RAMSES Gaussian code units
            for sc in range(8):
                iz_c = (sc >> 2) & 1
                iz_cell = 2 * iz_oct_exact + iz_c
                rho_sc = z_prof[iz_cell]
                p_sc = rho_sc * p_over_rho
                vx_sc = np.full(n_oct, 35.0, dtype=np.float64)
                vy_sc = np.zeros(n_oct, dtype=np.float64)
                vz_sc = np.zeros(n_oct, dtype=np.float64)
                z_sc = np.full(n_oct, 0.5 * 0.0127, dtype=np.float64)
                if mhd:
                    bx_sc = np.full(n_oct, b_val_code, dtype=np.float64)
                    by_sc = np.full(n_oct, -2.0 * b_val_code, dtype=np.float64)
                    bz_sc = np.full(n_oct, 0.5 * b_val_code, dtype=np.float64)
                    vars_sc = (rho_sc, vx_sc, vy_sc, vz_sc, bx_sc, by_sc, bz_sc, bx_sc, by_sc, bz_sc, p_sc, z_sc)
                else:
                    vars_sc = (rho_sc, vx_sc, vy_sc, vz_sc, p_sc, z_sc)
                for arr in vars_sc:
                    ffloats(f, arr)
    return info_path


def write_enzo_amr(out_dir: str, box_kpc: float = 80.0, n: int = 8) -> str:
    """Write a minimal valid native Enzo DD0001 AMR dataset (param + .hierarchy + .cpu0000)."""
    dd = os.path.join(out_dir, "DD0001")
    os.makedirs(dd, exist_ok=True)
    param = os.path.join(dd, "DD0001")
    hier = param + ".hierarchy"
    cpu = param + ".cpu0000"
    length_cm = box_kpc * KPC_CM
    rho_unit = 1.0e-26
    vel_unit = 1.0e5
    time_unit = length_cm / vel_unit
    with open(param, "w", encoding="ascii") as f:
        f.write(
            f"VersionNumber = 2.0\n"
            f"InitialCycleNumber = 1\n"
            f"InitialTime = 0.0\n"
            f"StopTime = 1.0\n"
            f"ComovingCoordinates = 0\n"
            f"HydroMethod = 0\n"
            f"MultiSpecies = 0\n"
            f"RefineBy = 2\n"
            f"TopGridRank = 3\n"
            f"TopGridDimensions = {n} {n} {n}\n"
            f"DomainLeftEdge = 0 0 0\n"
            f"DomainRightEdge = 1 1 1\n"
            f"LeftFaceBoundaryCondition = 3 3 3\n"
            f"RightFaceBoundaryCondition = 3 3 3\n"
            f"Gamma = 1.6666667\n"
            f"LengthUnits = {length_cm:.12e}\n"
            f"DensityUnits = {rho_unit:.12e}\n"
            f"TimeUnits = {time_unit:.12e}\n"
            f"VelocityUnits = {vel_unit:.12e}\n"
            f"NumberOfBufferZones = 0\n"
            f"DualEnergyFormalism = 0\n"
            f"NumberOfParticles = 0\n"
            f"DataLabel[0] = Density\n"
            f"DataLabel[1] = Temperature\n"
            f"DataLabel[2] = x-velocity\n"
            f"DataLabel[3] = y-velocity\n"
            f"DataLabel[4] = z-velocity\n"
        )
    with open(hier, "w", encoding="ascii") as f:
        f.write(
            f"\nGrid = 1\n"
            f"Task = 0\n"
            f"GridRank = 3\n"
            f"GridDimension = {n} {n} {n}\n"
            f"GridStartIndex = 0 0 0\n"
            f"GridEndIndex = {n - 1} {n - 1} {n - 1}\n"
            f"GridLeftEdge = 0 0 0\n"
            f"GridRightEdge = 1 1 1\n"
            f"Time = 0\n"
            f"SubgridsAreStatic = 0\n"
            f"NumberOfBaryonFields = 5\n"
            f"FieldType = 0 1 4 5 6\n"
            f"BaryonFileName = DD0001.cpu0000\n"
            f"CourantSafetyNumber = 0.6\n"
            f"PPMFlatteningParameter = 0\n"
            f"PPMDiffusionParameter = 0\n"
            f"PPMSteepeningParameter = 0\n"
            f"NumberOfParticles = 0\n"
            f"GravityBoundaryType = 2\n"
            f"Pointer: Grid[1]->NextGridThisLevel = 0\n"
            f"Pointer: Grid[1]->NextGridNextLevel = 0\n"
        )
    z_prof = np.linspace(0.6, 1.8, n, dtype="<f8")
    dens = np.broadcast_to(z_prof[None, None, :], (n, n, n)).copy()
    temp = np.full((n, n, n), 2.5e5, dtype="<f8")
    vx = np.full((n, n, n), 40.0, dtype="<f8")
    vy = np.zeros((n, n, n), dtype="<f8")
    vz = np.zeros((n, n, n), dtype="<f8")
    with h5py.File(cpu, "w") as hf:
        g = hf.create_group("Grid00000001")
        g.create_dataset("Density", data=dens.T)
        g.create_dataset("Temperature", data=temp.T)
        g.create_dataset("x-velocity", data=vx.T)
        g.create_dataset("y-velocity", data=vy.T)
        g.create_dataset("z-velocity", data=vz.T)
    return param


def write_ramses_binary(out_dir: str, box_kpc: float = 80.0) -> str:
    """Write a minimal valid binary RAMSES `output_00001/info_00001.txt` + `amr_*` + `hydro_*`."""
    out = os.path.join(out_dir, "output_00001")
    os.makedirs(out, exist_ok=True)
    unit_l = box_kpc * KPC_CM
    unit_d = 1e-26
    unit_t = 1e14

    def frec(payload: bytes) -> bytes:
        n = len(payload)
        return struct.pack("<i", n) + payload + struct.pack("<i", n)

    info_path = os.path.join(out, "info_00001.txt")
    with open(info_path, "w", encoding="ascii") as f:
        f.write(
            "ncpu        = 1\n"
            "ndim        = 3\n"
            "levelmin    = 1\n"
            "levelmax    = 1\n"
            "ngridmax    = 1\n"
            "nstep_coarse= 1\n"
            "\n"
            "boxlen      = 1.0\n"
            "time        = 0.0\n"
            "aexp        = 1.0\n"
            "H0          = 70.0\n"
            "omega_m     = 0.3\n"
            "omega_l     = 0.7\n"
            "omega_k     = 0.0\n"
            "omega_b     = 0.045\n"
            f"unit_l      = {unit_l:.12e}\n"
            f"unit_d      = {unit_d:.12e}\n"
            f"unit_t      = {unit_t:.12e}\n"
            "ordering type= hilbert\n"
            "   DOMAIN   ind_min                 ind_max\n"
            "      1   0.000000000000000E+00   1.000000000000000E+00\n"
        )
    with open(os.path.join(out, "amr_00001.out00001"), "wb") as f:
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 3)))
        f.write(frec(struct.pack("<3i", 1, 1, 1)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 0)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<d", 1.0)))
        f.write(frec(struct.pack("<3i", 1, 1, 1)))
        f.write(frec(struct.pack("<d", 0.0)))
        f.write(frec(struct.pack("<d", 1.0)))
        f.write(frec(struct.pack("<d", 0.0)))
        f.write(frec(struct.pack("<d", 0.0)))
        f.write(frec(struct.pack("<d", 0.0)))
        f.write(frec(struct.pack("<2i", 1, 1)))
        f.write(frec(struct.pack("<3d", 0.0, 0.0, 0.0)))
        f.write(frec(struct.pack("<7d", 1.0, 70.0, 0.3, 0.7, 0.0, 0.045, 0.0)))
        f.write(frec(struct.pack("<5d", 0.0, 0.0, 0.0, 0.0, 0.0)))
        f.write(frec(struct.pack("<d", 1.0)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 0)))
        f.write(frec(struct.pack("<5i", 0, 0, 0, 0, 0)))
        f.write(frec(b"hilbert"))
        for _ in range(4):
            f.write(frec(struct.pack("<i", 0)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 0)))
        f.write(frec(struct.pack("<i", 0)))
        for c in (0.5, 0.5, 0.5):
            f.write(frec(struct.pack("<d", c)))
        f.write(frec(struct.pack("<i", 0)))
        for _ in range(6):
            f.write(frec(struct.pack("<i", 0)))
        for _ in range(8):
            f.write(frec(struct.pack("<i", 0)))
        for _ in range(8):
            f.write(frec(struct.pack("<i", 1)))
        for _ in range(8):
            f.write(frec(struct.pack("<i", 0)))

    with open(os.path.join(out, "hydro_00001.out00001"), "wb") as f:
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 6)))
        f.write(frec(struct.pack("<i", 3)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 0)))
        f.write(frec(struct.pack("<d", 5.0 / 3.0)))
        f.write(frec(struct.pack("<i", 1)))
        f.write(frec(struct.pack("<i", 1)))
        v_unit = unit_l / unit_t
        cs2_cgs = 1.380649e-16 * 2.0e5 / (0.6 * PROTON_MASS_G)
        p_code = cs2_cgs / (v_unit ** 2)
        for _ in range(8):
            for val in (1.0, 30.0e5 / v_unit, 0.0, 0.0, p_code, 0.5 * 0.0127):
                f.write(frec(struct.pack("<d", val)))
    return info_path


def write_tipsy_binary(out_dir: str, box_kpc: float = 80.0, n1d: int = 10) -> str:
    """Write a minimal valid offline Tipsy binary gas snapshot + `.param` unit file."""
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "galaxy.00300")
    with open(os.path.join(out_dir, "galaxy.param"), "w", encoding="ascii") as pf:
        pf.write(f"dKpcUnit = {box_kpc}\ndMsolUnit = 1e12\ndPeriod = 1.0\nbComove = 0\n")
    ng = n1d ** 3
    dx_code = 1.0 / n1d
    g = (np.arange(n1d) + 0.5) * dx_code - 0.5
    xx, yy, zz = np.meshgrid(g, g, g, indexing="ij")
    pos = np.stack([xx.ravel(), yy.ravel(), zz.ravel()], axis=1)
    rho_cgs = 1e-26
    rho_code = rho_cgs * (KPC_CM ** 3) / MSUN_G * (box_kpc ** 3) / 1e12
    mass_code = rho_code * (dx_code ** 3)
    # Tipsy velocity unit is sqrt(G * dMsolUnit / dKpcUnit)
    vel_unit_kms = (6.67430e-8 * 1e12 * MSUN_G / (box_kpc * KPC_CM)) ** 0.5 / 1e5
    arr = np.zeros(
        ng,
        dtype=[
            ("mass", "<f4"), ("x", "<f4"), ("y", "<f4"), ("z", "<f4"),
            ("vx", "<f4"), ("vy", "<f4"), ("vz", "<f4"),
            ("rho", "<f4"), ("temp", "<f4"), ("hsmooth", "<f4"),
            ("metals", "<f4"), ("phi", "<f4"),
        ],
    )
    arr["mass"] = mass_code
    arr["x"] = pos[:, 0]
    arr["y"] = pos[:, 1]
    arr["z"] = pos[:, 2]
    arr["vx"] = 25.0 / vel_unit_kms
    arr["rho"] = rho_code
    arr["temp"] = 2.0e5
    arr["hsmooth"] = 2.0 * dx_code
    arr["metals"] = 0.0127 * 0.5
    with open(path, "wb") as f:
        f.write(struct.pack("<diiiii4x", 0.0, ng, 3, ng, 0, 0))
        f.write(arr.tobytes())
    return path


def yt_ray_columns(ds, start_kpc: tuple[float, float, float], end_kpc: tuple[float, float, float]) -> dict:
    """Integrate total H and (when present) H I column densities along a yt ds.ray."""
    ray = ds.ray(ds.arr(start_kpc, "kpc"), ds.arr(end_kpc, "kpc"))
    # ds.ray stores `dts` as fraction of total ray length; physical path length is dts * |end - start|.
    # yt 4.4.0's RAMSESDomainSubset implements `select_tcoords` (`t`) without `select_dtcoords` (`dts`).
    length_cm = float(np.linalg.norm(np.asarray(end_kpc) - np.asarray(start_kpc))) * KPC_CM
    try:
        dts = np.asarray(ray["dts"].d, dtype=np.float64)
        order = slice(None)
    except AttributeError:
        t = np.asarray(ray["t"].d, dtype=np.float64)
        order = np.argsort(t)
        dts = np.diff(np.append(t[order], 1.0))
    dl_cm = dts * length_cm
    rho = np.asarray(ray["gas", "density"].to("g/cm**3").d, dtype=np.float64)[order]
    nh = rho * XH_DEFAULT / PROTON_MASS_G
    col_nh = float(np.sum(nh * dl_cm))
    col_nhi = None
    for f in (("gas", "H_p0_number_density"), ("stream", "H_p0_number_density")):
        if f in ds.derived_field_list:
            n_hi = np.asarray(ray[f].to("1/cm**3").d, dtype=np.float64)[order]
            col_nhi = float(np.sum(n_hi * dl_cm))
            break
    return {"ray_nh_cm2": col_nh, "ray_nhi_cm2": col_nhi}


def main() -> int:
    if len(sys.argv) != 3:
        sys.stderr.write(
            "usage: yt_formats_fixture.py <flash|amrex|cholla|gadget_multi|ytdata_hi|ramses|enzo> <out_dir>\n"
        )
        return 2
    kind, out_dir = sys.argv[1], sys.argv[2]
    import yt

    yt.set_log_level(40)
    writers = {
        "flash": write_flash_astro,
        "amrex": write_amrex_plotfile,
        "cholla": write_cholla_hdf5,
        "gadget_multi": write_gadget_multi,
        "ytdata_hi": write_ytdata_with_hi,
        "ramses": write_ramses_output,
        "ramses_binary": write_ramses_binary,
        "enzo": write_enzo_amr,
        "tipsy": write_tipsy_binary,
    }
    if kind not in writers:
        sys.stderr.write(f"unknown fixture kind: {kind}\n")
        return 2
    path = writers[kind](out_dir)
    ds = yt.load(path)
    box_kpc = float(np.max(ds.domain_width.to("kpc").d))
    center = ds.domain_center.to("kpc").d
    z_lo = float(ds.domain_left_edge.to("kpc").d[2])
    z_hi = float(ds.domain_right_edge.to("kpc").d[2])
    # Fixed ray spanning the full z domain through (cx + 2, cy - 2) (off cell faces; full-box span
    # ensures yt's SPH octree ray integrates the exact same path length as grid datasets).
    start = (float(center[0] + 2.0), float(center[1] - 2.0), z_lo)
    end = (float(center[0] + 2.0), float(center[1] - 2.0), z_hi)
    cols = yt_ray_columns(ds, start, end)
    out = {
        "path": path,
        "dataset_type": str(ds.dataset_type),
        "box_kpc": box_kpc,
        "ray_start_centered_kpc": [start[i] - float(center[i]) for i in range(3)],
        "ray_end_centered_kpc": [end[i] - float(center[i]) for i in range(3)],
        **cols,
    }
    sys.stdout.write(json.dumps(out) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
