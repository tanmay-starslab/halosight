<div align="center">

<img src="assets/brand/logo-lockup.svg" alt="Cosmic Gas Studio — Multiphase Astrophysics Engine" width="500">

**Real-time 3D volumetric astrophysics workstation and 61-modal multi-scale observatory — pure Rust (`cgs-core`), WebGL2/WebGPU, and Tauri 2.0.**

<sub>Pure Rust + WebGL2/WebGPU | Explorer &amp; Research Modes | 901 Simulated Objects | 61 Registered Modals | 10 Guided Workflows | 16 Orders of Magnitude | CLOUDY c17.03 (+ FG20 approx.) | MIT License</sub>

<br>

<a href="#two-modes-one-engine">Modes</a> | <a href="#16-order-of-magnitude-cosmic-scale-ladder">Scale Ladder</a> | <a href="#observatory-gallery">Observatory</a> | <a href="#core-capabilities">Capabilities</a> | <a href="#architecture">Architecture</a> | <a href="#benchmarks">Benchmarks</a> | <a href="#quick-start">Quick Start</a> | <a href="#desktop-releases">Download</a> | <a href="docs/README.md">Docs</a>

</div>

<br>

<div align="center">
<img src="docs/readme/media/fire2_orbit_zoom.gif" alt="Real-time 3D volumetric orbit and zoom into a simulated FIRE-2 spiral galaxy (m12f) in Cosmic Gas Studio" width="100%">
<br>
<sub><i>Real-time 3D volumetric orbit and zoom into a simulated FIRE-2 spiral galaxy (<code>m12f</code>) — powered by pure-Rust <code>cgs-core</code> and WebGL2.</i></sub>
</div>

<br>

> **Physics Contract.** Every 3D volume, sightline column density, Voigt profile, TOV mass-radius curve, Gaia isochrone, JWST transmission spectrum, X-ray microcalorimeter spectrum, and lensing map derives directly from hosted simulation cubes, local snapshot cells, or validated pure-Rust physical solvers via exact SALSA Voronoi ray-stepping, CLOUDY c17.03 lookup tables (with an FG20 approx. offset option), and FP64 Weideman Voigt quadrature — synthetic benchmark presets are always explicitly labeled and never presented as cosmological runs.

---

## Two Modes, One Engine

Switch seamlessly between **Explorer Mode** (distraction-free guided 3D discovery for outreach, teaching, and rapid visual browsing) and **Research Mode** (full multi-panel spectroscopy, 61 registered interactive modals &amp; astrophysics labs, 10 Guided Science Workflows, and live Python/Jupyter scripting) in one click with zero reload.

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

## 16-Order-of-Magnitude Cosmic Scale Ladder

Navigate continuously across **16 orders of magnitude in physical scale** — from `10 km` relativistic neutron-star interiors and exoplanet atmospheres up to `300 Mpc` DESI baryon acoustic oscillations and cosmic dawn reionization — inside one unified Rust engine and deep-linked lab navigator:

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/scale_ladder_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/scale_ladder_light.png">
  <img src="docs/readme/scale_ladder_dark.png" alt="Cosmic Scale Ladder interactive navigator spanning 16 orders of magnitude from 10 km neutron stars to 100 Mpc cosmic web with one-click lab deep links" width="100%">
</picture>
<br>
<sub><i>Interactive <b>Cosmic Scale Ladder</b> (<code>?lab=scale-ladder</code>) bridging compact objects, stars, planets, disks, galaxies, clusters, and cosmology in one continuous zoomable ruler.</i></sub>
</div>

<br>

