# Cosmic Gas Studio

**Real-Time Multiphase Astrophysics Engine & Native Workstation**

Cosmic Gas Studio is a pure-Rust astrophysical compute engine (`cgs-core`), HTTP/WebSocket workstation server (`cgs-server`), CLI (`cgs-cli`), and WebGL2 + Tauri 2.0 desktop studio (`ui/`, `src-tauri/`) for interactive 3D volumetric exploration and exact 16-ion FP64 Voigt absorption-line spectroscopy across **4 cosmic scales**: **ISM**, **CGM**, **ICM**, and **IGM**.

Built with **100% first-party MIT-licensed code** (`Copyright (c) 2026 Tanmay Singh (StarsLab)`).

![Cosmic Gas Studio — Obsidian Dark Workstation](docs/readme/studio-dark.png)

---

## Download Standalone Desktop App (v0.6.0)

One-click native desktop installers (bundled with the bespoke Cosmic Gas Studio icon, the unified single-workspace 3D + 16-ion Spectra studio, all 4 exact production web-portal engines `ISM / CGM / ICM / IGM`, pure-Rust `cgs-core` SALSA + CLOUDY c17.03 engine, embedded `cgs-server` with local SSD Hugging Face caching, and all 901 catalog objects — no Python or Rust toolchain required) are published automatically via GitHub Releases:

| Platform | Architecture | Installer Format |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon (`aarch64` — M1/M2/M3/M4) | `.dmg` |
| **macOS** | Intel (`x86_64`) | `.dmg` |
| **Windows** | 64-bit (`x86_64`) | `.msi` & NSIS `-setup.exe` |
| **Linux** | 64-bit (`x86_64`) | `.AppImage`, `.deb` & `.rpm` |

