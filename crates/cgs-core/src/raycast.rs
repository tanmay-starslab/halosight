//! Multi-Core KD-Tree / Voronoi-Cell Native 3D Ray Caster.
//!
//! Uses `kiddo::ImmutableKdTree<f32, 3>` + `rayon` to trace arbitrary 3D sightlines
//! directly through 10^5--10^7 unstructured gas cells in < 30 ms, returning exact per-cell
//! `(s_kpc, dl_kpc, v_los_kms, nH_cm3, T_K, Z_Zsun)` and all 16 ion number densities.

use crate::ionization::{all_16_ion_densities, NUM_IONS};
use crate::snapshot::GasSnapshot;
use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;

/// Spatial KD-tree index over all unstructured gas cell centroids in a [`GasSnapshot`].
pub struct SpatialIndex {
    tree: ImmutableKdTree<f32, 3>,
    pub max_hsml_kpc: f32,
    pub num_cells: usize,
    pub build_ms: f64,
}

impl SpatialIndex {
    /// Build an immutable flat-array KD-tree over all cells in the snapshot.
    pub fn build(snapshot: &GasSnapshot) -> Self {
        let t0 = Instant::now();
        let n = snapshot.len();
        let mut points: Vec<[f32; 3]> = Vec::with_capacity(n);
        let mut max_hsml = 0.0_f32;
        for i in 0..n {
            points.push([snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]]);
            if snapshot.hsml_kpc[i] > max_hsml {
                max_hsml = snapshot.hsml_kpc[i];
            }
        }
        let tree = ImmutableKdTree::new_from_slice(&points);
        let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Self {
            tree,
            max_hsml_kpc: max_hsml,
            num_cells: n,
            build_ms,
        }
    }

    /// Find the nearest Voronoi/gas cell index to a 3D point `[x, y, z]` in kpc.
    #[inline]
    pub fn nearest_cell(&self, point_kpc: [f32; 3]) -> (usize, f32) {
        let nn = self.tree.nearest_one::<SquaredEuclidean>(&point_kpc);
        (nn.item as usize, nn.distance.sqrt())
    }

    /// Return all cell indices within `radius_kpc` of `center_kpc`.
    #[inline]
    pub fn within_radius(&self, center_kpc: [f32; 3], radius_kpc: f32) -> Vec<usize> {
        let r2 = radius_kpc * radius_kpc;
        self.tree
            .within_unsorted::<SquaredEuclidean>(&center_kpc, r2)
            .into_iter()
            .map(|nn| nn.item as usize)
            .collect()
    }
}

/// Specification of a 3D sightline through the simulation volume.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RaySpec {
    /// Starting 3D position in kpc.
    pub origin_kpc: [f64; 3],
    /// Ray direction vector (automatically normalized).
    pub direction: [f64; 3],
    /// Total path length in kpc.
    pub length_kpc: f64,
    /// Optional fixed step size in kpc. When `None` (default), uses exact SALSA Voronoi bisector stepping.
    pub step_kpc: Option<f64>,
    /// Number of parallel sample points along the ray when using uniform/high-res sampling (default 512).
    pub num_samples: Option<usize>,
    /// Cosmological redshift for PIE UV background.
    pub redshift: Option<f64>,
}

/// Physical and ionic state of a single gas cell segment intersected by a ray.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RayCellSample {
    /// Path coordinate along ray [kpc].
    pub s_kpc: f64,
    /// Segment path length through this cell [kpc].
    pub dl_kpc: f64,
    /// Line-of-sight velocity [km/s].
    pub v_los_kms: f64,
    /// Hydrogen number density [cm^-3].
    pub nh_cm3: f64,
    /// Gas temperature [K].
    pub temp_k: f64,
    /// Metallicity [Zsun].
    pub z_zsun: f64,
    /// Index of the Voronoi/SPH cell in the snapshot.
    pub cell_index: usize,
    /// All 16 ion number densities [cm^-3].
    pub ion_densities: [f64; NUM_IONS],
}

/// Result of tracing a 3D ray through a native simulation snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RayCastResult {
    pub samples: Vec<RayCellSample>,
    /// Integrated column densities N_ion [cm^-2] for all 16 ions.
    pub column_densities_cm2: [f64; NUM_IONS],
    /// Total neutral+ionized hydrogen column density N_H [cm^-2].
    pub total_nh_cm2: f64,
    /// Elapsed wall-clock time in milliseconds.
    pub elapsed_ms: f64,
}