| Cosmic Scale | Physical Extent | Representative Suites &amp; Observatories | Key Physics &amp; Observables |
| :--- | :--- | :--- | :--- |
| **Compact &amp; Stellar** | 10 km to 10² R☉ | `NICER` / `GW170817` / `Cygnus X-1` / `Gaia DR3` | Relativistic TOV $M(R)$ &amp; $\Lambda_{1.4}$, Kerr BH X-ray binary Fe K$\alpha$ spin &amp; HID hysteresis, pulsar waterfalls, MIST isochrones &amp; $\Delta\nu$/$\Delta\Pi_1$ seismology |
| **Planetary &amp; Winds** | 10⁻⁴ to 300 AU | `JWST NIRSpec` / `ALMA DSHARP` / `Kepler` | Transmission/eclipse spectroscopy, Parker transonic stellar winds, magnetopause $R_{\mathrm{MP}}/R_p$, Fulton valley XUV photoevaporation &amp; Keplerian CO channel maps |
| **GMC &amp; Transients** | 0.01 to 50 pc | `STARFORGE` / `ZTF` / `GW170817` / `BOAT 221009A` | Protostellar cores, structured-jet GRB afterglows &amp; SSC TeV SEDs, kilonova &amp; SN Ia/IIP light curves, Sedov–Taylor / snowplow SNR ISM feedback |
| **ISM, MW &amp; CGM** | 10 pc to 500 kpc | `FIRE-2` / `TNG50-1` / `Gaia DR3` / `SIMBA` | Multiphase halos, 16-ion UV/EUV Voigt sightlines, CLOUDY MCMC, Yoshida-4 MW orbits &amp; tidal streams, SPARC RAR, FRB Macquart halos &amp; halo gas-cycle assembly |
| **ICM Clusters** | 0.5 to 10 Mpc | `TNG-Cluster` / `XRISM Resolve` / `Planck` | 50 MK plasma, 5 eV Fe-K microcalorimeter turbulence, thermal/kinematic SZ &amp; gravitational lensing |
| **Cosmic Dawn, CMB &amp; LSS** | 10 to 303 Mpc | `TNG300` / `JWST UVLF` / `Planck` / `DESI Y1` | High-$z$ reionization $x_{\mathrm{HI}}(z)$, 21 cm global/wedge signals, CMB TT/TE/EE/BB &amp; lensing spectra, Lyα $P_{\mathrm{1D}}(k)$, BAO $r_d$ &amp; RSD |

---

## Observatory Gallery

Eight flagship views from Cosmic Gas Studio's **61 registered modals &amp; interactive astrophysics labs**, each adapting automatically to GitHub Dark &amp; Light themes and backed by native Rust kernels with ApJ LaTeX, CSV, VOTable, BibTeX, and 2× Retina figure export:

<table>
<tr>
<td align="center" width="50%">
<b>Neutron Star EoS, TOV &amp; Pulsar Observatory</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/neutron_star_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/neutron_star_light.png">
  <img src="docs/readme/neutron_star_dark.png" alt="Neutron Star EoS, Relativistic TOV M(R), Tidal Deformability Lambda, NICER contours, and Pulsar P-Pdot Observatory" width="100%" loading="lazy">
</picture><br>
<sub>Piecewise-polytrope TOV $M(R)$, $\Lambda_{1.4}$, NICER/GW170817 contours &amp; dispersed radio waterfalls.</sub>
</td>
<td align="center" width="50%">
<b>Stellar Evolution, Gaia DR3 &amp; Asteroseismology</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/stellar_evo_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/stellar_evo_light.png">
  <img src="docs/readme/stellar_evo_dark.png" alt="Stellar Evolution, Gaia DR3 Isochrones, HR Diagram, and Kepler/TESS Asteroseismology Studio" width="100%" loading="lazy">
</picture><br>
<sub>Gaia DR3 cluster CMDs (M67, Pleiades, 47 Tuc), evolutionary tracks &amp; Kepler $\Delta\nu$/$\Delta\Pi_1$ spectra.</sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<b>Exoplanet Atmospheres &amp; JWST Spectroscopy</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/exoplanet_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/exoplanet_light.png">
  <img src="docs/readme/exoplanet_dark.png" alt="Exoplanet Atmospheres and JWST Transmission and Secondary Eclipse Spectroscopy Observatory showing WASP-39 b" width="100%" loading="lazy">
</picture><br>
<sub>JWST NIRSpec/MIRI transmission &amp; eclipse spectroscopy, $\mathrm{H_2O/CO_2/SO_2/CH_4}$ opacity &amp; detection SNR.</sub>
</td>
<td align="center" width="50%">
<b>Protoplanetary Disks &amp; ALMA Continuum</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/proto_disk_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/proto_disk_light.png">
  <img src="docs/readme/proto_disk_dark.png" alt="Protoplanetary Disks and ALMA Sub-mm Continuum Observatory showing HD 163296 dust rings and Keplerian CO channel maps" width="100%" loading="lazy">
</picture><br>
<sub>ALMA DSHARP dust rings, planetary gaps, radial snowlines &amp; Keplerian CO moment-1 kinematics.</sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<b>Time-Domain Transients &amp; SNR Feedback</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/transients_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/transients_light.png">
  <img src="docs/readme/transients_dark.png" alt="Time-Domain Transients, Kilonova and Supernova Light Curves, and Supernova Remnant ISM Feedback Studio" width="100%" loading="lazy">
