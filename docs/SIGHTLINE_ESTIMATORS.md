# Sightline estimators

How HaloSight turns gas elements into the path elements of a sightline, which estimator applies to which data, and what the choice costs.
Code: `crates/cgs-core/src/kernel_ray.rs` (kernel integral, grid cells) and `raycast.rs` (nearest cell). Every response, export and survey table names the estimator it used, and those of spectra the turbulent broadening too ([LINE_WIDTHS.md](LINE_WIDTHS.md)).

## Which data uses which

| Gas elements | Default | Decided from |
|---|---|---|
| Particles with a smoothing kernel: SPH (Gadget, SWIFT, EAGLE, Tipsy) and meshless finite mass or volume (GIZMO: FIRE-2, SIMBA, STARFORGE) | kernel integral | a kernel record |
| Cubic cells of a uniform or adaptive grid (RAMSES, Enzo, FLASH, Athena++; hosted SILCC, TIGRESS) | grid cell intersection | a record with `kernel: cube` |
| Moving-mesh cells (AREPO: TNG, Illustris, Auriga, DREAMS) | nearest cell | no record |
| Grid cells that are not known cubes, or of which only one in `k` was loaded | nearest cell, with the reason in the reply | a `cube` record with `radius: unknown` or a sampling factor |
| Particles whose support radius is not known | nearest cell, with the reason in the reply | a record with `radius: unknown` |

The kernel record (`GasKernel`) holds the code, the kernel, the meaning of the stored radius, the neighbour number and the source. It is written down, never inferred from the cell values:

- **Native snapshots**: the reader (`scripts/hdf5_mmap_bridge.py`) writes it when the file identifies a particle code and holds a smoothing length. A file that is not identified gets none. Grids read through yt get a `cube` record with the origin and cell size of the root grid.
- **Hosted bundles**: `gas_kernel` of the dataset in `data/dataset_registry.json`, or of the object in its `object_overrides`. The simulation-format number inside a bundle is not enough: some hosted SPH suites carry the AREPO number.
- **CGS1 files** written by the reader or by `cgs` carry the record as a trailer (flag bit 14). A downloaded hosted bundle opened as a local file has no record and uses the nearest cell.

## Grid cells

Each cell the ray crosses contributes the chord through its own box, `dl = s_out - s_in`, from the intersection with its six faces in double precision. Until 0.9.4 grids used the nearest cell centre, which is the wrong cell beside a coarser neighbour: the plane halfway between two centres is not their common face when the cells differ in size.

- **Which box.** The stored size is the cell side (`radius: cell_side`, hosted bundles) or the diameter of the sphere of the cell's volume (`cell_sphere`, native files; side = diameter times `(pi/6)^(1/3)`). It is never derived from mass and density.
- **Where.** Positions are stored as f32, too coarse for the faces of a small cell far from the origin. The record's `lattice` (origin, and a length that is a whole number of sides of every cell) gives each cell back its exact faces. A cell more than 0.1 percent of its side off that lattice keeps its stored centre and side.
- **Faces, edges, corners.** A cell owns its lower faces and not its upper ones, so a ray along a face or an edge has one owner and no length counts twice.
- **Gaps** (outside a cut-out, or a missing cell) carry no gas and shorten `covered_path_kpc`. The nearest-cell rule fills them from the neighbours.
- **Overlaps.** Where recorded boxes overlap, the smaller cell owns the path.
- **Periodic boxes** wrap; a cell cut by the box face is found from both sides.
- **Not a cube.** If the three sides of a cell differ, if cell sizes are not whole fractions of the root cell, or if cells fall below the 0.001 kpc floor of the stored size, the record says so and the ray uses the nearest cell with that reason. Of the hosted grids these are `silcc_s100_swrc_s2000`, whose cells are 0.03 percent shorter in z, and the five The Well objects, whose stored centres are 1/63 of the box apart while the stored side is 1/64 of it. Both are uniform, where the nearest centre is the right cell.
- The cells are found with the tree of the kernel integral, over the spheres around the boxes. `estimator: nearest_cell` still gives the former path, except for the very short crossings described under "Nearest cell".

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
| GIZMO, native | `Kernel_Function_ID` of the header; without it cubic spline is assumed and the record says so | `SmoothingLength` | GIZMO `src/mesh/kernel.h` (3 is the default) |
| SIMBA, native | cubic spline | `SmoothingLength` | Dave et al. (2016), Section 2.1 |
| SWIFT | `HydroScheme` `Kernel function` | `SmoothingLengths` times `Kernel gamma` | SWIFT `kernel_hydro.h` |
| Gadget | cubic spline (assumed), or the Wendland kernel named in `Config` | `SmoothingLength` | Springel (2005) |
| EAGLE | Wendland C2 | `SmoothingLength` | Schaye et al. (2015), Appendix A |
| Gadget-3 with the EAGLE element tables but no EAGLE mark (OWLS) | cubic spline (assumed) | `SmoothingLength` | Springel (2005); measured, below |
| Tipsy (Gasoline, ChaNGa) | cubic spline | distance to neighbour 32, computed by yt: the file holds none | not the simulation's own radius |
| Hosted FIRE-2 galaxies | cubic spline | from the cell volume, `N_ngb` = 32 | measured, below |
| Hosted FIRE-2 and STARFORGE patches | cubic spline | stored | measured, below |
| Hosted SIMBA | cubic spline | from the cell volume, `N_ngb` = 64 | Dave et al. (2016); measured, below |
| Hosted CAMELS-CROCODILE | Wendland C4 | from the cell volume, `N_ngb` = 120 | Oku and Nagamine (2024); measured, below |
| Hosted CAMELS-Astrid | quintic spline | from the cell volume, `N_ngb` = 113.1 | Bird et al. (2022), MP-Gadget default; measured, below |
| Hosted CAMELS-Swift-EAGLE | Wendland C2 | from the cell volume, `N_ngb` = 57.27 | SWIFT with eta = 1.2348; measured, below |

