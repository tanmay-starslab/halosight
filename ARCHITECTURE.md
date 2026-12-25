# HaloSight — System Architecture

HaloSight is a unified astrophysical visualization and synthetic spectroscopy workstation structured around a strict separation between **pure-Rust physics compute (`cgs-core`)**, an **asynchronous HTTP/WebSocket workstation server (`cgs-server`)**, a **headless CLI (`cgs-cli`)**, and a **zero-framework TypeScript + WebGL2 frontend (`ui/` + `portals/unified3d/`)** packaged natively with **Tauri 2.0 (`src-tauri/`)**.

<div align="center">
<img src="assets/diagrams/architecture.svg" alt="HaloSight four-tier architecture" width="960">
<br><sub>Source: <code>assets/diagrams/architecture.mmd</code></sub>
</div>

---

## 1. Architectural Invariants (C1–C6)

| ID | Invariant | Enforcement Mechanism |
| :--- | :--- | :--- |
| **C1** | **Zero Compile-Time C/HDF5 Dependencies in `cgs-core`** | `crates/cgs-core` compiles with pure Rust crates (`kiddo`, `rayon`, `flate2`, `zip`, `byteorder`). Native `.hdf5`/`.h5` ingestion delegates out-of-process to `scripts/hdf5_mmap_bridge.py`, streaming a zero-copy `CGS1` binary pipe. FITS 2D/3D/4D, NPZ, `.cgs-snap`, and `.cgs-idx` are parsed natively in Rust. |
| **C2** | **Non-Blocking Tokio Async Reactor** | All CPU-intensive KD-tree builds, SALSA Voronoi ray casts, 16-ion Voigt integrations, $N^3$ voxelizations, and disk walks execute off the Tokio executor via `tokio::task::spawn_blocking` and `rayon` thread pools so `/api/health`, `/api/telemetry`, and `/ws/live` remain responsive under heavy load. |
| **C3** | **Exact Path-Length Conservation & Machine-Precision Voigt** | SALSA Appendix A analytical Voronoi bisector stepping (`cgs-core::raycast`) conserves total sightline path length to $|\sum \Delta l - L| < 10^{-12}\,\mathrm{kpc}$, and 40-term FP64 Weideman (1994) rational Faddeeva evaluation (`cgs-core::voigt`) achieves $< 10^{-12}$ accuracy across all damping parameters $a \ge 0$. |
| **C4** | **Single-Source UI & Zero WebGL Context Leaks** | All 4 cosmic scales (`ISM`, `CGM`, `ICM`, `IGM`) and local snapshots share one unified stage (`/portals/unified3d/index.html`). Rapid object switching uses monotonic `activeLoadId` tokens, outgoing `cgs-cancel-load` teardown, and 55 ms switch coalescing (`ui/src/components/Viewport3D.ts`). |
| **C5** | **Write-Through Local SSD Caching & Safe Path Confinement** | Upstream Hugging Face fetches (`/api/hf-cache`, `/api/hf/{*path}`) validate exact `https://huggingface.co/datasets/tanmay-starslab/` prefixes, reject `..` path traversal, write atomically into `~/.cache/cosmic-gas-studio/hf/`, and serve repeat requests with `X-CGS-Cache: HIT` in `< 1 ms`. |
| **C6** | **Desktop Ergonomics & Typographic Discipline** | Zero external web fonts (native OS sans + `ui-monospace` tabular numerals at `>= 13px`), zero middle-dot (`U+00B7`) separators, single centralized modal focus-trap stack, atomic Calm Graphite dark / Warm-Neutral light theme tokens, and overlap-free layouts verified down to `1024 × 700`. |

---

## 2. Crate & Frontend Module Map

### Rust Workspace (`crates/`)