Download the latest installers from the [GitHub Releases](https://github.com/tanmay-starslab/cosmic-gas-studio/releases) page, or use the built-in **Update** button (`File → Check for Updates…` or the top-bar update checker) inside the app to check for and download new releases.

### macOS First Launch (Gatekeeper 1-Liner)

Because the macOS `.dmg` builds are currently ad-hoc signed rather than Apple-notarized, run this one-liner in Terminal after dragging **Cosmic Gas Studio.app** into `/Applications`:

```bash
xattr -cr "/Applications/Cosmic Gas Studio.app"
```

---

## Architecture Highlights & Recent Updates

- **Wave 19A Context-Aware Ask Chat Drawer & 5-Case Interactive Spectrum Explainer (`#ask-chat-drawer`, `#spectrum-explainer-modal`)**:
  - **Ask Cosmic Gas Studio (`[data-action='toggle-ask']`, shortcut `A`, `⌘K`, `Help → Ask Cosmic Gas Studio`):** Right-anchored frosted liquid-glass astrophysics assistant (`#ask-chat-drawer`) grounded in the active cosmic scale, halo, impact parameter $b$, redshift $z$, and top detected ions. Works 100% offline locally across ISM/CGM/ICM/IGM physics, CLOUDY c17.03 CIE/PIE ionization, SALSA/THOR Voronoi ray-tracing, Voigt profiles, Curve of Growth, covering fractions, and observatory detectability (with optional live portal `/api/chat` backend when configured) and links directly into the Interactive Explainer.
  - **5-Case Interactive Spectrum Explainer (`[data-action='open-explainer']`, Spectra footer `How it's made`, `⌘K`, `Help → How Was This Spectrum Made?`):** Full-featured 5-stage radiative-transfer laboratory (`1. Geometry` → `2. CLOUDY c17.03` → `3. Optical Depth τ(v)` → `4. LSF & Noise` → `5. Voigt Fit & Kinematics`) across **5 cases** — `ISM (pc–500 pc)`, `CGM (10–300 kpc)`, `ICM (0.1–3 Mpc)`, `IGM (10–300 Mpc)`, and `Local Sim (SALSA Voronoi)` — with live `Impact b`, `Resolving Power R`, and `S/N` sliders driving an analytical Tepper-Garcia Voigt engine, exact 2D Voronoi bisector visualization, optional on-demand portal walkthrough embed, and full Dark Obsidian + Light Alabaster contrast parity.
- **Wave 16 THOR Live Display Trilogy (3D Depth-Slab Slicing, Ortho/Perspective + FOV, Field-Smart `3σ` Colorbar, Interactive 3D ROI Probe & `/ws/live` JSON-RPC 2.0 Bridge)**:
  - **Zero-Reload 3D Depth-Slab Clipping & Seamless Orthographic / Perspective Camera (`[data-v3d-depth-near]`, `[data-v3d-depth-far]`, `[data-v3d-proj]`, `[data-v3d-fov]`):** Clip raymarch integration along the line of sight via `uDepthBounds` (`[0.00, 1.00]`) with zero volume reload, switch seamlessly between Perspective (`FOV 15°–90°`) and zero-parallax Orthographic projection (`uOrtho`, `uCamDir`, exact `hVis` scale matching), and auto-range colormaps via `Auto`, iterative `3σ Clip`, and `Smooth` EMA (`α = 0.20`, snapping instantly on active field changes with zero yellow flash).
  - **Interactive 3D ROI Probe (`B` / `Alt+Drag`, `#roi-bundle-panel`) & 16-Ion `n×n` Sightline Bundles (`POST /api/roi/histogram`, `POST /api/ray/bundle`):** Drag a gold dashed ROI box across any 3D volume to inspect live **2D Pixels** framebuffer histograms, **3D Cells** ($\log n_{\mathrm{H}}$, $\log T$, $\log Z/Z_\odot$) distributions via Rust `cgs-core::roi`, and `rayon`-parallel **$3\times 3 / 5\times 5 / 8\times 8$ 16-Ion Sightline Bundles** with ensemble median + IQR ($p_{16}\text{–}p_{84}$) profiles, covering fraction $f_c(> N_{\mathrm{th}})$, Flux $F(v)$ / Optical Depth $\tau(v)$ toggle, directional `← Toward Observer` / `Away →` markers, and one-click CSV export.
  - **Live JSON-RPC 2.0 WebSocket Bridge (`/ws/live` & `scripts/cgs_live_client.py`):** Drive the open Cosmic Gas Studio UI programmatically from Python, Jupyter, or MCP agents with `get_state`, `set_projection_bounds`, `set_camera`, `get_frame` (base64 little-endian `float32` `(value, weight)` planes), monotonic `sequence` `Superseded` (`-32001`) cancellation guard, and optional `CGS_LIVE_TOKEN` bearer/query auth.
- **Unified Single-Workspace Architecture (`/portals/unified3d/index.html` + Split 3D & 16-Ion Spectra Studio)**:
  - Consolidates all **901 catalog objects** across **ISM (6)**, **CGM (507)**, **ICM (382)**, **IGM (6)**, and **Local HDF5 (Rust)** snapshots into one fluid split-pane workspace with a collapsible left Object Rail (`[`), **Jakob's Law left-docked 3D controls rail (`#v3d-left-rail`)** and slide-out liquid-glass **3D Controls Drawer (`#v3d-controls-drawer`)**, and **native OS typography** (`SF Pro` / `-apple-system` / `system-ui` sans & `ui-monospace` with tabular numerals, `>= 13px` readable UI scale, compact 2-row toolbars, and zero middle-dot `·` separators).
  - Mounts the exact scale-matched `viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` + `headctl.js` + `temet.js` + `cloudy_emissivity.js` engine for both hosted 5-level $256^3$ HF cubes and live Rust `/api/local-viz/` HDF5 volumes, with monotonic `load_id` + `cgs-cancel-load` switch coalescing for zero WebGL context leaks.
  - High-contrast **Dark Obsidian** and **Light Alabaster** glass themes (`T`) with atomic theme-switching across the host UI, Spectra canvas, and 3D stage.
- **Wave 18 Native Voronoi Super-Resolution & Adaptive Clipmap Engine (`POST /api/local-viz/superres`, `Viewport3D.setRenderMode`)**:
  - Adds a segmented **Render Engine** switcher inside the left-docked `3D Controls` drawer (`60 FPS Clipmap` | `Native Voronoi` | `Voronoi Slice`) plus programmatic `Viewport3D.setRenderMode(mode)` control.
  - Keeps orbiting/zooming locked at 60 FPS on the WebGL2 multi-level clipmap (immediately cancelling and hiding the overlay on pointer/wheel interaction), then after a `150 ms` camera-settle debounce streams progressive `stride=4` → `stride=1` `f32` Voronoi projection/slice planes from `POST /api/local-viz/superres` (with `demo_voronoi: true` preview support in Hosted Atlas mode and live snapshot cells in Local Simulation mode), mapped through the active `colormaps.js` LUT onto `<canvas id="v3d-voronoi-overlay">` with a subtle top-center `[data-v3d-superres-badge]` status chip.
- **Wave 11 Observational Spectroscopy & 3-Way Glue Brushing (`Velocity Stack`, `Shift+Drag` Caliper, Ion Blinking & `T`–`nH` ↔ 3D Linking)**:
  - **Aligned Velocity Stack View:** Switch Spectra seamlessly between the 16-panel **Grid** (`[data-spectra-view='grid']`) and a vertically aligned multi-ion **Velocity Stack** (`[data-spectra-view='stack']`) sharing one common $v_{\mathrm{LOS}}$ axis to inspect kinematic alignment across ionization states, with clean 3-column Grid readability verified on **MacBook 13" (`1280 × 800`)**.
  - **Ion Zoom `Shift+Drag` EW/AOD Caliper & Zoom-Preserving Ion Blinking:** Cycle ions (`[data-zoom-prev-ion]` / `[data-zoom-next-ion]`) without resetting the active velocity zoom window, and toggle Measure mode (`[data-zoom-measure]`) or **`Shift+Drag`** across the flux plot to compute exact custom-window rest-frame $W_r \pm \sigma(W_r)$ and $\log_{10} N_{\mathrm{AOD}}$ directly in `[data-zoom-caliper-readout]`.
  - **3-Way Glue Brushing ($T$–$n_{\mathrm{H}}$ ↔ 3D ↔ Spectra) & Analysis Ion Sync:** Hovering any gas parcel in the Analysis $T$–$n_{\mathrm{H}}$ phase diagram dispatches `cgs:highlight-velocity` (`source: 'phase-diagram'`) to illuminate that exact cold/warm/hot parcel along the 3D sightline in real time, while active ion selection syncs automatically from Spectra into Analysis (`setSelectedIon`).
  - **Unified Keyboard Shortcuts:** Harmonized single-source keyboard shortcuts across the host shell, 3D camera presets, Ion Zoom blinking/caliper, and `?` Keyboard Shortcuts overlay.
- **Real 901 HF Sightline Spectra Caching & Local SSD Proxy (`GET /api/hf-cache`, `/api/hosted/catalog`, `/api/hosted/spectrum`)**:
  - Streams real precomputed 5-level $256^3$ cubes, sightline catalogs (`catalog.json`), TNGS v1/v2 sightline binaries (`s/<sid>.bin`), and Voigt component tables (`components.json`) for all 901 objects from `https://huggingface.co/datasets/tanmay-starslab/` through the embedded Rust SSD cache proxy (`~/.cache/cosmic-gas-studio/hf/`).
  - Assets are fetched once and served on every subsequent load directly from local SSD with `X-CGS-Cache: HIT` in **`< 2 ms`** (verified `< 10 ms` end-to-end by `scripts/qa_visual_suite.py`).
- **Bidirectional 3D-to-Velocity Linking, 3D Camera Presets & Shift+Click Sightline Aiming**:
  - Selecting or dragging a 3D sightline ray (`impactB`, `azimuthDeg`, `inclinationDeg`) — or **`Shift+Click`** directly on the 3D stage to aim a live quasar sightline through any gas structure — immediately syncs (`cgs-ray-selected` / `cgs-sync-ray`) to update the absorption spectra and multi-facility **Detectability** diagram (`XRISM`, `Athena X-IFU`, `LEM`, `COS`, `MagAO-X`, `HWO`, `E-ELT`).
  - Smooth **3D Camera Presets** (`Face`, `Edge`, `Iso`, `Reset` — shortcuts `F`, `E`, `R`) provide instant reproducible viewing geometries with animated spherical interpolation.
  - Hovering across any velocity pixel $v_{\mathrm{LOS}}$ or pinning a Voigt component dispatches `cgs:highlight-velocity` → `cgs-highlight-velocity` to render a linked 3D ray-parcel callout marker & sightline emphasis directly in WebGL2; clicking any ion card opens the docked bottom Voigt inspector ($\log_{10} N$, $\mathrm{EW}$, $b_{\mathrm{eff}}$, $v_{\mathrm{cen}}$, $N\sigma$) with zero plot occlusion.
- **Observational Kinematics, Windowed Caliper Solver & Exact Voigt Curve-of-Growth Engine (`cgs-core::kinematics`, `GET /api/kinematics/cog`, `cgs-cli --latex` & Ion Zoom Modal)**:
  - Pure-Rust `cgs-core::kinematics::compute_kinematics` and `compute_windowed_kinematics` (integrating strictly over arbitrary velocity caliper intervals $[v_{\min}, v_{\max}]$ with exact linear boundary clipping, reversed-bound normalization, and empty-window safety) compute exact rest-frame equivalent width $W_r \pm \sigma(W_r)\,[\mathrm{m\AA}]$, apparent optical depth column density $\log_{10} N_{\mathrm{AOD}}$ (Savage & Sembach 1991, flagging saturated lines with `>`), $\Delta v_{90} = v_{95} - v_{05}$, centroid $\bar{v}$, and saturation flagging (`min F < 0.05`).
  - Stacked Velocity Alignment mode (`[data-spectra-view='stack']`) pairs interactive drag velocity calipers with live multi-ion column-density ratios (`[data-caliper-ratios]`) and one-click windowed LaTeX table export (`[data-caliper-latex]`).
  - Exact pure-Rust Voigt **Curve-of-Growth** solver (`curve_of_growth_ew_ma`, `compute_cog_curves`, exposed at **`GET /api/kinematics/cog?ion=OVI&b=10,25,50`**) integrates $1 - e^{-\tau(v)}$ using the 40-term Faddeeva Voigt function $H(a, u)$ and adaptive core + logarithmic damping-wing quadrature across linear, flat-saturated, and DLA Lorentzian damping wings ($\log_{10} N \in [11.5, 21.5]$) for all 16 ions, paired with the Ion Zoom Modal's interactive Curve-of-Growth view (`[data-zoom-view='cog']`).
  - Toggle the Ion Zoom x-axis between velocity $v\,[\mathrm{km\,s^{-1}}]$ and rest-frame wavelength $\lambda_{\mathrm{rest}}\,[\text{\AA}]$, copy publication-ready **LaTeX** absorption summary tables in one click (or generate them headlessly via `cgs raycast --snapshot demo-cgm --latex`), and simulate **Observatory Presets & Observed Redshift $z_{\mathrm{obs}}$** (`HST/COS`, `Keck/HIRES`, `VLT/UVES`, `XRISM`, `Athena X-IFU`, etc.) inside **Detectability** and **Spectra** with live in-band wavelength coverage badges.
- **Navigation History (`Alt+←` / `Alt+→`), 3D Iframe Shortcut Pass-Through (`cgs:keydown`), `?` Keyboard Shortcuts Overlay & SSD Cache Manager (`GET /api/stats`, `GET /api/telemetry`, `POST /api/cache/clear`)**:
  - Back/forward object navigation history (`Alt+ArrowLeft` / `Alt+ArrowRight`) cleanly restores previously visited halos/clusters, paired with a frosted-glass **`?` Keyboard Shortcuts** overlay (`[data-shortcuts-modal]`, dismissible via `Esc`) and capture-phase **`cgs:keydown` 3D iframe shortcut pass-through** (forwarding `1`/`2`/`3`/`0`, `[`/`]`, `T`, `F`, `P`, `E`, `?`, `Esc`, `⌘K`/`Ctrl+K`, and `Alt+←`/`Alt+→` to the host Studio while ignoring form fields inside the 3D controls drawer).
  - Live SSD Cache Manager diagnostics inside **Help → Data Credits** (`[data-cache-stats]` via `GET /api/stats` + safe in-directory purge `[data-cache-clear]` via `POST /api/cache/clear`) alongside a 10s TTL-cached **`GET /api/telemetry`** endpoint (`{ rss_mb, cache_files, cache_mb, uptime_sec, core_version }`, `< 0.2 ms` p50 cached hits) so `PerfHud` polling never stalls disk I/O.
- **Quantitative Analysis Suite (Radial $N_{\mathrm{ion}}(b)$, Exact CLOUDY c17.03 $f_{\mathrm{ion}}$ Phase Contours, Covering Fraction $f_c(b)$, Ion-Ion Diagnostics, 1D LOS Physical Profile Inspector & Multi-Galaxy Comparison)**:
  - **Radial + Phase & Exact CLOUDY c17.03 $f_{\mathrm{ion}}$ Contours (`GET /api/cloudy/ion-locus`):** Interactive radial column-density profiles $N_{\mathrm{ion}}(b)$ (with running median & 16th–84th percentile bands) paired with the sightline $T$–$n_{\mathrm{H}}$ phase diagram overlaid with exact embedded CLOUDY c17.03 $f_{\mathrm{ion}}(n_{\mathrm{H}}, T, z)$ equilibrium contours (`[data-cloudy-contour-toggle]`, CIE peak $\log T$ & cool PIE peak $\log n_{\mathrm{H}}$) and click-to-jump sightline navigation.
  - **Covering Fraction $f_c(b)$ & Ion-Ion Diagnostics with Exact CLOUDY c17.03 CIE/PIE Ratio Bands (`f_c + Ion-Ion`, `GET /api/cloudy/ion-ratio`):** Radial covering fraction $f_c(b;\, > N_{\mathrm{thresh}})$ with exact 68% ($1\sigma$) Wilson score binomial confidence intervals and a live $\log_{10} N_{\mathrm{th}}$ threshold slider, paired with an interactive multi-ion `Ion X` vs. `Ion Y` column-density scatter diagnostic overlaid with exact CLOUDY c17.03 CIE & PIE ion-ratio bands computed by `cgs-core::ionization::compute_cloudy_ion_ratio` (`GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0&log_z=-0.5`, toggleable via `[data-cloudy-ratio-toggle]`, Asplund et al. 2009 solar abundances scaled by $10^{\log Z/Z_\odot}$, click any dot to jump directly to that sightline in 3D & Spectra) plus 2× Retina PNG export in both Dark Obsidian and Light Alabaster themes.
  - **1D Line-of-Sight Physical Profile Inspector (`[data-analysis-mode='los']`) & Rust SALSA Voronoi `los_profile`:** Dual-panel 1D sightline physical profile inspector plotting $\log_{10} n_{\mathrm{H}}(s)$, $\log_{10} T(s)$, $\log_{10}(Z/Z_\odot)(s)$, and $v_{\mathrm{LOS}}(s)$ along the active ray (centered at closest approach $s = 0\,\mathrm{kpc}$) with synchronized dual-canvas hover crosshairs and tooltips. Powered on native snapshots by `cgs-core::raycast::LosSample` (`{ s_kpc, log_nh, log_t, log_z, v_los_kms }`), recorded cell-by-cell during exact SALSA Voronoi bisector traversal, capped to `<= 256` samples with extrema-preserving decimation, and returned as non-breaking `los_profile` on `POST /api/ray/cast` and `/api/spectrum`.
  - **Multi-Galaxy Comparison Overlay:** Pin any active galaxy as a Reference (`Pin as Reference`), then switch to any other catalog object to overlay Reference radial profiles in Analysis and Reference absorption flux in Spectra with one-click Reference clearing.
- **Publication Figure Export, Full Halo Catalog CSV & `.cgs-session.json` Research Sessions**:
  - Dedicated Publication Figure Export & Session modal compositing high-DPI figures with live canvas preview, **Light Journal Paper** / Dark theme presets, one-click **Full Halo Catalog CSV** export (`[data-export-catalog-csv]`), and portable `.cgs-session.json` save/load to preserve active scale, object, sightline, layout, and comparison state.
- **Native Tauri v2 OS Menu Bar & Opt-In GPU/FPS Telemetry HUD**:
  - Desktop builds expose a native OS menu bar (**File**, **View**, **Scale**, **Help**) wired to the Studio shell via `cgs-menu-action` events for one-click HDF5 opening, figure export, session save/load, layout/theme switching, scale jumps, and updates.
  - Lightweight opt-in frosted-glass **GPU/FPS Performance HUD** (`#perf-hud`, hidden by default; toggle via status bar or `View → Toggle GPU / FPS Perf HUD`) displaying live rolling FPS, frame time (`ms`), trimmed WebGL2 renderer, and embedded Rust server RSS memory (`MB`).
- **Split-Ratio Persistence, Generalized Open Simulation Browser & Compact `1024 × 700` Polish**:
  - Draggable 3D/Spectra split divider (`30%–72%`, double-click or `Home`/`0`/`Enter` to reset to `50/50`, `←`/`→` keyboard stepping) persists automatically across sessions in `localStorage` (`cgs_split_ratio_v1`).
  - Generalized **Open Simulation** browser (`File → Open Simulation / Snapshot…`, top-right **`Open Sim`** pill, left-rail **`Open Simulation…`** button, or full-window `.hdf5, .h5, .fits, .fit, .npz` drag-and-drop) supports single snapshots, multi-file snapshot directories (`snapdir_600` or shard-0 auto-stitching), cutouts, **FITS 3D cubes**, and **NPZ** volumes across AREPO / IllustrisTNG, GIZMO / FIRE-2, SIMBA, EAGLE, SWIFT, Auriga, Enzo/FOGGIE, and Athena++, complete with a sub-150 ms **Live Simulation Preview Card** (`POST /api/simulation/inspect`) showing detected simulation code, shard count, disk size, redshift $z$, box/cube dimensions, PartType counts (`Gas`, `Dark Matter`, `Stars`, `Black Holes`), and detected fields.
  - Compact responsive header, colorbar, and floating-pill layout verified overlap-free with zero horizontal overflow at **`1024 × 700`** MacBook viewports.
- **62-Step Unified Master Playwright Visual Regression, A11y & SSD Cache Suite (`scripts/qa_visual_suite.py`)**:
  - Timeout-guarded, zero-leak **62-step** unified Playwright suite verifying SSD repeat-hit latency (`< 10 ms`), all 4 scales (`CGM`, `ISM`, `ICM`, `IGM`), Local HDF5 (`cutout_slim_R400_sub488530.hdf5`), Dark & Light themes, 3D Controls Drawer, CLOUDY Emission SB, Detectability, Ion Zoom modal, Sightline Scrubber, Favorites Bookmark, Open Simulation File Browser, Radial + Phase & click-to-jump, `f_c + Ion-Ion`, Light Alabaster Analysis contrast, URL hash deep-link restore, `1024 × 700` compact MacBook and `1280 × 800` MacBook 13" overlap & overflow checks, Multi-Galaxy Comparison overlay, Publication Figure Export & `.cgs-session.json` modal, GPU/FPS Perf HUD toggle, Ion Zoom Kinematics, 3D Camera Presets, Light Alabaster Ion Zoom & Detectability, Observatory Presets & Redshift $z$ Simulation, `?` Keyboard Shortcuts Overlay, Live `GET /api/stats` & Navigation History Restore, Exact CLOUDY c17.03 $f_{\mathrm{ion}}$ Phase Contours, SSD Cache Stats & Catalog CSV Export, Zero Middle-Dot Gate (`zero_middle_dots`), Jakob's Law Left 3D Controls Rail (`left_3d_controls_jakobs_law`), Readable Native Typography Scale (`readable_typography_scale`), Compact `1024 × 700` Toolbar Vertical Budget (`compact_toolbar_budget`), 1D LOS Physical Profile Inspector (`analysis_los_profile` & `analysis_los_light_hover`), Ion Zoom Curve of Growth (`ion_zoom_curve_of_growth` & `ion_zoom_cog_light`), Exact CLOUDY c17.03 CIE/PIE Ion-Ratio Bands (`ion_ion_cloudy_ratio_band`), Accessibility & Keyboard Tab Focus + 3-Viewport Overflow Audit (`accessibility_keyboard_audit`), Aligned Velocity Stack & Interactive Drag Caliper (`spectra_velocity_stack_caliper`), Ion Zoom Caliper & Blink (`ion_zoom_caliper_blink`), Sub-5 ms Rust Telemetry (`telemetry_latency_sub5ms`), 3D Canvas Focus Shortcut Pass-Through (`canvas_focus_shortcut_forward`), Velocity Caliper LaTeX Export & Ion Ratios (`velocity_caliper_latex_ratios`), Full Regression & 6-Endpoint Core Rust API Audit (`milestone_50_full_regression_audit`), **Wave 16 THOR Depth Slab / Ortho / `3σ` Clip (`thor_depth_ortho_autorange`)**, **Wave 16 3D ROI Probe & 16-Ion `n×n` Bundle (`thor_roi_16ion_bundle`)**, **Wave 16 `/ws/live` JSON-RPC 2.0 Bridge (`live_rpc_ws_bridge`)**, **Real-Simulation Live Inspector API (`open_simulation_inspect_real`)**, **Open Simulation Modal & Real FITS 3D Cube Load (`open_simulation_modal_fits_load`)**, **Wave 18 Native Voronoi Super-Res API Benchmark (`voronoi_superres_api_benchmark`)**, **Wave 18 Native Voronoi 3D Overlay (`voronoi_superres_3d_overlay`)**, **Wave 19A Ask Chat Drawer (`ask_chat_drawer`)**, **Wave 19A 5-Case Interactive Spectrum Explainer (`spectrum_explainer_5cases`)**, `⌘K` Command Palette, HelpModal + Data Credits, and Updater — asserting `0` console/page/HTTP `>= 400` errors and `0` bounding-box overlaps.
- **Repository Language Hygiene (`.gitattributes`)**:
  - Marks synced web-portal assets (`portals/** linguist-vendored`) so GitHub's language statistics accurately reflect Cosmic Gas Studio's first-party **Rust (~9.8k lines) + TypeScript (~7.3k lines)** codebase.

### Core Engine Milestones (v0.4.0 – v0.6.0)

- **Exact `viewer3d.js` + `raymarch.js` Parity for Local HDF5**: Dynamic Rust `/api/local-viz/` (`tng50-viz/2` manifest + gzipped `L0/L1/L2` gas and `S0/S1/S2` star cubes) feeding the exact web-portal WebGL2 raymarcher.
- **All 5 `tf.js` Transfer Functions + `colormaps.js` + 5 Dust Laws + Lupton `asinh` Stars**: `Default ramp`, `Gas phases (THOR — Byrohl & Nelson 2025)`, `Temperature shells (Nelson+16)`, `Iso bands`, `Clouds (2D)`, 9 colormaps, `SKIRT` / `Temet MW` / `Calzetti+00` / `CCM89` / `Pei+92` dust laws, and webcam **Hands-Free** head/hand tracking (`H`).
- **Exact SALSA Voronoi Bisector Ray-Tracing (Nelson et al. 2025, arXiv:2510.19904, Appendix A)**: Guarantees $\sum \Delta l = L$ to machine precision (`< 1e-12 kpc`) with zero missed thin cold clouds.
- **Exact CLOUDY c17.03 4D Ionization & 12-Line Emission LUTs**: Embeds `cloudy_ions_16.bin` (`< 0.02 dex` median agreement vs. FP32 `grid_ions.hdf5`) and `cloudy_emissivity_z0.bin` (`(12 lines × 56 nH × 6 Z × 61 T)`).

---

## Key Capabilities

- **All 901 Multi-Scale Objects (ISM / CGM / ICM / IGM)**: Browse and load 901 bundled catalog entries spanning 10 orders of magnitude (31 AU molecular filaments to 303 Mpc cosmological volumes), backed by a local-disk-cached Hugging Face streaming proxy (`/api/hf-cache` & `/api/hf/{scale}/{path}`) protected against path traversal.
- **Scientifically Exact CLOUDY c17.03 12-Line Emission Engine**: Embeds a pre-computed CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances, `temet` self-shielding) lookup table `(12 lines × 56 nH × 6 Z × 61 T)` with exact trilinear interpolation and physical surface brightness integration $\mathrm{SB} = \frac{1}{4\pi(1+z)^4 \cdot 4.254517\times 10^{10}} \int \epsilon\,ds_{\mathrm{cm}}$ in $\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}$ across **12 Optical, NUV, FUV, and X-ray lines**: `Hα 6563 Å`, `Lyα 1216 Å`, `[O II] 3727/29 Å`, `[O III] 5007 Å`, `[N II] 6583 Å`, `Mg II 2796/03 Å`, `C III 977 Å`, `C IV 1548/51 Å`, `O VI 1032/38 Å`, `O VII 21.6 Å`, `O VIII 18.97 Å`, and `Fe XXV 1.85 Å`.
- **Multi-Core KD-Tree Ray Casting & Exact FP64 Voigt Synthesis**: Cast arbitrary 3D sightlines through millions of Voronoi/SPH gas cells (`kiddo` + `rayon`) and synthesize all **16 UV / EUV / X-ray ions** (HI 1216 through FeXVII 15.01) using a 40-term Weideman (1994) rational Faddeeva expansion ($< 10^{-12}$ accuracy), Gaussian LSF convolution, deterministic photon noise, and multi-component Voigt fitting.
- **On-Demand $N^3$ TEMET Thermodynamic & Emission Voxelizer**: Dynamically splat native simulation cells into $128^3$ or $256^3$ binary `f32` / `u8` cubes for base fields (`nH`, `T`, `Z`, `vx`, `vy`, `vz`), TEMET derived thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), 7 ion density fields, and exact CLOUDY c17.03 volume emissivity fields (`SB_Ha_6563` .. `SB_FeXXV_1.85`).
- **Native Simulation Support + Springel & Hernquist (2003) eEOS**: Directly loads `.cgs-snap`, `.npz`, and native `.hdf5` / `.h5` snapshots (AREPO / IllustrisTNG / TNG-Cluster, Gadget-4, GIZMO-MFM / FIRE-2, SIMBA, EAGLE, Auriga, Athena++, RAMSES) via a zero-copy `CGS1` streaming bridge (`scripts/hdf5_mmap_bridge.py`) without compile-time `libhdf5-dev` dependencies, automatically reconstructing cold-phase eEOS cells ($n_{\mathrm{H}} \ge 0.10\,\mathrm{cm}^{-3}$ or $x_{\mathrm{HI}} \ge 10^{-2} \Rightarrow T_{\mathrm{cold}} = 10^3\,\mathrm{K}$).
- **Neutral Obsidian & Light Alabaster Studio UI**: Zero-framework TypeScript shell + unified WebGL2 3D raymarcher + 16-panel high-DPI Canvas spectra & Detectability pane with `File` / `View` / `Window` / `Help` menus, `⌘K` Command Palette, keyboard shortcuts (`Space` cast ray, `1`/`2`/`3` layouts, `T` theme, `[` rail, `H` Hands-Free, `O` Orbit, `R` Re-center), built-in Update checker, and `prefers-reduced-motion` on-demand rendering.

