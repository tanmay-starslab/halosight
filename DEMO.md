# 2-Minute Conference & Referee Live Demo Script

A timed, reproducible 120-second walkthrough designed for AAS talks, group meetings, or JOSS / ApJ referee inspections. Works 100% offline once one CGM galaxy has been cached on local SSD (or using the built-in `demo-cgm` snapshot).

---

## Pre-Flight Check (30 Seconds Before Going Live)

```bash
make dev
# Opens http://127.0.0.1:8790/ (or launch HaloSight.app on macOS/Windows/Linux)
```

- Confirm the **Calm Graphite** dark theme is active (`T` toggles Calm Graphite dark / Warm-Neutral light).
- Confirm Split layout (`Alt+1`) is active with the left Object Rail open (`\`) on a **CGM** galaxy (e.g., TNG50-1 subhalo `488530`) so its 5-level cube and TNGS sightlines are warm in SSD cache (`< 1 ms`).
- Optional: keep a local HDF5 or FITS 3D cube path ready in your home directory if showing `Open Sim`.

---

## Timed 2-Minute Click Sequence

### `0:00 – 0:25` | Multi-Scale 3D Halo & Linked Quasar Sightline
- **Click:** Drag to orbit the 3D gas halo, click **`Edge`** (`2`) then **`Face`** (`1`) on the camera preset pill, and **`Shift+Click`** directly on a filament in the CGM halo.
- **Say:** *"HaloSight unifies 905 simulated objects spanning 11 orders of magnitude — from 1760 AU molecular-cloud cells to 303 Mpc IGM volumes — inside one pure-Rust and WebGL2 workstation. `Shift+Clicking` anywhere on the halo aims a live quasar sightline and immediately updates all 16 UV, EUV, and X-ray absorption profiles."*

### `0:25 – 0:50` | Velocity Stack, `Shift+Drag` Caliper & 3-Way Brushing
- **Click:** Switch Spectra from `Grid` to **`Stack`** (`V`), hover across an `O VI` / `C IV` absorption trough to show the linked **3D ray-parcel callout marker** illuminating along the beam in WebGL2, then drag a velocity caliper `[v_min, v_max]` across one velocity component.
- **Say:** *"Hovering any velocity channel illuminates the exact gas parcel along the 3D sightline in real time. Dragging a velocity caliper computes exact rest-frame equivalent width $W_r$, apparent optical depth $\log_{10} N_{\mathrm{AOD}}$, multi-ion ratios, and copies a publication-ready LaTeX table in one click."*

### `0:50 – 1:15` | Exact CLOUDY c23.01 Phase Contours & Curve of Growth
- **Click:** Switch the right pane to **`Analysis`** (`Radial & Phase`), hover a warm-hot gas parcel in the $T$–$n_{\mathrm{H}}$ phase diagram (showing live 3D parcel highlighting), toggle the **CLOUDY c23.01 $f_{\mathrm{ion}}$ contours**, and briefly click **`Covering & Ratios`** to show radial covering fractions with Wilson $1\sigma$ intervals and CLOUDY CIE/PIE ion-ratio bands.
- **Say:** *"We embed quantized CLOUDY c23.01 lookup tables directly in Rust (`< 0.02 dex` median accuracy vs. FP32). Hovering any phase parcel brushes back to the 3D halo, and the Analysis suite overlays exact CIE/PIE ionization contours, Wilson covering fractions, and 1D line-of-sight profiles."*

### `1:15 – 1:40` | THOR-Grade 3D ROI Probe & 16-Ion `n×n` Bundle
- **Click:** Press **`B`** (or `Alt+Drag` on the 3D stage) to draw a gold ROI marquee across the inner CGM; inspect the live **`3D Cells`** ($\log n_{\mathrm{H}}, \log T, \log Z$) histograms and click **`n×n Bundle (16 Ions)`** to show ensemble median + IQR profiles and covering fraction across the selected region.
- **Say:** *"Need ensemble statistics instead of one sightline? Dragging a 3D ROI box extracts native 3D cell histograms and fires a Rayon-parallel $n\times n$ sightline bundle across all 16 ions — and every camera or slab command can also be scripted from Python or Jupyter over `/ws/live`."*

### `1:40 – 2:00` | 5-Case Explainer, Ask Chat & Local Simulation Portability
- **Click:** Press **`A`** briefly to show the offline context-aware **Ask HaloSight** drawer, click **`How it's made`** to flash the **5-Case Interactive Spectrum Explainer**, then press **`T`** to show **Warm-Neutral light** theme and **`⌘K`** to show instant fuzzy navigation.
- **Say:** *"The entire engine runs locally in pure Rust without `libhdf5-dev`, inspects multi-file FIRE-2, TNG50, SIMBA, and FITS 3D cubes in milliseconds, and ships as a single native desktop installer for macOS, Windows, and Linux."*

---

## Backup Recovery Cues

- **No network at venue?** Every cached galaxy loads from local SSD in `< 1 ms`, or run `CGS_SNAPSHOT=demo-cgm ./target/release/cgs-server` for a 100% offline 100k-cell SALSA Voronoi halo.
- **Need a clean reset mid-demo?** Press `Esc` to close any modal, `Alt+1` for Split layout, and `R` to re-center the 3D camera.
