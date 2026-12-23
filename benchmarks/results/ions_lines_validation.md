# Ions and lines: HaloSight against yt/Trident on the same cells

Written by `scripts/validate_ions_lines.py` at commit `6aa04d147`. 20 lines of 9 elements on 3 rays through `cutout_slim_R400_sub488530.hdf5`. Trident 1.4.2, yt 4.4.1, table `hm2012_ss_hr.h5`.

Arm A is Trident's own model (HM2012 table, its abundances and atomic data): a physical difference, reported. Arm B is Trident's synthesis fed HaloSight's densities and atomic data: asserted to 2% in equivalent width above 1 mA. Closure is this script's own sum of HaloSight's per-cell density against the server's column. H I follows the snapshot's neutral fraction in HaloSight and the table in Trident, so its arm A rows compare two H I sources (open markers in the figure; the table-to-table H I columns are listed below). A line that is black across the whole velocity window has no arm B entry: its equivalent width is the window's in any code.

## b = 20 kpc: 227 cells, log N_H = 21.04

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 20.93 | 20.65 | +0.27 | 4867.59 | 4813.85 | 0.4164 | 0.416 | +0.0000 | 4867.59 |  |
| H I 1025 | engine_ion | hydrogen | 20.93 | 20.65 | +0.27 | 2811.83 | 1648.79 | 0.07914 | 0.0791 | +0.0000 | 2812.04 | -0.01% |
| C II 1334 | engine_ion | tracked | 17.14 | 17.27 | -0.12 | 1121.52 | 1130.62 | 0.128 | 0.129 | +0.0000 | 1121.74 | -0.02% |
| C III 977 | engine_ion | tracked | 15.89 | 16.32 | -0.42 | 819.19 | 859.02 | 0.757 | 0.7586 | +0.0000 | 818.90 | +0.03% |
| C IV 1548 | engine_ion | tracked | 14.73 | 14.96 | -0.24 | 404.58 | 478.02 | 0.1899 | 0.19 | +0.0000 | 404.64 | -0.02% |
| N II 1083 | stage_table | tracked | 15.98 | 16.56 | -0.58 | 792.34 | 870.68 | 0.111 | 0.111 | +0.0000 | 792.77 | -0.05% |
| N V 1238 | engine_ion | tracked | 13.79 | 14.15 | -0.36 | 95.49 | 157.32 | 0.156 | 0.156 | +0.0000 | 95.51 | -0.03% |
| O I 1302 | engine_ion | tracked | 17.61 | 17.41 | +0.19 | 1047.07 | 974.56 | 0.048 | 0.052 | +0.0000 | 1047.38 | -0.03% |
| O IV 787 | stage_table | tracked | 15.66 | 15.66 | +0.00 | 271.42 | 272.41 | 0.111 | 0.111 | +0.0000 | 271.49 | -0.03% |
| O VI 1031 | engine_ion | tracked | 14.64 | 14.60 | +0.04 | 405.70 | 376.94 | 0.1325 | 0.133 | +0.0000 | 405.83 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.50 | 14.35 | +0.15 | 190.17 | 23.35 | 0.389 | 0.056 | +0.0000 | 190.22 | -0.03% |
| Ne VIII 770 | engine_ion | tracked | 14.52 | 14.36 | +0.16 | 165.48 | 116.50 | 0.103 | 0.102 | +0.0000 | 165.56 | -0.05% |
| Mg II 2796 | engine_ion | tracked | 16.39 | 16.32 | +0.06 | 2267.93 | 2239.58 | 0.6155 | 0.6123 | +0.0000 | 2268.78 | -0.04% |
| Mg X 609 | stage_table | tracked | 14.23 | 14.25 | -0.02 | 46.23 | 48.16 | 0.0842 | 0.0838 | +0.0000 | 46.26 | -0.06% |
| Si II 1260 | engine_ion | tracked | 16.37 | 16.44 | -0.07 | 1120.23 | 1137.48 | 1.18 | 1.18 | +0.0000 | 1120.56 | -0.03% |
| Si III 1206 | engine_ion | tracked | 14.85 | 15.53 | -0.67 | 789.37 | 927.57 | 1.63 | 1.63 | +0.0000 | 789.28 | +0.01% |
| Si IV 1402 | engine_ion | tracked | 14.12 | 14.35 | -0.23 | 213.04 | 364.88 | 0.254 | 0.255 | +0.0000 | 212.95 | +0.04% |
| S II 1259 | stage_table | solar_scaled | 16.05 | 16.15 | -0.10 | 519.44 | 559.52 | 0.0166 | 0.0182 | +0.0000 | 521.44 | -0.38% |
| S VI 933 | stage_table | solar_scaled | 12.95 | 13.15 | -0.21 | 26.04 | 38.43 | 0.437 | 0.436 | +0.0000 | 26.04 | -0.02% |
| Fe II 1608 | engine_ion | tracked | 16.17 | 16.29 | -0.12 | 893.21 | 855.26 | 0.0577 | 0.0591 | +0.0000 | 897.24 | -0.45% |

