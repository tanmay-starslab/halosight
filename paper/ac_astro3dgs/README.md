# HaloSight *Astronomy and Computing* (`elsarticle`) Manuscript

This directory contains the Elsevier `elsarticle` manuscript draft for **HaloSight** (v0.8.2), focusing on:

1. **Training-Free Moment-Conserving Hierarchical Astro-3DGS** (`crates/cgs-core/src/gaussian_splat.rs`): exact `f64` 0th/1st/2nd moment conservation via the parallel-axis theorem, $3\times 3$ Jacobi eigendecomposition, analytic EWA 3D-to-2D projection (Zwicker et al. 2001), optically thin additive and front-to-back Beer-Lambert radiative transfer, and `CGSSPLT1` importance-sorted prefix-streamable binary packs rendered via WebGPU compute EWA (`portals/shared/js/gaussianSplatWebGPU.js`) with automatic WebGL2 instanced fallback (`portals/shared/js/gaussianSplatRenderer.js`).
2. **Progressive Multi-Scale Volume Exploration** (`crates/cgs-core/src/packfile.rs`): 3-tier `CGSPACK1` progressive volume refinement (`<1 ms` analytic prior $\to 64^3$ bundled preview $\to 256^3$ local SSD bricks).
3. **Strict Scientific Boundary**: Astro-3DGS is 100% training-free and strictly scoped to real-time 3D and 2D rendering only; all 1D QSO synthetic absorption spectroscopy remains 100% on native simulation particles and Voronoi cells.

## Files

- `manuscript.tex` — Elsevier `elsarticle` (`preprint,12pt,authoryear`) LaTeX source referencing `figures/fig1_moment_conservation_lod.pdf`, `figures/fig2_psnr_vs_prefix_budget.pdf`, `figures/fig3_build_and_render_scaling.pdf`, and `figures/table1_benchmarks.tex`.
- `references.bib` — BibTeX bibliography. `scripts/check_bib_dois.py` checks every DOI against its registry record (title and first author); the stored records in `paper/bib_doi_manifest.json` are enforced offline by `scripts/tests/test_bib_doi_manifest.py`.
- `README.md` — Build and benchmark/figure reproduction instructions (this file).
- `figures/` *(generated, not committed)* — Publication-grade Okabe-Ito vector `.pdf`, 300 DPI `.png`, and `table1_benchmarks.tex` artifacts produced by `scripts/generate_ac_paper_figures.py`.

## Reproducing All Manuscript Figures and Benchmark Tables

Run all commands from the repository root.

### 1. One-Command Reproduction of All Figures & `table1_benchmarks.tex`

**Full paper-scale sweep** ($N \in \{10^4, 3\times 10^4, 10^5\}$, $128\times 128$ EWA projection, seed 42) emitting `paper/ac_astro3dgs/figures/fig1_moment_conservation_lod.{pdf,png}`, `fig2_psnr_vs_prefix_budget.{pdf,png}` (*Independent Octree LOD 2D Fidelity* & `CGSSPLT1` payload footprint), `fig3_build_and_render_scaling.{pdf,png}`, and `table1_benchmarks.tex` (`\label{tab:astro3dgs_benchmarks}`):

```bash
python3 scripts/benchmark_astro_3dgs.py \
  --counts 10000 30000 100000 --ratios 1 4 16 64 --seed 42 --grid-size 128 --fov-kpc 70.0 \
  --json-out paper/ac_astro3dgs/astro3dgs_bench.json \
  --md-out paper/ac_astro3dgs/astro3dgs_bench.md && \
python3 scripts/generate_ac_paper_figures.py \
  --bench-json paper/ac_astro3dgs/astro3dgs_bench.json \
  --out-dir paper/ac_astro3dgs/figures
```

**Quick synthetic 1-command smoke reproduction** ($N \in \{2\text{k}, 5\text{k}, 10\text{k}\}$, $64\times 64$ grid, no pre-computed JSON required — writes to a separate temporary directory so it does not overwrite the full paper-scale artifacts in `paper/ac_astro3dgs/figures/`):

```bash
python3 scripts/generate_ac_paper_figures.py --out-dir /tmp/halosight_ac_smoke_figures
```

To run the same benchmark and figure generator on a local FIRE-2/GIZMO, IllustrisTNG/Arepo, or EAGLE/SIMBA HDF5 snapshot into a separate output directory (requires `h5py`):

```bash
python3 scripts/benchmark_astro_3dgs.py \
  --hdf5 /path/to/snap_600.hdf5 \
  --ratios 1 4 16 64 \
  --center \
  --json-out /tmp/halosight_ac_hdf5_bench.json && \
python3 scripts/generate_ac_paper_figures.py \
  --bench-json /tmp/halosight_ac_hdf5_bench.json \
  --out-dir /tmp/halosight_ac_hdf5_figures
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

First generate `paper/ac_astro3dgs/figures/` using the **full paper-scale sweep** command above (not the quick smoke run), then compile with a LaTeX distribution providing `elsarticle` (`texlive-publishers` / TeX Live) and `bibtex`:

```bash
cd paper/ac_astro3dgs
pdflatex -interaction=nonstopmode manuscript.tex
bibtex manuscript
pdflatex -interaction=nonstopmode manuscript.tex
pdflatex -interaction=nonstopmode manuscript.tex
```
