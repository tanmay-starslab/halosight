# Line widths and turbulence

## The default: thermal width only

Every gas cell on a sightline absorbs with the Doppler parameter

b² = 2 k T / m + b_turb²

at the cell's own velocity. The default is b_turb = 0. The line width then holds only what the simulation
provides: the thermal width of each cell, and the velocity differences between cells along the ray.

A simulation resolves motions down to about its cell size. It does not predict the motions below that, so
any b_turb is an assumption added to the data. HaloSight does not make that assumption for you. Before
2026-12-23 the default was 5 km/s.

Two floors remain, both for very cold gas: temperatures below 10 K are treated as 10 K, and b is never
below 0.1 km/s. The second acts only on Mg, Si and Fe, below about 15, 17 and 34 K.

## What the default does not fix: velocity steps between cells

Each cell absorbs at one velocity. In cold gas the thermal width is small (1 to 3 km/s for metals), and the
velocity can jump by more than that from one cell to the next. The profile is then a comb of separate lines,
and its equivalent width depends on the cell size. On 19 real rays through TNG50, AGORA-AREPO, TIGRESS,
SILCC and FIRE-2 gas (±600 km/s, no instrument profile, Fe II 2600 above 5 mÅ), the column-weighted median
jump between neighbouring cells is above twice the thermal b of Fe II on 9 rays.

To see how much this matters, the same rays were computed again with the velocity changing linearly from cell
to cell. Median ratios of equivalent width over the rays:

| Line | b_turb = 0, against 5 km/s | Linear velocity, against one velocity per cell (range) |
| :-- | --: | --: |
| Fe II 2600 | 0.77 | 1.24 (0.99 to 2.45) |
| Mg II 2796 | 0.87 | 1.10 (0.99 to 2.00) |
| Si III 1207 | 0.81 | 1.28 (0.97 to 2.21) |
| Si II 1260 | 0.94 | 1.04 (0.99 to 1.77) |
| C II 1335 | 0.90 | 1.03 (0.98 to 1.72) |

So for saturated lines of cold gas the equivalent width at b_turb = 0 tends to be a low estimate, by an amount
set by the resolution of the simulation. The linear case is a test, not a better answer: at the edge of a cloud
or in a shock the jump is real. HaloSight uses one velocity per cell, as Trident does. Columns do not depend on
this. Compare the equivalent widths at 0 and at 5 km/s before you rest a conclusion on a saturated low-ion line.

A ray through particle data has one velocity per particle its kernel integral meets, not per cell
([SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md)). The FIRE-2 rays on this page were measured with the
nearest cell, the only estimator at the time; `estimator: nearest_cell` gives those rays.

## When to turn it on

Set `b_turb_kms` when you compare with observed line widths and want to test how much unresolved motion
they need. 5 km/s is a common small value; report the one you use.

- Oppenheimer & Davé (2009) found that their simulated O VI absorbers match the observations only when
  sub-resolution turbulence is added.
- Qu et al. (2022) decomposed line widths in the cool CGM: non-thermal motions set the width of more than
  30% of the components at z ≲ 1, and fewer than 20% at z ≈ 2 to 3.

Leave it at 0 when you compare with Trident (Hummels et al. 2017) or SALSA spectra, which use the thermal
width, or with the hosted sightline library.

| Where | How |
| :-- | :-- |
| App | Spectra settings, `Turbulence` |
| HTTP | `synthesis.b_turb_kms`; `b_turb_kms` on `POST /api/hosted/raycast`, `GET /api/spectrum` and `POST /api/vo/votable` |
| CLI | `cgs raycast --b-turb 5`, `cgs raycast hosted --b-turb 5` |
| Survey file | `[observation] b_turb_kms = 5` |
| Python | `cast_ray(b_turb_kms=5)`, `hosted_raycast(b_turb_kms=5)` |

Each spectrum in a response carries the value it was made with (`b_turb_kms`). So do the exports: the
FITS card `BTURB`, the ASCII header, the VOTable parameter `BTURB_KMS`, the CSV column, the survey
tables, manifest and methods text. A session or survey file that names a value keeps it.

## The hosted sightline library