Many hosted bundles store `hsml = 2 (3 V / 4 pi)^(1/3)`, a volume-equivalent size. For those `V = (4 pi / 3)(hsml / 2)^3` exactly and `H = (hsml / 2) N_ngb^(1/3)` from the code's own neighbour definition `(4 pi / 3) H^3 = N_ngb V`.
In 14 raw GIZMO snapshots the median of `(4 pi / 3) H^3 rho / m` is 32.0 to 32.05. For FIRE-2 the 1st and 99th percentiles are 31.5 and 32.5 (0.5 percent in `H`); for STARFORGE 31.95 and 32.07 in five of eight snapshots, with a tail up to 39 in the others (`benchmarks/results/sightline_estimator_radius.json`).

`V` needs the hydrogen fraction when only `n_H` is stored. A recorded per-cell value is used; without one, a recorded neighbour number gives `V` from `H`, never above the volume that the primordial fraction 0.76 gives (this catches the few particles whose `H` sits at a floor); otherwise 0.76 is assumed.

A load that keeps one particle in `k` multiplies the masses by `k`. `H` then grows by `k^(1/3)`, so the kernel still holds the code's number of loaded neighbours.

## Why the weights are not normalised

At a point of the ray the kernel weights `V_j W_j` sum to 1 only on average. Dividing by that sum (Shepard 1968) makes the density at each point a weighted mean, which is closer to what MFM solves: its effective volumes partition space (Hopkins 2015, MNRAS 450, 53, Section 2). The kernel integral with fixed volumes is therefore an approximation for MFM as it is for SPH.

The default is the unnormalised sum because it conserves mass: the mean column over the sky times the area is the gas mass, for any arrangement of particles, and it is what the 2D column maps deposit, so a ray and a map pixel agree when both use the same support radius (see Against the 2D maps). The normalised form does neither. On the FIRE-2 patches it raises the median column by 14 to 72 percent, on the STARFORGE clouds by 1 to 3 percent.

## Nearest cell

At each point the nearest gas element owns the ray, and the path is cut at the bisector planes (Nelson et al. 2025, arXiv:2510.19904, Appendix A). For moving-mesh codes this is the simulation's own volume partition. On a grid it is that only where neighbours have the same size. For particles it is not: the nearest particle is by construction a dense one near a clump, so clustered gas reads high. It stays available for any data as `estimator: nearest_cell`.

**Very short crossings.** Cells are looked up at f32 positions, so a crossing about as short as their rounding can be missed. Where a ray only grazes a cell, a longer piece can be missed, because the cell is then hardly nearer than its neighbours: the longest one measured is 7e-6 of the distance from the coordinate origin (0.94 pc in a TNG50 halo). This is no strict limit. The path of a missed cell goes to its neighbours, so the length of the ray stays right. Up to 0.9.5 about 20 times as many cells were missed, because a cell could lie between the lookups on the two sides of a face. In about as many other rays all cells were found, but a face was up to 1e-6 of that distance out of place. Both versions against an f64 walk over the same cells, random rays:

| Object (impact radius) | crossings | missed up to 0.9.5 | longest | missed now | longest |
|---|---|---|---|---|---|
| TNG50-1 452978 (200 kpc) | 4,306,375 | 138 | 0.97 pc | 7 | 0.043 pc |
| TNG50-1 452978 (10 kpc) | 1,325,490 | 21 | 0.015 pc | 2 | 0.0011 pc |
| TNG-Cluster 6748564 (200 kpc) | 5,387,710 | 213 | 0.51 pc | 15 | 0.091 pc |
| TNG-Cluster 6748564 (30 kpc) | 1,329,582 | 10 | 0.025 pc | 0 | |
| Molecular cloud `bundle_dhandha_s57_s1000` (0.8 pc) | 1,676,110 | 34 | 1.0e-6 pc | 2 | 1.3e-7 pc |
| CAMELS 37 Mpc octant (9 Mpc) | 1,079,361 | 56 | 23 pc | 1 | 1.3 pc |

