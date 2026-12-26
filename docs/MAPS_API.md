# Field maps: pixel limits and options

`POST /api/maps/render`, `/api/maps/fits` and `/api/maps/export`. All new fields are optional; omitting them gives the previous output.

| Field | Meaning | Default |
|---|---|---|
| `n_pix` | square side length, 16 up to the server limit | 256 |
| `n_pix_x`, `n_pix_y` | rectangular output, both required together, override `n_pix`; pixels stay square, so `y` spans `n_pix_y / n_pix_x` of the width | square |
| `method` | `column`, `weighted`, `slice`, `maxip`, `minip`, `maxip_temet`, `minip_temet`, `histo` (nearest bin, temet `histo`), `histo_maxip`, `histo_minip`, `voronoi_slice` | `column` |
| `weight` | `mass`, `volume`, `none` or any volume field name (weighted and slice maps) | `mass` |
| `fov_width`, `fov_unit` | full field-of-view width in `rvir`, `kpc`, `pc`, `arcsec` or `arcmin`; wins over `box_rvir`, `half_extent_kpc`, `width_rvir`. Angles use the snapshot cosmology and need redshift above 0 | `width_rvir` 2 |
| `depth_kpc` | LOS depth (or slice thickness) in kpc; wins over `depth_fac` | whole snapshot |
| `inclination_deg`, `azimuth_deg` | view direction relative to `view`: azimuth turns about the base line of sight, then inclination tilts away from it (`face` plus 90 is edge-on) | 0, 0 |
| `center_shift_kpc` | `[right, up]` or `[right, up, los]` shift of the view centre; the third entry moves the slice plane, the depth window, the Voronoi plane or the sky observer. A periodic box wraps about the shifted centre | 0 |
| `projection` | `ortho`, `equirectangular`, `mollweide`, `azimuthal` | `ortho` |
| `hsml_fac` | multiplier on every cell's smoothing support (temet `hsmlFac`), must be above 0 | 1 |
| `smoothing_preset` | which support radius `hsml_fac` multiplies: `kernel`, `halosight` or `temet`, see [Smoothing presets](#smoothing-presets) | `kernel` for particle data with a kernel record, else `halosight` |
| `cell_set` | `all`, `fof` or `subhalo`, see [Cell sets](#cell-sets) | `all` |
| `smooth_fwhm_kpc` | Gaussian post-smoothing FWHM in kpc (temet `smoothFWHM`), 0 is off | 0 |
| `particle` | `gas`, `star` or `dm`; see Particle types below | `gas` |

`histo` treats extensive fields (column density, SFR, X-ray) as a column and everything else as a weighted mean. `smooth_fwhm_kpc` works on column, weighted, slice and histo maps; it is refused (400) when sigma exceeds 256 pixels at the chosen resolution, and for maxip, minip and velocity dispersion.

## Gas surface density

`field: "sigma_gas"` (also `coldens_msunkpc2`, the default field of the TNG web tool) is the gas mass per area in
`log10(Msun kpc^-2)`; `sigma_gas_cgs` is the same map in `log10(g cm^-2)`. `rho` with `method: "column"` gives
`sigma_gas`. The `nH` column is the hydrogen of the same cells: their mass times the cell's own hydrogen
fraction where the data store one, else 0.76, over the proton mass.

## Smoothing presets

`smoothing_preset` names the support radius of a gas element, and `hsml_fac` multiplies it (default: the factor in the
table). Without it, particle data with a kernel record use `kernel`, recorded grid cells are drawn as their own boxes
([Grid cells](#grid-cells)) and everything else uses `halosight`.

| Preset | Support of a gas element | `hsml_fac` |
|---|---|---|
| `kernel` | the simulation's own kernel shape and radius, the ones its sightlines use ([SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md)); 422 for data without a kernel record | 1 |
| `halosight` | 2.0 cell radii, or the stored `hsml` of a cell where that is larger | 1 |
| `temet` | 2.5 cell radii, temet's gas default | 1.25 |

A cell radius is the radius of a sphere of the cell's volume, `V = m X_H / (n_H m_p)`, with the cell's own `X_H` where
the data store one. A preset, or an `hsml_fac` other than 1, gives grid cells a kernel too. On moving-mesh and grid data `hsml_fac: 1.25` alone still means `temet`. On particle data it
multiplies the kernel radius and is reported as `custom`; ask for `smoothing_preset: "temet"` there.

The kernel record gives the shape as well: cubic, quartic or quintic spline, Wendland C2, C4 or C6. `deposition:
"exact_cubic"` and `"exact_wendland"` keep the shape they name and take only the radius. `/api/maps/panel-grid` and the
dust screen of stellar composites follow the default rule.

### Products that do not follow these presets

These take `X_H = 0.76` in every cell and a radius of their own: 3D cubes and spectral cubes two cell radii, the X-ray
and Sunyaev-Zel'dovich maps (`/api/projections/map`), VO images and the quick FITS projection at least three (except
recorded grid cells: the last three draw their boxes, as the field maps do). Do not divide or
subtract them and a 2D map without allowing for the difference. Measured on one FIRE-2 and one TNG50 object, 128 by 128
pixels over two virial radii along z (`benchmarks/results/old_kernel_rule.json`, from
`crates/cgs-core/examples/old_kernel_rule_check.rs`), as total over the 2D map's total, then the median and 99th
percentile of the difference per pixel:

| Product | `cgm-m11e` | `cgm-488530` |
|---|---|---|
| 3D cube, `n_H` summed along z | x1.015, 0.008 dex, 0.054 dex | x1.015, 0.008 dex, 0.049 dex |
| Spectral cube, H alpha moment 0 | x1.039, 0.010 dex, 0.045 dex | x1.065, 0.008 dex, 0.026 dex |
| Soft X-ray map | x1.090, 0.020 dex, 0.496 dex | x1.052, 0.029 dex, 0.187 dex |
| Compton y map | x1.025, 0.007 dex, 0.015 dex | x1.022, 0.009 dex, 0.032 dex |
| Quick FITS projection, `N_H` | x1.025, 0.007 dex, 0.016 dex | x1.025, 0.009 dex, 0.032 dex |

The totals differ because the volume of a cell goes as `X_H`, whose median is 0.750 and 0.748 here and which is lower in
metal-rich gas; for the cube the map also counts whole every cell that reaches into its depth window. The kernel radius
only moves signal between pixels. In the FIRE-2 X-ray map 1% of the pixels differ by more than 0.5 dex, the worst by
11 dex. The spectral cube has no 2D map here; it is compared with
itself at the default rule's radius and hydrogen fraction. VO images come from the X-ray and Sunyaev-Zel'dovich code and
were not measured separately. The XRISM and SZ lab has its own, smaller kernel and was not measured.

Every map answer, `X-CGS-Map-Settings` and the FITS card `SMOOTHPR` say which one was used: `smoothing_preset` is
`kernel`, `halosight`, `temet`, `custom` (another factor) or `none` (a method with no kernel, and grid cells drawn as boxes). The presets describe gas;
temet's own default for stars is a factor 1.

## Grid cells

Cells of RAMSES, Enzo, FLASH and Athena++ data and of the hosted TIGRESS, SILCC and The Well patches are cubes, and maps
draw them as cubes. A pixel holds the length of sight inside each cell's box, averaged over the pixel: the mean of the
`grid_cell_intersection` sightlines ([SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md#grid-cells)) through it. Up to
0.9.4 every cell was spread over a round kernel, which left a dot pattern with the period of the cells: 0.25 dex over a
box of one density, with `fast` and the `exact_*` kernels alike.

Which data are grid cells is read from the `cube` record that sightlines use, never guessed from the code or the values.
The answer's `deposition`, the header `X-CGS-Map-Settings` and the FITS card `DEPOSIT` name the method:

| `deposition` | View | Method |
|---|---|---|
| `grid_cells_exact` | along the grid axes | overlap of the cell's square with each pixel; exact |
| `grid_cells_tilted` | any other orthographic view | the depth of a box is linear between its projected edges, so its integral over each pixel is exact too (scanline over the edges; agrees with the clipped polyhedron to 1e-10 of a cell side) |
| `grid_cells_sky` | sky projections | each cell sampled by rays from the observer, at least 2 by 2 per pixel and 4 per cell side; cells finer than that keep their exact total |

- `fast`, `exact_cubic` and `exact_wendland` give the same map: a box has no kernel. The Exact time limit does not apply.
- `depth_kpc` and slices cut the cells at the window. A slice of no thickness takes the cells its plane cuts.
- Weighted means weight each cell by the part of it in front of the pixel. `maxip` and `minip` take every cell that
  covers part of the pixel.
- The volume of a cell is its side cubed, not `m X_H / (n_H m_p)` with `X_H = 0.76`. Where the simulation has another
  hydrogen fraction and the file does not store it (0.700 in TIGRESS, 1/1.4 in SILCC), columns were 0.036 and 0.027 dex too high before.
- `histo`, `maxip_temet`, `minip_temet` and `voronoi_slice` keep the rules of their names. `voronoi_slice` takes the
  nearest centre, so beside a change of resolution it can show the neighbour.
- In a periodic box a view along the axes shows a cell cut by the box face on both sides. A tilted view draws it whole,
  on the side of its centre.
- 3D cubes and spectral cubes still use round kernels on grids.

**Still round, with the reason in `deposition_reason`** (FITS card `DEPWHY`; the app's badge then says Round kernels): a smoothing factor or preset was asked
for; one cell in `k` was loaded; cells that are not cubes, not whole fractions of the root cell, or below the 0.001 kpc
floor of the stored size. Of the hosted objects this is only `silcc_s100_swrc_s2000`, whose cells are 0.03 percent
shorter in z.

**The Well.** Its hosted cell centres run from face to face of the box, 1/63 apart, while the cells are 1/64 wide. The
registry records this (`lattice: "centres_to_faces"`) and maps put every cell back in its place, up to half a cell from
the stored centre at the edge; a file whose centres do not lie on that lattice keeps its own. Sightlines through these
five objects still use the nearest stored centre.

**Accuracy** (`scripts/validate_grid_maps.py`, `benchmarks/results/grid_cell_maps.json`):

| Data | new, worst pixel | before: median, worst | zoom, 1 percent of the box, before | 4096 pixels, before and now | 4096 pixels tilted, before and now |
|---|---|---|---|---|---|
| RAMSES `output_00080` | 1.9e-06 | 0.049, 0.92 | 0.037, 0.21 | 12.8 s, 1.4 s | 11.4 s, 3.0 s |
| Enzo `IsolatedGalaxy` | 1.9e-06 | 0.037, 0.54 | 0.030, 0.56 | 5.4 s, 1.2 s | 5.2 s, 2.7 s |
| FLASH `GasSloshing` | 1.9e-06 | 0.002, 0.10 | 0.034, 0.15 | 23.4 s, 1.7 s | 22.9 s, 6.4 s |
| TIGRESS `r8_4pc_s0240` | 1.9e-06 | 0.036, 0.13 | 0.073, 0.32 | 18.9 s, 1.3 s | 17.7 s, 4.6 s |
| SILCC `b6_1pc_s6000` | 1.9e-06 | 0.030, 0.77 | 0.096, 0.50 | 22.0 s, 1.6 s | 20.5 s, 5.8 s |
| The Well, 60 pc blast | 1.9e-06 | 0.068, 0.83 | 0.075, 0.41 | 3.3 s, 1.1 s | 3.1 s, 2.4 s |
| The Well, cooling turbulence | 1.9e-06 | 0.060, 0.85 | 0.095, 0.38 | 3.7 s, 1.5 s | 3.2 s, 2.4 s |

Differences are in dex per pixel over the whole box at 256 pixels, against a sum over the cells written apart from the
renderer. yt gives the same to 1.9e-6 dex for RAMSES, Enzo and FLASH at every size tried, but for 5 pixels of one
RAMSES view, where yt's own image is up to 0.009 dex off the sum of the cell masses. Times are for 16 threads on shared
nodes. In 133 timed cases the median is 0.52 of the time before; 9 tilted cases are slower, by up to 1.24. A second set of
runs, on busy nodes, found slower ones. Tilted zooms at 4096 pixels take 2.5 to 2.7 times the time before for Enzo `Enzo_64`
(2.6 s, before 0.9 s), 1.5 times for FLASH (7.0 s) and 1.4 times for RAMSES (4.7 s); at 2048 pixels Enzo takes 1.6 times (0.7 s).
Thin tilted slabs at 512 pixels take up to 1.5 times (0.1 s). A view tilted by less than 0.0006 degrees clips every cell to
every pixel. Over the whole box it takes 1.7 to 5 times the time before (15 s for FLASH at 2048 pixels, 72 s at 4096); zoomed to
5 percent of the box at 4096 pixels it takes 15 to 19 times (43 s for FLASH, before 2.9 s). Tilted maps of the velocity dispersion over
a fifth of the box at 4096 pixels take 3.6 times the time before for Enzo (11 s) and half of it for FLASH (24 s).

Sky maps, 1500 pixels of a 512 by 256 map against the mean of 25 sightlines from the observer in each: median and worst
difference 0.0000 and 0.0003 dex for an observer in the densest RAMSES cell (round kernels: 3.4 and 4.3), 0.0001 and
0.027 dex for one in the Enzo halo (0.004 and 0.083).

## Cell sets

| `cell_set` | Cells | temet method |
|---|---|---|
| `all` | every loaded cell: the file, the crop, or all cells of a hosted object (a 400 kpc cutout for galaxies) | `sphMap_global`, within the loaded region |
| `fof` | gas of the FoF halo that hosts the subhalo at the view centre | `sphMap`, `histo` |
| `subhalo` | gas bound to that subhalo | `sphMap_subhalo` |

`fof` and `subhalo` need a local snapshot in the TNG layout: group-ordered files with their `fof_subhalo_tab_NNN*.hdf5`
in `groups_NNN` beside the snapshot or beside its `snapdir_NNN`, opened with a centre, radius or box crop. The subhalo is
the one the centre of the crop sits deepest in (smallest distance over half-mass radius), and its id is in
`cell_set_label` and the FITS card `CELLNAME`. "partly loaded" in that label means the crop or a cell budget left out some
of the halo's cells. The sets are index ranges into the group-ordered file, as in temet. A catalogue of another
redshift, with missing files or with another cell order is refused with a load warning.

Everything else answers 422 `cell_set_unavailable` with "not available for this data" and the reason: hosted objects (their
bundles store no halo membership), cutout files, whole boxes, star maps, snapshots without a catalogue, and
snapshots loaded at start through `CGS_SNAPSHOT`. `GET /api/maps/limits` lists the sets in `cell_sets` with `available`,
`count`, `halo_id`, `complete` and `reason` for the snapshot a render would use now. `vel_los` stays relative to the bulk velocity
of all loaded gas whatever the set.

## Maximum, minimum and nearest bin

- `maxip`, `minip`: the largest or smallest value among the cells whose kernel covers the pixel, the true extremum.
- `maxip_temet`, `minip_temet`: temet's `sphMap_maxIP` and `sphMap_minIP`. The pixel shows the value of the cell with the
  largest (smallest) `kernel x mass x value`. The minimum is therefore often set by the edge of a kernel, not by the
  coldest cell. Same work limit as the exact kernels. Where every score of a signed field (a velocity) is negative,
  temet leaves the maximum empty, because its grid starts at 0; HaloSight shows the largest score.
- `histo`: each cell goes to the one pixel that holds its centre. Extensive fields sum to a column, others are a weighted mean.
  `histo_maxip` and `histo_minip` take the largest and smallest value. `depth_kpc` keeps the cells whose centre is
  within half the depth, as temet does; the kernel methods also keep cells whose kernel reaches in. Pixels finer
  than the cells stay empty.

## Particle types

`particle: "star"` maps the star particles (PartType4) of the snapshot with the same kernels, projections, weights, depth, smoothing, export and jobs as gas. `field` then names a star quantity and defaults to `mass`:

| `field` | Quantity | Unit | `column` |
|---|---|---|---|
| `mass` | stellar mass | `log10(Msun kpc^-2)` as a column, `log10(Msun kpc^-3)` otherwise | yes |
| `age` | age (mass-weighted mean) | Gyr | no |
| `metallicity` | metallicity (mass-weighted mean) | `log10(Zsun)` | no |
| `luminosity` | i-band luminosity, snapshot units | `log10(i-band luminosity kpc^-2, snapshot units)` | yes |

A field is offered only when the star block carries it. `age` is refused with 422 `no_star_ages` when the file records no star ages and the reader filled them in. Each star's smoothing support is its `hsml_kpc`; when that is missing or at the loader floor (1e-3 kpc) it is the distance to the 32nd nearest star (k-d tree), and `hsml_fac` scales it. That distance ignores the periodic box, so in a periodic snapshot stars within a smoothing length of a box face get a larger support than their wrapped neighbours would give. A gas field is refused as `weight` for stars (422); use `mass`, `volume` or `none`. Star maps have no PV slit and no velocity arrows, which would cut the gas. The view centre and camera are those of the gas snapshot, so gas and star maps line up. A weighted star map with `weight: "mass"` needs stellar masses.

`dm` is refused with 422 (`this snapshot has no dark matter particles`): no loader keeps PartType1, so there is nothing to map. An unknown `particle`, or a gas field name with `particle: "star"`, is 400. A snapshot without stars answers 422 `this snapshot has no star particles (PartType4)`.

`GET /api/maps/limits` adds `particle_types`, a list of `{id, label, available, count, reason}` for `gas`, `star` (plus `fields`) and `dm`, computed for the snapshot a render would use now. `reason` is null when available. Without the key (older server) a client offers gas only. The `settings` echoed with exports and jobs carry `particle`.

## Voronoi slice

`method: "voronoi_slice"` returns, for each pixel of the plane through the view centre, the value of the native cell that contains it (nearest cell centre, k-d tree, one query per pixel). It is the field's local value (for `nH` that is cm^-3, not a column) and ignores `weight`, `depth_kpc` and kernels. Periodic wrapping is not applied; the cell list is built from all cells of the snapshot and its memory is not part of the budget (about 12 bytes per cell plus the tree).

## Sky projections

`projection` other than `ortho` puts an observer at the view centre (moved by `center_shift_kpc`). `lon = 0` is along `+los`, `lat` toward `+up`. `equirectangular` is 2:1, `mollweide` is 2:1 and `azimuthal` (equidistant, centred on the line of sight, edge at 180 degrees) is 1:1; with only `n_pix` the height defaults to that ratio. Cells go onto an internal equirectangular grid with an angular kernel of radius `h / r`, so column maps conserve `sum(f V / r^2)` per steradian; Mollweide and azimuthal maps are read from that grid by nearest pixel. Grid cells are sampled by rays instead ([Grid cells](#grid-cells)). Only `column` and `weighted` work; smoothing is refused; `depth_kpc` is the largest distance from the observer; `vel_los` is the radial velocity. `width`, `height` and `projection` are echoed, `half_extent_kpc` and `pixel_scale_kpc` are 0, and the FITS export uses `XLON-CAR`, `XLON-MOL` or `XLON-ARC` in degrees.

## Export

`POST /api/maps/export` takes every render field plus:

| Field | Meaning | Default |
|---|---|---|
| `format` | `png`, `fits` or `npy` | `png` |
| `vmin`, `vmax`, `colormap` | PNG colour range and map (`inferno viridis plasma magma cividis coolwarm gray`); range defaults to the map's 5th and 99th percentiles | p5 p99, `inferno` |
| `raster_width`, `raster_height` | PNG size in pixels, 16 up to the limit | the data size |
| `resample` | `nearest` or `bilinear` when the PNG size differs from the data | `nearest` |
| `job` | id of the map job that made this map: the file is written from that map instead of rendering it again (see Kept map below) | none |

The data size is `n_pix_x` by `n_pix_y`. Row 0 is the bottom of the image in FITS and `.npy` (shape `(n_pix_y, n_pix_x)`, float32, NaN where empty); the PNG is flipped so up is up, and empty pixels are transparent. The resolved settings travel with each file: FITS cards (`FIELD WEIGHT METHOD PROJ NPIXX NPIXY HALFX HALFY DEPTH HSMLFAC SMOOTH INCL AZIM SHIFT CLOUDY SNAP SMOOTHPR CELLSET CELLNAME SIMCODE`, plus `DEPOSIT`, `DEPWHY`, `MAPKIND`, `VIEW`, `REDSHIFT`), a PNG `tEXt` chunk `cgs-settings` (JSON with `vmin`, `vmax`, `raster_px`), and for every format the response header `X-CGS-Map-Settings` (JSON). `.npy` has no room for extra header keys, so its settings are only in that response header. `/api/maps/fits` carries the same cards.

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

**Kept map.** The server keeps the map of the last finished job, also after `DELETE` of that job, so that `/api/maps/export` with `job` set to its id need not render it again. It is used only when a render would give the same map now: every render field is the same, and the snapshot is the very one it was made from. In every other case (another id or none, another job finished since, a changed setting, another snapshot opened, cells evicted, 10 minutes passed, or the memory budget was taken) the map is rendered as without `job`. The files are the same either way; only the `elapsed_ms` and `cache` values in the settings of a hosted-cells map are those of the job. A kept map counts against `CGS_MAP_MEM_MB` and `in_flight_mb` (4 bytes per pixel, 64 MB at 4096 by 4096) and is dropped as soon as a render needs that memory. Cancelled jobs, and maps from bricked packs, are never kept.

## Server settings

| Variable | Default | Meaning |
|---|---|---|
| `CGS_MAX_MAP_PIX` | 2048 | side-length limit, between 512 and 16384 |
| `CGS_MAP_MEM_MB` | 2048 | peak memory budget for field maps; the number of parallel accumulators is reduced to fit it |
| `CGS_MAP_JOBS` | 2 | jobs rendering at once |
| `CGS_MAP_JOBS_QUEUE` | 16 | queued plus running jobs before 429 |
| `CGS_MAP_ASYNC_MPIX` | 4 | megapixels above which `async_recommended` is true |

`GET /api/maps/limits` returns `min_pix`, `max_pix`, `mem_budget_mb`, `in_flight_mb`, and everything a client needs to show only what this server supports: `methods`, `depositions`, `projections`, `weights`, `extra_fields`, `cell_sets`, `fov_units`, `views`, `export_formats`, `colormaps`, `ranges`, a `capabilities` object of booleans (`rectangular_pixels hsml_fac smooth_fwhm weight_field inclination_azimuth center_shift fov_units depth voronoi_slice sky_projections export binary_payload histo_extremes temet_extremes gas_surface_density hsml_presets cell_sets`) and short `notes`. A key that is missing means an older server: hide that control.

## Real hosted cells (`source`)

By default a map is drawn from the snapshot the server has loaded. With none loaded the answer is 409 `no_snapshot`; a demo halo is drawn only for `demo_scale` (`cgm` or `icm`). With `source` the same endpoints draw the **real gas cells of a hosted object** instead (`/render`, `/export`, `/fits` and `/jobs` all take it). Everything is additive: a request without `source` behaves as before.

| Field | Meaning | Default |
|---|---|---|
| `source` | `cube`: the loaded snapshot, or the demo named by `demo_scale` (`object_id` is ignored). `hosted_cells`: the real cells of `object_id`. `auto`: `hosted_cells` when `object_id` is given, else `cube`. The server never switches source on its own: an object without a bundle answers 404 `bundle_not_found`, never the demo halo | `cube` |
| `object_id` | same ids as `/api/hosted/raycast` (`cgm-488530` or `488530`); needed for `hosted_cells` | none |
| `particle_types` | the bundles hold gas only; any other entry, a `particle` other than `gas`, or a stellar or dark-matter field gives 422 `particle_type_unavailable` | `["gas"]` |

The bundle (`gas.cgs1`, median 54 MB, 84 bytes per cell, 400 kpc cutout) is fetched like the raycast bundles (same candidate URLs, disk cache), parsed once and kept in the parsed-snapshot LRU shared with `/api/hosted/raycast`. Concurrent requests for one object wait on one download. The kernels are the ones used for every other map, run unchanged on the cells: a hosted map equals, bit for bit, the map made from the same cells loaded as a full snapshot (tested). Bundles are in the viz-pack disk frame centred on the halo, so `view`, `inclination_deg`, `azimuth_deg`, `right/up/los` and `center_shift_kpc` are relative to that frame and to the halo centre.

- Pixels: 16 up to `hosted_cells.max_pix` (4096 unless `CGS_MAX_MAP_PIX` is set, which wins). Above it: 413 `map_too_large` with `requested` and `max`.
- Depth: the whole bundle along the line of sight unless `depth_kpc` is given.
- `deposition: fast` has no work limit besides memory. `exact_cubic` and `exact_wendland` are limited by estimated time, not a fixed count: the number of pixel-cell evaluations times a per-process calibrated cost, divided by the threads, must not exceed `CGS_MAP_EXACT_BUDGET` seconds (default 30). Above it the answer is 413 `exact_budget_exceeded` with `pixel_cell_evals`, `estimated_s`, `budget_s`, `budget` (the same limit as a count on this server's pool), `threads`, `n_pix_x`, `n_pix_y` and `suggestion: "fast"`.
- Region: the cells reach 400 kpc from the halo centre. A view wholly outside answers 422 `out_of_region`; a view partly outside renders, leaves the empty pixels NaN and sets `provenance.region.outside_bundle`. Sky projections need the observer inside the cutout.
- A bundle larger than `max_bundle_bytes_inmem` (512 MiB, `CGS_HOSTED_CELLS_MAX_MB`) is refused before it is downloaded: 413 `bundle_too_large_use_bricked`, unless a bricked pack of the object exists (next section).
- `/render` and `/export` serve a bundle that is already on the server, or one that is at most `sync_max_download_bytes` (16 MiB). Otherwise 409 `use_jobs` with `preflight_url` and `bytes`: post to `/api/maps/jobs`. A stall of more than `download_timeout_s` (120 s with no new bytes) while downloading a bundle answers 504 `bundle_download_timeout` with `bytes_done` and `bytes_total`; steady progress resets the idle timer, and on a timeout the transfer (and any `.part` file) continues so the next request joins or resumes it.
- A download is checked against the SHA-256 the host publishes (`x-linked-etag` on Hugging Face), and its SHA-256 is recorded beside the cached file (`sha256` in `.gas.cgs1.cgs-meta.json`). A bundle read again from disk, after it left memory or the server restarted, is checked against that record without a network request; a cached file without one (written by an older version, or by `/api/hosted/raycast`) is checked with the host once and used as it is when the host cannot be asked. The ETag kept in the same file is an HTTP validator and is never compared with a hash. A mismatch, a truncated file or a file that is not a bundle is deleted and answers 502 `bundle_download_failed` with `detail.reason` (`sha256_mismatch`, `corrupt_bundle`, `transfer`) and `Retry-After: 5`.

### Bricked real cells (objects over 512 MiB, ICM, IGM)

When the bundle is over the in-memory limit, or the object has no `gas.cgs1` at all, and its folder holds a `cgs-bricked/1` pack (`gas.cgsb`, `gas.cgsb-idx`, `gas.cgsb.json`, see [bricked-cells.md](bricked-cells.md)), the same requests are served from the pack. The map footprint (field of view, depth window, view direction, centre shift, kernel support of the cells) decides which bricks are range-read; only those are fetched, held and drawn. The pixels equal, within float summation order (the pack keeps its cells in Morton order), the map of the full snapshot: a cell outside the footprint inflated by its own kernel support cannot reach a pixel (tested over random frames, sizes, methods, kernels and `hsml_fac`, bit for bit against the same cells in pack order).

- `provenance.route` is `"bricked"` and `provenance.bricked` has `bricks_used`, `bricks_total`, `bytes_in_view` (bricks the view needs), `bytes_downloaded` (range reads this request, 0 when the bricks were cached), `range_requests`, `cells_loaded`. `bundle_bytes` is the size of the whole pack, `n_cells_total` its cells, `bundle_sha256` the hash of its metadata and index, `n_cells_in_view` and `cell_support_kpc` as for a bundle.
- A view that needs more brick bytes than `hosted_cells.bricked.max_view_bytes` (the in-memory limit, at most 1 GiB) answers 413 `bricked_view_too_large` with `bytes`, `max_view_bytes`, `bricks`, `bricks_total` and `suggestion: "smaller_view"`, before anything is downloaded. The bricks are held twice while a map is drawn (cache and cells), so the limit bounds memory at about twice that.
- `voronoi_slice` and sky projections need every cell and answer 422 `bricked_view_unsupported`.
- Sync `/render` and `/export` ask for a job (409 `use_jobs`, `bytes` = the view's brick bytes) when the view is over `sync_max_download_bytes`. A job's `download` stage is the range read.
- A pack written before this release has no per-brick kernel bound (`brick_max_map_h_kpc`) and cannot serve maps; the answer stays `bundle_not_found` or `bundle_too_large_use_bricked` with `detail.bricked_pack: "pack_without_map_index"`. Write it again with `brick_pack`. Periodic boxes are not served. Range failures answer 502 `bundle_download_failed` with `detail.reason: "range_read"`.
- Preflight adds `servable` (cells or a usable pack) and, for a pack, `bricked: {bricks_total, n_cells, pack_bytes, max_view_bytes}`; `route` is `"bricked"` and `bytes` the pack size. `GET /api/maps/limits` adds `capabilities.hosted_cells_bricked` and `hosted_cells.bricked`.

### `provenance`

Present in the map answer, in a finished job's `result` and `settings`, and in export headers whenever the request carried `source`. For `cube` it is `{"source": "server_snapshot"}`.

A local snapshot opened under a cell budget (`max_cells`) adds `load_sampling` to it, with or without `source`: `sampling` (`"stride"` or `"blocks"`), `stride_factor` (cells in the selection per cell loaded), and `extensive_rescaled`. It describes the particles the map is made of: stars are thinned on their own, so a star map can differ from a gas map. With `extensive_rescaled: true` every kept cell carries `stride_factor` times its mass, SFR and dust, so totals and mean columns are those of the full set and the map is noisier. With `false` (block samples of chunked files) the map covers patches only and its totals are those of the loaded subset.

| Key | Meaning |
|---|---|
| `source`, `requested_source`, `object_id` | what was drawn, what was asked, the object |
| `bundle_sha256`, `bundle_bytes`, `n_cells_total` | the bytes served; same id and hash means the same map for the same request |
| `n_cells_in_view` | cells whose kernel support meets the view box (width, height and depth window) |
| `cell_support_kpc` | `p10`, `p50`, `p90` of the kernel support radius of those cells, times `hsml_fac` (the size the kernels use; half the diagonal for grid cells drawn as boxes); `null` when none |
| `pixel_kpc`, `finer_than_cells` | pixel size; true when it is below `p50`, meaning most of the extra pixels are interpolation |
| `support_capped_cells` | number of cells whose support was cut at 24 pixels (Fast `velsigma_los` with `weighted` or `slice`; 0 for all other fields, methods, or `exact_*` depositions) |
| `region` | `{kind: "cutout_400kpc", outside_bundle}` |
| `particle_types`, `deposition` | `["gas"]`; the deposition actually used |
| `elapsed_ms` | `total`, `download`, `parse`, `render`, `encode` |
| `cache` | `{hit, bundle_download_ms, parse_ms}`; on a hit both times are 0 |
| `route`, `bricked` | only for a bricked pack: `"bricked"` and the bricks and bytes read, see above |

Exports echo it: the `X-CGS-Map-Settings` header and the PNG `cgs-settings` chunk carry the block under `provenance`, FITS gets the cards `SOURCE OBJID BSHA256 NCELLS CELLP50 PIXKPC FINERCEL` (hosted cells) or `SAMPLING SUBSAMP RESCALED` (subsampled local snapshot), and `.npy` has the header only.

### `GET /api/maps/hosted/preflight?object_id=...`

No render and no full download (a HEAD request, or the file already on disk): `{object_id, available, bytes, cached, n_cells, n_cells_exact, fits_in_memory, route: "cells" | "bricked", est_download_s, est_render_s, estimate_basis}`. `n_cells` is exact when cached, else `bytes / 84`. The estimates are heuristics. 404 `bundle_not_found` when there is no bundle (no `available` key then).

### Jobs with stages

`POST /api/maps/jobs` takes `source` like `/render`; the 202 adds `source` and `estimate.download_bytes` (0 when cached). `GET /api/maps/jobs/{id}` adds `stage` (while running), `stages` (`download`, `parse`, `render`, `encode`, each `pending`, `running`, `done` or `skipped`, with `progress` and `kind` once started and `bytes_done`, `bytes_total` for the download) and `progress_kind: "mixed"`. `progress` is monotone and mapped from fixed bands over the stages that are not skipped (download 0.50, parse 0.10, render 0.38, encode 0.02). A cache hit skips download and parse. A failed job carries `error_code` and `error_detail`. Several jobs for one object share one download; cancelling one does not stop the others.

### Limits

`GET /api/maps/limits` adds `capabilities.hosted_cells`, `capabilities.hosted_preflight`, `async_jobs.hosted_always_async` and the block `hosted_cells`: `max_bundle_bytes_inmem`, `lru_bytes`, `exact_budget_s` (the Exact time limit in seconds), `exact_ns_per_eval` (calibrated cost of one pixel-cell evaluation on one thread), `exact_threads`, `exact_budget_pixel_cells` (deprecated: the same limit as a count on this pool, not a constant), `max_pix`, `max_pix_default`, `sync_max_download_bytes`, `download_timeout_s`, `sources`, `particle_types`, `region`. A server without these keys cannot draw hosted cells.

| Variable | Default | Meaning |
|---|---|---|
| `CGS_HOSTED_CELLS_MAX_MB` | 512 | largest bundle file held in memory for maps |
| `CGS_HOSTED_CELLS_DOWNLOAD_TIMEOUT_S` | 120 | download idle timeout in seconds (no new bytes) before a request returns 504 |

### Contract errors

Body `{"error": sentence, "code": ..., "detail": {...}}`.

| Status | `code` |
|---|---|
| 404 | `bundle_not_found` |
| 413 | `bundle_too_large_use_bricked`, `bricked_view_too_large`, `exact_budget_exceeded`, `map_too_large` |
| 502 | `bundle_download_failed` (with `Retry-After`) |
| 504 | `bundle_download_timeout` (with `Retry-After`) |
| 409 | `use_jobs` |
| 422 | `out_of_region`, `particle_type_unavailable`, `invalid_fov`, `missing_object_id`, `bricked_view_unsupported` |
| 400 | `invalid_source`, `invalid_object_id` |

## Parity and speed

Checked in `crates/cgs-core/src/maps.rs` (`view_option_tests`): rectangular maps equal the central rows of the square map; the rectangular Gaussian blur matches scipy (`tests/fixtures/gauss_reflect_rect_9x5.json`); a whole-pixel centre shift translates the image; Voronoi slices equal a brute-force nearest-cell search; single cells land on the analytic pixel in every sky projection; equirectangular columns conserve flux; weighted maps agree with temet 0.9.2 `sphMap` on a 2016-cell cloud (`tests/fixtures/temet_sphmap_2016.json`) to a mean 0.004 dex and at most 0.04 dex in log T. `maxip` is not temet's maximum (mean 0.2 dex apart on that cloud): the definitions differ, see above. `maxip_temet` and `minip_temet` reproduce temet's rule. `scripts/bench_maps_vs_temet.py` times temet on the lattice used by the ignored Rust bench `bench_maps_vs_temet`.

The live projection RPC, the panel grid and the stellar composite keep their 512 limit.

### Agreement with temet

`scripts/validate_maps_vs_temet.py` maps the same cells with this server and with temet 0.9.2 (rerun of 2026-12-23). TNG50-1 subhalo 488530,
619,251 cells in a 200 kpc view and depth, 256 pixels, HaloSight minus temet in dex
(`benchmarks/results/maps_vs_temet_tng50_488530.json`, pinned by `scripts/tests/test_validate_maps_vs_temet.py`):

| Map | median abs | 95 percent | 99 percent | worst pixel | total ratio |
|---|---|---|---|---|---|
| column, same support | 0.0014 | 0.013 | 0.034 | 0.112 | 1.000001 |
| column, both with the temet preset | 0.0010 | 0.0077 | 0.027 | 0.093 | 1.000001 |
| column, each tool at its default | 0.010 | 0.032 | 0.043 | 0.121 | 0.997952 |
| `sigma_gas` | 0.0014 | 0.013 | 0.034 | 0.111 | 1.000001 |
| mass-weighted T, same support | 0.0009 | 0.013 | 0.032 | 0.112 |  |
| `histo` N_H and T, with a depth | 0 | 0 | 0 | 0 | 1.000000 |
| `histo_maxip` and `histo_minip` T | 0 | 0 | 0 | 0 |  |
| `maxip_temet` T | 0 | 0 | 0 | 0 |  |
| `minip_temet` T | 0 | 0 | 0 | 0.790 |  |
| `maxip` T against temet's maximum | 0.151 | 0.360 | 0.477 | 0.861 |  |
| `minip` T against temet's minimum | 1.437 | 2.261 | 2.614 | 3.483 |  |

`minip_temet` differs in 6 of 65,536 pixels: the lowest scores there come from the outer edge of a kernel and swap order
between float32 (temet) and float64 (HaloSight). temet itself gives HaloSight's value in all 6 when the support radius
changes by 3e-7. Everywhere else both temet rules agree to rounding.

HaloSight samples the kernel projected along the line of sight, temet the unprojected spline at the projected radius;
that is what is left in the first rows. The run raised `CGS_MAP_EXACT_BUDGET` to 900 s; the temet
rule also ran at 256, 1024 and 2048 pixels on this object with the default. `crates/cgs-core/src/maps.rs` (`temet_parity_tests`) pins the same comparison on a
2016-cell cloud with committed temet grids, so it runs without temet.

Cell sets on TNG50-4 snapshot 91 with its group catalogue (`benchmarks/results/maps_cell_sets_tng50_4.json`):

| Set | Cells, catalogue | Cells, mapped | Map mass / catalogue mass | median abs [dex] | 95 percent | 99 percent | worst pixel | pixels only HaloSight fills |
|---|---|---|---|---|---|---|---|---|
| FoF halo 2, centred on subhalo 504 | 187,410 | 187,410 | 0.99997 | 0.0006 | 0.0016 | 0.0022 | 0.0049 | 0 |
| Subhalo 504, centred on subhalo 504 | 181,044 | 181,044 | 0.99997 | 0.0006 | 0.0016 | 0.0022 | 0.0049 | 0 |
| FoF halo 2, centred on subhalo 505 | 187,410 | 187,410 | 0.99997 | 0.0014 | 0.0046 | 0.0076 | 0.094 | 0 |
| Subhalo 505, centred on subhalo 505 | 2,780 | 2,780 | 1.00000 | 0.0019 | 0.0072 | 0.017 | 0.095 | 0 |
| FoF halo 104, centred on subhalo 2585 | 5,893 | 5,893 | 0.99979 | 0.0015 | 0.0062 | 0.078 | 3.378 | 24 |
| Subhalo 2585, centred on subhalo 2585 | 3,727 | 3,727 | 1.00000 | 0.0017 | 0.0068 | 0.078 | 3.378 | 24 |

The last halo ends inside the map. At its rim only the edge of one kernel is left, where temet samples the pixel centre of an
unprojected spline: 944 of 65,419 pixels differ by more than 0.05 dex and together hold 3e-5 of the mass. The exact
kernel gives the same picture (953 pixels, 15 filled only by HaloSight), so this is the kernel, not the choice of cells.
Near the centre one pixel differs by 0.052 dex (three with the exact kernel, up to 0.064 dex).

## Wide cells

The `fast` deposition no longer cuts a cell's kernel at 24 pixels. Cells wider than 48 pixels are
deposited on a coarse grid and upsampled, so mass and shape are kept at any pixel count. A map response
reports `coarse_cells` (cells that took this path) and `support_capped_cells` (cells still cut at 24
pixels: Fast `velsigma_los` maps with `weighted` or `slice` only). When pixels are finer than the cell support,
the extra pixels show the smoothing kernel of the cells; they carry no new information. Details and
accuracy in `docs/SPH_DEPOSITION.md`; checks on real bundles in `docs/VALIDATION_HOSTED_MAPS.md`.
