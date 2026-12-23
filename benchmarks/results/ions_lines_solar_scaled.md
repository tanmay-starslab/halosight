# Ions and lines: HaloSight against yt/Trident on the same cells

Written by `scripts/validate_ions_lines.py` at commit `5c11858e4`. 11 lines of 9 elements on 3 rays through `cutout_slim_R400_sub488530.hdf5`. Trident 1.4.2, yt 4.4.1, table `hm2012_ss_hr.h5`.

Arm A is Trident's own model (HM2012 table, its abundances and atomic data): a physical difference, reported. Arm B is Trident's synthesis fed HaloSight's densities and atomic data: asserted to 2% in equivalent width above 1 mA. Closure is this script's own sum of HaloSight's per-cell density against the server's column. Every line is scaled from the GASS10 solar ratio with the cell's metallicity, with no dust depletion. A line without `f Trident` is not in Trident's list: its arm A equivalent width uses Trident's densities with HaloSight's atomic data. A line that is black across the whole velocity window has no arm B entry: its equivalent width is the window's in any code.

## b = 20 kpc: 227 cells, log N_H = 21.04

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 13.11 | 13.94 | -0.82 | 277.94 | 366.17 | 0.6408 |  | +0.0000 | 283.05 | -1.81% |
| Al II 1670 | stage_table | solar_scaled | 15.35 | 15.38 | -0.03 | 1275.52 | 1276.15 | 1.74 | 1.83 | +0.0000 | 1276.19 | -0.05% |
| Al III 1854 | stage_table | solar_scaled | 13.97 | 13.87 | +0.10 | 484.46 | 547.39 | 0.559 | 0.557 | +0.0000 | 486.32 | -0.38% |
| P V 1117 | stage_table | solar_scaled | 11.40 | 11.52 | -0.12 | 1.30 | 1.64 | 0.472 | 0.45 | +0.0000 | 1.30 | +0.02% |
| Ar I 1048 | stage_table | solar_scaled | 15.10 | 14.72 | +0.38 | 277.96 | 141.43 | 0.263 | 0.25 | +0.0000 | 279.77 | -0.65% |
| Ca II 3934 | stage_table | solar_scaled | 14.83 | 15.15 | -0.32 | 2314.21 | 2497.28 | 0.65 |  | +0.0000 | 2320.44 | -0.27% |
| Ca II 3969 | stage_table | solar_scaled | 14.83 | 15.15 | -0.32 | 2051.14 | 2285.36 | 0.322 |  | +0.0000 | 2058.47 | -0.36% |
| Ti II 3384 | stage_table | solar_scaled | 13.85 | 13.88 | -0.03 | 794.70 | 762.86 | 0.358 |  | +0.0000 | 799.75 | -0.63% |
| Cr II 2056 | stage_table | solar_scaled | 14.51 | 14.43 | +0.07 | 385.30 | 263.61 | 0.103 |  | +0.0000 | 388.46 | -0.81% |
| Mn II 2576 | stage_table | solar_scaled | 14.33 | 14.27 | +0.05 | 850.06 | 651.28 | 0.361 |  | +0.0000 | 854.87 | -0.56% |
| Zn II 2026 | stage_table | solar_scaled | 13.34 | 13.28 | +0.06 | 189.15 | 181.17 | 0.501 |  | +0.0000 | 191.28 | -1.11% |

