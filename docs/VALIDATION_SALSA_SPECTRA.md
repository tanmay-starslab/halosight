# HaloSight spectra against published SALSA spectra

This note compares HaloSight's synthetic absorption spectra with the published SALSA spectra
(Nelson et al. 2025, [arXiv:2510.19904](https://arxiv.org/abs/2510.19904);
[tng-project.org/data/spectra](https://www.tng-project.org/data/spectra/)), one sightline at a time,
on exactly the same TNG50-1 gas cells. The closed-form checks are in
[VALIDATION_THOR_SALSA.md](VALIDATION_THOR_SALSA.md).

## What is compared

- **Data:** TNG50-1, snapshot 91 (z = 0.0994), sightline configuration `n1000d2-fullbox`, instrument
  `idealized` (0.01 A pixels, no LSF, no noise). Three lines: C IV 1548, O VI 1031, Mg II 2796.
- **Sightlines:** indices 865557, 400394 and 671057. They are the first three from a fixed-seed scan
  of halos with 11.8 < log M200c/Msun < 12.3 that pass at 0.25 R200c, have a published O VI EW above
  0.05 A, and cross no star-forming gas (see below).
- **Geometry is shared.** For each sightline the fixture holds SALSA's own list of intersected cells
  and path lengths (from the `voronoi_fullbox_*_091` files), plus the raw snapshot fields of those
  cells (`Density`, `InternalEnergy`, `ElectronAbundance`, `GFM_Metallicity`, `GFM_Metals`, z velocity).
  The comparison therefore tests HaloSight's unit conversion, CLOUDY ionization, kinematics and
  cosmological redshift, and Voigt synthesis. It does not test the ray tracer.
- **HaloSight side:** the raw fields go through the same conversions as `scripts/hdf5_mmap_bridge.py`.
  Ion densities come from the embedded CLOUDY c17.03 / FG11 table, using the per-cell `GFM_Metals`
  element fractions (`all_16_ion_densities_with_elements`). Spectra come from `synthesize_ion_spectrum`
  with no turbulence, LSF or noise, on SALSA's own pixel grid.
- **Redshift:** as in SALSA, each cell sits at the comoving distance of its front face behind the box
  front at z_snap, and z_eff = (1 + v_los/c)(1 + z_cosmo) - 1.

## Metrics and tolerances

The tolerances were set before the first run.

| Metric | Tolerance | Why this size |
| :--- | :--- | :--- |
| Total column, log N(HaloSight) - log N(SALSA) | 0.15 dex | The ionization tables differ. HaloSight uses its embedded uint8 c17.03 table, interpolated quadrilinearly, with redshift slices at z = 0, 0.5, 1, 2 and 3. SALSA's temet code interpolates its own float `lg_c17` table with cubic order (`cloudyIon(..., redshiftInterp=True)`, `order=3`). temet also looks up the table at n_H = 0.76 rho/m_p, where HaloSight uses each cell's own X_H. |
| Equivalent width, log ratio | 0.15 dex | Same as N, plus the oscillator-strength differences listed below. |
| Centroid offset per absorber | 3 km/s | Kinematics should be identical, so the limit is about one pixel (1.0 to 2.6 km/s for these lines). Absorbers are runs of pixels absorbing more than 2% in either spectrum, joined across gaps of up to 5 pixels. Only absorbers holding at least one pixel of SALSA equivalent width count. Each spectrum is placed on a velocity axis relative to SALSA's rest wavelength. |
| RMS of (1 - F) over absorbing pixels | 0.05 | F is the pixel-mean flux in both codes: SALSA's exp(-tau) on its instrument grid and HaloSight's `flux_true`. |

## Result

`cargo test -p cgs-core --test salsa_spectrum_compare -- --nocapture` printed:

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

All nine lines are within tolerance. HaloSight's columns are lower than SALSA's by 0.01 to
0.06 dex every time; we have not traced the cause. The largest centroid offset, 2.7 km/s for O VI
on 671057, is close to the limit.

### What the first run showed

- **The first centroid metric was wrong.** The first run used one flux-weighted centroid for the
  whole 35 cMpc sightline (about 3,500 km/s). With absorbers thousands of km/s apart, small EW
  differences between them shift that centroid by up to 23 km/s even when every absorber lines up.
  The per-absorber centroids in the table are the correct measure. The 3 km/s limit was not changed.
- **C IV rest wavelength.** SALSA (temet `spectra/util.py`) uses 1548.195 A. HaloSight uses Morton
  (2003) 1548.2040 A, and its line table notes that 1548.195 A is the older Morton (1991) value. The
  0.009 A difference is a 1.7 km/s velocity offset. That is why each code's spectrum is now placed on
  a velocity axis relative to its own rest wavelength.
- **Oscillator strengths.** SALSA uses f = 0.5909 for Mg II 2796 and 0.1908 for C IV 1548. HaloSight
  uses 0.6155 and 0.1899 (Morton 2003). This changes tau by +4.2% and -0.5%; the column N does not
  depend on f.
- **Abundances in the live ray caster.** The live ray caster (`raycast.rs`, `all_16_ion_densities`)
  scales solar abundance ratios by Z. It does not read the tracked `GFM_Metals`. On the same three
  sightlines this gives C IV columns 0.19 to 0.22 dex above SALSA, O VI 0.08 to 0.11 dex below, and
  Mg II within 0.03 dex. The test prints these numbers but does not assert them. Using `GFM_Metals`
  in the live ray caster, where the snapshot has it, is a separate change.

## Not covered

- **Star-forming gas.** Every chosen sightline avoids it. SALSA Sect. 2.1 describes splitting each star-forming cell into its cold and hot phases (Springel & Hernquist 2003). The public temet `numdens` path instead uses the cold-phase temperature (`calcGasMetalAbundances(sfGasTemp="cold")`, with `temp_sfcold` for b). HaloSight sets such cells to T = 10^3 K. Which treatment the published files use was not checked.
- The ray tracer itself: HaloSight's Voronoi traversal is not run on these sightlines.
- Other ions, redshifts, simulations and instruments (LSF and noise).
- Dust depletion: these SALSA spectra are not dust depleted.

## Reproduce

The fixture is `crates/cgs-core/tests/data/salsa_tng50_z0p1_fixture.json.gz` (337 KiB). It holds
SALSA optical depths, cell lists and raw snapshot fields for the three sightlines only; the data are
from the IllustrisTNG public release (Nelson et al. 2019, ComAC 6, 2) and SALSA. To rebuild it you
need a TNG API key and a local copy of the TNG50-1 snapshot 91 chunk files:

```bash
export TNG_API_KEY=...
python scripts/build_salsa_compare_fixture.py --snapdir /path/to/TNG50-1/output/snapdir_091
# re-run the sightline scan as well:
python scripts/build_salsa_compare_fixture.py --snapdir .../snapdir_091 --groupdir .../groups_091 --select
cargo test -p cgs-core --test salsa_spectrum_compare -- --nocapture
```

Before writing anything, the script checks that the chunk files match the header's particle
count, that the path lengths add up to the box length, and that every cell's generating point lies
within three cell radii of the ray.
