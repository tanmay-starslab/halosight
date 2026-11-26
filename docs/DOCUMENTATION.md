# Cosmic Gas Studio — User Guide & Technical Documentation (v0.6.0)

**Cosmic Gas Studio** is a multi-scale astrophysical gas visualization and synthetic spectroscopy workstation spanning 10 orders of magnitude in physical scale — from **31 AU** molecular filaments to **303 Mpc** cosmological volumes.

---

## 1. Unified Single-Workspace Architecture & 100% Web Parity

Cosmic Gas Studio unifies all 4 cosmic scales (**ISM**, **CGM**, **ICM**, **IGM** — **901 hosted catalog objects**) and **Local HDF5 (Rust)** snapshots inside a single cohesive Studio workspace:

- **Collapsible Left Object Rail (`[`)**: Browse all 901 real simulated objects across `ISM (6)`, `CGM (507)`, `ICM (382)`, and `IGM (6)` alongside dynamically loaded Local HDF5 snapshots, with live search, scrollable simulation-suite filter pills, and sorting (`Default`, `Mass ↓`, `Name`).
- **Unified 3D Volumetric Stage (`/portals/unified3d/index.html`)**: Mounts the exact scale-matched `viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` + `headctl.js` + `temet.js` + `cloudy_emissivity.js` WebGL2 ray-marching engine inside the Studio split-pane. Rapid scale/object switches use monotonic `load_id` tracking, outgoing `cgs-cancel-load` WebGL context disposal, and 55 ms switch coalescing for zero race conditions or context leaks.
- **Jakob's Law Left-Docked 3D Controls Rail (`#v3d-left-rail`) & Slide-Out Drawer (`#v3d-controls-drawer`)**: Following desktop 3D workstation conventions (Blender / ParaView / Napari), the 3D controls rail docks cleanly on the left edge of the 3D stage (replacing bottom-center floating bars) and opens a liquid-glass drawer exposing the **Render Engine** switcher (`60 FPS Clipmap` | `Native Voronoi` | `Voronoi Slice`) plus all 6 `viewer3d.js` control cards (Fields, Sightlines, Render Mode & 12 CLOUDY c17.03 Emission Lines, Transfer Function Editor, Stars & 5 Dust Laws, Camera & Guides) with zero colorbar or header collisions.
- **Native Voronoi Super-Resolution Progressive R32F LUT Overlay (`POST /api/local-viz/superres`, `Viewport3D.setRenderMode`)**: When `Native Voronoi` (`[data-v3d-render-mode='voronoi']`) or `Voronoi Slice` (`[data-v3d-render-mode='slice']`) is selected, dragging/zooming cancels and hides the overlay instantaneously so WebGL2 clipmap orbiting stays locked at 60 FPS; once the camera settles (`150 ms` debounce), the stage streams progressive `stride=4` → `stride=1` `f32` planes from `POST /api/local-viz/superres` (`demo_voronoi: true` in Hosted Atlas mode, live loaded snapshot in Local Simulation mode), maps them through the active `colormaps.js` LUT onto `<canvas id="v3d-voronoi-overlay">`, and shows a subtle top-center `[data-v3d-superres-badge]` timing chip.
- **Native Typography & Compact 2-Row Toolbars**: Uses native system sans (`SF Pro Text` / `-apple-system` / `system-ui`) and monospace (`ui-monospace` / `SF Mono`) font stacks with tabular numerals at a readable `>= 13px` UI scale (zero Inter / JetBrains Mono web fonts, zero middle-dot `·` separators), with crisp 2-row Spectra and Analysis toolbars preserving vertical plot space down to `1024 × 700` MacBook screens.
- **Synchronized 16-Ion Spectra, Aligned Velocity Stack, Detectability & Quantitative Analysis Pane**: Runs alongside the 3D stage in Split (`1`), 3D Focus (`2`), or Spectra Focus (`3`) layout with a draggable vertical divider whose split ratio (`30%–72%`, default `50/50`) persists across sessions in `localStorage` (`cgs_split_ratio_v1`, double-click or press `Home`/`0`/`Enter` on the separator to reset, `←`/`→` for keyboard resizing). Offers the 16-panel velocity absorption **Grid** (`[data-spectra-view='grid']`) and vertically aligned **Velocity Stack** (`[data-spectra-view='stack']`), the multi-facility $R$–$\mathrm{S/N}$ **Detectability** diagram (XRISM, Athena X-IFU, LEM, COS, MagAO-X, HWO, E-ELT) with docked Voigt inspector & Single-Ion Zoom modal, and the **Analysis** tab (**Radial & Phase**, **Covering & Ratios** with exact CLOUDY c17.03 CIE/PIE ion-ratio bands, and **1D LOS Physical Profile Inspector**).
- **Atomic Obsidian Dark & Warm Alabaster Light Themes (`T`)**: Synchronizes CSS tokens across the host shell, Spectra & Analysis canvases, and embedded 3D stage/drawer in a single atomic paint, verified overlap-free at **`1440 × 900`**, MacBook 13" **`1280 × 800`**, and compact **`1024 × 700`** screens.

| Scale / Source | Objects | Engine & Features |
| --- | --- | --- |
| **ISM (6)** | 6 multiphase ISM regimes (`31 AU – 1 kpc`) | Exact `multiphase-ism` 5-level $256^3$ cubes, 5 `tf.js` TFs + `tfeditor.js`, all `colormaps.js` colormaps, `headctl.js` head & hand tracking, CLOUDY c17.03 12-line SB |
| **CGM (507)** | 507 galaxies across 10 suites (`12 pc – 400 kpc`) | Exact `cgm-atlas` 5-level $256^3$ gas + Lupton `asinh` $g,r,i$ stars + 5 dust laws, `tf.js` + `tfeditor.js`, `headctl.js` head & hand tracking, CLOUDY c17.03 12-line SB |
| **ICM (382)** | 382 clusters (`±4 Mpc`) | Exact `icm-atlas` $\pm 4\,\mathrm{Mpc}$ $256^3$ cubes, `tf.js` + `tfeditor.js`, `headctl.js`, CLOUDY c17.03 X-ray/optical SB |
| **IGM (6)** | 6 whole-box volumes (`25 kpc – 303 Mpc`) | Exact `igm-atlas` whole-box cubes + 3D cosmic-web halo nodes, `tf.js` + `tfeditor.js`, `headctl.js`, CLOUDY c17.03 SB |
| **Local HDF5 (Rust)** | Custom local AREPO / GIZMO / Gadget-4 / Athena++ snapshots | Live Rust `/api/local-viz/` `tng50-viz/2` manifest + gzipped `L0/L1/L2` gas & `S0/S1/S2` star cubes, exact SALSA Voronoi ray-tracing + CLOUDY c17.03 `grid_ions.hdf5` & `grid_emissivities.hdf5` |

---

## 1b. Real 901 HF Sightline Spectra Caching & Local SSD Proxy

All hosted 901 catalog objects stream real 5-level $256^3$ volumetric cubes, sightline catalogs (`catalog.json`), TNGS v1/v2 sightline binaries (`s/<sid>.bin`), and Voigt component tables (`components.json`) from `https://huggingface.co/datasets/tanmay-starslab/...` transparently through the embedded Rust `cgs-server` local SSD cache proxy:

- **Unified SSD Cache Proxy (`GET /api/hf-cache?url=...` & `GET /api/hf/{scale}/{path}`)**: Validates that upstream URLs match `https://huggingface.co/datasets/tanmay-starslab/`, blocks path traversal, fetches each cube or sightline spectrum once from Hugging Face, persists it atomically under `~/.cache/cosmic-gas-studio/hf/`, and serves all repeat requests directly from local SSD with header `X-CGS-Cache: HIT` in **`< 2 ms`** (continuously asserted `< 10 ms` by `scripts/qa_visual_suite.py`).
- **Live SSD Cache Manager & Fast Cached Telemetry (`GET /api/stats`, `GET /api/telemetry`, `POST /api/cache/clear`)**: `/api/stats` reports real-time SSD cache file count (`cache_files`), total disk footprint in MB (`cache_mb`), per-top-level-directory breakdown (`scales`), engine `core_version`, and `process_rss_mb` (surfaced in **Help → Data Credits** `[data-cache-stats]` alongside `[data-cache-clear]` → `POST /api/cache/clear`). For continuous `PerfHud` polling without stalling disk I/O, `GET /api/telemetry` wraps the cache directory walk and RSS sampling in a 10s TTL cache (`< 0.2 ms` p50 cached latency, invalidated automatically on `POST /api/cache/clear`) returning `{ rss_mb, cache_files, cache_mb, uptime_sec, core_version }` plus active snapshot and ray/voxel counters.
- **Real Hosted Sightline Catalog & TNGS Binary Decoder (`GET /api/hosted/catalog` & `GET /api/hosted/spectrum`)**: Decodes raw or gzip-wrapped `s/<sid>.bin` TNGS v1/v2 sightline binaries byte-for-byte with `fit.js::decodeTNGS`, annotates Voigt component limit flags (`SAT`, `BOUND`, `MAXCOMP`, `POORFIT`, `EDGE`, `NOERR`, `DAMPED`, `BUDGET`), and caches every fetched object across all 901 catalog galaxies, clusters, ISM boxes, and IGM volumes on local SSD. Local HDF5 snapshots compute exact on-the-fly spectra directly from the in-memory Rust KD-tree via `POST /api/ray/cast`.

---

## 1c. 3-Way Glue Brushing ($T$–$n_{\mathrm{H}}$ ↔ 3D ↔ Spectra) & Ion Sync

The unified 3D volumetric stage, 16-ion Spectra pane, and Analysis diagnostics stay coupled across all three views in real time:

- **3D Sightline Selection → Live 16-Ion Spectra & Analysis:** Clicking any sightline in the 3D viewport, **`Shift+Click`** aiming, or adjusting impact parameter $b$, azimuth $\phi$, or inclination $\theta$ exchanges `cgs-ray-selected` / `cgs-sync-ray` messages across the stage bridge to immediately re-aim the 3D quasar beam and update all absorption-line panels, Detectability curves, and Analysis plots.
- **Spectra Velocity Crosshair → 3D Ray-Parcel Callout Marker:** Hovering across any velocity pixel $v_{\mathrm{LOS}}$ or pinning a Voigt component in the Spectra pane dispatches `cgs:highlight-velocity` events bridged by `Viewport3D.ts` into `cgs-highlight-velocity` postMessages to `/portals/unified3d/index.html`, placing a live linked 3D ray-parcel callout marker & sightline emphasis directly along the active ray in WebGL2 while synchronizing the velocity crosshair across all visible ions. Clicking any ion card opens the docked bottom Voigt inspector ($\lambda$, $\log_{10} N$, $\mathrm{EW}$, $b_{\mathrm{eff}}$, $v_{\mathrm{cen}}$, $N\sigma$) and syncs the active ion into Analysis via `AnalysisView.setSelectedIon()`.
- **$T$–$n_{\mathrm{H}}$ Phase Diagram Hover → Live 3D Parcel Illumination:** Hovering any cold, warm, or hot gas parcel in the Analysis $T$–$n_{\mathrm{H}}$ Phase Diagram dispatches `cgs:highlight-velocity` (`{ vLosKms, ion, source: 'phase-diagram' }`, clearing with `{ vLosKms: null }` on pointer/mouse leave) so that exact parcel illuminates along the 3D sightline in real time.

---

## 1d. Exact SALSA Voronoi Ray-Tracing & CLOUDY c17.03 Parity (Local HDF5 Engine)

- **SALSA Appendix A Exact Voronoi Bisector Stepping & 1D `los_profile` Trace** (Nelson et al. 2025, arXiv:2510.19904): Starting from the KD-tree nearest cell $i$ at ray position $\mathbf{p}(s)$, the ray advances analytically to the exact perpendicular bisector plane between cell $i$ and candidate neighbor cells $j$ found via local KD-tree search. This guarantees exact path-length conservation $|\sum \Delta l - L| < 10^{-12}\,\mathrm{kpc}$ and eliminates fixed-step aliasing of sub-kpc cold clumps (verified via `scripts/benchmark_salsa_accuracy.py` on the 2,026,865-cell TNG50-1 subhalo 488530 cutout against fixed-step 8192 and THOR reference sightlines). Each traversal records a monotonically ordered 1D physical profile (`los_profile: Vec<LosSample>`, where `LosSample = { s_kpc, log_nh, log_t, log_z, v_los_kms }` with `s_kpc = 0.0` at closest approach), downsampled to at most `256` samples via extrema-preserving decimation (retaining global and per-bucket peak density and temperature extrema) and emitted non-breakingly on `RayCastResult`, `POST /api/ray/cast`, and `/api/spectrum`.
- **CLOUDY c17.03 `grid_ions.hdf5` 4D Quadrilinear LUT (`cloudy_ions_16.bin`)**: Pre-computed 4D ionization fraction table `(16 ions × 5 redshifts z ∈ [0, 0.5, 1, 2, 3] × 56 log nH ∈ [-7, +4] × 6 log Z/Z☉ ∈ [-3, +1] × 61 log T ∈ [3, 9])` under FG11 UVB, GASS10 solar abundances, and `temet` `hydrogen.uvbPhotoionAtten` self-shielding. Quantized uint8 storage achieves `< 0.02 dex` median $|\Delta \log_{10} f_{\mathrm{ion}}|$ across all 16 ions vs. full-resolution FP32 `grid_ions.hdf5`.
- **CLOUDY c17.03 `grid_emissivities.hdf5` 12-Line Emission LUT (`cloudy_emissivity_z0.bin`)**: Exact trilinear interpolation over `(12 lines × 56 nH × 6 Z × 61 T)` with cosmological $(1+z)^{-4}$ surface brightness dimming.

---

## 1e. Quick Start

1. **Browse All 901 Real Simulated Objects Immediately:** Use the collapsible Left **Object Rail** (`[`) or press `⌘K` / `Ctrl+K` to fuzzy-search all **901 bundled catalog objects**, cosmic scales, 15 TEMET/ion fields, and 12 CLOUDY emission lines.
2. **Navigate the 3D Viewport:**
   - **Orbit:** Left-drag
   - **Pan:** Right-drag
   - **Zoom:** Scroll wheel / trackpad pinch
   - **3D Camera Presets:** Click **`Face`** (`F`), **`Edge`** (`E`), **`Iso`**, or **`Reset`** (`R`) on the floating 3D camera preset pill (`[data-camera-preset]`) for smooth, reproducible viewing orientations
   - **Re-aim Sightline (`Shift+Click`):** Hold **`Shift` + Click** directly on the 3D volume to aim a live quasar sightline through that impact parameter and azimuth, single-click an existing sightline ray, or adjust `impact b`, `azimuth`, and `inclin.` in the Controls drawer / Spectra popover
   - **Dynamic Sub-Volume Zoom:** Scroll or double-click inside the 3D volume to stream finer concentric `L1–L4` cubes
