# Dataset cards

Ready-to-upload `README.md` cards for Hugging Face datasets, one file per dataset. They are not uploaded yet: the owner decides. Each states the publisher's own data terms with the source and the date read, or says "terms not found". The full record is `USEOFDATA.md` Section 7. A new dataset adds a card here (see `docs/ADDING_A_DATASET.md`).

- [auriga-z0-web-0](auriga-z0-web-0.md) Auriga z=0 CGM explorer web pack
- [dreams-cdm-sb5-optb-0](dreams-cdm-sb5-optb-0.md) DREAMS CDM SB5 Milky Way zoom-ins, derived products for the CGM tab (7 galaxies; live card)
- [dreams-cdm-sb5-optb-1](dreams-cdm-sb5-optb-1.md) DREAMS CDM SB5, shard 1 of the processed packs (no catalog object yet; live card)
- [dreams-wdm-sb4-optb-0](dreams-wdm-sb4-optb-0.md) DREAMS WDM SB4 Milky Way zoom-ins, derived products for the CGM tab (5 galaxies; live card)
- [icm-atlas-3d-0](icm-atlas-3d-0.md) ICM galaxy-cluster atlas, icm-atlas-3d-0
- [icm-atlas-3d-1](icm-atlas-3d-1.md) ICM galaxy-cluster atlas, icm-atlas-3d-1
- [icm-atlas-derived-0](icm-atlas-derived-0.md) ICM atlas derived cubes
- [icm-atlas-web-0](icm-atlas-web-0.md) ICM galaxy-cluster atlas, icm-atlas-web-0
- [icm-atlas-web-1](icm-atlas-web-1.md) ICM galaxy-cluster atlas, icm-atlas-web-1
- [icm-cells-0](icm-cells-0.md) ICM 400 kpc bricked gas-cell packs, icm-cells-0
- [igm-atlas-data](igm-atlas-data.md) IGM cosmic-web atlas
- [ism-atlas-3d](ism-atlas-3d.md) Multiphase ISM 3D and sightline atlas (retired from the app on 2026-12-21; dataset kept)
- [ism-fire2-web-0](ism-fire2-web-0.md) FIRE-2 public release, 7 gas patches at z = 0 (live card; README says CC BY 4.0, file headers ask for approval, both quoted)
- [ism-silcc-web-0](ism-silcc-web-0.md) SILCC data releases, 8 cubes of native cells (live card; no licence stated upstream)
- [ism-starforge-web-0](ism-starforge-web-0.md) STARFORGE v1.2, 7 whole-box snapshots (no licence stated upstream; differs from the live card in one sentence: 61 per cent, not half, for `starforge_m2e4_r1_isrf1e4_s1200`)
- [ism-tigress-web-0](ism-tigress-web-0.md) TIGRESS R8 public release, 6 cutouts of 128^3 native cells (live card; CC BY 4.0)
- [ism-the-well-web-0](ism-the-well-web-0.md) HaloSight ISM real 3D simulation bundles (The Well `supernova_explosion_64` `t=29`/`t=58`, `turbulence_gravity_cooling` `t=49` `rho0=4.45`/`44.5`/`0.445`, Wibking-Krumholz 2023 GIZMO `wibking_mhd570_solar_circle` & `wibking_hydro1000_solar_circle`, CosmicGrain II GADGET-4 `cosmicgrain_cg10_z0`, & Dhandha, Faes & Smith 2024 AREPO `bundle_dhandha_m57_s1000` & `bundle_dhandha_s57_s1000`, CC-BY-4.0)
- [public-sims-web-0](public-sims-web-0.md) AGORA and CAMELS CGM explorer web pack
- [tng50-mwm31-cutouts](tng50-mwm31-cutouts.md) TNG50-1 MW and M31 analogue slim cutouts
- [tng50-sub488530-cgm](tng50-sub488530-cgm.md) TNG50-1 subhalo 488530 CGM cutout
- [tng50-sub488530-native](tng50-sub488530-native.md) TNG50-1 subhalo 488530 native gas pack

## Owner upload checklist (live Hugging Face diffs)

- `auriga-z0-web-0`: live card currently has copy-pasted IllustrisTNG terms (`license_name: illustristng-data-terms`, `license_link: https://www.tng-project.org/data/docs/background/#citation`) and stale size `69.52 GB`; drafted card replaces them with Auriga terms (`license_name: upstream-simulation-terms`) and `125.06 GB`.
- `icm-atlas-derived-0`: live card says `license: mit`. That cannot grant more than the upstream terms allow, so the drafted card sets `license: other`.
- `igm-atlas-data`: live card says `license: cc-by-4.0`. That cannot grant more than the upstream terms allow, so the drafted card sets `license: other`.
- `ism-atlas-3d`: live card says `license: mit`. That cannot grant more than the upstream terms allow, so the drafted card sets `license: other`.
- `tng50-sub488530-cgm`, `tng50-sub488530-native`: no live `README.md` on Hugging Face yet (404).
- All 9 existing live cards (`tng50-mwm31-cutouts`, `public-sims-web-0`, `icm-atlas-web-0`, `icm-atlas-3d-0`, `igm-atlas-data`, `icm-atlas-web-1`, `icm-atlas-3d-1`, `ism-atlas-3d`, `icm-atlas-derived-0`): drafted cards add arXiv/DOI citations missing from the live cards.
