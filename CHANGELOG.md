# Changelog

All notable changes to **HaloSight** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.0] - 2026-12-09

Condensed list; the full pre-release entries are in `docs/releases/0.9.0-detailed-notes.md`.

### Added
- Bricked real cells over HTTP range reads (`cgs-bricked/1`): objects too big for one CGS1 (ICM clusters, IGM boxes, oversize CGM objects) get a Morton-ordered pack (`gas.cgsb`, `gas.cgsb-idx`, `gas.cgsb.json`, written by `cargo
- Real upstream dsps and galapy-fit run end to end (r4-dsps-galapy): the GalaPy workers called `GXY.sed()` and dotted `set_parameters` keys that galapy-fit 0.6 does not have, so every run silently fell back to the preview
- Hosted real-cell bundles above 512 MiB: `POST /api/hosted/raycast` streams a `gas.cgs1` to disk under `CGS_HOSTED_MAX_BUNDLE_MB` (default 16 GiB, never above `CGS_CACHE_MAX_MB`) and refuses with 413, from the
- Batch builder and uploader for the real gas cells of every hosted CGM object: `scripts/build_hosted_cells_batch.py plan SUITE` writes a Slurm array (public partition, memory tiers, no node pinning) that builds each object's gas-only `gas.cgs1` in
- Real gas cells for hosted custom rays on TNG50-1 subhalo 488530: `scripts/build_hosted_cells.py` builds an object's `gas.cgs1` from its real cutout (every cell, per-cell `GFM_Metals` and `X_H`, snapshot H I) in the viz-pack frame the
- `cgs-cli` 2D/3D hosted CGM sightline grid sweeps and JSON summary export: added `--azimuth-list` for 2D azimuthal-radial sightline grid sweeps and `--inclination-list` + `--summary-json` for 3D inclination-azimuth-impact-parameter sweeps on (#2395, #2498)
- Pure-Python SDK astrophysics library integrity auditor and 6-domain catalog: added stdlib-only `scripts/verify_python_sdk_astro_library.py` (with `scripts/tests/test_verify_python_sdk_astro_library.py`, #2559) enforcing zero third-party imports, (#2532, #2559)
- Remote/SSH anti-lag, TTL caching, and transport verification: added server-side `StatusProbeCache` (`crates/cgs-server/src/cache.rs`) with `x-cgs-cache` (`HIT`/`MISS`) headers and `?refresh=true` bypass delivering a verified (#2201, #2209, #2217, #2221, #2231, #2236)
- 4-way Hosted Option B parity across MCP and Python SDK workflow examples: added MCP `hosted_raycast` and `refresh` cache-bypass support across `backends_status`, `envs_status`, and `toolkit_status` (`python/cgs_client/cgs_client/mcp.py`, (#2213, #2220)
- Core physics hardening and cross-language/catalog/lockfile/route parity auditors: hardened `cgs-core` ionization LUT, SPH deposition/projection, and cosmology conservation invariants (#2219, #2250, #2267, #2287, #2308)
- Python SDK pure-Python astrophysics modules (`mypy --strict`): added 13 zero-dependency pure-Python modules under `python/cgs_client/cgs_client/` with unit test suites — `diagnostics.py`, `spectra_utils.py`, `cosmology_utils.py`, (#2237, #2248, #2254, #2262, #2269, #2279, ...)
- UI Pro-Studio shimmer skeletons and semantic cursors across modals and panels: rolled out non-blocking shimmer loading skeletons and contextual semantic cursors across drawers, status bar, export/render workflows, observational/cluster panels, and (#2225, #2238, #2240, #2242, #2247, #2251, ...)
- Pro-Studio & remote performance guide and docs-site sync: added `docs/PRO_STUDIO_AND_REMOTE_PERF.md` and synced `docs-site/index.html` with the latest Pro-Studio UX, remote/SSH caching, and parity capabilities (#2224, #2235)
- Pro-Studio UX parity across 3D Viewport, Spectra, Analysis, and Shortcut Discovery: added 50-snapshot bounded camera Undo/Redo (`CameraHistory`), smooth fly-to transitions, and interactive adaptive DPR in `Viewport3D` (#2194, #2195, #2197, #2206)
- Python SDK & CLI Hosted Option B raycast, gzip, and refresh parity: added `CgsClient.hosted_raycast()` (`POST /api/hosted/raycast`, 113 public methods), automatic gzip decompression, and `toolkit_status(refresh=True)` in (#2200, #2203)
- Live upstream toolkit matrix & hosted raycast benchmark harness: added stdlib-only `scripts/verify_live_upstream_matrix.py` verification/latency benchmark harness and measured results in `docs/UPSTREAM_BENCHMARK_MATRIX.md` (#2193)
- Hosted Option B HF CGS1 custom raycasting: added `POST /api/hosted/raycast` for custom sightline raycasting against hosted Hugging Face Option B CGS1 snapshots (#2172)
- External local-binary execution bridges for RT, Spec/Morph, and Sim codes: hardened local-binary execution bridges with path confinement, provenance reporting, and `/upstream` parity across RT (`CLOUDY`, `SKIRT`, `RASCAS`, `THOR`), (#2161, #2163, #2165)
- 2D Maps full-width canvas, aperture Undo/Redo/Clear, and 14-colormap colorbar studio: introduced a full-width adaptive 2D Maps layout with a collapsible desktop inspector rail, an aperture Undo/Redo/Clear history stack with 60 fps `rAF` drag/resize, and a (#2174, #2176, #2182)
- Contextual action cursors and non-blocking loading UX: added contextual action-defined cursors across all interactive panes and non-blocking stale-while-revalidate loading with `AbortController` request cancellation (#2178, #2180)
- CLI cookbook, 35/46 MCP real-upstream parity, and Python SDK parity: added `cgs health`, `map`/`volume` aliases, `--salsa-compat`, CLI E2E tests, and `docs/CLI_COOKBOOK.md` (#2146, #2153, #2166)
- Physics & atomic accuracy regression suites: added `astropy.cosmology` golden parity tests across $z \in [0, 15]$, emissivity bounds/temperature-peak/metallicity-scaling/continuity tests, SO(3) conservation and (#2142, #2149, #2158, #2159)
- Direct real `uv`-managed upstream execution across 35/46 toolkits: expanded direct `/api/toolkits/<slug>/run` (and `/upstream`) dispatch to 35 of 46 toolkits (`agama`, `arepo-sublink`, `bagpipes`, `camb-class`, `cigale`, `colossus`, (#2109, #2115, #2118, #2120, #2122, #2127, ...)
- 2D Maps L1–L4 untruncated hosted zoom and expanded `tng50-viz/2` cubes + hosted PV: enabled 2D Maps to zoom into finer hosted `L1–L4` volume levels without truncating projected columns, and added `rho`, velocity-moment, `O VIII`, `P_th`, and `K` cubes (#2074, #2098)
- SPICE `salsa_compat` mode, explicit `--hi-model` provenance, and opt-in FG20 self-shielding: added opt-in `salsa_compat` mode reproducing SALSA `5fa2162`, explicit `--hi-model` override/provenance with `NeutralHydrogenAbundance` in default TNG presets, and (#2101, #2104, #2105)
- Real-tools Wave 3g for Agama, Athena++/PLUTO, halox, RAMSES, and ROCKSTAR: upgraded `AgamaToolkitModal`, `AthenaToolkitModal`, `HaloxToolkitModal`, `RamsesToolkitModal`, and `RockstarToolkitModal` with real CSV/TSV/ECSV/JSON/FITS/HDF5 user file (#1792)
- Real-tools Wave 3d for galpy/gala, PyNeb, linetools, pynbody/tangos, and Trident/yt: upgraded `GalpyToolkitModal`, `PynebToolkitModal`, `LinetoolsToolkitModal`, `PynbodyToolkitModal`, and `TridentYtToolkitModal` with shared (#1779)
- Real-tools Wave 3f for rbcodes, VPFIT/VoigtFit, THOR, SMART, XSPEC/Sherpa, and Powderday/Firefly: upgraded `RbcodesToolkitModal`, `VpfitToolkitModal`, `ThorToolkitModal`, `SmartToolkitModal`, `XspecToolkitModal`, and `PowderdayToolkitModal` with real (#1793)
- Real-tools Wave 3E for Bagpipes, Prospector, DSPS, GalaPy, grizli, and PIANISTpy: upgraded `BagpipesToolkitModal`, `ProspectorToolkitModal`, `DspsToolkitModal`, `GalapyToolkitModal`, `GrizliToolkitModal`, and `PianistpyToolkitModal` with shared (#1794)
- RT & simulation toolkit real-data upload, honest provenance, and hand-off: added a bounded, path-safe `POST /api/toolkit-upload/inspect` server endpoint supporting real HDF5 (magic check + `h5py` inspection), FITS (80-byte HDU header parsing (#1728)
- Real-tools Wave 3a for COLOSSUS, halotools/halomod, pyigm, CAMB/CLASS, and CIGALE: upgraded `ColossusToolkitModal`, `HalotoolsToolkitModal`, `PyigmToolkitModal`, `CambClassToolkitModal`, and `CigaleToolkitModal` with shared CSV/TSV/ECSV/JSON/FITS user (#1727)
- CLI, MCP, and agentic tool bus parity for managed-env labs, 2-point sightlines, and FITS exports: added `cgs envs` (`status`, `install`, `update`, `repair`, `remove`, `clear-cache`), `cgs labs` (`list`, `inspect`, `run`, `jobs`, `job`), two-point `cgs raycast (#1712)
- uv without a separate install: when no uv is found, the first managed-environment install fetches the uv pinned in `toolkits/envs/uv-pins.txt` (0.12.19, a sha256 per platform, static musl build on (#1633)
- Spectra: Fitted components: a switch in Spectrum Layers fits every shown ion of the current ray (hosted, local or custom) with the Rust LM fitter (`/api/spectra/auto-deblend`) (#1623)
- Shared lab framework, PyNeb first: a toolkit is a manifest (`toolkits/<id>/toolkit.toml`) plus an adapter that calls the upstream package (#1546)
- Shell in the Terminal workbench: a real pseudo-terminal (`portable-pty` on the server, xterm.js in the UI) at `GET /api/terminal/pty`, behind the same opt-in, loopback and token gates as the command
- Install from Settings > Backends: `POST /api/backends/install` runs `pip install --require-virtualenv --isolated` for a catalog package in the server's venv and streams pip's output
- Lossless binary responses for `/api/ray/cast`, `/api/spectrum`, `/api/ray/bundle`, `/api/maps/render` and `/api/projections/map` via `Accept: application/x-cgs-bin`. Float arrays are sent as raw f64, or as f32 when every value is exactly representable in f32, and `null` is sent as NaN. A 16-ion 2001 px spectrum drops from 3.6 MB to 1.6 MB and a 4 x 512^2 map from 11.7 MB to 4.2 MB. The UI requests binary, the Python SDK offers `binary=True`, and JSON stays the default
- Any 3D Cartesian format yt reads now opens in the 3D view, maps and spectra: , not only RAMSES and Enzo: FLASH, Gadget binary, AMReX, Tipsy, ytdata and others go through `yt.load` in the bridge (grid leaf cells, or SPH gas particles with their
- `GET /api/splats/range?pack=&start=&count=` returns the pack header plus one record slice (at most 1,048,575 records, under the 64 MiB response cap). The Astro-3DGS stage controller streams packs through it, so packs whose prefix used to return HTTP 413 above about 29% now load to 100%
- `ScaleLinePreset::sightline_length_kpc` scale default sightline lengths and the THOR/SALSA validation note `docs/VALIDATION_THOR_SALSA.md` (also in the `/docs` portal)
- Spectrum-by-spectrum comparison against published SALSA TNG50-1 spectra: `scripts/build_salsa_compare_fixture.py`, `crates/cgs-core/tests/salsa_spectrum_compare.rs`, `docs/VALIDATION_SALSA_SPECTRA.md`

### Changed
- Default TNG cutouts carry tracked metals: the default `cgm_minimal` preset now also requests `GFM_Metals`, so default spectra use the snapshot's element abundances with per-cell X_H instead of solar x Z (#1628, #2104)
- `cgs-server` RFC 9110 `ETag`/`304 Not Modified` caching and health uptime telemetry: added RFC 9110 `ETag` and `If-None-Match` (`304 Not Modified`) conditional caching on `GET /api/envs` (`crates/cgs-server/src/envs.rs`, (#2396)
- Path-Filtered Tiered CI and `cargo-nextest`: introduced path-filtered tiered CI workflows, `cargo-nextest` execution, nightly full-matrix scheduling, and a unified `CI Required Gate` (#2184)
- `cgs-core` hot-path and UI bundle/rAF performance optimizations: optimized `cgs-core` raycast, ionization, Voigt, and volume hot paths (#2152, #2171)
- Binary payload streaming encoder, remaining endpoints, and zero-copy typed arrays: `crates/cgs-server/src/binary_payload.rs` now streams `CGSBIN01` responses directly through a custom `serde::Serializer` instead of allocating a `serde_json::Value` tree (#1522)
- Persistent Python HDF5 bridge worker: `scripts/hdf5_mmap_bridge.py --bridge-worker` and `crates/cgs-server/src/bridge_worker.rs` keep `numpy`, `h5py`, and `scipy.spatial` warm across cache-miss HDF5 opens (#1547)
- `scripts/sync_portals.sh` cannot destroy HaloSight portal work: a full sync now builds in a staging dir and swaps in only when every copy succeeded, the synced trees are under the 15 MiB budget (enforced), and no HaloSight-modified
- Re-opening a native HDF5 snapshot with the same file, selection and bridge reuses the cached bridge output (`<cache_dir>/snapcache`, own LRU budget `CGS_SNAP_CACHE_MAX_MB`, default 8192, `0` disables). It does not rerun the Python bridge: a 1.18M-cell TNG50 cutout re-opens in 2.4-4 s instead of 19 s. Any change to a shard's size or mtime, or to the bridge code, misses the cache. Output larger than the whole budget is not cached
- `c23-fg20` now evaluates an embedded CLOUDY c23.01 / FG20 ionization table (102,480 single-zone models, same temet deck and axes as the c17.03 table, generated by `scripts/cloudy_c23_fg20_grid.py`) instead of hand-set offsets applied to the c17.03 table. Labels read "CLOUDY c23.01 / FG20"
- The default server ray (`/api/spectrum` without `ray`), the UI live ray and the 3D View sightline overlay use the per-scale sightline length (2 R for CGM/ICM, one box crossing for ISM/IGM) instead of 1.1 x box

### Fixed
- Exact CLOUDY c23.01 O II/O III/N II fractions replace the uncited O II/O III proxy: packed `cloudy_ions_extra_c23_fg20.bin` from the same grid as `cloudy_ions_16_c23_fg20.bin`, so c23-fg20 [O II] 3727, [O III] 5007 and [N II] 6583 use CLOUDY stages (#2780)
- CI gate fails on wrongly skipped jobs, Python tests run for UI and Tauri changes: the Python job of `.github/workflows/ci.yml` now also runs for `ui/` and `src-tauri/` changes, because `scripts/tests` audits them (#2773)
- `cgs-core` numerical and physics invariant hardening across lensing, dust/SED, nebular, cooling, halo, outflow, Grackle, and absorber modules: hardened edge-case guards, physical bounds, and finite-value invariants across `dust_pol`, `jwst_nebular`, `lensing`, `lenstronomy_toolkit`, `nebular_sed`, and (#2368, #2522)
- Release-readiness `title=` scanner and `FitsWorkspace` duplicate declaration fixes: removed the duplicate `canvasStageEl` field declaration/assignment in `ui/src/components/FitsWorkspace.ts`, and replaced `RAW_TITLE_ATTR_RE` with (#2187, #2189)
- Morton (2003) atomic damping audit: audited Morton (2003) atomic data in `cgs-core` and fixed multi-branch radiative damping constants (#2158)
- Python SDK WebSocket thread safety and retry/timeout hardening: hardened `cgs_client` WebSocket streaming, retry/timeout handling, and thread safety (#2145)
- FITS, HDF5, CSV, LaTeX, and BibTeX upload/export hardening: hardened FITS/HDF5/CSV/JSON upload and export round-trips and FITS/CSV/LaTeX/BibTeX export pipelines with binary E2E coverage (#2156, #2170)
- 46/46 honest header provenance pills and 8 external binary env-var probes: completed honest `Analytical Preview` vs `Real Upstream` header provenance pills across all 46 toolkit modals and added env-var + `PATH` external binary discovery parity (#2125, #2131)
- 201/201 feature-tree audit completion and full CLI/MCP/SDK parity: closed all remaining audit findings across all 6 toolkit groups, core numerical edge cases, server API error redaction and bound validation, desktop WebView2/pop-out (#2073, #2081, #2083, #2085, #2086, #2089, ...)
- Cross-platform macOS/Windows CI hardening and `DiskCache` APFS race fix: eliminated concurrent write/prune `EINVAL` races in `DiskCache` on macOS APFS and gated POSIX `lts/*` filename discovery tests behind `cfg(unix)` for Windows CI (#2107, #2113)
- Zero-defect WCAG 2.2 accessibility and responsive phone layout fixes: resolved `StatusBar` center-button overlap on 390 px mobile viewports in 2D Maps and added explicit `aria-label` attributes on narrow-viewport `Pin Ref` controls, (#2111, #2116)
- SIMBA pressurized-ISM separation, non-finite SPICE cell bridging, periodic full-box detection, and LUT clamp reporting: separated SIMBA's pressurized-ISM model from SH03 eEOS, bridged non-finite SPICE ion-density cells with provenance reporting, distinguished genuinely periodic full boxes (#2049, #2050, #2102, #2103)
- Arepo/TNG HDF5 importer, zoom `R200c`, `GFM_Metals`, periodic wrapping, and TNG API retry resilience: defaulted missing comoving `Omega0`/`OmegaLambda` to Planck values `(0.3089, 0.6911)` with `unit_warnings` in `_estimate_r200c_kpc`, added `PartType2`/`PartType3` (#1862)
- Toolkits & Labs Hub upload-inspect UTF-8 safety, starred sync, and modal lifecycle: fixed char-boundary slicing in `inspect_text_content` and raw 80-byte FITS column slicing before `from_utf8_lossy` in `parse_fits_primary_header` (#2025)
- PV slit rendering, IFU spatial units, PA parity, async canvas races, and DS9 round-trip: resampled `Observatory2DInspector.drawPvDiagram` in physical velocity space so descending (`FREQ`, negative `CDELT3`) and non-uniform (`WAVE-LOG`, `F2W`, `W2F`, (#1984)
- Python upstream worker stdout isolation, strict JSON (`allow_nan=False`), and PyPI package probe integrity: wrapped upstream imports and solver/loader calls in `contextlib.redirect_stdout(sys.stderr)` before writing JSON to `real_stdout` across (#2011)
- Multi-file HDF5 shard discovery, `.cgs-idx` culling, cross-shard header checks, and bbox streaming: kept `PartType4` star and `PartType5` black-hole scans independent of gas-only `.cgs-idx` brick culling in `scripts/hdf5_mmap_bridge.py` (`load_parttype0_multifile`) so (#2022)
- Prevent reachable HTTP/upload panic paths in `cgs-server` FITS/text inspection and snapshot PV-slice: sliced 80-byte FITS header cards at raw byte offsets `&card[..8]`, `&card[8..10]`, and `&card[10..]` before UTF-8 decoding in (#2013)
- Toolkit pop-out popup-blocker detection, URL sanitization, window routing, and companion sync/provenance: omitted `noopener` from `FloatingWindowManager.popOutWindow` while immediately severing `popup.opener = null` so blocked (`null`) `window.open` calls no longer set (#2019)
- Parity test suite, architecture/citation counts, and A&C manuscript version alignment: updated `ARCHITECTURE.md` (`141` `cgs-core` modules, `145`-file `cgs-server`, `107` `/api/toolkits/*` routes, `31` CLI subcommands), `CITATION.cff`, `.zenodo.json`, and (#1990)
- AI Agent Dashboard, Astro-Orca DAG Studio, and Worker Supervisor fixes: wired `AgentDashboardModal` Tasks and Skills runners to execute live via `POST /api/ai/execute` and `POST /api/ai/agent/plan-and-run` (instead of passive 15% (#1902)
- RAMSES import, volume deposition, cosmology, yt bridge, and confinement fixes: rejected unsupported `CGSRAM01` binary payloads explicitly instead of failing UTF-8 decoding while supporting `.ramses`/`.hydro` extensions in (#1894)
- Gadget-2/4 HDF5 classification, binary header decoding, API path support, and unit parity: prioritized explicit Gadget-4 `/Parameters` and `/Config` groups (when not FIRE-2 provenance/`Compactify_Version`/11-column `Metallicity` or TNG `GFM_*`) ahead of (#1864)
- QA, E2E, a11y, UI invariant, and release-check script hardening: updated `scripts/qa_visual_suite.py` to target the current `ScaleRail` / `TopHeader` selectors (`[data-rail-util='toggle-theme']`, `[data-rail-util='open-help']`, (#1921)
- PyNeb Wave 3d `[O II]`/`[Ar IV]` upstream diagnostics, `PROBE_CACHE` invalidation, preset deserialization, and modal UX/a11y: fixed `scripts/upstream_wave3d_worker.py` (`_run_pyneb`) to map `oii3729_3726` to PyNeb's canonical `"[OII] 3726/3729"` with inverted ratio `1 / o2_ratio`, added (#1926)
- 3D scene camera deep-zoom, orthographic export/restore, spherical transitions, keyboard a11y, and session round-trip: dynamically scaled `perspCam.near`, perspective/orthographic bounds, and `local3d` scale-matched viewer/half-extent defaults across deep SVO zoom levels and (#1868)
- PHOEBE toolkit managed env, upstream execution, LC/RV upload/export, outer Roche lobe, and UI sync: mapped `phoebe` (`2.5.4`) into the managed `dyn` `uv` environment (`toolkits/envs/dyn/{pyproject.toml,uv.lock}`, `crates/cgs-server/src/envs.rs`), probed via the (#1762)
- CGSPACK1 3D/2D packfile wiring, `SB_*`/`NaN` scaling, truncated LOD discovery, and validator/TOC parity: wired local `CGSPACK1` `/api/packfile/{status,entry}` lookup into both 2D `FitsWorkspace.ts` (`fetchLocalPackfileVolumeCube` before `fetchHostedGasCube` when (#1904)
- Cosmology propagation, CGS1 trailer parity, and high-z/degenerate kernel guards: `scripts/hdf5_mmap_bridge.py` now emits the CGS1 v4 `CGS1_FLAG_COSMOLOGY` trailer (`<3d` before `CGS1_FLAG_VSYS`), reads Gadget-4 `/Parameters` `Omega0`/`OmegaLambda` in (#1893)
- ScaleRail focus preservation, filter state sync, ScaleLadderModal ARIA tablist, and catalog/unit polish: preserved keyboard focus across `ScaleRail` scale switches, active-card favorite toggles, filter resets, and async shortcut hydration (`replaceChildrenKeepingFocus`), (#1816)
- `emcee`/`dynesty` real-upstream UI wiring, worker column/model/evidence fixes, and managed `cgm` status probing: wired `onUploadChanged` and `onUpstreamResult` in `EmceeDynestyToolkitModal` so uploaded tabular data and real upstream `emcee`/`dynesty` runs update KPIs, posterior (#1865)
- Emission-line `c23-fg20` physics, `coreClient` ion density routing, LUT extrapolation/f32 underflow, and `SpectraPane`/portal parity: removed artificial O II/O III temperature floors in `crates/cgs-core/src/ionization.rs` (eliminating +34 dex neutral-ISM O III and +20.6 dex hot-ICM O II proxy errors), (#1860)
- UI theme & CSS cascade fixes: removed duplicated divergent `.spectra-caliper-*` rules from `ui/src/styles/spectra-observatory.css` and updated `ui/src/styles/spectra-caliper-overlay.css` to Wave-86A (#1870)
- MCP server protocol negotiation, HTTP resilience, JSON-RPC validation, schema parity, and packaging: `cgs_client.mcp` (and launcher `scripts/cgs_mcp_server.py`) now negotiates `initialize.protocolVersion` against `SUPPORTED_PROTOCOL_VERSIONS` instead of echoing (#1798)
- CGSPACK1 offline LOD packfiles, validation parity, and UI decoding: added `entries_truncated` plus optional `object_id`/`offset`/`limit` filtering to `GET /api/packfile/status` (`crates/cgs-server/src/packfile_api.rs`), sorted (#1797)
- Data pipeline schema parity, simulation inspect/open fixes, and cache concurrency: aligned `cgs-core` (`io/schema.rs`, `universal_import.rs`) with `scripts/hdf5_mmap_bridge.py` so classic EAGLE snapshots with `Units`/`Cosmology` and `Git_commit`-tagged (#1769)
- Science core COS LSF observed-frame gating, `z=0` UVB warnings, `phase_space` virial scaling/dwarf quenching, and constant/kinematics parity: gated HST/COS tabulated LSF convolution (`voigt.rs`, `voigt_fit.rs`) on observed-frame `(1 + z) * lambda_rest` via `CosLsf::table_covers` with explicit fallback warnings (#1771)
- Floating window z-order, Escape precedence, dblclick restore, pop-out lifecycle, and BroadcastChannel sync: closed `AgentDashboardModal` before floating `AstroOrcaPanel` or `TerminalWorkbenchPanel` windows and guarded `AgentDashboardModal.renderBody()` / (#1801)
- Portal JS consolidation, hosted viewer parity, and `local3d` bridges: consolidated drifted per-portal copies of `volcore.js`, `tf.js`, `decode_worker.js`, `vizload.js`, `picker.js`, `export3d.js`, and `raymarch.js` into (#1748)
- Spectra mobile context bar wrapping & WCAG 2.2 range slider targets: `.spectra-row-context` now wraps cleanly (`flex-wrap: wrap (#1742)
- `/docs` portal mobile layout, off-screen sidebar accessibility, WCAG AA contrast, and target sizes: fixed the `390px` header collision between `.brand-link` and `#docs-search` (`flex-shrink: 0` on `.topbar-left`/`.topbar-actions`, `min-width: 0` on `.search-wrap`, (#1741, #66666, #04785)
- Managed environment directory permissions: `EnvsManager` keeps private `0700` permissions on `CGS_ENVS_DIR` by default (logging a warning before tightening broader existing directories and refusing world-writable (#1587)
- Real-data detection fixtures, `strided_by_budget` fallback, and inspect provenance: `scripts/tests/hdf5_fixture.py` now includes real-header-layout `eagle`, `swift`, and `ramses` flavours alongside an aligned `simba` layout (`snap_m50n512_143.hdf5` (#1614)
- VoigtFit toolkit observed fitting, upstream run, saturated errors, atomic data, and export: `supported_voigtfit_lines()` now shares a single Morton (2003, ApJS 149, 205, Table 2) line table with `voigt_fit::LINE_ID_CATALOG` (fixing Si II 1260 `f`/`Gamma`, Si II (#1551)
- CLOUDY grid parity in 2D Maps and 3D View: `StudioState.cloudyModel` now shares the selected CLOUDY grid (`c17-fg11` or `c23-fg20`) across `SpectraPane`/`AnalysisView`, the 2D Maps tab (`FitsWorkspace`, (#1516, #1503)
- Render audit follow-ups: - **AMR gas volume deposition (`cgs-core`):** Cartesian/AMR grid formats (`SimFormat::Enzo`, `Ramses`, `AthenaPP`, via `SimFormat::is_cartesian_grid()`) now deposit gas (#1509)
- Generic yt formats follow-ups: `StreamingLoadStats` and `parse_bridge_streaming_stats` now preserve the bridge's `reader` string (e.g (#1505)
- Notebook console bridge, drawer UX, and macro validation/replay: `jupyter_bridge.rs` now resolves `CGS_PYTHON` before falling back to `python3` in both environment probing and cell execution, and stages scoped cell auth via a `0600` (#1654)
- Packaging follow-ups: committed `Cargo.lock` and `src-tauri/Cargo.lock`, added `rust-toolchain.toml` (`1.100.1`), pinned `rust:1.100.1-bookworm`, `dtolnay/rust-toolchain@v1` (`1.100.1`), and (#1552)
- `cgs` CLI audit follow-ups: `cgs toolkit <slug> --payload` now rejects unknown or misspelled top-level keys against per-toolkit allowlists (exit 2) (#1550)
- Spectra noise and reported errors: the photon-noise errors on W_r and log N_AOD in `/api/ray/cast`, compound-ray, `/api/spectrum` and Trident-load responses and in `cgs raycast` now use the per-pixel S/N (#1639)
- PIANISTpy toolkit: the spectroscopy step `pianist_ew` is now the built-in `ew_limit` (PIANISTpy has no spectral functions) (#1622)
- Tracked element abundances in sightlines: rays, compound rays, surveys and the server's ionization-model re-evaluation used solar ratios x Z / Z_sun even when the snapshot carried `GFM_Metals` (or FIRE-2 / EAGLE (#1448)
- 3D integral columns no longer depend on zoom: when the LOD window slides (window 1 or 2, once L3 is resident), integral and emission modes keep L0/S0 and the r_mask sphere in the outer slot and slide only the two (#1624)
- Snapshot import warnings reach the app; SWIFT smoothing lengths: the HDF5 bridge's `unit_warnings` now travel in `streaming_stats.unit_warnings` of the open response (Rust parser, server, UI), and the Open Simulation status shows "N
- 3D View layers: a layer change now posts only the keys that changed, so a sightline or virial-shell toggle no longer resets the Explorer starlight mix, the drawer gas mix or the Render (#1593)
- FIRE-2 temperatures and slimmed cutouts: GIZMO/FIRE-2 no longer goes through the Springel & Hernquist (2003) eEOS cold-phase clamp
- Radius crops with no centre: the HDF5 bridge now streams Density over every active shard, keeps the densest 0.5% of cells and centres on them with a periodic shrinking sphere (Power et al
- SIMBA / full-box HDF5 loads: an uncropped cosmological box (comoving, no bbox, radius, centre, cutout or shard selection) keeps the simulation axes instead of being rotated into the frame of the
- `cgs` CLI output and exit codes: `radial-stats` no longer counts zero-column sightlines as log N = 0 in the median and IQR
- Athena++ `.athdf` loads in physical units: the bridge used to open dumps through yt with 1 code unit = 1 cm / 1 g / 1 s (a [-1,1] domain gave n_H 4.5e23 cm^-3 and a 6.5e-22 kpc box)
- One H I rule and one ionization model across sightlines, maps and volumes: rays, compound rays, surveys and spectra now take H I from the snapshot's own neutral fraction (`NeutralHydrogenAbundance`, Grackle H I, NPZ `x_hi`) when the loader (#1517)
- UVB photon flux for log U (Bayesian absorber lab): `log10_uvb_phi_h` now integrates the FG11 (Faucher-Giguere et al
- Ionization model names: `IonizationModel::aliases()` is the one list behind both parsing and `GET /api/cloudy/models`
- 3D render artifacts: the star/gas composite no longer draws a dark shell around every stellar body (the occlusion ramp dimmed the gas faster than the starlight replaced it (#1436)
- UI owner rules and WCAG 2.2 AA: toolkit canvas labels with raw ASCII math (`log10`, `T_dust`, `Lsun`, `t_quench`) go through `drawMathText`
- Guided mode has one explanation surface: the Guided callouts in Spectra and the Labs Hub now open the Physical Intuition strip instead of sitting in a second box, so Hide Explanations hides everything (#1527)
- Command palette search and keys: ion queries rank the ion first (`O VI`, `C IV`, `H I`, `Mg II` open the ion's field, then its emission line (#472, #001)
- Fe XVII 15.01 atomic data: f = 2.31 and Gamma = 2.28e13 s^-1 from the NIST ASD (EBIT f = 2.32 +/- 0.17, Kuehn et al
- CLOUDY c17.03 / FG11 provenance, model-aware sightline diagnostics, FG11/HM12 separation, and multi-redshift validation: added `encoding`, `raw_sha256`, and `provenance` (`cloudy_version`, `uvb_file`, `deck_reference`, `cloudy_trim`) metadata to `crates/cgs-core/data/cloudy_ions_meta.json` (#1802)

### Security
- UI `ErrorBoundary` and Cycle 4 security hardening: added UI `ErrorBoundary` and actionable empty/offline recovery states, and hardened `/auth/embed` scope, sensitive `$HOME` path confinement, and CIGALE INI generation (#2154, #2155)
- CI `yt` ray-parity gating, cross-platform Rust/Tauri checks, dependency pinning, MCP/sdist verification, and supply-chain auditing: installed pinned `yt==4.4.4` and enabled `CGS_REQUIRE_YT=1` in the `rust` CI job so all 6 `yt_formats_ray_parity` tests execute instead of skipping (#1918)
- Reference docs, `GET /?token=` cookie login, Docker/HPC CORS defaults, and parity tests: wired `GET /?token=<token>` in `auth_token_middleware` (`crates/cgs-server/src/lib.rs`) to validate `CGS_AUTH_TOKEN`, set an `HttpOnly (#1993)
- Release pipeline guards, readiness checks, supply-chain pinning, and deployment docs: enforced non-zero file sizes and all-target standalone installer checks across both signed and `--allow-unsigned` modes in (#1992)
- Contributor docs, architecture diagrams, `DEMO.md` shortcuts, `SECURITY.md`, and parity tests: corrected `DEMO.md` keyboard shortcuts (`Alt+1` Split layout, `\` Object Rail, `2`/`1` Edge/Face camera presets) and `AnalysisView` tab names (`Radial & Phase`, (#1989)
- Zero-friction AI auth, OpenRouter OAuth PKCE, desktop loopback, and `server_env_allowed` parity: added a one-shot loopback OAuth listener (`start_openrouter_oauth_loopback` in `crates/cgs-server/src/ai_workspace.rs` and Tauri commands in `src-tauri/src/main.rs`) (#1889)
- Desktop updater status honesty, async/install concurrency guards, ACL scoping, and release verification: updated `HelpModal` and `ui/src/api/coreClient.ts` (`desktopUpdateCheckDetailed`) so `/api/check-update` `releases_page` fallbacks show an unverified/offline badge (#1861)
- UI shell lazy-import resilience, cross-frame `postMessage` trust + CSP, and 3D pause/lifecycle cleanup: `ui/src/main.ts` now resets `paletteOpen: false` on failed `CommandPalette` chunk loads (via `bindPaletteLoaderToStore`), clears rejected `FloatingWindowManager` (#1773)
- `cgs-server` router auth, embed sessions, proxy/CORS trust boundaries, and bounded buffering: moved `auth_token_middleware` outside `static_router` and added `reject_unmatched_api_ws_fallback_middleware` so unmatched `/api/*`, `/ws*`, and `/live*` paths never (#1770)
- Desktop shell security and links: the CSP no longer trusts scripts from any `127.0.0.1` port (`default-src` and `script-src` are `'self' tauri:` (#1568)
- Slurm execution-policy enforcement, path confinement, fresh `jobs_dir`, `sacct`/`sinfo` parsing, and bounded `.meta.json` I/O: enforced `state.notebook.execution_policy()` (`403 Forbidden` / `EXECUTION_POLICY_DISABLED`) in `agent_orchestrator::approve_node_with_slurm_policy` before Slurm (#1979)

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

[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.9.0...HEAD
[0.9.0]: https://github.com/tanmay-starslab/halosight/compare/v0.8.2...v0.9.0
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