</picture><br>
<sub>Arnett SN Ia, radioactive kilonovae, TDEs &amp; multi-phase Sedov–Taylor / snowplow SNR momentum injection.</sub>
</td>
<td align="center" width="50%">
<b>Cosmic Dawn, JWST UVLF &amp; 21 cm Reionization</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/reionization_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/reionization_light.png">
  <img src="docs/readme/reionization_dark.png" alt="Cosmic Dawn, JWST High-z UV Luminosity Functions, and 21 cm Epoch of Reionization Observatory" width="100%" loading="lazy">
</picture><br>
<sub>Neutral fraction $x_{\mathrm{HI}}(z)$, Planck $\tau_e$, JWST $z=8$–$14$ UVLFs &amp; global 21 cm brightness temperature.</sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<b>Large-Scale Structure, DESI BAO &amp; RSD</b><br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/lss_bao_dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/lss_bao_light.png">
  <img src="docs/readme/lss_bao_dark.png" alt="Large-Scale Structure, Matter Power Spectrum P(k), DESI BAO Sound Horizon, and Redshift-Space Distortions Observatory" width="100%" loading="lazy">
</picture><br>
<sub>Eisenstein–Hu $P(k)$ with baryonic suppression, DESI Y1 BAO $r_d$, Kaiser/FoG RSD &amp; Tinker+10 HMF.</sub>
</td>
<td align="center" width="50%">
<b>Bayesian Photoionization &amp; CLOUDY MCMC</b><br>
<img src="docs/readme/lab-bayesian-mcmc.png" alt="Bayesian Photoionization and MCMC Absorber Lab showing 6-parameter posterior corner plot with CLOUDY c17.03 / FG20 approx. grid and Bayes factor evidence" width="100%" loading="lazy"><br>
<sub>Censored multi-ion inference, Goodman–Weare MCMC posteriors, CLOUDY c17.03 (+ FG20 approx.) &amp; $\Delta \ln Z$.</sub>
</td>
</tr>
</table>

<details>
<summary><b>More Flagship Labs (XRISM Fe-K &amp; SZ, Dark Matter / SPARC, FRB Tomography, Substructure, Live Jupyter, Universal Importer, Cosmic Rays, Profiler)</b></summary>

<br>

<table>
<tr>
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
<td align="center" width="33.3%">
<b>FRB Tomography &amp; Missing Baryons</b><br>
<img src="docs/readme/lab-frb-macquart.png" alt="FRB Tomography and Missing-Baryons Lab showing localized Macquart DM-z relation and cosmic dispersion PDF" width="100%" loading="lazy"><br>
<sub>Macquart $\mathrm{DM}(z)$, FLIMFLAM/DSA-110 bursts &amp; $P(\Delta)$.</sub>
</td>
</tr>
<tr>
<td align="center" width="33.3%">
<b>Substructure &amp; Satellite Planes</b><br>
<img src="docs/readme/lab-substructure-planes.png" alt="Substructure and Satellites Lab showing SHMF, Too-Big-to-Fail circular velocities, and interactive 3D satellite plane anisotropy" width="100%" loading="lazy"><br>
<sub>SHMF, Too-Big-to-Fail $V_{\mathrm{circ}}(r_{1/2})$ &amp; 3D Pawlowski planes.</sub>
</td>
<td align="center" width="33.3%">
<b>Live Python &amp; Jupyter Console</b><br>
<img src="docs/readme/lab-jupyter-console.png" alt="Live Python and Jupyter Console drawer running cgs_client v2.0 Voigt fit with inline matplotlib plot next to 3D TNG50 galaxy" width="100%" loading="lazy"><br>
<sub><code>cgs_client v2.0</code>, live plots &amp; 1-click <code>.ipynb</code> macro export.</sub>
</td>
<td align="center" width="33.3%">
<b>Universal Multi-Code Importer</b><br>
<img src="docs/readme/lab-universal-importer.png" alt="Universal Multi-Code Simulation Importer inspecting a SWIFT EAGLE halo with automatic schema and physical unit mapping" width="100%" loading="lazy"><br>
<sub>Pure-Rust fingerprinting for SWIFT, Gadget-4, RAMSES, Enzo, Tipsy &amp; ECSV.</sub>
</td>
</tr>
<tr>
<td align="center" width="33.3%">
<b>Cosmic Rays &amp; Fermi-LAT</b><br>
<img src="docs/readme/lab-cosmic-rays.png" alt="Cosmic Ray Transport and Non-Thermal Feedback Studio showing diffusion, Alfven streaming, and radial CR pressure support" width="100%" loading="lazy"><br>
<sub>Diffusion vs. Alfvén streaming, $P_{\mathrm{CR}}/P_{\mathrm{th}}$ support &amp; $\gamma$-ray calorimetry.</sub>
</td>
<td align="center" width="33.3%">
<b>High-<i>z</i> IGM Lyα <i>P</i><sub>1D</sub>(<i>k</i>)</b><br>
<img src="docs/readme/lab-igm-eor.png" alt="High-z IGM Lyman-alpha 1D flux power spectrum and 21 cm Epoch of Reionization observatory benchmarked against DESI EDR and eBOSS" width="100%" loading="lazy"><br>
<sub>DESI EDR &amp; eBOSS DR14 benchmarks, thermal state $(T_0, \gamma)$ &amp; 21 cm wedge.</sub>
</td>
<td align="center" width="33.3%">
<b>Performance &amp; BVH Profiler</b><br>
<img src="docs/readme/lab-perf-profiler.png" alt="Performance and Memory Profiler Studio displaying 10.89x BVH multi-sightline ray query speedup at 205 Mcells/s across Rayon threads" width="100%" loading="lazy"><br>
<sub>Morton Z-order flat BVH micro-benchmarks, RSS telemetry &amp; HDF5 planner.</sub>
</td>
</tr>
</table>

