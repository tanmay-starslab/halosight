---
license: other
license_name: upstream-simulation-terms
license_link: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source
pretty_name: ICM atlas derived cubes
---

# ICM atlas derived cubes (`tanmay-starslab/icm-atlas-derived-0`)

Derived 3D gas cubes (density, O VIII, thermal pressure, entropy, line-of-sight velocity dispersion) for 362 clusters (352 TNG-Cluster and 10 SIMBA-100; 123.49 GB), on the boxes of icm-atlas-3d-0 and icm-atlas-3d-1 (4000, 1000, 250, 62.5 and 15 kpc). Each object has `viz/manifest_v2.json` with only the new fields. Referenced via per-field `base_url` from `icm-atlas-web-0` and `icm-atlas-web-1` manifests for the extra ICM fields in the 3D view.

## Data terms

These are derived visualisation and sightline products. HaloSight's MIT licence covers its code only. The data keep the terms of the simulations they come from; this card records what each publisher's own page says and does not add a licence. Full record with sources and dates: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source

- TNG-Cluster: no licence stated. Asks for citation of Nelson et al. (2024), A&A 686, A157, and Nelson et al. (2019a), and the name "TNG-Cluster" (source: https://www.tng-project.org/data/cluster/, read 2026-12-16).
- SIMBA: terms not found on http://simba.roe.ac.uk/ (read 2026-12-16): ask the owners. Davé et al. (2019), MNRAS 486, 2827 is cited by convention.

## Please cite

- Nelson et al. (2024), A&A 686, A157
- Nelson et al. (2019a), ComAC 6, 2, arXiv:1812.05609
- Dave et al. (2019), MNRAS 486, 2827 (SIMBA)

## Code

https://github.com/tanmay-starslab/halosight (MIT, code only).


Note for the owner: the live card says `license: mit`. That cannot grant more than the upstream terms allow, so this card says `other`.
