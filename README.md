<div align="center">

<img src="assets/brand/logo-lockup.svg" alt="Cosmic Gas Studio — Multiphase Astrophysics Engine" width="500">

**Real-time 3D volumetric astrophysics workstation and 16-ion radiative-transfer observatory — pure Rust (`cgs-core`), WebGL2/WebGPU, and Tauri 2.0.**

<sub>Pure Rust + WebGL2 | Explorer &amp; Research Modes | 901 Simulated Objects | 25+ Astrophysics Labs | CLOUDY c17.03 / c23.01 | MIT License</sub>

<br>

<a href="#two-modes-one-engine">Modes</a> | <a href="#across-six-orders-of-magnitude">Scale Ladder</a> | <a href="#observatory-gallery">Observatory</a> | <a href="#core-capabilities">Capabilities</a> | <a href="#architecture">Architecture</a> | <a href="#benchmarks">Benchmarks</a> | <a href="#quick-start">Quick Start</a> | <a href="#desktop-releases">Download</a> | <a href="docs/README.md">Docs</a>

</div>

<br>

<div align="center">
<img src="docs/readme/media/fire2_orbit_zoom.gif" alt="Real-time 3D volumetric orbit and zoom into a simulated FIRE-2 spiral galaxy (m12f) in Cosmic Gas Studio" width="100%">
<br>
<sub><i>Real-time 3D volumetric orbit and zoom into a simulated FIRE-2 spiral galaxy (<code>m12f</code>) — powered by pure-Rust <code>cgs-core</code> and WebGL2.</i></sub>
</div>

<br>

> **Physics Contract.** Every 3D volume, sightline column density, Voigt profile, lensing map, X-ray microcalorimeter spectrum, and nebular SED derives directly from hosted simulation cubes or local snapshot cells via exact SALSA Voronoi ray-stepping, CLOUDY c17.03 / c23.01 lookup tables, and FP64 Weideman Voigt quadrature — synthetic benchmark presets are always explicitly labeled and never presented as cosmological runs.

---

## Two Modes, One Engine

Switch seamlessly between **Explorer Mode** (distraction-free guided 3D discovery for outreach, teaching, and rapid visual browsing) and **Research Mode** (full multi-panel spectroscopy, 25+ astrophysics labs, and live Python/Jupyter scripting) in one click with zero reload.

<table>
<tr>
<td align="center" width="50%">
<b>Explorer Mode — Guided 3D Discovery</b><br><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/explorer-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/explorer-light.png">
  <img src="docs/readme/explorer-dark.png" alt="Cosmic Gas Studio Explorer Mode showing a full-bleed 3D spiral galaxy halo, plain-English layer pills, starlight beam readout, and What Am I Seeing story card" width="100%">
</picture>
<sub>Full-bleed 3D gas &amp; stars, plain-English layers, Starlight Beam &amp; 60s guided tour.</sub>
</td>
<td align="center" width="50%">
<b>Research Mode — Full Astrophysics Observatory</b><br><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/studio-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/studio-light.png">
  <img src="docs/readme/studio-dark.png" alt="Cosmic Gas Studio Research Mode showing split 3D WebGL2 raymarching linked to 16-ion FP64 Voigt absorption spectra on TNG50-1 Subhalo 488530" width="100%">
</picture>
<sub>Split 3D WebGL2 raymarching linked to 16-ion FP64 Voigt spectra &amp; 901-object Atlas.</sub>
</td>
</tr>
</table>

<table>
<tr>
<td align="center" width="50%">
<img src="docs/readme/media/explorer_to_research.gif" alt="Live transition from Explorer Mode Gas Density to Temperature layer and instant toggle into Research Mode with zero reload" width="100%">
<br>
<sub><b>Instant Mode Handoff:</b> Switch visual layers (<i>Gas Density</i> to <i>Temperature</i>) in Explorer Mode, then toggle directly into Research Mode with zero reload.</sub>
</td>
<td align="center" width="50%">
<img src="docs/readme/media/tng50_sightline_spectra.gif" alt="TNG50-1 Subhalo 488530 3D halo orbiting while sweeping quasar sightlines at b = 35, 75, and 125 kpc with live 16-ion Voigt absorption spectra" width="100%">
<br>
<sub><b>Live Quasar Sightline Sweep (TNG50-1):</b> Rotate the 3D halo while stepping impact parameters (<i>b</i> = 35, 75, 125 kpc) with instant 16-ion Voigt synthesis.</sub>
</td>
</tr>
</table>

