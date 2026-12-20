---
license: cc-by-4.0
pretty_name: HaloSight ISM Real 3D Simulation Bundle (The Well supernova_explosion_64, t=29)
tags:
  - astrophysics
  - interstellar-medium
  - supernova
  - hydrodynamics
  - 3d-simulation
  - the-well
  - halosight
---

# HaloSight ISM Real 3D Simulation Bundle (`tanmay-starslab/ism-the-well-web-0`)

HaloSight's first live public **CC-BY-4.0** real 3D interstellar medium (ISM) simulation bundle (`supernova_explosion_64_t29`), converted from a public snapshot of **The Well** (`polymathic-ai/supernova_explosion_64`, `trajectory_index = 0`, `timestep_index = 29`, $t = 0.10\,\mathrm{Myr}$) into HaloSight's `CGS1` v4 binary format on a $64^3 = 262,144$ uniform Cartesian grid spanning a $60\,\mathrm{pc}$ ($0.060\,\mathrm{kpc}$) cubic box.

Live Hugging Face repository: <https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0>

## Verified Repository Contents

| Path | Description | Size (bytes) | SHA-256 |
| --- | --- | ---: | --- |
| `README.md` | Live HF dataset card, attribution, and field caveats | `5796` | `b4fc3b29105d49784662ac20d8e0bb868fcccbd6bbd3d09632081c08f4fa8cca` |
| `.gitattributes` | Git LFS tracking rules | `2576` | `9e306e73e61ee940c081d22dfa3bd31048279c392165ceab2ce27f70ea7d93ae` |
| `supernova_explosion_64_t29/gas.cgs1` | CGS1 v4 binary cell array ($64^3 = 262,144$ cells) | `12583160` | `aa71a990e8724b12c951d30a06a3f3cfc16d5cee399ddaf42381c760eef2779a` |
| `supernova_explosion_64_t29/manifest.json` | Provenance, unit calibration, summary stats, and field notes | `5079` | `a481290261bdd494e8d51f80898d44c478b1d36e71841ed0d828942fd9e42d80` |

## Data Terms & CC-BY-4.0 Attribution

These are derived `CGS1` cell-bundle products converted from `polymathic-ai/supernova_explosion_64`. HaloSight's MIT licence covers first-party source code only; the simulation data are distributed under **CC-BY-4.0** (matching the upstream Hugging Face card YAML `license: cc-by-4.0` and `arXiv:2412.00568` Q43). Full data-use record: <https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source>.

- **Upstream source file:** `data/test/supernova_explosion_Msun_0.1_dim64_file_00.hdf5` (`771,751,936` bytes, SHA-256 `d0bed320c9384a45f9bd74c5cd02def0f9f29281ff7f90355a2691ca9dfd9f67`) from [`polymathic-ai/supernova_explosion_64`](https://huggingface.co/datasets/polymathic-ai/supernova_explosion_64) (verified 2026-12-19/20).
- **Indication of changes (CC-BY-4.0):** Extracted `traj=0, timestep=29` ($t = 0.100000\,\mathrm{Myr}$), converted code velocities/densities to physical CGS/HaloSight units, set uniform `hsml = dx`, derived `nh_cm3` and `mass_msun`, broadcast scalar `Z = 1.0 Zsun`, set `x_hi = 0.0` for CLOUDY equilibrium H I, and serialized to `CGS1` v4 (`code_id = 5`, `flags = 3072`).

## Please Cite

- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., & Makino, J. (2023), *MNRAS* 526, 4054–4066 (`MNRAS 526:4054`), `doi:10.1093/mnras/stad2864` ([`arXiv:2302.00026`](https://arxiv.org/abs/2302.00026))
- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., Makino, J., & Ho, S. (2023), [`arXiv:2311.08460`](https://arxiv.org/abs/2311.08460)
- Ohana, R. et al. (2024), *NeurIPS* 37, 44989–45037, `doi:10.52202/079017-1430` ([`arXiv:2412.00568`](https://arxiv.org/abs/2412.00568))

## Honest Field Provenance & Caveats

- **Grid & cell count:** Uniform $64^3 = 262,144$ Cartesian grid in a $60.0\,\mathrm{pc}$ ($0.060\,\mathrm{kpc}$) open-boundary cubic box; `hsml = dx = 0.0009375 kpc` ($0.9375\,\mathrm{pc}$). The Well resamples DISPH SPH outputs onto a $64^3$ Eulerian grid, smoothing sub-parsec shock substructure.
- **Native vs. derived fields:** `temp_k` and unit-scaled `vx_kms, vy_kms, vz_kms` ($v_u = \sqrt{G M_u / L_u} = 8.46652\,\mathrm{km\,s^{-1}}$ for $M_u = 10^6\,M_\odot$, $L_u = 60\,\mathrm{pc}$, $G = 1$) come from native HDF5 fields. `nh_cm3` is derived from `t0_fields/density` assuming constant $X_H = 0.76$; `mass_msun` is derived per voxel as `density * (1e6 Msun / 64^3)`.
- **Metallicity & ionization:** `z_zsun` broadcasts the scalar simulation parameter `Z = 1.0 Zsun` uniformly (no spatially resolved metallicity or SN ejecta enrichment). `x_hi` is absent in HDF5 and written as `0.0` so HaloSight `cgs-core` evaluates neutral hydrogen via CLOUDY equilibrium (`hi_source = "cloudy_table"`).
- **Solar-scaled abundances & omitted blocks:** Per-cell `element_abundances` (`CGS1_FLAG_ELEMENT_ABUNDANCES` unset $\rightarrow$ `abundance_source = "solar_scaled_Z"`), `ne_cm3`, `bfield_ug`, `sfr_msun_yr`, `dust_msun`, stars, and black holes are absent in the upstream pure-hydro HDF5 and omitted.
- **CGS1 header & coordinates:** `code_id = 5` (`AthenaPP` for `sf_gas_model = None`, `is_cartesian_grid = true`), `flags = 3072` (`VSYS | FILE_BASIS`). The live HF `gas.cgs1` (`aa71a990...`) scales `dimensions/{x,y,z}` in `[-1, 1]` by `half_kpc = 0.030 kpc` as recorded in its `manifest.json`; subsequent repo commit `70084d49` updated `scripts/convert_the_well_ism.py` to cell-centered `dx^3` voxel tiling (`-0.030 + (i + 0.5) * dx`).

## Code

<https://github.com/tanmay-starslab/halosight> (MIT, code only).
