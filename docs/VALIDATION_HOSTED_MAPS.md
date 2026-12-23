# Hosted 2D maps against the raw cells

`scripts/validate_hires_maps.py` asks a running server for maps and checks them against the `gas.cgs1` bundle on
disk, read with numpy. It shares no code with the server: mass sums, cell counts and pixel values come from a
separate implementation of the rules in [SPH_DEPOSITION.md](SPH_DEPOSITION.md) and [MAPS_API.md](MAPS_API.md).

Run of 2026-12-22 on 12 hosted bundles from 9 simulation suites, 34 KiB to 350 MiB, 648 maps of 512, 2048 and
4096 pixels, 400, 100 and 20 kpc wide, face on and edge on. Server built from `d487e3255`. Every check passes.

- **Pixels.** In 11 bundles the 99th percentile difference from the reference is at most 5.3e-4 dex. In
  `camels_simba_mw63`, a 34 KiB bundle where wide cells dominate every view, it is up to 4.1e-3 dex, with a largest
  difference of 1.1e-2 dex, in pixels under 3 percent of the peak column. `deposition=exact_cubic` does not have this error.
- **What a pixel is judged by.** A cell wider than 48 pixels is upsampled from a coarse grid, which the deposition
  document puts at 0.41 percent of that cell's peak. The harness adds this up for the wide cells on each pixel. The
  median must stay under 1e-3 dex without it, the 99th percentile with it. No pixel compared exceeds it. The sum is a
  worst case and can reach 0.1 dex, so the 99th percentile must also stay under 5e-3 dex without it (worst: 4.4e-3).
- **Mass.** A view that holds every cell has the summed cell mass to 8.6e-8.
- **Zoom.** The same pixels in a 100 kpc and a 20 kpc view agree to 4.8e-7 dex with `exact_cubic`. Fast maps differ
  by up to 1.3e-3 dex, because the coarse grids follow the frame. Fast column maps are held to 0.41 percent of the
  peak, with a median difference under 1e-3 dex. For Fast temperature and metallicity no document gives a bound, so
  those rows are informational.
- **Edge of the cutout.** A view partly outside the bundle shows what the cells inside it paint, and
  `outside_bundle` is true. In 3 of the 12 bundles wide cells cover the whole view, so no pixel is empty there. Gas
  beyond the cutout is not in the bundle, so those pixels are lower limits. The largest 99th percentile difference
  from the reference is 4.4e-3 dex, on `illustris1_sub402801`.

A server with the old 24 pixel cut put back fails 95 of 261 checks on `camels_simba_mw63` and 103 of 261 on
`tng300_sub1379575`.

