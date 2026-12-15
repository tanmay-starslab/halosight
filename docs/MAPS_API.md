# Field maps: pixel limits and options

`POST /api/maps/render`, `/api/maps/fits` and `/api/maps/export`. All new fields are optional; omitting them gives the previous output.

| Field | Meaning | Default |
|---|---|---|
| `n_pix` | square side length, 16 up to the server limit | 256 |
| `n_pix_x`, `n_pix_y` | rectangular output, both required together, override `n_pix`; pixels stay square, so `y` spans `n_pix_y / n_pix_x` of the width | square |
| `method` | `column`, `weighted`, `slice`, `maxip`, `minip`, `histo` (nearest bin, temet `histo`), `voronoi_slice` | `column` |
| `weight` | `mass`, `volume`, `none` or any volume field name (weighted and slice maps) | `mass` |
| `fov_width`, `fov_unit` | full field-of-view width in `rvir`, `kpc`, `pc`, `arcsec` or `arcmin`; wins over `box_rvir`, `half_extent_kpc`, `width_rvir`. Angles use the snapshot cosmology and need redshift above 0 | `width_rvir` 2 |
| `depth_kpc` | LOS depth (or slice thickness) in kpc; wins over `depth_fac` | whole snapshot |
| `inclination_deg`, `azimuth_deg` | view direction relative to `view`: azimuth turns about the base line of sight, then inclination tilts away from it (`face` plus 90 is edge-on) | 0, 0 |
| `center_shift_kpc` | `[right, up]` or `[right, up, los]` shift of the view centre; the third entry moves the slice plane, the depth window, the Voronoi plane or the sky observer | 0 |
| `projection` | `ortho`, `equirectangular`, `mollweide`, `azimuthal` | `ortho` |
| `hsml_fac` | multiplier on every cell's smoothing support (temet `hsmlFac`), must be above 0 | 1 |
| `smooth_fwhm_kpc` | Gaussian post-smoothing FWHM in kpc (temet `smoothFWHM`), 0 is off | 0 |
| `particle` | `gas`, `star` or `dm`; see Particle types below | `gas` |

`histo` treats extensive fields (column density, SFR, X-ray) as a column and everything else as a weighted mean. `smooth_fwhm_kpc` works on column, weighted, slice and histo maps; it is refused (400) when sigma exceeds 256 pixels at the chosen resolution, and for maxip, minip and velocity dispersion.

## Particle types

`particle: "star"` maps the star particles (PartType4) of the snapshot with the same kernels, projections, weights, depth, smoothing, export and jobs as gas. `field` then names a star quantity and defaults to `mass`:

| `field` | Quantity | Unit | `column` |
|---|---|---|---|
| `mass` | stellar mass | `log10(Msun kpc^-2)` as a column, `Msun kpc^-3` otherwise | yes |
| `age` | age (mass-weighted mean) | Gyr | no |
| `metallicity` | metallicity (mass-weighted mean) | `log10(Zsun)` | no |
| `luminosity` | i-band luminosity, snapshot units | `log10(i-band luminosity kpc^-2, snapshot units)` | yes |

A field is offered only when the star block carries it. Each star's smoothing support is its `hsml_kpc`; when that is missing or at the loader floor (1e-3 kpc) it is the distance to the 32nd nearest star (k-d tree), and `hsml_fac` scales it. The view centre and camera are those of the gas snapshot, so gas and star maps line up. A weighted star map with `weight: "mass"` needs stellar masses.

`dm` is refused with 422 (`this snapshot has no dark matter particles`): no loader keeps PartType1, so there is nothing to map. An unknown `particle`, or a gas field name with `particle: "star"`, is 400. A snapshot without stars answers 422 `this snapshot has no star particles (PartType4)`.

`GET /api/maps/limits` adds `particle_types`, a list of `{id, label, available, count, reason}` for `gas`, `star` (plus `fields`) and `dm`, computed for the snapshot a render would use now. `reason` is null when available. Without the key (older server) a client offers gas only. The `settings` echoed with exports and jobs carry `particle`.

## Voronoi slice