| Daylight Light Theme | `⌘K` Command Palette |
| :---: | :---: |
| ![Cosmic Gas Studio — Daylight Light](docs/readme/studio-light.png) | ![Cosmic Gas Studio — Command Palette](docs/readme/studio-command-palette.png) |

---

## Architecture

```text
cosmic-gas-studio/
├── .gitattributes                # Linguist hygiene: marks portals/** as linguist-vendored
├── crates/
│   ├── cgs-core/                 # Pure-Rust physics engine: SALSA Voronoi raycaster, 16-ion CIE+PIE,
│   │                             # FP64 Faddeeva/Voigt synthesizer, observational kinematics (W_r/dv90/AOD),
│   │                             # N^3 TEMET/SB voxelizer, CGS1/NPZ/HDF5 loader + eEOS, 4-scale Atlas registry
│   ├── cgs-server/               # Axum 0.8 + Tokio HTTP/WebSocket server, /api/stats, /api/local-viz/,
│   │                             # local SSD /api/hf-cache proxy, and static UI serving
│   └── cgs-cli/                  # Native CLI (`cgs`) for headless ray-casting (`--latex`/`--json`), voxelizing & serving
├── portals/                      # Synced scale-matched WebGL2 engines + unified3d/ stage (vendored)
├── scripts/
│   ├── hdf5_mmap_bridge.py       # Zero-copy CGS1 binary HDF5 bridge (AREPO/GIZMO/SIMBA/EAGLE)
│   ├── qa_visual_suite.py        # 55-step Unified Master Playwright visual regression, a11y & SSD cache suite
│   ├── benchmark_salsa_accuracy.py
│   └── sync_portals.sh
├── ui/                           # Vite 6 + TypeScript unified single-workspace Studio UI
└── src-tauri/                    # Tauri 2.0 native desktop shell (embeds cgs-server + ui/dist)
```

