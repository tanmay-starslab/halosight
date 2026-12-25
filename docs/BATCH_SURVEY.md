# Batch survey: `cgs survey run`

One spec file describes a survey: which objects, which sightlines, which ions, which mock observation.
`cgs survey run spec.toml` casts every sightline on hosted real-cell gas bundles, fits Voigt components
to every ion on every ray, and writes tables, spectra, covering fractions, a methods paragraph, a
quick-look figure and a provenance record that lets someone else reproduce the numbers.

It uses the routes that already exist (`POST /api/hosted/raycast` for real cells, `POST /api/raycast`
for procedural stand-ins). For the same geometry a survey ray hits the same cells and gets the same true
column densities as `cgs raycast hosted` (checked on one ray of the example: 130 cells, identical log N for
H I, C IV and O VI). Quantities measured on the synthetic spectrum follow the survey's own instrument settings.
`cgs survey` with its original flags (quick Monte Carlo survey, SPICE absorber catalog) is unchanged.

## Quick start

```bash
cgs survey run examples/survey_cgm_hosted.toml --out cgm_hosted_survey
```

The worked example is [`examples/survey_cgm_hosted.toml`](../examples/survey_cgm_hosted.toml): one hosted
halo, six impact parameters (25 to 150 kpc), four azimuths, H I, C IV and O VI at R = 18000 and
S/N = 15 per resolution element. Run on a development build with the hosted bundle already cached it took
about 20 s for 24 rays on 4 workers. A 20-ray grid (five impact parameters, four azimuths, same ions) on the real TNG50 488530 bundle took 41 s on one worker with the bundle cached, and 1 and 4 workers gave byte-identical tables. The O VI part of its covering-fraction table:

```
ion   b (kpc)   rays   detected   f_c    68% Wilson interval   log N threshold
O VI  25        4      4          1.00   0.80 to 1.00          13.5
O VI  50        4      4          1.00   0.80 to 1.00          13.5
...
```

Four rays per bin is a smoke test, not a result. For a measurement use many azimuths or a random draw.

Hosted bundles are downloaded from Hugging Face and cached (under `CGS_CACHE_DIR` or the default cache
directory; symlinked cache roots are supported as long as they resolve to a real directory).

Re-running the same command resumes: finished rays are skipped, so an interrupted survey costs only the
rays that were not done.

## Spec grammar

TOML. Unknown keys are errors. Every problem found is reported at once.

### `[survey]`

| Key | Type | Meaning |
| --- | --- | --- |
| `name` | string, required | 1 to 64 characters of letters, digits, `_`, `-`. Names the default results directory. |
| `description` | string | Free text, copied to the manifest. |

### `[server]` (optional)

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | none | Base URL of a running `cgs serve`. Omit to use the in-process engine. The token comes from `--token` or `CGS_AUTH_TOKEN` and is never written to any output. |
| `timeout_ms` | 120000 | Per-request timeout. |

### `[[object]]` and `[[suite]]`

At least one is required.

| Key | Applies to | Meaning |
| --- | --- | --- |
| `id` | object | Hosted object id, for example `cgm-488530`. |
| `name` | suite | Label written to the `suite` column. |
| `ids` | suite | List of object ids. |
| `source` | both | `hosted` (default): real simulation cells. `procedural`: a demo object, a stand-in that is not simulation data; the server is asked for `demo-<id>`. See the validity gate. |
| `base_url`, `bundle_url` | object | Optional overrides, confined by the server to its allowed Hugging Face prefix. |

### `[sightlines]`

Give either a grid (`impact_kpc`) or a random draw (`[sightlines.random]`), not both.

| Key | Default | Meaning |
| --- | --- | --- |
| `impact_kpc` | none | Impact parameters in kpc. |
| `azimuth_deg` | `[0]` | Azimuths in degrees. Grid only. |
| `inclination_deg` | `[60]` | Inclinations in degrees, 0 to 180. Grid only. |
| `length_kpc` | 400 | Ray length. |
| `num_samples` | server default | Samples along the ray, 32 to 2048. |

A value list can be written as a number, a list, or a range table:

```toml
impact_kpc = 50                                              # one value
impact_kpc = [20, 50, 100]                                   # explicit list
impact_kpc = { min = 10, max = 150, step = 10 }              # 10, 20, ..., 150
impact_kpc = { min = 10, max = 300, count = 8, spacing = "log" }
azimuth_deg = { min = 0, max = 360, count = 4, endpoint = false }   # 0, 90, 180, 270
```

