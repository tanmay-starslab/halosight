<p align="center">
  <img src="docs/media/halosight-icon.png" alt="HaloSight Prismatic Halo app icon" width="112" height="112">
</p>

<h1 align="center">HaloSight</h1>

<p align="center">
  <strong>Real-time 3D volumetric visualization, synthetic quasar absorption spectroscopy, and multiphase gas analysis for cosmological hydrodynamical simulations.</strong>
</p>

<p align="center">
  Written in Rust (<code>cgs-core</code>, <code>cgs-server</code>, <code>cgs-cli</code>), TypeScript/WebGL2 (<code>ui/</code>), and Tauri 2.0.
</p>

<p align="center">
  <em>Actively developed in the open — new physics modules, simulation adapters, and desktop releases ship regularly; feedback and pull requests are always welcome.</em>
</p>

<p align="center">
  <img src="docs/media/halosight-hero.gif" alt="HaloSight real-time WebGL2 FIRE-2 m12f high-speed 3D orbit and zoom film showing volumetric gas, dark dust lanes, resolved stars, linked CGM sightline spectra, and Dual-Engine astronomy toolkits" width="760">
</p>

<p align="center">
  <em>HaloSight real-time WebGL2 science film on FIRE-2 <code>m12f</code>: high-speed 3D orbit and zoom through multiphase volumetric gas, dark dust lanes, and resolved stars, linked to live CGM sightline absorption spectra and Dual-Engine astronomy toolkits.</em>
</p>

---

## Overview

HaloSight loads cosmological hydrodynamical simulations (IllustrisTNG/AREPO, FIRE-2/GIZMO, SWIFT/EAGLE, SIMBA, RAMSES, Enzo/FOGGIE, Tipsy, and FITS cubes) into a local Rust engine and links 3D volumetric rendering directly to synthetic absorption spectra, 2D projected field maps, and phase-space diagnostics.