---

## Real-World Benchmarks

Measured on a release build (`cargo build --release --workspace`, LTO `thin`, 8 CPU cores) against live `cgs-server` HTTP endpoints, testing both the built-in 100k-cell `demo-cgm` halo and a real **2,028,706-cell TNG50-1 Voronoi HDF5 cutout** (`cutout_slim_R400_sub488530.hdf5`, 203 MB, `ArepoTng`, 426,550 eEOS cold-phase cells reconstructed).

### Snapshot Ingest & 16-Ion FP64 Voigt Ray Casting (`512` ray samples, `501` velocity pixels)

| Snapshot | Cells | KD-Tree Build | Ray Cast (Median) | 16-Ion FP64 Voigt (Median) | Total Ray+Spectra |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Built-in `demo-cgm` | 100,000 | **32.50 ms** | **0.71 ms** | **43.19 ms** | **43.91 ms** |
| Real TNG50 HDF5 Cutout | 2,028,706 | **637.21 ms** | **1.01 ms** | **58.06 ms** | **59.07 ms** |

### On-Demand $N^3$ Voxelization (`POST /api/volume/voxelize`, raw `f32` stream)

| Field | Units | `demo-cgm` $128^3$ (8.4 MB) | `demo-cgm` $256^3$ (67.1 MB) | TNG50 2.03M $128^3$ (1.15M active) | TNG50 2.03M $256^3$ (1.14M active) |
| :--- | :--- | ---: | ---: | ---: | ---: |
| `Pth` | $\log_{10}(\mathrm{K\,cm^{-3}})$ | **110.7 ms** | **421.5 ms** | **603.7 ms** | **938.3 ms** |
| `K` | $\log_{10}(\mathrm{keV\,cm^{2}})$ | **102.8 ms** | **337.7 ms** | **573.4 ms** | **828.2 ms** |
| `EM` | $\log_{10}(\mathrm{cm^{-6}\,K^{1/2}})$ | **104.8 ms** | **364.2 ms** | **571.3 ms** | **705.7 ms** |
| `tcool` | $\log_{10}(\mathrm{Gyr})$ | **113.9 ms** | **447.7 ms** | **533.2 ms** | **793.6 ms** |
| `Mach` | dimensionless | **105.0 ms** | **427.8 ms** | **476.9 ms** | **691.9 ms** |
| `SB_xray` | $\log_{10}(\mathrm{erg\,cm^{-3}\,s^{-1}})$ | **126.9 ms** | **382.2 ms** | **604.0 ms** | **790.5 ms** |
| `SB_OVI` | $\log_{10}(\mathrm{phot\,cm^{-3}\,s^{-1}})$ | **120.8 ms** | **631.6 ms** | **679.2 ms** | **866.8 ms** |

