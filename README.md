<p align="center">
  <img src="docs/media/halosight-icon.png" alt="HaloSight icon" width="96" height="96">
</p>

<h1 align="center">HaloSight</h1>

<p align="center">
  <strong>See and measure the gas around galaxies.</strong><br>
  Open a simulation, fly through its gas, dust and stars, and read the absorption spectrum along any sightline.
</p>

<p align="center">
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/check-runs/tanmay-starslab/halosight/main?nameFilter=Rust%20Test%20%26%20Clippy&label=rust&style=flat" alt="Rust tests and clippy"></a>
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/check-runs/tanmay-starslab/halosight/main?nameFilter=Python%20Bridge%20%26%20Client%20Tests&label=python&style=flat" alt="Python tests"></a>
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/check-runs/tanmay-starslab/halosight/main?nameFilter=Vite%20TypeScript%20Build&label=ui&style=flat" alt="UI build and tests"></a>
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/check-runs/tanmay-starslab/halosight/main?nameFilter=Tauri%20Desktop%20Check%20%26%20Tests&label=desktop&style=flat" alt="Desktop check and tests"></a>
  <a href="https://github.com/tanmay-starslab/halosight/actions/workflows/ruff.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/tanmay-starslab/halosight/ruff.yml?branch=main&label=ruff&style=flat" alt="Ruff lint"></a>
  <a href="https://github.com/tanmay-starslab/halosight/releases/latest"><img src="https://img.shields.io/github/v/release/tanmay-starslab/halosight?style=flat" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/tanmay-starslab/halosight?style=flat" alt="License"></a>
</p>

<p align="center">
  <a href="https://github.com/tanmay-starslab/halosight/releases/latest"><b>Download</b></a>&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/GUIDE.md"><b>Guide</b></a>&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://galaxies.tanmaysingh.uk"><b>Web atlas</b></a>
</p>

<table>
<tr>
<td width="50%" align="center">
<picture>
  <source srcset="docs/readme/hero-volume-orbit.webp" type="image/webp">
  <img src="docs/readme/hero-volume-orbit-poster.jpg" alt="HaloSight 3D View: orbiting FIRE-2 halo m12f in temperature-shells volume render mode" width="100%">
</picture>
<p align="center"><sub>FIRE-2 m12f, 3D orbit. Temperature-shells volume render around the stellar and dust disk.</sub></p>
</td>
<td width="50%" align="center">
<picture>
  <source srcset="docs/readme/hero-gas-orbit.webp" type="image/webp">
  <img src="docs/readme/hero-gas-orbit-poster.jpg" alt="HaloSight 3D View: orbiting FIRE-2 halo m12f, hydrogen column density with resolved g, r, i stars and dust" width="100%">
</picture>
<p align="center"><sub>FIRE-2 m12f, 3D orbit. Hydrogen column density with resolved stars and dust.</sub></p>
</td>
</tr>
</table>

<p align="center"><em>Under active development. Feedback and pull requests are welcome.</em></p>

---

## What it does

<table>
<tr>
<td width="40%" valign="top">

### Spectra along any sightline

Cast a ray through the halo and every ion updates at once, from H I to O VII, with a mock HST/COS line spread function and noise.

</td>
<td width="60%">
<picture>
  <source srcset="docs/readme/spectra.webp" type="image/webp">
  <img src="docs/readme/spectra.jpg" alt="Spectra tab on one FIRE-2 m12f sightline: hovering the twelve absorption panels, then switching from the grid to the stacked velocity view" width="100%">
</picture>
</td>
</tr>
<tr>
<td width="60%">
<picture>
  <source srcset="docs/readme/ionzoom.webp" type="image/webp">
  <img src="docs/readme/ionzoom.jpg" alt="Ion Zoom on C IV 1548: Voigt components, residuals and component table" width="100%">
</picture>
</td>
<td width="40%" valign="top">

### Fit and inspect one line

Ion Zoom shows the Voigt components, residuals, W<sub>r</sub>, &Delta;v<sub>90</sub> and AOD column, and exports to LaTeX, CSV and FITS.

</td>
</tr>
<tr>
<td width="40%" valign="top">

### Maps linked to the sightline

Project gas fields along XY, XZ or YZ. The active sightline is drawn on the map and stays in sync with the 3D view.

</td>
<td width="60%">
<picture>
  <source srcset="docs/readme/maps.webp" type="image/webp">
  <img src="docs/readme/maps.jpg" alt="2D Maps of m12f: O VI and H I column density projections with the sightline overlaid, switching between the XY and XZ axes" width="100%">
</picture>
</td>
</tr>
<tr>
<td width="60%">
<picture>
  <source srcset="docs/readme/regions.webp" type="image/webp">
  <img src="docs/readme/regions.jpg" alt="Drawing a circular region on the H I map with region statistics and histogram" width="100%">
</picture>
</td>
<td width="40%" valign="top">

### Regions and photometry

Draw circles, boxes, annuli or polygons for region statistics, cursor profiles and DS9 region files.

</td>
</tr>
<tr>
<td width="40%" valign="top">

### Galaxies, clusters and the cosmic web

The same view opens FIRE-2 and TNG50 halos, TNG-Cluster halos and TNG100 cosmic-web boxes.

</td>
<td width="60%">
<img src="docs/readme/scales.jpg" alt="3D renders: FIRE-2 m12f edge-on, TNG50 subhalo 488530 with a sightline, a TNG-Cluster halo, and a TNG100 cosmic-web box" width="100%">
</td>
</tr>
</table>

