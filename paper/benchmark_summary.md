# HaloSight Reproducible Verification Benchmark Summary

- **Software Version:** `0.8.2` (MIT License)
- **Git SHA:** `89b269c8a4aaf9d56d4b42e999213d30c51282b0`
- **Generated (UTC):** `2026-12-09T15:42:00Z`
- **Reproduction Command:** `python3 scripts/reproduce_paper_benchmarks.py`
- **Benchmarks Passed:** `10 / 10` (100%)
- **JOSS Citations Resolved:** `69 / 69` (0 unresolved)

| Verification Benchmark | `cgs-core` Module | Measured Metric | Acceptance Bound | Status |
| :--- | :--- | :--- | :--- | :---: |
| Bayesian Censored Likelihood & Goodman-Weare MCMC Recovery | `cgs_core::bayesian_absorber` | `0.001 dex, 0.018 dex` | `< 0.30 dex, finite 20-sigma tails` | PASS |
| RK4 Multi-Zone Chemical Evolution & Closed-Box Limit | `cgs_core::chem_evo` | `1.07e-15 / 1.62e-9` | `< 1e-11 / < 1e-3` | PASS |
| CLOUDY c17.03/FG11 16-Ion 4D LUT (+ c23.01/FG20) | `cgs_core::ionization` | `6720 evals, f_HI=1.000, f_OVI=0.221` | `0 <= f <= 1, f_HI > 0.5, f_OVI > 0.05` | PASS |
| Spherical Finite-Volume CR Pure-Diffusion Analytical Limit | `cgs_core::cosmic_rays` | `1.49e-14` | `< 1e-10` | PASS |
| FRB Macquart Relation <DM_cosmic(z=1)> & PDF Normalization | `cgs_core::frb_tomography` | `921.95 pc cm^-3 (err 2.16e-6)` | `[800, 960] pc cm^-3, < 1e-3` | PASS |
| Pure-Rust 1D Radix-2 FFT Parseval & Round-Trip Identity | `cgs_core::igm_eor` | `1.76e-16 / 8.16e-16` | `< 1e-12 / < 1e-12` | PASS |
| Lyman-alpha Resonant MCRT Dust-Free Conservation & Outflow | `cgs_core::lya_mcrt` | `1.000000 / 0.483` | `1.000000 exact / (0, 1)` | PASS |
| Planck 2018 Flat Lambda-CDM Distance & Lensing Kernel | `cgs_core::{igm_eor,lensing,regions}` | `3402.69 Mpc (err 2.75e-12)` | `3402.69 Mpc, < 1e-7` | PASS |
| 63-Bit Morton Brick Culling & KD-Tree Voronoi Raycast Speedup | `cgs_core::{io::brick_index,raycast}` | `98.4% culled / 16.6x speedup` | `> 95% culled, > 5x speedup, exact NN match` | PASS |
| FP64 Weideman Voigt & 4-Wide Batch Quadrature | `cgs_core::voigt` | `0.00e0 / 3.10e-8` | `< 1e-12 / < 1e-6` | PASS |