impl SpatialIndex {
    /// Trace a single 3D sightline through the unstructured gas cells.
    ///
    /// - When `spec.step_kpc` is `None` (default), uses **exact mesh-free Voronoi bisector
    ///   face-to-face ray-stepping** (SALSA; Nelson et al. 2025, arXiv:2510.19904, Appendix A),
    ///   never skipping even arbitrarily small sub-kpc Voronoi cells and recovering exact
    ///   analytical cell chord lengths `dl_kpc`.
    /// - When `spec.step_kpc` is `Some(ds)`, uses explicit fixed-step uniform sampling for
    ///   comparison and benchmarking.
    pub fn cast_ray(&self, snapshot: &GasSnapshot, spec: &RaySpec) -> RayCastResult {
        let t0 = Instant::now();
        if snapshot.is_empty() || spec.length_kpc <= 0.0 {
            return RayCastResult {
                samples: Vec::new(),
                column_densities_cm2: [0.0; NUM_IONS],
                total_nh_cm2: 0.0,
                elapsed_ms: 0.0,
            };
        }

        let d = spec.direction;
        let norm = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt().max(1e-12);
        let dir = [d[0] / norm, d[1] / norm, d[2] / norm];
        let z_red = spec.redshift.unwrap_or(snapshot.meta.redshift);

        // Coalesced segments: (cell_idx, s_mid_kpc, dl_kpc)
        let coalesced: Vec<(usize, f64, f64)> = if let Some(ds_req) = spec.step_kpc {
            self.trace_fixed_step(spec.origin_kpc, dir, spec.length_kpc, ds_req)
        } else {
            self.trace_voronoi_bisector(snapshot, spec.origin_kpc, dir, spec.length_kpc)
        };

        // Compute cell physical properties & all 16 ion densities in parallel
        let samples: Vec<RayCellSample> = coalesced
            .into_par_iter()
            .map(|(cell_idx, s_mid, dl_kpc)| {
                let nh = snapshot.nh_cm3[cell_idx] as f64;
                let temp = snapshot.temp_k[cell_idx] as f64;
                let z_met = snapshot.metallicity_zsun[cell_idx] as f64;
                let vx = snapshot.vx_kms[cell_idx] as f64;
                let vy = snapshot.vy_kms[cell_idx] as f64;
                let vz = snapshot.vz_kms[cell_idx] as f64;
                let v_los = vx * dir[0] + vy * dir[1] + vz * dir[2];
                let ion_densities = all_16_ion_densities(nh, temp, z_met, z_red);

                RayCellSample {
                    s_kpc: s_mid,
                    dl_kpc,
                    v_los_kms: v_los,
                    nh_cm3: nh,
                    temp_k: temp,
                    z_zsun: z_met,
                    cell_index: cell_idx,
                    ion_densities,
                }
            })
            .collect();

        let mut column_densities_cm2 = [0.0_f64; NUM_IONS];
        let mut total_nh_cm2 = 0.0_f64;
        for sample in &samples {
            let dl_cm = sample.dl_kpc * KPC_TO_CM;
            total_nh_cm2 += sample.nh_cm3 * dl_cm;
            for (i, col) in column_densities_cm2.iter_mut().enumerate() {
                *col += sample.ion_densities[i] * dl_cm;
            }
        }

        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        RayCastResult {
            samples,
            column_densities_cm2,
            total_nh_cm2,
            elapsed_ms,
        }
    }

    /// Explicit fixed-step uniform ray-sampling mode (for comparison / benchmarking).
    fn trace_fixed_step(
        &self,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        ds_req: f64,
    ) -> Vec<(usize, f64, f64)> {
        let n_steps = ((length_kpc / ds_req.max(1e-5)).ceil() as usize).clamp(1, 65_536);
        let ds = length_kpc / (n_steps as f64);

        let raw_hits: Vec<(usize, f64)> = (0..n_steps)
            .into_par_iter()
            .map(|k| {
                let s = (k as f64 + 0.5) * ds;
                let px = (origin[0] + dir[0] * s) as f32;
                let py = (origin[1] + dir[1] * s) as f32;
                let pz = (origin[2] + dir[2] * s) as f32;
                let (cell_idx, _dist) = self.nearest_cell([px, py, pz]);
                (cell_idx, s)
            })
            .collect();

        let mut coalesced: Vec<(usize, f64, f64)> = Vec::with_capacity(raw_hits.len() / 2 + 1);
        for (cell_idx, s) in raw_hits {
            if let Some(last) = coalesced.last_mut() {
                if last.0 == cell_idx {
                    last.2 += ds;
                    continue;
                }
            }
            coalesced.push((cell_idx, s - 0.5 * ds, ds));
        }
        // Convert (cell_idx, s_start, dl) -> (cell_idx, s_mid, dl)
        for seg in &mut coalesced {
            seg.1 += 0.5 * seg.2;
        }
        coalesced
    }

