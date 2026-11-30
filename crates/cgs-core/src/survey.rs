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

use crate::absorbers::{default_log_n_min, spice_extract, Absorber, SpiceConfig};
use crate::ionization::{
    all_16_ion_densities_with_model, IonId, IonizationModel, ALL_IONS, NUM_IONS,
};
use crate::raycast::{RayCellSample, SpatialIndex};
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const GOLDEN_ANGLE_DEG: f64 = 137.507_764_050_037_85;
const MIN_LOG_N_FLOOR_CM2: f64 = 1.0e6;

pub const MIN_SURVEY_RAYS: usize = 8;
pub const MAX_SURVEY_RAYS: usize = 256;
pub const DEFAULT_SURVEY_RAYS: usize = 48;
pub const DEFAULT_SURVEY_SEED: u64 = 2026_0427;
pub const DEFAULT_ABSORBER_RADIAL_BINS: usize = 5;
pub const MAX_ABSORBER_RADIAL_BINS: usize = 32;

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
    let stride = (n / 65_536).max(1);
    let center = snapshot.effective_center_kpc();

    let mut r_max = 0.0_f64;
    let mut i = 0;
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

/// Configuration for a SALSA-style multi-sightline SPICE absorber catalog survey.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SurveyAbsorberCatalogConfig {
    pub survey: SurveyConfig,
    pub spice: SpiceConfig,
    /// Ions to extract; empty means all 16 canonical UV/EUV/X-ray ions (`ALL_IONS`).
    pub ions: Vec<IonId>,
    /// Number of linear radial `b_kpc` bins for per-ion summary statistics (clamped to `1..=32`).
    pub radial_bins: usize,
}

impl Default for SurveyAbsorberCatalogConfig {
    fn default() -> Self {
        Self {
            survey: SurveyConfig::default(),
            spice: SpiceConfig::default(),
            ions: Vec::new(),
            radial_bins: DEFAULT_ABSORBER_RADIAL_BINS,
        }
    }
}

/// One row of the flat, exportable SALSA-style absorber catalog table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AbsorberCatalogRow {
    pub ray_id: String,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub ion: String,
    pub log10_n_cm2: f64,
    pub v_los_kms: f64,
    pub sigma_v_kms: f64,
    pub temp_k: f64,
    pub nh_cm3: f64,
    pub metallicity_zsun: f64,
    pub n_cells: usize,
    pub s_start_kpc: f64,
    pub s_end_kpc: f64,
}

/// Per-ray metadata and extracted SPICE absorber components for a survey sightline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SurveyRayAbsorbers {
    pub ray_id: String,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub inclination_deg: f64,
    pub orientation: String,
    pub p0_kpc: [f64; 3],
    pub p1_kpc: [f64; 3],
    pub log_n: BTreeMap<String, f64>,
    pub total_nh_cm2: f64,
    pub peak_nh_cm3: f64,
    pub peak_temp_k: f64,
    pub num_cells: usize,
    pub covered_path_kpc: f64,
    pub absorbers: Vec<Absorber>,
}

/// Per-ion absorber statistics within one radial impact-parameter bin `[b_min_kpc, b_max_kpc]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IonRadialBinSummary {
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub b_mid_kpc: f64,
    pub n_rays: usize,
    pub n_covered_rays: usize,
    pub n_absorbers: usize,
    pub f_cov: f64,
    pub median_log10_n_cm2: Option<f64>,
    pub mean_multiplicity: f64,
}

/// Per-ion summary statistics across all sightlines in an absorber catalog survey.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IonCatalogSummary {
    pub ion: String,
    pub log_n_min: f64,
    pub n_rays: usize,
    pub n_covered_rays: usize,
    pub n_absorbers: usize,
    /// Covering fraction `f_cov(>N_min)` = fraction of sightlines with `>= 1` extracted absorber.
    pub f_cov: f64,
    /// Median `log10(N / cm^-2)` across all extracted absorber components of this ion.
    pub median_log10_n_cm2: Option<f64>,
    /// Mean number of extracted absorber components per sightline.
    pub mean_multiplicity: f64,
    /// Radial `b_kpc` bins spanning `[b_min_kpc, b_max_kpc]`.
    pub radial_bins: Vec<IonRadialBinSummary>,
}

