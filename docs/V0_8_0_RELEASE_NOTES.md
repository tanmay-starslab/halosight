# HaloSight v0.8.0 Release Notes

**Release Cycle:** `v0.7.0` (`c3b674fc`) $\rightarrow$ `v0.8.0`  
**Scope:** 114 merged pull requests (432 commits) since `v0.7.0`.

HaloSight `v0.8.0` delivers the Calm Graphite workbench redesign, Google-Earth-style progressive 3D LOD streaming (`CGSPACK1`), **Training-Free Moment-Conserving Hierarchical Astro-3DGS (`CGSSPLT1`)** for real-time 3D/2D rendering, crisp `yt`-grade `256^3` 2D maps with SAOImage DS9 parity, multi-instrument synthetic IFU spectroscopy (`MUSE`/`KCWI`/`JWST`/`XRISM`), external CLOUDY `c23.01` HDF5 grids, Drishti 2D gradient transfer functions, comprehensive P0 UI/UX, security & physics precision audits (including Audit 63A, Audit 64A, and Audit 65A), public 4/4 GitHub Actions CI parity with a `v0.8.0` smoke suite, and major frontend bundle/CSS and Rust core performance gains.

---

## 1. Calm Graphite Workbench UX & Zero-CDN `/docs` Site

- **Calm Graphite Visual System:** Rebuilt workbench surfaces, quiet chrome, and surface-integrated default icons ([#1117](https://github.com/tanmay-starslab/halosight/pull/1117)), unified modal and floating-window styling ([#1119](https://github.com/tanmay-starslab/halosight/pull/1119)), decluttered the Home/Overview view and left rail ([#1139](https://github.com/tanmay-starslab/halosight/pull/1139)), and completed Calm Graphite polish across remaining views ([#1161](https://github.com/tanmay-starslab/halosight/pull/1161)).
- **Predictable Navigation & Experience Modes:** Introduced predictable workspace navigation with an explicit Split View toggle ([#1121](https://github.com/tanmay-starslab/halosight/pull/1121)), a global Guided / Advanced experience mode toggle paired with a Calm Graphite dynamic status bar ([#1155](https://github.com/tanmay-starslab/halosight/pull/1155)), restored desktop Hands-Free head/hand tracking parity with a sensitivity slider ([#1154](https://github.com/tanmay-starslab/halosight/pull/1154)), and zero-friction AI provider discovery with 1-click selection ([#1176](https://github.com/tanmay-starslab/halosight/pull/1176)).
- **Zero-CDN Searchable `/docs` Portal & Community Packaging:** Launched a self-contained, zero-CDN searchable documentation website and in-app `/docs` portal ([#1124](https://github.com/tanmay-starslab/halosight/pull/1124)), expanded with macOS & Offline-Pack guides ([#1161](https://github.com/tanmay-starslab/halosight/pull/1161)) and dedicated guides for Astro-3DGS, 2D Maps/DS9, Literature Ingestion, CLOUDY `c23.01`, and Synthetic IFU ([#1202](https://github.com/tanmay-starslab/halosight/pull/1202)). Added a 1-command macOS DMG builder and refreshed community documentation tone ([#1143](https://github.com/tanmay-starslab/halosight/pull/1143)), polished the public `README.md` for release ([#1314](https://github.com/tanmay-starslab/halosight/pull/1314)), prepared `v0.8.0` version/packaging alignment and release notes ([#1273](https://github.com/tanmay-starslab/halosight/pull/1273), [#1316](https://github.com/tanmay-starslab/halosight/pull/1316)), and added JOSS/Zenodo archival readiness metadata ([#1172](https://github.com/tanmay-starslab/halosight/pull/1172)).

---

## 2. Google-Earth Progressive 3D LOD (`CGSPACK1`) & Offline Data Packs

- **Offline Packfile Engine (`CGSPACK1`):** Added the `CGSPACK1` binary offline volume packfile engine in `cgs-core` ([#1133](https://github.com/tanmay-starslab/halosight/pull/1133)), the Python `64^3` offline preview pack builder ([#1134](https://github.com/tanmay-starslab/halosight/pull/1134)), and a self-hosting simulation pack validator ([#1189](https://github.com/tanmay-starslab/halosight/pull/1189)).
- **Server API & Local Cache Manager UI:** Exposed `/api/packfile/status` and `/api/packfile/entry` endpoints in `cgs-server` ([#1153](https://github.com/tanmay-starslab/halosight/pull/1153)) and added the Offline Data Packs & Local Cache Manager Settings UI ([#1136](https://github.com/tanmay-starslab/halosight/pull/1136)).
- **Progressive 3D LOD & Adaptive FPS Governor:** Enabled progressive multi-resolution 3D LOD streaming ([#1141](https://github.com/tanmay-starslab/halosight/pull/1141)), non-center-fixed SVO refinement with an IGM-to-galaxy zoom-in LOD planner ([#1178](https://github.com/tanmay-starslab/halosight/pull/1178)), and an adaptive 60/30/24 FPS device-tier governor with WebGPU fallback ([#1174](https://github.com/tanmay-starslab/halosight/pull/1174)).

---

## 3. Training-Free Moment-Conserving Hierarchical Astro-3DGS (`CGSSPLT1`)

> **Strict Scientific Boundary (`3D / 2D Only`):** HaloSight's Astro-3DGS engine is **100% training-free** (closed-form analytical moment-conserving covariance construction; zero SGD/backpropagation) and strictly scoped to **real-time 3D & 2D rendering only** (column density, surface brightness, and dust-attenuated multi-phase visualization). All **1D QSO absorption spectroscopy** and sightline ray-stepping remain **100% on native simulation particles / Voronoi cells**.

- **Core Engine & `CGSSPLT1` Wire Format:** Implemented the pure-Rust Astro-3DGS engine and compact 64-byte/splat `CGSSPLT1` binary format (40-byte header + 64 bytes/splat) ([#1191](https://github.com/tanmay-starslab/halosight/pull/1191)).
- **Moment-Conserving Hierarchy & Prefix Streaming:** Added the training-free hierarchical merger conserving exact 0th (mass), 1st (center of mass), and 2nd (anisotropic covariance) moments to `< 1e-12` relative error in `f64`, with a prefix-streaming server API ([#1222](https://github.com/tanmay-starslab/halosight/pull/1222)).
- **WebGPU Compute EWA + WebGL2 Instanced Fallback:** Built the WebGPU WGSL compute EWA splatting pipeline with automatic WebGL2 hardware-accelerated instanced fallback ([#1223](https://github.com/tanmay-starslab/halosight/pull/1223), [#1183](https://github.com/tanmay-starslab/halosight/pull/1183)).
- **Render Studio & Live Viewport Integration:** Added the Astro-3DGS Render Engine Mode & Radiative Transfer selector UI ([#1205](https://github.com/tanmay-starslab/halosight/pull/1205)) and wired the live Astro-3DGS viewport stage controller with WebGPU validation fallback, dataset-bound pack selection, and live pack reload ([#1251](https://github.com/tanmay-starslab/halosight/pull/1251)).
- **Astro-3DGS Hardening (Audit 63A) & Scientific Boundary Tests:** Completed Audit 63A hardening across Rust, Python, WGSL, and TypeScript — enforcing byte-exact cross-language `CGSSPLT1` wire alignment, GPU Beer-Lambert `opacity_kappa` radiative transfer parity, and DoS/NaN/WebGPU resource-leak fixes ([#1286](https://github.com/tanmay-starslab/halosight/pull/1286)) — backed by automated scientific boundary tests guaranteeing 1D QSO spectroscopy stays strictly on native particles/Voronoi cells ([#1283](https://github.com/tanmay-starslab/halosight/pull/1283)).
- **Python Builder, Real `--hdf5` Benchmarks, Summary API & *Astronomy & Computing* Manuscript:** Added the Python `CGSSPLT1` pack builder and exact analytical 1D sightline extractor ([#1201](https://github.com/tanmay-starslab/halosight/pull/1201)), the zero-dependency reproducible benchmark harness (`scripts/benchmark_astro_3dgs.py`, [#1214](https://github.com/tanmay-starslab/halosight/pull/1214)) extended with real-snapshot `--hdf5` benchmarking for FIRE-2, TNG50, and EAGLE snapshots ([#1234](https://github.com/tanmay-starslab/halosight/pull/1234)), the `/api/splats/benchmark-summary` live server endpoint ([#1266](https://github.com/tanmay-starslab/halosight/pull/1266)), the *Astronomy & Computing* `elsarticle` methods manuscript (`paper/ac_astro3dgs/`, [#1267](https://github.com/tanmay-starslab/halosight/pull/1267)), and its reproducible figure and LaTeX table generator ([#1274](https://github.com/tanmay-starslab/halosight/pull/1274)).

---

## 4. Crisp `yt`-Grade 2D Maps & SAOImage DS9 Parity

- **Real `256^3` 2D Projections & Slices:** Upgraded the 2D Maps workspace to compute crisp `yt`-grade `ProjectionPlot` and `SlicePlot` maps directly from real `256^3` simulation volume cubes ([#1187](https://github.com/tanmay-starslab/halosight/pull/1187)), followed by Calm Graphite colorbar and scalebar contrast polish ([#1236](https://github.com/tanmay-starslab/halosight/pull/1236)).
- **SAOImage DS9 `.reg` & Frame Blink:** Added SAOImage DS9-compatible `.reg` region parsing/exporting and multi-frame Blink comparison directly inside the 2D observational inspector ([#1157](https://github.com/tanmay-starslab/halosight/pull/1157)).

---

## 5. Multi-Instrument Synthetic IFU, CLOUDY `c23.01`, Drishti 2D TF & 46-Toolkit Contracts

- **Multi-Instrument Synthetic IFU Data Cubes:** Added a pure-Rust synthetic IFU spectroscopy engine supporting `MUSE`, `KCWI`, `JWST/NIRSpec`, and `XRISM` ([#1163](https://github.com/tanmay-starslab/halosight/pull/1163)), hardened in Audit 61A with joint absorption quadrature, uncapped narrow-line support partitioning, native throughput calibration, and dilated moment masking ([#1240](https://github.com/tanmay-starslab/halosight/pull/1240)).
- **CLOUDY `c23.01` External HDF5 Grids:** Implemented an external CLOUDY `c23.01` / FG20 HDF5 ionization grid loader with line-specific emissivity ([#1175](https://github.com/tanmay-starslab/halosight/pull/1175)).
- **Drishti 2D Gradient Transfer Function & 3D Studio Ergonomics:** Added Drishti-inspired 2D gradient-magnitude transfer functions and scientific shading presets ([#1181](https://github.com/tanmay-starslab/halosight/pull/1181)) wired into Render Studio ([#1200](https://github.com/tanmay-starslab/halosight/pull/1200)), plus 3D transfer-function histogram range dragging and 20/45 deg/s orbit speed parity ([#1160](https://github.com/tanmay-starslab/halosight/pull/1160)).
- **Catalogs, Literature & 46-Toolkit Upstream Contracts:** Added X-ray/Cold-ISM scale presets and THOR/SALSA 2025 validation benchmarks ([#1179](https://github.com/tanmay-starslab/halosight/pull/1179)), TNG API key persistence & SALSA catalog hardening ([#1159](https://github.com/tanmay-starslab/halosight/pull/1159)), structured literature table ingestion ([#1180](https://github.com/tanmay-starslab/halosight/pull/1180)), and automated upstream provenance & contract verification across all 46 dual-engine toolkits ([#1188](https://github.com/tanmay-starslab/halosight/pull/1188)).

---

## 6. P0 UI/UX & Stability Fixes

- **3D Viewport Defaults, StatusBar, HUD & Cross-Portal Clearance:**
  - Set **3D View** as the default workspace mode on startup so users land directly in the interactive 3D observatory ([#1284](https://github.com/tanmay-starslab/halosight/pull/1284)).
  - Compacted the StatusBar GPU label with rich hover hardware specifications ([#1276](https://github.com/tanmay-starslab/halosight/pull/1276)).
  - Resolved 3D viewport HUD scalebar and LOD loading indicator overlaps with a single unified LOD indicator ([#1220](https://github.com/tanmay-starslab/halosight/pull/1220)).
  - Initialized and guarded `uBoxHalf` uniforms across the ICM, IGM, and ISM 3D portals to prevent blank/uninitialized volumetric renders ([#1248](https://github.com/tanmay-starslab/halosight/pull/1248)).
  - Fixed IGM sub-halo popover (`.v3d-halo-hud`) and `.v3d-back-cosmic` layout and z-index clearance ([#1259](https://github.com/tanmay-starslab/halosight/pull/1259)).
  - Completed **Audit 64A** resolving all 14 cross-portal HUD overlap, z-index stacking, and WCAG AA contrast findings across CGM, IGM, ICM, ISM, and Solar/Exoplanet portals ([#1308](https://github.com/tanmay-starslab/halosight/pull/1308)).
  - Fixed Render Studio default-OFF states, sticky user settings, and continuous orbit behavior ([#1138](https://github.com/tanmay-starslab/halosight/pull/1138)).
- **GPU Leak, Concurrency, Security & Accessibility Audits:**
  - Eliminated 3D viewer GPU leaks, stale `requestAnimationFrame` callbacks, and async/camera races (Audit 59A, [#1156](https://github.com/tanmay-starslab/halosight/pull/1156)).
  - Hardened server/UI concurrency, SSE connection caps/cleanup, `AbortController` handling, and timer/listener lifecycles (Audit 58A, [#1151](https://github.com/tanmay-starslab/halosight/pull/1151)).
  - Completed security, memory, and physics hardening (Audit 60A, [#1206](https://github.com/tanmay-starslab/halosight/pull/1206)), UI/UX overlap, WCAG contrast, state consistency, and raw `title` attribute cleanup (Audit 62A, [#1243](https://github.com/tanmay-starslab/halosight/pull/1243)), and public-repository path hygiene cleanup removing internal hostnames and personal HPC paths (Audit 65A, [#1332](https://github.com/tanmay-starslab/halosight/pull/1332)).
- **Astrophysics Physics & Numerical Precision Audits:**
  - Fixed conservation-law, unit-consistency, and numerical precision issues across Toolkits 1–15 ([#1116](https://github.com/tanmay-starslab/halosight/pull/1116)), core science labs ([#1130](https://github.com/tanmay-starslab/halosight/pull/1130)), profiles/ionization (Audit 56C, [#1142](https://github.com/tanmay-starslab/halosight/pull/1142)), and Audit 61A's 9-finding precision pass ([#1240](https://github.com/tanmay-starslab/halosight/pull/1240)).

---

## 7. Bundle & Core Performance

- **Frontend Bundle & Modular CSS Splitting:**
  - Reduced initial entry JS payload below 750 kB ([#1120](https://github.com/tanmay-starslab/halosight/pull/1120)) and below 700 kB to **`663.8 kB`** with zero Vite chunk warnings ([#1192](https://github.com/tanmay-starslab/halosight/pull/1192)).
  - Reduced initial entry CSS from `> 600 kB` down to **`162.30 kB`** (**`24.95 kB` gzip**, 0 Vite warnings) via lazy-loaded modular CSS extraction across Parts 4–16 ([#1216](https://github.com/tanmay-starslab/halosight/pull/1216), [#1229](https://github.com/tanmay-starslab/halosight/pull/1229), [#1238](https://github.com/tanmay-starslab/halosight/pull/1238), [#1249](https://github.com/tanmay-starslab/halosight/pull/1249), [#1253](https://github.com/tanmay-starslab/halosight/pull/1253), [#1269](https://github.com/tanmay-starslab/halosight/pull/1269), [#1278](https://github.com/tanmay-starslab/halosight/pull/1278), [#1292](https://github.com/tanmay-starslab/halosight/pull/1292), [#1302](https://github.com/tanmay-starslab/halosight/pull/1302), [#1307](https://github.com/tanmay-starslab/halosight/pull/1307), [#1320](https://github.com/tanmay-starslab/halosight/pull/1320), [#1326](https://github.com/tanmay-starslab/halosight/pull/1326)), modularizing Studio styles into 85 stylesheets.
- **50+ `cgs-core` Performance Batches (`<= 1e-12` Numerical Parity):**
  - Merged 33 additional Core Perf batches since `v0.7.0` — Batches 26–55 & 57–59 ([#1115](https://github.com/tanmay-starslab/halosight/pull/1115), [#1137](https://github.com/tanmay-starslab/halosight/pull/1137), [#1144](https://github.com/tanmay-starslab/halosight/pull/1144), [#1198](https://github.com/tanmay-starslab/halosight/pull/1198), [#1203](https://github.com/tanmay-starslab/halosight/pull/1203), [#1211](https://github.com/tanmay-starslab/halosight/pull/1211), [#1218](https://github.com/tanmay-starslab/halosight/pull/1218), [#1221](https://github.com/tanmay-starslab/halosight/pull/1221), [#1233](https://github.com/tanmay-starslab/halosight/pull/1233), [#1226](https://github.com/tanmay-starslab/halosight/pull/1226), [#1241](https://github.com/tanmay-starslab/halosight/pull/1241), [#1237](https://github.com/tanmay-starslab/halosight/pull/1237), [#1239](https://github.com/tanmay-starslab/halosight/pull/1239), [#1261](https://github.com/tanmay-starslab/halosight/pull/1261), [#1260](https://github.com/tanmay-starslab/halosight/pull/1260), [#1254](https://github.com/tanmay-starslab/halosight/pull/1254), [#1263](https://github.com/tanmay-starslab/halosight/pull/1263), [#1262](https://github.com/tanmay-starslab/halosight/pull/1262), [#1282](https://github.com/tanmay-starslab/halosight/pull/1282), [#1281](https://github.com/tanmay-starslab/halosight/pull/1281), [#1289](https://github.com/tanmay-starslab/halosight/pull/1289), [#1291](https://github.com/tanmay-starslab/halosight/pull/1291), [#1296](https://github.com/tanmay-starslab/halosight/pull/1296), [#1298](https://github.com/tanmay-starslab/halosight/pull/1298), [#1310](https://github.com/tanmay-starslab/halosight/pull/1310), [#1312](https://github.com/tanmay-starslab/halosight/pull/1312), [#1318](https://github.com/tanmay-starslab/halosight/pull/1318), [#1322](https://github.com/tanmay-starslab/halosight/pull/1322), [#1324](https://github.com/tanmay-starslab/halosight/pull/1324), [#1330](https://github.com/tanmay-starslab/halosight/pull/1330), [#1334](https://github.com/tanmay-starslab/halosight/pull/1334), [#1338](https://github.com/tanmay-starslab/halosight/pull/1338), [#1345](https://github.com/tanmay-starslab/halosight/pull/1345)) — optimizing hot loops, allocations, and vector math across `cgs-core` while preserving `<= 1e-12` numerical parity against reference solvers.

---

## Verification & Quality Gates

All `v0.8.0` changes are verified under full **Public GitHub Actions CI 4/4 green parity** ([#1294](https://github.com/tanmay-starslab/halosight/pull/1294)) and the dedicated **`v0.8.0` end-to-end smoke suite** ([#1300](https://github.com/tanmay-starslab/halosight/pull/1300)):
- **Rust:** `cargo clippy --workspace --all-targets -- -D warnings` + `CGS_REQUIRE_H5=1 cargo test --workspace`
- **Tauri:** `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` + `cargo test --manifest-path src-tauri/Cargo.toml`
- **Python & Static Invariants:** `pytest -q scripts/tests python/cgs_client/tests scripts/test_cgs_live_client.py` + `scripts/benchmark_astro_3dgs.py` sanity gate + `python3 scripts/audit_ui_invariants.py` (6/6 PASS) + `python3 scripts/verify_release_readiness.py` (4/4 PASS) + `test_docs_accuracy.py`
- **UI:** `npm ci && npm run build && npm test` + offline `docs-site/` zero-CDN check (Entry CSS **`162.30 kB`** / **`24.95 kB` gzip**, 0 Vite warnings)