No missed crossing of these rays was longer than 0.0004 of the cell's stored size. The old rule changed total H by less than 1e-5 dex on any of them. For 20,000 rays of the first row it changed H I by at most 0.0002 dex, and one weak ion column (2e11 cm^-2) by 0.006 dex.

A second set of 260,000 other rays through four of these objects (54.8 million crossings) gave 1,906 missed up to 0.9.5 and 105 now. A few of these are longer than in the table: up to 0.94 pc in the TNG50 halo, 38 pc in the CAMELS octant, and 0.0011 of the cell's stored size. The old rule changed total H by at most 4e-5 dex. A short crossing of a cell with much H I can matter more for one ion: on one CAMELS ray H I was 0.033 dex too low up to 0.9.5.

## How to choose

| Where | How |
|---|---|
| HTTP | `estimator`: `auto` (default), `kernel`, `nearest_cell` on `/api/ray/cast`, `/api/raycast`, `/api/raycast/compound`, `/api/spectrum`, `/api/hosted/raycast`, `/api/simulation/cast-survey`, `/api/survey/absorber-catalog` |
| CLI | `cgs raycast --estimator`, `cgs raycast hosted --estimator`, `cgs survey --estimator` |
| Survey spec | `model.estimator` |
| Python | `cast_ray(estimator=...)`, `raycast_two_point`, `hosted_raycast` |
| App | Spectra, instrument menu, Sightline Ray |

`kernel` on data without a usable record is an error (HTTP 422) that says what is missing. `ray.step_kpc` samples the nearest cell at a fixed step and cannot be combined with `kernel`.
The reply has `estimator: { id, reason, gas_kernel }`, with `id` `kernel_integral`, `grid_cell_intersection`, `nearest_cell` or `nearest_cell_fixed_step`.

## Results

Files: `benchmarks/results/sightline_estimator_*.json`. Scripts: `scripts/validate_sightline_estimator.py` and `crates/cgs-core/tests/ray_estimator_real.rs`. The reference is a separate numpy sum over the same particles. Ranges are the 16th to 84th percentile.

The 25 rays per object form a 5 by 5 grid from face to face of the patch. They are not the rays the ingest lanes used, so the nearest-cell medians differ from the ones in their reports.

### Columns against an independent kernel integral, 25 rays per object

`N_H` divided by the reference. "Normalised" is the Shepard form, computed for comparison only.

| Object | kernel (new) | nearest cell (old) | normalised |
|---|---|---|---|
| `fire2_m11b_centre` | 0.999 (0.996 to 1.001, extremes) | 1.29 (1.17 to 1.45) | 1.18 (1.06 to 1.26) |
| `fire2_m12f_solar_circle` | 1.003 (0.984 to 1.021, extremes) | 2.17 (1.80 to 2.49) | 1.60 (1.34 to 1.82) |
| `fire2_m12i_centre` | 0.991 (0.957 to 1.027, extremes) | 2.62 (1.95 to 3.89) | 1.72 (1.52 to 1.86) |
| `fire2_m12i_cr_solar_circle` | 1.000 (0.989 to 1.015, extremes) | 1.37 (1.24 to 2.03) | 1.14 (1.09 to 1.47) |
| `fire2_m12i_mhd_solar_circle` | 1.005 (0.996 to 1.040, extremes) | 2.24 (1.76 to 2.72) | 1.61 (1.38 to 1.89) |
| `fire2_m12i_solar_circle` | 1.001 (0.980 to 1.019, extremes) | 2.16 (1.97 to 2.84) | 1.59 (1.47 to 1.69) |
| `fire2_m12m_solar_circle` | 1.003 (0.975 to 1.017, extremes) | 2.00 (1.59 to 2.40) | 1.50 (1.37 to 1.69) |
| `starforge_collision_m2e4_r10_s0221` | 1.000 (1.000 to 1.003, extremes) | 1.06 (1.01 to 1.09) | 1.01 (1.01 to 1.04) |
| `starforge_m2e3_r3_s2060` | 1.000 (1.000 to 1.003, extremes) | 1.06 (1.01 to 1.23) | 1.03 (1.01 to 1.08) |
| `starforge_m2e4_r10_s0600` | 1.000 (1.000 to 1.000, extremes) | 1.01 (1.01 to 1.08) | 1.01 (1.01 to 1.04) |
| `starforge_m2e4_r10_s2570` | 1.000 (1.000 to 1.006, extremes) | 1.04 (1.01 to 1.11) | 1.02 (1.01 to 1.07) |
| `starforge_m2e4_r10_s4570` | 1.000 (1.000 to 1.001, extremes) | 1.06 (1.02 to 1.14) | 1.02 (1.01 to 1.05) |
| `starforge_m2e4_r10_z0p01_s1580` | 1.000 (1.000 to 1.000, extremes) | 1.04 (1.01 to 1.10) | 1.02 (1.01 to 1.04) |
| `starforge_m2e4_r1_isrf1e4_s1200` | 1.000 (1.000 to 1.009, extremes) | 1.04 (1.01 to 1.14) | 1.02 (1.01 to 1.06) |
| `cgm-m11i` | 1.000 (1.000 to 1.000, extremes) | 1.08 (1.04 to 1.12) | - |
| `cgm-m11e` | 1.000 (1.000 to 1.000, extremes) | 1.03 (1.02 to 1.04) | - |
| `cgm-simba100_g723` | 1.000 (1.000 to 1.000, extremes) | 1.21 (1.09 to 1.47) | - |
| `cgm-camels_simba_mw30` | 1.000 (1.000 to 1.000, extremes) | 1.90 (1.33 to 4.68) | - |

