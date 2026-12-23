# Sightline estimators

How HaloSight turns gas elements into the path elements of a sightline, which estimator applies to which data, and what the choice costs.
Code: `crates/cgs-core/src/kernel_ray.rs` (kernel integral) and `raycast.rs` (cells). Every response, export and survey table names the estimator it used.

## Which data uses which

| Gas elements | Default | Decided from |
|---|---|---|
| Particles with a smoothing kernel: SPH (Gadget, SWIFT, EAGLE, Tipsy) and meshless finite mass or volume (GIZMO: FIRE-2, SIMBA, STARFORGE) | kernel integral | a kernel record |
| Moving-mesh cells (AREPO: TNG, Illustris, Auriga, DREAMS) and grid or AMR cells | nearest cell | no kernel record |
| Particles whose support radius is not known | nearest cell, with the reason in the reply | a record with `radius: unknown` |

The kernel record (`GasKernel`) holds the code, the kernel, the meaning of the stored radius, the neighbour number and the source. It is written down, never inferred from the cell values:

- **Native snapshots**: the reader (`scripts/hdf5_mmap_bridge.py`) writes it when the file identifies a particle code and holds a smoothing length. A file that is not identified gets none.
- **Hosted bundles**: `gas_kernel` of the dataset in `data/dataset_registry.json`. The simulation-format number inside a bundle is not enough: some hosted SPH suites carry the AREPO number.
- **CGS1 files** written by the reader or by `cgs` carry the record as a trailer (flag bit 14). A downloaded hosted bundle opened as a local file has no record and uses the nearest cell.

## Kernel integral

A particle with hydrogen density `n_i`, volume `V_i` and support radius `H_i`, at impact parameter `b_i` from the ray, contributes the column

    N_i = n_i V_i F(b_i / H_i) / H_i^2,      F(q) = integral of W(sqrt(q^2 + z^2)) dz over the chord,

where `W` is the simulation's own 3-D kernel for unit support radius. Since `n_i V_i = m_i X_i / m_p`, this is the particle's hydrogen mass times the line integral of its kernel; an ion column has `n_ion,i` in place of `n_i`. This is the SPH line integral of Price (2007, PASA 24, 159) and the one yt uses for SPH rays, which Trident builds on (Hummels et al. 2017, ApJ 847, 59).

- The path element is `dl_i = V_i F / H_i^2` at the point of closest approach. Density, temperature, metallicity and velocity are the particle's own, so each particle enters the optical depth as one Voigt component. The elements overlap and do not tile the ray.
- `F` is tabulated at 4096 impact parameters by Gauss-Legendre quadrature and interpolated linearly (error below 1e-6 of the unit-support kernel). It equals the closed form the 2D maps use.
- A ray that starts or ends inside a kernel takes only the part of the chord it covers.
- In a periodic box the images across the faces contribute.
- `covered_path_kpc` is the length of the ray inside at least one kernel.
- The particles are found with a tree over their support spheres. It is a filter: the crossing test is done in double precision, and the result equals a direct sum over all particles (tested).

### Kernel and support radius by code

| Code | Kernel | Support radius `H` | Source |
|---|---|---|---|
| GIZMO, native | `Kernel_Function_ID` of the header, else cubic spline | `SmoothingLength` | GIZMO `src/mesh/kernel.h` (3 is the default) |
| SIMBA, native | cubic spline | `SmoothingLength` | Dave et al. (2016), Section 2.1 |
| SWIFT | `HydroScheme` `Kernel function` | `SmoothingLengths` times `Kernel gamma` | SWIFT `kernel_hydro.h` |
| Gadget | cubic spline, or the Wendland kernel named in `Config` | `SmoothingLength` | Springel (2005) |
| EAGLE | Wendland C2 | `SmoothingLength` | Schaye et al. (2015), Appendix A |
| Tipsy (Gasoline, ChaNGa) | cubic spline | distance to neighbour 32, computed by yt: the file holds none | not the simulation's own radius |
| Hosted FIRE-2 galaxies | cubic spline | from the cell volume, `N_ngb` = 32 | measured, below |
| Hosted FIRE-2 and STARFORGE patches | cubic spline | stored | measured, below |
| Hosted SIMBA | cubic spline | from the cell volume, `N_ngb` = 64 | cited, not measured on a raw snapshot |
| Hosted CAMELS-CROCODILE | Wendland C4 | from the cell volume, `N_ngb` = 120 | Oku and Nagamine (2024), not measured |
| Hosted CAMELS-Astrid, CAMELS-Swift-EAGLE | - | unknown | nearest cell |

