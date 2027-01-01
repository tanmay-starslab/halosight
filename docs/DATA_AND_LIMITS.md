# Data and limits

What the catalog holds, how the numbers are made, and where not to trust them. For the terms of each simulation see [USEOFDATA.md](../USEOFDATA.md). For the ion model and its tests see [IONS_AND_LINES.md](IONS_AND_LINES.md).

## Scales and data

The catalog has 945 hosted objects in 37 datasets. They stream from Hugging Face when you open them.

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
- [data/dataset_registry.json](../data/dataset_registry.json) records what each hosted dataset has and what it lacks. [ADDING_A_DATASET.md](ADDING_A_DATASET.md) explains the checks.
- Simulation data keep their own terms. See [USEOFDATA.md](../USEOFDATA.md).

## Physics and limits

- Ionization uses CLOUDY c23.01 (FG20 UVB, the default) or CLOUDY c17.03 (FG11 UVB) equilibrium tables, with collisional ionization and photoionization, under a uniform metagalactic background with self-shielding. Non-equilibrium and local radiation fields are not modeled.
- Dense star-forming gas is treated as cold gas where the simulation gives it a pressure instead of a real temperature. 22 Auriga runs and the CAMELS-GZ28 objects are not corrected, and the app says so.
- Some 3D ion views and some precomputed sightlines use older ion models without that correction, and the app says so. Use new sightlines and maps from gas cells for numbers. See [IONS_AND_LINES.md](IONS_AND_LINES.md).
- Emission maps assume optically thin gas. Resonant scattering such as Ly&alpha; is not applied. Light from star-forming regions is not modeled.
- Sightlines through particle codes (FIRE-2, SIMBA, STARFORGE, Gadget, SWIFT, EAGLE) integrate the smoothing kernel. In grid data (RAMSES, Enzo, FLASH, Athena++, TIGRESS, SILCC) they follow each cell's own box. In moving-mesh data, and in the five volumes from The Well, each step takes the nearest gas cell. See [SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md).
- Line widths are thermal: 0 km/s of turbulent broadening is added by default, because a simulation does not predict motions below its own resolution. Set `b_turb_kms` to add some. See [LINE_WIDTHS.md](LINE_WIDTHS.md).
- Hosted data hold gas cells only. There are no hosted star or dark matter particles. Stars in the 3D view come from 3D grids.
- Gaussian splats are used for rendering only.
- The four `demo-*` presets are analytic models, not simulations.
- On matched TNG50-1 cells and with the CLOUDY c17.03 (FG11) table, the C IV, O VI and Mg II column densities of three sightlines agree with the published SALSA spectra to within 0.049 dex. See [VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md).

## Spectra and fits

- A new sightline shows sixteen lines, from H I 1216 to Fe XVII 15.01. The precomputed ones show twelve.
- On a sightline through gas cells the line picker can generate 272 of the 320 lines in its cited list.
- When a fit cannot measure a column, it gives a lower limit instead.
- Lines that HST/COS cannot reach at the object's redshift are dimmed.
- The fit window exports LaTeX, CSV, FITS, ASCII and PNG.
- The tabulated HST/COS line spread function is included for G130M/1291 and G160M/1611 at lifetime position 4. Outside their wavelength range the profile is Gaussian.

## Maps and regions

- A map can be a column, a weighted mean, a slice, a maximum or a minimum, with fast or exact deposition, up to 4096 px on a side. Save it as PNG, FITS or NPY. PNG and FITS files carry the map settings. In v0.9.5 saving a 4096 px map as FITS can fail. See [MAPS_API.md](MAPS_API.md).
- The note under a map gives the cell size, and warns when the pixels are finer than the cells.
- Regions load and save as DS9 files. In v0.9.5 the statistics work on maps of up to 256 px, and on larger maps they return an error. Later versions work at every map size.

## Local files

- HDF5 snapshots from GIZMO, AREPO, Gadget-4 and SWIFT runs are read directly, from one file or many. FITS cubes and NPZ files open too. Enzo, RAMSES and Tipsy outputs open through [yt](https://yt-project.org) and arrive without stars.
- HDF5 files need Python 3 with `numpy` and `h5py`. The installers do not bring them. A file with more than 5 million gas cells is thinned to 1 million by default. Maps then keep the total mass but lose detail, so set the cell budget to Unlimited before you measure. A file that does not fit in memory is refused. A file that can only be thinned in blocks is not rescaled, and the map says so.
- A local snapshot with star particles can also be mapped by stellar mass, age, metallicity or i-band luminosity.

## Other astronomy codes

The Labs menu holds 46 toolkits built around community codes. With the six managed Python environments installed, 23 ran the original package by default and one more ran it when asked. Their windows show the package's own numbers, and mark the few that stay built-in at the number itself. The other 22 stayed on HaloSight's built-in version. Each result names the code that ran and the parts it did not compute. The full table is in [TOOLKIT_ENGINE_STATUS.md](TOOLKIT_ENGINE_STATUS.md), measured on 2026-12-24 with v0.9.4.
