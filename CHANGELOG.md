# Changelog

All notable changes to **HaloSight** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **UI owner rules and WCAG 2.2 AA:** toolkit canvas labels with raw ASCII math (`log10`, `T_dust`, `Lsun`, `t_quench`) go through `drawMathText`; count badges removed; the Bayesian absorber primary button uses the theme accent (4.80:1 dark, 8.86:1 light); 40 controls raised to 24 px (SC 2.5.8). `scripts/audit_ui_invariants.py` now enforces these rules plus no emoji and no gradient text, and scans `portals/shared`.
- **Fe XVII 15.01 atomic data:** f = 2.31 and Gamma = 2.28e13 s^-1 from the NIST ASD (EBIT f = 2.32 +/- 0.17, Kuehn et al. 2022) in the synthesis, fitter and UI tables. The old pair (2.49, 2.70e13) matched no source.

### Added
- `ScaleLinePreset::sightline_length_kpc` scale default sightline lengths and the THOR/SALSA validation note `docs/VALIDATION_THOR_SALSA.md` (also in the `/docs` portal).
- Spectrum-by-spectrum comparison against published SALSA TNG50-1 spectra: `scripts/build_salsa_compare_fixture.py`, `crates/cgs-core/tests/salsa_spectrum_compare.rs`, `docs/VALIDATION_SALSA_SPECTRA.md`.

### Changed
- The default server ray (`/api/spectrum` without `ray`), the UI live ray and the 3D View sightline overlay use the per-scale sightline length (2 R for CGM/ICM, one box crossing for ISM/IGM) instead of 1.1 x box.

## [0.8.2] - 2026-12-03

### Fixed
- **Desktop `/docs` Documentation Portal End-to-End:** Resolved bundled `docs-site` directory lookup across all Tauri v2 `.app`/`.dmg`/Linux/Windows layouts (`resolve_docs_dir` + `.with_docs_dir(...)` on the embedded `cgs-server`), routed `openDocsPortal` and all fallback `/docs/` openers through `toServerAssetUrl` without appending bearer tokens to public `/docs` routes, wired `HaloSight Documentation` in the native macOS/desktop `Help` menu and `TopHeader` `Help` dropdown, allowed embedded sidecar origins in `FloatingWindowManager.buildPopOutUrl`, and wired `Back to HaloSight Workbench` inside floating `/docs` windows to close the floating window cleanly instead of hitting loopback root.

### Added
- **Live 3D Exposure & UI Brightness Controls:** Added a quick-access Brightness & Exposure popover on the 3D Viewport camera preset rail (`Viewport3D.ts`) and matching sliders in `Settings -> Appearance`, backed by persisted `viewportExposure` and `uiBrightness` preferences in `settingsStore` and expanded `[0.3, 4.0]` GPU post-FX exposure range across all 3D scale portals.

## [0.8.1] - 2026-12-03