Many hosted bundles store `hsml = 2 (3 V / 4 pi)^(1/3)`, a volume-equivalent size. For those `V = (4 pi / 3)(hsml / 2)^3` exactly and `H = (hsml / 2) N_ngb^(1/3)` from the code's own neighbour definition `(4 pi / 3) H^3 = N_ngb V`.
In 14 raw GIZMO snapshots the median of `(4 pi / 3) H^3 rho / m` is 32.0 to 32.05. For FIRE-2 the 1st and 99th percentiles are 31.5 and 32.5 (0.5 percent in `H`); for STARFORGE 31.95 and 32.07 in five of eight snapshots, with a tail up to 39 in the others (`benchmarks/results/sightline_estimator_radius.json`).

`V` needs the hydrogen fraction when only `n_H` is stored. A recorded per-cell value is used; without one, a recorded neighbour number gives `V` from `H`, never above the volume that the primordial fraction 0.76 gives (this catches the few particles whose `H` sits at a floor); otherwise 0.76 is assumed.

A load that keeps one particle in `k` multiplies the masses by `k`. `H` then grows by `k^(1/3)`, so the kernel still holds the code's number of loaded neighbours.

## Why the weights are not normalised

At a point of the ray the kernel weights `V_j W_j` sum to 1 only on average. Dividing by that sum (Shepard 1968) makes the density at each point a weighted mean, which is closer to what MFM solves: its effective volumes partition space (Hopkins 2015, MNRAS 450, 53, Section 2). The kernel integral with fixed volumes is therefore an approximation for MFM as it is for SPH.

The default is the unnormalised sum because it conserves mass: the mean column over the sky times the area is the gas mass, for any arrangement of particles, and it is what the 2D column maps deposit, so a ray and a map pixel agree. The normalised form does neither. The measured difference is in the results below.

## Nearest cell

At each point the nearest gas element owns the ray, and the path is cut at the bisector planes (Nelson et al. 2025, arXiv:2510.19904, Appendix A). For moving-mesh codes this is the simulation's own volume partition. For particles it is not: the nearest particle is by construction a dense one near a clump, so clustered gas reads high. It stays available for any data as `estimator: nearest_cell`, unchanged to the last bit.

## How to choose

| Where | How |
|---|---|
| HTTP | `estimator`: `auto` (default), `kernel`, `nearest_cell` on `/api/ray/cast`, `/api/raycast`, `/api/raycast/compound`, `/api/spectrum`, `/api/hosted/raycast`, `/api/simulation/cast-survey`, `/api/survey/absorber-catalog` |
| CLI | `cgs raycast --estimator`, `cgs raycast hosted --estimator`, `cgs survey --estimator` |
| Survey spec | `model.estimator` |
| Python | `cast_ray(estimator=...)`, `raycast_two_point`, `hosted_raycast` |
| App | Spectra, instrument menu, Sightline Ray |

`kernel` on data without a usable record is an error (HTTP 422) that says what is missing. `ray.step_kpc` samples the nearest cell at a fixed step and cannot be combined with `kernel`.
The reply has `estimator: { id, reason, gas_kernel }`, with `id` `kernel_integral`, `nearest_cell` or `nearest_cell_fixed_step`.

## Results

RESULTS

## Limits

- SPICE absorbers are found from path elements ordered by closest approach. Kernels overlap, so neighbours in that order can have different velocities, and `s_start` and `s_end` are positions of closest approach widened by half an element. The same holds for SALSA on yt SPH rays.
- `los_profile` shows each particle's own density at its closest approach, not the smoothed density.
- The 2D maps assume a hydrogen fraction of 0.76 for every cell volume. Where a snapshot records another value, `N_H` maps differ from rays by the factor `X_H / 0.76`.
- At the edge of a cut-out, kernels of particles outside it are missing.
- Hosted SIMBA and CAMELS-CROCODILE neighbour numbers are cited, not measured.