`method: "voronoi_slice"` returns, for each pixel of the plane through the view centre, the value of the native cell that contains it (nearest cell centre, k-d tree, one query per pixel). It is the field's local value (for `nH` that is cm^-3, not a column) and ignores `weight`, `depth_kpc` and kernels. Periodic wrapping is not applied; the cell list is built from all cells of the snapshot and its memory is not part of the budget (about 12 bytes per cell plus the tree).

## Sky projections

`projection` other than `ortho` puts an observer at the view centre (moved by `center_shift_kpc`). `lon = 0` is along `+los`, `lat` toward `+up`. `equirectangular` is 2:1, `mollweide` is 2:1 and `azimuthal` (equidistant, centred on the line of sight, edge at 180 degrees) is 1:1; with only `n_pix` the height defaults to that ratio. Cells go onto an internal equirectangular grid with an angular kernel of radius `h / r`, so column maps conserve `sum(f V / r^2)` per steradian; Mollweide and azimuthal maps are read from that grid by nearest pixel. Only `column` and `weighted` work; smoothing is refused; `depth_kpc` is the largest distance from the observer; `vel_los` is the radial velocity. `width`, `height` and `projection` are echoed, `half_extent_kpc` and `pixel_scale_kpc` are 0, and the FITS export uses `XLON-CAR`, `XLON-MOL` or `XLON-ARC` in degrees.

## Export

`POST /api/maps/export` takes every render field plus:

| Field | Meaning | Default |
|---|---|---|
| `format` | `png`, `fits` or `npy` | `png` |
| `vmin`, `vmax`, `colormap` | PNG colour range and map (`inferno viridis plasma magma cividis coolwarm gray`); range defaults to the map's 5th and 99th percentiles | p5 p99, `inferno` |
| `raster_width`, `raster_height` | PNG size in pixels, 16 up to the limit | the data size |
| `resample` | `nearest` or `bilinear` when the PNG size differs from the data | `nearest` |

The data size is `n_pix_x` by `n_pix_y`. Row 0 is the bottom of the image in FITS and `.npy` (shape `(n_pix_y, n_pix_x)`, float32, NaN where empty); the PNG is flipped so up is up, and empty pixels are transparent. The resolved settings travel with each file: FITS cards (`FIELD WEIGHT METHOD PROJ NPIXX NPIXY HALFX HALFY DEPTH HSMLFAC SMOOTH INCL AZIM SHIFT CLOUDY SNAP`, plus `DEPOSIT`, `MAPKIND`, `VIEW`, `REDSHIFT`), a PNG `tEXt` chunk `cgs-settings` (JSON with `vmin`, `vmax`, `raster_px`), and for every format the response header `X-CGS-Map-Settings` (JSON). `.npy` has no room for extra header keys, so its settings are only in that response header. `/api/maps/fits` is unchanged and carries no settings cards.

## Errors, never a silent clamp

| Status | When |
|---|---|
| 422 | `n_pix`, `n_pix_x`, `n_pix_y`, `raster_width` or `raster_height` below 16; only one of `n_pix_x` and `n_pix_y`; `hsml_fac` not above 0; negative `smooth_fwhm_kpc`; bad `fov_width`, `fov_unit`, `depth_kpc`, `center_shift_kpc`, angles; `vmin` not below `vmax` |
| 400 | unknown field, weight, method, projection, deposition, format or resample; sky projection with `maxip`, `minip`, `slice`, `histo` or smoothing; smoothing wider than 256 sigma pixels |
| 413 | a side above the limit (body has `requested`, `max`); or the map cannot fit the memory budget (`budget_mb`) |
| 503 with `Retry-After` | other large maps hold the memory budget; retry |

The response echoes `width` and `height` actually produced.

## Size estimate and async jobs

`GET /api/maps/estimate?n_pix_x=1024&n_pix_y=512` (or `n_pix=`; optional `method`, `field`) returns `{n_pix_x, n_pix_y, megapixels, memory_mb, budget_mb, time_s, time_basis, async_recommended, async_threshold_mpix}`. `memory_mb` is the peak the render reserves from the budget. `time_s` is a heuristic of 0.5 s per megapixel, not a measurement for your snapshot. Errors: 422 for a side below 16 or only one side given, 413 above `max_pix` or beyond the memory budget.