### Fixed
- **macOS Desktop `.dmg` 3D Viewport & WKWebView Auth/CSP (#1382):** Unblocked the embedded 3D WebGL2/WebGPU viewport iframe on macOS Apple Silicon and Intel `.dmg` builds by passing the session auth token cleanly across the WKWebView iframe boundary and updating Tauri's Content Security Policy (`frame-src` / `connect-src`) for local sidecar communication.

### Changed
- **Core Physics Performance Batches 70–71 (#1378, #1380):** Optimized `halotools_toolkit`, `pyigm_toolkit`, `swift_toolkit`, `mock_sps`, `eazy_sextractor_toolkit`, `chem_evo`, `habitability_ebm`, `gizmo_fire_toolkit`, `arepo_sublink_toolkit`, and `multisim_compare` in `cgs-core` while preserving strict numerical parity.

## [0.8.0] - 2026-12-03

See [docs/V0_8_0_RELEASE_NOTES.md](docs/V0_8_0_RELEASE_NOTES.md) for the full narrative release notes, benchmark summaries, and PR index covering all 114 pull requests merged since `v0.7.0`.

### Added
- **Calm Graphite Workbench UX & Zero-CDN `/docs` Portal:** Introduced Calm Graphite surfaces, quiet chrome, and surface-integrated default icons (#1117), predictable workspace navigation with an explicit Split View toggle (#1121), modal/floating-window cohesion (#1119), Home/Overview and left-rail declutter (#1139), remaining view polish (#1161), global Guided/Advanced experience mode with a dynamic status bar (#1155), desktop Hands-Free head/hand tracking parity with sensitivity control (#1154), and zero-friction AI auth discovery (#1176). Shipped the full searchable zero-CDN documentation website and in-app `/docs` portal (#1124), expanded with macOS & Offline-Pack guides (#1161), Astro-3DGS / 2D Maps / DS9 / Literature / CLOUDY `c23.01` / IFU documentation (#1202), community tone refresh & 1-command macOS DMG builder (#1143), public `README.md` release polish (#1314), `v0.8.0` version/packaging alignment & release notes (#1273, #1316), and JOSS/Zenodo archival metadata (#1172).
- **Google-Earth Progressive 3D LOD (`CGSPACK1`) & Offline Data Packs:** Added the `CGSPACK1` offline volume packfile engine in `cgs-core` (#1133), Python `64^3` preview pack builder (#1134), self-hosting simulation pack validator (#1189), server lookup endpoints (`/api/packfile/status`, `/api/packfile/entry`) (#1153), and Offline Data Packs & Local Cache Manager Settings UI (#1136). Added progressive multi-resolution 3D LOD streaming (#1141), non-center-fixed SVO refinement with an IGM-to-galaxy zoom-in LOD planner (#1178), and an adaptive 60/30/24 FPS device-tier governor with WebGPU fallback (#1174).
- **Training-Free Moment-Conserving Hierarchical Astro-3DGS (`CGSSPLT1` — Strict `3D / 2D Only` Boundary):** Added the pure-Rust Astro-3DGS core engine and 64-byte `CGSSPLT1` binary format (#1191), training-free hierarchical moment-conserving merger (exact 0th mass, 1st center-of-mass, and 2nd anisotropic covariance conservation `< 1e-12` in `f64`) with prefix-streaming API (#1222), WebGPU WGSL compute EWA splatting pipeline with automatic WebGL2 hardware-accelerated instanced fallback (#1223, #1183), Render Engine Mode & Radiative Transfer selector UI (#1205), live viewport stage controller integration with dataset-bound pack selection & live reload (#1251), Python `CGSSPLT1` pack builder & exact analytical 1D sightline extractor (#1201), the reproducible Astro-3DGS vs. Grid/SPH benchmark harness (`scripts/benchmark_astro_3dgs.py`, #1214) with real FIRE-2 / TNG50 / EAGLE `--hdf5` snapshot mode (#1234), `/api/splats/benchmark-summary` live server endpoint (#1266), automated scientific boundary tests (#1283), and the *Astronomy & Computing* `elsarticle` methods manuscript (`paper/ac_astro3dgs/`, #1267) with its reproducible figure & LaTeX table generator (#1274). Astro-3DGS is 100% training-free and strictly scoped to real-time 3D & 2D rendering only; 1D QSO absorption spectroscopy remains 100% on native simulation particles and Voronoi cells.
- **Crisp `yt`-Grade 2D Maps & SAOImage DS9 Parity:** Added real `256^3` simulation volume cube 2D `ProjectionPlot` & `SlicePlot` rendering (#1187) with Calm Graphite colorbar/scalebar contrast polish (#1236), plus SAOImage DS9 `.reg` region parser/exporter and multi-frame Blink comparator (#1157).
- **Multi-Instrument Synthetic IFU, CLOUDY `c23.01`, Drishti 2D TF & 46-Toolkit Contracts:** Added the multi-instrument synthetic IFU spectroscopy data-cube engine (`MUSE`, `KCWI`, `JWST/NIRSpec`, `XRISM`) (#1163), CLOUDY `c23.01` / FG20 external HDF5 ionization grid loader and line-specific emissivity (#1175), Drishti-inspired 2D gradient-magnitude transfer function & scientific shading presets (#1181) wired into Render Studio (#1200), 3D TF histogram range drag & 20/45 deg/s orbit speed parity (#1160), X-ray/Cold-ISM scale presets & THOR/SALSA 2025 validation benchmarks (#1179), TNG API key persistence & SALSA catalog hardening (#1159), structured literature table ingestion (#1180), and 46-toolkit upstream scientific provenance & contract verification (#1188).
- **Public GitHub Actions CI Parity & `v0.8.0` Smoke Suite:** Unlocked full 4/4 green GitHub Actions CI matrix parity (#1294) and added the automated `v0.8.0` end-to-end smoke test suite (#1300).

### Changed
- **Frontend Bundle & Modular CSS Diet:** Reduced entry JS bundle below 750 kB (#1120) and below 700 kB to `663.8 kB` with zero Vite chunk warnings (#1192). Reduced entry CSS from `> 600 kB` down to **`162.30 kB`** (`24.95 kB` gzip, 0 Vite warnings) via lazy-loaded modular CSS extraction across Parts 4–16 (#1216, #1229, #1238, #1249, #1253, #1269, #1278, #1292, #1302, #1307, #1320, #1326), splitting Studio styles across 85 CSS files.
- **50+ `cgs-core` Performance Optimization Batches:** Completed 33 additional Core Perf batches since `v0.7.0` — Batches 26–55 & 57–59 (#1115, #1137, #1144, #1198, #1203, #1211, #1218, #1221, #1233, #1226, #1241, #1237, #1239, #1261, #1260, #1254, #1263, #1262, #1282, #1281, #1289, #1291, #1296, #1298, #1310, #1312, #1318, #1322, #1324, #1330, #1334, #1338, #1345) across `cgs-core` physics engines and toolkits while preserving `<= 1e-12` numerical parity.

### Fixed
- **P0 3D & UI/UX Clearance Fixes:** Set **3D View** as the default workspace mode (#1284), compacted the StatusBar GPU label with hover hardware specifications (#1276), eliminated 3D viewport HUD scalebar and LOD loading indicator overlap with a single unified LOD status pill (#1220), initialized and guarded `uBoxHalf` uniforms across the ICM, IGM, and ISM 3D portals (#1248), cleared IGM sub-halo popover (`.v3d-halo-hud`) and `.v3d-back-cosmic` layout/z-index collisions (#1259), completed **Audit 64A** resolving all 14 cross-portal overlap, z-index, and WCAG AA contrast findings (#1308), and resolved Render Studio defaults, sticky user settings, and continuous orbit behavior (#1138).
- **Astro-3DGS Hardening (Audit 63A):** Enforced byte-exact cross-language `CGSSPLT1` wire alignment, GPU Beer-Lambert `opacity_kappa` radiative transfer parity, and DoS/NaN/WebGPU leak fixes (#1286).
- **GPU Leaks, Concurrency, Security & Hygiene Audits:** Fixed 3D viewer GPU leaks, stale `requestAnimationFrame` callbacks, and async/camera races (#1156, Audit 59A); hardened server/UI concurrency, SSE caps/cleanup, `AbortController`, and timer/listener lifecycles (#1151, Audit 58A); completed security, memory & physics hardening (#1206, Audit 60A), UI/UX overlap, WCAG contrast, state consistency & raw `title` cleanup (#1243, Audit 62A), and public-repo path hygiene cleanup (#1332, Audit 65A).
- **Astrophysics Physics & Numerical Precision Audits:** Resolved physics and conservation-law findings across Toolkits 1–15 (#1116), core science labs (#1130), profiles & ionization (#1142, Audit 56C), and Audit 61A's 9-finding precision pass including `synthetic_ifu` joint absorption quadrature, uncapped narrow-line support partitioning, native throughput calibration, and dilated moment masking (#1240).

## [0.7.0] - 2026-12-02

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
- **Interactive 3D Observatory & Desktop App (`ui/`, `src-tauri/`):** Zero-framework TypeScript/WebGL2/WebGPU plus Tauri 2.0 application featuring the 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), 4-tab workspace (`3D View`, `2D Maps`, `Spectra`, `Studio`), Labs Hub, 46 Dual-Engine Astronomy Toolkits, Tactile Elevated Design System (Atomic Obsidian Dark / Alabaster Light), 6-Style live-switchable Icon System, and Guided Science Workflows.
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

[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.8.2...HEAD
[0.8.2]: https://github.com/tanmay-starslab/halosight/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/tanmay-starslab/halosight/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/tanmay-starslab/halosight/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/tanmay-starslab/halosight/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/tanmay-starslab/halosight/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/tanmay-starslab/halosight/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tanmay-starslab/halosight/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tanmay-starslab/halosight/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tanmay-starslab/halosight/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tanmay-starslab/halosight/releases/tag/v0.1.0