</details>

---

## Core Capabilities

| | Area | Highlights |
| :---: | :--- | :--- |
| <img src="assets/icons/voronoi.svg" alt="" width="24"> | **Explorer ↔ Research &amp; Off-Thread 3D Engine** | Instant **Explorer ↔ Research** toggle (`Shift+E`), 5-level nested (`L0–L4`) `256³` WebGL2/WebGPU raymarcher with **off-thread WebWorker 3D volume &amp; SVO brick decoding**, adaptive 16-NN `PartType4` stars, Lupton `asinh` dust lanes, native Voronoi super-resolution, and `-64.3%` lazy-split ESM boot bundle. |
| <img src="assets/icons/spectrum.svg" alt="" width="24"> | **61 Registered Modals &amp; 10 Guided Workflows** | Full **16-Order-of-Magnitude Scale Ladder** spanning **Neutron Star TOV / Pulsars**, **Kerr BH X-Ray Binaries**, **Structured-Jet GRB Afterglows**, **Parker Stellar Winds &amp; XUV Photoevaporation**, **Gaia DR3 Stellar Evolution &amp; Milky Way Dynamics**, **JWST Exoplanets**, **ALMA Protoplanetary Disks**, **Cosmic Dawn &amp; 21 cm EoR**, **CMB TT/TE/EE/BB &amp; Lensing**, **DESI LSS / BAO / RSD**, **Cosmological Halo Assembly**, **16-ion FP64 Voigt**, **Bayesian CLOUDY MCMC**, **XRISM Fe-K &amp; SZ**, **DM / SPARC**, and **FRB Tomography**. |
| <img src="assets/icons/simulation.svg" alt="" width="24"> | **Universal Multi-Code Importer &amp; Arrow IPC** | Pure-Rust format fingerprinting, cosmological unit conversion, **Apache Arrow IPC columnar streaming**, and live schema mapping for **SWIFT**, **Gadget-4 / AREPO (IllustrisTNG)**, **GIZMO (FIRE-2 / SIMBA)**, **RAMSES**, **Enzo / FOGGIE**, **Tipsy / ChaNGa**, **Astropy ECSV**, multi-file `snapdir_*` HDF5, and 2D/3D/4D **FITS** cubes. |
| <img src="assets/icons/cli.svg" alt="" width="24"> | **Live Python / Jupyter &amp; `.cgsproj.json` Bundles** | Built-in **Live Python &amp; Jupyter Console** (`cgs_client v2.0` over `/ws/live` JSON-RPC 2.0), one-click **`.ipynb` (nbformat 4.5)** macro compiler, and tamper-evident **`.cgsproj.json` Reproducible Project Bundles** with SHA-256 dataset fingerprints and shareable URL deep links. |
| <img src="assets/icons/galaxy.svg" alt="" width="24"> | **Remote HPC Clusters &amp; TNG Search** | Connect directly to **Remote SSH &amp; HPC Clusters** (**Slurm / PBS / LSF**) for server-side streaming of terabyte-scale snapshots, or query the **IllustrisTNG 39-Field Multi-Category Search Builder** with SubLink merger trees. |
| <img src="assets/icons/export.svg" alt="" width="24"> | **IVOA Interop, JOSS Verification &amp; Exports** | **IVOA VOTable 1.4**, **SAMP 1.3** hub broadcast (TOPCAT / Aladin / DS9), **Live IVOA TAP / ADQL** (SIMBAD / VizieR / MAST / Gaia DR3), **JOSS-ready `paper/paper.md`** with 10/10 reproducible verification benchmarks, **Auto-BibTeX**, ApJ LaTeX tables, and 2× Retina figures. |