The last four rows test the integration, not the radius: the reference takes `H` from the same neighbour number as the server. What the radius rests on is measured separately, below.

The spread of the kernel column on the FIRE-2 patches (up to 4 percent) comes from the reference: it takes one mass-weighted hydrogen fraction for the whole patch, the server takes each particle's volume from its radius.

### Support radius of the bundles without one

Two things must hold for `H = (hsml / 2) N_ngb^(1/3)`.
- The stored size is twice the volume-equivalent radius. `(4 pi / 3)(hsml / 2)^3 n_H m_p / (X_H m)` is 1 to six digits in all 141 hosted objects with such a record (23 FIRE-2, 110 SIMBA of which 10 are packs, 4 CAMELS-SIMBA, 4 CAMELS-CROCODILE), on about 24,000 cells each.
- The code keeps `N_ngb`. This is measured for GIZMO at 32 in the 14 raw snapshots. For the other suites the densities give it, next section.

### The kernel itself, from the densities

A code computes each density from its own kernel, `rho_i = sum_j m_j W(r_ij, H_i)` (SPH) or `m_i sum_j W(r_ij, H_i)` (MFM). Only the right kernel with the right `H` gives the stored density back, so this measures both without the paper.
`scripts/validate_sightline_estimator.py density` does it with 500 particles per object, six kernels and, where `H` is not stored, nine neighbour numbers. Median deviation from the stored density:

| Object | recorded kernel, `N_ngb` | deviation | best of all tried | deviation |
|---|---|---|---|---|
| `cgm-m11i` | cubic spline, 32 | 0.04 percent | same | 0.04 percent |
| `cgm-simba25_g6` | cubic spline, 64 | 0.06 percent | same | 0.06 percent |
| `cgm-simba100_g723` | cubic spline, 64 | 0.05 percent | same | 0.05 percent |
| `cgm-camels_simba_mw30` | cubic spline, 64 | 0.11 percent | same | 0.11 percent |
| `cgm-camels_crocodile_mw29` | Wendland C4, 120 | 0.04 percent | same | 0.04 percent |
| `cgm-camels_astrid_mw26` | quintic spline, 113.1 | 0.32 percent | same | 0.32 percent |
| `cgm-camels_astrid_mw63` | quintic spline, 113.1 | 0.60 percent | Wendland C6, 150 | 0.45 percent |
| `cgm-camels_astrid_mw46` | quintic spline, 113.1 | 0.25 percent | same | 0.25 percent |
| `cgm-camels_astrid_mw35` | quintic spline, 113.1 | 0.53 percent | cubic spline, 57.27 | 0.51 percent |
| `cgm-camels_eagle_mw27` | Wendland C2, 57.27 | 0.05 percent | same | 0.05 percent |
| `cgm-camels_eagle_mw67` | Wendland C2, 57.27 | 0.05 percent | same | 0.05 percent |
| `cgm-camels_eagle_mw56` | Wendland C2, 57.27 | 0.05 percent | same | 0.05 percent |
| `cgm-camels_eagle_mw35` | Wendland C2, 57.27 | 0.07 percent | same | 0.07 percent |
| `ism-fire2_m12i_centre` | cubic spline | 3.56 percent | same | 3.56 percent |
| `ism-starforge_m2e4_r10_s0600` | cubic spline | 0.00 percent | same | 0.00 percent |
| `ism-wibking_mhd570_solar_circle` | cubic spline | 0.20 percent | same | 0.20 percent |
| `ism-wibking_hydro1000_solar_circle` | cubic spline | 0.29 percent | same | 0.29 percent |
| `ism-cosmicgrain_cg10_z0` | cubic spline | 0.25 percent | same | 0.25 percent |
| `snapshot_600.hdf5` | cubic spline | 0.01 percent | same | 0.01 percent |
| `gizmo_mhd_mwdisk.hdf5` | cubic spline | 0.00 percent | same | 0.00 percent |
| `snap_N64L16_127.hdf5` | cubic spline | 0.01 percent | same | 0.01 percent |
| `snapshot_200.hdf5` | cubic spline | 3.65 percent | quintic spline | 0.00 percent |
| `eagle_0005.hdf5` | cubic spline | 0.03 percent | same | 0.03 percent |
| `snap_033.0.hdf5` | cubic spline | 0.04 percent | same | 0.04 percent |