| Crate / Module | Responsibility |
| :--- | :--- |
| `crates/cgs-core/src/snapshot.rs` | `GasSnapshot`, `CGS1` binary reader/writer, pure-Rust `.npz` loader, `hdf5_mmap_bridge.py` launcher, Springel & Hernquist (2003) eEOS cold-phase reconstruction (star-forming gas, SFR > 0 and $n_{\mathrm{H}} \ge 0.085\,\mathrm{cm}^{-3}$ when the snapshot has per-cell SFR, else $n_{\mathrm{H}} \ge 0.10\,\mathrm{cm}^{-3}$ and $T \le 5\times10^5\,\mathrm{K}$ $\Rightarrow T_{\mathrm{cold}} = 10^3\,\mathrm{K}$), synthetic benchmark halos (`demo-{cgm,icm,ism,igm}`). |
| `crates/cgs-core/src/kernel_ray.rs` | Sightlines through particle codes: line integral of each particle's own smoothing kernel, tree over support spheres, estimator choice and record (`docs/SIGHTLINE_ESTIMATORS.md`). |
| `crates/cgs-core/src/raycast.rs` | `kiddo` 3D KD-tree spatial index, exact SALSA Appendix A Voronoi bisector ray-stepping, fixed-step fallback, and extrema-preserving 1D `los_profile` (`<= 256` `LosSample` points centered at closest approach $s = 0$). |
| `crates/cgs-core/src/ionization.rs` | 16-ion atomic transition table (Morton 2003; Verner et al. 1996; Asplund et al. 2009), embedded CLOUDY c17.03 / FG11 (`cloudy_ions_16.bin`) and CLOUDY c23.01 / FG20 (`cloudy_ions_16_c23_fg20.bin`) 4D LUTs with the one interpolation rule every ion path uses (cubic in density and temperature, constant ionization parameter between redshifts: `docs/IONS_AND_LINES.md` section 4), 2D `(log T, log nH)` phase slices, and CIE/PIE ion-ratio band solver. |
| `crates/cgs-core/src/emissivity.rs` | Embedded CLOUDY c17.03 12-line emission LUT (`cloudy_emissivity_z0.bin`) with trilinear interpolation and $(1+z)^{-4}$ cosmological surface brightness integration. |
| `crates/cgs-core/src/voigt.rs` | 40-term FP64 Weideman (1994) Faddeeva/Voigt profile synthesizer, Gaussian ($R = 300\text{–}150{,}000$) and tabulated HST/COS FUV (`cos_lsf/`) LSF convolver, deterministic `SplitMix64` photon noise, and multi-component Voigt fitter. |
| `crates/cgs-core/src/kinematics.rs` | Full-profile and arbitrary velocity-window (`compute_windowed_kinematics`) rest-frame $W_r \pm \sigma(W_r)$, $\log_{10} N_{\mathrm{AOD}}$, $\Delta v_{90}$, saturation detection (`min F < 0.05`), and exact adaptive-quadrature Voigt Curve-of-Growth solver (`log N in [11.5, 21.5]`). |
| `crates/cgs-core/src/volume.rs` | Multi-core `rayon` $N^3$ voxelizer and 5-level nested (`L0–L4`) cube generator for base fields (`nH`, `T`, `Z`, `vx/vy/vz`), TEMET thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), 7 ion densities, and 12 CLOUDY `SB_*` cubes. |
| `crates/cgs-core/src/voronoi_render.rs` | Camera-target-local FP32 remapped `LocalVoronoiIndex` (`10^5×` deep-zoom stability inside 50 Mpc boxes), allocation-free `rayon`-parallel SALSA Appendix A Voronoi bisector projection &amp; $O(1)$ focal-plane slices, progressive strides (`4 / 2 / 1`), `3σ` display bounds, and per-16-pixel `AtomicU64` `< 5 ms` cancellation. |
| `crates/cgs-core/src/clipmap.rs` | `AdaptiveClipmapBrick`, `ClipmapHysteresis`, and `AdaptiveClipmapCascade` (`L2..L4`) keeping GPU VRAM constant at arbitrary zoom. |
| `crates/cgs-core/src/roi.rs` | 3D ROI gas-cell histogram extractor (`log nH`, `log T`, `log Z`, `p16/p50/p84`, iterative `3σ` clipping) and `rayon`-parallel `n×n` 16-ion sightline bundle synthesizer with ensemble median/IQR and covering fraction $f_c$. |
| `crates/cgs-core/src/io/` | Pure-Rust `multifile.rs` (numerical shard discovery for `snapdir_*` and shard-0 auto-stitch), `fits_loader.rs` (FITS 2D/3D/4D `BITPIX` + WCS + degenerate-axis squeeze), `schema.rs` (multi-code field alias table), and `brick_index.rs` (63-bit Morton Z-order `.cgs-idx` sidecar). |
| `crates/cgs-core/src/atlas.rs` | Unified 4-scale Hugging Face Atlas registry (`ISM`, `CGM`, `ICM`, `IGM`) and local `DiskCache`. |
| `crates/cgs-core/src/lib.rs` | Pure-Rust astrophysical compute engine exposing **152 public scientific modules** (core radiative transfer, spectroscopy, 46 Dual-Engine Toolkit kernels, cosmology, dynamics, MCRT, lensing, and multi-messenger physics). |
| `crates/cgs-server/src/lib.rs` | Modular **155-file** Axum 0.8 router (`118` `/api/toolkits/*` Dual-Engine routes + core REST endpoints), `TNGS` v1/v2 binary decoder, HF SSD proxy, 10 s TTL-cached telemetry, `/ws/telemetry`, and static `ui/dist` + `portals/` serving. |
| `crates/cgs-server/src/local_viz.rs` | Live `tng50-viz/2` manifest and gzipped `L0–L4` gas + `S0–S4` star cube server for local HDF5/FITS/NPZ datasets. |
| `crates/cgs-server/src/live_rpc.rs` | Bidirectional JSON-RPC 2.0 WebSocket bridge (`/ws/live`, up to 16 clients, monotonic `sequence` `-32001 Superseded` guard, `float32` `(value, weight)` frame export, optional `CGS_LIVE_TOKEN` auth with `CGS_AUTH_TOKEN` fallback). |
| `crates/cgs-cli/src/main.rs` | **34 CLI subcommands**: 18 core/workflow/ops commands (`serve`, `health`, `build-index`, `bench`, `raycast`, `radial-stats`, `toolkit`, `maps`, `camels`, `voxelize`, `survey`, `inspect`, `completions`, `backends`, `cluster`, `orchestrator`, `envs`, `labs`) plus 16 dedicated Dual-Engine toolkit subcommands (`agama`, `dsps`, `galapy`, `galax`, `grizli`, `halox`, `linetools`, `msaexp`, `pianistpy`, `powderday`, `pyigm`, `rascas`, `rbcodes`, `smart`, `thor`, `voigtfit`). |

