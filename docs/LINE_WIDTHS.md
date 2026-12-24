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

A fitted b of 0.5 km/s is the lower limit of the fit, not a measurement. Fitted b is limited to 0.5 to 250 km/s.

## Fitted columns: a value or a lower limit

An unresolved, saturated line has no unique answer: a narrow line with a large column and a broader one with a small
column give the same profile. A comb of narrow saturated lines can even look like one broad, shallow line, and the fit
then returns a well-constrained b and a column that is far too low. So every fit is judged from the spectra alone, as an
observer would (`crates/cgs-core/src/voigt_fit/fit_check.rs`). The true column of the gas is never used for this. The summed
column is a **measurement** unless one of these holds:

| Sign in the spectra | Rule |
| :-- | :-- |
| A weaker line of the same ion does not fit | its equivalent width differs from what the fit predicts by more than 3σ |
| Saturated | mean flux over one resolution element below 0.1, or below 3σ |
| Not testable | no weaker line of the ion is available, and that flux is below 0.37 (apparent optical depth 1) |
| Unresolved | a component with over 20% of the column and optical depth above 1 has b below the instrument's (FWHM / 1.665) |
| No continuum | the absorption fills the window |
| Incomplete | more than 3σ and 25% of the equivalent width is not in the fit |
| Poor fit | reduced χ² above 2 |

Every weaker line of the line list is tested, from 0.002 to 0.8 of the strength of the fitted one. The weakest one
detected at 5σ decides the rest: where it is itself thin (it keeps 70% of its thin-line equivalent width) and no line
disagrees, the column counts as measured even if the fitted line is
saturated or narrow. A line with damping wings clear of the instrument profile (five times its FWHM) is also a
measurement, if χ² of the fit is within 3σ of the noise: a blend can look like a damped trough. In all other cases the fit is reported as a **lower limit**: the apparent column (Savage & Sembach 1991) of
the line or of a weaker line, whichever is larger, minus 2σ. A fit that does not beat "no absorption" by the
BIC rule of the deblender is **not detected**.

A ray request with `run_voigt_fit` makes the weaker lines itself. The app's fitted components use the weaker lines that
are shown, if both come from the same ion model: add Mg II 2803 beside Mg II 2796 in the line picker, on a ray you
cast. On a library ray the added line comes from another model than the library's and is not used. Without one, deep lines count as not testable. Si III
1207 and C III 977 have no weaker line in the list.

Separately, a synthetic spectrum has a known answer. The gas column stands beside the fitted one, and a difference of
more than 0.3 dex (a factor of 2) is flagged. Real data have no such column.

| Where | Verdict | Gas column |
| :-- | :-- | :-- |
| HTTP, `voigt_fit` of each spectrum | `column.status`, `log10_n_limit`, `weaker_line`, `reasons`; `warnings` | `gas.offset_dex`, `gas.disagrees` |
| HTTP, `/api/spectra/auto-deblend` | `column`, `warnings`; send `weaker_lines` to use them | not known there |
| App, Spectra, fitted components | row under the components, and the CSV | same row and CSV |
| `cgs raycast --csv` | `fit_log10_n`, `fit_status`, `fit_log10_n_limit` | `fit_minus_gas_dex` |
| Survey, `rays.csv` | `fit_log_n`, `fit_column_status`, `fit_log_n_limit`, `fit_warnings` | `fit_minus_gas_dex` |
| VOTable of Voigt components | `column_status`, `log_n_limit_cm2`, `fit_warnings` | `log_n_total_cm2` |

### How well it works

28 real rays per set (TNG50, AGORA-AREPO, TIGRESS, SILCC, FIRE-2; R = 20,000, S/N 30, lines above 20 mÅ) at three
azimuths, made with `scripts/validate_fit_columns.py`; every fit is in `benchmarks/results/fit_columns_28_rays.json`.
Ray requests: three noise seeds at 0 km/s and two at 5 km/s, summed. The app's fitter: one seed. "Flagged" counts the
spectra's own verdict only, not the comparison with the gas. "Before" counts any warning of the old fit. It is not given
for the app's fitter, which marked saturated components but judged no total. A false alarm is a flagged fit within
0.3 dex of the gas.

