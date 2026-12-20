---
license: cc-by-4.0
pretty_name: HaloSight ISM Real 3D Simulation Bundles (The Well & Wibking-Krumholz 2023 GIZMO MHD)
tags:
  - astrophysics
  - interstellar-medium
  - supernova
  - turbulence
  - hydrodynamics
  - magnetohydrodynamics
  - gizmo
  - grackle
  - 3d-simulation
  - the-well
  - halosight
---

# HaloSight ISM Real 3D Simulation Bundles (`tanmay-starslab/ism-the-well-web-0`)

HaloSight's live public **CC-BY-4.0** real 3D interstellar medium (ISM) and magnetohydrodynamic (MHD) simulation bundles across three distinct simulation families, converted into HaloSight's `CGS1` v4 binary format:
- **The Well (`polymathic-ai/supernova_explosion_64`)**: `supernova_explosion_64_t29` ($t = 0.1000\,\mathrm{Myr}$) and `supernova_explosion_64_t58` ($t = 0.2000\,\mathrm{Myr}$) on $64^3 = 262,144$ uniform Cartesian grids (`trajectory_index = 0`).
- **The Well (`polymathic-ai/turbulence_gravity_cooling`)**: `turbulence_gravity_cooling_rho4p45_Z1_T100_t49` ($t = 1.0\,t_{\rm ff} = 21.9125\,\mathrm{Myr}$), contrast `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49` ($t = 1.0\,t_{\rm ff} = 6.9294\,\mathrm{Myr}$), and warm/diffuse `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49` ($t = 1.0\,t_{\rm ff} = 69.2936\,\mathrm{Myr}$) on $64^3 = 262,144$ uniform Cartesian grids (`trajectory_index = 0`).
- **Wibking & Krumholz (2023) GIZMO MFM + Grackle MHD (`zenodo:4744917`)**: `wibking_mhd570_solar_circle`, a non-periodic `4.0 kpc` Milky Way-analogue solar-circle cutout centered at `(8.0, 0.0, 0.0)` kpc from `mhd_snapshot_570.hdf5` ($t = 570\,\mathrm{Myr}$, `217,865` native GIZMO MFM gas cells with 3D `B`-field block `flags=3075` and 6-species non-equilibrium Grackle chemistry).

Live Hugging Face repository: <https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0> (HF commit `2ea2f86b9ece844d638e1465f55da6e9fe153b4e`)

## Verified Repository Contents

