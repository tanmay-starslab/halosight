# HaloSight spectra against published SALSA spectra

This note compares HaloSight's synthetic absorption spectra with the published SALSA spectra
(Nelson et al. 2025, [arXiv:2510.19904](https://arxiv.org/abs/2510.19904);
[tng-project.org/data/spectra](https://www.tng-project.org/data/spectra/)). The comparison goes one
sightline at a time, using exactly the same TNG50-1 gas cells. The closed-form checks are in
[VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md).

## Summary

- **The live ray caster now passes all nine comparisons (#1448).** Rays, compound rays, surveys
  and the server's model re-evaluation now share one per-cell rule, `GasSnapshot::cell_ion_densities`.
  It uses the snapshot's tracked element fractions (`GFM_Metals` for TNG) and its per-cell X_H. The
  test runs that rule on a snapshot stored the way the importer stores it (f32 fields, element block,
  X_H block). The result matches the tracked reference to better than 1e-4 dex. Against SALSA
  (asserted): N within -0.049 to +0.018 dex, EW within -0.023 to +0.007 dex, centroid within
  2.32 km/s, RMS at most 0.025.
- **Before the fix** (numbers of that time), the ray caster used solar ratios scaled by Z. C IV came out 0.19 to 0.22 dex
  high (flux RMS 0.07 to 0.11) and O VI 0.08 to 0.11 dex low. Mg II was within 0.024 dex, closer
  than with tracked Mg (-0.035 to -0.063 dex). SALSA uses tracked Mg, so solar-scaled Mg is not the
  matched comparison; why it lands closer was not traced. Snapshots without element fractions
  still fall back to this rule; today it gives C IV 0.12 to 0.29 dex high, O VI 0.06 to 0.47 dex low
  and Mg II 0.03 to 0.06 dex low, no closer than tracked Mg. Ray and spectrum responses now report which rule was used
  (`abundance_source`).
- **Per-cell X_H matters near the limit.** n_X / n_H = (X_el / X_H)(m_H / m_X) needs the same X_H
  that was used to build n_H. A CGS1 cache written before X_H was stored falls back to 0.76. That
  shifts N by up to 0.024 dex and moves the O VI centroid on sightline 671057 by 0.8 km/s, to
  2.71 km/s, close to the 3 km/s limit (3.48 km/s, over it, with the linear table interpolation). Re-import such a cutout to get the X_H block.

## What is compared

- **Data:** TNG50-1 snapshot 91 (z = 0.0994), sightline configuration `n1000d2-fullbox`, instrument
  `idealized` (0.01 A pixels, no LSF, no noise). Three lines: C IV 1548, O VI 1031 and Mg II 2796.
- **Sightlines:** indices 865557, 400394 and 671057. They are the first three hits of a fixed-seed
  scan with these criteria:
  - halos with 11.8 < log M200c/Msun < 12.3, with the sightline passing at 0.25 R200c;
  - published O VI EW above 0.05 A;
  - no star-forming gas crossed (see "Not covered").
- **Geometry is shared.** For each sightline the fixture holds:
  - SALSA's own list of intersected cells and their path lengths, from the `voronoi_fullbox_*_091` files;
  - the raw snapshot fields of those cells: `Density`, `InternalEnergy`, `ElectronAbundance`,
    `GFM_Metallicity`, `GFM_Metals` and the z velocity.
- **What is exercised in HaloSight code:**
  - the embedded CLOUDY c17.03 / FG11 ion densities through the live per-cell rule
    `GasSnapshot::cell_ion_densities` (what `cast_ray` calls), with `all_16_ion_densities_with_elements`
    as the reference and `all_16_ion_densities` for the solar-scaled report;
  - Voigt synthesis (`synthesize_ion_spectrum`, with no turbulence, LSF or noise, on SALSA's own pixel grid).
- **What is reimplemented in the test, not exercised:**
  - the raw-to-physical unit conversion (same constants and formulas as `scripts/hdf5_mmap_bridge.py`);
  - the redshift placement: each cell sits at the comoving distance of its front face behind the box
    front at z_snap, with z_eff = (1 + v_los/c)(1 + z_cosmo) - 1, as in SALSA.

  HaloSight's importer, its ray tracer and its Hubble-flow code therefore do not run in this
  comparison. The ray caster's per-cell ionisation and abundance rule does run.

## Metrics and tolerances

The N, EW and RMS tolerances and the 3 km/s centroid limit were set before the first run. The
centroid metric itself was redefined after the first run (see below).

| Metric | Tolerance | Why this size |
| :--- | :--- | :--- |
| Total column, log N(HaloSight) - log N(SALSA) | 0.15 dex | The two ionization tables differ. HaloSight interpolates its embedded uint8 c17.03 table by the rule in [IONS_AND_LINES.md](IONS_AND_LINES.md): cubic in density and temperature, linear in metallicity, and at constant ionization parameter between redshift slices at z = 0, 0.5, 1, 2 and 3. SALSA's temet code interpolates its own float `lg_c17` table at cubic order (`cloudyIon(..., redshiftInterp=True)`, `order=3`). temet also evaluates the table at n_H = 0.76 rho/m_p, where HaloSight uses each cell's own X_H. |
| Equivalent width, log ratio | 0.15 dex | The same sources as for N, plus the oscillator-strength differences listed below. |
| Centroid offset per absorber | 3 km/s | Kinematics should be identical, so the limit is about one pixel (1.0 to 2.6 km/s for these lines). An absorber is a run of pixels absorbing more than 2% in either spectrum, joined across gaps of up to 5 pixels. Only absorbers holding at least one pixel of SALSA equivalent width count. Both spectra share one velocity axis, defined by each code's own rest wavelength. |
| RMS of (1 - F) over absorbing pixels | 0.05 | F is the pixel-mean flux in both codes: SALSA's exp(-tau) on its instrument grid, and HaloSight's `flux_true`. |

## Result

`cargo test -p cgs-core --test salsa_spectrum_compare -- --nocapture` printed the following.

On the live ray-caster path (`GasSnapshot::cell_ion_densities`, asserted), identical to the
tracked `GFM_Metals` reference with per-cell X_H (also asserted) to better than 1e-4 dex:

| Sightline | Line | log N (SALSA) | d log N | EW obs (SALSA) [A] | d log EW | max centroid offset [km/s] | RMS(1 - F) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| 865557 | C IV 1548 | 14.47 | -0.025 | 0.753 | -0.013 | 1.64 | 0.025 |
| 865557 | O VI 1031 | 15.28 | 0.005 | 0.882 | 0.007 | 2.32 | 0.023 |
| 865557 | Mg II 2796 | 14.30 | -0.015 | 0.492 | -0.001 | -0.03 | 0.011 |
| 400394 | C IV 1548 | 13.75 | 0.018 | 0.144 | 0.002 | 0.13 | 0.012 |
| 400394 | O VI 1031 | 14.14 | -0.024 | 0.176 | -0.023 | -0.76 | 0.007 |
| 400394 | Mg II 2796 | 13.91 | -0.049 | 0.207 | 0.001 | -0.09 | 0.015 |
| 671057 | C IV 1548 | 14.42 | -0.000 | 0.641 | -0.007 | -0.91 | 0.016 |
| 671057 | O VI 1031 | 14.91 | 0.010 | 0.743 | 0.005 | -1.87 | 0.023 |
| 671057 | Mg II 2796 | 14.58 | -0.021 | 0.531 | 0.001 | -0.02 | 0.006 |

- HaloSight's columns differ from SALSA's by -0.049 to +0.018 dex. Until 0.9.4 they were lower on
  every line, by 0.008 to 0.063 dex, because the ion table was interpolated linearly. The line profile,
  which now follows frequency, moves no column and changes the equivalent widths by at most 0.004 dex.
- The largest centroid offset, 2.3 km/s for O VI on sightline 865557, is close to the limit.

With solar-scaled abundances, as the ray caster did before #1448 and as it still does for snapshots
without element fractions (reported, not asserted):

| Sightline | C IV d log N / RMS | O VI d log N / RMS | Mg II d log N / RMS |
| :--- | :--- | :--- | :--- |
| 865557 | +0.181 / 0.105 | -0.064 / 0.062 | -0.029 / 0.008 |
| 400394 | +0.285 / 0.119 | -0.465 / 0.072 | -0.063 / 0.016 |
| 671057 | +0.121 / 0.065 | -0.065 / 0.081 | -0.033 / 0.006 |

Live path on a cache without per-cell X_H (0.76 used; reported, not asserted against SALSA). It is
asserted to differ from the reference by no more than each sightline's largest |log10(X_H / 0.76)|:

| Sightline | C IV d log N / dv | O VI d log N / dv | Mg II d log N / dv |
| :--- | :--- | :--- | :--- |
| 865557 | -0.034 / 1.94 | -0.002 / 2.32 | -0.020 / -0.03 |
| 400394 | 0.003 / 0.14 | -0.029 / -0.77 | -0.073 / -0.09 |
| 671057 | -0.011 / -0.95 | 0.000 / -2.71 | -0.028 / -0.02 |

### What the first run showed

The first run failed the centroid limit on five lines, and the RMS limit on one.

- **The first centroid metric was ill-posed.** It was a single flux-weighted centroid over the whole
  35 cMpc sightline, which spans about 3,500 km/s.
  - With absorbers thousands of km/s apart, small EW differences between them moved that centroid
    by up to 23 km/s, even though each absorber lined up within about 1 km/s.
  - The metric is now computed per absorber. The 3 km/s limit is unchanged.
- **C IV rest wavelength.**
  - SALSA (temet `spectra/util.py`) uses 1548.195 A. HaloSight uses the Morton (2003) value of
    1548.2040 A; its line table notes that 1548.195 A is the older Morton (1991) value.
  - The 0.009 A difference amounts to a 1.7 km/s velocity offset. The first run measured velocities
    against HaloSight's rest wavelength for both spectra, so every C IV comparison carried this
    shift.
  - With the shift, C IV on sightline 400394 had an RMS of 0.058, which is over the 0.05 limit. With
    each code measured against its own rest wavelength, the RMS is 0.010.
- **Oscillator strengths.** SALSA uses f = 0.5909 for Mg II 2796 and f = 0.1908 for C IV 1548.
  HaloSight uses 0.6155 and 0.1899 (Morton 2003). The optical depth therefore differs by +4.2% for
  Mg II and -0.5% for C IV. The column density N does not depend on f.
- **Tracked abundances were unused (fixed, #1448).** HaloSight imported and stored tracked element
  fractions (`GasSnapshot::element_abundances`), but the ray caster (`raycast.rs`,
  `all_16_ion_densities`) never used them for ion densities. CGS1 also did not keep the per-cell
  X_H that n_H was built with. Both are fixed: the importer writes an X_H block
  (`CGS1_FLAG_H_MASS_FRACTION`). Rays, compound rays, surveys, 2D maps, 3D volumes and the 2D FITS
  ion export rescale the table's solar-scaled metals to the cell's own n_X / n_H. Still solar x Z:
  selection ion thresholds and parcels (`selection.rs`), `multisim_compare.rs`, the Trident export
  (`io/trident.rs`), the outflows down-the-barrel profiles (`outflows.rs`) and
  `volume::evaluate_cell_field` (no snapshot).

## Not covered

- **Star-forming gas.** Every chosen sightline avoids it. The three treatments differ:
  - SALSA Sect. 2.1 describes splitting each star-forming cell into its cold and hot phases
    (Springel & Hernquist 2003).
  - The public temet `numdens` path instead uses the cold-phase temperature
    (`calcGasMetalAbundances(sfGasTemp="cold")`, with `temp_sfcold` used for b).
  - HaloSight sets such cells to T = 10^3 K.

  Which treatment the published files use was not checked.
- HaloSight's importer, Voronoi ray tracer and Hubble-flow code (see "What is compared").
- Other ions, redshifts, simulations and instruments (including LSF and noise).
- Dust depletion: these SALSA spectra are not dust depleted (temet `"<ion> numdens"`).

## Reproduce

The fixture is `crates/cgs-core/tests/data/salsa_tng50_z0p1_fixture.json.gz` (337 KiB). For the three
sightlines only, it holds:

- the SALSA optical depths;
- the cell lists;
- the raw snapshot fields.

The data come from the IllustrisTNG public release (Nelson et al. 2019, ComAC 6, 2) and from SALSA.
To rebuild the fixture you need a TNG API key and a local copy of the TNG50-1 snapshot 91 chunk files:

```bash
export TNG_API_KEY=...
python scripts/build_salsa_compare_fixture.py --snapdir /path/to/TNG50-1/output/snapdir_091
# also re-run the sightline scan:
python scripts/build_salsa_compare_fixture.py --snapdir .../snapdir_091 --groupdir .../groups_091 --select
cargo test -p cgs-core --test salsa_spectrum_compare -- --nocapture
```

Before it writes anything, the script runs three checks:

- the chunk files must add up to the particle count in the snapshot header;
- the path lengths must add up to the box length;
- every cell's generating point must lie within three cell radii of the ray.
