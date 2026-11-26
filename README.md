<div align="center">

<img src="assets/brand/logo-lockup.svg" alt="Cosmic Gas Studio — Multiphase Astrophysics Engine" width="520">

<br>

<img src="assets/brand/badges.svg" alt="Pure Rust cgs-core | WebGL2 and Tauri 2.0 | 901 Real Objects | 16-Ion CLOUDY and Voigt | MIT License" width="760">

<br>

<a href="#overview">Overview</a> | <a href="#gallery">Gallery</a> | <a href="#desktop-releases">Download</a> | <a href="#capabilities">Capabilities</a> | <a href="#architecture">Architecture</a> | <a href="#benchmarks">Benchmarks</a> | <a href="#quick-start">Quick Start</a> | <a href="docs/README.md">Docs</a>

</div>

<br>

<img src="assets/brand/hero.svg" alt="Cosmic Gas Studio schematic: 3D multiphase galactic gas halo pierced by a quasar sightline linked to 16-ion FP64 Voigt absorption profiles." width="100%">

> **Physics Contract.** Every 3D volume, sightline column density, Voigt profile, lensing map, nebular emission line, and dust SED in Cosmic Gas Studio derives directly from hosted simulation cubes or local snapshot cells via exact SALSA Voronoi ray-stepping, CLOUDY c17.03 / c23.01 lookup tables, and FP64 Weideman Voigt quadrature — synthetic benchmark presets are always labeled explicitly and never presented as cosmological runs.

---

## Overview

**Cosmic Gas Studio** is a pure-Rust astrophysical compute engine (`cgs-core`), Tokio/Axum HTTP+WebSocket workstation server (`cgs-server`), headless CLI (`cgs-cli`), and 256³ WebGL2/WebGPU + Tauri 2.0 desktop application (`ui/`, `src-tauri/`) for interactive 3D volumetric exploration, 16-ion absorption-line spectroscopy, and **18 specialized astrophysics labs** across **four cosmic scales**: **ISM**, **CGM**, **ICM**, and **IGM**.

Whether inspecting a 31 AU molecular filament, casting a quasar sightline through a 2M-cell IllustrisTNG halo, connecting to a remote Slurm/PBS/LSF HPC cluster, comparing TNG50-1 against FIRE-2 and SIMBA-100, or probing a 303 Mpc cosmological volume, Cosmic Gas Studio links 3D raymarching, Jdaviz/Specviz LM Voigt fitting, JWST/ALMA BPT &amp; Dust SEDs, CARTA/DS9 2D inspection, GlueViz linked brushing, gravitational lensing, and IVOA VOTable/SAMP interoperability into one responsive workstation. All first-party code is **MIT-licensed** (`Copyright (c) 2026 Tanmay Singh (StarsLab)`).

**4 Cosmic Scales (31 AU to 303 Mpc) | 901 Real Simulated Objects | 18 Flagship Labs | 16 UV/EUV/X-Ray Ions | CLOUDY c17.03 &amp; c23.01 | IVOA VOTable 1.4 &amp; SAMP 1.3**

### Three Steps to Your First Sightline

| | Step | What Happens |
| :---: | :--- | :--- |
| <img src="assets/icons/galaxy.svg" alt="Select Object" width="24"> | **1. Pick an Object or Drop a Snapshot** | Browse 901 real simulated objects (`ISM`, `CGM`, `ICM`, `IGM`) in the Object Rail (`[`) or open any local HDF5, multi-file snapdir, FITS 3D cube, or NPZ volume. |
| <img src="assets/icons/voronoi.svg" alt="Aim Sightline" width="24"> | **2. Aim a 3D Quasar Sightline** | `Shift+Click` anywhere on the WebGL2 gas halo (or drag an ROI marquee with `B`) to step exact Voronoi bisectors and stream real or on-the-fly spectra. |
| <img src="assets/icons/spectrum.svg" alt="Measure Kinematics" width="24"> | **3. Brush, Measure & Export** | Hover any velocity channel or $T$–$n_{\mathrm{H}}$ parcel to highlight it in 3D, drag velocity calipers for $W_r$, $\Delta v_{90}$, and $\log_{10} N_{\mathrm{AOD}}$, and export LaTeX tables or 2x Retina figures. |

---

## Gallery

Real captures of the shipped Cosmic Gas Studio workstation across Obsidian Dark and Alabaster Light themes.

