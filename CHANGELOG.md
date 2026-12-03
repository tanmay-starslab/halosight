# Changelog

All notable changes to **HaloSight** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Dual-Engine Upstream Workbenches (Phases B3-B6):** Added integrated upstream workers and studio modals for photoionization and radiative transfer (`UpstreamRtWorkbenchModal`), galactic dynamics and dark matter halos (`UpstreamDynamicsWorkbenchModal`), JWST/SED/cosmology pipelines (`UpstreamSedWorkbenchModal`), and universal float/backend provenance wiring.
- **Multi-Agent Orchestration & Cluster Pipelines (Phases C2-C4):** Added the Astro-Orca worker supervisor runtime (`WorkerSupervisorPanel`) with live streaming terminal attach, Visual Science DAG Studio, and Slurm/PBS cluster-native DAG orchestration.
- **Universal Data & Export Workflows:** Added the Universal Local Data Browser (`LocalDataBrowserModal`), one-click Paper Package ZIP export, and full Python SDK (`cgs_client`), headless CLI (`cgs`), and MCP server (`scripts/cgs_mcp_server.py`) parity across Phase A/B/C endpoints.
- **Container, HPC & PyPI Packaging:** Added multi-stage non-root `Dockerfile` and `.dockerignore`, Apptainer definition (`packaging/halosight.def`) targeting ASU Sol, NERSC Perlmutter, and TACC Frontera, `scripts/halosight-hpc` launcher, `python/cgs_client/pyproject.toml`, and `docs/DEPLOYMENT.md`.
- **Release Readiness Verification:** Added `CHANGELOG.md` and the automated `scripts/verify_release_readiness.py` CLI gate with unit tests in `scripts/tests/test_verify_release_readiness.py`.

### Changed
- Modularized `AnalysisView` into dedicated `ui/src/components/analysis/` modules (`analysisCanvasPrimitives`, `analysisExport`, `analysisHitTest`, `analysisLosFormat`, `analysisPlotLayout`, `analysisPlotLegend`, `analysisSeriesBuilder`, `analysisStats`, `analysisTypes`).
- Enabled frontend bundle code-splitting and slimmed Studio CSS to reduce initial payload size.
- Optimized `cgs-core` dual-engine toolkits and `cgs-server` hot paths.

### Fixed
- Hardened Phase A/B/C backend security boundaries (working-directory confinement, bearer auth token propagation in `cgs-cli`, input validation) and frontend UX (accessible `data-tip` tooltips, abort-safe data loading, `noopener` pop-out handling).
- Resolved live Slurm orchestrator edge cases and eliminated timing flake in the Jupyter timeout test.

## [0.6.0] - 2026-04-01

### Added
- **Pure-Rust Scientific Engine (`cgs-core`):** Adaptive sparse voxel octree (SVO) LOD streaming, exact SALSA Voronoi sightline ray-stepping, embedded CLOUDY c17.03/FG11 4D ionization tables (with approximate FG20 option), FP64 Weideman Voigt synthesis and Levenberg-Marquardt fitting, Bayesian MCMC and Skilling nested-sampling absorber inference, IGM Lyman-alpha forest and 21 cm EoR power spectra, FRB Macquart tomography, Lyman-alpha resonant MCRT, 3D MHD Fast-LIC, dust polarization and Zeeman diagnostics, spatially resolved SPS and mock JWST/HST/Rubin/Roman imaging, ALMA protoplanetary disk kinematics, supernova/kilonova/TDE/GRB multi-messenger modeling, and Arrow IPC columnar streaming.
- **Workstation Server, CLI, SDK & MCP (`cgs-server`, `cgs-cli`, `cgs_client`, `cgs_mcp_server.py`):** Modular Tokio/Axum HTTP and WebSocket server with live sightline sync, headless CLI, Python/Jupyter SDK, and Model Context Protocol server.
- **Interactive 3D Observatory & Desktop App (`ui/`, `src-tauri/`):** Zero-framework TypeScript/WebGL2/WebGPU plus Tauri 2.0 application featuring the 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), 4-tab workspace (`3D View`, `2D Maps`, `Spectra`, `Studio`), Labs Hub, 47 Dual-Engine Astronomy Toolkits, Tactile Elevated Design System (Atomic Obsidian Dark / Alabaster Light), 6-Style live-switchable Icon System, and Guided Science Workflows.
- **Reproducibility & Interoperability:** Tamper-evident `.cgsproj.json` project bundles, IVOA VOTable/SAMP/TAP integration, FITS/CSV/LaTeX/PNG exports, and automated static UI and documentation invariant checks (`scripts/audit_ui_invariants.py`, `scripts/tests/test_docs_accuracy.py`).

### Changed
- Unified the local HDF5 (Rust) 3D viewport on the exact `viewer3d.js` + `raymarch.js` engine with live sightline synchronization.
- Completed HaloSight branding and canonical repository metadata parity across `Cargo.toml`, `ui/package.json`, `src-tauri/tauri.conf.json`, `python/cgs_client/pyproject.toml`, and `CITATION.cff`.

## [0.5.0] - 2026-03-15

### Added
- Expanded multi-scale astrophysical toolkits, 2D projected field maps, sightline `T-n_H` phase diagrams with CLOUDY contours, and radial `N(b)` / covering-fraction diagnostics.
- Added hosted simulation suite browsing across TNG50-1, FIRE-2, EAGLE/SWIFT, SIMBA, RAMSES, and Enzo/FOGGIE cutouts alongside local HDF5 streaming.

## [0.4.0] - 2026-02-20

### Added
- Introduced 16-ion UV/EUV/X-ray synthetic absorption spectra grid with instrumental LSF convolution (HST/COS, Keck/HIRES, XRISM), per-ion Voigt component decomposition, apparent optical depth (AOD), and `Delta v_90` kinematics.
- Added initial Python live client and batch headless CLI workflows.

## [0.3.0] - 2026-01-25

### Added
- Added WebGL2 3D volumetric raymarching viewport linked to interactive quasar sightline placement and real-time column density readouts.

## [0.2.0] - 2026-01-10

### Fixed
- Fixed Tauri `beforeBuildCommand` working directory resolution and Linux desktop release packaging dependencies.

## [0.1.0] - 2026-01-01

### Added
- Initial public prototype of the Rust (`cgs-core`, `cgs-server`, `cgs-cli`), TypeScript/WebGL2 (`ui/`), and Tauri 2.0 circumgalactic medium visualization and synthetic spectroscopy workbench.

[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/tanmay-starslab/halosight/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/tanmay-starslab/halosight/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tanmay-starslab/halosight/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tanmay-starslab/halosight/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tanmay-starslab/halosight/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tanmay-starslab/halosight/releases/tag/v0.1.0
