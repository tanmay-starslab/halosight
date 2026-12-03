---
title: "HaloSight: An Interactive Multi-Scale 3D Observatory and Synthetic Spectroscopy Workbench for Cosmological Hydrodynamic Simulations"
tags:
  - Rust
  - WebGL2
  - TypeScript
  - astronomy
  - astrophysics
  - circumgalactic medium
  - cosmological simulations
  - synthetic spectroscopy
  - radiative transfer
  - Bayesian inference
authors:
  - name: Tanmay Singh
    affiliation: 1
affiliations:
  - name: School of Earth and Space Exploration, Arizona State University, Tempe, AZ, USA
    index: 1
date: 01 April 2026
bibliography: paper.bib
---

# Summary

Modern cosmological and astrophysical hydrodynamic simulations resolve baryonic matter across sixteen orders of magnitude in spatial scale, from 10 km relativistic neutron-star interiors, stellar-wind magnetospheres, and sub-astronomical-unit protoplanetary disks through parsec-scale giant molecular clouds (GMCs) in the interstellar medium (ISM) and multiphase galactic halos in the circumgalactic medium (CGM) [@Tumlinson2017] out to megaparsec-scale galaxy clusters in the intracluster medium (ICM) and the 300 Mpc cosmic web of the intergalactic medium (IGM). Comparing these three-dimensional simulations directly against multi-wavelength observations typically requires stitching together disparate scripts for data loading, radiative transfer, absorption-line fitting, Bayesian photoionization modeling, and volume visualization.

**HaloSight** (v0.6.0, MIT License) is a unified, open-source astrophysical compute engine (`cgs-core`), modular workstation server (`cgs-server`), headless command-line interface (`cgs-cli`), and cross-platform WebGL2/WebGPU + Tauri 2.0 desktop observatory. Built around a zero-C-dependency pure-Rust numerical core spanning 136 public scientific modules, HaloSight couples interactive 5-level $256^3$ volumetric rendering, a 6-Tab Pro 3D Render Studio, simulation-driven adaptive Sparse Voxel Octree (SVO) Level-of-Detail (LOD) streaming (`203x` ray-traversal speedup), and native unstructured Voronoi ray-casting directly to exact 16-ion FP64 Voigt absorption-line spectroscopy, embedded CLOUDY c17.03 ionization grids (with an approximate FG20 option), Bayesian Markov Chain Monte Carlo (MCMC) and nested-sampling inference, 125 registered interactive studio modals (120 categorized Labs Hub tools including 46 Dual-Engine Astronomy Toolkits), and multi-messenger astrophysics laboratories spanning 11 hosted simulation suites (901 real simulated objects from 31 AU to 303 Mpc) alongside local user snapshots.

# Statement of Need

Astrophysicists analyzing simulated cosmic gas currently rely on a fragmented ecosystem of specialized packages, each excelling in a distinct domain:

- **Simulation I/O and synthetic sightlines:** `yt` [@Turk2011], `Trident` [@Hummels2017], and `SALSA` [@Boyd2023] provide mature Python frameworks for loading adaptive-mesh, smoothed-particle, and moving-mesh snapshots and generating synthetic UV/optical absorption spectra. However, batch Python workflows introduce substantial latency during exploratory 3D sightline placement and require managing compiled C/Cython/HDF5/MPI dependency stacks across heterogeneous HPC and laptop environments.
- **3D and 2D visualization:** General-purpose volume renderers such as `ParaView` [@Ahrens2005] lack domain-specific ionization tables, atomic line lists, and cosmological coordinate awareness, while astronomical viewers such as `CARTA` [@Comrie2021] and `GlueViz` [@Beaumont2015] target observational image cubes or tabular cross-filtering rather than real-time unstructured Voronoi ray-casting coupled to radiative-transfer synthesis.
- **Spectral fitting and Bayesian inference:** Standalone absorption-line fitters such as `VPFIT` [@Carswell2014] and nested-sampling visualizers such as `anesthetic` [@Handley2019] operate downstream on extracted 1D spectra or pre-computed MCMC chains, severing the live spatial link between individual velocity components in an absorption profile and the 3D gas parcels along the sightline that produced them.

HaloSight addresses this gap by unifying interactive 3D volumetric exploration and quantitative multi-messenger astrophysical modeling inside a single compiled binary architecture with zero Python C-extension friction. Because the entire numerical kernel (`cgs-core`) compiles as pure Rust with `rayon` thread-level parallelism and streams binary payloads to a zero-framework TypeScript/WebGL2/WebGPU client, researchers can cast arbitrary 3D Voronoi sightlines through multi-million-cell halos in milliseconds, brush velocity channels or temperature-density phase regions interactively in 3D, run Bayesian photoionization inference and nested-sampling model comparisons in seconds, and export publication-ready ApJ LaTeX tables, FITS products, and IVOA Virtual Observatory artifacts from one reproducible session.