| Rays | b_turb [km/s] | fits | off by > 0.3 dex | flagged before, now | off by > 1 dex | flagged before, now | false alarms before, now |
|:--|--:|--:|--:|--:|--:|--:|--:|
| ray request, set 1 | 0 | 671 | 321 | 193, 318 | 179 | 81, 179 | 163, 216 of 350 |
| ray request, set 1 | 5 | 448 | 194 | 124, 191 | 80 | 38, 80 | 109, 157 of 254 |
| ray request, set 2 | 0 | 699 | 333 | 191, 332 | 136 | 54, 136 | 187, 248 of 366 |
| ray request, set 2 | 5 | 468 | 193 | 125, 192 | 70 | 32, 70 | 128, 182 of 275 |
| ray request, set 3 | 0 | 709 | 315 | 170, 311 | 142 | 55, 142 | 177, 231 of 394 |
| ray request, set 3 | 5 | 473 | 180 | 105, 177 | 75 | 34, 75 | 127, 180 of 293 |
| app, weaker lines shown, set 1 | 0 | 221 | 100 | 99 | 64 | 64 | 61 of 121 |
| app, weaker lines shown, set 1 | 5 | 221 | 84 | 83 | 45 | 45 | 73 of 137 |
| app, weaker lines shown, set 2 | 0 | 233 | 108 | 108 | 51 | 51 | 71 of 125 |
| app, weaker lines shown, set 2 | 5 | 233 | 97 | 97 | 48 | 48 | 75 of 136 |
| app, weaker lines shown, set 3 | 0 | 234 | 93 | 93 | 43 | 43 | 70 of 141 |
| app, weaker lines shown, set 3 | 5 | 234 | 88 | 88 | 40 | 40 | 70 of 146 |
| app, strong line only, set 1 | 0 | 221 | 100 | 99 | 64 | 64 | 73 of 121 |
| app, strong line only, set 1 | 5 | 221 | 84 | 83 | 45 | 45 | 89 of 137 |
| app, strong line only, set 2 | 0 | 233 | 108 | 107 | 51 | 51 | 86 of 125 |
| app, strong line only, set 2 | 5 | 233 | 97 | 97 | 48 | 48 | 95 of 136 |
| app, strong line only, set 3 | 0 | 234 | 93 | 92 | 43 | 43 | 86 of 141 |
| app, strong line only, set 3 | 5 | 234 | 88 | 88 | 40 | 40 | 89 of 146 |

- **Reach.** All 682 ray-request fits that are more than 1 dex off are flagged (294 before), and 1,521 of the 1,536
  beyond 0.3 dex (908 before). So the spectra alone do not catch every fit beyond 0.3 dex.
- **What is missed.** 15 fits, all too low, by 0.30 to 0.69 dex. In 13 of them the gas column is below 10¹⁴ cm⁻². The
  comparison with the gas flags them, as it flags every fit beyond 0.3 dex by definition.
- **False alarms.** 63% of the fits within 0.3 dex are flagged (46% with the old warnings), and 79% of all fits. These
  fits are not safe: 1,015 of the 1,214 are saturated lines, and of the 222 at 0 km/s, seed 1, 106 come out more than
  0.3 dex off with another noise seed. Their median spread over three seeds is 0.30 dex, against 0.07 dex for fits
  without a flag. An unflagged fit can still be unlucky: 38 of 145 are more than 0.3 dex off with another seed.
- **Limits.** Of 2,560 lower limits one lies above the gas column, by 0.01 dex. They are weak: the median lies 0.77 dex
  below the gas.
- **Other data.** The rates above hold for R = 20,000 and S/N 30. 40 random oblique rays through ten objects, six of them
  from suites not used above, give (one noise seed, 0 km/s, except the first row: two seeds, and one at 5 km/s):

  | R, S/N | fits | off by > 0.3 dex, flagged | off by > 1 dex, flagged | false alarms |
  |:--|--:|--:|--:|--:|
  | 20,000, 30 | 1,022 | 433, 427 | 200, 200 | 309 of 589 |
  | 20,000, 10 | 324 | 173, 172 | 77, 77 | 109 of 151 |
  | 20,000, 100 | 349 | 126, 126 | 56, 56 | 114 of 223 |
  | 45,000, 30 | 346 | 131, 127 | 61, 61 | 107 of 215 |
  | 5,000, 30 | 322 | 200, 192 | 85, 83 | 93 of 122 |

  **At R = 5,000 two fits more than 1 dex low pass as measurements**: Si III, which has no weaker line, by 1.0 dex, and
  Fe II in a STARFORGE cloud by 3.3 dex, where each weaker line alone agrees with the fit within 3σ. The χ² condition on damped
  lines was added after this run showed three fits at S/N 10 that were 0.9 to 1.9 dex too high and passed. Of 1,662
  lower limits three lie above the gas, by up to 0.06 dex.
- **Independence.** The thresholds are conventional values, but the rules were adjusted after runs on set 1 and again
  after set 2. Set 3 was first used with the rules as they are now. A higher significance for several weaker lines was
  tried after that and dropped, because a fit 2.4 dex low in set 2 then passed.
- Blends with lines of other ions are not modelled, so on real data a weaker line can be contaminated where this one is not.

## References

- Hummels, C. B., Smith, B. D., & Silvia, D. W. 2017, ApJ, 847, 59, [10.3847/1538-4357/aa7e2d](https://doi.org/10.3847/1538-4357/aa7e2d)
- Oppenheimer, B. D., & Davé, R. 2009, MNRAS, 395, 1875, [10.1111/j.1365-2966.2009.14676.x](https://doi.org/10.1111/j.1365-2966.2009.14676.x)
- Savage, B. D., & Sembach, K. R. 1991, ApJ, 379, 245, [10.1086/170498](https://doi.org/10.1086/170498)
- Qu, Z., Chen, H.-W., Rudie, G. C., et al. 2022, MNRAS, 516, 4882, [10.1093/mnras/stac2528](https://doi.org/10.1093/mnras/stac2528)