---

## Across Six Orders of Magnitude

Explore real cosmological and idealized simulations spanning from individual protostellar cores to the large-scale intergalactic cosmic web in one unified coordinate and radiative-transfer framework:

| Cosmic Scale | Physical Extent | Representative Suites | Key Physics &amp; Observables |
| :--- | :--- | :--- | :--- |
| **Sub-pc GMC** | ~10 AU to 20 pc | `STARFORGE` / `SILCC` | Individual star formation, protostellar jets, H II bubbles, dense molecular filaments |
| **ISM** | 10 pc to 5 kpc | `TIGRESS` / `FIRE-2` / `Athena++` | Clustered-SN superbubbles, HI–H₂ balance (`BR06`/`K13`), JWST/ALMA BPT &amp; dust SEDs |
| **CGM** | 10 to 500 kpc | `TNG50-1` / `FIRE-2` / `SIMBA` / `Auriga` | Multiphase halos, 16-ion UV/EUV Voigt sightlines, CLOUDY MCMC, FRB dispersion halos |
| **ICM** | 0.5 to 10 Mpc | `TNG-Cluster` / `Perseus (XRISM)` | 50 MK plasma, Fe-K microcalorimeter turbulence, thermal/kinematic SZ, gravitational lensing |
| **IGM &amp; EoR** | 10 to 303 Mpc | `TNG300` / `TNG100` / `DESI` / `21 cm EoR` | Lyα forest 1D flux power spectrum $P_{\mathrm{1D}}(k)$, cosmic web filaments, 21 cm bubble tomography |

---

## Observatory Gallery

Six of Cosmic Gas Studio's **25+ interactive astrophysics labs**, each powered by native Rust kernels with publication-ready ApJ LaTeX, CSV, VOTable, and 2× Retina figure export:

<table>
<tr>
<td align="center" width="33.3%">
<b>Bayesian Photoionization &amp; MCMC</b><br>
<img src="docs/readme/lab-bayesian-mcmc.png" alt="Bayesian Photoionization and MCMC Absorber Lab showing 6-parameter posterior corner plot with CLOUDY c23.01 grid and Bayes factor evidence" width="100%" loading="lazy"><br>
<sub>Censored multi-ion inference, CLOUDY c23.01 &amp; $\Delta \ln Z$.</sub>
</td>
<td align="center" width="33.3%">
<b>XRISM Resolve Fe-K &amp; SZ Lab</b><br>
<img src="docs/readme/lab-xrism-sz.png" alt="XRISM Resolve 5 eV Fe-K microcalorimeter spectroscopy, resonance scattering, and thermal/kinematic SZ lab" width="100%" loading="lazy"><br>
<sub>5 eV Fe XXV/XXVI resonance scattering, Compton-$y$ &amp; $b_{\mathrm{HSE}}$.</sub>
</td>
<td align="center" width="33.3%">
<b>Dark Matter Halos &amp; SPARC RAR</b><br>
<img src="docs/readme/lab-dm-sparc.png" alt="Dark Matter Halo and SPARC Lab comparing NFW, Einasto, Core-NFW, and Burkert rotation curves and Radial Acceleration Relation" width="100%" loading="lazy"><br>
<sub>NFW / Einasto / Core-NFW / Burkert fits &amp; SPARC RAR.</sub>
</td>
</tr>
<tr>
<td align="center" width="33.3%">
<b>FRB Tomography &amp; Missing Baryons</b><br>
<img src="docs/readme/lab-frb-macquart.png" alt="FRB Tomography and Missing-Baryons Lab showing localized Macquart DM-z relation and cosmic dispersion PDF" width="100%" loading="lazy"><br>
<sub>Macquart $\mathrm{DM}(z)$, FLIMFLAM/DSA-110 bursts &amp; $P(\Delta)$.</sub>
</td>
<td align="center" width="33.3%">
<b>Substructure, TBTF &amp; Satellite Planes</b><br>
<img src="docs/readme/lab-substructure-planes.png" alt="Substructure and Satellites Lab showing SHMF, Too-Big-to-Fail circular velocities, and interactive 3D satellite plane anisotropy" width="100%" loading="lazy"><br>
<sub>SHMF, Too-Big-to-Fail $V_{\mathrm{circ}}(r_{1/2})$ &amp; 3D Pawlowski planes.</sub>
</td>
<td align="center" width="33.3%">
<b>Live Python &amp; Jupyter Console</b><br>
<img src="docs/readme/lab-jupyter-console.png" alt="Live Python and Jupyter Console drawer running cgs_client v2.0 Voigt fit with inline matplotlib plot next to 3D TNG50 galaxy" width="100%" loading="lazy"><br>
<sub><code>cgs_client v2.0</code>, live plots &amp; 1-click <code>.ipynb</code> macro export.</sub>
</td>
</tr>
</table>