### Frontend & Native Desktop (`ui/`, `portals/`, `src-tauri/`)

- **Design &amp; Icon Systems:** Built on the **Tactile Elevated Design System** with Calm Graphite dark / Warm-Neutral light themes and a **7-Style live-switchable Icon System** (`ui/src/state/settingsStore.ts`: `Monochrome Integrated` (default), `Liquid Crystal`, `Obsidian Titanium`, `Tactile 3D`, `Enamel Cloisonne`, `Spatial Frosted`, `Satin Vibrant`).
- **`ui/src/state/`**: `store.ts` (central reactive store), `settingsStore.ts` (icon styles, tooltips, math typography, accessibility, audio), `workspaceRouter.ts` (4-tab workspace router), `comparison.ts` (pinned multi-galaxy Reference overlay), `history.ts` (`Alt+←` / `Alt+→` navigation stack).
- **`ui/src/api/`**: `client.ts` (typed REST client + hosted/local routing), `liveRpc.ts` (`/ws/live` client bridge).
- **`ui/src/components/`**: `TopHeader.ts`, `ScaleRail.ts`, `SplitPane.ts`, `Viewport3D.ts`, `RenderStudioPanel.ts` (**6-Tab Pro 3D Render Studio**: `Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), `LabsHubModal.ts` (**120 Labs Hub tools**, **46/46 Dual-Engine Toolkits**, **126 registered lazy-split modals** in `ui/src/main.ts`), `SpectraPane.ts`, `IonZoomModal.ts`, `AnalysisView.ts`, `RoiBundlePanel.ts`, `AskChatDrawer.ts`, `SpectrumExplainerModal.ts`, `Hdf5Modal.ts`, `ExportModal.ts`, `CommandPalette.ts`, `ShortcutsModal.ts`, `HelpModal.ts`, `PerfHud.ts`, `StatusBar.ts`.
- **`portals/`**: Synced, SHA-256-deduplicated (`portals/shared/js/`) production WebGL2 raymarcher and unified 3D stage (`portals/unified3d/index.html`), marked `linguist-vendored` in `.gitattributes`.
- **`src-tauri/`**: Tauri 2.0 desktop wrapper embedding `cgs-server` on a dynamic loopback port, wiring native OS menus (`File | Edit | View | Scale | Help`) via `cgs-menu-action`.

---

## 3. Binary & Wire Contracts

### `CGS1` Binary Snapshot Stream (`cgs-core::snapshot`, `scripts/hdf5_mmap_bridge.py`)
- Little-endian binary stream prefixed by 4-byte ASCII magic `b"CGS1"`, format code ID (`u32`), snapshot metadata (redshift, box size, disk frame basis `(xhat, yhat, lhat)`), cell count `N`, and Structure-of-Arrays (SoA) `f32` buffers (`x, y, z, vx, vy, vz, nh, temp, z_solar, hsml`, plus optional `PartType4` stellar coordinates/masses/ages).
- Zero-copy handoff over stdout pipe or `.cgs-snap` disk file eliminates C HDF5 ABI coupling.

### `TNGS` Sightline Spectra Binary (`cgs-server::decode_tngs_bytes`)
- Raw or gzip-wrapped `s/<sid>.bin` files prefixed by 4-byte ASCII magic `b"TNGS"`.
- Supports **v1** (3 canonical lines) and **v2** (1..12 registry keys, finite `v_sys`, per-line wavelength grid `(u0, du, rest, n <= 20,001)`, quantized 16-bit normalized flux) matching `portals/cgm/js/fit.js::decodeTNGS` byte-for-byte.

### Embedded CLOUDY LUTs & COS LSF Tables (`crates/cgs-core/data/`)
- **`cloudy_ions_16.bin`** (`1,639,680` bytes): `u8` row-major tensor `(16 ions, 5 redshifts [0, 0.5, 1, 2, 3], 56 log nH [-7..+4], 6 log Z [-3..+1], 61 log T [3..9])` for `CLOUDY c17.03 / FG11`, linearly mapped across `log10 f_ion in [-12.0, 0.0]`, achieving `< 0.02 dex` median error vs. FP32 `grid_ions.hdf5`.
- **`cloudy_ions_16_c23_fg20.bin`** (`1,639,680` bytes): identical `(16, 5, 56, 6, 61)` `u8` tensor layout and quantization for `CLOUDY c23.01 / FG20` (`fg20_spec_nu.dat`).
- **`uvb_gamma_hi.tsv`**: $\log_{10}\Gamma_{\mathrm{HI}}(z)$ of the FG11 and FG20 backgrounds, z = 0 to 3, for the interpolation between redshift nodes.
- **`cloudy_emissivity_z0.bin`** (`245,952` bytes): `u8` row-major tensor `(12 lines, 56 log nH, 6 log Z, 61 log T)` for `CLOUDY c17.03 / FG11`, linearly mapped across `log10 eps in [-48.0, -12.0]` (`q == 0` encodes `-60.0` negligible).
- **`cos_lsf/{G130M_1291_LP4.txt,G160M_1611_LP4.txt}`** (`53,040` and `67,184` bytes): STScI HST/COS FUV line spread function tables (`321` pixel offsets `-160..+160`, embedded via `include_str!` in `cgs-core::cos_lsf`).

### `.cgs-idx` 63-Bit Morton Spatial Brick Sidecar (`cgs-core::io::brick_index`)
- Prefix `b"CGSI"`, version `u32 = 1`, storing contiguous `SpatialBrick` records `{ key: u64 (21 bits/axis Morton3), shard_idx, cell_offset, cell_count, bbox_min[3], bbox_max[3] }` for out-of-core frustum/AABB culling across terabyte multi-file snapshots.

### 3-Way Linked Brushing Bridge (`postMessage` + `CustomEvent`)

<div align="center">
<img src="assets/diagrams/brushing-bridge.svg" alt="3-Way linked brushing across 3D WebGL2 Viewport, 16-Ion Spectra, and Analysis" width="900">
<br><sub>Source: <code>assets/diagrams/brushing-bridge.mmd</code></sub>
</div>

- **Host → 3D Stage (`postMessage`):** `cgs-sync-ray`, `cgs-highlight-velocity`, `cgs-set-theme`, `cgs-toggle-layer`, `cgs-set-orbit`, `cgs:camera-preset`, `cgs-cancel-load`.
- **3D Stage → Host (`postMessage`):** `cgs-ray-selected` (`Shift+Click` aiming), `cgs:keydown` (capture-phase shortcut forwarding outside form fields), ROI marquee screen bounds.
- **Host Pane Events (`window.CustomEvent`):** `cgs:highlight-velocity` (`source: 'spectra' | 'phase-diagram'`) linking velocity crosshairs and $T$–$n_{\mathrm{H}}$ phase parcels to the 3D ray marker in real time.

### `/ws/live` JSON-RPC 2.0 Protocol (`cgs-server::live_rpc`)
- Methods: `get_state`, `set_projection_bounds`, `set_camera`, `get_frame` (returns base64 little-endian `float32` `(value, weight)` projection planes).
- Enforces monotonic `sequence` numbers; stale requests receive error `-32001` (`Superseded`). Optional bearer/query authentication via `CGS_LIVE_TOKEN` (falling back to `CGS_AUTH_TOKEN` on `/ws/live` whenever `CGS_LIVE_TOKEN` is unset).

---

## 4. Caching, Telemetry Budgets & Failure Modes

| Subsystem | Target Budget | Behavior on Degradation / Failure |
| :--- | :--- | :--- |
| SSD HF Cache Proxy (`/api/hf-cache`) | `< 1 ms` repeat hit (QA gate `< 10 ms`) | Rejects non-whitelisted hosts & path traversal (`400/403`); surfaces upstream HTTP error cleanly without corrupting cached files. |
| Server Telemetry (`/api/telemetry`) | `0.19 ms` p50 (10 s TTL cache) | Avoids per-request directory walks; invalidated explicitly on `POST /api/cache/clear`. |
| Local Snapshot Inspection (`/api/simulation/inspect`) | `2–75 ms` (QA gate `< 500 ms`) | Reads headers only (no full particle payload); gracefully falls back if optional `h5py` is absent for non-HDF5 formats (FITS/NPZ/CGS1 work pure-Rust). |
| 3D Stage WebGL2 Context | Zero leaked contexts across switches | Monotonic `loadId` cancels stale loads; `cgs-cancel-load` disposes outgoing buffers before mounting the next object. |
| Ask Chat Drawer (`#ask-chat-drawer`) | `< 50 ms` local response | Runs 100% offline against the built-in grounded astrophysics corpus; degrades automatically from optional portal `/api/chat` on network outage. |

---

## 5. Architecture Decision Records (ADRs 1–7)

1. **ADR-1: Pure-Rust `cgs-core` without `libhdf5-dev` linking.** Linking C `libhdf5` breaks cross-platform macOS/Windows/Linux Tauri CI builds. Using a pure-Rust core + zero-copy `CGS1` Python bridge keeps `cargo build` and `tauri-action` self-contained while reading arbitrary HDF5 schemas.
2. **ADR-2: Exact SALSA Appendix A Voronoi bisector stepping over fixed-step sampling.** Fixed spatial steps alias thin (< 1 kpc) cold CGM clouds. Exact KD-tree bisector stepping guarantees $|\sum \Delta l - L| < 10^{-12}\,\mathrm{kpc}$ in `~1 ms` per sightline on 2M cells. It is the default for moving-mesh and grid data; particle data that records its smoothing kernel is integrated kernel by kernel instead (`docs/SIGHTLINE_ESTIMATORS.md`).
3. **ADR-3: Compile-time embedded quantized CLOUDY LUTs & COS LSF tables (`include_bytes!` / `include_str!`).** Embedding `cloudy_ions_16.bin` (`1.64 MB`, c17.03 / FG11), `cloudy_ions_16_c23_fg20.bin` (`1.64 MB`, c23.01 / FG20), `cloudy_emissivity_z0.bin` (`246 KB`), and `cos_lsf/` (`~120 KB`) inside `cgs-core` guarantees zero-network deterministic offline ionization, surface brightness, and COS LSF convolution in desktop installers with `< 0.02 dex` median LUT error.
4. **ADR-4: Unified `/portals/unified3d/` WebGL2 iframe stage over rewriting 4 scale engines.** Reusing the battle-tested `viewer3d.js` + `raymarch.js` + `tf.js` GLSL3 pipeline via a typed `postMessage` contract guarantees 100% visual parity across all 4 web portals and local HDF5 volumes via `/api/local-viz/`.
5. **ADR-5: Zero-framework TypeScript UI + native OS typography.** Avoiding heavy SPA frameworks and external web fonts keeps bundle size small, startup instantaneous, and desktop ergonomics aligned with macOS/HIG scientific tools.
6. **ADR-6: Local SSD write-through Hugging Face proxy inside `cgs-server`.** Intercepting `tanmay-starslab` HF fetches via `/api/hf-cache` eliminates repeated multi-megabyte cube downloads and unlocks sub-millisecond switching across all 945 objects offline after first view.
7. **ADR-7: Bidirectional `/ws/live` JSON-RPC 2.0 with monotonic sequence cancellation.** Inspired by THOR Live Display while fixing unauthenticated open ports and stale-frame races via optional `CGS_LIVE_TOKEN` (or `CGS_AUTH_TOKEN` fallback) auth and `-32001 Superseded` sequence guards.
