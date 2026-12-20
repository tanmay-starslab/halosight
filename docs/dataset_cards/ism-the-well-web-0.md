---
license: cc-by-4.0
pretty_name: HaloSight ISM Real 3D Simulation Bundles (The Well supernova_explosion_64, t=29 & t=58)
tags:
  - astrophysics
  - interstellar-medium
  - supernova
  - hydrodynamics
  - 3d-simulation
  - the-well
  - halosight
---

# HaloSight ISM Real 3D Simulation Bundles (`tanmay-starslab/ism-the-well-web-0`, `t=29` & `t=58`)

HaloSight's live public **CC-BY-4.0** real 3D interstellar medium (ISM) simulation bundles (`supernova_explosion_64_t29` at $t = 0.1000\,\mathrm{Myr}$ and `supernova_explosion_64_t58` at $t = 0.2000\,\mathrm{Myr}$), converted from public snapshots of **The Well** (`polymathic-ai/supernova_explosion_64`, `trajectory_index = 0`, `timestep_index = 29` and `58`) into HaloSight's `CGS1` v4 binary format on a $64^3 = 262,144$ uniform Cartesian grid spanning a $60\,\mathrm{pc}$ ($0.060\,\mathrm{kpc}$) cubic box.

Live Hugging Face repository: <https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0>

## Verified Repository Contents

| Path | Description | Size (bytes) | SHA-256 |
| --- | --- | ---: | --- |
| `README.md` | Live HF dataset card, attribution, and field caveats | `6811` | `3a9c59ae01d495dc73c0a2d9070c9659c7629187b5a3658a65e9cdbe530dba2a` |
| `.gitattributes` | Git LFS tracking rules | `2648` | `fbb8ec2a3b597dab10224feb0d88ecdfbdf162911c6093eb7b179750533e9ed3` |
| `supernova_explosion_64_t29/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=29`, $0.1000\,\mathrm{Myr}$, $64^3 = 262,144$ cells) | `12583160` | `aa71a990e8724b12c951d30a06a3f3cfc16d5cee399ddaf42381c760eef2779a` |
| `supernova_explosion_64_t29/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=29`) | `5079` | `a481290261bdd494e8d51f80898d44c478b1d36e71841ed0d828942fd9e42d80` |
| `supernova_explosion_64_t58/gas.cgs1` | CGS1 v4 binary cell array (`traj=0, t=58`, $0.2000\,\mathrm{Myr}$, $64^3 = 262,144$ cells) | `12583160` | `ee11ac07447ee0d8dcca89e292967224995d33c8b82b8f390ba65d8d46d95fe5` |
| `supernova_explosion_64_t58/manifest.json` | Provenance, unit calibration, summary stats, and field notes (`t=58`) | `5080` | `1a7f1a212fe44468ea3185d27dc388f6e2d2e6bfa27699af02cfda3d2f9bce25` |

## Epoch Physical Summaries (`traj=0`)

| Bundle | Timestep | Time (Myr) | Total Gas Mass ($M_\odot$) | $n_{\rm H}$ ($\text{cm}^{-3}$) [min, med, max] | $T$ (K) [min, med, max] | $\lvert\mathbf{v}\rvert$ ($\text{km s}^{-1}$) [med, max] |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `supernova_explosion_64_t29` | `29` | `0.1000` | `279,313.2` | `[2.449e-6, 9.76, 1.074e4]` | `[10.0, 41.8, 4.643e7]` | `[9.17, 199.4]` |
| `supernova_explosion_64_t58` | `58` | `0.2000` | `281,253.9` | `[4.306e-9, 9.119, 1.164e4]` | `[10.0, 44.76, 2.905e7]` | `[9.27, 164.16]` |

## Data Terms & CC-BY-4.0 Attribution

These are derived `CGS1` cell-bundle products converted from `polymathic-ai/supernova_explosion_64`. HaloSight's MIT licence covers first-party source code only; the simulation data are distributed under **CC-BY-4.0** (matching the upstream Hugging Face card YAML `license: cc-by-4.0` and `arXiv:2412.00568` Q43). Full data-use record: <https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source>.

