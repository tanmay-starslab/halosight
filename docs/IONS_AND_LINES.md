# Ions and lines: model choices and their validation

How HaloSight turns a gas cell into the density of an ion, and that density into an absorption
line, with the reason for each choice and the test or measurement behind each statement. Numbers
marked "measured" come from `scripts/validate_ions_lines.py` and are saved under
[`benchmarks/results/`](../benchmarks/results/ions_lines_validation.md);
`scripts/tests/test_validate_ions_lines.py` fails if this page quotes a number the saved results
do not hold. Tests are named as `file::test`.

Related: [VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md) (closed-form Voigt and
curve-of-growth checks), [VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md) (published
SALSA spectra on the same cells), [API.md](API.md) (the `lines` request field),
[USEOFDATA.md](../USEOFDATA.md) (data sources and licenses).

## 1. The model in one paragraph

Every ion density is `n_H (n_X / n_H) f_stage`. The stage fraction `f_stage` comes from one
table of single-zone CLOUDY c23.01 models in ionization equilibrium with the Faucher-Giguère
(2020) ultraviolet background, attenuated in dense gas by the Rahmati et al. (2013)
self-shielding fit. The abundance `n_X / n_H` is the cell's own for the seven elements the
simulation tracks and a solar ratio times the cell's metallicity for the rest. H I is the
exception: it is the snapshot's own neutral fraction. Lines are synthesized as Voigt profiles
with atomic data from one cited list, `halosight-v1`. This model, `c23-fg20`, is the default
everywhere a model is chosen; CLOUDY c17.03 / FG11 (`c17-fg11`, 16 ions) stays selectable.

| Statement | Where it is pinned |
| :-- | :-- |
| `c23-fg20` is the default and `c17-fg11` returns the bits it returned before | `crates/cgs-core/tests/line_synthesis.rs::the_default_model_is_c23_fg20_and_c17_fg11_stays_selectable`, `::sixteen_ion_spectra_are_bit_identical_to_the_pinned_fixture` |
| A line the chosen model cannot provide is refused with the reason, never synthesized under another model | `line_synthesis.rs::a_line_the_model_cannot_provide_is_refused_with_the_reason` |

## 2. Why CLOUDY c23.01 and the FG20 background

**One table for every line.** The c23.01 / FG20 grid stores every ionization stage of the
30 elements CLOUDY solves (H to Zn: 495 stages, plus H2), so O VI 1031, N III 989 and
Mg X 609 in one spectrum come from the same CLOUDY runs. The c17.03 / FG11 table holds 16 ions
and no others exist for it. The 20 stages the two c23 files share are byte-identical
(`crates/cgs-core/tests/stage_table.rs::rows_the_app_already_ships_are_byte_identical`).

**Newer atomic rates.** The c23 release moved to Chianti 10 (from 7) and to newer H-like and
He-like collisional rates (Chatzikos et al. 2023). c17.03 (Ferland et al. 2017) is kept because
THOR, temet and the published SALSA spectra use it. Where the background does not matter
(log nH >= 1, log T >= 5) the two shipped tables agree within one storage step for 15 of the 16
ions; O VIII differs by up to 0.42 dex in 46 cells at log T 5.6 to 5.7
(`scripts/tests/test_validate_ions_lines.py::test_the_document_states_what_the_shipped_tables_hold`).

**A background calibrated on recent measurements.** FG20 is matched to measured H I and He II
photoionization rates over z = 0 to 6 (Faucher-Giguère 2020). At low redshift that matters:
simulated Lyman-alpha forests need a photoionization rate five times that of the
models of the time (Kollmeier et al. 2014), and Shull et al. (2015) fit
Gamma_HI = 4.6e-14 (1 + z)^4.4 s^-1 for z < 0.47. These two sentences are literature, not
measured here. Measured here: integrating the FG20 spectrum the grid uses gives
Gamma_HI = 3.52e-14 s^-1 at z = 0 and 2.33e-13 s^-1 at z = 0.5 (`fg20_photoion_params` in the
grid script, `::test_the_document_states_the_fg20_rates`), and on the b = 150 kpc ray
(log N(H I) below 17) the FG20 table gives 0.12 dex less H I than Trident's HM2012 table on the
same cells (section 7).

**What the choice changes.** On the validation rays (measured, section 7) the 35 metal columns of
the 16 engine ions with log N above 11 differ from `c17-fg11` by a median of 0.04 dex and at most
0.19 dex (O I at 150 kpc). More dilute gas moves more: one run of the IGM preset, recorded in pull
request #3282 and not pinned by a test, lost 0.9 dex of C III. Pre-computed library spectra made
with c17.03 / FG11 keep that label until they are regenerated.

**Some hosted 3D ion cubes are older.** Where the object's manifest names no newer model, they come from
neither table. Their metals use Trident's
`hm2012_ss_hr` table and a solar metal pattern scaled by the metallicity; their H I is the
simulation's own neutral fraction, and in the DREAMS cubes the HM2012 one; none follows the rule for
star-forming gas (section 3). Up to 0.9.4 the app and the server called them `c17-fg11`. For the same
gas Mg II differs from the spectra by a factor of about 1.7 through the table alone; through the
abundances N V differs by about 2 in TNG50 and by about 1.2 in Auriga. The 3D View and 2D maps drawn from cubes say so for each ion this
touches, and so do exported figures of the 3D View. The model does not touch gas density,
temperature, metallicity and velocity, nor real-cell maps, sightlines and opened files. The rule reads the object's `viz/manifest_v2.json`
(`ui/src/lib/ionCubeModel.ts`, `portals/shared/js/ion_cube_model.js`): a rebuilt pack names its model
in `ionization_model`, for the pack or for one field, and the line goes away. A sightline cast through the cubes in the
browser is labelled with the models of that object's cubes. `ion_cubes` in
`data/dataset_registry.json` lists what each dataset holds. In FIRE-2, AGORA and CROCODILE no rule
for star-forming gas applies, so their H I cubes carry no line.

## 3. Self-shielding

