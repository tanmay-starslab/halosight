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

## Damped H I

An H I trough as wide as log N = 18.5 makes it is fitted from its damping wings: the width of the trough gives the column,
whatever b is, and further components are added while the BIC asks for them. The Spectra pane and a ray request use the
same search. Before, both started from the apparent optical depth, 5 dex or more too low, and often filled the trough with saturated
lines.

One damped line at the centre of a wide window, b = 15 to 40 km/s, 40 noise seeds each (S/N per resolution element):

| log N 19, 19.5, 20, 20.5, 21 | within 0.1 dex before, now | flagged before, now | off by > 0.1 dex and not flagged before, now |
|:--|--:|--:|--:|
| Spectra pane, R ≥ 5,000, S/N ≥ 10 | 5,113, 9,598 of 9,600 | 4,846, 135 | 38, 0 |
| ray request, R ≥ 5,000, S/N ≥ 10 | 8,905, 9,598 of 9,600 | 1,148, 135 | 47, 0 |
| Spectra pane, R ≥ 2,000, S/N ≥ 5 | 7,946, 14,767 of 15,000 | 8,100, 1,701 | 73, 53 |
| ray request, R ≥ 2,000, S/N ≥ 5 | 12,132, 14,767 of 15,000 | 3,598, 1,701 | 210, 53 |

The damping rules were chosen on this set. On the test half of the 480,000 mocks below, log N 19 and 20.3, both fitters now find 9,597 of
9,600 columns within 0.1 dex at R ≥ 5,000 and S/N ≥ 10 (5,613 for the pane and 8,407 for a ray request before), and none of the
other three goes unflagged.

A window that the trough fills shows no continuum, and the column is then flagged: ±600 km/s is too narrow
above log N = 19.2.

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
| Another column fits | a column 0.3 dex higher or lower describes the line and its weaker lines within Δχ² = 4 (2σ) |
| A damped line fits | one line with damping wings, 10 or more times the column, describes them within Δχ² = 4 |
| A comb fits | R below 7,500: narrow saturated lines with twice the column describe them within Δχ² = 4 |

Every weaker line of the line list is tested, from 0.002 to 0.8 of the strength of the fitted one. The weakest one
detected at 5σ decides the rest: where it is itself thin (it keeps 70% of its thin-line equivalent width) and no line
disagrees, the column can count as measured even if the fitted line is
saturated or narrow. So can a line with damping wings clear of the instrument profile (2.5 times its FWHM), if χ² of the
fit is within 3σ of the noise and the trough is no wider than the wings make it: a blend can look like a damped trough.

The last three rows ask whether the data could tell. For the other column, one component is given that column, and its b is
varied: a narrower line can hold more, down to the thermal width of the element at 10⁴ K. Colder gas is narrower still. Its
equivalent width hardly grows with the column until damping wings make it, so a broad thin line and a narrow one with 1000 times
the column can look the same while every column between them is ruled out. The damped line is therefore tried by itself, at the
column its equivalent width asks for and with b down to 0.5 km/s. Cold lines too weak for wings can still hide more than the
tests allow for (rates below). A comb is a group of narrow lines too close to be told apart. It
gives the line itself exactly the fitted shape, so only a weaker line can rule it out. Where the ion has none, the column
of any line that absorbs more than twice that thermal width stays open below R = 7,500.

In all other cases the fit is reported as a **lower limit**: the apparent column (Savage & Sembach 1991) of the line or of
a weaker line, whichever is larger, minus 2σ. A fit that does not beat "no absorption" by the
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

"Missed" is a column called measured that is more than 0.3 dex off. "Needless" is a warning on a fit within 0.3 dex.
"Before" is the version before the last three rules and the damped search.

**Mock spectra.** 480,000 spectra of one Voigt line of H I, Mg II, Si IV, C IV or O VI with known column, whose profiles are
made without HaloSight code: R = 2,000 to 100,000, S/N 5 to 100 per resolution element. The rule was chosen on half of the cases. These are
the rates on the other half, without the damped lines (`benchmarks/results/fit_verdicts_mocks.json`):

