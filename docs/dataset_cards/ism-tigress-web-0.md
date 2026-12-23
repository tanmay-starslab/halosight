---
license: cc-by-4.0
pretty_name: HaloSight ISM Real Simulation Cutouts (TIGRESS R8 public data release)
tags:
  - astrophysics
  - interstellar-medium
  - magnetohydrodynamics
  - supernova-feedback
  - athena
  - tigress
  - 3d-simulation
  - halosight
---

# HaloSight ISM real simulation cutouts: TIGRESS R8 (`tanmay-starslab/ism-tigress-web-0`)

Six cubic cutouts of **native simulation cells** from the public TIGRESS data release, converted to HaloSight's `CGS1` v4
cell format with gzip preview cubes. They are derived products hosted for [HaloSight](https://github.com/tanmay-starslab/halosight)
(ISM picker, 3D view, sightlines and 2D maps computed from these cells). **They are removed on request**: open an issue on the
HaloSight repository or contact the HaloSight maintainer.

Nothing here is synthetic or analytic. Every cell is a cell of the simulation, at the resolution it was run at (no resampling).

## Source, licence and credit

- **Data**: Chang-Goo Kim, Eve Ostriker, Munan Gong, and Jeong-Gyu Kim. 2022. "TIGRESS simulation data." [Dataset] Version 1.0.
  Princeton University. <https://doi.org/10.34770/ackh-7y71>
- **Publisher's terms**, quoted from the README shipped with the release (`globus_README_astro-tigress.txt`, read 2026-12-22):

  ```
  * License:
    * Title: Creative Commons Attribution 4.0 International (CC BY 4.0)
    * Specification: <https://creativecommons.org/licenses/by/4.0/>
  ```

  The Princeton Data Commons record (<https://datacommons.princeton.edu/discovery/catalog/doi-10-34770-ackh-7y71>) lists the rights as
  "Creative Commons Attribution 4.0 International" (identifier "CC BY"); DataCite lists `cc-by-4.0`.
- **Citations requested by the release** (same README):

  ```
  * If you make use of only the MHD data, please cite:
    Chang-Goo Kim and Eve C. Ostriker 2017 ApJ 846 133
    <https://doi.org/10.3847/1538-4357/aa8599>.
  * If you make use of MHD_PI data, please also cite:
    Erin Kado-Fong et al 2020 ApJ 897 143 <https://doi.org/10.3847/1538-4357/ab9abd>.
  ```
- **Credit**: the TIGRESS team (C.-G. Kim, E. C. Ostriker and collaborators, Princeton University). The simulations were run with the
  Athena code. Reading conventions and the temperature table come from the team's
  [astro-tigress](https://github.com/PrincetonUniversity/astro-tigress) package (commit `462ccf77b5a2`); its `coolftn.txt` is used for
  the conversion and is not redistributed here.
- The release contains only the solar-neighbourhood model **R8** (resolutions 4 pc and 2 pc). The other TIGRESS environments and
  TIGRESS-NCR are not in it and are not here.

If you use these files, cite the data release and the papers above, not HaloSight alone.

## Objects

| object | model, file kind | snapshot | time [Myr] | cutout in the simulation box [pc] | cell [pc] | cells | gas mass [Msun] | median n_H [cm^-3] | median T [K] | median B [uG] |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|
| `tigress_r8_4pc_s0240_midplane` | R8_4pc `MHD` | 240 | 234.7 | x [-256, 256], y [-256, 256], z [-256, 256] | 4 | 2,097,152 | 2.284e+06 | 0.257 | 8.64e+03 | 2.91 |
| `tigress_r8_4pc_s0280_midplane` | R8_4pc `MHD` | 280 | 273.8 | x [-256, 256], y [-256, 256], z [-256, 256] | 4 | 2,097,152 | 4.04e+06 | 0.423 | 7.53e+03 | 4.46 |
| `tigress_r8_4pc_s0370_midplane` | R8_4pc `MHD` | 370 | 361.8 | x [-256, 256], y [-256, 256], z [-256, 256] | 4 | 2,097,152 | 2.146e+06 | 0.23 | 6.16e+03 | 4.26 |
| `tigress_r8_2pc_s0300_midplane` | R8_2pc `MHD` | 300 | 293.3 | x [-128, 128], y [-128, 128], z [-128, 128] | 2 | 2,097,152 | 2.692e+05 | 0.182 | 7.58e+03 | 3.54 |
| `tigress_r8_4pc_s0300_pi_midplane` | R8_4pc `MHD_PI` | 300 | 293.3 | x [-256, 256], y [-256, 256], z [-256, 256] | 4 | 2,097,152 | 1.615e+06 | 0.184 | 8.2e+03 | 2.83 |
| `tigress_r8_4pc_s0300_pi_extraplanar` | R8_4pc `MHD_PI` | 300 | 293.3 | x [-256, 256], y [-256, 256], z [512, 1024] | 4 | 2,097,152 | 5.024e+04 | 0.000335 | 1.41e+06 | 0.237 |

The `MHD` files cover |z| < 512 pc; the `MHD_PI` file covers the full height (|z| < 3584 pc) and adds the neutral hydrogen fraction from
ultraviolet radiative transfer in post-processing. The 4 pc snapshots were chosen from the model's history file (`R8_4pc.hst`): of the
released snapshots, 240 has the highest 10 Myr star formation rate, 280 shares the largest box-wide hot-gas volume fraction, and 370 has a
low star formation rate with the largest cold and unstable gas fractions. Those are box-wide numbers; the phase mix inside each cutout
differs (see `summary_stats` in each `manifest.json`). The extraplanar object samples the layer above the small `MHD` box. Every cutout
is centred on x = y = 0; this is a fixed choice, not a selection by content.

## What was changed

1. A cube of 128^3 native cells was cut from each file. The simulation box is shearing-periodic; the cutout is not periodic.
2. Coordinates are relative to the cutout centre, in kpc. Cells are stored x-fastest.
3. Code units were converted with the release's conventions (`muH = 1.4271`, `mH = 1.008 u`): `nh_cm3` is the code density,
   `mass_msun = density * muH * mH * dx^3`, magnetic field in microgauss (`B_code * sqrt(4 pi * muH * mH * (km/s)^2) / 1e-6`), velocity in km/s.
4. Temperature is **derived**, not stored: `T = mu(T1) * T1` with `T1 = (pressure / density) * mH * (km/s)^2 / k_B` and the `T1 -> T`
   table of astro-tigress (`coolftn.txt`).
5. For `MHD_PI`: `x_hi` is `specific_scalar[0]`, which the astro-tigress documentation (`docs/read_data_3-MHD_PI.ipynb`) describes as
   "the equilibrium HI fraction" obtained "by balancing radiative recombination with collisional ionization + photoionization", with
   cosmic-ray ionization not considered; `ne_cm3 = nh_cm3 * (1 - x_hi)` (electrons from hydrogen only, as in that notebook).
6. Not ingested: `gravitational_potential` and the three `specific_scalar` fields of the `MHD` files. They are in the files, but the
   release documentation (its README, the astro-tigress README, `docs/read_data_1-MHD.ipynb`, `docs/read_data_3-MHD_PI.ipynb`) lists
   only `density`, `velocity`, `pressure` and `cell_centered_B` for `MHD` files and does not say what they are. Star particles are
   not ingested either.
7. Preview cubes (`viz/`) are the same native grid as u8 (log10 for n_H, T, |B|; linear and clipped at +-200 km/s for velocities).

## Caveats

- **Metallicity is assumed**: `z_zsun = 1.0` in every cell. The simulation uses solar-metallicity cooling; no per-cell metallicity is ingested.
- **Hydrogen mass fraction is 0.7007** (1 / 1.4271), not the 0.76 HaloSight assumes by default for other data. HaloSight's 2D
  hydrogen column maps were, as of 2026-12-22, built from cell masses with 0.76 and the proton mass, so they read 8.5% high for these
  objects (factor 0.76 * muH * mH / m_p = 1.0854; measured on a 2048 px map). Sightline columns use `nh_cm3` directly and are not affected.
- Velocities are in the shearing-box frame and include the background shear `v_y = -q Omega x` (q = 1, Omega = 28 km/s/kpc).
- `MHD` objects carry no neutral fraction (`x_hi = 0`): HaloSight then takes H I from its CLOUDY equilibrium table. `MHD_PI` objects use the post-processed equilibrium neutral fraction of the release (no cosmic-ray ionization).
- Ion columns computed by HaloSight from these cells use its own ionization tables and solar abundance ratios; they are HaloSight results, not TIGRESS results.
- Preview cubes are 8-bit: values outside the stretch are clipped (fractions are in each `viz/manifest_v2.json`).
- There is one cube level (L0, the native grid). No finer level exists because nothing finer than the native cells exists.

## Files

| path | content | bytes | sha256 |
|---|---|---:|---|
| `tigress_r8_4pc_s0240_midplane/gas.cgs1` | CGS1 v4 gas cells (flags 3073, code_id 5) | `125829368` | `6f3c930018149a7e0eacc3fdd9632455a97a007ec3a25dd5fa64136548809c73` |
| `tigress_r8_4pc_s0240_midplane/manifest.json` | provenance, units, field notes, statistics | `6110` | `35d9c5db14f57729456ad8bbd96e291c610e8f27f712d585d1c601d242309d5b` |
| `tigress_r8_4pc_s0240_midplane/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14024` | `e4af492cb971a034809c64298b4145265891b58f8cfc543d246b3302a8366fb5` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/nH.46ead4d1e8b5.u8.gz` | u8 cube, gzip | `1457319` | `366ebca32cd2547e1bcc43fd2e216f4b1ade81edce74703852851d186f964999` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/T.8f249cb0152c.u8.gz` | u8 cube, gzip | `543994` | `6dfeec103503c71f232dc52a117380e5849df82ddbe72ba11b5571e2db19524f` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/Bmag.17862dbe348d.u8.gz` | u8 cube, gzip | `1219633` | `a157ef611bff0a6d12e0d0d0c57fdea320d23c636f64f59e179fa00be62e27af` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/vx.47da715b3486.u8.gz` | u8 cube, gzip | `607976` | `7358181d8807a70bd08cb02981f71a53c9bea9e9306f2287a741948963badf9c` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/vy.74774b83badd.u8.gz` | u8 cube, gzip | `604258` | `e07783d7abc3e87fea26ad5b310d05750589362371666a5b5805aa11cefd53ce` |
| `tigress_r8_4pc_s0240_midplane/viz/gas/L0/vz.961f3251eac2.u8.gz` | u8 cube, gzip | `635534` | `9dbb9f48eed17880fd1841cf813d561f541c3fd906aa79b087c28e24e70adea7` |
| `tigress_r8_4pc_s0240_midplane/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |
| `tigress_r8_4pc_s0280_midplane/gas.cgs1` | CGS1 v4 gas cells (flags 3073, code_id 5) | `125829368` | `3ee6bfa2df13b7219019211455a9b3064a9337001aad13b1412ee0abe8a306fe` |
| `tigress_r8_4pc_s0280_midplane/manifest.json` | provenance, units, field notes, statistics | `6118` | `f38056af8681564c4eb9806adcb8b9a139e75c86cffd5c6a93693cc34392cd67` |
| `tigress_r8_4pc_s0280_midplane/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14053` | `10d1b14c42d645d2cb143c60ccd346add5f9ef0f5d000c5c2677b5e9980a4d4a` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/nH.bff85a8e0954.u8.gz` | u8 cube, gzip | `1311774` | `f03f0708e10894d0c3c3c0a1f90fdcb3aad181b8cca6e01ec7a2c7b143e6b65d` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/T.dbdc27d70a38.u8.gz` | u8 cube, gzip | `760234` | `83795b12c7f6fe59ac1f4c0766480e827834d1c390c20282b4d38210b5db2772` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/Bmag.a3623d8d35cf.u8.gz` | u8 cube, gzip | `1033315` | `f70d31994432ff8988d1b51f271d434bcc06910d316f1e35add7163cddab4d5e` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/vx.f6bd6d25cec3.u8.gz` | u8 cube, gzip | `740406` | `62d0a9bb468cfa7572237347778db5ee1f03d8b15889eb84c7389690aae9b87d` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/vy.659d8c1f98f0.u8.gz` | u8 cube, gzip | `749782` | `d8a132b517cb18fa234dfb1af0341965075275d99f4e2c6968d07ea68e40f9eb` |
| `tigress_r8_4pc_s0280_midplane/viz/gas/L0/vz.5afb491201ca.u8.gz` | u8 cube, gzip | `757918` | `b853e7e4ea2f61eaa34548525e13f5c0ad792b5ff2886128d2fb01e02c289bbf` |
| `tigress_r8_4pc_s0280_midplane/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |
| `tigress_r8_4pc_s0370_midplane/gas.cgs1` | CGS1 v4 gas cells (flags 3073, code_id 5) | `125829368` | `9b13c77edad98ed6fbf4a58c1a2b4cc387f5577288a151bc3918bd83dc4e460e` |
| `tigress_r8_4pc_s0370_midplane/manifest.json` | provenance, units, field notes, statistics | `6114` | `1da879c5dda12ee00a026066b27a8d78d57d10caa4b3d0b7b58679c75755f7af` |
| `tigress_r8_4pc_s0370_midplane/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14060` | `ef7a84fba3dcffe2873d1f9667bc62cb6220f2a4189c0a032f735d5448e4b419` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/nH.32717dc07bff.u8.gz` | u8 cube, gzip | `1275594` | `0d7bda8717baf38b4c7e621b41451104b45ab14f497d5cc1c0fbaff84b7cc304` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/T.d78bcb2c6370.u8.gz` | u8 cube, gzip | `1120307` | `2a3c503ae5aad8a2e1ef6b2a851ebd51a78158b15655d11ee54eebdf8fd0b02a` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/Bmag.41bad75ec25e.u8.gz` | u8 cube, gzip | `1144747` | `247cbbd88f5082d676869282e1b4d18047299a25fec2381519fb0eae5fe83b69` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/vx.babf3a5032a0.u8.gz` | u8 cube, gzip | `773801` | `2b762d06784cd3d7d757b6789352521516a1d3064da455c4f71bf47a01431291` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/vy.7bc2d951d749.u8.gz` | u8 cube, gzip | `857187` | `f5a2f9f92eb573986c1b06911d0d05c2bee89fa92bb0b48dd31cd86adbf4a214` |
| `tigress_r8_4pc_s0370_midplane/viz/gas/L0/vz.6cb699aed0f0.u8.gz` | u8 cube, gzip | `864763` | `6845804c1c92b03c6735acad30b55eb0795e73c6453afc4139b17c9363b64067` |
| `tigress_r8_4pc_s0370_midplane/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |
| `tigress_r8_2pc_s0300_midplane/gas.cgs1` | CGS1 v4 gas cells (flags 3073, code_id 5) | `125829368` | `1ba9de11364f20b8d7563a56f9b169331671aa1846e315324b014635910e0ffd` |
| `tigress_r8_2pc_s0300_midplane/manifest.json` | provenance, units, field notes, statistics | `6125` | `f7076635adb1f513987df454e8b6dcc54c74b989f9f9df89847c50d4ae8f07f4` |
| `tigress_r8_2pc_s0300_midplane/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14052` | `7efaa03f264e70657322b54c8e78487d30be8d3bc9b3cdab269f83578fd49523` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/nH.c8ace9615f0f.u8.gz` | u8 cube, gzip | `964111` | `b14fd3edc43cd76b55f0377a0b2f7e94577849f42de4ac928bb97aa4de7c24b6` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/T.3719d1ba3f94.u8.gz` | u8 cube, gzip | `837586` | `f5a7d0dc58a03776f02dbb5486034c2644369adac5284c43162fec36347654e5` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/Bmag.d2b0fca93e46.u8.gz` | u8 cube, gzip | `884340` | `cb5ebf9d9dda0217a40ee91cd12908b12fc6556696f4122b0a32cf6008041708` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/vx.0cc44cc92986.u8.gz` | u8 cube, gzip | `754681` | `fb7b1d9b1d96c6944e4eb675a1b42cc01f3cbd7f72b84bab533e990865ef1fae` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/vy.4f424713a431.u8.gz` | u8 cube, gzip | `786206` | `d5c6a3e42d4d505ca6e7bfd5658107905e83590ffb545b5c9fe5c8a4c152de18` |
| `tigress_r8_2pc_s0300_midplane/viz/gas/L0/vz.9019cfd18efe.u8.gz` | u8 cube, gzip | `583015` | `5fd58acd23e6da68cc88184d32eb1c918a979c079d8ae3e3e1f4f238d4b7be89` |
| `tigress_r8_2pc_s0300_midplane/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |
| `tigress_r8_4pc_s0300_pi_midplane/gas.cgs1` | CGS1 v4 gas cells (flags 3075, code_id 5) | `134217976` | `c295661a77df61d7b3b360ac104961756b7952eec6b22363d4fc6a274111e25c` |
| `tigress_r8_4pc_s0300_pi_midplane/manifest.json` | provenance, units, field notes, statistics | `6268` | `6a790a1dea7b94997ae1e13842fc819756d9986a3b4668d9bb2c8dcad9cbd93a` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14062` | `664ba11959119d291ffbe0b2a3bf68a8fc6cf6347ecdc934bf1727fd6cb86f39` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/nH.ea93eb30abf1.u8.gz` | u8 cube, gzip | `1104318` | `a2b7e019d16a1006a002816204beb01d1fedac1958e576d0063113dd3c06f217` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/T.39fb9b176ae7.u8.gz` | u8 cube, gzip | `797144` | `206fd847fc55b3cb3a95e2ab9574fd7ad059a1c49c17f77c61fddeac5e517fe4` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/Bmag.865702089123.u8.gz` | u8 cube, gzip | `919313` | `73ae15533ff151c7b28005b734e71010240f0f29da0866b8bf787cdec9c70f9f` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/vx.80d395b47ec2.u8.gz` | u8 cube, gzip | `746819` | `6541b311a0b6ee7d8112df507bdc3041c65e761dfcd09c5f2c6ca31f76b8ea07` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/vy.aca2d6fb0c2b.u8.gz` | u8 cube, gzip | `801635` | `bbf191bbc4ff747de67a72e4499c4f111f6e2173ff29ecf120ffea69503337d1` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/gas/L0/vz.f69e7f514259.u8.gz` | u8 cube, gzip | `702327` | `26a8058d821432ac5e2dbf3424cbf67fea12d8d6c36437de95fe8cb378f18854` |
| `tigress_r8_4pc_s0300_pi_midplane/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |
| `tigress_r8_4pc_s0300_pi_extraplanar/gas.cgs1` | CGS1 v4 gas cells (flags 3075, code_id 5) | `134217976` | `a7851ab07b71f663b4913171ced020584b5ac99c86851a3c403d7704d4a39e2e` |
| `tigress_r8_4pc_s0300_pi_extraplanar/manifest.json` | provenance, units, field notes, statistics | `6290` | `d14418f46d6b5dfd121d1c32191804b6459eedd23f00648c4256e5e46a843efe` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/manifest_v2.json` | tng50-viz/2 manifest, L0 128^3, fields nH, T, Bmag, vx, vy, vz | `14060` | `73fecdf3447296ec6bf5f02d716b05268f016c29686d06137958a5dc3355953a` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/nH.2363810a8b02.u8.gz` | u8 cube, gzip | `1468520` | `3709c4fb7ab5cb7ff99db60e0fab78b6e328982ca624132b6e46d624faae93ed` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/T.2e7b8346538f.u8.gz` | u8 cube, gzip | `1411205` | `f87ebab138f4280c5a5a9e97d431d781809251e7ac4c329b71368abcd5c40acd` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/Bmag.5444bf73e1bf.u8.gz` | u8 cube, gzip | `1681803` | `1bbde0e548e4715647e80e61272c2bffa6fcd6f86d1a6fc2267acea4f23f26fb` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/vx.ff86862f8cc8.u8.gz` | u8 cube, gzip | `1166840` | `f2de4a97af045447b6513dc53529187088913d9c15433bea64975b7fef3e2186` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/vy.ed516fb52454.u8.gz` | u8 cube, gzip | `1396140` | `c7d5a608118e7b93a962511074ee51814c2592289938da447379fc2c589edfac` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/gas/L0/vz.130b12a26596.u8.gz` | u8 cube, gzip | `1287873` | `fdccb7a893e07f4588f60a32eab310b7ec7fffc5b840634750f45c5418680b07` |
| `tigress_r8_4pc_s0300_pi_extraplanar/viz/luts/luts.json` | colour tables | `12005` | `3c6ced143607cbf68a5d79642ebfabda563aada2aed0ecbe921c5ab42166f597` |

Upstream files (downloaded from `https://g-ef94ef.f0ad1.36fe.data.globus.org/10.34770/ackh-7y71/330/`):

| upstream file | bytes | sha256 |
|---|---:|---|
| `R8_4pc/0240/MHD/R8_4pc.0240.vtk` | `805306993` | `539a4bf5200930a4046d22cc13bbc3c58fcd0569d947eb842e5d4bc4d79708cd` |
| `R8_4pc/0280/MHD/R8_4pc.0280.vtk` | `805306993` | `cc7de02386ff4b520c103fd8783b642480d293bcf2cb907de1ff454178e3025b` |
| `R8_4pc/0370/MHD/R8_4pc.0370.vtk` | `805306993` | `b8bc6a03aa01bcbb89b719f59486c4c91d2192cfba2fc88beca8c28da19dd2e5` |
| `R8_2pc/0300/MHD/R8_2pc.0300.vtk` | `6442451570` | `06125ffc7f5de8fa103358079c74087f905090130ca6258637b0ff6ddd08db71` |
| `R8_4pc/0300/MHD_PI/R8_4pc.0300.vtk` | `4227858884` | `1b19984bff95537c0526621fb96e247318555e243a33693fa9548549f757e299` |

## Checks before upload

Against the raw file each object was cut from (independent reader, relative differences):

| object | mass | volume | worst percentile (n_H, T, speed, B, x_HI, n_e; 0.1 to 99.9) | cube decode error / half u8 step | cube mass after 8-bit clipping |
|---|---:|---:|---:|---:|---:|
| `tigress_r8_4pc_s0240_midplane` | 1.7e-11 | 9.4e-12 | 5.4e-08 | 1.00 | -0.026 |
| `tigress_r8_4pc_s0280_midplane` | 5.8e-12 | 1.5e-11 | 3.3e-08 | 1.00 | -0.025 |
| `tigress_r8_4pc_s0370_midplane` | 5.9e-11 | -1.8e-11 | 4.7e-08 | 1.00 | -0.026 |
| `tigress_r8_2pc_s0300_midplane` | 5.0e-12 | 2.0e-11 | 4.0e-08 | 1.00 | -0.043 |
| `tigress_r8_4pc_s0300_pi_midplane` | 2.3e-11 | 2.7e-12 | 4.6e-08 | 1.00 | -0.028 |
| `tigress_r8_4pc_s0300_pi_extraplanar` | 1.9e-11 | 2.4e-11 | 4.9e-08 | 1.00 | -0.011 |

The converter is `scripts/convert_tigress_ism.py` in the HaloSight repository; each `manifest.json` records the command, the converter
hash and the upstream file hash.
