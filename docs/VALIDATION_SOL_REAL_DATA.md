# Real-data validation on ASU Sol

The `#[ignore]`d tests in `crates/cgs-core/tests/sol_real_datasets.rs` and
`crates/cgs-core/tests/sol_cohesion_audit.rs` load real simulation files. GitHub CI does not run
them, because the data cannot be redistributed.

## Data root

| Variable | Meaning |
| --- | --- |
| `CGS_SOL_DATA_DIR` | Root that holds every dataset below. On Sol: `/scratch/tsingh65`. |
| `HALOSIGHT_TEST_TNG50_CUTOUT` | `FIRE_FINESST/cutout_590218.hdf5` (TNG50-1 subhalo 590218 cutout) |
| `HALOSIGHT_TEST_FIRE2_DIR` | `FIRE/snapdir_600` (FIRE-2 res7100 zoom, 8 shards, native GIZMO schema; host from `FIRE/halo_600.hdf5`) |
| `HALOSIGHT_TEST_SIMBA_SNAP` | `SIMBA_143_normal/snap_m50n512_143.hdf5` (SIMBA m50n512 full box) |
| `HALOSIGHT_TEST_M61_FITS` | `FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits` |
| `HALOSIGHT_TEST_TNG50_SLIM_488530` | `cgm_work/data/cutout_slim_R400_sub488530.hdf5` |
| `HALOSIGHT_TEST_FIRE2_SLIM_M12I` | `cgm_work/data/fire2_server_gal/m12i/cutout_slim_R400.hdf5` |
| `HALOSIGHT_TEST_SIMBA_SLIM_G825` | `cgm_work/data/simba_gal/simba100_g825/cutout_slim_R400.hdf5` |

Rule (`crates/cgs-core/tests/common/sol.rs`):

- `CGS_SOL_DATA_DIR` unset and no per-dataset variable: the test prints `SKIP` and passes.
- `CGS_SOL_DATA_DIR` set: every dataset the test references is required. A missing file fails.
- A per-dataset variable overrides the root for that one dataset and must exist.

The three `cutout_slim_R400` files store FIRE-2 and SIMBA gas under TNG field names (`GFM_*`). The
bridge reads their code from `CutoutInfo.Selection["source"]`.

## Run

```bash
bash scripts/run_sol_real_data.sh      # node-local clone (e.g. /tmp/cgs/...)
sbatch scripts/run_sol_real_data.sh    # clone on a shared filesystem
```

The script appends one line per run below: UTC time, git SHA, host, verdict and test counts.

## Run log

- 2026-12-05T04:53Z 0d589da5 sc086 PASS (2 passed, 0 failed;8 passed, 0 failed) CGS_SOL_DATA_DIR=/scratch/tsingh65
- 2026-12-05T05:27Z 7b37dd41 sc086 PASS (2 passed, 0 failed;8 passed, 0 failed) CGS_SOL_DATA_DIR=/scratch/tsingh65
- 2026-12-28T15:38Z 25161a8b8 sc061 PASS (2 passed, 0 failed;8 passed, 0 failed) CGS_SOL_DATA_DIR=/scratch/tsingh65
