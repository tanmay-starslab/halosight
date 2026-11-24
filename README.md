# Cosmic Gas Studio

**Real-Time Multiphase Astrophysics Engine & Native Workstation**

Cosmic Gas Studio is a pure-Rust astrophysical compute engine (`cgs-core`), HTTP/WebSocket workstation server (`cgs-server`), CLI (`cgs-cli`), and WebGL2 + Tauri 2.0 desktop studio (`ui/`, `src-tauri/`) for interactive 3D volumetric exploration and exact 16-ion FP64 Voigt absorption-line spectroscopy across **4 cosmic scales**: **ISM**, **CGM**, **ICM**, and **IGM**.

Built with **100% first-party MIT-licensed code** (`Copyright (c) 2026 Tanmay Singh (StarsLab)`).

![Cosmic Gas Studio — Obsidian Dark Workstation](docs/readme/studio-dark.png)

---

## Download Standalone Desktop App (v0.6.0)

One-click native desktop installers (bundled with the bespoke Cosmic Gas Studio icon, all 4 exact production web portals `ISM / CGM / ICM / IGM`, pure-Rust `cgs-core` SALSA + CLOUDY c17.03 engine, embedded `cgs-server` with local SSD Hugging Face caching, and all 901 catalog objects — no Python or Rust toolchain required) are published automatically via GitHub Releases:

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

## What's New in v0.6.0
- **Exact `viewer3d.js` + `raymarch.js` Engine in `Local HDF5 (Rust)` Tab**: Mounted the exact production `viewer3d.js`, `raymarch.js`, `tf.js`, `tfeditor.js`, `colormaps.js`, `hands.js`, `temet.js`, and `cloudy_emissivity.js` renderer inside `/portals/local3d/index.html`, backed by dynamic Rust `/api/local-viz/` (`tng50-viz/2` manifest + gzipped `L0/L1/L2` gas and `S0/S1/S2` star cubes).
- **Live Sightline Sync**: Clicking any 3D sightline or moving the ray in `viewer3d.js` immediately updates the Rust SALSA Voronoi + CLOUDY + FP64 Voigt `SpectraPane`.

## What's New in v0.5.0

- **100% Native 3D Web-Parity Engine (`Local HDF5 (Rust)` + Native Viewport)**:
  - **All 5 Exact `tf.js` Transfer Functions + `256 × 64` 2D Gradient TF (`uTF`)**: `Default ramp`, `Gas phases (THOR — Byrohl & Nelson 2025)`, `Temperature shells (Nelson+16)`, `Iso bands`, and `Clouds (2D)` with 3D central-difference `|∇v|` gradient lookup and Blinn-Phong headlight shading (`uShade`).
  - **All `colormaps.js` Colormaps**: 256-entry sRGB LUT textures for `Inferno`, `Viridis`, `Plasma`, `Magma`, `Cividis`, `TNG Dusk`, `Ice`, `Coolwarm`, and `Grayscale`.
  - **Multi-Level Nested (`L0/L1/L2`) WebGL2 Ray-Marching**: Loads 3 nested concentric cubes (`uVol0`, `uVol1`, `uVol2`) from `/api/volume/multilevel` (with graceful fallback to `/api/volume/voxelize`) and blends fine-into-coarse along every ray for razor-sharp central disks and filaments.
  - **All 5 Dust Radiative Transfer Laws + Lupton `asinh` Starlight Stretch**: `SKIRT (THEMIS + HG)`, `Temet MW (Cardelli+89)`, `Calzetti+00 starburst`, `Milky Way (CCM89)`, and `FIRE Studio (Pei+92)` alongside Lupton `asinh` $\mu_0$ (`17–26 mag/arcsec²`) and `starMix` (`0–1`) in the **Layers** popover.
  - **First-Class `Hands-Free` (Head & Hand Tracking) Button**: Dedicated toggle in the 3D bottom dock, `View → Hands-Free (Head & Hand)` menu, and `H` shortcut driving `OrbitControls` via on-device webcam head-parallax & hand-gesture tracking with One Euro smoothing.

### Previous Highlights (v0.4.0)

- **100% Dot-for-Dot 4-Portal Web Parity Inside the Native Studio Shell**: Bundles all 4 exact production web portals (`portals/{ism,cgm,icm,igm}`, ~11 MB total via `scripts/sync_portals.sh`) inside a crisp 5-tab top workspace switcher:
  - **`ISM (6)`** (`multiphase-ism`) — real 5-level $256^3$ ISM cubes, all 5 `tf.js` transfer functions + `tfeditor.js`, all `colormaps.js` colormaps, `hands.js` / `headctl.js` head & hand tracking, CLOUDY c17.03 12-line SB.
  - **`CGM (507)`** (`cgm-atlas`) — all 507 galaxies across 9 suites, real 5-level $256^3$ gas + Lupton `asinh` $g,r,i$ stars + 5 dust laws, `tf.js` + `tfeditor.js`, `hands.js` head & hand tracking, CLOUDY c17.03 12-line SB.
  - **`ICM (382)`** (`icm-atlas`) — all 382 clusters, $\pm 4\,\mathrm{Mpc}$ $256^3$ cubes, `tf.js` + `tfeditor.js`, `hands.js`, CLOUDY c17.03 X-ray/optical SB.
  - **`IGM (6)`** (`igm-atlas`) — all 6 whole-box volumes, 313 3D cosmic-web halo nodes, `tf.js` + `tfeditor.js`, `hands.js`, CLOUDY c17.03 SB.
  - **`Local HDF5 (Rust)`** — native Rust `cgs-core` workbench for custom local AREPO / GIZMO / Gadget-4 / Athena++ HDF5 snapshots with **exact SALSA Voronoi ray-tracing** and **exact CLOUDY c17.03 `grid_ions.hdf5` & `grid_emissivities.hdf5`**.