Maps above `async_threshold_mpix` (`CGS_MAP_ASYNC_MPIX`, default 4) are meant for jobs; smaller ones, and `/api/maps/render`, behave as before.

| Call | Result |
|---|---|
| `POST /api/maps/jobs` with the `/api/maps/render` body | 202 `{id, state: "queued", progress: 0, status_url, estimate: {megapixels, memory_mb, time_s, time_basis}}` and a `Location` header. The same 400, 413 and 422 as `/render` come back now, not later. 429 with `Retry-After` when `CGS_MAP_JOBS_QUEUE` (default 16) jobs are queued or running |
| `GET /api/maps/jobs/{id}` | `{id, state, progress, progress_kind: "estimated", elapsed_s, megapixels, memory_mb, time_s}` plus `result` (the `/render` map) and `settings` once `state` is `done`, or `error` and `error_status` once `failed`. `Accept: application/x-cgs-bin` works as on `/render`; `?result=false` leaves the map out while polling. 404 for an unknown or expired id |
| `DELETE /api/maps/jobs/{id}` | queued or running: 200 `{id, state: "cancelled", progress}`; finished: 200 `{id, state: "deleted"}` |

`state` is `queued`, `running`, `done`, `failed` or `cancelled`. `progress` never decreases, is 0 while queued, 1 when done, and while running is estimated from elapsed time against `time_s` and held at 0.95 until the map is finished, because the renderer reports no progress. Cancelling a running job drops its result at once, but the render itself cannot be interrupted: it runs to the end and then frees its memory, and its concurrency slot is held until then. At most `CGS_MAP_JOBS` (default 2) jobs render at once; a job waits for its memory share of `CGS_MAP_MEM_MB` instead of failing with 503. Finished jobs are kept for 10 minutes, at most 8 of them. Jobs live in server memory and are lost on restart.

## Hosted cells

`/api/maps/render`, `/api/maps/export` and `/api/maps/jobs` take two more fields.

| Field | Meaning | Default |
|---|---|---|
| `source` | `loaded` (the loaded snapshot or demo halo) or `hosted_cells` (the real gas cells of a hosted object) | `loaded` |
| `object_id` | the hosted object, the same ids as `/api/hosted/raycast` (`cgm-488530` or `488530`); needed with `hosted_cells` | none |

With `hosted_cells` the server resolves the object to its CGS1 gas bundle with the same candidate list, disk cache, memory cache and size and memory limits as `/api/hosted/raycast`, then renders from the cells. Every pixel size up to `CGS_MAX_MAP_PIX`, projection, method, kernel, view, tilt, shift and field of view works as for any snapshot. The bundle sits in the server's frame (the viz-pack disk frame), so `view` names mean the same as in the 3D view.

