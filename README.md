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
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/hero-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/hero-still-light.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp" type="image/webp">
  <source srcset="docs/readme/hero-light.webp" type="image/webp">
  <img src="docs/readme/hero-still-light.jpg" alt="Animation: the 3D view of TNG50 subhalo 488530 turns, a sightline is drawn through the halo and its end is moved, and the H I, Si III, C IV and N V spectra beside it change each time" width="100%">
</picture>

<p align="center"><sub>TNG50 subhalo 488530. Draw a sightline, move its end, and the spectra are computed again from the simulation's gas cells.</sub></p>

> [!NOTE]
> The pictures and numbers here are from v0.9.5, and the [installers](#install) of that release have everything shown. They are not signed, so macOS and Windows warn you before the first start. The clips are screen recordings at real speed, made after the halo data had downloaded. The first sightline through a halo takes longer.

## What you can do

### See each ion in 3D

Turn the halo and switch between gas, temperature, metallicity, velocity and twelve ions. Add starlight and, where the object has it, dust. The same view can show 12 emission lines, from H&alpha; to Fe XXV.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/ions-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/ions-still-light.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/ions-dark.webp" type="image/webp">
  <source srcset="docs/readme/ions-light.webp" type="image/webp">
  <img src="docs/readme/ions-still-light.jpg" alt="Animation: the 3D view of TNG50 subhalo 488530 turns while the field changes from hydrogen to H I, C IV, O VI and O VII" width="100%">
</picture>

<p align="center"><sub>H I stays in clumps near the disk. O VI and O VII fill the halo. The 3D ion views use an older ion model, so take numbers from spectra or from maps of the gas cells.</sub></p>

### Pick a line and fit it

A new sightline shows sixteen lines, from H I 1216 to Fe XVII 15.01. The precomputed ones show twelve. Set the resolving power and the S/N per resolution element. Lines that HST/COS cannot reach at the object's redshift are dimmed.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/fit-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/fit-still-light.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/fit-dark.webp" type="image/webp">
  <source srcset="docs/readme/fit-light.webp" type="image/webp">
  <img src="docs/readme/fit-still-light.jpg" alt="Animation: C IV 1548 and 1550 are chosen in the line picker, C IV 1548 is opened, and a Voigt fit finds two components with their velocity, width and column density" width="100%">
</picture>

<p align="center"><sub>C IV on a sightline at 86 kpc, at S/N 25. The fit finds two components with a total log N of 14.00. The gas on the sightline has 13.96.</sub></p>

The fit window exports LaTeX, CSV, FITS, ASCII and PNG.

On a sightline through gas cells the line picker can generate 272 of the 320 lines in its cited list. A fit that cannot measure a column gives a lower limit instead. A tabulated HST/COS line spread function is included for G130M/1291 and G160M/1611 at lifetime position 4. Outside their wavelength range the profile is a Gaussian.

### Map the gas cells

The desktop app and the server can draw a map straight from the hosted gas cells of an object, up to 4096 px on a side. The note under the map gives the cell size and warns when the pixels are finer than the cells.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/map-dark.jpg">
  <img src="docs/readme/map-light.jpg" alt="2D map of the gas column density in the disk of TNG50 subhalo 488530, drawn from the hosted gas cells. A note under the map gives the cell size and the pixel size" width="100%">
</picture>

<p align="center"><sub>The disk of TNG50 subhalo 488530. 2048 px, 80 kpc wide.</sub></p>

Choose a column, a weighted mean, a slice, a maximum or a minimum, with fast or exact deposition. Save the map as PNG, FITS or NPY. PNG and FITS files carry the map settings. See [docs/MAPS_API.md](docs/MAPS_API.md).

### Measure a region

Draw a circle, an annulus, a box or a polygon on a map and read its statistics. Regions load and save as DS9 files. In v0.9.5 the statistics work on maps of up to 256 px. Larger maps return an error instead.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/region-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/region-still-light.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/region-dark.webp" type="image/webp">
  <source srcset="docs/readme/region-light.webp" type="image/webp">
  <img src="docs/readme/region-still-light.jpg" alt="Animation: a circle is drawn on the disk in a gas map and moved to two places in the halo, and the statistics and histogram beside the map change each time" width="100%">
</picture>

<p align="center"><sub>One circle on the disk, then at two places in the halo. 256 px map of TNG50 subhalo 488530.</sub></p>

### Open your own snapshot

HDF5 snapshots from GIZMO, AREPO, Gadget-4 and SWIFT runs are read directly, from one file or many. FITS cubes and NPZ files open too. Enzo, RAMSES and Tipsy outputs open through [yt](https://yt-project.org) and arrive without stars.

HDF5 files need Python 3 with `numpy` and `h5py`. In the open dialog, a file with more than 5 million gas cells is thinned to 1 million by default. Maps keep the total mass but lose detail, so set the cell budget to Unlimited before you measure. Without thinning, a file that does not fit in memory is refused, with the number of cells that fits. A file that can only be thinned in blocks is not rescaled, and the map says so.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/local-open-dark.jpg">
  <img src="docs/readme/local-open-light.jpg" alt="Open dialog after inspecting a local FIRE-2 snapshot: the code name, redshift, box size, particle counts, field names, and a notice that Auto loads at most one million of the 15.13 million gas cells" width="100%">
</picture>

<p align="center"><sub>The public FIRE-2 m11d snapshot after Inspect, before it is loaded.</sub></p>

A local snapshot with star particles can also be mapped by stellar mass, age, metallicity or i-band luminosity.

### Run a survey from one file

One TOML file names the objects, the sightlines, the ions and the mock observation. `cgs survey run` casts every sightline on hosted gas cells and fits Voigt components to every ion. It writes tables, spectra, covering fractions, a methods paragraph and a provenance record. Run the same command again to continue an interrupted survey. See [docs/BATCH_SURVEY.md](docs/BATCH_SURVEY.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/survey-dark.png">
  <img src="docs/readme/survey-light.png" alt="Terminal: cgs survey run on the example file casts 24 sightlines, lists the output files and prints the H I and C IV covering fractions at six impact parameters" width="100%">
</picture>

<p align="center"><sub>The example survey, <code>examples/survey_cgm_hosted.toml</code>: 24 sightlines through one hosted halo.</sub></p>

### Use other astronomy codes

The Labs menu holds 46 toolkits built around community codes. With the six managed Python environments installed, 23 ran the original package by default and one more ran it when asked. Their windows show the package's own numbers, and mark the few that stay built-in at the number itself. The other 22 stayed on HaloSight's built-in version. Each result names the code that ran and the parts it did not compute. The full table is in [docs/TOOLKIT_ENGINE_STATUS.md](docs/TOOLKIT_ENGINE_STATUS.md), measured on 2026-12-24.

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

<p align="center"><sub>Hydrogen column density. The ISM tile is a GIZMO patch from Wibking &amp; Krumholz (2023), CC BY 4.0.</sub></p>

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
- IGM boxes have no hosted cells, so no maps from gas cells. In the web atlas a new sightline through one runs on a 3D grid.
- Where no gas cells are hosted, the app does not move a sightline, and says so. The web atlas marks any stand-in as not simulation data.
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

- **Linux.** The packages are not signed. They need glibc 2.35 and WebKitGTK 4.1. On an older system use the [Apptainer image](docs/DEPLOYMENT.md).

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
