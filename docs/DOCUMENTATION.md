# Cosmic Gas Studio — User Guide & Technical Documentation (v0.6.0)

**Cosmic Gas Studio** is a multi-scale astrophysical gas visualization and synthetic spectroscopy workstation spanning 10 orders of magnitude in physical scale — from **31 AU** molecular filaments to **303 Mpc** cosmological volumes.

---

## 1. 5-Tab Unified Workspace & 100% Web Parity

Cosmic Gas Studio v0.6.0 bundles all 4 exact production web portals (`portals/{ism,cgm,icm,igm}`, ~11 MB total via `scripts/sync_portals.sh`) inside the clean native Studio Shell alongside the native Rust HDF5 3D workbench powered by the exact `viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` + `hands.js` + `temet.js` + `cloudy_emissivity.js` engine (`/portals/local3d/index.html` backed by Rust `/api/local-viz/` `tng50-viz/2` manifest + gzipped `L0/L1/L2` gas and `S0/S1/S2` star cubes):

| Tab | Objects | Engine & Features |
| --- | --- | --- |
| **ISM (6)** | 6 multiphase ISM regimes (`31 AU – 1 kpc`) | Exact `multiphase-ism` portal: 5-level $256^3$ cubes, 5 `tf.js` TFs + `tfeditor.js`, all `colormaps.js` colormaps, `hands.js` / `headctl.js` head & hand tracking, CLOUDY c17.03 12-line SB |
| **CGM (507)** | 507 galaxies across 9 suites (`12 pc – 400 kpc`) | Exact `cgm-atlas` portal: 5-level $256^3$ gas + Lupton `asinh` $g,r,i$ stars + 5 dust laws, `tf.js` + `tfeditor.js`, `hands.js` head & hand tracking, CLOUDY c17.03 12-line SB |
| **ICM (382)** | 382 clusters (`±4 Mpc`) | Exact `icm-atlas` portal: $\pm 4\,\mathrm{Mpc}$ $256^3$ cubes, `tf.js` + `tfeditor.js`, `hands.js`, CLOUDY c17.03 X-ray/optical SB |
| **IGM (6)** | 6 whole-box volumes (`25 kpc – 303 Mpc`) | Exact `igm-atlas` portal: 313 3D cosmic-web halo nodes, `tf.js` + `tfeditor.js`, `hands.js`, CLOUDY c17.03 SB |
| **Local HDF5 (Rust)** | Custom local AREPO / GIZMO / Gadget-4 / Athena++ snapshots | Native Rust `cgs-core` workbench with exact SALSA Voronoi ray-tracing + exact CLOUDY c17.03 `grid_ions.hdf5` & `grid_emissivities.hdf5` |

### Transparent Local SSD Hugging Face Cache Proxy
All portal requests to `https://huggingface.co/datasets/tanmay-starslab/...` are transparently routed through `GET /api/hf-cache?url=...` on the embedded Rust `cgs-server`. Each $256^3$ cube or spectrum is downloaded once, persisted to `~/.cache/cosmic-gas-studio/hf/`, and served on subsequent opens directly from local SSD in `< 2 ms`.

---

## 1b. Exact SALSA Voronoi Ray-Tracing & CLOUDY c17.03 Parity (Local HDF5 Engine)

- **SALSA Appendix A Exact Voronoi Bisector Stepping** (Nelson et al. 2025, arXiv:2510.19904): Starting from the KD-tree nearest cell $i$ at ray position $\mathbf{p}(s)$, the ray advances analytically to the exact perpendicular bisector plane between cell $i$ and candidate neighbor cells $j$ found via local KD-tree search. This guarantees exact path-length conservation $|\sum \Delta l - L| < 10^{-12}\,\mathrm{kpc}$ and eliminates fixed-step aliasing of sub-kpc cold clumps (verified via `scripts/benchmark_salsa_accuracy.py` on the 2,026,865-cell TNG50-1 subhalo 488530 cutout against fixed-step 8192 and THOR reference sightlines).
- **CLOUDY c17.03 `grid_ions.hdf5` 4D Quadrilinear LUT (`cloudy_ions_16.bin`)**: Pre-computed 4D ionization fraction table `(16 ions × 5 redshifts z ∈ [0, 0.5, 1, 2, 3] × 56 log nH ∈ [-7, +4] × 6 log Z/Z☉ ∈ [-3, +1] × 61 log T ∈ [3, 9])` under FG11 UVB, GASS10 solar abundances, and `temet` `hydrogen.uvbPhotoionAtten` self-shielding. Quantized uint8 storage achieves `< 0.02 dex` median $|\Delta \log_{10} f_{\mathrm{ion}}|$ across all 16 ions vs. full-resolution FP32 `grid_ions.hdf5`.
- **CLOUDY c17.03 `grid_emissivities.hdf5` 12-Line Emission LUT (`cloudy_emissivity_z0.bin`)**: Exact trilinear interpolation over `(12 lines × 56 nH × 6 Z × 61 T)` with cosmological $(1+z)^{-4}$ surface brightness dimming.

