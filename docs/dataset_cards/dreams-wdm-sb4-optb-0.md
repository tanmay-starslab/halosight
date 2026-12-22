---
license: other
license_name: upstream-simulation-terms
license_link: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source
pretty_name: DREAMS WDM SB4 Milky Way zoom-ins, HaloSight derived products (shard 0)
---

# DREAMS WDM SB4 Milky Way zoom-ins: HaloSight derived products, shard 0 (`tanmay-starslab/dreams-wdm-sb4-optb-0`)

Derived products made from the z = 0 snapshots of the DREAMS project's Milky Way-mass zoom-in simulations with warm dark matter (WDM)
(IllustrisTNG galaxy-formation model, Arepo). They are hosted for [HaloSight](https://github.com/tanmay-starslab/halosight), an
open-source viewer for cosmological simulations. This is not a DREAMS data release and it holds no original snapshot or
catalogue file. The simulations were designed and run by the DREAMS collaboration; all scientific credit for them is theirs.

**Removal.** These files are removed on request. Open a discussion in the Community tab of this dataset or an issue at
https://github.com/tanmay-starslab/halosight/issues.

## What is here

This shard covers boxes 0 to 255 of the suite and holds 8 galaxies (one target halo per zoom-in box).
Of the 1024 boxes of the suite, 1023 were processed; box_0257 has no circumgalactic gas and is excluded, and 17 boxes are held back because their run parameters match no row of the published parameter table.

Per galaxy, in `box_NNNN/`:

| file | content |
|---|---|
| `spectra_bundle.tar.zst` | 672 sightlines through the halo in 12 transitions (H I, Mg II, Si II, C II, Si III, C III, Si IV, C IV, N V, O VI, Ne VIII, O VII): spectra, column densities, Voigt components, ray geometry. Ray casting on the Voronoi mesh with THOR; ion fractions from CLOUDY with the Faucher-Giguere (2011) background; Voigt profiles in double precision |
| `volume.cgspack` | gas cubes in the galaxy's disc frame, half-width 2 R200c: n_H, T, Z, n(H I), n(C IV), n(O VI) and stellar mass density at 256^3, plus those and n(Mg II), \|B\| at 64^3. Cells are assigned to the voxel that holds their centre (no smoothing), so the 256^3 cubes are sparse away from the galaxy |
| `splats.cgssplt` | **one record per gas cell and per star particle** within max(2.5 R200c, 420 kpc) of the halo centre: position in the disc frame, size, mass, temperature (gas), metallicity, and an orientation and elongation set from the velocity. At most 1.5 million records per galaxy (a random subsample with rescaled masses above that). No dark matter |
| `galaxy.json` | halo and galaxy properties from the FOF/Subfind catalogue, the frame, and `dreams_parameters`: the varied parameters of the box, matched to the DREAMS parameter table through the Arepo parameters stored in the box's own files |
| `DONE.optb` | sizes and SHA-256 of the four files above, and the checks they passed |

Hosted layout for the HaloSight CGM tab, in `dreams_wdm_sb4_box_NNNN/` (5 galaxies so far): `catalog.json`, `components.json`, `galaxy.json` and `s/*.bin` are the members of `spectra_bundle.tar.zst`, byte for byte; `viz/manifest_v2.json` and `viz/gas/L0/*.u8.gz` are the six 256^3 cubes of `volume.cgspack` with the same values, re-ordered and gzip-compressed. One zoom level only, no stellar light cubes and no gas-cell bundle (`gas.cgs1`): those need the original snapshots.

`galaxy.json` and the `library/*.json` files inside the spectra bundle contain absolute paths of the computing cluster where the
products were made. They point to nothing public.

## Data terms

These are derived products. HaloSight's MIT licence covers its code only; the data keep whatever terms the DREAMS project sets.
The DREAMS documentation (https://dreams-project.readthedocs.io, pages Data access, Publications, General description, Team and
Contact, read 2026-12-21) states no licence and no terms of use or redistribution. Its Data access page says, in full:

> If you are interested in working with data from the DREAMS project please fill out this form (https://forms.gle/2DuvTQk7mMyqinqCA).
> Data can be accessed via:
> - Globus (https://app.globus.org/file-manager?origin_id=fa06ab4e-3fb5-436e-b535-99b4995553ad&origin_path=%2F).

Anyone who wants DREAMS simulation data should ask the DREAMS project through that form. Contact address given by the project: dreams.project.ai@gmail.com

## Credit and citation

DREAMS (DaRk mattEr and Astrophysics with Machine learning and Simulations) team: https://dreams-project.readthedocs.io/en/latest/team.html

If you use these products, cite the DREAMS papers:

- Rose et al. (2025), "Introducing the DREAMS Project: DaRk mattEr and Astrophysics with Machine Learning and Simulations", ApJ 982, 68, DOI: [10.3847/1538-4357/adb8e5](https://doi.org/10.3847/1538-4357/adb8e5)
- Rose et al. (2026), "The DREAMS Project: Disentangling the Impact of Halo-to-halo Variance and Baryonic Feedback on Milky Way Satellite Galaxies", ApJ 1006, 244, DOI: [10.3847/1538-4357/ae82f8](https://doi.org/10.3847/1538-4357/ae82f8)
- Garcia et al. (2026), "The DREAMS Project: Disentangling the Impact of Halo-to-halo Variance and Baryonic Feedback on Milky Way Dark Matter Density Profiles", ApJ 1002, 8, DOI: [10.3847/1538-4357/ae5938](https://doi.org/10.3847/1538-4357/ae5938)
- Lilie et al. (2026), "The DREAMS Project: Disentangling the Impact of Halo-to-Halo Variance and Baryonic Feedback on Milky Way Dark Matter Speed Distributions", ApJ 1002, 168, DOI: [10.3847/1538-4357/ae5c9b](https://doi.org/10.3847/1538-4357/ae5c9b)
- Rose et al. (2023), "Inferring warm dark matter masses with deep learning", MNRAS 527, 739, DOI: [10.1093/mnras/stad3260](https://doi.org/10.1093/mnras/stad3260)
- Lin et al. (2024), "Can We Constrain Warm Dark Matter Masses with Individual Galaxies?", ApJ 970, 170, DOI: [10.3847/1538-4357/ad54b6](https://doi.org/10.3847/1538-4357/ad54b6)

The first paper introduces the project. SB4 and SB5 are the directory names of the suites in the DREAMS Globus collection; which
paper defines each suite was not checked. Ask the DREAMS team which papers to cite for a given suite.

Software: HaloSight, https://github.com/tanmay-starslab/halosight (MIT, code only).