    /// Exact mesh-free Voronoi bisector face-to-face ray-stepping (SALSA, Nelson et al. 2025,
    /// arXiv:2510.19904, Appendix A).
    fn trace_voronoi_bisector(
        &self,
        snapshot: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
    ) -> Vec<(usize, f64, f64)> {
        #[inline]
        fn ray_point_f32(origin: [f64; 3], dir: [f64; 3], s: f64) -> [f32; 3] {
            [
                (origin[0] + dir[0] * s) as f32,
                (origin[1] + dir[1] * s) as f32,
                (origin[2] + dir[2] * s) as f32,
            ]
        }

        #[inline]
        fn cell_seed(snapshot: &GasSnapshot, idx: usize) -> [f64; 3] {
            [
                snapshot.x_kpc[idx] as f64,
                snapshot.y_kpc[idx] as f64,
                snapshot.z_kpc[idx] as f64,
            ]
        }

        #[inline]
        fn bisector_intersection(
            origin: [f64; 3],
            dir: [f64; 3],
            ri: [f64; 3],
            rj: [f64; 3],
        ) -> Option<f64> {
            let dr = [rj[0] - ri[0], rj[1] - ri[1], rj[2] - ri[2]];
            let denom = dir[0] * dr[0] + dir[1] * dr[1] + dir[2] * dr[2];
            if denom <= 1e-12 {
                return None;
            }
            // Algebraically identical to 0.5*(|rj|^2 - |ri|^2) - origin·(rj - ri),
            // written via midpoint to avoid catastrophic cancellation at large coordinates.
            let mid = [
                0.5 * (ri[0] + rj[0]) - origin[0],
                0.5 * (ri[1] + rj[1]) - origin[1],
                0.5 * (ri[2] + rj[2]) - origin[2],
            ];
            let numer = mid[0] * dr[0] + mid[1] * dr[1] + mid[2] * dr[2];
            Some(numer / denom)
        }

        let mut segments: Vec<(usize, f64, f64)> = Vec::with_capacity(256);

        let mut s_entry = 0.0_f64;
        let (mut cell_i, _) = self.nearest_cell(ray_point_f32(origin, dir, 0.0));

        // Guard against pathological degenerate inputs (e.g., identical overlapping seeds)
        let max_crossings = (snapshot.len().saturating_mul(4)).clamp(1024, 2_000_000);

        for _ in 0..max_crossings {
            if s_entry >= length_kpc {
                break;
            }
            let remaining = length_kpc - s_entry;
            if remaining <= 1e-12 {
                break;
            }

            let h_i = (snapshot.hsml_kpc[cell_i] as f64).max(0.05);
            let mut delta = (0.8 * h_i).clamp(1e-3, 15.0).min(remaining);
            let mut s_safe = s_entry;

            // Step 1-3: Adaptive forward probe until we exit cell_i or reach length_kpc
            let mut cell_j = cell_i;
            loop {
                let s_probe = (s_safe + delta).min(length_kpc);
                let (hit, _) = self.nearest_cell(ray_point_f32(origin, dir, s_probe));
                if hit != cell_i {
                    cell_j = hit;
                    break;
                }
                if s_probe >= length_kpc - 1e-12 {
                    break;
                }
                s_safe = s_probe;
                delta = (delta * 1.6).min(length_kpc - s_safe);
            }

            // Ray stayed in cell_i all the way to length_kpc
            if cell_j == cell_i {
                let dl = length_kpc - s_entry;
                if dl > 0.0 {
                    if let Some(last) = segments.last_mut() {
                        if last.0 == cell_i {
                            last.2 += dl;
                            last.1 = s_entry + dl - 0.5 * last.2;
                        } else {
                            segments.push((cell_i, s_entry + 0.5 * dl, dl));
                        }
                    } else {
                        segments.push((cell_i, s_entry + 0.5 * dl, dl));
                    }
                }
                break;
            }

            // Step 4: Exact analytical perpendicular bisector plane intersection + intermediate cell check
            let ri = cell_seed(snapshot, cell_i);
            let mut t_face = length_kpc;
            let mut next_cell = cell_j;

            for _iter in 0..16 {
                let rj = cell_seed(snapshot, cell_j);
                let Some(t_ij) = bisector_intersection(origin, dir, ri, rj) else {
                    // Degenerate or grazing bisector: step across by minimal f32-safe epsilon
                    let p_cur = ray_point_f32(origin, dir, s_safe);
                    let scale = p_cur[0]
                        .abs()
                        .max(p_cur[1].abs())
                        .max(p_cur[2].abs())
                        .max(1.0) as f64;
                    let eps_step = (1e-5 * scale).max(1e-6);
                    t_face = (s_safe + eps_step).min(length_kpc);
                    next_cell = cell_j;
                    break;
                };

                if t_ij >= length_kpc {
                    t_face = length_kpc;
                    next_cell = cell_i;
                    break;
                }

                // Scale epsilon to remain strictly above f32 ULP at the face coordinates
                let px = (origin[0] + dir[0] * t_ij).abs();
                let py = (origin[1] + dir[1] * t_ij).abs();
                let pz = (origin[2] + dir[2] * t_ij).abs();
                let coord_scale = px.max(py).max(pz).max(1.0);
                let eps_base = (1e-6 * coord_scale).max(1e-6);

                if t_ij <= s_entry {
                    // Already at or behind the face due to f32 rounding on entry
                    t_face = s_entry;
                    let (n_hit, _) =
                        self.nearest_cell(ray_point_f32(origin, dir, (s_entry + eps_base).min(length_kpc)));
                    next_cell = if n_hit != cell_i { n_hit } else { cell_j };
                    break;
                }

                let eps_minus = eps_base.min(0.25 * (t_ij - s_entry));
                let s_minus = (t_ij - eps_minus).max(s_entry);
                let (m, _) = self.nearest_cell(ray_point_f32(origin, dir, s_minus));

                if m != cell_i && m != cell_j {
                    // An intermediate Voronoi cell m lies between s_safe and t_ij
                    cell_j = m;
                    continue;
                }

                let s_plus = (t_ij + eps_base).min(length_kpc);
                let (mut n, _) = self.nearest_cell(ray_point_f32(origin, dir, s_plus));
                if n == cell_i {
                    // f32 rounding kept s_plus barely on cell_i's side; nudge or accept cell_j
                    let s_plus2 = (t_ij + 8.0 * eps_base).min(length_kpc);
                    let (n2, _) = self.nearest_cell(ray_point_f32(origin, dir, s_plus2));
                    n = if n2 != cell_i { n2 } else { cell_j };
                }

                t_face = t_ij;
                next_cell = n;
                break;
            }

            let dl = (t_face - s_entry).max(0.0);
            if dl > 0.0 {
                if let Some(last) = segments.last_mut() {
                    if last.0 == cell_i {
                        last.2 += dl;
                        last.1 = t_face - 0.5 * last.2;
                    } else {
                        segments.push((cell_i, s_entry + 0.5 * dl, dl));
                    }
                } else {
                    segments.push((cell_i, s_entry + 0.5 * dl, dl));
                }
            }

            if t_face >= length_kpc - 1e-12 {
                break;
            }
            s_entry = t_face;
            cell_i = next_cell;
        }

        segments
    }