| Path | Description | Size (bytes) | SHA-256 |
| --- | --- | ---: | --- |
| `README.md` | Live HF dataset card, attribution, and field caveats | `22029` | `221c6aaf924998aebca104b107849ba8203f4a2d87d96c0eedcc5a3dd4692354` |
| `.gitattributes` | Git LFS tracking rules | `3001` | `4b8f22ef9149bc09536e1dc3523a1028a932fc6e65276360e7b46170053f24f2` |
| `supernova_explosion_64_t29/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=29`, $0.1000\,\mathrm{Myr}$, $64^3 = 262,144$ cells, $60\,\mathrm{pc}$ box) | `12583160` | `aa71a990e8724b12c951d30a06a3f3cfc16d5cee399ddaf42381c760eef2779a` |
| `supernova_explosion_64_t29/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=29`) | `5079` | `a481290261bdd494e8d51f80898d44c478b1d36e71841ed0d828942fd9e42d80` |
| `supernova_explosion_64_t58/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=58`, $0.2000\,\mathrm{Myr}$, $64^3 = 262,144$ cells, $60\,\mathrm{pc}$ box) | `12583160` | `ee11ac07447ee0d8dcca89e292967224995d33c8b82b8f390ba65d8d46d95fe5` |
| `supernova_explosion_64_t58/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=58`) | `5080` | `1a7f1a212fe44468ea3185d27dc388f6e2d2e6bfa27699af02cfda3d2f9bce25` |
| `turbulence_gravity_cooling_rho4p45_Z1_T100_t49/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 21.9125\,\mathrm{Myr}$, $64^3 = 262,144$ cells, $L = 129.27\,\mathrm{pc}$ / $0.12926608\,\mathrm{kpc}$, $\rho_0 = 4.45\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 100\,\mathrm{K}$) | `12583160` | `ad40da9ae79741a950f0b59599015cf009284cebaafa9a64211d9e45c576d2a8` |
| `turbulence_gravity_cooling_rho4p45_Z1_T100_t49/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=49`) | `5326` | `67b3f96ecb79c020b7f524663a816ee4023d0673b3f8d34ef02d079485b48e92` |
| `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 6.9294\,\mathrm{Myr}$, $64^3 = 262,144$ cells, $L = 60.00\,\mathrm{pc}$ / $0.060000\,\mathrm{kpc}$, $\rho_0 = 44.5\,\mathrm{cm}^{-3}$, $Z = 0.1\,Z_\odot$, $T_0 = 100\,\mathrm{K}$) | `12583160` | `a740ebbea4399250f1282e482836134390b0718d5c6c6cb307fcb7e67f9f16f6` |
| `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=49`, contrast run) | `5378` | `654cde942ce6545a3382320443263792ea5e30b28e0e98b9b10a4886f1c0b1eb` |
| `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 69.2936\,\mathrm{Myr}$, $64^3 = 262,144$ cells, $L = 278.50\,\mathrm{pc}$ / $0.27849533\,\mathrm{kpc}$, $\rho_0 = 0.445\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 1000\,\mathrm{K}$) | `12583160` | `c4171260765ff0d4a0c2d5fa2ca6561ac1cc21541b7c4baa7d1227f0a50a0268` |
| `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=49`, warm/diffuse run) | `5646` | `049940a254d1b8a33b00897aaa56fbd4f7ce1f88f8f4ba6ca4353dcd7c8835b9` |
| `wibking_mhd570_solar_circle/gas.cgs1` | CGS1 v4 binary cell array (`mhd_snapshot_570.hdf5`, $t = 570\,\mathrm{Myr}$, `217,865` native GIZMO MFM cells, `4.0 kpc` solar-circle cube at `(8, 0, 0)` kpc, MHD `B`-field `flags=3075` + 6-species Grackle `x_HI` & `n_e`) | `13943608` | `74edd0702394ce782e944b7c7ad7e22545caba1e9bdec7d9317a617f43109e4d` |
| `wibking_mhd570_solar_circle/manifest.json` | Provenance, unit calibration, summary stats, and field caveats (`wibking_mhd570_solar_circle`) | `6983` | `9c0a810ce3dd5acb1f6ea8bf9a3e215b3d1c47e103c5e9024b924e0b9950cda3` |

## Epoch Physical Summaries (`traj=0` & Snapshot `570`)

| Bundle | Timestep / Snap | Time (Myr) | Box (pc) | Total Gas Mass ($M_\odot$) | $n_{\rm H}$ ($\text{cm}^{-3}$) [min, med, max] | $T$ (K) [min, med, max] | $\lvert\mathbf{v}\rvert$ ($\text{km s}^{-1}$) [med, max] |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| `supernova_explosion_64_t29` | `29` | `0.1000` | `60.00` | `279,313.2` | `[2.449e-6, 9.76, 1.074e4]` | `[10.0, 41.8, 4.643e7]` | `[9.17, 199.4]` |
| `supernova_explosion_64_t58` | `58` | `0.2000` | `60.00` | `281,253.9` | `[4.306e-9, 9.119, 1.164e4]` | `[10.0, 44.76, 2.905e7]` | `[9.27, 164.16]` |
| `turbulence_gravity_cooling_rho4p45_Z1_T100_t49` | `49` | `21.9125` (`1.0 t_ff`) | `129.27` | `233,456.13` | `[0.05407, 1.040, 1466.32]` | `[10.00, 170.50, 825.09]` | `[4.03, 8.56]` |
| `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49` | `49` | `6.9294` (`1.0 t_ff`) | `60.00` | `333,515.40` | `[0.2955, 15.913, 73133.49]` | `[10.03, 172.41, 598.65]` | `[4.97, 12.52]` |
| `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49` | `49` | `69.2936` (`1.0 t_ff`) | `278.50` | `179,993.57` | `[0.006558, 0.2084, 3.5918]` | `[104.85, 340.08, 5964.95]` | `[2.00, 5.16]` |
| `wibking_mhd570_solar_circle` | `570` | `570.0` | `4,000` (`4.0 kpc`) | `1.9296e8` (`192,961,926.4`) | `[1.556e-4, 2.859, 14,628.2]` | `[13.01, 332.46, 5.572e7]` | `[36.71, 967.50]` ($\lvert\mathbf{v}_{\rm rel}\rvert$; $\lvert\mathbf{B}\rvert$ med `4.476` $\mu\text{G}$, max `331.90` $\mu\text{G}$) |

## Data Terms & CC-BY-4.0 Attribution

These are derived `CGS1` cell-bundle products converted from `polymathic-ai/supernova_explosion_64`, `polymathic-ai/turbulence_gravity_cooling`, and Zenodo record [`10.5281/zenodo.4744917`](https://doi.org/10.5281/zenodo.4744917) (Wibking & Krumholz 2023). HaloSight's MIT licence covers first-party source code only; all simulation data are distributed under **CC-BY-4.0** (matching the upstream Hugging Face card YAML `license: cc-by-4.0`, `arXiv:2412.00568` Q43, and Zenodo API `metadata.license.id = "cc-by-4.0"` for `zenodo:4744917`). Full data-use record: <https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source>.

- **Upstream source files:**
  - `data/test/supernova_explosion_Msun_0.1_dim64_file_00.hdf5` (`771,751,936` bytes, SHA-256 `d0bed320c9384a45f9bd74c5cd02def0f9f29281ff7f90355a2691ca9dfd9f67`) from [`polymathic-ai/supernova_explosion_64`](https://huggingface.co/datasets/polymathic-ai/supernova_explosion_64) (verified 2026-12-19/20).
  - `data/test/turbulence_gravity_cooling_rho0_4.45_Z_1_T0_100.hdf5` (`3,179,282,432` bytes, LFS SHA-256 `d03e585524ae67cc5b37df06137c43db8a38385156e32f25154805f43055d20b`) from [`polymathic-ai/turbulence_gravity_cooling`](https://huggingface.co/datasets/polymathic-ai/turbulence_gravity_cooling) (streamed via HTTP range requests, verified 2026-12-20).
  - `data/test/turbulence_gravity_cooling_rho0_44.5_Z_0.1_T0_100.hdf5` (`3,179,282,432` bytes, LFS SHA-256 `d86bb480a0873ec7dbceb69434710b87abf6cfd889ce698648ca529086872951`) from [`polymathic-ai/turbulence_gravity_cooling`](https://huggingface.co/datasets/polymathic-ai/turbulence_gravity_cooling) (streamed via HTTP range requests, verified 2026-12-20).
  - `data/test/turbulence_gravity_cooling_rho0_0.445_Z_1_T0_1000.hdf5` (`3,179,282,432` bytes, LFS SHA-256 `d5e4106373d2afec39941c4a8e9ac3b4be324fb84aee9bfddd3be666553a70d7`) from [`polymathic-ai/turbulence_gravity_cooling`](https://huggingface.co/datasets/polymathic-ai/turbulence_gravity_cooling) (streamed via HTTP range requests, verified 2026-12-20).
  - `mhd_snapshot_570.hdf5` (`2,294,016,192` bytes / `2.136 GiB`, Zenodo MD5 `3d1c763b99924fdffac7d4977dfb5c41`, SHA-256 `c44b712638abfd510bdd5be4068d54783896dd85f7e764d8b22a301baedfb5b2`) from Zenodo [`https://zenodo.org/records/4744917`](https://zenodo.org/records/4744917) (`10.5281/zenodo.4744917`, verified 2026-12-20).