A grid is the product of impact parameters, azimuths and inclinations, for every object.

`[sightlines.random]`:

| Key | Default | Meaning |
| --- | --- | --- |
| `count` | required | Sightlines per object. |
| `b_min_kpc`, `b_max_kpc` | 0, required | Impact-parameter range. |
| `seed` | required | Seed of the draw. |
| `b_distribution` | `area` | `area`: uniform in b squared (uniform on the sky). `uniform`: uniform in b. |
| `inclination_deg` | 60 | Fixed inclination. |
| `isotropic_inclination` | false | Draw inclinations isotropically instead. |

Azimuth is uniform in [0, 360).

### `[observation]`

| Key | Default | Meaning |
| --- | --- | --- |
| `ions` | required | Ion names, for example `["HI", "CIV", "OVI"]`. |
| `resolving_power` | required | R = lambda / FWHM, 10 to 1e6. Also `resolving_power_euv` and `resolving_power_xray`. |
| `instrument` | none | A label recorded in the manifest. Only `resolving_power` is used; there are no preset lookups. |
| `snr` | none | Continuum S/N per resolution element. Omitted or 0 means noiseless. |
| `noise_seed` | 2026 | Base noise seed. |
| `velocity_window_kms` | `[-300, 300]` | Spectral window. |
| `num_pixels` | 601 | 16 to 4096. |
| `b_turb_kms` | 0 | Turbulent broadening, km/s, added to the thermal width. See [LINE_WIDTHS.md](LINE_WIDTHS.md). |

### `[model]`, `[fit]`, `[attribution]`

| Section and key | Default | Meaning |
| --- | --- | --- |
| `model.ionization` | server default (`c23-fg20`) | `c23-fg20` or `c17-fg11`. |
| `model.hi_model` | server default | Source of the neutral hydrogen fraction: `snapshot`, `cloudy` or `eeos`. |
| `model.estimator` | `auto` | Sightline estimator: `auto`, `kernel` or `nearest_cell` ([SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md)). The `estimator` column of `rays` holds the one used. |

| `fit.enabled` | true | Automatic multi-component Voigt fit of every ion on every ray. |
| `attribution.ion` | none | Trace this ion's optical depth back to ray cells. Must be in `observation.ions`. |
| `attribution.window_kms` | the observation window | Velocity window of the attribution. |
| `attribution.top_cells` | 5 | Cells kept per ray, 1 to 64. |

There is no per-survey shielding option. Self-shielding of the UV background is part of the embedded CLOUDY
tables (the Rahmati et al. 2013 attenuation prescription named in the engine), and the same tables serve every
ray. `methods.tex` says so and names the `hi_source` and the star-forming gas rule (`cold_phase`) the server reported.

Attribution covers one ion per survey. Another ion needs another survey.

### `[covering]`

| Key | Default | Meaning |
| --- | --- | --- |
| `criterion` | `log_n` | `log_n`: the engine's true column density at least the threshold. `ew_sigma`: W_r over its error at least `min_sigma` (needs `observation.snr`). See the note on noise below. |
| `default_log_n_min` | 13.0 | Threshold for `log_n`. |
| `log_n_min` | none | Per-ion table, for example `OVI = 13.5`. |
| `min_sigma` | 3.0 | Threshold for `ew_sigma`. |
| `b_edges_kpc` | see below | Bin edges. Default: one bin per distinct b for a grid, five equal bins for a random draw. |

Confidence intervals are 68% Wilson score intervals.

## Determinism

The ray list is a pure function of the spec. A ray's key is the first 20 hex characters of a SHA-256 of
object, source, geometry and draw index. Random sightlines are drawn from a stream seeded by
`(seed, object, index)`, so adding objects or raising `count` never changes the rays already drawn.
Each ray's noise seed is derived from `noise_seed` and its key (column `noise_seed`), so rays have
independent noise and every ray reproduces on its own, whatever the worker count or order.
A run interrupted and resumed produces byte-identical tables to an uninterrupted run
(`crates/cgs-cli/tests/survey_run.rs` checks this).

## The validity gate

Every ray is labelled `real_cells` or `stand_in`, judged from what the server reports
(`data_provenance` and `synthetic` in the reply), never from the request.