- **Volumetric 3D & Pro Render Studio:** Interactive WebGL2/WebGPU raymarching over nested `256^3` grids alongside exact SALSA Voronoi ray-stepping through unstructured gas cells in `cgs-core`, paired with the **6-Tab Pro 3D Render Studio** (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`).
- **Multi-Ion Absorption Spectroscopy:** 16-ion UV/EUV/X-ray Voigt synthesis using FP64 Weideman quadrature, instrumental LSF convolution (e.g., HST/COS, Keck/HIRES, XRISM), component decomposition, apparent optical depth (AOD), and `Δv_90` kinematics.
- **2D Field Maps & Phase Analysis:** Projected column density, temperature, metallicity, pressure, entropy, and cooling-time maps with halo-centric `R_vir` framing, plus radial `N(b)` profiles and sightline `T-n_H` phase diagrams.
- **120 Labs Hub Tools & 46 Dual-Engine Astronomy Toolkits:** Unified access to **120 astrophysics tools** across 5 science categories, including **46 Dual-Engine Toolkits** pairing fast pure-Rust numerical kernels with optional local Python/CLI engines (`GalaPy`, `rbcodes`, `galax`, `halox`, `DSPS / Diffstar`, `Powderday / Firefly`, `grizli`, `msaexp`, `pyigm`, `PIANISTpy`, `Agama`, `linetools`, `RASCAS / COLT`, `SMART`, `VoigtFit`, `THOR`, `CLOUDY`, `Prospector`, `BAGPIPES`, `CIGALE`, `SKIRT`, `pPXF`, `RADEX`, `PyNeb`, `XSPEC`, and more).
- **Scripting, MCP & Reproducibility:** Live Python/Jupyter SDK (`cgs_client` with 46-toolkit helpers), 30-tool Model Context Protocol server (`scripts/cgs_mcp_server.py`), 28-subcommand headless CLI (`cgs`), `.ipynb` export, `.cgsproj.json` project bundles, IVOA VOTable/SAMP/TAP interop, and FITS/CSV/LaTeX exports.
- **Calm Graphite Design System & Workspace Modes:** Built on the **Calm Graphite** Dark (`#171717` / `#212121` / `#2a2a2a`) and **Warm-Neutral** Light (`#f9f9f9` / `#ffffff` / `#f4f4f4`) theme system (`T`) with a **7-Style live-switchable Icon System** (`Monochrome Integrated` default, plus `Liquid Crystal`, `Obsidian Titanium`, `Tactile 3D`, `Enamel Cloisonne`, `Spatial Frosted`, `Satin Vibrant`). Opens in full **Research Mode** for quantitative analysis; an optional simplified **Explorer Mode** (`Shift+E`) is available for classroom demos and outreach.

### Physics Scope and Assumptions

- **Ionization Tables:** Embedded CLOUDY c17.03 lookup tables assume steady-state collisional and photoionization equilibrium (CIE + PIE) under a spatially uniform Faucher-Giguère (2011) UV background with density self-shielding. Non-equilibrium ionization (NEI), local ionizing radiation from star clusters or AGN, and cosmic-ray ionization are not modeled in the default tables.
- **Line Emission:** 2D line surface brightness maps integrate optically thin volume emissivity; resonance-line radiative transfer (such as Lyα scattering) is not applied in the 2D projection integrator.
- **Benchmarks vs. Simulations:** Synthetic presets such as `demo-cgm` are explicitly labeled in the UI and CLI and kept separate from cosmological simulation cutouts. See [USEOFDATA.md](USEOFDATA.md) for simulation DOIs, atomic data references, and quantization bounds.

---

## Research Workspace

All screenshots below are un-retouched captures from Research Mode and adapt to GitHub Light and Dark themes.

### 3D Volumetric Halo and Linked 16-Ion Spectra

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/studio-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/studio-light.png">
  <img src="docs/readme/studio-dark.png" alt="HaloSight Research Mode showing the Atlas catalog sidebar, 3D WebGL2 TNG50-1 halo, and 16-ion absorption spectra grid (12-ion subset visible in viewport)" width="100%">
</picture>

*Split Research workspace: simulation Atlas (left), 3D volumetric gas density with active quasar sightline (center), and 16-ion synthetic absorption grid (showing 12 ions in the default viewport) with column density readouts and instrument LSF controls (right).*

### High-Resolution Ion Zoom and Voigt Component Decomposition

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/ion-zoom-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/ion-zoom-light.png">
  <img src="docs/readme/ion-zoom-dark.png" alt="Ion Zoom modal displaying CIV 1548 Voigt profile fit, 8 velocity components, normalized residuals, and component parameter table" width="100%" loading="lazy">
</picture>

*Per-ion inspection modal (`CIV 1548`): composite and individual Voigt components, `(O - C) / σ` residuals, `W_r`, `Δv_90`, saturated-line AOD lower limits, and direct LaTeX, PNG, CSV, FITS, and ASCII export.*

### 2D Projected Field Maps and Phase Diagnostics

<table>
<tr>
<td width="50%" valign="top">
<b>2D Field Maps (Projected Column Density &amp; Thermodynamics)</b><br><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/field-maps-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/field-maps-light.png">
  <img src="docs/readme/field-maps-dark.png" alt="2D Field Maps panel showing projected Hydrogen column density across 2.00 R_vir next to the 3D halo" width="100%" loading="lazy">
</picture>
<br><sub>Halo-centric 2D projections and slices with configurable weighting, viewing axis, <code>R_vir</code> field of view, and PNG/FITS export.</sub>
</td>
<td width="50%" valign="top">
<b>Radial Column Density &amp; Sightline T–n<sub>H</sub> Phase Locus</b><br><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/analysis-phase-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/analysis-phase-light.png">
  <img src="docs/readme/analysis-phase-dark.png" alt="Analysis panel showing radial log10 N(CIV) versus impact parameter b across 672 sightlines and sightline T-nH phase diagram with CLOUDY ionization contours" width="100%" loading="lazy">
</picture>
<br><sub>Click any sightline in the radial <code>N(b)</code> scatter plot to jump the 3D ray and spectra; inspect cell-level <code>T–n<sub>H</sub></code> loci against CLOUDY c17.03 ionization contours.</sub>
</td>
</tr>
</table>

---

## Quick Start

**Prerequisites:** Rust 1.85+ (`cargo`), Node.js 22+ (`npm`), and optionally Python 3 (`numpy`, `h5py` for native `.hdf5`/`.h5` simulation streaming).

```bash
# 1. Install frontend dependencies and build release binaries + UI bundle
make setup

# 2. Launch the local workstation server on http://127.0.0.1:8790 (preloads demo-cgm)
make dev

# 3. Run full local verification (cargo clippy, cargo test, tsc + Vite build)
make check

#    Run frontend unit tests separately:
#    cd ui && npm test
```

### Headless CLI (`cgs`)

```bash
# Cast a 3D SALSA Voronoi sightline and emit an ApJ-formatted LaTeX table
./target/release/cgs raycast \
  --snapshot demo-cgm \
  --origin 25,0,-200 --direction 0,0,1 --length 400 \
  --latex

# Run Dual-Engine Astronomy Toolkits directly from the CLI (16 toolkit subcommands)
./target/release/cgs galapy --preset highz_dsfg --json
./target/release/cgs rbcodes --preset cos_ovi_cgm --json
./target/release/cgs dsps --preset mw_starforming_z0 --json
```

See [docs/API.md](docs/API.md) for all 28 `cgs` subcommands, 96 `/api/toolkits/*` Dual-Engine HTTP endpoints, 84-method Python SDK, and 30-tool MCP server, and [Makefile](Makefile) for `make test`, `make qa`, `make bench`, and `make desktop`.

---

## Capabilities and Supported Data

| Area | Details |
| :--- | :--- |
| **Simulation Formats** | IllustrisTNG / AREPO, FIRE-2 / GIZMO, SWIFT / EAGLE, SIMBA, RAMSES, Enzo / FOGGIE, Tipsy / ChaNGa, multi-file `snapdir_*` HDF5, Astropy ECSV, and 2D/3D/4D FITS cubes. |
| **Core Rust Engine (`cgs-core`)** | 136 public scientific modules: exact Voronoi ray-stepping, Morton Z-order flat BVH multi-sightline queries, FP64 Weideman Voigt profiles, CLOUDY c17.03 ionization and emissivity tables, on-demand `N^3` voxelizer, and Arrow IPC streaming. |
| **Spectroscopy & Analysis** | 16-ion absorption grids, Ion Zoom Voigt fitting, blind line finding, Bayesian CLOUDY photoionization MCMC, radial/azimuthal profiles, covering fractions, and linked 3D/2D brushing. |
| **120 Labs Hub Tools & 46 Dual-Engine Toolkits** | 120 categorized astrophysics tools across 5 science domains and 46/46 Dual-Engine Toolkits (`/api/toolkits/<slug>/{status,run}`), pairing pure-Rust kernels with optional local Python/CLI engines across SED synthesis, CGM spectroscopy, galactic dynamics, MCRT, lensing, cosmology, and compact objects. |
| **3D Render Studio & Visual System** | 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), Calm Graphite Dark / Warm-Neutral Light themes, quiet borderless chrome, and 7-Style live-switchable Icon System (`Monochrome Integrated` default, `Liquid Crystal`, `Obsidian Titanium`, `Tactile 3D`, `Enamel Cloisonne`, `Spatial Frosted`, `Satin Vibrant`). |
| **Remote Compute, SDK & MCP Interop** | Remote SSH / HPC tunnel routing (Slurm/PBS/LSF), IllustrisTNG API search builder, Live Python/Jupyter SDK (`cgs_client`), 30-tool MCP server (`scripts/cgs_mcp_server.py`), IVOA VOTable 1.4, SAMP 1.3 (TOPCAT/Aladin/DS9), and live IVOA TAP/ADQL queries. |