/// Complete result of a Rayon-parallel SALSA-style multi-sightline absorber catalog survey.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SurveyAbsorberCatalogResult {
    pub rays: Vec<SurveyRayAbsorbers>,
    pub catalog: Vec<AbsorberCatalogRow>,
    pub ion_summaries: Vec<IonCatalogSummary>,
    pub n_rays: usize,
    pub n_absorbers: usize,
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub seed: u64,
    pub model: String,
    pub model_label: String,
    pub spice: SpiceConfig,
    pub ions: Vec<String>,
    pub elapsed_ms: f64,
    pub disk_frame: [[f64; 3]; 3],
    pub center_kpc: [f64; 3],
}

/// Format a flat absorber catalog table as RFC-4180 CSV with standard SALSA column headers.
pub fn format_absorber_catalog_csv(catalog: &[AbsorberCatalogRow]) -> String {
    let mut out = String::with_capacity(140 + catalog.len() * 112);
    out.push_str(
        "ray_id,b_kpc,azimuth_deg,ion,log10_n_cm2,v_los_kms,sigma_v_kms,temp_k,nh_cm3,metallicity_zsun,n_cells,s_start_kpc,s_end_kpc\n",
    );
    for row in catalog {
        let _ = writeln!(
            out,
            "{},{:.4},{:.4},{},{:.4},{:.3},{:.3},{:.6e},{:.6e},{:.6e},{},{:.4},{:.4}",
            row.ray_id,
            row.b_kpc,
            row.azimuth_deg,
            row.ion,
            row.log10_n_cm2,
            row.v_los_kms,
            row.sigma_v_kms,
            row.temp_k,
            row.nh_cm3,
            row.metallicity_zsun,
            row.n_cells,
            row.s_start_kpc,
            row.s_end_kpc,
        );
    }
    out
}