Above 1 Ryd the background is multiplied by the Rahmati et al. (2013) fit,
`Gamma / Gamma_UVB = 0.98 (1 + x^1.64)^-2.28 + 0.02 (1 + x)^-0.84` with `x = n_H / n_H,ssh`,
frequency dependence through the Verner et al. (1996) H I cross-section
(`rahmati13_atten` in `scripts/cloudy_c23_fg20_grid.py`). It is a fit to radiative-transfer
simulations, cheap enough for 102,480 models, and the prescription of the temet deck behind
the c17.03 / FG11 table, so the two tables differ by CLOUDY version and background only.

- The shipped table uses temet's coefficients (`temet-fg09`: the FG09 photoionization rate and
  gray cross-section for any background). Against coefficients derived from FG20 itself this
  moves the shielding density by +0.06 dex at z = 0 and by -0.07 to -0.20 dex at z = 0.5 to 3.
  (`scripts/tests/test_validate_ions_lines.py::test_the_document_states_the_fg20_rates`).
  The FG20-derived mode exists (`--shielding fg20-derived`) and is not the shipped one.
  `scripts/tests/test_cloudy_c23_fg20_grid.py::test_rahmati13_attenuation_limits`,
  `::test_fg20_photoion_params_and_shielding_modes`.
- The fit describes hydrogen. Applying the same attenuation to the whole spectrum above 1 Ryd
  is an approximation for metals with higher thresholds.
- H I in spectra does not come from this table by default: it is the snapshot's neutral
  fraction, which in TNG already includes the simulation's own self-shielding
  (`crates/cgs-core/tests/hi_ionization_consistency.rs::sightline_hi_uses_snapshot_x_hi_like_maps_and_volumes`).
  `hi_model=cloudy` takes it from the table
  (`::hi_model_cloudy_overrides_snapshot_x_hi_and_reports_source`). On the three validation
  rays the two differ by 0.06, 0.85 and 0.37 dex in log N(H I) (measured, section 7), so the
  response always names its `hi_source`.

### Star-forming gas

IllustrisTNG, Illustris, Auriga, Astrid, EAGLE and SIMBA do not follow the cold gas of the interstellar medium. They put dense
gas on an effective equation of state, and its stored temperature stands for the pressure of an unresolved mix, not for the
temperature of the neutral gas. Used as it is, it ionises gas that is mostly neutral. HaloSight therefore gives those cells
the temperature of the cold phase before the ion tables and the thermal line widths, and takes their H I from the table, not
from the recorded fraction (computed by the run at the effective temperature).

- **Which cells.** Where the data record a star formation rate, the cells with SFR > 0. Otherwise the suite's stated
  threshold, n_H >= 0.10 cm^-3 unless the record says another, and T <= 5 x 10^5 K. In four TNG cutouts that record the
  rate ([saved results](../benchmarks/results/cold_phase_against_sfr.json)) the density cut alone misses 0.0 to 1.5 percent of
  the star-forming mass, and 1.4 to 5.8 percent of the mass it takes does not form stars.
- **Why the temperature limit.** Cores of clusters hold gas above 0.10 cm^-3 at 10^6 to 10^8 K. In 11 TNG-Cluster objects that
  is 93.5 percent of the cells above the threshold, and cooling it would multiply their H I by 12.8. In the four cutouts none
  of the 320 cells above 0.11 cm^-3 and hotter than the limit forms stars, and the hottest star-forming cell is at 10^5.34 K.
- **Which suites.** The dataset's own statement decides (`sf_gas` in `data/dataset_registry.json`, each with its reference).
  The format number inside a bundle does not: AGORA, CROCODILE and GZ28 bundles all carry the number of TNG. Codes that follow
  cold gas explicitly are left as they are. GZ28 has an effective equation of state whose threshold varies from zoom to zoom
  and is not in its bundles, so nothing is cooled there and the reply and the page say so.
- **Auriga dwarfs.** 22 of the 67 Auriga objects (the 12 `AuD` and 9 `AuL` runs and `Au38_L3`) put gas on the equation of state
  from n_H = 0.016 (`AuD`) or 0.005 cm^-3 (the others), not at the 0.13 the papers state, and record no star formation rate. A
  cut at 0.10 would cool a small part of that gas and call it done, so their own records say "not applied". The sign is gas just
  below the cut: at n_H = 0.03 to 0.08 cm^-3, 100 percent of it is warmer than 10^4.3 K in these 22, and at most 21.6 percent in
  the other 324 hosted CGM objects that use the cut; the TNG-Cluster packs were not scanned (`scripts/cold_phase_by_suite.py --below-cut`,
  [saved results](../benchmarks/results/cold_phase_below_cut.json)). The table row is for the main haloes.
- **Where.** In the CGS1 loader and in the assembly of bricked packs, so hosted rays, hosted maps, local files, surveys and
  exports share it (`snapshot.rs::every_cgs1_reader_gives_the_same_gas_state`,
  `maps_hosted/tests.rs::hosted_cells_follow_the_cold_phase_rule_of_their_suite`). None of the
  hosted bundles and packs read had the rule in it already. Every reply names the rule in `cold_phase`.
- **Before.** Up to 0.9.4 hosted objects skipped the rule. The table gives H I and Mg II of the objects read as hosted then,
  over what they are now, summed over all cells (`scripts/cold_phase_by_suite.py`,
  [saved results](../benchmarks/results/cold_phase_by_suite.json)).
- **Check.** 27 suites, one object each, 20 sightlines and maps of all 16 ions
  ([saved results](../benchmarks/results/cold_phase_hosted_vs_local.json)). Hosted equals the same file opened locally to 1e-11
  (rays) and bit for bit (maps) in the 23 suites whose file names the model the suite states. The 11 of them without an
  effective equation of state give the same bits as before. On TNG50 488530 a separate numpy sum agrees to 0.0006 dex for every
  ion; there the change is +0.53 dex in H I, +0.47 in Mg II and -1.69 in Si III (median), up to 1.16, 1.08 and 3.14.
