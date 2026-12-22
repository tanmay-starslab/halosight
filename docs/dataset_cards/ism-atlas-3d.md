---
license: other
license_name: upstream-simulation-terms
license_link: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source
pretty_name: Multiphase ISM 3D and sightline atlas
---

# Multiphase ISM 3D and sightline atlas (`tanmay-starslab/ism-atlas-3d`)

**Status: retired from the HaloSight app on 2026-12-21.** The ISM picker now lists real simulation outputs only ([ism-the-well-web-0](ism-the-well-web-0.md)); old links to these volumes open the default real ISM object. This dataset is kept on Hugging Face unchanged and is no longer read by the app. The six volumes are synthetic presets: `tngsight/ingest.py` of the multiphase-ism repository builds each from a seeded random turbulence field (`synthesize_*` functions), and they are named after the simulation projects whose regime they imitate. They are not outputs of those simulations.

Six ISM and sub-ISM volumes (50 pc to 1 kpc boxes) named after RTML-Athena++, Gronke-Oh / Cholla cloud crushing, STARFORGE / SILCC, TIGRESS superbubble, McCourt-Gronke mist and TIGRESS-ISM, each with 3D cubes (L0 to L4, S0 to S4) and 120 sightlines (720 in total).

## Data terms

These are derived visualisation and sightline products. HaloSight's MIT licence covers its code only. The data keep the terms of the simulations they come from; this card records what each publisher's own page says and does not add a licence. Full record with sources and dates: https://github.com/tanmay-starslab/halosight/blob/main/USEOFDATA.md#7-data-use-terms-by-source

- Provenance (found 2026-12-22): synthetic, see the status note above. No simulation data are redistributed in this dataset, so no upstream data terms apply to it. The papers below describe the physical regimes the presets imitate; they are not the source of these volumes.

## Please cite

- Kim & Ostriker (2017), ApJ 846, 133, DOI: 10.3847/1538-4357/aa8599 (TIGRESS)
- Walch et al. (2015), MNRAS 454, 246, DOI: 10.1093/mnras/stv1975 (SILCC)
- Grudic et al. (2021), MNRAS 506, 2199, DOI: 10.1093/mnras/stab1347 (STARFORGE)
- Gronke & Oh (2018), MNRAS 480, L111, DOI: 10.1093/mnrasl/sly131
- McCourt et al. (2018), MNRAS 473, 5407, DOI: 10.1093/mnras/stx2687

## Code

https://github.com/tanmay-starslab/halosight (MIT, code only).
