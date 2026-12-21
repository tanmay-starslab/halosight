"""Time temet's sphMap on the lattice used by `bench_maps_vs_temet` in cgs-core (maps.rs).

    python scripts/bench_maps_vs_temet.py [threads]

Needs `pip install temet numpy`. Same 60x60x56 lattice (201,600 cells) in a +-50 kpc box,
support radius 3 dx, projected along z, mass-weighted mean of a constant (colDens=False).
"""

from __future__ import annotations

import argparse
import math
import sys
import time
from typing import Any, Callable, Sequence

DEFAULT_THREADS = 4
DEFAULT_NX = 60
DEFAULT_NZ = 56
DEFAULT_HALF = 50.0
DEFAULT_SIZES = (512, 1024, 2048)


def _positive_int(raw: str) -> int:
    try:
        value = int(raw)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"threads must be a positive integer, got {raw!r}") from exc
    if value < 1:
        raise argparse.ArgumentTypeError(f"threads must be >= 1, got {value}")
    return value


def _validate_positive_int(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be a positive integer, got {value!r}")
    return value


def build_lattice(nx: int = DEFAULT_NX, nz: int = DEFAULT_NZ, half: float = DEFAULT_HALF) -> tuple[Any, Any, Any, Any, float]:
    """Construct the (pos, hsml, w, q, dx) float32 lattice arrays matching cgs-core."""
    nx = _validate_positive_int(nx, "nx")
    nz = _validate_positive_int(nz, "nz")
    if isinstance(half, bool) or not isinstance(half, (int, float)) or not math.isfinite(float(half)) or float(half) <= 0.0:
        raise ValueError(f"half must be a finite positive number, got {half!r}")
    half_f = float(half)

    import numpy as np

    dx = 2.0 * half_f / nx

    def _centers(n: int) -> Any:
        return (np.arange(n) + 0.5) * (2.0 * half_f / n) - half_f

    x, y, z = np.meshgrid(_centers(nx), _centers(nx), _centers(nz), indexing="ij")
    pos = np.stack([x.ravel(), y.ravel(), z.ravel()], 1).astype(np.float32)
    hsml = np.full(len(pos), 3.0 * dx, np.float32)
    w = np.ones(len(pos), np.float32)
    q = np.full(len(pos), 1.0e5, np.float32)
    return pos, hsml, w, q, dx


def run_benchmark(
    threads: int = DEFAULT_THREADS,
    sizes: Sequence[int] = DEFAULT_SIZES,
    nx: int = DEFAULT_NX,
    nz: int = DEFAULT_NZ,
    half: float = DEFAULT_HALF,
    sph_map_fn: Callable[..., Any] | None = None,
) -> list[dict[str, Any]]:
    """Run weighted and maxip sphMap timings across `sizes` and return timing records."""
    threads = _validate_positive_int(threads, "threads")
    if not sizes:
        raise ValueError("sizes must be non-empty")
    validated_sizes = [_validate_positive_int(s, "size") for s in sizes]

    if sph_map_fn is None:
        from temet.util.sphMap import sphMap

        sph_map_fn = sphMap

    pos, hsml, w, q, _dx = build_lattice(nx=nx, nz=nz, half=half)
    half_f = float(half)
    print("cells", len(pos), "threads", threads)
    records: list[dict[str, Any]] = []
    for n in validated_sizes:
        for name, kw in (("weighted", {}), ("maxip", {"maxIntProj": True})):
            t0 = time.time()
            sph_map_fn(
                pos,
                hsml,
                w,
                q,
                axes=[0, 1],
                boxSizeImg=[2.0 * half_f, 2.0 * half_f, 1e4],
                boxSizeSim=0.0,
                boxCen=[0.0, 0.0, 0.0],
                nPixels=[n, n],
                ndims=3,
                colDens=False,
                nThreads=threads,
                **kw,
            )
            elapsed = time.time() - t0
            print(f"BENCH temet {name} n={n}: {elapsed:.3f} s")
            records.append({"mode": name, "n": n, "cells": len(pos), "threads": threads, "elapsed_s": elapsed})
    return records


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "threads",
        nargs="?",
        type=_positive_int,
        default=DEFAULT_THREADS,
        help=f"Number of threads (default: {DEFAULT_THREADS})",
    )
    return ap.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        run_benchmark(threads=args.threads)
    except ImportError as exc:
        print(f"bench_maps_vs_temet: missing dependency ({exc}); install temet and numpy", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"bench_maps_vs_temet: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