The pre-computed library spectra carry thermal widths only. Trident has no turbulent term, and the THOR
route computes b from the cell temperature alone. The catalogs do not record this, so the published spectra
were checked too: a sum of Gaussians that all have b ≥ 5 km/s cannot have −d²ln τ/dv² above 2/25 anywhere,
and the spectra exceed that in at least one object of each of the 14 CGM and ICM sources tested first
(narrowest line b ≤ 1.4 to 3.7 km/s). A second test, on 15 to 40 rays per object, found the same for all six IGM
boxes, both DREAMS sets, every Auriga object, AGORA-AREPO, most FIRE-2 objects, and at least one object of every CAMELS suite. 20 of the 28
CAMELS-GZ28 objects and one CAMELS-EAGLE object show no line narrow enough to decide. This rules out 5 km/s; that the
turbulent term is zero rests on the two pipelines.

## What it changes

Rest equivalent width on the CGM preset ray (server default grid, ±600 km/s in 601 pixels):

| Ion | Column-weighted thermal b [km/s] | EW at 5 km/s [mÅ] | EW at 0 [mÅ] | Change |
| :-- | --: | --: | --: | --: |
| Fe II 2600 | 0.76 | 1344.6 | 862.9 | −36% |
| Si III 1207 | 2.89 | 744.0 | 534.6 | −28% |
| Si IV 1394 | 2.94 | 371.3 | 284.9 | −23% |
| Mg II 2796 | 1.09 | 1679.4 | 1401.5 | −17% |
| O I 1302 | 1.22 | 627.4 | 538.5 | −14% |
| C II 1335 | 1.74 | 839.3 | 747.7 | −11% |
| C III 977 | 4.13 | 719.6 | 641.5 | −11% |
| Si II 1260 | 1.19 | 856.7 | 769.3 | −10% |
| C IV 1548 | 11.55 | 487.0 | 461.9 | −5% |
| O VI 1032 | 19.32 | 780.6 | 774.0 | −1% |

H I, N V, Ne VIII, O VII, O VIII and Fe XVII change by 1.2% or less. The column densities do not change.

## Lines narrower than a pixel

At b_turb = 0 a line can be far narrower than a pixel. Its optical depth is therefore evaluated on a finer
grid (three points per b) and averaged over each pixel. On grids finer than 16,384 points the smooth damping
wing of a strong line takes one point per pixel. For b from 0.5 to 10 km/s, on every grid from
61 to 16,384 pixels and windows up to ±10,000 km/s, the integrated optical depth is kept to 0.01% and the
equivalent width to 0.05%; at the 0.1 km/s floor the equivalent width is kept to 0.3%
(`crates/cgs-core/tests/zero_turbulence.rs`).

The Voigt fitter averages its model over each pixel in the same way. On single, noiseless Fe II lines with
log N = 12.8 (peak optical depth 0.6 to 3.5) it recovers b from 1.7 to 10 km/s to 5% and log N to 0.03 dex, on
5 km/s pixels at R = 18,000 and on 2 km/s pixels at R = 45,000. Stronger lines that narrow can still fail: at
R = 18,000 on 5 km/s pixels, log N came out up to 1.4 dex low for b = 1.7 km/s with log N = 14.5, and up to
0.8 dex low for b = 3 km/s with log N = 14.5, depending on where the line falls on the pixels.

An unresolved, saturated line has no unique answer: a narrow line with a large column and a broader one with
a small column give the same profile. The fit returns a warning when b is not constrained. It does not catch
every case: a comb of narrow saturated lines can look like one broad, shallow line, and the fit then returns a
well-constrained b and a column that is far too low. On 28 real rays (TNG50, AGORA-AREPO, TIGRESS, SILCC, FIRE-2;
R = 20,000, S/N 30, 222 fits of lines above 20 mÅ) the fitted column was more than 1 dex low in 43 fits at 0 km/s,
and 31 of those had no warning. At 5 km/s it was 30 fits, so turbulence hides part of this but does not remove it.
A fitted b of 0.5 km/s is the lower limit of the fit, not a measurement. On the CGM ray above, the Fe II fit returns
log N = 14.1 where the gas holds 16.4. For low ions compare the fit with the column of the gas, which every spectrum
carries (`log10_n_cm2`), or use a weaker transition. Fitted b is limited to 0.5 to 250 km/s.

## References

- Hummels, C. B., Smith, B. D., & Silvia, D. W. 2017, ApJ, 847, 59, [10.3847/1538-4357/aa7e2d](https://doi.org/10.3847/1538-4357/aa7e2d)
- Oppenheimer, B. D., & Davé, R. 2009, MNRAS, 395, 1875, [10.1111/j.1365-2966.2009.14676.x](https://doi.org/10.1111/j.1365-2966.2009.14676.x)
- Qu, Z., Chen, H.-W., Rudie, G. C., et al. 2022, MNRAS, 516, 4882, [10.1093/mnras/stac2528](https://doi.org/10.1093/mnras/stac2528)
