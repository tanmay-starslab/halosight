---
license: other
license_name: starforge-data-terms
license_link: https://users.flatironinstitute.org/~mgrudic/starforge_data/README.md
pretty_name: STARFORGE star-forming cloud snapshots, HaloSight derived products
tags:
- astrophysics
- interstellar-medium
- simulation
- star-formation
size_categories:
- n<1K
---

# STARFORGE star-forming cloud snapshots: HaloSight derived products (`tanmay-starslab/ism-starforge-web-0`)

Gas cells of 7 snapshots of the STARFORGE simulations of star-forming giant molecular clouds, converted to the cell-bundle format of [HaloSight](https://github.com/tanmay-starslab/halosight), an open-source viewer for simulations. They feed the ISM tab of the app: 3D previews, sightlines and maps are computed from these cells.

This is not a STARFORGE data release and it holds no original snapshot file. The simulations were designed and run by the STARFORGE collaboration; all scientific credit for them is theirs. If you use these files, cite the STARFORGE papers below, not HaloSight alone.

**Removal.** These files are removed on request. Open a discussion in the Community tab of this dataset or an issue at https://github.com/tanmay-starslab/halosight/issues.

## Source

- Data: STARFORGE simulation data served by the Flatiron Institute, <https://users.flatironinstitute.org/~mgrudic/starforge_data/> (directory `STARFORGE_RT/STARFORGE_v1.2/`), also offered through the STARFORGE@CCA Globus collection. Documentation: <https://starforge-tools.readthedocs.io/en/latest/>. Read 2026-12-22.
- Grudić, M. Y., Guszejnov, D., Hopkins, P. F., Offner, S. S. R., & Faucher-Giguère, C.-A. (2021), "STARFORGE: Towards a comprehensive numerical model of star cluster formation and feedback", MNRAS 506, 2199, [doi:10.1093/mnras/stab1347](https://doi.org/10.1093/mnras/stab1347).
- Guszejnov, D., Grudić, M. Y., Offner, S. S. R., et al. (2022), "Effects of the environment and feedback physics on the initial mass function of stars in the STARFORGE simulations", MNRAS 515, 4929, [doi:10.1093/mnras/stac2060](https://doi.org/10.1093/mnras/stac2060).
- Code: GIZMO with the MFM mesh-free Lagrangian MHD method and the STARFORGE physics modules: radiation MHD, self-gravity, sink particles for individual stars, protostellar jets, stellar winds, radiation in five bands and supernovae (Grudić et al. 2021).

## Data terms

These are derived products. HaloSight's MIT licence covers its code only; the data keep whatever terms the STARFORGE collaboration sets. **No licence and no redistribution terms are stated upstream.** What the source says, in its own words:

- `README.md` at the top of the data directory (<https://users.flatironinstitute.org/~mgrudic/starforge_data/README.md>):

  > These data are freely available for use by the astrophysics community; please just remember to cite the suggested papers if you use these for your own work.

- Documentation page "Available Simulations" (<https://starforge-tools.readthedocs.io/en/latest/simulations.html>):

  > If you use these simulations, please cite Grudić et al. 2021 and Guszejnov et al. 2022. Runs with setup TURBSPHERE (Driving), TURBSPHERE (No Driving), TURBSPHERE Initial Stirring should also cite Lane et al. 2022.

- The project page <https://starforge.space/data.html> carries the notice "© The STARFORGE Collaboration".

All objects here come from code version 1.2. The same page says that newer versions "should be considered more physically realistic" all else being equal, that the v1.3 runs "have not yet been used in a peer-reviewed publication", and "for projects where a realistic IMF is important, use v1.2".

## Objects

Each object is the whole simulation box of one snapshot: every gas cell, never resampled.

| object | run (STARFORGE v1.2) | snapshot | time | box | gas cells | gas mass | stars in the run at that time |
|---|---|---:|---:|---:|---:|---:|---|
| `starforge_m2e4_r10_s0600` | `M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42` (`output`) | 600 | 1.48 Myr | 100.00 pc | 2,473,410 | 24,741 Msun | 0 sink particles, 0 Msun (not included) |
| `starforge_m2e4_r10_s2570` | `M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42` (`output`) | 2570 | 6.34 Myr | 100.00 pc | 2,371,269 | 23,949 Msun | 515 sink particles, 793 Msun (not included) |
| `starforge_m2e4_r10_s4570` | `M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42` (`output`) | 4570 | 11.28 Myr | 100.00 pc | 2,260,947 | 23,172 Msun | 875 sink particles, 1,570 Msun (not included) |
| `starforge_m2e4_r10_z0p01_s1580` | `M2e4_R10_Z0.01_S0_A2_B0.1_I1_Res126_n2_sol0.5_1` (`output`) | 1580 | 3.90 Myr | 100.00 pc | 2,450,166 | 24,565 Msun | 44 sink particles, 176 Msun (not included) |
| `starforge_m2e4_r1_isrf1e4_s1200` | `M2e4_R1_Z1_S0_A2_B0.1_I10000_Res126_n2_sol0.5_42` (`output`) | 1200 | 0.67 Myr | 10.00 pc | 2,378,379 | 22,360 Msun | 626 sink particles, 2,382 Msun (not included) |
| `starforge_m2e3_r3_s2060` | `M2e3_R3_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_1` (`output`) | 2060 | 2.64 Myr | 30.00 pc | 2,350,982 | 2,376 Msun | 96 sink particles, 98 Msun (not included) |
| `starforge_collision_m2e4_r10_s0221` | `M2e4_R10_S0_T1_B0.1_Res126_n2_sol0.5_42_collision_1.5_0_1_x` (`output_v1.2`) | 221 | 5.46 Myr | 100.00 pc | 4,077,393 | 41,490 Msun | 2047 sink particles, 3,278 Msun (not included) |

What the runs are, from the run table of the release (`simulations.csv`):

- `starforge_m2e4_r10_s0600`: setup "Sphere", cloud mass 20000 Msun, radius 10 pc, metallicity 1 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: turbulent cloud before the first sink particle forms.
- `starforge_m2e4_r10_s2570`: setup "Sphere", cloud mass 20000 Msun, radius 10 pc, metallicity 1 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: half of the run's peak stellar mass has formed (global_statistics.fits of the run).
- `starforge_m2e4_r10_s4570`: setup "Sphere", cloud mass 20000 Msun, radius 10 pc, metallicity 1 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: 99 per cent of the run's peak stellar mass has formed (global_statistics.fits of the run).
- `starforge_m2e4_r10_z0p01_s1580`: setup "Sphere", cloud mass 20000 Msun, radius 10 pc, metallicity 0.01 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: half of the run's peak stellar mass has formed (global_statistics.fits of the run).
- `starforge_m2e4_r1_isrf1e4_s1200`: setup "Sphere", cloud mass 20000 Msun, radius 1 pc, metallicity 1 solar, interstellar radiation field 10000 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: 61 per cent of the run's peak stellar mass has formed, measured on the snapshot (the run table row used to pick it said half) (global_statistics.fits of the run).
- `starforge_m2e3_r3_s2060`: setup "Sphere", cloud mass 2000 Msun, radius 3 pc, metallicity 1 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.001 Msun cells (run table of the release). Snapshot chosen: half of the run's peak stellar mass has formed (global_statistics.fits of the run).
- `starforge_collision_m2e4_r10_s0221`: setup "Collision", cloud mass 20000 Msun, radius 10 pc, metallicity 1 solar, interstellar radiation field 1 x solar neighbourhood, virial parameter 2, mass-to-flux ratio 1.3, 0.01 Msun cells (run table of the release). Snapshot chosen: half of the run's peak stellar mass has formed (global_statistics.fits of the run).

The release documentation does not explain the suffix `collision_1.5_0_1_x` of the collision run; nothing is claimed here about its collision velocity or geometry.

## Files

Per object directory: `gas.cgs1` (CGS1 v4 cell bundle, little-endian float32 columns), `manifest.json` (provenance, units, caveats), `viz/manifest_v2.json` (schema `tng50-viz/2`), `viz/gas/L0/*.u8.gz` and `viz/gas/L1/*.u8.gz` (128^3 preview cubes of n_H, T, v_x, v_y, v_z and |B|; L0 is the whole box, L1 its inner quarter), `viz/luts/luts.json` (colour tables).

| file | bytes | sha256 |
|---|---:|---|
| `starforge_m2e4_r10_s0600/gas.cgs1` | 158,298,488 | `6cdcf188a8a18af3e1a55f03296308dcee2f1611d7e48e5cf6d6ecd3767752ac` |
| `starforge_m2e4_r10_s0600/manifest.json` | 7,701 | `279e8a2ccec1bc34939ac374e3e4a3edc46e08e93e07a39017c08ecbb472d932` |
| `starforge_m2e4_r10_s0600/viz/manifest_v2.json` | 19,506 | `d421f1f1e803dd7823fa5b178391da3cc9b01a3517e5701d822597fba5bfa94e` |
| `starforge_m2e4_r10_s2570/gas.cgs1` | 151,761,464 | `057d978b2f6e70aebf684ed71ee1e58487678823cce147222c8e8cae4ce4b20f` |
| `starforge_m2e4_r10_s2570/manifest.json` | 7,717 | `d8fddc33f6ac15c7a2e8814e8ab34c80ba54367a53756492e4a3a3ca470ecbb1` |
| `starforge_m2e4_r10_s2570/viz/manifest_v2.json` | 19,547 | `9fabcda2c0dc9da917da0197b4bde6cfd8da2d8c97c582264890563bc161c97e` |
| `starforge_m2e4_r10_s4570/gas.cgs1` | 144,700,856 | `2b7c58d077b65c4a02f5c951a4607e86e8a3c7b4bc5e9bce9f7b095d5e5d73bf` |
| `starforge_m2e4_r10_s4570/manifest.json` | 7,723 | `ca0573599a019c2319f541fa6fab4714e7acb8eec83bd9da52342cabd661ed98` |
| `starforge_m2e4_r10_s4570/viz/manifest_v2.json` | 19,547 | `d4ba1bb1d29e771afb33df5e003ee272dfc9b731b40fe1b9ea8bec5d300f5fda` |
| `starforge_m2e4_r10_z0p01_s1580/gas.cgs1` | 156,810,872 | `8515f140f95896186f125306764679f15a840d8b0a008734cd2888cc23e0dab4` |
| `starforge_m2e4_r10_z0p01_s1580/manifest.json` | 7,749 | `8b8d07d7cdf7796c8610da03ccbf950b8687546c7bdfb08fa04b5b71446e2945` |
| `starforge_m2e4_r10_z0p01_s1580/viz/manifest_v2.json` | 19,555 | `b65cd37ce40b9cd2ceb4be4fcf77eafefec08cb2ef89625b96ddd188ad328a64` |
| `starforge_m2e4_r1_isrf1e4_s1200/gas.cgs1` | 152,216,504 | `92fb47f7ead921314023981b237dbbd9c9f8ee7ce9d9e68d2500c2e8626d5486` |
| `starforge_m2e4_r1_isrf1e4_s1200/manifest.json` | 7,852 | `93f7b7d9a76364e8fe714e437df24e65071618e547128e1c22e72b049e4518fd` |
| `starforge_m2e4_r1_isrf1e4_s1200/viz/manifest_v2.json` | 19,542 | `35e64ad28ce501aa45e0efc276db97617539a44ea54b0a42020b4ae2c6ed1741` |
| `starforge_m2e3_r3_s2060/gas.cgs1` | 150,463,096 | `d9b5aed41c747fb546204f9221790174abff7dfffbec04648fdd4a15a51bbeb9` |
| `starforge_m2e3_r3_s2060/manifest.json` | 7,710 | `6d56b765a169a1b0693e9c888e7fd27f90f01a3a6fed25aa47d877d31454959a` |
| `starforge_m2e3_r3_s2060/viz/manifest_v2.json` | 19,492 | `0431e88a38954268e85eb61fa425062b0f35842c0f0b4a62cc133f733424c04a` |
| `starforge_collision_m2e4_r10_s0221/gas.cgs1` | 260,953,400 | `b55352fa7f6c7ea896c1cd425f52c7c6f32e7648a30d646a07c30149d36af536` |
| `starforge_collision_m2e4_r10_s0221/manifest.json` | 7,863 | `7437a0b78b6d50c3d09bceaa8ce7c5484258194e1393247d9245e499ccf742a2` |
| `starforge_collision_m2e4_r10_s0221/viz/manifest_v2.json` | 19,580 | `a7d8675aac4d310dcd3b2cf601ba65025ff75892048acf34bed0fe339a35fd4c` |

Upstream files they were made from (not hosted here):

| object | upstream file below `STARFORGE_RT/` | bytes | sha256 |
|---|---|---:|---|
| `starforge_m2e4_r10_s0600` | `STARFORGE_v1.2/M2e4_R10/M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42/output/snapshot_600.hdf5` | 321,540,428 | `b50ff7780f1da66d37bdb5f4333327e0707172a540a2fa059f8648f0935854a2` |
| `starforge_m2e4_r10_s2570` | `STARFORGE_v1.2/M2e4_R10/M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42/output/snapshot_2570.hdf5` | 348,429,919 | `e9938c0411520a3d39eb9a4e6573cbacb08de67ef7ddbd212ba61ca486f7bd79` |
| `starforge_m2e4_r10_s4570` | `STARFORGE_v1.2/M2e4_R10/M2e4_R10_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_42/output/snapshot_4570.hdf5` | 345,585,825 | `8f472e63274e034d88de166b17e894e76698000a9e37a21cf9fd8bef1484080b` |
| `starforge_m2e4_r10_z0p01_s1580` | `STARFORGE_v1.2/M2e4_R10/M2e4_R10_Z0.01_S0_A2_B0.1_I1_Res126_n2_sol0.5_1/output/snapshot_1580.hdf5` | 360,112,941 | `b5b54b592ce2fc5a451c7c91593b20910249448adcd72f3c740afb3402a56950` |
| `starforge_m2e4_r1_isrf1e4_s1200` | `STARFORGE_v1.2/M2e4_R1/M2e4_R1_Z1_S0_A2_B0.1_I10000_Res126_n2_sol0.5_42/output/snapshot_1200.hdf5` | 361,273,035 | `b710f5239617a12c95faa2e71fae5af8d4d1bc4bab78763985bf0c6e75c50631` |
| `starforge_m2e3_r3_s2060` | `STARFORGE_v1.2/M2e3_R3/M2e3_R3_Z1_S0_A2_B0.1_I1_Res126_n2_sol0.5_1/output/snapshot_2060.hdf5` | 346,973,490 | `1678702bd075572c38c94716b11f8146f328972fc1c76a49728dcdf3f7da26db` |
| `starforge_collision_m2e4_r10_s0221` | `STARFORGE_v1.2/collision/M2e4_R10_S0_T1_B0.1_Res126_n2_sol0.5_42_collision_1.5_0_1_x/output_v1.2/snapshot_221.hdf5` | 597,836,425 | `40b0445ccb583de572b04d7c4896bca1927a79555f5b02f5f991b392cfb72855` |

## Conversion

Script `scripts/convert_starforge_ism.py` of the HaloSight repository (branch `data/ism-starforge-converter`, commit `6005387e74d346b75a741124ce3e9ccadb79a77a`); each `manifest.json` records the command, the script hash and the hash of the run's `params.txt`.

| CGS1 column | from the snapshot |
|---|---|
| `x_kpc, y_kpc, z_kpc` | Coordinates minus the cutout centre, code length -> kpc |
| `vx_kms, vy_kms, vz_kms` | Velocities, code velocity -> km/s, box frame, nothing subtracted |
| `mass_msun` | Masses, code mass -> Msun |
| `nh_cm3` | Density * X_H / m_p, X_H = 1 - Metallicity[:,0] - Metallicity[:,1] per cell |
| `temp_k` | Temperature as stored ('Temperature in K'); not recomputed from InternalEnergy |
| `z_zsun` | Metallicity[:,0] / Solar_Abundances_Adopted[0] |
| `hsml_kpc` | SmoothingLength ('Radius of the kernel function in code length') |
| `x_hi` | NeutralHydrogenAbundance * (1 - MolecularMassFraction): atomic H per H nucleus, floored at 1e-20 so that a fully molecular or fully ionised cell keeps its value |
| `ne_cm3` | ElectronAbundance * nh_cm3 ('Number of free electrons per H nucleon') |
| `bx_ug, by_ug, bz_ug` | MagneticField * UnitMagneticField_in_gauss (params.txt) * 1e6 |
| `dropped` | Dust_Temperature, HII, IRBand_Radiation_Temperature, InternalEnergy, ParticleChildIDsNumber, ParticleIDGenerationNumber, ParticleIDs, PhotonEnergy, PhotonFluxDensity, Potential, Pressure, SoundSpeed, StarFormationRate; PartType5 sink (star) particles |

Cells whose `x_hi` sits at the floor (fully molecular or fully ionised to float32 precision): `starforge_m2e4_r10_s0600` 0, `starforge_m2e4_r10_s2570` 13, `starforge_m2e4_r10_s4570` 13, `starforge_m2e4_r10_z0p01_s1580` 0, `starforge_m2e4_r1_isrf1e4_s1200` 287,284, `starforge_m2e3_r3_s2060` 299, `starforge_collision_m2e4_r10_s0221` 555.

Units are the snapshot header's: length 3.08568e+18 cm, mass 1.989e+33 g, velocity 100 cm/s; the magnetic field unit is `UnitMagneticField_in_gauss` = 10000 of the run's `params.txt` (tesla). Field meanings are those of the documentation page "Snapshot data fields".

## Caveats

- each object is read as a non-periodic volume
- gas only: sink (star) particles, radiation fields and dust temperature are not carried
- x_hi is atomic hydrogen; molecular hydrogen is counted as neither H I nor ionised
- ion fractions other than H I are computed by HaloSight from n_H, T and Z, not taken from the run
- hydrogen mass fraction follows the run's abundances (mass-weighted 0.7155 here), not 0.76
- length and mass units are the snapshot header values (3.08568e+18 cm, 1.989e+33 g), close to but not exactly the IAU parsec and nominal solar mass
- the preview cubes are a cubic-spline scatter of the cells onto 128^3 voxels (kernel radius at least two voxels), 8-bit; they are for display, the cells are the data
- code version 1.2 (the release README dates v1.2 to roughly 2023); later STARFORGE versions change physics and parameters, see the version history in the release documentation

## Checks made on these files before upload

| object | mass vs raw | cell volume vs raw | worst percentile difference | L1 vs L0 inner mass | sightline through the box centre | 2048 px map mass |
|---|---:|---:|---:|---:|---|---:|
| `starforge_m2e4_r10_s0600` | 2.8e-08 | 2.8e-08 | 4.9e-08 | 1.0009 | HTTP 200, N_H = 1.035e+22 cm^-2 | -1.90e-09 |
| `starforge_m2e4_r10_s2570` | 2.5e-08 | 2.8e-08 | 5.0e-08 | 0.9998 | HTTP 200, N_H = 4.803e+22 cm^-2 | -6.80e-09 |
| `starforge_m2e4_r10_s4570` | 2.3e-08 | 2.5e-08 | 4.4e-08 | 0.9735 | HTTP 200, N_H = 1.277e+20 cm^-2 | +2.24e-09 |
| `starforge_m2e4_r10_z0p01_s1580` | 2.7e-08 | 2.8e-08 | 4.1e-08 | 1.0010 | HTTP 200, N_H = 5.117e+21 cm^-2 | -5.09e-09 |
| `starforge_m2e4_r1_isrf1e4_s1200` | 2.3e-08 | 2.8e-08 | 4.2e-08 | 0.9999 | HTTP 200, N_H = 2.569e+24 cm^-2 | -1.33e-08 |
| `starforge_m2e3_r3_s2060` | -4.0e-08 | -4.1e-08 | 4.4e-08 | 1.0002 | HTTP 200, N_H = 8.893e+22 cm^-2 | +2.89e-09 |
| `starforge_collision_m2e4_r10_s0221` | 2.3e-08 | 2.8e-08 | 4.7e-08 | 1.0007 | HTTP 200, N_H = 5.408e+22 cm^-2 | +3.11e-08 |

Columns 2 to 4 are relative differences against the raw snapshot, read independently of the converter (percentiles 0.1 to 99.9 of n_H, T, Z, kernel radius, mass, x_HI, n_e, |B| and speed). Column 5 is the mass of the L1 cube over the mass of the same region of the L0 cube. Columns 6 and 7 are from a HaloSight server (cgs-server) reading the `gas.cgs1` file: a sightline along x through the box centre, and the total mass of a 2048 px column map (image 1.25 box widths wide) against the bundle mass, after undoing the server's fixed hydrogen mass fraction of 0.76.


## Contact

HaloSight: https://github.com/tanmay-starslab/halosight/issues. STARFORGE: https://starforge.space.
