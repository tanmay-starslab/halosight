# Cosmic Gas Studio — User Guide (v0.6.0)

**Cosmic Gas Studio** unifies 3D volumetric exploration, exact 16-ion FP64 Voigt absorption-line spectroscopy, CLOUDY c17.03 ionization and emission diagnostics, and local simulation analysis across **4 cosmic scales** spanning 10 orders of magnitude — from **31 AU** molecular filaments to **303 Mpc** cosmological volumes.

---

## 1. Unified Single-Workspace Layout

- **Collapsible Left Object Rail (`⌘B` / `\`):** Browse all **901 real simulated objects** (`ISM (6)`, `CGM (507)`, `ICM (382)`, `IGM (6)`) plus locally opened HDF5/FITS/NPZ datasets with live search, simulation-suite filter pills, favorites, and sorting (`Default`, `Mass`, `Name`).
- **Categorized `Labs` Menu &amp; Header Compute Pill:** Access all **18 flagship astrophysics labs** organized into 5 clean categories (`Spectroscopy & Fitting`, `ISM, Disks & Multi-Messenger`, `Dynamics, Clusters & Lensing`, `Comparison, Brushing & Movies`, and `Workflow, Compute & Interop`), alongside the live `Local / Remote` HPC compute status pill, **Studio Settings (`⌘,`)**, Publication Math Typography (`STIX Two Math`), and Universal Interactive Tooltips.
- **3D Volumetric Stage &amp; Left-Docked Controls Rail:** Orbit (left-drag), pan (right-drag), zoom (scroll/pinch) with proportional LOD zoom across `256³` 5-level cubes and adaptive 16-NN `PartType4` stars, snap to reproducible orientations (`Face`, `Edge`, `Iso`, `Reset`), or **`Shift+Click`** anywhere on the halo to aim a live quasar sightline.
- **Draggable Split Pane (`Alt+1` / `Alt+2` / `Alt+3`):** Switch between Split (`Alt+1`), 3D Focus (`Alt+2`), and Spectra Focus (`Alt+3`). Drag the vertical divider (`30%–72%`, persisted across sessions; double-click or press `0`/`Home`/`Enter` to reset to `50/50`).
- **Atomic Obsidian Dark &amp; Alabaster Light Themes (`T`):** Synchronizes the host shell, Spectra/Analysis canvases, all 18 lab modals, and the 3D stage in one paint.

---

## 2. 901-Object Multi-Scale Catalog

| Scale | Objects | Physical Range | Included Simulation Suites |
| :--- | ---: | :--- | :--- |
| **ISM** | 6 | 31 AU – 1 kpc | TIGRESS-ISM, RTML-Athena++, STARFORGE / SILCC, Gronke-Oh Cloud Crushing, McCourt-Gronke Mist |
| **CGM** | 507 | 12 pc – 400 kpc | TNG50-1 (198), SIMBA-25 (85), Auriga (67), CAMELS (48), TNG100-1 (30), FIRE-2 (23), TNG300-1 (20), Illustris-1 (20), SIMBA-100 (15), AGORA-AREPO (1) |
| **ICM** | 382 | 15 kpc – 4 Mpc | TNG-Cluster (352), TNG300-1 (20), SIMBA-100 (10) |
| **IGM** | 6 | 25 kpc – 303 Mpc | TNG300-1, TNG100-1, TNG50-1, Illustris-1, SIMBA-100, CAMELS-TNG |

All hosted cubes and TNGS sightlines stream once from Hugging Face and persist under `~/.cache/cosmic-gas-studio/hf/`, serving repeat views in `< 1 ms`. Inspect or purge the cache from **Help → Data Credits**.

---

## 3. 3D Layers, Transfer Functions &amp; THOR Live Controls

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
- **Single-Ion Voigt Zoom Modal:** Click any ion card for full Flux + $O-C$ residuals, zoom-preserving ion blinking (`Prev`/`Next`), **`Shift+Drag`** custom-window $W_r \pm \sigma(W_r)$ &amp; $\log_{10} N_{\mathrm{AOD}}$ caliper, velocity vs. rest-frame wavelength $\lambda_{\mathrm{rest}}$ toggle, exact **Voigt Curve of Growth** (`CoG`) view, and 1-click LaTeX tabular copy.
- **Observatory Presets &amp; Redshift $z_{\mathrm{obs}}$:** Simulate `HST/COS`, `Keck/HIRES`, `VLT/UVES`, `XRISM`, `Athena X-IFU`, `LEM`, `HWO`, `E-ELT`, and `MagAO-X` across arbitrary observed redshifts $z_{\mathrm{obs}}$ with live in-band coverage badges.

---

## 5. Quantitative Analysis, 3-Way Brushing &amp; Ask Assistant

- **Radial + Phase (`T–n_H`):** Radial $N_{\mathrm{ion}}(b)$ profiles with running median + `16th–84th` percentile envelopes paired with the sightline $T$–$n_{\mathrm{H}}$ phase diagram overlaid with exact embedded CLOUDY c17.03 $f_{\mathrm{ion}}$ contours. Hovering any gas parcel illuminates that parcel along the 3D sightline; clicking any radial dot jumps 3D + Spectra to that sightline.
- **Covering Fraction &amp; Ion-Ion (`f_c + Ion-Ion`):** Radial covering fraction $f_c(b;\, > N_{\mathrm{th}})$ with 68% ($1\sigma$) Wilson score confidence intervals paired with multi-ion `Ion X` vs. `Ion Y` scatter plots overlaid with exact CLOUDY c17.03 CIE/PIE ion-ratio bands.
- **1D LOS Physical Profile (`LOS`):** Stacked $\log_{10} n_{\mathrm{H}}(s)$, $\log_{10} T(s)$, $\log_{10}(Z/Z_\odot)(s)$, and $v_{\mathrm{LOS}}(s)$ profiles centered at closest approach ($s = 0\,\mathrm{kpc}$) with synchronized dual-canvas hover crosshairs.
- **Multi-Galaxy Comparison:** Click **Pin as Reference** in Analysis, then select a second galaxy to overlay Reference radial profiles and absorption spectra simultaneously.
- **Publication Export &amp; Research Sessions:** Composite 2× Retina PNGs in Obsidian Dark or **Light Journal Paper** style, export the **Full Halo Catalog CSV**, or save/load portable `.cgs-session.json` workspace files.
- **Ask Cosmic Gas Studio (`A`) &amp; 5-Case Spectrum Explainer:** Open the offline-capable Ask Chat drawer grounded in your active halo, $b$, $z$, and detected ions, or launch **How Was This Spectrum Made?** for a 5-stage interactive radiative-transfer laboratory across `ISM`, `CGM`, `ICM`, `IGM`, and `Local Sim (SALSA Voronoi)`.

---

## 6. Specialized Astrophysics Labs, Remote HPC & Virtual Observatory

Open any lab directly from the categorized **`Labs`** menu or via the Fuzzy Command Palette (`⌘K`):

- **Spectroscopy &amp; Fitting:** **Voigt &amp; AOD Lab** (Jdaviz/Specviz-grade damped Levenberg-Marquardt multi-component &amp; joint-multiplet Voigt fitting with covariance errors, AIC/BIC, AOD profiles, continuum normalization, ASCII/FITS 1D upload), **Ion Zoom &amp; Multi-Component Analysis**, and **3D FITS IFU Viewer** (moment 0/1/2 maps + spaxel inspection).
- **ISM, Disks &amp; Multi-Messenger:** **Disk / ISM &amp; HI–H₂ Lab** (stellar circularities $\varepsilon = J_z / J(E)$, rotation curves, `BR06`/`K13`/`GK11` molecular fractions &amp; Kennicutt-Schmidt), **JWST / ALMA Nebular &amp; SED Observatory** (resolved BPT/WHAN maps, PP04/Marino+13/R23 metallicity gradients, Draine &amp; Li+07 energy-balanced Dust SED &amp; JWST/ALMA filter photometry), **Radio Synchrotron &amp; HI 21 cm** (BTFR/SPARC), and **Multi-Messenger &amp; X-Ray Microcalorimeter** (`XRISM`, `Athena X-IFU`, `LEM`, Compton-$y$, SZ, DM, RM).
- **Dynamics, Clusters &amp; Lensing:** **Gravitational Lensing &amp; Phase-Space Infall** (2D FFT $\kappa, \gamma, \Delta\Sigma(R)$ maps, mock lensed arcs, NFW escape caustics, Rhee+17 zones), **3D Shocks, RPS &amp; X-Ray Cavities**, **Morphology &amp; Cosmic Web** (`Gini/M20`, `CAS`, Sérsic, UVJ, T-Web), and **Merger Tree &amp; SubLink History**.
- **Comparison, Brushing &amp; Movies:** **Multi-Sim Comparison Studio** (virial/kpc matched cross-suite scorecard, residual maps, phase JSD), **CARTA/DS9 2D Inspector** (regions, PV slices, DS9 `.reg` I/O), **GlueViz Linked Brushing &amp; Lasso** (cross-view composable boolean subsets + 3D mask volumes), **Time-Series &amp; Subbox Movie Studio**, and **Scaling Relations Explorer**.
- **Workflow, Compute &amp; Interop:** **Remote SSH &amp; HPC Cluster Compute** (Slurm / PBS / LSF / Direct SSH tunnel), **IllustrisTNG 39-Field Multi-Category Search Builder**, **Virtual Observatory** (IVOA VOTable 1.4, SAMP 1.3 hub broadcast to TOPCAT/Aladin/DS9, `.cgs.json` reproducible session bundles, Auto-BibTeX), **Publication Figure Composer**, and **Studio Settings (`⌘,`)**.

Open local runs via **File → Open Simulation / Snapshot…** (`⌘O`), the top-right **`Open Sim`** button, or drag-and-drop `.hdf5`, `.h5`, `.fits`, `.fit`, `.npz` files onto the window. Clicking any multi-file `snapdir_*`, shard-0 file (`snapshot_600.0.hdf5`), single cutout, or FITS 3D cube populates a sub-150 ms **Live Simulation Preview Card** showing detected simulation code, shard count, disk footprint, redshift, box/cube dimensions, PartType counts (`Gas`, `DM`, `Stars`, `BH`), and fields before loading into the unified 3D + SALSA Voronoi Spectra engine.

---

## 7. Keyboard Shortcuts

Press **`?`** anywhere (including while focused on the 3D WebGL2 canvas) to display the shortcuts overlay.

| Shortcut | Action |
| :--- | :--- |
| `?` | Toggle Keyboard Shortcuts Overlay |
| `⌘K` / `Ctrl+K` | Open Fuzzy Command Palette |
| `⌘,` / `Ctrl+,` | Open Studio Settings (Tooltips, Publication Math, Accessibility, Audio) |
| `⌘O` / `Ctrl+O` | Open Local Simulation / IllustrisTNG 39-Field Search |
| `⌘B` / `\` | Toggle Left Object Rail |
| `Alt+1` / `Alt+2` / `Alt+3` | Split / 3D Focus / Spectra Focus Layout |
| `Alt+←` / `Alt+→` | Navigate Object History Back / Forward |
| `⌘Z` / `⇧⌘Z` | Undo / Redo View &amp; Navigation |
| `V` | Toggle Spectra 16-Panel Grid / Velocity Stack |
| `F` / `E` / `R` | 3D Camera Face-On / Edge-On / Re-center |
| `Shift+Click` (3D) | Aim Live Quasar Sightline at Impact Parameter |
| `B` / `Alt+Drag` (3D) | Toggle 3D ROI Probe &amp; Drag Box for Histograms &amp; `n×n` Bundle |
| `Shift+Drag` (Ion Zoom) | Measure Custom-Window $W_r$ &amp; $\log_{10} N_{\mathrm{AOD}}$ Caliper |
| `O` / `H` | Toggle Auto-Orbit / Hands-Free Webcam Tracking |
| `Space` | Re-cast 16-Ion Sightline Ray |
| `T` | Toggle Dark Obsidian / Light Alabaster Theme |
| `A` | Toggle Ask Cosmic Gas Studio Chat Drawer |
| `Esc` | Close Open Modal / Drawer |