- **Emission moves most.** The hosted H-alpha map of TNG50 488530 held 190.6 times the light it holds now, Mg II 2798 62.5 times
  and C IV 1548 3.2 times; O VI 1032 did not change. Gas at the effective temperature shone; at 1000 K it does not, and the
  light of real star-forming regions is not modelled.
- **Pressure and H2.** They are computed from the same cooled temperature, on every route, so they are lower in these cells than
  the pressure the simulation followed. The hosted H2 map of 488530 held 1.296 times what it holds now.
- **Not covered.** The older 3D ion cubes (section 2) and the library spectra of the Trident objects were made without the rule.
  A hosted bundle opened as a plain local file carries no suite record, so AGORA, CROCODILE, GZ28 and Illustris files and
  the 22 Auriga objects above follow the TNG rule there.

| Suite | Rule, cold temperature | Cells (n_H in cm^-3) | Objects read | Cells cooled (%) | H I in them (%) | H I before / after | Mg II before / after |
| :-- | :-- | :-- | --: | --: | --: | --: | --: |
| CGM AGORA-AREPO | none | - | 1 | 0.000 | 0.0 | 1.003 | 1.000 |
| CGM Auriga | `sh03_eeos`, 1000 K | n_H >= 0.10 | 3 | 6.926 | 24.9 | 0.789 | 0.677 |
| CGM CAMELS-Astrid | `sh03_eeos`, 1000 K | n_H >= 0.10 | 4 | 1.913 | 46.9 | 0.645 | 0.624 |
| CGM CAMELS-CROCODILE | none | - | 4 | 0.000 | 0.0 | 1.071 | 1.000 |
| CGM CAMELS-GZ28 | **not applied** | - | 28 | 0.000 | 0.0 | 0.972 | 1.000 |
| CGM CAMELS-IllustrisTNG | `sh03_eeos`, 1000 K | n_H >= 0.10 | 4 | 0.435 | 6.4 | 0.949 | 0.893 |
| CGM CAMELS-SIMBA | `simba_pressurized_ism`, 10^4 K | n_H >= 0.13, near the floor | 4 | 4.353 | 30.4 | 0.895 | 0.935 |
| CGM CAMELS-Swift-EAGLE | `eagle_polytrope`, 1000 K | n_H >= 0.10 | 4 | 0.837 | 65.8 | 0.646 | 0.741 |
| CGM FIRE-2 | none | - | 2 | 0.000 | 0.0 | 1.000 | 1.000 |
| CGM Illustris-1 | `sh03_eeos`, 1000 K | n_H >= 0.13 | 3 | 17.549 | 30.9 | 0.708 | 0.471 |
| CGM SIMBA-100 | `simba_pressurized_ism`, 10^4 K | n_H >= 0.13, near the floor | 3 | 11.777 | 71.7 | 0.597 | 0.607 |
| CGM SIMBA-25 | `simba_pressurized_ism`, 10^4 K | n_H >= 0.13, near the floor | 3 | 9.097 | 76.1 | 0.531 | 0.624 |
| CGM TNG100-1 | `sh03_eeos`, 1000 K | n_H >= 0.10 | 3 | 4.783 | 18.6 | 0.871 | 0.798 |
| CGM TNG50-1 | `sh03_eeos`, 1000 K | n_H >= 0.10 | 4 | 5.255 | 41.3 | 0.671 | 0.566 |
| ICM SIMBA-100 | `simba_pressurized_ism`, 10^4 K | n_H >= 0.13, near the floor | 10 | 0.019 | 63.5 | 0.440 | 0.563 |
| ICM TNG-Cluster | `sh03_eeos`, 1000 K | n_H >= 0.10 | 11 | 0.043 | 89.9 | 0.119 | 0.118 |
| ICM TNG300-1 | `sh03_eeos`, 1000 K | n_H >= 0.10 | 3 | 0.067 | 1.9 | 0.987 | 0.980 |
| ISM CosmicGrainII-GADGET4-CG10 | `sh03_eeos`, 1000 K | SFR > 0 | 1 | 30.752 | 42.0 | 0.719 | 0.446 |
| ISM Dhandha2024-AREPO-M57 | none | - | 1 | 0.000 | 0.0 | 1.000 | - |
| ISM Dhandha2024-AREPO-S57 | none | - | 1 | 0.000 | 0.0 | 1.000 | - |
| ISM FIRE-2 | none | - | 2 | 0.000 | 0.0 | 1.000 | - |
| ISM SILCC | none | - | 8 | 0.000 | 0.0 | 1.000 | - |
| ISM STARFORGE | none | - | 7 | 0.000 | 0.0 | 1.000 | - |
| ISM TIGRESS-R8 | none | - | 6 | 0.000 | 0.0 | 1.000 | - |
| ISM TheWell-supernova_explosion_64 | none | - | 2 | 0.000 | 0.0 | 1.000 | - |
| ISM TheWell-turbulence_gravity_cooling | none | - | 3 | 0.000 | 0.0 | 1.000 | - |
| ISM WibkingKrumholz2023-GIZMO-HYDRO | none | - | 1 | 0.000 | 0.0 | 1.000 | - |
| ISM WibkingKrumholz2023-GIZMO-MHD | none | - | 1 | 0.000 | 0.0 | 1.000 | - |

TNG300-1 lists the same objects for the CGM and the ICM. The DREAMS halos and the IGM boxes have no hosted cells. Bundles
above 1.5 GB were not read.

## 4. The grid and its interpolation error

Axes: z = 0, 0.5, 1, 2, 3; log nH from -7 to 4 in steps of 0.2 (56); [Z/Zsun] from -3 to 1 in
steps of 0.8 (6); log T from 3 to 9 in steps of 0.1 (61). 102,480 models, 453.97 hours of model run time.
The all-stage table comes from a second run of the same deck that kept all 30 elements (580.67 hours);
it gave the same bytes for every stage of the first ten
(`stage_table.rs::the_first_ten_elements_are_byte_identical_to_the_table_they_shipped_in`).
Stored as log10 f in one byte over 12 dex (0.047 dex per step, floor at -12); queries outside an
axis take the edge value.