The deviation is the median distance from the median ratio: a constant factor is the hydrogen fraction the bundle does not store (the FIRE-2 and STARFORGE patches), not a kernel. A row without a neighbour number has a stored `H`.
The densities single out one kernel everywhere except CAMELS-Astrid, where two other choices fit two of the four objects as well (scatter 0.45 against 0.60, and 0.51 against 0.53 percent). There the paper names the kernel and the densities confirm the radius.
`GadgetDiskGalaxy` was run with a quintic spline its file does not mention, see Limits.

### Against yt 4.4.1, 15 rays per snapshot

Difference in dex. The same particles are found on every ray.

| Snapshot | particles | kernel minus yt's kernel table, largest | kernel minus yt's own ray, largest | nearest cell minus yt's table, median (largest) |
|---|---|---|---|---|
| snapshot_600.hdf5 | 753,678 | 8.8e-06 | 7.6e-06 | +0.017 (0.07) |
| gizmo_mhd_mwdisk.hdf5 | 409,013 | 9.2e-06 | 8.5e-06 | +0.255 (0.49) |
| snap_N64L16_127.hdf5 | 232,474 | 1.1e-03 | 7.3e-06 | +0.228 (2.58) |
| snapshot_200.hdf5 | 4,334,546 | 8.9e-06 | 7.6e-06 | +0.098 (0.15) |
| eagle_0005.hdf5 | 800,648 | 9.0e-06 | 3.7e-02 | +0.057 (0.19) |
| galaxy.00300 | 76,962 | 1.0e-05 | 9.0e-06 | +0.580 (1.10) |

Two larger values have a cause. `snap_N64L16_127` is periodic and this comparison has no images. `eagle_0005` is SWIFT: yt reads its smoothing length (a full width at half maximum) as the support radius, which is 1.83 times too small.

### Against the 2D maps

Maps of particle data take kernel, support radius and volume from the same record, so a small pixel holds the column of
the ray through its centre. 10 pc pixels, 25 rays per object that run past every kernel of the bundle
(`benchmarks/results/map_pixel_minus_ray.json`):

| Object | map minus ray, default | map minus ray at two cell radii, the default before 2026-12-23 |
|---|---|---|
| `cgm-m11i` | median +0.0000 dex, largest 0.0000 | median -0.0012 dex, largest 0.0138 |
| `cgm-m11e` | median +0.0000 dex, largest 0.0000 | median +0.0025 dex, largest 0.0229 |
| `cgm-simba25_g6` | median -0.0000 dex, largest 0.0003 | median -0.0033 dex, largest 0.1251 |
| `cgm-simba100_g723` | median +0.0000 dex, largest 0.0009 | median -0.0038 dex, largest 0.3416 |
| `cgm-camels_simba_mw30` | median +0.0001 dex, largest 0.0015 | median -0.0192 dex, largest 0.1753 |
| `cgm-camels_crocodile_mw29` | median -0.0000 dex, largest 0.0001 | median -0.0076 dex, largest 0.1384 |
| `cgm-camels_astrid_mw26` | median -0.0000 dex, largest 0.0001 | median +0.0032 dex, largest 0.0772 |
| `cgm-camels_eagle_mw27` | median -0.0000 dex, largest 0.0003 | median -0.0136 dex, largest 0.1695 |

A ray that ends at the outermost particle leaves some kernels early, and the map counts them whole: on
`cgm-camels_simba_mw30` that alone gives up to 0.013 dex. In three native snapshots with a stored radius the
exact-cubic map at 10 pc equals the ray to 1.2e-5 dex on 15 rays. A pixel is a mean over its area: at 1 kpc pixels the
difference reaches 0.14 dex.

What this changed in the default maps, 256 by 256 pixels over two virial radii, along z
(`benchmarks/results/map_change_kernel_and_hydrogen.json`, from `validate_sightline_estimator.py mapchange`):

