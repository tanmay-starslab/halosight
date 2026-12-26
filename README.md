<p align="center">
  <img src="docs/media/halosight-icon.png" alt="HaloSight icon" width="80" height="80">
</p>

<h1 align="center">HaloSight</h1>

<p align="center">
  <strong>See and measure the gas around galaxies.</strong><br>
  Open a simulation, look at its gas and stars in 3D, and read the absorption spectrum along any sightline.
</p>

<p align="center">
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/tanmay-starslab/halosight/ci.yml?branch=main&label=CI&style=flat" alt="CI status on the main branch"></a>
  <a href="https://github.com/tanmay-starslab/halosight/releases/latest"><img src="https://img.shields.io/github/v/release/tanmay-starslab/halosight?style=flat" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/tanmay-starslab/halosight?style=flat" alt="License"></a>
</p>

<p align="center">
  <a href="https://github.com/tanmay-starslab/halosight/releases/latest"><b>Download</b></a>&nbsp;&nbsp;
  <a href="docs/GUIDE.md"><b>Guide</b></a>&nbsp;&nbsp;
  <a href="https://galaxies.tanmaysingh.uk"><b>Web&nbsp;atlas</b></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-app-dark.jpg">
  <img src="docs/readme/hero-app-light.jpg" alt="HaloSight window: the 3D view of TNG50 subhalo 488530 on the left, and twelve absorption line panels with Voigt fits on the right" width="100%">
</picture>

<p align="center"><sub>TNG50 subhalo 488530 in 3D, beside twelve absorption lines on one sightline at R = 18,000 and S/N 25.</sub></p>

> [!NOTE]
> This page describes the `main` branch, which is under active development. The latest installer is older and does not have everything shown here. Build from source to get all of it. Feedback and pull requests are welcome.

## What you can do

### Look around a halo in 3D

Turn the halo, switch the gas field, and add starlight and, where the object has it, dust. The same view can show 12 emission lines, from H&alpha; to Fe XXV.

<picture>
  <source srcset="docs/readme/hero-orbit.webp" type="image/webp">
  <img src="docs/readme/hero-orbit-poster.jpg" alt="Animation: the 3D view turns once around the disk of TNG50 subhalo 488530, showing hydrogen column density with starlight and dust" width="100%">
</picture>

<p align="center"><sub>TNG50 subhalo 488530. Hydrogen column density with starlight and dust.</sub></p>

### Read the spectrum along a sightline

Pick a sightline and see twelve lines at once, from H I 1216 to O VII 21.6, each with a Voigt fit. Set the resolving power and the S/N per resolution element. Lines that HST/COS cannot reach at the object's redshift are dimmed.

The engine computes 16 ions by default, from H I to Fe XVII. On a ray through real gas cells the line picker can also generate 272 of the 320 lines in its cited list. A fit that cannot measure a column gives a lower limit instead. A tabulated HST/COS line spread function is included for G130M/1291 and G160M/1611 at lifetime position 4. Outside their wavelength range the profile is a Gaussian.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/spectra-dark.jpg">
  <img src="docs/readme/spectra-light.jpg" alt="Spectra tab: twelve absorption line panels on one sightline, each with its Voigt fit and column density. Five panels are dimmed and marked as outside HST/COS" width="100%">
</picture>

<p align="center"><sub>Sightline 294 of 672 through TNG50 subhalo 488530, at an impact parameter of 108 kpc.</sub></p>

### Fit one line

Ion Zoom shows the Voigt components, the residuals, W<sub>r</sub>, &Delta;v<sub>90</sub> and the AOD column of one line. It exports LaTeX, CSV, FITS, ASCII and PNG.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/ion-zoom-dark.jpg">
  <img src="docs/readme/ion-zoom-light.jpg" alt="Ion Zoom on N V 1239: the noisy spectrum, a fit with five Voigt components, the measured widths and the residuals" width="100%">
</picture>

<p align="center"><sub>N V 1239 on the same sightline, fit with five Voigt components.</sub></p>

### Make maps from the simulation's gas cells

The desktop app and the server can draw a map straight from the hosted gas cells of an object, up to 4096 px on a side. The map states the cell size and the pixel size, and warns when the pixels are finer than the cells.