## b = 100 kpc: 176 cells, log N_H = 19.76

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 18.10 | 16.90 | +1.20 | 1088.18 | 682.28 | 0.4164 | 0.416 | +0.0000 | 1088.22 | -0.00% |
| H I 1025 | engine_ion | hydrogen | 18.10 | 16.90 | +1.20 | 511.26 | 427.29 | 0.07914 | 0.0791 | +0.0000 | 511.29 | -0.01% |
| C II 1334 | engine_ion | tracked | 14.35 | 14.51 | -0.16 | 179.76 | 205.97 | 0.128 | 0.129 | +0.0000 | 180.19 | -0.24% |
| C III 977 | engine_ion | tracked | 14.61 | 14.79 | -0.18 | 328.54 | 343.24 | 0.757 | 0.7586 | +0.0000 | 329.33 | -0.24% |
| C IV 1548 | engine_ion | tracked | 13.82 | 14.00 | -0.18 | 189.29 | 265.88 | 0.1899 | 0.19 | -0.0000 | 189.32 | -0.01% |
| N II 1083 | stage_table | tracked | 13.89 | 14.12 | -0.23 | 60.98 | 85.11 | 0.111 | 0.111 | +0.0000 | 60.97 | +0.01% |
| N V 1238 | engine_ion | tracked | 13.08 | 13.47 | -0.38 | 24.87 | 57.59 | 0.156 | 0.156 | +0.0000 | 24.86 | +0.00% |
| O I 1302 | engine_ion | tracked | 13.59 | 13.11 | +0.48 | 20.91 | 9.06 | 0.048 | 0.052 | +0.0000 | 20.92 | -0.04% |
| O IV 787 | stage_table | tracked | 15.00 | 15.00 | -0.01 | 232.17 | 241.47 | 0.111 | 0.111 | +0.0000 | 232.20 | -0.01% |
| O VI 1031 | engine_ion | tracked | 14.27 | 14.25 | +0.01 | 190.77 | 183.78 | 0.1325 | 0.133 | +0.0000 | 190.83 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.19 | 14.04 | +0.15 | 103.46 | 11.63 | 0.389 | 0.056 | +0.0000 | 103.51 | -0.05% |
| Ne VIII 770 | engine_ion | tracked | 14.22 | 14.08 | +0.14 | 86.41 | 62.73 | 0.103 | 0.102 | +0.0000 | 86.44 | -0.03% |
| Mg II 2796 | engine_ion | tracked | 13.09 | 12.81 | +0.28 | 135.50 | 107.41 | 0.6155 | 0.6123 | +0.0000 | 135.66 | -0.12% |
| Mg X 609 | stage_table | tracked | 13.74 | 13.76 | -0.02 | 15.09 | 15.79 | 0.0842 | 0.0838 | +0.0000 | 15.09 | +0.02% |
| Si II 1260 | engine_ion | tracked | 13.37 | 13.35 | +0.03 | 85.70 | 89.01 | 1.18 | 1.18 | +0.0000 | 85.81 | -0.13% |
| Si III 1206 | engine_ion | tracked | 13.76 | 13.87 | -0.11 | 191.63 | 193.94 | 1.63 | 1.63 | +0.0000 | 192.05 | -0.21% |
| Si IV 1402 | engine_ion | tracked | 12.86 | 13.02 | -0.17 | 29.72 | 41.72 | 0.254 | 0.255 | +0.0000 | 29.73 | -0.03% |
| S II 1259 | stage_table | solar_scaled | 13.07 | 13.01 | +0.06 | 2.66 | 2.52 | 0.0166 | 0.0182 | +0.0000 | 2.66 | -0.00% |
| S VI 933 | stage_table | solar_scaled | 12.23 | 12.41 | -0.18 | 5.72 | 8.53 | 0.437 | 0.436 | +0.0000 | 5.71 | +0.04% |
| Fe II 1608 | engine_ion | tracked | 12.74 | 12.62 | +0.12 | 6.47 | 5.16 | 0.0577 | 0.0591 | +0.0000 | 6.47 | -0.06% |

