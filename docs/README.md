# HaloSight — Documentation Hub

Find the right guide by what you want to do.

## Audience-Routed Index

| If You Want To... | Start Here |
| :--- | :--- |
| Install, browse all 945 objects, cast sightlines, and learn keyboard shortcuts | **[docs/GUIDE.md](GUIDE.md)** |
| Master the 4-workspace Pro-Studio UX, SSH/remote anti-lag architecture, and 4-way Hosted Option B parity | **[docs/PRO_STUDIO_AND_REMOTE_PERF.md](PRO_STUDIO_AND_REMOTE_PERF.md)** |
| Deploy via Docker, Apptainer/Slurm HPC (Sol, Perlmutter, Frontera), reverse proxy, or `pip install` | **[docs/DEPLOYMENT.md](DEPLOYMENT.md)** |
| Cite simulations, verify CLOUDY `c17.03` (FG11) / `c23.01` (FG20) LUT accuracy, or review physical limits | **[USEOFDATA.md](../USEOFDATA.md)** and **[CITATION.cff](../CITATION.cff)** |
| See which 46 Dual-Engine Toolkits execute upstream packages vs. native Rust | **[docs/TOOLKIT_UPSTREAM_MATRIX.md](TOOLKIT_UPSTREAM_MATRIX.md)** |
| See, per toolkit, the engine a default Run and a requested upstream Run used, from the server's own engine route | **[docs/TOOLKIT_ENGINE_STATUS.md](TOOLKIT_ENGINE_STATUS.md)** |
| Inspect measured live latency, gzip compression, and hosted raycast verification on `sc021` | **[docs/UPSTREAM_BENCHMARK_MATRIX.md](UPSTREAM_BENCHMARK_MATRIX.md)** |
| Understand `fast` vs. mass-conservative `exact_cubic` / `exact_wendland` SPH deposition | **[docs/SPH_DEPOSITION.md](SPH_DEPOSITION.md)** |
| Check or override the 3D quality tier (Mac "Apple GPU", low/mid/high, context loss) | **[docs/GPU_TIER.md](GPU_TIER.md)** |
| See what WebGL2 and WebGPU each draw in the 3D view, and on which platforms | **[docs/GPU_BACKENDS.md](GPU_BACKENDS.md)** |
| Choose how a sightline integrates particles or cells | **[docs/SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md)** |
| Set 2D map pixel limits, nearest-bin method, kernel scale, and smoothing | **[docs/MAPS_API.md](MAPS_API.md)** |
| Try native-resolution detail on zoom (pilot, one TNG50 subhalo) | **[docs/hybrid-zoom.md](hybrid-zoom.md)** |
| Add a simulation or data set, or change one, without losing anything (registry, conformance check, upload order, rollback) | **[docs/ADDING_A_DATASET.md](ADDING_A_DATASET.md)** |
| Browse the audited catalog and license terms for public 3D ISM simulations (The Well, STARFORGE, CATS, TIGRESS, SILCC) | **[docs/ISM_PUBLIC_SIMULATIONS.md](ISM_PUBLIC_SIMULATIONS.md)** |
| Real cells for objects too big for one bundle (bricked packs) | **[docs/bricked-cells.md](bricked-cells.md)** |
| Review SALSA almanac catalog parity and TNG Web API subhalo search fields | **[docs/SALSA_PARITY.md](SALSA_PARITY.md)** |
| Read why each ion and line model choice was made, and how it compares with yt/Trident | **[docs/IONS_AND_LINES.md](IONS_AND_LINES.md)** |
| See what the spectra are validated against (THOR, SALSA, atomic data) | **[docs/VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md)** |
| See how line widths are set, and when to add turbulence | **[docs/LINE_WIDTHS.md](LINE_WIDTHS.md)** |
| See what the catalog holds, how the numbers are made, and where not to trust them | **[docs/DATA_AND_LIMITS.md](DATA_AND_LIMITS.md)** |
| Compare HaloSight spectra with published SALSA spectra, sightline by sightline | **[docs/VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md)** |
| See how hosted 2D maps compare with the raw cells of 12 bundles | **[docs/VALIDATION_HOSTED_MAPS.md](VALIDATION_HOSTED_MAPS.md)** |
| Run the `#[ignore]`d real-data validation suite on ASU Sol | **[docs/VALIDATION_SOL_REAL_DATA.md](VALIDATION_SOL_REAL_DATA.md)** |
| Call REST endpoints, script `/ws/live` from Python/Jupyter, or run `cgs-cli` | **[docs/API.md](API.md)** |
| Follow copy-pasteable, binary-verified `cgs` CLI recipes (`health`, `raycast`, `survey`, `map`, `volume`, `toolkit`) | **[docs/CLI_COOKBOOK.md](CLI_COOKBOOK.md)** |
| Run a batch survey from a spec file: sightlines, spectra, Voigt fits, covering fractions, provenance (`cgs survey run`) | **[docs/BATCH_SURVEY.md](BATCH_SURVEY.md)** |
| Understand crate layout, invariants (C1–C6), binary wire formats, and ADRs | **[ARCHITECTURE.md](../ARCHITECTURE.md)** |
| Run a 2-minute live conference or referee demonstration | **[DEMO.md](../DEMO.md)** |
| Run or extend the 69-step Playwright visual regression &amp; a11y suite | **[docs/QA.md](QA.md)** |
| Fix macOS Gatekeeper, HDF5 bridge, WebGL2, cache, or port issues | **[docs/TROUBLESHOOTING.md](TROUBLESHOOTING.md)** |
| Review release history (`v0.8.0` narrative notes, `v0.8.1`/`v0.8.2` changelog, licenses) | **[docs/V0_8_0_RELEASE_NOTES.md](V0_8_0_RELEASE_NOTES.md)**, **[CHANGELOG.md](../CHANGELOG.md)**, and **[THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md)** |
| Browse the flat documentation index | **[docs/DOCUMENTATION.md](DOCUMENTATION.md)** |
| Turn on signed in-app updates for the desktop app (one-time key setup) | **[docs/RELEASE_SIGNING.md](RELEASE_SIGNING.md)** |
| Contribute code, build desktop installers, or check PR invariants | **[CONTRIBUTING.md](../CONTRIBUTING.md)** and **[Makefile](../Makefile)** |
| Inspect offline SVG brand tokens, icons, and paired architecture diagrams | **[assets/brand/README.md](../assets/brand/README.md)** |

---

## Visual Reference Diagrams

- **System Architecture:** [`assets/diagrams/architecture.svg`](../assets/diagrams/architecture.svg) (source: [`architecture.mmd`](../assets/diagrams/architecture.mmd))
- **Radiative-Transfer Physics Pipeline:** [`assets/diagrams/physics-pipeline.svg`](../assets/diagrams/physics-pipeline.svg) (source: [`physics-pipeline.mmd`](../assets/diagrams/physics-pipeline.mmd))
- **3-Way Linked Brushing Bridge:** [`assets/diagrams/brushing-bridge.svg`](../assets/diagrams/brushing-bridge.svg) (source: [`brushing-bridge.mmd`](../assets/diagrams/brushing-bridge.mmd))
