# SPH kernel deposition: fast and exact

Gas cells are spread over 2D map pixels (`/api/maps/render`, `/api/maps/fits`) and 3D cube voxels
(`/api/volume`, `/api/volume/voxelize`) with a smoothing kernel. Pick the method with
`"deposition"` in the request body (or `?deposition=` on `GET /api/volume`):

| value | method |
|---|---|
| `fast` (default) | kernel sampled at pixel or voxel centres, with a minimum support of about one pixel (1.35 pixels on maps, 2 voxels on cubes), renormalised so each cell's weights sum to 1 |
| `exact_cubic` | cubic spline M4 kernel integrated over each pixel or voxel |
| `exact_wendland` | Wendland C2 kernel integrated over each pixel or voxel |

The default is unchanged, so existing maps, cubes, hosted volumes and tests give the same result.
Spectra never use either path: they are cast through the native cells.

## What `exact` does

Code: `crates/cgs-core/src/sph_deposit.rs`.

- Kernels have compact support `H` (`q = r/H`). Cubic spline: `W = 8/(pi H^3) w(q)` with
  `w = 1 - 6q^2 + 6q^3` (`q <= 1/2`) and `2(1-q)^3` (`1/2 < q <= 1`) (Monaghan & Lattanzio 1985).
  Wendland C2: `W = 21/(2 pi H^3) (1-q)^4 (1+4q)` (Wendland 1995; normalisation as in Dehnen & Aly 2012).
- Maps: the kernel is projected along the line of sight in closed form (antiderivatives of
  `(R^2+z^2)^(k/2)`), then integrated over `pixel ∩ support box` by Gauss-Legendre quadrature
  (2 to 8 points per axis, more when the pixel is large compared with `H`).
- Cubes: the 3D kernel is integrated over `voxel ∩ support box` by Gauss-Legendre quadrature
  (2 to 6 points per axis).
- A cell whose support lies wholly inside the map or cube has its pixel integrals divided by their sum,
  so it deposits exactly its mass (`sum_i m_i`, or `sum_i n_i V_i` for column and density fields) to
  round-off, for any ratio of `H` to pixel size. There is no minimum kernel size and no maximum
  stencil size: a cell far smaller than a pixel falls into the one or few pixels it overlaps.
- A cell that straddles the edge deposits only its in-frame fraction, with an error from quadrature
  (measured below 1e-5 for maps and 1e-4 for cubes, in the tests).
- Support radius: maps use `H = 2 hsml`, as the fast map path does. Cubes use the fast cube path's
  `h` (`max(2 r_cell, hsml)`, with `r_cell = (3V/4pi)^(1/3)`). The two paths have used these two
  different conventions since before this change. This change keeps them as they were.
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
| 0.1 | 0 | -100% | -31% |
| 0.25 | 0 | -100% | -31% |
| 0.5 | 0.264 | -71% | -25% |
| 1 | 0.990 | +43% | +5.9% |
| 2 | 1.00005 | +20% | +15% |
| 5 | 0.999999 | +3.6% | -1.4% |
| 20 | 1.000000 | +0.23% | -4.6% |

Reading the table:

- **Mass.** Pixel-centre sampling loses cells smaller than a pixel: no pixel centre falls inside
  their support. The `fast` path avoids this by enlarging the support to 1.35 pixels and
  renormalising. That conserves mass but spreads it over neighbouring pixels.
- **Large kernels.** Pixel-centre sampling converges to the exact result as `H/pixel` grows.
- **Fast path shape bias.** The `fast` map path stays about 4.6% low at the centre even for large
  kernels. It uses the 2D cubic-spline profile, not the line-of-sight projection of the 3D kernel.
  Its central value is `40/(7 pi H^2)`, against `6/(pi H^2)` for the projected kernel.
  - Totals are conserved, but the radial column profile of each well-resolved cell is slightly
    too flat-topped.
  - Use `exact_cubic` or `exact_wendland` when per-pixel columns matter, for example covering
    fractions or CDDFs near a threshold.

Reproduce: `cargo test -p cgs-core --lib splash_style_comparison -- --nocapture`.

## Cost

`exact` costs more, most of all for cubes with cells much larger than a voxel (each voxel in the
support takes 8 or more kernel evaluations, in two passes). It is opt-in and the default stays `fast`.

## References

- Baes, M., Camps, P., Matsumoto, K., et al. 2026, A&A (accepted), arXiv:2611.21686
- Borrow, J., & Kelly, A. J. 2021, Proc. 15th SPHERIC Int. Workshop, arXiv:2106.05281
- Dehnen, W., & Aly, H. 2012, MNRAS, 425, 1068, arXiv:1204.2471
- Monaghan, J. J., & Lattanzio, J. C. 1985, A&A, 149, 135
- Petkova, M. A., Laibe, G., & Bonnell, I. A. 2018, J. Comput. Phys., 353, 300, arXiv:1710.07108
- Price, D. J. 2007, PASA, 24, 159
- Wendland, H. 1995, Adv. Comput. Math., 4, 389