3. **Minimal Floating Bottom Pill & Slide-Over Controls Drawer:**
   - **Controls** opens the slide-over glass drawer for **Fields** (`nH`, `T`, `Z`, TEMET `Pth`/`K`/`EM`/`tcool`/`Mach`, ions, velocities), **Render Mode** (`integral`, `emission` with 12 CLOUDY c17.03 lines, `volume`), **Transfer Functions & Colormaps**, **Stars & 5 Dust Laws**, **Sightlines**, and **Camera Presets**.
   - **Hands-Free (`H`)** activates on-device webcam head-parallax & hand-gesture orbit/zoom (with polite toast fallback when no webcam is attached).
   - **Re-center (`R`)** resets camera target to `(0, 0, 0)` and zoom to the full box.

---

## 2. 901-Object Multi-Scale Catalog

| Scale | Count | Physical Range | Included Simulation Suites |
| --- | --- | --- | --- |
| **ISM** | 6 regimes | 31 AU – 1 kpc | TIGRESS-ISM, RTML-Athena++, STARFORGE / SILCC, Gronke-Oh Cloud Crushing, McCourt-Gronke Mist |
| **CGM** | 507 galaxies | 12 pc – 400 kpc | TNG50-1 (198), SIMBA-25 (85), Auriga (67), CAMELS (48), TNG100-1 (30), FIRE-2 (23), TNG300-1 (20), Illustris-1 (20), SIMBA-100 (15), AGORA-AREPO (1) |
| **ICM** | 382 clusters | 15 kpc – 4 Mpc | TNG-Cluster (352), TNG300-1 (20), SIMBA-100 (10) |
| **IGM** | 6 volumes | 25 kpc – 303 Mpc | TNG300-1, TNG100-1, TNG50-1, Illustris-1, SIMBA-100, CAMELS-TNG |

---

## 3. 3D Layers (Web-Parity Scene)

- **Gas Volume:** Multi-level nested (`L0–L4`) WebGL2 GLSL3 ray-marched 3D scalar volume with seamless fine-into-coarse blending.
- **Stars / Lupton `asinh` Stretch:** 3D stellar bulge, logarithmic spiral disk, and halo/BCG starlight rendered with real Lupton `asinh` stretch ($\mu_0 \in [17, 26]\,\mathrm{mag/arcsec}^2$, `starMix` `0–1`) and wavelength-dependent dust reddening.
- **Dust Extinction & Scattering (5 Dust Laws):** Choose between `SKIRT (THEMIS + HG)`, `Temet MW (Cardelli+89)`, `Calzetti+00 starburst`, `Milky Way (CCM89)`, and `FIRE Studio (Pei+92)` with adjustable opacity (`0.0–1.5`).
- **Virial $R_{200c}$ Reference Shell:** Subtle geodesic wireframe sphere marking the virial radius $R_{200c}$.
- **3D Sightline Ray & Bounding Box:** Interactive background quasar sightline beam showing entry/exit nodes and impact parameter vector $b$.

---

## 4. Transfer Functions (`tf.js`), Colormaps & Hands-Free Controls

- **5 Exact Web Transfer Function Modes (`256 × 64` RGBA8 2D `uTF`):**
  1. `Default ramp` (`ramp`)
  2. `Gas phases (THOR)` (`thor` — Byrohl & Nelson 2025: 3 Gaussian peaks at $2\times 10^4\,\mathrm{K}$ blue, $10^5\,\mathrm{K}$ orange, $3\times 10^5\,\mathrm{K}$ red)
  3. `Temperature shells (Nelson+16)` (`nelson16` — 4 narrow shells at $\log T = 4.5, 5.0, 5.5, 6.0$)
  4. `Iso bands` (`iso` — 3 shaded iso-surfaces)
  5. `Clouds (2D)` (`clouds` — true 2D `value × |∇v|` gradient-magnitude transfer function)
- **Shading & Controls:** Opacity/Gain (`0.2–4.0`), Floor Cut (`0.0–0.6`), Gamma (`0.4–2.5`), Blinn-Phong Headlight Shading (`uShade`, `0–1`), and 2D Gradient Scale (`uGradMax`).
- **Colormaps (`colormaps.js`):** `Inferno`, `Viridis`, `Plasma`, `Magma`, `Cividis`, `TNG Dusk`, `Ice`, `Coolwarm`, and `Grayscale`.
- **Z-Slice / Depth-Slab Clipping & Orthographic Camera:** Toggle interactive Z-clipping (`uSliceEnabled`, `uSlicePos`), clip raymarch integration along the line of sight in real time with **Near / Far Depth Slab** sliders (`uDepthBounds`, `[0.00, 1.00]`, zero reload), switch seamlessly between **Perspective (`FOV 15°–90°`)** and zero-parallax **Orthographic** projection (`uOrtho`, `uCamDir`, scale-matched via `hVis`), and auto-range colorbars via **Auto**, iterative **`3σ Clip`**, and **Smooth EMA** (with instant field-change snapping to prevent yellow-flash artifacts).
- **Interactive 3D ROI Probe (`B` / `Alt+Drag`, `#roi-bundle-panel`) & 16-Ion `n×n` Sightline Bundles:** Activate **ROI Probe** (`[data-v3d-roi-mode]`, hotkey `B`, or `Alt+Drag` anytime) to draw a gold dashed ROI marquee over the 3D stage and inspect live **2D Pixels** framebuffer statistics, **3D Cells** ($\log n_{\mathrm{H}}$, $\log T$, $\log Z/Z_\odot$ via `POST /api/roi/histogram`), and `rayon`-parallel **$3\times 3 / 5\times 5 / 8\times 8$ 16-Ion Sightline Bundles** (`POST /api/ray/bundle`) with Flux $F(v)$ / Optical Depth $\tau(v)$ toggle, covering fraction $f_c(> N_{\mathrm{th}})$, `← Toward Observer` / `Away →` directional velocity markers, and 1-click CSV export.
- **Live JSON-RPC 2.0 WebSocket Bridge (`/ws/live` & `scripts/cgs_live_client.py`):** Script or inspect a live Cosmic Gas Studio window from Python/Jupyter/MCP via `CosmicGasLiveClient` (`get_state`, `set_projection_bounds`, `set_camera`, `get_frame` float32 `(value, weight)` projection planes, monotonic `sequence` `Superseded` `-32001` rejection, optional `CGS_LIVE_TOKEN` auth).
- **Hands-Free (Head & Hand Tracking) & Orbit:** Press `H` or click **Hands-Free** (dock or `View → Hands-Free (Head & Hand)`) for local on-device webcam head-parallax & hand-gesture orbit/zoom; press `O` for continuous auto-orbit and `R` to re-center.

---

## 5. CLOUDY c17.03 12-Line Emission (SB)

Switch render mode to **Emission** in the 3D Controls Drawer to integrate physical line surface brightness in $\log_{10}\,\mathrm{SB}\;[\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}]$ including cosmological $(1+z)^{-4}$ surface brightness dimming:

- **Optical:** Hα 6563 Å, [O II] 3727/29 Å, [O III] 5007 Å, [N II] 6583 Å
- **NUV:** Mg II 2796/03 Å
- **FUV:** Lyα 1216 Å, C III 977 Å, C IV 1548/51 Å, O VI 1032/38 Å
- **X-ray:** O VII 21.6 Å, O VIII 18.97 Å, Fe XXV 1.85 Å

---

## 6. TEMET Thermodynamics, 16-Ion Voigt Spectra & Analysis Diagnostics

- **15 Physical Fields:** Base (`nH`, `T`, `Z`), TEMET Thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), and 7 Ion Densities (`HI`, `MgII`, `CIV`, `OVI`, `NeVIII`, `OVII`, `OVIII`).
- **16-Ion Voigt Absorption Spectra, Aligned Velocity Stack, Windowed Caliper Kinematics, Curve of Growth & Detectability:** UV, EUV, and X-ray absorption transitions with adjustable resolving power $R$ (`300–150,000`), photon noise `S/N` (`2–100`), scale-aware velocity window, synchronized velocity crosshair, docked ion Voigt inspector, Single-Ion Voigt Zoom Modal (Flux + $O-C$ residuals + component table), hosted Sightline Scrubber, multi-facility `Detectability` plot, and 1-click CSV export (`File → Export Spectrum (CSV)`).
  - **Aligned Velocity Stack View & Windowed Caliper Ratios/LaTeX:** Toggle Spectra between the 16-panel **Grid** (`[data-spectra-view='grid']`) and the vertically aligned multi-ion **Velocity Stack** (`[data-spectra-view='stack']`) sharing a single aligned $v_{\mathrm{LOS}}$ axis. Dragging a velocity caliper $[v_{\min}, v_{\max}]$ across the stack displays live per-cloud multi-ion column-density ratios (`[data-caliper-ratios]`) and one-click windowed LaTeX table export (`[data-caliper-latex]`).
  - **Observational Kinematics, Windowed Caliper Solver, `Shift+Drag` EW/AOD Caliper, Ion Blinking & Exact Voigt Curve of Growth (`cgs-core::kinematics`, `GET /api/kinematics/cog`, `cgs-cli --latex` & Ion Zoom Modal):** Both the native Rust engine (`compute_kinematics` for full profiles and `compute_windowed_kinematics` for exact velocity-caliper intervals $[v_{\min}, v_{\max}]$ with sub-pixel boundary interpolation, reversed-bound normalization, and empty-window safety) and the Ion Zoom Modal compute rest-frame equivalent width $W_r \pm \sigma(W_r)\,[\mathrm{m\AA}]$, apparent optical depth column density $\log_{10} N_{\mathrm{AOD}}$ (`AOD_CONST = 3.76846e14`, marking saturated lines with `>`), $\Delta v_{90} = v_{95} - v_{05}$, centroid $\bar{v}$, and saturation status (`min F < 0.05`). The pure-Rust Voigt Curve-of-Growth solver (`curve_of_growth_ew_ma` / `compute_cog_curves`, served at `GET /api/kinematics/cog?ion=OVI&b=10,25,50`) integrates $1 - e^{-\tau(v)}$ across linear, flat-saturated, and wide Lorentzian damping wings ($\log_{10} N \in [11.5, 21.5]$, 61 points) for all 16 ions and powers the Ion Zoom Modal's Curve-of-Growth view (`[data-zoom-view='cog']`). Inside the Ion Zoom Modal, blink across ions while preserving the active zoom window (`[data-zoom-prev-ion]` / `[data-zoom-next-ion]`), toggle Measure mode (`[data-zoom-measure]`) or **`Shift+Drag`** across the flux plot to measure custom-window $W_r$ and $\log_{10} N_{\mathrm{AOD}}$ in `[data-zoom-caliper-readout]`, switch the x-axis between $v\,[\mathrm{km\,s^{-1}}]$ and $\lambda_{\mathrm{rest}}\,[\text{\AA}]$ (`[data-zoom-xaxis='wave']`), and click **Copy LaTeX** (`[data-zoom-copy-latex]`) to copy a publication-ready LaTeX summary table, or run `cgs raycast --snapshot demo-cgm --latex` from the CLI.
  - **Observatory Presets & Redshift $z_{\mathrm{obs}}$ Simulation:** Inside the **Detectability** and **Spectra** views, select a real spectrograph preset (`[data-obs-preset]`, e.g., `hst-cos`, `keck-hires`, `vlt-uves`, `xrism`, `athena-xifu`) and dial observed redshift $z_{\mathrm{obs}}$ (`[data-obs-redshift]`, readout `[data-obs-redshift-val]`) to shift $\lambda_{\mathrm{obs}} = (1 + z_{\mathrm{obs}})\lambda_0$, update resolving power $R$, and highlight live in-band optical/UV/X-ray coverage badges.
- **Analysis Tab — Radial & Phase, Covering Fraction $f_c(b)$ + Ion-Ion Diagnostics & 1D LOS Physical Profile Inspector:**
  - **Radial $N_{\mathrm{ion}}(b)$ Profile & $T$–$n_{\mathrm{H}}$ Phase Diagram with Exact CLOUDY c17.03 $f_{\mathrm{ion}}$ Contours (`Radial + Phase`):** Plots catalog sightline column densities vs. impact parameter $b$ with running median + 16th–84th percentile envelopes alongside the sightline $T$–$n_{\mathrm{H}}$ phase diagram (colored by $\log_{10}(Z/Z_\odot)$ or Cold/Warm/Hot phase, sourced from live Rust Voronoi ray samples on Local HDF5 or multiphase Voigt loci on hosted objects). Overlaid with exact embedded CLOUDY c17.03 $f_{\mathrm{ion}}(n_{\mathrm{H}}, T, z)$ iso-contours fetched from **`GET /api/cloudy/ion-locus?ion=<ION>&z=<z>`** (`[data-cloudy-contour-toggle]`, returning `log_nh_axis`, `log_t_axis`, `grid`, `f_max`, `cie_peak_log_t`, and `pie_peak_log_nh`). Clicking any sightline dot immediately jumps the active 3D ray and 16-ion spectra to that sightline.
  - **Covering Fraction $f_c(b)$ & Ion-Ion Diagnostics (`f_c + Ion-Ion`):** Switches the Analysis grid into covering-fraction and multi-ion column-density diagnostic mode:
    - **Radial Covering Fraction $f_c(b;\, > N_{\mathrm{thresh}})$:** Bins sightlines radially by impact parameter $b$ and plots $f_c(b) = k/n$ with exact 68% ($1\sigma$, $z = 1.0$) Wilson score binomial confidence intervals and a live $\log_{10} N_{\mathrm{th}}$ threshold slider.
    - **Ion-to-Ion Column Density Diagnostic (`Ion X` vs. `Ion Y`) with Exact CLOUDY c17.03 CIE/PIE Ratio Bands (`GET /api/cloudy/ion-ratio`):** Plots $\log_{10} N(\mathrm{Ion\,Y})$ vs. $\log_{10} N(\mathrm{Ion\,X})$ across the object's sightline ensemble with exact CLOUDY c17.03 CIE & PIE ion-ratio bands computed by `cgs-core::ionization::compute_cloudy_ion_ratio` and served at **`GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0&log_z=-0.5`** (`[data-cloudy-ratio-toggle]`, using Asplund et al. 2009 solar abundances scaled by $10^{\log Z/Z_\odot}$ and returning `cie_ratio_min/max/peak`, `cie_peak_log_t`, `pie_ratio_min/max/peak`, `pie_peak_log_nh`); clicking any sightline point jumps the active 3D sightline and 16-ion spectra directly to that ray.
  - **1D Line-of-Sight Physical Profile Inspector (`[data-analysis-mode='los']`):** Plots stacked 1D physical gas profiles along the active sightline coordinate $s\,[\mathrm{kpc}]$ centered at closest approach ($s = 0$): hydrogen density $\log_{10} n_{\mathrm{H}}(s)$, temperature $\log_{10} T(s)$, metallicity $\log_{10}(Z/Z_\odot)(s)$, and line-of-sight velocity $v_{\mathrm{LOS}}(s)\,[\mathrm{km\,s^{-1}}]$ sourced from the Rust SALSA Voronoi `los_profile` trace (or hosted sightline profiles), with synchronized crosshairs and hover readouts across both canvases in Dark Obsidian and Light Alabaster themes.
  - **2× Retina PNG Export & Light Alabaster Parity:** One-click **Export PNG** saves publication-ready 2× Retina plots for whichever sub-view is active, with full high-contrast Dark Obsidian and Light Alabaster theme rendering.
  - **Multi-Galaxy Comparison Overlay:** Pin any active object as a **Reference** (`Pin as Reference`) in Analysis, then select a second galaxy in the Object Rail to compare its radial $N_{\mathrm{ion}}(b)$ profile and 16-ion absorption flux directly against the pinned reference overlay; clear the reference cleanly from either Analysis or Spectra.