The map carries a `provenance` block (also in a finished job's `result` and in the export header `X-CGS-Map-Settings`):

| Key | Meaning |
|---|---|
| `source`, `object_id`, `bundle_url`, `cache_status` | where the cells came from (`MISS` downloaded now, `HIT` disk cache, `MEMORY-HIT` already parsed) |
| `cells_total`, `cells_in_view` | cells in the bundle, and cells that touch this view |
| `cell_size_median_kpc`, `cell_size_min_kpc` | kernel support radius `h` (times `hsml_fac`) of the cells in view; absent for sky projections |
| `pixel_kpc` | pixel width in kpc |
| `finer_than_cells` | `true` when the pixel is smaller than the median cell size here, so the extra pixels are interpolation |

Gas only: bundles hold no stars or dark matter, so `particle` other than `gas` is a 422. A missing bundle is an error that says so (404, or 503 when the host cannot be reached and nothing is cached, 413 over the size or memory limit; the body has `source: "hosted_cells"`, `available: false` and `checked_urls`). The server never answers with the 256 cube or another halo instead. `POST /api/maps/jobs` validates pixels and memory at once without downloading; the job fetches the bundle and fails with the same message if it is missing.

The 256 cube stays the instant preview in the app; the app asks for the cell map next and swaps it in. `capabilities.hosted_cells` in `/api/maps/limits` tells a client the server can do this.

## Exact deposition budget

`deposition: exact_cubic` and `exact_wendland` refuse a map when the number of pixel-cell evaluations passes a budget (HTTP 400, body names the count and the limit). The budget used to be a fixed 4e7, which refused every size of the 488530 bundle from 512 pixels up. It is now `CGS_EXACT_2D_EVAL_BUDGET` when set, else 4e7 per worker thread times the thread count, so the wall time a request may take stays what 4e7 meant on one thread. A job may use 4 times that. Measured on the 488530 bundle (2,028,706 cells) with `CGS_EXACT_2D_EVAL_BUDGET` unset: the old fixed budget refused `exact_cubic` at every size from 512 pixels (2.5e8 evaluations over a 400 kpc view at 512, 9.3e8 at 1024, 3.6e9 at 2048). With the scaling a 32-thread server draws 1024 pixels exact (80 s on a shared node, 800 kpc wide) and, as a job, 2048 pixels of a 400 kpc view; an 8-thread laptop passes 512 pixels as a request and 1024 as a job, and needs the variable for 2048. Exact costs about 1 to 4 microseconds of CPU per evaluation (the quadrature subdivides every pixel cut by a kernel edge), so it is minutes at 1024 pixels and more, which is why `fast` stays the default and the app sends exact maps of 0.25 megapixels and up as jobs. `fast` on the same bundle, 8 threads on a shared node: 1024 pixels 1.5 s and 2048 pixels 4.0 s, 400 kpc wide. Banded accumulation was not needed: the accumulators already fit `CGS_MAP_MEM_MB`.

## Server settings

| Variable | Default | Meaning |
|---|---|---|
| `CGS_MAX_MAP_PIX` | 2048 | side-length limit, between 512 and 16384 |
| `CGS_MAP_MEM_MB` | 2048 | peak memory budget for field maps; the number of parallel accumulators is reduced to fit it |
| `CGS_MAP_JOBS` | 2 | jobs rendering at once |
| `CGS_MAP_JOBS_QUEUE` | 16 | queued plus running jobs before 429 |
| `CGS_EXACT_2D_EVAL_BUDGET` | 4e7 per thread | exact deposition work cap, pixel-cell evaluations |
| `CGS_MAP_ASYNC_MPIX` | 4 | megapixels above which `async_recommended` is true |

`GET /api/maps/limits` returns `min_pix`, `max_pix`, `mem_budget_mb`, `in_flight_mb`, and everything a client needs to show only what this server supports: `methods`, `depositions`, `projections`, `weights`, `extra_fields`, `fov_units`, `views`, `export_formats`, `colormaps`, `ranges`, a `capabilities` object of booleans (`rectangular_pixels hsml_fac smooth_fwhm weight_field inclination_azimuth center_shift fov_units depth voronoi_slice sky_projections export binary_payload`) and short `notes`. A key that is missing means an older server: hide that control.

## Parity and speed

Checked in `crates/cgs-core/src/maps.rs` (`view_option_tests`): rectangular maps equal the central rows of the square map; the rectangular Gaussian blur matches scipy (`tests/fixtures/gauss_reflect_rect_9x5.json`); a whole-pixel centre shift translates the image; Voronoi slices equal a brute-force nearest-cell search; single cells land on the analytic pixel in every sky projection; equirectangular columns conserve flux; weighted maps agree with temet 0.9.2 `sphMap` on a 2016-cell cloud (`tests/fixtures/temet_sphmap_2016.json`) to a mean 0.004 dex and at most 0.04 dex in log T. Max-IP does not match temet (mean 0.2 dex): temet's support convention for it differs and is not reproduced. `scripts/bench_maps_vs_temet.py` times temet on the lattice used by the ignored Rust bench `bench_maps_vs_temet`.

The live projection RPC, the panel grid and the stellar composite keep their 512 limit.