<table>
<tr>
<td align="center" width="33%">
<b>Obsidian Dark Workstation</b><br>
<img src="docs/readme/studio-dark.png" alt="Cosmic Gas Studio Obsidian Dark split 3D and 16-ion spectra view" width="320" loading="lazy"><br>
<sub>Split 3D WebGL2 raymarcher and 16-ion Voigt spectra.</sub>
</td>
<td align="center" width="33%">
<b>CLOUDY c17.03 Phase &amp; Radial</b><br>
<img src="docs/readme/analysis-cloudy-phase.png" alt="Radial column density profile and T-nH phase diagram with exact CLOUDY c17.03 contours" width="320" loading="lazy"><br>
<sub>Radial N(b) envelopes and exact CLOUDY f_ion contours.</sub>
</td>
<td align="center" width="33%">
<b>3D ROI Probe &amp; 16-Ion Bundle</b><br>
<img src="docs/readme/thor-roi-bundle.png" alt="Interactive 3D ROI marquee probe showing 3D cell histograms and n x n 16-ion sightline bundles" width="320" loading="lazy"><br>
<sub>3D cell histograms and parallel n x n sightline bundles.</sub>
</td>
</tr>
</table>

<details>
<summary><b>More real views (Alabaster Light, Command Palette, 5-Case Spectrum Explainer)</b></summary>

<br>

<table>
<tr>
<td align="center" width="33%">
<b>Alabaster Light Theme</b><br>
<img src="docs/readme/studio-light.png" alt="Cosmic Gas Studio Alabaster Light theme" width="320" loading="lazy">
</td>
<td align="center" width="33%">
<b>Command Palette (Cmd+K)</b><br>
<img src="docs/readme/studio-command-palette.png" alt="Fuzzy Command Palette across 901 objects, fields, and actions" width="320" loading="lazy">
</td>
<td align="center" width="33%">
<b>5-Case Spectrum Explainer</b><br>
<img src="docs/readme/spectrum-explainer.png" alt="5-case interactive radiative-transfer spectrum explainer" width="320" loading="lazy">
</td>
</tr>
</table>

</details>

---

## Desktop Releases