**The rule** (`cubic_weights`, `redshift_nodes` in `ionization.rs`; the Python copy is
`scripts/ion_table_interp.py`). Rays, maps, cubes, surveys, the lines beyond the 16 ions and the
validation scripts all read the table through it.

- log f is cubic along log nH and log T: the two parabolas through three neighboring nodes each,
  mixed by distance. Along log Z it is linear, because a cubic there changed nothing.
- Between redshift nodes it is cubic in ln(1 + z) *at constant ionization parameter*: each node is
  read at the density where its own background gives the ratio Gamma_HI / nH of the gas. The FG20
  rate rises by 0.82 dex from z = 0 to 0.5, and the fractions of photoionized gas follow that
  ratio. Collisional fractions do not depend on density, so the shift leaves them alone. The rates
  of both backgrounds are in `crates/cgs-core/data/uvb_gamma_hi.tsv` in steps of 0.1 in z (FG20
  within 0.003 dex of its spectrum).
- At z = 0, 0.5, 1, 2 and 3 the table of that redshift is read alone and unshifted
  (`ionization.rs::a_tabulated_redshift_is_read_unchanged`).

Up to 0.9.4 all four axes were linear.

**Against CLOUDY itself** (measured: `crates/cgs-core/tests/ion_table_direct_cloudy.rs`, with its data
in `tests/data/ion_table_direct_cloudy.tsv`). Single CLOUDY models with the grid's deck, at cells that
carry the columns: for FG20 up to 8 per ion and redshift for each of the 16 ions, drawn by their share
of the column on rays through TNG50-1 488530 and FIRE-2 m12i; for FG11 40 each of C IV, O VI, Si IV and
Mg II on published SALSA sightlines. Mean and 95% of table minus CLOUDY, in dex:

| Table | z | Models | Linear, up to 0.9.4 | Present rule |
| :-- | --: | --: | :-- | :-- |
| c23.01 / FG20 | 0 | 128 | -0.011, 0.045 | -0.000, 0.019 |
| c23.01 / FG20 | 0.1 | 128 | -0.030, 0.089 | +0.001, 0.032 |
| c23.01 / FG20 | 0.25 | 128 | -0.046, 0.135 | +0.003, 0.036 |
| c23.01 / FG20 | 0.75 | 122 | -0.004, 0.083 | +0.003, 0.019 |
| c23.01 / FG20 | 1.5 | 116 | +0.059, 0.242 | +0.000, 0.051 |
| c23.01 / FG20 | 2.5 | 120 | -0.008, 0.090 | -0.002, 0.038 |
| c17.03 / FG11 | 0.0994 | 160 | -0.032, 0.101 | -0.003, 0.021 |

One storage step allows 0.024 dex by itself. The full set (4,781 models), and the comparison with a
plain cubic, a monotone cubic and the global spline temet uses, are in pull request #3319 and not
pinned by a test. The plain cubic moved O I and Fe II further from CLOUDY than the linear rule did,
and the spline overshoots between z = 0 and 0.5 on these five nodes.

**At the nodes** the table is the CLOUDY result to half a storage step: 18 direct single-model
runs, 4,770 values above the floor, worst difference 0.0235 dex, every stage outside the 16-ion
and extra tables included (`stage_table.rs::the_table_reproduces_direct_single_model_cloudy_runs`;
for the 16 ions `ionization.rs::test_cloudy23_fg20_matches_direct_cloudy_c2301_runs`). Stage
fractions sum to one outside the molecular corner
(`stage_table.rs::stage_fractions_sum_to_one_outside_the_molecular_corner`). CLOUDY's ion
trimming is switched off (`set trim -20`); four nodes that trimming used to change are pinned
to direct runs, which gave the same digits with `set trim -30`
(`ionization.rs::test_cloudy23_fg20_shipped_table_is_trim_20_converged`).

**Between the nodes, every stage** (measured: `validate_ions_lines.py --cloudy-midpoints`). 24 direct CLOUDY
c23.01 models with the grid's own deck, each halfway between nodes in log nH, [Z] and log T
(log nH = -4.9, -3.9, -2.9, -1.9; log T = 4.25, 5.05, 5.55; [Z] = -0.2), compared with the
interpolated table for every stage of the first ten elements (H, He, C, N, O, Ne, Mg, Si, S, Fe)
above 0.1% of its element. The 20 other elements were not run between nodes:

| Models | Values | Median [dex] | 95% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: |
| 12 at z = 0, a redshift node | 490 | 0.006 | 0.026 | 0.053 |
| 12 at z = 0.25, halfway between two redshift nodes | 511 | 0.011 | 0.035 | 0.070 |

The linear rule gave 95% errors of 0.059 and 0.169 dex on the same models. Between redshift nodes no bias is left
(mean -0.001 dex); the largest value is Fe IV at log nH = -4.9, log T = 4.25, where the table
gives log f = -2.96 and CLOUDY gives -2.89.

**Where it is still wrong.**

- Very thin gas at 0 < z < 1: below log nH = -6.75 the shifted density leaves the grid. In 240 models
  at log nH from -7 to -6 the 95% error there is 0.27 dex, as with the linear rule; above it the
  error is 0.04 to 0.10 dex instead of 0.27 to 0.32. Voids of the intergalactic medium reach this corner.