---

## Architecture

HaloSight separates pure-Rust astrophysical kernels (`cgs-core`, zero compile-time `libhdf5-dev` dependency) from the Tokio/Axum HTTP + WebSocket workstation server (`cgs-server`) and the lazy code-split TypeScript + WebGL2 frontend (`ui/`), with off-thread WebWorker binary volume decoding. See [ARCHITECTURE.md](ARCHITECTURE.md) for system invariants (C1–C6), binary wire formats (`CGS1`, `CGS3`, `TNGS`), and ADRs.

<img src="assets/diagrams/architecture.svg" alt="HaloSight four-tier architecture diagram" width="900">

<details>
<summary><b>Radiative-Transfer Physics Pipeline</b></summary>

<br>

<img src="assets/diagrams/physics-pipeline.svg" alt="Six-stage radiative-transfer pipeline from snapshot to Voigt kinematics" width="900">

</details>

---

## Measured Performance

Release builds (`cargo build --release --workspace`) measured against `cgs-server` endpoints and local simulation cutouts ([paper/paper.md](paper/paper.md) documents the workstation timing measurements, `make bench` reproduces local raycast and voxelizer timings, and [paper/benchmark_summary.md](paper/benchmark_summary.md) covers the 10 automated physics-accuracy verification benchmarks):