- **Indication of changes (CC-BY-4.0):**
  - **The Well bundles:** Extracted `supernova_explosion_64` `traj=0, timestep=29` ($0.100000\,\mathrm{Myr}$) and `timestep=58` ($0.200000\,\mathrm{Myr}$), and `turbulence_gravity_cooling` `traj=0, timestep=49` ($1.0\,t_{\rm ff} = 21.9125\,\mathrm{Myr}$ for $\rho_0 = 4.45\,\mathrm{cm}^{-3}, Z = 1.0\,Z_\odot, T_0 = 100\,\mathrm{K}$; $1.0\,t_{\rm ff} = 6.9294\,\mathrm{Myr}$ for $\rho_0 = 44.5\,\mathrm{cm}^{-3}, Z = 0.1\,Z_\odot, T_0 = 100\,\mathrm{K}$; and $1.0\,t_{\rm ff} = 69.2936\,\mathrm{Myr}$ for $\rho_0 = 0.445\,\mathrm{cm}^{-3}, Z = 1.0\,Z_\odot, T_0 = 1000\,\mathrm{K}$), converted code velocities/densities to physical CGS/HaloSight units, set uniform `hsml = dx`, derived `nh_cm3` and `mass_msun` (`X_H = 0.76`), broadcast scalar `Z = 1.0 Zsun` or `0.1 Zsun`, set `x_hi = 0.0` for CLOUDY equilibrium H I, and serialized to `CGS1` v4 (`code_id = 5`, `flags = 3072`).
  - **Wibking & Krumholz (2023) solar-circle MHD patch (`wibking_mhd570_solar_circle`):** Extracted `217,865` native GIZMO MFM gas cells from `mhd_snapshot_570.hdf5` (`7,351,427` total gas cells) within a `4.0 kpc` cube (`[-2.0, +2.0]^3` kpc) centered at galactocentric `(8.0, 0.0, 0.0)` kpc, subtracted the mass-weighted bulk rotation velocity `v_bulk = [8.6435, 232.5177, 1.5693]` km/s (`vsys_kms = [0, 0, 0]`, preserving differential shear), converted `PartType0/MagneticField` (`Gauss` $\to \mu\mathrm{G}$) into the `B`-field block (`flags = 3075`), derived `nh_cm3`, `x_hi`, `ne_cm3`, and cell-wise $\mu_{\rm grackle}$ directly from the 6 Grackle species (`GrackleHI..HeIII`), scaled `PartType0/Metallicity` by `Z_SOLAR_WIERSMA09 = 0.0127`, and serialized to `CGS1` v4 (`code_id = 2` `GizmoFire`, `flags = 3075`, `periodic = false`).

