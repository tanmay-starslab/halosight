---
license: other
license_name: upstream-simulation-terms
license_link: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source
pretty_name: ICM 400 kpc bricked gas-cell packs, icm-cells-0
---

# ICM 400 kpc bricked gas-cell packs (`tanmay-starslab/icm-cells-0`)

Bricked real gas-cell packs (`cgs-bricked/1`: `gas.cgsb`, `gas.cgsb-idx`, and `gas.cgsb.json` with per-brick `brick_max_map_h_kpc` map index) for the 400 kpc spherical cutouts of 362 z = 0 galaxy clusters (35.55 GB across 1,086 files; 421,912,920 gas cells in 1,648,275 Morton-ordered bricks of up to 256 cells): 352 TNG-Cluster halos (35.16 GB, 417,210,183 cells, 1,629,945 bricks) and 10 SIMBA-100 halos (396.28 MB, 4,702,737 cells, 18,374 bricks). Used by HaloSight for HTTP range-read 2D field maps and custom sightlines without downloading full cluster snapshots; the 20 TNG300-1 ICM halos use their `gas.cgs1` bundles in `tanmay-starslab/tng-illustris-z0-web-0`, while sightline libraries and 3D cubes remain in `icm-atlas-web-{0,1}` and `icm-atlas-3d-{0,1}`.

## Data terms

These are derived 400 kpc gas-cell packs built from public simulation cutouts. HaloSight's MIT licence covers its code only. The data keep the terms of the simulations they come from; this card records what each publisher's own page says and does not add a licence. Full record with sources and dates: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source

- TNG-Cluster: no licence stated. Asks for citation of Nelson et al. (2024), A&A 686, A157, and Nelson et al. (2019a), and the name "TNG-Cluster" (source: https://www.tng-project.org/data/cluster/, read 2026-12-16).
- SIMBA: terms not found on http://simba.roe.ac.uk/ (read 2026-12-16): ask the owners. Davé et al. (2019), MNRAS 486, 2827 is cited by convention.

## Please cite

- Nelson et al. (2024), A&A 686, A157
- Nelson et al. (2019a), ComAC 6, 2, arXiv:1812.05609
- Dave et al. (2019), MNRAS 486, 2827 (SIMBA)

## Code

https://github.com/tanmay-starslab/halosight (MIT, code only).
