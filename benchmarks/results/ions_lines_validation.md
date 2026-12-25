# Ions and lines: HaloSight against yt/Trident on the same cells

Written by `scripts/validate_ions_lines.py` at commit `75ab3ac88`. 20 lines of 9 elements on 3 rays through `cutout_slim_R400_sub488530.hdf5`. Trident 1.4.2, yt 4.4.1, table `hm2012_ss_hr.h5`.

Arm A is Trident's own model (HM2012 table, its abundances and atomic data): a physical difference, reported. Arm B is Trident's synthesis fed HaloSight's densities and atomic data: asserted to 2% in equivalent width above 1 mA. Closure is this script's own sum of HaloSight's per-cell density against the server's column. H I follows the snapshot's neutral fraction in HaloSight and the table in Trident, so its arm A rows compare two H I sources (open markers in the figure; the table-to-table H I columns are listed below). A line that is black across the whole velocity window has no arm B entry: its equivalent width is the window's in any code.

## b = 20 kpc: 227 cells, log N_H = 21.04

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 20.93 | 20.65 | +0.27 | 4867.59 | 4813.85 | 0.4164 | 0.416 | +0.0000 | 4867.59 |  |
| H I 1025 | engine_ion | hydrogen | 20.93 | 20.65 | +0.27 | 2811.83 | 1648.79 | 0.07914 | 0.0791 | +0.0000 | 2812.04 | -0.01% |
| C II 1334 | engine_ion | tracked | 17.14 | 17.27 | -0.12 | 1121.73 | 1130.62 | 0.128 | 0.129 | +0.0000 | 1121.95 | -0.02% |
| C III 977 | engine_ion | tracked | 15.91 | 16.32 | -0.41 | 820.59 | 859.02 | 0.757 | 0.7586 | +0.0000 | 820.31 | +0.03% |
| C IV 1548 | engine_ion | tracked | 14.77 | 14.96 | -0.19 | 407.91 | 478.02 | 0.1899 | 0.19 | +0.0000 | 407.98 | -0.02% |
| N II 1083 | stage_table | tracked | 15.98 | 16.56 | -0.58 | 792.37 | 870.68 | 0.111 | 0.111 | +0.0000 | 792.80 | -0.05% |
| N V 1238 | engine_ion | tracked | 13.83 | 14.15 | -0.32 | 100.96 | 157.32 | 0.156 | 0.156 | +0.0000 | 100.98 | -0.03% |
| O I 1302 | engine_ion | tracked | 17.61 | 17.41 | +0.20 | 1049.29 | 974.56 | 0.048 | 0.052 | +0.0000 | 1049.59 | -0.03% |
| O IV 787 | stage_table | tracked | 15.67 | 15.66 | +0.02 | 274.60 | 272.41 | 0.111 | 0.111 | +0.0000 | 274.68 | -0.03% |
| O VI 1031 | engine_ion | tracked | 14.64 | 14.60 | +0.05 | 408.03 | 376.94 | 0.1325 | 0.133 | +0.0000 | 408.17 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.52 | 14.35 | +0.17 | 198.25 | 23.35 | 0.389 | 0.056 | +0.0000 | 198.30 | -0.03% |
| Ne VIII 770 | engine_ion | tracked | 14.53 | 14.36 | +0.17 | 170.91 | 116.50 | 0.103 | 0.102 | +0.0000 | 170.99 | -0.05% |
| Mg II 2796 | engine_ion | tracked | 16.39 | 16.32 | +0.07 | 2271.31 | 2239.58 | 0.6155 | 0.6123 | +0.0000 | 2272.16 | -0.04% |
| Mg X 609 | stage_table | tracked | 14.25 | 14.25 | +0.00 | 48.38 | 48.16 | 0.0842 | 0.0838 | +0.0000 | 48.41 | -0.06% |
| Si II 1260 | engine_ion | tracked | 16.37 | 16.44 | -0.07 | 1121.39 | 1137.48 | 1.18 | 1.18 | +0.0000 | 1121.72 | -0.03% |
| Si III 1206 | engine_ion | tracked | 14.85 | 15.53 | -0.67 | 786.45 | 927.57 | 1.63 | 1.63 | +0.0000 | 786.32 | +0.02% |
| Si IV 1402 | engine_ion | tracked | 14.15 | 14.35 | -0.20 | 215.01 | 364.88 | 0.254 | 0.255 | +0.0000 | 214.92 | +0.04% |
| S II 1259 | stage_table | solar_scaled | 16.05 | 16.15 | -0.10 | 519.98 | 559.52 | 0.0166 | 0.0182 | +0.0000 | 521.98 | -0.38% |
| S VI 933 | stage_table | solar_scaled | 12.98 | 13.15 | -0.17 | 27.82 | 38.43 | 0.437 | 0.436 | -0.0000 | 27.83 | -0.02% |
| Fe II 1608 | engine_ion | tracked | 16.17 | 16.29 | -0.11 | 898.16 | 855.26 | 0.0577 | 0.0591 | +0.0000 | 902.18 | -0.45% |