| Data | `N_H` per pixel, median change | 99th percentile | total `N_H` | total H I |
|---|---|---|---|---|
| `cgm-m11i` | 0.0092 dex | 0.0339 dex | x0.9699 | x0.9596 |
| `cgm-m11e` | 0.0081 dex | 0.0281 dex | x0.9756 | x0.9638 |
| `cgm-simba25_g6` | 0.0215 dex | 1.4953 dex | x0.9593 | x0.8954 |
| `cgm-simba100_g723` | 0.0290 dex | 0.1352 dex | x0.9357 | x0.9006 |
| `cgm-camels_simba_mw30` | 0.0563 dex | 0.2638 dex | x0.9103 | x0.8867 |
| `cgm-camels_crocodile_mw29` | 0.0189 dex | 0.0766 dex | x0.9945 | x0.9385 |
| `cgm-camels_astrid_mw26` | 0.0236 dex | 0.1050 dex | x0.9985 | x1.0000 |
| `cgm-camels_eagle_mw27` | 0.0239 dex | 0.1371 dex | x0.9780 | x0.9230 |
| `ism-fire2_m12i_solar_circle` | 0.0454 dex | 0.0634 dex | x0.8945 | x0.8943 |
| `ism-starforge_m2e4_r10_s0600` | 0.0262 dex | 0.0262 dex | x0.9416 | x0.9415 |
| `cgm-488530` | 0.0065 dex | 0.0136 dex | x0.9759 | x0.9686 |
| `cgm-tng100_sub363736` | 0.0038 dex | 0.0195 dex | x0.9903 | x0.9808 |
| `cgm-tng300_sub1338052` | 0.0022 dex | 0.0182 dex | x0.9833 | x0.9682 |
| `cgm-illustris1_sub330938` | 0.0059 dex | 0.0307 dex | x0.9449 | x0.9422 |
| `cgm-camels_tng_mw25` | 0.0020 dex | 0.0058 dex | x0.9934 | x0.9893 |
| `cgm-agora_arepo_mw` | 0.0013 dex | 0.0037 dex | x0.9950 | x0.9885 |
| `cgm-Au3` | 0.0067 dex | 0.0376 dex | x0.9480 | x0.9241 |
| `cgm-camels_gz28_0` | 0.0077 dex | 0.0562 dex | x0.9771 | x0.9535 |
| `ism-tigress_r8_4pc_s0240_midplane` | 0.0000 dex | 0.0000 dex | x1.0000 | x1.0000 |
| `ism-silcc_s10_ks_rand_s0500` | 0.0000 dex | 0.0000 dex | x1.0000 | x1.0000 |
| `snapshot_600.hdf5` | 0.0060 dex | 0.0129 dex | x0.9766 | x0.9677 |
| `snap_N64L16_127.hdf5` | 0.0057 dex | 0.0059 dex | x0.9864 | x0.9801 |
| `snapshot_200.hdf5` | 0.0074 dex | 0.0410 dex | x0.9604 | x0.9214 |
| `eagle_0005.hdf5` | 0.0000 dex | 0.0000 dex | x1.0000 | x1.0000 |
| `halo_59.hdf5` | 0.0017 dex | 0.0055 dex | x0.9944 | x0.9819 |
| `snapshot_150.hdf5` | 0.0000 dex | 0.0000 dex | x1.0000 | x1.0000 |
| `galaxy0030` | 0.0000 dex | 0.0000 dex | x1.0000 | x1.0000 |

There are two causes. The kernel moves gas between pixels, on particle data only. The cell's own hydrogen fraction
replaces 0.76 wherever the data store one, moving meshes included: it lowers `N_H` in helium-rich gas, and changes the
radius of a mesh cell by its cube root. The gas mass per area (`sigma_gas`) sums to the same total within 0.5 percent
on particle data, the part of the wider kernels that leaves the view, and within 1e-5 on meshes. Single pixels at the
edge of the gas can change by more than 1 dex, because kernels now end elsewhere. Data without a kernel record and
without a stored hydrogen fraction do not change at all.

### Grid cells

`scripts/validate_grid_cells.py`, result in `benchmarks/results/grid_cell_sightlines.json`. Per data set 40 rays, and three along a face, an edge or the box diagonal. The first two columns are the largest differences from a direct sum over every box; the path error is in cell sides. The next is against yt 4.4.1. Then what the nearest centre got wrong in `N_H` (dex; median, largest), over the whole ray and only between the outer faces, and the server's ray time in ms (medians of 9 interleaved rounds).

| Data | path per cell | column | column, yt | nearest centre, whole ray | nearest centre, inside | ms per ray |
|---|---|---|---|---|---|---|
| RAMSES `output_00080`, 40 rays of the paper | 2e-12 | 2e-08 | 2e-08 | 0.0048, 0.027 | 0.0048, 0.027 | 0.42 to 0.14 |
| Enzo `IsolatedGalaxy` | 2e-12 | 2e-08 | 6e-09 | 0.0195, 0.037 | 0.0001, 0.003 | 1.62 to 0.56 |
| FLASH `GasSloshing` | 4e-13 | 4e-09 | 2e-07 | 0.0007, 0.004 | 0.0001, 0.003 | 1.92 to 0.99 |
| `silcc_b6_1pc_s6000`, three cell sizes | 2e-13 | 2e-14 | - | 0.0052, 0.984 | 0.0002, 0.059 | 3.97 to 0.71 |
| `silcc_s10_ks_rand_s0500`, uniform | 1e-13 | 2e-14 | - | 0.0199, 1.303 | 0.0000, 0.000 | 2.00 to 0.92 |
| `tigress_r8_4pc_s0240_midplane`, uniform | 2e-13 | 4e-16 | - | 0.0370, 0.251 | 0.0000, 0.000 | 2.10 to 1.09 |

On uniform grids both rules agree between the outer faces. The whole-ray difference there is path the nearest-cell rule adds outside the box (Limits).
The path per cell equals yt's to 1e-11 sides on RAMSES and Enzo. On FLASH it differs by up to 1.5e-4 sides of a clipped corner: the file stores block edges as f32, yt uses them as they are, and HaloSight puts them back on the root lattice.