## Screenshots

<table>
<tr>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/spectra-grid-dark.jpg">
  <img src="docs/readme/spectra-grid-light.jpg" alt="Spectra grid: twelve CGM transitions along one TNG50 sightline with Voigt fits" width="100%">
</picture>
<p align="center"><sub>One sightline through TNG50 subhalo 488530, mock COS line spread function at S/N 25</sub></p>
</td>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/ion-zoom-dark.jpg">
  <img src="docs/readme/ion-zoom-light.jpg" alt="Ion Zoom on a saturated C IV 1548 absorber with eight Voigt components" width="100%">
</picture>
<p align="center"><sub>Saturated C IV 1548 absorber, eight Voigt components</sub></p>
</td>
</tr>
</table>

## Also in the box

- Open your own snapshots: IllustrisTNG/AREPO, FIRE-2/GIZMO, SWIFT/EAGLE, SIMBA, RAMSES, Enzo, Tipsy, multi-file HDF5 and FITS cubes
- Ionization from CLOUDY tables, spectra from native gas cells along the ray
- Render Studio for publication figures: camera presets, stars, slices and PDF or PNG export
- Remote compute over SSH and Slurm
- `cgs` command line, a 113-method Python SDK and a 56-tool MCP server for scripting and agents
- FITS, CSV, LaTeX and VOTable export, plus SAMP and TAP
- Explorer mode for teaching and outreach

## Install

**Desktop.** Download the installer for your system from the [latest release](https://github.com/tanmay-starslab/halosight/releases/latest): `.dmg` for macOS (Apple silicon or Intel), `.msi` or `-setup.exe` for Windows, `.AppImage`, `.deb` or `.rpm` for Linux.

> [!NOTE]
> macOS builds are not notarized yet. After moving HaloSight to Applications, run `xattr -cr /Applications/HaloSight.app` once.

**From source.** Needs stable Rust and Node.js 22, as in CI. Python 3 with `numpy` and `h5py` is optional, for native HDF5 snapshots.

```bash
git clone https://github.com/tanmay-starslab/halosight.git
cd halosight
make setup   # build the UI and release binaries
make dev     # serve on http://127.0.0.1:8790
```

`make check` runs clippy, the Rust tests and the UI tests. The [Guide](docs/GUIDE.md) covers the workflow and keyboard shortcuts, and [docs/API.md](docs/API.md) the HTTP API, CLI and SDK.

## Physics scope

- Ionization uses CLOUDY c17.03 (FG11 UVB) or CLOUDY c23.01 (FG20 UVB) equilibrium tables (collisional plus photoionization) under a uniform metagalactic background with self-shielding. Non-equilibrium and local radiation fields are not modelled.
- Emission maps assume optically thin gas. Resonant scattering such as Ly&alpha; is not applied.
- Gaussian splats are used for 3D and 2D rendering only. Spectra always sample the native simulation cells.
- Synthetic presets are labelled `demo-*` and kept apart from simulation data.

<details>
<summary>Architecture and benchmarks</summary>

<br>

A pure-Rust engine (`cgs-core`) does the ray casting, Voigt profiles and ionization, `cgs-server` serves it over HTTP, and a TypeScript and WebGL2 interface runs in the browser or the Tauri desktop app. See [ARCHITECTURE.md](ARCHITECTURE.md).

<img src="assets/diagrams/architecture.svg" alt="HaloSight architecture" width="900">

Physics verification benchmarks and timings: [paper/benchmark_summary.md](paper/benchmark_summary.md) and [paper/paper.md](paper/paper.md). `make bench` reproduces the local ray-cast and voxelizer timings.

</details>

## Documentation

| | |
| :--- | :--- |
| [Guide](docs/GUIDE.md) | Workflows and shortcuts |
| [API](docs/API.md) | HTTP, WebSocket, CLI, SDK and MCP reference |
| [Use of data](USEOFDATA.md) | Simulation DOIs, CLOUDY provenance and limits |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | macOS Gatekeeper, HDF5, WebGL2 and ports |
| [Contributing](CONTRIBUTING.md) | Developer workflow and repository rules |

## Support

Help, Report a Problem and Help, Send Feedback open a pre-filled GitHub issue in your browser. Help, Copy Diagnostics copies the same details as text. Nothing is sent until you press Submit on GitHub. See [Reporting problems](docs/TROUBLESHOOTING.md#reporting-a-problem-or-sending-feedback).

## Citation

If HaloSight helps your research, please cite it with [CITATION.cff](CITATION.cff), together with the simulations and CLOUDY tables listed in [USEOFDATA.md](USEOFDATA.md).

```bibtex
@software{Singh2026HaloSight,
  author       = {Singh, Tanmay},
  title        = {{HaloSight: An Interactive Multi-Scale 3D Observatory and Synthetic Spectroscopy Workbench for Cosmological Hydrodynamic Simulations}},
  year         = {2026},
  version      = {0.9.0},
  institution  = {School of Earth and Space Exploration, Arizona State University},
  url          = {https://github.com/tanmay-starslab/halosight},
  license      = {MIT}
}
```

## License

MIT. See [LICENSE](LICENSE). Bundled third-party software, fonts, and binaries keep their own licenses: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Simulation data and tables keep their own terms: [USEOFDATA.md](USEOFDATA.md).
