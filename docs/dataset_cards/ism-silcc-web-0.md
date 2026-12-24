---
license: other
license_name: silcc-data-terms
pretty_name: SILCC interstellar-medium snapshots, HaloSight derived products
tags:
- astrophysics
- interstellar-medium
- simulation
size_categories:
- n<1K
---

# SILCC interstellar-medium snapshots: HaloSight derived products (`tanmay-starslab/ism-silcc-web-0`)

Gas cells of 8 snapshots of the SILCC simulations (SImulating the LifeCycle of molecular Clouds): stratified pieces of a galactic disc run with the FLASH code. They are converted to the cell-bundle format of [HaloSight](https://github.com/tanmay-starslab/halosight), an open-source viewer for simulations, and feed the ISM tab of the app: 3D previews, sightlines and maps computed from the cells.

This is not a SILCC data release and it holds no original plot file. The simulations were designed and run by the SILCC collaboration; all scientific credit is theirs. If you use these files, cite the SILCC papers below, not HaloSight alone.

**Removal.** The files are removed on request. Open a discussion in the Community tab of this dataset or an issue at https://github.com/tanmay-starslab/halosight/issues.

## Source

Data: SILCC data website, <http://silcc.mpa-garching.mpg.de/> (read 2026-12-22), data releases 1, 3, 4, 6, 7, 9 and 10. Papers, and the objects made from them:

- Walch, S., Girichidis, P., Naab, T., et al. (2015), MNRAS 454, 238, [doi:10.1093/mnras/stv1975](https://doi.org/10.1093/mnras/stv1975): `silcc_s10_ks_rand_s0500`, `silcc_s10_ks_clus_mag3_s0500`
- Girichidis, P., Walch, S., Naab, T., et al. (2016), MNRAS 456, 3432, [doi:10.1093/mnras/stv2742](https://doi.org/10.1093/mnras/stv2742): `silcc_s10_ks_rand_s0500`, `silcc_s10_ks_clus_mag3_s0500`
- Gatto, A., Walch, S., Naab, T., et al. (2017), MNRAS 466, 1903, [doi:10.1093/mnras/stw3209](https://doi.org/10.1093/mnras/stw3209): `silcc_fwsn_n1e3_s0700`
- Peters, T., Naab, T., Walch, S., et al. (2017), MNRAS 466, 3293, [doi:10.1093/mnras/stw3216](https://doi.org/10.1093/mnras/stw3216): `silcc_frwsn_n1e4_s0700`
- Girichidis, P., Seifried, D., Naab, T., et al. (2018), MNRAS 480, 3511, [doi:10.1093/mnras/sty2016](https://doi.org/10.1093/mnras/sty2016): `silcc_b6_1pc_s6000`
- Rathjen, T.-E., Naab, T., Girichidis, P., et al. (2021), MNRAS 504, 1039, [doi:10.1093/mnras/stab900](https://doi.org/10.1093/mnras/stab900): `silcc_s10_swrc_s1000`
- Rathjen, T.-E., Naab, T., Walch, S., et al. (2023), MNRAS 522, 1843, [doi:10.1093/mnras/stad1104](https://doi.org/10.1093/mnras/stad1104): `silcc_s100_swrc_s2000`
- Brugaletta, V., Walch, S., Naab, T., et al. (2025), MNRAS 537, 482, [doi:10.1093/mnras/staf039](https://doi.org/10.1093/mnras/staf039): `silcc_z0p02_s1800`

## Data terms

These are derived products. HaloSight's MIT licence covers its code only; the data keep whatever terms the SILCC collaboration sets. **No licence and no redistribution terms are stated upstream.** What the website says, in its own words:

> The SILCC project is split into several sets of simulations including different physical processes and different numerical realisations. So far only the first data set is publicly available. Future simulations will be made public together with the corresponding scientific publication.

and at the foot of every page:

> © The SILCC collaboration 2015-2025. This service is provided with support from MPCDF.

## Objects

Each object is a cube of whole leaf blocks cut from one snapshot, never resampled. Seven are the full 500 pc width of the box around the midplane (|z| < 250 pc); the gas above and below, up to 4 or 5 kpc, is not included. `silcc_b6_1pc_s6000` is a 250 pc cube, centred on the midplane at x = 125 pc so that it holds 88 per cent of the gas mass of its 500 pc box, because the whole box at 1 pc does not fit in one bundle.

| object | source file | time | cube | cells (cell size) | gas mass | H2 fraction by mass of hydrogen | magnetic field |
|---|---|---:|---:|---:|---:|---:|---|
| `silcc_s10_ks_rand_s0500` | `DR01/S10-KS-rand/SILCC_hdf5_plt_cnt_0500` | 50.1 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 1,647,304 Msun | 0.612 | no |
| `silcc_s10_ks_clus_mag3_s0500` | `DR01/S10-KS-clus-mag3/SILCC_hdf5_plt_cnt_0500` | 51.4 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 1,752,013 Msun | 0.810 | yes |
| `silcc_fwsn_n1e3_s0700` | `DR03/FWSN-n1e3/SILCC_hdf5_plt_cnt_0700` | 69.9 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 1,548,712 Msun | 0.314 | no |
| `silcc_frwsn_n1e4_s0700` | `DR04/FRWSN-n1e4/SILCC_hdf5_plt_cnt_0700` | 69.9 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 2,484,139 Msun | 0.266 | no |
| `silcc_b6_1pc_s6000` | `DR06/B6-1pc/SILCC_hdf5_plt_cnt_6000` | 60.0 Myr | 250.0 pc | 3,989,504 (0.98, 1.95, 3.91 pc) | 1,221,125 Msun | 0.946 | yes |
| `silcc_s10_swrc_s1000` | `DR07/S10-SWRC/SILCC_hdf5_plt_cnt_1000` | 100.0 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 2,159,047 Msun | 0.029 | yes |
| `silcc_s100_swrc_s2000` | `DR09/100-SWRC/SILCC_hdf5_plt_cnt_2000` | 200.1 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 3,280,597 Msun | 0.026 | yes |
| `silcc_z0p02_s1800` | `DR10/Z0.02/SILCC_hdf5_plt_cnt_1800` | 180.1 Myr | 500.1 pc | 2,097,152 (3.91 pc) | 2,518,615 Msun | 0.000 | yes |

- `silcc_s10_ks_rand_s0500`: Gas surface density 10 Msun/pc^2, fixed rate of 15 supernovae per Myr at random positions, no magnetic field.
- `silcc_s10_ks_clus_mag3_s0500`: Gas surface density 10 Msun/pc^2, fixed rate of 15 supernovae per Myr, clustered driving with 20 per cent Type Ia, initial field 3 microgauss.
- `silcc_fwsn_n1e3_s0700`: Gas surface density 10 Msun/pc^2, star-cluster sink particles above a threshold density of 1e3 cm^-3 that launch winds and supernovae, no magnetic field.
- `silcc_frwsn_n1e4_s0700`: As the winds and supernovae runs of data release 3 but including radiation, no magnetic field.
- `silcc_b6_1pc_s6000`: Gas surface density 10 Msun/pc^2, initial field 6 microgauss, cells down to 1 pc.
- `silcc_s10_swrc_s1000`: Gas surface density 10 Msun/pc^2, supernovae, stellar winds, ionising radiation and cosmic rays, initial field 6 microgauss (mag_field_x in the file).
- `silcc_s100_swrc_s2000`: Gas surface density 100 Msun/pc^2, supernovae, stellar winds, ionising radiation and cosmic rays, initial field 19 microgauss (mag_field_x in the file), interstellar radiation field ch_g0 = 42.7.
- `silcc_z0p02_s1800`: Gas metallicity 0.02 solar, gas surface density 10 Msun/pc^2, initial field 6 microgauss (mag_field_x in the file); the midplane is smooth and almost free of cold and molecular gas in this snapshot.

## Files

Per object: `gas.cgs1` (CGS1 v4 cells), `manifest.json` (provenance, units, field sources, caveats), `viz/manifest_v2.json` with gzip u8 cubes of n_H, T, velocity and, where the run has one, |B| (`tng50-viz/2`). The previews are quantised; use `gas.cgs1` for numbers.

| file | bytes | sha256 | sha256 of the source plot file | md5 listed upstream |
|---|---:|---|---|---|
| `silcc_s10_ks_rand_s0500/gas.cgs1` | 109,052,152 | `8d0a1104018694a94094f6fa64d7620f0e9fd3b48aca6b23323ae4e1763f00bc` | `8528298b9c2c33cdf1d35e846fa801113808e2efbbf28397e95d11f9665af542` | 3a186d46c23a793b044fd2a97eaa8c71 |
| `silcc_s10_ks_clus_mag3_s0500/gas.cgs1` | 134,217,976 | `81791e7467a2be87b0b32f0943d603dc883879db0a48b0d8d5c7116539d75c47` | `c005b19cdab90595428654fbeba1662a18724571e723e816a383111cd9fcf6fd` | 41a8c07b2fcdeab7bc31359ceb819e68 |
| `silcc_fwsn_n1e3_s0700/gas.cgs1` | 109,052,152 | `862c4b6125a5bc073cb944270a8040901ad8195105ca8e2cfa24a3e22b0d41ad` | `9f86698f19883dae5f5f37d7b36eb4fc3c33b4c6f80afbd69b7428d56f76ded6` | 66f7cbd88a4d5c3d0c169779ea64586b |
| `silcc_frwsn_n1e4_s0700/gas.cgs1` | 109,052,152 | `054261dba953d317576373dd74e612af547597acad30af64eb505c704923a71d` | `017952bc4a304b695a487298aa2013fc18b9a56fc70c78382ea6e598d207d1f7` | 14b297ee59d74860f76e9b666d3185b1 |
| `silcc_b6_1pc_s6000/gas.cgs1` | 255,328,504 | `6a66b254e910c50124f68b1b11248dc5609d4d0b8ad979615b6d62346c1e2f6c` | `e9b4dc5c5f250ba868f9fcba98414941797608c25e2fa5f5aaa740cfb2ee14ae` | 9dee9e52e5392888f11906421a66109c |
| `silcc_s10_swrc_s1000/gas.cgs1` | 134,217,976 | `283efdaed1ea876d9fa88047b416d5c417b6e22dd4dfa08885987a29c0b4f002` | `183ddf4a7687df4c2deb8b66e293385e1ad3f55bb6de941cf4d81f2f3b562fb4` | 7414c6263c9fdb0787d07d82dae69eea |
| `silcc_s100_swrc_s2000/gas.cgs1` | 134,217,976 | `5823141ad71b3cfebeb74b4f42637f516ba3fe877341467e51c71b3a763c1bd1` | `86a4378ba97850625bce9febfa85996fa505465cc80671400b16bc840b1cca13` | 6a8a3791499e7a3bf62034b034bfb795 |
| `silcc_z0p02_s1800/gas.cgs1` | 134,217,976 | `d25bdaa8238a9c3b249ef6f569ba3b69f5c37683caecf51381c900025eca9736` | `1975ecbfa998285249bd25ad5d4b88793d1ea9e961778b096baafe2e39455c9a` | none listed |

## Conversion

Field names and units follow the "SILCC data documentation" (P. Girichidis, December 16, 2015). It covers data release 1; the later files use the same names. The link on the website answers 404 on the date above, so the copy at web.archive.org (29 March 2022) was read.

| column | from |
|---|---|
| `nh_cm3` | `dens` / (1.4 m_H); the runs have 0.1 helium per hydrogen nucleus |
| `mass_msun` | `dens` x cell volume |
| `temp_k` | `temp`, as stored |
| `vx_kms`, `vy_kms`, `vz_kms` | `velx`, `vely`, `velz` / 1e5 |
| `x_hi` | `iha` / (`iha` + `ihp` + `ih2`), the run's non-equilibrium atomic fraction, floored at 1e-20 |
| `ne_cm3` | n_H x (x_H+ + x_C+ + `ch_abundsi`), Walch et al. (2015) eq. 12 |
| `bx_ug`, `by_ug`, `bz_ug` | `magx`, `magy`, `magz` x 1e6; absent when the run has no field |
| `z_zsun` | the run parameter `ch_z_atom`, one number per run |

Not carried: sink particles, radiation, cosmic-ray energy, dust temperature, CO, potential.

## Caveats

- Each cube is part of a larger box and is read as a non-periodic volume.
- `x_hi` counts atomic hydrogen only. Ion fractions other than H I are computed by HaloSight from n_H, T and Z; they are not from the runs.
- The hydrogen mass fraction is 1/1.4 = 0.714. Software that assumes 0.76 turns mass into 6.4 per cent too much hydrogen; `nh_cm3` is the reference.
- The 1.4 factor was checked against the stored pressure, density and temperature: 0.2 per cent agreement in atomic and ionised gas, 0.8 per cent for the Z = 0.02 run.
- `silcc_b6_1pc_s6000`: cells of three sizes meet in this object. HaloSight sightlines cross each cell's own box and agree with the exact sum over cells. Versions up to 0.9.4 assigned gas to the nearest cell centre, which shifts the boundary between cells of different size: 22 of 25 test rays agreed in N_H within 2.1 per cent and three rays read 14, 16 and 87 per cent high (local server). Maps up to 0.9.4 spread each cell over a round kernel; they now draw its own box. The other seven agree with the exact sum to 0.02 per cent on 25 rays each.
- No checksum list exists upstream for data release 10, so that source file could not be checked against one; the other seven match the listed md5.