---

## Quick Start

### Prerequisites
- **Rust** 1.85+ (`cargo`, `rustc`, `clippy`)
- **Node.js** 20+ (`npm`)
- **Python 3** with `numpy` and `h5py` *(optional — required only for reading native `.hdf5`/`.h5` files via the zero-copy bridge)*, plus `playwright` *(optional — for running `scripts/qa_visual_suite.py`)*

### 1. Build the Studio Frontend

```bash
cd ui
npm ci
npm run build
cd ..
```

### 2. Build & Test the Rust Workspace

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo build --release --workspace
```

### 3. Launch the Workstation Server

```bash
# Serve the Studio UI with the built-in 100k-cell CGM benchmark halo preloaded
CGS_BIND=127.0.0.1:8790 \
CGS_UI_DIR=ui/dist \
CGS_SNAPSHOT=demo-cgm \
./target/release/cgs-server
```

Open `http://127.0.0.1:8790/` in your browser. To preload a local HDF5 snapshot instead:

```bash
CGS_SNAPSHOT=/path/to/cutout_sub488530.hdf5 ./target/release/cgs-server
```

### 4. Run the 62-Step Unified Master Playwright Visual Regression, A11y & SSD Cache QA Suite

```bash
python3 scripts/qa_visual_suite.py --port 8799 --out-dir qa-gallery
```