- **Publication Figure Export, Full Halo Catalog CSV & `.cgs-session.json` Research Sessions:**
  - Open the Export & Session modal (top bar **Export** action or native `File → Export Publication Figure…` / `Save / Load Research Session…`) to preview high-DPI publication composites in Dark Studio or **Light Journal Paper** styling, download the **Full Halo Catalog CSV** (`[data-export-catalog-csv]`), and save or restore portable `.cgs-session.json` workspace snapshots.
- **Native Tauri v2 OS Menu Bar & Opt-In GPU/FPS Telemetry HUD:**
  - Desktop builds expose a native OS menu bar (**File**, **View**, **Scale**, **Help**) dispatching `cgs-menu-action` events into the Studio shell (Open Local HDF5, Export Publication Figure, Save/Load Session, Layout & Analysis tabs, Theme toggle, Perf HUD toggle, ISM/CGM/ICM/IGM scale switches, Data Credits, and Check for Updates).
  - An opt-in frosted-glass **GPU/FPS Performance HUD** (`#perf-hud`, hidden by default) can be toggled from the status bar or `View → Toggle GPU / FPS Perf HUD` to monitor live rolling FPS, frame time (`ms`), trimmed WebGL2 renderer, and server RSS memory (`MB`).
- **Split-Ratio Persistence & Compact `1024 × 700` Layout:**
  - Dragging the vertical split divider between the 3D Stage and Spectra/Analysis pane clamps cleanly to `30%–72%` and persists automatically in `localStorage` (`cgs_split_ratio_v1`, synced across tabs); double-clicking the divider (or pressing `Home`/`0`/`Enter` while focused) resets to `50/50`, and `ArrowLeft`/`ArrowRight` adjusts in `2%` keyboard steps.
  - Responsive header, rail, colorbar, and floating-pill geometry stays overlap-free with zero horizontal overflow down to compact **`1024 × 700`** MacBook screens.
- **Ask Cosmic Gas Studio Chat Drawer & 5-Case Interactive Spectrum Explainer (Wave 19A):**
  - **Ask Cosmic Gas Studio (`#ask-chat-drawer`, `[data-action='toggle-ask']`, shortcut `A`, `⌘K`, `Help → Ask Cosmic Gas Studio`):** Slide-over frosted-glass assistant grounded in the active scale, halo, impact parameter $b$, redshift $z$, and top detected ions. Runs 100% locally offline across the full astrophysics corpus (ISM/CGM/ICM/IGM, CLOUDY c17.03 CIE/PIE, SALSA Voronoi ray-tracing, Voigt profiles, Curve of Growth, covering fractions, and observatory detectability) and optionally connects to a configured live portal `/api/chat` backend with graceful local fallback.
  - **How Was This Spectrum Made? (`#spectrum-explainer-modal`, `[data-action='open-explainer']`, Spectra footer `How it's made`, `⌘K`, `Help → How Was This Spectrum Made?`):** Interactive 5-case (`ISM (pc–500 pc)`, `CGM (10–300 kpc)`, `ICM (0.1–3 Mpc)`, `IGM (10–300 Mpc)`, and `Local Sim (SALSA Voronoi)`) radiative-transfer lab stepping through Geometry, CLOUDY c17.03 ionization, Optical Depth $\tau(v)$, Telescope LSF & Noise, and Voigt Fit & Kinematics with live `Impact b`, `Resolving Power R`, and `S/N` sliders, real-time Tepper-Garcia Voigt synthesis, optional on-demand portal walkthrough embed, and Dark Obsidian + Light Alabaster contrast parity.

---

## 7. Generalized Open Simulation Browser, Live Inspector & Window Drag-and-Drop

Open local simulations, multi-file snapshot directories, cutouts, FITS 3D cubes, and NPZ volumes via **File → Open Simulation / Snapshot…**, the top-right **`Open Sim`** toolbar button, the left-rail **`Open Simulation…`** button (with built-in server-side file browser via `GET /api/fs/list`), or **window-wide `.hdf5, .h5, .fits, .fit, .npz` drag-and-drop**:

- **Live Simulation Preview Card (`POST /api/simulation/inspect`):** Clicking any multi-file snapshot directory (e.g. `snapdir_600` showing `8 shards  8.4 GB`), shard-0 chunk (`snapshot_600.0.hdf5`, automatically stitched across all shards), single `.hdf5`/`.h5` cutout, `.fits`/`.fit` 3D cube, or `.npz`/`.npy` volume populates `[data-sim-inspect-card]` in `< 150 ms` with the detected simulation code (`AREPO / TNG`, `GIZMO / FIRE-2`, `FITS 3D Cube`, etc.), shard count, total size on disk, redshift $z$, box size or cube dimensions, **All PartType Counts** (`Gas`, `Dark Matter`, `Stars`, `Black Holes`), and detected fields.
- **Generalized Loader (`POST /api/simulation/open`):** Clicking **Open Simulation** loads the inspected dataset directly into the unified 3D + Spectra workspace (with graceful fallback to `/api/hdf5/open` and `/api/snapshot/open`).
- **Window Drag-and-Drop (`.hdf5, .h5, .fits, .fit, .npz`):** Drag any supported simulation file anywhere over the Cosmic Gas Studio window to reveal the full-window glass drop overlay. In desktop/Tauri builds with native file paths, dropping streams directly into the local Rust KD-tree & CLOUDY c17.03 engine; in standard browsers (which mask local directory paths for security), dropping opens the Open Simulation modal pre-filled with the filename alongside the interactive local browser.
- **Supported Formats & Simulation Codes:** **IllustrisTNG / AREPO**, **FIRE-2 / GIZMO**, **SIMBA**, **EAGLE**, **SWIFT**, **Auriga**, **Enzo / FOGGIE**, **Athena++**, **FITS 3D Cubes**, and **NPZ / NPY**.

---

## 8. 62-Step Unified Master Playwright Visual Regression, A11y & SSD Cache QA Suite

