# HaloSight — Documentation Index

The monolithic `docs/DOCUMENTATION.md` has been organized into focused, audience-routed documents so researchers, developers, and referees can jump straight to what they need:

- **[docs/README.md](README.md)** — Master documentation hub
- **[docs/GUIDE.md](GUIDE.md)** — Complete user guide, 945-object catalog, 3D layers, spectra, analysis &amp; keyboard shortcuts
- **[docs/PRO_STUDIO_AND_REMOTE_PERF.md](PRO_STUDIO_AND_REMOTE_PERF.md)** — 4-Workspace Pro-Studio UX, SSH/remote anti-lag architecture (`CompressionLayer`, `StatusProbeCache`, `RequestCoalescer`, `scheduleIdleWarmup`) &amp; 4-way Hosted Option B parity reference
- **[docs/DEPLOYMENT.md](DEPLOYMENT.md)** — Docker, Apptainer/Slurm HPC (`halosight-hpc`), reverse-proxy auth/CORS &amp; Python SDK deployment
- **[docs/API.md](API.md)** — HTTP REST, `/ws/telemetry`, `/ws/live` JSON-RPC 2.0, `cgs_client`, MCP &amp; `cgs-cli` reference
- **[docs/CLI_COOKBOOK.md](CLI_COOKBOOK.md)** — Verified power-user `cgs` CLI recipes (`health`, `inspect`, `raycast`, `survey`, `map`, `volume`, `backends`, `toolkit`, `--json`, `--hi-model`, `--salsa-compat`)
- **[docs/BATCH_SURVEY.md](BATCH_SURVEY.md)** — Batch survey from one spec file (`cgs survey run`): sightline rules, Voigt fits, covering fractions, resume, Slurm, provenance
- **[docs/TOOLKIT_UPSTREAM_MATRIX.md](TOOLKIT_UPSTREAM_MATRIX.md)** — Live execution matrix for all 46 Dual-Engine Toolkits &amp; upstream workbenches
- **[docs/TOOLKIT_ENGINE_STATUS.md](TOOLKIT_ENGINE_STATUS.md)** — Generated engine status for all 46 toolkits: default Run versus requested upstream Run
- **[docs/UPSTREAM_BENCHMARK_MATRIX.md](UPSTREAM_BENCHMARK_MATRIX.md)** — Live-server latency, gzip compression &amp; `#2172` hosted raycast verification matrix (`sc021`)
- **[docs/SPH_DEPOSITION.md](SPH_DEPOSITION.md)** — Fast vs. mass-conservative `exact_cubic` / `exact_wendland` 2D/3D SPH kernel deposition
- **[docs/GPU_TIER.md](GPU_TIER.md)** — 3D quality tier by device, the Mac "Apple GPU" rule, override and context-loss behaviour
- **[docs/GPU_BACKENDS.md](GPU_BACKENDS.md)** — What WebGL2 and WebGPU each draw in the 3D view, when the WebGPU overlay turns on, platform table
- **[docs/MAPS_API.md](MAPS_API.md)** — 2D map pixel limits and errors, nearest-bin method, kernel scale, smoothing
- **[docs/hybrid-zoom.md](hybrid-zoom.md)** — Native-resolution detail on zoom (pilot, one TNG50 subhalo)
- **[docs/ADDING_A_DATASET.md](ADDING_A_DATASET.md)** — Registry, conformance check, upload order and rollback for any new or changed dataset
- **[docs/ISM_PUBLIC_SIMULATIONS.md](ISM_PUBLIC_SIMULATIONS.md)** — Audited catalog, access URLs, HDF5 schema, and license status of public 3D ISM simulations
- **[docs/dataset_cards/](dataset_cards/README.md)** — Ready-to-upload Hugging Face dataset cards with each simulation's own data terms
- **[docs/bricked-cells.md](bricked-cells.md)** — Real cells for objects too big for one bundle (bricked packs)
- **[docs/SALSA_PARITY.md](SALSA_PARITY.md)** — Live SALSA almanac catalog parity &amp; IllustrisTNG Web API subhalo search fields
- **[docs/IONS_AND_LINES.md](IONS_AND_LINES.md)** — Why CLOUDY c23.01 / FG20, self-shielding, grid interpolation error, abundances, the line list, and the yt/Trident comparison on real sightlines
- **[docs/VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md)** — Closed-form THOR/SALSA absorption, Voigt &amp; curve-of-growth validation
- **[docs/LINE_WIDTHS.md](LINE_WIDTHS.md)** — Line widths: thermal by default, when to add turbulence, and lines narrower than a pixel
- **[docs/VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md)** — Sightline-by-sightline comparison against published SALSA TNG50-1 spectra
- **[docs/VALIDATION_HOSTED_MAPS.md](VALIDATION_HOSTED_MAPS.md)** — Hosted 2D maps against the raw cells of 12 bundles
- **[docs/VALIDATION_SOL_REAL_DATA.md](VALIDATION_SOL_REAL_DATA.md)** — Real-data validation suite on ASU Sol (`CGS_SOL_DATA_DIR`)
- **[docs/QA.md](QA.md)** — 69-step Playwright visual regression, accessibility &amp; SSD cache QA harness
- **[docs/RELEASE_SIGNING.md](RELEASE_SIGNING.md)** — One-time key setup for signed in-app updates
- **[docs/TROUBLESHOOTING.md](TROUBLESHOOTING.md)** — Symptom-first troubleshooting guide
- **[docs/V0_8_0_RELEASE_NOTES.md](V0_8_0_RELEASE_NOTES.md)** — Narrative `v0.8.0` release notes (see **[CHANGELOG.md](../CHANGELOG.md)** for `v0.8.1`, `v0.8.2`, and `[Unreleased]`)
- **[ARCHITECTURE.md](../ARCHITECTURE.md)** — System invariants (C1–C6), crate/UI map, binary wire contracts &amp; ADRs 1–7
- **[USEOFDATA.md](../USEOFDATA.md)** — ApJ/JOSS simulation DOIs, CLOUDY `c17.03` (FG11) &amp; `c23.01` (FG20) provenance &amp; physical limitations
- **[DEMO.md](../DEMO.md)** — Timed 2-minute conference &amp; referee demo script
- **[CHANGELOG.md](../CHANGELOG.md)** — Full Keep-a-Changelog history through `v0.9.4` and `[Unreleased]`
- **[THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md)** — Third-party software &amp; data license notices
- **[CONTRIBUTING.md](../CONTRIBUTING.md)** — Development workflow, invariants &amp; PR checklist