* An object with `source = "procedural"` is refused before anything runs unless you pass `--allow-standin`.
* A `hosted` object whose reply is not real cells is a failed ray. It is not written, and the run fails.
* A hosted object with no bundle is a failed ray (`unavailable`). There is no silent fallback to a stand-in.
* Tables are not built from a directory holding any stand-in ray without `--allow-standin`.
* With `--allow-standin`, stand-in rays stay in separate rows: `provenance` is on every row, covering
  fractions are computed per provenance and never pooled, the LaTeX table and the figure are labelled
  stand-in, `methods.tex` starts with a warning, the manifest sets `contains_stand_in`, and
  `STANDIN_WARNING.txt` is written.

## Resume, parallelism, Slurm

Each finished ray is one file, `rays/<key>.json`, written atomically. Resume is simply "skip rays whose
file exists". A results directory only resumes with a spec that has the same physics: observation, model,
fit, attribution and ray length (`physics_hash` in the manifest), and the same engine version. Anything else
needs a new `--out`. Extending the impact-parameter list, azimuths or objects is allowed: tables take their
order from the current spec, so an extended and resumed survey gives the same tables as a fresh run of the
extended spec. With `server.url` set, resuming needs the server to be reachable (its version is checked);
`--collect-only` does not.

```bash
cgs survey run spec.toml --out results --workers 4          # 0 means automatic, at most 4
cgs survey run spec.toml --out results --shard 3/8          # rays with index mod 8 = 3, no tables
cgs survey run spec.toml --out results --collect-only       # tables from rays already on disk
cgs survey run spec.toml --no-collect                       # cast only
cgs survey run spec.toml --out results --dry-run            # count rays and how many are done; writes nothing
```

If any ray fails, the others are still saved, `failures.json` lists the failures, no tables are built and
the exit code is non-zero. Fix the cause and run again.

For a cluster, `--slurm run.sbatch` writes an array script and exits without submitting anything:

```bash
cgs survey run spec.toml --out results --slurm run.sbatch --slurm-array-tasks 16 --slurm-mem-gb 4 --slurm-cpus 2
sbatch run.sbatch
```

Each array task runs its own `--shard i/N`. The script ends with a commented `sbatch --dependency=afterok`
line that runs `--collect-only` once all tasks finish. Partition (default `public`), time, memory and CPUs
are options; no node is ever pinned. Size the request to the survey: time one small shard first (the 24-ray example above took 19 s of wall time on
4 workers in a development build) and scale from that.

## Outputs

| File | Content |
| --- | --- |
| `rays.csv`, `rays.parquet` | One row per ray and ion: geometry, provenance, seeds, true column density, observed W_r and error, AOD column, dv90, centroid, saturation, number of fitted components, reduced chi squared, model and bundle. |
| `components.csv`, `components.parquet` | One row per fitted Voigt component: log N, b, velocity, per ray and ion. |
| `attribution_cells.csv`, `.parquet` | With `[attribution]`: the top cells per ray with log T, log nH, log Z, position and share of the optical depth. |
| `spectra.npz` | `velocity_kms`, `ray_key`, `object_id`, `provenance`, geometry, and per ion `flux__ION`, `flux_err__ION`, `model_flux__ION` shaped (rays, pixels). `model_flux` is NaN where no fit exists. |
| `covering_fraction.csv`, `.tex` | Covering fraction per provenance, ion and bin, with 68% Wilson intervals. The `.tex` is an AASTeX `deluxetable`. |
| `methods.tex`, `methods_refs.bib` | A methods paragraph with `\citep` keys and the matching BibTeX. |
| `quicklook.svg` | Covering fraction against impact parameter. |
| `manifest.json` | Provenance record, see below. |
| `spec.toml` | Exact copy of the spec that was run. |
| `rays/` | One JSON record per ray: the unit of resume. |

CSV and Parquet are written from the same in-memory table. Nulls (for example no fit) are empty CSV cells
and Parquet nulls. The Parquet files are plain, uncompressed, single row group files; they were checked
by reading them back with pyarrow. The writer is in this repository because the `parquet` crate pulls a
CC0-licensed transitive dependency that `deny.toml` does not allow.

Read them from Python:

```python
from cgs_client import read_survey_table
rays = read_survey_table("results", "rays")      # list of dicts, numbers parsed, blanks as None
```

