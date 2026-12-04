"""Minimal Athena++ `.athdf` writer for tests, following the layout of Athena++
`src/outputs/athena_hdf5.cpp`: root attributes, `Levels`, `LogicalLocations`, `x?f`/`x?v`
and one `[nvar, nblocks, nz, ny, nx]` dataset per entry of `DatasetNames`.
"""

from __future__ import annotations

import numpy as np

PRIM = (b"prim", (b"rho", b"press", b"vel1", b"vel2", b"vel3"))
PRIM_ISOTHERMAL = (b"prim", (b"rho", b"vel1", b"vel2", b"vel3"))
CONS = (b"cons", (b"dens", b"Etot", b"mom1", b"mom2", b"mom3"))


def _faces(lo: float, hi: float, n: int, ratio: float) -> np.ndarray:
    """Root-grid cell faces; ratio != 1 is Athena++'s geometric spacing dx_{i+1} = ratio * dx_i."""
    if ratio == 1.0:
        return np.linspace(lo, hi, n + 1)
    dx = np.cumprod(np.r_[1.0, np.full(n - 1, ratio)])
    return lo + (hi - lo) * np.r_[0.0, np.cumsum(dx)] / dx.sum()


def write_athdf(
    path: str,
    nx=(16, 8, 8),
    mb=(8, 8, 8),
    lo=(-1.0, -1.0, -1.0),
    hi=(1.0, 1.0, 1.0),
    values=None,
    dataset=PRIM,
    refine_block=None,
    ratio1: float = 1.0,
    coordinates: bytes = b"cartesian",
    bcc=None,
    time: float = 0.5,
) -> int:
    """Write a uniform (or one-block SMR) Cartesian `.athdf`; return the number of leaf cells.

    `values` maps variable name to a constant; `refine_block` is the root logical location
    (i, j, k) split into 8 level-1 blocks; `bcc` is a constant (B1, B2, B3) cell-centred field.
    """
    values = dict(values or {"rho": 1.0, "press": 1.0, "vel1": 0.1})
    nroot = [nx[d] // mb[d] for d in range(3)]
    blocks = []  # (level, (i, j, k))
    for k in range(nroot[2]):
        for j in range(nroot[1]):
            for i in range(nroot[0]):
                if refine_block == (i, j, k):
                    for dk in (0, 1):
                        for dj in (0, 1):
                            for di in (0, 1):
                                blocks.append((1, (2 * i + di, 2 * j + dj, 2 * k + dk)))
                else:
                    blocks.append((0, (i, j, k)))
    nmb = len(blocks)
    faces = [_faces(lo[d], hi[d], nx[d], ratio1 if d == 0 else 1.0) for d in range(3)]
    dname, vnames = dataset
    dsets = [(dname, vnames)]
    if bcc is not None:
        dsets.append((b"B", (b"Bcc1", b"Bcc2", b"Bcc3")))
        values.update({"Bcc1": bcc[0], "Bcc2": bcc[1], "Bcc3": bcc[2]})
    import h5py

    with h5py.File(path, "w") as f:
        a = f.attrs
        a["NumCycles"] = np.int32(10)
        a["Time"] = np.float64(time)
        a["Coordinates"] = np.bytes_(coordinates)
        for d, key in enumerate(("RootGridX1", "RootGridX2", "RootGridX3")):
            a[key] = np.array([lo[d], hi[d], ratio1 if d == 0 else 1.0])
        a["RootGridSize"] = np.array(nx, dtype=np.int32)
        a["NumMeshBlocks"] = np.int32(nmb)
        a["MeshBlockSize"] = np.array(mb, dtype=np.int32)
        a["MaxLevel"] = np.int32(1 if refine_block is not None else 0)
        a["NumVariables"] = np.array([len(v) for _, v in dsets], dtype=np.int32)
        a["DatasetNames"] = np.array([n for n, _ in dsets])
        a["VariableNames"] = np.array([v for _, vs in dsets for v in vs])
        f["Levels"] = np.array([lev for lev, _ in blocks], dtype=np.int32)
        f["LogicalLocations"] = np.array([loc for _, loc in blocks], dtype=np.int64)
        for d in range(3):
            xf = []
            for lev, loc in blocks:
                # Level-1 faces: root faces of the parent block with midpoints inserted.
                root = loc[d] >> lev
                parent = faces[d][root * mb[d] : (root + 1) * mb[d] + 1]
                if lev:
                    fine = np.empty(2 * mb[d] + 1)
                    fine[0::2] = parent
                    fine[1::2] = 0.5 * (parent[1:] + parent[:-1])
                    half = loc[d] & 1
                    parent = fine[half * mb[d] : (half + 1) * mb[d] + 1]
                xf.append(parent)
            xf = np.array(xf, dtype=np.float32)
            f[f"x{d + 1}f"] = xf
            f[f"x{d + 1}v"] = (0.5 * (xf[:, 1:] + xf[:, :-1])).astype(np.float32)
        for name, vs in dsets:
            arr = np.zeros((len(vs), nmb, mb[2], mb[1], mb[0]), dtype=np.float32)
            for i, v in enumerate(vs):
                arr[i] = values.get(v.decode(), 0.0)
            f[name.decode()] = arr
    return nmb * mb[0] * mb[1] * mb[2]