Run the end-to-end 62-step visual regression, accessibility, and SSD cache benchmark suite with `scripts/qa_visual_suite.py`:

```bash
python3 scripts/qa_visual_suite.py --port 8799 --out-dir qa-gallery
```

Optional flags:
- `--hdf5 /path/to/cutout_slim_R400_sub488530.hdf5` — explicitly provide the TNG50-1 HDF5 cutout (auto-discovered if present; gracefully skipped if absent)
- `--ssd-limit-ms 10.0` — repeat-hit SSD cache latency assertion threshold (default `< 10 ms`)
- `--viewport 1440x900` — headless Chromium desktop viewport geometry (restored automatically after `1024 × 700` and `1280 × 800` viewport checks)
- `--timeout 60` / `--suite-timeout 420` — per-step and overall watchdog timeout guards

**What the 60-step unified suite verifies:**
1. Boots `cgs-server` in an isolated process group on `--port` and guarantees `try/finally` + signal cleanup with **zero leaked processes**.
2. Benchmarks `/api/hf-cache?url=...` repeat hits (`X-CGS-Cache: HIT`) and asserts median latency **`< 10 ms`** (`ssd_cache_repeat_hit`).
3. Exercises all 4 cosmic scales (**CGM**, **ISM**, **ICM**, **IGM**), **3D Controls Drawer**, **CLOUDY c17.03 Emission SB** (all 12 lines), **Detectability** view, **Dark Obsidian** & **Light Alabaster** themes, **`⌘K` Command Palette**, **HelpModal + Data Credits (BibTeX)**, **Updater modal**, **Linked 3D Parcel Highlight**, **Single-Ion Voigt Zoom Modal**, **Sightline Scrubber**, **ScaleRail Favorites Bookmark**, **Local HDF5 File Browser**, **Local HDF5** (`cutout_slim_R400_sub488530.hdf5` when available), and **URL Hash Deep-Link Restore** (`#scale=ICM&layout=split`).
4. Exercises the full **Analysis** suite:
   - `analysis_phase_radial` & `radial_click_jump`: Radial $N_{\mathrm{ion}}(b)$ Profile & $T$–$n_{\mathrm{H}}$ Phase Diagram canvases render non-empty and click-to-jump updates the active sightline cleanly.
   - `analysis_fc_ion_ion`: Switches to the **`f_c + Ion-Ion`** sub-view, verifies both **Covering Fraction $f_c(b)$** and **Ion-Ion Diagnostics** canvases render non-empty, and verifies click-to-jump works with `0` errors (`analysis_fc_ion_ion.png`).
   - `analysis_light_theme`: Toggles **Light Alabaster** theme while in `Analysis`, asserts crisp WCAG text contrast ($\ge 4.5:1$) and light-canvas foreground ink contrast with `0` errors (`analysis_light_theme.png`), then restores Dark Obsidian + Spectra view.
5. Exercises **`compact_1024x700`**: Resizes headless Chromium to **`1024 × 700`** in Dark Split view, asserts **`0` header/colorbar/pill bounding-box overlaps** and **`0` horizontal overflow**, captures `compact_1024x700.png`, and restores **`1440 × 900`**.
6. Exercises **Multi-Galaxy Comparison, Publication Figure Export / Sessions & Performance HUD**:
   - `compare_overlay`: Pins the current CGM galaxy as Reference (`[data-compare-pin]`), switches to a second CGM galaxy in the sidebar, verifies `[data-compare-clear]` pill and Radial reference overlay (`compare_overlay.png`), switches to Spectra to verify `0` overlap with reference flux overlay, and clears Reference cleanly.
   - `export_session_modal`: Opens Publication Figure Export & Session modal (`[data-open-export]`), verifies `[data-export-preview]` canvas renders non-blank pixels, toggles **Light Journal Paper** (`[data-export-theme='light']`), verifies `[data-session-save]` & `[data-session-load-input]` (`export_session_modal.png`), and closes via `Esc`.
   - `perf_hud_toggle`: Toggles `[data-toggle-perf-hud]` in the status bar, verifies `#perf-hud` is visible with live FPS/renderer telemetry and `0` bounding-box overlaps (`perf_hud_toggle.png`), then toggles off cleanly.
7. Exercises **Observational Kinematics, 3D Camera Presets & Light Ion Zoom**:
   - `ion_zoom_kinematics`: Opens Ion Zoom modal in CGM Spectra, verifies `[data-zoom-kinematics]` displays non-empty `W_r` and `Δv` values, switches x-axis to `λ_rest [Å]` via `[data-zoom-xaxis='wave']`, clicks `[data-zoom-copy-latex]` and verifies `Copied` feedback (`ion_zoom_kinematics.png`), then closes cleanly.
   - `camera_presets_3d`: Clicks `[data-camera-preset='edge-on']` and `[data-camera-preset='face-on']` on the 3D stage, verifies the WebGL2 3D canvas remains non-blank with `0` errors and `0` overlaps (`camera_presets_3d.png`), then clicks `[data-camera-preset='reset']`.
   - `light_theme_ion_zoom`: Switches to Light Alabaster theme, opens Ion Zoom modal, verifies WCAG card contrast ($\ge 4.5:1$), light-canvas ink contrast, and `0` overlaps (`light_theme_ion_zoom.png`), then closes modal and restores Dark Obsidian theme.
8. Exercises **Observatory Presets & Redshift $z$, Keyboard Shortcuts Overlay, Live `/api/stats` & Navigation History**:
   - `observatory_redshift_sim`: Opens `Detectability`, selects `keck-hires` in `[data-obs-preset]`, sets `[data-obs-redshift]` to `2.0`, verifies `[data-obs-redshift-val]` displays `2.00` and optical in-band badges render with `0` overlaps (`observatory_redshift_sim.png`), then resets to `hst-cos` / `0.00` and returns to `Spectra`.
   - `keyboard_shortcuts_overlay`: Presses `?` with body focus, verifies `[data-shortcuts-modal]` opens visibly with crisp layout and `0` overlaps (`keyboard_shortcuts_overlay.png`), and closes via `Escape`.
   - `history_nav_restore`: Verifies `GET /api/stats` returns HTTP 200 JSON containing `cache_files` and `core_version`, switches to a second CGM galaxy, presses `Alt+ArrowLeft`, and confirms the prior halo restores cleanly with `0` console/page/HTTP errors (`history_nav_restore.png`).
9. Exercises **Exact CLOUDY c17.03 Phase Contours, SSD Cache Manager & Catalog CSV, and Light Alabaster Detectability**:
   - `cloudy_phase_contour`: Verifies `GET /api/cloudy/ion-locus?ion=OVI&z=0.0` returns HTTP 200 JSON with valid `grid`, `f_max > 0.1`, and `cie_peak_log_t` in `[5.2, 5.7]`, switches to `Analysis` (`Radial + Phase`), confirms `[data-cloudy-contour-toggle]` is active, waits for phase canvas draw, and captures `cloudy_phase_contour.png` with `0` overlaps & `0` errors.
   - `catalog_cache_stats`: Opens `HelpModal` (`Data Credits`), verifies `[data-cache-stats]` displays live SSD cache info (`MB`/`cached`) and `[data-cache-clear]` exists (without purging cache during QA), closes HelpModal, opens `ExportModal`, and verifies `[data-export-catalog-csv]` is visible (`catalog_cache_stats.png`), then closes cleanly.
   - `light_theme_detectability`: Switches to Light Alabaster theme, opens `Detectability`, selects `keck-hires` at `z_obs = 2.0`, verifies crisp Light theme contrast and `0` overlaps (`light_theme_detectability.png`), then resets observatory to `hst-cos` / `0.00` and restores `Spectra` and Dark Obsidian theme cleanly.