This boots `cgs-server` on `--port` (with guaranteed `try/finally` process-group teardown), verifies SSD cache repeat-hit latency `< 10 ms`, exercises all **62 steps** — including all 4 cosmic scales, Local HDF5, Dark & Light themes, 3D Controls Drawer, CLOUDY Emission SB, Detectability, Ion Zoom Kinematics, 3D Camera Presets, Observatory Presets & Redshift $z$ Simulation, Keyboard Shortcuts Overlay, Live `/api/stats` & `/api/telemetry` & Navigation History, Exact CLOUDY c17.03 Phase Contours & CIE/PIE Ion-Ratio Bands, SSD Cache Manager & Catalog CSV Export, Zero Middle-Dot Gate (`zero_middle_dots`), Jakob's Law Left 3D Controls (`left_3d_controls_jakobs_law`), Native Typography Scale (`readable_typography_scale`), Compact `1024 × 700` Toolbar Budget (`compact_toolbar_budget`), 1D LOS Physical Profile Inspector (`analysis_los_profile` & `analysis_los_light_hover`), Ion Zoom Curve of Growth (`ion_zoom_curve_of_growth` & `ion_zoom_cog_light`), Accessibility & Keyboard Tab Focus + 3-Viewport Overflow Audit (`accessibility_keyboard_audit`), Aligned Velocity Stack & Interactive Drag Caliper (`spectra_velocity_stack_caliper`), Ion Zoom Caliper & Blink (`ion_zoom_caliper_blink`), MacBook 13" `1280 × 800` Check (`macbook13_1280x800`), Sub-5 ms Rust Telemetry (`telemetry_latency_sub5ms`), 3D Canvas Focus Shortcut Pass-Through (`canvas_focus_shortcut_forward`), Velocity Caliper LaTeX Export & Ion Ratios (`velocity_caliper_latex_ratios`), Full Regression & 6-Endpoint Core Rust API Audit (`milestone_50_full_regression_audit`), **THOR Depth Slab / Ortho / `3σ` Clip (`thor_depth_ortho_autorange`)**, **3D ROI Probe & 16-Ion `n×n` Bundle (`thor_roi_16ion_bundle`)**, **Live `/ws/live` JSON-RPC 2.0 Bridge (`live_rpc_ws_bridge`)**, **Real-Simulation Live Inspector API (`open_simulation_inspect_real`)**, **Open Simulation Modal & Real FITS 3D Cube Load (`open_simulation_modal_fits_load`)**, **Native Voronoi Super-Res API Benchmark (`voronoi_superres_api_benchmark`)**, **Native Voronoi 3D Overlay (`voronoi_superres_3d_overlay`)**, **Ask Chat Drawer (`ask_chat_drawer`)**, and **5-Case Interactive Spectrum Explainer (`spectrum_explainer_5cases`)** — asserts `0` console/page/HTTP `>= 400` errors and `0` bounding-box overlaps, and writes a visual gallery (`qa-gallery/index.html`) + `qa-gallery/report.json`.

