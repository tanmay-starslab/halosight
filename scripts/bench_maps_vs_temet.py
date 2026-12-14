"""Time temet's sphMap on the lattice used by `bench_maps_vs_temet` in cgs-core (maps.rs).

    python scripts/bench_maps_vs_temet.py [threads]

Needs `pip install temet numpy`. Same 60x60x56 lattice (201,600 cells) in a +-50 kpc box,
support radius 3 dx, projected along z, mass-weighted mean of a constant (colDens=False).
"""
import sys
import time

import numpy as np
from temet.util.sphMap import sphMap

threads = int(sys.argv[1]) if len(sys.argv) > 1 else 4
nx, nz, half = 60, 56, 50.0
dx = 2 * half / nx

def c(n):
    return (np.arange(n) + 0.5) * (2 * half / n) - half

x, y, z = np.meshgrid(c(nx), c(nx), c(nz), indexing="ij")
pos = np.stack([x.ravel(), y.ravel(), z.ravel()], 1).astype(np.float32)
hsml = np.full(len(pos), 3 * dx, np.float32)
w = np.ones(len(pos), np.float32)
q = np.full(len(pos), 1.0e5, np.float32)
print("cells", len(pos), "threads", threads)
for n in (512, 1024, 2048):
    for name, kw in (("weighted", {}), ("maxip", {"maxIntProj": True})):
        t = time.time()
        sphMap(pos, hsml, w, q, axes=[0, 1], boxSizeImg=[2 * half, 2 * half, 1e4], boxSizeSim=0.0,
               boxCen=[0.0, 0.0, 0.0], nPixels=[n, n], ndims=3, colDens=False, nThreads=threads, **kw)
        print(f"BENCH temet {name} n={n}: {time.time() - t:.3f} s")
