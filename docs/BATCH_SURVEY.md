# Batch Sightline Surveys (`cgs survey run`)

One spec file describes a whole survey: which objects, which sightlines, which ions, which instrument, which
ionization model. `cgs survey run spec.toml` casts every sightline, synthesises the spectra, fits Voigt
components automatically, and writes tables, spectra, a covering-fraction table, a methods paragraph and a
provenance record. An interrupted run continues where it stopped.

```bash
cgs survey run examples/survey/tng50_radial.toml --out survey-out/tng50-radial --workers 4
```

`cgs survey` with the older flags (`--n-rays`, `--absorbers`, `--csv`) still works and is unchanged.

## What counts as real

Every ray is labelled in the table column `validity`:

| `validity` | Meaning |
| :--- | :--- |
| `real_cells` | The response says `data_provenance = simulation_cells` and `synthetic = false`. Hosted real-cell bundles and real snapshot files. |
| `stand_in` | Procedural demo halos (`demo-cgm` and the other `demo-*` presets) and any snapshot flagged synthetic. Not simulation data. |

A response that lacks either field is refused, never assumed real. Stand-in rays are refused unless you pass
`--allow-standin`. With the flag they are kept, labelled `stand_in` in every table, drawn with a warning in the
quick-look figure, flagged in `methods.tex`, and never pooled with real cells: the covering-fraction table has
separate rows per validity class. A hosted object whose bundle is not available is not replaced by a stand-in;
that ray simply has no record, and no tables are written until every ray exists (a partial table would bias
covering fractions). Re-run the same command to retry.

## Spec grammar

TOML. Unknown keys are errors, so a typo cannot silently drop a setting. Angles are in degrees, velocities in km/s, lengths in kpc.

```toml
[survey]
name = "tng50-radial"        # required; letters, digits, - and _; names the default output folder
seed = 2026                  # master seed (default 2026)
description = ""

[[target]]                   # one or more; each has exactly one of object_id, suite, snapshot
object_id = "cgm-488530"     # hosted real-cell bundle via /api/hosted/raycast
base_url = "..."             # optional, same meaning as `cgs raycast hosted --base-url`
bundle_url = "..."           # optional explicit .cgs1 URL
scale = "CGM"                # optional atlas scale hint
prefer_local = false         # true: use only the local cache, never the network
simulation = "TNG50-1"       # citation label for the methods paragraph (suite targets set it themselves)
r200c_kpc = 200.0            # needed for b_unit = "r200c" when the object has no catalog entry
label = "my-halo"            # optional id used in file names and tables

[[target]]                   # a suite selection expands to many objects, sorted by catalog id
suite = "TNG50-1"
catalog = "ui/src/data/catalog_901.json"   # default; the catalog ships in the repository, not in the binary
scale = "CGM"
m200c_min = 1e11             # optional mass cuts (solar masses)
m200c_max = 1e12
limit = 20                   # optional: keep the first N

[[target]]                   # a local snapshot, cast in-process via /api/raycast
snapshot = "demo-cgm"        # file path or demo-* preset
demo_cells = 3000
```

```toml
[sightlines]                 # exactly one of b, b_range, random
b_unit = "kpc"               # "kpc" or "r200c" (scaled by each object's r200c)
b = [20, 60, 120]
# b_range = { min = 10, max = 200, n = 8, spacing = "log" }     # "linear" (default) or "log"
# random = { count = 50, b_min = 10, b_max = 200, seed = 7 }    # uniform in projected area; seed defaults to survey.seed
azimuth_deg = [0, 90, 180, 270]    # default [0]; grid modes cross b x azimuth x inclination
inclination_deg = [60]             # default [60]; random mode draws azimuth freely and inclination from this list
length_kpc = 400.0                 # ray length (default 400)
num_samples = 256                  # samples along the ray, 32..=2048 (default 256)
```