| R | measured before, now | missed before, now | needless before, now |
|--:|--:|--:|--:|
| 2,000 | 5,554, 826 | 2,168 (39%), 10 (1.2%) | 50%, 88% |
| 5,000 | 8,032, 3,370 | 1,294 (16%), 21 (0.6%) | 52%, 76% |
| 20,000 | 13,059, 12,196 | 233 (1.8%), 27 (0.2%) | 53%, 56% |
| 50,000 | 14,950, 14,869 | 61 (0.4%), 15 (0.1%) | 56%, 57% |
| 100,000 | 17,360, 16,530 | 79 (0.5%), 7 (0.0%) | 54%, 57% |
| all | 58,955, 47,791 | 3,835 (6.5%), 80 (0.2%) | 54%, 61% |

These are for the Spectra pane. A ray request misses 79 (3,506 before). So below R = 7,500 most columns are now lower
limits: from one such spectrum the column cannot be known better than a factor of 2, even where the fit happens to be right.
Of the 158,000 fits, 297 have a lower limit above the true column (92 before), 152 of them by more than 0.05 dex.

**Real gas.** 28 rays per set (TNG50, AGORA-AREPO, TIGRESS, SILCC, FIRE-2; S/N 30, lines above 20 mÅ) at three azimuths,
made with `scripts/validate_fit_columns.py`; the results are in `benchmarks/results/fit_columns_28_rays.json`. Ray requests: three
noise seeds at 0 km/s and two at 5 km/s. The app's fitter, with the weaker lines the engine uses: one seed each. Sets 1 and 2 were
used to choose the rule, set 3 was not. All sets together:

| Fitter, R | fits before, now | off by > 0.3 dex | missed before, now | off by > 1 dex and missed | measured before, now | needless before, now |
|:--|--:|--:|--:|--:|--:|--:|
| ray request, 20,000 | 3,468, 3,436 | 1,536, 1,314 | 15, 15 | 0, 0 | 733, 906 | 1,214 of 1,932, 1,231 of 2,122 |
| app, 20,000 | 1,376, 1,380 | 570, 511 | 2, 0 | 0, 0 | 380, 377 | 428 of 806, 492 of 869 |
| ray request, 5,000 | 3,350, 3,035 | 2,223, 1,945 | 30, 3 | 3, 0 | 309, 123 | 848 of 1,127, 970 of 1,090 |
| app, 5,000 | 1,200, 1,211 | 827, 772 | 30, 1 | 11, 0 | 240, 50 | 163 of 373, 390 of 439 |
| ray request, 2,000 | 3,149, 2,585 | 2,278, 1,841 | 101, 0 | 36, 0 | 261, 29 | 711 of 871, 715 of 744 |
| app, 2,000 | 1,006, 1,028 | 775, 745 | 140, 0 | 97, 0 | 273, 12 | 98 of 231, 271 of 283 |

- **Fewer fits in ray requests.** A fit that is not significant is no longer returned.
- **Flagged values.** They are not better than before, and at R = 5,000 and below more of those of a ray request are more than
  1 dex off (1,292 against 1,061 at 5,000): one shallow component replaces several saturated ones. Quote the limit.
- **Where it helps.** At R = 5,000 and below. At R = 20,000 the old rules already missed few columns of these rays, and ray requests
  miss as many as before. On set 3 alone, missed of measured, before and now: ray request 7 of 283, 5 of 329 (R = 20,000), 11 of 134,
  0 of 37 (5,000), 34 of 104, 0 of 12 (2,000); app 0 of 143, 0 of 141, then 11 of 89, 0 of 12, then 42 of 87, 0 of 6.
- **R = 10,000 and noisy spectra.** On set 3 (one seed, 0 and 5 km/s) the app misses 3 of 98 at R = 10,000 and S/N 30 (8 of 121 before)
  and 5 of 76 at R = 20,000 and S/N 10 (7 of 80 before); a ray request misses 7 of 65 in the latter (6 of 67 before).