## b = 100 kpc: 176 cells, log N_H = 19.76

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 18.10 | 16.90 | +1.20 | 1088.18 | 682.28 | 0.4164 | 0.416 | +0.0000 | 1088.22 | -0.00% |
| H I 1025 | engine_ion | hydrogen | 18.10 | 16.90 | +1.20 | 511.26 | 427.29 | 0.07914 | 0.0791 | +0.0000 | 511.29 | -0.01% |
| C II 1334 | engine_ion | tracked | 14.36 | 14.51 | -0.16 | 180.91 | 205.97 | 0.128 | 0.129 | +0.0000 | 181.35 | -0.24% |
| C III 977 | engine_ion | tracked | 14.61 | 14.79 | -0.18 | 330.96 | 343.24 | 0.757 | 0.7586 | +0.0000 | 331.75 | -0.24% |
| C IV 1548 | engine_ion | tracked | 13.82 | 14.00 | -0.18 | 190.77 | 265.88 | 0.1899 | 0.19 | +0.0000 | 190.80 | -0.01% |
| N II 1083 | stage_table | tracked | 13.90 | 14.12 | -0.22 | 61.74 | 85.11 | 0.111 | 0.111 | +0.0000 | 61.73 | +0.01% |
| N V 1238 | engine_ion | tracked | 13.10 | 13.47 | -0.36 | 25.94 | 57.59 | 0.156 | 0.156 | -0.0000 | 25.94 | +0.00% |
| O I 1302 | engine_ion | tracked | 13.60 | 13.11 | +0.49 | 21.15 | 9.06 | 0.048 | 0.052 | +0.0000 | 21.15 | -0.04% |
| O IV 787 | stage_table | tracked | 15.01 | 15.00 | +0.00 | 234.23 | 241.47 | 0.111 | 0.111 | +0.0000 | 234.26 | -0.01% |
| O VI 1031 | engine_ion | tracked | 14.29 | 14.25 | +0.03 | 197.90 | 183.78 | 0.1325 | 0.133 | +0.0000 | 197.95 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.22 | 14.04 | +0.18 | 109.73 | 11.63 | 0.389 | 0.056 | +0.0000 | 109.79 | -0.05% |
| Ne VIII 770 | engine_ion | tracked | 14.24 | 14.08 | +0.16 | 89.58 | 62.73 | 0.103 | 0.102 | +0.0000 | 89.61 | -0.03% |
| Mg II 2796 | engine_ion | tracked | 13.10 | 12.81 | +0.29 | 137.21 | 107.41 | 0.6155 | 0.6123 | +0.0000 | 137.38 | -0.12% |
| Mg X 609 | stage_table | tracked | 13.76 | 13.76 | -0.01 | 15.64 | 15.79 | 0.0842 | 0.0838 | -0.0000 | 15.64 | +0.02% |
| Si II 1260 | engine_ion | tracked | 13.38 | 13.35 | +0.04 | 86.09 | 89.01 | 1.18 | 1.18 | +0.0000 | 86.20 | -0.13% |
| Si III 1206 | engine_ion | tracked | 13.77 | 13.87 | -0.10 | 192.22 | 193.94 | 1.63 | 1.63 | +0.0000 | 192.63 | -0.21% |
| Si IV 1402 | engine_ion | tracked | 12.86 | 13.02 | -0.17 | 29.75 | 41.72 | 0.254 | 0.255 | +0.0000 | 29.76 | -0.03% |
| S II 1259 | stage_table | solar_scaled | 13.07 | 13.01 | +0.07 | 2.71 | 2.52 | 0.0166 | 0.0182 | +0.0000 | 2.71 | -0.00% |
| S VI 933 | stage_table | solar_scaled | 12.25 | 12.41 | -0.16 | 5.92 | 8.53 | 0.437 | 0.436 | +0.0000 | 5.92 | +0.04% |
| Fe II 1608 | engine_ion | tracked | 12.76 | 12.62 | +0.13 | 6.62 | 5.16 | 0.0577 | 0.0591 | +0.0000 | 6.62 | -0.06% |