```toml
[observation]
ions = ["HI", "CIV", "OVI"]  # required; names as in `cgs raycast` (HI, MgII, SiIV, CIV, NV, OVI, NeVIII, OVII, ...)
instrument = "COS-G130M"     # free-text label recorded in the provenance; it does not set anything
resolving_power = 18000      # required; Gaussian LSF with FWHM = c/R
resolving_power_euv = 3000   # optional, for lines between 100 and 912 A
resolving_power_xray = 1200  # optional, for lines below 100 A
snr = 20                     # continuum S/N per resolution element; omit for noiseless spectra
v_min_kms = -300             # velocity window (defaults -300 .. 300)
v_max_kms = 300
num_pixels = 601
b_turb_kms = 5.0

[model]
ionization = "c17-fg11"      # or "c23-fg20"
hi_model = "snapshot"        # H I source and so how shielding enters: "snapshot" (the simulation's own x_HI),
                             # "cloudy" (table only), "eeos" (cold-phase correction for star-forming cells)

[fit]
voigt = true                 # automatic multi-component Voigt fit of every ion in every ray (default true)

[attribution]                # optional: per-cell optical-depth attribution of ONE ion over a window
ion = "OVI"                  # must also be in observation.ions
v_lo_kms = -150
v_hi_kms = 150
cell_profiles = false        # stored in rays/<key>.json

[covering]
log_n_min = 13.5             # detected: log N_AOD of the observed spectrum at least this ...
sigma = 3.0                  # ... and W_r / sigma(W_r) at least this (ignored for noiseless spectra)
bins = [10, 30, 60, 100, 200]   # edges in the b unit; or n_bins (default 4) equal bins over the sampled range

[output]
parquet = true               # also write .parquet next to every .csv (default true)
spectra = "npz"              # "npz" (one file per ray) or "none"

[slurm]                      # only used by --slurm-script
partition = "public"
qos = "public"
cpus = 4
mem_gb = 16
time = "02:00:00"
array_tasks = 10             # default: one per 50 rays, at most 20
```

## Command line

```text
cgs survey run SPEC [--out DIR] [--workers N] [--url URL --token T] [--allow-standin]
                    [--shard I/N | --aggregate-only] [--slurm-script] [--dry-run] [--json]
```

| Flag | Effect |
| :--- | :--- |
| `--out DIR` | Output folder (default `survey-out/<spec file name>`). An existing folder is resumed. |
| `--workers N` | Rays cast at the same time. The first ray of each object runs alone so the bundle is fetched and indexed once. |
| `--url`, `--token` | Cast hosted objects on a running `cgs serve` instead of in-process. The token is never written to disk. Snapshot targets cannot use `--url`. |
| `--allow-standin` | Keep stand-in rays, labelled and never pooled. |
| `--shard I/N` | Cast only rays with plan index `% N == I` and write no tables. |
| `--aggregate-only` | Build the tables from stored rays without casting. |
| `--slurm-script` | Write `slurm/survey_array.sbatch` and `slurm/survey_merge.sbatch` and exit. Nothing is submitted. |
| `--dry-run` | Count the rays and exit. |

Exit codes: 0 success, 2 spec or gate error (a refused stand-in ray is never stored), 1 incomplete run.

### Resume

Each ray is one file, `rays/<key>.json`, written last and atomically. The key is a hash of the object, the
sightline and every setting that changes the ray (ions, resolving power, S/N, window, models, fit, seed, ray
length and samples). Re-running skips rays that have a valid record. Editing such a setting changes the key, so
old records are not reused and not mixed in. Settings that only change the tables (covering, parquet, slurm,
description) keep the keys, so you can re-bin without recasting: re-run, or use `--aggregate-only`.

### Seeds

The noise seed of each ray is derived from the key and the survey seed, so rays have independent noise and the
result does not depend on worker count, order or sharding. Random sightlines use a SplitMix64 stream seeded
from `random.seed` and the target, so a target's rays do not change when other targets are added. The seed of
every ray is in `rays.csv` (`noise_seed`, as text because it exceeds 53 bits).

### SLURM

```bash
cgs survey run spec.toml --out /scratch/$USER/survey --slurm-script
sbatch /scratch/$USER/survey/slurm/survey_array.sbatch      # prints the array job id
sbatch --dependency=afterok:<id> /scratch/$USER/survey/slurm/survey_merge.sbatch
```

