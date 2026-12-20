"""Write examples/output_00001/: minimal valid RAMSES AMR+hydro output readable by both osyris and yt."""

from __future__ import annotations

import struct
from pathlib import Path
import numpy as np

KPC_CM = 3.085677581491367e21
PROTON_MASS_G = 1.67262192369e-24
K_B_CGS = 1.380649e-16


def _frecord(fh, payload: bytes) -> None:
    fh.write(struct.pack("<i", len(payload)))
    fh.write(payload)
    fh.write(struct.pack("<i", len(payload)))


def _fints(fh, vals) -> None:
    _frecord(fh, np.asarray(vals, dtype="<i4").tobytes())


def _ffloats(fh, vals) -> None:
    _frecord(fh, np.asarray(vals, dtype="<f8").tobytes())


def write_demo_ramses(out_dir: Path | None = None, box_kpc: float = 80.0, levelmin: int = 3) -> Path:
    """Create a minimal valid RAMSES output_00001/ directory with cool and hot gas cells."""
    if out_dir is None:
        out_dir = Path(__file__).with_name("output_00001")
    out_dir.mkdir(parents=True, exist_ok=True)

    n = 2 ** levelmin  # 8 cells per axis -> 512 cells total (64 root octs)
    n_oct_1d = n // 2
    n_oct = n_oct_1d ** 3
    unit_l = box_kpc * KPC_CM
    unit_d = 1.0e-26
    unit_v = 1.0e5  # 1 km/s
    unit_t = unit_l / unit_v
    aexp = 0.5  # z = 1.0
    h0 = 67.74

    info_path = out_dir / "info_00001.txt"
    info_path.write_text(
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
        f"omega_m     =  3.089000000000000E-01\n"
        f"omega_l     =  6.911000000000000E-01\n"
        f"omega_k     =  0.000000000000000E+00\n"
        f"omega_b     =  4.860000000000000E-02\n"
        f"unit_l      =  {unit_l:.15E}\n"
        f"unit_d      =  {unit_d:.15E}\n"
        f"unit_t      =  {unit_t:.15E}\n"
        f"ordering type = hilbert\n"
        f"   DOMAIN   ind_min                 ind_max\n"
        f"      1   0.000000000000000E+00   1.000000000000000E+00\n",
        encoding="ascii",
    )

    g_oct = (np.arange(n_oct_1d, dtype=np.float64) + 0.5) / n_oct_1d
    ox, oy, oz = np.meshgrid(g_oct, g_oct, g_oct, indexing="ij")
    ox_flat, oy_flat, oz_flat = ox.ravel(), oy.ravel(), oz.ravel()

    amr_path = out_dir / "amr_00001.out00001"
    with amr_path.open("wb") as f:
        _fints(f, [1])  # ncpu
        _fints(f, [3])  # ndim
        _fints(f, [1, 1, 1])  # nx, ny, nz
        _fints(f, [levelmin])  # nlevelmax
        _fints(f, [n_oct])  # ngridmax
        _fints(f, [0])  # nboundary
        _fints(f, [n_oct])  # ngrid_current
        _ffloats(f, [1.0])  # boxlen
        _fints(f, [1, 1, 1])  # nout, iout, ifout
        _ffloats(f, [0.0])  # tout
        _ffloats(f, [aexp])  # aout
        _ffloats(f, [0.0])  # t
        _ffloats(f, [0.0] * levelmin)  # dtold
        _ffloats(f, [0.0] * levelmin)  # dtnew
        _fints(f, [0, 0])  # nstep, nstep_coarse
        _ffloats(f, [0.0, 0.0, 0.0])  # const, mass_tot_0, rho_tot
        _ffloats(f, [0.0] * 7)  # cosm
        _ffloats(f, [0.0] * 5)  # timing
        _ffloats(f, [0.0])  # mass_sph
        _fints(f, [0] * levelmin)  # headl
        _fints(f, [0] * levelmin)  # taill
        _fints(f, [0] * (levelmin - 1) + [n_oct])  # numbl
        _fints(f, [0] * (10 * levelmin))  # numbtot
        _fints(f, [0] * 5)  # free_mem
        _frecord(f, b"hilbert".ljust(128, b" "))  # 128-char ordering string
        _frecord(f, b"\x00" * 16)  # bound_key
        _fints(f, [0])  # son_coarse
        _fints(f, [0])  # flag1_coarse
        _fints(f, [0])  # cpu_coarse

        zeros_i = np.zeros(n_oct, dtype="<i4")
        _fints(f, np.arange(1, n_oct + 1, dtype="<i4"))
        _fints(f, zeros_i)
        _fints(f, zeros_i)
        _ffloats(f, ox_flat)
        _ffloats(f, oy_flat)
        _ffloats(f, oz_flat)
        for _ in range(31):
            _fints(f, zeros_i)

    # 3-column CSV descriptor required by osyris and accepted by yt.
    (out_dir / "hydro_file_descriptor.txt").write_text(
        "1, density, d\n"
        "2, velocity_x, d\n"
        "3, velocity_y, d\n"
        "4, velocity_z, d\n"
        "5, pressure, d\n"
        "6, metallicity, d\n",
        encoding="ascii",
    )

    # Density increases along z; temperature spans 4e4 K .. 4e5 K along x so both cool and hot phases exist.
    z_prof = np.linspace(0.6, 1.8, n, dtype=np.float64)
    t_prof = np.array([4.0e4, 6.0e4, 8.0e4, 9.5e4, 1.2e5, 2.0e5, 3.0e5, 4.0e5], dtype=np.float64)
    if len(t_prof) != n:
        t_prof = np.linspace(4.0e4, 4.0e5, n, dtype=np.float64)
    ix_oct_exact = np.rint(ox_flat * n_oct_1d - 0.5).astype(np.int64)
    iz_oct_exact = np.rint(oz_flat * n_oct_1d - 0.5).astype(np.int64)

    hydro_path = out_dir / "hydro_00001.out00001"
    with hydro_path.open("wb") as f:
        _fints(f, [1])  # ncpu
        _fints(f, [6])  # nvar
        _fints(f, [3])  # ndim
        _fints(f, [levelmin])  # nlevelmax
        _fints(f, [0])  # nboundary
        _ffloats(f, [5.0 / 3.0])  # gamma
        for ilevel in range(levelmin):
            _fints(f, [ilevel + 1])
            ng = n_oct if ilevel == levelmin - 1 else 0
            _fints(f, [ng])
            if ng == 0:
                continue
            for sc in range(8):
                ix_c = sc & 1
                iz_c = (sc >> 2) & 1
                ix_cell = 2 * ix_oct_exact + ix_c
                iz_cell = 2 * iz_oct_exact + iz_c
                rho_sc = z_prof[iz_cell]
                temp_sc = t_prof[ix_cell]
                p_sc = rho_sc * temp_sc * K_B_CGS / PROTON_MASS_G / (unit_v ** 2)
                vx_sc = np.full(n_oct, 35.0, dtype=np.float64)
                vy_sc = np.zeros(n_oct, dtype=np.float64)
                vz_sc = np.zeros(n_oct, dtype=np.float64)
                z_sc = np.full(n_oct, 0.5 * 0.0127, dtype=np.float64)
                for arr in (rho_sc, vx_sc, vy_sc, vz_sc, p_sc, z_sc):
                    _ffloats(f, arr)

    return out_dir


def main() -> None:
    out = write_demo_ramses()
    total = sum(p.stat().st_size for p in out.iterdir() if p.is_file())
    print(f"wrote {out} ({total} bytes)")


if __name__ == "__main__":
    main()