RAMSES ion columns against yt's ray with the same ion fractions, 95th percentile in dex, before and after: HI 1215 0.019 to 0.0000, MgII 2796 0.000 to 0.0000, SiIII 1206 0.224 to 0.0000, SiIV 1402 0.164 to 0.0000, CIV 1548 0.054 to 0.0000, OVI 1031 0.026 to 0.0000. `N_H`, largest: 0.027 to 0.00000.

2D maps draw the same boxes ([MAPS_API.md](MAPS_API.md#grid-cells)): a map pixel is the mean of these sightlines over the pixel. Up to 0.9.4 maps spread every grid cell over a round spline of two cell radii, and a pixel smaller than the cells differed from the exact column by 0.03 to 0.06 dex in the median and up to 0.29 dex.

### Conservation

| Patch | particles | kernel: summed column times area over the mass | 
|---|---|---|
| fire2_m11b_centre | 74,238 | 1.000000 |
| fire2_m12i_centre | 133,235 | 0.999993 |

1200 by 1200 rays over the whole patch. The mass is the sum of `n_H V`; it equals the hydrogen mass from particle masses and the mean hydrogen fraction to 0.1 percent. The nearest cell has no such property: the area-weighted mean of 25 rays is 1.1 to 2.4 times the reference on the FIRE-2 patches.

### CAMELS-Astrid and CAMELS-Swift-EAGLE

`N_H` of the nearest cell over a kernel integral written separately for this check, 25 random directions per object (24 for `mw27`), median (16th to 84th percentile). The server's kernel columns equal it to 1e-6 on every ray. Equivalent widths in milliangstrom, median, nearest cell then kernel.

| Object | nearest cell | H I 1216 | C IV 1548 | O VI 1032 |
|---|---|---|---|---|
| `cgm-camels_astrid_mw26` | 1.08 (1.05 to 1.17) | 466, 723 | 54, 41 | 131, 151 |
| `cgm-camels_astrid_mw63` | 1.08 (1.05 to 1.11) | 1028, 1775 | 187, 218 | 401, 554 |
| `cgm-camels_astrid_mw46` | 1.07 (1.05 to 1.11) | 479, 612 | 30, 67 | 272, 347 |
| `cgm-camels_astrid_mw35` | 1.05 (1.03 to 1.07) | 585, 851 | 57, 55 | 410, 430 |
| `cgm-camels_eagle_mw27` | 1.28 (1.21 to 1.74) | 136, 76 | 0.6, 0.8 | 10.8, 6.3 |
| `cgm-camels_eagle_mw67` | 1.41 (1.20 to 1.88) | 67, 55 | 0.2, 0.2 | 8.2, 8.3 |
| `cgm-camels_eagle_mw56` | 1.57 (1.37 to 2.17) | 66, 44 | 0.7, 0.7 | 12.2, 9.9 |
| `cgm-camels_eagle_mw35` | 1.27 (1.19 to 1.85) | 80, 81 | 0.5, 6.3 | 27.6, 19.5 |

### Particle subsampling

`N_H` with one particle in `k` over `N_H` with all, 200 rays, m12i.

| k | kernel, 1M | nearest, 1M | kernel, 5M | nearest, 5M |
|---|---|---|---|---|
| 2 | 1.00 (0.95 to 1.05) | 1.18 (1.11 to 1.28) | 1.01 (0.97 to 1.04) | 1.15 (1.08 to 1.26) |
| 4 | 0.99 (0.93 to 1.08) | 1.46 (1.34 to 1.74) | 1.01 (0.95 to 1.07) | 1.35 (1.19 to 1.66) |
| 8 | 1.01 (0.91 to 1.11) | 1.89 (1.63 to 2.31) | 1.02 (0.93 to 1.10) | 1.66 (1.41 to 2.05) |
| 16 | 1.00 (0.89 to 1.15) | 2.42 (1.89 to 3.03) | 1.01 (0.93 to 1.12) | 2.08 (1.67 to 2.92) |
| 32 | 1.00 (0.88 to 1.15) | 3.14 (2.38 to 4.11) | 1.02 (0.92 to 1.15) | 2.81 (2.10 to 4.19) |

### Cost

One thread, AMD EPYC 7713, 100 rays through the inner half of m12i, all 16 ions, median.

| Particles | nearest cell | kernel | path elements | index build, cells only | with the kernel tree |
|---|---|---|---|---|---|
| 1,000,000 | 1.97 ms | 1.37 ms | 304 and 1571 | 0.02 s | 0.07 s (16 threads) |
| 5,000,000 | 2.31 ms | 3.24 ms | 488 and 3565 | 0.14 s | 0.37 s (16 threads) |

### Equivalent widths before and after

Median width in milliangstrom of 25 rays, nearest cell then kernel; in brackets the median ratio over rays above 1 mA before. No turbulent broadening in both, the default. The tables of widths here and above are written by `scripts/validate_sightline_estimator.py tables`.

| Object | H I 1216 | C IV 1548 | O VI 1032 |
|---|---|---|---|
| `cgm-m11i` | 82.5 to 75.4 (x0.97, 25 rays) | 1.3 to 1.3 (x1.00, 15 rays) | 13.6 to 12.2 (x0.99, 25 rays) |
| `cgm-m11e` | 181.5 to 177.7 (x0.99, 25 rays) | 2.9 to 3.7 (x1.07, 19 rays) | 23.2 to 23.8 (x0.99, 25 rays) |
| `cgm-simba100_g723` | 94.9 to 162.4 (x1.00, 25 rays) | 0.7 to 46.1 (x1.25, 12 rays) | 42.5 to 43.0 (x1.35, 23 rays) |
| `cgm-camels_simba_mw30` | 8.8 to 23.7 (x1.04, 24 rays) | 0.1 to 7.7 (x0.77, 12 rays) | 8.0 to 10.4 (x0.86, 15 rays) |
| `fire2_m11b_centre` | window filled | 3.2 to 3.3 (x0.57, 15 rays) | 0.0 to 0.1 (x0.46, 8 rays) |
| `fire2_m12f_solar_circle` | window filled | 8.0 to 56.9 (x0.98, 23 rays) | 0.1 to 3.5 (x0.48, 9 rays) |
| `fire2_m12i_centre` | window filled | 490.4 to 801.7 (x1.52, 25 rays) | 0.9 to 101.8 (x1.44, 12 rays) |
| `fire2_m12i_cr_solar_circle` | window filled | 0.7 to 0.6 (x0.54, 3 rays) | 0.0 to 0.0 (x0.31, 2 rays) |
| `fire2_m12i_mhd_solar_circle` | window filled | 1.6 to 5.6 (x1.98, 25 rays) | 7.7 to 8.4 (x0.67, 15 rays) |
| `fire2_m12i_solar_circle` | window filled | 24.3 to 36.1 (x1.09, 19 rays) | 6.7 to 15.1 (x0.57, 13 rays) |
| `fire2_m12m_solar_circle` | window filled | 29.6 to 98.4 (x1.16, 25 rays) | 10.9 to 5.9 (x0.53, 17 rays) |

Medians and ratios can move apart: a kernel ray meets many more particles, so weak rays gain gas that the nearest cell missed. The STARFORGE clouds have no ray with C IV above 1 mA in six of seven objects.

## Limits

- The nearest-cell path runs on past the outer faces of a cut-out by at least 0.05 kpc (the floor of the support pad), and that path carries the gas of the edge cells. In patches of 0.5 kpc and less this matters; it still applies to moving meshes and to grids without a usable record.
- Recentring a loaded grid (`/api/simulation/recenter`, a crop of a CGS1 file about a new centre) moves the cells but not the lattice of their record, so faces are then as good as the stored f32 centres. On 60 rays each, `N_H` was off by up to 0.00015 dex on RAMSES `output_00080` (centre moved by 29 Mpc) and 0.000001 dex on Enzo `IsolatedGalaxy`, against 0.00000001 dex as opened. A move of less than 0.1 percent of the largest cell leaves the large cells in place: up to 0.002 dex in a synthetic octree.
- The tree of grid cells takes 36 bytes per cell of memory. Opening FLASH `GasSloshing` (7.8 million cells) took 4.5 s instead of 3.9 s.
- The 2D map method `voronoi_slice`, the Voronoi renderer and `ray.step_kpc` still take the nearest centre on grids, so near a change of resolution they can show the coarser or finer neighbour.
- SPICE absorbers are found from path elements ordered by closest approach. Kernels overlap, so neighbours in that order can have different velocities, and `s_start` and `s_end` are positions of closest approach widened by half an element. The same holds for SALSA on yt SPH rays.
- `los_profile` shows each particle's own density at its closest approach, not the smoothed density.
- 3D cubes, spectral cubes, X-ray and Sunyaev-Zel'dovich maps, VO images and the quick FITS projection still use a
  fixed number of cell radii and a hydrogen fraction of 0.76 in every cell; [MAPS_API.md](MAPS_API.md) gives the size of the
  difference. The 2D field maps and panel grids follow the kernel record. All 2D maps draw recorded grid cells as boxes.
- At the edge of a cut-out, kernels of particles outside it are missing.
- A path element with less than 1e7 cm^-2 of an ion is left out of that ion's spectrum, though not of its column. A kernel ray has many small elements, so the equivalent width of a very weak line can be lower than its column implies.
- A native file that does not name its kernel gets the cubic spline, and the record says "assumed". That is wrong for `GadgetDiskGalaxy`, whose densities follow the quintic spline: over 200 rays the column is off by 0.0005 dex in the median, 0.004 dex (16th to 84th percentile) and 0.028 dex at most.
- A particle whose recorded neutral fraction is exactly 0 is treated as having none recorded, with either estimator.
- Internal users of a ray that have no estimator option use `auto`: the beam integrals of the X-ray synthesis, the VOTable and SSA exports, the region spectra grid and the mock quasar of the blind line finder. All name it.