Standalone native desktop installers bundle the pure-Rust `cgs-core` engine, embedded `cgs-server` with local SSD Hugging Face caching, the unified WebGL2 3D + Spectra UI, and all 901 catalog entries — no Rust or Python toolchain required. Download the latest release from [GitHub Releases](https://github.com/tanmay-starslab/cosmic-gas-studio/releases) or use `File -> Check for Updates...` in-app.

| Platform | Architecture | Installer Format |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon (`aarch64` — M1/M2/M3/M4) | `.dmg` |
| **macOS** | Intel (`x86_64`) | `.dmg` |
| **Windows** | 64-bit (`x86_64`) | `.msi` & NSIS `-setup.exe` |
| **Linux** | 64-bit (`x86_64`) | `.AppImage`, `.deb` & `.rpm` |

> **macOS First Launch:** Release `.dmg` builds are currently ad-hoc signed rather than Apple-notarized. After dragging **Cosmic Gas Studio.app** into `/Applications`, run once in Terminal:
> ```bash
> xattr -cr "/Applications/Cosmic Gas Studio.app"
> ```

---

## Capabilities

Cosmic Gas Studio organizes **18 flagship astrophysics labs** under 5 crisp categories in the top **`Labs`** menu (`Spectroscopy & Fitting`, `ISM, Disks & Multi-Messenger`, `Dynamics, Clusters & Lensing`, `Comparison, Brushing & Movies`, and `Workflow, Compute & Interop`):

| | Capability | Technical Details |
| :---: | :--- | :--- |
| <img src="assets/icons/voronoi.svg" alt="" width="24"> | **256³ WebGL2/WebGPU 5-Level 3D &amp; 16-NN Stars** | 5-level nested (`L0–L4`) `256³` volumetric raymarcher with proportional LOD zoom, adaptive 16-NN `PartType4` `StellarHsml` rendering + Lupton `asinh` stars &amp; 5 dust laws, 5 transfer functions (THOR phases, Nelson+16 shells, 2D gradient clouds), depth-slab clipping, Orthographic/Perspective camera, and native Voronoi super-resolution / adaptive clipmap. |
| <img src="assets/icons/simulation.svg" alt="" width="24"> | **Open Simulation, Remote HPC &amp; TNG Search** | Load single HDF5 files, multi-file `snapdir_*` directories, shard-0 auto-stitched runs (AREPO/TNG, GIZMO/FIRE-2, SIMBA, EAGLE, SWIFT, Auriga, Enzo/FOGGIE, Athena++), pure-Rust FITS 2D/3D/4D cubes, NPZ, and `.cgs-snap`. Connect directly to **Remote SSH &amp; HPC Clusters** (Slurm / PBS / LSF) or query the **IllustrisTNG 39-Field Multi-Category Search Builder** with SubLink merger trees. |
| <img src="assets/icons/spectrum.svg" alt="" width="24"> | **Jdaviz/Specviz LM Voigt, AOD &amp; 16-Ion Spectra** | Exact 40-term FP64 Weideman (1994) Voigt synthesis across `HI 1216` through `FeXVII 15.01`, damped Levenberg-Marquardt multi-component &amp; joint-multiplet Voigt fitting with covariance errors and AIC/BIC, Apparent Optical Depth (AOD) profiles, continuum normalization, aligned Velocity Stack, `Shift+Drag` calipers, Voigt Curve of Growth, and 1-click ApJ LaTeX tables. |
| <img src="assets/icons/cloudy.svg" alt="" width="24"> | **JWST/ALMA Nebular &amp; SED, Disk/ISM &amp; Radio** | Resolved BPT/WHAN emission diagnostics (`Kewley+01`, `Kauffmann+03`, `Schawinski+07`), PP04/Marino+13/R23 metallicity gradients, Draine &amp; Li+07 energy-balanced UV–mm Dust SEDs with JWST/ALMA filters, Disk Kinematics &amp; HI–H₂ (`BR06`/`K13`/`GK11` + Kennicutt-Schmidt), Radio Synchrotron &amp; HI 21 cm (BTFR/SPARC), and X-Ray Microcalorimeter (`XRISM`/`Athena`/`LEM`) + CLOUDY c17.03 / c23.01 LUTs. |
| <img src="assets/icons/galaxy.svg" alt="" width="24"> | **Lensing, Phase-Space, Shocks &amp; Cosmic Web** | 2D FFT weak/strong **Gravitational Lensing** ($\Sigma \to \kappa, \gamma, \Delta\Sigma(R)$ + mock arcs) &amp; NFW escape-caustic / Rhee+17 **Phase-Space Infall**, 3D Mach Shocks, Ram-Pressure Stripping &amp; X-Ray Cavities, Optical Morphology (`Gini/M20`, `CAS`, Sérsic) &amp; T-Web Cosmic Web, plus SubLink Merger Tree History. |
| <img src="assets/icons/compare.svg" alt="" width="24"> | **Multi-Sim Compare, CARTA/DS9, GlueViz &amp; Movies** | Virial- or kpc-matched **Multi-Sim Comparison Studio** (residual maps, phase-space JSD, ion covering fractions), **CARTA/DS9 2D Inspector** (regions, PV slices, WCS, `.reg` I/O), **GlueViz Linked Brushing &amp; Lasso** (composable cross-view subsets + 3D mask volumes), 3D ROI `n×n` bundles, Time-Series &amp; Subbox Movie Studio, and `/ws/live` Python JSON-RPC 2.0. |
| <img src="assets/icons/chat.svg" alt="" width="24"> | **VO Interop, Publication Math, Settings &amp; Ask AI** | **IVOA VOTable 1.4**, **SAMP 1.3** hub broadcast (TOPCAT/Aladin/DS9), fingerprinted **`.cgs.json` Session Bundles**, **Auto-BibTeX** citation generator, Publication Figure Composer, **Publication Math Typography** (`STIX Two Math`), **Studio Settings (`⌘,`)**, Universal Tooltips, and context-aware **Ask Cosmic Gas Studio** (`A`) + 5-Case Spectrum Explainer. |

---

## Architecture

Cosmic Gas Studio separates pure-Rust astrophysical kernels (`cgs-core`, zero compile-time `libhdf5-dev` dependency) from the Tokio/Axum workstation server (`cgs-server`) and the zero-framework TypeScript + WebGL2 shell (`ui/`). See [ARCHITECTURE.md](ARCHITECTURE.md) for invariants, binary contracts (`CGS1`, `TNGS`, `cloudy_ions_16.bin`, `.cgs-idx`), and ADRs.

<div align="center">
<img src="assets/diagrams/architecture.svg" alt="Cosmic Gas Studio four-tier architecture diagram" width="960">
<br><sub>Source: <code>assets/diagrams/architecture.mmd</code></sub>
</div>

### Radiative-Transfer Physics Pipeline

<div align="center">
<img src="assets/diagrams/physics-pipeline.svg" alt="Six-stage radiative-transfer pipeline from snapshot to Voigt kinematics" width="960">
<br><sub>Source: <code>assets/diagrams/physics-pipeline.mmd</code> | Linked brushing architecture: <code>assets/diagrams/brushing-bridge.svg</code></sub>
</div>

---

## Benchmarks

Measured on release builds (`cargo build --release --workspace`, LTO `thin`, 8 CPU cores) against live `cgs-server` endpoints and real simulation datasets:

| Operation | Dataset / Scope | Measured Latency |
| :--- | :--- | ---: |
| **SSD HF Cache Proxy Hit** (`X-CGS-Cache: HIT`) | Repeat cube &amp; TNGS sightline fetches | **`< 1 ms`** |
| **Cached Server Telemetry** (`GET /api/telemetry`) | 10 s TTL-cached RSS, disk cache &amp; perf counters | **`0.19 ms`** |
| **Simulation Header Inspect** (`POST /api/simulation/inspect`) | Multi-file FIRE-2 snapdir, FITS 3D cube, 31 GB SIMBA | **`2–75 ms`** |
| **Native Voronoi Super-Res Preview** | Live multi-resolution unstructured gas cell render | **`33.5 ms`** |
| **SALSA Voronoi Ray Cast** (`POST /api/ray/cast`) | 2,028,706-cell TNG50-1 HDF5 cutout (`512` samples) | **`1.01 ms`** |
| **16-Ion FP64 Weideman Voigt Synthesis** | 2,028,706-cell TNG50-1 cutout (`501` vel. pixels) | **`58.06 ms`** |
| **KD-Tree Build** (`kiddo` 3D index) | 100k `demo-cgm` / 2.03M TNG50-1 cutout | **`32.5 ms` / `637.2 ms`** |
| **On-Demand $N^3$ TEMET Voxelizer** (`Pth`, `K`, `EM`, `tcool`, `Mach`, `SB`) | `demo-cgm` $128^3$ / TNG50 2.03M $128^3$ | **`103–127 ms` / `477–679 ms`** |

---

## Quick Start

**Prerequisites:** Rust 1.85+ (`cargo`), Node.js 22+ (`npm`), and optionally Python 3 (`numpy`, `h5py` for native `.hdf5`/`.h5` bridge; `playwright` for QA).

```bash
# 1. Install frontend deps & build release binaries + UI bundle
make setup

# 2. Launch the workstation server on http://127.0.0.1:8790 (preloads demo-cgm)
make dev

# 3. Run full CI verification parity (cargo clippy, cargo test, Vite TS build)
make check
```

### Headless CLI (`cgs-cli`)

```bash
# Cast a 3D SALSA Voronoi sightline and emit a publication-ready LaTeX kinematics table
./target/release/cgs raycast \
  --snapshot demo-cgm \
  --origin 25,0,-200 --direction 0,0,1 --length 400 \
  --latex
```

See [Makefile](Makefile) for `make test`, `make qa`, `make bench`, `make desktop`, and `make icons`.

---

## Documentation Hub

| Document | Audience &amp; Scope |
| :--- | :--- |
| [docs/README.md](docs/README.md) | Audience-routed documentation index |
| [docs/GUIDE.md](docs/GUIDE.md) | Interactive user guide, keyboard shortcuts, 901-object catalog, 3D layers &amp; analysis |
| [docs/API.md](docs/API.md) | Complete REST HTTP &amp; WebSocket (`/ws/telemetry`, `/ws/live`) API reference |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System invariants (C1–C6), crate/UI map, binary wire contracts &amp; ADRs 1–7 |
| [USEOFDATA.md](USEOFDATA.md) | ApJ/JOSS provenance, simulation DOIs, CLOUDY c17.03 quantization &amp; physical limits |
| [DEMO.md](DEMO.md) | Timed 2-minute AAS / referee conference demo script &amp; click sequence |
| [docs/QA.md](docs/QA.md) | 62-step Playwright visual regression, accessibility &amp; SSD cache QA harness |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Symptom-first fixes for macOS Gatekeeper, HDF5 bridge, WebGL2, and port conflicts |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Developer workflow, repo invariants (`portals/` sync, zero middle dots) &amp; PR checklist |

---

## Citation &amp; License

If Cosmic Gas Studio contributes to your research, please cite the software via [CITATION.cff](CITATION.cff) alongside the underlying simulation suites and CLOUDY c17.03 detailed in [USEOFDATA.md](USEOFDATA.md):

```bibtex
@software{Singh2026CosmicGasStudio,
  author       = {Singh, Tanmay},
  title        = {{Cosmic Gas Studio: Real-Time Multiphase Astrophysics Engine and Native Workstation}},
  year         = {2026},
  version      = {0.6.0},
  institution  = {Arizona State University (StarsLab)},
  url          = {https://github.com/tanmay-starslab/cosmic-gas-studio},
  license      = {MIT}
}
```

**License:** MIT License (`Copyright (c) 2026 Tanmay Singh (StarsLab)`). See [LICENSE](LICENSE) for full license terms and third-party simulation data attributions.