## Provenance

`manifest.json` holds: the version and git commit of the `cgs` binary that ran the command (`-dirty` if
the tree had uncommitted changes), the engine that did the physics (in-process, or the server behind
`server.url` with the engine version its `/api/health` reported; the server's commit is not reported), every
command that touched the directory with its time (a `--token` value is replaced by `<redacted>`), the SHA-256
of the spec and the physics hash, the noise and sightline seeds with the rule that derives each ray's seed,
all settings, the models the server reported, per-object bundle URL and cache status, counts of real and
stand-in rays, and the size and SHA-256 of every output file.

The server does not return a content hash of the gas bundle, so `manifest.json` has `data.bundles`: for each
bundle URL the SHA-256 and size of the cached file on the machine that wrote the tables. The hash is `null`
with a note when the survey used `server.url` (the cache is the server's), when the URL is not under the
hosted Hugging Face prefix, or when the file is not in this machine's cache (for example `--collect-only` on
another machine). It is never guessed. A `resolve/main` URL can change when the dataset is updated; the hash
tells you which version you used. To pin one, put a revision in `bundle_url`. A different `base_url` or
`bundle_url` makes different rays, so changing it never reuses rays from another bundle.

## Methods paragraph and citations

`methods.tex` is written for pasting into a paper. It states the number of sightlines and objects, the
sightline rule, the ionization tables and UV background, the instrument settings, the fit and the
covering-fraction statistic. Cited with the keys in `methods_refs.bib`: CLOUDY c17.03 (Ferland et al.
2017), CLOUDY c23.01 (Chatzikos et al. 2023), the FG11 and FG20 backgrounds (Faucher-Giguere et al. 2009
and 2020) and Wilson (1927). The CLOUDY and FG20 entries are taken from entries already in this repository.
The FG09 and Wilson entries were written for this feature, with journal, volume and pages matching the
repository's own references; check them before submission. Add the citation for the simulation the hosted
object comes from yourself: the survey does not know which simulation a bundle is.

## Python SDK

```python
from cgs_client import CgsClient, run_survey
spec = {
    "survey": {"name": "demo"},
    "object": [{"id": "cgm-488530"}],
    "sightlines": {"impact_kpc": [25, 50, 100], "azimuth_deg": [0, 90, 180, 270]},
    "observation": {"ions": ["HI", "OVI"], "resolving_power": 18000, "snr": 15},
}
with CgsClient("http://127.0.0.1:8790") as cgs:
    summary = run_survey(spec, "results", client=cgs)   # casts on this client's server, resumes if re-run
```

`run_survey` calls the `cgs` binary (found on `PATH`, or pass `cgs_bin=`). With `client=`, a dict spec
without `server.url` is cast on the client's server; without it the in-process engine is used. The
client's token goes to the child process through `CGS_AUTH_TOKEN`, never the command line.
`survey_spec_to_toml(spec)` returns the TOML text.

## Limits

* Fits are the engine's automatic Voigt fitter on the synthetic spectrum. No fit is better than its
  `fit_reduced_chi2` says; check it. `fit_log_n` is the summed fitted column. Use it only where
  `fit_column_status` is `measured`; for `lower_limit` quote `fit_log_n_limit`, and `fit_warnings` says why.
  `fit_minus_gas_dex` compares the fit with `log_n_true`. Rays cast before these columns existed leave them empty. Rules and error rates: [LINE_WIDTHS.md](LINE_WIDTHS.md).
* The engine measures W_r, N_AOD, dv90 and the centroid on the noiseless, LSF-convolved spectrum and derives
  their errors from the S/N. The noise realization (seeded per ray) is in the saved `flux` and `flux_err` and
  in the Voigt fits, not in `ew_ma`, `log_n_aod` or `dv90_kms`. So `ew_sigma` is an expected significance, and
  those columns do not change with `noise_seed`.
* `log_n_true` is the integrated column density along the whole ray, including gas far from the halo.
  Use `criterion = "ew_sigma"` for an observational detection criterion.
* Covering fractions pool all objects of a bin. Use the `suite` and `object_id` columns of `rays.csv` to
  split them.
* Rays outside every `b_edges_kpc` bin are left out of the covering table, not of `rays.csv`.
* There is no live progress file for Slurm shards; look at the finished `rays/` count.
* There is no UI form for this yet.
