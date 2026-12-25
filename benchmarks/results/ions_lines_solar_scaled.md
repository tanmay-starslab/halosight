# Ions and lines: HaloSight against yt/Trident on the same cells

Written by `scripts/validate_ions_lines.py` at commit `75ab3ac88`. 11 lines of 9 elements on 3 rays through `cutout_slim_R400_sub488530.hdf5`. Trident 1.4.2, yt 4.4.1, table `hm2012_ss_hr.h5`.

Arm A is Trident's own model (HM2012 table, its abundances and atomic data): a physical difference, reported. Arm B is Trident's synthesis fed HaloSight's densities and atomic data: asserted to 2% in equivalent width above 1 mA. Closure is this script's own sum of HaloSight's per-cell density against the server's column. Every line is scaled from the GASS10 solar ratio with the cell's metallicity, with no dust depletion. A line without `f Trident` is not in Trident's list: its arm A equivalent width uses Trident's densities with HaloSight's atomic data. A line that is black across the whole velocity window has no arm B entry: its equivalent width is the window's in any code.

## b = 20 kpc: 227 cells, log N_H = 21.04

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 13.11 | 13.94 | -0.82 | 277.71 | 366.17 | 0.6408 |  | +0.0000 | 282.82 | -1.81% |
| Al II 1670 | stage_table | solar_scaled | 15.35 | 15.38 | -0.03 | 1275.84 | 1276.15 | 1.74 | 1.83 | +0.0000 | 1276.51 | -0.05% |
| Al III 1854 | stage_table | solar_scaled | 13.98 | 13.87 | +0.11 | 485.28 | 547.39 | 0.559 | 0.557 | +0.0000 | 487.14 | -0.38% |
| P V 1117 | stage_table | solar_scaled | 11.42 | 11.52 | -0.10 | 1.35 | 1.64 | 0.472 | 0.45 | +0.0000 | 1.35 | +0.03% |
| Ar I 1048 | stage_table | solar_scaled | 15.11 | 14.72 | +0.39 | 281.75 | 141.43 | 0.263 | 0.25 | +0.0000 | 283.56 | -0.64% |
| Ca II 3934 | stage_table | solar_scaled | 14.84 | 15.15 | -0.32 | 2326.17 | 2497.28 | 0.65 |  | +0.0000 | 2332.39 | -0.27% |
| Ca II 3969 | stage_table | solar_scaled | 14.84 | 15.15 | -0.32 | 2068.85 | 2285.36 | 0.322 |  | +0.0000 | 2076.18 | -0.35% |
| Ti II 3384 | stage_table | solar_scaled | 13.85 | 13.88 | -0.02 | 808.26 | 762.86 | 0.358 |  | +0.0000 | 813.31 | -0.62% |
| Cr II 2056 | stage_table | solar_scaled | 14.52 | 14.43 | +0.08 | 397.37 | 263.61 | 0.103 |  | +0.0000 | 400.55 | -0.79% |
| Mn II 2576 | stage_table | solar_scaled | 14.33 | 14.27 | +0.06 | 863.51 | 651.28 | 0.361 |  | +0.0000 | 868.33 | -0.56% |
| Zn II 2026 | stage_table | solar_scaled | 13.34 | 13.28 | +0.06 | 189.55 | 181.17 | 0.501 |  | +0.0000 | 191.68 | -1.11% |