Run again 2026-12-23 after maps took the cells' own hydrogen fraction: the same 12 bundles, 648 maps, every check passes.
The harness asks for `smoothing_preset: "halosight"`, two cell radii. The recorded kernels of particle data, the default
there, are checked against the sightlines instead ([SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md#against-the-2d-maps)).

Not covered: `maxip` and `minip` maps, star maps, bricked packs, sky projections.

Run it again, one Slurm task per bundle, 3 to 20 minutes each:

```bash
export HV_DIR=<work dir> HV_REPO=<checkout> HV_PY=<python with numpy> HV_SERVER=<cgs-server binary> HV_TAG=run1
export HV_SAMPLE=$HV_REPO/scripts/hires_validation/sample12.json
mkdir -p $HV_DIR/logs && cp $HV_SAMPLE $HV_DIR/sample40.json
sbatch --array=0-11 -o $HV_DIR/logs/%A_%a.log $HV_REPO/scripts/hires_validation/array_run.sbatch
python3 scripts/hires_report.py run1 --base-dir $HV_DIR   # after the jobs; writes the tables below
```

## Pass counts per invariant and suite

| invariant | AGORA | Auriga | CAMELS | FIRE-2 | Illustris-1 | SIMBA | TNG100-1 | TNG300-1 | TNG50-1 | all | verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|
| convergence | 36/36 | 36/36 | 72/72 | 72/72 | 36/36 | 36/36 | 36/36 | 36/36 | 72/72 | 432/432 | PASS |
| cube_vs_cells | - | - | - | - | - | - | - | - | 3/3 | 3/3 | PASS |
| determinism_repeat | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_bad_source | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_column_of_T_refused | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_cube_source_unchanged | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_dm | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_inside_flag | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_out_of_region | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_partial | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_star | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_stellar_field | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_too_big | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_too_small | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| edge_unknown_id | 1/1 | 1/1 | 2/2 | 2/2 | 1/1 | 1/1 | 1/1 | 1/1 | 2/2 | 12/12 | PASS |
| kernel_truncation | 54/54 | 54/54 | 108/108 | 108/108 | 54/54 | 54/54 | 54/54 | 54/54 | 108/108 | 648/648 | PASS |
| mass | 18/18 | 18/18 | 36/36 | 36/36 | 18/18 | 18/18 | 18/18 | 18/18 | 36/36 | 216/216 | PASS |
| nan_inf | 54/54 | 54/54 | 108/108 | 108/108 | 54/54 | 54/54 | 54/54 | 54/54 | 108/108 | 648/648 | PASS |
| orientation | 2/2 | 2/2 | 4/4 | 4/4 | 2/2 | 2/2 | 2/2 | 2/2 | 4/4 | 24/24 | PASS |
| pixel_bruteforce | 12/12 | 12/12 | 24/24 | 24/24 | 12/12 | 12/12 | 12/12 | 12/12 | 24/24 | 144/144 | PASS |
| provenance | 54/54 | 54/54 | 108/108 | 108/108 | 54/54 | 54/54 | 54/54 | 54/54 | 108/108 | 648/648 | PASS |
| zoom_cross_res | 2/2 | 2/2 | 4/4 | 4/4 | 2/2 | 2/2 | 2/2 | 2/2 | 4/4 | 24/24 | PASS |
| zoom_cross_res_TZ_informational | 4/4 | 4/4 | 8/8 | 8/8 | 4/4 | 4/4 | 4/4 | 4/4 | 8/8 | 48/48 | PASS |
| zoom_same_grid | 2/2 | 2/2 | 4/4 | 4/4 | 2/2 | 2/2 | 2/2 | 2/2 | 4/4 | 24/24 | PASS |
| zoom_same_grid_coarse_TZ_informational | 4/4 | 4/4 | 8/8 | 8/8 | 4/4 | 4/4 | 4/4 | 4/4 | 8/8 | 48/48 | PASS |
| zoom_same_grid_exact | 6/6 | 6/6 | 12/12 | 12/12 | 6/6 | 6/6 | 6/6 | 6/6 | 12/12 | 72/72 | PASS |

## Worst cases

**mass** by rel_hi
| object | suite | case | rel_hi |
|---|---|---|---|

**mass** by rel_lo
| object | suite | case | rel_lo |
|---|---|---|---|

**convergence** by p50
| object | suite | case | p50 |
|---|---|---|---|
| simba25_g13 | SIMBA | ['face', 'nH', 400.0, 4096] | 0.016 dex |
| simba25_g13 | SIMBA | ['face', 'nH', 400.0, 2048] | 0.016 dex |
| simba25_g13 | SIMBA | ['face', 'T', 400.0, 4096] | 0.016 dex |
| simba25_g13 | SIMBA | ['face', 'T', 400.0, 2048] | 0.015 dex |
| simba25_g13 | SIMBA | ['edge', 'nH', 400.0, 2048] | 0.010 dex |

**zoom_cross_res** by p50
| object | suite | case | p50 |
|---|---|---|---|
| agora_arepo_mw | AGORA | ['face', 'nH'] | 0.005 dex |
| m11i | FIRE-2 | ['face', 'nH'] | 0.003 dex |
| m11i | FIRE-2 | ['edge', 'nH'] | 0.002 dex |
| 342447 | TNG50-1 | ['face', 'nH'] | 0.001 dex |
| 488530 | TNG50-1 | ['face', 'nH'] | 0.001 dex |

**pixel_bruteforce** by p99
| object | suite | case | p99 |
|---|---|---|---|
| camels_simba_mw63 | CAMELS | ['face', 'nH', 20.0, 256] | 4.08e-03 dex |
| camels_simba_mw63 | CAMELS | ['edge', 'nH', 20.0, 256] | 3.97e-03 dex |
| camels_simba_mw63 | CAMELS | ['face', 'T', 20.0, 256] | 3.87e-03 dex |
| camels_simba_mw63 | CAMELS | ['edge', 'T', 20.0, 256] | 3.68e-03 dex |
| camels_simba_mw63 | CAMELS | ['face', 'nH', 60.0, 256] | 1.83e-03 dex |

**pixel_bruteforce** by max
| object | suite | case | max |
|---|---|---|---|
| camels_simba_mw63 | CAMELS | ['face', 'nH', 20.0, 256] | 1.07e-02 dex |
| camels_simba_mw63 | CAMELS | ['face', 'T', 20.0, 256] | 1.06e-02 dex |
| camels_simba_mw63 | CAMELS | ['edge', 'nH', 20.0, 256] | 7.47e-03 dex |
| camels_simba_mw63 | CAMELS | ['edge', 'T', 20.0, 256] | 7.29e-03 dex |
| camels_simba_mw63 | CAMELS | ['face', 'nH', 60.0, 256] | 3.05e-03 dex |

**kernel_truncation** by support_capped_cells
| object | suite | case | support_capped_cells |
|---|---|---|---|

**zoom_same_grid** by max_frac_of_peak
| object | suite | case | max_frac_of_peak |
|---|---|---|---|
| tng300_sub1379575 | TNG300-1 | ['edge', 'nH'] | 1.7e-05 |
| tng300_sub1379575 | TNG300-1 | ['face', 'nH'] | 1.7e-05 |
| camels_simba_mw63 | CAMELS | ['edge', 'nH'] | 5.2e-06 |
| camels_simba_mw63 | CAMELS | ['face', 'nH'] | 4.3e-06 |
| tng100_sub442637 | TNG100-1 | ['edge', 'nH'] | 4.0e-06 |

**zoom_same_grid_coarse_TZ_informational** by max_frac_of_peak
| object | suite | case | max_frac_of_peak |
|---|---|---|---|
| camels_simba_mw63 | CAMELS | ['edge', 'Z'] | 9.8e-04 |
| camels_simba_mw63 | CAMELS | ['edge', 'T'] | 5.7e-04 |
| camels_simba_mw63 | CAMELS | ['face', 'T'] | 2.2e-04 |
| tng100_sub442637 | TNG100-1 | ['face', 'T'] | 2.1e-04 |
| camels_simba_mw63 | CAMELS | ['face', 'Z'] | 1.9e-04 |

**zoom_same_grid_exact** by max_dex
| object | suite | case | max_dex |
|---|---|---|---|
| simba25_g13 | SIMBA | ['face', 'T'] | 4.8e-07 dex |
| camels_simba_mw63 | CAMELS | ['edge', 'T'] | 2.4e-07 dex |
| camels_gz28_0 | CAMELS | ['edge', 'Z'] | 6.0e-08 dex |
| tng100_sub442637 | TNG100-1 | ['edge', 'Z'] | 7.5e-09 dex |
| tng100_sub442637 | TNG100-1 | ['face', 'Z'] | 3.7e-09 dex |

**orientation** by spread
| object | suite | case | spread |
|---|---|---|---|
| camels_simba_mw63 | CAMELS | [512, 1166] | 2.19e-07 |
| m11i | FIRE-2 | [512, 860] | 9.38e-08 |
| illustris1_sub402801 | Illustris-1 | [512, 904] | 5.00e-08 |
| camels_simba_mw63 | CAMELS | [2048, 1166] | 4.23e-08 |
| m11d | FIRE-2 | [512, 848] | 4.22e-08 |

## Performance

Cold first request (512 px, 400 kpc): download and parse by bundle size

| object | suite | MiB | download s | MiB/s | parse s | wall s | path |
|---|---|---|---|---|---|---|---|
| camels_simba_mw63 | CAMELS | 0.0 | 0.2 | - | 0.00 | 0.4 | render |
| tng300_sub1379575 | TNG300-1 | 1.6 | 0.5 | 2.9 | 0.03 | 1.0 | render |
| illustris1_sub402801 | Illustris-1 | 6.4 | 0.6 | 10.8 | 0.08 | 1.1 | render |
| simba25_g13 | SIMBA | 6.5 | 0.6 | 11.0 | 0.08 | 1.1 | render |
| tng100_sub442637 | TNG100-1 | 6.9 | 0.8 | 8.5 | 0.12 | 1.3 | render |
| camels_gz28_0 | CAMELS | 29.7 | 17.6 | 1.7 | 0.51 | 18.9 | job |
| AuD2 | Auriga | 31.1 | 1.2 | 25.6 | 0.35 | 2.3 | job |
| m11i | FIRE-2 | 116.4 | 2.8 | 41.3 | 1.31 | 5.0 | job |
| 488530 | TNG50-1 | 162.5 | 3.5 | 45.8 | 1.97 | 6.6 | job |
| agora_arepo_mw | AGORA | 208.3 | 4.5 | 46.8 | 3.21 | 9.0 | job |
| 342447 | TNG50-1 | 315.4 | 6.3 | 49.7 | 3.53 | 11.1 | job |
| m11d | FIRE-2 | 350.5 | 7.3 | 48.2 | 3.96 | 12.3 | job |

Warm map time (server wall, seconds), median and worst over all maps of the matrix

| px | fov kpc | maps | wall p50 | wall p90 | wall max | render p50 | render max |
|---|---|---|---|---|---|---|---|
| 512 | 400 | 72 | 0.32 | 0.73 | 0.85 | 0.31 | 0.80 |
| 512 | 100 | 72 | 0.48 | 1.02 | 1.25 | 0.47 | 1.21 |
| 512 | 20 | 72 | 0.23 | 0.63 | 0.88 | 0.18 | 0.84 |
| 2048 | 400 | 72 | 2.05 | 9.41 | 12.29 | 2.01 | 12.22 |
| 2048 | 100 | 72 | 1.45 | 6.57 | 10.66 | 1.41 | 10.59 |
| 2048 | 20 | 72 | 0.83 | 3.76 | 5.34 | 0.81 | 5.29 |
| 4096 | 400 | 72 | 5.20 | 43.02 | 63.87 | 5.01 | 63.62 |
| 4096 | 100 | 72 | 3.02 | 15.94 | 25.59 | 2.76 | 25.36 |
| 4096 | 20 | 72 | 2.12 | 8.98 | 14.77 | 1.93 | 14.52 |

Peak server RSS (VmHWM) vs bundle size

| object | suite | MiB | Mcells | peak RSS GiB |
|---|---|---|---|---|
| camels_simba_mw63 | CAMELS | 0 | 0.00 | 0.60 |
| tng300_sub1379575 | TNG300-1 | 2 | 0.02 | 0.88 |
| illustris1_sub402801 | Illustris-1 | 6 | 0.08 | 1.09 |
| simba25_g13 | SIMBA | 6 | 0.08 | 1.01 |
| tng100_sub442637 | TNG100-1 | 7 | 0.09 | 1.02 |
| camels_gz28_0 | CAMELS | 30 | 0.37 | 1.02 |
| AuD2 | Auriga | 31 | 0.39 | 1.14 |
| m11i | FIRE-2 | 116 | 1.45 | 1.57 |
| 488530 | TNG50-1 | 163 | 2.03 | 1.88 |
| agora_arepo_mw | AGORA | 208 | 2.60 | 1.53 |
| 342447 | TNG50-1 | 315 | 3.94 | 2.07 |
| m11d | FIRE-2 | 350 | 4.38 | 2.11 |

HTTP status codes of the matrix maps (anything but 200 is a refusal)

| status | code | px | suite | count |
|---|---|---|---|---|

## Convergence and zoom, split by the coarse-grid path

The Fast deposit samples a cell wider than 48 pixels on a coarse grid and upsamples it. A map is direct when under 1 percent of its gas mass sits in such cells at the finer of the two resolutions. Pass = median |delta| of the block-averaged fine map against the coarse map at most 0.02 dex and total mass within 0.2 percent.

| check | bucket | n | pass | median of p50 dex | p90 of p50 dex | worst p50 dex |
|---|---|---|---|---|---|---|
| convergence | direct | 12 | 12/12 | 0.0033 | 0.006 | 0.006 |
| convergence | part coarse (1 to 50 percent) | 177 | 177/177 | 0.0014 | 0.005 | 0.008 |
| convergence | mostly coarse (over 50 percent) | 243 | 243/243 | 0.0001 | 0.004 | 0.016 |
| zoom 20 kpc at 4000 px vs 100 kpc at 2500 px | direct | 0 | 0/0 | - | - | - |
| zoom 20 kpc at 4000 px vs 100 kpc at 2500 px | part coarse (1 to 50 percent) | 2 | 2/2 | 0.0025 | 0.003 | 0.003 |
| zoom 20 kpc at 4000 px vs 100 kpc at 2500 px | mostly coarse (over 50 percent) | 22 | 22/22 | 0.0001 | 0.001 | 0.005 |

Coarse-grid prevalence: share of maps with over 1 percent of the mass in cells wider than 48 pixels

| px | fov kpc | maps | coarse over 1 percent | median coarse mass fraction | p90 |
|---|---|---|---|---|---|
| 2048 | 400 | 72 | 60/72 | 0.177 | 0.730 |
| 2048 | 100 | 72 | 72/72 | 0.414 | 0.994 |
| 2048 | 20 | 72 | 72/72 | 0.837 | 1.000 |
| 4096 | 400 | 72 | 72/72 | 0.515 | 0.922 |
| 4096 | 100 | 72 | 72/72 | 0.685 | 1.000 |
| 4096 | 20 | 72 | 72/72 | 0.919 | 1.000 |
| 512 | 400 | 72 | 12/72 | 0.000 | 0.092 |
| 512 | 100 | 72 | 42/72 | 0.037 | 0.451 |
| 512 | 20 | 72 | 72/72 | 0.238 | 1.000 |

## Mass conservation, tight cases

0 of 216 maps have every reaching cell wholly inside the view, so the sum is exactly predicted. Relative error against the brute-force cell sum: median nan, p99 nan, max nan.

## Exact deposition on real bundles (100 kpc view)

| object | suite | 512 px exact | 2048 px exact |
|---|---|---|---|
| camels_simba_mw63 | CAMELS | 200  0.14s mass -4.1e-06 | 200  2.28s mass -4.1e-06 |
| tng300_sub1379575 | TNG300-1 | 200  0.18s mass +4.6e-07 | 200  3.25s mass +2.2e-07 |
| illustris1_sub402801 | Illustris-1 | 200  0.28s mass -5.3e-07 | 200  2.91s mass +1.6e-07 |
| simba25_g13 | SIMBA | 200  0.21s mass -1.9e-06 | 200  3.46s mass -1.8e-06 |
| tng100_sub442637 | TNG100-1 | 200  0.27s mass -1.2e-07 | 200  2.91s mass +1.1e-07 |
| camels_gz28_0 | CAMELS | 200  0.51s mass -4.4e-07 | 200  5.39s mass +7.4e-07 |
| AuD2 | Auriga | 200  0.41s mass -6.2e-07 | 200  5.53s mass +2.6e-07 |
| m11i | FIRE-2 | 200  0.67s mass -2.0e-07 | 200  7.44s mass +1.0e-07 |
| 488530 | TNG50-1 | 200  0.87s mass -1.4e-07 | 200  9.02s mass +3.3e-08 |
| agora_arepo_mw | AGORA | 200  1.35s mass -1.1e-06 | 200  12.4s mass -1.2e-07 |
| 342447 | TNG50-1 | 200  1.27s mass +1.0e-07 | 200  11.64s mass -4.4e-08 |
| m11d | FIRE-2 | 200  1.96s mass -5.5e-07 | 200  17.49s mass -4.1e-08 |

## Hosted cell map vs the 256 cube preview (488530, 100 kpc half width, voxel 0.78 kpc)

| plane | rms dex | bias dex | p99 dex | best flip/transpose (0,0,0 = same frame) | pixels |
|---|---|---|---|---|---|
| xy | 0.0208 | +0.0155 | 0.0577 | [0, 0, 0] | 32928 |
| xz | 0.0224 | +0.0187 | 0.0508 | [0, 0, 0] | 32928 |
| yz | 0.0235 | +0.0185 | 0.0568 | [0, 0, 0] | 32928 |

## Determinism


## Bundle integrity

12 of 12 bundles: sha256 of the cached file equals the upload manifest and the sha256 in the provenance block; star blocks present in 0; invalid-cell counts (nH or mass not positive): 0 cells in 0 bundles.

Download throughput for bundles over 30 MiB: median 45.8 MiB/s, slowest 1.7 MiB/s, fastest 49.7 MiB/s; 1 of 7 ran at under 10 MiB/s: [('camels_gz28_0', 1.7)]

Slowest warm maps

| wall s | object | view | field | fov | px | Mcells |
|---|---|---|---|---|---|---|
| 63.9 | agora_arepo_mw | face | T | 400 | 4096 | 2.60 |
| 59.8 | 342447 | edge | Z | 400 | 4096 | 3.94 |
| 58.4 | 342447 | edge | T | 400 | 4096 | 3.94 |
| 54.6 | 342447 | face | Z | 400 | 4096 | 3.94 |
| 49.0 | agora_arepo_mw | edge | Z | 400 | 4096 | 2.60 |
| 46.1 | agora_arepo_mw | face | Z | 400 | 4096 | 2.60 |
