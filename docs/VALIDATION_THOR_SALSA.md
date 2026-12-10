# Validation against THOR and SALSA

This note says what HaloSight's absorption pipeline is checked against, how close it has to be,
and what is not checked yet. The tests live in
[`crates/cgs-core/tests/thor_salsa_validation.rs`](../crates/cgs-core/tests/thor_salsa_validation.rs)
and run in CI with the rest of the `cgs-core` suite.

## References

- **SALSA**: Nelson, Peroux, Richter et al. 2025, *The Synthetic Absorption Line Spectral Almanac*,
  [arXiv:2510.19904](https://arxiv.org/abs/2510.19904).
- **THOR**: Byrohl & Nelson 2025, *THOR: a GPU-accelerated and MPI-parallel radiative transfer code*,
  [arXiv:2507.11603](https://arxiv.org/abs/2507.11603).

## What "validated" means here

The tests compare HaloSight with closed-form solutions of the same equations SALSA and THOR solve
(Voronoi line-of-sight integration, the Voigt optical depth of SALSA Sect. 2.4, and the curve of
growth). They do **not** run the THOR or SALSA codes. The spectrum-by-spectrum comparison
against SALSA's published TNG50-1 spectra, on the same cells, is in
[VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md).

| Test | Reference solution | Tolerance |
| :--- | :--- | :--- |
| `test_icm_xray_and_cold_ism_line_list_completeness_and_literature_accuracy` | Rest wavelength, f and Gamma of the ICM X-ray lines in `LINE_ID_CATALOG` and `ION_SPECS`; cold-ISM lines also in `SALSA_LINES` and the linetools catalogue | 1e-3 A in wavelength, 0.1% in f (0.2% cold ISM), 1% in Gamma |
| `test_fexvii_atomic_data_nist_and_damping_consistency` | Fe XVII 15.01 pinned to NIST ASD; synthesis and fitter tables identical; Gamma = A_ul from f | exact values, 0.2% for Gamma vs A_ul(f) |
| `test_salsa_voronoi_los_column_density_analytic_uniform_and_piecewise` | Column density N = n_ion L for uniform CGM, ICM, IGM and ISM slabs, plus a two-zone ISM + CGM slab | 1e-6 in path length, 1e-4 in N |
| `test_salsa_voigt_optical_depth_profile_and_integral_conservation_all_regimes` | tau(v) = (sqrt(pi) e^2 / m_e c) N f lambda_0 H(a, u) / b, and the integral of tau over velocity | 1e-4 in tau(v), 0.5% in the integral, 1e-12 SIMD vs scalar |
| `test_salsa_curve_of_growth_three_regimes_analytic_benchmark` | Linear, flat and damping (square-root) curve of growth; Mg II and Na I D doublet ratios | 2% linear, 3% flat, 2.5% H I damped, 3% Fe XVII damped |
| `test_multiregime_demo_snapshots_end_to_end_raycast_and_spectra` | End-to-end ray cast and spectra on the `demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm` presets; dX additivity | physical bounds (finite, 0 to 1 flux, ion ordering per phase) |
| `test_scale_sightline_length_defaults` | Scale default sightline lengths (below) | exact |

## Atomic data

UV lines follow Morton (2003, ApJS 149, 205). O VII 21.60, O VIII 18.97 and Ne IX 13.45 follow
Verner, Verner & Ferland (1996, ADNDT 64, 1, Table 1).

Fe XVII 15.01 (the 3C line, 2p6 1S0 to 2p5 3d 1P1) uses the NIST Atomic Spectra Database values,
f = 2.31 and A_ki = 2.28e13 s^-1 (accuracy C+). The damping constant is Gamma = A_ki, the sum of
Einstein A coefficients from the upper level as in SALSA Sect. 2.4. The values considered were:

| Source | f | A or Gamma (s^-1) |
| :--- | :--- | :--- |
| NIST ASD (adopted) | 2.31 | 2.28e13 |
| EBIT measurement, Kuehn et al. 2022, PRL 129, 245001, Table I | 2.32 +/- 0.17 | (2.29 +/- 0.16)e13 (natural width 15.07 +/- 1.07 meV) |
| Verner, Verner & Ferland 1996, Table 1 (theory) | 2.95 | 2.91e13 |
| Previous HaloSight values (no source) | 2.49 | 2.70e13 |

The previous pair matched no source and was not self-consistent: Gamma = 6.670e15 (g_l / g_u) f /
lambda^2 gives 2.46e13 s^-1 for f = 2.49, not 2.70e13. The Verner et al. (1996) value is about 27%
above the measurement; the NIST values agree with both the measured f and the measured natural
width, so they are used. The rest wavelength stays
at 15.014 A.

## Scale default sightline lengths

`ScaleLinePreset::sightline_length_kpc(r_halo_kpc, box_size_kpc)` gives the default path for each
scale:

- **CGM**: 2 R_vir, from -R_vir to +R_vir through the halo.
- **ICM**: 2 R_200c (pass R_200c as `r_halo_kpc`).
- **Cold ISM** and **IGM / WHIM**: one crossing of the box. SALSA uses a fixed sightline length and
  sightlines that cross the simulation volume once (Nelson et al. 2025, Sects. 2.6 and 3).

Halo traverses are clamped to the box when the box size is finite and positive. The function
returns 0 when neither input is a usable length.

## Not covered yet

- No comparison with THOR output on the same cells. Published SALSA spectra: see [VALIDATION_SALSA_SPECTRA.md](VALIDATION_SALSA_SPECTRA.md) (three TNG50-1 sightlines, no star-forming gas).
- No test of the Fe XVII 15.26 A (3D) line; it is not in the line tables.

## Run it

```bash
cargo test -p cgs-core --test thor_salsa_validation
```
