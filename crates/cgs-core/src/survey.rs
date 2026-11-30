//! Rayon-Parallel Stratified Sightline Survey Generator (`cast_sightline_survey`).
//!
//! Casts `N` (`8..=256`, default `48`) deterministic quasi-random stratified exact SALSA
//! Voronoi bisector sightlines across any loaded local simulation snapshot (`GasSnapshot` +
//! `SpatialIndex`) in the galaxy's disk frame `(xhat, yhat, Lhat)`.
//!
//! Each ray integrates all 16 UV/EUV/X-ray ion column densities via the active CLOUDY
//! ionization grid (`c17-fg11` or `c23-fg20`), tracks peak `n_H` and `T`, and returns exact
//! 3D ray endpoints `(p0_kpc, p1_kpc)` for direct 3D viewport rendering and instant jump-to-ray
//! 16-ion Voigt spectrum synthesis.

use crate::ionization::{all_16_ion_densities_with_model, IonizationModel, ALL_IONS, NUM_IONS};
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const GOLDEN_ANGLE_DEG: f64 = 137.507_764_050_037_85;
const MIN_LOG_N_FLOOR_CM2: f64 = 1.0e6;

pub const MIN_SURVEY_RAYS: usize = 8;
pub const MAX_SURVEY_RAYS: usize = 256;
pub const DEFAULT_SURVEY_RAYS: usize = 48;
pub const DEFAULT_SURVEY_SEED: u64 = 2026_0427;

/// Configuration for a deterministic stratified local-simulation sightline survey.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SurveyConfig {
    /// Number of sightlines to cast (clamped to `8..=256`, default `48`).
    pub n_rays: usize,
    /// Minimum impact parameter `b` in kpc (when `<= 0` or non-finite, auto-derived from halo scale).
    pub b_min_kpc: f64,
    /// Maximum impact parameter `b` in kpc (when `<= 0` or non-finite, auto-derived from halo scale).
    pub b_max_kpc: f64,
    /// Deterministic PRNG seed controlling azimuthal offset and within-stratum radial jitter.
    pub seed: u64,
    /// Active CLOUDY photoionization/collisional ionization grid (`c17-fg11` or `c23-fg20`).
    pub ionization_model: IonizationModel,
}

impl Default for SurveyConfig {
    fn default() -> Self {
        Self {
            n_rays: DEFAULT_SURVEY_RAYS,
            b_min_kpc: 0.0,
            b_max_kpc: 0.0,
            seed: DEFAULT_SURVEY_SEED,
            ionization_model: IonizationModel::Cloudy17Fg11,
        }
    }
}

/// Integrated physical and 16-ion column-density summary for one survey sightline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SurveyRayEntry {
    /// Deterministic sightline identifier (e.g. `local_b045_a120_r012`).
    pub id: String,
    /// Impact parameter `b` from the halo center [kpc].
    pub b_kpc: f64,
    /// Azimuthal angle in the edge-on disk sky plane `[0°, 360°)` where `0°/180°` = major axis
    /// (disk plane) and `90°/270°` = minor axis (polar spin axis `Lhat`).
    pub az_deg: f64,
    /// Inclination angle relative to disk spin axis (`90.0°` edge-on survey projection).
    pub inclination_deg: f64,
    /// Human-readable orientation tag (`"edge-on"`).
    pub orientation: String,
    /// Exact 3D ray entry endpoint in snapshot coordinates [kpc].
    pub p0_kpc: [f64; 3],
    /// Exact 3D ray exit endpoint in snapshot coordinates [kpc].
    pub p1_kpc: [f64; 3],
    /// Integrated `log10(N_ion / cm^-2)` across all 16 canonical UV/EUV/X-ray ions.
    pub log_n: BTreeMap<String, f64>,
    /// Total hydrogen column density `N_H` [cm^-2].
    pub total_nh_cm2: f64,
    /// Peak gas hydrogen number density `n_H` encountered along the sightline [cm^-3].
    pub peak_nh_cm3: f64,
    /// Peak gas temperature `T` encountered along the sightline [K].
    pub peak_temp_k: f64,
    /// Number of exact Voronoi cell segments traversed along the ray.
    pub num_cells: usize,
    /// Part of the sightline inside the loaded data region [kpc]; only this path is integrated.
    #[serde(default)]
    pub covered_path_kpc: f64,
}

