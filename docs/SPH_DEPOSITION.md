# SPH kernel deposition: fast and exact

Gas cells are spread over 2D map pixels (`/api/maps/render`, `/api/maps/fits`, `/api/maps/panel-grid`,
`/api/projections/map`, `/api/projections/fits`) and 3D cube voxels (`/api/volume`, `/api/volume/voxelize`)
with a smoothing kernel. Pick the method with `"deposition"` in the request body (or `?deposition=` on
`GET /api/volume`), via `cgs_client` (`deposition=...`), MCP tool schemas, or the kernel-deposition selector
in the 2D Maps toolbar:

| value | method |
|---|---|
| `fast` (default) | projected 3D M4 kernel (maps) or 3D M4 kernel (cubes) sampled at pixel or voxel centres, with a minimum support of about one pixel (1.35 pixels on maps, 2 voxels on cubes), renormalised so each cell's weights sum to 1 |
| `exact_cubic` | cubic spline M4 kernel integrated over each pixel or voxel |
| `exact_wendland` | Wendland C2 kernel integrated over each pixel or voxel |

2D maps of recorded grid cells (RAMSES, Enzo, FLASH, Athena++) use none of these: each cell is drawn as its own box
([MAPS_API.md](MAPS_API.md#grid-cells)).

The default is unchanged, so existing maps, cubes, hosted volumes and tests give the same result.
Spectra never use either path: they are cast through the native cells.

## What `exact` does

Code: `crates/cgs-core/src/sph_deposit.rs`.

- Kernels have compact support `H` (`q = r/H`). Cubic spline: `W = 8/(pi H^3) w(q)` with
  `w = 1 - 6q^2 + 6q^3` (`q <= 1/2`) and `2(1-q)^3` (`1/2 < q <= 1`) (Monaghan & Lattanzio 1985).
  Wendland C2: `W = 21/(2 pi H^3) (1-q)^4 (1+4q)` (Wendland 1995; normalisation as in Dehnen & Aly 2012).
- Maps: the kernel is projected along the line of sight in closed form (antiderivatives of
  `(R^2+z^2)^(k/2)`), then integrated over `pixel ∩ support box` by Gauss-Legendre quadrature
  (2 to 8 points per axis, more when the pixel is large compared with `H`). Pixels that hold the
  cell centre or are cut by a circle where the kernel changes form (`R = H`, and `R = H/2` for the
  cubic spline) are split in four, up to 5 levels, until two levels agree to `1e-8` of the cell mass.
  The number of points also grows near the support edge, where the kernel falls as a power of `H - R`.
- Cubes: the 3D kernel is integrated over `voxel ∩ support box` by Gauss-Legendre quadrature
  (2 to 6 points per axis), with the same splitting (in eight, up to 3 levels) for voxels that hold
  the centre or are cut by a sphere where the kernel changes form.
- A cell whose support lies wholly inside the map or cube has its pixel integrals divided by their sum,
  so it deposits exactly its mass (`sum_i m_i`, or `sum_i n_i V_i` for column and density fields) to
  round-off, for any ratio of `H` to pixel size. There is no minimum kernel size and no maximum
  stencil size: a cell far smaller than a pixel falls into the one or few pixels it overlaps.
- A cell that straddles the edge deposits only its in-frame fraction, with an error from quadrature
  (measured below 1e-5 for maps and 1e-4 for cubes, in the tests).
- Support radius: maps, cubes, and projections share a single reconciled convention:
  `H = max(2 r_cell, hsml)` (`cell_volume_and_h_kpc`, with `r_cell = (3V/4pi)^(1/3)`), matching
  GADGET/GIZMO/FIRE-2 `SmoothingLength` (where `H = 32^(1/3) r_cell = 3.175 r_cell` is the full
  compact support radius `W(r >= H) = 0`). The line-of-sight integral of an exact 3D cube matches
  the exact 2D column map pixel-for-pixel.
  2D field maps (`/api/maps/render`, panel grids) of particle data are the exception: they take the radius and shape
  of the recorded kernel, as the sightlines do ([MAPS_API.md](MAPS_API.md#smoothing-presets)).
- FITS provenance: `/api/maps/fits` and `/api/projections/fits` write a `DEPOSIT` header card
  (`'exact_cubic'` or `'exact_wendland'`) only when exact deposition is used, keeping `fast` FITS
  output byte-identical.
- Weighted and slice maps use the same fractions for numerator and weight. Max/min intensity maps
  depend only on kernel support and are unchanged.

Prior work: Borrow & Kelly (2021) subsample small particles when projecting. Baes et al. (2026)
evaluate a tabulated cumulative kernel at voxel corners, which conserves mass by construction.
Petkova, Laibe & Bonnell (2018) integrate kernels over grid cells analytically. Here the per-pixel
integrals come from quadrature of the exact (closed-form projected) kernel, followed by an explicit
per-cell normalisation.

## Tests

`cargo test -p cgs-core --lib sph_deposit` and the `exact_*` tests in `maps.rs` and `volume.rs`:

- Normalisation: `4 pi ∫ W r^2 dr = 1` and `2 pi ∫ Sigma R dR = 1` by Simpson integration (1e-10 and 1e-9).
- Closed-form projection against a direct line integral at 9 radii (1e-9). Central columns
  `Sigma(0) = 6/(pi H^2)` (cubic) and `7/(pi H^2)` (Wendland C2) to 1e-13.
- Conservation: one cell, `H/pixel` from 0.05 to 31, sum of fractions = 1 to 1e-12.
  Six cells in a cube, `H/voxel` from 0 to 6, total = `sum m_i` to 1e-10.
- Isolated Wendland C2 cell: the central pixel matches a brute-force integral of the analytic
  projected kernel (`H/pixel` = 0.1, 1, 10) and `7/(pi H^2)` (`H/pixel` = 100), each within 0.1%.
- Every pixel of an off-centre cell (`H/pixel` = 0.05, 0.3, 1.6 and 3, both kernels) matches a fine
  midpoint integral of the projected kernel to 2e-4 relative (pixels above 1e-3 of the mass) and
  1e-5 absolute. The 27 voxels around an off-centre cell (`H/voxel` = 1) match a
  Richardson-extrapolated midpoint 3D integral to 2e-4 relative.
- Through the full map and cube pipelines (synthetic slab and CGM snapshot), the total column or
  density integral matches `sum n_i V_i` to 1e-5. The limit here is the f32 log10 pixel storage.
- Server: `deposition` is accepted on `/api/maps/render` and `/api/volume/voxelize`, reported back
  (`deposition` in the map JSON, `x-cgs-deposition` header on cubes), and unknown names return 400.

## Comparison with pixel-centre (SPLASH-style) rendering

The classic SPLASH column-density renderer (Price 2007) samples the projected kernel at pixel centres.
The test `splash_style_comparison` places one cubic-spline cell at pixel offset (0.3, 0.2) and
reports three things:

- `centre_sum`: the mass that pixel-centre sampling recovers (no renormalisation);
- `centre_err`: the relative error of the central pixel under pixel-centre sampling, against `exact`;
- `fast_err`: the same error for this repo's `fast` map path.

`exact` recovers a mass of exactly 1 in every row.

| H / pixel | centre_sum | centre_err | fast_err |
|---|---|---|---|
| 0.1 | 0 | -100% | -29% |
| 0.25 | 0 | -100% | -29% |
| 0.5 | 0.264 | -71% | -23% |
| 1 | 0.990 | +43% | +9.2% |
| 2 | 1.00005 | +20% | +20% |
| 5 | 0.999999 | +3.6% | +3.6% |
| 20 | 1.000000 | +0.23% | +0.23% |

Reading the table:

- **Mass.** Pixel-centre sampling loses cells smaller than a pixel: no pixel centre falls inside
  their support. The `fast` path avoids this by enlarging the support to 1.35 pixels and
  renormalising. That conserves mass but spreads it over neighbouring pixels.
- **Large kernels.** Both pixel-centre sampling and the `fast` path converge to the exact result as
  `H/pixel` grows. The `fast` map path uses a 512-bin lookup table of the closed-form projected 3D
  M4 kernel (`projected_cubic_spline_weight`), eliminating the `1 - 20/21 = 4.8%` central bias of
  the unprojected 2D M4 profile (`fast_err = +0.23%` at `H/pixel = 20`, matching pixel-centre
  sampling).
- **Sub-pixel cells.** Use `exact_cubic` or `exact_wendland` when sub-pixel structures or sharp
  column thresholds (e.g. ISM clumps, covering fractions, or CDDFs) matter.

Reproduce: `cargo test -p cgs-core --lib splash_style_comparison -- --nocapture`.

## FIRE-2 `m11i` fast vs exact difference map

![FIRE-2 m11i fast vs exact difference map](images/fire2_fast_vs_exact.png)

Rendered on a real FIRE-2 `m11i_res7100` (`z = 0`) cutout (`446,595` gas cells within `R = 150 kpc`,
face-on `128 x 128` `nH` column map, pixel scale `2.34 kpc`):

- Total hydrogen atoms conserved across all four paths to `< 0.005%`:
  `3.11230e66` (2D `fast`), `3.11227e66` (2D `exact_cubic`), `3.11231e66` (2D `exact_wendland`),
  and `3.11215e66` (3D `exact_cubic` `64^3`).
- Across the CGM (`N_H >= 10^18 cm^-2`, `9,685` pixels), `fast - exact_cubic` has median `0.0000 dex`,
  median absolute difference `0.0005 dex` (`0.1%`), and 95th percentile `0.0027 dex` (`0.6%`).
- In the compact ISM core (`N_H >= 10^20 cm^-2`, `32` pixels where `H < pixel_scale`), `fast`'s
  `1.35`-pixel floor smooths sub-pixel clumps by up to `0.106 dex` (median `|Delta| = 0.017 dex`).

## Wide cells in `fast` maps (no 24 pixel cap)

Until 0.9.4 the `fast` 2D path cut every cell's support at 24 pixels and renormalised, so a cell wider
than that was drawn as a smaller disk (mass kept, shape wrong) and zooming or asking for more pixels
left holes (issue 2928). Now:

- A cell whose support is at most `DIRECT_SUPPORT_PIX` (48) pixels is sampled at pixel centres on the
  output grid, as before, with no cap.
- A wider cell is sampled on a coarse grid of `2^k x 2^k` pixel blocks, with `k` the smallest value that
  brings its support to 24-48 coarse pixels. For `column`, `weighted`, and `slice` maps, coarse masses and
  weights are upsampled bilinearly onto the output grid (`upsample_add_slots`, partition of unity, so a
  cell's mass is unchanged) when the accumulators are merged. For `maxip` and `minip` maps, coarse extrema
  are propagated across each `2^k x 2^k` block (`upsample_extremum_grid`), which quantizes isolated disk
  boundaries to `s = 2^k` pixel squares (~2-3% of radius since coarse support is 24-48 coarse pixels). Work
  per cell is bounded by about 7000 evaluations and the grid pass is one sweep per level. Both single-map
  renders (`render_field_map_opts`) and fused multi-panel renders (`render_panel_grid`) use this path.
- Cost against the old cap, 8 cores, 488530 (2.03 M cells): 1.2x at 512 px, 1.7x at 2048 px, 1.4x at 4096 px
  for a 400 kpc view.
- Accuracy: the upsampling error is at most about 0.4 percent of a cell's peak (bilinear, 24-48 coarse pixels
  of support; measured 0.41 percent for a 100 pixel cell against a pixel-centre reference); against `exact_cubic` the map differs by a median of 0.0001 dex once pixels are finer than the cells.
  Block-averaging a 4096 px map to 512 px reproduces the 512 px map to a median 0.0006 dex (20 kpc view).
- `FieldMap.coarse_cells` counts the cells that took the coarse path; `FieldMap.support_capped_cells` counts
  cells still cut at 24 pixels. That is nonzero only for Fast `velsigma_los` maps (`weighted` or `slice`),
  which cannot be upsampled; those keep the cap and say so.
- Pixels finer than a cell's support show the smoothing kernel of that cell, not extra information.

## Cost and work budget

`exact` is opt-in and the default stays `fast`. 2D `exact` integrates the projected kernel over each
pixel with a tabulated cumulative kernel `F(x, y)` (512 cells per support radius, 4-point Lagrange
interpolation, built once per kernel in about 0.3 s): a pixel's mass fraction is a four-corner
difference of `F`, so a cell costs a few table lookups per pixel and a cell wholly inside the map
deposits exactly its mass. Against 800^2 midpoint integration of the closed-form projected kernel
the table is good to `4e-7` absolute per pixel, `1.4e-6` relative at `H` up to 1024 pixels, and
`4e-8` relative at `H` up to 4096 pixels. The earlier adaptive Gauss-Legendre version is kept as
`pixel_fractions_rect_adaptive` and is about 100 times slower.

The 2D work check is a time budget: pixel-cell evaluations times a once-per-process calibrated cost
per evaluation, divided by the rayon thread count, must not exceed `CGS_MAP_EXACT_BUDGET` seconds
(default 30). The error text is unchanged in form ("Exact 2D deposition work budget exceeded: ...").
The 3D cube budget is still `DEFAULT_EXACT_3D_EVAL_BUDGET = 6_000_000` voxel-cell evaluations.
`DEFAULT_EXACT_2D_EVAL_BUDGET = 40_000_000` is the legacy fixed cap and is no longer enforced.

Release-build timings on the 2,028,706-cell `488530` CGM bundle are in the PR that introduced the
table (`docs/` carries only the method).

## References

- Baes, M., Camps, P., Matsumoto, K., et al. 2026, A&A (accepted), arXiv:2611.21686
- Borrow, J., & Kelly, A. J. 2021, Proc. 15th SPHERIC Int. Workshop, arXiv:2106.05281
- Dehnen, W., & Aly, H. 2012, MNRAS, 425, 1068, arXiv:1204.2471
- Monaghan, J. J., & Lattanzio, J. C. 1985, A&A, 149, 135
- Petkova, M. A., Laibe, G., & Bonnell, I. A. 2018, J. Comput. Phys., 353, 300, arXiv:1710.07108
- Price, D. J. 2007, PASA, 24, 159
- Wendland, H. 1995, Adv. Comput. Math., 4, 389