---

## Architecture

Cosmic Gas Studio cleanly separates pure-Rust astrophysical kernels (`cgs-core`, 76 public modules, zero compile-time `libhdf5-dev` dependency) from the **modular 8-file Tokio/Axum workstation server (`cgs-server`)** (`lib.rs`, `routes_system.rs`, `routes_hosted.rs`, `routes_volume.rs`, `routes_spectra.rs`, `routes_simulation.rs`, `routes_labs.rs`, plus specialized API modules) and the **lazy code-split TypeScript + WebGL2/WebGPU shell (`ui/`)** featuring **61 registered modals** with a `-64.3%` smaller initial ESM bundle, **10 Guided Science Workflows**, off-thread WebWorker binary `CGS3`/SVO decoding, and dual Rust (`670+` tests) + TypeScript (`44` tests) CI verification with 5-invariant static audits. See [ARCHITECTURE.md](ARCHITECTURE.md) for invariants (C1–C6), binary wire contracts (`CGS1`, `CGS3`, `TNGS`, `cloudy_ions_16.bin`, `.cgs-idx`), and ADRs.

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

Measured on release builds (`cargo build --release --workspace`, LTO `thin`) against live `cgs-server` endpoints and real simulation datasets (see also the 10/10 automated physics verification suite in [paper/benchmark_summary.md](paper/benchmark_summary.md)):

| Operation | Dataset / Scope | Measured Performance |
| :--- | :--- | ---: |
| **Adaptive SVO Ray Traversal** (`POST /api/svo/benchmark`) | Empty-space skipping sparse brick octree vs. dense grid | **`203×` traversal speedup** |
| **BVH Multi-Sightline Ray Query** (Morton Z-order flat BVH) | 64 parallel sightlines across Rayon worker threads | **`10.89×` speedup (`205 Mcells/s`)** |
| **SALSA Voronoi Ray Cast** (`POST /api/ray/cast`) | 2,028,706-cell TNG50-1 HDF5 cutout (`512` samples) | **`1.01 ms`** |
| **16-Ion FP64 Weideman Voigt Synthesis** | 2,028,706-cell TNG50-1 cutout (`501` velocity pixels) | **`58.06 ms`** |
| **Frontend Initial ESM Entry Bundle** (Vite lazy code-splitting) | 61 studio modals split on-demand via `createLazyModal` | **`-64.3%` initial JS payload** |
| **Automated Dual Rust + TypeScript CI Suite** | Workspace unit/contract/benchmark tests + UI invariant audits | **`670+` Rust + `44` TS tests (100% pass)** |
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

# 3. Run full CI verification parity (cargo clippy, cargo test, Vite TS build + unit tests + invariant audit)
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
| [paper/paper.md](paper/paper.md) | JOSS manuscript draft, statement of need &amp; reproducible verification benchmarks ([summary](paper/benchmark_summary.md)) |
| [USEOFDATA.md](USEOFDATA.md) | ApJ/JOSS provenance, simulation DOIs, CLOUDY c17.03 quantization &amp; limits |
| [DEMO.md](DEMO.md) | Timed 2-minute AAS / referee conference demo script &amp; click sequence |
| [docs/QA.md](docs/QA.md) | Automated Playwright visual regression, accessibility &amp; SSD cache QA harness |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Symptom-first fixes for macOS Gatekeeper, HDF5 bridge, WebGL2 &amp; port conflicts |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Developer workflow, repo invariants (`portals/` sync, zero middle dots) &amp; PR checklist |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Contributor Covenant v2.1 community standards &amp; reporting |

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