<details>
<summary><b>More Flagship Labs (Universal Multi-Code Importer, Cosmic Rays &amp; Fermi-LAT, High-z IGM &amp; 21 cm EoR, Engine Profiler)</b></summary>

<br>

<table>
<tr>
<td align="center" width="50%">
<b>Universal Multi-Code Simulation Importer</b><br>
<img src="docs/readme/lab-universal-importer.png" alt="Universal Multi-Code Simulation Importer inspecting a SWIFT EAGLE halo with automatic schema and physical unit mapping" width="100%" loading="lazy"><br>
<sub>Pure-Rust fingerprinting &amp; unit mapping for SWIFT, Gadget-4, RAMSES, Enzo, Tipsy &amp; ECSV.</sub>
</td>
<td align="center" width="50%">
<b>Cosmic Ray Transport &amp; Fermi-LAT Feedback</b><br>
<img src="docs/readme/lab-cosmic-rays.png" alt="Cosmic Ray Transport and Non-Thermal Feedback Studio showing diffusion, Alfven streaming, and radial CR pressure support" width="100%" loading="lazy"><br>
<sub>Diffusion vs. Alfvén streaming, $P_{\mathrm{CR}}/P_{\mathrm{th}}$ support &amp; $\gamma$-ray calorimetry.</sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<b>High-<i>z</i> IGM Lyα <i>P</i><sub>1D</sub>(<i>k</i>) &amp; 21 cm EoR</b><br>
<img src="docs/readme/lab-igm-eor.png" alt="High-z IGM Lyman-alpha 1D flux power spectrum and 21 cm Epoch of Reionization observatory benchmarked against DESI EDR and eBOSS" width="100%" loading="lazy"><br>
<sub>DESI EDR &amp; eBOSS DR14 benchmarks, thermal state $(T_0, \gamma)$ &amp; 21 cm wedge.</sub>
</td>
<td align="center" width="50%">
<b>Performance &amp; BVH Memory Profiler</b><br>
<img src="docs/readme/lab-perf-profiler.png" alt="Performance and Memory Profiler Studio displaying 10.89x BVH multi-sightline ray query speedup at 205 Mcells/s across Rayon threads" width="100%" loading="lazy"><br>
<sub>Morton Z-order flat BVH micro-benchmarks, RSS telemetry &amp; streaming HDF5 planner.</sub>
</td>
</tr>
</table>

</details>

---

## Core Capabilities