/// Complete result of a parallel stratified sightline survey.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SurveyResult {
    pub entries: Vec<SurveyRayEntry>,
    pub n_rays: usize,
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub seed: u64,
    pub model: String,
    pub model_label: String,
    pub elapsed_ms: f64,
    /// Orthonormal disk frame `[xhat, yhat, lhat]` used in snapshot coordinates.
    pub disk_frame: [[f64; 3]; 3],
    /// Effective halo center in snapshot coordinates [kpc].
    pub center_kpc: [f64; 3],
}

#[derive(Clone, Copy)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut z = self.state;
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn norm3(a: [f64; 3]) -> f64 {
    dot3(a, a).sqrt()
}

#[inline]
fn normalize3(a: [f64; 3]) -> Option<[f64; 3]> {
    if !a[0].is_finite() || !a[1].is_finite() || !a[2].is_finite() {
        return None;
    }
    let n = norm3(a);
    if n > 1e-12 {
        Some([a[0] / n, a[1] / n, a[2] / n])
    } else {
        None
    }
}

/// Construct a right-handed orthonormal disk basis `(xhat, yhat, lhat)` from a spin axis `l_vec`
/// and optional preferred major-axis hint `x_hint`.
pub(crate) fn build_orthonormal_frame(l_vec: [f64; 3], x_hint: Option<[f64; 3]>) -> [[f64; 3]; 3] {
    let lhat = normalize3(l_vec).unwrap_or([0.0, 0.0, 1.0]);
    let mut x_cand = x_hint.and_then(|xh| {
        let proj = dot3(xh, lhat);
        let orth = [
            xh[0] - proj * lhat[0],
            xh[1] - proj * lhat[1],
            xh[2] - proj * lhat[2],
        ];
        normalize3(orth)
    });
    if x_cand.is_none() {
        let ref_axis = if lhat[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
        x_cand = normalize3(cross3(ref_axis, lhat));
    }
    let xhat = x_cand.unwrap_or([1.0, 0.0, 0.0]);
    let yhat = normalize3(cross3(lhat, xhat)).unwrap_or([0.0, 1.0, 0.0]);
    [xhat, yhat, lhat]
}

/// 3x3 symmetric Jacobi eigendecomposition returning `(eigenvalues, eigenvectors_as_columns)`
/// sorted in ascending order of eigenvalue (`evals[0] <= evals[1] <= evals[2]`).
fn symmetric_eig3(mut a: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..24 {
        let pairs = [(0usize, 1usize), (0, 2), (1, 2)];
        let mut max_off = 0.0_f64;
        let mut p = 0;
        let mut q = 1;
        for &(i, j) in &pairs {
            let val = a[i][j].abs();
            if val > max_off {
                max_off = val;
                p = i;
                q = j;
            }
        }
        if max_off < 1e-12 {
            break;
        }
        let tau = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;
        for r in 0..3 {
            if r != p && r != q {
                let arp = a[r][p];
                let arq = a[r][q];
                a[r][p] = c * arp - s * arq;
                a[p][r] = a[r][p];
                a[r][q] = s * arp + c * arq;
                a[q][r] = a[r][q];
            }
        }
        for row in &mut v {
            let vrp = row[p];
            let vrq = row[q];
            row[p] = c * vrp - s * vrq;
            row[q] = s * vrp + c * vrq;
        }
    }

    let mut idx = [0usize, 1, 2];
    idx.sort_by(|&i, &j| a[i][i].total_cmp(&a[j][j]));
    let evals = [a[idx[0]][idx[0]], a[idx[1]][idx[1]], a[idx[2]][idx[2]]];
    let evecs = [
        [v[0][idx[0]], v[1][idx[0]], v[2][idx[0]]],
        [v[0][idx[1]], v[1][idx[1]], v[2][idx[1]]],
        [v[0][idx[2]], v[1][idx[2]], v[2][idx[2]]],
    ];
    (evals, evecs)
}

/// Resolve the true halo center, radial extent, and orthonormal disk frame `(xhat, yhat, lhat)`
/// in the snapshot's actual `(x_kpc, y_kpc, z_kpc)` coordinate space.
fn resolve_center_extent_and_frame(snapshot: &GasSnapshot) -> ([f64; 3], f64, [[f64; 3]; 3]) {
    if snapshot.is_empty() {
        return (
            [0.0, 0.0, 0.0],
            snapshot.meta.rvir_kpc.max(100.0),
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        );
    }

    let n = snapshot.len();
    let mut min_c = [f64::INFINITY; 3];
    let mut max_c = [f64::NEG_INFINITY; 3];
    let mut w_sum = 0.0_f64;
    let mut centroid = [0.0_f64; 3];
    let stride = (n / 65_536).max(1);

    let mut i = 0;
    while i < n {
        let x = snapshot.x_kpc[i] as f64;
        let y = snapshot.y_kpc[i] as f64;
        let z = snapshot.z_kpc[i] as f64;
        if x.is_finite() && y.is_finite() && z.is_finite() {
            min_c[0] = min_c[0].min(x);
            min_c[1] = min_c[1].min(y);
            min_c[2] = min_c[2].min(z);
            max_c[0] = max_c[0].max(x);
            max_c[1] = max_c[1].max(y);
            max_c[2] = max_c[2].max(z);
            let w = (snapshot.mass_msun[i] as f64).max(1.0e-6);
            centroid[0] += w * x;
            centroid[1] += w * y;
            centroid[2] += w * z;
            w_sum += w;
        }
        i += stride;
    }

    if w_sum > 0.0 {
        centroid[0] /= w_sum;
        centroid[1] /= w_sum;
        centroid[2] /= w_sum;
    }

    let in_bbox = |p: [f64; 3]| -> bool {
        p.iter().all(|v| v.is_finite())
            && (0..3).all(|k| {
                let pad = ((max_c[k] - min_c[k]).abs() * 0.05).max(1.0);
                p[k] >= min_c[k] - pad && p[k] <= max_c[k] + pad
            })
    };

    // HDF5 bridge snapshots center coordinates around [0, 0, 0] while keeping the cosmological
    // box center in `meta.center_kpc`; honor `meta.center_kpc` only when it lies inside the
    // snapshot's actual coordinate bounding box.
    let center = if in_bbox(snapshot.meta.center_kpc) {
        snapshot.meta.center_kpc
    } else if in_bbox([0.0, 0.0, 0.0]) {
        [0.0, 0.0, 0.0]
    } else {
        centroid
    };

    let mut r_max = 0.0_f64;
    i = 0;
    while i < n {
        let dx = snapshot.x_kpc[i] as f64 - center[0];
        let dy = snapshot.y_kpc[i] as f64 - center[1];
        let dz = snapshot.z_kpc[i] as f64 - center[2];
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2.is_finite() && r2 > r_max {
            r_max = r2;
        }
        i += stride;
    }
    let r_extent = r_max.sqrt().max(1.0);

    // Measure inner dense-gas angular momentum & inertia tensor in snapshot coordinates
    let r_inner = (0.25 * r_extent).clamp(15.0, 40.0);
    let r_inner2 = r_inner * r_inner;
    let mut l_dense = [0.0_f64; 3];
    let mut l_all = [0.0_f64; 3];
    let mut n_dense = 0usize;
    let mut cov = [[0.0_f64; 3]; 3];
    let mut cov_w = 0.0_f64;

    i = 0;
    while i < n {
        let dx = snapshot.x_kpc[i] as f64 - center[0];
        let dy = snapshot.y_kpc[i] as f64 - center[1];
        let dz = snapshot.z_kpc[i] as f64 - center[2];
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2.is_finite() && r2 <= r_inner2 {
            let m = (snapshot.mass_msun[i] as f64).max(1.0e-6);
            let vx = snapshot.vx_kms[i] as f64;
            let vy = snapshot.vy_kms[i] as f64;
            let vz = snapshot.vz_kms[i] as f64;
            let lx = m * (dy * vz - dz * vy);
            let ly = m * (dz * vx - dx * vz);
            let lz = m * (dx * vy - dy * vx);
            if lx.is_finite() && ly.is_finite() && lz.is_finite() {
                l_all[0] += lx;
                l_all[1] += ly;
                l_all[2] += lz;
                if snapshot.nh_cm3[i] > 1.0e-3 {
                    l_dense[0] += lx;
                    l_dense[1] += ly;
                    l_dense[2] += lz;
                    n_dense += 1;
                }
            }
            let r_vec = [dx, dy, dz];
            for a in 0..3 {
                for b in 0..3 {
                    cov[a][b] += m * r_vec[a] * r_vec[b];
                }
            }
            cov_w += m;
        }
        i += stride;
    }

    let l_measured = if n_dense >= 16 {
        normalize3(l_dense).or_else(|| normalize3(l_all))
    } else {
        normalize3(l_all)
    };

    let meta_lhat = normalize3(snapshot.meta.lhat);
    let meta_xhat = normalize3(snapshot.meta.xhat);
    let meta_is_identity = meta_lhat
        .map(|l| l[0].abs() < 1e-6 && l[1].abs() < 1e-6 && (l[2] - 1.0).abs() < 1e-6)
        .unwrap_or(true)
        && meta_xhat
            .map(|x| (x[0] - 1.0).abs() < 1e-6 && x[1].abs() < 1e-6 && x[2].abs() < 1e-6)
            .unwrap_or(true);

    let frame = if !meta_is_identity {
        let ml = meta_lhat.unwrap_or([0.0, 0.0, 1.0]);
        // Detect snapshots whose coordinates were already rotated into the disk frame by
        // `hdf5_mmap_bridge.py` (where `L_inner` aligns with +z even though `meta.lhat` stores
        // the original simulation-box spin vector).
        if let Some(lm) = l_measured {
            let align_z = lm[2].abs();
            let align_meta = dot3(lm, ml).abs();
            if align_z > 0.92 && align_meta < 0.80 {
                [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
            } else {
                build_orthonormal_frame(ml, meta_xhat)
            }
        } else {
            build_orthonormal_frame(ml, meta_xhat)
        }
    } else if let Some(lm) = l_measured {
        if lm[2].abs() < 0.90 {
            build_orthonormal_frame(lm, None)
        } else {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        }
    } else if cov_w > 0.0 {
        for row in &mut cov {
            for val in row {
                *val /= cov_w;
            }
        }
        let (evals, evecs) = symmetric_eig3(cov);
        // Use principal axes when the inner distribution has a clear flattened minor axis
        if evals[1] > 1e-9 && evals[0] < 0.65 * evals[1] {
            build_orthonormal_frame(evecs[0], Some(evecs[2]))
        } else {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        }
    } else {
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    };

    (center, r_extent, frame)
}

/// Cast a deterministic, stratified quasi-random sightline survey across any loaded
/// [`GasSnapshot`] + [`SpatialIndex`] using `rayon` parallelism and exact SALSA Voronoi
/// bisector face-to-face integration.
pub fn cast_sightline_survey(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    cfg: &SurveyConfig,
) -> SurveyResult {
    let t0 = Instant::now();
    let n_rays = cfg.n_rays.clamp(MIN_SURVEY_RAYS, MAX_SURVEY_RAYS);
    let (center_kpc, r_extent, disk_frame) = resolve_center_extent_and_frame(snapshot);
    let [xhat, yhat, lhat] = disk_frame;

    let r_scale = if snapshot.meta.rvir_kpc.is_finite() && snapshot.meta.rvir_kpc > 0.0 {
        snapshot.meta.rvir_kpc
    } else if snapshot.meta.box_size_kpc.is_finite() && snapshot.meta.box_size_kpc > 0.0 {
        0.5 * snapshot.meta.box_size_kpc
    } else {
        r_extent.max(10.0)
    };

    let b_max_kpc = if cfg.b_max_kpc.is_finite() && cfg.b_max_kpc > 0.0 {
        cfg.b_max_kpc
    } else {
        (0.90 * r_scale).max(2.0)
    };
    let b_min_kpc = if cfg.b_min_kpc.is_finite() && cfg.b_min_kpc > 0.0 {
        cfg.b_min_kpc.min(b_max_kpc * 0.95)
    } else {
        (0.05 * b_max_kpc).max(1.0).min(b_max_kpc * 0.25)
    };

    if snapshot.is_empty() {
        return SurveyResult {
            entries: Vec::new(),
            n_rays: 0,
            b_min_kpc,
            b_max_kpc,
            seed: cfg.seed,
            model: cfg.ionization_model.id().to_string(),
            model_label: cfg.ionization_model.label().to_string(),
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            disk_frame,
            center_kpc,
        };
    }

    // Span the full halo depth along the edge-on line of sight `yhat` without wasting steps
    // far outside the loaded cell extent.
    let box_half = if snapshot.meta.box_size_kpc.is_finite() && snapshot.meta.box_size_kpc > 0.0 {
        0.5 * snapshot.meta.box_size_kpc
    } else {
        r_extent
    };
    let half_len_kpc = box_half
        .max(1.15 * r_scale)
        .max(1.25 * b_max_kpc)
        .min((r_extent * 1.15).max(1.25 * b_max_kpc));
    let length_kpc = 2.0 * half_len_kpc;

    struct RayPlan {
        idx: usize,
        b_kpc: f64,
        az_deg: f64,
        p0_kpc: [f64; 3],
        p1_kpc: [f64; 3],
    }

    // Pre-generate deterministic stratified impact parameters & golden-angle azimuths
    let mut rng = SplitMix64::new(cfg.seed ^ 0x5A41_5256_4559_0001);
    let az_offset = rng.next_f64() * 360.0;
    let mut ray_plans: Vec<RayPlan> = Vec::with_capacity(n_rays);
    let b_span = (b_max_kpc - b_min_kpc).max(0.0);

    for i in 0..n_rays {
        let jitter_r = (rng.next_f64() - 0.5) * 0.6;
        let u_b = ((i as f64) + 0.5 + jitter_r) / (n_rays as f64);
        let b_kpc = b_min_kpc + u_b.clamp(0.0, 1.0) * b_span;
        let az_deg = (az_offset + (i as f64) * GOLDEN_ANGLE_DEG).rem_euclid(360.0);
        let az_rad = az_deg.to_radians();
        let (sa, ca) = az_rad.sin_cos();

        let closest = [
            center_kpc[0] + b_kpc * (ca * xhat[0] + sa * lhat[0]),
            center_kpc[1] + b_kpc * (ca * xhat[1] + sa * lhat[1]),
            center_kpc[2] + b_kpc * (ca * xhat[2] + sa * lhat[2]),
        ];
        let p0_kpc = [
            closest[0] - half_len_kpc * yhat[0],
            closest[1] - half_len_kpc * yhat[1],
            closest[2] - half_len_kpc * yhat[2],
        ];
        let p1_kpc = [
            closest[0] + half_len_kpc * yhat[0],
            closest[1] + half_len_kpc * yhat[1],
            closest[2] + half_len_kpc * yhat[2],
        ];
        ray_plans.push(RayPlan {
            idx: i,
            b_kpc,
            az_deg,
            p0_kpc,
            p1_kpc,
        });
    }

    let z_red = snapshot.meta.redshift;
    let model = cfg.ionization_model;
    let dir = yhat;

    // Parallelize across sightlines via Rayon with zero nested thread contention
    let entries: Vec<SurveyRayEntry> = ray_plans
        .into_par_iter()
        .map(|plan| {
            let RayPlan {
                idx,
                b_kpc,
                az_deg,
                p0_kpc,
                p1_kpc,
            } = plan;
            let segments = index.trace_voronoi_bisector(snapshot, p0_kpc, dir, length_kpc);
            let mut col_cm2 = [0.0_f64; NUM_IONS];
            let mut total_nh_cm2 = 0.0_f64;
            let mut peak_nh_cm3 = 0.0_f64;
            let mut peak_temp_k = 0.0_f64;

            for &(cell_idx, _s_mid, dl_kpc) in &segments {
                let nh = snapshot.nh_cm3[cell_idx] as f64;
                let temp = snapshot.temp_k[cell_idx] as f64;
                let z_met = snapshot.metallicity_zsun[cell_idx] as f64;
                if nh.is_finite() && nh > peak_nh_cm3 {
                    peak_nh_cm3 = nh;
                }
                if temp.is_finite() && temp > peak_temp_k {
                    peak_temp_k = temp;
                }
                let dl_cm = dl_kpc * KPC_TO_CM;
                total_nh_cm2 += nh * dl_cm;
                let dens = all_16_ion_densities_with_model(nh, temp, z_met, z_red, model);
                for k in 0..NUM_IONS {
                    col_cm2[k] += dens[k] * dl_cm;
                }
            }

            let mut log_n = BTreeMap::new();
            for &ion in &ALL_IONS {
                let spec = ion.spec();
                let val = col_cm2[ion.index()];
                let log_val = if val.is_finite() && val > MIN_LOG_N_FLOOR_CM2 {
                    val.log10()
                } else {
                    MIN_LOG_N_FLOOR_CM2.log10()
                };
                log_n.insert(spec.name.to_string(), log_val);
            }

            let b_tag = b_kpc.round().clamp(0.0, 9999.0) as u32;
            let az_tag = (az_deg.round() as i64).rem_euclid(360) as u32;
            let id = format!("local_b{b_tag:03}_a{az_tag:03}_r{:03}", idx + 1);

            SurveyRayEntry {
                id,
                b_kpc,
                az_deg,
                inclination_deg: 90.0,
                orientation: "edge-on".to_string(),
                p0_kpc,
                p1_kpc,
                log_n,
                total_nh_cm2,
                peak_nh_cm3,
                peak_temp_k,
                num_cells: segments.len(),
                covered_path_kpc: segments.iter().map(|s| s.2).sum(),
            }
        })
        .collect();

    SurveyResult {
        n_rays: entries.len(),
        entries,
        b_min_kpc,
        b_max_kpc,
        seed: cfg.seed,
        model: model.id().to_string(),
        model_label: model.label().to_string(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        disk_frame,
        center_kpc,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kinematics::fold_azimuth_deg;

    fn median_of(mut vals: Vec<f64>) -> f64 {
        vals.sort_by(|a, b| a.total_cmp(b));
        let n = vals.len();
        if n == 0 {
            0.0
        } else if n % 2 == 1 {
            vals[n / 2]
        } else {
            0.5 * (vals[n / 2 - 1] + vals[n / 2])
        }
    }

    #[test]
    fn test_survey_deterministic_reproducibility_and_clamping() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(24_000, 42);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let cfg = SurveyConfig {
            n_rays: 36,
            b_min_kpc: 10.0,
            b_max_kpc: 190.0,
            seed: 9001,
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let r1 = cast_sightline_survey(&snap, &index, &cfg);
        let r2 = cast_sightline_survey(&snap, &index, &cfg);

        assert_eq!(r1.n_rays, 36);
        assert_eq!(r1.entries.len(), 36);
        assert_eq!(r2.entries.len(), 36);
        assert_eq!(r1.model, "c17-fg11");

        for (a, b) in r1.entries.iter().zip(r2.entries.iter()) {
            assert_eq!(a.id, b.id);
            assert!((a.b_kpc - b.b_kpc).abs() < 1e-12);
            assert!((a.az_deg - b.az_deg).abs() < 1e-12);
            assert_eq!(a.p0_kpc, b.p0_kpc);
            assert_eq!(a.p1_kpc, b.p1_kpc);
            assert_eq!(a.log_n.len(), NUM_IONS);
            for (ion, &val_a) in &a.log_n {
                let val_b = b.log_n[ion];
                assert!(val_a.is_finite() && val_a >= 6.0);
                assert!((val_a - val_b).abs() < 1e-12, "Non-deterministic logN for {ion}");
            }
        }

        // Clamping lower bound (below MIN_SURVEY_RAYS -> 8)
        let small = cast_sightline_survey(
            &snap,
            &index,
            &SurveyConfig {
                n_rays: 2,
                ..cfg
            },
        );
        assert_eq!(small.n_rays, MIN_SURVEY_RAYS);
    }

    #[test]
    fn test_survey_radial_azimuthal_coverage_and_monotonic_inner_gt_outer() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(32_000, 101);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let cfg = SurveyConfig {
            n_rays: 64,
            b_min_kpc: 8.0,
            b_max_kpc: 195.0,
            seed: DEFAULT_SURVEY_SEED,
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let res = cast_sightline_survey(&snap, &index, &cfg);
        assert_eq!(res.n_rays, 64);

        // Verify radial span covers inner to outer halo
        let b_min_obs = res
            .entries
            .iter()
            .map(|e| e.b_kpc)
            .fold(f64::INFINITY, f64::min);
        let b_max_obs = res
            .entries
            .iter()
            .map(|e| e.b_kpc)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!((8.0..20.0).contains(&b_min_obs), "b_min_obs={b_min_obs}");
        assert!((180.0..=195.0).contains(&b_max_obs), "b_max_obs={b_max_obs}");

        // Verify uniform azimuthal coverage across all 4 quadrants AND both Major (0-30) & Minor (60-90) cones
        let mut quadrants = [0usize; 4];
        let mut major_count = 0usize;
        let mut minor_count = 0usize;
        for e in &res.entries {
            assert!((0.0..360.0).contains(&e.az_deg));
            let q = ((e.az_deg / 90.0).floor() as usize).min(3);
            quadrants[q] += 1;
            let phi = fold_azimuth_deg(e.az_deg);
            if phi <= 30.0 {
                major_count += 1;
            } else if phi >= 60.0 {
                minor_count += 1;
            }
            assert!(e.peak_nh_cm3.is_finite() && e.peak_nh_cm3 > 0.0);
            assert!(e.peak_temp_k.is_finite() && e.peak_temp_k > 0.0);
            assert!(e.total_nh_cm2.is_finite() && e.total_nh_cm2 > 0.0);
            assert_eq!(e.log_n.len(), NUM_IONS);
        }
        for (qi, &cnt) in quadrants.iter().enumerate() {
            assert!(cnt >= 12, "Quadrant {qi} under-sampled: {cnt}/64");
        }
        assert!(major_count >= 16, "Major cone (0-30 deg) under-sampled: {major_count}/64");
        assert!(minor_count >= 16, "Minor cone (60-90 deg) under-sampled: {minor_count}/64");

        // Verify monotonic physical CGM decline: inner (b < 60 kpc) median > outer (b > 130 kpc) median
        let inner_hi: Vec<f64> = res
            .entries
            .iter()
            .filter(|e| e.b_kpc < 60.0)
            .map(|e| e.log_n["HI"])
            .collect();
        let outer_hi: Vec<f64> = res
            .entries
            .iter()
            .filter(|e| e.b_kpc > 130.0)
            .map(|e| e.log_n["HI"])
            .collect();
        let inner_ovi: Vec<f64> = res
            .entries
            .iter()
            .filter(|e| e.b_kpc < 60.0)
            .map(|e| e.log_n["OVI"])
            .collect();
        let outer_ovi: Vec<f64> = res
            .entries
            .iter()
            .filter(|e| e.b_kpc > 130.0)
            .map(|e| e.log_n["OVI"])
            .collect();
        let med_in_hi = median_of(inner_hi);
        let med_out_hi = median_of(outer_hi);
        let med_in_ovi = median_of(inner_ovi);
        let med_out_ovi = median_of(outer_ovi);
        assert!(
            med_in_hi > med_out_hi,
            "Inner CGM H I median ({med_in_hi:.2}) should exceed outer ({med_out_hi:.2})"
        );
        assert!(
            med_in_ovi > med_out_ovi,
            "Inner CGM O VI median ({med_in_ovi:.2}) should exceed outer ({med_out_ovi:.2})"
        );

        // Verify c23-fg20 model produces distinct valid results
        let res_c23 = cast_sightline_survey(
            &snap,
            &index,
            &SurveyConfig {
                n_rays: 16,
                ionization_model: IonizationModel::Cloudy23Fg20,
                ..cfg
            },
        );
        assert_eq!(res_c23.model, "c23-fg20");
        assert_eq!(res_c23.entries.len(), 16);
        assert!(res_c23.entries.iter().all(|e| e.log_n.len() == NUM_IONS));
    }
}
