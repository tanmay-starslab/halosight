---
license: cc-by-4.0
pretty_name: FIRE-2 galactic gas patches, HaloSight derived products
tags:
- astrophysics
- interstellar-medium
- simulation
- galaxies
size_categories:
- n<1K
---

# FIRE-2 galactic gas patches: HaloSight derived products (`tanmay-starslab/ism-fire2-web-0`)

7 cubes of native gas cells cut from galaxies of the public FIRE-2 cosmological zoom-in simulations at z = 0, in the cell-bundle format of [HaloSight](https://github.com/tanmay-starslab/halosight), an open-source viewer for simulations. They feed the ISM tab of the app.

This is not a FIRE data release and it holds no original snapshot file. The simulations were designed and run by the FIRE collaboration (Feedback in Realistic Environments); all scientific credit for them is theirs. If you use these files, cite the papers below, not HaloSight alone.

**Removal.** These files are removed on request. Open a discussion in the Community tab of this dataset or an issue at https://github.com/tanmay-starslab/halosight/issues.

## Source

- Data: FIRE-2 public data release, <https://flathub.flatironinstitute.org/fire>, files at <https://users.flatironinstitute.org/~mgrudic/fire2_public_release/> (directory `core/`). Read 2026-12-22.
- Wetzel, A. R., Hopkins, P. F., Kim, J.-h., et al. (2016), ApJL 827, L23, doi:10.3847/2041-8205/827/2/L23
- Hopkins, P. F., Wetzel, A., Kereš, D., et al. (2018), MNRAS 480, 800, doi:10.1093/mnras/sty1690
- Wetzel, A., Hayward, C. C., Sanderson, R. E., et al. (2023), ApJS 265, 44, doi:10.3847/1538-4365/acb99a
- Wetzel, A., Samuel, J., Gandhi, P. J., et al. (2025), arXiv:2508.06608
- Hopkins, P. F. (2015), MNRAS 450, 53, doi:10.1093/mnras/stv195
- Hopkins, P. F., Chan, T. K., Garrison-Kimmel, S., et al. (2020), MNRAS 492, 3465, doi:10.1093/mnras/stz3321
- Garrison-Kimmel, S., Wetzel, A., Bullock, J. S., et al. (2017), MNRAS 471, 1709, doi:10.1093/mnras/stx1710
- Chan, T. K., Kereš, D., Wetzel, A., et al. (2018), MNRAS 478, 906, doi:10.1093/mnras/sty1153

## Data terms, as found

`README.txt` of the release (<https://users.flatironinstitute.org/~mgrudic/fire2_public_release/README.txt>):

> We release FIRE-2 data under the Creative Commons BY 4.0 license.

The same file requests this citation:

> "We use the publicly-available FIRE-2 cosmological zoom-in simulations (Wetzel et al. 2023, 2025) from the Feedback in Realistic Environments (FIRE) project, generated using the Gizmo code (Hopkins 2015) and the FIRE-2 physics model (Hopkins et al. 2018)."

and the article that introduced each simulation.

The snapshot files themselves carry a `ReadMe` header attribute that does not agree with the README. It is quoted here so that nobody is misled:

- in the source files of `fire2_m12i_solar_circle`, `fire2_m12i_centre`, `fire2_m12f_solar_circle`, `fire2_m12m_solar_circle`:

  > This snapshot is part of the Feedback in Realistic Environments (FIRE) project -- Use, modification, or distribution only permitted with approval of the PI and the FIRE team -- No warranty, use at your own risk -- compactify_hdf5 (c) RF 2018

- in the source files of `fire2_m12i_mhd_solar_circle`, `fire2_m12i_cr_solar_circle`:

  > This is a snapshot of FIREbox (PI: Feldmann) -- FIREbox is part of the Feedback in Realistic Environments (FIRE) project -- Use, modification, or distribution only permitted with approval of the PI and the core FIRE team -- No warranty, use at your own risk -- We acknowledge PRACE for awarding us access to MareNostrum at BSC (Barcelona)

- in the source files of `fire2_m11b_centre`:

  > This snapshot is part of the Feedback in Realistic Environments (FIRE) project -- Use, modification, or distribution only permitted with approval of the PI and the FIRE team -- No warranty, use at your own risk -- compactify_hdf5 (c) Robert Feldmann 2020

Changes made: 7 cubic patches of native gas cells cut from z = 0 snapshots, moved and rotated to the disc frame of the galaxy, mean patch velocity subtracted, converted from code units to CGS1 v4 (kpc, n_H, K, km/s, Msun, microgauss), temperature computed from the stored internal energy, individual element abundances, stars, dark matter and cosmic-ray energy not ingested, gzip u8 preview cubes added.

## Objects

| object | run | physics | patch | gas cells | gas mass | median cell mass | median kernel radius |
|---|---|---|---|---:|---:|---:|---:|
| `fire2_m12i_solar_circle` | `m12i_res7100` (Milky Way-mass galaxy) | hydrodynamics | 6 kpc cube, 8 kpc from the centre in the disc plane | 123,082 | 1.21e+09 Msun | 8,808 Msun | 94 pc |
| `fire2_m12i_mhd_solar_circle` | `mhd/m12i_res7100` (Milky Way-mass galaxy) | MHD+ | 6 kpc cube, 8 kpc from the centre in the disc plane | 135,273 | 1.49e+09 Msun | 10,502 Msun | 77 pc |
| `fire2_m12i_cr_solar_circle` | `cosmic_ray/m12i_res7100` (Milky Way-mass galaxy) | MHD+ with cosmic rays | 6 kpc cube, 8 kpc from the centre in the disc plane | 57,706 | 5.02e+08 Msun | 8,041 Msun | 173 pc |
| `fire2_m12i_centre` | `m12i_res7100` (Milky Way-mass galaxy) | hydrodynamics | 6 kpc cube on the galaxy centre | 133,235 | 1.69e+09 Msun | 12,138 Msun | 69 pc |
| `fire2_m12f_solar_circle` | `m12f_res7100` (Milky Way-mass galaxy) | hydrodynamics | 6 kpc cube, 8 kpc from the centre in the disc plane | 72,529 | 7.52e+08 Msun | 9,378 Msun | 104 pc |
| `fire2_m12m_solar_circle` | `m12m_res7100` (Milky Way-mass galaxy) | hydrodynamics | 6 kpc cube, 8 kpc from the centre in the disc plane | 107,766 | 1.2e+09 Msun | 10,224 Msun | 91 pc |
| `fire2_m11b_centre` | `m11b_res2100` (dwarf galaxy) | hydrodynamics | 8 kpc cube on the galaxy centre | 74,238 | 1.58e+08 Msun | 2,122 Msun | 208 pc |

The patches were placed by rule, on the longest principal axis of the young stars, not picked by eye. In the bundle x points away from the galaxy centre, y along rotation and z along the spin axis.

## Files

Per object: `gas.cgs1` (CGS1 v4, little-endian float32 columns), `manifest.json` (provenance, units, caveats), `viz/manifest_v2.json` (`tng50-viz/2`), `viz/gas/L0` and `viz/gas/L1` (128^3 gzip preview cubes; L1 is the inner quarter of the box) and `viz/luts/luts.json`.

| file | bytes | sha256 |
|---|---:|---|
| `fire2_m12i_solar_circle/gas.cgs1` | 6,400,512 | `e1bddb3c7f5f592e08ad37d0f238b0dfb9da2ea8fc39ac6601091f66aed773df` |
| `fire2_m12i_solar_circle/manifest.json` | 9,727 | `146c28c8bc9a4cfb349458758b657c102b787e05886cc97822943e2596a35f51` |
| `fire2_m12i_mhd_solar_circle/gas.cgs1` | 8,657,720 | `f80503185fa56222d55198d884e196569dc364dd33bb647bd36467c459c4cd90` |
| `fire2_m12i_mhd_solar_circle/manifest.json` | 10,381 | `ac5e80c159ec89b2e05668074c87d0a721deb078c9da3dfc522fd3ca9eba7325` |
| `fire2_m12i_cr_solar_circle/gas.cgs1` | 3,693,432 | `46d7383f82777ca9812de322da539a67c25aa8df9ed05fa427d64c49681460b1` |
| `fire2_m12i_cr_solar_circle/manifest.json` | 10,603 | `4522180544f8f1d4bf1a4c997fbc41e0aac60762ba8e21f82f91093d510c4dd8` |
| `fire2_m12i_centre/gas.cgs1` | 6,928,468 | `ada0a91e6fdbe12f2921d9f640c6610edf2b69aee3ff202cda533863096b778b` |
| `fire2_m12i_centre/manifest.json` | 9,619 | `576f6c0775278b44adda1996d282cbdff91281c726cfaf67d54fbf068f98d1b5` |
| `fire2_m12f_solar_circle/gas.cgs1` | 3,771,756 | `52dfa99a1f4c3660b6a6366fc8efddce573ca61dd10b1c800c0bc4f6ab9a9043` |
| `fire2_m12f_solar_circle/manifest.json` | 9,726 | `98e7aa59b047eb84e60a12e2f3aecef1a93fd61c9a44c3e1fb19d058f43db8c9` |
| `fire2_m12m_solar_circle/gas.cgs1` | 5,604,080 | `0e3fc17d6953ea5b492bb405a73332f133b4f22179f9c780f54cd787e68e46e3` |
| `fire2_m12m_solar_circle/manifest.json` | 10,904 | `b85ad6b91ea30ad6d3ada0afb04fdc97efb5ddc45768807c366a892f5898c160` |
| `fire2_m11b_centre/gas.cgs1` | 3,860,624 | `8fdd128a06141a513853d5396120366b60073c25bf757dcbcce57c014872413f` |
| `fire2_m11b_centre/manifest.json` | 8,648 | `e331258dcec11f42227bbba73fe7c7c41055df6bb9ab6b2bdc6e3a13a6e0e64b` |

Upstream files they were made from (not hosted here), below `core/`:

| upstream file | bytes | sha256 |
|---|---:|---|
| `m12i_res7100/output/snapdir_600/snapshot_600.0.hdf5` | 1,922,403,918 | `c463ef3c50295035ffa352d34db88340059ea1453c6cc8962fb45b58cc9e75f9` |
| `m12i_res7100/output/snapdir_600/snapshot_600.1.hdf5` | 1,948,731,351 | `de390377e01968f395e5fae6fd7b1be664b0329ea6244cba298d52a1357cad2c` |
| `m12i_res7100/output/snapdir_600/snapshot_600.2.hdf5` | 1,935,001,740 | `2078e0a66016c1f73da93eb9b25dafdf71725fad1bda5212c3816ad747d7e4c0` |
| `m12i_res7100/output/snapdir_600/snapshot_600.3.hdf5` | 1,918,573,250 | `13551513b81d7547c1512c170c30f299910389b66a10e40093d4dda267208467` |
| `mhd/m12i_res7100/output/snapdir_600/snapshot_600.0.hdf5` | 2,805,509,159 | `df4860161fc8f448553282abbaa14cb8ee893035f8e538277cd785737fe0d6e5` |
| `mhd/m12i_res7100/output/snapdir_600/snapshot_600.1.hdf5` | 2,628,271,379 | `05e4b9eaf4807b509b86c9c9d2cce3624191c5c53ff0a8bc3582e4bc4d707d3d` |
| `mhd/m12i_res7100/output/snapdir_600/snapshot_600.2.hdf5` | 2,242,793,929 | `a13468d8040b734e43178e43c204ec92ecf862911c4fb52ec336a906202b7cd6` |
| `mhd/m12i_res7100/output/snapdir_600/snapshot_600.3.hdf5` | 2,270,936,307 | `acad948daa98e5fbf90b7b3c5a16670447a320f3e5a2cdf4db3ca77aecdddb4e` |
| `cosmic_ray/m12i_res7100/output/snapdir_600/snapshot_600.0.hdf5` | 2,854,894,644 | `20773297e80ee0a89ee9f470d2cce4cc7f7aac1f436174518b2f939fc8f24d31` |
| `cosmic_ray/m12i_res7100/output/snapdir_600/snapshot_600.1.hdf5` | 2,717,409,763 | `1044c9d015a15df11920f0a34ba4fbffda4d5003e24a1a16c126239a1236a342` |
| `cosmic_ray/m12i_res7100/output/snapdir_600/snapshot_600.2.hdf5` | 2,651,309,474 | `b78cf8a75c779b1b7145231fe937b8e1740800263c4bc137d2b25c77be3cda64` |
| `cosmic_ray/m12i_res7100/output/snapdir_600/snapshot_600.3.hdf5` | 2,633,169,724 | `a3b24d3131ee8e7b2f327de58a542ccdef3205234410cd93e889083940114727` |
| `m12f_res7100/output/snapdir_600/snapshot_600.0.hdf5` | 2,132,747,007 | `d3ec5e9af84dba7d3682856977e1ff135393d151cb47c010fd344fbd705476a9` |
| `m12f_res7100/output/snapdir_600/snapshot_600.1.hdf5` | 2,460,753,960 | `094efd2e0f4daaa04a21c44930074893bbb0c038665cc280bfc2ff75b8dd8f70` |
| `m12f_res7100/output/snapdir_600/snapshot_600.2.hdf5` | 2,602,953,780 | `2e4742edfc781d8eb87e118964309481d614bb6d2a5196fc0d6c19469c024bbb` |
| `m12f_res7100/output/snapdir_600/snapshot_600.3.hdf5` | 2,489,309,981 | `4a29043f9bc4c0e67244edd77f3a8d79092541dbf3126273b50e573b87b71fe0` |
| `m12m_res7100/output/snapdir_600/snapshot_600.0.hdf5` | 1,872,140,500 | `7aa93cba725148b887e3421650748162932fd4a1038f0154925e99bdd25300d5` |
| `m12m_res7100/output/snapdir_600/snapshot_600.1.hdf5` | 2,184,513,613 | `61419278a18c85d906ffd801aa8a542dbb57fdac6e6b33e836a5272b595b62f3` |
| `m12m_res7100/output/snapdir_600/snapshot_600.2.hdf5` | 2,091,325,066 | `032b9387a36191c0b4a996eacc839d6f312bbadd2beb6e698cb235a5fb7d948a` |
| `m12m_res7100/output/snapdir_600/snapshot_600.3.hdf5` | 2,102,453,066 | `c4af20f6220b7d0681382c9ce94a4d47a7d5fccd63670f4439dcb8c8148df6d0` |
| `m12m_res7100/output/snapdir_600/snapshot_600.4.hdf5` | 2,219,523,839 | `34e314d6e0a00a9f05c555cbcc2e5eba5324f9e8dee65f2b1b66c012e12ba3b6` |
| `m12m_res7100/output/snapdir_600/snapshot_600.5.hdf5` | 2,245,250,229 | `a079c782126c738a80414627e9af29d35580e4390ee053b079e2a94c057ef473` |
| `m12m_res7100/output/snapdir_600/snapshot_600.6.hdf5` | 2,322,135,600 | `3387ff0ab64c0eff35fc2c4d76f49d153b63387a8c55d32cbb7103f0a4fcf271` |
| `m12m_res7100/output/snapdir_600/snapshot_600.7.hdf5` | 2,217,783,941 | `6abe59f21c69c62d89cecbd95f6b8c963e10860c5b8ebf8cc2dd9a74db529b81` |
| `m11b_res2100/output/snapshot_600.hdf5` | 3,255,030,207 | `6010cabf01e0dbd7cb0bc78cfdd14190ced02c8d5c2d11832134b8254b36d8ff` |

## Conversion

Script `scripts/convert_fire2_ism.py` of the HaloSight repository (branch `data/ism-fire2-converter`, commit `0d85bff1c04ce149de195adfbb0c4b8d18f4e720`).

| CGS1 column | from the snapshot |
|---|---|
| `x_kpc, y_kpc, z_kpc` | Coordinates * a / h minus the galaxy centre found from the stars, rotated to the disc frame, minus the patch centre |
| `vx_kms, vy_kms, vz_kms` | Velocities * sqrt(a) minus the mean velocity of the stars within 8 kpc, rotated, minus the patch's mass-weighted mean velocity |
| `mass_msun` | Masses * 1e10 / h |
| `nh_cm3` | Density * 1e10 h^2 / a^3 Msun kpc^-3 * X_H / m_p, X_H = 1 - Metallicity[:,0] - Metallicity[:,1] per cell |
| `temp_k` | (gamma - 1) InternalEnergy mu m_p / k_B, gamma = 5/3, mu = (1 + 4 y) / (1 + y + ElectronAbundance), y = Y / (4 (1 - Y)), Y = Metallicity[:,1] (GIZMO user guide) |
| `z_zsun` | Metallicity[:,0] / 0.0127 |
| `hsml_kpc` | SmoothingLength * a / h (radius of compact support) |
| `x_hi` | NeutralHydrogenAbundance (fraction of hydrogen that is neutral), floored at 1e-20 |
| `ne_cm3` | ElectronAbundance * nh_cm3 |
| `bx_ug, by_ug, bz_ug` | MagneticField [gauss] rotated to the disc frame, * 1e6 |

Magnetic field columns exist only for the MHD runs. The galaxy centre, velocity and disc axes are computed from the star particles with the method described in Wetzel et al. (2023); they agree with the release's `host_coordinates.hdf5` except for `mhd/m12i_res7100`, where that file does not point at the galaxy at z = 0.

## Caveats

- gas only: star and dark-matter particles are not carried
- x_hi counts all neutral hydrogen, atomic and molecular: the release stores no molecular fraction, so H I columns through dense gas are upper limits
- temperature is computed from the stored internal energy with an atomic or ionised mean molecular weight; in molecular gas the true value would be higher by up to about a factor of two
- ion fractions other than H I are computed by HaloSight from n_H, T and Z, not taken from the run
- cosmic-ray energy (CosmicRayEnergy) is part of the run but not of the bundle
- each object is read as a non-periodic volume; the patch's mean velocity is subtracted (value in `manifest.json`)
- the preview cubes are a cubic-spline scatter of the cells onto 128^3 voxels, 8-bit; they are for display, the cells are the data
- **HaloSight sightlines through these objects currently read high.** The server uses the density of the nearest cell along the ray; averaged over the box that is 1.13 to 2.35 times the true mean density for these clustered cells. Column maps are built from the cell masses and are not affected

## Checks made on these files before upload

| object | mass vs raw | cell volume vs raw | worst percentile difference | L1 vs L0 inner mass | sightline through the centre (server / kernel integral) | 2048 px map mass |
|---|---:|---:|---:|---:|---|---:|
| `fire2_m12i_solar_circle` | -8.5e-12 | 3.0e-10 | 4.2e-08 | 1.0013 | N_H = 3.566e+22 cm^-2 (2.22) | -1.88e-07 |
| `fire2_m12i_mhd_solar_circle` | 6.3e-11 | 8.1e-10 | 5.3e-08 | 1.0009 | N_H = 5.572e+22 cm^-2 (1.67) | -1.09e-06 |
| `fire2_m12i_cr_solar_circle` | -8.9e-11 | -4.7e-10 | 3.9e-08 | 0.9941 | N_H = 5.321e+21 cm^-2 (1.66) | -1.99e-08 |
| `fire2_m12i_centre` | -1.6e-10 | 9.6e-10 | 5.0e-08 | 0.9981 | N_H = 1.414e+23 cm^-2 (2.68) | -1.18e-06 |
| `fire2_m12f_solar_circle` | -2.1e-10 | -7.7e-10 | 5.2e-08 | 1.0001 | N_H = 2.830e+22 cm^-2 (2.05) | -8.71e-07 |
| `fire2_m12m_solar_circle` | 9.1e-11 | 9.6e-10 | 4.5e-08 | 1.0018 | N_H = 4.754e+22 cm^-2 (3.48) | -6.21e-07 |
| `fire2_m11b_centre` | -1.6e-10 | -1.4e-09 | 5.5e-08 | 0.9996 | N_H = 3.517e+21 cm^-2 (1.16) | -1.56e-06 |

Columns 2 to 4 are relative differences against the raw snapshot files, reselected and converted independently of the converter. The last two come from a HaloSight server reading `gas.cgs1`: a sightline along x, and the mass of a 2048 px column map (1.25 box widths) against the bundle mass, after undoing the server's fixed hydrogen mass fraction of 0.76.

## Contact

HaloSight: https://github.com/tanmay-starslab/halosight/issues. FIRE project: https://fire.northwestern.edu.