| Operation | Dataset / Scope | Measured Result |
| :--- | :--- | ---: |
| **Adaptive SVO Ray Traversal** (`POST /api/svo/benchmark`) | Empty-space skipping sparse brick octree vs. dense grid | `203x` speedup |
| **BVH Multi-Sightline Ray Query** | 64 parallel sightlines across Rayon threads | `10.89x` speedup (`205 Mcells/s`) |
| **SALSA Voronoi Ray Cast** (`POST /api/ray/cast`) | 2,028,706-cell TNG50-1 HDF5 cutout (`512` samples) | `1.01 ms` |
| **16-Ion FP64 Weideman Voigt Synthesis** | 2,028,706-cell TNG50-1 cutout (`501` velocity pixels) | `58.06 ms` |
| **Local SSD Cache Hit** (`X-CGS-Cache: HIT`) | Repeat cube and sightline fetches | `< 1 ms` |
| **Simulation Header Inspect** (`POST /api/simulation/inspect`) | Multi-file FIRE-2 snapdir, FITS 3D cube, 31 GB SIMBA | `2–75 ms` |
| **On-Demand `N^3` Voxelizer** (`Pth`, `K`, `EM`, `tcool`, `Mach`, `SB`) | `demo-cgm` `128^3` / TNG50 2.03M `128^3` | `103–127 ms` / `477–679 ms` |

---

## Desktop Releases

Standalone desktop installers bundle `cgs-core`, the embedded `cgs-server`, and the WebGL2 UI with no Rust or Python toolchain required. Download from [GitHub Releases](https://github.com/tanmay-starslab/halosight/releases).

| Platform | Architecture | Installer Format |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon (`aarch64`) / Intel (`x86_64`) | `.dmg` |
| **Windows** | 64-bit (`x86_64`) | `.msi`, `-setup.exe` |
| **Linux** | 64-bit (`x86_64`) | `.AppImage`, `.deb`, `.rpm` |

> **macOS First Launch:** Release `.dmg` builds are ad-hoc signed rather than Apple-notarized. After moving **HaloSight.app** to `/Applications`, run once in Terminal:
> ```bash
> xattr -cr "/Applications/HaloSight.app"
> ```

---

## Documentation

| Document | Scope |
| :--- | :--- |
| [docs/README.md](docs/README.md) | Documentation index |
| [docs/GUIDE.md](docs/GUIDE.md) | User guide, Research and Explorer workflows, keyboard shortcuts |
| [docs/API.md](docs/API.md) | REST HTTP and WebSocket (`/ws/telemetry`, `/ws/live`) API reference |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System invariants, crate/UI layout, wire contracts, and ADRs |
| [USEOFDATA.md](USEOFDATA.md) | Simulation DOIs, CLOUDY c17.03 provenance, and physical limits |
| [paper/paper.md](paper/paper.md) | JOSS manuscript draft and verification benchmarks ([summary](paper/benchmark_summary.md)) |
| [docs/QA.md](docs/QA.md) | Automated Playwright visual regression and cache QA harness |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | macOS Gatekeeper, HDF5 bridge, WebGL2, and port troubleshooting |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Developer workflow and repository invariants |

---

## Citation and License

If HaloSight contributes to your research, please cite [CITATION.cff](CITATION.cff) alongside the simulation suites and CLOUDY tables documented in [USEOFDATA.md](USEOFDATA.md):

```bibtex
@software{Singh2026HaloSight,
  author       = {Singh, Tanmay},
  title        = {{HaloSight: Real-Time Multiphase Astrophysics Engine and Native Workstation}},
  year         = {2026},
  version      = {0.6.0},
  institution  = {Arizona State University (StarsLab)},
  url          = {https://github.com/tanmay-starslab/halosight},
  license      = {MIT}
}
```

MIT License (`Copyright (c) 2026 Tanmay Singh (StarsLab)`). See [LICENSE](LICENSE).