- **Transparent Local SSD Hugging Face Cache Proxy (`GET /api/hf-cache?url=...`)**: Any $256^3$ cube or spectrum fetched from `https://huggingface.co/datasets/tanmay-starslab/` is downloaded once, persisted to `~/.cache/cosmic-gas-studio/hf/`, and served on subsequent opens directly from local SSD in `< 2 ms`.
- **Exact SALSA Voronoi Bisector Ray-Tracing (Nelson et al. 2025, arXiv:2510.19904, Appendix A)**: Mesh-free face-to-face Voronoi bisector ray-stepping replaces fixed-step sampling by default in `cgs-core::raycast`, guaranteeing $\sum \Delta l = L$ to machine precision (`< 1e-12 kpc`) with zero missed thin cold clouds.
- **Exact CLOUDY c17.03 4D Ionization Table (`grid_ions.hdf5` Parity)**: Embeds `cloudy_ions_16.bin` (`(16 ions × 5 redshifts × 56 nH × 6 Z × 61 T)` = 1.64 MB, FG11 UVB, GASS10 solar abundances, `temet` self-shielding) with 4D quadrilinear interpolation achieving sub-0.02 dex median agreement against full-resolution FP32 `grid_ions.hdf5` across all 16 ions.

### Previous Highlights (v0.3.0)

- **Bespoke Brand Identity & App Icons**: Custom astronomical halo + quasar sightline logo and full native icon suite (`icns`, `ico`, high-DPI PNGs via `scripts/generate_icons.py`).
- **Neutral Obsidian Studio Shell & Native Menu Bar**: Full `File | View | Window | Help` application menus, `Check for Updates…`, `Documentation & Data Credits` modal with 1-click BibTeX citations, and `Open Local HDF5` modal.

---

## Key Capabilities

- **All 901 Multi-Scale Objects (ISM / CGM / ICM / IGM)**: Browse and load 901 bundled catalog entries spanning 10 orders of magnitude (31 AU molecular filaments to 303 Mpc cosmological volumes), backed by a local-disk-cached Hugging Face streaming proxy (`/api/hf/{scale}/{path}`) protected against path traversal.
- **Scientifically Exact CLOUDY c17.03 12-Line Emission Engine**: Embeds a pre-computed CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances, `temet` self-shielding) lookup table `(12 lines × 56 nH × 6 Z × 61 T)` with exact trilinear interpolation and physical surface brightness integration $\mathrm{SB} = \frac{1}{4\pi(1+z)^4 \cdot 4.254517\times 10^{10}} \int \epsilon\,ds_{\mathrm{cm}}$ in $\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}$ across **12 Optical, NUV, FUV, and X-ray lines**: `Hα 6563 Å`, `Lyα 1216 Å`, `[O II] 3727/29 Å`, `[O III] 5007 Å`, `[N II] 6583 Å`, `Mg II 2796/03 Å`, `C III 977 Å`, `C IV 1548/51 Å`, `O VI 1032/38 Å`, `O VII 21.6 Å`, `O VIII 18.97 Å`, and `Fe XXV 1.85 Å`.
- **Multi-Core KD-Tree Ray Casting & Exact FP64 Voigt Synthesis**: Cast arbitrary 3D sightlines through millions of Voronoi/SPH gas cells (`kiddo` + `rayon`) and synthesize all **16 UV / EUV / X-ray ions** (HI 1216 through FeXVII 15.01) using a 40-term Weideman (1994) rational Faddeeva expansion ($< 10^{-12}$ accuracy), Gaussian LSF convolution, deterministic photon noise, and multi-component Voigt fitting.
- **On-Demand $N^3$ TEMET Thermodynamic & Emission Voxelizer**: Dynamically splat native simulation cells into $128^3$ or $256^3$ binary `f32` / `u8` cubes for base fields (`nH`, `T`, `Z`, `vx`, `vy`, `vz`), TEMET derived thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), 7 ion density fields, and exact CLOUDY c17.03 volume emissivity fields (`SB_Ha_6563` .. `SB_FeXXV_1.85`).
- **Native Simulation Support + Springel & Hernquist (2003) eEOS**: Directly loads `.cgs-snap`, `.npz`, and native `.hdf5` / `.h5` snapshots (AREPO / IllustrisTNG / TNG-Cluster, Gadget-4, GIZMO-MFM / FIRE-2, SIMBA, EAGLE, Auriga, Athena++, RAMSES) via a zero-copy `CGS1` streaming bridge (`scripts/hdf5_mmap_bridge.py`) without compile-time `libhdf5-dev` dependencies, automatically reconstructing cold-phase eEOS cells ($n_{\mathrm{H}} \ge 0.10\,\mathrm{cm}^{-3}$ or $x_{\mathrm{HI}} \ge 10^{-2} \Rightarrow T_{\mathrm{cold}} = 10^3\,\mathrm{K}$).
- **Neutral Obsidian Studio UI**: Zero-framework TypeScript + Three.js WebGL2 3D raymarcher (Gas, Stars, Dust, $R_{200c}$ layers + Transfer Functions + Hands-Free Orbit `O` & Re-center `R`) + 16-panel high-DPI Canvas spectra grid with `File` / `View` / `Window` / `Help` menus, `⌘K` Command Palette, keyboard shortcuts (`Space` cast ray, `1`/`2`/`3` layouts, `T` theme, `[` rail), built-in Update checker, and `prefers-reduced-motion` on-demand rendering.

