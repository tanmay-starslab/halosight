# Cosmic Gas Studio Reproducible Verification Benchmark Summary

- **Software Version:** `0.6.0` (MIT License)
- **Generated (UTC):** `2026-11-27T08:25:47Z`
- **Reproduction Command:** `python3 scripts/reproduce_paper_benchmarks.py`
- **Benchmarks Passed:** `10 / 10` (100%)
- **JOSS Citations Resolved:** `54 / 54` (0 unresolved)

| Verification Benchmark | `cgs-core` Module | Measured Metric | Acceptance Bound | Status |
| :--- | :--- | :--- | :--- | :---: |
| Bayesian Censored Likelihood & Goodman-Weare MCMC Recovery | `cgs_core::bayesian_absorber` | `0.002 dex, 0.005 dex` | `< 0.30 dex, finite 20-sigma tails` | PASS |
| RK4 Multi-Zone Chemical Evolution & Closed-Box Limit | `cgs_core::chem_evo` | `1.02e-15 / 1.62e-9` | `< 1e-11 / < 1e-3` | PASS |
| CLOUDY c17.03/FG11 16-Ion 4D LUT (+ approximate FG20) | `cgs_core::ionization` | `6720 evals, f_HI=1.000, f_OVI=0.221` | `0 <= f <= 1, f_HI > 0.5, f_OVI > 0.05` | PASS |
| Spherical Finite-Volume CR Pure-Diffusion Analytical Limit | `cgs_core::cosmic_rays` | `8.07e-15` | `< 1e-10` | PASS |
| FRB Macquart Relation <DM_cosmic(z=1)> & PDF Normalization | `cgs_core::frb_tomography` | `922.67 pc cm^-3 (err 2.16e-6)` | `[800, 960] pc cm^-3, < 1e-3` | PASS |
| Pure-Rust 1D Radix-2 FFT Parseval & Round-Trip Identity | `cgs_core::igm_eor` | `1.25e-14 / 4.64e-14` | `< 1e-12 / < 1e-12` | PASS |
| Lyman-alpha Resonant MCRT Dust-Free Conservation & Outflow | `cgs_core::lya_mcrt` | `1.000000 / 0.474` | `1.000000 exact / (0, 1)` | PASS |
| Planck 2018 Flat Lambda-CDM Distance & Lensing Kernel | `cgs_core::{igm_eor,lensing,regions}` | `3402.69 Mpc (err 2.75e-12)` | `3402.69 Mpc, < 1e-7` | PASS |
| 63-Bit Morton Brick Culling & KD-Tree Voronoi Raycast Speedup | `cgs_core::{io::brick_index,raycast}` | `98.4% culled / 25.3x speedup` | `> 95% culled, > 5x speedup, exact NN match` | PASS |
| FP64 Weideman Voigt & 4-Wide Batch Quadrature | `cgs_core::voigt` | `9.99e-16 / 3.10e-8` | `< 1e-12 / < 1e-6` | PASS |