| | Area | Highlights |
| :---: | :--- | :--- |
| <img src="assets/icons/voronoi.svg" alt="" width="24"> | **Explorer ↔ Research &amp; 5-Level 3D Engine** | Instant **Explorer ↔ Research** mode toggle (`Shift+E`), 5-level nested (`L0–L4`) `256³` WebGL2/WebGPU volumetric raymarcher with adaptive 16-NN `PartType4` stars, Lupton `asinh` dust lanes, native Voronoi super-resolution, depth-slab clipping, and Orthographic/Perspective projection. |
| <img src="assets/icons/spectrum.svg" alt="" width="24"> | **25+ Specialized Astrophysics Labs** | 16-ion FP64 Weideman Voigt synthesis &amp; Jdaviz/Specviz LM fitting, **Bayesian CLOUDY MCMC**, **XRISM Resolve Fe-K &amp; SZ**, **Dark Matter / SPARC**, **FRB Macquart Tomography**, **Substructure &amp; 3D Satellite Planes**, **Cosmic Rays / Fermi-LAT**, **High-<i>z</i> IGM &amp; 21 cm EoR**, **Gravitational Lensing**, **JWST/ALMA BPT &amp; Dust SEDs**, **Multi-Sim Compare**, **CARTA/DS9 2D Inspector**, and **GlueViz Linked Brushing**. |
| <img src="assets/icons/simulation.svg" alt="" width="24"> | **Universal Multi-Code Simulation Importer** | Pure-Rust format fingerprinting, cosmological unit conversion, and live schema mapping for **SWIFT**, **Gadget-4 / AREPO (IllustrisTNG)**, **GIZMO (FIRE-2 / SIMBA)**, **RAMSES**, **Enzo / FOGGIE**, **Tipsy / ChaNGa**, **Astropy ECSV**, multi-file `snapdir_*` HDF5, and pure-Rust 2D/3D/4D **FITS** cubes. |
| <img src="assets/icons/cli.svg" alt="" width="24"> | **Live Python / Jupyter &amp; `.ipynb` Compiler** | Built-in **Live Python &amp; Jupyter Console** (`cgs_client v2.0` over `/ws/live` JSON-RPC 2.0) with inline Matplotlib output, ParaView-style **Pipeline Macro Recorder**, and one-click executable **Jupyter Notebook (`.ipynb` nbformat 4.5)** compilation. |
| <img src="assets/icons/galaxy.svg" alt="" width="24"> | **Remote HPC Clusters &amp; TNG Search** | Connect directly to **Remote SSH &amp; HPC Clusters** (**Slurm / PBS / LSF**) for server-side streaming of terabyte-scale snapshots, or query the **IllustrisTNG 39-Field Multi-Category Search Builder** with SubLink merger trees. |
| <img src="assets/icons/export.svg" alt="" width="24"> | **IVOA Interop &amp; Publication Exports** | **IVOA VOTable 1.4**, **SAMP 1.3** hub broadcast (TOPCAT / Aladin / DS9), **Live IVOA TAP / ADQL** observational archive cross-matching (SIMBAD / VizieR / MAST / Gaia DR3), fingerprinted `.cgs.json` sessions, **Auto-BibTeX**, ApJ LaTeX tables, and 2× Retina figures. |

---

## Architecture

Cosmic Gas Studio cleanly separates pure-Rust astrophysical kernels (`cgs-core`, zero compile-time `libhdf5-dev` dependency) from the Tokio/Axum workstation server (`cgs-server`) and the zero-framework TypeScript + WebGL2/WebGPU shell (`ui/`). See [ARCHITECTURE.md](ARCHITECTURE.md) for invariants (C1–C6), binary wire contracts (`CGS1`, `TNGS`, `cloudy_ions_16.bin`, `.cgs-idx`), and ADRs.

<div align="center">
<img src="assets/diagrams/architecture.svg" alt="Cosmic Gas Studio four-tier architecture diagram" width="960">
<br><sub>Source: <code>assets/diagrams/architecture.mmd</code></sub>
</div>

<details>
<summary><b>Radiative-Transfer Physics Pipeline &amp; Linked Brushing Bridge</b></summary>

<br>

<div align="center">
<img src="assets/diagrams/physics-pipeline.svg" alt="Six-stage radiative-transfer pipeline from snapshot to Voigt kinematics" width="960">
<br><sub>Source: <code>assets/diagrams/physics-pipeline.mmd</code> | Linked brushing architecture: <code>assets/diagrams/brushing-bridge.svg</code></sub>
</div>

</details>

---

## Benchmarks

Measured on release builds (`cargo build --release --workspace`, LTO `thin`) against live `cgs-server` endpoints and real simulation datasets:

| Operation | Dataset / Scope | Measured Performance |
| :--- | :--- | ---: |
| **BVH Multi-Sightline Ray Query** (Morton Z-order flat BVH) | 64 parallel sightlines across Rayon worker threads | **`10.89×` speedup (`205 Mcells/s`)** |
| **SALSA Voronoi Ray Cast** (`POST /api/ray/cast`) | 2,028,706-cell TNG50-1 HDF5 cutout (`512` samples) | **`1.01 ms`** |
| **16-Ion FP64 Weideman Voigt Synthesis** | 2,028,706-cell TNG50-1 cutout (`501` velocity pixels) | **`58.06 ms`** |
| **SSD HF Cache Proxy Hit** (`X-CGS-Cache: HIT`) | Repeat cube &amp; TNGS sightline fetches | **`< 1 ms`** |
| **Simulation Header Inspect** (`POST /api/simulation/inspect`) | Multi-file FIRE-2 snapdir, FITS 3D cube, 31 GB SIMBA | **`2–75 ms`** |
| **Native Voronoi Super-Res Preview** | Live multi-resolution unstructured gas cell render | **`33.5 ms`** |
| **On-Demand $N^3$ TEMET Voxelizer** (`Pth`, `K`, `EM`, `tcool`, `Mach`, `SB`) | `demo-cgm` $128^3$ / TNG50 2.03M $128^3$ | **`103–127 ms` / `477–679 ms`** |