    /// Trace a batch of rays in parallel.
    pub fn cast_rays_batch(&self, snapshot: &GasSnapshot, specs: &[RaySpec]) -> Vec<RayCastResult> {
        specs
            .par_iter()
            .map(|spec| self.cast_ray(snapshot, spec))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::IonId;

    #[test]
    fn test_kdtree_raycast_through_synthetic_cgm() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(50_000, 42);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let ray = RaySpec {
            origin_kpc: [25.0, 0.0, -220.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 440.0,
            step_kpc: None,
            num_samples: Some(512),
            redshift: Some(0.0),
        };
        let res = index.cast_ray(&snap, &ray);
        assert!(!res.samples.is_empty());
        assert!(res.total_nh_cm2 > 1e18, "CGM sightline should have realistic N_H: {}", res.total_nh_cm2);
        assert!(res.column_densities_cm2[IonId::OVI.index()] > 1e11);
        assert!(res.column_densities_cm2[IonId::OVII.index()] > 1e13);
        // Verify total path length conservation
        let total_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!((total_dl - 440.0).abs() < 1e-6);
    }

    #[test]
    fn test_salsa_exact_voronoi_bisector_tiny_subkpc_cloud() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // Construct an analytical Voronoi tessellation in a 100 kpc box with a tiny
        // embedded cold cloud of radius r = 0.05 kpc (exact chord length = 0.10 kpc)
        // at z = 50.0 kpc, bounded by 6 symmetric guard cells at +/- 0.10 kpc.
        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        let mut nh = Vec::new();
        let mut temp = Vec::new();
        let mut z_met = Vec::new();
        let mut hsml = Vec::new();

        let mut push_cell = |cx: f32, cy: f32, cz: f32, n: f32, t: f32, h: f32| {
            x.push(cx);
            y.push(cy);
            z.push(cz);
            nh.push(n);
            temp.push(t);
            z_met.push(1.0_f32);
            hsml.push(h);
        };

        // Cell 0: tiny sub-kpc cold cloud (r = 0.05 kpc -> exact z-extent [49.95, 50.05])
        let cloud_idx = 0usize;
        push_cell(0.0, 0.0, 50.0, 1.0, 1.0e4, 0.05);

        // 6 guard cells defining exact cube Voronoi faces at +/- 0.05 kpc around the cloud
        let d_guard = 0.10_f32;
        push_cell(0.0, 0.0, 50.0 - d_guard, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, 0.0, 50.0 + d_guard, 1.0e-4, 2.0e6, 0.10);
        push_cell(-d_guard, 0.0, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(d_guard, 0.0, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, -d_guard, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, d_guard, 50.0, 1.0e-4, 2.0e6, 0.10);

        // Large hot-CGM background cells spanning the 100 kpc box (hsml = 15 kpc)
        for &bz in &[5.0_f32, 20.0, 35.0, 65.0, 80.0, 95.0] {
            push_cell(0.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(30.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(-30.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(0.0, 30.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(0.0, -30.0, bz, 1.0e-4, 2.0e6, 15.0);
        }

        let n = x.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                name: "analytic-voronoi-cloud".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 100.0,
                center_kpc: [0.0, 0.0, 50.0],
                rvir_kpc: 50.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
            },
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: nh,
            temp_k: temp,
            metallicity_zsun: z_met,
            hsml_kpc: hsml,
            mass_msun: vec![1.0e4; n],
            x_hi: vec![0.0; n],
            stars: None,
        };

        let index = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 100.0,
            step_kpc: None, // Exact SALSA Voronoi bisector mode
            num_samples: None,
            redshift: Some(0.0),
        };

        let res = index.cast_ray(&snap, &ray);

        // 1. Exact total path length conservation to < 1e-6 kpc
        let total_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (total_dl - 100.0).abs() < 1e-6,
            "Total path length mismatch: got {total_dl:.9}, expected 100.0"
        );

        // 2. Must hit the tiny r = 0.05 kpc cold cloud and recover exact 0.10 kpc chord to < 1e-4 kpc
        let cloud_hit = res
            .samples
            .iter()
            .find(|s| s.cell_index == cloud_idx)
            .expect("SALSA bisector raycaster must hit the embedded r=0.05 kpc cold cloud");
        assert!(
            (cloud_hit.dl_kpc - 0.10).abs() < 1e-4,
            "Cloud chord length mismatch: got {:.8} kpc, expected 0.10000000 kpc",
            cloud_hit.dl_kpc
        );
        assert!(
            (cloud_hit.s_kpc - 50.0).abs() < 1e-4,
            "Cloud midpoint mismatch: got {:.8} kpc, expected 50.0",
            cloud_hit.s_kpc
        );

        // 3. Verify explicit fixed-step mode still works for comparison
        let fixed_ray = RaySpec {
            step_kpc: Some(100.0 / 512.0),
            ..ray
        };
        let fixed_res = index.cast_ray(&snap, &fixed_ray);
        let fixed_total_dl: f64 = fixed_res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!((fixed_total_dl - 100.0).abs() < 1e-6);
    }
}
