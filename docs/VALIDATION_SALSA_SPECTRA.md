# HaloSight spectra against published SALSA spectra

This note compares HaloSight's synthetic absorption spectra with the published SALSA spectra
(Nelson et al. 2025, [arXiv:2510.19904](https://arxiv.org/abs/2510.19904);
[tng-project.org/data/spectra](https://www.tng-project.org/data/spectra/)). The comparison goes one
sightline at a time, using exactly the same TNG50-1 gas cells. The closed-form checks are in
[VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md).

## Summary

- **As shipped, the live ray caster misses the tolerances for C IV.** It uses solar abundance ratios
  scaled by Z and does not use the tracked `GFM_Metals`. Against SALSA, its C IV columns are
  0.19 to 0.22 dex high, with a flux RMS of 0.07 to 0.11. O VI columns are 0.08 to 0.11 dex low.
  Mg II agrees within 0.03 dex. The test reports these numbers but does not assert them. The fix
  is tracked in issue #1448.
- **With tracked abundances, everything passes.** All nine line comparisons are within tolerance
  when HaloSight uses the per-cell `GFM_Metals` element fractions (`all_16_ion_densities_with_elements`),
  as SALSA does for TNG.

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
  - the embedded CLOUDY c17.03 / FG11 ion densities (`all_16_ion_densities_with_elements`, and
    `all_16_ion_densities` for the solar-scaled report);
  - Voigt synthesis (`synthesize_ion_spectrum`, with no turbulence, LSF or noise, on SALSA's own pixel grid).
- **What is reimplemented in the test, not exercised:**
  - the raw-to-physical unit conversion (same constants and formulas as `scripts/hdf5_mmap_bridge.py`);
  - the redshift placement: each cell sits at the comoving distance of its front face behind the box
    front at z_snap, with z_eff = (1 + v_los/c)(1 + z_cosmo) - 1, as in SALSA.

  HaloSight's importer, its ray tracer and its Hubble-flow code therefore do not run in this
  comparison.

## Metrics and tolerances

The N, EW and RMS tolerances and the 3 km/s centroid limit were set before the first run. The
centroid metric itself was redefined after the first run (see below).

| Metric | Tolerance | Why this size |
| :--- | :--- | :--- |
| Total column, log N(HaloSight) - log N(SALSA) | 0.15 dex | The two ionization tables differ. HaloSight interpolates its embedded uint8 c17.03 table linearly in all four dimensions, between redshift slices at z = 0, 0.5, 1, 2 and 3. SALSA's temet code interpolates its own float `lg_c17` table at cubic order (`cloudyIon(..., redshiftInterp=True)`, `order=3`). temet also evaluates the table at n_H = 0.76 rho/m_p, where HaloSight uses each cell's own X_H. |
| Equivalent width, log ratio | 0.15 dex | The same sources as for N, plus the oscillator-strength differences listed below. |
| Centroid offset per absorber | 3 km/s | Kinematics should be identical, so the limit is about one pixel (1.0 to 2.6 km/s for these lines). An absorber is a run of pixels absorbing more than 2% in either spectrum, joined across gaps of up to 5 pixels. Only absorbers holding at least one pixel of SALSA equivalent width count. Both spectra share one velocity axis, defined by each code's own rest wavelength. |
| RMS of (1 - F) over absorbing pixels | 0.05 | F is the pixel-mean flux in both codes: SALSA's exp(-tau) on its instrument grid, and HaloSight's `flux_true`. |

## Result

`cargo test -p cgs-core --test salsa_spectrum_compare -- --nocapture` printed the following.

With tracked `GFM_Metals` abundances (asserted):

| Sightline | Line | log N (SALSA) | d log N | EW obs (SALSA) [A] | d log EW | max centroid offset [km/s] | RMS(1 - F) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| 865557 | C IV 1548 | 14.47 | -0.055 | 0.753 | -0.032 | 0.89 | 0.034 |
| 865557 | O VI 1031 | 15.28 | -0.022 | 0.882 | -0.013 | 0.59 | 0.013 |
| 865557 | Mg II 2796 | 14.30 | -0.060 | 0.492 | -0.010 | 0.07 | 0.027 |
| 400394 | C IV 1548 | 13.75 | -0.008 | 0.144 | -0.012 | 0.15 | 0.010 |
| 400394 | O VI 1031 | 14.14 | -0.052 | 0.176 | -0.051 | -0.57 | 0.012 |
| 400394 | Mg II 2796 | 13.91 | -0.063 | 0.207 | -0.001 | -0.09 | 0.014 |
| 671057 | C IV 1548 | 14.42 | -0.045 | 0.641 | -0.033 | -0.94 | 0.029 |
| 671057 | O VI 1031 | 14.91 | -0.033 | 0.743 | -0.024 | -2.66 | 0.021 |
| 671057 | Mg II 2796 | 14.58 | -0.035 | 0.531 | -0.001 | -0.02 | 0.005 |

- HaloSight's columns are lower than SALSA's by 0.01 to 0.06 dex on every line. We have not traced
  the cause.
- The largest centroid offset, 2.7 km/s for O VI on sightline 671057, is close to the limit.

With solar-scaled abundances, as the live ray caster does today (reported, not asserted):

| Sightline | C IV d log N / RMS | O VI d log N / RMS | Mg II d log N / RMS |
| :--- | :--- | :--- | :--- |
| 865557 | +0.203 / 0.112 | -0.080 / 0.028 | -0.002 / 0.010 |
| 400394 | +0.218 / 0.080 | -0.105 / 0.023 | -0.005 / 0.016 |
| 671057 | +0.191 / 0.069 | -0.080 / 0.042 | +0.024 / 0.015 |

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
- **Tracked abundances are unused.** HaloSight imports and stores tracked element fractions
  (`GasSnapshot::element_abundances`), but the ray caster (`raycast.rs`, `all_16_ion_densities`)
  never uses them for ion densities. A workspace grep found no caller of
  `all_16_ion_densities_with_elements` outside tests. See issue #1448.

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