## b = 100 kpc: 176 cells, log N_H = 19.76

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 8.06 | 7.93 | +0.13 | 0.02 | 0.02 | 0.6408 |  | +0.0000 | 0.02 |  |
| Al II 1670 | stage_table | solar_scaled | 12.52 | 12.32 | +0.20 | 76.72 | 57.17 | 1.74 | 1.83 | +0.0000 | 76.79 | -0.10% |
| Al III 1854 | stage_table | solar_scaled | 11.93 | 11.87 | +0.06 | 13.77 | 11.84 | 0.559 | 0.557 | +0.0000 | 13.77 | -0.00% |
| P V 1117 | stage_table | solar_scaled | 10.61 | 10.68 | -0.07 | 0.21 | 0.24 | 0.472 | 0.45 | +0.0000 | 0.21 |  |
| Ar I 1048 | stage_table | solar_scaled | 9.50 | 9.29 | +0.21 | 0.01 | 0.00 | 0.263 | 0.25 | +0.0000 | 0.01 |  |
| Ca II 3934 | stage_table | solar_scaled | 11.49 | 11.63 | -0.15 | 23.75 | 31.37 | 0.65 |  | +0.0000 | 23.77 | -0.05% |
| Ca II 3969 | stage_table | solar_scaled | 11.49 | 11.63 | -0.15 | 12.84 | 17.41 | 0.322 |  | +0.0000 | 12.84 | -0.02% |
| Ti II 3384 | stage_table | solar_scaled | 10.41 | 10.29 | +0.11 | 0.92 | 0.71 | 0.358 |  | +0.0000 | 0.92 |  |
| Cr II 2056 | stage_table | solar_scaled | 10.71 | 10.43 | +0.29 | 0.20 | 0.10 | 0.103 |  | +0.0000 | 0.20 |  |
| Mn II 2576 | stage_table | solar_scaled | 10.79 | 10.57 | +0.22 | 1.30 | 0.79 | 0.361 |  | +0.0000 | 1.30 | +0.01% |
| Zn II 2026 | stage_table | solar_scaled | 9.77 | 9.47 | +0.31 | 0.11 | 0.05 | 0.501 |  | +0.0000 | 0.11 |  |

## b = 150 kpc: 170 cells, log N_H = 19.62

| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | Closure [dex] | EW Trident synthesis [mA] | B: EW diff |
| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Na I 5891 | stage_table | solar_scaled | 5.94 | 5.61 | +0.33 | 0.00 | 0.00 | 0.6408 |  | +0.0000 | 0.00 |  |
| Al II 1670 | stage_table | solar_scaled | 11.94 | 11.55 | +0.40 | 27.53 | 13.84 | 1.74 | 1.83 | +0.0000 | 27.55 | -0.05% |
| Al III 1854 | stage_table | solar_scaled | 11.47 | 11.20 | +0.26 | 4.80 | 2.66 | 0.559 | 0.557 | +0.0000 | 4.80 | -0.00% |
| P V 1117 | stage_table | solar_scaled | 10.50 | 10.69 | -0.19 | 0.16 | 0.24 | 0.472 | 0.45 | +0.0000 | 0.16 |  |
| Ar I 1048 | stage_table | solar_scaled | 7.85 | 7.88 | -0.03 | 0.00 | 0.00 | 0.263 | 0.25 | -0.0000 | 0.00 |  |
| Ca II 3934 | stage_table | solar_scaled | 10.30 | 10.36 | -0.05 | 1.78 | 2.01 | 0.65 |  | -0.0000 | 1.78 | -0.07% |
| Ca II 3969 | stage_table | solar_scaled | 10.30 | 10.36 | -0.05 | 0.90 | 1.02 | 0.322 |  | -0.0000 | 0.90 |  |
| Ti II 3384 | stage_table | solar_scaled | 8.89 | 8.94 | -0.05 | 0.03 | 0.03 | 0.358 |  | -0.0000 | 0.03 |  |
| Cr II 2056 | stage_table | solar_scaled | 8.92 | 8.90 | +0.02 | 0.00 | 0.00 | 0.103 |  | +0.0000 | 0.00 |  |
| Mn II 2576 | stage_table | solar_scaled | 9.50 | 9.43 | +0.08 | 0.07 | 0.06 | 0.361 |  | +0.0000 | 0.07 |  |
| Zn II 2026 | stage_table | solar_scaled | 8.64 | 8.09 | +0.55 | 0.01 | 0.00 | 0.501 |  | +0.0000 | 0.01 |  |

## Summary

- Arm A, metal lines with log N above 11 (17 comparisons): median |difference| 0.15 dex, largest 0.82 dex, 12 within 0.3 dex.
- Arm B (19 comparisons above 1 mA): median |EW difference| 0.10%, largest 1.81% (NaI_5891).
- Closure of the eleven stage-table lines (33 comparisons): largest |difference| 0.0000 dex.