Choose a column, a weighted mean, a slice, a maximum or a minimum, with fast or exact deposition. Save the map as PNG, FITS or NPY. PNG and FITS files carry the map settings. See [docs/MAPS_API.md](docs/MAPS_API.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/map-real-cells-dark.jpg">
  <img src="docs/readme/map-real-cells-light.jpg" alt="2D map of gas column density in TNG50 subhalo 488530, drawn from the hosted gas cells. A note under the map gives the cell size and the pixel size" width="100%">
</picture>

<p align="center"><sub>Gas column density of TNG50 subhalo 488530 from its hosted cells. 2048 px, 80 kpc wide.</sub></p>

### Measure a region

Draw a circle, an annulus, a box or a polygon on a map and read its aperture statistics. Cursor profiles follow the pointer. Regions load and save as DS9 files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/map-regions-dark.jpg">
  <img src="docs/readme/map-regions-light.jpg" alt="A circular aperture on a gas map of TNG50 subhalo 488530, with cursor profiles, aperture statistics and a histogram beside it" width="100%">
</picture>

<p align="center"><sub>A circular aperture on a 256 px map of TNG50 subhalo 488530.</sub></p>

### Open your own snapshot

HDF5 snapshots from GIZMO, AREPO, Gadget-4 and SWIFT runs are read directly, from one file or many. FITS cubes and NPZ files open too. Enzo, RAMSES and Tipsy outputs open through [yt](https://yt-project.org) and arrive without stars.

HDF5 files need Python 3 with `numpy` and `h5py`. In the open dialog, a file with more than 5 million gas cells is thinned to 1 million by default. Maps keep the total mass but lose detail, so set the cell budget to Unlimited before you measure. Without thinning, a file that does not fit in memory is refused, with the number of cells that fits. A file that can only be thinned in blocks is not rescaled, and the map says so.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/local-open-dark.jpg">
  <img src="docs/readme/local-open-light.jpg" alt="Open dialog after inspecting a local GIZMO snapshot: the code name, redshift, box size, particle counts and field names" width="100%">
</picture>

<p align="center"><sub>A FIRE-2 m12i snapshot after Inspect, before it is loaded.</sub></p>

<details>
<summary>Star maps from a local snapshot</summary>

<br>

A local snapshot with star particles can also be mapped by stellar mass, age, metallicity or i-band luminosity. Hosted objects hold gas cells only, so they have no star maps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/map-stars-dark.jpg">
  <img src="docs/readme/map-stars-light.jpg" alt="2D map of stellar mass surface density from the star particles of a local FIRE-2 snapshot" width="100%">
</picture>

<p align="center"><sub>Stellar mass in the FIRE-2 galaxy Louise, from a local file.</sub></p>

</details>

### Run a survey from one file

One TOML file names the objects, the sightlines, the ions and the mock observation. `cgs survey run` casts every sightline on hosted gas cells and fits Voigt components to every ion. It writes tables, spectra, covering fractions, a methods paragraph and a provenance record. Run the same command again to continue an interrupted survey. See [docs/BATCH_SURVEY.md](docs/BATCH_SURVEY.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/survey-dark.jpg">
  <img src="docs/readme/survey-light.jpg" alt="Terminal: cgs survey run on the example file casts 24 sightlines, lists the output files and prints the O VI covering fraction at six impact parameters" width="100%">
</picture>

<p align="center"><sub>The example survey, <code>examples/survey_cgm_hosted.toml</code>: 24 sightlines through one hosted halo.</sub></p>

### Use other astronomy codes

The Labs menu holds 46 toolkits built around community codes. With the six managed Python environments installed, 23 ran the original package by default and one more ran it when asked. Their windows show the package's own numbers, and mark the few that stay built-in at the number itself. The other 22 stayed on HaloSight's built-in version. Each result names the code that ran and the parts it did not compute. The full table is in [docs/TOOLKIT_ENGINE_STATUS.md](docs/TOOLKIT_ENGINE_STATUS.md), measured on 2026-12-23.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/lab-lenstronomy-dark.jpg">
  <img src="docs/readme/lab-lenstronomy-light.jpg" alt="The lenstronomy lab: lens parameters on the left, a lensed image with four solved image positions and a time delay table on the right. The footer reads: Ran lenstronomy 1.14.3, upstream code" width="100%">
</picture>

<p align="center"><sub>The lenstronomy lab on its RXJ1131-1231 preset. This is a model, not data.</sub></p>

## Scales and data

The catalog has 945 hosted objects in 37 datasets. They stream from Hugging Face when you open them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/scales-dark.jpg">
  <img src="docs/readme/scales-light.jpg" alt="Four 3D views of hydrogen column density: an ISM patch with a 500 pc scale bar, the TNG50 halo 488530, a TNG-Cluster cluster, and a SIMBA-100 cosmic web box" width="100%">
</picture>

<p align="center"><sub>Four scales in the same 3D view. The ISM tile is a GIZMO patch from Wibking &amp; Krumholz (2023), CC BY 4.0.</sub></p>

| Scale | In the catalog |
| :--- | :--- |
| ISM | 38 volumes from published simulations: The Well, Wibking &amp; Krumholz (2023), CosmicGrain II, Dhandha et al. (2024), TIGRESS, STARFORGE, SILCC and FIRE-2 disk patches. Each shows its own license; STARFORGE and SILCC state none |
| CGM | 519 halos from TNG50, TNG100, TNG300, Illustris, SIMBA, Auriga, FIRE-2, CAMELS, AGORA and DREAMS |
| ICM | 382 clusters from TNG-Cluster, TNG300 and SIMBA |
| IGM | 6 boxes from TNG50, TNG100, TNG300, Illustris, SIMBA and CAMELS |

- Each CGM, ICM and IGM object comes with 120 to 700 precomputed sightlines. ISM volumes have none.
- The 12 DREAMS halos have their precomputed sightlines and one 256³ gas cube. No cells are hosted for them, so there are no real-cell maps.
- A new sightline through an ISM volume, a CGM halo or an ICM cluster runs on the simulation's gas cells. It needs the desktop app or the server.
- The hosted cells of a halo or a cluster reach about 400 kpc from its center. In a large cluster that is the central part only. Farther out there are no cells for a sightline or a map.
- An IGM box has no hosted cells, so it has no map from gas cells. In the web atlas a new sightline through it runs on a 3D grid.
- Where no gas cells are hosted, a sightline cannot be moved in the app. The app says so and draws nothing in its place. The web atlas marks any stand-in as not simulation data.
- [data/dataset_registry.json](data/dataset_registry.json) records what each hosted dataset has and what it lacks. [docs/ADDING_A_DATASET.md](docs/ADDING_A_DATASET.md) explains the checks.
- Simulation data keep their own terms. See [USEOFDATA.md](USEOFDATA.md).

## Install

**Desktop.** Download the file for your system from the [latest release](https://github.com/tanmay-starslab/halosight/releases/latest).

| System | File |
| :--- | :--- |
| macOS, Apple silicon or Intel | `.dmg` |
| Windows, x86&#8209;64 | `.msi` or `.exe` |
| Linux, x86&#8209;64 | `.AppImage`, `.deb` or `.rpm` |

The installers are not signed. What that means:

- **macOS.** The app is not notarized. macOS reports it as damaged until you move it to Applications and run this once:

  ```bash
  xattr -cr /Applications/HaloSight.app
  ```

- **Windows.** The installer has no publisher signature, so Windows may warn before it runs.

- **Linux.** The packages are not signed.

- **Updates.** The app tells you when a new version is out. It does not install it. Download the new installer yourself.

**From source.** Needs Rust 1.100.1, pinned in `rust-toolchain.toml`, and Node.js 22. Python 3 with `numpy` and `h5py` is needed for HDF5 snapshots, and `yt` for Enzo, RAMSES and Tipsy.

```bash
git clone https://github.com/tanmay-starslab/halosight.git
cd halosight
make setup   # build the UI and release binaries
make dev     # serve on http://127.0.0.1:8790
```

`make check` runs clippy, the Rust tests and the UI tests. The [Guide](docs/GUIDE.md) covers the workflow and keyboard shortcuts, and [docs/API.md](docs/API.md) the HTTP API, CLI and SDK.

## Also included

- The `cgs` command line, with recipes in [docs/CLI_COOKBOOK.md](docs/CLI_COOKBOOK.md)
- A 114-method Python SDK and a 56-tool MCP server, for scripts and agents
- Render Studio for figures: camera presets, stars and slices, with PNG and PDF export from the 3D view
- Remote compute over SSH and Slurm
- VOTable export, SAMP messaging and TAP archive queries
- Explorer mode for teaching and outreach

## Physics and limits

- Ionization uses CLOUDY c23.01 (FG20 UVB, the default) or CLOUDY c17.03 (FG11 UVB) equilibrium tables, with collisional ionization and photoionization, under a uniform metagalactic background with self-shielding. Non-equilibrium and local radiation fields are not modeled.
- Dense star-forming gas is treated as cold gas where the simulation gives it a pressure instead of a real temperature. 22 Auriga runs and the CAMELS-GZ28 objects are not corrected, and the app says so.
- 3D ion views, and some precomputed sightlines, use older ion models without that correction. Use new sightlines and maps from gas cells for numbers. See [docs/IONS_AND_LINES.md](docs/IONS_AND_LINES.md).
- Emission maps assume optically thin gas. Resonant scattering such as Ly&alpha; is not applied. Light from star-forming regions is not modeled.
- Sightlines through particle codes (FIRE-2, SIMBA, STARFORGE, Gadget, SWIFT, EAGLE) integrate the smoothing kernel. In grid data (RAMSES, Enzo, FLASH, Athena++, TIGRESS, SILCC) they follow each cell's own box. In moving-mesh data, and in the five volumes from The Well, each step takes the nearest gas cell. See [docs/SIGHTLINE_ESTIMATORS.md](docs/SIGHTLINE_ESTIMATORS.md).
- Line widths are thermal: 0 km/s of turbulent broadening is added by default, because a simulation does not predict motions below its own resolution. Set `b_turb_kms` to add some. See [docs/LINE_WIDTHS.md](docs/LINE_WIDTHS.md).
- Hosted data hold gas cells only. There are no hosted star or dark matter particles. Stars in the 3D view come from 3D grids.
- Gaussian splats are used for rendering only.
- The four `demo-*` presets are analytic models, not simulations.
- On matched TNG50-1 cells and with the CLOUDY c17.03 (FG11) table, column densities agree with the published SALSA spectra to within 0.049 dex. See [docs/VALIDATION_SALSA_SPECTRA.md](docs/VALIDATION_SALSA_SPECTRA.md).

<details>
<summary>Architecture and benchmarks</summary>

<br>

A Rust engine (`cgs-core`) does the ray casting, Voigt profiles and ionization. `cgs-server` serves it over HTTP. A TypeScript and WebGL2 interface runs in the browser or in the Tauri desktop app. See [ARCHITECTURE.md](ARCHITECTURE.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/diagrams/architecture.svg">
  <img src="assets/diagrams/architecture-light.svg" alt="Architecture in four columns: what you use (desktop app, browser, command line, Python and MCP), cgs-server, cgs-core, and data" width="100%">
</picture>

Physics verification benchmarks and timings: [paper/benchmark_summary.md](paper/benchmark_summary.md). `make bench` reproduces the local ray-cast and voxelizer timings.

</details>

## Documentation

- [Guide](docs/GUIDE.md): workflows and shortcuts
- [API](docs/API.md): HTTP, WebSocket, CLI, SDK and MCP reference
- [Use of data](USEOFDATA.md): simulation DOIs, CLOUDY provenance and limits
- [Troubleshooting](docs/TROUBLESHOOTING.md): macOS Gatekeeper, HDF5, WebGL2 and ports
- [Contributing](CONTRIBUTING.md): developer workflow and repository rules

## Support

Help, Report a Problem and Help, Send Feedback open a pre-filled GitHub issue in your browser. Help, Copy Diagnostics copies the same details as text. Nothing is sent until you press Submit on GitHub. See [Reporting problems](docs/TROUBLESHOOTING.md#reporting-a-problem-or-sending-feedback).

## Citation

Singh et al. (in prep.)

## License

MIT. See [LICENSE](LICENSE). Bundled third-party software, fonts, and binaries keep their own licenses: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Simulation data and tables keep their own terms: [USEOFDATA.md](USEOFDATA.md).