### 5. Headless CLI Ray-Casting & Publication LaTeX Tables (`cgs-cli`)

```bash
# Cast a 3D sightline and emit a publication-ready LaTeX kinematics tabular
./target/release/cgs raycast --snapshot demo-cgm --origin 25,0,-200 --direction 0,0,1 --length 400 --latex
```

### 6. Build the Native Desktop App (Tauri 2.0)

```bash
# Ensure ui/dist is built first, then build the Tauri desktop bundle
cd src-tauri
cargo tauri build
```

---

## HTTP & WebSocket API

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/health` | `GET` | Engine health & version (`cgs-core-rust`) |
| `/api/telemetry` | `GET` | 10s TTL-cached telemetry (`rss_mb`, `cache_files`, `cache_mb`, `uptime_sec`, `core_version`, CPU cores, active snapshot & perf counters; `< 0.2 ms` p50 cached) |
| `/api/stats` | `GET` | Live SSD cache diagnostics (`cache_files`, `cache_mb`, per-subdirectory `scales`, `core_version`, `process_rss_mb`) |
| `/api/cache/clear` | `POST` | Safely clears cached data files strictly inside the configured `cache_dir` (`{ cleared_files, freed_mb }`) |
| `/api/cloudy/ion-locus` | `GET` | Exact CLOUDY c17.03 2D `(log T, log nH)` ionization fraction slice (`?ion=OVI&z=0.0`) with `f_max`, `cie_peak_log_t`, `pie_peak_log_nh` |
| `/api/cloudy/ion-ratio` | `GET` | Exact CLOUDY c17.03 CIE & PIE ion-to-ion ratio bands (`?ion_num=OVI&ion_den=HI&z=0.0&log_z=-0.5`) with Asplund (2009) solar abundances, returning `[min, max, peak]` + `cie_peak_log_t` / `pie_peak_log_nh` |
| `/api/kinematics/cog` | `GET` | Exact Voigt Curve of Growth (`?ion=OVI&b=10,25,50`) across $\log_{10} N \in [11.5, 21.5]$ (`61` points) returning `{ ion, lambda0_a, f_osc, gamma_s, log_n_grid, curves }` |
| `/ws/telemetry` | `WS` | 1 Hz streaming telemetry updates |
| `/ws/live` | `WS` | Bidirectional JSON-RPC 2.0 live control bridge (`get_state`, `set_projection_bounds`, `set_camera`, `get_frame` float32 `(value, weight)`, monotonic `sequence` `Superseded` guard, optional `CGS_LIVE_TOKEN` auth) |
| `/api/roi/histogram` | `POST` | Pure-Rust 3D ROI gas-cell histograms (`log_nh`, `log_t`, `log_z`), quantiles (`p16`/`p50`/`p84`/IQR), and iterative `3σ` sigma-clipped stats (`cgs-core::roi`) |
| `/api/ray/bundle` | `POST` | `rayon`-parallel `n×n` ROI sightline bundle across all 16 UV/EUV/X-ray ions returning median + IQR flux/optical depth `τ(v)`, covering fraction $f_c$, and per-ray $\log_{10} N$ |
| `/api/catalogs` | `GET` | 4-scale Atlas registry (`ISM`, `CGM`, `ICM`, `IGM`) + synthetic presets |
| `/api/ions` | `GET` | Atomic constants for all 16 UV / EUV / X-ray absorption ions |
| `/api/emission-lines` | `GET` | CLOUDY c17.03 metadata & SB ranges for all 12 emission lines (`Ha_6563` .. `FeXXV_1.85`) |
| `/api/simulation/inspect` | `POST` | Sub-150 ms metadata inspector for snapshots, multi-file snapdirs, shard-0 auto-stitch, FITS 3D cubes & NPZ (`code`, `shard_count`, size, `redshift`, box/cube shape, PartType counts, fields) |
| `/api/simulation/open` | `POST` | Generalized simulation loader for single/multi-file HDF5, FITS 3D cubes, NPZ, and `.cgs-snap` volumes into the unified 3D + Spectra engine |
| `/api/snapshot/open` | `POST` | Load a preset (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`) or local `.hdf5`/`.npz`/`.cgs-snap` |
| `/api/ray/cast` | `POST` | SALSA Voronoi 3D sightline ray-cast + 16-ion FP64 Voigt synthesis + `kinematics` (`ew_ma`, `dv90_kms`, `log_n_aod`) + `los_profile` (`<= 256` `LosSample` points centered at closest approach) |
| `/api/volume/voxelize` | `POST` | On-demand $N^3$ binary `f32`/`u8` cube for base, TEMET, or CLOUDY c17.03 `SB_<line_id>` fields |
| `/api/local-viz/*` | `GET` | Live `tng50-viz/2` manifest + gzipped `L0/L1/L2` gas & `S0/S1/S2` star cubes for Local HDF5 |
| `/api/local-viz/superres` | `POST` | Pure-Rust parallel SALSA Voronoi cell super-resolution `f32` projection/slice plane (`stride=4` → `stride=1`, supports `demo_voronoi` preview in Hosted Atlas mode) |
| `/api/hf-cache?url=...` | `GET` | Transparent local SSD cache proxy (`X-CGS-Cache: HIT`, `< 2 ms` repeat hits) for `tanmay-starslab` HF cubes & sightline spectra |
| `/api/hosted/catalog` | `GET` | Cached hosted sightline catalog (`catalog.json`) resolver for any of the 901 atlas objects |
| `/api/hosted/spectrum` | `GET` | Real hosted TNGS v1/v2 sightline binary (`s/<sid>.bin`) decoder + Voigt component limit annotator (SSD-cached) |
| `/portals/unified3d/` | `GET` | Unified WebGL2 3D stage mounting scale-matched `viewer3d.js` + `raymarch.js` engines |
| `/api/hf/{scale}/{path}` | `GET` | Disk-cached Hugging Face streaming proxy for ISM/CGM/ICM/IGM atlases |

---

## Documentation & Data Credits

See the full user guide, keyboard shortcuts, QA suite guide, and simulation citations in **[docs/DOCUMENTATION.md](docs/DOCUMENTATION.md)** (also available in-app via **`Help → Documentation & Data Credits`** with 1-click BibTeX copy).

Cosmic Gas Studio credits **IllustrisTNG (TNG50-1, TNG100-1, TNG300-1) & TNG-Cluster**, **FIRE-2**, **SIMBA**, **EAGLE / Swift-EAGLE**, **Auriga**, **CAMELS**, **AGORA**, **TIGRESS**, **STARFORGE**, **CLOUDY c17.03** (Ferland et al. 2017; FG11 UVB), and the **ISM / CGM / ICM / IGM-ATLAS** portals.

---

## License & Ownership

**100% first-party MIT-licensed software.**

Copyright (c) 2026 **Tanmay Singh (StarsLab)**. See [LICENSE](LICENSE) for full terms.