## b = 150 kpc: 170 cells, log N_H = 19.62

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| H I 1215 | engine_ion | hydrogen | 16.09 | 15.84 | +0.25 | 632.19 | 501.56 | 0.4164 | 0.416 | +0.0000 | 632.38 | -0.03% |
| H I 1025 | engine_ion | hydrogen | 16.09 | 15.84 | +0.25 | 345.82 | 303.00 | 0.07914 | 0.0791 | +0.0000 | 345.93 | -0.03% |
| C II 1334 | engine_ion | tracked | 13.96 | 14.10 | -0.14 | 78.50 | 88.30 | 0.128 | 0.129 | +0.0000 | 78.53 | -0.03% |
| C III 977 | engine_ion | tracked | 14.60 | 14.75 | -0.16 | 132.66 | 141.94 | 0.757 | 0.7586 | +0.0000 | 132.69 | -0.03% |
| C IV 1548 | engine_ion | tracked | 13.65 | 13.92 | -0.27 | 130.38 | 176.65 | 0.1899 | 0.19 | +0.0000 | 130.40 | -0.02% |
| N II 1083 | stage_table | tracked | 13.33 | 13.54 | -0.22 | 20.24 | 29.92 | 0.111 | 0.111 | +0.0000 | 20.25 | -0.03% |
| N V 1238 | engine_ion | tracked | 13.06 | 13.40 | -0.34 | 23.44 | 48.71 | 0.156 | 0.156 | +0.0000 | 23.44 | +0.00% |
| O I 1302 | engine_ion | tracked | 11.59 | 11.48 | +0.11 | 0.28 | 0.23 | 0.048 | 0.052 | +0.0000 | 0.28 |  |
| O IV 787 | stage_table | tracked | 14.94 | 14.96 | -0.02 | 183.92 | 175.12 | 0.111 | 0.111 | +0.0000 | 183.97 | -0.02% |
| O VI 1031 | engine_ion | tracked | 13.89 | 13.87 | +0.02 | 89.08 | 84.88 | 0.1325 | 0.133 | +0.0000 | 89.11 | -0.03% |
| Ne VII 465 | stage_table | tracked | 14.21 | 14.02 | +0.19 | 96.88 | 11.04 | 0.389 | 0.056 | +0.0000 | 96.91 | -0.04% |
| Ne VIII 770 | engine_ion | tracked | 14.17 | 14.01 | +0.16 | 73.66 | 52.18 | 0.103 | 0.102 | +0.0000 | 73.68 | -0.03% |
| Mg II 2796 | engine_ion | tracked | 11.99 | 11.77 | +0.22 | 34.11 | 21.95 | 0.6155 | 0.6123 | +0.0000 | 34.13 | -0.05% |
| Mg X 609 | stage_table | tracked | 13.49 | 13.49 | -0.00 | 8.46 | 8.51 | 0.0842 | 0.0838 | +0.0000 | 8.46 | +0.00% |
| Si II 1260 | engine_ion | tracked | 12.45 | 12.52 | -0.07 | 29.61 | 31.99 | 1.18 | 1.18 | +0.0000 | 29.58 | +0.10% |
| Si III 1206 | engine_ion | tracked | 13.70 | 13.71 | -0.01 | 79.43 | 76.68 | 1.63 | 1.63 | +0.0000 | 79.08 | +0.45% |
| Si IV 1402 | engine_ion | tracked | 12.86 | 13.05 | -0.19 | 25.01 | 33.01 | 0.254 | 0.255 | +0.0000 | 24.98 | +0.14% |
| S II 1259 | stage_table | solar_scaled | 12.48 | 12.34 | +0.14 | 0.70 | 0.55 | 0.0166 | 0.0182 | +0.0000 | 0.70 |  |
| S VI 933 | stage_table | solar_scaled | 12.15 | 12.31 | -0.17 | 4.69 | 6.80 | 0.437 | 0.436 | +0.0000 | 4.68 | +0.03% |
| Fe II 1608 | engine_ion | tracked | 10.79 | 10.88 | -0.09 | 0.08 | 0.10 | 0.0577 | 0.0591 | +0.0000 | 0.08 |  |

## Summary

- Arm A, metal lines with log N above 11 (53 comparisons): median |difference| 0.16 dex, largest 0.67 dex, 46 within 0.3 dex.
- The same columns under `c17-fg11` (35 comparisons, lines of the 16 engine ions): median |difference| 0.04 dex, largest 0.19 dex.
- Arm B (56 comparisons above 1 mA): median |EW difference| 0.03%, largest 0.45% (SiIII_1206).
- Closure of the six stage-table lines (18 comparisons): largest |difference| 0.0000 dex.

## H I column by source

| b [kpc] | HaloSight, snapshot neutral fraction | HaloSight, FG20 table | Trident, HM2012 table |
| --: | --: | --: | --: |
| 20 | 20.93 | 20.87 | 20.65 |
| 100 | 18.10 | 17.25 | 16.90 |
| 150 | 16.09 | 15.72 | 15.84 |

## Interpolation error of the shipped table

Each interior node predicted from the others along one axis with the engine's rule, every atomic stage, where the stage holds more than 0.1% of its element. The nodes on both sides are two intervals apart, so this overstates the error inside one shipped interval.

| Axis | Nodes | Values | Median [dex] | 95% [dex] | 99% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: | --: | --: |
| redshift | 5 | 7227990 | 0.001 | 0.184 | 0.434 | 1.601 |
| log nH | 56 | 11559983 | 0.000 | 0.031 | 0.047 | 0.275 |
| log Z | 6 | 7984844 | 0.000 | 0.024 | 0.047 | 1.129 |
| log T | 61 | 11709151 | 0.016 | 0.063 | 0.133 | 1.082 |

## Direct CLOUDY runs between nodes

24 CLOUDY c23.01 models with the grid's deck, each halfway between nodes in log nH, [Z] and log T, against the interpolated table; stages of H, He, C, N, O, Ne, Mg, Si, S and Fe above 0.1% of their element.

| Models | Values | Median [dex] | 95% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: |
| 12 at z = 0 (a redshift node) | 490 | 0.006 | 0.026 | 0.053 |
| 12 at z = 0.25 (between nodes) | 511 | 0.011 | 0.035 | 0.070 |
