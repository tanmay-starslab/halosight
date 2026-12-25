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

use crate::absorbers::{spice_extract_with_report, Absorber, SpiceConfig};
use crate::ionization::{
    IonId, IonizationModel, ALL_IONS, NUM_IONS,
};
use crate::kinematics::wilson_ci68;
use crate::raycast::{
    absorption_path_length_dx, advance_redshift_proper, verified_periodic_box, RayCellSample,
    SpatialIndex,
};
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const GOLDEN_ANGLE_DEG: f64 = 137.507_764_050_037_85;
const MIN_LOG_N_FLOOR_CM2: f64 = 1.0e6;

pub const MIN_SURVEY_RAYS: usize = 1;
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
    /// Sightline estimator (default: kernel integral for data that records its kernel).
    #[serde(default)]
    pub estimator: crate::kernel_ray::RayEstimator,
}

impl Default for SurveyConfig {
    fn default() -> Self {
        Self {
            n_rays: DEFAULT_SURVEY_RAYS,
            b_min_kpc: 0.0,
            b_max_kpc: 0.0,
            seed: DEFAULT_SURVEY_SEED,
            ionization_model: IonizationModel::default(),
            estimator: crate::kernel_ray::RayEstimator::Auto,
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
    /// True when the sightline intersected the loaded gas domain (`covered_path_kpc > 0`).
    #[serde(default)]
    pub has_gas_coverage: bool,
    /// Ion names whose integrated column was at or below the floor (`10^6 cm^-2`) or had no gas
    /// coverage, so `log_n[ion]` represents a censored upper limit rather than a detected column.
    #[serde(default)]
    pub censored_ions: Vec<String>,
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
    /// Path-weighted per-axis CLOUDY LUT out-of-range clamp fractions aggregated across all rays.
    #[serde(default)]
    pub lut_out_of_range: crate::diagnostics::LutOutOfRange,
    /// Estimator every sightline of the table was computed with.
    #[serde(default)]
    pub estimator: crate::kernel_ray::EstimatorRecord,
    /// The star-forming gas rule the cells follow ([`GasSnapshot::cold_phase`]).
    #[serde(default)]
    pub cold_phase: String,
}

use crate::math_util::SplitMix64;

use crate::math_util::{cross3, dot3, normalize3};

/// Construct a right-handed orthonormal disk basis `(xhat, yhat, lhat)` from a spin axis `l_vec`
/// and optional preferred major-axis hint `x_hint`.
pub(crate) fn build_orthonormal_frame(l_vec: [f64; 3], x_hint: Option<[f64; 3]>) -> [[f64; 3]; 3] {
    let lhat = normalize3(l_vec).unwrap_or([0.0, 0.0, 1.0]);
    let mut x_cand = x_hint.and_then(|xh| {
        let xh_n = normalize3(xh)?;
        let proj = dot3(xh_n, lhat);
        let orth = [
            xh_n[0] - proj * lhat[0],
            xh_n[1] - proj * lhat[1],
            xh_n[2] - proj * lhat[2],
        ];
        let x1 = normalize3(orth)?;
        if dot3(x1, lhat).abs() > 1.0e-12 {
            // One modified Gram-Schmidt re-orthogonalization pass restores machine-precision
            // orthogonality when `x_hint` is nearly collinear with `lhat`
            // (Daniel, Gragg, Kaufman & Stewart 1976, Math. Comp. 30, 772;
            // Bjorck 1967, BIT 7, 1; Bjorck 1994, Linear Algebra Appl. 197-198, 297).
            let p2 = dot3(x1, lhat);
            normalize3([
                x1[0] - p2 * lhat[0],
                x1[1] - p2 * lhat[1],
                x1[2] - p2 * lhat[2],
            ])
        } else {
            Some(x1)
        }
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

#[inline]
fn periodic_delta(d: f64, l_box: f64) -> f64 {
    (d + 0.5 * l_box).rem_euclid(l_box) - 0.5 * l_box
}

/// Resolve the true halo center, radial extent, and orthonormal disk frame `(xhat, yhat, lhat)`
/// in the snapshot's actual `(x_kpc, y_kpc, z_kpc)` coordinate space.
fn resolve_center_extent_and_frame(
    snapshot: &GasSnapshot,
    periodic_box: Option<([f64; 3], f64)>,
) -> ([f64; 3], f64, [[f64; 3]; 3]) {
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
    let v_bulk = snapshot.bulk_velocity_kms();
    let l_periodic = periodic_box.map(|(_, l)| l).or_else(|| snapshot.periodic_box_kpc());
    let delta = |coord: f64, c: f64| -> f64 {
        let d = coord - c;
        match l_periodic {
            Some(l) if l > 0.0 => periodic_delta(d, l),
            _ => d,
        }
    };

    let mut r_max = 0.0_f64;
    let mut i = 0;
    while i < n {
        let dx = delta(snapshot.x_kpc[i] as f64, center[0]);
        let dy = delta(snapshot.y_kpc[i] as f64, center[1]);
        let dz = delta(snapshot.z_kpc[i] as f64, center[2]);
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
    let mut cov00 = 0.0_f64;
    let mut cov01 = 0.0_f64;
    let mut cov02 = 0.0_f64;
    let mut cov11 = 0.0_f64;
    let mut cov12 = 0.0_f64;
    let mut cov22 = 0.0_f64;
    let mut cov_w = 0.0_f64;

    i = 0;
    while i < n {
        let dx = delta(snapshot.x_kpc[i] as f64, center[0]);
        let dy = delta(snapshot.y_kpc[i] as f64, center[1]);
        let dz = delta(snapshot.z_kpc[i] as f64, center[2]);
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2.is_finite() && r2 <= r_inner2 {
            let m = (snapshot.mass_msun[i] as f64).max(1.0e-6);
            let vx = snapshot.vx_kms[i] as f64 - v_bulk[0];
            let vy = snapshot.vy_kms[i] as f64 - v_bulk[1];
            let vz = snapshot.vz_kms[i] as f64 - v_bulk[2];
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
            let mdx = m * dx;
            let mdy = m * dy;
            cov00 += mdx * dx;
            cov01 += mdx * dy;
            cov02 += mdx * dz;
            cov11 += mdy * dy;
            cov12 += mdy * dz;
            cov22 += m * dz * dz;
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

    // `meta.{xhat, yhat, lhat}` always records the disk basis in the current particle coordinate
    // space (`I_3` when a loader like `hdf5_mmap_bridge.py` pre-rotated particles into the disk
    // frame, with the pre-rotation basis preserved in `meta.file_to_local_basis`).
    let frame = if !meta_is_identity {
        let ml = meta_lhat.unwrap_or([0.0, 0.0, 1.0]);
        build_orthonormal_frame(ml, meta_xhat)
    } else if let Some(lm) = l_measured {
        if lm[2].abs() < 0.90 {
            build_orthonormal_frame(lm, None)
        } else {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        }
    } else if cov_w > 0.0 {
        let inv_cov_w = 1.0 / cov_w;
        let c01 = cov01 * inv_cov_w;
        let c02 = cov02 * inv_cov_w;
        let c12 = cov12 * inv_cov_w;
        let cov = [
            [cov00 * inv_cov_w, c01, c02],
            [c01, cov11 * inv_cov_w, c12],
            [c02, c12, cov22 * inv_cov_w],
        ];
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
    #[serde(default)]
    pub has_gas_coverage: bool,
    #[serde(default)]
    pub censored_ions: Vec<String>,
    pub absorbers: Vec<Absorber>,
}

/// Default logarithmic bin width $\Delta \log_{10} N$ [dex] for the binned CDDF $f(N, X)$.
pub const DEFAULT_CDDF_BIN_WIDTH_DEX: f64 = 0.5;
/// Default maximum spatial separation $\Delta s$ [kpc] for co-spatial multi-ion kinematic matching.
pub const DEFAULT_KINEMATIC_MATCH_DS_KPC: f64 = 20.0;

/// One logarithmic column-density bin of the Column Density Distribution Function
/// $f(N, X) = \frac{\partial^2 \mathcal{N}}{\partial N\,\partial X}$ with
/// Gehrels (1986, ApJ, 303, 336) exact 1-sigma Poisson confidence bounds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CddfBin {
    /// Bin center $\log_{10}(N_{\mathrm{mid}} / \mathrm{cm}^{-2})$.
    pub log10_n_mid: f64,
    /// Logarithmic bin width $\Delta \log_{10} N$ [dex].
    pub delta_log10_n: f64,
    /// Linear column-density bin width $\Delta N = 10^{\log N_{\mathrm{hi}}} - 10^{\log N_{\mathrm{lo}}}$ [cm^-2].
    pub delta_n_cm2: f64,
    /// Total absorption path length $\Delta X$ summed across all survey sightlines.
    pub delta_x: f64,
    /// Number of extracted absorbers falling in this bin.
    pub count: usize,
    /// Linear CDDF $f(N, X) = n / (\Delta N\,\Delta X)$ [cm^2].
    pub f_nx: f64,
    /// Gehrels (1986) 1-sigma lower bound on linear $f(N, X)$ [cm^2].
    pub f_nx_lo: f64,
    /// Gehrels (1986) 1-sigma upper bound on linear $f(N, X)$ [cm^2].
    pub f_nx_hi: f64,
    /// $\log_{10} f(N, X)$ when `count > 0`; `None` for empty bins (upper limit only).
    pub log10_f_nx: Option<f64>,
    /// Positive 1-sigma lower error bar in dex (`log10_f_nx - log10(f_nx_lo)`) when `count > 0`.
    pub err_lo: f64,
    /// Positive 1-sigma upper error bar in dex (`log10(f_nx_hi) - log10_f_nx`) when `count > 0`.
    pub err_hi: f64,
    /// Gehrels (1986) 1-sigma upper limit $\log_{10}(\lambda_u(0) / (\Delta N\,\Delta X))$ when `count == 0`.
    pub log10_f_nx_upper_limit: Option<f64>,
    /// True when `count == 0` (bin represents a 1-sigma Poisson upper limit).
    pub is_upper_limit: bool,
}

/// Co-spatial multi-ion kinematic alignment summary for absorbers matched along the same
/// sightline within $\Delta s \le \text{max\_delta\_s\_kpc}$.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IonPairAlignment {
    pub ion_a: String,
    pub ion_b: String,
    pub n_matched_pairs: usize,
    /// Median absolute velocity offset $|\Delta v(\text{ion}_a - \text{ion}_b)|$ [km/s].
    pub median_abs_dv_kms: f64,
    /// 25th percentile of $|\Delta v|$ [km/s].
    pub p25_abs_dv_kms: f64,
    /// 75th percentile of $|\Delta v|$ [km/s].
    pub p75_abs_dv_kms: f64,
    /// Interquartile range `p75 - p25` of $|\Delta v|$ [km/s].
    pub iqr_abs_dv_kms: f64,
    /// Median signed velocity offset $v(\text{ion}_a) - v(\text{ion}_b)$ [km/s].
    pub median_signed_dv_kms: f64,
    /// Spatial matching tolerance $\Delta s$ [kpc].
    pub max_delta_s_kpc: f64,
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
    /// Wilson-score 68% ($z = 1.0$) lower binomial confidence bound on `f_cov`.
    #[serde(default)]
    pub f_cov_lo: f64,
    /// Wilson-score 68% ($z = 1.0$) upper binomial confidence bound on `f_cov`.
    #[serde(default)]
    pub f_cov_hi: f64,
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
    /// Wilson-score 68% ($z = 1.0$) lower binomial confidence bound on `f_cov`.
    #[serde(default)]
    pub f_cov_lo: f64,
    /// Wilson-score 68% ($z = 1.0$) upper binomial confidence bound on `f_cov`.
    #[serde(default)]
    pub f_cov_hi: f64,
    /// Median `log10(N / cm^-2)` across all extracted absorber components of this ion.
    pub median_log10_n_cm2: Option<f64>,
    /// Mean number of extracted absorber components per sightline.
    pub mean_multiplicity: f64,
    /// Total absorption path length $\Delta X$ summed across all survey sightlines.
    #[serde(default)]
    pub delta_x_total: f64,
    /// Binned Column Density Distribution Function $f(N, X)$ with Gehrels (1986) 1-sigma bounds.
    #[serde(default)]
    pub cddf: Vec<CddfBin>,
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
    /// Total Planck 2018 absorption path length $\Delta X$ summed across all survey sightlines.
    #[serde(default)]
    pub delta_x_total: f64,
    /// Co-spatial multi-ion kinematic alignments ($|\Delta v|$ median & IQR for $\Delta s \le 20$ kpc).
    #[serde(default)]
    pub kinematic_alignments: Vec<IonPairAlignment>,
    /// Path-weighted per-axis CLOUDY LUT out-of-range clamp fractions aggregated across all rays.
    #[serde(default)]
    pub lut_out_of_range: crate::diagnostics::LutOutOfRange,
    /// Total cell-ion samples skipped by SPICE across all survey rays due to non-finite
    /// (`NaN`/`Inf`) ion density, path length, or column product.
    #[serde(default)]
    pub spice_non_finite_cells_skipped: usize,
    /// Estimator every sightline of the table was computed with.
    #[serde(default)]
    pub estimator: crate::kernel_ray::EstimatorRecord,
    /// The star-forming gas rule the cells follow ([`GasSnapshot::cold_phase`]).
    #[serde(default)]
    pub cold_phase: String,
}

/// Precomputed `ln(k!)` for `k = 0..=301`, used to evaluate exact Poisson upper tails
/// from the distribution mode with a single `exp()` and `O(a)` multiply/divide recurrence.
fn ln_factorial_table() -> &'static [f64; 302] {
    static TABLE: std::sync::OnceLock<[f64; 302]> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        let mut t = [0.0_f64; 302];
        let mut acc = 0.0_f64;
        for (k, slot) in t.iter_mut().enumerate().skip(1) {
            acc += (k as f64).ln();
            *slot = acc;
        }
        t
    })
}

/// Exact regularized upper incomplete gamma $Q(a, x) = e^{-x} \sum_{k=0}^{a-1} x^k / k!$
/// and its derivative $-dQ/dx = e^{-x} x^{a-1} / (a-1)!$ for integer $a \ge 1$, evaluated
/// stably from the Poisson mode with a single `exp()` (eliminating `O(a)` `ln` + `exp` calls).
fn poisson_upper_tail_and_pdf(a: usize, x: f64) -> (f64, f64) {
    if a == 0 {
        return (0.0, 0.0);
    }
    if x <= 0.0 {
        return (1.0, if a == 1 { 1.0 } else { 0.0 });
    }
    if a <= 302 {
        let ln_fact = ln_factorial_table();
        let k_mode = (x.floor() as usize).min(a - 1);
        let log_mode = (k_mode as f64) * x.ln() - x - ln_fact[k_mode];
        if log_mode <= -745.0 {
            return (0.0, 0.0);
        }
        let mode_term = log_mode.exp();
        let mut sum = mode_term;

        // Step downward from k_mode to 0: term_{k-1} = term_k * k / x.
        let inv_x = 1.0 / x;
        let mut term = mode_term;
        for k in (1..=k_mode).rev() {
            term *= (k as f64) * inv_x;
            if term == 0.0 {
                break;
            }
            sum += term;
        }

        // Step upward from k_mode to a - 1: term_{k+1} = term_k * x / (k + 1).
        let mut up_term = mode_term;
        for k in k_mode..(a - 1) {
            up_term *= x / ((k + 1) as f64);
            sum += up_term;
        }
        return (sum.clamp(0.0, 1.0), up_term);
    }

    let ln_x = x.ln();
    let mut ln_fact = 0.0_f64;
    let mut sum = 0.0_f64;
    let mut last_term = 0.0_f64;
    for k in 0..a {
        if k > 0 {
            ln_fact += (k as f64).ln();
        }
        let log_term = (k as f64) * ln_x - x - ln_fact;
        let term = if log_term > -745.0 { log_term.exp() } else { 0.0 };
        sum += term;
        last_term = term;
    }
    (sum.clamp(0.0, 1.0), last_term)
}

/// Solve $Q(a, \lambda) = p$ for $\lambda > 0$ using safeguarded Newton–Raphson
/// (monotone decreasing $Q$, derivative $-p_{a-1}(\lambda) < 0$).
fn solve_poisson_quantile(a: usize, target_q: f64, init: f64) -> f64 {
    if a == 0 {
        return 0.0;
    }
    if a == 1 {
        return -target_q.clamp(1e-300, 1.0).ln();
    }
    // For large a (> 300), Wilson–Hilferty cube-root normal approximation is already accurate to < 1e-6.
    if a > 300 {
        return init.max(0.0);
    }
    let mut lo = 0.0_f64;
    let mut hi = (init * 2.0).max(a as f64 + 10.0 * (a as f64).sqrt() + 20.0);
    while poisson_upper_tail_and_pdf(a, hi).0 > target_q {
        hi *= 2.0;
    }
    let mut x = init.clamp(lo + 1e-12, hi - 1e-12);
    for _ in 0..64 {
        let (q, pdf) = poisson_upper_tail_and_pdf(a, x);
        let diff = q - target_q;
        if diff.abs() < 1e-13 {
            return x;
        }
        if diff > 0.0 {
            lo = x;
        } else {
            hi = x;
        }
        if pdf > 1e-300 {
            // Q'(x) = -pdf, so Newton step is x_new = x - (q - target) / (-pdf) = x + diff / pdf
            let cand = x + diff / pdf;
            if cand > lo && cand < hi {
                x = cand;
                continue;
            }
        }
        x = 0.5 * (lo + hi);
    }
    0.5 * (lo + hi)
}

/// Exact **Gehrels (1986, ApJ, 303, 336)** $1\sigma$ (single-sided 84.1345% CL) Poisson
/// confidence bounds `(lambda_lo, lambda_hi)` for an observed integer count `n`.
///
/// - For `n == 0`, returns `(0.0, 1.8410216...)` (exact $1\sigma$ Poisson upper limit).
/// - For all `n >= 1`, guarantees `0.0 < lambda_lo < n < lambda_hi` and reproduces
///   Gehrels (1986) Tables 1 & 2 to machine precision.
pub fn gehrels_poisson_ci68(n: usize) -> (f64, f64) {
    // Single-sided 1-sigma Gaussian CL = Phi(1) = 0.5 * (1 + erf(1/sqrt(2)))
    const CL_1SIGMA: f64 = 0.841_344_746_068_542_9;
    const ALPHA_1SIGMA: f64 = 1.0 - CL_1SIGMA; // 0.15865525393145707

    // Upper bound: Q(n + 1, lambda_hi) = alpha_1sigma
    let np1 = (n + 1) as f64;
    let init_hi = np1 * (1.0 - 1.0 / (9.0 * np1) + 1.0 / (3.0 * np1.sqrt())).powi(3);
    let lambda_hi = solve_poisson_quantile(n + 1, ALPHA_1SIGMA, init_hi);

    // Lower bound: 0.0 for n == 0; Q(n, lambda_lo) = cl_1sigma for n >= 1
    let lambda_lo = if n == 0 {
        0.0
    } else {
        let nf = n as f64;
        let init_lo = nf * (1.0 - 1.0 / (9.0 * nf) - 1.0 / (3.0 * nf.sqrt())).max(0.0).powi(3);
        solve_poisson_quantile(n, CL_1SIGMA, init_lo.max(1e-6))
    };

    (lambda_lo, lambda_hi)
}

/// Compute the binned Column Density Distribution Function
/// $f(N, X) = \frac{\partial^2 \mathcal{N}}{\partial N\,\partial X}$
/// with Gehrels (1986) exact $1\sigma$ Poisson confidence bounds (including $n = 0$ upper limits).
///
/// Guarantees exact discrete normalization $\sum_i f(N_i, X)\,\Delta N_i\,\Delta X = N_{\mathrm{abs}}$.
pub fn compute_cddf(
    log10_n_values: &[f64],
    delta_x_total: f64,
    bin_width_dex: f64,
) -> Vec<CddfBin> {
    if !delta_x_total.is_finite() || delta_x_total <= 0.0 {
        return Vec::new();
    }

    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    let mut finite_count = 0usize;
    for &v in log10_n_values {
        if v.is_finite() {
            finite_count += 1;
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
        }
    }
    if finite_count == 0 {
        return Vec::new();
    }

    let w = if bin_width_dex.is_finite() {
        bin_width_dex.clamp(0.1, 2.0)
    } else {
        DEFAULT_CDDF_BIN_WIDTH_DEX
    };

    let lo_edge = (min_v / w).floor() * w;
    let hi_edge = ((max_v / w).floor() + 1.0) * w;
    let n_bins = (((hi_edge - lo_edge) / w).round() as usize).clamp(1, 64);
    let actual_w = (hi_edge - lo_edge) / (n_bins as f64);
    let max_bin = (n_bins - 1) as isize;

    let inv_actual_w = 1.0 / actual_w;
    let mut counts = vec![0usize; n_bins];
    for &v in log10_n_values {
        if v.is_finite() {
            let bi = (((v - lo_edge) * inv_actual_w).floor() as isize).clamp(0, max_bin) as usize;
            counts[bi] += 1;
        }
    }

    let mut bins = Vec::with_capacity(n_bins);
    let step_mul = 10.0_f64.powf(actual_w);
    let mut pow_lo = 10.0_f64.powf(lo_edge);
    for (bi, &count) in counts.iter().enumerate() {
        let log_lo = lo_edge + (bi as f64) * actual_w;
        let log_mid = log_lo + 0.5 * actual_w;
        let pow_hi = pow_lo * step_mul;
        let delta_n_cm2 = pow_hi - pow_lo;
        pow_lo = pow_hi;
        let inv_denom = 1.0 / (delta_n_cm2 * delta_x_total);
        let (lam_lo, lam_hi) = gehrels_poisson_ci68(count);

        let f_nx = (count as f64) * inv_denom;
        let f_nx_lo = lam_lo * inv_denom;
        let f_nx_hi = lam_hi * inv_denom;

        if count > 0 {
            let log_f = f_nx.log10();
            let err_lo = (log_f - f_nx_lo.max(1e-300).log10()).max(0.0);
            let err_hi = (f_nx_hi.log10() - log_f).max(0.0);
            bins.push(CddfBin {
                log10_n_mid: log_mid,
                delta_log10_n: actual_w,
                delta_n_cm2,
                delta_x: delta_x_total,
                count,
                f_nx,
                f_nx_lo,
                f_nx_hi,
                log10_f_nx: Some(log_f),
                err_lo,
                err_hi,
                log10_f_nx_upper_limit: None,
                is_upper_limit: false,
            });
        } else {
            bins.push(CddfBin {
                log10_n_mid: log_mid,
                delta_log10_n: actual_w,
                delta_n_cm2,
                delta_x: delta_x_total,
                count: 0,
                f_nx: 0.0,
                f_nx_lo: 0.0,
                f_nx_hi,
                log10_f_nx: None,
                err_lo: 0.0,
                err_hi: 0.0,
                log10_f_nx_upper_limit: Some(f_nx_hi.log10()),
                is_upper_limit: true,
            });
        }
    }
    bins
}

/// Escape a string field per RFC 4180 and neutralize leading spreadsheet formula triggers.
fn escape_csv_field(raw: &str) -> String {
    let needs_formula_guard = raw
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'));
    let guarded: std::borrow::Cow<'_, str> = if needs_formula_guard {
        std::borrow::Cow::Owned(format!("'{raw}"))
    } else {
        std::borrow::Cow::Borrowed(raw)
    };
    if guarded.contains([',', '"', '\n', '\r']) || needs_formula_guard {
        format!("\"{}\"", guarded.replace('"', "\"\""))
    } else {
        guarded.into_owned()
    }
}

/// Format all per-ion CDDF tables from a survey result as RFC-4180 CSV.
pub fn format_cddf_csv(ion_summaries: &[IonCatalogSummary], estimator: &str, cold_phase: &str) -> String {
    let cold_phase = escape_csv_field(cold_phase);
    let total_rows: usize = ion_summaries.iter().map(|s| s.cddf.len()).sum();
    let mut out = String::with_capacity(140 + total_rows * 112);
    out.push_str(
        "ion,log10_n_mid,delta_log10_n,count,delta_n_cm2,delta_x,f_nx,f_nx_lo,f_nx_hi,log10_f_nx,err_lo,err_hi,is_upper_limit,estimator,cold_phase\n",
    );
    for s in ion_summaries {
        let ion_csv = escape_csv_field(&s.ion);
        for b in &s.cddf {
            let _ = write!(
                out,
                "{},{:.4},{:.4},{},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},",
                ion_csv,
                b.log10_n_mid,
                b.delta_log10_n,
                b.count,
                b.delta_n_cm2,
                b.delta_x,
                b.f_nx,
                b.f_nx_lo,
                b.f_nx_hi,
            );
            match (b.log10_f_nx, b.log10_f_nx_upper_limit) {
                (Some(v), _) => {
                    let _ = write!(out, "{v:.5}");
                }
                (None, Some(u)) => {
                    let _ = write!(out, "{u:.5}");
                }
                (None, None) => {}
            }
            let _ = writeln!(out, ",{:.5},{:.5},{},{estimator},{cold_phase}", b.err_lo, b.err_hi, b.is_upper_limit);
        }
    }
    out
}

fn sorted_quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = pos - (lo as f64);
    sorted[lo] + frac * (sorted[hi] - sorted[lo])
}

/// Compute co-spatial multi-ion kinematic alignment statistics (median & IQR of
/// $|\Delta v(\text{ion}_a - \text{ion}_b)|$) for absorber pairs matched along the same
/// sightline within spatial separation $\Delta s \le \text{max\_delta\_s\_kpc}$.
pub fn compute_kinematic_alignments(
    rays: &[SurveyRayAbsorbers],
    ion_names: &[String],
    max_delta_s_kpc: f64,
) -> Vec<IonPairAlignment> {
    if ion_names.len() < 2 || !max_delta_s_kpc.is_finite() || max_delta_s_kpc <= 0.0 {
        return Vec::new();
    }
    let n_ions = ion_names.len();
    let n_rays = rays.len();

    // Single pass over all rays to bucket compact (s_mid, v_los_kms) entries per ion,
    // eliminating O(N_ions^2 * N_rays) Vec allocations and string comparisons.
    let mut per_ion_entries: Vec<Vec<(f64, f64)>> = (0..n_ions).map(|_| Vec::new()).collect();
    let mut per_ion_offsets: Vec<Vec<usize>> = (0..n_ions)
        .map(|_| {
            let mut v = Vec::with_capacity(n_rays + 1);
            v.push(0);
            v
        })
        .collect();

    for ray in rays {
        for a in &ray.absorbers {
            let s_mid = 0.5 * (a.s_start_kpc + a.s_end_kpc);
            let v_los = a.v_los_kms;
            for (ion_idx, name) in ion_names.iter().enumerate() {
                if a.ion == *name {
                    per_ion_entries[ion_idx].push((s_mid, v_los));
                }
            }
        }
        for ion_idx in 0..n_ions {
            per_ion_offsets[ion_idx].push(per_ion_entries[ion_idx].len());
        }
    }

    let mut alignments = Vec::new();
    let mut abs_dvs: Vec<f64> = Vec::new();
    let mut signed_dvs: Vec<f64> = Vec::new();

    for ia in 0..n_ions {
        if per_ion_entries[ia].is_empty() {
            continue;
        }
        let entries_a = &per_ion_entries[ia];
        let offsets_a = &per_ion_offsets[ia];
        for ib in (ia + 1)..n_ions {
            if per_ion_entries[ib].is_empty() {
                continue;
            }
            let entries_b = &per_ion_entries[ib];
            let offsets_b = &per_ion_offsets[ib];
            abs_dvs.clear();
            signed_dvs.clear();

            for r in 0..n_rays {
                let a_start = offsets_a[r];
                let a_end = offsets_a[r + 1];
                if a_start == a_end {
                    continue;
                }
                let b_start = offsets_b[r];
                let b_end = offsets_b[r + 1];
                if b_start == b_end {
                    continue;
                }
                let a_slice = &entries_a[a_start..a_end];
                let b_slice = &entries_b[b_start..b_end];

                for &(s_a, v_a) in a_slice {
                    let mut best_v_b: Option<f64> = None;
                    let mut best_ds = f64::INFINITY;
                    for &(s_b, v_b) in b_slice {
                        let ds = (s_a - s_b).abs();
                        if ds <= max_delta_s_kpc && ds < best_ds {
                            best_ds = ds;
                            best_v_b = Some(v_b);
                        }
                    }
                    if let Some(v_b) = best_v_b {
                        let dv = v_a - v_b;
                        if dv.is_finite() {
                            signed_dvs.push(dv);
                            abs_dvs.push(dv.abs());
                        }
                    }
                }
            }

            if !abs_dvs.is_empty() {
                abs_dvs.sort_unstable_by(f64::total_cmp);
                signed_dvs.sort_unstable_by(f64::total_cmp);
                let p25 = sorted_quantile(&abs_dvs, 0.25);
                let med = sorted_quantile(&abs_dvs, 0.50);
                let p75 = sorted_quantile(&abs_dvs, 0.75);
                let med_signed = sorted_quantile(&signed_dvs, 0.50);
                alignments.push(IonPairAlignment {
                    ion_a: ion_names[ia].clone(),
                    ion_b: ion_names[ib].clone(),
                    n_matched_pairs: abs_dvs.len(),
                    median_abs_dv_kms: med,
                    p25_abs_dv_kms: p25,
                    p75_abs_dv_kms: p75,
                    iqr_abs_dv_kms: (p75 - p25).max(0.0),
                    median_signed_dv_kms: med_signed,
                    max_delta_s_kpc,
                });
            }
        }
    }
    alignments
}

/// Format a flat absorber catalog table as RFC-4180 CSV with standard SALSA column headers.
pub fn format_absorber_catalog_csv(catalog: &[AbsorberCatalogRow], estimator: &str, cold_phase: &str) -> String {
    let cold_phase = escape_csv_field(cold_phase);
    let mut out = String::with_capacity(140 + catalog.len() * 112);
    out.push_str(
        "ray_id,b_kpc,azimuth_deg,ion,log10_n_cm2,v_los_kms,sigma_v_kms,temp_k,nh_cm3,metallicity_zsun,n_cells,s_start_kpc,s_end_kpc,estimator,cold_phase\n",
    );
    for row in catalog {
        let _ = writeln!(
            out,
            "{},{:.4},{:.4},{},{:.4},{:.3},{:.3},{:.6e},{:.6e},{:.6e},{},{:.4},{:.4},{estimator},{cold_phase}",
            escape_csv_field(&row.ray_id),
            row.b_kpc,
            row.azimuth_deg,
            escape_csv_field(&row.ion),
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
    let n = vals.len();
    if n == 0 {
        return None;
    }
    let mid = n / 2;
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, f64::total_cmp);
    if n % 2 == 1 {
        Some(hi)
    } else {
        let lo = vals[..mid]
            .iter()
            .copied()
            .max_by(f64::total_cmp)
            .unwrap_or(hi);
        Some(0.5 * (lo + hi))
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
    periodic_box: Option<([f64; 3], f64)>,
    ray_plans: Vec<RayPlan>,
}

fn plan_survey_rays(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    cfg: &SurveyConfig,
    min_rays: usize,
) -> SurveyPlan {
    let n_rays = cfg.n_rays.clamp(min_rays, MAX_SURVEY_RAYS);
    let periodic_box = verified_periodic_box(snapshot, index);
    let (center_kpc, r_extent, disk_frame) = resolve_center_extent_and_frame(snapshot, periodic_box);
    let [xhat, yhat, lhat] = disk_frame;

    let r_scale = if snapshot.meta.rvir_kpc.is_finite() && snapshot.meta.rvir_kpc > 0.0 {
        snapshot.meta.rvir_kpc
    } else if snapshot.meta.view_extent_kpc().is_finite() && snapshot.meta.view_extent_kpc() > 0.0 {
        0.5 * snapshot.meta.view_extent_kpc()
    } else {
        r_extent.max(10.0)
    };

    let explicit_b_min = (cfg.b_min_kpc.is_finite() && cfg.b_min_kpc > 0.0).then_some(cfg.b_min_kpc);
    let b_max_kpc = if cfg.b_max_kpc.is_finite() && cfg.b_max_kpc > 0.0 {
        cfg.b_max_kpc
    } else {
        let auto_b_max = (0.90 * r_scale).max(2.0);
        explicit_b_min.map_or(auto_b_max, |lo| auto_b_max.max(lo))
    };
    let b_min_kpc = if let Some(lo) = explicit_b_min {
        lo.min(b_max_kpc)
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
            periodic_box,
            ray_plans: Vec::new(),
        };
    }

    // Span the full halo depth along the edge-on line of sight `yhat` without wasting steps
    // far outside the loaded cell extent. For verified periodic boxes, cap at one box length
    // (`half_len <= 0.5 * L_box`) so sightlines wrap seamlessly without double-counting the halo.
    let box_half = if snapshot.meta.view_extent_kpc().is_finite() && snapshot.meta.view_extent_kpc() > 0.0 {
        0.5 * snapshot.meta.view_extent_kpc()
    } else {
        r_extent
    };
    let mut half_len_kpc = box_half
        .max(1.15 * r_scale)
        .max(1.25 * b_max_kpc)
        .min((r_extent * 1.15).max(1.25 * b_max_kpc));
    if let Some((_, l_box)) = periodic_box {
        half_len_kpc = half_len_kpc.min(0.5 * l_box);
    }
    let length_kpc = 2.0 * half_len_kpc;

    // Pre-generate deterministic area-uniform (dP ∝ 2π b db) stratified impact parameters
    // & golden-angle azimuths so global f_cov, CDDF, and medians are geometrically unbiased.
    let mut rng = SplitMix64::new(cfg.seed ^ 0x5A41_5256_4559_0001);
    let az_offset = rng.next_f64() * 360.0;
    let mut ray_plans: Vec<RayPlan> = Vec::with_capacity(n_rays);
    let b_min2 = b_min_kpc * b_min_kpc;
    let b_max2 = b_max_kpc * b_max_kpc;
    let b2_span = (b_max2 - b_min2).max(0.0);

    for i in 0..n_rays {
        let jitter_r = (rng.next_f64() - 0.5) * 0.6;
        let u_b = ((i as f64) + 0.5 + jitter_r) / (n_rays as f64);
        let b_kpc = if b_max_kpc <= b_min_kpc {
            b_min_kpc
        } else {
            (b_min2 + u_b.clamp(0.0, 1.0) * b2_span).sqrt()
        };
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
        periodic_box,
        ray_plans,
    }
}

fn format_ray_id(idx: usize, b_kpc: f64, az_deg: f64) -> String {
    let b_tag = b_kpc.round().clamp(0.0, 9999.0) as u32;
    let az_tag = (az_deg.round() as i64).rem_euclid(360) as u32;
    format!("local_b{b_tag:03}_a{az_tag:03}_r{:03}", idx + 1)
}

fn build_log_n_map(
    col_cm2: &[f64; NUM_IONS],
    has_gas_coverage: bool,
) -> (BTreeMap<String, f64>, Vec<String>) {
    let mut log_n = BTreeMap::new();
    let mut censored_ions = Vec::new();
    let floor_log_n = MIN_LOG_N_FLOOR_CM2.log10();
    for &ion in &ALL_IONS {
        let spec = ion.spec();
        let val = col_cm2[ion.index()];
        let log_val = if has_gas_coverage && val.is_finite() && val > MIN_LOG_N_FLOOR_CM2 {
            val.log10()
        } else {
            censored_ions.push(spec.name.to_string());
            floor_log_n
        };
        log_n.insert(spec.name.to_string(), log_val);
    }
    (log_n, censored_ions)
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
    let plan = plan_survey_rays(snapshot, index, cfg, MIN_SURVEY_RAYS);
    let estimator = index.resolve_estimator(snapshot, cfg.estimator, false);

    if snapshot.is_empty() {
        let empty_acc = crate::diagnostics::LutOutOfRangeAcc::new();
        let z_clamped = empty_acc.is_z_outside(snapshot.meta.redshift);
        return SurveyResult {
            estimator,
            cold_phase: snapshot.cold_phase(),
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
            lut_out_of_range: empty_acc.finish(z_clamped),
        };
    }

    let z_red = snapshot.meta.redshift;
    let model = cfg.ionization_model;
    let cloudy_lut = crate::ionization::FixedRedshiftCloudyLut::new(z_red, model, &ALL_IONS);
    let dir = plan.disk_frame[1];
    let length_kpc = plan.length_kpc;
    let periodic_box = plan.periodic_box;

    // Parallelize across sightlines via Rayon with zero nested thread contention
    let per_ray: Vec<(SurveyRayEntry, crate::diagnostics::LutOutOfRangeAcc)> = plan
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
            let (segments, covered_path_kpc) = index.trace(
                snapshot,
                &estimator,
                p0_kpc,
                dir,
                length_kpc,
                true,
                periodic_box,
            );
            let mut col_cm2 = [0.0_f64; NUM_IONS];
            let mut total_nh_cm2 = 0.0_f64;
            let mut peak_nh_cm3 = 0.0_f64;
            let mut peak_temp_k = 0.0_f64;
            let mut lut_acc = crate::diagnostics::LutOutOfRangeAcc::new();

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
                lut_acc.push(dl_kpc, z_red, nh, temp, z_met);
                let dl_cm = dl_kpc * KPC_TO_CM;
                total_nh_cm2 += nh * dl_cm;
                let dens = snapshot.cell_ion_densities(cell_idx, z_red, Some(&cloudy_lut));
                for k in 0..NUM_IONS {
                    col_cm2[k] += dens[k] * dl_cm;
                }
            }

            let has_gas_coverage = covered_path_kpc > 0.0;
            let (log_n, censored_ions) = build_log_n_map(&col_cm2, has_gas_coverage);
            let id = format_ray_id(idx, b_kpc, az_deg);

            (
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
                    covered_path_kpc,
                    has_gas_coverage,
                    censored_ions,
                },
                lut_acc,
            )
        })
        .collect();

    let mut entries = Vec::with_capacity(per_ray.len());
    let mut survey_lut_acc = crate::diagnostics::LutOutOfRangeAcc::new();
    for (entry, acc) in per_ray {
        entries.push(entry);
        survey_lut_acc.merge(acc);
    }
    let lut_out_of_range = survey_lut_acc.finish(survey_lut_acc.is_z_outside(z_red));

    SurveyResult {
        estimator,
        cold_phase: snapshot.cold_phase(),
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
        lut_out_of_range,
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
        let mut uniq: Vec<IonId> = Vec::with_capacity(cfg.ions.len().min(NUM_IONS));
        for &ion in &cfg.ions {
            if !uniq.contains(&ion) && uniq.len() < NUM_IONS {
                uniq.push(ion);
            }
        }
        uniq
    };
    let ion_names: Vec<String> = target_ions
        .iter()
        .map(|ion| ion.spec().name.to_string())
        .collect();
    let n_radial_bins = cfg.radial_bins.clamp(1, MAX_ABSORBER_RADIAL_BINS);
    let plan = plan_survey_rays(snapshot, index, &cfg.survey, 1);
    let estimator = index.resolve_estimator(snapshot, cfg.survey.estimator, false);
    let model = cfg.survey.ionization_model;
    let spice = cfg.spice.clone();

    if snapshot.is_empty() {
        let ion_summaries = target_ions
            .iter()
            .map(|&ion| {
                let log_n_min = spice.log_n_min_for(ion);
                IonCatalogSummary {
                    ion: ion.spec().name.to_string(),
                    log_n_min,
                    n_rays: 0,
                    n_covered_rays: 0,
                    n_absorbers: 0,
                    f_cov: 0.0,
                    f_cov_lo: 0.0,
                    f_cov_hi: 0.0,
                    median_log10_n_cm2: None,
                    mean_multiplicity: 0.0,
                    delta_x_total: 0.0,
                    cddf: Vec::new(),
                    radial_bins: Vec::new(),
                }
            })
            .collect();
        let empty_acc = crate::diagnostics::LutOutOfRangeAcc::new();
        let z_clamped = empty_acc.is_z_outside(snapshot.meta.redshift);
        return SurveyAbsorberCatalogResult {
            estimator,
            cold_phase: snapshot.cold_phase(),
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
            delta_x_total: 0.0,
            kinematic_alignments: Vec::new(),
            lut_out_of_range: empty_acc.finish(z_clamped),
            spice_non_finite_cells_skipped: 0,
        };
    }

    let z_red = snapshot.meta.redshift;
    let cloudy_lut = crate::ionization::FixedRedshiftCloudyLut::new(z_red, model, &ALL_IONS);
    let dir = plan.disk_frame[1];
    let length_kpc = plan.length_kpc;
    let periodic_box = plan.periodic_box;

    // Parallelize across sightlines via Rayon; extract SPICE absorbers per ion inside each ray
    // to preserve deterministic ordering with zero nested thread contention.
    let per_ray_abs: Vec<(SurveyRayAbsorbers, crate::diagnostics::LutOutOfRangeAcc, usize)> = plan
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
            let (segments, covered_path_kpc) = index.trace(
                snapshot,
                &estimator,
                p0_kpc,
                dir,
                length_kpc,
                true,
                periodic_box,
            );
            let mut samples = Vec::with_capacity(segments.len());
            let mut col_cm2 = [0.0_f64; NUM_IONS];
            let mut total_nh_cm2 = 0.0_f64;
            let mut peak_nh_cm3 = 0.0_f64;
            let mut peak_temp_k = 0.0_f64;
            let mut lut_acc = crate::diagnostics::LutOutOfRangeAcc::new();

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
                lut_acc.push(dl_kpc, z_red, nh, temp, z_met);
                total_nh_cm2 += nh * dl_cm;
                let ion_densities = snapshot.cell_ion_densities(cell_idx, z_red, Some(&cloudy_lut));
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
            let mut ray_non_finite_cells_skipped = 0usize;
            for &ion in &target_ions {
                let report = spice_extract_with_report(&samples, ion, &spice);
                ray_non_finite_cells_skipped += report.non_finite_cells_skipped;
                absorbers.extend(report.absorbers);
            }

            let has_gas_coverage = covered_path_kpc > 0.0;
            let (log_n, censored_ions) = build_log_n_map(&col_cm2, has_gas_coverage);
            let ray_id = format_ray_id(idx, b_kpc, az_deg);

            (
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
                    has_gas_coverage,
                    censored_ions,
                    absorbers,
                },
                lut_acc,
                ray_non_finite_cells_skipped,
            )
        })
        .collect();

    let mut rays = Vec::with_capacity(per_ray_abs.len());
    let mut survey_lut_acc = crate::diagnostics::LutOutOfRangeAcc::new();
    let mut spice_non_finite_cells_skipped = 0usize;
    for (r, acc, skipped) in per_ray_abs {
        rays.push(r);
        survey_lut_acc.merge(acc);
        spice_non_finite_cells_skipped += skipped;
    }
    let lut_out_of_range = survey_lut_acc.finish(survey_lut_acc.is_z_outside(z_red));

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

    // Compute total absorption path length Delta X across all survey sightlines in the snapshot
    // cosmology (Bahcall & Peebles 1969, ApJ, 156, L7; Planck 2018 when the header has none).
    // `covered_path_kpc` is physical (proper) path length, so redshift advances via
    // dz / dl_prop = (1 + z) H(z) / c, giving dX / dl_prop = (H0 / c) (1 + z)^3.
    // Sightlines that miss the gas domain (covered_path_kpc <= 0) contribute 0.0 path length.
    let z0 = z_red.max(0.0);
    let cosmo = snapshot.meta.cosmology_or_planck18();
    let delta_x_total: f64 = rays
        .iter()
        .map(|r| {
            if r.covered_path_kpc.is_finite() && r.covered_path_kpc > 0.0 {
                let z_end = advance_redshift_proper(cosmo, z0, r.covered_path_kpc);
                absorption_path_length_dx(cosmo, z0, z_end)
            } else {
                0.0
            }
        })
        .sum();

    // Single-pass per-ion bucketing across all rays (replaces O(N_ions * N_rays * N_abs) scans).
    let n_target_ions = target_ions.len();
    let mut per_ion_all_log_n: Vec<Vec<f64>> = (0..n_target_ions).map(|_| Vec::new()).collect();
    let mut per_ion_covered_rays: Vec<usize> = vec![0usize; n_target_ions];
    let mut per_ion_bin_covered: Vec<Vec<usize>> = (0..n_target_ions)
        .map(|_| vec![0usize; n_radial_bins])
        .collect();
    let mut per_ion_bin_log_n: Vec<Vec<Vec<f64>>> = (0..n_target_ions)
        .map(|_| vec![Vec::new(); n_radial_bins])
        .collect();
    let mut ray_seen = vec![false; n_target_ions];

    for (r, &bi) in rays.iter().zip(ray_bin_indices.iter()) {
        ray_seen.fill(false);
        for a in &r.absorbers {
            for (ii, name) in ion_names.iter().enumerate() {
                if a.ion == *name {
                    per_ion_all_log_n[ii].push(a.log_n);
                    per_ion_bin_log_n[ii][bi].push(a.log_n);
                    ray_seen[ii] = true;
                    break;
                }
            }
        }
        for (ii, &seen) in ray_seen.iter().enumerate() {
            if seen {
                per_ion_covered_rays[ii] += 1;
                per_ion_bin_covered[ii][bi] += 1;
            }
        }
    }

    let ion_summaries: Vec<IonCatalogSummary> = target_ions
        .iter()
        .enumerate()
        .map(|(ii, &ion)| {
            let name = ion.spec().name;
            let log_n_min = spice.log_n_min_for(ion);
            let all_log_n = std::mem::take(&mut per_ion_all_log_n[ii]);
            let n_covered_rays = per_ion_covered_rays[ii];
            let bin_covered = &per_ion_bin_covered[ii];
            let bin_log_n = &mut per_ion_bin_log_n[ii];

            let n_absorbers = all_log_n.len();
            let f_cov = if n_rays > 0 {
                n_covered_rays as f64 / n_rays as f64
            } else {
                0.0
            };
            let (f_cov_lo, f_cov_hi) = wilson_ci68(n_covered_rays, n_rays);
            let mean_multiplicity = if n_rays > 0 {
                n_absorbers as f64 / n_rays as f64
            } else {
                0.0
            };
            let cddf = compute_cddf(&all_log_n, delta_x_total, DEFAULT_CDDF_BIN_WIDTH_DEX);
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
                    let (bin_lo, bin_hi) = wilson_ci68(nc, nr);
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
                        f_cov_lo: bin_lo,
                        f_cov_hi: bin_hi,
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
                f_cov_lo,
                f_cov_hi,
                median_log10_n_cm2,
                mean_multiplicity,
                delta_x_total,
                cddf,
                radial_bins,
            }
        })
        .collect();

    let kinematic_alignments =
        compute_kinematic_alignments(&rays, &ion_names, DEFAULT_KINEMATIC_MATCH_DS_KPC);

    SurveyAbsorberCatalogResult {
        estimator,
        cold_phase: snapshot.cold_phase(),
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
        delta_x_total,
        kinematic_alignments,
        lut_out_of_range,
        spice_non_finite_cells_skipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::absorbers::{default_log_n_min, spice_extract, LogNMin};
    use crate::kinematics::fold_azimuth_deg;
    use crate::math_util::norm3;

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
            estimator: Default::default(),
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

        // Small n_rays is preserved without silent upsizing to 8; 0 clamps to MIN_SURVEY_RAYS (1).
        let small = cast_sightline_survey(
            &snap,
            &index,
            &SurveyConfig {
                n_rays: 4,
                ..cfg
            },
        );
        assert_eq!(small.n_rays, 4);
        let zero = cast_sightline_survey(
            &snap,
            &index,
            &SurveyConfig {
                n_rays: 0,
                ..cfg
            },
        );
        assert_eq!(zero.n_rays, MIN_SURVEY_RAYS);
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
            estimator: Default::default(),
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
        // Area-uniform sampling on [8, 195] with 64 rays places the innermost stratum around ~19-24 kpc.
        assert!((8.0..30.0).contains(&b_min_obs), "b_min_obs={b_min_obs}");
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
            salsa_compat: false,
            ..Default::default()
        };
        let cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 1,
                b_min_kpc: 25.0,
                b_max_kpc: 25.0,
                seed: 1234,
                ionization_model: IonizationModel::default(),
                estimator: Default::default(),
            },
            spice: spice.clone(),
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
                estimator: Default::default(),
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
                log_n_min: Some(LogNMin::All(strong_hi_thresh)),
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
        let csv1 = format_absorber_catalog_csv(&r1.catalog, "nearest_cell", "none: test");
        let csv2 = format_absorber_catalog_csv(&r2.catalog, "nearest_cell", "none: test");
        assert_eq!(csv1, csv2);
        let lines: Vec<&str> = csv1.lines().collect();
        assert_eq!(lines.len(), 1 + r1.catalog.len());
        assert_eq!(
            lines[0],
            "ray_id,b_kpc,azimuth_deg,ion,log10_n_cm2,v_los_kms,sigma_v_kms,temp_k,nh_cm3,metallicity_zsun,n_cells,s_start_kpc,s_end_kpc,estimator,cold_phase"
        );
        for line in &lines[1..] {
            assert_eq!(line.split(',').count(), 15);
            assert!(line.ends_with(",nearest_cell,none: test"));
        }

        // Verify Wilson 68% CI, CDDF normalization, Delta X, and kinematic alignments
        assert!(r1.delta_x_total > 0.0 && r1.delta_x_total.is_finite());
        for s in &r1.ion_summaries {
            assert!((s.delta_x_total - r1.delta_x_total).abs() < 1e-12);
            assert!(
                0.0 <= s.f_cov_lo && s.f_cov_lo <= s.f_cov && s.f_cov <= s.f_cov_hi && s.f_cov_hi <= 1.0,
                "Wilson CI out of order for {}: [{}, {}, {}]",
                s.ion, s.f_cov_lo, s.f_cov, s.f_cov_hi
            );
            for b in &s.radial_bins {
                assert!(
                    0.0 <= b.f_cov_lo && b.f_cov_lo <= b.f_cov && b.f_cov <= b.f_cov_hi && b.f_cov_hi <= 1.0,
                    "Radial bin Wilson CI invalid for {}",
                    s.ion
                );
            }
            if s.n_absorbers > 0 {
                assert!(!s.cddf.is_empty());
                let recovered_n: f64 = s
                    .cddf
                    .iter()
                    .map(|bin| bin.f_nx * bin.delta_n_cm2 * bin.delta_x)
                    .sum();
                assert!(
                    (recovered_n - s.n_absorbers as f64).abs() < 1e-10,
                    "CDDF normalization failed for {}: recovered {recovered_n} vs {}",
                    s.ion,
                    s.n_absorbers
                );
            }
        }
        assert!(
            !r1.kinematic_alignments.is_empty(),
            "Multi-ion CGM survey should produce co-spatial kinematic alignments"
        );
        for align in &r1.kinematic_alignments {
            assert!(align.n_matched_pairs >= 1);
            assert!(align.median_abs_dv_kms >= 0.0 && align.median_abs_dv_kms.is_finite());
            assert!(align.iqr_abs_dv_kms >= 0.0 && align.iqr_abs_dv_kms.is_finite());
            assert!(align.p25_abs_dv_kms <= align.median_abs_dv_kms);
            assert!(align.median_abs_dv_kms <= align.p75_abs_dv_kms);
        }
    }

    #[test]
    fn test_gehrels_1986_poisson_table_values_and_monotonicity() {
        // Exact Gehrels (1986, ApJ, 303, 336) Tables 1 & 2 for 1-sigma (CL = 0.8413)
        let table: &[(usize, f64, f64)] = &[
            (0, 0.000, 1.841),
            (1, 0.173, 3.300),
            (2, 0.708, 4.638),
            (5, 2.840, 8.382),
            (10, 6.891, 14.27),
        ];

        for &(n, exp_lo, exp_hi) in table {
            let (lo, hi) = gehrels_poisson_ci68(n);
            let tol_lo = if n == 0 { 1e-12 } else { 2e-3 };
            let tol_hi = if n >= 10 { 5e-3 } else { 2e-3 };
            assert!(
                (lo - exp_lo).abs() < tol_lo,
                "Gehrels n={n} lower bound mismatch: got {lo:.5}, expected {exp_lo:.3}"
            );
            assert!(
                (hi - exp_hi).abs() < tol_hi,
                "Gehrels n={n} upper bound mismatch: got {hi:.5}, expected {exp_hi:.3}"
            );
            if n == 0 {
                assert_eq!(lo, 0.0);
                assert!(hi > 1.84 && hi < 1.842);
            } else {
                assert!(lo > 0.0 && lo < n as f64 && (n as f64) < hi);
            }
        }

        // Monotonicity & Gaussian limit for large n
        let (lo100, hi100) = gehrels_poisson_ci68(100);
        assert!((100.0 - lo100 - 10.0).abs() < 0.7);
        assert!((hi100 - 100.0 - 10.0).abs() < 1.2);
    }

    #[test]
    fn test_wilson_ci68_bounds_for_k0_half_n_and_zero_over_zero() {
        // 0/0 edge case
        assert_eq!(wilson_ci68(0, 0), (0.0, 0.0));

        // k = 0: non-zero upper bound 1 / (n + 1) (unlike zero-width Wald!)
        let (lo0, hi0) = wilson_ci68(0, 10);
        assert_eq!(lo0, 0.0);
        assert!((hi0 - (1.0 / 11.0)).abs() < 1e-12);
        assert!(hi0 > 0.0);

        // k = n/2: symmetric around 0.5
        let (lo_mid, hi_mid) = wilson_ci68(5, 10);
        assert!((lo_mid + hi_mid - 1.0).abs() < 1e-12);
        assert!(lo_mid > 0.0 && lo_mid < 0.5 && hi_mid > 0.5 && hi_mid < 1.0);

        // k = n: non-zero lower error, lo = n / (n + 1), hi = 1.0
        let (lo1, hi1) = wilson_ci68(10, 10);
        assert!((lo1 - (10.0 / 11.0)).abs() < 1e-12);
        assert_eq!(hi1, 1.0);
        assert!(lo1 < 1.0);
    }

    #[test]
    fn test_cddf_normalization_and_gehrels_upper_limits() {
        // Synthetic absorbers with an empty intermediate bin at [14.0, 14.5)
        let log_n = vec![13.1, 13.2, 13.4, 13.6, 13.8, 14.7, 15.1];
        let delta_x = 0.25;
        let bins = compute_cddf(&log_n, delta_x, 0.5);
        assert_eq!(bins.len(), 5); // [13.0,13.5), [13.5,14.0), [14.0,14.5), [14.5,15.0), [15.0,15.5)

        // Exact normalization: sum(f(N, X) * dN * dX) == N_abs
        let total_recovered: f64 = bins
            .iter()
            .map(|b| b.f_nx * b.delta_n_cm2 * b.delta_x)
            .sum();
        assert!(
            (total_recovered - log_n.len() as f64).abs() < 1e-12,
            "CDDF normalization mismatch: {total_recovered} vs {}",
            log_n.len()
        );

        // Empty intermediate bin [14.0, 14.5) must be marked as Gehrels n=0 upper limit
        let empty_bin = &bins[2];
        assert_eq!(empty_bin.count, 0);
        assert!(empty_bin.is_upper_limit);
        assert!(empty_bin.log10_f_nx.is_none());
        let ul = empty_bin
            .log10_f_nx_upper_limit
            .expect("empty bin must carry Gehrels n=0 upper limit");
        let (_, lam_hi_0) = gehrels_poisson_ci68(0);
        let expected_ul = (lam_hi_0 / (empty_bin.delta_n_cm2 * delta_x)).log10();
        assert!((ul - expected_ul).abs() < 1e-12);

        // Populated bins must satisfy f_nx_lo < f_nx < f_nx_hi and positive dex error bars
        for b in &bins {
            if b.count > 0 {
                assert!(!b.is_upper_limit);
                assert!(b.log10_f_nx.is_some());
                assert!(b.f_nx_lo > 0.0 && b.f_nx_lo < b.f_nx && b.f_nx < b.f_nx_hi);
                assert!(b.err_lo > 0.0 && b.err_hi > 0.0);
            }
        }

        // Verify CSV formatting of CDDF
        let dummy_summary = IonCatalogSummary {
            ion: "HI".to_string(),
            log_n_min: 13.0,
            n_rays: 10,
            n_covered_rays: 5,
            n_absorbers: log_n.len(),
            f_cov: 0.5,
            f_cov_lo: 0.35,
            f_cov_hi: 0.65,
            median_log10_n_cm2: Some(13.6),
            mean_multiplicity: 0.7,
            delta_x_total: delta_x,
            cddf: bins,
            radial_bins: Vec::new(),
        };
        let csv = format_cddf_csv(&[dummy_summary], "nearest_cell", "none: test");
        let csv_lines: Vec<&str> = csv.lines().collect();
        assert_eq!(csv_lines.len(), 6);
        assert!(csv_lines[0].starts_with("ion,log10_n_mid,delta_log10_n,count,"));
    }

    #[test]
    fn test_kinematic_alignments_matching_and_separation_cut() {
        let mk_abs = |ion: &str, v: f64, s0: f64, s1: f64| Absorber {
            ion: ion.to_string(),
            log_n: 14.0,
            v_los_kms: v,
            sigma_v_kms: 15.0,
            log_t: 4.5,
            log_nh: -3.0,
            log_z: -0.5,
            s_start_kpc: s0,
            s_end_kpc: s1,
            sample_start: 0,
            sample_end: 2,
        };
        let ray = SurveyRayAbsorbers {
            ray_id: "test_ray_1".to_string(),
            b_kpc: 30.0,
            azimuth_deg: 0.0,
            inclination_deg: 90.0,
            orientation: "edge-on".to_string(),
            p0_kpc: [0.0, -100.0, 0.0],
            p1_kpc: [0.0, 100.0, 0.0],
            log_n: BTreeMap::new(),
            total_nh_cm2: 1e20,
            peak_nh_cm3: 1e-2,
            peak_temp_k: 1e6,
            num_cells: 10,
            covered_path_kpc: 200.0,
            has_gas_coverage: true,
            censored_ions: Vec::new(),
            absorbers: vec![
                // Co-spatial pair 1: s_mid = 50 vs 55 (ds = 5 <= 20), dv = +10 km/s
                mk_abs("HI", 110.0, 45.0, 55.0),
                mk_abs("OVI", 100.0, 50.0, 60.0),
                // Co-spatial pair 2: s_mid = 120 vs 130 (ds = 10 <= 20), dv = -30 km/s
                mk_abs("HI", -30.0, 115.0, 125.0),
                mk_abs("OVI", 0.0, 125.0, 135.0),
                // Distant unmatched HI at s_mid = 190 (ds = 60 > 20)
                mk_abs("HI", 500.0, 185.0, 195.0),
            ],
        };

        let aligns = compute_kinematic_alignments(
            &[ray],
            &["HI".to_string(), "OVI".to_string()],
            20.0,
        );
        assert_eq!(aligns.len(), 1);
        let a = &aligns[0];
        assert_eq!(a.ion_a, "HI");
        assert_eq!(a.ion_b, "OVI");
        assert_eq!(a.n_matched_pairs, 2); // Distant HI at s=190 rejected
        assert!((a.median_abs_dv_kms - 20.0).abs() < 1e-12); // median([10, 30]) = 20
        assert!((a.p25_abs_dv_kms - 15.0).abs() < 1e-12);
        assert!((a.p75_abs_dv_kms - 25.0).abs() < 1e-12);
        assert!((a.iqr_abs_dv_kms - 10.0).abs() < 1e-12);
        assert!((a.median_signed_dv_kms - (-10.0)).abs() < 1e-12); // median([-30, +10]) = -10
    }

    #[test]
    fn test_survey_delta_x_and_cddf_unbiased_at_z0_z1_z2_and_missed_rays() {
        use crate::cosmo_evolution::COSMO_H0_KMS_MPC;

        const C_LIGHT_KMS: f64 = 299_792.458;
        let h0_over_c_per_kpc = (COSMO_H0_KMS_MPC * 1.0e-3) / C_LIGHT_KMS;

        let mut base_snap = GasSnapshot::generate_synthetic_cgm(16_000, 101);
        base_snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&base_snap);

        let cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 24,
                b_min_kpc: 10.0,
                b_max_kpc: 160.0,
                seed: DEFAULT_SURVEY_SEED,
                ionization_model: IonizationModel::Cloudy17Fg11,
                estimator: Default::default(),
            },
            spice: SpiceConfig::default(),
            ions: vec![IonId::HI],
            radial_bins: 3,
        };

        let mut dx_per_kpc_by_z = [0.0_f64; 3];
        let mut res_z2_opt = None;

        for (idx, &z0) in [0.0_f64, 1.0, 2.0].iter().enumerate() {
            let mut snap = base_snap.clone();
            snap.meta.redshift = z0;
            let res = cast_survey_absorber_catalog(&snap, &index, &cfg);

            let total_covered_kpc: f64 = res
                .rays
                .iter()
                .filter(|r| r.covered_path_kpc > 0.0)
                .map(|r| r.covered_path_kpc)
                .sum();
            assert!(total_covered_kpc > 0.0);

            // Exact midpoint analytical check: each ray has dX = (H0/c) (1 + z_mid)^3 * dl_prop
            // to < 1e-6 relative error (Bahcall & Peebles 1969, ApJ, 156, L7; Planck 2018).
            let expected_dx_exact_mid: f64 = res
                .rays
                .iter()
                .filter(|r| r.covered_path_kpc > 0.0)
                .map(|r| {
                    let z_end = advance_redshift_proper(crate::cosmology::FlatLcdmCosmology::PLANCK18, z0, r.covered_path_kpc);
                    let z_mid = 0.5 * (z0 + z_end);
                    h0_over_c_per_kpc * (1.0 + z_mid).powi(3) * r.covered_path_kpc
                })
                .sum();
            let rel_mid = (res.delta_x_total - expected_dx_exact_mid).abs() / expected_dx_exact_mid;
            assert!(
                rel_mid < 1e-6,
                "z={z0}: survey delta_x_total={:.12e} vs midpoint analytical {:.12e}, rel={rel_mid:.3e}",
                res.delta_x_total,
                expected_dx_exact_mid
            );

            // Leading-order (1 + z0)^3 check across finite ~400 kpc sightlines (< 1e-3)
            let dx_per_kpc = res.delta_x_total / total_covered_kpc;
            let expected_leading = h0_over_c_per_kpc * (1.0 + z0).powi(3);
            let rel_lead = (dx_per_kpc - expected_leading).abs() / expected_leading;
            assert!(
                rel_lead < 1e-3,
                "z={z0}: survey dX/dl_prop={dx_per_kpc:.12e} vs (H0/c)(1+z)^3={expected_leading:.12e}, rel={rel_lead:.3e}"
            );

            dx_per_kpc_by_z[idx] = dx_per_kpc;
            if idx == 2 {
                res_z2_opt = Some((res, total_covered_kpc));
            }
        }

        // Verify (1 + z)^3 scaling across redshifts (8x at z=1, 27x at z=2, NOT 4x / 9x)
        let ratio_z1 = dx_per_kpc_by_z[1] / dx_per_kpc_by_z[0];
        let ratio_z2 = dx_per_kpc_by_z[2] / dx_per_kpc_by_z[0];
        assert!(
            ((ratio_z1 - 8.0) / 8.0).abs() < 1e-3,
            "Survey dX/dl_prop z=1/z=0 ratio must be ~8.0, got {ratio_z1:.6}"
        );
        assert!(
            ((ratio_z2 - 27.0) / 27.0).abs() < 1e-3,
            "Survey dX/dl_prop z=2/z=0 ratio must be ~27.0, got {ratio_z2:.6}"
        );

        // Verify CDDF f(N, X) at z = 2.0 is unbiased and exactly normalized with proper Delta X
        let (res_z2, l_cov_z2) = res_z2_opt.expect("z=2 survey result");
        let hi_z2 = &res_z2.ion_summaries[0];
        assert!(hi_z2.n_absorbers > 0, "z=2 survey must detect HI absorbers");
        assert!(!hi_z2.cddf.is_empty());

        let expected_dx_z2_approx = h0_over_c_per_kpc * 27.0 * l_cov_z2;
        assert!(
            ((hi_z2.delta_x_total - expected_dx_z2_approx) / expected_dx_z2_approx).abs() < 1e-3
        );
        let mut recovered_n = 0.0_f64;
        for bin in &hi_z2.cddf {
            assert!((bin.delta_x - res_z2.delta_x_total).abs() < 1e-15);
            if bin.count > 0 {
                let expected_f = (bin.count as f64) / (bin.delta_n_cm2 * res_z2.delta_x_total);
                let rel_f = (bin.f_nx - expected_f).abs() / expected_f;
                assert!(
                    rel_f < 1e-12,
                    "CDDF f(N, X) mismatch at z=2: got {:.6e}, expected {:.6e}",
                    bin.f_nx,
                    expected_f
                );
            }
            recovered_n += bin.f_nx * bin.delta_n_cm2 * bin.delta_x;
        }
        assert!(
            (recovered_n - hi_z2.n_absorbers as f64).abs() < 1e-10,
            "CDDF normalization at z=2 failed: {recovered_n} vs {}",
            hi_z2.n_absorbers
        );

        // Secondary bug regression: rays that miss the gas domain (covered_path_kpc == 0.0)
        // must contribute 0.0 to delta_x_total (never fallback to unprobed length_kpc).
        let mut snap_z2 = base_snap;
        snap_z2.meta.redshift = 2.0;
        let wide_cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 32,
                b_min_kpc: 50.0,
                b_max_kpc: 2000.0, // far outside ~200 kpc CGM sphere so outer rays miss completely
                seed: DEFAULT_SURVEY_SEED,
                ionization_model: IonizationModel::Cloudy17Fg11,
                estimator: Default::default(),
            },
            spice: SpiceConfig::default(),
            ions: vec![IonId::HI],
            radial_bins: 3,
        };
        let wide_res = cast_survey_absorber_catalog(&snap_z2, &index, &wide_cfg);
        let n_missed = wide_res
            .rays
            .iter()
            .filter(|r| r.covered_path_kpc <= 0.0)
            .count();
        let n_hit = wide_res
            .rays
            .iter()
            .filter(|r| r.covered_path_kpc > 0.0)
            .count();
        assert!(n_missed > 0, "wide survey must include missed rays");
        assert!(n_hit > 0, "wide survey must include hitting rays");

        let expected_hit_only_dx: f64 = wide_res
            .rays
            .iter()
            .filter(|r| r.covered_path_kpc > 0.0)
            .map(|r| {
                let z_end = advance_redshift_proper(crate::cosmology::FlatLcdmCosmology::PLANCK18, 2.0, r.covered_path_kpc);
                absorption_path_length_dx(crate::cosmology::FlatLcdmCosmology::PLANCK18, 2.0, z_end)
            })
            .sum();
        assert!(
            (wide_res.delta_x_total - expected_hit_only_dx).abs() < 1e-14,
            "Missed rays polluted delta_x_total: got {:.12e}, expected hit-only {:.12e}",
            wide_res.delta_x_total,
            expected_hit_only_dx
        );
    }

    #[test]
    fn test_cddf_kinematic_alignment_and_median_hotpath_parity_and_edges() {
        // 1. compute_cddf parity against reference two-powf implementation + edge cases
        let vals = vec![
            12.1,
            f64::NAN,
            12.55,
            13.0,
            f64::INFINITY,
            13.85,
            14.2,
            f64::NEG_INFINITY,
            15.9,
            16.05,
        ];
        let dx = 1.75;
        let w = 0.4;
        let got = compute_cddf(&vals, dx, w);
        assert!(!got.is_empty());
        // Verify exact reference delta_n and normalization <= 1e-12
        let mut total_n = 0.0;
        for b in &got {
            let log_lo = b.log10_n_mid - 0.5 * b.delta_log10_n;
            let log_hi = b.log10_n_mid + 0.5 * b.delta_log10_n;
            let ref_dn = 10.0_f64.powf(log_hi) - 10.0_f64.powf(log_lo);
            let rel = (b.delta_n_cm2 - ref_dn).abs() / ref_dn.abs().max(1e-30);
            assert!(rel <= 1e-12, "delta_n_cm2 rel err {rel:e} > 1e-12");
            let ref_f = (b.count as f64) / (ref_dn * dx);
            let rel_f = (b.f_nx - ref_f).abs() / ref_f.abs().max(1e-30);
            assert!(rel_f <= 1e-12, "f_nx rel err {rel_f:e} > 1e-12");
            total_n += b.f_nx * b.delta_n_cm2 * b.delta_x;
        }
        assert!((total_n - 7.0).abs() <= 1e-12);
        assert!(compute_cddf(&[f64::NAN, f64::INFINITY], dx, w).is_empty());
        assert!(compute_cddf(&vals, 0.0, w).is_empty());
        assert!(compute_cddf(&vals, f64::NAN, w).is_empty());

        // Exact bin-edge parity with non-power-of-two width (w = 0.3):
        // lo_edge = 12.0, edges at 12.0, 12.3, 12.6, 12.9, 13.2 -> 12.9 must land in bin 3.
        let edge_vals = vec![12.0, 12.9, 13.1];
        let edge_bins = compute_cddf(&edge_vals, 1.0, 0.3);
        assert_eq!(edge_bins.len(), 4);
        assert_eq!(edge_bins[0].count, 1);
        assert_eq!(edge_bins[1].count, 0);
        assert_eq!(edge_bins[2].count, 0);
        assert_eq!(edge_bins[3].count, 2);

        // 2. median_option parity against sorted baseline
        for case in [
            vec![],
            vec![f64::NAN, f64::INFINITY],
            vec![14.2],
            vec![15.0, 12.0, 13.5, 14.0, 11.0],
            vec![15.0, f64::NAN, 12.0, 13.5, 14.0, f64::NEG_INFINITY],
        ] {
            let mut ref_v: Vec<f64> = case.iter().copied().filter(|v| v.is_finite()).collect();
            ref_v.sort_by(f64::total_cmp);
            let expected = if ref_v.is_empty() {
                None
            } else if ref_v.len() % 2 == 1 {
                Some(ref_v[ref_v.len() / 2])
            } else {
                Some(0.5 * (ref_v[ref_v.len() / 2 - 1] + ref_v[ref_v.len() / 2]))
            };
            assert_eq!(median_option(case), expected);
        }

        // 3. compute_kinematic_alignments parity with multi-ion, empty-ray, and non-finite edges
        let make_abs = |ion: &str, s0: f64, s1: f64, v: f64| Absorber {
            ion: ion.to_string(),
            sample_start: 0,
            sample_end: 1,
            s_start_kpc: s0,
            s_end_kpc: s1,
            log_n: 14.0,
            v_los_kms: v,
            sigma_v_kms: 5.0,
            log_t: 4.5,
            log_nh: -3.0,
            log_z: -0.5,
        };
        let make_ray = |id: &str, absorbers: Vec<Absorber>| SurveyRayAbsorbers {
            ray_id: id.to_string(),
            b_kpc: 50.0,
            azimuth_deg: 0.0,
            inclination_deg: 90.0,
            orientation: "edge-on".to_string(),
            p0_kpc: [0.0; 3],
            p1_kpc: [0.0; 3],
            log_n: BTreeMap::new(),
            total_nh_cm2: 0.0,
            peak_nh_cm3: 0.0,
            peak_temp_k: 0.0,
            num_cells: 0,
            covered_path_kpc: 100.0,
            has_gas_coverage: true,
            censored_ions: Vec::new(),
            absorbers,
        };
        let rays = vec![
            make_ray(
                "r0",
                vec![
                    make_abs("HI", 10.0, 14.0, 20.0),
                    make_abs("OVI", 11.0, 15.0, 35.0),
                    make_abs("CIV", 12.0, 14.0, 28.0),
                    make_abs("HI", 80.0, 84.0, -40.0),
                    make_abs("OVI", 81.0, 85.0, f64::NAN), // non-finite dv must be skipped
                ],
            ),
            make_ray("r1_empty", vec![]),
            make_ray(
                "r2",
                vec![
                    make_abs("HI", 20.0, 24.0, -10.0),
                    make_abs("OVI", 21.0, 25.0, -2.0),
                    make_abs("OVI", 50.0, 54.0, 100.0), // outside max_delta_s
                ],
            ),
        ];
        let ions = vec!["HI".to_string(), "OVI".to_string(), "CIV".to_string()];
        let aligns = compute_kinematic_alignments(&rays, &ions, 10.0);
        assert_eq!(aligns.len(), 3);
        let hi_ovi = aligns
            .iter()
            .find(|a| a.ion_a == "HI" && a.ion_b == "OVI")
            .unwrap();
        assert_eq!(hi_ovi.n_matched_pairs, 2);
        // Matched dvs: (20 - 35 = -15, |dv|=15) and (-10 - -2 = -8, |dv|=8)
        assert!((hi_ovi.median_abs_dv_kms - 11.5).abs() <= 1e-12);
        assert!((hi_ovi.median_signed_dv_kms - (-11.5)).abs() <= 1e-12);
        assert!(compute_kinematic_alignments(&rays, &ions, 0.0).is_empty());
        assert!(compute_kinematic_alignments(&rays, &ions[..1], 10.0).is_empty());
    }

    #[test]
    fn cast_survey_absorber_catalog_deduplicates_and_caps_ions() {
        let snap = GasSnapshot::generate_synthetic_cgm(256, 29);
        let index = SpatialIndex::build(&snap);
        let base_survey = SurveyConfig {
            n_rays: 6,
            seed: 42,
            ..Default::default()
        };

        let clean_cfg = SurveyAbsorberCatalogConfig {
            survey: base_survey,
            ions: vec![IonId::HI, IonId::OVI],
            spice: SpiceConfig::default(),
            radial_bins: 4,
        };
        let dup_cfg = SurveyAbsorberCatalogConfig {
            survey: base_survey,
            ions: vec![IonId::HI, IonId::HI, IonId::OVI, IonId::HI, IonId::OVI],
            spice: SpiceConfig::default(),
            radial_bins: 4,
        };

        let clean = cast_survey_absorber_catalog(&snap, &index, &clean_cfg);
        let dup = cast_survey_absorber_catalog(&snap, &index, &dup_cfg);

        assert_eq!(dup.ion_summaries.len(), 2);
        assert_eq!(dup.n_absorbers, clean.n_absorbers);
        for (a, b) in clean.ion_summaries.iter().zip(dup.ion_summaries.iter()) {
            assert_eq!(a.ion, b.ion);
            assert_eq!(a.n_absorbers, b.n_absorbers);
            assert!((a.mean_multiplicity - b.mean_multiplicity).abs() <= 1e-12);
        }

        // Passing > NUM_IONS entries is capped to NUM_IONS unique ions
        let mut many_ions = Vec::new();
        for _ in 0..3 {
            many_ions.extend_from_slice(&ALL_IONS);
        }
        let capped_cfg = SurveyAbsorberCatalogConfig {
            survey: base_survey,
            ions: many_ions,
            spice: SpiceConfig::default(),
            radial_bins: 4,
        };
        let capped = cast_survey_absorber_catalog(&snap, &index, &capped_cfg);
        assert_eq!(capped.ion_summaries.len(), NUM_IONS);
    }

    #[test]
    fn golden_parity_survey_gehrels_poisson_and_cddf_within_1e12() {
        // Verify mode-recurrence Poisson upper tail & PDF against direct log-space reference.
        let ref_poisson = |a: usize, x: f64| -> (f64, f64) {
            let ln_x = x.ln();
            let mut ln_fact = 0.0_f64;
            let mut sum = 0.0_f64;
            let mut last = 0.0_f64;
            for k in 0..a {
                if k > 0 {
                    ln_fact += (k as f64).ln();
                }
                let lt = (k as f64) * ln_x - x - ln_fact;
                let term = if lt > -745.0 { lt.exp() } else { 0.0 };
                sum += term;
                last = term;
            }
            (sum.clamp(0.0, 1.0), last)
        };

        for &a in &[1usize, 2, 5, 17, 64, 150, 299] {
            for &x in &[0.25_f64, 1.5, a as f64 * 0.5, a as f64, a as f64 * 1.4] {
                let (q_got, p_got) = poisson_upper_tail_and_pdf(a, x);
                let (q_ref, p_ref) = ref_poisson(a, x);
                let q_err = (q_got - q_ref).abs() / q_ref.abs().max(1.0);
                let p_err = (p_got - p_ref).abs() / p_ref.abs().max(1.0);
                assert!(
                    q_err <= 1e-12,
                    "a={a}, x={x}: Q rel err {q_err} (got={q_got}, ref={q_ref})"
                );
                assert!(
                    p_err <= 1e-12,
                    "a={a}, x={x}: pdf rel err {p_err} (got={p_got}, ref={p_ref})"
                );
            }
        }

        // Verify multiplicative-step CDDF bin widths and normalization match powf reference.
        let vals = [12.15, 12.4, 12.85, 13.2, 13.7, 14.3, 15.1, 15.65, 16.2];
        let dx = 3.75_f64;
        let bins = compute_cddf(&vals, dx, 0.5);
        assert!(!bins.is_empty());
        let lo_edge = (12.15_f64 / 0.5).floor() * 0.5;
        let hi_edge = ((16.2_f64 / 0.5).floor() + 1.0) * 0.5;
        let n_bins = (((hi_edge - lo_edge) / 0.5).round() as usize).clamp(1, 64);
        let actual_w = (hi_edge - lo_edge) / (n_bins as f64);
        assert_eq!(bins.len(), n_bins);
        for (bi, b) in bins.iter().enumerate() {
            let log_lo = lo_edge + (bi as f64) * actual_w;
            let log_hi = log_lo + actual_w;
            let ref_dn = 10.0_f64.powf(log_hi) - 10.0_f64.powf(log_lo);
            let dn_err = (b.delta_n_cm2 - ref_dn).abs() / ref_dn.abs().max(1.0);
            assert!(dn_err <= 1e-12, "bin[{bi}] delta_n rel err {dn_err}");
            let ref_f = (b.count as f64) / (ref_dn * dx);
            let f_err = (b.f_nx - ref_f).abs() / ref_f.abs().max(1.0);
            assert!(f_err <= 1e-12, "bin[{bi}] f_nx rel err {f_err}");
        }
    }

    #[test]
    fn pre_rotated_20deg_disk_not_double_tilted() {
        // Simulate a 20-deg inclined disk (cos(20 deg) = 0.9397 > 0.80) pre-rotated by
        // `hdf5_mmap_bridge.py`: particles already spin around +z, `meta.{xhat,yhat,lhat} = I_3`,
        // and `meta.file_to_local_basis` preserves the pre-rotation 20-deg basis.
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        let inc = 20.0_f64.to_radians();
        let orig_lhat = [inc.sin(), 0.0, inc.cos()];
        let orig_basis = build_orthonormal_frame(orig_lhat, None);
        snap.meta.xhat = [1.0, 0.0, 0.0];
        snap.meta.yhat = [0.0, 1.0, 0.0];
        snap.meta.lhat = [0.0, 0.0, 1.0];
        snap.meta.file_to_local_basis = Some(orig_basis);
        for i in 0..snap.len() {
            let phi = std::f64::consts::TAU * (i as f64) / (snap.len() as f64);
            let r = 8.0 + 12.0 * ((i % 16) as f64) / 16.0;
            snap.x_kpc[i] = (r * phi.cos()) as f32;
            snap.y_kpc[i] = (r * phi.sin()) as f32;
            snap.z_kpc[i] = 0.1 * ((i % 3) as f32 - 1.0);
            snap.vx_kms[i] = (-200.0 * phi.sin()) as f32;
            snap.vy_kms[i] = (200.0 * phi.cos()) as f32;
            snap.vz_kms[i] = 0.0;
            snap.nh_cm3[i] = 0.5;
            snap.mass_msun[i] = 1.0e6;
        }
        let (_c, _r, frame) = resolve_center_extent_and_frame(&snap, None);
        assert!(
            frame[2][2].abs() > 0.99,
            "pre-rotated 20 deg disk must keep lhat along +z, got {:?}",
            frame[2]
        );
        let cam = crate::projections::ProjectionCamera::from_view_name(&snap, "face");
        assert!(
            cam.los[2].abs() > 0.99,
            "face-on projection must keep |los_z| > 0.99, got {:?}",
            cam.los
        );
    }

    #[test]
    fn survey_disk_frame_invariant_under_bulk_velocity_boost() {
        let mut base = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        let l0 = {
            let (th, ph) = (50f64.to_radians(), 20f64.to_radians());
            [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()]
        };
        let [e1, e2, l] = build_orthonormal_frame(l0, None);
        base.meta.xhat = [1.0, 0.0, 0.0];
        base.meta.yhat = [0.0, 1.0, 0.0];
        base.meta.lhat = [0.0, 0.0, 1.0];
        for i in 0..base.len() {
            let phi = std::f64::consts::TAU * (i as f64) / (base.len() as f64);
            let r = 10.0;
            let (cp, sp) = (phi.cos(), phi.sin());
            base.x_kpc[i] = (r * (cp * e1[0] + sp * e2[0])) as f32;
            base.y_kpc[i] = (r * (cp * e1[1] + sp * e2[1])) as f32;
            base.z_kpc[i] = (r * (cp * e1[2] + sp * e2[2])) as f32;
            base.vx_kms[i] = (200.0 * (-sp * e1[0] + cp * e2[0])) as f32;
            base.vy_kms[i] = (200.0 * (-sp * e1[1] + cp * e2[1])) as f32;
            base.vz_kms[i] = (200.0 * (-sp * e1[2] + cp * e2[2])) as f32;
            base.nh_cm3[i] = 0.5;
            base.mass_msun[i] = 1.0e6;
        }
        let mut boosted = base.clone();
        for i in 0..boosted.len() {
            boosted.vx_kms[i] += 250.0;
            boosted.vy_kms[i] -= 150.0;
            boosted.vz_kms[i] += 80.0;
        }
        let (_, _, f0) = resolve_center_extent_and_frame(&base, None);
        let (_, _, f1) = resolve_center_extent_and_frame(&boosted, None);
        let align = dot3(f0[2], f1[2]).abs();
        assert!(align > 0.999, "bulk velocity tilted survey frame: align={align}, l={l:?}");
    }

    fn build_step_profile_halo_snapshot(rvir_kpc: f64, r_step_kpc: f64) -> GasSnapshot {
        // 3D lattice spanning [-rvir, +rvir]^3 with dense cool gas inside cylindrical radius r_step
        // and ultra-diffuse hot gas outside so f_c(b) = 1 for b < r_step and 0 for b > r_step.
        let n_axis = 21usize;
        let n_cells = n_axis * n_axis * n_axis;
        let step = (2.0 * rvir_kpc) / (n_axis as f64);
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut y_kpc = Vec::with_capacity(n_cells);
        let mut z_kpc = Vec::with_capacity(n_cells);
        let mut nh_cm3 = Vec::with_capacity(n_cells);
        let mut temp_k = Vec::with_capacity(n_cells);
        let mut metallicity_zsun = Vec::with_capacity(n_cells);
        let mut neutral_fraction = Vec::with_capacity(n_cells);

        for ix in 0..n_axis {
            let x = -rvir_kpc + (ix as f64 + 0.5) * step;
            for iy in 0..n_axis {
                let y = -rvir_kpc + (iy as f64 + 0.5) * step;
                for iz in 0..n_axis {
                    let z = -rvir_kpc + (iz as f64 + 0.5) * step;
                    x_kpc.push(x as f32);
                    y_kpc.push(y as f32);
                    z_kpc.push(z as f32);
                    // Edge-on sightlines travel along yhat = [0,1,0], so impact parameter is hypot(x, z).
                    let b = x.hypot(z);
                    if b < r_step_kpc && y.abs() < 0.5 * rvir_kpc {
                        nh_cm3.push(1.0e-2_f32);
                        temp_k.push(1.0e4_f32);
                        metallicity_zsun.push(0.5_f32);
                        neutral_fraction.push(0.5_f32);
                    } else {
                        nh_cm3.push(1.0e-12_f32);
                        temp_k.push(1.0e7_f32);
                        metallicity_zsun.push(1.0e-4_f32);
                        neutral_fraction.push(1.0e-8_f32);
                    }
                }
            }
        }

        let mut snap = GasSnapshot {
            meta: crate::snapshot::SnapshotMeta {
                name: "step-profile-halo".to_string(),
                format: crate::snapshot::SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 2.0 * rvir_kpc,
                rvir_kpc,
                center_kpc: [0.0, 0.0, 0.0],
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc: vec![step as f32; n_cells],
            mass_msun: vec![1.0e5; n_cells],
            x_hi: neutral_fraction,
            bx_ug: vec![0.0; n_cells],
            by_ug: vec![0.0; n_cells],
            bz_ug: vec![0.0; n_cells],
            ne_cm3: vec![1.0e-4; n_cells],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };
        snap.meta.num_cells = snap.len();
        snap
    }

    #[test]
    fn test_area_uniform_sampling_recovers_step_profile_geometric_fcov() {
        let rvir = 100.0;
        let snap = build_step_profile_halo_snapshot(rvir, 0.5 * rvir);
        let index = SpatialIndex::build(&snap);
        let cfg = SurveyAbsorberCatalogConfig {
            survey: SurveyConfig {
                n_rays: 256,
                b_min_kpc: 0.01,
                b_max_kpc: rvir,
                seed: 2026,
                ionization_model: IonizationModel::Cloudy17Fg11,
                estimator: Default::default(),
            },
            spice: SpiceConfig::default(),
            ions: vec![IonId::HI],
            radial_bins: 4,
        };
        let cat = cast_survey_absorber_catalog(&snap, &index, &cfg);
        assert_eq!(cat.n_rays, 256);
        let hi = &cat.ion_summaries[0];
        // Geometric area fraction for b < 0.5 R_vir over [0, R_vir] is (0.5)^2 = 0.25 (NOT 0.50).
        assert!(
            (hi.f_cov - 0.25).abs() < 0.04,
            "Expected area-weighted f_cov ~ 0.25, got {:.4} ({}/{})",
            hi.f_cov,
            hi.n_covered_rays,
            hi.n_rays
        );
    }

    #[test]
    fn test_fixed_b_survey_and_small_n_rays_no_silent_clamping() {
        let snap = build_step_profile_halo_snapshot(100.0, 50.0);
        let index = SpatialIndex::build(&snap);

        let survey_cfg = SurveyConfig {
            n_rays: 4,
            b_min_kpc: 25.0,
            b_max_kpc: 25.0,
            seed: 42,
            ionization_model: IonizationModel::Cloudy17Fg11,
            estimator: Default::default(),
        };
        let res = cast_sightline_survey(&snap, &index, &survey_cfg);
        assert_eq!(res.n_rays, 4);
        assert_eq!(res.b_min_kpc, 25.0);
        assert_eq!(res.b_max_kpc, 25.0);
        for e in &res.entries {
            assert!((e.b_kpc - 25.0).abs() < 1e-12, "b_kpc={} != 25.0", e.b_kpc);
        }

        let cat = cast_survey_absorber_catalog(
            &snap,
            &index,
            &SurveyAbsorberCatalogConfig {
                survey: survey_cfg,
                spice: SpiceConfig::default(),
                ions: vec![IonId::HI],
                radial_bins: 2,
            },
        );
        assert_eq!(cat.n_rays, 4);
        assert_eq!(cat.b_min_kpc, 25.0);
        assert_eq!(cat.b_max_kpc, 25.0);
        for r in &cat.rays {
            assert!((r.b_kpc - 25.0).abs() < 1e-12, "b_kpc={} != 25.0", r.b_kpc);
        }
    }

    fn build_periodic_halo_snapshot(center: [f64; 3], l_box: f64) -> GasSnapshot {
        // 16^3 lattice on [0, l_box)^3 passing verified_periodic_box with a spherical halo
        // placed at `center` using minimum-image distances.
        let n_axis = 16usize;
        let n_cells = n_axis * n_axis * n_axis;
        let step = l_box / (n_axis as f64);
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut y_kpc = Vec::with_capacity(n_cells);
        let mut z_kpc = Vec::with_capacity(n_cells);
        let mut nh_cm3 = Vec::with_capacity(n_cells);
        let mut temp_k = Vec::with_capacity(n_cells);
        let mut metallicity_zsun = Vec::with_capacity(n_cells);
        let mut neutral_fraction = Vec::with_capacity(n_cells);

        for ix in 0..n_axis {
            let x = (ix as f64 + 0.5) * step;
            for iy in 0..n_axis {
                let y = (iy as f64 + 0.5) * step;
                for iz in 0..n_axis {
                    let z = (iz as f64 + 0.5) * step;
                    // Shift grid points by (center - [50,50,50]) mod l_box so the exact same
                    // Voronoi tessellation is sampled around both centers!
                    let sx = (x + center[0] - 0.5 * l_box).rem_euclid(l_box);
                    let sy = (y + center[1] - 0.5 * l_box).rem_euclid(l_box);
                    let sz = (z + center[2] - 0.5 * l_box).rem_euclid(l_box);
                    x_kpc.push(sx as f32);
                    y_kpc.push(sy as f32);
                    z_kpc.push(sz as f32);

                    let dx = periodic_delta(sx - center[0], l_box);
                    let dy = periodic_delta(sy - center[1], l_box);
                    let dz = periodic_delta(sz - center[2], l_box);
                    let r = (dx * dx + dy * dy + dz * dz).sqrt();
                    let nh = 1.0e-3 * (-r / 18.0).exp() + 1.0e-5;
                    let t = 2.0e4 + 5.0e5 * (r / 40.0).min(1.0);
                    nh_cm3.push(nh as f32);
                    temp_k.push(t as f32);
                    metallicity_zsun.push(0.3_f32);
                    neutral_fraction.push(0.2_f32);
                }
            }
        }

        GasSnapshot {
            meta: crate::snapshot::SnapshotMeta {
                name: "periodic-halo".to_string(),
                format: crate::snapshot::SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: l_box,
                rvir_kpc: 40.0,
                center_kpc: center,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                periodic: true,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc: vec![step as f32; n_cells],
            mass_msun: vec![1.0e5; n_cells],
            x_hi: neutral_fraction,
            bx_ug: vec![0.0; n_cells],
            by_ug: vec![0.0; n_cells],
            bz_ug: vec![0.0; n_cells],
            ne_cm3: vec![1.0e-4; n_cells],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_periodic_survey_translation_invariance() {
        let l_box = 100.0;
        let snap_center = build_periodic_halo_snapshot([50.0, 50.0, 50.0], l_box);
        let snap_edge = build_periodic_halo_snapshot([5.0, 50.0, 50.0], l_box);
        let idx_center = SpatialIndex::build(&snap_center);
        let idx_edge = SpatialIndex::build(&snap_edge);
        assert!(verified_periodic_box(&snap_center, &idx_center).is_some());
        assert!(verified_periodic_box(&snap_edge, &idx_edge).is_some());

        let cfg = SurveyConfig {
            n_rays: 16,
            b_min_kpc: 5.0,
            b_max_kpc: 30.0,
            seed: 777,
            ionization_model: IonizationModel::Cloudy17Fg11,
            estimator: Default::default(),
        };
        let res_center = cast_sightline_survey(&snap_center, &idx_center, &cfg);
        let res_edge = cast_sightline_survey(&snap_edge, &idx_edge, &cfg);

        assert_eq!(res_center.n_rays, res_edge.n_rays);
        for (a, b) in res_center.entries.iter().zip(res_edge.entries.iter()) {
            assert!(
                (a.covered_path_kpc - b.covered_path_kpc).abs() < 1e-4,
                "covered_path mismatch: {} vs {}",
                a.covered_path_kpc,
                b.covered_path_kpc
            );
            let rel_nh = (a.total_nh_cm2 - b.total_nh_cm2).abs() / a.total_nh_cm2.max(1.0);
            assert!(
                rel_nh < 1e-3,
                "total_nh_cm2 mismatch at b={:.1}: {:.4e} vs {:.4e}",
                a.b_kpc,
                a.total_nh_cm2,
                b.total_nh_cm2
            );
            let d_hi = (a.log_n["HI"] - b.log_n["HI"]).abs();
            assert!(
                d_hi < 1e-2,
                "HI logN mismatch at b={:.1}: {:.4} vs {:.4}",
                a.b_kpc,
                a.log_n["HI"],
                b.log_n["HI"]
            );
        }
    }

    #[test]
    fn test_survey_censoring_and_csv_escaping() {
        let snap = build_step_profile_halo_snapshot(100.0, 50.0);
        let index = SpatialIndex::build(&snap);
        // Cast a ray far outside the loaded gas domain so covered_path_kpc == 0.0.
        let missed = cast_sightline_survey(
            &snap,
            &index,
            &SurveyConfig {
                n_rays: 1,
                b_min_kpc: 500.0,
                b_max_kpc: 500.0,
                seed: 1,
                ionization_model: IonizationModel::Cloudy17Fg11,
                estimator: Default::default(),
            },
        );
        assert_eq!(missed.entries.len(), 1);
        assert_eq!(missed.entries[0].covered_path_kpc, 0.0);
        assert!(!missed.entries[0].has_gas_coverage);
        assert_eq!(missed.entries[0].censored_ions.len(), NUM_IONS);

        // RFC-4180 CSV escaping + formula neutralization.
        let rows = vec![AbsorberCatalogRow {
            ray_id: "=cmd,\"bad,id\"".to_string(),
            b_kpc: 12.5,
            azimuth_deg: 45.0,
            ion: "O, \"VI\"".to_string(),
            log10_n_cm2: 14.2,
            v_los_kms: 10.0,
            sigma_v_kms: 15.0,
            temp_k: 3.0e5,
            nh_cm3: 1.0e-4,
            metallicity_zsun: 0.3,
            n_cells: 5,
            s_start_kpc: 10.0,
            s_end_kpc: 20.0,
        }];
        let csv = format_absorber_catalog_csv(&rows, "kernel_integral", "none: test");
        let data_line = csv.lines().nth(1).unwrap();
        assert!(
            data_line.starts_with("\"'=cmd,\"\"bad,id\"\"\","),
            "Unexpected escaped ray_id: {data_line}"
        );
        assert!(
            data_line.contains(",\"O, \"\"VI\"\"\","),
            "Unexpected escaped ion: {data_line}"
        );
    }

    #[test]
    fn test_survey_and_absorber_catalog_report_lut_out_of_range() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(256, 17);
        snap.meta.redshift = 3.5;
        snap.nh_cm3.fill(1e-9);
        let index = SpatialIndex::build(&snap);
        let survey_cfg = SurveyConfig {
            n_rays: 4,
            b_min_kpc: 5.0,
            b_max_kpc: 40.0,
            seed: 42,
            ionization_model: IonizationModel::Cloudy17Fg11,
            estimator: Default::default(),
        };
        let survey = cast_sightline_survey(&snap, &index, &survey_cfg);
        assert!(survey.lut_out_of_range.z_clamped);
        assert!((survey.lut_out_of_range.frac_path_nh_low - 1.0).abs() < 1e-5);
        assert!((survey.lut_out_of_range.frac_path_any - 1.0).abs() < 1e-5);

        let cat_cfg = SurveyAbsorberCatalogConfig {
            survey: survey_cfg,
            spice: SpiceConfig::default(),
            ions: vec![IonId::HI, IonId::OVI],
            radial_bins: 2,
        };
        let cat = cast_survey_absorber_catalog(&snap, &index, &cat_cfg);
        assert!(cat.lut_out_of_range.z_clamped);
        assert!((cat.lut_out_of_range.frac_path_nh_low - 1.0).abs() < 1e-5);
        assert!((cat.lut_out_of_range.frac_path_any - 1.0).abs() < 1e-5);
    }
}