The array runs one `--shard` per task with `--workers` equal to the cores requested; the merge job runs
`--aggregate-only`. The scripts name a partition, QoS, cores, memory and time from `[slurm]`, never a node. Use a
shared filesystem for `--out` so the merge job sees every ray, and the same hosted cache or bundle access on every
node.

## Outputs

| File | Content |
| :--- | :--- |
| `rays.csv`, `rays.parquet` | One row per ray and ion: geometry, `validity`, `noise_seed`, true and AOD columns, equivalent width, `dv90`, `detected`, number of fitted components, `bundle_url`. `log_n_aod` is empty when the AOD integral is empty (the engine reports 0.0 for that). |
| `components.csv`, `components.parquet` | One row per fitted Voigt component: `log_n`, `b_kms`, `v_kms`, reduced chi-square of the ion's fit. |
| `covering_fraction.csv`, `.parquet`, `.tex` | Per validity, ion and bin: rays, detections (`k` and `n`), fraction, 68% Wilson interval. The `.tex` is an AAS `deluxetable`. |
| `spectra/<key>.npz` | `<Ion>_velocity_kms`, `_flux_observed`, `_flux_err`, `_flux_lsf` and `_fit_model` as float64 vectors; read with `numpy.load`. |
| `rays/<key>.json` | The resume record, including the attribution when requested. |
| `quicklook.svg` | Covering fraction against b and log N against b. |
| `methods.tex`, `references.bib` | A methods paragraph for the settings of this run, with citations drawn from the HaloSight registry for the simulation, ionization model and software. |
| `provenance.json` | Software version and git commit, the exact command (token removed), the spec and its SHA-256, seeds, all model settings, ray counts per validity, the data manifest, SHA-256 of every output. |
| `spec.toml` | A copy of the spec that was run. |

The data manifest records, for each hosted bundle, the URL, size and SHA-256 of the cached file. When the run used
`--url`, or the bundle was served from a bricked pack, or the merge ran on another machine, the hash is `null` with a
note saying why; it is never guessed.

## Worked example

`examples/survey/tng50_radial.toml` is six log-spaced impact parameters from 10 to 200 kpc at three azimuths,
H I, C IV and O VI at R = 18000 and S/N = 20, on the hosted bundle for TNG50 subhalo 488530.

```bash
$ cgs survey run examples/survey/tng50_radial.toml --out survey-out/tng50-radial --workers 4
Survey 'tng50-radial': 18 rays (18 real cells, 0 stand-in), 18 cast now, 0 resumed. Wrote survey-out/tng50-radial
```

Measured on one node with a debug build: 38 s for the 170 MB download and the 18 rays. A second run of the same
command casts nothing (`0 cast now, 18 resumed`) and writes identical tables. Excerpt of `covering_fraction.csv`:

```text
validity,ion,b_unit,b_lo,b_hi,n_rays,n_detected,covering_fraction,ci68_lo,ci68_hi
real_cells,CIV,kpc,10,30,6,6,1,0.8571428571428571,1
real_cells,CIV,kpc,100,200,6,2,0.3333333333333333,0.17738489439831545,0.5369008198873988
real_cells,OVI,kpc,100,200,6,5,0.8333333333333334,0.6370238571809905,0.9344047142475809
```

`examples/survey/demo_standin.toml` runs in seconds on the procedural halo and needs `--allow-standin`.

## Limits

- Detection uses the observed spectrum (AOD column and significance) with the thresholds you set; it is not a
  blind line finder, and the Voigt fit uses the engine's automatic fitter with its default component limit.
- One attribution ion and window per survey.
- Suite targets read the catalog JSON from disk (`ui/src/data/catalog_901.json` by default); an installed binary
  outside the repository needs `catalog = "..."`.
- Impact parameters are measured from the origin of the object's frame, the convention of `cgs raycast hosted`.
- The methods paragraph is a starting text. Check it against your spec and add what the registry cannot know.