- O I and Fe II at z = 0.1 and 0.25 keep a mean of +0.02 to +0.03 dex and 95% of 0.05 to 0.08 dex, H I 95% of 0.05 dex.
- The electron density and the O II, O III, N II and H II rows follow the same rule. Between nodes 95% lie within 0.02 to
  0.04 dex, where the linear rule gave 0.05 to 0.22 dex (2,755 further models at 8 other redshifts, on TNG50-1 448830 and FIRE-2
  m12f, run for the review of pull request #3319 and not pinned by a test).
- The c17.03 / FG11 table was run with CLOUDY's default trimming and drops from log f of about -4 to
  the floor within one step where Ne VIII (log T = 5.55) and Fe XVII (6.15) set in. The cubic is up
  to 0.4 dex too high on that step, at fractions near 1e-3. The default table has no such step.
- The emission-line table (c17.03, z = 0) stays linear: its storage step is 0.14 dex, a cubic gains
  nothing (95% 0.065 to 0.061 dex against temet's finer grid) and overshoots by up to 2.5 dex at its floor.

A second bound needs no CLOUDY: predict each interior node from the others along one axis with the
same rule. The nodes on both sides are two intervals apart, so this overstates the error inside one
interval.

| Axis | Nodes | Median [dex] | 95% [dex] | 99% [dex] | Largest [dex] |
| :-- | --: | --: | --: | --: | --: |
| redshift | 5 | 0.001 | 0.184 | 0.434 | 1.601 |
| log nH | 56 | 0.000 | 0.031 | 0.047 | 0.275 |
| log Z | 6 | 0.000 | 0.024 | 0.047 | 1.129 |
| log T | 61 | 0.016 | 0.063 | 0.133 | 1.082 |

Redshift is still the coarsest axis; metallicity, with six nodes, is benign because
stage fractions depend on it weakly.

## 5. Abundances: what is tracked per cell and how the rest is scaled

| Element | Abundance used | Label on the spectrum |
| :-- | :-- | :-- |
| H | H I from the snapshot's neutral fraction (section 3) | `hydrogen`, note `density_follows_hi_source` |
| C, N, O, Ne, Mg, Si, Fe | the cell's own mass fraction (TNG `GFM_Metals`, FIRE-2 and EAGLE element fractions): `n_X / n_H = (X_el / X_H) (m_H / m_X)` | `tracked` |
| S | GASS10 solar ratio (log S/H = -4.88) times the cell's Z / Zsun | `solar_scaled` |
| He | in the table, no line in the list, never scaled with Z | refused |
| Na, Al, P, Ar, Ca, Ti, Cr, Mn, Zn | GASS10 solar ratio times the cell's Z / Zsun, no dust depletion | `solar_scaled`, note `no_dust_depletion`; also `strongly_depleted` for Al, Ca, Ti, Cr, Mn (and Fe) |
| Ni | ratio on file, Ni II not used (below) | refused with the reason |

Solar ratios are Grevesse et al. (2010, GASS10), the set CLOUDY's `abundances GASS10` uses, so
the table and the scaling share one solar mixture. A snapshot without element fractions falls
back to solar scaling for every metal and says so.

**The solar table.** `crates/cgs-core/data/solar_abundances_gass10.tsv` has one cited row per
metal, copied by `scripts/build_solar_abundances.py` from `solar_GASS10.abn` of CLOUDY c23.01, the
file the grid's deck reads, and checked against the photospheric column of Asplund et al. (2009),
Table 1. The values are the present-day photosphere, not meteorites: log X/H = -5.76 (Na), -5.55
(Al), -6.59 (P), -5.60 (Ar), -5.66 (Ca), -7.05 (Ti), -6.36 (Cr), -6.57 (Mn), -5.78 (Ni), -7.44
(Zn). Meteoritic values differ by 0.00 dex (Cr) to 0.07 dex (Zn). Argon has no photospheric
line; its value is indirect (0.13 dex uncertain). The Grevesse et al. (2010) table itself was not
available to compare with.

**What solar scaling assumes.** Every element without its own abundance in the snapshot follows
total metallicity in the solar proportion. Titanium to zinc are iron-peak or alpha-like elements
with their own enrichment histories, so gas with a non-solar mix (alpha-enhanced, or enriched by one
kind of supernova) has other columns than these. No atom is put in dust: in cool gas most Al, Ca,
Ti, Cr, Mn, Fe and Ni is in grains (Jenkins 2009 for Ti, Cr, Mn, Fe and Ni), so real columns can be
much lower.

**Why Ni II is refused.** Where hydrogen is partly neutral the Ni II balance is set by one estimated
rate, charge exchange Ni III + H to Ni II + H+ (Kingdon & Ferland 1996, as CLOUDY c23.01 stores it).
Landau-Zener rates of this size are good to about a factor of 3 (Sterling & Stancil 2011).
`scripts/trace_ni2_ion_balance.py` runs CLOUDY on the cells of the three validation rays with the
charge-exchange rates of all ten elements moved by that factor. The rule, set before the result: refuse
an ion whose column moves by more than 0.3 dex. Ni II moves by up to 0.56 dex (150 kpc; 0.16 dex at
100 kpc, 0.00 dex at 20 kpc), and by 1.19 dex at 100 kpc with charge exchange off. The other 20 ions
move by at most 0.15 dex (Cr III).

The reverse rate is a second unknown: CLOUDY has none for this pair. An upper limit follows from
detailed balance between ground terms (4.57 eV; the stored Cr, Mn and Fe pairs obey that relation).
With it Ni II falls by 0.95 dex at 150 kpc, 0.30 dex at 100 kpc and 0.02 dex at 20 kpc; the other 20
ions move by at most 0.13 dex (Cr III). It is an upper limit because CLOUDY lists 3.00 eV, not 4.57 eV,
for this reaction, which points to capture into an excited Ni II term (NIST has one at 1.68 eV) that
is hardly populated at these densities. The true column lies between the two.

**Why Ni II is 2 dex above Trident in dense warm gas.** At log nH = 1, log T = 4.5, solar, z = 0:

| Ni II, log f | Value |
| :-- | --: |
| Shipped table | -0.33 |
| Same deck, upper limit of the reverse charge-exchange rate added | -2.50 |
| Same deck, no charge exchange | -0.98 |
| CHIANTI 10.1 collisional equilibrium (no charge exchange) | -0.97 |
| Mazzotta et al. (1998) collisional equilibrium | -1.85 |
| Same deck, slab 100 pc deep | -2.50 |
| Trident `hm2012_ss_hr` | -2.48 |

For a thin cell, charge exchange is the difference between CLOUDY and CHIANTI: without it they
agree. The two published equilibria differ by 0.9 dex themselves. How much of the high value a reverse
rate would remove is not known: at its upper limit, all of the offset. The Trident value has another cause. Its shielded table is a slab one Jeans
length deep, at most 100 pc (Li et al. 2021), and the same deck run as such a slab, still without the
reverse rate, reproduces it. Deep in the slab the Ni II ionization rate is 1.11e-8 s^-1 against
1.82e-10 s^-1 in the thin cell, and H I drops as well (log f = -4.46 in Trident's table, -2.54 here).
The background only weakens with depth, so the added ionizing radiation is that of the slab's own
warm gas. Other singly ionized species share part
of that offset. Against CHIANTI at this node Ti II, Cr II and Zn II are 0.85, 2.21 and 0.74 dex lower
here; only part of the Cr II difference is charge exchange, and the rest was not traced.

- Tracked elements rescale table lines exactly as they rescale the 16 ions:
  `line_synthesis.rs::tracked_elements_rescale_stage_table_lines_exactly_as_they_rescale_the_16_ions`,
  `crates/cgs-core/tests/tracked_abundances.rs::rays_and_maps_use_tracked_element_fractions`,
  `::incomplete_element_arrays_fall_back_to_solar_scaled`.
- A table line uses the table fraction and names its abundance source:
  `line_synthesis.rs::stage_table_lines_use_the_table_fraction_and_say_where_the_abundance_comes_from`.
- Sulfur is never read as silicon:
  `crates/cgs-core/src/voigt.rs::engine_ion_lookup_is_exact_and_never_confuses_sulfur_with_silicon`.
- Independent check (measured): `validate_ions_lines.py` recomputes the per-cell density of
  six table lines (N II, O IV, Ne VII, Mg X tracked; S II, S VI solar-scaled) in Python from
  the shipped table file and the snapshot's `GFM_Metals`, and its column matches the server's
  on all 18 line and ray pairs: largest difference 0.0000 dex.

The stage fraction is evaluated at the cell's total metallicity even when the element's own
abundance is used; the fraction depends on metallicity weakly (table above).

## 6. The line list and its sources

`halosight-v1` (`crates/cgs-core/data/lines_halosight_v1.tsv`, written by
`scripts/build_line_catalog.py`): 320 lines of 63 ions of 19 elements, 11.13 to 5897.56 A.
Every wavelength, oscillator strength and damping constant is copied as text from one row of a
published table, named per line:

| Source | Lines | Used for |
| :-- | --: | :-- |
| Morton (2003, ApJS 149, 205), Table 2 | 234 | lines longward of the Lyman limit: the critical compilation of the absorption-line literature, with the total damping constant of the upper level |
| Verner, Verner & Ferland (1996, ADNDT 64, 1), Table 1 | 75 | the EUV and X-ray lines Morton does not cover, and Ca II |
| NIST Atomic Spectra Database 5.12 | 11 | H I Lyman 32 to 40, O I 922.008, and Fe XVII 15.015 (NIST's evaluated f = 2.31 preferred to Verner's 2.95) |

**Why one list.** Trident 1.4.2 and temet 0.9.3 share 68 lines and differ on 32 of them (f by
more than 5% or the damping constant by more than 20%), so neither was adopted; every
difference from either is written to
`crates/cgs-core/tests/data/line_catalog/disagreements_v1.tsv` (240 rows) and pinned by
`crates/cgs-core/tests/line_catalog.rs::disagreements_with_trident_and_temet_are_pinned`. The
list covers both (`::covers_trident_and_temet`), the NIST rows match the saved queries
(`::nist_rows_match_the_saved_queries`), and the 16 engine lines are in it
(`::engine_lines_are_in_the_list`).

**What can be synthesized.** 272 lines under `c23-fg20`, 114 under `c17-fg11`. Of the rest,
40 absorb from an excited level (level populations are not modeled) and 8 are Ni II lines, refused
because their ion fraction is not reliable (section 5). A line of one of the 16 engine ions reuses that ion's
density, so a doublet partner has exactly the column of the engine line
(`line_synthesis.rs::a_line_of_an_engine_ion_has_the_column_of_that_ion_under_either_model`,
`::doublet_partners_share_the_column_and_obey_the_curve_of_growth`).

**Per-line caveats** travel with the spectrum as `notes`: 179 lines carry only the transition
probability of the line or its multiplet, a lower limit to the damping constant
(`gamma_lower_limit`; it matters only on the damping wings); 33 are unresolved multiplet means
(`multiplet_mean`).

**One disagreement that matters.** Ne VII 465.221: `halosight-v1` has f = 0.389 (Verner et al.
1996), Trident's list has 0.056. NIST ASD gives f = 0.383 with accuracy grade A (queried
2026-12-22). The saved query is
`benchmarks/results/nist_asd_Ne_VII_465.tsv`. The two f values differ by a factor of 6.9.

**Ca II H and K have one value.** The list takes f = 0.650 (K, 3934.777) and 0.322 (H, 3969.591)
from Verner et al. (1996); temet 0.9.3 has the same. The SALSA table, the fit catalogue, the
linetools catalogue and the line overlays had 0.6267 and 0.3116 labeled Morton (2003). That label
could not be confirmed (the machine-readable Morton table has no calcium section), and 0.6267
corresponds to the older 6.924 ns lifetime of the upper level, which Meir et al. (2020) find 6 sigma
too long. Trapped-ion matrix elements give f = 0.654 (K, Meir et al. 2020) and 0.320 (H, Hettrich et
al. 2015), within 1% of Verner's values, so every table now uses those
(`crates/cgs-core/tests/thor_salsa_validation.rs::ca_ii_h_and_k_have_one_cited_oscillator_strength`).
NIST ASD lists 0.682 and 0.33 with accuracy grade C (25%), saved as
`benchmarks/results/nist_asd_Ca_II_3930_3975.tsv`, so it does not decide between them.

## 7. Validation against yt and Trident on real sightlines

`scripts/validate_ions_lines.py`: 20 lines of 9 elements on 3 rays through a TNG50-1 z = 0
cutout (subhalo 488530, 2,028,706 cells) at impact parameters 20, 100 and 150 kpc (227, 176 and
170 cells; log N_H = 21.04, 19.76, 19.62). The cells HaloSight crossed are written as a Trident
LightRay file with yt's own writer and read back by yt, so both codes integrate the same path
lengths, densities, temperatures, metallicities and velocities. Trident 1.4.2, yt 4.4.1.
No LSF, no noise, thermal broadening only, 0.5 km/s pixels over 1200 km/s in both.

The lines: H I 1215, 1025; C II 1334; C III 977; C IV 1548; N II 1083; N V 1238; O I 1302;
O IV 787; O VI 1031; Ne VII 465; Ne VIII 770; Mg II 2796; Mg X 609; Si II 1260; Si III 1206;
Si IV 1402; S II 1259; S VI 933; Fe II 1608. Nine elements: neither list
has a line of helium.

![Top: HaloSight minus Trident column density. Bottom: equivalent-width difference with the same densities.](../benchmarks/results/ions_lines_validation.png)

*Top: log N from HaloSight (FG20 table) minus Trident (HM2012 table) for lines with log N above
11; open symbols are H I, where HaloSight uses the snapshot's neutral fraction. Bottom:
equivalent width from HaloSight minus Trident's SpectrumGenerator fed HaloSight's densities and
atomic data, for the 56 lines of arm B; the band is the asserted 2%.*

**Arm A: Trident's own model** (its `hm2012_ss_hr.h5` table, its solar abundances times the
cell's Z, its line list, its SpectrumGenerator). Differences are physical and are reported, not
asserted. Over the 53 metal comparisons with log N above 11: median |difference| 0.16 dex,
largest 0.67 dex, 46 of 53 within 0.3 dex.

- O IV, O VI and Mg X agree to hundredths of a dex: Mg X 0.00, -0.01, 0.00;
  O IV +0.02, 0.00, -0.02; O VI +0.05, +0.03, +0.02 (b = 20, 100, 150 kpc).
- The script splits each metal offset in two (`dlogN_abundance` in the JSON): what the different
  abundances alone do to the column at HaloSight's ion fractions, and the rest, which is
  ionization.
- Offsets that are nearly the same on all three rays are mostly abundance. Sulfur is 0.16 to 0.17 dex
  lower in S VI, of which 0.145 dex is the solar ratio (Trident S/H = 1.84e-5, GASS10
  1.32e-5). N V is 0.32 to 0.36 dex lower, of which 0.31 dex is abundance, and Ne VII and
  Ne VIII 0.16 to 0.19 dex higher, where abundance alone gives 0.17 dex: HaloSight uses
  the cell's own N/H and Ne/H, Trident a solar ratio (N/H = 8.51e-5 against GASS10 6.76e-5)
  times Z.
- Offsets that change from ray to ray carry an ionization part as well. On the b = 20 kpc ray
  through log N_H = 21 gas: Si III -0.67, N II -0.58 and C III -0.41 dex, of which ionization
  is -0.57, -0.28 and -0.22 dex. O I +0.49 dex at 100 kpc, of which ionization is +0.45 dex.
  These are low and intermediate ions in partly shielded gas, where the background (FG20
  against HM2012) and the shielding recipe differ.
- H I, table against table: log N = 20.87, 17.25, 15.72 from the FG20 table and 20.65, 16.90,
  15.84 from Trident's. The default (snapshot neutral fraction) gives 20.93, 18.10, 16.09.
- Two differences in equivalent width come from atomic data, not from the column. Ne VII 465 is
  8.5 to 9.4 times stronger in HaloSight (198 against 23 mA at 20 kpc): a factor of 6.9 in f and
  0.17 dex in column. Ly-beta at 20 kpc is 2812 against 1649 mA for +0.27 dex: the line is
  damped, and its damping constant is 1.897e8 s^-1 in `halosight-v1` (the total for the upper
  level, Morton 2003) and 5.57e7 s^-1 in Trident's list.
- Equivalent widths are integrals over the 1200 km/s window, not of the whole line. From the
  damping wings, about 26% of Ly-beta at 20 kpc and 4% of Ly-alpha at 100 kpc lie outside it, and
  less than 2% of every other line but Ly-alpha at 20 kpc. Both codes are cut at the same
  velocities, so arm B is not affected.

**Arm B: the synthesis alone.** Trident's SpectrumGenerator is given HaloSight's own density
of each ion in every cell and HaloSight's wavelength, f and damping constant, so only the
profile synthesis differs. This is asserted: the script exits nonzero above 2%. Over 56
comparisons, from 2.7 mA (S II 1259) to 2812 mA (damped Ly-beta, inside the window): median 0.03%, largest 0.45%
(Si III 1206 at 150 kpc). Four of the 60 line and ray pairs are left out: O I 1302, S II 1259 and
Fe II 1608 at 150 kpc are below 1 mA, and Ly-alpha at 20 kpc is black across the whole 1200 km/s
window, so its equivalent width is the window's in any code and tests nothing.

**Closure.** The per-cell densities given to arm B sum to the server's column for all 60
line and ray pairs; for the 18 that use the all-stage table the densities are recomputed
independently (section 5) and the largest difference is 0.0000 dex.

**The solar-scaled lines.** The same script with `--solar-scaled` runs 11 lines of the nine elements
without a tracked abundance (sulfur is above) on the same rays: Na I 5891, Al II 1670, Al III 1854,
P V 1117, Ar I 1048, Ca II 3934 and 3969, Ti II 3384, Cr II 2056, Mn II 2576 and Zn II 2026. The
list has no P II line, so P V stands for phosphorus. Trident's list has no line of Na I, Ca II, Ti II,
Cr II, Mn II or Zn II; for those the HM2012 equivalent width uses its densities with HaloSight's
atomic data.

- HaloSight against Trident's own model, 17 comparisons with log N above 11: median |difference|
  0.13 dex, largest 0.82 dex, 12 within 0.3 dex. At 20, 100 and 150 kpc: Al II -0.03, +0.21, +0.41,
  Al III +0.11, +0.08, +0.25, Ca II -0.32, -0.13, -0.04, Zn II +0.06, +0.32, +0.56.
- The largest, Na I at 20 kpc is -0.82 dex, of which -0.09 dex is abundance (Trident
  Na/H = 2.14e-6, GASS10 1.74e-6); the rest is ionization in shielded gas.
- Synthesis alone: 19 of the 33 line and ray pairs are above 1 mA (11, 5 and 3 on the three rays), median
  0.10%, largest 1.81% (Na I at 20 kpc, close to the 2% limit). The other pairs are too weak to test it.
- Closure: largest difference 0.0000 dex over all 33 pairs.

Results: `benchmarks/results/ions_lines_solar_scaled.{json,md,tsv,png,pdf}`; the Ni II trace of
section 5 is `benchmarks/results/ni2_ion_balance.json`.

Reproduce (the `trident` conda environment; Trident's table is not redistributed here):

```bash
cgs serve --port 8842 --snapshot cutout_slim_R400_sub488530.hdf5 &
python scripts/validate_ions_lines.py --cloudy-midpoints          # needs CLOUDY c23.01; 24 models
python scripts/validate_ions_lines.py --url http://127.0.0.1:8842 \
    --snapshot cutout_slim_R400_sub488530.hdf5 --trident-table ~/.trident/hm2012_ss_hr.h5
# the same command with --solar-scaled for the lines scaled from the solar ratio
python scripts/validate_ions_lines.py --replot                     # tables and figure from the saved JSON
```

Results: `benchmarks/results/ions_lines_validation.{json,md,tsv,png,pdf}` and
`ions_lines_validation_grid_midpoints.json`. The JSON records the engine commit, the sha256 of
the cutout, of Trident's table and of the stage table, and the yt, Trident and numpy versions.
The rays were computed with the 10-element table, whose rows the shipped table holds unchanged; the
interpolation error along one axis (section 4) is of all 30 elements.

## 8. Known limits

| Limit | Consequence | Where it is stated to the user |
| :-- | :-- | :-- |
| No dust depletion: every atom is in the gas phase | Columns of refractory elements in cool gas are upper limits; real ones can be much lower for Al, Ca, Ti, Cr, Mn and Fe (Jenkins 2009) | notes `no_dust_depletion` and `strongly_depleted` |
| Solar ratios for ten elements | Gas with a non-solar mix has other columns of S, Na, Al, P, Ar, Ca, Ti, Cr, Mn and Zn (section 5) | label `solar_scaled` |
| No local sources: a uniform metagalactic background only | Gas near young stars or an AGN is more ionized than modeled | `USEOFDATA.md`, "Ionization Equilibrium" |
| Equilibrium: steady-state collisional and photoionization | Rapidly cooling or shocked gas is not followed | same |
| Five redshift nodes | Between nodes 95% of the fractions of the 16 ions that carry columns are within 0.02 to 0.05 dex, but thinner gas than log nH = -6.75 errs by 0.27 dex (section 4) | this page; `ionization.rs` module comment |
| Temperature floor 10^3 K | Colder gas is evaluated at the grid edge | note `below_grid_T` |
| Molecules | At log nH >= 1.0 and log T <= 4.0 the stages of C, N, O, F, Si, S and Cl sum to less than one (carbon 0.020 at the densest, coolest, most metal-rich node; fluorine and chlorine below 0.001): the rest is in molecules the table does not list | `stage_table.rs` module comment |
| Ti II, Cr II, Zn II in warm gas | Fractions 0.7 to 2.2 dex below CHIANTI at log T = 4.5 in dense gas, cause not traced (section 5). On the validation rays gas above 2e4 K carries none of these columns at 20 kpc, at most 7% at 100 kpc and all of them at 150 kpc | note `below_chianti_warm_gas` |
| Ni II rests on one estimated rate, without a reverse rate | 8 ground-state lines are refused (section 5) | 400 response with the reason |
| Excited levels not modeled | 40 lines refused | 400 response with the reason |
| One velocity panel per line | A blend with a line of another ion is not modeled; no wavelength-space sum of all lines | `API.md`, "Lines beyond the 16 ions" |
| Self-shielding fit made for hydrogen, with FG09 coefficients | Section 3 | this page |
| Emission keeps the c17.03 emissivity table | `SB_<line>` maps are not on the default absorption model | `USEOFDATA.md` |

Not validated here: any snapshot at z > 0 (the script handles z = 0 only), a second simulation
code, temet's own table (no full-stage c17.03 table is on disk), and Trident's `LightRay`
traversal of the snapshot itself: yt 4 loads Arepo gas as smoothed particles, not as a Voronoi
mesh, so a Trident ray would not cross the same cells and the comparison starts from HaloSight's
cells by design.

## References

Asplund et al. 2009, ARA&A 47, 481. Chatzikos et al. 2023, RMxAA 59, 327. Faucher-Giguère 2020, MNRAS 493, 1614. Ferland et al.
2017, RMxAA 53, 385. Grevesse et al. 2010, Ap&SS 328, 179. Haardt & Madau 2012, ApJ 746, 125.
Hettrich et al. 2015, PRL 115, 143003 (arXiv 1505.02574). Hummels, Smith & Silvia 2017, ApJ 847, 59 (Trident). Jenkins 2009, ApJ 700, 1299. Kollmeier et al. 2014, ApJ 789, L32. Kingdon & Ferland 1996, ApJS 106, 205. Kramida et al., NIST ASD
5.12. Li et al. 2021 (arXiv 2010.13606). Mazzotta et al. 1998, A&AS 133, 403. Meir et al. 2020
(arXiv 1909.10516). Morton 2003, ApJS 149, 205. Rahmati et al. 2013, MNRAS 430, 2427. Shull et al. 2015, ApJ
811, 3. Sterling & Stancil 2011
(arXiv 1108.3838). Verner, Ferland, Korista & Yakovlev 1996, ApJ 465, 487 (cross-sections). Verner, Verner
& Ferland 1996, ADNDT 64, 1 (lines).