---

## 1c. Quick Start (Local HDF5 Workbench)

1. **Browse All 901 Real Simulated Objects Immediately:** Use the collapsible Left **Object Rail** (toggleable via the sidebar icon or `[`) or press `⌘K` / `Ctrl+K` to jump across all **901 bundled catalog objects** with live search, simulation-suite filter pills, and sorting (`Default`, `Mass ↓`, `Name`).
2. **Navigate the 3D Viewport:**
   - **Orbit:** Left-drag
   - **Pan:** Right-drag or `Shift` + Left-drag
   - **Zoom:** Scroll wheel / trackpad pinch
   - **Re-aim Sightline:** Single-click inside the 3D cube
   - **Dynamic Sub-Volume Zoom (LOD L4):** Double-click inside the 3D cube
3. **Single Floating Bottom Control Dock:** All 3D controls live cleanly in one compact floating dock at the bottom of the 3D viewport:
   - **Mode & Field** (`3D Volume`, `Column Density (N)`, `Emission (SB)`, `2D Slice`, 15 physical fields, 12 CLOUDY c17.03 lines)
   - **Layers** (`Gas Volume`, `Stars / Stellar Light`, `Dust Lanes`, `Virial R200c Shell`, `3D Sightline Ray`, `Bounding Box`)
   - **Transfer** (`Presets`, `Opacity/Gain`, `Floor Cut`, `Gamma`, `Colormap`, `Z-Slice`)
   - **View** (`Iso`, `Face`, `Edge`, `Top`)
   - **Orbit** (`O` — hands-free continuous orbit, auto-pauses while dragging)
   - **Re-center** (`R` — resets camera target to `(0, 0, 0)` and zoom to full box)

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

- **Gas Volume:** Multi-level nested (`L0/L1/L2`) WebGL2 GLSL3 ray-marched 3D scalar volume with seamless fine-into-coarse blending.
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
- **Z-Slice / Clipping Plane:** Toggle interactive Z-clipping (`uSliceEnabled`, `uSlicePos`) or switch to `2D Slice` render mode.
- **Hands-Free (Head & Hand Tracking) & Orbit:** Press `H` or click **Hands-Free** (dock or `View → Hands-Free (Head & Hand)`) for local on-device webcam head-parallax & hand-gesture orbit/zoom; press `O` for continuous auto-orbit and `R` to re-center.

---

## 5. CLOUDY c17.03 12-Line Emission (SB)

Switch render mode to **Emission (SB)** to integrate physical line surface brightness in $\log_{10}\,\mathrm{SB}\;[\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}]$ including cosmological $(1+z)^{-4}$ surface brightness dimming:

- **Optical:** Hα 6563 Å, [O II] 3727/29 Å, [O III] 5007 Å, [N II] 6583 Å
- **NUV:** Mg II 2796/03 Å
- **FUV:** Lyα 1216 Å, C III 977 Å, C IV 1548/51 Å, O VI 1032/38 Å
- **X-ray:** O VII 21.6 Å, O VIII 18.97 Å, Fe XXV 1.85 Å

---

## 6. TEMET Thermodynamics & 16-Ion Voigt Spectra

- **15 Physical Fields:** Base (`nH`, `T`, `Z`), TEMET Thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), and 7 Ion Densities (`HI`, `MgII`, `CIV`, `OVI`, `NeVIII`, `OVII`, `OVIII`).
- **16-Ion Voigt Absorption Spectra:** UV, EUV, and X-ray absorption transitions with adjustable resolving power $R$ (`300–150,000`), photon noise `S/N` (`2–100`), velocity window (`±200–1500 km/s`), synchronized velocity crosshair, and 1-click CSV export (`File → Export Spectrum (CSV)`).

---

## 7. Local HDF5 Snapshot Loading

Open local HDF5 snapshots via **File → Open Local HDF5 Snapshot…** or drag-and-drop `.hdf5` / `.h5` files onto the window. Supported formats include **IllustrisTNG / Arepo**, **FIRE-2 / GIZMO**, **EAGLE / GADGET**, **SIMBA**, **Auriga**, **Enzo / FOGGIE**, and **Athena++**.

---

## 8. Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘K` / `Ctrl+K` | Open Command Palette |
| `[` | Toggle Left Object Rail |
| `1` / `2` / `3` | Split / 3D Focus / Spectra Focus |
| `O` | Toggle Hands-Free Auto-Orbit |
| `R` | Re-center 3D Camera & Zoom |
| `Space` | Re-cast 16-Ion Sightline Ray |
| `T` | Toggle Dark / Light Theme |
| `Esc` | Close Open Modal |

---

## 9. Data Credits & BibTeX Citations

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