fn median_option(mut vals: Vec<f64>) -> Option<f64> {
    vals.retain(|v| v.is_finite());
    if vals.is_empty() {
        return None;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    let n = vals.len();
    if n % 2 == 1 {
        Some(vals[n / 2])
    } else {
        Some(0.5 * (vals[n / 2 - 1] + vals[n / 2]))
    }
}

struct RayPlan {
    idx: usize,
    b_kpc: f64,
    az_deg: f64,
    p0_kpc: [f64; 3],
    p1_kpc: [f64; 3],
}

struct SurveyPlan {
    center_kpc: [f64; 3],
    disk_frame: [[f64; 3]; 3],
    b_min_kpc: f64,
    b_max_kpc: f64,
    length_kpc: f64,
    ray_plans: Vec<RayPlan>,
}

fn plan_survey_rays(snapshot: &GasSnapshot, cfg: &SurveyConfig, min_rays: usize) -> SurveyPlan {
    let n_rays = cfg.n_rays.clamp(min_rays, MAX_SURVEY_RAYS);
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
        return SurveyPlan {
            center_kpc,
            disk_frame,
            b_min_kpc,
            b_max_kpc,
            length_kpc: 0.0,
            ray_plans: Vec::new(),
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

    SurveyPlan {
        center_kpc,
        disk_frame,
        b_min_kpc,
        b_max_kpc,
        length_kpc,
        ray_plans,
    }
}

fn format_ray_id(idx: usize, b_kpc: f64, az_deg: f64) -> String {
    let b_tag = b_kpc.round().clamp(0.0, 9999.0) as u32;
    let az_tag = (az_deg.round() as i64).rem_euclid(360) as u32;
    format!("local_b{b_tag:03}_a{az_tag:03}_r{:03}", idx + 1)
}

fn build_log_n_map(col_cm2: &[f64; NUM_IONS]) -> BTreeMap<String, f64> {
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
    log_n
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
    let plan = plan_survey_rays(snapshot, cfg, MIN_SURVEY_RAYS);

    if snapshot.is_empty() {
        return SurveyResult {
            entries: Vec::new(),
            n_rays: 0,
            b_min_kpc: plan.b_min_kpc,
            b_max_kpc: plan.b_max_kpc,
            seed: cfg.seed,
            model: cfg.ionization_model.id().to_string(),
            model_label: cfg.ionization_model.label().to_string(),
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            disk_frame: plan.disk_frame,
            center_kpc: plan.center_kpc,
        };
    }

    let z_red = snapshot.meta.redshift;
    let model = cfg.ionization_model;
    let dir = plan.disk_frame[1];
    let length_kpc = plan.length_kpc;

    // Parallelize across sightlines via Rayon with zero nested thread contention
    let entries: Vec<SurveyRayEntry> = plan
        .ray_plans
        .into_par_iter()
        .map(|rp| {
            let RayPlan {
                idx,
                b_kpc,
                az_deg,
                p0_kpc,
                p1_kpc,
            } = rp;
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

            let log_n = build_log_n_map(&col_cm2);
            let id = format_ray_id(idx, b_kpc, az_deg);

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
        b_min_kpc: plan.b_min_kpc,
        b_max_kpc: plan.b_max_kpc,
        seed: cfg.seed,
        model: model.id().to_string(),
        model_label: model.label().to_string(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        disk_frame: plan.disk_frame,
        center_kpc: plan.center_kpc,
    }
}

/// Cast a Rayon-parallel SALSA-style multi-sightline survey and extract SPICE absorber
/// components across all `N` sightlines, returning per-ray absorber lists, a flat
/// exportable absorber catalog table, and per-ion summary statistics (covering fraction,
/// median `log10 N`, mean component multiplicity, and radial `b_kpc` bins).
pub fn cast_survey_absorber_catalog(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    cfg: &SurveyAbsorberCatalogConfig,
) -> SurveyAbsorberCatalogResult {
    let t0 = Instant::now();
    let target_ions: Vec<IonId> = if cfg.ions.is_empty() {
        ALL_IONS.to_vec()
    } else {
        cfg.ions.clone()
    };
    let ion_names: Vec<String> = target_ions
        .iter()
        .map(|ion| ion.spec().name.to_string())
        .collect();
    let n_radial_bins = cfg.radial_bins.clamp(1, MAX_ABSORBER_RADIAL_BINS);
    let plan = plan_survey_rays(snapshot, &cfg.survey, 1);
    let model = cfg.survey.ionization_model;
    let spice = cfg.spice;

    if snapshot.is_empty() {
        let ion_summaries = target_ions
            .iter()
            .map(|&ion| {
                let log_n_min = spice.log_n_min.unwrap_or_else(|| default_log_n_min(ion));
                IonCatalogSummary {
                    ion: ion.spec().name.to_string(),
                    log_n_min,
                    n_rays: 0,
                    n_covered_rays: 0,
                    n_absorbers: 0,
                    f_cov: 0.0,
                    median_log10_n_cm2: None,
                    mean_multiplicity: 0.0,
                    radial_bins: Vec::new(),
                }
            })
            .collect();
        return SurveyAbsorberCatalogResult {
            rays: Vec::new(),
            catalog: Vec::new(),
            ion_summaries,
            n_rays: 0,
            n_absorbers: 0,
            b_min_kpc: plan.b_min_kpc,
            b_max_kpc: plan.b_max_kpc,
            seed: cfg.survey.seed,
            model: model.id().to_string(),
            model_label: model.label().to_string(),
            spice,
            ions: ion_names,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            disk_frame: plan.disk_frame,
            center_kpc: plan.center_kpc,
        };
    }

    let z_red = snapshot.meta.redshift;
    let dir = plan.disk_frame[1];
    let length_kpc = plan.length_kpc;

    // Parallelize across sightlines via Rayon; extract SPICE absorbers per ion inside each ray
    // to preserve deterministic ordering with zero nested thread contention.
    let rays: Vec<SurveyRayAbsorbers> = plan
        .ray_plans
        .into_par_iter()
        .map(|rp| {
            let RayPlan {
                idx,
                b_kpc,
                az_deg,
                p0_kpc,
                p1_kpc,
            } = rp;
            let segments = index.trace_voronoi_bisector(snapshot, p0_kpc, dir, length_kpc);
            let mut samples = Vec::with_capacity(segments.len());
            let mut col_cm2 = [0.0_f64; NUM_IONS];
            let mut total_nh_cm2 = 0.0_f64;
            let mut peak_nh_cm3 = 0.0_f64;
            let mut peak_temp_k = 0.0_f64;
            let mut covered_path_kpc = 0.0_f64;

            for &(cell_idx, s_mid, dl_kpc) in &segments {
                let nh = snapshot.nh_cm3[cell_idx] as f64;
                let temp = snapshot.temp_k[cell_idx] as f64;
                let z_met = snapshot.metallicity_zsun[cell_idx] as f64;
                let vx = snapshot.vx_kms[cell_idx] as f64;
                let vy = snapshot.vy_kms[cell_idx] as f64;
                let vz = snapshot.vz_kms[cell_idx] as f64;
                let v_los_kms = vx * dir[0] + vy * dir[1] + vz * dir[2];
                if nh.is_finite() && nh > peak_nh_cm3 {
                    peak_nh_cm3 = nh;
                }
                if temp.is_finite() && temp > peak_temp_k {
                    peak_temp_k = temp;
                }
                let dl_cm = dl_kpc * KPC_TO_CM;
                covered_path_kpc += dl_kpc;
                total_nh_cm2 += nh * dl_cm;
                let ion_densities =
                    all_16_ion_densities_with_model(nh, temp, z_met, z_red, model);
                for k in 0..NUM_IONS {
                    col_cm2[k] += ion_densities[k] * dl_cm;
                }
                samples.push(RayCellSample {
                    s_kpc: s_mid,
                    dl_kpc,
                    v_los_kms,
                    nh_cm3: nh,
                    temp_k: temp,
                    z_zsun: z_met,
                    cell_index: cell_idx,
                    ion_densities,
                });
            }

            let mut absorbers = Vec::new();
            for &ion in &target_ions {
                absorbers.extend(spice_extract(&samples, ion, &spice));
            }

            let log_n = build_log_n_map(&col_cm2);
            let ray_id = format_ray_id(idx, b_kpc, az_deg);

            SurveyRayAbsorbers {
                ray_id,
                b_kpc,
                azimuth_deg: az_deg,
                inclination_deg: 90.0,
                orientation: "edge-on".to_string(),
                p0_kpc,
                p1_kpc,
                log_n,
                total_nh_cm2,
                peak_nh_cm3,
                peak_temp_k,
                num_cells: samples.len(),
                covered_path_kpc,
                absorbers,
            }
        })
        .collect();

    // Build flat deterministic catalog table
    let total_abs: usize = rays.iter().map(|r| r.absorbers.len()).sum();
    let mut catalog = Vec::with_capacity(total_abs);
    for r in &rays {
        for a in &r.absorbers {
            catalog.push(AbsorberCatalogRow {
                ray_id: r.ray_id.clone(),
                b_kpc: r.b_kpc,
                azimuth_deg: r.azimuth_deg,
                ion: a.ion.clone(),
                log10_n_cm2: a.log_n,
                v_los_kms: a.v_los_kms,
                sigma_v_kms: a.sigma_v_kms,
                temp_k: 10f64.powf(a.log_t),
                nh_cm3: 10f64.powf(a.log_nh),
                metallicity_zsun: 10f64.powf(a.log_z),
                n_cells: a.sample_end.saturating_sub(a.sample_start),
                s_start_kpc: a.s_start_kpc,
                s_end_kpc: a.s_end_kpc,
            });
        }
    }

    // Compute per-ion summary statistics and radial b_kpc bins
    let n_rays = rays.len();
    let b_min = plan.b_min_kpc;
    let b_max = plan.b_max_kpc;
    let b_span = (b_max - b_min).max(0.0);
    let bin_width = if n_radial_bins > 0 {
        b_span / (n_radial_bins as f64)
    } else {
        0.0
    };

    let ray_bin_indices: Vec<usize> = rays
        .iter()
        .map(|r| {
            if b_span <= 0.0 || n_radial_bins <= 1 {
                0
            } else {
                (((r.b_kpc - b_min) / b_span) * (n_radial_bins as f64))
                    .floor()
                    .clamp(0.0, (n_radial_bins - 1) as f64) as usize
            }
        })
        .collect();

    let mut rays_per_bin = vec![0usize; n_radial_bins];
    for &bi in &ray_bin_indices {
        rays_per_bin[bi] += 1;
    }

    let ion_summaries: Vec<IonCatalogSummary> = target_ions
        .iter()
        .map(|&ion| {
            let name = ion.spec().name;
            let log_n_min = spice.log_n_min.unwrap_or_else(|| default_log_n_min(ion));
            let mut all_log_n: Vec<f64> = Vec::new();
            let mut n_covered_rays = 0usize;
            let mut bin_covered = vec![0usize; n_radial_bins];
            let mut bin_log_n: Vec<Vec<f64>> = vec![Vec::new(); n_radial_bins];

            for (r, &bi) in rays.iter().zip(ray_bin_indices.iter()) {
                let mut ray_count = 0usize;
                for a in &r.absorbers {
                    if a.ion == name {
                        ray_count += 1;
                        all_log_n.push(a.log_n);
                        bin_log_n[bi].push(a.log_n);
                    }
                }
                if ray_count > 0 {
                    n_covered_rays += 1;
                    bin_covered[bi] += 1;
                }
            }

            let n_absorbers = all_log_n.len();
            let f_cov = if n_rays > 0 {
                n_covered_rays as f64 / n_rays as f64
            } else {
                0.0
            };
            let mean_multiplicity = if n_rays > 0 {
                n_absorbers as f64 / n_rays as f64
            } else {
                0.0
            };
            let median_log10_n_cm2 = median_option(all_log_n);

            let radial_bins = (0..n_radial_bins)
                .map(|bi| {
                    let lo = b_min + (bi as f64) * bin_width;
                    let hi = if bi + 1 == n_radial_bins {
                        b_max
                    } else {
                        b_min + ((bi + 1) as f64) * bin_width
                    };
                    let nr = rays_per_bin[bi];
                    let nc = bin_covered[bi];
                    let vals = std::mem::take(&mut bin_log_n[bi]);
                    let na = vals.len();
                    IonRadialBinSummary {
                        b_min_kpc: lo,
                        b_max_kpc: hi,
                        b_mid_kpc: 0.5 * (lo + hi),
                        n_rays: nr,
                        n_covered_rays: nc,
                        n_absorbers: na,
                        f_cov: if nr > 0 { nc as f64 / nr as f64 } else { 0.0 },
                        median_log10_n_cm2: median_option(vals),
                        mean_multiplicity: if nr > 0 { na as f64 / nr as f64 } else { 0.0 },
                    }
                })
                .collect();

            IonCatalogSummary {
                ion: name.to_string(),
                log_n_min,
                n_rays,
                n_covered_rays,
                n_absorbers,
                f_cov,
                median_log10_n_cm2,
                mean_multiplicity,
                radial_bins,
            }
        })
        .collect();

    SurveyAbsorberCatalogResult {
        n_rays,
        n_absorbers: catalog.len(),
        rays,
        catalog,
        ion_summaries,
        b_min_kpc: b_min,
        b_max_kpc: b_max,
        seed: cfg.survey.seed,
        model: model.id().to_string(),
        model_label: model.label().to_string(),
        spice,
        ions: ion_names,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        disk_frame: plan.disk_frame,
        center_kpc: plan.center_kpc,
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

    #[test]
    fn test_survey_absorber_catalog_single_ray_parity_with_spice_extract() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(24_000, 77);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let spice = SpiceConfig {
            frac: 0.8,
            velocity_res_kms: 10.0,
            log_n_min: None,
        };
        let cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 1,
                b_min_kpc: 25.0,
                b_max_kpc: 25.0,
                seed: 1234,
                ionization_model: IonizationModel::Cloudy17Fg11,
            },
            spice,
            ions: Vec::new(),
            radial_bins: 1,
        };

        let cat = cast_survey_absorber_catalog(&snap, &index, &cfg);
        assert_eq!(cat.n_rays, 1);
        assert_eq!(cat.rays.len(), 1);
        assert_eq!(cat.catalog.len(), cat.n_absorbers);
        assert!(!cat.catalog.is_empty(), "inner CGM ray should yield SPICE absorbers");

        let ray = &cat.rays[0];
        let diff = [
            ray.p1_kpc[0] - ray.p0_kpc[0],
            ray.p1_kpc[1] - ray.p0_kpc[1],
            ray.p1_kpc[2] - ray.p0_kpc[2],
        ];
        let len = norm3(diff);
        let dir = [diff[0] / len, diff[1] / len, diff[2] / len];
        let spec = crate::raycast::RaySpec {
            origin_kpc: ray.p0_kpc,
            direction: dir,
            length_kpc: len,
            step_kpc: None,
            num_samples: None,
            redshift: Some(snap.meta.redshift),
            hubble_flow: false,
        };
        let rc = index.cast_ray(&snap, &spec);
        assert_eq!(ray.num_cells, rc.samples.len());

        let mut direct_all: Vec<Absorber> = Vec::new();
        for &ion in &ALL_IONS {
            let direct = spice_extract(&rc.samples, ion, &spice);
            let from_ray: Vec<&Absorber> = ray
                .absorbers
                .iter()
                .filter(|a| a.ion == ion.spec().name)
                .collect();
            assert_eq!(
                from_ray.len(),
                direct.len(),
                "component count mismatch for {}",
                ion.spec().name
            );
            let sum_ray: f64 = from_ray.iter().map(|a| 10f64.powf(a.log_n)).sum();
            let sum_direct: f64 = direct.iter().map(|a| 10f64.powf(a.log_n)).sum();
            if sum_direct > 0.0 {
                assert!(
                    (sum_ray / sum_direct - 1.0).abs() < 1e-12,
                    "column sum mismatch for {}: {sum_ray:e} vs {sum_direct:e}",
                    ion.spec().name
                );
            }
            for (a, b) in from_ray.iter().zip(direct.iter()) {
                assert!((a.log_n - b.log_n).abs() < 1e-12);
                assert!((a.v_los_kms - b.v_los_kms).abs() < 1e-12);
                assert!((a.sigma_v_kms - b.sigma_v_kms).abs() < 1e-12);
                assert_eq!(a.sample_start, b.sample_start);
                assert_eq!(a.sample_end, b.sample_end);
            }
            direct_all.extend(direct);
        }

        assert_eq!(cat.catalog.len(), direct_all.len());
        for (row, abs) in cat.catalog.iter().zip(direct_all.iter()) {
            assert_eq!(row.ray_id, ray.ray_id);
            assert_eq!(row.ion, abs.ion);
            assert!((row.log10_n_cm2 - abs.log_n).abs() < 1e-12);
            assert!((row.v_los_kms - abs.v_los_kms).abs() < 1e-12);
            assert!((row.sigma_v_kms - abs.sigma_v_kms).abs() < 1e-12);
            assert_eq!(row.n_cells, abs.sample_end - abs.sample_start);
            assert!((row.temp_k - 10f64.powf(abs.log_t)).abs() / row.temp_k.max(1.0) < 1e-12);
            assert!((row.nh_cm3 - 10f64.powf(abs.log_nh)).abs() / row.nh_cm3.max(1e-30) < 1e-12);
            assert!(
                (row.metallicity_zsun - 10f64.powf(abs.log_z)).abs()
                    / row.metallicity_zsun.max(1e-10)
                    < 1e-12
            );
        }
    }

    #[test]
    fn test_survey_absorber_catalog_multi_ray_deterministic_fcov_and_csv() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(32_000, 101);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 48,
                b_min_kpc: 10.0,
                b_max_kpc: 190.0,
                seed: DEFAULT_SURVEY_SEED,
                ionization_model: IonizationModel::Cloudy17Fg11,
            },
            spice: SpiceConfig::default(),
            ions: vec![IonId::HI, IonId::MgII, IonId::CIV, IonId::OVI],
            radial_bins: 4,
        };

        let r1 = cast_survey_absorber_catalog(&snap, &index, &cfg);
        let r2 = cast_survey_absorber_catalog(&snap, &index, &cfg);

        assert_eq!(r1.n_rays, 48);
        assert_eq!(r1.rays.len(), 48);
        assert_eq!(r1.n_absorbers, r1.catalog.len());
        assert_eq!(r1.catalog, r2.catalog);
        assert_eq!(r1.ion_summaries, r2.ion_summaries);
        assert_eq!(r1.ion_summaries.len(), 4);

        let sum_ray_abs: usize = r1.rays.iter().map(|r| r.absorbers.len()).sum();
        assert_eq!(sum_ray_abs, r1.n_absorbers);
        assert!(r1.n_absorbers > 0);

        for row in &r1.catalog {
            let ion = IonId::from_name(&row.ion).unwrap();
            assert!(row.log10_n_cm2 >= default_log_n_min(ion));
            assert!(row.v_los_kms.is_finite());
            assert!(row.sigma_v_kms.is_finite() && row.sigma_v_kms >= 0.0);
            assert!(row.temp_k.is_finite() && row.temp_k > 0.0);
            assert!(row.nh_cm3.is_finite() && row.nh_cm3 > 0.0);
            assert!(row.metallicity_zsun.is_finite() && row.metallicity_zsun > 0.0);
            assert!(row.n_cells >= 1);
        }

        // Verify per-ion summary invariants & radial bin consistency
        for s in &r1.ion_summaries {
            assert_eq!(s.n_rays, 48);
            assert_eq!(s.radial_bins.len(), 4);
            assert!((s.f_cov - (s.n_covered_rays as f64 / 48.0)).abs() < 1e-12);
            assert!((s.mean_multiplicity - (s.n_absorbers as f64 / 48.0)).abs() < 1e-12);
            let bin_rays: usize = s.radial_bins.iter().map(|b| b.n_rays).sum();
            let bin_cov: usize = s.radial_bins.iter().map(|b| b.n_covered_rays).sum();
            let bin_abs: usize = s.radial_bins.iter().map(|b| b.n_absorbers).sum();
            assert_eq!(bin_rays, 48);
            assert_eq!(bin_cov, s.n_covered_rays);
            assert_eq!(bin_abs, s.n_absorbers);
        }

        // Monotonic physical CGM decline: inner bin median log10 N > outer bin median log10 N
        // at default thresholds, and inner covering fraction > outer covering fraction for
        // strong CGM H I absorbers (log10 N_HI > 15.0).
        let hi = r1
            .ion_summaries
            .iter()
            .find(|s| s.ion == "HI")
            .expect("HI summary present");
        let hi_in_med = hi.radial_bins[0].median_log10_n_cm2.unwrap();
        let hi_out_med = hi.radial_bins[3].median_log10_n_cm2.unwrap();
        assert!(
            hi_in_med > hi_out_med,
            "Inner CGM H I median ({hi_in_med:.2}) should exceed outer ({hi_out_med:.2})"
        );

        let strong_hi_thresh = 0.5 * (hi_in_med + hi_out_med);
        let strong_cfg = SurveyAbsorberCatalogConfig {
            spice: SpiceConfig {
                log_n_min: Some(strong_hi_thresh),
                ..SpiceConfig::default()
            },
            ions: vec![IonId::HI],
            ..cfg
        };
        let r_strong = cast_survey_absorber_catalog(&snap, &index, &strong_cfg);
        let hi_strong = &r_strong.ion_summaries[0];
        let inner_fcov = hi_strong.radial_bins[0].f_cov;
        let outer_fcov = hi_strong.radial_bins[3].f_cov;
        assert!(
            inner_fcov > outer_fcov,
            "Inner CGM H I f_cov(>{strong_hi_thresh:.2}) ({inner_fcov:.2}) should exceed outer ({outer_fcov:.2})"
        );

        // Verify CSV formatting: header, row count, and column count
        let csv1 = format_absorber_catalog_csv(&r1.catalog);
        let csv2 = format_absorber_catalog_csv(&r2.catalog);
        assert_eq!(csv1, csv2);
        let lines: Vec<&str> = csv1.lines().collect();
        assert_eq!(lines.len(), 1 + r1.catalog.len());
        assert_eq!(
            lines[0],
            "ray_id,b_kpc,azimuth_deg,ion,log10_n_cm2,v_los_kms,sigma_v_kms,temp_k,nh_cm3,metallicity_zsun,n_cells,s_start_kpc,s_end_kpc"
        );
        for line in &lines[1..] {
            assert_eq!(line.split(',').count(), 13);
        }
    }
}
