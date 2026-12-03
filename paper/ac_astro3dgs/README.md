# HaloSight *Astronomy and Computing* (`elsarticle`) Manuscript

This directory contains the Elsevier `elsarticle` manuscript draft for **HaloSight** (v0.8.0), focusing on:

1. **Training-Free Moment-Conserving Hierarchical Astro-3DGS** (`crates/cgs-core/src/gaussian_splat.rs`): exact `f64` 0th/1st/2nd moment conservation via the parallel-axis theorem, $3\times 3$ Jacobi eigendecomposition, analytic EWA 3D-to-2D projection (Zwicker et al. 2001), optically thin additive and front-to-back Beer-Lambert radiative transfer, and `CGSSPLT1` importance-sorted prefix-streamable binary packs rendered via WebGPU compute EWA (`portals/shared/js/gaussianSplatWebGPU.js`) with automatic WebGL2 instanced fallback (`portals/shared/js/gaussianSplatRenderer.js`).
2. **Progressive Multi-Scale Volume Exploration** (`crates/cgs-core/src/packfile.rs`): 3-tier `CGSPACK1` progressive volume refinement (`<1 ms` analytic prior $\to 64^3$ bundled preview $\to 256^3$ local SSD bricks).
3. **Strict Scientific Boundary**: Astro-3DGS is 100% training-free and strictly scoped to real-time 3D and 2D rendering only; all 1D QSO synthetic absorption spectroscopy remains 100% on native simulation particles and Voronoi cells.

## Files

- `manuscript.tex` — Elsevier `elsarticle` (`preprint,12pt,authoryear`) LaTeX source.
- `references.bib` — Verified BibTeX bibliography (all DOIs cross-checked against `paper/paper.bib` and primary publisher records).
- `README.md` — Build and benchmark reproduction instructions (this file).

## Reproducing All Benchmark Tables

Run all commands from the repository root.

### 1. Table 2: Astro-3DGS Hierarchical LOD, Moment Conservation, 2D PSNR, Memory, and Build Latency

```bash
python3 scripts/benchmark_astro_3dgs.py \
  --counts 10000 30000 100000 \
  --ratios 1 4 16 64 \
  --seed 42 \
  --grid-size 128 \
  --fov-kpc 70.0
```

To also emit machine-readable JSON and Markdown outputs:

```bash
python3 scripts/benchmark_astro_3dgs.py \
  --counts 10000 30000 100000 \
  --ratios 1 4 16 64 \
  --json-out paper/ac_astro3dgs/astro3dgs_bench.json \
  --md-out paper/ac_astro3dgs/astro3dgs_bench.md
```

To run the same benchmark on a local FIRE-2/GIZMO, IllustrisTNG/Arepo, or EAGLE/SIMBA HDF5 snapshot (requires `h5py`):

```bash
python3 scripts/benchmark_astro_3dgs.py \
  --hdf5 /path/to/snap_600.hdf5 \
  --ratios 1 4 16 64 \
  --center
```

### 2. Core Physics Verification Suite (`paper_benchmarks.rs`)

```bash
python3 scripts/reproduce_paper_benchmarks.py
```

This runs the 10 deterministic Rust numerical verification tests in `crates/cgs-core/tests/paper_benchmarks.rs`, validates `CITATION.cff`, and writes `paper/benchmark_summary.{json,md}`.

### 3. `CGSPACK1` Offline Preview Pack Build & Integrity Verification

```bash
python3 scripts/build_offline_preview_pack.py \
  --synthetic 4 \
  --output /tmp/halosight_preview.cgs-pack

python3 scripts/build_offline_preview_pack.py \
  --verify /tmp/halosight_preview.cgs-pack
```

### 4. Rust Astro-3DGS & Packfile Unit Tests

```bash
cargo test -p cgs-core gaussian_splat
cargo test -p cgs-core packfile
```

## Compiling the Manuscript PDF

Requires a LaTeX distribution with `elsarticle` (`texlive-publishers` / TeX Live) and `bibtex`:

```bash
cd paper/ac_astro3dgs
pdflatex -interaction=nonstopmode manuscript.tex
bibtex manuscript
pdflatex -interaction=nonstopmode manuscript.tex
pdflatex -interaction=nonstopmode manuscript.tex
```