## b = 100 kpc: 176 cells, log N_H = 19.76

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 8.07 | 7.93 | +0.14 | 0.02 | 0.02 | 0.6408 |  | +0.0000 | 0.02 |  |
| Al II 1670 | stage_table | solar_scaled | 12.53 | 12.32 | +0.21 | 78.19 | 57.17 | 1.74 | 1.83 | +0.0000 | 78.27 | -0.10% |
| Al III 1854 | stage_table | solar_scaled | 11.94 | 11.87 | +0.08 | 14.37 | 11.84 | 0.559 | 0.557 | +0.0000 | 14.37 | -0.00% |
| P V 1117 | stage_table | solar_scaled | 10.62 | 10.68 | -0.06 | 0.22 | 0.24 | 0.472 | 0.45 | +0.0000 | 0.21 |  |
| Ar I 1048 | stage_table | solar_scaled | 9.50 | 9.29 | +0.21 | 0.01 | 0.00 | 0.263 | 0.25 | -0.0000 | 0.01 |  |
| Ca II 3934 | stage_table | solar_scaled | 11.50 | 11.63 | -0.13 | 24.30 | 31.37 | 0.65 |  | +0.0000 | 24.31 | -0.05% |
| Ca II 3969 | stage_table | solar_scaled | 11.50 | 11.63 | -0.13 | 13.15 | 17.41 | 0.322 |  | +0.0000 | 13.16 | -0.02% |
| Ti II 3384 | stage_table | solar_scaled | 10.41 | 10.29 | +0.12 | 0.94 | 0.71 | 0.358 |  | +0.0000 | 0.94 |  |
| Cr II 2056 | stage_table | solar_scaled | 10.71 | 10.43 | +0.28 | 0.20 | 0.10 | 0.103 |  | -0.0000 | 0.20 |  |
| Mn II 2576 | stage_table | solar_scaled | 10.80 | 10.57 | +0.22 | 1.31 | 0.79 | 0.361 |  | +0.0000 | 1.31 | +0.01% |
| Zn II 2026 | stage_table | solar_scaled | 9.78 | 9.47 | +0.32 | 0.11 | 0.05 | 0.501 |  | -0.0000 | 0.11 |  |

## b = 150 kpc: 170 cells, log N_H = 19.62

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 5.94 | 5.61 | +0.34 | 0.00 | 0.00 | 0.6408 |  | -0.0000 | 0.00 |  |
| Al II 1670 | stage_table | solar_scaled | 11.96 | 11.55 | +0.41 | 28.27 | 13.84 | 1.74 | 1.83 | +0.0000 | 28.28 | -0.05% |
| Al III 1854 | stage_table | solar_scaled | 11.46 | 11.20 | +0.25 | 4.74 | 2.66 | 0.559 | 0.557 | +0.0000 | 4.74 | -0.00% |
| P V 1117 | stage_table | solar_scaled | 10.51 | 10.69 | -0.17 | 0.17 | 0.24 | 0.472 | 0.45 | +0.0000 | 0.17 |  |
| Ar I 1048 | stage_table | solar_scaled | 7.86 | 7.88 | -0.02 | 0.00 | 0.00 | 0.263 | 0.25 | -0.0000 | 0.00 |  |
| Ca II 3934 | stage_table | solar_scaled | 10.32 | 10.36 | -0.04 | 1.84 | 2.01 | 0.65 |  | +0.0000 | 1.84 | -0.06% |
| Ca II 3969 | stage_table | solar_scaled | 10.32 | 10.36 | -0.04 | 0.93 | 1.02 | 0.322 |  | +0.0000 | 0.93 |  |
| Ti II 3384 | stage_table | solar_scaled | 8.91 | 8.94 | -0.03 | 0.03 | 0.03 | 0.358 |  | +0.0000 | 0.03 |  |
| Cr II 2056 | stage_table | solar_scaled | 8.92 | 8.90 | +0.02 | 0.00 | 0.00 | 0.103 |  | -0.0000 | 0.00 |  |
| Mn II 2576 | stage_table | solar_scaled | 9.52 | 9.43 | +0.09 | 0.07 | 0.06 | 0.361 |  | -0.0000 | 0.07 |  |
| Zn II 2026 | stage_table | solar_scaled | 8.65 | 8.09 | +0.56 | 0.01 | 0.00 | 0.501 |  | -0.0000 | 0.01 |  |

## Summary

- Arm A, metal lines with log N above 11 (17 comparisons): median |difference| 0.13 dex, largest 0.82 dex, 12 within 0.3 dex.
- Arm B (19 comparisons above 1 mA): median |EW difference| 0.10%, largest 1.81% (NaI_5891).
- Closure of the eleven stage-table lines (33 comparisons): largest |difference| 0.0000 dex.