- **Upstream source file:** `data/test/supernova_explosion_Msun_0.1_dim64_file_00.hdf5` (`771,751,936` bytes, SHA-256 `d0bed320c9384a45f9bd74c5cd02def0f9f29281ff7f90355a2691ca9dfd9f67`) from [`polymathic-ai/supernova_explosion_64`](https://huggingface.co/datasets/polymathic-ai/supernova_explosion_64) (verified 2026-12-19/20).
- **Indication of changes (CC-BY-4.0):** Extracted `traj=0, timestep=29` ($t = 0.100000\,\mathrm{Myr}$) and `timestep=58` ($t = 0.200000\,\mathrm{Myr}$), converted code velocities/densities to physical CGS/HaloSight units, set uniform `hsml = dx`, derived `nh_cm3` and `mass_msun`, broadcast scalar `Z = 1.0 Zsun`, set `x_hi = 0.0` for CLOUDY equilibrium H I, and serialized to `CGS1` v4 (`code_id = 5`, `flags = 3072`).

## Please Cite

- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., & Makino, J. (2023), *MNRAS* 526, 4054–4066 (`MNRAS 526:4054`), `doi:10.1093/mnras/stad2864` ([`arXiv:2302.00026`](https://arxiv.org/abs/2302.00026))
- Hirashima, K., Moriwaki, K., Fujii, M. S., Hirai, Y., Saitoh, T. R., Makino, J., & Ho, S. (2023), [`arXiv:2311.08460`](https://arxiv.org/abs/2311.08460)
- Ohana, R. et al. (2024), *NeurIPS* 37, 44989–45037, `doi:10.52202/079017-1430` ([`arXiv:2412.00568`](https://arxiv.org/abs/2412.00568))

## Honest Field Provenance & Caveats

- **Grid & cell count:** Uniform $64^3 = 262,144$ Cartesian grid in a $60.0\,\mathrm{pc}$ ($0.060\,\mathrm{kpc}$) open-boundary cubic box; `hsml = dx = 0.0009375 kpc` ($0.9375\,\mathrm{pc}$). The Well resamples DISPH SPH outputs onto a $64^3$ Eulerian grid, smoothing sub-parsec shock substructure.
- **Native vs. derived fields:** `temp_k` and unit-scaled `vx_kms, vy_kms, vz_kms` ($v_u = \sqrt{G M_u / L_u} = 8.46652\,\mathrm{km\,s^{-1}}$ for $M_u = 10^6\,M_\odot$, $L_u = 60\,\mathrm{pc}$, $G = 1$) come from native HDF5 fields. `nh_cm3` is derived from `t0_fields/density` assuming constant $X_H = 0.76$; `mass_msun` is derived per voxel as `density * (1e6 Msun / 64^3)`.
- **Metallicity & ionization:** `z_zsun` broadcasts the scalar simulation parameter `Z = 1.0 Zsun` uniformly (no spatially resolved metallicity or SN ejecta enrichment). `x_hi` is absent in HDF5 and written as `0.0` so HaloSight `cgs-core` evaluates neutral hydrogen via CLOUDY equilibrium (`hi_source = "cloudy_table"`).
- **Solar-scaled abundances & omitted blocks:** Per-cell `element_abundances` (`CGS1_FLAG_ELEMENT_ABUNDANCES` unset $\rightarrow$ `abundance_source = "solar_scaled_Z"`), `ne_cm3`, `bfield_ug`, `sfr_msun_yr`, `dust_msun`, stars, and black holes are absent in the upstream pure-hydro HDF5 and omitted.
- **CGS1 header & coordinates:** `code_id = 5` (`AthenaPP` for `sf_gas_model = None`, `is_cartesian_grid = true`), `flags = 3072` (`VSYS | FILE_BASIS`). Both live HF `gas.cgs1` bundles (`aa71a990...` for `t=29` and `ee11ac07...` for `t=58`) scale `dimensions/{x,y,z}` in `[-1, 1]` by `half_kpc = 0.030 kpc` as recorded in their `manifest.json`; subsequent repo commit `70084d49` updated `scripts/convert_the_well_ism.py` to cell-centered `dx^3` voxel tiling (`-0.030 + (i + 0.5) * dx`).

## Portal & Server Discovery

- **ISM Portal Metadata & Credits:** Wired into [`portals/ism/data/galaxies.json`](../../portals/ism/data/galaxies.json) (`real_cell_bundles`) and [`portals/ism/index.html`](../../portals/ism/index.html) (`DATA.galaxies.real_cell_bundles` and `#lic-real-cells` inside `#pop-licence`) without removing or modifying any of the six existing `tanmay-starslab/ism-atlas-3d` volumes.
- **Hosted Raycast Resolution:** [`crates/cgs-server/src/hosted_raycast.rs`](../../crates/cgs-server/src/hosted_raycast.rs) resolves `supernova_explosion_64_t29` and `supernova_explosion_64_t58` (both `ism-` prefixed and unprefixed) directly to `https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{raw_id}/gas.cgs1`.

## Code

<https://github.com/tanmay-starslab/halosight> (MIT, code only).