- **Limits.** Of 7,998 lower limits of ray requests two lie above the gas column, one of them by more than 0.05 dex.
- **Independence.** The mocks have one component, a Gaussian instrument profile and a perfect continuum. Blends with lines of other
  ions are not modelled, so on real data a weaker line can be contaminated where this one is not.

**Other objects.** After the rule was final: 40 random oblique rays through ten objects, seven of them from simulations not used above
(`benchmarks/results/fit_verdicts_fresh_rays.json`). Before, now:

| R, S/N | app: missed of measured | by > 1 dex | ray request: missed of measured | by > 1 dex | verdicts that differ |
|:--|--:|--:|--:|--:|--:|
| 5,000, 30 | 21 of 65, 1 of 13 | 12, 0 | 5 of 24, 1 of 11 | 0, 0 | 46, 4 of 280 |
| 10,000, 30 | 6 of 73, 2 of 67 | 2, 0 | 6 of 51, 3 of 69 | 2, 0 | 36, 10 of 280 |
| 20,000, 10 | 13 of 53, 1 of 36 | 9, 0 | 7 of 36, 2 of 37 | 3, 0 | 22, 9 of 280 |
| 20,000, 30 | 3 of 82, 2 of 78 | 1, 0 | 2 of 74, 2 of 82 | 0, 0 | 20, 8 of 280 |
| 45,000, 30 | 1 of 87, 2 of 84 | 0, 0 | 3 of 84, 3 of 87 | 0, 0 | 17, 7 of 280 |

**Cold interstellar gas.** In these rays O I in a STARFORGE cloud came out 3 dex too low and passed as measured. The gas absorbs through
its damping wings, and a broad thin line has the same profile at this resolution; the damped line describes the data better, by
Δχ² = 17 to 30. The test for a damped line was added because of them, so they are not a blind test of it. A review ran other rays and harder
mock spectra (`benchmarks/results/fit_verdicts_review.json`; before → now, all R and S/N together):

| Objects | app: missed of measured | by > 1 dex | ray request: missed of measured | by > 1 dex | verdicts that differ now, per setting |
|:--|--:|--:|--:|--:|--:|
| 12 objects seen while the damped test was tuned | 126 of 920 → 13 of 698 | 50 → 0 | 88 of 702 → 21 of 721 | 29 → 0 | 0 to 32 of 734 |
| 10 objects first run on an earlier version of it | 98 of 569 → 8 of 381 | 43 → 0 | 55 of 349 → 11 of 375 | 23 → 1 | 1 to 37 of 673 |
| 3 STARFORGE snapshots, run once after the rule was final | 103 of 142 → 3 of 28 | 69 → 1 | 78 of 111 → 3 of 31 | 49 → 1 | 0 to 4 of 385 |

**What still passes.** Mock spectra made to be hard, 12 ions, S/N 8 to 60, missed of measured:

| Mock spectra | R | app before → now | ray request before → now | now by > 1 dex, app and ray request |
|:--|:--|--:|--:|--:|
| one line | R < 7,500 | 108 of 214 → 0 of 40 | 75 of 155 → 0 of 40 | 0, 0 |
| one line | R 8,000 to 15,000 | 33 of 307 → 1 of 199 | 29 of 270 → 1 of 199 | 1, 1 |
| one line | R ≥ 18,000 | 4 of 523 → 0 of 495 | 5 of 499 → 0 of 495 | 0, 0 |
| 2 to 8 clouds of different column | R < 7,500 | 240 of 492 → 5 of 62 | 171 of 360 → 5 of 58 | 0, 0 |
| 2 to 8 clouds of different column | R 8,000 to 15,000 | 76 of 472 → 43 of 391 | 81 of 445 → 67 of 438 | 2, 4 |
| 2 to 8 clouds of different column | R ≥ 18,000 | 6 of 498 → 1 of 464 | 13 of 494 → 5 of 488 | 0, 0 |
| 3 to 7 narrow saturated lines side by side | R < 7,500 | 259 of 344 → 1 of 12 | 164 of 223 → 1 of 12 | 0, 0 |
| 3 to 7 narrow saturated lines side by side | R 8,000 to 15,000 | 149 of 316 → 126 of 288 | 92 of 209 → 138 of 301 | 21, 26 |
| 3 to 7 narrow saturated lines side by side | R ≥ 18,000 | 32 of 118 → 28 of 110 | 19 of 91 → 28 of 115 | 0, 1 |
| a cold cloud below 1,000 K inside a warm one | R < 7,500 | 99 of 100 → 4 of 4 | 79 of 81 → 4 of 4 | 0, 0 |
| a cold cloud below 1,000 K inside a warm one | R 8,000 to 15,000 | 171 of 192 → 43 of 59 | 150 of 167 → 43 of 59 | 22, 22 |
| a cold cloud below 1,000 K inside a warm one | R ≥ 18,000 | 223 of 271 → 138 of 185 | 222 of 269 → 140 of 187 | 72, 74 |
| a damped metal line of cold gas, half of them inside a warm envelope (run once, after the rule was final) | R < 7,500 | 236 of 236 → 8 of 8 | 157 of 157 → 8 of 8 | 8, 8 |
| a damped metal line of cold gas, half of them inside a warm envelope (run once, after the rule was final) | R 8,000 to 15,000 | 118 of 118 → 11 of 12 | 85 of 85 → 11 of 29 | 11, 11 |
| a damped metal line of cold gas, half of them inside a warm envelope (run once, after the rule was final) | R ≥ 18,000 | 60 of 74 → 5 of 30 | 52 of 77 → 6 of 48 | 4, 4 |

- **So a measured column assumes gas that is not hidden in unresolved narrow or cold lines.** Where it may be, as in cold
  interstellar gas or at R = 8,000 to 15,000, above the limit of the comb test, treat it as a lower limit.
- **Ray requests got worse for narrow saturated lines side by side** at R ≥ 8,000: more of these columns are called measured, and more
  of them wrongly. They now prefer one broad line, as the app does, to several narrow ones that were flagged.

### Two fitters, one verdict

The Spectra pane adds components one by one (`auto_deblend_voigt`). A ray request starts from the peaks of the apparent
optical depth (`fit_voigt_components_with_lsf_at_z`), which is up to 4 times faster. They share the verdict, the test for "no absorption" and
the damped search, and both start a line search at the deepest pixel or, where that is noise, at the most significant absorption
of any width: a noise spike or a deep trough in bad pixels no longer hides a shallow line. The ray request hands a spectrum to the pane's search when its own fit misses absorption. Given the same
spectra they almost always reach the same verdict:

| Spectra | verdicts that differ before | now |
|:--|--:|--:|
| 480,000 mocks | 22,902 | 29 |
| real rays, R = 20,000 | 92 of 1,393 | 20 |
| real rays, R = 5,000 | 180 of 1,393 | 14 |
| real rays, R = 2,000 | 298 of 1,393 | 6 |

The rest are blends in which the two find different components, and those are more common in other gas: 131 of 6,000 mock blends, and
up to 37 of 673 real lines at R = 20,000. H I differs in the app when a Lyman line is shown beside
Lyman α: the app then tests the column with it, and a ray request does not, because the line list holds those lines as multiplet means.

## References

- Hummels, C. B., Smith, B. D., & Silvia, D. W. 2017, ApJ, 847, 59, [10.3847/1538-4357/aa7e2d](https://doi.org/10.3847/1538-4357/aa7e2d)
- Oppenheimer, B. D., & Davé, R. 2009, MNRAS, 395, 1875, [10.1111/j.1365-2966.2009.14676.x](https://doi.org/10.1111/j.1365-2966.2009.14676.x)
- Savage, B. D., & Sembach, K. R. 1991, ApJ, 379, 245, [10.1086/170498](https://doi.org/10.1086/170498)
- Qu, Z., Chen, H.-W., Rudie, G. C., et al. 2022, MNRAS, 516, 4882, [10.1093/mnras/stac2528](https://doi.org/10.1093/mnras/stac2528)