---

## Quick Start

**Prerequisites:** Rust 1.85+ (`cargo`), Node.js 22+ (`npm`), and optionally Python 3 (`numpy`, `h5py` for native `.hdf5`/`.h5` streaming; `playwright` for visual QA).

```bash
# 1. Install frontend dependencies & build release binaries + UI bundle
make setup

# 2. Launch the workstation server on http://127.0.0.1:8790 (preloads demo-cgm)
make dev

# 3. Run full CI verification parity (cargo clippy, cargo test, Vite TS build)
make check
```

### Headless CLI (`cgs-cli`)

```bash
# Cast a 3D SALSA Voronoi sightline and emit a publication-ready ApJ LaTeX table
./target/release/cgs raycast \
  --snapshot demo-cgm \
  --origin 25,0,-200 --direction 0,0,1 --length 400 \
  --latex
```

See [Makefile](Makefile) for `make test`, `make qa`, `make bench`, `make desktop`, and `make icons`.

---

## Desktop Releases

Standalone native desktop installers bundle the pure-Rust `cgs-core` engine, embedded `cgs-server` with local SSD Hugging Face caching, the unified WebGL2 3D + Spectra UI, and all 901 catalog entries — no Rust or Python toolchain required. Download from [GitHub Releases](https://github.com/tanmay-starslab/cosmic-gas-studio/releases) or use `File -> Check for Updates...` in-app.

| Platform | Architecture | Installer Format |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon (`aarch64` — M1/M2/M3/M4) | `.dmg` |
| **macOS** | Intel (`x86_64`) | `.dmg` |
| **Windows** | 64-bit (`x86_64`) | `.msi` &amp; NSIS `-setup.exe` |
| **Linux** | 64-bit (`x86_64`) | `.AppImage`, `.deb` &amp; `.rpm` |

> **macOS First Launch:** Release `.dmg` builds are currently ad-hoc signed rather than Apple-notarized. After dragging **Cosmic Gas Studio.app** into `/Applications`, run once in Terminal:
> ```bash
> xattr -cr "/Applications/Cosmic Gas Studio.app"
> ```

---

## Documentation Hub

| Document | Audience &amp; Scope |
| :--- | :--- |
| [docs/README.md](docs/README.md) | Audience-routed documentation index |
| [docs/GUIDE.md](docs/GUIDE.md) | Interactive user guide, Explorer &amp; Research workflows, shortcuts &amp; 901-object catalog |
| [docs/API.md](docs/API.md) | Complete REST HTTP &amp; WebSocket (`/ws/telemetry`, `/ws/live`) API reference |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System invariants (C1–C6), crate/UI map, binary wire contracts &amp; ADRs 1–7 |
| [USEOFDATA.md](USEOFDATA.md) | ApJ/JOSS provenance, simulation DOIs, CLOUDY c17.03 / c23.01 quantization &amp; limits |
| [DEMO.md](DEMO.md) | Timed 2-minute AAS / referee conference demo script &amp; click sequence |
| [docs/QA.md](docs/QA.md) | Automated Playwright visual regression, accessibility &amp; SSD cache QA harness |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Symptom-first fixes for macOS Gatekeeper, HDF5 bridge, WebGL2 &amp; port conflicts |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Developer workflow, repo invariants (`portals/` sync, zero middle dots) &amp; PR checklist |

---

## Citation &amp; License

If Cosmic Gas Studio contributes to your research, please cite the software via [CITATION.cff](CITATION.cff) alongside the underlying simulation suites and CLOUDY tables documented in [USEOFDATA.md](USEOFDATA.md):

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

**License:** MIT License (`Copyright (c) 2026 Tanmay Singh (StarsLab)`). See [LICENSE](LICENSE) for full terms and third-party simulation data attributions.