10. Exercises **Jakob's Law 3D Controls, Native Typography Hygiene, Compact Toolbar Budget & 1D LOS Physical Profile Inspector (Steps 37–42)**:
    - `zero_middle_dots`: Verifies `0` forbidden middle-dot (`·`, `U+00B7`) separators across Spectra, Detectability, Analysis, and the 3D iframe.
    - `left_3d_controls_jakobs_law`: Opens the 3D Controls drawer and verifies `#v3d-left-rail` and `#v3d-controls-drawer` dock cleanly on the left edge of the 3D stage with zero bottom-center floating bar (`left_3d_controls_jakobs_law.png`).
    - `readable_typography_scale`: Verifies `>= 13px` computed font size on `body`, `.pane-tab`, and `.galaxy-item` titles with native OS font stacks (no `Inter` or `JetBrains Mono` loaded).
    - `compact_toolbar_budget`: Resizes to `1024 × 700` CGM Dark Split and asserts the 2-row Spectra header/toolbar stays `<= 128px` while the spectra canvas container retains `>= 420px`, with `0` overlaps and `0` horizontal overflow (`compact_toolbar_budget.png`).
    - `analysis_los_profile`: Switches to `Analysis` → `[data-analysis-mode='los']`, verifies both 1D LOS canvases render non-blank scientific pixels, asserts `0` middle dots (`·`), `0` overlaps, and a crisp 2-row toolbar (`analysis_los_profile.png`).
    - `analysis_los_light_hover`: Hovers across the top LOS canvas to trigger the synchronized crosshair + tooltip (verifying `0` middle dots in the tooltip), switches to Light Alabaster theme, verifies WCAG ink contrast and `0` overlaps (`analysis_los_light.png`), and restores Dark Obsidian cleanly.
11. Exercises **Ion Zoom Exact Voigt Curve of Growth (Steps 43–44)**:
    - `ion_zoom_curve_of_growth`: Verifies `GET /api/kinematics/cog?ion=HI&b=10,25,50` returns HTTP 200 JSON with 3 strictly monotonic curves, opens the Ion Zoom Modal on HI 1216, clicks `[data-zoom-view='cog']`, verifies the CoG canvas renders non-blank curves & markers with `0` middle dots and `0` overlaps (`ion_zoom_cog_dark.png`).
    - `ion_zoom_cog_light`: Toggles Light Alabaster theme, opens Ion Zoom Modal → `[data-zoom-view='cog']`, verifies WCAG card & canvas ink contrast, `0` middle dots, and `0` overlaps (`ion_zoom_cog_light.png`), then switches back to `[data-zoom-view='voigt']`, closes the modal, and restores Dark Obsidian cleanly.
12. Exercises **Exact CLOUDY c17.03 CIE/PIE Ion-Ratio Bands & Accessibility / Keyboard Audit (Steps 45–46)**:
    - `ion_ion_cloudy_ratio_band`: Verifies `GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0` returns HTTP 200 JSON with ordered CIE & PIE ratio bands, opens `Analysis` → `Covering & Ratios`, confirms `[data-cloudy-ratio-toggle]` is visible and active, verifies Ion–Ion canvas renders CLOUDY CIE/PIE bands with `0` middle dots & `0` overlaps in Dark Obsidian (`ion_ion_cloudy_ratio.png`), and verifies Light Alabaster WCAG contrast & `0` overlaps (`ion_ion_cloudy_ratio_light.png`).
    - `accessibility_keyboard_audit`: Audits all visible icon-only `<button>` elements across all workspace views for non-empty `aria-label` or `title`, verifies visible dialogs (`?` Shortcuts, `⌘K` Command Palette, Export modal) carry `role="dialog"` & `aria-modal="true"`, verifies `0` middle dots across all views + 3D iframe, verifies clean keyboard `Tab` focus traversal, and verifies `0` horizontal overflow at `1440 × 900`, `1280 × 800`, and `1024 × 700` (`a11y_keyboard_audit.png`).
13. Exercises **Aligned Velocity Stack + Interactive Drag Caliper, Ion Zoom Caliper & Blink, MacBook 13" Readability, Sub-5 ms Rust Telemetry, 3D Canvas Focus Shortcut Pass-Through, Velocity Caliper LaTeX/Ratios & Full Regression Audit (Steps 47–53)**:
    - `spectra_velocity_stack_caliper`: Toggles `[data-spectra-view='stack']`, verifies non-blank aligned velocity stack canvas and `0` overlaps, drags a velocity caliper `[v_min, v_max]` across the stack, verifies `[data-caliper-readout]` displays km/s bounds in Dark Obsidian (`spectra_velocity_stack_dark.png`) and Light Alabaster (`spectra_velocity_stack_light.png`), clears the caliper, and restores Grid view.
    - `ion_zoom_caliper_blink`: Blinks ions via `[data-zoom-next-ion]`, toggles `[data-zoom-measure]`, drags a custom caliper window, and asserts `[data-zoom-caliper-readout]` reports rest-frame $W_r$ (`ion_zoom_caliper.png`).
    - `macbook13_1280x800`: Verifies `0` overlaps, `0` horizontal overflow, and crisp 3-column Spectra readability at `1280 × 800` before restoring `1440 × 900` (`macbook13_1280x800.png`).
    - `telemetry_latency_sub5ms`: Benchmarks `GET /api/telemetry` × 10 and asserts HTTP 200, full schema (`rss_mb`, `ram_used_mb`, `uptime_sec`, `cache_files`, `cache_mb`, `core_version`), and median latency `< 5.0 ms`.
    - `canvas_focus_shortcut_forward`: Clicks the 3D WebGL `<canvas>` inside the iframe, verifies `v` toggles Stack/Grid and `?` opens `[data-shortcuts-modal]` (`canvas_shortcut_forward.png`), then closes cleanly via `Escape`.
    - `velocity_caliper_latex_ratios`: In Stack mode with an active velocity caliper drag, verifies `[data-caliper-latex]` and `[data-caliper-ratios]` are visible with `0` overlaps & `0` middle dots, clicks `[data-caliper-latex]` and confirms `Copied` feedback (`velocity_caliper_ratios_dark.png`).
    - `milestone_50_full_regression_audit`: Verifies Light Alabaster Stack caliper ratios (`velocity_caliper_ratios_light.png`), verifies all 6 core Rust API endpoints (`/api/health`, `/api/stats`, `/api/telemetry`, `/api/cloudy/ion-locus?ion=OVI&z=0`, `/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0`, `/api/kinematics/cog?ion=HI&b=10,25,50`) return HTTP 200 JSON, confirms `0` middle dots across host + 3D iframe and `0` console/page/HTTP errors, and restores Dark Obsidian Grid cleanly.
