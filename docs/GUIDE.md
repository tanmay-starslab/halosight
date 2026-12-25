# HaloSight — User Guide (v0.9.4)

**HaloSight** unifies 3D volumetric exploration, exact 16-ion FP64 Voigt absorption-line spectroscopy, CLOUDY ionization and emission diagnostics, and local simulation analysis across **4 cosmic scales** spanning 11 orders of magnitude — from **1760 AU** molecular-cloud cells to **303 Mpc** cosmological volumes.

---

## 1. Four-Tab Workspace Architecture

HaloSight organizes analysis across four synchronized top-level workspace tabs (switchable from the header tab bar or via `Alt+Shift+1`–`Alt+Shift+4`):

- **3D View (`Alt+Shift+1`):** Interactive 3D volumetric stage, multi-scale object explorer, and linked sightline spectra.
- **2D Maps (`Alt+Shift+2`):** Live 3D-synced 2D projections, FITS/WCS imaging, contours, apertures, and Position-Velocity (PV) slits.
- **Spectra (`Alt+Shift+3`):** Full-window 1D spectroscopy workbench, aligned velocity stack, and Voigt component fitting.
- **Studio (`Alt+Shift+4`):** Categorized Labs Hub (**120 tools**), **46/46 Dual-Engine Astronomy Toolkits**, and the Agent Workspace.

Shared chrome and controls across workspaces:

- **Collapsible Left Object Rail (`⌘B` / `\`):** Browse all **945 real simulated objects** (`ISM (38)`, `CGM (519)`, `ICM (382)`, `IGM (6)`) plus locally opened HDF5/FITS/NPZ datasets with live search, simulation-suite filter pills, favorites, and sorting (`Default`, `Mass`, `Name`).
- **Categorized `Labs` Hub &amp; Header Compute Pill:** Access all **120 astrophysics tools** (including **46/46 Dual-Engine Astronomy Toolkits**) organized into 5 categories (`CGM & Spectroscopy`, `Galaxy, ISM & Stars`, `High-Energy & Clusters`, `Cosmology & Exoplanets`, and `Data & Compute`), alongside the live `Local / Remote` HPC compute status pill, **Studio Settings (`⌘,`)**, Publication Math Typography (`STIX Two Math`), and Universal Interactive Tooltips.
- **3D Volumetric Stage &amp; Left-Docked Controls Rail:** Orbit (left-drag), pan (right-drag), zoom (scroll/pinch) with proportional LOD zoom across `256³` 5-level cubes and adaptive 16-NN `PartType4` stars, snap to reproducible orientations (`Face`, `Edge`, `Iso`, `Reset`), or **`Shift+Click`** anywhere on the halo to aim a live quasar sightline.
- **Draggable Split Pane &amp; Focus Layouts (`Alt+1` / `Alt+2` / `Alt+3`):** Inside `3D View`, switch between Split (`Alt+1`) and 3D Focus (`Alt+2`), or press `Alt+3` to switch to the full-window **Spectra** workspace tab. Drag the vertical divider (`22%–72%`, persisted across sessions; double-click the divider, press `0`/`Home`/`Enter` while focused, or press `Alt+0` to reset to `42/58`).
- **Several Tabs:** Each browser tab keeps its own object, sightline, layout and spectra settings; theme, sound and similar preferences are shared. A pop-out follows the window it came from. A notebook or script on `/ws/live` drives the tab used last, and that tab says so. The server holds one local file, so opening another file in one tab closes the first one in the others.
- **Tactile Elevated Design System &amp; Themes (`T`):** Elevated layered workbench chrome with tactile bevels and synchronized **Calm Graphite Dark &amp; Warm-Neutral Light Themes** across the host shell, all four workspace tabs, Spectra/Analysis canvases, all 120 Labs Hub tools, and the 3D stage in one paint.
- **7-Style Live-Switchable Icon System (`⌘,` Studio Settings):** Defaults to **Monochrome Integrated** (clean `1.6px` `currentColor` hairline icons that blend natively into the calm graphite/warm-neutral UI), with 6 expressive material finishes selectable live without reloading: **Liquid Crystal** (refractive prismatic glass), **Obsidian Titanium** (machined bevel &amp; sapphire), **Tactile 3D** (soft-bevel 3D studio depth), **Enamel Cloisonne** (fired enamel &amp; gold bezel), **Spatial Frosted** (frosted acrylic ambient glow), and **Satin Vibrant** (high-contrast satin gloss).

---

## 2. 945-Object Multi-Scale Catalog

| Scale | Objects | Physical Range | Included Simulation Suites |
| :--- | ---: | :--- | :--- |
| **ISM** | 38 | 0.009 pc – 40 kpc | The Well supernova_explosion_64 (2) and turbulence_gravity_cooling (3), Wibking & Krumholz 2023 MHD and hydro (2), CosmicGrain II (1), Dhandha, Faes & Smith 2024 (2), TIGRESS R8 (6), STARFORGE (7), SILCC (8), FIRE-2 disc and centre patches (7); real gas bundles, each with its own licence or data terms (`USEOFDATA.md` Section 7) |
| **CGM** | 519 | 12 pc – 400 kpc | TNG50-1 (198), SIMBA-25 (85), Auriga (67), CAMELS (48), TNG100-1 (30), FIRE-2 (23), TNG300-1 (20), Illustris-1 (20), SIMBA-100 (15), DREAMS CDM SB5 (7), DREAMS WDM SB4 (5), AGORA-AREPO (1). The DREAMS galaxies have library spectra and one 256³ gas cube; no real-cell sightlines or maps |
| **ICM** | 382 | 15 kpc – 4 Mpc | TNG-Cluster (352), TNG300-1 (20), SIMBA-100 (10) |
| **IGM** | 6 | 25 kpc – 303 Mpc | TNG300-1, TNG100-1, TNG50-1, Illustris-1, SIMBA-100, CAMELS-TNG |

All hosted cubes and TNGS sightlines stream once from Hugging Face and persist under `~/.cache/cosmic-gas-studio/hf/` (the default cache directory retained for backward compatibility; override with `CGS_CACHE_DIR`), serving repeat views in `< 1 ms`. Inspect or purge the cache from **Help → Data Credits**.

---

## 3. 6-Tab Pro 3D Render Studio, 3D Layers &amp; THOR Live Controls

- **3D Controls and Render Studio:** each setting has one home. The **3D Controls** drawer owns the field, its range, colormap, opacity and transfer function, gas, stars and dust, projection, `FOV 15°–90°` and orbit speed. The camera rail has Face, Edge, Iso and Reset. **Render Studio** has what neither of them offers: **Volume** (render engine, gamma, 2D transfer functions, step quality, isosurface), **Stars** (point size, sharpness, dust strength), **Camera** (turntable, Core Zoom, Virial `R200c` and CGM Wide framing, camera path), **Post-FX** (exposure, tone mapping, bloom, contrast, background), **Slice** (clip planes and overlays) and **Presets** (whole looks such as `Crisp FIRE-2 Stars`, which also set the drawer).

- **Volumetric Gas (`L0–L4`):** Nested concentric WebGL2 GLSL3 cubes with fine-into-coarse streaming as you zoom in.
- **Lupton `asinh` Stars &amp; 5 Dust Laws:** Stellar bulge/disk/halo rendering with `SKIRT (THEMIS + HG)`, `Temet MW (Cardelli+89)`, `Calzetti+00`, `Milky Way (CCM89)`, and `FIRE Studio (Pei+92)` extinction laws.
- **5 Transfer Functions &amp; 9 Colormaps:** `Default ramp`, `Gas phases (THOR — Byrohl & Nelson 2025)`, `Temperature shells (Nelson+16)`, `Iso bands`, and `Clouds (2D)` (`value × |∇v|`), paired with `Inferno`, `Viridis`, `Plasma`, `Magma`, `Cividis`, `TNG Dusk`, `Ice`, `Coolwarm`, and `Grayscale`.
- **Zero-Reload Depth-Slab &amp; Projection Controls:** Clip line-of-sight integration (`Near / Far` depth bounds `[0.00, 1.00]`) with zero volume reload, switch between Perspective (`FOV 15°–90°`) and zero-parallax Orthographic projection, and auto-range colorbars via `Auto`, iterative `3σ Clip`, and `Smooth` EMA.
- **12 CLOUDY c17.03 Emission Lines:** Switch render mode to **Emission** for physical surface brightness $\log_{10}\,\mathrm{SB}\;[\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}]$ across Optical (`Hα`, `[O II]`, `[O III]`, `[N II]`), NUV (`Mg II`), FUV (`Lyα`, `C III`, `C IV`, `O VI`), and X-ray (`O VII`, `O VIII`, `Fe XXV`).
- **Interactive 3D ROI Probe (`B` / `Alt+Drag`):** Drag a gold marquee over any 3D region to inspect live **2D Pixels** framebuffer histograms, **3D Cells** ($\log n_{\mathrm{H}}, \log T, \log Z/Z_\odot$) distributions, and `rayon`-parallel **`3×3 / 5×5 / 8×8` 16-Ion Sightline Bundles** with median + IQR (`p16–p84`), Flux $F(v)$ / Optical Depth $\tau(v)$ toggle, covering fraction $f_c$, and CSV export.
- **Hands-Free (`H`) &amp; Auto-Orbit (`O`):** Optional on-device webcam head-parallax and hand-gesture orbit/zoom (`H`), or smooth continuous orbit (`O`).

---

## 4. 16-Ion Spectra, Velocity Stack, Caliper &amp; Detectability

- **16 UV / EUV / X-Ray Ions:** `HI 1216`, `OI 1302`, `MgII 2796`, `FeII 2600`, `SiII 1260`, `CII 1335`, `SiIII 1207`, `CIII 977`, `SiIV 1394`, `CIV 1548`, `NV 1239`, `OVI 1032`, `NeVIII 770`, `OVII 21.6`, `OVIII 18.97`, and `FeXVII 15.01`.
- **Grid vs. Aligned Velocity Stack (`V`):** View all 16 ions simultaneously in Grid mode, or switch to the vertically aligned Velocity Stack sharing one common $v_{\mathrm{LOS}}$ axis. Drag a velocity caliper `[v_min, v_max]` across the stack for live per-cloud ion ratios and 1-click windowed LaTeX export.
- **Lines (which lines are shown):** The `Lines` button beside the band filter opens a picker. Check the lines you want and the grid shows only those, from one panel upward; with nothing checked every available line is shown. Search by ion, element or wavelength (`O VI`, `oxygen`, `1200-1300`), group by element or band, apply a preset (`COS FUV`, `COS NUV`, `Optical`, `EUV`, `X-ray`, `Library 12`, `Favorites`; the observed-frame presets follow the object's redshift) or star favorites. The choice is remembered across objects, scales and reloads. Above 16 panels the grid keeps 4 columns and scrolls.
- **Lines generated on the fly:** The picker lists the server's whole cited line list (320 lines). `library` marks a line of the pre-computed sightline library, `on the fly` a line the server generates on the current ray with the current ionization model, resolution (or the tabulated COS LSF on a live cast), S/N and velocity window; a line it cannot give is disabled and its tooltip says why. A generated line gets its own panel, labeled with its ionization model and with `solar-scaled` when the simulation does not track that element per cell; select the panel for its atomic data source and caveats. Lines are kept per ray and settings, so going back is immediate; `Cancel` in the picker stops a request. Presets other than `Favorites` choose only among lines the ray already has. It needs published gas cells or a local snapshot. Library and generated panels can differ because each library keeps the ion model it was made with (Trident HM2012 or CLOUDY c17.03 FG11); both panels name theirs. `Turbulence` in the spectra settings (0 km/s by default) widens new and generated lines; library lines always have thermal widths, and their panels say so ([LINE_WIDTHS.md](LINE_WIDTHS.md)). Where the gas cells do not reach the ends of a ray (clusters), the panel says what share they cover.
- **Single-Ion Voigt Zoom Modal:** Click any ion card for full Flux + $O-C$ residuals, zoom-preserving ion blinking (`Prev`/`Next`), **`Shift+Drag`** custom-window $W_r \pm \sigma(W_r)$ &amp; $\log_{10} N_{\mathrm{AOD}}$ caliper, velocity vs. rest-frame wavelength $\lambda_{\mathrm{rest}}$ toggle, exact **Voigt Curve of Growth** (`CoG`) view, and 1-click LaTeX tabular copy.
- **Observatory Presets &amp; Redshift $z_{\mathrm{obs}}$:** Simulate `HST/COS`, `Keck/HIRES`, `VLT/UVES`, `XRISM`, `Athena X-IFU`, `LEM`, `HWO`, `E-ELT`, and `MagAO-X` across arbitrary observed redshifts $z_{\mathrm{obs}}$ with live in-band coverage badges.

---

## 5. Quantitative Analysis, 3-Way Brushing &amp; Ask Assistant

- **Radial + Phase (`T–n_H`):** Radial $N_{\mathrm{ion}}(b)$ profiles with running median + `16th–84th` percentile envelopes paired with the sightline $T$–$n_{\mathrm{H}}$ phase diagram overlaid with exact embedded CLOUDY $f_{\mathrm{ion}}$ contours. Hovering any gas parcel illuminates that parcel along the 3D sightline; clicking any radial dot jumps 3D + Spectra to that sightline.
- **Covering Fraction &amp; Ion-Ion (`f_c + Ion-Ion`):** Radial covering fraction $f_c(b;\, > N_{\mathrm{th}})$ with 68% ($1\sigma$) Wilson score confidence intervals paired with multi-ion `Ion X` vs. `Ion Y` scatter plots overlaid with exact CLOUDY CIE/PIE ion-ratio bands.
- **1D LOS Physical Profile (`LOS`):** Stacked $\log_{10} n_{\mathrm{H}}(s)$, $\log_{10} T(s)$, $\log_{10}(Z/Z_\odot)(s)$, and $v_{\mathrm{LOS}}(s)$ profiles centered at closest approach ($s = 0\,\mathrm{kpc}$) with synchronized dual-canvas hover crosshairs.
- **Multi-Galaxy Comparison:** Click **Pin as Reference** in Analysis, then select a second galaxy to overlay Reference radial profiles and absorption spectra simultaneously.
- **Publication Export &amp; Research Sessions:** Composite 2× Retina PNGs in **Dark Observatory** or **Light Journal Paper** style, export the **Full Halo Catalog CSV**, or save/load portable `.cgs-session.json` workspace files.
- **Ask HaloSight (`A`) &amp; 5-Case Spectrum Explainer:** Open the offline-capable Ask Chat drawer grounded in your active halo, $b$, $z$, and detected ions, or launch **How Was This Spectrum Made?** for a 5-stage interactive radiative-transfer laboratory across `ISM`, `CGM`, `ICM`, `IGM`, and `Local Sim (SALSA Voronoi)`.

---

## 6. Labs Hub (120 Astrophysics Tools), 46/46 Dual-Engine Toolkits & Virtual Observatory

Open any tool directly from the **Studio** tab (`Alt+Shift+4`), the categorized **`Labs`** hub, or the Fuzzy Command Palette (`⌘K`). The catalog spans **120 tools** across 5 science categories, pairing HaloSight's built-in Rust physics kernels with **46/46 Dual-Engine Astronomy Toolkits** (the UI toolkit registry displays 47 entries by also counting the Native `yt` Workbench alongside the 46 canonical `/api/toolkits/*` slugs; every toolkit modal displays an honest `Analytical Preview` vs `Real Upstream` header provenance pill and exports a reproducible upstream script; **35/46 toolkits** — `agama`, `arepo-sublink`, `bagpipes`, `camb-class`, `cigale`, `colossus`, `dsps`, `eazy-sextractor`, `emcee-dynesty`, `galapy`, `galax`, `galfit`, `galpy-gala`, `gizmo-fire`, `grizli`, `halotools`, `halox`, `lenstronomy`, `linetools`, `msaexp`, `phoebe`, `pianistpy`, `ppxf`, `prospector`, `pyigm`, `pynbody-tangos`, `pyneb`, `radex`, `ramses`, `rbcodes`, `rebound`, `rockstar`, `swift`, `trident-yt`, and `voigtfit` — can also run their `uv`-managed upstream Python package directly on `/api/toolkits/<slug>/run` or `/upstream`, see [TOOLKIT_UPSTREAM_MATRIX.md](TOOLKIT_UPSTREAM_MATRIX.md)):

- **CGM &amp; Spectroscopy (`27` tools):** **Voigt &amp; AOD Lab** (damped Levenberg-Marquardt multi-component &amp; joint-multiplet Voigt fitting with covariance errors, AIC/BIC, AOD profiles, continuum normalization, ASCII/FITS 1D upload), **Upstream Spectroscopy Pipeline** (5-step real FITS/HDF5/ASCII spectrum pipeline wrapping `Trident`, `linetools`, `VoigtFit`, `rbcodes`, and `pyigm`, plus a built-in EW limit), **Ion Zoom**, **Blind Line Finder**, **Bayesian CLOUDY MCMC**, **Lyα MCRT**, **3D FITS IFU Viewer**, **FRB Tomography**, **JWST/ALMA Nebular &amp; SED**, **CAMELS Feedback Suite**, **Multi-Sim Comparison Studio**, **Scaling Relations**, **Spectrum Explainer**, and Dual-Engine toolkits (`VoigtFit`, `VPFIT`, `CLOUDY`, `Trident / yt`, `Native yt Workbench`, `pPXF`, `linetools`, `pyigm`, `msaexp`, `grizli`, `THOR`, `rbcodes`, `RASCAS / COLT`).
- **Galaxy, ISM &amp; Stars (`42` tools):** **Upstream RT &amp; Photoionization Workbench**, **Upstream Dynamics &amp; DM Halo Workbench**, **Upstream JWST &amp; SED Workbench**, **Galactic Outflows**, **Disk / ISM &amp; HI–H₂ Lab**, **STARFORGE GMC**, **Chemical Evolution**, **PDR Astrochemistry**, **Galactic Dynamics**, **Mock SPS &amp; SED Fitter**, **MHD Topology**, **Dust Polarization**, **Protoplanetary Disks**, **Stellar Winds**, **Morphology &amp; Cosmic Web**, **Merger Tree &amp; SubLink History**, **Cosmic Scale Ladder**, **Time-Series &amp; Subbox Movie Studio**, and Dual-Engine toolkits (`BAGPIPES`, `Prospector`, `DSPS / Diffstar`, `RADEX / DESPOTIC`, `MESA`, `CIGALE`, `GalaPy`, `SMART`, `RAMSES / Pymses`, `AREPO / SubLink`, `PHOEBE`, `GIZMO / FIRE-2`, `GALFIT / statmorph`, `SKIRT / RADMC-3D`, `Powderday / Firefly`, `PyNeb`, `Athena++ / PLUTO`, `galpy / gala`, `galax`, `PIANISTpy`, `Agama`, `EAZY / SExtractor`, `pynbody / Tangos`).
- **High-Energy &amp; Clusters (`13` tools):** **XRISM &amp; SZ Microcalorimeter** (`XRISM`, `Athena X-IFU`, `LEM`, Compton-$y$, SZ), **3D Shocks, RPS &amp; X-Ray Cavities**, **AGN / SMBH**, **GW SMBH**, **X-Ray Binaries**, **Neutron Stars**, **Blazar &amp; Neutrino**, **GRB Afterglows**, **Cosmic Rays**, **Transients**, **Radio Observatory**, **Multi-Messenger**, and Dual-Engine `XSPEC / Sherpa`.
- **Cosmology &amp; Exoplanets (`20` tools):** **Gravitational Lensing**, **LSS / BAO**, **CMB Power Spectra**, **21 cm Reionization**, **IGM &amp; Lyman-α Forest**, **Cosmological Evolution**, **Dark Matter Halos**, **Halo Substructure**, **Exoplanet Atmospheres &amp; Transmission Spectroscopy**, **Habitability EBM**, **Stellar Evolution &amp; Gaia**, and Dual-Engine toolkits (`REBOUND`, `COLOSSUS`, `SWIFT / swiftsimio`, `lenstronomy`, `Enzo / Grackle`, `CAMB / CLASS`, `Halotools`, `halox`, `ROCKSTAR / Consistent-Trees`).
- **Data &amp; Compute (`18` tools):** **Universal Local Data Browser** (confined local filesystem explorer honoring `CGS_DATA_ROOTS` as an exclusive allowlist when set, or `CGS_DATA_DIR`, `HALOSIGHT_DATA_DIR`, `$SCRATCH`, `$HOME`, `/scratch/$USER`, `/tmp`, `cwd`, and cache/temp roots with 1-click handoff to `yt`, Spectroscopy, Dynamics, and JWST/SED workbenches), **Remote SSH &amp; HPC Cluster Compute** (Slurm / PBS / LSF / Direct SSH tunnel), **IllustrisTNG 39-Field Search Builder**, **Import Simulation**, **Virtual Observatory** (IVOA VOTable 1.4, SAMP 1.3 hub broadcast to TOPCAT/Aladin/DS9, live IVOA TAP/ADQL, `.cgs.json` session bundles, Auto-BibTeX), **Project Bundle**, **Publication Figure Composer**, **ML Phase-Space Clustering**, **Archive Collector**, **Macro Recorder**, **Workflow Workbench**, **Adaptive LOD**, **Performance Profiler**, **Notebook Console**, **Agent Dashboard**, **Local Terminal**, and Dual-Engine `emcee / dynesty`.

Open local runs via **File → Open Simulation / Snapshot…** (`⌘O`), the top-right **`Open Sim`** button, or drag-and-drop `.hdf5`, `.h5`, `.fits`, `.fit`, `.npz` files onto the window. Clicking any multi-file `snapdir_*`, shard-0 file (`snapshot_600.0.hdf5`), single cutout, or FITS 3D cube populates a sub-150 ms **Live Simulation Preview Card** showing detected simulation code, shard count, disk footprint, redshift, box/cube dimensions, PartType counts (`Gas`, `DM`, `Stars`, `BH`), and fields before loading into the unified 3D + SALSA Voronoi Spectra engine.

---

## 7. Keyboard Shortcuts

Press **`?`** anywhere (including while focused on the 3D WebGL2 canvas) to display the shortcuts overlay.

| Shortcut | Action |
| :--- | :--- |
| `?` | Toggle Keyboard Shortcuts Overlay |
| `⌘K` / `Ctrl+K` | Open Fuzzy Command Palette |
| `⌘,` / `Ctrl+,` | Open Studio Settings (7-Style Icon System, Tooltips, Publication Math, Accessibility, Audio) |
| `⌘O` / `Ctrl+O` | Open Local Simulation / IllustrisTNG 39-Field Search |
| `⌘B` / `\` | Toggle Left Object Rail |
| `Alt+Shift+1` / `2` / `3` / `4` | Switch Workspace Tab (`3D View` / `2D Maps` / `Spectra` / `Studio`) |
| `Alt+1` / `Alt+2` / `Alt+3` | Split (`3D View`) / 3D Focus (`3D View`) / Switch to `Spectra` workspace tab |
| `Alt+←` / `Alt+→` | Navigate Object History Back / Forward |
| `⌘Z` / `⇧⌘Z` | Undo / Redo View &amp; Navigation |
| `V` | Toggle Spectra 16-Panel Grid / Velocity Stack |
| `1` / `2` / `3` / `0` | 3D Camera Presets (Face-On / Edge-On / Iso / Reset) |
| `R` | Re-center 3D Camera |
| `F` | Bookmark Favorite Halo |
| `E` | Export Studio &amp; Session |
| `Shift+E` | Toggle Explorer / Research Mode |
| `Shift+Click` (3D) | Aim Live Quasar Sightline at Impact Parameter |
| `B` / `Alt+Drag` (3D) | Toggle 3D ROI Probe &amp; Drag Box for Histograms &amp; `n×n` Bundle |
| `Shift+Drag` (Ion Zoom) | Measure Custom-Window $W_r$ &amp; $\log_{10} N_{\mathrm{AOD}}$ Caliper |
| `O` / `H` | Toggle Auto-Orbit / Hands-Free Webcam Tracking |
| `Space` | Re-cast 16-Ion Sightline Ray |
| `T` | Toggle Calm Graphite Dark / Warm-Neutral Light Theme |
| `A` | Toggle Ask HaloSight Chat Drawer |
| `Esc` | Close Open Modal / Drawer |