| Daylight Light Theme | `⌘K` Command Palette |
| :---: | :---: |
| ![Cosmic Gas Studio — Daylight Light](docs/readme/studio-light.png) | ![Cosmic Gas Studio — Command Palette](docs/readme/studio-command-palette.png) |

---

## Architecture

```text
cosmic-gas-studio/
├── crates/
│   ├── cgs-core/        # Pure-Rust physics engine: KD-tree raycaster, 16-ion CIE+PIE,
│   │                    # FP64 Faddeeva/Voigt synthesizer, N^3 TEMET/SB voxelizer,
│   │                    # CGS1/NPZ/HDF5 snapshot loader + eEOS, 4-scale Atlas registry
│   ├── cgs-server/      # Axum 0.8 + Tokio HTTP/WebSocket workstation server + static UI
│   └── cgs-cli/         # Native CLI (`cgs`) for headless ray-casting, voxelizing & serving
├── scripts/
│   └── hdf5_mmap_bridge.py  # Zero-copy CGS1 binary HDF5 bridge (AREPO/GIZMO/SIMBA/EAGLE)
├── ui/                  # Vite 6 + TypeScript + Three.js WebGL2 3D Volume & Spectra Studio
└── src-tauri/           # Tauri 2.0 native desktop shell (embeds cgs-server + ui/dist)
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
- **Python 3** with `numpy` and `h5py` *(optional — required only for reading native `.hdf5`/`.h5` files via the zero-copy bridge)*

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

### 4. Build the Native Desktop App (Tauri 2.0)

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
| `/api/telemetry` | `GET` | Live CPU cores, RAM, active snapshot metadata, KD-tree / ray / voxel latency |
| `/ws/telemetry` | `WS` | 1 Hz streaming telemetry updates |
| `/api/catalogs` | `GET` | 4-scale Atlas registry (`ISM`, `CGM`, `ICM`, `IGM`) + synthetic presets |
| `/api/ions` | `GET` | Atomic constants for all 16 UV / EUV / X-ray absorption ions |
| `/api/emission-lines` | `GET` | CLOUDY c17.03 metadata & SB ranges for all 12 emission lines (`Ha_6563` .. `FeXXV_1.85`) |
| `/api/snapshot/open` | `POST` | Load a preset (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`) or local `.hdf5`/`.npz`/`.cgs-snap` |
| `/api/ray/cast` | `POST` | KD-tree 3D sightline ray-cast + 16-ion FP64 Voigt absorption synthesis |
| `/api/volume/voxelize` | `POST` | On-demand $N^3$ binary `f32`/`u8` cube for base, TEMET, or CLOUDY c17.03 `SB_<line_id>` fields |
| `/api/hf-cache?url=...` | `GET` | Transparent local SSD cache proxy (`< 2 ms` repeat hits) for `tanmay-starslab` Hugging Face cubes |
| `/portals/{ism\|cgm\|icm\|igm}/` | `GET` | Serves all 4 bundled production web portals with local-SSD-cached upstream fallback |
| `/api/hf/{scale}/{path}` | `GET` | Disk-cached Hugging Face streaming proxy for ISM/CGM/ICM/IGM atlases |

---

## Documentation & Data Credits

See the full user guide, keyboard shortcuts, and simulation citations in **[docs/DOCUMENTATION.md](docs/DOCUMENTATION.md)** (also available in-app via **`Help → Documentation & Data Credits`** with 1-click BibTeX copy).

Cosmic Gas Studio credits **IllustrisTNG (TNG50-1, TNG100-1, TNG300-1) & TNG-Cluster**, **FIRE-2**, **SIMBA**, **EAGLE / Swift-EAGLE**, **Auriga**, **CAMELS**, **AGORA**, **TIGRESS**, **STARFORGE**, **CLOUDY c17.03** (Ferland et al. 2017; FG11 UVB), and the **ISM / CGM / ICM / IGM-ATLAS** portals.

---

## License & Ownership

**100% first-party MIT-licensed software.**

Copyright (c) 2026 **Tanmay Singh (StarsLab)**. See [LICENSE](LICENSE) for full terms.