# Architecture and Key Scientific Capabilities

## Four-Tier Pure-Rust and WebGL2/Tauri Architecture

HaloSight separates numerical physics from presentation across four loosely coupled tiers:

1. **Pure-Rust Compute Engine (`crates/cgs-core`):** 136 public modules with zero compile-time `libhdf5-dev` or C/Fortran dependencies. Native pure-Rust readers ingest `CGS1` v3 structure-of-arrays binaries, pure-Rust Arrow-IPC-framed columnar catalog streams (`CGSARROW`), NumPy `.npz` archives, 2D/3D/4D FITS cubes, Tipsy binaries, RAMSES/Enzo parameter tables, Astropy ECSV files, and `.cgs-idx` 63-bit Morton Z-order out-of-core spatial brick directories, while an optional zero-copy streaming bridge (`scripts/hdf5_mmap_bridge.py`) reads multi-file HDF5 snapshots from AREPO, GIZMO, Gadget-4, SWIFT, Enzo, Athena++, and RAMSES.
2. **Modular Workstation Server (`crates/cgs-server`):** A modular 132-file Tokio/Axum HTTP and WebSocket workstation router (`lib.rs`, `routes_system.rs`, `routes_hosted.rs`, `routes_volume.rs`, `routes_spectra.rs`, `routes_simulation.rs`, `routes_labs.rs`, and specialized API and dual-engine toolkit route modules) exposing REST analysis endpoints, 96 `/api/toolkits/*` dual-engine routes across all 46 toolkits, live telemetry (`/ws/telemetry`), a bidirectional Python JSON-RPC 2.0 automation bridge (`/ws/live`), remote SSH/Slurm/PBS/LSF HPC cluster access, and a local SSD caching proxy for hosted Hugging Face datasets.
3. **Headless CLI (`crates/cgs-cli`):** 24 scriptable subcommands (8 core/workflow commands plus 16 dedicated Dual-Engine toolkit subcommands) for Voronoi ray-casting, Voigt synthesis, 2D projection maps, CAMELS analysis, voxelization, toolkit execution, and automated ApJ LaTeX table generation in HPC and CI pipelines.
4. **Interactive Observatory Shell (`ui/` and `src-tauri/`):** A zero-framework TypeScript frontend built on the Tactile Elevated Design System with Atomic Obsidian Dark / Alabaster Light themes and a 6-Style live-switchable Icon System (`Liquid Crystal`, `Obsidian Titanium`, `Tactile 3D`, `Enamel Cloisonne`, `Spatial Frosted`, `Satin Vibrant`), featuring 125 registered lazy modals code-split on demand (`-64.3%` smaller initial ESM entry bundle), a 120-tool categorized Labs Hub, a 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`) over a 5-level nested (`L0` through `L4`) $256^3$ WebGL2/WebGPU volumetric raymarcher inspired by THOR [@Byrohl2025], simulation-driven adaptive SVO LOD with seamless ghost-apron brick streaming (`203x` ray-traversal speedup over dense traversal) and an off-thread ESM WebWorker 3D decoder, native unstructured Voronoi super-resolution rendering, an Explorer/Research Mode toggle with 10 Guided Science Workflows across the Cosmic Scale Ladder, linked brushing across 3D/phase/spectral views, and native macOS/Windows/Linux Tauri 2.0 desktop bundles.

## Multi-Scale Simulation Coverage

The hosted observatory atlas provides 901 curated objects spanning protoplanetary disk (0.1--300 AU), sub-parsec STARFORGE GMC, ISM, CGM, ICM, and IGM regimes drawn from 11 major simulation suites: IllustrisTNG (`TNG50-1`, `TNG100-1`, `TNG300-1`) [@Nelson2019; @Pillepich2019], TNG-Cluster [@Nelson2024], Illustris-1 [@Vogelsberger2014], FIRE-2 [@Hopkins2018], SIMBA [@Dave2019], Auriga [@Grand2017], CAMELS [@VillaescusaNavarro2021], AGORA [@Kim2014], TIGRESS-ISM [@Kim2017], STARFORGE [@Grudic2021], and turbulent cloud-crushing/Athena++ [@Stone2020] setups, complemented by native local ingestion for EAGLE [@Schaye2015] and Enzo/FOGGIE [@Peeples2019]. For effective-equation-of-state (eEOS) cosmological runs, `cgs-core::snapshot` reconstructs cold ISM gas (star-forming gas, SFR > 0 and $n_{\mathrm{H}} \ge 0.085\,\mathrm{cm}^{-3}$ when the snapshot has per-cell SFR, else $n_{\mathrm{H}} \ge 0.10\,\mathrm{cm}^{-3}$) to $T_{\mathrm{cold}} = 10^3\,\mathrm{K}$ following @Springel2003 prior to thermal broadening and ionization evaluation.

## Core Physics and Multi-Messenger Laboratories

HaloSight integrates the following verified physics kernels directly inside `cgs-core`:

- **Photoionization and 16-Ion Voigt Spectroscopy:** Embedded 4D lookup tables (`cloudy_ions_16.bin`) provide quadrilinearly interpolated collisional and photoionization equilibrium fractions across 16 UV/EUV/X-ray species (`HI` through `FeXVII`) for CLOUDY c17.03 / FG11 [@Ferland2017; @FaucherGiguere2009], plus an approximate FG20 [@FaucherGiguere2020] option that applies hand-set offsets to the same c17.03 table (not a CLOUDY c23.01 grid), alongside 12-line optically thin emissivity cubes. Exact SALSA-style Voronoi bisector ray-stepping over an immutable `kiddo` 3D KD-tree feeds a 40-term FP64 rational Faddeeva/Voigt profile synthesizer [@Weideman1994] with 4-wide Gauss-Hermite wing vectorization, damped Levenberg-Marquardt multi-component and joint-multiplet Voigt fitting, Apparent Optical Depth (AOD) kinematics [@Savage1991], and Curve-of-Growth diagnostics.
- **Bayesian Absorber Inference and Nested Sampling:** `cgs-core::bayesian_absorber` implements censored observational log-likelihoods handling detections, upper limits, and saturated lower limits without floating-point underflow [@Fumagalli2016], paired with parallel Goodman-Weare affine-invariant ensemble MCMC [@Goodman2010] and Skilling nested sampling [@Skilling2004] for single-phase PIE, two-phase PIE+CIE, and pure-CIE Bayes-factor model selection.
- **High-Redshift IGM and 21 cm EoR Observatory:** Pure-Rust 1D and 3D radix-2 Cooley-Tukey FFT kernels compute Lyman-$\alpha$ forest 1D flux power spectra $P_{\mathrm{1D}}(k_\parallel)$, optical-depth bisection rescaling, $T_0\text{--}\gamma$ thermal-state fits, and 21 cm Epoch of Reionization brightness-temperature power spectra $\Delta^2_{21}(k)$ and foreground wedges [@Furlanetto2006] under Planck 2018 flat $\Lambda$CDM cosmology [@Planck2020].
- **FRB Macquart Tomography:** Computes the exact Planck 2018 cosmic dispersion measure relation $\langle\mathrm{DM}_{\mathrm{cosmic}}(z)\rangle$ [@Macquart2020], normalized cosmic dispersion PDFs $P(\Delta_{\mathrm{DM}})$, 2D baryon-partition posteriors, and foreground halo free-electron ray-tracing benchmarked against FLIMFLAM DR1 [@Khrykin2024].
- **Lyman-$\alpha$ Resonant MCRT:** `cgs-core::lya_mcrt` performs 3D Monte Carlo resonant photon-packet scattering with exact Voigt profiles, core-skipping acceleration preserving @Neufeld1990 wing redistribution, dust absorption and Henyey-Greenstein scattering, and Lyman-continuum leakage proxies [@Verhamme2015].
- **3D MHD Topology, Dust Polarization, and Zeeman Diagnostics:** Implements Cabral-Leedom Fast Line Integral Convolution (Fast-LIC) [@Cabral1993], 3D RK4 magnetic streamlines, 3D FFT Helmholtz-Hodge solenoidal/compressive turbulence decomposition, Brentjens-de Bruyn Faraday Rotation Measure synthesis with RM-CLEAN deconvolution [@Brentjens2005], and multi-band ALMA/Planck/SOFIA thermal dust polarization (Stokes $I, Q, U$, Histogram of Relative Orientations, Davis-Chandrasekhar-Fermi field strength) paired with Zeeman $B_{\mathrm{LOS}}$ scaling against @Crutcher2012.
- **Spatially Resolved SPS, Protoplanetary Disks, and Time-Domain Transients:** Synthesizes spatially resolved stellar population spectra, Lick indices, and PSF/noise-convolved mock JWST, HST, Rubin/LSST, and Roman images with @Charlot2000 two-component dust attenuation; models 0.1--300 AU flared protoplanetary disks, snowlines, and ALMA DSHARP/MAPS planet-gap kinematics [@Andrews2018]; and evaluates supernova feedback momentum [@Kim2015], two-component $r$-process kilonovae benchmarked against GW170817/AT2017gfo [@Metzger2019], and tidal disruption event (TDE) light curves.
- **Galactic Outflows, Dark Matter Halos, Chemical Evolution, and Cosmic Rays:** Dedicated laboratories evaluate multiphase wind loading factors ($\eta_M, \eta_E, \eta_Z, \eta_p$) and down-the-barrel spectroscopy; rotation-curve mass decomposition (NFW, Einasto, Core-NFW, Burkert), subhalo mass functions, and the SPARC Radial Acceleration Relation [@Lelli2016; @McGaugh2016]; RK4 multi-zone chemical evolution with Maoz-Mannucci Type Ia supernova delay-time distributions [@Maoz2012] and CGM metal budgets [@Peeples2014]; and spherical finite-volume cosmic-ray diffusion/streaming transport with hadronic and Coulomb cooling [@Guo2008].
- **16-Order-of-Magnitude Scale Ladder Laboratories:** Beyond CGM/ICM/IGM diagnostics, `cgs-core` spans neutron-star Tolman-Oppenheimer-Volkoff (TOV) mass-radius sequences and pulsars, Kerr black hole X-ray binaries (Fe K$\alpha$ spin profiles and hardness-intensity hysteresis), structured-jet gamma-ray burst (GRB) afterglows with synchrotron self-Compton SEDs, Parker transonic stellar winds and exoplanet XUV photoevaporation across the Fulton radius valley, Gaia DR3 isochrones and asteroseismology, JWST exoplanet spectroscopy, symplectic Yoshida-4 Milky Way orbits and tidal streams, multi-snapshot halo assembly, Cosmic Dawn reionization, DESI BAO/RSD large-scale structure, and CMB TT/TE/EE/BB lensing spectra.
- **Virtual Observatory, Project Bundles, and Columnar Interop:** Native pure-Rust IVOA VOTable 1.4 XML serialization [@Ochsenbein2019], loopback-secured IVOA SAMP 1.3 hub messaging [@Taylor2015] for TOPCAT/Aladin/DS9, Arrow-IPC-framed columnar catalogs (`CGSARROW`), SHA-256-fingerprinted `.cgsproj.json` reproducible project bundles with shareable deep links, 10 Guided Science Workflows with Python macro export, and Auto-BibTeX generation.

## Dual-Engine Astronomy Toolkits and Agentic Automation

To bridge interactive exploration with established community analysis codes without imposing brittle compile-time dependencies, HaloSight implements **46 Dual-Engine Astronomy Toolkits** inside its 120-tool Labs Hub and across 96 `/api/toolkits/<slug>/*` REST routes. Each toolkit pairs a deterministic pure-Rust physical solver in `cgs-core` with an optional local Python or CLI bridge probed via cached `/status` endpoints, emitting reproducible Python scripts alongside structured numerical outputs. Recent additions extend coverage across panchromatic UV-to-radio SED modeling (`GalaPy` [@Ronconi2024], `SMART` [@Varnava2024]), differentiable stellar population synthesis (`DSPS / Diffstar` [@Hearin2023]), 3D dust radiative transfer (`Powderday` [@Narayanan2021]), JWST/HST slitless and MSA spectroscopy (`grizli` [@Brammer2019], `msaexp` [@Brammer2023]), CGM/IGM absorption spectroscopy and resonant-line MCRT (`rbcodes` [@Bordoloi2022], `pyigm` [@Prochaska2017pyigm], `linetools` [@Prochaska2017linetools], `VoigtFit` [@Krogager2018], `RASCAS` [@MichelDansac2020], `THOR` [@Byrohl2025]), differentiable galactic dynamics and action-based modeling (`galax` [@Starkman2024], `Agama` [@Vasiliev2019], `PIANISTpy` [@Chiang2024]), and differentiable halo-model cosmology (`halox` [@Keruzore2024]). All 46 toolkits are scriptable through the zero-dependency Python SDK (`cgs_client`, 84 public methods), 16 dedicated `cgs-cli` subcommands (plus generic `cgs toolkit`), and a 30-tool Model Context Protocol (MCP) server (`scripts/cgs_mcp_server.py`).

# Verification and Reproducible Scientific Benchmarks

To ensure numerical accuracy and reproducibility for JOSS and ApJS workflows, HaloSight ships a deterministic Rust verification suite (`crates/cgs-core/tests/paper_benchmarks.rs`) orchestrated by a pure-stdlib Python runner (`scripts/reproduce_paper_benchmarks.py`), alongside dual Rust and TypeScript CI checks (`cargo clippy`, `2,000+` Rust unit, physics, and full-observatory API contract tests, real multi-simulation dataset tests on TNG50-1, FIRE-2, SIMBA, and M61 FITS cubes, `900+` TypeScript unit tests, and 6-invariant static UI/README audits). Executing `python3 scripts/reproduce_paper_benchmarks.py` runs all 10 benchmarks, validates `CITATION.cff` (CFF 1.2.0) and citation completeness across `paper/paper.md` and `paper/paper.bib`, and writes machine-readable reports to `paper/benchmark_summary.{json,md}`.

Table 1 summarizes the verified quantitative accuracy and performance metrics produced by this suite on HaloSight v0.6.0.

| Verification Benchmark | `cgs-core` Module | Measured Metric | Acceptance Bound | Status |
| :--- | :--- | :--- | :--- | :---: |
| FP64 Weideman Voigt & 4-Wide Batch | `cgs_core::voigt` | `0.00e0` batch diff / `3.10e-8` norm err. | `< 1e-12` / `< 1e-6` | PASS |
| Planck 2018 Flat $\Lambda$CDM Distance | `cgs_core::{igm_eor,lensing,regions}` | `3402.69 Mpc` (`2.75e-12` quad. rel. err.) | `3402.69 Mpc`, `< 1e-7` | PASS |
| CLOUDY c17.03/FG11 16-Ion 4D LUT (+ approximate FG20) | `cgs_core::ionization` | `6720` evals, $f_{\mathrm{HI}}=1.000$, $f_{\mathrm{OVI}}=0.221$ | $f \in [0, 1]$, physical peaks | PASS |
| Bayesian Censored Likelihood & MCMC | `cgs_core::bayesian_absorber` | `0.001 dex` $\log n_{\mathrm{H}}$, `0.018 dex` $\log Z$ | `< 0.30 dex`, finite $20\sigma$ tails | PASS |
| 1D Radix-2 FFT Parseval & Round-Trip | `cgs_core::igm_eor` | `3.51e-16` Parseval / `7.75e-16` round-trip | `< 1e-12` / `< 1e-12` | PASS |
| FRB Macquart $\langle\mathrm{DM}(z=1)\rangle$ & PDF | `cgs_core::frb_tomography` | `921.95 pc cm^-3` (`2.16e-6` PDF err.) | `[800, 960]`, `< 1e-3` | PASS |
| Ly$\alpha$ Resonant MCRT Conservation | `cgs_core::lya_mcrt` | $f_{\mathrm{esc}}(\tau_d=0)=1.000000$ / $0.483$ | `1.000000` exact / `(0, 1)` | PASS |
| RK4 Chemical Evolution Conservation | `cgs_core::chem_evo` | `1.21e-15` 5-res. / `1.62e-9` closed-box | `< 1e-11` / `< 1e-3` | PASS |
| Spherical CR Pure-Diffusion Limit | `cgs_core::cosmic_rays` | `8.07e-15` max rel. err. (64 shells) | `< 1e-10` | PASS |
| 63-Bit Morton Culling & KD-Tree | `cgs_core::{io::brick_index,raycast}` | `98.4%` culled / `61.0x` NN speedup | `> 95%`, `> 5x`, exact NN | PASS |

In addition to unit-level physics accuracy, release-mode workstation benchmarks (`cargo build --release --workspace`, LTO `thin`, 8 CPU cores) against a 2,028,706-cell TNG50-1 HDF5 cutout demonstrate `1.01 ms` SALSA Voronoi ray-casting (512 samples), `58.06 ms` 16-ion FP64 Weideman Voigt synthesis (501 velocity pixels), `33.5 ms` native Voronoi super-resolution preview rendering, and `< 1 ms` repeat SSD cache hits, enabling responsive interactive exploration of cosmological datasets on standard laptops and remote HPC workstations alike.

# Acknowledgements

The author thanks the StarsLab research group and the School of Earth and Space Exploration at Arizona State University for scientific feedback and high-performance computing support on the ASU Sol supercomputer. HaloSight gratefully builds upon publicly released cosmological simulation datasets from the IllustrisTNG, TNG-Cluster, Illustris, FIRE-2, SIMBA, Auriga, CAMELS, AGORA, TIGRESS, STARFORGE, EAGLE, and FOGGIE collaborations, as well as the CLOUDY photoionization code and the open-source Rust and WebGL communities.

# References