## Please Cite

- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., & Makino, J. (2023), *MNRAS* 526(3), 4054–4066, `doi:10.1093/mnras/stad2864` ([`arXiv:2302.00026`](https://arxiv.org/abs/2302.00026))
- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., Makino, J., & Ho, S. (2023), [`arXiv:2311.08460`](https://arxiv.org/abs/2311.08460) (supernova runs)
- Ohana, R. et al. (2024), *NeurIPS* 37, 44989–45037, `doi:10.52202/079017-1430` ([`arXiv:2412.00568`](https://arxiv.org/abs/2412.00568))
- Wibking, B. D., & Krumholz, M. R. (2023), *MNRAS* 521(4), 5972–5990, `doi:10.1093/mnras/stac2648` ([`arXiv:2105.04136`](https://arxiv.org/abs/2105.04136)); Zenodo dataset [`10.5281/zenodo.4744917`](https://doi.org/10.5281/zenodo.4744917)

## Honest Field Provenance & Caveats

### The Well Pure-Hydro $64^3$ Bundles (`supernova_explosion_64`, `turbulence_gravity_cooling`)

- **Grid & cell count:** Uniform $64^3 = 262,144$ Cartesian grid in open-boundary cubic boxes: `60.0 pc` (`0.060 kpc`, `hsml = dx = 0.0009375 kpc` / `0.9375 pc`) for `supernova_explosion_64` and contrast `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49` ($\rho_0 = 44.5\,\mathrm{cm}^{-3}$, $Z = 0.1\,Z_\odot$, $T_0 = 100\,\mathrm{K}$), `129.27 pc` (`0.12926608 kpc`, `hsml = dx = 0.00201978 kpc` / `2.0198 pc`) for `turbulence_gravity_cooling_rho4p45_Z1_T100_t49` ($\rho_0 = 4.45\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 100\,\mathrm{K}$), and `278.50 pc` (`0.27849533 kpc`, `hsml = dx = 0.00435149 kpc` / `4.3515 pc`) for warm/diffuse `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49` ($\rho_0 = 0.445\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 1000\,\mathrm{K}$). The Well resamples ASURA-FDPS SPH outputs onto a $64^3$ Eulerian grid, smoothing sub-cell substructure.
- **Native vs. derived fields:** `temp_k` and unit-scaled `vx_kms, vy_kms, vz_kms` ($v_u = 8.46652\,\mathrm{km\,s^{-1}}$ for `supernova_explosion_64` and `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49`; $v_u = 5.76817\,\mathrm{km\,s^{-1}}$ for `turbulence_gravity_cooling_rho4p45_Z1_T100_t49`; $v_u = 3.92981\,\mathrm{km\,s^{-1}}$ for `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49` with $M_u = 10^6\,M_\odot$, $G = 1$) come from native HDF5 fields. `nh_cm3` is derived from `t0_fields/density` assuming constant $X_H = 0.76$; `mass_msun` is derived per voxel as `density * (1e6 Msun / 64^3)`.
- **Metallicity & ionization:** `z_zsun` broadcasts the scalar simulation parameter (`Z = 1.0 Zsun` or `0.1 Zsun`) uniformly (no spatially resolved metallicity). `x_hi` is absent in HDF5 and written as `0.0` so HaloSight `cgs-core` evaluates neutral hydrogen via CLOUDY equilibrium (`hi_source = "cloudy_table"`).
- **Solar-scaled abundances & omitted blocks:** Per-cell `element_abundances` (`CGS1_FLAG_ELEMENT_ABUNDANCES` unset $\rightarrow$ `abundance_source = "solar_scaled_Z"`), `ne_cm3`, `bfield_ug`, `sfr_msun_yr`, `dust_msun`, stars, and black holes are absent in the upstream pure-hydro HDF5 and omitted.
- **CGS1 header & coordinates:** `code_id = 5` (`AthenaPP` for `sf_gas_model = None`, `is_cartesian_grid = true`), `flags = 3072` (`VSYS | FILE_BASIS`). All five live HF `gas.cgs1` bundles scale `dimensions/{x,y,z}` in `[-1, 1]` by `half_kpc` as recorded in their `manifest.json`.

### Wibking & Krumholz (2023) GIZMO MFM + Grackle MHD Patch (`wibking_mhd570_solar_circle`)

- **Grackle 6-species chemistry vs. Gadget placeholder columns:** In `mhd_snapshot_570.hdf5`, `PartType0/ElectronAbundance` is identically `1.0` for all particles (placeholder), and `PartType0/NeutralHydrogenAbundance` is bit-for-bit identical to `PartType0/GrackleHI` ($\rho_{\rm HI}/\rho$, capped at $X_{\rm H} \approx 0.7448$, **not** $\rho_{\rm HI}/\rho_{\rm H}$). Inspecting the 6 Grackle species verified $\sum_{\rm species} f_i + Z = 1.0000$ and $X_{\rm H}/(1-Z) = 0.7600$. Therefore `x_hi`, `ne_cm3`, and cell-wise $\mu_{\rm grackle}$ were derived directly from the 6 Grackle species (`GrackleHI`, `GrackleHII`, `GrackleHM`, `GrackleHeI`, `GrackleHeII`, `GrackleHeIII`); `hi_source = "snapshot_x_HI"`.
- **Metallicity scale (`Z_SOLAR_WIERSMA09 = 0.0127`):** The simulation initializes disc metallicity at a mass-fraction floor of $Z = 0.02$ (`AG89`-like baseline), which maps to $0.02 / 0.0127 = 1.5748\,Z_\odot$ on HaloSight's `Z_SOLAR_WIERSMA09 = 0.0127` scale (median `1.815 Zsun`, mean `1.924 Zsun`, max `14.02 Zsun`). Per-cell `element_abundances` are absent (`abundance_source = "solar_scaled_Z"`).
- **Non-periodic cutout geometry & galactic shear:** Non-periodic `4.0 kpc` cube (`[-2.0, +2.0]^3` kpc, `rvir_kpc = 2.0`, `periodic = false`) centered at galactocentric `(8.0, 0.0, 0.0)` kpc containing `217,865` native unstructured GIZMO MFM cells (`hsml_kpc` min `0.002395`, median `0.04140`, p95 `0.1525`, max `1.140` kpc; median cell mass `876.3 Msun`). The mass-weighted patch rotation velocity `v_bulk = [8.6435, 232.5177, 1.5693]` km/s was subtracted (`vsys_kms = [0, 0, 0]`), while differential galactic rotation shear across $R \in [6, 10]$ kpc and turbulence remain.
- **Magnetic field block (`B`-field block, `flags=3075`):** `code_id = 2` (`SimFormat::GizmoFire`: `sf_gas_model = None`, `is_cartesian_grid = false` — preserves native temperatures with zero eEOS clamping), `flags = 3075` (`BFIELD [1] | NE [2] | VSYS [1024] | FILE_BASIS [2048]`). `bx_ug, by_ug, bz_ug` are converted from `PartType0/MagneticField * 1e6` (`Gauss` $\to \mu\mathrm{G}$; $|\mathbf{B}|$ median `4.476`, mean `7.962`, mass-weighted `7.944`, volume-weighted `0.957`, max `331.90` $\mu\mathrm{G}$) and fully parsed by `cgs-core::GasSnapshot::read_cgs1` (note that lightweight Python helper `cgs1.py` seeks past the `B` block when `flags & 1`).

## Portal & Server Discovery

- **ISM Portal Metadata & Credits:** Wired into [`portals/ism/data/galaxies.json`](../../portals/ism/data/galaxies.json) (`real_cell_bundles`) and [`portals/ism/index.html`](../../portals/ism/index.html) (`DATA.galaxies.real_cell_bundles` and `#lic-real-cells` inside `#pop-licence`) without removing or modifying any of the six existing `tanmay-starslab/ism-atlas-3d` volumes.
- **Hosted Raycast & Map Resolution:** [`crates/cgs-server/src/hosted_raycast.rs`](../../crates/cgs-server/src/hosted_raycast.rs) and [`crates/cgs-server/src/maps_hosted.rs`](../../crates/cgs-server/src/maps_hosted.rs) resolve `supernova_explosion_64_t29`, `supernova_explosion_64_t58`, `turbulence_gravity_cooling_rho4p45_Z1_T100_t49`, `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49`, `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49`, and `wibking_mhd570_solar_circle` (both `ism-` prefixed and unprefixed) directly to `https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{raw_id}/gas.cgs1`.

## Code

<https://github.com/tanmay-starslab/halosight> (MIT, code only).