14. Exercises **Wave 16 THOR Live Display Trilogy**:
    - `thor_depth_ortho_autorange`: Opens `#v3d-controls-drawer`, switches to `[data-v3d-proj='ortho']`, adjusts `[data-v3d-depth-near]`, clicks `[data-v3d-range-sigmaclip]`, asserts `0` middle dots & `0` overlaps (`thor_depth_ortho_controls.png`), and restores perspective & full depth slab.
    - `thor_roi_16ion_bundle`: Activates `[data-v3d-roi-mode]`, drags a 3D ROI marquee on the WebGL2 canvas, verifies `[data-roi-panel]` opens with non-blank canvases across `2D Pixels`, `3D Cells`, and `n×n Bundle (16 Ions)`, toggles `τ(v)`, asserts `← Toward Observer` / `Away →` labels, `0` middle dots & `0` overlaps (`thor_roi_bundle_panel.png`), and closes cleanly.
    - `live_rpc_ws_bridge`: Drives `/ws/live` via `scripts/cgs_live_client.py` verifying `get_state` capabilities, `set_projection_bounds`, stale-sequence `Superseded` rejection, `set_camera`, `get_frame` (`value` + `weight` float32 decode), `POST /api/roi/histogram`, and `POST /api/ray/bundle`.
15. Exercises **Wave 17 Generalized Open Simulation Live Inspector & Real FITS 3D Cube Load**:
    - `open_simulation_inspect_real`: Calls `POST /api/simulation/inspect` on real Sol datasets when present (`/scratch/tsingh65/FIRE/snapdir_600` 8-shard FIRE-2, `/scratch/tsingh65/FIRE/snapdir_600/snapshot_600.0.hdf5` shard-0 auto-stitch, `/scratch/tsingh65/FIRE_FINESST/cutout_590218.hdf5` TNG50-1 cutout, and `/scratch/tsingh65/FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits` FITS 3D cube), asserting HTTP 200, `shard_count == 8` from both dir and shard-0, `PartType0/1/4 > 0`, and `< 500 ms` inspect latency.
    - `open_simulation_modal_fits_load`: Opens the `Open Simulation` modal, inspects a real FITS 3D cube or TNG50 cutout in `[data-sim-inspect-card]` with `0` overlaps & `0` middle dots (`open_simulation_inspect.png`), and loads the real FITS 3D cube into the live 3D viewer (`open_simulation_fits_3d.png`) with `0` console/page/HTTP errors.
16. Exercises **Wave 18 Native Voronoi Super-Resolution**:
    - `voronoi_superres_api_benchmark`: Benchmarks `POST /api/local-viz/superres` at `stride=4` and `stride=1` (`demo_voronoi=True`), asserting HTTP 200, exact `f32` byte length, finite non-uniform values, and `elapsed_ms < 500 ms`.
    - `voronoi_superres_3d_overlay`: Opens the left-docked `3D Controls` drawer, activates `[data-v3d-render-mode='voronoi']`, waits for non-blank `#v3d-voronoi-overlay` Voronoi cells + visible `[data-v3d-superres-badge]` with `0` overlaps & `0` middle dots (`voronoi_superres_dark.png`), and switches cleanly back to `[data-v3d-render-mode='clipmap']`.
17. Exercises **Wave 19A Ask Chat Drawer & 5-Case Interactive Spectrum Explainer**:
    - `ask_chat_drawer`: Opens `#ask-chat-drawer` via `[data-action='toggle-ask']`, verifies `0` overlaps & `0` middle dots, submits a live astrophysics question via `[data-ask-input]` + `[data-ask-send]`, verifies grounded assistant reply (`ask_chat_drawer.png`), and closes cleanly.
    - `spectrum_explainer_5cases`: Opens `#spectrum-explainer-modal` via `[data-action='open-explainer']`, verifies `role="dialog"`, `aria-modal="true"`, all 5 cases (`ism`, `cgm`, `icm`, `igm`, `voronoi`), non-blank live `[data-explainer-canvas]`, switches through `icm` and `voronoi` (`spectrum_explainer_modal.png`), verifies Light Alabaster WCAG card & canvas contrast (`spectrum_explainer_light.png`) with `0` overlaps & `0` middle dots, and restores Dark Obsidian cleanly.
18. Enforces **`0` console errors**, **`0` page errors**, **`0` HTTP `>= 400` responses**, and **`0` overlapping header / colorbar / stage overlay / HUD bounding boxes** across all **62 steps**, saving a browseable screenshot gallery (`<out-dir>/index.html`) and JSON report (`<out-dir>/report.json`).

---

## 9. Unified Keyboard Shortcuts & Navigation History

Press **`?`** anywhere (outside text inputs — including while focused inside the 3D WebGL2 stage canvas via `cgs:keydown` pass-through) to toggle the frosted-glass **Keyboard Shortcuts** overlay (`[data-shortcuts-modal]`), and use **`Alt+←`** / **`Alt+→`** to step backward and forward through your visited object history. Host shortcuts (`1`/`2`/`3`/`0`, `[`/`]`, `T`, `F`, `P`, `E`, `?`, `Esc`, `⌘K`/`Ctrl+K`, `Alt+←`/`Alt+→`) are forwarded cleanly from `/portals/unified3d/index.html` to the Studio shell while ignoring `<input>`, `<textarea>`, and `<select>` controls inside the 3D drawer.

| Shortcut | Action |
| --- | --- |
| `?` | Toggle Keyboard Shortcuts Overlay |
| `⌘K` / `Ctrl+K` | Open Command Palette |
| `Alt+←` / `Alt+→` | Navigate Object History Back / Forward |
| `[` | Toggle Left Object Rail |
| `1` / `2` / `3` | Split / 3D Focus / Spectra Focus |
| `F` / `E` / `R` | 3D Camera Face-On / Edge-On / Re-center |
| `Shift+Click` (3D) | Aim Live Quasar Sightline at Impact Parameter |
| `B` / `Alt+Drag` (3D) | Toggle 3D ROI Probe & Drag Box for Histograms & `n×n` 16-Ion Bundle |
| `Shift+Drag` (Ion Zoom) | Measure Custom-Window $W_r$ & $\log_{10} N_{\mathrm{AOD}}$ Caliper |
| `O` | Toggle Hands-Free Auto-Orbit |
| `H` | Toggle Hands-Free Webcam Head & Hand Tracking |
| `Space` | Re-cast 16-Ion Sightline Ray |
| `T` | Toggle Dark / Light Theme |
| `A` | Toggle Ask Cosmic Gas Studio Chat Drawer |
| `Esc` | Close Open Modal / Drawer |

---

## 10. Data Credits & BibTeX Citations

Cosmic Gas Studio acknowledges and credits:

- **IllustrisTNG (TNG50-1, TNG100-1, TNG300-1) & TNG-Cluster:** Nelson et al. (2019), Pillepich et al. (2019), Nelson et al. (2024), and the `temet` analysis package.
- **FIRE-2:** Wetzel et al. (2023), Hopkins et al. (2018).
- **SIMBA:** Davé et al. (2019).
- **EAGLE / Swift-EAGLE:** Schaye et al. (2015), Crain et al. (2015).
- **Auriga:** Grand et al. (2017, 2024).
- **CAMELS:** Villaescusa-Navarro et al. (2021).
- **AGORA:** Kim et al. (2014, 2016).
- **ISM / Sub-ISM Suites:** TIGRESS (Kim & Ostriker 2017), STARFORGE (Grudić et al. 2021), RTML-Athena++, Gronke-Oh cloud crushing, McCourt-Gronke thermal instability mist.
- **Photoionization & ATLAS Portals:** CLOUDY c17.03 (Ferland et al. 2017) with FG11 UVB; ISM-ATLAS, CGM-ATLAS, ICM-ATLAS, and IGM-ATLAS portals.