## b = 150 kpc: 170 cells, log N_H = 19.62

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 16.09 | 15.84 | +0.25 | 632.19 | 501.56 | 0.4164 | 0.416 | +0.0000 | 632.38 | -0.03% |
| H I 1025 | engine_ion | hydrogen | 16.09 | 15.84 | +0.25 | 345.82 | 303.00 | 0.07914 | 0.0791 | +0.0000 | 345.93 | -0.03% |
| C II 1334 | engine_ion | tracked | 13.95 | 14.10 | -0.15 | 77.88 | 88.30 | 0.128 | 0.129 | +0.0000 | 77.90 | -0.03% |
| C III 977 | engine_ion | tracked | 14.59 | 14.75 | -0.16 | 131.24 | 141.94 | 0.757 | 0.7586 | +0.0000 | 131.28 | -0.03% |
| C IV 1548 | engine_ion | tracked | 13.63 | 13.92 | -0.29 | 125.82 | 176.65 | 0.1899 | 0.19 | +0.0000 | 125.84 | -0.02% |
| N II 1083 | stage_table | tracked | 13.32 | 13.54 | -0.22 | 20.16 | 29.92 | 0.111 | 0.111 | +0.0000 | 20.17 | -0.03% |
| N V 1238 | engine_ion | tracked | 13.03 | 13.40 | -0.36 | 22.06 | 48.71 | 0.156 | 0.156 | +0.0000 | 22.06 | +0.01% |
| O I 1302 | engine_ion | tracked | 11.58 | 11.48 | +0.10 | 0.27 | 0.23 | 0.048 | 0.052 | +0.0000 | 0.27 |  |
| O IV 787 | stage_table | tracked | 14.93 | 14.96 | -0.03 | 181.34 | 175.12 | 0.111 | 0.111 | +0.0000 | 181.38 | -0.02% |
| O VI 1031 | engine_ion | tracked | 13.89 | 13.87 | +0.02 | 89.31 | 84.88 | 0.1325 | 0.133 | +0.0000 | 89.34 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.17 | 14.02 | +0.15 | 90.91 | 11.04 | 0.389 | 0.056 | +0.0000 | 90.94 | -0.04% |
| Ne VIII 770 | engine_ion | tracked | 14.15 | 14.01 | +0.13 | 70.39 | 52.18 | 0.103 | 0.102 | +0.0000 | 70.41 | -0.03% |
| Mg II 2796 | engine_ion | tracked | 11.97 | 11.77 | +0.20 | 32.63 | 21.95 | 0.6155 | 0.6123 | +0.0000 | 32.64 | -0.05% |
| Mg X 609 | stage_table | tracked | 13.46 | 13.49 | -0.03 | 7.96 | 8.51 | 0.0842 | 0.0838 | +0.0000 | 7.96 | +0.00% |
| Si II 1260 | engine_ion | tracked | 12.45 | 12.52 | -0.07 | 29.47 | 31.99 | 1.18 | 1.18 | +0.0000 | 29.44 | +0.10% |
| Si III 1206 | engine_ion | tracked | 13.70 | 13.71 | -0.01 | 79.21 | 76.68 | 1.63 | 1.63 | +0.0000 | 78.85 | +0.45% |
| Si IV 1402 | engine_ion | tracked | 12.86 | 13.05 | -0.20 | 24.95 | 33.01 | 0.254 | 0.255 | +0.0000 | 24.92 | +0.14% |
| S II 1259 | stage_table | solar_scaled | 12.48 | 12.34 | +0.14 | 0.70 | 0.55 | 0.0166 | 0.0182 | +0.0000 | 0.70 |  |
| S VI 933 | stage_table | solar_scaled | 12.13 | 12.31 | -0.18 | 4.52 | 6.80 | 0.437 | 0.436 | +0.0000 | 4.51 | +0.04% |
| Fe II 1608 | engine_ion | tracked | 10.79 | 10.88 | -0.10 | 0.08 | 0.10 | 0.0577 | 0.0591 | +0.0000 | 0.08 |  |

## Summary

- Arm A, metal lines with log N above 11 (53 comparisons): median |difference| 0.15 dex, largest 0.67 dex, 46 within 0.3 dex.
- The same columns under `c17-fg11` (35 comparisons, lines of the 16 engine ions): median |difference| 0.04 dex, largest 0.19 dex.
- Arm B (56 comparisons above 1 mA): median |EW difference| 0.03%, largest 0.45% (SiIII_1206).
- Closure of the six stage-table lines (18 comparisons): largest |difference| 0.0000 dex.

## H I column by source

| b [kpc] | HaloSight, snapshot neutral fraction | HaloSight, FG20 table | Trident, HM2012 table |
| --: | --: | --: | --: |
| 20 | 20.93 | 20.86 | 20.65 |
| 100 | 18.10 | 17.25 | 16.90 |
| 150 | 16.09 | 15.71 | 15.84 |

## Interpolation error of the shipped table

Each interior node predicted from its two neighbours along one axis, every atomic stage, where the stage holds more than 0.1% of its element. The neighbours are two intervals apart, so this bounds the error inside one shipped interval from above.

| Axis | Nodes | Values | Median [dex] | 95% [dex] | 99% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: | --: | --: |
| redshift | 5 | 7227990 | 0.000 | 0.588 | 0.863 | 2.329 |
| log nH | 56 | 11559983 | 0.000 | 0.094 | 0.188 | 0.424 |
| log Z | 6 | 7984844 | 0.000 | 0.024 | 0.047 | 1.129 |
| log T | 61 | 11709151 | 0.024 | 0.259 | 0.400 | 1.176 |

## Direct CLOUDY runs between nodes

24 CLOUDY c23.01 models with the grid's deck, each halfway between nodes in log nH, [Z] and log T, against the interpolated table; stages of H, He, C, N, O, Ne, Mg, Si, S and Fe above 0.1% of their element.

| Models | Values | Median [dex] | 95% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: |
| 12 at z = 0 (a redshift node) | 490 | 0.015 | 0.059 | 0.111 |
| 12 at z = 0.25 (between nodes) | 511 | 0.054 | 0.169 | 0.460 |
