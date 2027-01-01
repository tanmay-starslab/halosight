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
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/readme/hero-phone-dark.webp" type="image/webp">
  <source media="(max-width: 600px)" srcset="docs/readme/hero-phone-light.webp" type="image/webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp" type="image/webp">
  <source srcset="docs/readme/hero-light.webp" type="image/webp">
  <img src="docs/readme/hero-still-light.jpg" alt="Animation: two clicks draw a sightline past the disk of TNG50 subhalo 488530 in 3D, the H I, Si III, C IV and N V spectra beside it are computed again, and the halo turns with the sightline in it" width="100%">
</picture>

<p align="center"><sub>Click two points, and the spectra between them are computed from the simulation's gas cells. TNG50 subhalo 488530.</sub></p>

> [!NOTE]
> The clips show the source just after [v0.9.5](#install). In v0.9.5 the hint above **Generate this ray**, the names of data sources and the fade between 3D fields differ, region statistics fail on maps larger than 256 px, and saving a 4096 px map as FITS can fail. Clips run at real speed with the data already downloaded. A first sightline takes longer.

## What you can do

### See the gas in 3D

Switch between gas, temperature, metallicity, velocity, 12 ions and 12 emission lines. Add starlight, and dust where the object has it.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/cluster-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/cluster-still-light.jpg">
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/readme/cluster-phone-dark.webp" type="image/webp">
  <source media="(max-width: 600px)" srcset="docs/readme/cluster-phone-light.webp" type="image/webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/cluster-dark.webp" type="image/webp">
  <source srcset="docs/readme/cluster-light.webp" type="image/webp">
  <img src="docs/readme/cluster-still-light.jpg" alt="Animation: the 3D view of a TNG-Cluster cluster changes from hydrogen to temperature, metallicity and O VII, then the cluster turns" width="100%">
</picture>

<p align="center"><sub>Hydrogen, temperature, metallicity and O VII in TNG-Cluster halo 14258311. The O VII here comes from an older ion model. Do not take columns from it.</sub></p>

### Pick a line and fit it

A new sightline shows sixteen lines, from H I 1216 to Fe XVII 15.01, and the line picker can generate 272 of the 320 lines in its cited list. Set the resolving power and the S/N per resolution element. When a fit cannot measure a column, it gives a lower limit instead.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/fit-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/fit-still-light.jpg">
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/readme/fit-phone-dark.webp" type="image/webp">
  <source media="(max-width: 600px)" srcset="docs/readme/fit-phone-light.webp" type="image/webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/fit-dark.webp" type="image/webp">
  <source srcset="docs/readme/fit-light.webp" type="image/webp">
  <img src="docs/readme/fit-still-light.jpg" alt="Animation: C IV 1548 and 1550 are chosen in the line picker, C IV 1548 is opened, and a Voigt fit finds two components with their velocity, width and column density" width="100%">
</picture>

<p align="center"><sub>C IV at 86 kpc, S/N 25. The fit finds two components with a total log N of 14.00. The gas on the sightline has 13.96.</sub></p>

### Map the gas and measure a region

Map the gas cells at up to 4096 px on a side, and save PNG, FITS or NPY files. Measure circles, annuli, boxes and polygons, and keep them as DS9 files. A note warns when the pixels are finer than the cells.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/readme/region-still-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/region-still-light.jpg">
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/readme/region-phone-dark.webp" type="image/webp">
  <source media="(max-width: 600px)" srcset="docs/readme/region-phone-light.webp" type="image/webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/region-dark.webp" type="image/webp">
  <source srcset="docs/readme/region-light.webp" type="image/webp">
  <img src="docs/readme/region-still-light.jpg" alt="Animation: a circle is drawn on a bubble in a gas map of an ISM patch, then moved to a dense cloud and to a second bubble, and the statistics and histogram change each time" width="100%">
</picture>

<p align="center"><sub>A bubble, a dense cloud and a second bubble in a 4 kpc ISM patch, 256 px. Data from Wibking &amp; Krumholz (2023), CC BY 4.0.</sub></p>

### Open your own snapshot

HaloSight reads HDF5 snapshots from GIZMO, AREPO, Gadget-4 and SWIFT, and FITS and NPZ files. HDF5 files need Python 3 with `numpy` and `h5py`, which the installers do not bring. Enzo, RAMSES and Tipsy open through [yt](https://yt-project.org), without stars. Files with more than 5 million gas cells are thinned to 1 million by default. Choose the Unlimited cell budget before you measure on a map.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/local-open-dark.jpg">
  <img src="docs/readme/local-open-light.jpg" alt="Open dialog after inspecting a local FIRE-2 snapshot: the code name, redshift, box size, particle counts, field names, and a notice that Auto loads at most one million of the 15.13 million gas cells" width="100%">
</picture>

<p align="center"><sub>The public FIRE-2 m11d snapshot after Inspect, before loading.</sub></p>

### Run a survey, or use other codes

- `cgs survey run` casts, fits and tabulates many sightlines from one file. The installers do not contain `cgs`, so [build from source](#install). See [docs/BATCH_SURVEY.md](docs/BATCH_SURVEY.md).
- The Labs menu has 46 toolkits built around community codes such as lenstronomy. With their Python environments installed, [24 of them ran the original package](docs/TOOLKIT_ENGINE_STATUS.md) in v0.9.4. The others use HaloSight's own version. Each result names the code that ran.
- Scripts and agents can use the 114-method Python SDK and the 56-tool MCP server.

## Scales and data

945 objects from published simulations stream from Hugging Face when you open them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/scales-dark.jpg">
  <img src="docs/readme/scales-light.jpg" alt="Four 3D views of hydrogen column density: an ISM patch with a 500 pc scale bar, the TNG50 halo 488530, a TNG-Cluster cluster, and a SIMBA-100 cosmic web box" width="100%">
</picture>

<p align="center"><sub>Hydrogen column density at four scales.</sub></p>

| Scale | Objects | New sightlines and maps from gas cells |
| :--- | :--- | :--- |
| ISM | 38 volumes | Yes |
| CGM | 519 halos | To about 400 kpc from the center. Not for the 12 DREAMS halos |
| ICM | 382 clusters | To about 400 kpc, the central part of a large cluster |
| IGM | 6 boxes | No |

Sightlines through gas cells need the desktop app or the server. [Data and limits](docs/DATA_AND_LIMITS.md) lists the simulations. Their data keep their own terms: [USEOFDATA.md](USEOFDATA.md).

## Before you trust a number

- **Take numbers from new sightlines and from maps of the gas cells.** Some 3D ion views and some precomputed sightlines use older ion models; the app says so.
- Ions are in equilibrium under a uniform background (CLOUDY c23.01, FG20) with self-shielding. Nearby stars and AGN are not modeled.
- Dense star-forming gas is treated as cold gas. 22 Auriga runs and the CAMELS-GZ28 objects are not corrected, and the app says so.
- Lines have thermal widths: 0 km/s of turbulent broadening is added by default.
- Emission maps assume optically thin gas.
- The four `demo-*` presets are analytic models, not simulations.
- On the same TNG50-1 cells and with an older table (CLOUDY c17.03, FG11), the C IV, O VI and Mg II columns of three sightlines agree with the published SALSA spectra to within 0.049 dex.

[Data and limits](docs/DATA_AND_LIMITS.md) has the full list.

## Install

Download the file for your system from the [latest release](https://github.com/tanmay-starslab/halosight/releases/latest). The app tells you about new versions but does not install them. To look around without installing, open the [web atlas](https://galaxies.tanmaysingh.uk).

| File | First start |
| :--- | :--- |
| macOS, Apple silicon or Intel: `.dmg` | Not notarized. macOS calls it damaged until you move it to Applications and run the command below once |
| Windows, x86&#8209;64: `.msi` or `.exe` | Not signed. Windows may warn you |
| Linux, x86&#8209;64: `.AppImage`, `.deb` or `.rpm` | Not signed. Needs glibc 2.35 and WebKitGTK 4.1, or the [Apptainer image](docs/DEPLOYMENT.md) |

```bash
xattr -cr /Applications/HaloSight.app   # macOS only
```

To build from source you need Rust 1.100.1 and Node.js 22.

```bash
git clone https://github.com/tanmay-starslab/halosight.git
cd halosight
make setup   # build the UI and release binaries
make dev     # serve on http://127.0.0.1:8790
```

<details>
<summary>Architecture</summary>

<br>

A Rust engine (`cgs-core`) does the ray casting, Voigt profiles and ionization. `cgs-server` serves it over HTTP. The TypeScript and WebGL2 interface runs in the browser or in the desktop app. See [ARCHITECTURE.md](ARCHITECTURE.md) and the [benchmarks](paper/benchmark_summary.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/diagrams/architecture.svg">
  <img src="assets/diagrams/architecture-light.svg" alt="Architecture in four columns: what you use (desktop app, browser, command line, Python and MCP), cgs-server, cgs-core, and data" width="100%">
</picture>

</details>

## Documentation and help

[Guide](docs/GUIDE.md), [API](docs/API.md), [command line](docs/CLI_COOKBOOK.md), [troubleshooting](docs/TROUBLESHOOTING.md), [contributing](CONTRIBUTING.md) and [all documents](docs/README.md).

To report a problem, use the Help menu. Nothing is sent until you submit the GitHub issue it opens.

## Citation

The paper is Singh et al. (in prep.). Until it is out, cite the release:

```bibtex
@software{halosight,
  author  = {Singh, Tanmay},
  title   = {{HaloSight: An Interactive Multi-Scale 3D Observatory and Synthetic Spectroscopy Workbench for Cosmological Hydrodynamic Simulations}},
  year    = {2026},
  version = {0.9.5},
  url     = {https://github.com/tanmay-starslab/halosight/releases/tag/v0.9.5}
}
```

Cite the simulations and the ion tables as well: [USEOFDATA.md](USEOFDATA.md).

## License

MIT, see [LICENSE](LICENSE). Bundled software and fonts keep their own licenses: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
